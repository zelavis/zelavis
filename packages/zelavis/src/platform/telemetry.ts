import { Effect } from "effect";
import { integration, present, type IntegrationFailure } from "../core/runtime/effect-boundary.js";

/**
 * Shared operational telemetry capability for host and per-Project metrics.
 *
 * Runtime-neutral: owns the bounded history ring buffers, request latency and
 * error accounting, alert threshold evaluation, and optional Prometheus / OTLP
 * exporters. Host OS probes live in `adapters/runtime/_node-telemetry.ts`.
 *
 * Invariant: `null` explicitly represents an unavailable metric sample and is
 * never coerced to `0`. Exporters omit `null` series rather than emitting fake
 * zeroes, and alerts over unavailable metrics evaluate to `"unavailable"`.
 */

export const TELEMETRY_DEFAULT_MAX_HOST_SAMPLES = 360;
export const TELEMETRY_DEFAULT_MAX_PROJECT_SAMPLES = 180;
export const TELEMETRY_DEFAULT_MAX_TRACKED_PROJECTS = 256;
export const TELEMETRY_DEFAULT_MAX_LATENCY_WINDOW = 512;
export const TELEMETRY_MAX_QUERY_LIMIT = 360;

export type MetricValue = number | null;

export interface ZelavisRequestWindowMetrics {
  readonly total: number;
  readonly errors4xx: number;
  readonly errors5xx: number;
  /** Fraction in [0, 100], or `null` when `total === 0`. */
  readonly errorRatePercent: MetricValue;
  readonly avgLatencyMs: MetricValue;
  readonly p95LatencyMs: MetricValue;
  readonly maxLatencyMs: MetricValue;
}

export interface ZelavisHostMetricsSample {
  readonly timestamp: string;
  readonly cpu: {
    readonly utilizationPercent: MetricValue;
    readonly loadAverage1m: MetricValue;
    readonly loadAverage5m: MetricValue;
    readonly loadAverage15m: MetricValue;
    readonly coreCount: MetricValue;
  };
  readonly memory: {
    readonly totalBytes: MetricValue;
    readonly usedBytes: MetricValue;
    readonly freeBytes: MetricValue;
    readonly rssBytes: MetricValue;
    readonly heapUsedBytes: MetricValue;
    readonly utilizationPercent: MetricValue;
  };
  readonly disk: {
    readonly totalBytes: MetricValue;
    readonly usedBytes: MetricValue;
    readonly availableBytes: MetricValue;
    readonly dataDirectoryBytes: MetricValue;
    readonly utilizationPercent: MetricValue;
  };
  readonly network: {
    readonly rxBytes: MetricValue;
    readonly txBytes: MetricValue;
    readonly rxBytesPerSec: MetricValue;
    readonly txBytesPerSec: MetricValue;
  };
  readonly requests: ZelavisRequestWindowMetrics;
}

export interface ZelavisProjectMetricsSample {
  readonly projectId: string;
  readonly timestamp: string;
  readonly cpu: {
    readonly utilizationPercent: MetricValue;
  };
  readonly memory: {
    readonly rssBytes: MetricValue;
  };
  readonly disk: {
    readonly bytes: MetricValue;
  };
  readonly network: {
    readonly rxBytes: number;
    readonly txBytes: number;
  };
  readonly requests: ZelavisRequestWindowMetrics;
}

export type ZelavisAlertMetricKey =
  | "cpu.utilizationPercent"
  | "memory.utilizationPercent"
  | "disk.utilizationPercent"
  | "requests.errorRatePercent";

export interface ZelavisMetricAlertRule {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly metric: ZelavisAlertMetricKey;
  readonly warningThreshold: number;
  readonly criticalThreshold: number;
  readonly unit: "%" | "ms";
  /** Minimum request count before error-rate alerts evaluate to ok/warn/critical. */
  readonly minRequests?: number;
}

export type ZelavisAlertStatus = "ok" | "warning" | "critical" | "unavailable";

export interface ZelavisMetricAlertEvaluation {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly metric: ZelavisAlertMetricKey;
  readonly status: ZelavisAlertStatus;
  readonly value: MetricValue;
  readonly warningThreshold: number;
  readonly criticalThreshold: number;
  readonly unit: "%" | "ms";
  readonly detail: string;
}

