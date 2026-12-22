#!/usr/bin/env node
// Multi-host App writer failover qualification harness (Part 2).
// Side-effect-free on import. Supports --check (read-only preflight) and
// --run-disposable (bounded live fault matrix on an operator-provided lab).
// Exercises the existing lease-guarded Project path across distinct remote
// Agents (host 0 = Agent A, host 1 = Agent B, host 2 = initial Platform C).
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

import {
  EXIT_FAIL,
  EXIT_INVALID,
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
  withLabRun,
  writeResult,
} from "./failover/lab.mjs";

const execFileAsync = promisify(execFile);

export const CONVERGENCE_TIMEOUT_MS = 180_000;
export const DEFAULT_WRITER_LEASE_TTL_MS = 30_000;
export const EXPECTED_LEASE_ERROR_TAGS = Object.freeze([
  "LeaseStillHeld",
  "FollowerBehind",
  "NotDesignatedStandby",
  "NoWriterLease",
  "StoreError",
  "WriterFenced",
]);

/**
 * Independent durable-style write ledger separating attempted writes, confirmed
 * acknowledgments, uncertain (timed-out / interrupted) outcomes, and explicit
 * client-visible refusals. Never stores raw payloads in summaries; only hashes.
 */
export class WriterAuditLedger {
  constructor() {
    this.attempted = new Map();
    this.acknowledged = new Map();
    this.uncertain = new Map();
    this.refused = new Map();
  }

  static hashPayload(payload) {
    const canonical = typeof payload === "string" ? payload : JSON.stringify(payload);
    return createHash("sha256").update(canonical).digest("hex");
  }

  recordAttempt(id, payload, epoch = null) {
    const entry = {
      id: String(id),
      hash: WriterAuditLedger.hashPayload(payload),
      epoch,
      atMs: Math.round(performance.now()),
    };
    this.attempted.set(entry.id, entry);
    return entry;
  }

  recordAck(id, payload, epoch = null) {
    const entry = {
      id: String(id),
      hash: WriterAuditLedger.hashPayload(payload),
      epoch,
      atMs: Math.round(performance.now()),
    };
    this.attempted.set(entry.id, entry);
    this.acknowledged.set(entry.id, entry);
    this.uncertain.delete(entry.id);
    this.refused.delete(entry.id);
    return entry;
  }

  recordUncertain(id, payload, reason) {
    const entry = {
      id: String(id),
      hash: WriterAuditLedger.hashPayload(payload),
      reason: redactDiagnostic(reason, 160),
      atMs: Math.round(performance.now()),
    };
    this.attempted.set(entry.id, entry);
    if (!this.acknowledged.has(entry.id)) {
      this.uncertain.set(entry.id, entry);
    }
    return entry;
  }

  recordRefused(id, payload, reason) {
    const entry = {
      id: String(id),
      hash: WriterAuditLedger.hashPayload(payload),
      reason: redactDiagnostic(reason, 160),
      atMs: Math.round(performance.now()),
    };
    this.attempted.set(entry.id, entry);
    if (!this.acknowledged.has(entry.id)) {
      this.refused.set(entry.id, entry);
    }
    return entry;
  }

  /**
   * Reconciles observed documents (Map<id, payload>) against acknowledged writes.
   * Any missing or content-mismatched acknowledged write fails the safety gate.
   * Uncertain writes may validly be present or absent, and are reported separately.
   */
  verify(observedById) {
    const missingAcknowledged = [];
    const mismatchedAcknowledged = [];
    const unexpectedRefusedPresent = [];
    const uncertainPresent = [];
    const uncertainAbsent = [];

    for (const [id, expected] of this.acknowledged) {
      if (!observedById.has(id)) {
        missingAcknowledged.push(id);
        continue;
      }
      const actualHash = WriterAuditLedger.hashPayload(observedById.get(id));
      if (actualHash !== expected.hash) {
        mismatchedAcknowledged.push(id);
      }
    }
    for (const [id] of this.refused) {
      if (observedById.has(id)) {
        unexpectedRefusedPresent.push(id);
      }
    }
    for (const [id] of this.uncertain) {
      if (observedById.has(id)) uncertainPresent.push(id);
      else uncertainAbsent.push(id);
    }

    return {
      ok: missingAcknowledged.length === 0 && mismatchedAcknowledged.length === 0 && unexpectedRefusedPresent.length === 0,
      attemptedCount: this.attempted.size,
      acknowledgedCount: this.acknowledged.size,
      refusedCount: this.refused.size,
      uncertainCount: this.uncertain.size,
      missingAcknowledged,
      mismatchedAcknowledged,
      unexpectedRefusedPresent,
      uncertainPresent,
      uncertainAbsent,
    };
  }
}

