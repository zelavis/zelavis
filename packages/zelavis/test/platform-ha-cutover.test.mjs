import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Effect, Exit, Scope } from "effect";
import { createNodePlatformHost } from "../dist/adapters/runtime/_node-platform-host.js";
import { requestNodeRuntimeControl } from "../dist/adapters/runtime/_node-runtime-control.js";
import {
  preSyncPlatformState,
  validateCutoverTarget,
} from "../dist/adapters/runtime/_node-platform-state-cutover.js";
import { ZELAVIS_VERSION } from "../dist/index.js";

const workerModule = fileURLToPath(new URL("../dist/adapters/_node-runtime-worker.js", import.meta.url));
const engineModule = fileURLToPath(new URL("../dist/adapters/_node-platform-engine.js", import.meta.url));
const distRoot = fileURLToPath(new URL("../dist", import.meta.url));

async function releaseForEngine() {
  const bytes = await readFile(engineModule);
  return {
    version: ZELAVIS_VERSION,
    digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
  };
}

function readSystemRecords(storeFile) {
  const db = new DatabaseSync(storeFile, { readOnly: true });
  try {
    return db.prepare("SELECT namespace, record_key, value_json FROM zelavis_system_records ORDER BY namespace, record_key").all();
  } finally {
    db.close();
  }
}

