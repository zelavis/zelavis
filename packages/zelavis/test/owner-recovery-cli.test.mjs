import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Zelavis } from "../dist/index.js";
import { nodeAdapter } from "../dist/adapters/node.js";
import { createFileMasterSecretProvider } from "../dist/adapters/storage/_node-master-secret.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { runRecoverOwnerCommand } from "../dist/cli/recover-owner.js";

function stdinFrom(text) {
  return Readable.from([text]);
}

async function jsonRequest(zv, path, options = {}) {
  const response = await zv.fetch(new Request(`http://localhost/zelavis/api/v1${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  }));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

test("recover-owner refuses --password on the command line and refuses unbootstrapped installations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-recover-owner-guard-"));
  try {
    await assert.rejects(
      () => runRecoverOwnerCommand(["--password", "ShouldNeverBeAcceptedOnCli!123"]),
      /Refusing --password on the command line/,
    );

    const bootstrapToken = "b".repeat(48);
    const zv = new Zelavis({
      bootstrap: { token: bootstrapToken },
      adapter: nodeAdapter({ dataDirectory: dir, projects: false, services: false, edge: false }),
    });
    await zv.runtime();
    await zv.close();

    await assert.rejects(
      () => runRecoverOwnerCommand(
        ["--data-dir", dir, "--password-stdin"],
        { input: stdinFrom("ValidReplacementPass!2026\n") },
      ),
      /has no owner yet \(bootstrap is still open\)/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recover-owner resets password, revokes sessions, preserves owner identity and closed bootstrap, and logs redacted audit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-recover-owner-e2e-"));
  const bootstrapToken = "t".repeat(48);
  const initialPassword = "InitialOwnerPassword!2026";
  const recoveredPassword = "RecoveredOwnerPassword!2026";

  try {
    // 1. Bootstrap the Platform owner and open a second session
    const zv1 = new Zelavis({
      bootstrap: { token: bootstrapToken },
      adapter: nodeAdapter({ dataDirectory: dir, projects: false, services: false, edge: false }),
    });
    const claim = await jsonRequest(zv1, "/auth/bootstrap", {
      method: "POST",
      body: {
        bootstrapToken,
        username: "founder",
        password: initialPassword,
        displayName: "Founder",
      },
    });
    assert.equal(claim.status, 201);
    const ownerId = claim.body.userId;
    const oldRefreshToken1 = claim.body.tokens.refreshToken;

    const secondSignIn = await jsonRequest(zv1, "/auth/username-password/sign-in", {
      method: "POST",
      body: { username: "founder", password: initialPassword },
    });
    assert.equal(secondSignIn.status, 200);
    const oldRefreshToken2 = secondSignIn.body.tokens.refreshToken;

    // Trigger 5 failed sign-in attempts to exhaust the per-user password rate limit
    for (let i = 0; i < 5; i++) {
      await jsonRequest(zv1, "/auth/username-password/sign-in", {
        method: "POST",
        body: { username: "founder", password: `WrongAttemptPassword!${i}` },
      });
    }
    const throttled = await jsonRequest(zv1, "/auth/username-password/sign-in", {
      method: "POST",
      body: { username: "founder", password: initialPassword },
    });
    assert.equal(throttled.status, 429);

    await zv1.close();

    // 2. Run local operator recovery CLI while stopped
    await runRecoverOwnerCommand(
      ["--data-dir", dir, "--password-stdin", "--reset-mfa", "--username", "founder-recovered"],
      { input: stdinFrom(`${recoveredPassword}\n`) },
    );

    // 3. Reopen Platform and verify post-recovery invariants
    const zv2 = new Zelavis({
      bootstrap: { token: bootstrapToken },
      adapter: nodeAdapter({ dataDirectory: dir, projects: false, services: false, edge: false }),
    });

    // Bootstrap remains closed
    const bootStatus = await jsonRequest(zv2, "/auth/bootstrap");
    assert.equal(bootStatus.status, 200);
    assert.equal(bootStatus.body.required, false);

    // Old sessions are revoked
    for (const oldRefresh of [oldRefreshToken1, oldRefreshToken2]) {
      const refreshAttempt = await jsonRequest(zv2, "/auth/session/refresh", {
        method: "POST",
        body: { refreshToken: oldRefresh },
      });
      assert.equal(refreshAttempt.status, 200);
      assert.equal(refreshAttempt.body.kind, "noSession");
    }

    // Old password no longer works
    const oldSignIn = await jsonRequest(zv2, "/auth/username-password/sign-in", {
      method: "POST",
      body: { username: "founder-recovered", password: initialPassword },
    });
    assert.equal(oldSignIn.status, 401);

    // Fresh sign-in with recovered username and password succeeds immediately (rate limit cleared, same owner accountId)
    const freshSignIn = await jsonRequest(zv2, "/auth/username-password/sign-in", {
      method: "POST",
      body: { username: "founder-recovered", password: recoveredPassword },
    });
    assert.equal(freshSignIn.status, 200);
    assert.equal(freshSignIn.body.userId, ownerId);
    const freshAccessToken = freshSignIn.body.tokens.accessToken;

    // Redacted audit event is present in security events and contains no secrets
    const events = await jsonRequest(zv2, "/auth/security/events", { token: freshAccessToken });
    assert.equal(events.status, 200);
    const recoveryEvent = events.body.events.find((e) => e.type === "owner.recovered");
    assert.ok(recoveryEvent, "Expected owner.recovered security event");
    assert.equal(recoveryEvent.accountId, ownerId);
    assert.equal(recoveryEvent.detail.by, "local_cli");
    assert.equal(recoveryEvent.detail.usernameChanged, true);
    assert.equal(recoveryEvent.detail.mfaReset, true);
    assert.equal(recoveryEvent.detail.revokedSessions, 2);
    assert.ok(!JSON.stringify(recoveryEvent).includes(recoveredPassword));

    await zv2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recover-owner keeps the in-store key while an installed release still reads only that one", async t => {
  // The command finds the installed releases from its own path, so it runs from a real release layout.
  const dir = await realpath(await mkdtemp(join(tmpdir(), "zelavis-recover-owner-rollback-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const releases = join(dir, "zelavis", "releases");
  const platform = join(releases, "2.0.0-alpha.48", "platform");
  await cp(join(packageRoot, "dist"), join(platform, "dist"), { recursive: true });
  await cp(join(packageRoot, "package.json"), join(platform, "package.json"));
  await symlink(join(packageRoot, "node_modules"), join(platform, "node_modules"), "dir");
  await mkdir(join(releases, "2.0.0-alpha.47"));

  const data = join(dir, "data");
  const config = join(dir, "config");
  const bootstrapToken = "r".repeat(48);
  const open = () => new Zelavis({
    bootstrap: { token: bootstrapToken },
    adapter: nodeAdapter({
      dataDirectory: data, projects: false, services: false, edge: false,
      masterSecretProvider: createFileMasterSecretProvider(join(config, "master.key")),
    }),
  });
  const first = open();
  const claim = await jsonRequest(first, "/auth/bootstrap", {
    method: "POST",
    body: { bootstrapToken, username: "founder", password: "InitialOwnerPassword!2026", displayName: "Founder" },
  });
  assert.equal(claim.status, 201);
  await first.close();

  // What an update from alpha.47 leaves behind: the key outside the store, and the copy alpha.47 returns to.
  const key = (await readFile(join(config, "master.key"), "utf8")).trim();
  const withStore = async (use) => {
    const store = createLocalSqliteSystemStore({ filename: join(data, "system", "zelavis.sqlite") });
    try { return await use(store); } finally { await store.close?.(); }
  };
  await withStore((store) => store.set("platform", "master-secret", key));

  const recover = (password) => {
    const run = spawnSync(process.execPath, [
      join(platform, "dist", "cli.js"), "recover-owner", "--password-stdin", "--data-dir", data, "--config-dir", config,
    ], { input: `${password}\n`, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 0, run.stderr);
  };
  const storedKey = () => withStore(async (store) => (await store.get("platform", "master-secret"))?.value);

  recover("RecoveredOwnerPassword!2026");
  assert.equal(await storedKey(), key, "alpha.47 can still take over");

  await rm(join(releases, "2.0.0-alpha.47"), { recursive: true });
  recover("RecoveredAgainPassword!2026");
  assert.equal(await storedKey(), undefined, "nothing reads the in-store key any more");

  const reopened = open();
  t.after(() => reopened.close());
  const signIn = await jsonRequest(reopened, "/auth/username-password/sign-in", {
    method: "POST", body: { username: "founder", password: "RecoveredAgainPassword!2026" },
  });
  assert.equal(signIn.status, 200);
});