export const DEFAULT_HOST_ALERT_RULES: readonly ZelavisMetricAlertRule[] = Object.freeze([
  Object.freeze({
    id: "cpu.high",
    title: "Sustained CPU",
    description: "Warn above 70%, mark critical above 90%.",
    metric: "cpu.utilizationPercent",
    warningThreshold: 70,
    criticalThreshold: 90,
    unit: "%",
  }),
  Object.freeze({
    id: "memory.high",
    title: "Memory pressure",
    description: "Warn above 80% used RAM, mark critical above 95%.",
    metric: "memory.utilizationPercent",
    warningThreshold: 80,
    criticalThreshold: 95,
    unit: "%",
  }),
  Object.freeze({
    id: "disk.high",
    title: "Disk capacity",
    description: "Warn above 80% volume usage, mark critical above 92%.",
    metric: "disk.utilizationPercent",
    warningThreshold: 80,
    criticalThreshold: 92,
    unit: "%",
  }),
  Object.freeze({
    id: "requests.errors",
    title: "Request error rate",
    description: "Warn above 5% 5xx errors, mark critical above 15%.",
    metric: "requests.errorRatePercent",
    warningThreshold: 5,
    criticalThreshold: 15,
    unit: "%",
    minRequests: 10,
  }),
]);

export const DEFAULT_PROJECT_ALERT_RULES: readonly ZelavisMetricAlertRule[] = Object.freeze([
  Object.freeze({
    id: "project.cpu.high",
    title: "Project CPU",
    description: "Warn above 70%, mark critical above 90%.",
    metric: "cpu.utilizationPercent",
    warningThreshold: 70,
    criticalThreshold: 90,
    unit: "%",
  }),
  Object.freeze({
    id: "project.requests.errors",
    title: "Project error rate",
    description: "Warn above 5% 5xx errors, mark critical above 15%.",
    metric: "requests.errorRatePercent",
    warningThreshold: 5,
    criticalThreshold: 15,
    unit: "%",
    minRequests: 10,
  }),
]);

export interface ZelavisTelemetryQuery {
  readonly limit?: number;
  readonly since?: string;
}

export interface ZelavisHostTelemetrySnapshot {
  readonly generatedAt: string;
  readonly retention: {
    readonly maxHostSamples: number;
    readonly maxProjectSamples: number;
    readonly sampleCount: number;
  };
  readonly latest: ZelavisHostMetricsSample;
  readonly samples: readonly ZelavisHostMetricsSample[];
  readonly alerts: readonly ZelavisMetricAlertEvaluation[];
  readonly projects: readonly ZelavisProjectMetricsSample[];
}

export interface ZelavisProjectTelemetrySnapshot {
  readonly projectId: string;
  readonly generatedAt: string;
  readonly retention: {
    readonly maxProjectSamples: number;
    readonly sampleCount: number;
  };
  readonly latest: ZelavisProjectMetricsSample;
  readonly samples: readonly ZelavisProjectMetricsSample[];
  readonly alerts: readonly ZelavisMetricAlertEvaluation[];
}

export interface ZelavisRequestMetricInput {
  readonly projectId?: string;
  readonly status: number;
  readonly durationMs: number;
  readonly requestBytes?: number;
  readonly responseBytes?: number;
}

export interface ZelavisHostProbeSample {
  readonly cpu: ZelavisHostMetricsSample["cpu"];
  readonly memory: ZelavisHostMetricsSample["memory"];
  readonly disk: ZelavisHostMetricsSample["disk"];
  readonly network: ZelavisHostMetricsSample["network"];
}

export interface ZelavisProjectProbeSample {
  readonly projectId: string;
  readonly cpu: ZelavisProjectMetricsSample["cpu"];
  readonly memory: ZelavisProjectMetricsSample["memory"];
  readonly disk: ZelavisProjectMetricsSample["disk"];
}

/** Host-specific OS probe contract implemented by runtime adapters (e.g. Node). */
export interface ZelavisTelemetryCollector {
  collectHost(): Promise<ZelavisHostProbeSample>;
  collectProjects?(): Promise<readonly ZelavisProjectProbeSample[]>;
}

export interface ZelavisTelemetryControl {
  recordRequest(event: ZelavisRequestMetricInput): void;
  collectNow(): Promise<ZelavisHostMetricsSample>;
  host(query?: ZelavisTelemetryQuery): Promise<ZelavisHostTelemetrySnapshot>;
  project(projectId: string, query?: ZelavisTelemetryQuery): Promise<ZelavisProjectTelemetrySnapshot>;
  exportPrometheus(options?: { readonly projectId?: string }): Promise<string>;
  exportOtlpJson(options?: { readonly projectId?: string }): Promise<Record<string, unknown>>;
  start(intervalMs?: number): void;
  stop(): void;
}