/**
 * Audits clock skew and maximum in-flight commit duration against the writer
 * lease safety margin (floor(ttlMillis / 5)). If skew + commit pause can exceed
 * the margin, positive host fencing is required before promotion.
 */
export function auditWriterClockSafety({
  ttlMillis = DEFAULT_WRITER_LEASE_TTL_MS,
  maxClockSkewMs = 250,
  maxInFlightCommitMs = 1_000,
  positiveHostFencing = false,
} = {}) {
  const marginMs = Math.max(1, Math.floor(ttlMillis / 5));
  const combinedRiskMs = maxClockSkewMs + maxInFlightCommitMs;
  const withinMargin = combinedRiskMs < marginMs;
  const safe = withinMargin || positiveHostFencing === true;
  return {
    ttlMillis,
    marginMs,
    maxClockSkewMs,
    maxInFlightCommitMs,
    withinMargin,
    requiresPositiveHostFencing: !withinMargin,
    safe,
    reason: safe
      ? (withinMargin
        ? `Clock skew + commit bound (${combinedRiskMs} ms) fits inside writer lease margin (${marginMs} ms).`
        : `Clock/pause risk (${combinedRiskMs} ms >= ${marginMs} ms) mitigated by positive host fencing.`)
      : `Unsafe clock/commit assumption (${combinedRiskMs} ms >= margin ${marginMs} ms) without positive host fencing.`,
  };
}

/**
 * Redacts trial evidence so logs and JSON summaries never leak document
 * payloads, lease capability tokens, or private keys.
 */
export function summarizeWriterTrial(trial) {
  return {
    partitionHeads: trial.partitionHeads ?? {},
    ownerBefore: trial.ownerBefore ?? null,
    epochBefore: trial.epochBefore ?? 0,
    ownerAfter: trial.ownerAfter ?? null,
    epochAfter: trial.epochAfter ?? 0,
    lostPositions: trial.lostPositions ?? 0,
    placementEpoch: trial.placementEpoch ?? 0,
    gatewayRecoveryMs: trial.gatewayRecoveryMs ?? null,
    firstNewWriteMs: trial.firstNewWriteMs ?? null,
    electionMs: trial.electionMs ?? null,
    platformRecoveryMs: trial.platformRecoveryMs ?? null,
    note: redactDiagnostic(trial.note ?? "", 256),
  };
}

const PREFLIGHT_COMMANDS = Object.freeze({
  machineId: "cat /etc/machine-id",
  clockSync: "timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown",
  agentPresence: "test -x /opt/zelavis/current/runtime/node/bin/node && echo ok || echo missing",
});

async function defaultSshRunner(sshAlias, command, timeoutMs = 15_000) {
  const args = buildSshArgs(sshAlias, command, { connectTimeoutSec: 8 });
  const { stdout } = await execFileAsync("ssh", args, { timeout: timeoutMs, encoding: "utf8" });
  return stdout.trim();
}

