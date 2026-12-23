import { Effect } from "effect";
import { integration, present } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";
import type { ZelavisHostTelemetrySnapshot } from "./telemetry.js";

/**
 * Attributable per-Project and per-Tenant usage metering, durable deduplicated
 * usage records, quotas & budget alerts, SLO/DR measurement, and the pluggable
 * billing provider contract (kept decoupled so commercial Zelavis Cloud billing
 * stays private while self-hosters share the same metering & quota primitives).
 */

export const USAGE_RECORDS_NAMESPACE = "usage.records.v1";
export const USAGE_QUOTAS_NAMESPACE = "usage.quotas.v1";
export const DR_DRILLS_NAMESPACE = "usage.dr-drills.v1";

export type ZelavisUsageMetricKind =
  | "requests"
  | "storage_bytes"
  | "compute_ms"
  | "db_reads"
  | "db_writes"
  | "bandwidth_bytes"
  | "ai_turns";

const VALID_METRICS = new Set<ZelavisUsageMetricKind>([
  "requests",
  "storage_bytes",
  "compute_ms",
  "db_reads",
  "db_writes",
  "bandwidth_bytes",
  "ai_turns",
]);

export interface ZelavisUsageRecordInput {
  /** Caller-chosen unique key; duplicate submissions are deduplicated atomically. */
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly tenantId?: string;
  readonly metric: ZelavisUsageMetricKind;
  readonly quantity: number;
  readonly unit?: string;
  readonly recordedAt?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface ZelavisUsageRecord {
  readonly idempotencyKey: string;
  readonly projectId: string;
  readonly tenantId?: string;
  readonly metric: ZelavisUsageMetricKind;
  readonly quantity: number;
  readonly unit: string;
  readonly periodMonth: string;
  readonly recordedAt: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface ZelavisUsageRecordResult {
  readonly record: ZelavisUsageRecord;
  readonly deduplicated: boolean;
}

export interface ZelavisUsageQuotaPolicy {
  readonly projectId: string;
  readonly alertThresholdPercent: number;
  readonly limits: Readonly<Partial<Record<ZelavisUsageMetricKind, number>>>;
  readonly updatedAt?: string;
}

export interface ZelavisUsageQuotaInput {
  readonly alertThresholdPercent?: number;
  readonly limits?: Readonly<Partial<Record<ZelavisUsageMetricKind, number | null>>>;
}

export interface ZelavisBudgetAlert {
  readonly metric: ZelavisUsageMetricKind;
  readonly severity: "warning" | "exceeded";
  readonly used: number;
  readonly limit: number;
  readonly percentUsed: number;
  readonly message: string;
}

export interface ZelavisProjectUsageSummary {
  readonly projectId: string;
  readonly periodMonth: string;
  readonly recordCount: number;
  readonly totals: Readonly<Record<ZelavisUsageMetricKind, number>>;
  readonly byTenant: Readonly<Record<string, Readonly<Partial<Record<ZelavisUsageMetricKind, number>>>>>;
  readonly quota: ZelavisUsageQuotaPolicy;
  readonly alerts: readonly ZelavisBudgetAlert[];
}

export interface ZelavisSloTarget {
  readonly maxErrorRatePercent: number;
  readonly maxP95LatencyMs: number;
}

export interface ZelavisSloReport {
  readonly evaluatedAt: string;
  readonly compliant: boolean;
  readonly targets: ZelavisSloTarget;
  readonly observed: {
    readonly requestCount: number;
    readonly errorCount: number;
    readonly errorRatePercent: number | null;
    readonly p95LatencyMs: number | null;
  };
  readonly breaches: readonly string[];
}

export interface ZelavisDrDrillRecord {
  readonly id: string;
  readonly scenario: string;
  readonly measuredRpoSeconds: number;
  readonly measuredRtoSeconds: number;
  readonly targetRpoSeconds: number;
  readonly targetRtoSeconds: number;
  readonly passed: boolean;
  readonly executedAt: string;
  readonly notes?: string;
}

/**
 * Pluggable commercial billing provider contract for Zelavis Cloud or external
 * billing engines; OSS self-hosted installations operate without one.
 */
export interface ZelavisBillingProvider {
  readonly name: string;
  syncUsageRecords(records: readonly ZelavisUsageRecord[]): Promise<{ readonly synced: number }> | { readonly synced: number };
  getAccountStanding?(accountId: string): Promise<{ readonly status: "active" | "past_due" | "suspended"; readonly plan?: string }> | { readonly status: "active" | "past_due" | "suspended"; readonly plan?: string };
}

export class ZelavisUsageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisUsageValidationError";
  }
}