export interface CreateTelemetryStoreOptions {
  readonly collector?: ZelavisTelemetryCollector;
  readonly maxHostSamples?: number;
  readonly maxProjectSamples?: number;
  readonly maxTrackedProjects?: number;
  readonly maxLatencySamples?: number;
  readonly hostAlertRules?: readonly ZelavisMetricAlertRule[];
  readonly projectAlertRules?: readonly ZelavisMetricAlertRule[];
  readonly now?: () => Date;
}

interface RequestAccumulator {
  total: number;
  errors4xx: number;
  errors5xx: number;
  latencySumMs: number;
  maxLatencyMs: number;
  latencies: number[];
  rxBytes: number;
  txBytes: number;
}

function createAccumulator(): RequestAccumulator {
  return {
    total: 0,
    errors4xx: 0,
    errors5xx: 0,
    latencySumMs: 0,
    maxLatencyMs: 0,
    latencies: [],
    rxBytes: 0,
    txBytes: 0,
  };
}

function roundMetric(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function computeP95(values: readonly number[]): MetricValue {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return roundMetric(sorted[index]!);
}

function summarizeRequests(acc: RequestAccumulator): ZelavisRequestWindowMetrics {
  if (acc.total === 0) {
    return {
      total: 0,
      errors4xx: 0,
      errors5xx: 0,
      errorRatePercent: null,
      avgLatencyMs: null,
      p95LatencyMs: null,
      maxLatencyMs: null,
    };
  }
  return {
    total: acc.total,
    errors4xx: acc.errors4xx,
    errors5xx: acc.errors5xx,
    errorRatePercent: roundMetric((acc.errors5xx / acc.total) * 100),
    avgLatencyMs: roundMetric(acc.latencySumMs / acc.total),
    p95LatencyMs: computeP95(acc.latencies),
    maxLatencyMs: roundMetric(acc.maxLatencyMs),
  };
}

function recordInto(acc: RequestAccumulator, event: ZelavisRequestMetricInput, maxLatencySamples: number): void {
  acc.total += 1;
  if (event.status >= 400 && event.status < 500) acc.errors4xx += 1;
  if (event.status >= 500) acc.errors5xx += 1;
  const duration = Number.isFinite(event.durationMs) && event.durationMs >= 0 ? event.durationMs : 0;
  acc.latencySumMs += duration;
  if (duration > acc.maxLatencyMs) acc.maxLatencyMs = duration;
  if (acc.latencies.length < maxLatencySamples) {
    acc.latencies.push(duration);
  } else {
    acc.latencies[(acc.total - 1) % maxLatencySamples] = duration;
  }
  if (typeof event.requestBytes === "number" && Number.isFinite(event.requestBytes) && event.requestBytes > 0) {
    acc.rxBytes += Math.trunc(event.requestBytes);
  }
  if (typeof event.responseBytes === "number" && Number.isFinite(event.responseBytes) && event.responseBytes > 0) {
    acc.txBytes += Math.trunc(event.responseBytes);
  }
}

function emptyHostProbe(): ZelavisHostProbeSample {
  return {
    cpu: {
      utilizationPercent: null,
      loadAverage1m: null,
      loadAverage5m: null,
      loadAverage15m: null,
      coreCount: null,
    },
    memory: {
      totalBytes: null,
      usedBytes: null,
      freeBytes: null,
      rssBytes: null,
      heapUsedBytes: null,
      utilizationPercent: null,
    },
    disk: {
      totalBytes: null,
      usedBytes: null,
      availableBytes: null,
      dataDirectoryBytes: null,
      utilizationPercent: null,
    },
    network: {
      rxBytes: null,
      txBytes: null,
      rxBytesPerSec: null,
      txBytesPerSec: null,
    },
  };
}

function readMetricFromHost(sample: ZelavisHostMetricsSample, key: ZelavisAlertMetricKey): { value: MetricValue; requests: number } {
  switch (key) {
    case "cpu.utilizationPercent":
      return { value: sample.cpu.utilizationPercent, requests: sample.requests.total };
    case "memory.utilizationPercent":
      return { value: sample.memory.utilizationPercent, requests: sample.requests.total };
    case "disk.utilizationPercent":
      return { value: sample.disk.utilizationPercent, requests: sample.requests.total };
    case "requests.errorRatePercent":
      return { value: sample.requests.errorRatePercent, requests: sample.requests.total };
  }
}

function readMetricFromProject(sample: ZelavisProjectMetricsSample, key: ZelavisAlertMetricKey): { value: MetricValue; requests: number } {
  switch (key) {
    case "cpu.utilizationPercent":
      return { value: sample.cpu.utilizationPercent, requests: sample.requests.total };
    case "memory.utilizationPercent":
    case "disk.utilizationPercent":
      return { value: null, requests: sample.requests.total };
    case "requests.errorRatePercent":
      return { value: sample.requests.errorRatePercent, requests: sample.requests.total };
  }
}

export function evaluateAlertRules(
  rules: readonly ZelavisMetricAlertRule[],
  read: (metric: ZelavisAlertMetricKey) => { readonly value: MetricValue; readonly requests: number },
): readonly ZelavisMetricAlertEvaluation[] {
  return rules.map((rule) => {
    const { value, requests } = read(rule.metric);
    if (value === null || (rule.minRequests !== undefined && requests < rule.minRequests)) {
      return {
        id: rule.id,
        title: rule.title,
        description: rule.description,
        metric: rule.metric,
        status: "unavailable" as const,
        value,
        warningThreshold: rule.warningThreshold,
        criticalThreshold: rule.criticalThreshold,
        unit: rule.unit,
        detail:
          value === null
            ? "Sample unavailable on this host."
            : `Waiting for at least ${rule.minRequests} requests (${requests} observed).`,
      };
    }
    const status: ZelavisAlertStatus =
      value >= rule.criticalThreshold
        ? "critical"
        : value >= rule.warningThreshold
          ? "warning"
          : "ok";
    return {
      id: rule.id,
      title: rule.title,
      description: rule.description,
      metric: rule.metric,
      status,
      value,
      warningThreshold: rule.warningThreshold,
      criticalThreshold: rule.criticalThreshold,
      unit: rule.unit,
      detail: `${value}${rule.unit} (warn >= ${rule.warningThreshold}${rule.unit}, critical >= ${rule.criticalThreshold}${rule.unit})`,
    };
  });
}

function filterSamples<T extends { readonly timestamp: string }>(
  samples: readonly T[],
  query?: ZelavisTelemetryQuery,
): readonly T[] {
  let out = samples;
  if (query?.since) {
    const sinceMs = Date.parse(query.since);
    if (Number.isFinite(sinceMs)) {
      out = out.filter((sample) => Date.parse(sample.timestamp) >= sinceMs);
    }
  }
  const limit =
    query?.limit !== undefined && Number.isSafeInteger(query.limit) && query.limit > 0
      ? Math.min(query.limit, TELEMETRY_MAX_QUERY_LIMIT)
      : undefined;
  return limit !== undefined && out.length > limit ? out.slice(-limit) : [...out];
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function pushPromGauge(
  lines: string[],
  name: string,
  help: string,
  value: MetricValue,
  labels?: Readonly<Record<string, string>>,
): void {
  if (value === null || !Number.isFinite(value)) return;
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} gauge`);
  const labelText =
    labels && Object.keys(labels).length > 0
      ? `{${Object.entries(labels).map(([k, v]) => `${k}="${escapePromLabel(v)}"`).join(",")}}`
      : "";
  lines.push(`${name}${labelText} ${value}`);
}

function pushPromCounter(
  lines: string[],
  name: string,
  help: string,
  value: MetricValue,
  labels?: Readonly<Record<string, string>>,
): void {
  if (value === null || !Number.isFinite(value)) return;
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} counter`);
  const labelText =
    labels && Object.keys(labels).length > 0
      ? `{${Object.entries(labels).map(([k, v]) => `${k}="${escapePromLabel(v)}"`).join(",")}}`
      : "";
  lines.push(`${name}${labelText} ${value}`);
}

