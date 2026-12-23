#!/usr/bin/env node
// Firecracker / WSL 2 KVM qualification harness (Part 4).
// Side-effect-free on import. Supports --check (read-only preflight) and
// --run-disposable (bounded live microVM lifecycle drill on an authorized
// single-host disposable Linux/WSL 2 lab). Never reconfigures Windows hosts,
// never loosens /dev/kvm permissions, and never substitutes mocks for hardware.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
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

export const KVM_PREFLIGHT_SCRIPT = resolve(THIS_DIR, "kvm-preflight.py");
export const KVM_PREFLIGHT_TIMEOUT_MS = 10_000;
export const TRANSITION_TIMEOUT_MS = 120_000;
export const EXPECTED_KVM_API_VERSION = 12;
export const FIRECRACKER_UID_BASE = 50_000;
export const FIRECRACKER_UID_RANGE = 12_000;
export const REQUIRED_PROFILE_FILES = Object.freeze([
  "firecracker",
  "jailer",
  "vmlinux",
  "rootfs.ext4",
  "VERSION",
  "APP_VERSION",
]);
export const REQUIRED_HOST_CONTROLS = Object.freeze([
  "systemd",
  "cgroupV2",
  "rootAgent",
  "mke2fs",
  "fallocate",
  "setfacl",
  "flock",
  "zelavisGroup",
]);

const EXACT_VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?(\+[A-Za-z0-9.-]+)?$/;
const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256_LINE_PATTERN = /^([0-9a-f]{64})\s+\*?(\S+)$/;

/**
 * Computes the deterministic Firecracker jail identifier and reserved UID/GID
 * matching distribution/operations/zelavis.firecracker-project/v1/artifact.
 */
export function computeFirecrackerIdentity(projectId) {
  if (typeof projectId !== "string" || projectId.length === 0 || projectId.length > 256 || !PROJECT_ID_PATTERN.test(projectId)) {
    throw new LabInputError("Invalid Firecracker Project identifier.");
  }
  const jail = `p-${createHash("sha256").update(projectId).digest("hex").slice(0, 24)}`;
  const uid = FIRECRACKER_UID_BASE + (Number.parseInt(jail.slice(2, 6), 16) % FIRECRACKER_UID_RANGE);
  return Object.freeze({ jail, uid });
}

function describeKvmError(errorLabel, apiVersion) {
  switch (errorLabel) {
    case "ENOENT":
      return "/dev/kvm is missing (nested virtualization or KVM kernel module unavailable).";
    case "EACCES":
      return "Effective VMM identity lacks read-write permission on /dev/kvm.";
    case "EPERM":
      return "KVM access denied or /dev/kvm has unsafe world-writable permissions.";
    case "ENODEV":
      return "/dev/kvm is not a character device or KVM hardware virtualization is disabled.";
    case "EOPNOTSUPP":
    case "ENOSYS":
      return "Host platform or CPU architecture does not support verified Linux x86_64 KVM preflight.";
    case "EINVAL":
      return `Unexpected KVM API version (${String(apiVersion)}; expected ${EXPECTED_KVM_API_VERSION}).`;
    case "ENOMEM":
      return "Kernel refused KVM_CREATE_VM due to insufficient memory.";
    case "ETIMEDOUT":
      return `KVM preflight probe exceeded ${KVM_PREFLIGHT_TIMEOUT_MS} ms timeout.`;
    default:
      return `KVM preflight failed (${redactDiagnostic(errorLabel ?? "unknown", 80)}).`;
  }
}

/**
 * Invokes the optional Python standard-library KVM preflight helper with a
 * bounded 10 s timeout and validates its redacted JSON payload.
 */
