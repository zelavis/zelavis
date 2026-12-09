import { Effect } from "effect";
import { principalHasPermission, type ZelavisPrincipal } from "zelavis/core";
import {
  ChartsAuthorizationError,
  ChartsValidationError,
  scopeKeyForSpec,
  validateChartSpecV1,
  type ChartFilterV1,
  type ChartSpecV1,
  type ResultFrame,
  type ResultFrameColumn,
} from "./ir.js";

export interface ChartProviderResult {
  readonly columns: readonly ResultFrameColumn[];
  readonly rows: readonly (readonly unknown[])[];
  readonly truncated?: boolean;
}

export interface ChartDataProviders {
  telemetry?: (spec: ChartSpecV1) => Promise<ChartProviderResult> | ChartProviderResult;
  documents?: (spec: ChartSpecV1) => Promise<ChartProviderResult> | ChartProviderResult;
  columns?: (spec: ChartSpecV1) => Promise<ChartProviderResult> | ChartProviderResult;
  measures?: (spec: ChartSpecV1) => Promise<ChartProviderResult> | ChartProviderResult;
}

export interface ChartDashboardPanel {
  readonly id: string;
  readonly specId: string;
  readonly colSpan: number;
  readonly rowSpan: number;
}

export interface ChartDashboard {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly projectId?: string;
  readonly panels: readonly ChartDashboardPanel[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ChartExportFormat = "json" | "csv" | "svg";

export interface ChartExportOutput {
  readonly format: ChartExportFormat;
  readonly contentType: string;
  readonly body: string;
  readonly rowCount: number;
}

export interface ChartExportSchedule {
  readonly id: string;
  readonly specId: string;
  readonly format: ChartExportFormat;
  readonly intervalMinutes: number;
  readonly enabled: boolean;
  readonly ownerId: string;
  readonly lastRunAt?: string;
  readonly nextRunAt: string;
  readonly runCount: number;
}

export interface CreateChartsEngineOptions {
  readonly providers: ChartDataProviders;
  readonly maxCacheEntries?: number;
  readonly defaultCacheTtlSeconds?: number;
  readonly now?: () => number;
}

export interface ChartsEngine {
  execute(
    specInput: unknown,
    caller: { readonly principal: ZelavisPrincipal | undefined; readonly projectId?: string },
  ): Promise<ResultFrame>;
  saveChart(specInput: unknown): ChartSpecV1;
  getChart(id: string): ChartSpecV1 | undefined;
  listCharts(): readonly ChartSpecV1[];
  deleteChart(id: string): boolean;
  saveDashboard(input: {
    readonly id: string;
    readonly title: string;
    readonly description?: string;
    readonly projectId?: string;
    readonly panels: readonly ChartDashboardPanel[];
  }): ChartDashboard;
  getDashboard(id: string): ChartDashboard | undefined;
  listDashboards(projectId?: string): readonly ChartDashboard[];
  deleteDashboard(id: string): boolean;
  exportFrame(frame: ResultFrame, format: ChartExportFormat): ChartExportOutput;
  createSchedule(input: {
    readonly id: string;
    readonly specId: string;
    readonly format: ChartExportFormat;
    readonly intervalMinutes: number;
    readonly ownerId: string;
    readonly enabled?: boolean;
  }): ChartExportSchedule;
  listSchedules(): readonly ChartExportSchedule[];
  deleteSchedule(id: string): boolean;
  runDueSchedules(input: {
    readonly resolvePrincipal: (ownerId: string) => ZelavisPrincipal | undefined;
    readonly onExport?: (schedule: ChartExportSchedule, output: ChartExportOutput) => Promise<void> | void;
  }): Promise<{ readonly executed: number; readonly failed: readonly { readonly id: string; readonly error: string }[] }>;
  clearCache(): void;
}

function authorizeChartExecution(
  principal: ZelavisPrincipal | undefined,
  spec: ChartSpecV1,
  projectId?: string,
): void {
  if (!principal) {
    throw new ChartsAuthorizationError("Authentication is required to execute charts.", "charts.view");
  }
  const chartScope = projectId ? { type: "project" as const, projectId } : { type: "system" as const };
  if (!principalHasPermission(principal, "charts.view", chartScope)) {
    throw new ChartsAuthorizationError("Missing required permission charts.view.", "charts.view");
  }

  if (spec.source.provider === "telemetry") {
    if (spec.source.scope === "host") {
      if (!principalHasPermission(principal, "server.resources.view", { type: "system" })) {
        throw new ChartsAuthorizationError("Missing required permission server.resources.view.", "server.resources.view");
      }
      return;
    }
    const targetProject = spec.source.projectId ?? projectId;
    if (!targetProject || !principalHasPermission(principal, "project.view", { type: "project", projectId: targetProject })) {
      throw new ChartsAuthorizationError("Missing required permission project.view.", "project.view");
    }
    return;
  }

  // documents, columns, measures
  const dbScope = projectId ? { type: "project" as const, projectId } : { type: "system" as const };
  const hasDbRead =
    principalHasPermission(principal, "database.read", dbScope) ||
    principalHasPermission(principal, "project.database.read", dbScope);
  if (!hasDbRead) {
    throw new ChartsAuthorizationError("Missing required permission database.read.", "database.read");
  }
}

function principalAuthorityFingerprint(principal: ZelavisPrincipal): string {
  const perms = [...(principal.permissions ?? [])].sort();
  const grants = (principal.grants ?? [])
    .map((grant) => ({
      permission: grant.permission,
      scope: grant.scope ?? null,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify({
    id: principal.id,
    type: principal.type,
    permissions: perms,
    grants,
  });
}

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`;
  }
  return raw;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Exports a normalized ResultFrame as JSON, RFC-4180 CSV, or standalone SVG. */
export function exportResultFrame(frame: ResultFrame, format: ChartExportFormat): ChartExportOutput {
  if (format === "json") {
    return {
      format: "json",
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(frame, null, 2),
      rowCount: frame.rows.length,
    };
  }
  if (format === "csv") {
    const header = frame.columns.map((c) => escapeCsvCell(c.name)).join(",");
    const lines = frame.rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(","));
    return {
      format: "csv",
      contentType: "text/csv; charset=utf-8",
      body: [header, ...lines].join("\r\n"),
      rowCount: frame.rows.length,
    };
  }
  // Standalone SVG rendering
  const width = 640;
  const height = 280;
  const numericIdx = frame.columns.findIndex((c) => c.type === "number");
  const valIdx = numericIdx === -1 ? Math.max(0, frame.columns.length - 1) : numericIdx;
  const values = frame.rows.map((row) => {
    const v = Number(row[valIdx]);
    return Number.isFinite(v) ? v : 0;
  });
  const maxVal = Math.max(1, ...values.map((v) => Math.abs(v)));
  const barAreaHeight = 180;
  const barWidth = values.length > 0 ? Math.max(6, Math.floor(560 / values.length) - 4) : 20;
  const bars = values
    .slice(0, 64)
    .map((val, index) => {
      const barH = Math.max(2, Math.round((Math.abs(val) / maxVal) * barAreaHeight));
      const x = 40 + index * (barWidth + 4);
      const y = 230 - barH;
      return `<rect x="${x}" y="${y}" width="${barWidth}" height="${barH}" rx="2" fill="#2563eb"/>`;
    })
    .join("");
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(frame.title)}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<text x="40" y="28" fill="#18181b" font-family="sans-serif" font-size="15" font-weight="600">${escapeXml(frame.title)}</text>`,
    `<line x1="40" y1="230" x2="600" y2="230" stroke="#e4e4e7" stroke-width="1"/>`,
    bars,
    `<text x="40" y="256" fill="#71717a" font-family="sans-serif" font-size="11">${frame.rows.length} rows · ${escapeXml(frame.meta.provider)}</text>`,
    `</svg>`,
  ].join("");
  return {
    format: "svg",
    contentType: "image/svg+xml; charset=utf-8",
    body: svg,
    rowCount: frame.rows.length,
  };
}

/** Applies ChartFilterV1 predicates over in-memory document rows when using a document collection helper. */
export function matchesChartFilters(record: Record<string, unknown>, filters: readonly ChartFilterV1[] | undefined): boolean {
  if (!filters || filters.length === 0) return true;
  for (const filter of filters) {
    const actual = record[filter.field];
    switch (filter.op) {
      case "eq": if (actual !== filter.value) return false; break;
      case "ne": if (actual === filter.value) return false; break;
      case "gt": if (typeof actual !== "number" || typeof filter.value !== "number" || !(actual > filter.value)) return false; break;
      case "gte": if (typeof actual !== "number" || typeof filter.value !== "number" || !(actual >= filter.value)) return false; break;
      case "lt": if (typeof actual !== "number" || typeof filter.value !== "number" || !(actual < filter.value)) return false; break;
      case "lte": if (typeof actual !== "number" || typeof filter.value !== "number" || !(actual <= filter.value)) return false; break;
    }
  }
  return true;
}

const isPromiseLike = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
  value !== null && (typeof value === "object" || typeof value === "function") && "then" in value && typeof value.then === "function";

function awaitMaybe<T>(value: T | Promise<T>): Effect.Effect<T, unknown> {
  return isPromiseLike(value)
    ? Effect.tryPromise({ try: () => value, catch: (error) => error })
    : Effect.succeed(value);
}

export function createChartsEngine(options: CreateChartsEngineOptions): ChartsEngine {
  const { providers } = options;
  const maxCacheEntries = Math.max(1, options.maxCacheEntries ?? 256);
  const defaultCacheTtlSeconds = Math.max(0, options.defaultCacheTtlSeconds ?? 30);
  const now = options.now ?? Date.now;

  const cache = new Map<string, { readonly frame: ResultFrame; readonly expiresAt: number }>();
  const savedCharts = new Map<string, ChartSpecV1>();
  const dashboards = new Map<string, ChartDashboard>();
  const schedules = new Map<string, ChartExportSchedule>();

  const runExecute = (
    specInput: unknown,
    caller: { readonly principal: ZelavisPrincipal | undefined; readonly projectId?: string },
  ): Effect.Effect<ResultFrame, unknown> =>
    Effect.gen(function* () {
      const spec = validateChartSpecV1(specInput);
      // Per-execution re-authorization BEFORE cache lookup!
      authorizeChartExecution(caller.principal, spec, caller.projectId);
      const principal = caller.principal!;
      const scopeKey = scopeKeyForSpec(spec);
      const ttlSeconds = spec.cacheTtlSeconds ?? defaultCacheTtlSeconds;
      const cacheKey = JSON.stringify([scopeKey, principalAuthorityFingerprint(principal), spec]);
      const at = now();

      if (ttlSeconds > 0) {
        const hit = cache.get(cacheKey);
        if (hit && hit.expiresAt > at) {
          cache.delete(cacheKey);
          cache.set(cacheKey, hit);
          return {
            ...hit.frame,
            meta: {
              ...hit.frame.meta,
              cacheHit: true,
            },
          };
        }
        if (hit) cache.delete(cacheKey);
      }

      const providerFn = providers[spec.source.provider];
      if (!providerFn) {
        throw new ChartsValidationError(`Chart data provider "${spec.source.provider}" is not configured.`);
      }

      const rawResult = yield* awaitMaybe(providerFn(spec));

      const limit = spec.limit ?? rawResult.rows.length;
      const rows = rawResult.rows.slice(0, limit);
      const truncated = Boolean(rawResult.truncated) || rawResult.rows.length > limit;
      const frame: ResultFrame = {
        schemaVersion: 1,
        specId: spec.id,
        title: spec.title,
        kind: spec.kind,
        columns: rawResult.columns,
        rows,
        meta: {
          executedAt: new Date(at).toISOString(),
          cacheHit: false,
          rowCount: rows.length,
          truncated,
          provider: spec.source.provider,
          scopeKey,
        },
      };

      if (ttlSeconds > 0) {
        if (cache.size >= maxCacheEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(cacheKey, { frame, expiresAt: at + ttlSeconds * 1000 });
      }

      return frame;
    });

  return {
    execute(specInput, caller) {
      return Effect.runPromise(runExecute(specInput, caller));
    },

    saveChart(specInput) {
      const spec = validateChartSpecV1(specInput);
      savedCharts.set(spec.id, spec);
      return spec;
    },

    getChart(id) {
      return savedCharts.get(id);
    },

    listCharts() {
      return [...savedCharts.values()];
    },

    deleteChart(id) {
      return savedCharts.delete(id);
    },

    saveDashboard(input) {
      if (!input.id.trim() || !input.title.trim()) {
        throw new ChartsValidationError("Dashboard id and title are required.");
      }
      if (!Array.isArray(input.panels) || input.panels.length > 64) {
        throw new ChartsValidationError("Dashboard panels must be an array of at most 64 panels.");
      }
      const existing = dashboards.get(input.id);
      const iso = new Date(now()).toISOString();
      const record: ChartDashboard = {
        id: input.id.trim(),
        title: input.title.trim(),
        ...(input.description ? { description: input.description } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        panels: input.panels.map((panel) => ({
          id: panel.id,
          specId: panel.specId,
          colSpan: Math.max(1, Math.min(12, Math.floor(panel.colSpan))),
          rowSpan: Math.max(1, Math.min(12, Math.floor(panel.rowSpan))),
        })),
        createdAt: existing?.createdAt ?? iso,
        updatedAt: iso,
      };
      dashboards.set(record.id, record);
      return record;
    },

    getDashboard(id) {
      return dashboards.get(id);
    },

    listDashboards(projectId) {
      const all = [...dashboards.values()];
      return projectId === undefined ? all : all.filter((d) => d.projectId === projectId);
    },

    deleteDashboard(id) {
      return dashboards.delete(id);
    },

    exportFrame(frame, format) {
      return exportResultFrame(frame, format);
    },

    createSchedule(input) {
      if (!input.id.trim() || !input.specId.trim() || !input.ownerId.trim()) {
        throw new ChartsValidationError("Schedule id, specId, and ownerId are required.");
      }
      if (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 1 || input.intervalMinutes > 43_200) {
        throw new ChartsValidationError("intervalMinutes must be an integer from 1 to 43200.");
      }
      const at = now();
      const schedule: ChartExportSchedule = {
        id: input.id.trim(),
        specId: input.specId.trim(),
        format: input.format,
        intervalMinutes: input.intervalMinutes,
        enabled: input.enabled !== false,
        ownerId: input.ownerId.trim(),
        nextRunAt: new Date(at + input.intervalMinutes * 60_000).toISOString(),
        runCount: 0,
      };
      schedules.set(schedule.id, schedule);
      return schedule;
    },

    listSchedules() {
      return [...schedules.values()];
    },

    deleteSchedule(id) {
      return schedules.delete(id);
    },

    runDueSchedules({ resolvePrincipal, onExport }) {
      return Effect.runPromise(
        Effect.gen(function* () {
          const at = now();
          let executed = 0;
          const failed: { id: string; error: string }[] = [];

          for (const schedule of schedules.values()) {
            if (!schedule.enabled) continue;
            if (Date.parse(schedule.nextRunAt) > at) continue;
            const spec = savedCharts.get(schedule.specId);
            if (!spec) {
              failed.push({ id: schedule.id, error: `Chart spec "${schedule.specId}" not found.` });
              continue;
            }
            const outcome = yield* Effect.exit(
              Effect.gen(function* () {
                const frame = yield* runExecute(spec, {
                  principal: resolvePrincipal(schedule.ownerId),
                });
                const output = exportResultFrame(frame, schedule.format);
                if (onExport) {
                  yield* awaitMaybe(onExport(schedule, output));
                }
                schedules.set(schedule.id, {
                  ...schedule,
                  lastRunAt: new Date(at).toISOString(),
                  nextRunAt: new Date(at + schedule.intervalMinutes * 60_000).toISOString(),
                  runCount: schedule.runCount + 1,
                });
                executed += 1;
              }),
            );
            if (outcome._tag === "Failure") {
              failed.push({ id: schedule.id, error: String(outcome.cause) });
            }
          }

          return { executed, failed };
        }),
      );
    },

    clearCache() {
      cache.clear();
    },
  };
}