/** Formats a host or Project telemetry snapshot as Prometheus text exposition, omitting unavailable (`null`) metrics. */
export function formatPrometheusTelemetry(
  input:
    | { readonly kind: "host"; readonly snapshot: ZelavisHostTelemetrySnapshot }
    | { readonly kind: "project"; readonly snapshot: ZelavisProjectTelemetrySnapshot },
): string {
  const lines: string[] = [];
  if (input.kind === "host") {
    const s = input.snapshot.latest;
    pushPromGauge(lines, "zelavis_host_cpu_utilization_percent", "Host CPU utilization percentage", s.cpu.utilizationPercent);
    pushPromGauge(lines, "zelavis_host_load_average_1m", "Host 1-minute load average", s.cpu.loadAverage1m);
    pushPromGauge(lines, "zelavis_host_cpu_cores", "Host logical CPU core count", s.cpu.coreCount);
    pushPromGauge(lines, "zelavis_host_memory_total_bytes", "Total host memory in bytes", s.memory.totalBytes);
    pushPromGauge(lines, "zelavis_host_memory_used_bytes", "Used host memory in bytes", s.memory.usedBytes);
    pushPromGauge(lines, "zelavis_host_memory_utilization_percent", "Host memory utilization percentage", s.memory.utilizationPercent);
    pushPromGauge(lines, "zelavis_process_resident_memory_bytes", "Platform process RSS in bytes", s.memory.rssBytes);
    pushPromGauge(lines, "zelavis_host_disk_total_bytes", "Total filesystem bytes", s.disk.totalBytes);
    pushPromGauge(lines, "zelavis_host_disk_used_bytes", "Used filesystem bytes", s.disk.usedBytes);
    pushPromGauge(lines, "zelavis_host_disk_available_bytes", "Available filesystem bytes", s.disk.availableBytes);
    pushPromGauge(lines, "zelavis_data_directory_bytes", "Zelavis data directory size in bytes", s.disk.dataDirectoryBytes);
    pushPromGauge(lines, "zelavis_host_disk_utilization_percent", "Host disk utilization percentage", s.disk.utilizationPercent);
    pushPromCounter(lines, "zelavis_host_network_rx_bytes_total", "Cumulative host network receive bytes", s.network.rxBytes);
    pushPromCounter(lines, "zelavis_host_network_tx_bytes_total", "Cumulative host network transmit bytes", s.network.txBytes);
    pushPromCounter(lines, "zelavis_http_requests_total", "Observed Platform HTTP requests", s.requests.total);
    pushPromCounter(lines, "zelavis_http_requests_4xx_total", "Observed Platform HTTP 4xx responses", s.requests.errors4xx);
    pushPromCounter(lines, "zelavis_http_requests_5xx_total", "Observed Platform HTTP 5xx responses", s.requests.errors5xx);
    pushPromGauge(lines, "zelavis_http_request_error_rate_percent", "Observed Platform HTTP 5xx error rate percent", s.requests.errorRatePercent);
    pushPromGauge(lines, "zelavis_http_request_latency_avg_ms", "Observed Platform HTTP average latency in ms", s.requests.avgLatencyMs);
    pushPromGauge(lines, "zelavis_http_request_latency_p95_ms", "Observed Platform HTTP p95 latency in ms", s.requests.p95LatencyMs);
    for (const p of input.snapshot.projects) {
      const labels = { project_id: p.projectId };
      pushPromGauge(lines, "zelavis_project_cpu_utilization_percent", "Per-Project CPU utilization percentage", p.cpu.utilizationPercent, labels);
      pushPromGauge(lines, "zelavis_project_memory_rss_bytes", "Per-Project RSS memory in bytes", p.memory.rssBytes, labels);
      pushPromGauge(lines, "zelavis_project_disk_bytes", "Per-Project disk usage in bytes", p.disk.bytes, labels);
      pushPromCounter(lines, "zelavis_project_network_rx_bytes_total", "Per-Project observed ingress bytes", p.network.rxBytes, labels);
      pushPromCounter(lines, "zelavis_project_network_tx_bytes_total", "Per-Project observed egress bytes", p.network.txBytes, labels);
      pushPromCounter(lines, "zelavis_project_http_requests_total", "Per-Project observed HTTP requests", p.requests.total, labels);
      pushPromGauge(lines, "zelavis_project_http_latency_p95_ms", "Per-Project HTTP p95 latency in ms", p.requests.p95LatencyMs, labels);
    }
  } else {
    const p = input.snapshot.latest;
    const labels = { project_id: p.projectId };
    pushPromGauge(lines, "zelavis_project_cpu_utilization_percent", "Per-Project CPU utilization percentage", p.cpu.utilizationPercent, labels);
    pushPromGauge(lines, "zelavis_project_memory_rss_bytes", "Per-Project RSS memory in bytes", p.memory.rssBytes, labels);
    pushPromGauge(lines, "zelavis_project_disk_bytes", "Per-Project disk usage in bytes", p.disk.bytes, labels);
    pushPromCounter(lines, "zelavis_project_network_rx_bytes_total", "Per-Project observed ingress bytes", p.network.rxBytes, labels);
    pushPromCounter(lines, "zelavis_project_network_tx_bytes_total", "Per-Project observed egress bytes", p.network.txBytes, labels);
    pushPromCounter(lines, "zelavis_project_http_requests_total", "Per-Project observed HTTP requests", p.requests.total, labels);
    pushPromCounter(lines, "zelavis_project_http_requests_4xx_total", "Per-Project observed HTTP 4xx responses", p.requests.errors4xx, labels);
    pushPromCounter(lines, "zelavis_project_http_requests_5xx_total", "Per-Project observed HTTP 5xx responses", p.requests.errors5xx, labels);
    pushPromGauge(lines, "zelavis_project_http_error_rate_percent", "Per-Project HTTP 5xx error rate percent", p.requests.errorRatePercent, labels);
    pushPromGauge(lines, "zelavis_project_http_latency_avg_ms", "Per-Project HTTP average latency in ms", p.requests.avgLatencyMs, labels);
    pushPromGauge(lines, "zelavis_project_http_latency_p95_ms", "Per-Project HTTP p95 latency in ms", p.requests.p95LatencyMs, labels);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** Formats a host or Project telemetry snapshot as OTLP/JSON `resourceMetrics`, omitting unavailable (`null`) data points. */
export function formatOtlpTelemetryJson(
  input:
    | { readonly kind: "host"; readonly snapshot: ZelavisHostTelemetrySnapshot }
    | { readonly kind: "project"; readonly snapshot: ZelavisProjectTelemetrySnapshot },
): Record<string, unknown> {
  const timeUnixNano = `${BigInt(Date.parse(input.snapshot.generatedAt)) * 1_000_000n}`;
  const metrics: Array<Record<string, unknown>> = [];
  const addGauge = (name: string, unit: string, value: MetricValue, attributes: Array<{ key: string; value: { stringValue: string } }> = []) => {
    if (value === null || !Number.isFinite(value)) return;
    metrics.push({
      name,
      unit,
      gauge: {
        dataPoints: [{ timeUnixNano, asDouble: value, ...(attributes.length > 0 ? { attributes } : {}) }],
      },
    });
  };
  if (input.kind === "host") {
    const s = input.snapshot.latest;
    addGauge("zelavis.host.cpu.utilization", "%", s.cpu.utilizationPercent);
    addGauge("zelavis.host.memory.utilization", "%", s.memory.utilizationPercent);
    addGauge("zelavis.host.memory.used", "By", s.memory.usedBytes);
    addGauge("zelavis.host.disk.utilization", "%", s.disk.utilizationPercent);
    addGauge("zelavis.host.disk.data_directory", "By", s.disk.dataDirectoryBytes);
    addGauge("zelavis.host.network.rx", "By", s.network.rxBytes);
    addGauge("zelavis.host.network.tx", "By", s.network.txBytes);
    addGauge("zelavis.http.requests.total", "1", s.requests.total);
    addGauge("zelavis.http.requests.error_rate", "%", s.requests.errorRatePercent);
    addGauge("zelavis.http.requests.latency.p95", "ms", s.requests.p95LatencyMs);
  } else {
    const p = input.snapshot.latest;
    const attrs = [{ key: "zelavis.project.id", value: { stringValue: p.projectId } }];
    addGauge("zelavis.project.cpu.utilization", "%", p.cpu.utilizationPercent, attrs);
    addGauge("zelavis.project.memory.rss", "By", p.memory.rssBytes, attrs);
    addGauge("zelavis.project.disk.used", "By", p.disk.bytes, attrs);
    addGauge("zelavis.project.network.rx", "By", p.network.rxBytes, attrs);
    addGauge("zelavis.project.network.tx", "By", p.network.txBytes, attrs);
    addGauge("zelavis.project.http.requests.total", "1", p.requests.total, attrs);
    addGauge("zelavis.project.http.requests.error_rate", "%", p.requests.errorRatePercent, attrs);
    addGauge("zelavis.project.http.requests.latency.p95", "ms", p.requests.p95LatencyMs, attrs);
  }
  return {
    resourceMetrics: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "zelavis" } },
            ...(input.kind === "project"
              ? [{ key: "zelavis.project.id", value: { stringValue: input.snapshot.projectId } }]
              : []),
          ],
        },
        scopeMetrics: [
          {
            scope: { name: "zelavis.telemetry", version: "1.0.0" },
            metrics,
          },
        ],
      },
    ],
  };
}