export async function runKvmPreflight(options = {}) {
  const pythonBin = options.pythonBin ?? "python3";
  const scriptPath = options.scriptPath ?? KVM_PREFLIGHT_SCRIPT;
  const timeoutMs = Math.min(options.timeoutMs ?? KVM_PREFLIGHT_TIMEOUT_MS, KVM_PREFLIGHT_TIMEOUT_MS);
  const execImpl = options.execFileImpl ?? execFileAsync;

  let stdout = "";
  try {
    const response = await execImpl(pythonBin, ["-B", scriptPath], {
      timeout: timeoutMs,
      encoding: "utf8",
      maxBuffer: 16 * 1024,
    });
    stdout = String(response?.stdout ?? "").trim();
  } catch (error) {
    if (error?.killed || error?.code === "ETIMEDOUT") {
      return {
        ok: false,
        apiVersion: null,
        vmCreated: false,
        error: "ETIMEDOUT",
        reason: describeKvmError("ETIMEDOUT", null),
      };
    }
    if (error?.code === "ENOENT") {
      return {
        ok: false,
        apiVersion: null,
        vmCreated: false,
        error: "ENOENT",
        reason: `Python interpreter "${redactDiagnostic(pythonBin, 32)}" is unavailable for KVM preflight.`,
      };
    }
    stdout = String(error?.stdout ?? "").trim();
    if (!stdout) {
      return {
        ok: false,
        apiVersion: null,
        vmCreated: false,
        error: "EIO",
        reason: `KVM preflight failed without JSON output: ${redactDiagnostic(error, 120)}`,
      };
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return {
      ok: false,
      apiVersion: null,
      vmCreated: false,
      error: "EINVAL",
      reason: "KVM preflight returned malformed JSON.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      apiVersion: null,
      vmCreated: false,
      error: "EINVAL",
      reason: "KVM preflight response must be a JSON object.",
    };
  }

  const allowedKeys = new Set(["apiVersion", "vmCreated", "error"]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      return {
        ok: false,
        apiVersion: null,
        vmCreated: false,
        error: "EINVAL",
        reason: `KVM preflight returned unexpected field "${redactDiagnostic(key, 32)}".`,
      };
    }
  }

  const apiVersion = parsed.apiVersion === null || Number.isSafeInteger(parsed.apiVersion)
    ? parsed.apiVersion
    : null;
  const vmCreated = parsed.vmCreated === true;
  const errorLabel = typeof parsed.error === "string" && parsed.error.length > 0
    ? redactDiagnostic(parsed.error, 64)
    : null;

  const ok = apiVersion === EXPECTED_KVM_API_VERSION && vmCreated === true && errorLabel === null;
  return {
    ok,
    apiVersion,
    vmCreated,
    error: ok ? null : (errorLabel ?? (apiVersion !== EXPECTED_KVM_API_VERSION ? "EINVAL" : "EIO")),
    reason: ok
      ? `KVM API ${EXPECTED_KVM_API_VERSION} verified and ephemeral empty VM created and closed cleanly.`
      : describeKvmError(errorLabel ?? (apiVersion !== EXPECTED_KVM_API_VERSION ? "EINVAL" : "EIO"), apiVersion),
  };
}

/**
 * Validates a Firecracker guest profile directory, required host controls,
 * reserved UID/GID collisions, and exclusive disk ownership offline or in
 * isolated fixtures without touching host production state.
 */
