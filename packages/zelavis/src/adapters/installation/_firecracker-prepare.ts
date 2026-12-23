import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile, stat } from "node:fs/promises";
import { Effect } from "effect";
import { integration, present } from "../../core/runtime/effect-boundary.js";

const DEFAULT_PREFIX = "/opt/zelavis";
const KVM_DEVICE_PATH = "/dev/kvm";
const CGROUP_V2_PATH = "/sys/fs/cgroup/cgroup.controllers";
const OS_RELEASE_PATHS = ["/etc/os-release", "/usr/lib/os-release"] as const;
const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"] as const;
const RELEASE_PATH_PATTERN = /^\/opt\/zelavis\/releases\/[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u;
export const DEFAULT_FIRECRACKER_PREPARE_TIMEOUT_MS = 15 * 60_000;
export const STAGE_ONLY_FIRECRACKER_PREPARE_TIMEOUT_MS = 8 * 60_000;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_OS_RELEASE_BYTES = 64 * 1024;
const MAX_DIAGNOSTIC_CHARS = 512;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const KILL_GRACE_MS = 2_000;

export interface FirecrackerPathInfo {
  readonly isCharacterDevice: boolean;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  readonly isSymbolicLink: boolean;
  readonly uid: number;
  readonly mode: number;
  readonly size: number;
}

export interface FirecrackerCommandOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface FirecrackerAutoPrepareProbeHost {
  readonly platform: string;
  readonly arch: string;
  readonly uid: number | undefined;
  statPath(path: string): Effect.Effect<FirecrackerPathInfo | undefined>;
  canOpenReadWrite(path: string): Effect.Effect<boolean>;
  readText(path: string): Effect.Effect<string | undefined>;
  runCommand(
    command: string,
    args: readonly string[],
    options?: { readonly timeoutMs?: number; readonly maxBuffer?: number },
  ): Effect.Effect<FirecrackerCommandOutcome>;
}

export interface FirecrackerAutoPrepareInput {
  readonly system: boolean;
  readonly user: boolean;
  readonly dryRun: boolean;
  readonly instance: string;
  readonly prefix: string;
  readonly releasePath: string;
  readonly timeoutMs?: number;
  readonly host?: FirecrackerAutoPrepareProbeHost;
}

export type FirecrackerAutoPrepareProbeResult =
  | { readonly eligible: true; readonly scriptPath: string }
  | { readonly eligible: false; readonly reason: string };

export type FirecrackerAutoPrepareResult =
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "ready"; readonly detail: string; readonly scriptPath: string }
  | { readonly status: "failed"; readonly reason: string; readonly retryCommand: string };

function trySignal(targetPid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(targetPid, signal);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ESRCH" || code === "EPERM") return false;
    return false;
  }
}

function signalProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid || pid <= 0) return;
  if (!trySignal(-pid, signal)) {
    trySignal(pid, signal);
  }
}

function appendBounded(current: string, chunk: Buffer, limit: number): string {
  if (current.length >= limit) return current;
  return `${current}${chunk.toString("utf8")}`.slice(0, limit);
}

/**
 * Runs a host command in its own process group so timeouts and Effect
 * interruptions terminate the full process tree (including debootstrap/apt).
 */
const execBounded = (
  command: string,
  args: readonly string[],
  timeoutMs = PROBE_TIMEOUT_MS,
  maxBuffer = DEFAULT_MAX_OUTPUT_BYTES,
): Effect.Effect<FirecrackerCommandOutcome> =>
  Effect.callback<FirecrackerCommandOutcome>((resume) => {
    const child = spawn(command, [...args], {
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const terminateTree = () => {
      signalProcessGroup(child.pid, "SIGTERM");
      killTimer = setTimeout(() => { signalProcessGroup(child.pid, "SIGKILL"); }, KILL_GRACE_MS);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminateTree();
    }, timeoutMs);

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const finalStderr = timedOut
        ? `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}Command timed out after ${Math.round(timeoutMs / 1000)}s.`
        : stderr;
      resume(Effect.succeed({ code, stdout, stderr: finalStderr }));
    };

    child.stdout.on("data", (chunk: Buffer) => { stdout = appendBounded(stdout, chunk, maxBuffer); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = appendBounded(stderr, chunk, maxBuffer); });
    child.once("error", (error: Error) => {
      stderr = appendBounded(stderr, Buffer.from(error.message), maxBuffer);
      finish(1);
    });
    child.once("close", (code) => { finish(timedOut ? 124 : (code ?? 1)); });

    return Effect.sync(() => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (!settled) signalProcessGroup(child.pid, "SIGKILL");
    });
  });

/**
 * Reads a bounded root-owned metadata file, following standard distribution
 * symlinks such as `/etc/os-release -> ../usr/lib/os-release`.
 */
