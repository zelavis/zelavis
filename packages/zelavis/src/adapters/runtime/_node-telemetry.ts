import { spawn } from "node:child_process";
import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { integration, present } from "../../core/runtime/effect-boundary.js";
import {
  createOperationalTelemetryStore,
  type MetricValue,
  type ZelavisHostProbeSample,
  type ZelavisProjectProbeSample,
  type ZelavisTelemetryCollector,
  type ZelavisTelemetryControl,
} from "../../platform/telemetry.js";

const CMD_TIMEOUT_MS = 2_000;
const CMD_MAX_BYTES = 2 * 1024 * 1024;
const MAX_SCAN_ENTRIES = 5_000;
const PROJECT_FOLDER = /\/projects\/([a-z0-9][a-z0-9_-]{0,127})(?:\/|\s|$)/;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const runBoundedCommand = (command: string, args: readonly string[]) =>
  Effect.callback<string | undefined>((resume) => {
    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "ignore"],
      shell: false,
      env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C", LANG: "C" },
    });
    let output = "";
    let bytes = 0;
    let settled = false;
    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resume(Effect.succeed(value));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(undefined);
    }, CMD_TIMEOUT_MS);
    timer.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > CMD_MAX_BYTES) {
        child.kill("SIGKILL");
        finish(undefined);
        return;
      }
      output += chunk.toString("utf8");
    });
    child.once("error", () => finish(undefined));
    child.once("close", (code) => finish(code === 0 ? output : undefined));
    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
      }
    });
  });

const scanDirectoryBytes = Effect.fn("NodeTelemetry.scanDirectoryBytes")(function* (
  root: string,
  maxEntries = MAX_SCAN_ENTRIES,
): Effect.fn.Return<MetricValue> {
  const stack: string[] = [root];
  let total = 0;
  let seen = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = yield* integration(() => readdir(current, { withFileTypes: true })).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!entries) return null;
    for (const entry of entries) {
      seen += 1;
      if (seen > maxEntries) return null;
      const fullPath = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        const info = yield* integration(() => lstat(fullPath)).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (info) total += info.size;
      }
    }
  }
  return total;
});

function parseLinuxProcNetDev(text: string): { readonly rxBytes: number; readonly txBytes: number } | undefined {
  let rx = 0;
  let tx = 0;
  let matched = 0;
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const iface = line.slice(0, colon).trim();
    if (!iface || iface === "lo") continue;
    const fields = line.slice(colon + 1).trim().split(/\s+/);
    if (fields.length < 9) continue;
    const ifaceRx = Number(fields[0]);
    const ifaceTx = Number(fields[8]);
    if (!Number.isFinite(ifaceRx) || !Number.isFinite(ifaceTx)) continue;
    rx += ifaceRx;
    tx += ifaceTx;
    matched += 1;
  }
  return matched > 0 ? { rxBytes: rx, txBytes: tx } : undefined;
}

function parseDarwinNetstatIbn(text: string): { readonly rxBytes: number; readonly txBytes: number } | undefined {
  const lines = text.split("\n");
  const header = lines[0]?.trim().split(/\s+/) ?? [];
  const ibytesIdx = header.indexOf("Ibytes");
  const obytesIdx = header.indexOf("Obytes");
  if (ibytesIdx < 0 || obytesIdx < 0) return undefined;
  let rx = 0;
  let tx = 0;
  const seen = new Set<string>();
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i]?.trim().split(/\s+/) ?? [];
    if (cols.length <= Math.max(ibytesIdx, obytesIdx)) continue;
    const iface = cols[0] ?? "";
    const network = cols[2] ?? "";
    if (!iface || iface.startsWith("lo") || !network.startsWith("<Link#")) continue;
    if (seen.has(iface)) continue;
    const ifaceRx = Number(cols[ibytesIdx]);
    const ifaceTx = Number(cols[obytesIdx]);
    if (!Number.isFinite(ifaceRx) || !Number.isFinite(ifaceTx)) continue;
    seen.add(iface);
    rx += ifaceRx;
    tx += ifaceTx;
  }
  return seen.size > 0 ? { rxBytes: rx, txBytes: tx } : undefined;
}

