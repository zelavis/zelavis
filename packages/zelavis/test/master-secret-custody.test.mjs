import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile, readFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createMemorySystemStore } from "../dist/system-store.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import {
  attachMasterSecretProvider,
  createMasterSecretRecoveryPayload,
  inspectPlatformMasterSecret,
  loadPlatformMasterSecret,
  MasterSecretCustodyError,
  masterSecretFingerprint,
  parseMasterSecretRecoveryPayload,
  rotatePlatformMasterSecret,
} from "../dist/platform/master-secret.js";
import { createServiceSecrets } from "../dist/platform/service-secrets.js";
import { decryptSecret, encryptSecret } from "../dist/edge/acme-crypto.js";
import { AUTH_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { Effect } from "effect";
import {
  createFileMasterSecretProvider,
  createNodeMasterSecretProvider,
  selectNodeMasterSecretProvider,
} from "../dist/adapters/storage/_node-master-secret.js";
import { runMasterSecretCommand } from "../dist/cli/master-secret.js";
import { planZelavisReleaseInstall } from "../dist/core/runtime/installation-plan.js";
import { inspectZelavisInstallation } from "../dist/core/runtime/installation-health.js";

test("createNodeMasterSecretProvider selects zero-config custody per OS and mode", () => {
  const envProvider = createNodeMasterSecretProvider({
    dataDirectory: "/var/lib/zelavis",
    env: { ZELAVIS_MASTER_SECRET: "a".repeat(64) },
  });
  assert.equal(envProvider.kind, "env");
  assert.equal(envProvider.location, "env:ZELAVIS_MASTER_SECRET");

  const systemProvider = createNodeMasterSecretProvider({
    dataDirectory: "/var/lib/zelavis",
    configDirectory: "/etc/zelavis",
    platform: "linux",
    env: {},
  });
  assert.equal(systemProvider.kind, "file");
  assert.equal(systemProvider.location, "/etc/zelavis/master.key");

  const linuxUserProvider = createNodeMasterSecretProvider({
    dataDirectory: "/home/alice/my-app/.zelavis",
    platform: "linux",
    homeDirectory: "/home/alice",
    env: { XDG_CONFIG_HOME: "/home/alice/.config" },
  });
  assert.equal(linuxUserProvider.kind, "file");
  assert.ok(linuxUserProvider.location.startsWith("/home/alice/.config/zelavis/keys/"));
  assert.ok(!linuxUserProvider.location.includes("/home/alice/my-app/.zelavis"));

  const macProvider = createNodeMasterSecretProvider({
    dataDirectory: "/Users/alice/my-app/.zelavis",
    platform: "darwin",
    homeDirectory: "/Users/alice",
    env: {},
    keychainAvailable: true,
  });
  assert.equal(macProvider.kind, "keychain");
  assert.ok(macProvider.location.startsWith("macos-keychain:com.zelavis.master-secret/"));

  const macFallbackProvider = createNodeMasterSecretProvider({
    dataDirectory: "/Users/alice/my-app/.zelavis",
    platform: "darwin",
    homeDirectory: "/Users/alice",
    env: { ZELAVIS_MASTER_SECRET_PROVIDER: "file" },
  });
  assert.equal(macFallbackProvider.kind, "file");
  assert.ok(macFallbackProvider.location.startsWith("/Users/alice/.config/zelavis/keys/"));

  const winProvider = createNodeMasterSecretProvider({
    dataDirectory: "C:\\Users\\alice\\app\\.zelavis",
    platform: "win32",
    homeDirectory: "C:\\Users\\alice",
    env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
  });
  assert.equal(winProvider.kind, "dpapi");
  assert.ok(winProvider.location.endsWith(".key.dpapi"));
});

test("fresh install stores secret in 0600 external file and only fingerprint in System Store", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-custody-"));
  try {
    const keyFile = join(dir, "config", "master.key");
    const store = createMemorySystemStore();
    const provider = createFileMasterSecretProvider(keyFile);
    attachMasterSecretProvider(store, provider);

    const first = await loadPlatformMasterSecret(store);
    assert.match(first, /^[0-9a-f]{64}$/u);

    const fileStats = await stat(keyFile);
    assert.equal(fileStats.mode & 0o777, 0o600);

    // Plaintext secret is NEVER stored in System Store; only its SHA-256 fingerprint is.
    assert.equal(await store.get("platform", "master-secret"), undefined);
    const fpRecord = await store.get("platform", "master-secret-fingerprint");
    assert.equal(fpRecord?.value, await masterSecretFingerprint(first));

    // Subsequent start returns the exact same secret.
    const second = await loadPlatformMasterSecret(store);
    assert.equal(second, first);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a reopened System Store requires its external provider and never creates a replacement key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-reopen-"));
  const filename = join(dir, "data", "system", "zelavis.sqlite");
  const provider = createFileMasterSecretProvider(join(dir, "config", "master.key"));
  let store = createLocalSqliteSystemStore({ filename });
  try {
    attachMasterSecretProvider(store, provider);
    const secret = await loadPlatformMasterSecret(store);
    await store.close();
    store = createLocalSqliteSystemStore({ filename });

    await assert.rejects(loadPlatformMasterSecret(store), (error) =>
      error instanceof MasterSecretCustodyError && error.code === "MISSING"
        && /provider/i.test(error.message) && error.message.includes("will not generate"));
    assert.equal(await store.get("platform", "master-secret"), undefined);
    assert.equal(await provider.read(), secret);

    attachMasterSecretProvider(store, provider);
    assert.equal(await loadPlatformMasterSecret(store), secret);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("refuses to start when external master secret is missing or mismatched (never silently regenerates)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-refuse-"));
  try {
    const keyFile = join(dir, "config", "master.key");
    const store = createMemorySystemStore();
    const provider = createFileMasterSecretProvider(keyFile);
    attachMasterSecretProvider(store, provider);

    const original = await loadPlatformMasterSecret(store);
    const originalFp = await masterSecretFingerprint(original);

    // Delete the key file: must refuse with MISSING and must NOT recreate the file.
    await rm(keyFile);
    await assert.rejects(
      () => loadPlatformMasterSecret(store),
      (error) => {
        assert.ok(error instanceof MasterSecretCustodyError);
        assert.equal(error.code, "MISSING");
        assert.equal(error.expectedFingerprint, originalFp);
        assert.match(error.message, /will not silently generate/i);
        return true;
      },
    );
    await assert.rejects(() => stat(keyFile), { code: "ENOENT" });

    // Write a wrong key: must refuse with MISMATCH.
    await writeFile(keyFile, `${"b".repeat(64)}\n`, { mode: 0o600 });
    await assert.rejects(
      () => loadPlatformMasterSecret(store),
      (error) => {
        assert.ok(error instanceof MasterSecretCustodyError);
        assert.equal(error.code, "MISMATCH");
        assert.equal(error.expectedFingerprint, originalFp);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("one-time seamless handover moves legacy in-store master secret to OS custody and removes plaintext", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-handover-"));
  try {
    const keyFile = join(dir, "config", "master.key");
    const store = createMemorySystemStore();
    const legacySecret = "c".repeat(64);
    await store.set("platform", "master-secret", legacySecret);

    const provider = createFileMasterSecretProvider(keyFile);
    attachMasterSecretProvider(store, provider);

    const loaded = await loadPlatformMasterSecret(store);
    assert.equal(loaded, legacySecret);

    // Plaintext removed from System Store, fingerprint stamped, key moved to external file.
    assert.equal(await store.get("platform", "master-secret"), undefined);
    assert.equal((await store.get("platform", "master-secret-fingerprint"))?.value, await masterSecretFingerprint(legacySecret));
    assert.equal((await readFile(keyFile, "utf8")).trim(), legacySecret);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("master-secret custody preserves an existing key while an older installed engine can roll back", async t => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-rollback-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createMemorySystemStore();
  const provider = createFileMasterSecretProvider(join(dir, "master.key"));
  const legacySecret = "c".repeat(64);
  await store.set("platform", "master-secret", legacySecret);

  attachMasterSecretProvider(store, provider, true);
  assert.equal(await loadPlatformMasterSecret(store), legacySecret);
  assert.equal(await provider.read(), legacySecret);
  assert.equal((await store.get("platform", "master-secret")).value, legacySecret);
  assert.equal(await loadPlatformMasterSecret(store), legacySecret);
  const rotated = "d".repeat(64);
  await rotatePlatformMasterSecret({ store, newSecret: rotated });
  assert.equal((await store.get("platform", "master-secret")).value, rotated);

  attachMasterSecretProvider(store, provider);
  assert.equal(await loadPlatformMasterSecret(store), rotated);
  assert.equal(await store.get("platform", "master-secret"), undefined);
});

test("an upgraded service keeps matching custody after restart with an installation config directory", async t => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-upgrade-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createMemorySystemStore();
  const options = {
    dataDirectory: "/var/lib/zelavis-test-upgrade",
    env: { XDG_CONFIG_HOME: join(dir, "service") },
    platform: "linux",
  };
  const installed = { ...options, configDirectory: join(dir, "etc") };
  const select = (options) => Effect.runPromise(selectNodeMasterSecretProvider(store, options));
  const original = "a".repeat(64);
  const other = "b".repeat(64);
  const serviceAccount = createNodeMasterSecretProvider(options);
  const configured = createNodeMasterSecretProvider(installed);

  assert.equal((await select(installed)).location, configured.location);
  await store.set("platform", "master-secret", original);
  assert.equal((await select(installed)).location, serviceAccount.location);
  assert.equal(await loadPlatformMasterSecret(store, await select(options)), original);
  assert.equal((await select(installed)).location, serviceAccount.location);
  assert.equal(await loadPlatformMasterSecret(store, await select(installed)), original);

  await configured.write(other);
  assert.equal(await loadPlatformMasterSecret(store, await select(installed)), original);
  const explicit = await select({ ...installed, env: { ...installed.env, ZELAVIS_MASTER_SECRET: other } });
  assert.equal(explicit.kind, "env");
  await assert.rejects(loadPlatformMasterSecret(store, explicit), { code: "MISMATCH" });

  await serviceAccount.write(other);
  await assert.rejects(loadPlatformMasterSecret(store, await select(installed)), { code: "MISMATCH" });
  await configured.write(original);
  assert.equal((await select(installed)).location, configured.location);
});

test("CLI recovery export, restore, and status round-trip with mismatch protection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-cli-"));
  try {
    const dataDir = join(dir, "data");
    const configDir = join(dir, "config");
    const recoveryFile = join(dir, "recovery.json");
    const wrongRecoveryFile = join(dir, "wrong-recovery.json");

    const store = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
    const provider = createNodeMasterSecretProvider({ dataDirectory: dataDir, configDirectory: configDir, env: {} });
    attachMasterSecretProvider(store, provider);
    const original = await loadPlatformMasterSecret(store);
    await store.close();

    // Export recovery file (mode 0600, valid payload).
    await runMasterSecretCommand(["export-recovery", "--data-dir", dataDir, "--config-dir", configDir, "--output", recoveryFile]);
    const recStat = await stat(recoveryFile);
    assert.equal(recStat.mode & 0o777, 0o600);
    const parsed = await parseMasterSecretRecoveryPayload(await readFile(recoveryFile, "utf8"));
    assert.equal(parsed.secret, original);

    // Delete external key, confirm inspect reports missing.
    await rm(join(configDir, "master.key"));
    const reopened = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
    const statusMissing = await inspectPlatformMasterSecret(reopened, provider);
    assert.equal(statusMissing.present, false);
    assert.equal(statusMissing.expectedFingerprint, parsed.fingerprint);
    await reopened.close();

    // Refuse restoring a recovery file for a different key.
    const wrongPayload = await createMasterSecretRecoveryPayload("d".repeat(64));
    await writeFile(wrongRecoveryFile, JSON.stringify(wrongPayload), { mode: 0o600 });
    await chmod(wrongRecoveryFile, 0o600);
    await assert.rejects(
      () => runMasterSecretCommand(["restore", "--data-dir", dataDir, "--config-dir", configDir, "--from", wrongRecoveryFile]),
      (error) => error instanceof MasterSecretCustodyError && error.code === "MISMATCH",
    );

    // Restore matching recovery file and verify load succeeds again.
    await runMasterSecretCommand(["restore", "--data-dir", dataDir, "--config-dir", configDir, "--from", recoveryFile]);
    const restoredStore = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
    attachMasterSecretProvider(restoredStore, provider);
    assert.equal(await loadPlatformMasterSecret(restoredStore), original);
    const statusOk = await inspectPlatformMasterSecret(restoredStore, provider);
    assert.equal(statusOk.present, true);
    assert.equal(statusOk.matchesExpected, true);
    await restoredStore.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("installer plan provisions master.key and doctor inspects custody without reading secrets", async () => {
  const files = new Map([
    ["/stage/manifest.json", JSON.stringify({ version: "2.0.0-alpha.47" })],
    ["/stage/platform/dist/cli.js", ""],
    ["/stage/runtime/node/bin/node", ""],
    ["/stage/share/zelavis.service", "[Unit]\nExecStart=/opt/zelavis/current/bin/zelavis serve\nReadWritePaths=/var/lib/zelavis\n"],
    ["/stage/share/zelavis.socket", "[Socket]\nListenStream=3000\n"],
    ["/stage/share/zelavis-agent.service", "[Unit]\nExecStart=/opt/zelavis/current/bin/zelavis agent\nReadWritePaths=/var/lib/zelavis\n"],
    ["/stage/share/zelavis-host-agent.service", "[Unit]\nExecStart=/opt/zelavis/current/bin/zelavis agent\nReadWritePaths=/var/lib/zelavis\n"],
    ["/stage/share/zelavis-update.path", "[Path]\nPathExists=/var/lib/zelavis/update/request.json\n"],
    ["/stage/share/zelavis-update.service", "[Service]\nExecStart=/opt/zelavis/current/bin/zelavis update --run\n"],
  ]);
  const paths = {
    prefix: "/opt/zelavis",
    instance: "default",
    dataDirectory: "/var/lib/zelavis",
    configDirectory: "/etc/zelavis",
    commandPath: "/usr/local/bin/zelavis",
    systemCommandPath: "/usr/local/bin/zelavis",
    systemdDirectories: ["/etc/systemd/system"],
  };
  const fakeHost = {
    exists: async (p) => files.has(p),
    read: async (p) => files.get(p),
    readlink: async () => undefined,
    which: async () => undefined,
    accountExists: async () => true,
    execute: async () => undefined,
    dataOwnership: async () => ({ active: false }),
    portAvailable: async () => true,
    portOwnedBy: async () => false,
    unitState: async () => ({ present: false, enabled: false, active: false }),
    dataOwner: async () => ({ uid: 999, expectedUid: 999 }),
    agentSupport: async () => ({ cgroupV2: true, cgroupKill: true }),
  };

  const plan = await planZelavisReleaseInstall({
    host: fakeHost,
    paths,
    source: "/stage",
    system: true,
    user: false,
  });
  assert.ok(plan.steps.some((step) => step.id === "master-secret" && step.action.kind === "master-secret" && step.action.path === "/etc/zelavis/master.key"));
  assert.ok(plan.steps.some((step) => step.id === "master-secret-owner"));

  // Doctor reports warning when master.key is absent and ok when present with matching uid.
  const reportMissing = await inspectZelavisInstallation({
    host: fakeHost,
    paths,
    installation: { kind: "packaged", path: "/opt/zelavis/current/platform/dist/cli.js", root: "/opt/zelavis" },
  });
  const missingCheck = reportMissing.checks.find((c) => c.id === "master-secret");
  assert.equal(missingCheck?.status, "warning");

  files.set("/etc/zelavis/master.key", "do-not-read-this");
  const reportPresent = await inspectZelavisInstallation({
    host: fakeHost,
    paths,
    installation: { kind: "packaged", path: "/opt/zelavis/current/platform/dist/cli.js", root: "/opt/zelavis" },
  });
  const presentCheck = reportPresent.checks.find((c) => c.id === "master-secret");
  assert.equal(presentCheck?.status, "ok");
  assert.ok(!presentCheck?.detail.includes("do-not-read-this"));
});

test("rotatePlatformMasterSecret re-encrypts System Store and Auth secrets atomically and rolls back on failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-rotate-"));
  try {
    const keyFile = join(dir, "config", "master.key");
    const store = createMemorySystemStore();
    const provider = createFileMasterSecretProvider(keyFile);
    attachMasterSecretProvider(store, provider);

    const oldSecret = await loadPlatformMasterSecret(store);

    // 1. Seed secrets across System Store namespaces
    const svcSecrets = createServiceSecrets(store, "stripe", oldSecret);
    await svcSecrets.set("webhook_secret", "whsec_live_1234567890");

    await store.set("edge-acme", "default", {
      directoryUrl: "https://acme.example/dir",
      accountUrl: "https://acme.example/acct/1",
      encryptedKey: { ...encryptSecret("acme-account-priv-key", oldSecret) },
      createdAt: new Date().toISOString(),
    });
    await store.set("edge-certificates", "certificate:example.com", {
      schemaVersion: 1,
      ref: "certificate:example.com",
      hostname: "example.com",
      sanHostnames: [],
      issuer: "manual",
      version: 1,
      certPem: "CERT",
      encryptedKey: { ...encryptSecret("cert-priv-key-pem", oldSecret) },
      expiresAt: new Date().toISOString(),
      issuedAt: new Date().toISOString(),
      status: "valid",
      updatedAt: new Date().toISOString(),
    });
    await store.set("edge.dns-connections", "cloudflare", {
      schemaVersion: 1,
      provider: "cloudflare",
      credentials: { ...encryptSecret(JSON.stringify({ apiToken: "cf-tok-999" }), `${oldSecret}\u0000edge.dns:cloudflare`) },
      revision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await store.set("registrar.connection", "current", {
      schemaVersion: 1,
      provider: "namecheap",
      sandbox: true,
      credentials: { ...encryptSecret(JSON.stringify({ apiKey: "nc-key" }), `${oldSecret}\u0000registrar.connection`) },
      revision: 1,
      updatedAt: new Date().toISOString(),
    });
    await store.set("registrar.contacts", "default", {
      schemaVersion: 1,
      encryptedContact: { ...encryptSecret(JSON.stringify({ email: "ops@example.com" }), `${oldSecret}\u0000registrar.contact`) },
      revision: 1,
      updatedAt: new Date().toISOString(),
    });
    await store.set("assistant-provider", "config", {
      provider: "openrouter",
      model: "openai/gpt-4o",
      apiKey: { ...encryptSecret("sk-or-v1-secretkey", `${oldSecret}\u0000config`) },
      updatedAt: new Date().toISOString(),
      updatedBy: "owner",
    });
    await store.set("zelavis.service-principals", "analytics", {
      schemaVersion: 1,
      accountId: "acct_1",
      permissions: ["projects.read"],
      sealed: { ...encryptSecret("zv_svc_token_abc", `${oldSecret}\u0000service-principal:analytics`) },
      approvedBy: "owner",
      approvedAt: new Date().toISOString(),
    });
    await store.set("fabric.cloud-connection.v1", "default", {
      provider: "hetzner",
      label: "prod",
      connectedAt: Date.now(),
      connectedBy: "owner",
      tokenHint: "1234",
      sealed: { ...encryptSecret("hz-cloud-token-xyz", `${oldSecret}\u0000cloud-provider-token`) },
    });
    await store.set("zelavis.email", "settings", {
      schemaVersion: 1,
      revision: 1,
      mode: "smtp",
      from: "noreply@example.com",
      linkBaseUrl: "https://example.com",
      smtp: {
        host: "smtp.example.com",
        port: 587,
        security: "starttls",
        username: "mailer",
        password: { ...encryptSecret("smtp-pass-777", `${oldSecret}\u0000zelavis.email.smtp`) },
      },
      updatedAt: new Date().toISOString(),
    });
    await store.set("zelavis.email.outbox", "000000000000001-msg1", {
      schemaVersion: 1,
      id: "msg1",
      to: "user@example.com",
      kind: "verification",
      state: "queued",
      attempts: 0,
      content: { ...encryptSecret(JSON.stringify({ subject: "Hi", text: "Code 123" }), `${oldSecret}\u0000zelavis.email.content`) },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 2. Seed Auth database secrets
    const db = await openNodeDatabase({
      directory: join(dir, "identity-shards"),
      nodeId: "local",
      shards: ["identity-0"],
      backups: false,
    });
    const authTenant = db.database.forTenant(AUTH_TENANT_ID);
    await Effect.runPromise(Effect.gen(function* () {
      yield* authTenant.documents.createCollection({ name: "keys_signingKeys", surface: "database" });
      yield* authTenant.documents.createCollection({ name: "oauthConnections_connections", surface: "database" });
      yield* authTenant.documents.createCollection({ name: "totp_totpSecrets", surface: "database" });
    }));
    await Effect.runPromise(authTenant.documents.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.insert({
          collection: "keys_signingKeys",
          id: "0123456789abcdef0123456789abcdef",
          data: {
            _id: "0123456789abcdef0123456789abcdef",
            _creationTime: Date.now(),
            kid: "k1",
            publicJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", kid: "k1", alg: "ES256", use: "sig" },
            sealedPrivateJwk: { ...encryptSecret(JSON.stringify({ d: "priv-d" }), `${oldSecret}\u0000zelavis.auth.signing`) },
            createdAt: Date.now(),
          },
        });
        yield* tx.insert({
          collection: "oauthConnections_connections",
          id: "fedcba9876543210fedcba9876543210",
          data: {
            _id: "fedcba9876543210fedcba9876543210",
            _creationTime: Date.now(),
            provider: "github",
            revision: "r1",
            clientId: "cid",
            sealedClientSecret: { ...encryptSecret("gh-oauth-secret", `${oldSecret}\u0000zelavis.auth.oauth`) },
            redirectUri: "https://example.com/cb",
            enabled: true,
            updatedAt: new Date().toISOString(),
          },
        });
        yield* tx.insert({
          collection: "totp_totpSecrets",
          id: "11112222333344445555666677778888",
          data: {
            _id: "11112222333344445555666677778888",
            _creationTime: Date.now(),
            userId: "u1",
            sealedSecret: { ...encryptSecret("JBSWY3DPEHPK3PXP", `${oldSecret}\u0000zelavis.auth.totp`) },
            algorithm: "SHA-1",
            digits: 6,
            period: 30,
            status: "active",
          },
        });
      }),
    ));

    // 3. Test rollback when provider.write fails mid-commit
    const failingProvider = {
      ...provider,
      write: async () => {
        throw new Error("Simulated custody write failure");
      },
    };
    await assert.rejects(
      () => rotatePlatformMasterSecret({ store, provider: failingProvider, authTenant }),
      /Simulated custody write failure/,
    );
    // Everything must still decrypt with oldSecret after rollback!
    assert.equal(await loadPlatformMasterSecret(store), oldSecret);
    assert.equal(await svcSecrets.get("webhook_secret"), "whsec_live_1234567890");

    // 4. Perform real rotation
    const result = await rotatePlatformMasterSecret({ store, provider, authTenant });
    assert.equal(result.previousFingerprint, await masterSecretFingerprint(oldSecret));
    assert.equal(result.rotatedStoreRecords, 11);
    assert.equal(result.rotatedAuthRecords, 3);

    const newSecret = await loadPlatformMasterSecret(store);
    assert.notEqual(newSecret, oldSecret);
    assert.equal(result.fingerprint, await masterSecretFingerprint(newSecret));

    // Verify re-encrypted secrets open under newSecret and fail under oldSecret
    const newSvcSecrets = createServiceSecrets(store, "stripe", newSecret);
    assert.equal(await newSvcSecrets.get("webhook_secret"), "whsec_live_1234567890");
    await assert.rejects(() => svcSecrets.get("webhook_secret"));

    const certRec = (await store.get("edge-certificates", "certificate:example.com")).value;
    assert.equal(decryptSecret(certRec.encryptedKey, newSecret), "cert-priv-key-pem");

    const dnsRec = (await store.get("edge.dns-connections", "cloudflare")).value;
    assert.deepEqual(JSON.parse(decryptSecret(dnsRec.credentials, `${newSecret}\u0000edge.dns:cloudflare`)), { apiToken: "cf-tok-999" });

    const smtpRec = (await store.get("zelavis.email", "settings")).value;
    assert.equal(decryptSecret(smtpRec.smtp.password, `${newSecret}\u0000zelavis.email.smtp`), "smtp-pass-777");

    const authDocs = await Effect.runPromise(authTenant.documents.transaction((tx) =>
      Effect.all([
        tx.get({ collection: "keys_signingKeys", id: "0123456789abcdef0123456789abcdef" }),
        tx.get({ collection: "oauthConnections_connections", id: "fedcba9876543210fedcba9876543210" }),
        tx.get({ collection: "totp_totpSecrets", id: "11112222333344445555666677778888" }),
      ]),
    ));
    assert.deepEqual(JSON.parse(decryptSecret(authDocs[0].data.sealedPrivateJwk, `${newSecret}\u0000zelavis.auth.signing`)), { d: "priv-d" });
    assert.equal(decryptSecret(authDocs[1].data.sealedClientSecret, `${newSecret}\u0000zelavis.auth.oauth`), "gh-oauth-secret");
    assert.equal(decryptSecret(authDocs[2].data.sealedSecret, `${newSecret}\u0000zelavis.auth.totp`), "JBSWY3DPEHPK3PXP");

    await db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI zelavis master-secret rotate re-encrypts store and writes new recovery file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zelavis-master-cli-rotate-"));
  try {
    const dataDir = join(dir, "data");
    const configDir = join(dir, "config");
    const rotatedRecovery = join(dir, "rotated-recovery.json");

    const store = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
    const provider = createNodeMasterSecretProvider({ dataDirectory: dataDir, configDirectory: configDir, env: {} });
    attachMasterSecretProvider(store, provider);
    const initialSecret = await loadPlatformMasterSecret(store);
    const svc = createServiceSecrets(store, "demo", initialSecret);
    await svc.set("api_key", "demo-secret-value");
    await store.close();

    await runMasterSecretCommand(["rotate", "--data-dir", dataDir, "--config-dir", configDir, "--output", rotatedRecovery]);

    const recoveryPayload = await parseMasterSecretRecoveryPayload(await readFile(rotatedRecovery, "utf8"));
    assert.notEqual(recoveryPayload.secret, initialSecret);

    const reopened = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
    attachMasterSecretProvider(reopened, provider);
    const activeSecret = await loadPlatformMasterSecret(reopened);
    assert.equal(activeSecret, recoveryPayload.secret);
    const rotatedSvc = createServiceSecrets(reopened, "demo", activeSecret);
    assert.equal(await rotatedSvc.get("api_key"), "demo-secret-value");
    await reopened.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
