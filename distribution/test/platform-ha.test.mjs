import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { Zelavis } from "../../packages/zelavis/dist/index.js";
import { nodeAdapter } from "../../packages/zelavis/dist/adapters/node.js";
import { createLocalSqliteSystemStore } from "../../packages/zelavis/dist/adapters/storage/_sqlite-system-store.js";
import { createFileMasterSecretProvider } from "../../packages/zelavis/dist/adapters/storage/_node-master-secret.js";
import {
  attachMasterSecretProvider,
  generateMasterSecret,
  loadPlatformMasterSecret,
  masterSecretFingerprint,
} from "../../packages/zelavis/dist/platform/master-secret.js";
import { acquireLocalDataOwnership } from "../../packages/zelavis/dist/adapters/runtime/_local-ownership.js";

import {
  DEFAULT_TEMPLATE_DIR,
  WRITABLE_PATH_OWNERS,
  preflightPlatformHaLab,
  runPlatformHaLiveMatrix,
  validatePlatformHaTemplates,
  verifyPlatformHaStartupGuard,
} from "../scripts/qualify-platform-ha.mjs";
import { EXIT_INVALID, statExists } from "../scripts/failover/lab.mjs";

const execFileAsync = promisify(execFile);
const RUNNER_PATH = resolve(new URL("../scripts/qualify-platform-ha.mjs", import.meta.url).pathname);
const OWNER = { principal: { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] } };

test("Platform HA templates and writable path ownership map pass offline validation and reject unsafe tampering", async (t) => {
  // Verify writable path ownership map separates Platform replicated state from node-local Agent state
  const byPath = new Map(WRITABLE_PATH_OWNERS.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get("<data>/system/zelavis.sqlite")?.scope, "replicated");
  assert.deepEqual(byPath.get("<data>/system/zelavis.sqlite")?.sidecars, ["-wal", "-shm"]);
  assert.equal(byPath.get("<data>/identity-database/shards/*")?.scope, "replicated");
  assert.equal(byPath.get("<data>/services-database/shards/*")?.scope, "replicated");
  assert.equal(byPath.get("<config>/master.key")?.scope, "provisioned-all-hosts");
  assert.equal(byPath.get("<agent-data>/system/zelavis.sqlite")?.scope, "node-local");
  assert.equal(byPath.get("<agent-data>/projects/*")?.scope, "node-local");

  const valid = await validatePlatformHaTemplates(DEFAULT_TEMPLATE_DIR);
  assert.equal(valid.valid, true, valid.findings.join("\n"));

  // Tamper test: enabling dual-primary or disabling STONITH must be rejected offline
  const scratch = await mkdtemp(join(tmpdir(), "zv-ha-tpl-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await cp(DEFAULT_TEMPLATE_DIR, scratch, { recursive: true });
  const drbdPath = join(scratch, "drbd-platform.res");
  const crmPath = join(scratch, "pacemaker-platform.crm");
  await writeFile(drbdPath, (await readFile(drbdPath, "utf8")).replace("allow-two-primaries no;", "allow-two-primaries yes;"));
  await writeFile(crmPath, (await readFile(crmPath, "utf8")).replace("stonith-enabled=true", "stonith-enabled=false"));

  const invalid = await validatePlatformHaTemplates(scratch);
  assert.equal(invalid.valid, false);
  assert.ok(invalid.findings.some((f) => /dual-primary/i.test(f)));
  assert.ok(invalid.findings.some((f) => /stonith-enabled=true/i.test(f)));
});

test("HA startup guard refuses missing mount, wrong installation ID, lost secret, stale disk, <2 replicas and fence timeout before creating any store", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-ha-guard-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataDir = join(root, "data");
  const configDir = join(root, "etc");
  const keyFile = join(configDir, "master.key");
  const secret = generateMasterSecret();
  const expectedFp = await masterSecretFingerprint(secret);
  const installationId = "inst-ha-alpha-01";

  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(keyFile, `${secret}\n`, { mode: 0o600 });
  await chmod(keyFile, 0o600);

  // 1. Missing mount refused BEFORE any sqlite file can be created
  const missingMount = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: false,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(missingMount.ok, false);
  assert.equal(missingMount.code, "MISSING_MOUNT");
  assert.equal(await statExists(join(dataDir, "system", "zelavis.sqlite")), false, "no fresh store created on unmounted path");

  // 2. Empty mounted directory (missing installation ID) refused before store creation
  const emptyMount = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(emptyMount.ok, false);
  assert.equal(emptyMount.code, "MISSING_INSTALLATION_ID");
  assert.equal(await statExists(join(dataDir, "system", "zelavis.sqlite")), false);

  // 3. Wrong installation ID refused
  await writeFile(join(dataDir, ".zelavis-ha-installation-id"), "inst-other-99\n", { mode: 0o600 });
  const wrongId = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(wrongId.ok, false);
  assert.equal(wrongId.code, "WRONG_INSTALLATION_ID");
  assert.equal(await statExists(join(dataDir, "system", "zelavis.sqlite")), false);

  // 4. Correct installation ID + existing store, now test lost secret, wrong secret, stale disk, <2 replicas, no quorum, fence timeout
  await writeFile(join(dataDir, ".zelavis-ha-installation-id"), `${installationId}\n`, { mode: 0o600 });
  const seedStore = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
  attachMasterSecretProvider(seedStore, createFileMasterSecretProvider(keyFile));
  await loadPlatformMasterSecret(seedStore);
  seedStore.close?.();

  const missingSecret = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: join(configDir, "missing.key"),
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(missingSecret.ok, false);
  assert.equal(missingSecret.code, "MISSING_MASTER_SECRET");

  const wrongKeyFile = join(configDir, "wrong.key");
  await writeFile(wrongKeyFile, `${generateMasterSecret()}\n`, { mode: 0o600 });
  await chmod(wrongKeyFile, 0o600);
  const wrongSecret = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: wrongKeyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(wrongSecret.ok, false);
  assert.equal(wrongSecret.code, "MASTER_SECRET_MISMATCH");

  const staleDisk = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
    diskUpToDate: false,
  });
  assert.equal(staleDisk.ok, false);
  assert.equal(staleDisk.code, "STALE_DISK");

  const degradedReplicas = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
    replicasUpToDate: 1,
  });
  assert.equal(degradedReplicas.ok, false);
  assert.equal(degradedReplicas.code, "INSUFFICIENT_REPLICAS");

  const noQuorum = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
    quorumPresent: false,
  });
  assert.equal(noQuorum.ok, false);
  assert.equal(noQuorum.code, "NO_QUORUM");

  const fenceTimeout = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
    fenceVerified: false,
  });
  assert.equal(fenceTimeout.ok, false);
  assert.equal(fenceTimeout.code, "FENCE_UNVERIFIED");

  // All gates satisfied -> allowed
  const ok = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: installationId,
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(ok.ok, true);
});

