/**
 * Charts v1 Query IR (`ChartSpecV1`) and normalized tabular output (`ResultFrame`).
 */

export type ChartKind = "line" | "area" | "bar" | "pie" | "stat" | "table";
export type ChartProviderKind = "telemetry" | "documents" | "columns" | "measures";
export type ChartAggregation = "count" | "sum" | "avg" | "min" | "max";
export type ChartFilterOperator = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";

export interface ChartFilterV1 {
  readonly field: string;
  readonly op: ChartFilterOperator;
  readonly value: string | number | boolean | null;
}

export type ChartSourceV1 =
  | {
      readonly provider: "telemetry";
      readonly scope: "host" | "project";
      readonly projectId?: string;
      readonly series: "cpu" | "memory" | "disk" | "requests" | "latency";
    }
  | {
      readonly provider: "documents";
      readonly tenantId: string;
      readonly collection: string;
      readonly groupBy?: string;
      readonly aggregation?: ChartAggregation;
      readonly field?: string;
    }
  | {
      readonly provider: "columns";
      readonly tenantId: string;
      readonly collection: string;
      readonly columns: readonly string[];
    }
  | {
      readonly provider: "measures";
      readonly tenantId: string;
      readonly collection: string;
      readonly measure: string;
      readonly groupBy?: string;
    };

export interface ChartSpecV1 {
  readonly version: 1;
  readonly id: string;
  readonly title: string;
  readonly kind: ChartKind;
  readonly source: ChartSourceV1;
  readonly filters?: readonly ChartFilterV1[];
  readonly limit?: number;
  readonly cacheTtlSeconds?: number;
}

export interface ResultFrameColumn {
  readonly name: string;
  readonly type: "string" | "number" | "boolean" | "timestamp" | "json";
  readonly unit?: string;
}

export interface ResultFrame {
  readonly schemaVersion: 1;
  readonly specId: string;
  readonly title: string;
  readonly kind: ChartKind;
  readonly columns: readonly ResultFrameColumn[];
  readonly rows: readonly (readonly unknown[])[];
  readonly meta: {
    readonly executedAt: string;
    readonly cacheHit: boolean;
    readonly rowCount: number;
    readonly truncated: boolean;
    readonly provider: ChartProviderKind;
    readonly scopeKey: string;
  };
}

export class ChartsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChartsValidationError";
  }
}

export class ChartsAuthorizationError extends Error {
  readonly requiredPermission: string;
  constructor(message: string, requiredPermission: string) {
    super(message);
    this.name = "ChartsAuthorizationError";
    this.requiredPermission = requiredPermission;
  }
}

export const CHART_MAX_LIMIT = 1_000;
export const CHART_MAX_CACHE_TTL_SECONDS = 3_600;
const VALID_KINDS = new Set<ChartKind>(["line", "area", "bar", "pie", "stat", "table"]);
const VALID_TELEMETRY_SERIES = new Set(["cpu", "memory", "disk", "requests", "latency"]);
const VALID_AGGREGATIONS = new Set<ChartAggregation>(["count", "sum", "avg", "min", "max"]);
const VALID_OPS = new Set<ChartFilterOperator>(["eq", "ne", "gt", "gte", "lt", "lte"]);

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function reqString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new ChartsValidationError(`${key} must be a non-empty string.`);
  }
  return val.trim();
}

