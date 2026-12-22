#!/usr/bin/env node
// Public HTTPS redundant ingress qualification harness (Part 3).
// Side-effect-free on import. Supports --check (read-only preflight) and
// --run-disposable (bounded live fault matrix on an operator-provided lab).
// Uses real public HTTPS origins and external observers outside the serving set;
// never uses curl --resolve, hosts-file overrides, or disabled TLS verification.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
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
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_INGRESS_TEMPLATE_DIR = resolve(THIS_DIR, "../ha/ingress");

export const ALLOWED_LEASE_MS = Object.freeze([2000, 3000, 5000, 10000]);
export const DEFAULT_LEASE_MS = 3000;
export const RECOVERY_CAP_MS = 120_000;
export const PROBE_MAX_HZ = 10;

export const PUBLIC_INGRESS_TARGETS = Object.freeze({
  defaultLeaseMs: 3000,
  minTrialsPerCase: 20,
  probeHz: 10,
  sustainedDurationMinutes: 30,
  sustainedLoadFraction: 0.6,
  burstLoadFraction: 0.85,
  p95IngressOrFrontendLossMs: 2000,
  p95CoordinatorLossMs: 6000,
  recoveryCapMs: RECOVERY_CAP_MS,
});

export const INGRESS_MATRIX_SCENARIOS = Object.freeze([
  "zero-fault-control",
  "preferred-ingress-loss",
  "coordinator-plus-voter-loss",
  "frontend-loss",
  "isolated-live-listener",
  "two-voters-down",
  "restored-majority",
  "healed-old-owner",
]);

export function validateLeaseMs(ms = DEFAULT_LEASE_MS) {
  const numeric = typeof ms === "string" ? Number(ms) : ms;
  if (!ALLOWED_LEASE_MS.includes(numeric)) {
    throw new LabInputError(`Invalid replicated HTTP leaseMs (${String(ms)}); allowed: ${ALLOWED_LEASE_MS.join(", ")}.`);
  }
  return numeric;
}

/**
 * Validates the offline HAProxy TCP-passthrough template, operator ingress
 * reference service, and runbook in distribution/ha/ingress/.
 */
export async function validatePublicIngressTemplates(templateDir = DEFAULT_INGRESS_TEMPLATE_DIR) {
  const dir = resolve(templateDir);
  const findings = [];
  const readText = async (name) => {
    try {
      return await readFile(join(dir, name), "utf8");
    } catch (error) {
      findings.push(`Missing ingress template ${name}: ${redactDiagnostic(error?.code ?? error, 80)}`);
      return null;
    }
  };

  const [haproxy, service, readme] = await Promise.all([
    readText("haproxy-public.cfg"),
    readText("ingress-service-example.mjs"),
    readText("README.md"),
  ]);

  for (const [name, content] of [["haproxy-public.cfg", haproxy], ["ingress-service-example.mjs", service], ["README.md", readme]]) {
    if (!content) continue;
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content)) {
      findings.push(`${name} must not contain private keys.`);
    }
  }

  if (haproxy) {
    const activeLines = haproxy
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    if (!/^\s*mode\s+tcp\b/m.test(activeLines)) findings.push("HAProxy template must use mode tcp for end-to-end TLS passthrough.");
    if (!/^\s*retries\s+0\b/m.test(activeLines) || /^\s*retries\s+[1-9]\d*\b/m.test(activeLines)) {
      findings.push("HAProxy template must set retries 0 to prevent non-idempotent POST replay.");
    }
    if (!/^\s*http-check\s+expect\s+status\s+204\b/m.test(activeLines)) findings.push("HAProxy template must require HTTP 204 on private readiness checks.");
    if (!/verify\s+required/.test(activeLines) || !/check-ssl/.test(activeLines) || !/check-sni/.test(activeLines)) {
      findings.push("HAProxy template must enforce verified TLS with SNI on readiness probes.");
    }
    const serverLines = activeLines.match(/^\s*server\s+\S+/gm) ?? [];
    if (serverLines.length < 3) findings.push("HAProxy template must configure 3 ingress backends.");
  }

  if (service) {
    if (!/createReplicatedHttpPoolWitness/.test(service)) findings.push("Reference ingress must compose createReplicatedHttpPoolWitness.");
    if (/zelavis\/adapters\/network\//.test(service)) findings.push("Reference ingress must import only public zelavis exports.");
    if (!/\/_qualification\/ready/.test(service) || !/204/.test(service) || !/503/.test(service)) {
      findings.push("Reference ingress must serve /_qualification/ready returning 204 on healthy owner and 503 on uncertainty.");
    }
    if (!/readinessServer/.test(service) || !/siteServer/.test(service)) {
      findings.push("Reference ingress must separate the private readiness listener from the public site listener.");
    }
    if (!/rotateSiteTls/.test(service) || !/drainAndClose/.test(service)) {
      findings.push("Reference ingress must provide explicit TLS rotation and drain-before-close helpers.");
    }
  }

  if (readme) {
    for (const token of ["3000 ms", "2000 ms", "retries 0", "204", "503", "Rollback"]) {
      if (!readme.includes(token)) {
        findings.push(`Ingress runbook README.md is missing required guidance: ${token}`);
      }
    }
  }

  return { valid: findings.length === 0, findings };
}

