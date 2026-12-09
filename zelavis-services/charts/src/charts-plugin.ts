import { Effect } from "effect";
import { createMappedJsonErrorResponse, type ZelavisServerErrorStatusRule, type ZelavisServerRoute } from "zelavis/core";
import type { ZelavisServiceSetupContext } from "zelavis/service";
import { createChartsEngine, type ChartDataProviders, type ChartExportFormat, type ChartsEngine } from "./engine.js";
import { ChartsAuthorizationError, ChartsValidationError } from "./ir.js";

const chartErrorRules: readonly ZelavisServerErrorStatusRule[] = [
  { matches: (error) => error instanceof ChartsValidationError || error instanceof TypeError, status: 400 },
  { matches: (error) => error instanceof ChartsAuthorizationError, status: 403 },
];

export interface CreateChartsPluginOptions {
  readonly providers?: ChartDataProviders;
  readonly maxCacheEntries?: number;
  readonly defaultCacheTtlSeconds?: number;
}

export function createChartsPlugin(options: CreateChartsPluginOptions = {}) {
  const engine: ChartsEngine = createChartsEngine({
    providers: options.providers ?? {},
    ...(options.maxCacheEntries !== undefined ? { maxCacheEntries: options.maxCacheEntries } : {}),
    ...(options.defaultCacheTtlSeconds !== undefined ? { defaultCacheTtlSeconds: options.defaultCacheTtlSeconds } : {}),
  });

  const routes: readonly ZelavisServerRoute<ChartsEngine>[] = [
    {
      id: "charts.query.execute",
      method: "POST",
      path: "/query",
      access: { permissions: ["charts.view"] },
      spec: {
        operationId: "executeChartQuery",
        summary: "Execute a ChartSpecV1 query and return a ResultFrame",
        tags: ["charts"],
        responses: { 200: { description: "Normalized ResultFrame" }, 400: { description: "Invalid spec" }, 403: { description: "Forbidden" } },
      },
      handler: ({ service, body, principal }) =>
        Effect.runPromise(
          Effect.tryPromise({
            try: () => service.execute(body, { principal }),
            catch: (error) => error,
          }).pipe(
            Effect.map((frame) => ({ status: 200, body: { frame } })),
            Effect.catch((error) => Effect.succeed(createMappedJsonErrorResponse(error, chartErrorRules, 500))),
          ),
        ),
    },
    {
      id: "charts.export",
      method: "POST",
      path: "/export",
      access: { permissions: ["charts.view"] },
      spec: {
        operationId: "exportChart",
        summary: "Execute a ChartSpecV1 query and export as JSON, CSV, or SVG",
        tags: ["charts"],
        responses: { 200: { description: "Exported chart payload" } },
      },
      handler: ({ service, body, principal }) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
            const format = payload.format;
            if (format !== "json" && format !== "csv" && format !== "svg") {
              throw new ChartsValidationError('format must be "json", "csv", or "svg".');
            }
            const frame = yield* Effect.tryPromise({
              try: () => service.execute(payload.spec, { principal }),
              catch: (error) => error,
            });
            const exported = service.exportFrame(frame, format as ChartExportFormat);
            return {
              status: 200,
              headers: { "content-type": exported.contentType },
              body: exported.body,
            };
          }).pipe(
            Effect.catch((error) => Effect.succeed(createMappedJsonErrorResponse(error, chartErrorRules, 500))),
          ),
        ),
    },
    {
      id: "charts.list",
      method: "GET",
      path: "/charts",
      access: { permissions: ["charts.view"] },
      spec: { operationId: "listCharts", summary: "List saved chart definitions", tags: ["charts"], responses: { 200: { description: "Saved charts" } } },
      handler: ({ service }) => ({ status: 200, body: { charts: service.listCharts() } }),
    },
    {
      id: "charts.save",
      method: "POST",
      path: "/charts",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "saveChart", summary: "Create or update a saved chart definition", tags: ["charts"], responses: { 200: { description: "Saved chart" } } },
      handler: ({ service, body }) =>
        Effect.runSync(
          Effect.try({
            try: () => ({ status: 200, body: { chart: service.saveChart(body) } }),
            catch: (error) => error,
          }).pipe(Effect.catch((error) => Effect.succeed(createMappedJsonErrorResponse(error, chartErrorRules, 500)))),
        ),
    },
    {
      id: "charts.delete",
      method: "DELETE",
      path: "/charts/:id",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "deleteChart", summary: "Delete a saved chart definition", tags: ["charts"], responses: { 200: { description: "Deletion status" } } },
      handler: ({ service, params }) => ({ status: 200, body: { deleted: service.deleteChart(params.id ?? "") } }),
    },
    {
      id: "charts.dashboards.list",
      method: "GET",
      path: "/dashboards",
      access: { permissions: ["charts.view"] },
      spec: { operationId: "listChartDashboards", summary: "List chart dashboards", tags: ["charts"], responses: { 200: { description: "Dashboards" } } },
      handler: ({ service, query }) => ({ status: 200, body: { dashboards: service.listDashboards(query.get("projectId") ?? undefined) } }),
    },
    {
      id: "charts.dashboards.save",
      method: "POST",
      path: "/dashboards",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "saveChartDashboard", summary: "Create or update a chart dashboard", tags: ["charts"], responses: { 200: { description: "Saved dashboard" } } },
      handler: ({ service, body }) =>
        Effect.runSync(
          Effect.try({
            try: () => {
              const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
              const dashboard = service.saveDashboard({
                id: String(input.id ?? ""),
                title: String(input.title ?? ""),
                ...(typeof input.description === "string" ? { description: input.description } : {}),
                ...(typeof input.projectId === "string" ? { projectId: input.projectId } : {}),
                panels: Array.isArray(input.panels) ? (input.panels as never[]) : [],
              });
              return { status: 200, body: { dashboard } };
            },
            catch: (error) => error,
          }).pipe(Effect.catch((error) => Effect.succeed(createMappedJsonErrorResponse(error, chartErrorRules, 500)))),
        ),
    },
    {
      id: "charts.dashboards.delete",
      method: "DELETE",
      path: "/dashboards/:id",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "deleteChartDashboard", summary: "Delete a chart dashboard", tags: ["charts"], responses: { 200: { description: "Deletion status" } } },
      handler: ({ service, params }) => ({ status: 200, body: { deleted: service.deleteDashboard(params.id ?? "") } }),
    },
    {
      id: "charts.schedules.list",
      method: "GET",
      path: "/schedules",
      access: { permissions: ["charts.view"] },
      spec: { operationId: "listChartSchedules", summary: "List scheduled chart exports", tags: ["charts"], responses: { 200: { description: "Schedules" } } },
      handler: ({ service }) => ({ status: 200, body: { schedules: service.listSchedules() } }),
    },
    {
      id: "charts.schedules.create",
      method: "POST",
      path: "/schedules",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "createChartSchedule", summary: "Create a scheduled chart export", tags: ["charts"], responses: { 200: { description: "Created schedule" } } },
      handler: ({ service, body, principal }) =>
        Effect.runSync(
          Effect.try({
            try: () => {
              const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
              const format = input.format;
              if (format !== "json" && format !== "csv" && format !== "svg") {
                throw new ChartsValidationError('format must be "json", "csv", or "svg".');
              }
              const schedule = service.createSchedule({
                id: String(input.id ?? ""),
                specId: String(input.specId ?? ""),
                format,
                intervalMinutes: Number(input.intervalMinutes),
                ownerId: principal?.id ?? "",
                ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
              });
              return { status: 200, body: { schedule } };
            },
            catch: (error) => error,
          }).pipe(Effect.catch((error) => Effect.succeed(createMappedJsonErrorResponse(error, chartErrorRules, 500)))),
        ),
    },
    {
      id: "charts.schedules.delete",
      method: "DELETE",
      path: "/schedules/:id",
      access: { permissions: ["charts.manage"] },
      spec: { operationId: "deleteChartSchedule", summary: "Delete a scheduled chart export", tags: ["charts"], responses: { 200: { description: "Deletion status" } } },
      handler: ({ service, params }) => ({ status: 200, body: { deleted: service.deleteSchedule(params.id ?? "") } }),
    },
  ];

  return Object.freeze({
    setup: (context: ZelavisServiceSetupContext) => {
      context.addEndpointGroup({
        id: "@zelavis/charts:api",
        basePath: "/plugins/charts",
        context: engine,
        api: { v1: routes },
        origin: { type: "service", serviceName: "@zelavis/charts" },
      });
    },
  });
}

export const chartsPlugin = createChartsPlugin();
export default chartsPlugin;