export function validateChartSpecV1(raw: unknown): ChartSpecV1 {
  if (!isObj(raw)) throw new ChartsValidationError("ChartSpecV1 must be an object.");
  if (raw.version !== 1) throw new ChartsValidationError("ChartSpecV1.version must be 1.");
  const id = reqString(raw, "id");
  const title = reqString(raw, "title");
  if (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind as ChartKind)) {
    throw new ChartsValidationError("ChartSpecV1.kind must be one of line, area, bar, pie, stat, table.");
  }
  const kind = raw.kind as ChartKind;

  if (!isObj(raw.source)) throw new ChartsValidationError("ChartSpecV1.source must be an object.");
  const provider = raw.source.provider;
  let source: ChartSourceV1;
  if (provider === "telemetry") {
    const scope = raw.source.scope;
    if (scope !== "host" && scope !== "project") {
      throw new ChartsValidationError('telemetry source.scope must be "host" or "project".');
    }
    const projectId =
      scope === "project" ? reqString(raw.source, "projectId") : undefined;
    const series = reqString(raw.source, "series");
    if (!VALID_TELEMETRY_SERIES.has(series)) {
      throw new ChartsValidationError("telemetry source.series must be cpu, memory, disk, requests, or latency.");
    }
    source = {
      provider: "telemetry",
      scope,
      ...(projectId ? { projectId } : {}),
      series: series as "cpu" | "memory" | "disk" | "requests" | "latency",
    };
  } else if (provider === "documents") {
    const tenantId = reqString(raw.source, "tenantId");
    const collection = reqString(raw.source, "collection");
    const groupBy = typeof raw.source.groupBy === "string" && raw.source.groupBy.trim() ? raw.source.groupBy.trim() : undefined;
    const aggregation = raw.source.aggregation === undefined ? "count" : raw.source.aggregation;
    if (typeof aggregation !== "string" || !VALID_AGGREGATIONS.has(aggregation as ChartAggregation)) {
      throw new ChartsValidationError("documents source.aggregation must be count, sum, avg, min, or max.");
    }
    const field = typeof raw.source.field === "string" && raw.source.field.trim() ? raw.source.field.trim() : undefined;
    if (aggregation !== "count" && !field) {
      throw new ChartsValidationError(`documents aggregation "${aggregation}" requires source.field.`);
    }
    source = {
      provider: "documents",
      tenantId,
      collection,
      ...(groupBy ? { groupBy } : {}),
      aggregation: aggregation as ChartAggregation,
      ...(field ? { field } : {}),
    };
  } else if (provider === "columns") {
    const tenantId = reqString(raw.source, "tenantId");
    const collection = reqString(raw.source, "collection");
    if (!Array.isArray(raw.source.columns) || raw.source.columns.length === 0 || raw.source.columns.length > 32) {
      throw new ChartsValidationError("columns source.columns must contain 1 to 32 column names.");
    }
    const columns = raw.source.columns.map((entry) => {
      if (typeof entry !== "string" || !entry.trim()) {
        throw new ChartsValidationError("columns source.columns entries must be non-empty strings.");
      }
      return entry.trim();
    });
    source = { provider: "columns", tenantId, collection, columns };
  } else if (provider === "measures") {
    const tenantId = reqString(raw.source, "tenantId");
    const collection = reqString(raw.source, "collection");
    const measure = reqString(raw.source, "measure");
    const groupBy = typeof raw.source.groupBy === "string" && raw.source.groupBy.trim() ? raw.source.groupBy.trim() : undefined;
    source = { provider: "measures", tenantId, collection, measure, ...(groupBy ? { groupBy } : {}) };
  } else {
    throw new ChartsValidationError("ChartSpecV1.source.provider must be telemetry, documents, columns, or measures.");
  }

  let filters: ChartFilterV1[] | undefined;
  if (raw.filters !== undefined) {
    if (!Array.isArray(raw.filters) || raw.filters.length > 16) {
      throw new ChartsValidationError("ChartSpecV1.filters must be an array of at most 16 filters.");
    }
    filters = raw.filters.map((entry) => {
      if (!isObj(entry)) throw new ChartsValidationError("Each filter must be an object.");
      const field = reqString(entry, "field");
      const op = reqString(entry, "op");
      if (!VALID_OPS.has(op as ChartFilterOperator)) {
        throw new ChartsValidationError(`Unsupported filter operator "${op}".`);
      }
      const value = entry.value;
      if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw new ChartsValidationError("Filter value must be string, number, boolean, or null.");
      }
      return { field, op: op as ChartFilterOperator, value };
    });
  }

  let limit: number | undefined;
  if (raw.limit !== undefined) {
    if (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > CHART_MAX_LIMIT) {
      throw new ChartsValidationError(`ChartSpecV1.limit must be an integer from 1 to ${CHART_MAX_LIMIT}.`);
    }
    limit = raw.limit;
  }

  let cacheTtlSeconds: number | undefined;
  if (raw.cacheTtlSeconds !== undefined) {
    if (
      typeof raw.cacheTtlSeconds !== "number" ||
      !Number.isInteger(raw.cacheTtlSeconds) ||
      raw.cacheTtlSeconds < 0 ||
      raw.cacheTtlSeconds > CHART_MAX_CACHE_TTL_SECONDS
    ) {
      throw new ChartsValidationError(`ChartSpecV1.cacheTtlSeconds must be 0..${CHART_MAX_CACHE_TTL_SECONDS}.`);
    }
    cacheTtlSeconds = raw.cacheTtlSeconds;
  }

  return {
    version: 1,
    id,
    title,
    kind,
    source,
    ...(filters && filters.length > 0 ? { filters } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cacheTtlSeconds !== undefined ? { cacheTtlSeconds } : {}),
  };
}

export function scopeKeyForSpec(spec: ChartSpecV1): string {
  switch (spec.source.provider) {
    case "telemetry":
      return spec.source.scope === "host"
        ? "system:telemetry"
        : `project:${spec.source.projectId}:telemetry`;
    case "documents":
    case "columns":
    case "measures":
      return `tenant:${spec.source.tenantId}:collection:${spec.source.collection}`;
  }
}