async function startPlatformHost(dataDirectory, configDirectory) {
  const scope = Effect.runSync(Scope.make());
  const release = await releaseForEngine();
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  await writeFile(join(configDirectory, "master.key"), `${randomBytes(32).toString("base64")}\n`, { mode: 0o600 });
  const host = await Effect.runPromise(
    createNodePlatformHost({
      dataDirectory,
      host: "127.0.0.1",
      initial: release,
      authorizedInitial: true,
      environment: { ...process.env, ZELAVIS_BOOTSTRAP_TOKEN: "cutover-test-bootstrap-token-0123456789" },
      configuration: {
        installation: { prefix: join(configDirectory, ".."), instance: "default", edge: false, configDirectory },
      },
      resolve: (_selected, configuration, environment) => Effect.succeed({
        executable: process.execPath,
        worker: workerModule,
        module: engineModule,
        cwd: distRoot,
        configuration,
        environment,
      }),
    }).pipe(Scope.provide(scope)),
  );
  const port = await Effect.runPromise(host.listen({ port: 0, host: "127.0.0.1" }));
  return {
    host,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

async function underTraffic(url, operation) {
  let done = false;
  let ok = 0;
  const failures = [];
  const traffic = (async () => {
    do {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        await res.arrayBuffer();
        if (res.status === 200) ok += 1;
        else failures.push(`HTTP ${res.status}`);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    } while (!done);
  })();
  const value = await operation().finally(() => { done = true; });
  await traffic;
  assert.ok(ok > 0, "traffic loop must have completed live HTTP requests");
  assert.deepEqual(failures, [], `zero failed HTTP requests during live cutover, saw: ${failures.join(", ")}`);
  return value;
}

test("live Platform storage cutover moves state to a mounted HA directory with zero dropped HTTP requests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-ha-cut-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirA = join(root, "local");
  const dirB = join(root, "replicated");
  await mkdir(dirA, { recursive: true, mode: 0o700 });
  await mkdir(dirB, { recursive: true, mode: 0o700 });
  // The cutover serves from the real directory, and a temporary one can be reached through a link (macOS).
  const resolvedB = await realpath(dirB);
  // Seed cold bulk artifacts to verify pre-sync + node-local exclusion.
  await mkdir(join(dirA, "services", "sample"), { recursive: true });
  await writeFile(join(dirA, "services", "sample", "marker.txt"), "service-bundle-bytes");
  await mkdir(join(dirA, "projects", "local-only"), { recursive: true });
  await writeFile(join(dirA, "projects", "local-only", "disk.txt"), "node-local-project");

  const platform = await startPlatformHost(dirA, join(root, "etc"));
  t.after(() => platform.close());

  // Bootstrap an owner account so System Store + Identity DB hold real data.
  const claim = await fetch(`${platform.baseUrl}/zelavis/api/v1/auth/bootstrap`, {
    method: "POST",
    headers: { origin: platform.baseUrl, "content-type": "application/json" },
    body: JSON.stringify({
      bootstrapToken: "cutover-test-bootstrap-token-0123456789",
      username: "ha-owner",
      password: "HA Cutover Test Password 2026!",
    }),
  });
  assert.equal(claim.status, 201);
  const cookie = claim.headers.getSetCookie().map((entry) => entry.split(";", 1)[0]).join("; ");

  const beforeCutover = await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, { action: "status" }));
  assert.equal(beforeCutover.ready, true);
  assert.equal(beforeCutover.dataDirectory, dirA);

  // Stage 1: online pre-sync while Platform serves.
  const preSynced = await Effect.runPromise(preSyncPlatformState({
    sourceDirectory: dirA,
    targetDirectory: dirB,
    installationId: "ha-cluster-01",
  }));
  assert.equal(preSynced.installationId, "ha-cluster-01");
  assert.equal(await readFile(join(dirB, "services", "sample", "marker.txt"), "utf8"), "service-bundle-bytes");

  // Stage 2 + 3: live handover cutover under continuous HTTP traffic with nonce-bound commit.
  const cutoverResult = await underTraffic(
    `${platform.baseUrl}/zelavis/api/v1/auth/bootstrap`,
    async () => {
      const cutoverPromise = Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, {
        action: "cutover",
        targetDirectory: dirB,
        installationId: "ha-cluster-01",
        commit: true,
      }));
      let acknowledged = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const status = await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, { action: "status" }));
        if (status.pendingCommit && !acknowledged) {
          assert.equal(status.pendingCommit.targetDataDirectory, resolvedB);
          await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, {
            action: "commit",
            nonce: status.pendingCommit.nonce,
            version: status.pendingCommit.release.version,
            generation: status.pendingCommit.generation,
            accepted: true,
          }));
          acknowledged = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(acknowledged, true, "nonce-bound commit must be requested before resuming admission");
      return cutoverPromise;
    },
  );
  assert.equal(cutoverResult.dataDirectory, resolvedB);
  assert.equal(cutoverResult.installationId, "ha-cluster-01");

  const afterCutover = await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, { action: "status" }));
  assert.equal(afterCutover.dataDirectory, resolvedB);
  assert.equal((await readFile(join(dirB, ".zelavis-ha-installation-id"), "utf8")).trim(), "ha-cluster-01");

  // Node-local directories must NEVER be replicated into the HA volume.
  await assert.rejects(access(join(dirB, "projects")), { code: "ENOENT" });
  await assert.rejects(access(join(dirB, "runtime-agent")), { code: "ENOENT" });
  await assert.rejects(access(join(dirB, "runtime-control.sock")), { code: "ENOENT" });

  // Verify every pre-cutover record from dirA is present in dirB (exact match for
  // durable state; marketplace-allowlist/cache refreshes its fetchedAt on boot).
  const dirABeforeWrite = readSystemRecords(join(dirA, "system", "zelavis.sqlite"));
  const dirBBeforeWrite = readSystemRecords(join(dirB, "system", "zelavis.sqlite"));
  const dirBIndex = new Map(dirBBeforeWrite.map((row) => [`${row.namespace}\u0000${row.record_key}`, row.value_json]));
  for (const row of dirABeforeWrite) {
    const key = `${row.namespace}\u0000${row.record_key}`;
    assert.ok(dirBIndex.has(key), `target HA store must preserve ${row.namespace}/${row.record_key} from source`);
    if (row.namespace !== "marketplace-allowlist") {
      assert.equal(dirBIndex.get(key), row.value_json, `target HA store must match ${row.namespace}/${row.record_key}`);
    }
  }
  const created = await fetch(`${platform.baseUrl}/zelavis/api/v1/runtime/projects`, {
    method: "POST",
    headers: { origin: platform.baseUrl, cookie, "content-type": "application/json" },
    body: JSON.stringify({ id: "post-cutover", name: "Post Cutover", start: false }),
  });
  assert.equal(created.status, 201);
  const dirAAfterWrite = readSystemRecords(join(dirA, "system", "zelavis.sqlite"));
  const dirBAfterWrite = readSystemRecords(join(dirB, "system", "zelavis.sqlite"));
  assert.deepEqual(dirAAfterWrite, dirABeforeWrite, "source directory must stay untouched after cutover");
  assert.ok(
    dirBAfterWrite.some((row) => row.namespace === "projects" && row.record_key === "post-cutover"),
    "live Platform must persist post-cutover writes into target HA directory",
  );
  assert.equal(
    dirAAfterWrite.some((row) => row.namespace === "projects" && row.record_key === "post-cutover"),
    false,
    "source directory must not receive post-cutover writes",
  );

  // Verify existing owner still authenticates cleanly on the cutover engine.
  const signIn = await fetch(`${platform.baseUrl}/zelavis/api/v1/auth/username-password/sign-in`, {
    method: "POST",
    headers: { origin: platform.baseUrl, "content-type": "application/json" },
    body: JSON.stringify({ username: "ha-owner", password: "HA Cutover Test Password 2026!" }),
  });
  assert.equal(signIn.status, 200);
});