const readNetworkCounters = Effect.fn("NodeTelemetry.readNetworkCounters")(function* () {
  if (process.platform === "linux") {
    const text = yield* integration(() => readFile("/proc/net/dev", "utf8")).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    return text ? parseLinuxProcNetDev(text) : undefined;
  }
  if (process.platform === "darwin") {
    const text = yield* runBoundedCommand("netstat", ["-ibn"]);
    return text ? parseDarwinNetstatIbn(text) : undefined;
  }
  return undefined;
});

function parseProjectProcessMetrics(
  listing: string,
  dataDirectory: string,
): Map<string, { cpuPercent: number; rssBytes: number }> {
  const byProject = new Map<string, { cpuPercent: number; rssBytes: number }>();
  const linePattern = /^\s*\d+\s+([0-9.]+)\s+(\d+)\s+(.*)$/;
  for (const line of listing.split("\n")) {
    const match = linePattern.exec(line);
    if (!match) continue;
    const pcpu = Number(match[1]);
    const rssKb = Number(match[2]);
    const command = match[3] ?? "";
    if (!command.includes(dataDirectory) && !/zelavis/i.test(command)) continue;
    const projectId = PROJECT_FOLDER.exec(command)?.[1];
    if (!projectId) continue;
    const prev = byProject.get(projectId) ?? { cpuPercent: 0, rssBytes: 0 };
    if (Number.isFinite(pcpu)) prev.cpuPercent = round2(prev.cpuPercent + pcpu);
    if (Number.isFinite(rssKb)) prev.rssBytes += rssKb * 1024;
    byProject.set(projectId, prev);
  }
  return byProject;
}

/**
 * Creates a real OS telemetry collector for Node on macOS and Linux.
 *
 * Unavailable probes return `null` rather than fabricating zero.
 */
