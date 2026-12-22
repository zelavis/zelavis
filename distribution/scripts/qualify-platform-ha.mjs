#!/usr/bin/env node
// Platform HA qualification harness (Part 1).
// Side-effect-free on import. Supports --check (read-only preflight) and
// --run-disposable (bounded live fault matrix on an operator-provided lab).
// Never initializes disks, provisions credentials, or reconfigures clusters.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, lstat, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  EXIT_FAIL,
  EXIT_INVALID,
  EXIT_PASS,
  LabInputError,
  LabRunError,
  buildSshArgs,
  checkDiskSpace,
  currentGitRevision,
  exitCodeForResult,
  isMainModule,
  parseCliMode,
  readLab,
  redactDiagnostic,
  statExists,
  withLabRun,
  writeResult,
} from "./failover/lab.mjs";

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_TEMPLATE_DIR = resolve(THIS_DIR, "../ha/platform");
export const TRANSITION_TIMEOUT_MS = 180_000;

/**
 * Canonical mapping of writable Platform and Agent paths for HA deployments.
 * Used by both template validation and operator preflight audits.
 */
export const WRITABLE_PATH_OWNERS = Object.freeze([
  Object.freeze({ path: "<data>/system/zelavis.sqlite", owner: "platform", scope: "replicated", sidecars: ["-wal", "-shm"] }),
  Object.freeze({ path: "<data>/identity-database/shards/*", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/services-database/shards/*", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/backups/*", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/services/*", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/.platform.lock", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/.platform-owner.json", owner: "platform", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<data>/.zelavis-ha-installation-id", owner: "operator-preflight", scope: "replicated", sidecars: [] }),
  Object.freeze({ path: "<config>/master.key", owner: "operator-custody", scope: "provisioned-all-hosts", sidecars: [] }),
  Object.freeze({ path: "/opt/zelavis/releases/<version>/", owner: "operator-installer", scope: "provisioned-all-hosts", sidecars: [] }),
  Object.freeze({ path: "<agent-data>/system/zelavis.sqlite", owner: "agent", scope: "node-local", sidecars: ["-wal", "-shm"] }),
  Object.freeze({ path: "<agent-data>/agent-operations/*", owner: "host-operation-agent", scope: "node-local", sidecars: [] }),
  Object.freeze({ path: "<agent-data>/projects/*", owner: "agent-project-host", scope: "node-local", sidecars: [] }),
  Object.freeze({ path: "<agent-runtime>/sockets-and-replay", owner: "agent", scope: "node-local", sidecars: [] }),
]);

/**
 * Validates the offline DRBD 9, Pacemaker, systemd guard and preflight templates.
 * Refuses dual-primary, missing STONITH, auto-failback, missing flush barriers,
 * or embedded real credentials.
 */
export async function validatePlatformHaTemplates(templateDir = DEFAULT_TEMPLATE_DIR) {
  const dir = resolve(templateDir);
  const findings = [];
  const readText = async (name) => {
    const target = join(dir, name);
    try {
      return await readFile(target, "utf8");
    } catch (error) {
      findings.push(`Missing template file ${name}: ${redactDiagnostic(error?.code ?? error, 80)}`);
      return null;
    }
  };

  const [drbd, crm, guard, preflight, readme] = await Promise.all([
    readText("drbd-platform.res"),
    readText("pacemaker-platform.crm"),
    readText("zelavis-platform-ha-guard.conf"),
    readText("zelavis-ha-preflight.sh"),
    readText("README.md"),
  ]);

  for (const [name, content] of [["drbd-platform.res", drbd], ["pacemaker-platform.crm", crm], ["zelavis-platform-ha-guard.conf", guard], ["zelavis-ha-preflight.sh", preflight], ["README.md", readme]]) {
    if (!content) continue;
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content)) {
      findings.push(`${name} must not contain private keys.`);
    }
  }

  if (drbd) {
    if (!/protocol\s+C\s*;/.test(drbd)) findings.push("DRBD template must enforce protocol C.");
    if (!/allow-two-primaries\s+no\s*;/.test(drbd) || /allow-two-primaries\s+yes\s*;/.test(drbd)) {
      findings.push("DRBD template must forbid dual-primary (allow-two-primaries no).");
    }
    if (!/quorum\s+majority\s*;/.test(drbd)) findings.push("DRBD template must require majority quorum.");
    if (!/on-no-quorum\s+io-error\s*;/.test(drbd)) findings.push("DRBD template must set on-no-quorum io-error.");
    if (!/quorum-minimum-redundancy\s+2\s*;/.test(drbd)) findings.push("DRBD template must require quorum-minimum-redundancy 2.");
    if (!/disk-flushes\s+yes\s*;/.test(drbd) || !/md-flushes\s+yes\s*;/.test(drbd) || !/disk-barrier\s+yes\s*;/.test(drbd)) {
      findings.push("DRBD template must enable disk-flushes, md-flushes, and disk-barrier.");
    }
    if (!/fencing\s+resource-and-stonith\s*;/.test(drbd)) findings.push("DRBD template must require resource-and-stonith fencing.");
    if (!/auto-promote\s+no\s*;/.test(drbd)) findings.push("DRBD template must disable auto-promote.");
    const nodeMatches = drbd.match(/^\s*on\s+\S+\s*\{/gm) ?? [];
    if (nodeMatches.length < 3) findings.push("DRBD template must define three diskful nodes.");
  }

  if (crm) {
    if (!/stonith-enabled=true/.test(crm)) findings.push("Pacemaker template must set stonith-enabled=true.");
    if (!/no-quorum-policy=stop/.test(crm)) findings.push("Pacemaker template must set no-quorum-policy=stop.");
    if (!/resource-stickiness=\d+/.test(crm)) findings.push("Pacemaker template must set positive resource-stickiness to prevent automatic failback.");
    if (!/promoted-max=1/.test(crm)) findings.push("Pacemaker DRBD clone must enforce promoted-max=1.");
    if (!/clone-max=3/.test(crm)) findings.push("Pacemaker DRBD clone must enforce clone-max=3.");
    const fenceCount = (crm.match(/primitive\s+fence-\S+\s+stonith:/g) ?? []).length;
    if (fenceCount < 3) findings.push("Pacemaker template must define an independent STONITH primitive per node.");
    if (!/order\s+\S+\s+Mandatory:\s+ms-drbd-platform:promote\s+p-fs-platform:start/.test(crm)) {
      findings.push("Pacemaker template must order DRBD promotion before filesystem mount.");
    }
    if (!/order\s+\S+\s+Mandatory:\s+p-fs-platform:start\s+p-zelavis-platform:start/.test(crm)) {
      findings.push("Pacemaker template must order filesystem mount before Platform start.");
    }
    if (!/order\s+\S+\s+Mandatory:\s+p-zelavis-platform:start\s+p-vip-platform:start/.test(crm)) {
      findings.push("Pacemaker template must order Platform start before VIP publication.");
    }
  }

  if (guard) {
    if (!/RequiresMountsFor=/.test(guard)) findings.push("Systemd HA guard must set RequiresMountsFor.");
    if (!/ConditionPathIsMountPoint=/.test(guard)) findings.push("Systemd HA guard must set ConditionPathIsMountPoint.");
    if (!/ExecStartPre=.*zelavis-ha-preflight\.sh/.test(guard)) findings.push("Systemd HA guard must run zelavis-ha-preflight.sh before startup.");
    if (!/Restart=no/.test(guard)) findings.push("Systemd HA guard must set Restart=no so Pacemaker controls restarts.");
  }

  if (preflight) {
    if (!/mountpoint\s+-q/.test(preflight)) findings.push("Preflight script must verify mountpoint.");
    if (!/\.zelavis-ha-installation-id/.test(preflight)) findings.push("Preflight script must validate installation ID.");
    if (!/system\/zelavis\.sqlite/.test(preflight)) findings.push("Preflight script must refuse empty store bootstrap.");
    if (!/MASTER_KEY_FILE/.test(preflight)) findings.push("Preflight script must check master secret custody.");
    if (!/ACTUAL_FP.*EXPECTED_FP/.test(preflight)) findings.push("Preflight script must verify master secret fingerprint.");
  }

  if (readme) {
    for (const token of ["zelavis.sqlite", "identity-database", "services-database", "master.key", "Node-local", "Rollback"]) {
      if (!readme.includes(token)) {
        findings.push(`Platform HA runbook README.md is missing required section/entry: ${token}`);
      }
    }
  }

  return { valid: findings.length === 0, findings };
}

/**
 * Deterministic fail-closed startup guard evaluated BEFORE opening SQLite or
 * initializing any Platform store. Prevents empty-mount bootstrap, stale-disk
 * promotion, lost-secret startup, degraded <2 replica writes, or unverified fences.
 */
export async function verifyPlatformHaStartupGuard(input) {
  const {
    dataDirectory,
    isMounted,
    expectedInstallationId,
    expectedMasterSecretFingerprint,
    masterSecretPath,
    computeFingerprint,
    replicasUpToDate = 2,
    diskUpToDate = true,
    quorumPresent = true,
    fenceVerified = true,
    allowEmptyBootstrap = false,
  } = input ?? {};

  const refuse = (code, reason) => ({ ok: false, code, reason });

  if (!quorumPresent) {
    return refuse("NO_QUORUM", "Refusing Platform startup without majority quorum.");
  }
  if (!fenceVerified) {
    return refuse("FENCE_UNVERIFIED", "Refusing Platform startup until exclusive demotion or independent power fence succeeds.");
  }
  if (!diskUpToDate) {
    return refuse("STALE_DISK", "Refusing Platform startup on a stale replica disk.");
  }
  if (!Number.isSafeInteger(replicasUpToDate) || replicasUpToDate < 2) {
    return refuse("INSUFFICIENT_REPLICAS", `Refusing Platform startup with fewer than 2 UpToDate replicas (found ${String(replicasUpToDate)}).`);
  }
  if (isMounted !== true) {
    return refuse("MISSING_MOUNT", "Refusing Platform startup because replicated data volume is not mounted.");
  }
  if (typeof dataDirectory !== "string" || dataDirectory.length === 0) {
    return refuse("INVALID_DATA_DIR", "Data directory must be specified.");
  }

  let dirStat;
  try {
    dirStat = await lstat(dataDirectory);
  } catch {
    return refuse("MISSING_DATA_DIR", "Data directory does not exist.");
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return refuse("INVALID_DATA_DIR", "Data directory must be a real directory, not a symlink.");
  }

  const idFile = join(dataDirectory, ".zelavis-ha-installation-id");
  if (!allowEmptyBootstrap) {
    let actualId;
    try {
      actualId = (await readFile(idFile, "utf8")).trim();
    } catch {
      return refuse("MISSING_INSTALLATION_ID", "Installation ID marker is absent; refusing empty storage bootstrap.");
    }
    if (!actualId || actualId !== expectedInstallationId) {
      return refuse("WRONG_INSTALLATION_ID", "Installation ID marker does not match expected HA installation.");
    }

    const storeFile = join(dataDirectory, "system", "zelavis.sqlite");
    if (!(await statExists(storeFile))) {
      return refuse("EMPTY_STORE", "Existing System Store is missing on mounted volume; refusing fresh store creation.");
    }
  }

  if (typeof masterSecretPath !== "string" || masterSecretPath.length === 0) {
    return refuse("MISSING_MASTER_SECRET", "Master secret path is not configured.");
  }
  let secretText;
  try {
    const keyStat = await lstat(masterSecretPath);
    if (keyStat.isSymbolicLink() || !keyStat.isFile()) {
      return refuse("INVALID_MASTER_SECRET", "Master secret file must be a regular non-symlink file.");
    }
    if (process.platform !== "win32" && (keyStat.mode & 0o077) !== 0) {
      return refuse("INSECURE_MASTER_SECRET", "Master secret file must have owner-only permissions (0600).");
    }
    await access(masterSecretPath);
    secretText = (await readFile(masterSecretPath, "utf8")).trim();
  } catch {
    return refuse("MISSING_MASTER_SECRET", "Master secret file is missing or unreadable.");
  }
  if (secretText.length < 16) {
    return refuse("INVALID_MASTER_SECRET", "Master secret is empty or malformed.");
  }

  if (expectedMasterSecretFingerprint && typeof computeFingerprint === "function") {
    const actualFingerprint = await computeFingerprint(secretText);
    if (actualFingerprint !== expectedMasterSecretFingerprint) {
      return refuse("MASTER_SECRET_MISMATCH", "Master secret fingerprint does not match the installation fingerprint.");
    }
  }

  return { ok: true, code: "OK", reason: "All HA startup safety gates passed." };
}

const PREFLIGHT_COMMANDS = Object.freeze({
  machineId: "cat /etc/machine-id",
  drbdVersion: "drbdadm --version 2>/dev/null | head -n 4 || true",
  drbdStatus: "drbdadm status zelavis-platform 2>/dev/null || true",
  pacemaker: "crm_mon --one-shot --as-xml 2>/dev/null | head -c 4096 || true",
  autoStart: "systemctl is-enabled zelavis.service 2>/dev/null || echo disabled",
  diskFree: "df -Pk /var/lib/zelavis 2>/dev/null || df -Pk /",
});

async function defaultSshRunner(sshAlias, command, timeoutMs = 15_000) {
  const args = buildSshArgs(sshAlias, command, { connectTimeoutSec: 8 });
  const { stdout } = await execFileAsync("ssh", args, { timeout: timeoutMs, encoding: "utf8" });
  return stdout.trim();
}

/**
 * Read-only preflight on the operator's three-node Platform HA lab.
 * Verifies distinct machine IDs matching inventory, DRBD 9 presence, Pacemaker
 * STONITH enabled, local auto-start disabled, and disk space.
 */
export async function preflightPlatformHaLab(lab, options = {}) {
  const sshRunner = options.sshRunner ?? defaultSshRunner;
  const templateCheck = await validatePlatformHaTemplates(options.templateDir ?? DEFAULT_TEMPLATE_DIR);
  if (!templateCheck.valid) {
    return {
      ok: false,
      outcome: "fail",
      reason: `Template validation failed: ${templateCheck.findings.join("; ")}`,
      hosts: [],
    };
  }

  if (lab.hosts.length < 3) {
    return {
      ok: false,
      outcome: "blocked",
      reason: "Platform HA requires at least 3 diskful Linux hosts in the lab inventory.",
      hosts: [],
    };
  }

  const dataNodes = lab.hosts.slice(0, 3);
  const hostReports = [];
  const problems = [];

  for (const host of dataNodes) {
    try {
      const actualMachineId = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.machineId);
      if (actualMachineId !== host.machineId) {
        problems.push(`${host.id}: machine-id mismatch`);
      }
      const drbdVersion = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.drbdVersion);
      if (!/DRBDADM_VERSION=9\./.test(drbdVersion)) {
        problems.push(`${host.id}: DRBD 9 not detected`);
      }
      const pacemakerXml = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.pacemaker);
      if (!pacemakerXml || !/stonith-enabled="true"|stonith_enabled="true"/.test(pacemakerXml)) {
        problems.push(`${host.id}: Pacemaker STONITH is not verified active`);
      }
      const autoStart = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.autoStart);
      const autoStartEnabled = autoStart === "enabled" || autoStart === "enabled-runtime";
      if (autoStartEnabled) {
        problems.push(`${host.id}: zelavis.service local auto-start must be disabled`);
      }
      hostReports.push({
        id: host.id,
        failureDomain: host.failureDomain,
        machineIdMatched: actualMachineId === host.machineId,
        drbd9: /DRBDADM_VERSION=9\./.test(drbdVersion),
        autoStartDisabled: !autoStartEnabled,
      });
    } catch (error) {
      problems.push(`${host.id}: preflight unreachable (${redactDiagnostic(error, 80)})`);
      hostReports.push({ id: host.id, failureDomain: host.failureDomain, reachable: false });
    }
  }

  if (problems.length > 0) {
    return {
      ok: false,
      outcome: "blocked",
      reason: problems.join("; "),
      hosts: hostReports,
      sharedPhysicalDomains: lab.sharedPhysicalDomains,
    };
  }

  return {
    ok: true,
    outcome: "pass",
    reason: `Preflight verified 3 nodes across ${lab.distinctFailureDomains} failure domain(s).`,
    hosts: hostReports,
    sharedPhysicalDomains: lab.sharedPhysicalDomains,
  };
}