test("rejected inventory commit rolls live cutover back to the untouched source directory with zero dropped HTTP requests", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-ha-rb-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirA = join(root, "local");
  const dirB = join(root, "replicated");
  await mkdir(dirA, { recursive: true, mode: 0o700 });
  await mkdir(dirB, { recursive: true, mode: 0o700 });

  const platform = await startPlatformHost(dirA, join(root, "etc"));
  t.after(() => platform.close());

  await underTraffic(`${platform.baseUrl}/zelavis/api/v1/auth/bootstrap`, async () => {
    const cutoverPromise = Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, {
      action: "cutover",
      targetDirectory: dirB,
      installationId: "ha-rollback-01",
      commit: true,
    }));
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const status = await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, { action: "status" }));
      if (status.pendingCommit) {
        await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, {
          action: "commit",
          nonce: status.pendingCommit.nonce,
          version: status.pendingCommit.release.version,
          generation: status.pendingCommit.generation,
          accepted: false,
        }));
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await assert.rejects(cutoverPromise, /Installer could not commit|Runtime handover failed/);
  });

  const status = await Effect.runPromise(requestNodeRuntimeControl(platform.host.endpoint, { action: "status" }));
  assert.equal(status.ready, true);
  assert.equal(status.requiresRecovery, false);
  assert.equal(status.dataDirectory, dirA, "failed commit must roll active dataDirectory back to source");
});

test("validateCutoverTarget refuses nested, identical, symlink, and foreign-installation targets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-ha-val-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const nested = join(source, "sub");
  const sibling = join(root, "sibling");
  const link = join(root, "link");
  await mkdir(nested, { recursive: true });
  await mkdir(sibling, { recursive: true });
  await symlink(sibling, link);

  await assert.rejects(Effect.runPromise(validateCutoverTarget(source, source)), /distinct/);
  await assert.rejects(Effect.runPromise(validateCutoverTarget(source, nested)), /not nested/);
  await assert.rejects(Effect.runPromise(validateCutoverTarget(source, link)), /not a symlink/);

  await writeFile(join(source, ".zelavis-ha-installation-id"), "cluster-alpha\n");
  await writeFile(join(sibling, ".zelavis-ha-installation-id"), "cluster-beta\n");
  await assert.rejects(Effect.runPromise(validateCutoverTarget(source, sibling)), /different HA installation/);
});