test("zelavis-ha-preflight.sh passes sh -n and enforces mount, ID, store, permissions, symlink, and master-secret fingerprint checks", async (t) => {
  const preflightScript = join(DEFAULT_TEMPLATE_DIR, "zelavis-ha-preflight.sh");
  await execFileAsync("sh", ["-n", preflightScript]);

  const root = await mkdtemp(join(tmpdir(), "zv-ha-sh-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const binDir = join(root, "bin");
  const dataDir = join(root, "data");
  const keyFile = join(root, "master.key");
  const secret = generateMasterSecret();
  const expectedFp = await masterSecretFingerprint(secret);

  await mkdir(binDir, { recursive: true, mode: 0o755 });
  await mkdir(dataDir, { recursive: true, mode: 0o700 });

  // Deterministic mountpoint stub toggled via MOCK_MOUNTED=1
  const mountStub = join(binDir, "mountpoint");
  await writeFile(mountStub, "#!/bin/sh\n[ \"${MOCK_MOUNTED:-0}\" = \"1\" ]\n", { mode: 0o755 });
  await chmod(mountStub, 0o755);

  const runScript = async (extraEnv = {}) => {
    try {
      await execFileAsync("sh", [preflightScript], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          MOCK_MOUNTED: "1",
          ZELAVIS_HA_DATA_DIR: dataDir,
          ZELAVIS_HA_INSTALLATION_ID: "inst-sh-01",
          ZELAVIS_HA_MASTER_KEY_FILE: keyFile,
          ZELAVIS_HA_MASTER_FINGERPRINT: expectedFp,
          ...extraEnv,
        },
        encoding: "utf8",
      });
      return { code: 0, stderr: "" };
    } catch (error) {
      return { code: error.code ?? 1, stderr: String(error.stderr ?? "") };
    }
  };

  // 1. Unmounted data directory refused
  const unmounted = await runScript({ MOCK_MOUNTED: "0" });
  assert.equal(unmounted.code, 1);
  assert.match(unmounted.stderr, /not a mounted volume/i);

  // 2. Missing installation ID refused
  const noId = await runScript();
  assert.equal(noId.code, 1);
  assert.match(noId.stderr, /installation ID/i);

  // 3. Wrong installation ID refused
  await writeFile(join(dataDir, ".zelavis-ha-installation-id"), "wrong-id\n", { mode: 0o600 });
  const badId = await runScript();
  assert.equal(badId.code, 1);
  assert.match(badId.stderr, /mismatch/i);

  // 4. Missing System Store refused
  await writeFile(join(dataDir, ".zelavis-ha-installation-id"), "inst-sh-01\n", { mode: 0o600 });
  const noStore = await runScript();
  assert.equal(noStore.code, 1);
  assert.match(noStore.stderr, /System Store/i);

  // 5. Symlinked master secret refused
  await mkdir(join(dataDir, "system"), { recursive: true, mode: 0o700 });
  await writeFile(join(dataDir, "system", "zelavis.sqlite"), "placeholder", { mode: 0o600 });
  const realKey = join(root, "real.key");
  await writeFile(realKey, `${secret}\n`, { mode: 0o600 });
  await chmod(realKey, 0o600);
  await symlink(realKey, keyFile);
  const symKey = await runScript();
  assert.equal(symKey.code, 1);
  assert.match(symKey.stderr, /symlinked/i);
  await rm(keyFile);

  // 6. Group/world-readable master secret refused
  await writeFile(keyFile, `${secret}\n`, { mode: 0o644 });
  await chmod(keyFile, 0o644);
  const looseKey = await runScript();
  assert.equal(looseKey.code, 1);
  assert.match(looseKey.stderr, /owner-only/i);

  // 7. Wrong master secret fingerprint refused
  await chmod(keyFile, 0o600);
  const wrongFp = await runScript({ ZELAVIS_HA_MASTER_FINGERPRINT: "0".repeat(64) });
  assert.equal(wrongFp.code, 1);
  assert.match(wrongFp.stderr, /fingerprint mismatch/i);

  // 8. All checks valid -> exit 0
  const valid = await runScript();
  assert.equal(valid.code, 0, valid.stderr);
});