export async function validateFirecrackerProfile(input) {
  const {
    profileDir,
    expectedRelease,
    expectedAppVersion,
    projectId,
    hostControls = {},
    existingHostUids = [],
    reservedProjectUids = {},
    activeDiskOwners = {},
    diskPath,
    requireRootOwned = false,
  } = input ?? {};

  const refuse = (code, reason) => ({ ok: false, code, reason });

  if (typeof expectedRelease !== "string" || !EXACT_VERSION_PATTERN.test(expectedRelease)) {
    return refuse("INVALID_RELEASE", "Expected Firecracker guest release must be an exact version.");
  }
  if (typeof expectedAppVersion !== "string" || !EXACT_VERSION_PATTERN.test(expectedAppVersion)) {
    return refuse("INVALID_APP_VERSION", "Expected bundled App version must be an exact version.");
  }

  // Check required host controls before checking or claiming a Project.
  for (const control of REQUIRED_HOST_CONTROLS) {
    if (hostControls[control] !== true) {
      return refuse("MISSING_CONTROL", `Required Firecracker host control "${control}" is unavailable.`);
    }
  }

  if (typeof profileDir !== "string" || profileDir.length === 0) {
    return refuse("MISSING_PROFILE", "Firecracker profile directory is not configured.");
  }

  let dirStat;
  try {
    dirStat = await lstat(profileDir);
  } catch {
    return refuse("MISSING_PROFILE", "Firecracker profile directory is missing.");
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return refuse("INVALID_PROFILE", "Firecracker profile directory must be a regular directory, not a symlink.");
  }
  if (process.platform !== "win32" && (dirStat.mode & 0o022) !== 0) {
    return refuse("INSECURE_PROFILE", "Firecracker profile directory must not be group- or world-writable.");
  }
  if (requireRootOwned && process.platform !== "win32" && dirStat.uid !== 0) {
    return refuse("UNTRUSTED_OWNER", "Firecracker profile directory must be root-owned.");
  }

  const allFiles = [...REQUIRED_PROFILE_FILES, "SHA256SUMS"];
  const fileBytes = new Map();
  const hashes = new Map();
  for (const name of allFiles) {
    const filePath = join(profileDir, name);
    let entryStat;
    try {
      entryStat = await lstat(filePath);
    } catch {
      return refuse("MISSING_PROFILE_FILE", `Firecracker profile is missing required file "${name}".`);
    }
    if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
      return refuse("INVALID_PROFILE_FILE", `Firecracker profile entry "${name}" must be a regular non-symlink file.`);
    }
    if (process.platform !== "win32" && (entryStat.mode & 0o022) !== 0) {
      return refuse("INSECURE_PROFILE_FILE", `Firecracker profile file "${name}" must not be group- or world-writable.`);
    }
    if (requireRootOwned && process.platform !== "win32" && entryStat.uid !== 0) {
      return refuse("UNTRUSTED_OWNER", `Firecracker profile file "${name}" must be root-owned.`);
    }
    if ((name === "firecracker" || name === "jailer") && process.platform !== "win32" && (entryStat.mode & 0o111) === 0) {
      return refuse("NON_EXECUTABLE_BINARY", `Firecracker profile binary "${name}" must be executable.`);
    }
    if (["VERSION", "APP_VERSION", "SHA256SUMS"].includes(name)) {
      if (entryStat.size > 4096) return refuse("INVALID_PROFILE_FILE", "Oversized profile metadata.");
      fileBytes.set(name, await readFile(filePath));
    } else {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filePath)) hash.update(chunk);
      hashes.set(name, hash.digest("hex"));
    }
  }

  const versionText = fileBytes.get("VERSION").toString("utf8").trim();
  if (versionText !== expectedRelease) {
    return refuse("RELEASE_MISMATCH", `Firecracker profile VERSION (${redactDiagnostic(versionText, 48)}) differs from expected release (${expectedRelease}).`);
  }

  const appVersionText = fileBytes.get("APP_VERSION").toString("utf8").trim();
  if (appVersionText !== expectedAppVersion) {
    return refuse("APP_VERSION_MISMATCH", `Firecracker profile APP_VERSION (${redactDiagnostic(appVersionText, 48)}) differs from expected App version (${expectedAppVersion}).`);
  }

  // Parse and strictly verify SHA256SUMS for every boot/runtime file.
  const sumsText = fileBytes.get("SHA256SUMS").toString("utf8");
  const parsedSums = new Map();
  for (const rawLine of sumsText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = SHA256_LINE_PATTERN.exec(line);
    if (!match) {
      return refuse("INVALID_CHECKSUM_FORMAT", "SHA256SUMS contains a malformed line.");
    }
    const [, digest, filename] = match;
    if (!REQUIRED_PROFILE_FILES.includes(filename)) return refuse("INVALID_CHECKSUM_FORMAT", "Unexpected profile checksum entry.");
    if (parsedSums.has(filename)) {
      return refuse("DUPLICATE_DIGEST", `SHA256SUMS contains duplicate digest entry for "${filename}".`);
    }
    parsedSums.set(filename, digest.toLowerCase());
  }

  const digests = {};
  for (const name of REQUIRED_PROFILE_FILES) {
    const declared = parsedSums.get(name);
    if (!declared) {
      return refuse("MISSING_DIGEST", `SHA256SUMS is missing a unique digest for "${name}".`);
    }
    const actual = hashes.get(name) ?? createHash("sha256").update(fileBytes.get(name)).digest("hex");
    if (actual !== declared) {
      return refuse("DIGEST_MISMATCH", `SHA256 digest mismatch for Firecracker profile file "${name}".`);
    }
    digests[name] = actual;
  }

  // Verify deterministic UID/GID reservation and exclusive disk ownership.
  let identity;
  if (projectId !== undefined) {
    identity = computeFirecrackerIdentity(projectId);
    const hostUidSet = new Set(existingHostUids);
    if (hostUidSet.has(identity.uid)) {
      return refuse("UID_COLLISION", `Allocated Firecracker UID/GID ${identity.uid} belongs to an existing host account.`);
    }
    for (const [otherJail, otherUid] of Object.entries(reservedProjectUids)) {
      if (otherJail !== identity.jail && otherUid === identity.uid) {
        return refuse("UID_COLLISION", `Firecracker UID/GID ${identity.uid} is already reserved for another Project.`);
      }
    }
    if (diskPath) {
      const normalizedDisk = resolve(diskPath);
      const currentOwner = activeDiskOwners[normalizedDisk];
      if (currentOwner && currentOwner !== projectId) {
        return refuse("DISK_IN_USE", `Firecracker data disk is already owned exclusively by another Project.`);
      }
    }
  }

  return {
    ok: true,
    code: "OK",
    reason: "Firecracker guest profile, digests, host controls and UID reservation verified.",
    digests,
    ...(identity ? { jail: identity.jail, uid: identity.uid } : {}),
  };
}