export const readTrustedMetadataFileProgram = Effect.fn("FirecrackerPrepare.readTrustedMetadata")(function* (
  path: string,
  options: { readonly requireRootOwned?: boolean } = {},
): Effect.fn.Return<string | undefined> {
  const requireRootOwned = options.requireRootOwned ?? true;
  return yield* Effect.gen(function* () {
    const info = yield* integration(() => stat(path));
    if (!info.isFile() || info.size > MAX_OS_RELEASE_BYTES) return undefined;
    if (requireRootOwned && (info.uid !== 0 || (info.mode & 0o022) !== 0)) return undefined;
    return yield* integration(() => readFile(path, "utf8"));
  }).pipe(Effect.orElseSucceed(() => undefined));
});

const defaultProbeHost = (): FirecrackerAutoPrepareProbeHost => ({
  platform: process.platform,
  arch: process.arch,
  uid: process.getuid?.(),
  statPath: (path) =>
    integration(() => lstat(path)).pipe(
      Effect.map((info): FirecrackerPathInfo => ({
        isCharacterDevice: info.isCharacterDevice(),
        isDirectory: info.isDirectory(),
        isFile: info.isFile(),
        isSymbolicLink: info.isSymbolicLink(),
        uid: info.uid,
        mode: info.mode,
        size: info.size,
      })),
      Effect.orElseSucceed(() => undefined),
    ),
  canOpenReadWrite: (path) =>
    Effect.acquireUseRelease(
      integration(() => open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))),
      () => Effect.succeed(true),
      (handle) => integration(() => handle.close()).pipe(Effect.orElseSucceed(() => undefined)),
    ).pipe(Effect.orElseSucceed(() => false)),
  readText: (path) => readTrustedMetadataFileProgram(path),
  runCommand: (command, args, options) =>
    execBounded(command, args, options?.timeoutMs ?? PROBE_TIMEOUT_MS, options?.maxBuffer ?? DEFAULT_MAX_OUTPUT_BYTES),
});

export function parseOsReleaseFields(content: string): Readonly<Record<string, string>> {
  const fields: Record<string, string> = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return fields;
}

