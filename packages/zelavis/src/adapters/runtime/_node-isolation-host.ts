import { Effect } from "effect";
import { present } from "../../core/runtime/effect-boundary.js";
import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import type {
  ZelavisIsolationHostProbes,
  ZelavisIsolationProbeCommandResult,
} from "../../isolation/host.js";

const COMMAND_TIMEOUT_MS = 5_000;
const OUTPUT_LIMIT = 256 * 1024;

/** Runs a fixed read-only isolation probe without a shell or inherited stdin. */
function runIsolationProbeCommand(
  executable: string,
  args: readonly string[],
): Promise<ZelavisIsolationProbeCommandResult> {
  return present(Effect.callback<ZelavisIsolationProbeCommandResult>((resume) => {
    const child = spawn(executable, [...args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let missing = false;
    let timedOut = false;
    let settled = false;
    const append = (current: string, chunk: Buffer) =>
      `${current}${chunk.toString("utf8")}`.slice(0, OUTPUT_LIMIT);
    child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
    child.once("error", (error: NodeJS.ErrnoException) => {
      missing = error.code === "ENOENT";
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, COMMAND_TIMEOUT_MS);
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(Effect.succeed({ code: code ?? 1, stdout, stderr, missing, timedOut }));
    });
    return Effect.sync(() => { clearTimeout(timer); });
  }));
}

/** Node binding for isolation detection probes. */
export function createNodeIsolationHostProbes(): ZelavisIsolationHostProbes {
  return Object.freeze({
    platform: process.platform,
    pathExists: (path: string) => access(path).then(() => true, () => false),
    readTextFile: (path: string) =>
      readFile(path, "utf8").then((value) => value, () => undefined),
    runProbeCommand: runIsolationProbeCommand,
  });
}