/**
 * Evaluates whether a Project may be admitted or started in microvm mode.
 * Never claims a Project identifier on refused creation and never silently
 * downgrades a locked microvm Project when KVM or its profile is unavailable.
 */
export function evaluateKvmAdmission({
  kvmPreflight,
  profileCheck,
  existingLockedMode = null,
  requestedMinimum = "auto",
}) {
  const ready = kvmPreflight?.ok === true && profileCheck?.ok === true;
  if (existingLockedMode === "microvm") {
    if (!ready) {
      return {
        allowed: false,
        bootAllowed: false,
        claimed: true,
        selectedMode: "microvm",
        fallbackApplied: false,
        reason: kvmPreflight?.ok !== true
          ? (kvmPreflight?.reason ?? "KVM preflight failed.")
          : (profileCheck?.reason ?? "Locked Firecracker profile is unavailable."),
      };
    }
    return {
      allowed: true,
      bootAllowed: true,
      claimed: true,
      selectedMode: "microvm",
      fallbackApplied: false,
      reason: "Locked microvm Project passed KVM and profile verification.",
    };
  }

  if (!ready) {
    if (requestedMinimum === "microvm") {
      return {
        allowed: false,
        bootAllowed: false,
        claimed: false,
        selectedMode: null,
        fallbackApplied: false,
        reason: kvmPreflight?.ok !== true
          ? (kvmPreflight?.reason ?? "KVM preflight failed.")
          : (profileCheck?.reason ?? "Firecracker profile is unavailable."),
      };
    }
    return {
      allowed: false,
      bootAllowed: false,
      claimed: false,
      selectedMode: null,
      fallbackApplied: false,
      reason: kvmPreflight?.ok !== true
        ? `microvm unavailable: ${kvmPreflight?.reason ?? "KVM preflight failed."}`
        : `microvm unavailable: ${profileCheck?.reason ?? "Firecracker profile is unavailable."}`,
    };
  }

  return {
    allowed: true,
    bootAllowed: true,
    claimed: true,
    selectedMode: "microvm",
    fallbackApplied: false,
    reason: "Automatic selection admitted microvm after KVM and profile verification.",
  };
}

async function defaultReadText(path) {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return null;
  }
}