function summarizeFailureOutput(stdout: string, stderr: string, code: number): string {
  const lines = `${stderr}\n${stdout}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/token|password|secret/i.test(line) ? "[redacted]" : line));
  const summary = lines.slice(-4).join(" | ") || `prepare.sh exited with status ${code}`;
  return summary.length > MAX_DIAGNOSTIC_CHARS ? summary.slice(0, MAX_DIAGNOSTIC_CHARS) : summary;
}

function trustedParentChain(releasePath: string): readonly string[] {
  return [
    DEFAULT_PREFIX,
    `${DEFAULT_PREFIX}/releases`,
    releasePath,
    `${releasePath}/platform`,
    `${releasePath}/platform/dist`,
    `${releasePath}/platform/dist/installation-assets`,
    `${releasePath}/platform/dist/installation-assets/firecracker`,
  ];
}

/**
 * Checks whether this host is an eligible, supported KVM system for automatic
 * Firecracker guest preparation. Never mutates host state or touches the network.
 */
export const probeFirecrackerAutoPrepareProgram = Effect.fn("FirecrackerPrepare.probe")(function* (
  input: FirecrackerAutoPrepareInput,
): Effect.fn.Return<FirecrackerAutoPrepareProbeResult> {
  if (!input.system || input.user || input.dryRun || input.instance !== "default" || input.prefix !== DEFAULT_PREFIX) {
    return { eligible: false, reason: "Automatic Firecracker guest preparation runs only for the default Linux system installation." };
  }
  const host = input.host ?? defaultProbeHost();
  if (host.platform !== "linux" || host.arch !== "x64") {
    return { eligible: false, reason: `Unsupported platform/architecture (${host.platform}/${host.arch}) for automatic Firecracker guest preparation.` };
  }
  if (host.uid !== 0) {
    return { eligible: false, reason: "Automatic Firecracker guest preparation requires root privileges." };
  }
  if (!RELEASE_PATH_PATTERN.test(input.releasePath)) {
    return { eligible: false, reason: "Release path is outside /opt/zelavis/releases/<version>." };
  }
  for (const marker of CONTAINER_MARKERS) {
    if (yield* host.statPath(marker)) {
      return { eligible: false, reason: "Containerized host is excluded from automatic KVM guest preparation." };
    }
  }
  const kvmInfo = yield* host.statPath(KVM_DEVICE_PATH);
  if (!kvmInfo || kvmInfo.isSymbolicLink || !kvmInfo.isCharacterDevice) {
    return { eligible: false, reason: "/dev/kvm character device is unavailable." };
  }
  if ((kvmInfo.mode & 0o002) !== 0) {
    return { eligible: false, reason: "/dev/kvm must not be world-writable." };
  }
  if (!(yield* host.canOpenReadWrite(KVM_DEVICE_PATH))) {
    return { eligible: false, reason: "/dev/kvm could not be opened read-write." };
  }
  if (!(yield* host.statPath(CGROUP_V2_PATH))) {
    return { eligible: false, reason: "Linux cgroup v2 is unavailable." };
  }
  let osReleaseText: string | undefined;
  for (const candidate of OS_RELEASE_PATHS) {
    osReleaseText = yield* host.readText(candidate);
    if (osReleaseText !== undefined) break;
  }
  const osFields = osReleaseText ? parseOsReleaseFields(osReleaseText) : {};
  if (osFields.ID !== "ubuntu" || osFields.VERSION_CODENAME !== "noble") {
    return { eligible: false, reason: "Automatic Firecracker guest assembly currently supports Ubuntu 24.04 (noble) only." };
  }
  const systemdEnv = yield* host.runCommand("systemctl", ["show-environment"]);
  if (systemdEnv.code !== 0) {
    return { eligible: false, reason: "Active systemd system manager is unavailable." };
  }
  const hostAgent = yield* host.runCommand("systemctl", ["is-active", "--quiet", "zelavis-host-agent.service"]);
  if (hostAgent.code !== 0) {
    return { eligible: false, reason: "System host Agent (zelavis-host-agent.service) is not active." };
  }
  const zelavisGroup = yield* host.runCommand("getent", ["group", "zelavis"]);
  if (zelavisGroup.code !== 0) {
    return { eligible: false, reason: "Required zelavis system group is missing." };
  }
  for (const directory of trustedParentChain(input.releasePath)) {
    const dirInfo = yield* host.statPath(directory);
    if (!dirInfo || dirInfo.isSymbolicLink || !dirInfo.isDirectory || dirInfo.uid !== 0 || (dirInfo.mode & 0o022) !== 0) {
      return { eligible: false, reason: `Root-owned Firecracker builder parent directory is missing or unsafe: ${directory}.` };
    }
  }
  const scriptPath = `${input.releasePath}/platform/dist/installation-assets/firecracker/prepare.sh`;
  const scriptInfo = yield* host.statPath(scriptPath);
  if (!scriptInfo || scriptInfo.isSymbolicLink || !scriptInfo.isFile || scriptInfo.uid !== 0 || (scriptInfo.mode & 0o022) !== 0) {
    return { eligible: false, reason: "Root-owned Firecracker profile builder is missing or has unsafe permissions." };
  }
  return { eligible: true, scriptPath };
});

/**
 * Automatically prepares or verifies `/etc/zelavis/firecracker/<release>/`
 * exclusively on supported KVM systems. Non-KVM and unsupported hosts are
 * skipped with zero downloads or package-manager invocations.
 */
export const prepareFirecrackerGuestIfSupportedProgram = Effect.fn("FirecrackerPrepare.run")(function* (
  input: FirecrackerAutoPrepareInput,
): Effect.fn.Return<FirecrackerAutoPrepareResult> {
  const probe = yield* probeFirecrackerAutoPrepareProgram(input);
  if (!probe.eligible) {
    return { status: "skipped", reason: probe.reason };
  }
  const host = input.host ?? defaultProbeHost();
  const timeoutMs = input.timeoutMs ?? DEFAULT_FIRECRACKER_PREPARE_TIMEOUT_MS;
  const outcome = yield* host.runCommand(
    "/bin/bash",
    [probe.scriptPath, "--release", input.releasePath],
    { timeoutMs, maxBuffer: 8 * 1024 * 1024 },
  );
  if (outcome.code === 0) {
    const lastLine = outcome.stdout.split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
    return {
      status: "ready",
      detail: lastLine ?? "Prepared Firecracker guest profile.",
      scriptPath: probe.scriptPath,
    };
  }
  return {
    status: "failed",
    reason: summarizeFailureOutput(outcome.stdout, outcome.stderr, outcome.code),
    retryCommand: `sudo bash ${probe.scriptPath} --release ${input.releasePath}`,
  };
});

export function probeFirecrackerAutoPrepare(input: FirecrackerAutoPrepareInput): Promise<FirecrackerAutoPrepareProbeResult> {
  return present(probeFirecrackerAutoPrepareProgram(input));
}

export function prepareFirecrackerGuestIfSupported(input: FirecrackerAutoPrepareInput): Promise<FirecrackerAutoPrepareResult> {
  return present(prepareFirecrackerGuestIfSupportedProgram(input));
}

export function readTrustedMetadataFile(path: string, options?: { readonly requireRootOwned?: boolean }): Promise<string | undefined> {
  return present(readTrustedMetadataFileProgram(path, options));
}