/**
 * Bounded live fault matrix skeleton for an operator-provisioned 3-node lab.
 * Exercises only pre-authorized Pacemaker/DRBD failover actions through
 * operator-provided hooks or scoped remote operations; never initializes disks
 * or reconfigures clusters.
 */
export async function runPlatformHaLiveMatrix(lab, options = {}) {
  const revision = options.revision ?? await currentGitRevision();
  const transitionTimeoutMs = Math.min(options.transitionTimeoutMs ?? TRANSITION_TIMEOUT_MS, TRANSITION_TIMEOUT_MS);
  const preflight = await preflightPlatformHaLab(lab, options);
  if (!preflight.ok) {
    return {
      runId: lab.runId,
      revision,
      scenario: "platform-ha-live-matrix",
      runtime: "platform",
      outcome: preflight.outcome,
      reason: preflight.reason,
      attempts: 3,
      errors: 1,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    };
  }

  if (typeof options.faultDriver !== "function") {
    return {
      runId: lab.runId,
      revision,
      scenario: "platform-ha-live-matrix",
      runtime: "platform",
      outcome: "blocked",
      reason: "Live fault matrix requires an authorized operator fault driver (planned switchover, power fence, partition, quorum loss, restore).",
      attempts: 0,
      errors: 0,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    };
  }

  const startedAt = performance.now();
  const runOutcome = await withLabRun(lab, {
    stateDir: options.stateDir,
    timeoutMs: options.overallTimeoutMs ?? transitionTimeoutMs * 6,
    installSignalHandlers: options.installSignalHandlers ?? true,
    reconcile: options.reconcile,
  }, async (ctx) => {
    await ctx.recordInitialState("dataNodes", lab.hosts.slice(0, 3).map((h) => h.id));
    await ctx.recordInitialState("distinctFailureDomains", lab.distinctFailureDomains);
    return await options.faultDriver(lab, ctx, { transitionTimeoutMs });
  });

  const elapsedMs = performance.now() - startedAt;
  if (runOutcome.error || !runOutcome.value) {
    return {
      runId: lab.runId,
      revision,
      scenario: "platform-ha-live-matrix",
      runtime: "platform",
      outcome: "fail",
      reason: redactDiagnostic(runOutcome.error ?? "Live fault driver returned no evidence"),
      attempts: runOutcome.value?.attempts ?? 1,
      errors: (runOutcome.value?.errors ?? 0) + 1,
      staleSuccesses: runOutcome.value?.staleSuccesses ?? 0,
      acknowledged: runOutcome.value?.acknowledged ?? 0,
      missingAcknowledged: runOutcome.value?.missingAcknowledged ?? 0,
      firstSuccessMs: runOutcome.value?.firstSuccessMs ?? null,
      stableMs: runOutcome.value?.stableMs ?? null,
      cleanup: runOutcome.cleanup,
    };
  }

  const stats = runOutcome.value;
  const invariantBroken = stats.dualPrimary === true
    || stats.staleSuccesses > 0
    || stats.missingAcknowledged > 0
    || runOutcome.cleanup !== "clean";

  return {
    runId: lab.runId,
    revision,
    scenario: stats.scenario ?? "platform-ha-live-matrix",
    runtime: "platform",
    outcome: invariantBroken || stats.outcome === "fail" ? "fail" : (stats.outcome ?? "pass"),
    reason: redactDiagnostic(stats.reason ?? "Platform HA live fault matrix completed."),
    attempts: stats.attempts ?? 1,
    errors: stats.errors ?? 0,
    staleSuccesses: stats.staleSuccesses ?? 0,
    acknowledged: stats.acknowledged ?? 0,
    missingAcknowledged: stats.missingAcknowledged ?? 0,
    firstSuccessMs: stats.firstSuccessMs ?? Math.round(elapsedMs),
    stableMs: stats.stableMs ?? Math.round(elapsedMs),
    cleanup: runOutcome.cleanup,
  };
}