export function createNodeTelemetryCollector(options: {
  readonly dataDirectory: string;
}): ZelavisTelemetryCollector {
  let prevCpu: { readonly idle: number; readonly total: number } | undefined;
  let prevNet: { readonly atMs: number; readonly rxBytes: number; readonly txBytes: number } | undefined;

  return {
    collectHost(): Promise<ZelavisHostProbeSample> {
      return present(
        Effect.gen(function* () {
          const coreList = cpus();
          const coreCount = coreList.length > 0 ? coreList.length : null;
          let idle = 0;
          let total = 0;
          for (const core of coreList) {
            idle += core.times.idle;
            total += core.times.user + core.times.nice + core.times.sys + core.times.idle + core.times.irq;
          }
          let cpuPercent: MetricValue = null;
          if (prevCpu && total > prevCpu.total) {
            const totalDelta = total - prevCpu.total;
            const idleDelta = Math.max(0, idle - prevCpu.idle);
            cpuPercent = round2(Math.min(100, Math.max(0, ((totalDelta - idleDelta) / totalDelta) * 100)));
          }
          if (total > 0) prevCpu = { idle, total };

          const loads = process.platform === "win32" ? undefined : loadavg();
          const totalMemBytes = totalmem();
          const freeMemBytes = freemem();
          const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);
          const procMem = process.memoryUsage();

          const fsStats = yield* integration(() => statfs(options.dataDirectory)).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          const diskTotal = fsStats ? fsStats.bsize * fsStats.blocks : null;
          const diskAvailable = fsStats ? fsStats.bsize * fsStats.bavail : null;
          const diskUsed = fsStats ? Math.max(0, fsStats.bsize * (fsStats.blocks - fsStats.bfree)) : null;
          const diskUtilization =
            diskTotal !== null && diskUsed !== null && diskTotal > 0
              ? round2(Math.min(100, Math.max(0, (diskUsed / diskTotal) * 100)))
              : null;
          const dataDirectoryBytes = yield* scanDirectoryBytes(options.dataDirectory);

          const netCounters = yield* readNetworkCounters();
          const nowMs = Date.now();
          let rxBytesPerSec: MetricValue = null;
          let txBytesPerSec: MetricValue = null;
          if (netCounters && prevNet && nowMs > prevNet.atMs) {
            const elapsedSec = (nowMs - prevNet.atMs) / 1000;
            if (netCounters.rxBytes >= prevNet.rxBytes) {
              rxBytesPerSec = round2((netCounters.rxBytes - prevNet.rxBytes) / elapsedSec);
            }
            if (netCounters.txBytes >= prevNet.txBytes) {
              txBytesPerSec = round2((netCounters.txBytes - prevNet.txBytes) / elapsedSec);
            }
          }
          if (netCounters) {
            prevNet = { atMs: nowMs, rxBytes: netCounters.rxBytes, txBytes: netCounters.txBytes };
          }

          return {
            cpu: {
              utilizationPercent: cpuPercent,
              loadAverage1m: loads ? round2(loads[0] ?? 0) : null,
              loadAverage5m: loads ? round2(loads[1] ?? 0) : null,
              loadAverage15m: loads ? round2(loads[2] ?? 0) : null,
              coreCount,
            },
            memory: {
              totalBytes: totalMemBytes > 0 ? totalMemBytes : null,
              usedBytes: totalMemBytes > 0 ? usedMemBytes : null,
              freeBytes: totalMemBytes > 0 ? freeMemBytes : null,
              rssBytes: Number.isFinite(procMem.rss) ? procMem.rss : null,
              heapUsedBytes: Number.isFinite(procMem.heapUsed) ? procMem.heapUsed : null,
              utilizationPercent: totalMemBytes > 0 ? round2((usedMemBytes / totalMemBytes) * 100) : null,
            },
            disk: {
              totalBytes: diskTotal,
              usedBytes: diskUsed,
              availableBytes: diskAvailable,
              dataDirectoryBytes,
              utilizationPercent: diskUtilization,
            },
            network: {
              rxBytes: netCounters?.rxBytes ?? null,
              txBytes: netCounters?.txBytes ?? null,
              rxBytesPerSec,
              txBytesPerSec,
            },
          };
        }),
      );
    },

    collectProjects(): Promise<readonly ZelavisProjectProbeSample[]> {
      return present(
        Effect.gen(function* () {
          const uid = process.getuid?.();
          const psText =
            uid !== undefined
              ? yield* runBoundedCommand("ps", ["-U", String(uid), "-o", "pid=,pcpu=,rss=,args="])
              : undefined;
          const procMap = psText ? parseProjectProcessMetrics(psText, options.dataDirectory) : new Map();
          const projectsRoot = join(options.dataDirectory, "projects");
          const dirEntries = yield* integration(() => readdir(projectsRoot, { withFileTypes: true })).pipe(
            Effect.orElseSucceed(() => []),
          );
          const ids = new Set<string>(procMap.keys());
          for (const entry of dirEntries) {
            if (entry.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(entry.name)) {
              ids.add(entry.name);
            }
          }
          const samples: ZelavisProjectProbeSample[] = [];
          for (const projectId of [...ids].sort()) {
            const proc = procMap.get(projectId);
            const diskBytes = yield* scanDirectoryBytes(join(projectsRoot, projectId), 2_000);
            samples.push({
              projectId,
              cpu: { utilizationPercent: proc ? proc.cpuPercent : null },
              memory: { rssBytes: proc ? proc.rssBytes : null },
              disk: { bytes: diskBytes },
            });
          }
          return samples;
        }),
      );
    },
  };
}

export function createNodeTelemetryControl(options: {
  readonly dataDirectory: string;
}): ZelavisTelemetryControl {
  return createOperationalTelemetryStore({
    collector: createNodeTelemetryCollector(options),
  });
}