test("CAS race, stale delete refusal, exclusive ownership and full Platform state preservation across handoff", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-ha-handoff-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataDir = join(root, "replicated-data");
  const configDir = join(root, "etc");
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const keyFile = join(configDir, "master.key");
  const secret = generateMasterSecret();
  await writeFile(keyFile, `${secret}\n`, { mode: 0o600 });
  await chmod(keyFile, 0o600);
  const keyProvider = () => createFileMasterSecretProvider(keyFile);

  // Start Node A as initial active Platform
  const platformA = new Zelavis({
    adapter: nodeAdapter({
      dataDirectory: dataDir,
      masterSecretProvider: keyProvider(),
      projects: false,
      terminal: false,
    }),
  });
  let closedA = false;
  t.after(async () => { if (!closedA) await platformA.close(); });

  const cfgA = await platformA.fetch(new Request("http://127.0.0.1/zelavis/api/v1/runtime/config"), OWNER);
  assert.equal(cfgA.status, 200);

  // Second concurrent owner on the same data directory MUST be refused while Node A holds the ownership lock
  await assert.rejects(
    () => acquireLocalDataOwnership(dataDir),
    /already reserved|locked|busy/i,
  );

  // Seed System Store with CAS record, writer lease, placement, and a stale version
  const storePath = join(dataDir, "system", "zelavis.sqlite");
  const storeA = createLocalSqliteSystemStore({ filename: storePath });
  t.after(() => storeA.close?.());

  const initial = await storeA.set("zelavis.db.writer-leases", "app-1", {
    partition: "app-1",
    owner: "agent-a",
    epoch: 1,
    expiresAt: Date.now() + 30_000,
    acknowledgedHead: 10,
    standby: "agent-b",
  });
  await storeA.set("fabric.project-ownership.v1", "app-1", {
    projectId: "app-1",
    nodeId: "agent-a",
    state: "active",
    epoch: 1,
  });

  // Race two CAS operations against the same observed version: exactly one winner
  const [win1, win2] = await Promise.all([
    Promise.resolve(storeA.compareAndSet("zelavis.db.writer-leases", "app-1", initial.updatedAt, {
      ...initial.value,
      owner: "agent-b",
      epoch: 2,
    }, initial.value)),
    Promise.resolve(storeA.compareAndSet("zelavis.db.writer-leases", "app-1", initial.updatedAt, {
      ...initial.value,
      owner: "agent-c",
      epoch: 2,
    }, initial.value)),
  ]);
  const winners = [win1, win2].filter(Boolean);
  assert.equal(winners.length, 1, "exactly one CAS racer may win");
  const winner = winners[0];
  assert.ok(Date.parse(winner.updatedAt) > Date.parse(initial.updatedAt), "durable version ordering advances");

  // Stale compareAndDelete using the pre-handoff version MUST be rejected
  assert.equal(
    await storeA.compareAndDelete("zelavis.db.writer-leases", "app-1", initial.updatedAt, initial.value),
    false,
    "stale delete must be rejected",
  );

  // Write installation ID marker for HA handoff
  await writeFile(join(dataDir, ".zelavis-ha-installation-id"), "inst-handoff-1\n", { mode: 0o600 });

  // Cleanly stop/fence Node A (reproducing exclusive demotion before Node B promotes)
  storeA.close?.();
  await platformA.close();
  closedA = true;

  // Verify Node B startup guard passes with the same master secret fingerprint
  const expectedFp = await masterSecretFingerprint(secret);
  const guard = await verifyPlatformHaStartupGuard({
    dataDirectory: dataDir,
    isMounted: true,
    expectedInstallationId: "inst-handoff-1",
    expectedMasterSecretFingerprint: expectedFp,
    masterSecretPath: keyFile,
    computeFingerprint: masterSecretFingerprint,
  });
  assert.equal(guard.ok, true, guard.reason);

  // Start Node B on the promoted data directory
  const platformB = new Zelavis({
    adapter: nodeAdapter({
      dataDirectory: dataDir,
      masterSecretProvider: keyProvider(),
      projects: false,
      terminal: false,
    }),
  });
  t.after(() => platformB.close());

  const cfgB = await platformB.fetch(new Request("http://127.0.0.1/zelavis/api/v1/runtime/config"), OWNER);
  assert.equal(cfgB.status, 200);

  // Verify surviving Platform retains all acknowledged authority changes & accepts a fresh conditional write
  const storeB = createLocalSqliteSystemStore({ filename: storePath });
  t.after(() => storeB.close?.());
  const observedLease = await storeB.get("zelavis.db.writer-leases", "app-1");
  assert.equal(observedLease?.value?.epoch, 2);
  assert.equal(observedLease?.value?.owner, winner.value.owner);
  const placement = await storeB.get("fabric.project-ownership.v1", "app-1");
  assert.equal(placement?.value?.nodeId, "agent-a");
  const nextWrite = await storeB.compareAndSet("zelavis.db.writer-leases", "app-1", observedLease.updatedAt, {
    ...observedLease.value,
    epoch: 3,
  }, observedLease.value);
  assert.equal(nextWrite?.value?.epoch, 3, "fresh conditional write succeeds after handoff");
});

