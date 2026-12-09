import { Effect } from "effect";
import { integration, IntegrationFailure, present, type TaggedFailure } from "../core/runtime/effect-boundary.js";
import {
  createZelavisClient,
  type MetricValue,
  type ZelavisHostTelemetrySnapshot,
  type ZelavisProjectTelemetrySnapshot,
} from "../sdk/fetch.js";

const usage = "zelavis metrics host|project <id> [--format json|prometheus|otlp] [--limit N] [--since ISO] [--url URL] [--token TOKEN] [--json]";

const fmtPercent = (value: MetricValue) => (value === null ? "unavailable" : `${value}%`);
const fmtMs = (value: MetricValue) => (value === null ? "unavailable" : `${value} ms`);
const fmtBytes = (value: MetricValue) => {
  if (value === null) return "unavailable";
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(2)} GiB`;
};

function renderHost(snapshot: ZelavisHostTelemetrySnapshot): string {
  const s = snapshot.latest;
  const lines = [
    `Host metrics at ${snapshot.generatedAt} (${snapshot.retention.sampleCount}/${snapshot.retention.maxHostSamples} samples retained)`,
    `  CPU:      ${fmtPercent(s.cpu.utilizationPercent)} (cores: ${s.cpu.coreCount ?? "unavailable"}, load1m: ${s.cpu.loadAverage1m ?? "unavailable"})`,
    `  Memory:   ${fmtPercent(s.memory.utilizationPercent)} (${fmtBytes(s.memory.usedBytes)} / ${fmtBytes(s.memory.totalBytes)}, RSS ${fmtBytes(s.memory.rssBytes)})`,
    `  Disk:     ${fmtPercent(s.disk.utilizationPercent)} (${fmtBytes(s.disk.usedBytes)} / ${fmtBytes(s.disk.totalBytes)}, data dir ${fmtBytes(s.disk.dataDirectoryBytes)})`,
    `  Network:  rx ${fmtBytes(s.network.rxBytes)} · tx ${fmtBytes(s.network.txBytes)}`,
    `  Requests: ${s.requests.total} total (${s.requests.errors5xx} 5xx, error rate ${fmtPercent(s.requests.errorRatePercent)}, p95 ${fmtMs(s.requests.p95LatencyMs)})`,
  ];
  if (snapshot.alerts.length > 0) {
    lines.push("  Alerts:");
    for (const alert of snapshot.alerts) {
      lines.push(`    [${alert.status}] ${alert.title}: ${alert.detail}`);
    }
  }
  return lines.join("\n");
}

function renderProject(snapshot: ZelavisProjectTelemetrySnapshot): string {
  const s = snapshot.latest;
  const lines = [
    `Project ${snapshot.projectId} metrics at ${snapshot.generatedAt} (${snapshot.retention.sampleCount}/${snapshot.retention.maxProjectSamples} samples retained)`,
    `  CPU:      ${fmtPercent(s.cpu.utilizationPercent)}`,
    `  Memory:   RSS ${fmtBytes(s.memory.rssBytes)}`,
    `  Disk:     ${fmtBytes(s.disk.bytes)}`,
    `  Network:  rx ${fmtBytes(s.network.rxBytes)} · tx ${fmtBytes(s.network.txBytes)}`,
    `  Requests: ${s.requests.total} total (${s.requests.errors5xx} 5xx, error rate ${fmtPercent(s.requests.errorRatePercent)}, p95 ${fmtMs(s.requests.p95LatencyMs)})`,
  ];
  if (snapshot.alerts.length > 0) {
    lines.push("  Alerts:");
    for (const alert of snapshot.alerts) {
      lines.push(`    [${alert.status}] ${alert.title}: ${alert.detail}`);
    }
  }
  return lines.join("\n");
}

/** `zelavis metrics host|project <id>` reads operational telemetry through the JS SDK client. */
const runMetricsCommandProgram = Effect.fn("MetricsCLI.run")(function* (
  args: readonly string[],
): Effect.fn.Return<void, TaggedFailure> {
  let url = "http://localhost:3000/zelavis";
  let token: string | undefined;
  let format: "json" | "prometheus" | "otlp" = "json";
  let limit: number | undefined;
  let since: string | undefined;
  let json = false;

  const [subject, ...rest] = args;
  if (subject === "--help" || subject === "-h" || subject === undefined) {
    console.log(usage);
    return;
  }
  if (subject !== "host" && subject !== "project") {
    return yield* new IntegrationFailure(new Error(`Unknown metrics subject "${subject}". ${usage}`));
  }
  let projectId: string | undefined;
  if (subject === "project") {
    projectId = rest.shift();
    if (!projectId || projectId.startsWith("--")) {
      return yield* new IntegrationFailure(new Error(`metrics project needs a Project id. ${usage}`));
    }
  }

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    const separator = arg.indexOf("=");
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    if (flag !== "--url" && flag !== "--token" && flag !== "--format" && flag !== "--limit" && flag !== "--since") {
      return yield* new IntegrationFailure(new Error(`Unknown metrics option "${arg}". ${usage}`));
    }
    const value = separator === -1 ? rest[++index] : arg.slice(separator + 1);
    if (!value) {
      return yield* new IntegrationFailure(new Error(`${flag} requires a value.`));
    }
    if (flag === "--url") url = value;
    else if (flag === "--token") token = value;
    else if (flag === "--since") since = value;
    else if (flag === "--limit") {
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return yield* new IntegrationFailure(new Error("--limit requires a positive integer."));
      }
      limit = parsed;
    } else if (flag === "--format") {
      if (value !== "json" && value !== "prometheus" && value !== "otlp") {
        return yield* new IntegrationFailure(new Error("--format must be json, prometheus, or otlp."));
      }
      format = value;
    }
  }

  const base = new URL(url);
  const client = createZelavisClient({
    baseUrl: base.origin,
    rootPath: base.pathname,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });

  const query = {
    ...(limit !== undefined ? { limit } : {}),
    ...(since !== undefined ? { since } : {}),
  };

  if (projectId !== undefined) {
    if (format === "prometheus") {
      console.log(yield* integration(() => client.metrics.projectPrometheus(projectId)));
      return;
    }
    if (format === "otlp") {
      console.log(JSON.stringify(yield* integration(() => client.metrics.projectOtlp(projectId)), null, 2));
      return;
    }
    const snapshot = yield* integration(() => client.metrics.project(projectId, query));
    console.log(json ? JSON.stringify(snapshot, null, 2) : renderProject(snapshot));
    return;
  }

  if (format === "prometheus") {
    console.log(yield* integration(() => client.metrics.hostPrometheus()));
    return;
  }
  if (format === "otlp") {
    console.log(JSON.stringify(yield* integration(() => client.metrics.hostOtlp()), null, 2));
    return;
  }
  const snapshot = yield* integration(() => client.metrics.host(query));
  console.log(json ? JSON.stringify(snapshot, null, 2) : renderHost(snapshot));
});

export function runMetricsCommand(args: readonly string[]): Promise<void> {
  return present(runMetricsCommandProgram(args));
}