const DEFAULT_UNITS: Readonly<Record<ZelavisUsageMetricKind, string>> = {
  requests: "count",
  storage_bytes: "bytes",
  compute_ms: "ms",
  db_reads: "count",
  db_writes: "count",
  bandwidth_bytes: "bytes",
  ai_turns: "count",
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function monthOf(isoOrMs: string | number): string {
  const date = typeof isoOrMs === "number" ? new Date(isoOrMs) : new Date(isoOrMs);
  if (Number.isNaN(date.getTime())) {
    throw new ZelavisUsageValidationError("Invalid recordedAt timestamp.");
  }
  return date.toISOString().slice(0, 7);
}

function emptyTotals(): Record<ZelavisUsageMetricKind, number> {
  return {
    requests: 0,
    storage_bytes: 0,
    compute_ms: 0,
    db_reads: 0,
    db_writes: 0,
    bandwidth_bytes: 0,
    ai_turns: 0,
  };
}

export function evaluateSloCompliance(
  snapshot: Pick<ZelavisHostTelemetrySnapshot, "latest"> | undefined,
  targets: ZelavisSloTarget = { maxErrorRatePercent: 1, maxP95LatencyMs: 500 },
  nowMs = Date.now(),
): ZelavisSloReport {
  const requests = snapshot?.latest?.requests;
  const requestCount = requests?.total ?? 0;
  const errorCount = requests?.errors5xx ?? 0;
  const errorRatePercent = requests?.errorRatePercent ?? (requestCount > 0 ? Number(((errorCount / requestCount) * 100).toFixed(3)) : null);
  const p95LatencyMs = requests?.p95LatencyMs ?? null;
  const breaches: string[] = [];

  if (errorRatePercent !== null && errorRatePercent > targets.maxErrorRatePercent) {
    breaches.push(`Error rate ${errorRatePercent}% exceeds SLO target ${targets.maxErrorRatePercent}%.`);
  }
  if (p95LatencyMs !== null && p95LatencyMs > targets.maxP95LatencyMs) {
    breaches.push(`p95 latency ${p95LatencyMs}ms exceeds SLO target ${targets.maxP95LatencyMs}ms.`);
  }

  return {
    evaluatedAt: new Date(nowMs).toISOString(),
    compliant: breaches.length === 0,
    targets,
    observed: {
      requestCount,
      errorCount,
      errorRatePercent,
      p95LatencyMs,
    },
    breaches,
  };
}

const SENSITIVE_KEY_PATTERN =
  /(?:pass(?:word|wd)?|secret|token|api[-_]?key|private[-_]?key|credential|auth(?:orization)?|cookie|session[-_]?id|encryption[-_]?key|master[-_]?key)/i;

/** Recursively redacts secret-looking fields in diagnostics bundles before export. */
export function redactDiagnosticsPayload(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 2_000 ? `${value.slice(0, 2_000)}…[truncated]` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((entry) => redactDiagnosticsPayload(entry, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "[redacted]";
      } else {
        out[key] = redactDiagnosticsPayload(entry, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface ZelavisUsageMeteringController {
  record(input: unknown): Promise<ZelavisUsageRecordResult>;
  getQuota(projectId: string): Promise<ZelavisUsageQuotaPolicy>;
  setQuota(projectId: string, input: unknown): Promise<ZelavisUsageQuotaPolicy>;
  projectSummary(projectId: string, periodMonth?: string): Promise<ZelavisProjectUsageSummary>;
  recordDrDrill(input: {
    readonly id?: string;
    readonly scenario: string;
    readonly measuredRpoSeconds: number;
    readonly measuredRtoSeconds: number;
    readonly targetRpoSeconds: number;
    readonly targetRtoSeconds: number;
    readonly notes?: string;
  }): Promise<ZelavisDrDrillRecord>;
  listDrDrills(): Promise<readonly ZelavisDrDrillRecord[]>;
}

export function createUsageMeteringController(options: {
  readonly store: ZelavisSystemStore;
  readonly now?: () => number;
}): ZelavisUsageMeteringController {
  const { store } = options;
  const now = options.now ?? Date.now;

  const defaultQuota = (projectId: string): ZelavisUsageQuotaPolicy => ({
    projectId,
    alertThresholdPercent: 80,
    limits: {},
  });

  const readQuota = (projectId: string) =>
    integration(() => store.get(USAGE_QUOTAS_NAMESPACE, projectId)).pipe(
      Effect.map((record): ZelavisUsageQuotaPolicy => {
        const val: unknown = record?.value;
        if (!isObj(val)) return defaultQuota(projectId);
        const alertThresholdPercent =
          typeof val.alertThresholdPercent === "number" && val.alertThresholdPercent >= 1 && val.alertThresholdPercent <= 100
            ? val.alertThresholdPercent
            : 80;
        const limits: Partial<Record<ZelavisUsageMetricKind, number>> = {};
        if (isObj(val.limits)) {
          for (const [key, limitVal] of Object.entries(val.limits)) {
            if (VALID_METRICS.has(key as ZelavisUsageMetricKind) && typeof limitVal === "number" && Number.isFinite(limitVal) && limitVal > 0) {
              limits[key as ZelavisUsageMetricKind] = limitVal;
            }
          }
        }
        return {
          projectId,
          alertThresholdPercent,
          limits,
          ...(typeof val.updatedAt === "string" ? { updatedAt: val.updatedAt } : {}),
        };
      }),
    );

  return {
    record(raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisUsageValidationError("Usage record must be an object.");
        const idempotencyKey = typeof raw.idempotencyKey === "string" ? raw.idempotencyKey.trim() : "";
        const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
        const tenantId = typeof raw.tenantId === "string" && raw.tenantId.trim() ? raw.tenantId.trim() : undefined;
        const metric = raw.metric;
        const quantity = raw.quantity;

        if (!idempotencyKey || idempotencyKey.length > 200) {
          throw new ZelavisUsageValidationError("idempotencyKey must be a non-empty string (<= 200 chars).");
        }
        if (!projectId || projectId.length > 128) {
          throw new ZelavisUsageValidationError("projectId is required.");
        }
        if (typeof metric !== "string" || !VALID_METRICS.has(metric as ZelavisUsageMetricKind)) {
          throw new ZelavisUsageValidationError("Invalid usage metric kind.");
        }
        if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
          throw new ZelavisUsageValidationError("quantity must be a non-negative finite number.");
        }
        const recordedAt =
          typeof raw.recordedAt === "string" && raw.recordedAt.trim()
            ? new Date(raw.recordedAt).toISOString()
            : new Date(now()).toISOString();
        const periodMonth = monthOf(recordedAt);
        const unit =
          typeof raw.unit === "string" && raw.unit.trim()
            ? raw.unit.trim()
            : DEFAULT_UNITS[metric as ZelavisUsageMetricKind];

        let metadata: Record<string, string | number | boolean> | undefined;
        if (isObj(raw.metadata)) {
          const filtered: Record<string, string | number | boolean> = {};
          for (const [key, val] of Object.entries(raw.metadata)) {
            if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
              filtered[key] = val;
            }
          }
          if (Object.keys(filtered).length > 0) metadata = filtered;
        }

        const entry: ZelavisUsageRecord = {
          idempotencyKey,
          projectId,
          ...(tenantId ? { tenantId } : {}),
          metric: metric as ZelavisUsageMetricKind,
          quantity,
          unit,
          periodMonth,
          recordedAt,
          ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
        };

        const storageKey = `${projectId}:${periodMonth}:${idempotencyKey}`;
        const write = yield* integration(() =>
          store.setIfAbsent(USAGE_RECORDS_NAMESPACE, storageKey, entry as unknown as ZelavisSystemStoreValue),
        );
        if (!write.created) {
          const existing = write.record.value as unknown as ZelavisUsageRecord;
          return { record: existing, deduplicated: true };
        }
        return { record: entry, deduplicated: false };
      }));
    },

    getQuota(projectId) {
      return present(readQuota(projectId));
    },

    setQuota(projectId, raw) {
      return present(Effect.gen(function* () {
        if (!projectId.trim()) throw new ZelavisUsageValidationError("projectId is required.");
        if (!isObj(raw)) throw new ZelavisUsageValidationError("Quota policy must be an object.");
        const current = yield* readQuota(projectId);
        const alertThresholdPercent = raw.alertThresholdPercent ?? current.alertThresholdPercent;
        if (
          typeof alertThresholdPercent !== "number" ||
          !Number.isFinite(alertThresholdPercent) ||
          alertThresholdPercent < 1 ||
          alertThresholdPercent > 100
        ) {
          throw new ZelavisUsageValidationError("alertThresholdPercent must be between 1 and 100.");
        }
        const nextLimits: Partial<Record<ZelavisUsageMetricKind, number>> = { ...current.limits };
        if (raw.limits !== undefined) {
          if (!isObj(raw.limits)) throw new ZelavisUsageValidationError("limits must be an object.");
          for (const [key, val] of Object.entries(raw.limits)) {
            if (!VALID_METRICS.has(key as ZelavisUsageMetricKind)) {
              throw new ZelavisUsageValidationError(`Unknown quota metric "${key}".`);
            }
            if (val === null) {
              delete nextLimits[key as ZelavisUsageMetricKind];
            } else if (typeof val === "number" && Number.isFinite(val) && val > 0) {
              nextLimits[key as ZelavisUsageMetricKind] = val;
            } else {
              throw new ZelavisUsageValidationError(`Quota limit for "${key}" must be a positive number or null.`);
            }
          }
        }
        const policy: ZelavisUsageQuotaPolicy = {
          projectId,
          alertThresholdPercent,
          limits: nextLimits,
          updatedAt: new Date(now()).toISOString(),
        };
        yield* integration(() =>
          store.set(USAGE_QUOTAS_NAMESPACE, projectId, policy as unknown as ZelavisSystemStoreValue),
        );
        return policy;
      }));
    },

    projectSummary(projectId, periodMonth) {
      return present(Effect.gen(function* () {
        const targetMonth = periodMonth?.trim() || monthOf(now());
        if (!/^\d{4}-\d{2}$/.test(targetMonth)) {
          throw new ZelavisUsageValidationError("periodMonth must use YYYY-MM format.");
        }
        const records = yield* integration(() => store.list(USAGE_RECORDS_NAMESPACE));
        const totals = emptyTotals();
        const byTenant: Record<string, Partial<Record<ZelavisUsageMetricKind, number>>> = {};
        let recordCount = 0;

        for (const item of records) {
          const val = item.value as unknown as ZelavisUsageRecord;
          if (!val || val.projectId !== projectId || val.periodMonth !== targetMonth) continue;
          if (!VALID_METRICS.has(val.metric)) continue;
          recordCount += 1;
          totals[val.metric] += val.quantity;
          if (val.tenantId) {
            const bucket = (byTenant[val.tenantId] ??= {});
            bucket[val.metric] = (bucket[val.metric] ?? 0) + val.quantity;
          }
        }

        const quota = yield* readQuota(projectId);
        const alerts: ZelavisBudgetAlert[] = [];
        for (const [metricKey, limit] of Object.entries(quota.limits)) {
          if (limit === undefined || limit <= 0) continue;
          const metric = metricKey as ZelavisUsageMetricKind;
          const used = totals[metric];
          const percentUsed = Number(((used / limit) * 100).toFixed(2));
          if (percentUsed >= 100) {
            alerts.push({
              metric,
              severity: "exceeded",
              used,
              limit,
              percentUsed,
              message: `${metric} quota exceeded (${used} / ${limit}, ${percentUsed}%).`,
            });
          } else if (percentUsed >= quota.alertThresholdPercent) {
            alerts.push({
              metric,
              severity: "warning",
              used,
              limit,
              percentUsed,
              message: `${metric} usage reached ${percentUsed}% of quota (${used} / ${limit}).`,
            });
          }
        }

        return {
          projectId,
          periodMonth: targetMonth,
          recordCount,
          totals,
          byTenant,
          quota,
          alerts,
        };
      }));
    },

    recordDrDrill(input) {
      return present(Effect.gen(function* () {
        const scenario = input.scenario.trim();
        if (!scenario) throw new ZelavisUsageValidationError("DR drill scenario is required.");
        const id = input.id?.trim() || `drill_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const record: ZelavisDrDrillRecord = {
          id,
          scenario,
          measuredRpoSeconds: Math.max(0, input.measuredRpoSeconds),
          measuredRtoSeconds: Math.max(0, input.measuredRtoSeconds),
          targetRpoSeconds: Math.max(0, input.targetRpoSeconds),
          targetRtoSeconds: Math.max(0, input.targetRtoSeconds),
          passed:
            input.measuredRpoSeconds <= input.targetRpoSeconds &&
            input.measuredRtoSeconds <= input.targetRtoSeconds,
          executedAt: new Date(now()).toISOString(),
          ...(input.notes ? { notes: input.notes } : {}),
        };
        yield* integration(() =>
          store.set(DR_DRILLS_NAMESPACE, id, record as unknown as ZelavisSystemStoreValue),
        );
        return record;
      }));
    },

    listDrDrills() {
      return present(Effect.gen(function* () {
        const records = yield* integration(() => store.list(DR_DRILLS_NAMESPACE));
        return records
          .map((r) => r.value as unknown as ZelavisDrDrillRecord)
          .filter((r): r is ZelavisDrDrillRecord => Boolean(r) && typeof r.id === "string")
          .sort((a, b) => b.executedAt.localeCompare(a.executedAt));
      }));
    },
  };
}