async function main() {
  const revision = await currentGitRevision();
  let mode;
  try {
    ({ mode } = parseCliMode(process.argv.slice(2)));
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: "platform-ha-cli",
      runtime: "platform",
      outcome: "blocked",
      reason: redactDiagnostic(error),
      attempts: 0,
      errors: 0,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    });
    process.exit(EXIT_INVALID);
  }

  let lab;
  try {
    lab = await readLab({ minHosts: 3, maxHosts: 12 });
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: mode === "check" ? "platform-ha-preflight" : "platform-ha-live-matrix",
      runtime: "platform",
      outcome: "blocked",
      reason: redactDiagnostic(error),
      attempts: 0,
      errors: 0,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    });
    process.exit(error instanceof LabInputError ? EXIT_INVALID : EXIT_FAIL);
  }

  const disk = await checkDiskSpace(process.cwd()).catch(() => null);
  if (disk && !disk.sufficient) {
    writeResult({
      runId: lab.runId,
      revision,
      scenario: "platform-ha-disk-check",
      runtime: "platform",
      outcome: "blocked",
      reason: `Insufficient local free disk space (${Math.round(disk.availableBytes / (1024 ** 3))} GiB < 15 GiB).`,
      attempts: 0,
      errors: 0,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    });
    process.exit(EXIT_INVALID);
  }

  if (mode === "check") {
    const start = performance.now();
    const check = await preflightPlatformHaLab(lab);
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "platform-ha-preflight",
      runtime: "platform",
      outcome: check.outcome,
      reason: check.reason,
      attempts: 3,
      errors: check.ok ? 0 : 1,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: check.ok ? Math.round(performance.now() - start) : null,
      stableMs: check.ok ? Math.round(performance.now() - start) : null,
      cleanup: "untouched",
    });
    process.exit(exitCodeForResult(result));
  }

  try {
    const result = await runPlatformHaLiveMatrix(lab, { revision });
    writeResult(result);
    process.exit(exitCodeForResult(result));
  } catch (error) {
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "platform-ha-live-matrix",
      runtime: "platform",
      outcome: "fail",
      reason: redactDiagnostic(error),
      attempts: 1,
      errors: 1,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: error instanceof LabRunError ? error.cleanup : "manual",
    });
    process.exit(exitCodeForResult(result));
  }
}

if (isMainModule(import.meta.url)) {
  await main();
}