/**
 * Private readiness probe handler matching createReplicatedHttpPoolWitness
 * semantics: returns 204 ONLY when a bounded witness.current() call yields an
 * active owner; returns 503 on timeout, minority, error, or non-active state;
 * exposes zero owner metadata or administrative paths.
 */
export function createPrivateReadinessHandler(witness, { timeoutMs = 1500 } = {}) {
  return async (req, res) => {
    if (req.method !== "GET" || req.url !== "/_qualification/ready") {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const timer = AbortSignal.timeout(timeoutMs);
    try {
      const owner = await Promise.race([
        Promise.resolve(witness.current()),
        new Promise((_, reject) => {
          timer.addEventListener("abort", () => reject(new Error("readiness probe timed out")), { once: true });
        }),
      ]);
      const healthy = owner?.state === "active";
      res.writeHead(healthy ? 204 : 503, { "cache-control": "no-store" }).end();
    } catch {
      res.writeHead(503, { "cache-control": "no-store" }).end();
    }
  };
}

/**
 * Analyzes a single monotonic observer timeline (tolerant of out-of-order
 * delivery). Measures recovery from faultRequestedMs through first verified
 * replacement response and ten consecutive successes, detects stale-epoch
 * successes, and grades against recoveryCapMs.
 */
export function analyzeObserverTimeline(events, {
  faultRequestedMs,
  faultConfirmedMs = null,
  expectedEpochAfter = null,
  oldEpoch = null,
  recoveryCapMs = RECOVERY_CAP_MS,
  consecutiveRequired = 10,
} = {}) {
  if (!Array.isArray(events)) {
    throw new LabInputError("events must be an array.");
  }
  const sorted = [...events]
    .filter((event) => event && typeof event.atMs === "number" && Number.isFinite(event.atMs) && event.atMs >= 0)
    .sort((a, b) => a.atMs - b.atMs);

  let lastGoodMs = null;
  let firstSuccessMs = null;
  let stableMs = null;
  let fullRedundancyRestoredMs = null;
  let consecutive = 0;
  let attempts = 0;
  let errors = 0;
  let timeouts = 0;
  let staleSuccesses = 0;
  let unplannedPromotions = 0;
  const statusDistribution = {};

  let epochSeenBeforeFault = oldEpoch;

  for (const event of sorted) {
    attempts += 1;
    const statusKey = event.timedOut ? "timeout" : String(event.status ?? "error");
    statusDistribution[statusKey] = (statusDistribution[statusKey] ?? 0) + 1;

    if (event.timedOut) timeouts += 1;

    const isSuccess = event.status === 200 && !event.timedOut && !event.error;
    if (!isSuccess) errors += 1;

    if (faultRequestedMs === undefined || event.atMs < faultRequestedMs) {
      if (isSuccess) {
        lastGoodMs = event.atMs;
        if (epochSeenBeforeFault === null && typeof event.epoch === "number") {
          epochSeenBeforeFault = event.epoch;
        } else if (
          epochSeenBeforeFault !== null
          && typeof event.epoch === "number"
          && event.epoch > epochSeenBeforeFault
        ) {
          unplannedPromotions += 1;
        }
      }
      continue;
    }

    // After faultRequestedMs:
    if (isSuccess && expectedEpochAfter !== null && typeof event.epoch === "number" && event.epoch < expectedEpochAfter) {
      staleSuccesses += 1;
      consecutive = 0;
      continue;
    }

    const verifiedReplacement = isSuccess
      && (expectedEpochAfter === null || event.epoch === undefined || event.epoch >= expectedEpochAfter);

    if (verifiedReplacement) {
      const elapsed = event.atMs - faultRequestedMs;
      if (firstSuccessMs === null) {
        firstSuccessMs = elapsed;
      }
      consecutive += 1;
      if (stableMs === null && consecutive >= consecutiveRequired) {
        stableMs = elapsed;
      }
      if (event.fullRedundancy === true && fullRedundancyRestoredMs === null) {
        fullRedundancyRestoredMs = elapsed;
      }
    } else {
      consecutive = 0;
    }
  }

  const exceededCap = firstSuccessMs === null || firstSuccessMs > recoveryCapMs;
  return {
    attempts,
    errors,
    timeouts,
    staleSuccesses,
    unplannedPromotions,
    lastGoodMs,
    faultRequestedMs: faultRequestedMs ?? null,
    faultConfirmedMs,
    firstSuccessMs: firstSuccessMs === null ? null : Math.round(firstSuccessMs),
    stableMs: stableMs === null ? null : Math.round(stableMs),
    fullRedundancyRestoredMs: fullRedundancyRestoredMs === null ? null : Math.round(fullRedundancyRestoredMs),
    exceededCap,
    statusDistribution,
    safe: staleSuccesses === 0 && unplannedPromotions === 0,
  };
}

/**
 * Computes p50, p95, max, sampleCount, and timeoutCount across independent
 * trials, counting timeouts/missing recoveries as misses against the target.
 */
export function summarizeTimingDistribution(trials, targetP95Ms, recoveryCapMs = RECOVERY_CAP_MS) {
  if (!Array.isArray(trials) || trials.length === 0) {
    return {
      sampleCount: 0,
      timeoutCount: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      targetP95Ms,
      passedTarget: false,
      meetsMinSamples: false,
    };
  }

  let timeoutCount = 0;
  let staleTotal = 0;
  const effectiveSamples = [];

  for (const trial of trials) {
    staleTotal += trial.staleSuccesses ?? 0;
    if (trial.firstSuccessMs === null || trial.firstSuccessMs === undefined || trial.firstSuccessMs > recoveryCapMs) {
      timeoutCount += 1;
      // Count timeouts as misses above the cap so percentiles never hide failures.
      effectiveSamples.push(recoveryCapMs + 1);
    } else {
      effectiveSamples.push(trial.firstSuccessMs);
    }
  }

  effectiveSamples.sort((a, b) => a - b);
  const percentile = (p) => {
    const idx = Math.min(effectiveSamples.length - 1, Math.max(0, Math.ceil((p / 100) * effectiveSamples.length) - 1));
    return Math.round(effectiveSamples[idx]);
  };

  const p50Ms = percentile(50);
  const p95Ms = percentile(95);
  const maxMs = Math.round(effectiveSamples[effectiveSamples.length - 1]);
  const meetsMinSamples = trials.length >= PUBLIC_INGRESS_TARGETS.minTrialsPerCase;
  const passedTarget = staleTotal === 0 && timeoutCount === 0 && p95Ms <= targetP95Ms;

  return {
    sampleCount: trials.length,
    timeoutCount,
    staleTotal,
    p50Ms,
    p95Ms,
    maxMs,
    targetP95Ms,
    passedTarget,
    meetsMinSamples,
  };
}

async function defaultSshRunner(sshAlias, command, timeoutMs = 15_000) {
  const args = buildSshArgs(sshAlias, command, { connectTimeoutSec: 8 });
  const { stdout } = await execFileAsync("ssh", args, { timeout: timeoutMs, encoding: "utf8" });
  return stdout.trim();
}

export async function preflightPublicIngressLab(lab, options = {}) {
  const sshRunner = options.sshRunner ?? defaultSshRunner;
  const leaseMs = validateLeaseMs(options.leaseMs ?? DEFAULT_LEASE_MS);
  const templateCheck = await validatePublicIngressTemplates(options.templateDir ?? DEFAULT_INGRESS_TEMPLATE_DIR);
  if (!templateCheck.valid) {
    return {
      ok: false,
      outcome: "fail",
      reason: `Ingress template validation failed: ${templateCheck.findings.join("; ")}`,
    };
  }

  if (lab.hosts.length < 4 || !lab.origin || !lab.observers || lab.observers.length === 0) {
    return {
      ok: false,
      outcome: "blocked",
      reason: "Public ingress qualification requires >=3 serving hosts, an external observer outside the serving set, and a public HTTPS origin.",
    };
  }

  const serving = lab.hosts.slice(0, 3);
  const servingDomains = new Set(serving.map((h) => h.failureDomain));
  const problems = [];

  for (const host of lab.hosts) {
    try {
      const actualId = await sshRunner(host.ssh, "cat /etc/machine-id");
      if (actualId !== host.machineId) {
        problems.push(`${host.id}: machine-id mismatch`);
      }
    } catch (error) {
      problems.push(`${host.id}: unreachable (${redactDiagnostic(error, 80)})`);
    }
  }

  if (problems.length > 0) {
    return {
      ok: false,
      outcome: "blocked",
      reason: problems.join("; "),
      leaseMs,
      distinctServingDomains: servingDomains.size,
      sharedPhysicalDomains: lab.sharedPhysicalDomains,
    };
  }

  return {
    ok: true,
    outcome: "pass",
    reason: `Preflight verified ${serving.length} serving hosts (${servingDomains.size} failure domain(s)), ${lab.observers.length} external observer(s), origin ${lab.origin}, leaseMs=${leaseMs}.`,
    leaseMs,
    distinctServingDomains: servingDomains.size,
    sharedPhysicalDomains: lab.sharedPhysicalDomains,
  };
}

export async function runPublicIngressLiveMatrix(lab, options = {}) {
  const revision = options.revision ?? await currentGitRevision();
  const mode = options.runtime === "docker" ? "docker" : "module";
  const leaseMs = validateLeaseMs(options.leaseMs ?? DEFAULT_LEASE_MS);
  const preflight = await preflightPublicIngressLab(lab, { ...options, leaseMs });
  if (!preflight.ok) {
    return {
      runId: lab.runId,
      revision,
      scenario: `public-ingress-${mode}-${leaseMs}ms`,
      runtime: mode,
      outcome: preflight.outcome,
      reason: preflight.reason,
      attempts: lab.hosts.length,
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
      scenario: `public-ingress-${mode}-${leaseMs}ms`,
      runtime: mode,
      outcome: "blocked",
      reason: "Live public HTTPS matrix requires an authorized external observer and controllable frontend/host fault driver.",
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
    timeoutMs: options.overallTimeoutMs ?? RECOVERY_CAP_MS * 4,
    installSignalHandlers: options.installSignalHandlers ?? true,
    reconcile: options.reconcile,
  }, async (ctx) => {
    await ctx.recordInitialState("mode", mode);
    await ctx.recordInitialState("leaseMs", leaseMs);
    await ctx.recordInitialState("origin", lab.origin);
    await ctx.recordInitialState("observers", lab.observers);
    return await options.faultDriver(lab, ctx, { mode, leaseMs, recoveryCapMs: RECOVERY_CAP_MS });
  });

  const elapsedMs = performance.now() - startedAt;
  if (runOutcome.error || !runOutcome.value) {
    return {
      runId: lab.runId,
      revision,
      scenario: `public-ingress-${mode}-${leaseMs}ms`,
      runtime: mode,
      outcome: "fail",
      reason: redactDiagnostic(runOutcome.error ?? "Public ingress fault driver returned no evidence"),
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
  const violated = (stats.staleSuccesses ?? 0) > 0
    || (stats.unplannedPromotions ?? 0) > 0
    || runOutcome.cleanup !== "clean";

  return {
    runId: lab.runId,
    revision,
    scenario: stats.scenario ?? `public-ingress-${mode}-${leaseMs}ms`,
    runtime: mode,
    outcome: violated || stats.outcome === "fail" ? "fail" : (stats.outcome ?? "pass"),
    reason: redactDiagnostic(stats.reason ?? "Public ingress fault matrix completed."),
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
  let flags;
  try {
    ({ mode, flags } = parseCliMode(process.argv.slice(2)));
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: "public-ingress-cli",
      runtime: "module",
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

  let leaseMs = DEFAULT_LEASE_MS;
  const runtime = flags.get("mode") === "docker" ? "docker" : "module";
  try {
    if (flags.has("lease-ms")) {
      leaseMs = validateLeaseMs(flags.get("lease-ms"));
    }
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: "public-ingress-cli",
      runtime,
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
    lab = await readLab({
      minHosts: 4,
      maxHosts: 12,
      requireOrigin: true,
      requirePublicOrigin: true,
      requireObservers: true,
      servingCount: 3,
    });
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: mode === "check" ? "public-ingress-preflight" : `public-ingress-${runtime}-${leaseMs}ms`,
      runtime,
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
      scenario: "public-ingress-disk-check",
      runtime,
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
    const check = await preflightPublicIngressLab(lab, { leaseMs });
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "public-ingress-preflight",
      runtime,
      outcome: check.outcome,
      reason: check.reason,
      attempts: lab.hosts.length,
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
    const result = await runPublicIngressLiveMatrix(lab, { revision, runtime, leaseMs });
    writeResult(result);
    process.exit(exitCodeForResult(result));
  } catch (error) {
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: `public-ingress-${runtime}-${leaseMs}ms`,
      runtime,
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
