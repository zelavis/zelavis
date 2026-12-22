import { spawn } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { Effect } from "effect";
import { integration, present } from "../../core/runtime/effect-boundary.js";

export class ZelavisConfinementError extends Error {
  readonly kind: "symlink" | "hardlink" | "depth-exceeded" | "entry-limit-exceeded";
  readonly offendingPath: string;

  constructor(
    kind: ZelavisConfinementError["kind"],
    offendingPath: string,
    message: string,
  ) {
    super(message);
    this.name = "ZelavisConfinementError";
    this.kind = kind;
    this.offendingPath = offendingPath;
  }
}

const MAX_SCAN_DEPTH = 32;
const MAX_SCAN_ENTRIES = 10_000;
const EXEC_TIMEOUT_MS = 10_000;
const OUTPUT_LIMIT = 64 * 1024;

/**
 * Verifies a Project directory tree contains zero symbolic links and zero
 * hardlinked files (`nlink > 1`), preventing symlink/hardlink confinement escapes.
 */
export function assertNoSymlinkOrHardlinkEscape(
  rootDir: string,
): Promise<{ readonly scannedEntries: number }> {
  return present(Effect.gen(function* () {
    const root = resolve(rootDir);
    const rootStat = yield* integration(() => lstat(root));
    if (rootStat.isSymbolicLink()) {
      return yield* Effect.fail(new ZelavisConfinementError(
        "symlink",
        ".",
        `Refusing symlinked Project root "${root}".`,
      ));
    }
    let scannedEntries = 0;
    const queue: Array<{ readonly dir: string; readonly depth: number }> = [
      { dir: root, depth: 0 },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.depth > MAX_SCAN_DEPTH) {
        return yield* Effect.fail(new ZelavisConfinementError(
          "depth-exceeded",
          relative(root, current.dir) || ".",
          `Project tree exceeded maximum confinement scan depth (${MAX_SCAN_DEPTH}).`,
        ));
      }
      const names = yield* integration(() => readdir(current.dir));
      for (const name of names) {
        scannedEntries += 1;
        if (scannedEntries > MAX_SCAN_ENTRIES) {
          return yield* Effect.fail(new ZelavisConfinementError(
            "entry-limit-exceeded",
            relative(root, join(current.dir, name)),
            `Project tree exceeded maximum confinement scan entries (${MAX_SCAN_ENTRIES}).`,
          ));
        }
        const fullPath = join(current.dir, name);
        const relPath = relative(root, fullPath);
        const stats = yield* integration(() => lstat(fullPath));
        if (stats.isSymbolicLink()) {
          return yield* Effect.fail(new ZelavisConfinementError(
            "symlink",
            relPath,
            `Symbolic link "${relPath}" is forbidden inside confined Project storage.`,
          ));
        }
        if (stats.isFile() && stats.nlink > 1) {
          return yield* Effect.fail(new ZelavisConfinementError(
            "hardlink",
            relPath,
            `Hardlinked file "${relPath}" (nlink=${stats.nlink}) is forbidden inside confined Project storage.`,
          ));
        }
        if (stats.isDirectory()) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
      }
    }
    return { scannedEntries };
  }));
}

interface CommandOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly missing: boolean;
  readonly durationMs: number;
}

function runBoundedCommand(
  executable: string,
  args: readonly string[],
): Promise<CommandOutcome> {
  return present(Effect.callback<CommandOutcome>((resume) => {
    const started = performance.now();
    const child = spawn(executable, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let missing = false;
    let settled = false;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = `${stdout}${chunk.toString("utf8")}`.slice(0, OUTPUT_LIMIT);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(0, OUTPUT_LIMIT);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      missing = error.code === "ENOENT";
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, EXEC_TIMEOUT_MS);
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(Effect.succeed({
        code: code ?? 1,
        stdout,
        stderr,
        missing,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
      }));
    });
    return Effect.sync(() => { clearTimeout(timer); });
  }));
}

export interface LinuxHardenedExecutionVerification {
  readonly supported: boolean;
  readonly reason?: string;
  readonly scannedEntries?: number;
  readonly unshareVerified?: boolean;
  readonly unshareDurationMs?: number;
  readonly systemdUnitVerified?: boolean;
  readonly systemdUnitDurationMs?: number;
  readonly isolatedUid?: number;
  readonly rootWriteBlocked?: boolean;
}

/**
 * Qualifies real Linux namespace (`unshare`) and hardened `systemd-run` unit
 * confinement against a Project directory tree on Linux hosts.
 */
export function verifyLinuxHardenedExecution(options: {
  readonly rootDir: string;
  readonly memoryMax?: string;
  readonly tasksMax?: number;
}): Promise<LinuxHardenedExecutionVerification> {
  return present(Effect.gen(function* () {
    const { scannedEntries } = yield* integration(() => assertNoSymlinkOrHardlinkEscape(options.rootDir));
    if (process.platform !== "linux") {
      return {
        supported: false,
        reason: `Native Linux hardened execution requires Linux (current platform: ${process.platform}).`,
        scannedEntries,
      };
    }
    if (process.getuid?.() !== 0) {
      return {
        supported: false,
        reason: "Native Linux hardened execution verification requires root privileges for unshare and system systemd-run.",
        scannedEntries,
      };
    }

    const unshare = yield* integration(() => runBoundedCommand("unshare", [
      "--mount",
      "--pid",
      "--fork",
      "--uts",
      "--ipc",
      "sh",
      "-c",
      "printf '%s' \"$$\"",
    ]));
    const unshareVerified = !unshare.missing && unshare.code === 0 && unshare.stdout.trim() === "1";

    const memoryMax = options.memoryMax ?? "64M";
    const tasksMax = options.tasksMax ?? 32;
    const unitName = `zelavis-hardened-qual-${process.pid}-${Date.now()}`;
    const systemdRun = yield* integration(() => runBoundedCommand("systemd-run", [
      "--wait",
      "--pipe",
      "--collect",
      `--unit=${unitName}`,
      "-p", "DynamicUser=yes",
      "-p", "PrivateTmp=yes",
      "-p", "ProtectSystem=strict",
      "-p", "ProtectHome=yes",
      "-p", "NoNewPrivileges=yes",
      "-p", `MemoryMax=${memoryMax}`,
      "-p", `TasksMax=${tasksMax}`,
      "/bin/sh",
      "-c",
      "uid=$(id -u); if touch /zelavis-root-escape-test 2>/dev/null; then w=allowed; else w=blocked; fi; printf '%s:%s' \"$uid\" \"$w\"",
    ]));

    const [uidRaw = "", writeStatus = ""] = systemdRun.stdout.trim().split(":");
    const isolatedUid = Number.parseInt(uidRaw, 10);
    const rootWriteBlocked = writeStatus === "blocked";
    const systemdUnitVerified =
      !systemdRun.missing &&
      systemdRun.code === 0 &&
      Number.isInteger(isolatedUid) &&
      isolatedUid >= 1_000 &&
      rootWriteBlocked;

    return {
      supported: true,
      scannedEntries,
      unshareVerified,
      unshareDurationMs: unshare.durationMs,
      systemdUnitVerified,
      systemdUnitDurationMs: systemdRun.durationMs,
      ...(Number.isInteger(isolatedUid) ? { isolatedUid } : {}),
      rootWriteBlocked,
    };
  }));
}