export async function preflightWriterHostsLab(lab, options = {}) {
  const sshRunner = options.sshRunner ?? defaultSshRunner;
  if (lab.hosts.length < 3) {
    return {
      ok: false,
      outcome: "blocked",
      reason: "Writer failover requires at least 3 hosts in order: Agent A, Agent B, initial Platform C.",
      roles: {},
    };
  }
  const [agentA, agentB, platformC] = lab.hosts;
  const problems = [];
  const hostChecks = [];

  for (const [role, host] of [["agentA", agentA], ["agentB", agentB], ["platformC", platformC]]) {
    try {
      const actualMachineId = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.machineId);
      if (actualMachineId !== host.machineId) {
        problems.push(`${role}(${host.id}): machine-id mismatch`);
      }
      const ntp = await sshRunner(host.ssh, PREFLIGHT_COMMANDS.clockSync);
      hostChecks.push({
        role,
        id: host.id,
        failureDomain: host.failureDomain,
        machineIdMatched: actualMachineId === host.machineId,
        ntpSynchronized: ntp === "yes",
      });
    } catch (error) {
      problems.push(`${role}(${host.id}): unreachable (${redactDiagnostic(error, 80)})`);
      hostChecks.push({ role, id: host.id, failureDomain: host.failureDomain, reachable: false });
    }
  }

  if (problems.length > 0) {
    return {
      ok: false,
      outcome: "blocked",
      reason: problems.join("; "),
      roles: { agentA: agentA.id, agentB: agentB.id, platformC: platformC.id },
      hosts: hostChecks,
      sharedPhysicalDomains: lab.sharedPhysicalDomains,
    };
  }

  return {
    ok: true,
    outcome: "pass",
    reason: `Preflight verified Agent A (${agentA.id}), Agent B (${agentB.id}), and Platform C (${platformC.id}) across ${lab.distinctFailureDomains} failure domain(s).`,
    roles: { agentA: agentA.id, agentB: agentB.id, platformC: platformC.id },
    hosts: hostChecks,
    sharedPhysicalDomains: lab.sharedPhysicalDomains,
  };
}

export async function runWriterHostsLiveMatrix(lab, options = {}) {
  const revision = options.revision ?? await currentGitRevision();
  const convergenceTimeoutMs = Math.min(options.convergenceTimeoutMs ?? CONVERGENCE_TIMEOUT_MS, CONVERGENCE_TIMEOUT_MS);
  const preflight = await preflightWriterHostsLab(lab, options);
  if (!preflight.ok) {
    return {
      runId: lab.runId,
      revision,
      scenario: "writer-hosts-live-matrix",
      runtime: "app",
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
      scenario: "writer-hosts-live-matrix",
      runtime: "app",
      outcome: "blocked",
      reason: "Live writer failover matrix requires an authorized operator fault driver across pinned multi-host Agents.",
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
    timeoutMs: options.overallTimeoutMs ?? convergenceTimeoutMs * 4,
    installSignalHandlers: options.installSignalHandlers ?? true,
    reconcile: options.reconcile,
  }, async (ctx) => {
    await ctx.recordInitialState("roles", preflight.roles);
    await ctx.recordInitialState("distinctFailureDomains", lab.distinctFailureDomains);
    return await options.faultDriver(lab, ctx, { convergenceTimeoutMs });
  });

  const elapsedMs = performance.now() - startedAt;
  if (runOutcome.error || !runOutcome.value) {
    return {
      runId: lab.runId,
      revision,
      scenario: "writer-hosts-live-matrix",
      runtime: "app",
      outcome: "fail",
      reason: redactDiagnostic(runOutcome.error ?? "Writer live fault driver returned no evidence"),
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
  const violated = (stats.lostPositions ?? 0) > 0
    || (stats.staleSuccesses ?? 0) > 0
    || (stats.missingAcknowledged ?? 0) > 0
    || runOutcome.cleanup !== "clean";

  return {
    runId: lab.runId,
    revision,
    scenario: stats.scenario ?? "writer-hosts-live-matrix",
    runtime: "app",
    outcome: violated || stats.outcome === "fail" ? "fail" : (stats.outcome ?? "pass"),
    reason: redactDiagnostic(stats.reason ?? "Writer failover matrix completed."),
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
      scenario: "writer-hosts-cli",
      runtime: "app",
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
      scenario: mode === "check" ? "writer-hosts-preflight" : "writer-hosts-live-matrix",
      runtime: "app",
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
      scenario: "writer-hosts-disk-check",
      runtime: "app",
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
    const check = await preflightWriterHostsLab(lab);
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "writer-hosts-preflight",
      runtime: "app",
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
    const result = await runWriterHostsLiveMatrix(lab, { revision });
    writeResult(result);
    process.exit(exitCodeForResult(result));
  } catch (error) {
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "writer-hosts-live-matrix",
      runtime: "app",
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
