// Shared inventory validation, exclusive run journaling and redacted result
// formatting for Zelavis failover qualification harnesses.
// Side-effect-free on import. Uses Node built-ins only.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const EXIT_PASS = 0;
export const EXIT_FAIL = 1;
export const EXIT_INVALID = 2;

export const LAB_MAX_BYTES = 64 * 1024;
export const DIAGNOSTIC_MAX_CHARS = 512;
export const MIN_FREE_DISK_BYTES = 15 * 1024 * 1024 * 1024;

const JOURNAL_MAX_BYTES = 64 * 1024;
const JOURNAL_MAX_ENTRIES = 256;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SSH_ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/;
const MACHINE_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const FAILURE_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const SHELL_SYNTAX_PATTERN = /[;&|`$(){}[\]<>\\'"\s*?~!#%]/;
const SECRET_VALUE_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|ssh-(?:rsa|ed25519|ecdsa)\s+[A-Za-z0-9+/=]{20,}|(?:bearer|token|secret|password|apikey|api_key)\s*[:=]\s*\S+/i;

const TOP_LEVEL_KEYS = new Set(["runId", "disposable", "hosts", "origin", "observers"]);
const HOST_KEYS = new Set(["id", "ssh", "machineId", "failureDomain"]);
const RUNTIMES = new Set(["module", "docker", "app", "platform", "microvm"]);
const OUTCOMES = new Set(["pass", "fail", "blocked"]);
const CLEANUPS = new Set(["clean", "manual", "untouched"]);

export class LabInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "LabInputError";
    this.exitCode = EXIT_INVALID;
  }
}

export class LabRunError extends Error {
  constructor(message, cleanup = "manual") {
    super(message);
    this.name = "LabRunError";
    this.exitCode = EXIT_FAIL;
    this.cleanup = cleanup;
  }
}

export function isMainModule(metaUrl, argv = process.argv) {
  if (!argv[1]) return false;
  try {
    return resolve(argv[1]) === resolve(new URL(metaUrl).pathname);
  } catch {
    return false;
  }
}

export function parseCliMode(argv = process.argv.slice(2)) {
  const args = [...argv];
  let mode = null;
  const flags = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--check" || arg === "--run-disposable") {
      if (mode !== null) {
        throw new LabInputError("Specify exactly one of --check or --run-disposable.");
      }
      mode = arg === "--check" ? "check" : "run-disposable";
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else if (index + 1 < args.length && !args[index + 1].startsWith("--")) {
        flags.set(arg.slice(2), args[++index]);
      } else {
        flags.set(arg.slice(2), "true");
      }
      continue;
    }
    throw new LabInputError(`Unexpected argument: ${redactDiagnostic(arg, 64)}`);
  }
  if (mode === null) {
    throw new LabInputError("Expected --check or --run-disposable.");
  }
  return { mode, flags };
}

export function redactDiagnostic(input, maxLength = DIAGNOSTIC_MAX_CHARS) {
  const raw = input instanceof Error ? input.message : String(input ?? "");
  const cleaned = raw
    .replaceAll(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted-key]")
    .replaceAll(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[redacted]")
    .replaceAll(/((?:token|secret|password|authorization|api[_-]?key|master[_-]?key)\s*[:=]\s*)["']?[^\s"',;}\]]+["']?/gi, "$1[redacted]")
    .replaceAll(/\b[0-9a-f]{64}\b/gi, (hex) => `${hex.slice(0, 8)}…[redacted]`)
    .replaceAll(/[\u0000-\u001f\u007f]+/g, " ")
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
}

function assertCleanString(value, label, { maxLength = 256 } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    throw new LabInputError(`${label} must be a non-empty string.`);
  }
  if (value.length > maxLength) {
    throw new LabInputError(`${label} exceeds maximum length (${maxLength}).`);
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new LabInputError(`${label} must not contain control characters.`);
  }
  if (SECRET_VALUE_PATTERN.test(value)) {
    throw new LabInputError(`${label} must not contain embedded secrets or private keys.`);
  }
  return value;
}

function isLocalOrNonPublicHost(hostname) {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost"
    || lower.endsWith(".localhost")
    || lower.endsWith(".local")
    || lower.endsWith(".internal")
    || lower.endsWith(".test")
    || lower.endsWith(".example")
    || lower === "0.0.0.0"
    || lower === "::1"
    || lower === "[::1]"
    || /^127\./.test(lower)
    || /^10\./.test(lower)
    || /^192\.168\./.test(lower)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(lower)
    || /^169\.254\./.test(lower)
  ) {
    return true;
  }
  return false;
}

function assertNoUnknownKeys(record, allowed, label) {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new LabInputError(`Unknown field "${redactDiagnostic(key, 64)}" in ${label}.`);
    }
  }
}

export function validateLabData(raw, options = {}) {
  const {
    minHosts = 1,
    maxHosts = 12,
    requireOrigin = false,
    requirePublicOrigin = false,
    requireObservers = false,
    servingCount = 0,
  } = options;

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LabInputError("Lab inventory must be a JSON object.");
  }
  assertNoUnknownKeys(raw, TOP_LEVEL_KEYS, "lab inventory");

  const runId = assertCleanString(raw.runId, "runId", { maxLength: 64 });
  if (!UUID_PATTERN.test(runId)) {
    throw new LabInputError("runId must be a valid UUID.");
  }
  if (raw.disposable !== true) {
    throw new LabInputError("Lab inventory must set disposable: true.");
  }
  if (!Array.isArray(raw.hosts) || raw.hosts.length < minHosts || raw.hosts.length > maxHosts || raw.hosts.length > 12) {
    throw new LabInputError(`hosts must contain between ${minHosts} and ${Math.min(maxHosts, 12)} entries.`);
  }

  const seenIds = new Set();
  const seenSsh = new Set();
  const seenMachineIds = new Set();
  const failureDomains = new Set();
  const hosts = [];

  for (let index = 0; index < raw.hosts.length; index += 1) {
    const entry = raw.hosts[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new LabInputError(`hosts[${index}] must be an object.`);
    }
    assertNoUnknownKeys(entry, HOST_KEYS, `hosts[${index}]`);

    const id = assertCleanString(entry.id, `hosts[${index}].id`, { maxLength: 63 });
    if (!HOST_ID_PATTERN.test(id)) {
      throw new LabInputError(`hosts[${index}].id must be 1-63 lowercase ASCII characters with internal hyphens.`);
    }
    if (seenIds.has(id)) {
      throw new LabInputError(`Duplicate host id: ${id}`);
    }
    seenIds.add(id);

    const ssh = assertCleanString(entry.ssh, `hosts[${index}].ssh`, { maxLength: 63 });
    if (SHELL_SYNTAX_PATTERN.test(ssh) || !SSH_ALIAS_PATTERN.test(ssh)) {
      throw new LabInputError(`hosts[${index}].ssh must be a safe SSH config alias without shell syntax.`);
    }
    if (seenSsh.has(ssh)) {
      throw new LabInputError(`Duplicate SSH alias: ${ssh}`);
    }
    seenSsh.add(ssh);

    const machineId = assertCleanString(entry.machineId, `hosts[${index}].machineId`, { maxLength: 128 });
    if (!MACHINE_ID_PATTERN.test(machineId)) {
      throw new LabInputError(`hosts[${index}].machineId has an invalid format.`);
    }
    if (seenMachineIds.has(machineId)) {
      throw new LabInputError(`Duplicate machineId detected for host ${id}.`);
    }
    seenMachineIds.add(machineId);

    const failureDomain = assertCleanString(entry.failureDomain, `hosts[${index}].failureDomain`, { maxLength: 63 });
    if (!FAILURE_DOMAIN_PATTERN.test(failureDomain)) {
      throw new LabInputError(`hosts[${index}].failureDomain must be a lowercase ASCII label.`);
    }
    failureDomains.add(failureDomain);

    hosts.push({ id, ssh, machineId, failureDomain });
  }

  let origin;
  if (raw.origin !== undefined) {
    const rawOrigin = assertCleanString(raw.origin, "origin", { maxLength: 256 });
    let parsed;
    try {
      parsed = new URL(rawOrigin);
    } catch {
      throw new LabInputError("origin must be a valid HTTPS URL.");
    }
    if (parsed.protocol !== "https:") {
      throw new LabInputError("origin must use the https: scheme.");
    }
    if (parsed.username || parsed.password) {
      throw new LabInputError("origin must not include credentials.");
    }
    if ((parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
      throw new LabInputError("origin must be a bare HTTPS origin without path, query or fragment.");
    }
    if (requirePublicOrigin && isLocalOrNonPublicHost(parsed.hostname)) {
      throw new LabInputError("origin must be a public HTTPS hostname, not a loopback or local-only address.");
    }
    origin = parsed.origin;
  } else if (requireOrigin) {
    throw new LabInputError("Lab inventory requires an HTTPS origin for public tests.");
  }

  let observers;
  if (raw.observers !== undefined) {
    if (!Array.isArray(raw.observers) || raw.observers.length === 0) {
      throw new LabInputError("observers must be a non-empty array of host IDs when provided.");
    }
    const servingIds = new Set(hosts.slice(0, servingCount).map((host) => host.id));
    const seenObservers = new Set();
    observers = [];
    for (let index = 0; index < raw.observers.length; index += 1) {
      const observerId = assertCleanString(raw.observers[index], `observers[${index}]`, { maxLength: 63 });
      if (!seenIds.has(observerId)) {
        throw new LabInputError(`observers[${index}] ("${observerId}") is not in hosts.`);
      }
      if (seenObservers.has(observerId)) {
        throw new LabInputError(`Duplicate observer id: ${observerId}`);
      }
      if (servingIds.has(observerId)) {
        throw new LabInputError(`Observer "${observerId}" must be outside the serving set.`);
      }
      seenObservers.add(observerId);
      observers.push(observerId);
    }
  } else if (requireObservers) {
    throw new LabInputError("Lab inventory requires observers outside the serving set.");
  }

  return Object.freeze({
    runId,
    disposable: true,
    hosts: Object.freeze(hosts.map((host) => Object.freeze(host))),
    ...(origin !== undefined ? { origin } : {}),
    ...(observers !== undefined ? { observers: Object.freeze(observers) } : {}),
    distinctFailureDomains: failureDomains.size,
    sharedPhysicalDomains: failureDomains.size < hosts.length,
  });
}

export async function readLab(options = {}) {
  const {
    filePath = process.env.ZELAVIS_LAB_FILE,
    ...validationOptions
  } = options;

  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new LabInputError("ZELAVIS_LAB_FILE is not set. Provide an owner-only absolute JSON lab inventory.");
  }
  if (CONTROL_CHAR_PATTERN.test(filePath)) {
    throw new LabInputError("ZELAVIS_LAB_FILE must not contain control characters.");
  }
  if (!isAbsolute(filePath)) {
    throw new LabInputError("ZELAVIS_LAB_FILE must be an absolute path.");
  }

  let linkStat;
  try {
    linkStat = await lstat(filePath);
  } catch (error) {
    throw new LabInputError(`Lab file is unreadable: ${redactDiagnostic(error?.code ?? error)}`);
  }
  if (linkStat.isSymbolicLink()) {
    throw new LabInputError("Lab file must not be a symlink.");
  }
  if (!linkStat.isFile()) {
    throw new LabInputError("Lab file must be a regular file.");
  }
  if (process.platform !== "win32") {
    const mode = linkStat.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new LabInputError(`Lab file must be owner-only (mode 0600 or 0400, got 0${mode.toString(8)}).`);
    }
    if (typeof process.getuid === "function" && linkStat.uid !== process.getuid()) {
      throw new LabInputError("Lab file must be owned by the current operator.");
    }
  }
  if (linkStat.size > LAB_MAX_BYTES) {
    throw new LabInputError(`Lab file exceeds ${LAB_MAX_BYTES} byte limit.`);
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  let content;
  try {
    handle = await open(filePath, openFlags);
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new LabInputError("Lab file must be a regular file.");
    }
    if (fdStat.size > LAB_MAX_BYTES) {
      throw new LabInputError(`Lab file exceeds ${LAB_MAX_BYTES} byte limit.`);
    }
    const buffer = Buffer.alloc(fdStat.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > LAB_MAX_BYTES) {
      throw new LabInputError(`Lab file exceeds ${LAB_MAX_BYTES} byte limit.`);
    }
    content = buffer.subarray(0, bytesRead).toString("utf8");
  } catch (error) {
    if (error instanceof LabInputError) throw error;
    throw new LabInputError(`Could not open lab file safely: ${redactDiagnostic(error?.code ?? error)}`);
  } finally {
    await handle?.close();
  }

  if (SECRET_VALUE_PATTERN.test(content)) {
    throw new LabInputError("Lab file must not contain tokens, scripts, or private keys.");
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new LabInputError("Lab file is not valid JSON.");
  }

  const validated = validateLabData(parsed, validationOptions);
  return Object.freeze({ ...validated, filePath });
}

export function assertPathWithinRoot(targetPath, rootPath, label = "path") {
  if (typeof targetPath !== "string" || targetPath.length === 0 || CONTROL_CHAR_PATTERN.test(targetPath)) {
    throw new LabInputError(`${label} is invalid.`);
  }
  const normalizedRoot = resolve(rootPath);
  const normalizedTarget = resolve(normalizedRoot, targetPath);
  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(`${normalizedRoot}/`)) {
    throw new LabInputError(`${label} escapes lab root.`);
  }
  return normalizedTarget;
}

export function buildSshArgs(sshAlias, remoteCommand, { connectTimeoutSec = 10 } = {}) {
  if (typeof sshAlias !== "string" || !SSH_ALIAS_PATTERN.test(sshAlias) || SHELL_SYNTAX_PATTERN.test(sshAlias)) {
    throw new LabInputError("Invalid SSH alias.");
  }
  if (typeof remoteCommand !== "string" || remoteCommand.length === 0 || CONTROL_CHAR_PATTERN.test(remoteCommand)) {
    throw new LabInputError("Invalid remote command.");
  }
  return [
    "-o", "BatchMode=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", `ConnectTimeout=${Math.max(1, Math.min(60, Math.floor(connectTimeoutSec)))}`,
    "--",
    sshAlias,
    remoteCommand,
  ];
}

export async function checkDiskSpace(directory = process.cwd(), minFreeBytes = MIN_FREE_DISK_BYTES) {
  const { stdout } = await execFileAsync("df", ["-Pk", resolve(directory)], { timeout: 10_000, encoding: "utf8" });
  const lines = stdout.trim().split(/\r?\n/);
  if (lines.length < 2) {
    throw new LabRunError("Could not parse df output for disk space check.", "untouched");
  }
  const fields = lines[lines.length - 1].trim().split(/\s+/);
  const availableKib = Number(fields[3]);
  if (!Number.isFinite(availableKib) || availableKib < 0) {
    throw new LabRunError("Could not read available disk space from df.", "untouched");
  }
  const availableBytes = availableKib * 1024;
  return {
    directory: resolve(directory),
    availableBytes,
    sufficient: availableBytes >= minFreeBytes,
    minFreeBytes,
  };
}

function inventoryKey(lab) {
  const fingerprint = lab.hosts
    .map((host) => `${host.id}:${host.machineId}`)
    .sort()
    .join("|");
  return createHash("sha256").update(fingerprint).digest("hex").slice(0, 24);
}

async function writeJsonAtomic(filePath, value) {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > JOURNAL_MAX_BYTES) {
    throw new LabRunError("Run journal exceeded its 64 KiB bound.", "manual");
  }
  const temporary = `${filePath}.tmp-${process.pid}-${Math.round(performance.now() * 1000)}`;
  await writeFile(temporary, serialized, { mode: 0o600, flag: "wx" });
  await chmod(temporary, 0o600);
  await rename(temporary, filePath);
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export async function withLabRun(lab, optionsOrFn, maybeFn) {
  const options = typeof optionsOrFn === "function" ? {} : (optionsOrFn ?? {});
  const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn;
  if (typeof fn !== "function") {
    throw new LabInputError("withLabRun requires a callback function.");
  }

  const stateRoot = resolve(options.stateDir ?? join(tmpdir(), "zelavis-failover-runs"));
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(stateRoot, 0o700);

  const key = inventoryKey(lab);
  const lockPath = join(stateRoot, `${key}.lock`);
  const journalPath = join(stateRoot, `${key}.journal.json`);

  // Crash reconciliation: inspect any existing journal before starting a new run.
  let previousJournal = null;
  try {
    const rawJournal = await readFile(journalPath, "utf8");
    previousJournal = JSON.parse(rawJournal);
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new LabRunError(`Corrupt run journal at ${journalPath}; operator reconciliation required.`, "manual");
    }
  }

  if (previousJournal && previousJournal.status !== "clean") {
    const stillActive = (previousJournal.status === "running" || previousJournal.status === "cleaning")
      && previousJournal.pid
      && isProcessAlive(previousJournal.pid);
    if (stillActive && previousJournal.runId !== lab.runId) {
      throw new LabRunError(`Inventory already locked by active run ${previousJournal.runId} (pid ${previousJournal.pid}).`, "untouched");
    }
    if (typeof options.reconcile === "function") {
      const reconciled = await options.reconcile(previousJournal);
      if (!reconciled) {
        throw new LabRunError(`Previous run ${previousJournal.runId} requires manual reconciliation before retry.`, "manual");
      }
      await rm(lockPath, { force: true });
      await writeJsonAtomic(journalPath, {
        ...previousJournal,
        status: "clean",
        reconciledAt: new Date().toISOString(),
        reconciledBy: lab.runId,
      });
    } else {
      throw new LabRunError(
        `Unreconciled prior run ${previousJournal.runId} (status=${previousJournal.status}) found in ${journalPath}. Reconcile before retrying.`,
        "manual",
      );
    }
  }

  // Acquire exclusive per-inventory lock atomically.
  let lockHandle;
  try {
    lockHandle = await open(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    await lockHandle.writeFile(`${JSON.stringify({ runId: lab.runId, pid: process.pid, startedAt: new Date().toISOString() })}\n`);
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new LabRunError(`Exclusive run lock already held at ${lockPath}.`, "untouched");
    }
    throw new LabRunError(`Could not acquire exclusive run lock: ${redactDiagnostic(error)}`, "untouched");
  } finally {
    await lockHandle?.close();
  }

  const journal = {
    runId: lab.runId,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    status: "running",
    initialState: {},
    resources: [],
    faults: [],
    actions: [],
    manualReasons: [],
  };
  await writeJsonAtomic(journalPath, journal);

  const controller = new AbortController();
  const loadStoppers = [];
  const faultRestorers = [];
  const resourceCleanups = [];
  const authorityRechecks = [];
  let manualRequired = false;
  let timeoutId = null;

  const persist = async () => {
    await writeJsonAtomic(journalPath, journal);
  };

  const onSignal = (signalName) => {
    if (!controller.signal.aborted) {
      controller.abort(new Error(`Interrupted by ${signalName}`));
    }
  };
  if (options.installSignalHandlers !== false) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  if (typeof options.timeoutMs === "number" && options.timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort(new Error(`Run timed out after ${options.timeoutMs} ms`));
      }
    }, options.timeoutMs);
    timeoutId.unref?.();
  }

  const ctx = {
    runId: lab.runId,
    journalPath,
    signal: controller.signal,
    async recordInitialState(name, value) {
      journal.initialState[String(name)] = value;
      await persist();
    },
    stopLoad(stopper) {
      if (typeof stopper === "function") loadStoppers.push(stopper);
    },
    recheckAuthority(checker) {
      if (typeof checker === "function") authorityRechecks.push(checker);
    },
    async recordFault(id, target, restoreFn) {
      if (journal.faults.length >= JOURNAL_MAX_ENTRIES) {
        throw new LabRunError("Run journal fault limit reached.", "manual");
      }
      const entry = { id: String(id), target: String(target), at: new Date().toISOString(), restored: false };
      journal.faults.push(entry);
      if (typeof restoreFn === "function") {
        faultRestorers.push({ entry, restoreFn });
      }
      await persist();
    },
    async registerResource(name, cleanupFn) {
      if (journal.resources.length >= JOURNAL_MAX_ENTRIES) {
        throw new LabRunError("Run journal resource limit reached.", "manual");
      }
      const entry = { name: String(name), at: new Date().toISOString(), cleaned: false };
      journal.resources.push(entry);
      if (typeof cleanupFn === "function") {
        resourceCleanups.push({ entry, cleanupFn });
      }
      await persist();
    },
    async recordAction(kind, detail = "") {
      if (journal.actions.length >= JOURNAL_MAX_ENTRIES) {
        throw new LabRunError("Run journal action limit reached.", "manual");
      }
      journal.actions.push({
        kind: String(kind),
        detail: redactDiagnostic(detail, 160),
        at: new Date().toISOString(),
      });
      await persist();
    },
    async markManual(reason) {
      manualRequired = true;
      journal.manualReasons.push(redactDiagnostic(reason, 200));
      await persist();
    },
    abort(reason) {
      if (!controller.signal.aborted) {
        controller.abort(reason instanceof Error ? reason : new Error(String(reason ?? "Aborted")));
      }
    },
  };

  let runValue;
  let runError = null;
  let cleanupErrors = [];
  let cleanupStatus = "clean";

  try {
    runValue = await fn(ctx);
  } catch (error) {
    runError = error;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (options.installSignalHandlers !== false) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }

    journal.status = "cleaning";
    await persist().catch(() => undefined);

    // 1. Stop load generators first.
    for (const stopper of [...loadStoppers].reverse()) {
      try {
        await stopper();
      } catch (error) {
        cleanupErrors.push(`stopLoad: ${redactDiagnostic(error, 120)}`);
      }
    }

    // 2. Restore only known injected faults in reverse order.
    for (const { entry, restoreFn } of [...faultRestorers].reverse()) {
      if (entry.restored) continue;
      try {
        await restoreFn();
        entry.restored = true;
      } catch (error) {
        cleanupErrors.push(`restoreFault(${entry.id}): ${redactDiagnostic(error, 120)}`);
      }
    }

    // 3. Recheck authority before releasing resources.
    for (const checker of authorityRechecks) {
      try {
        const ok = await checker();
        if (ok === false) {
          manualRequired = true;
          journal.manualReasons.push("authority recheck returned false");
        }
      } catch (error) {
        manualRequired = true;
        cleanupErrors.push(`recheckAuthority: ${redactDiagnostic(error, 120)}`);
      }
    }

    // 4. Clean up run-owned resources in reverse order.
    for (const { entry, cleanupFn } of [...resourceCleanups].reverse()) {
      if (entry.cleaned) continue;
      try {
        await cleanupFn();
        entry.cleaned = true;
      } catch (error) {
        cleanupErrors.push(`cleanup(${entry.name}): ${redactDiagnostic(error, 120)}`);
      }
    }

    if (manualRequired || cleanupErrors.length > 0) {
      cleanupStatus = "manual";
      journal.status = "manual";
      journal.cleanupErrors = cleanupErrors;
      await persist().catch(() => undefined);
    } else {
      cleanupStatus = "clean";
      journal.status = "clean";
      journal.finishedAt = new Date().toISOString();
      await persist().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
    }
  }

  return {
    value: runValue,
    error: runError,
    cleanup: cleanupStatus,
    cleanupErrors,
    journalPath,
    aborted: controller.signal.aborted,
  };
}

function assertNonNegativeInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new LabInputError(`${label} must be a nonnegative safe integer.`);
  }
  return value;
}

function assertNullableDuration(value, label) {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new LabInputError(`${label} must be null or a nonnegative finite number.`);
  }
  return Math.round(value);
}

export function formatResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new LabInputError("Result must be an object.");
  }
  const runId = assertCleanString(result.runId, "result.runId", { maxLength: 64 });
  const revision = assertCleanString(result.revision, "result.revision", { maxLength: 64 });
  const scenario = assertCleanString(result.scenario, "result.scenario", { maxLength: 128 });
  if (!RUNTIMES.has(result.runtime)) {
    throw new LabInputError(`Invalid result.runtime: ${String(result.runtime)}`);
  }
  if (!OUTCOMES.has(result.outcome)) {
    throw new LabInputError(`Invalid result.outcome: ${String(result.outcome)}`);
  }
  if (!CLEANUPS.has(result.cleanup)) {
    throw new LabInputError(`Invalid result.cleanup: ${String(result.cleanup)}`);
  }

  return {
    runId,
    revision,
    scenario,
    runtime: result.runtime,
    outcome: result.outcome,
    reason: redactDiagnostic(result.reason ?? "", DIAGNOSTIC_MAX_CHARS),
    attempts: assertNonNegativeInt(result.attempts, "result.attempts"),
    errors: assertNonNegativeInt(result.errors, "result.errors"),
    staleSuccesses: assertNonNegativeInt(result.staleSuccesses, "result.staleSuccesses"),
    acknowledged: assertNonNegativeInt(result.acknowledged, "result.acknowledged"),
    missingAcknowledged: assertNonNegativeInt(result.missingAcknowledged, "result.missingAcknowledged"),
    firstSuccessMs: assertNullableDuration(result.firstSuccessMs, "result.firstSuccessMs"),
    stableMs: assertNullableDuration(result.stableMs, "result.stableMs"),
    cleanup: result.cleanup,
  };
}

export function exitCodeForResult(result) {
  const normalized = formatResult(result);
  if (normalized.outcome === "blocked") return EXIT_INVALID;
  if (normalized.outcome === "fail") return EXIT_FAIL;
  if (normalized.cleanup === "manual") return EXIT_FAIL;
  if (normalized.staleSuccesses > 0 || normalized.missingAcknowledged > 0) return EXIT_FAIL;
  return EXIT_PASS;
}

export function writeResult(result, stream = process.stdout) {
  const formatted = formatResult(result);
  const line = `${JSON.stringify(formatted)}\n`;
  stream.write(line);
  return formatted;
}

export async function currentGitRevision(cwd = process.cwd()) {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--short=10", "HEAD"], { cwd, timeout: 5_000, encoding: "utf8" });
    return stdout.trim() || "unknown";
  } catch {
    return "unknown";
  }
}

export async function statExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