test("clean single-host installation with HA profile disabled preserves existing startup and backups", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-standalone-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataDir = join(root, "data");
  const backupTarget = join(root, "backup-target");
  await mkdir(backupTarget, { recursive: true, mode: 0o700 });

  const zv = new Zelavis({
    adapter: nodeAdapter({
      dataDirectory: dataDir,
      projects: false,
      terminal: false,
    }),
  });
  t.after(() => zv.close());

  const cfg = await zv.fetch(new Request("http://127.0.0.1/zelavis/api/v1/runtime/config"), OWNER);
  assert.equal(cfg.status, 200);

  const created = await zv.fetch(new Request("http://127.0.0.1/zelavis/api/v1/runtime/backups/schedules", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "daily",
      cron: "0 4 * * *",
      keep: 2,
      target: { kind: "directory", path: backupTarget },
    }),
  }), OWNER);
  assert.equal(created.status, 200, await created.clone().text());

  const run = await zv.fetch(new Request("http://127.0.0.1/zelavis/api/v1/runtime/backups/schedules/daily/run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  }), OWNER);
  assert.equal(run.status, 200, await run.clone().text());
  const runBody = await run.json();
  assert.equal(runBody.status, "ok", "standalone Platform backup completed");
});

test("CLI --check without ZELAVIS_LAB_FILE exits 2 with redacted JSON and zero mutation; live matrix handles interruption cleanly", async (t) => {
  const env = { ...process.env };
  delete env.ZELAVIS_LAB_FILE;
  let exitCode = 0;
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(process.execPath, [RUNNER_PATH, "--check"], { env, encoding: "utf8" }));
  } catch (error) {
    exitCode = error.code;
    stdout = error.stdout ?? "";
  }
  assert.equal(exitCode, EXIT_INVALID);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.outcome, "blocked");
  assert.equal(parsed.cleanup, "untouched");
  assert.equal(parsed.runtime, "platform");

  // Exercise preflight + live matrix with mocked SSH & interruption without touching live hosts
  const stateDir = await mkdtemp(join(tmpdir(), "zv-ha-matrix-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const lab = {
    runId: randomUUID(),
    disposable: true,
    hosts: [
      { id: "node-a", ssh: "ha-a", machineId: "mid-a", failureDomain: "rack-a" },
      { id: "node-b", ssh: "ha-b", machineId: "mid-b", failureDomain: "rack-b" },
      { id: "node-c", ssh: "ha-c", machineId: "mid-c", failureDomain: "rack-c" },
    ],
    distinctFailureDomains: 3,
    sharedPhysicalDomains: false,
  };
  const mockSsh = async (alias, cmd) => {
    if (cmd.includes("/etc/machine-id")) return `mid-${alias.slice(-1)}`;
    if (cmd.includes("drbdadm --version")) return "DRBDADM_VERSION=9.28.0";
    if (cmd.includes("crm_mon")) return '<crm_mon><summary><cluster_options stonith-enabled="true"/></summary></crm_mon>';
    if (cmd.includes("is-enabled")) return "disabled";
    return "";
  };

  const preflight = await preflightPlatformHaLab(lab, { sshRunner: mockSsh });
  assert.equal(preflight.ok, true);

  const cleanupOrder = [];
  const interrupted = await runPlatformHaLiveMatrix(lab, {
    stateDir,
    sshRunner: mockSsh,
    installSignalHandlers: false,
    faultDriver: async (_lab, ctx) => {
      ctx.stopLoad(() => cleanupOrder.push("stop-load"));
      await ctx.recordFault("isolate-primary", "node-a", () => cleanupOrder.push("restore-partition"));
      ctx.recheckAuthority(() => { cleanupOrder.push("recheck-authority"); return true; });
      await ctx.registerResource("probe-client", () => cleanupOrder.push("close-probe"));
      ctx.abort("operator SIGINT");
      throw new Error("interrupted mid-transition");
    },
  });
  assert.equal(interrupted.outcome, "fail");
  assert.equal(interrupted.cleanup, "clean");
  assert.deepEqual(cleanupOrder, ["stop-load", "restore-partition", "recheck-authority", "close-probe"]);

  // Simulated dual-primary violation MUST fail the run
  const dualPrimary = await runPlatformHaLiveMatrix({ ...lab, runId: randomUUID() }, {
    stateDir,
    sshRunner: mockSsh,
    installSignalHandlers: false,
    faultDriver: async () => ({
      attempts: 5,
      errors: 0,
      staleSuccesses: 0,
      acknowledged: 5,
      missingAcknowledged: 0,
      dualPrimary: true,
      reason: "detected concurrent primary on node-a and node-b",
    }),
  });
  assert.equal(dualPrimary.outcome, "fail");
});