/**
 * Creates a bounded in-memory operational telemetry store with optional host
 * OS collector, per-Project tracking, alert evaluation, and Prometheus/OTLP exporters.
 */
export function createOperationalTelemetryStore(
  options: CreateTelemetryStoreOptions = {},
): ZelavisTelemetryControl {
  const maxHostSamples = Math.max(1, Math.min(options.maxHostSamples ?? TELEMETRY_DEFAULT_MAX_HOST_SAMPLES, 10_000));
  const maxProjectSamples = Math.max(1, Math.min(options.maxProjectSamples ?? TELEMETRY_DEFAULT_MAX_PROJECT_SAMPLES, 10_000));
  const maxTrackedProjects = Math.max(1, Math.min(options.maxTrackedProjects ?? TELEMETRY_DEFAULT_MAX_TRACKED_PROJECTS, 4_096));
  const maxLatencySamples = Math.max(16, Math.min(options.maxLatencySamples ?? TELEMETRY_DEFAULT_MAX_LATENCY_WINDOW, 4_096));
  const hostAlertRules = options.hostAlertRules ?? DEFAULT_HOST_ALERT_RULES;
  const projectAlertRules = options.projectAlertRules ?? DEFAULT_PROJECT_ALERT_RULES;
  const now = options.now ?? (() => new Date());

  const hostHistory: ZelavisHostMetricsSample[] = [];
  const projectHistory = new Map<string, ZelavisProjectMetricsSample[]>();
  const hostRequests = createAccumulator();
  const projectRequests = new Map<string, RequestAccumulator>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const ensureProjectTracked = (projectId: string): void => {
    if (projectRequests.has(projectId) || projectHistory.has(projectId)) return;
    if (projectHistory.size >= maxTrackedProjects) {
      const oldest = projectHistory.keys().next().value;
      if (oldest !== undefined) {
        projectHistory.delete(oldest);
        projectRequests.delete(oldest);
      }
    }
    projectRequests.set(projectId, createAccumulator());
    projectHistory.set(projectId, []);
  };

  const pushHostSample = (sample: ZelavisHostMetricsSample): void => {
    hostHistory.push(sample);
    if (hostHistory.length > maxHostSamples) {
      hostHistory.splice(0, hostHistory.length - maxHostSamples);
    }
  };

  const pushProjectSample = (sample: ZelavisProjectMetricsSample): void => {
    ensureProjectTracked(sample.projectId);
    const list = projectHistory.get(sample.projectId)!;
    list.push(sample);
    if (list.length > maxProjectSamples) {
      list.splice(0, list.length - maxProjectSamples);
    }
  };

  const collectEffect = Effect.fn("OperationalTelemetry.collect")(function* (): Effect.fn.Return<ZelavisHostMetricsSample, IntegrationFailure> {
    const timestamp = now().toISOString();
    const hostProbe = options.collector
      ? yield* integration(() => options.collector!.collectHost()).pipe(Effect.orElseSucceed(() => emptyHostProbe()))
      : emptyHostProbe();
    const sample: ZelavisHostMetricsSample = {
      timestamp,
      cpu: hostProbe.cpu,
      memory: hostProbe.memory,
      disk: hostProbe.disk,
      network: hostProbe.network,
      requests: summarizeRequests(hostRequests),
    };
    pushHostSample(sample);

    const probedProjects = options.collector?.collectProjects
      ? yield* integration(() => options.collector!.collectProjects!()).pipe(Effect.orElseSucceed(() => [] as readonly ZelavisProjectProbeSample[]))
      : [];
    const probeByProject = new Map(probedProjects.map((entry) => [entry.projectId, entry]));
    const projectIds = new Set<string>([...projectRequests.keys(), ...projectHistory.keys(), ...probeByProject.keys()]);
    for (const projectId of projectIds) {
      const probe = probeByProject.get(projectId);
      const acc = projectRequests.get(projectId) ?? createAccumulator();
      pushProjectSample({
        projectId,
        timestamp,
        cpu: probe?.cpu ?? { utilizationPercent: null },
        memory: probe?.memory ?? { rssBytes: null },
        disk: probe?.disk ?? { bytes: null },
        network: { rxBytes: acc.rxBytes, txBytes: acc.txBytes },
        requests: summarizeRequests(acc),
      });
    }
    return sample;
  });

  const hostEffect = Effect.fn("OperationalTelemetry.host")(function* (query?: ZelavisTelemetryQuery): Effect.fn.Return<ZelavisHostTelemetrySnapshot, IntegrationFailure> {
    const latest = yield* collectEffect();
    const samples = filterSamples(hostHistory, query);
    const projects: ZelavisProjectMetricsSample[] = [];
    for (const list of projectHistory.values()) {
      const tail = list[list.length - 1];
      if (tail) projects.push(tail);
    }
    projects.sort((a, b) => a.projectId.localeCompare(b.projectId));
    return {
      generatedAt: latest.timestamp,
      retention: {
        maxHostSamples,
        maxProjectSamples,
        sampleCount: hostHistory.length,
      },
      latest,
      samples,
      alerts: evaluateAlertRules(hostAlertRules, (metric) => readMetricFromHost(latest, metric)),
      projects,
    };
  });

  const projectEffect = Effect.fn("OperationalTelemetry.project")(function* (
    projectId: string,
    query?: ZelavisTelemetryQuery,
  ): Effect.fn.Return<ZelavisProjectTelemetrySnapshot, IntegrationFailure> {
    ensureProjectTracked(projectId);
    yield* collectEffect();
    const list = projectHistory.get(projectId) ?? [];
    const latest = list[list.length - 1] ?? {
      projectId,
      timestamp: now().toISOString(),
      cpu: { utilizationPercent: null },
      memory: { rssBytes: null },
      disk: { bytes: null },
      network: { rxBytes: 0, txBytes: 0 },
      requests: summarizeRequests(createAccumulator()),
    };
    const samples = filterSamples(list, query);
    return {
      projectId,
      generatedAt: latest.timestamp,
      retention: {
        maxProjectSamples,
        sampleCount: list.length,
      },
      latest,
      samples,
      alerts: evaluateAlertRules(projectAlertRules, (metric) => readMetricFromProject(latest, metric)),
    };
  });

  return {
    recordRequest(event: ZelavisRequestMetricInput): void {
      recordInto(hostRequests, event, maxLatencySamples);
      if (event.projectId) {
        ensureProjectTracked(event.projectId);
        recordInto(projectRequests.get(event.projectId)!, event, maxLatencySamples);
      }
    },

    collectNow(): Promise<ZelavisHostMetricsSample> {
      return present(collectEffect());
    },

    host(query?: ZelavisTelemetryQuery): Promise<ZelavisHostTelemetrySnapshot> {
      return present(hostEffect(query));
    },

    project(projectId: string, query?: ZelavisTelemetryQuery): Promise<ZelavisProjectTelemetrySnapshot> {
      return present(projectEffect(projectId, query));
    },

    exportPrometheus(opts?: { readonly projectId?: string }): Promise<string> {
      return present(
        Effect.gen(function* () {
          if (opts?.projectId) {
            const snapshot = yield* projectEffect(opts.projectId);
            return formatPrometheusTelemetry({ kind: "project", snapshot });
          }
          const snapshot = yield* hostEffect();
          return formatPrometheusTelemetry({ kind: "host", snapshot });
        }),
      );
    },

    exportOtlpJson(opts?: { readonly projectId?: string }): Promise<Record<string, unknown>> {
      return present(
        Effect.gen(function* () {
          if (opts?.projectId) {
            const snapshot = yield* projectEffect(opts.projectId);
            return formatOtlpTelemetryJson({ kind: "project", snapshot });
          }
          const snapshot = yield* hostEffect();
          return formatOtlpTelemetryJson({ kind: "host", snapshot });
        }),
      );
    },

    start(intervalMs = 15_000): void {
      if (timer !== undefined) return;
      const bounded = Math.max(1_000, Math.min(intervalMs, 300_000));
      timer = setInterval(() => {
        Effect.runFork(collectEffect().pipe(Effect.ignore));
      }, bounded);
      timer.unref();
    },

    stop(): void {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
    },
  };
}