async function defaultCommandOk(bin, args, timeoutMs = 5_000) {
  try {
    await execFileAsync(bin, args, { timeout: timeoutMs, encoding: "utf8", maxBuffer: 64 * 1024 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Read-only local preflight for a single disposable Linux / WSL 2 host.
 * Confirms machine ID match, architecture, systemd (never prints environment),
 * cgroup v2, /dev/kvm stat, and runs kvm-preflight.py.
 */
export async function preflightKvmHost(lab, options = {}) {
  if (!lab || !Array.isArray(lab.hosts) || lab.hosts.length !== 1) {
    return {
      ok: false,
      outcome: "blocked",
      environment: "unsupported",
      reason: "KVM qualification requires exactly 1 disposable Linux host in the inventory.",
      machineIdMatched: false,
      kvm: null,
      hostChecks: {},
    };
  }

  const host = lab.hosts[0];
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const readText = options.readText ?? defaultReadText;
  const checkPath = options.statExists ?? statExists;
  const commandOk = options.commandOk ?? defaultCommandOk;
  const statFn = options.statFn ?? stat;

  const procVersion = platform === "linux" ? (await readText("/proc/version")) ?? "" : "";
  const isWsl = platform === "linux" && (/microsoft/i.test(procVersion) || Boolean(options.wslDistroName ?? process.env.WSL_DISTRO_NAME));
  const environment = platform !== "linux" ? "unsupported" : (isWsl ? "wsl2" : "native-linux");

  if (platform !== "linux") {
    const kvm = await (options.kvmPreflightRunner ?? runKvmPreflight)(options.kvmPreflightOptions);
    return {
      ok: false,
      outcome: "blocked",
      environment,
      reason: `Unsupported host platform "${platform}" (${arch}) for Linux KVM Firecracker qualification; ${kvm.reason}`,
      machineIdMatched: false,
      kvm,
      hostChecks: { platform, arch, cgroupV2: false, systemd: false, kvmDevicePresent: false },
    };
  }

  const actualMachineId = await readText("/etc/machine-id");
  const machineIdMatched = actualMachineId === host.machineId;
  const cgroupV2 = await checkPath("/sys/fs/cgroup/cgroup.controllers");
  // Never print systemd environment; exit status only.
  const systemd = await commandOk("systemctl", ["show-environment"]);

  let kvmDevicePresent = false;
  let kvmWorldWritable = false;
  try {
    const kvmStat = await statFn("/dev/kvm");
    kvmDevicePresent = kvmStat.isCharacterDevice();
    kvmWorldWritable = (kvmStat.mode & 0o002) !== 0;
  } catch {
    kvmDevicePresent = false;
  }

  const kvm = await (options.kvmPreflightRunner ?? runKvmPreflight)(options.kvmPreflightOptions);
  const problems = [];
  if (!machineIdMatched) problems.push(`${host.id}: local /etc/machine-id does not match inventory`);
  if (arch !== "x64") problems.push(`${host.id}: unverified architecture "${arch}" (expected x64/x86_64)`);
  if (!systemd) problems.push(`${host.id}: systemd manager is not active`);
  if (!cgroupV2) problems.push(`${host.id}: cgroup v2 (/sys/fs/cgroup/cgroup.controllers) is unavailable`);
  if (!kvmDevicePresent) problems.push(`${host.id}: /dev/kvm character device is missing`);
  if (kvmWorldWritable) problems.push(`${host.id}: /dev/kvm must not be world-writable`);
  if (!kvm.ok) problems.push(`${host.id}: ${kvm.reason}`);

  if (problems.length > 0) {
    return {
      ok: false,
      outcome: "blocked",
      environment,
      reason: problems.join("; "),
      machineIdMatched,
      kvm,
      hostChecks: { platform, arch, cgroupV2, systemd, kvmDevicePresent, kvmWorldWritable },
    };
  }

  return {
    ok: true,
    outcome: "pass",
    environment,
    reason: `KVM host preflight verified (${environment}, API ${kvm.apiVersion}, systemd + cgroup v2 ready).`,
    machineIdMatched,
    kvm,
    hostChecks: { platform, arch, cgroupV2, systemd, kvmDevicePresent, kvmWorldWritable },
  };
}

/**
 * Bounded microVM qualification runner for a single disposable Linux/WSL 2 host.
 * Refuses to boot if KVM preflight fails, enforces 120 s per transition, and
 * tracks cleanup through the shared exclusive lab journal.
 */
export async function runKvmQualification(lab, options = {}) {
  const revision = options.revision ?? await currentGitRevision();
  const transitionTimeoutMs = Math.min(options.transitionTimeoutMs ?? TRANSITION_TIMEOUT_MS, TRANSITION_TIMEOUT_MS);
  const preflight = await preflightKvmHost(lab, options);

  if (!preflight.ok) {
    return {
      runId: lab.runId,
      revision,
      scenario: `kvm-guest-${preflight.environment}`,
      runtime: "microvm",
      outcome: preflight.outcome,
      reason: preflight.reason,
      attempts: 1,
      errors: 1,
      staleSuccesses: 0,
      acknowledged: 0,
      missingAcknowledged: 0,
      firstSuccessMs: null,
      stableMs: null,
      cleanup: "untouched",
    };
  }

  let lifecycleDriver = options.lifecycleDriver;
  let blocked;
  if (!lifecycleDriver) {
    try {
      const { installedDriver } = await import("./failover/kvm-live.mjs");
      lifecycleDriver = await installedDriver({ validateFirecrackerProfile, computeFirecrackerIdentity, preflight });
    } catch (error) {
      blocked = redactDiagnostic(error);
    }
  }
  if (typeof lifecycleDriver !== "function") {
    return {
      runId: lab.runId,
      revision,
      scenario: `kvm-guest-${preflight.environment}`,
      runtime: "microvm",
      outcome: "blocked",
      reason: blocked ?? "Missing installed guest driver.",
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
    stateDir: options.stateDir ?? "/root/.zelavis-kvm-runs",
    timeoutMs: options.overallTimeoutMs ?? transitionTimeoutMs * 4,
    installSignalHandlers: options.installSignalHandlers ?? true,
    reconcile: options.reconcile,
  }, async (ctx) => {
    await ctx.recordInitialState("host", lab.hosts[0].id);
    await ctx.recordInitialState("environment", preflight.environment);
    await ctx.recordInitialState("kvmApiVersion", preflight.kvm.apiVersion);
    return await lifecycleDriver(lab, ctx, {
      transitionTimeoutMs,
      environment: preflight.environment,
    });
  });

  const elapsedMs = performance.now() - startedAt;
  if (runOutcome.error || !runOutcome.value) {
    return {
      runId: lab.runId,
      revision,
      scenario: `kvm-guest-${preflight.environment}`,
      runtime: "microvm",
      outcome: "fail",
      reason: redactDiagnostic(runOutcome.error ?? "KVM lifecycle driver returned no evidence."),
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
  const safetyViolated = stats.fallbackOccurred === true
    || stats.guestHasOutboundNic === true
    || stats.orphansRemaining === true
    || (stats.staleSuccesses ?? 0) > 0
    || (stats.missingAcknowledged ?? 0) > 0
    || runOutcome.cleanup !== "clean";

  return {
    runId: lab.runId,
    revision,
    scenario: stats.scenario ?? `kvm-guest-${preflight.environment}`,
    runtime: "microvm",
    outcome: safetyViolated || stats.outcome === "fail" ? "fail" : (stats.outcome ?? "pass"),
    reason: redactDiagnostic(stats.reason ?? `Firecracker qualification (${preflight.environment}) passed.`),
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
      scenario: "kvm-guest-cli",
      runtime: "microvm",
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
    lab = await readLab({ minHosts: 1, maxHosts: 1 });
  } catch (error) {
    writeResult({
      runId: randomUUID(),
      revision,
      scenario: mode === "check" ? "kvm-guest-preflight" : "kvm-guest-live",
      runtime: "microvm",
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
      scenario: "kvm-guest-disk-check",
      runtime: "microvm",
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
    const check = await preflightKvmHost(lab);
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: `kvm-guest-preflight-${check.environment}`,
      runtime: "microvm",
      outcome: check.outcome,
      reason: check.reason,
      attempts: 1,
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
    const result = await runKvmQualification(lab, { revision });
    writeResult(result);
    process.exit(exitCodeForResult(result));
  } catch (error) {
    const result = writeResult({
      runId: lab.runId,
      revision,
      scenario: "kvm-guest-live",
      runtime: "microvm",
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
