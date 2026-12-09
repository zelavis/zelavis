import { Cause, Effect } from "effect";
import { integration, present, unwrapFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisPrincipal, ZelavisRouteResponse, ZelavisServerRoute } from "../core/index.js";
import type { ZelavisSystemStore } from "../system-store.js";
import type { ZelavisDiagnosticsControl } from "../diagnostics.js";
import type { ZelavisTelemetryControl } from "./telemetry.js";
import type { ZelavisProjectManager } from "../project.js";
import {
  createUsageMeteringController,
  evaluateSloCompliance,
  redactDiagnosticsPayload,
  ZelavisUsageValidationError,
} from "./usage-metering.js";
import {
  createPlanningController,
  ZelavisPlanningNotFoundError,
  ZelavisPlanningValidationError,
  type ZelavisPlanningIssuePriority,
  type ZelavisPlanningIssueStatus,
} from "./planning.js";
import {
  createCollaborationController,
  ZelavisCollaborationConflictError,
  ZelavisCollaborationNotFoundError,
  ZelavisCollaborationValidationError,
} from "./collaboration.js";

/**
 * Platform HTTP routes for:
 * - Attributable usage metering, quotas/budget alerts, DR drills & redacted diagnostics bundle
 * - Project-scoped Planning (issues, cycles, roadmap milestones)
 * - Project-scoped Real-Time Collaboration (presence, shared editing, comments, SSE stream)
 */

const noStore = { "cache-control": "no-store" } as const;

function errorResponse(cause: Cause.Cause<unknown>): ZelavisRouteResponse {
  const err = unwrapFailure(Cause.squash(cause));
  if (
    err instanceof ZelavisUsageValidationError ||
    err instanceof ZelavisPlanningValidationError ||
    err instanceof ZelavisCollaborationValidationError
  ) {
    return { status: 400, headers: noStore, body: { error: err.message } };
  }
  if (
    err instanceof ZelavisPlanningNotFoundError ||
    err instanceof ZelavisCollaborationNotFoundError
  ) {
    return { status: 404, headers: noStore, body: { error: err.message } };
  }
  if (err instanceof ZelavisCollaborationConflictError) {
    return {
      status: 409,
      headers: noStore,
      body: { error: err.message, code: "revision_conflict", current: err.current },
    };
  }
  return {
    status: 500,
    headers: noStore,
    body: { error: err instanceof Error ? err.message : "The request could not be completed." },
  };
}

export interface CreateProductPillarRoutesOptions {
  readonly store?: ZelavisSystemStore;
  readonly diagnostics?: ZelavisDiagnosticsControl;
  readonly telemetry?: ZelavisTelemetryControl;
  readonly projects?: ZelavisProjectManager;
  readonly platformVersion: string;
  readonly now?: () => number;
}

export function createProductPillarRoutes(
  options: CreateProductPillarRoutesOptions,
): readonly ZelavisServerRoute<any>[] {
  const { store, diagnostics, telemetry, projects, platformVersion } = options;
  const now = options.now ?? Date.now;
  const unavailable: ZelavisRouteResponse = {
    status: 503,
    headers: noStore,
    body: { error: "System Store is unavailable." },
  };
  const systemScope = { type: "system" as const };
  const projectScope = { type: "project" as const, projectIdParam: "projectId" };

  const usage = store ? createUsageMeteringController({ store, now }) : undefined;
  const planning = store ? createPlanningController({ store, now }) : undefined;
  const collab = store ? createCollaborationController({ store, now }) : undefined;

  const projectIdOf = (params: Record<string, string>): string => (params.projectId ?? "").trim();

  return [
    // -------------------------------------------------------------------------
    // Usage Metering, Quotas, DR Drills & Redacted Diagnostics Bundle
    // -------------------------------------------------------------------------
    {
      id: "runtime.usage.records.create",
      method: "POST",
      path: "/usage/records",
      access: { permissions: ["system.settings.manage"], scope: systemScope },
      spec: {
        operationId: "recordUsage",
        summary: "Record an attributable, idempotent per-Project/Tenant usage event",
        tags: ["usage"],
        responses: { 200: { description: "Deduplicated existing record" }, 201: { description: "Created record" }, 400: { description: "Invalid record" } },
      },
      handler: ({ body }) =>
        present(
          Effect.gen(function* () {
            if (!usage) return unavailable;
            const result = yield* integration(() => usage.record(body));
            return { status: result.deduplicated ? 200 : 201, headers: noStore, body: result };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.usage.projects.summary",
      method: "GET",
      path: "/usage/projects/:projectId",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "getProjectUsageSummary",
        summary: "Read aggregated usage, tenant breakdown, quota, and budget alerts for a Project",
        tags: ["usage"],
        responses: { 200: { description: "Project usage summary and alerts" }, 400: { description: "Invalid query" } },
      },
      handler: ({ params, query }) =>
        present(
          Effect.gen(function* () {
            if (!usage) return unavailable;
            const projectId = projectIdOf(params);
            if (!projectId) return { status: 400, headers: noStore, body: { error: "projectId is required." } };
            const summary = yield* integration(() =>
              usage.projectSummary(projectId, query.get("periodMonth") ?? undefined),
            );
            return { status: 200, headers: noStore, body: summary };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.usage.projects.quota.set",
      method: "PUT",
      path: "/usage/projects/:projectId/quota",
      access: { permissions: ["system.settings.manage"], scope: systemScope },
      spec: {
        operationId: "setProjectUsageQuota",
        summary: "Configure per-Project usage quotas and budget alert thresholds",
        tags: ["usage"],
        responses: { 200: { description: "Updated quota policy" }, 400: { description: "Invalid quota" } },
      },
      handler: ({ params, body }) =>
        present(
          Effect.gen(function* () {
            if (!usage) return unavailable;
            const projectId = projectIdOf(params);
            const quota = yield* integration(() => usage.setQuota(projectId, body));
            return { status: 200, headers: noStore, body: { quota } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.usage.dr-drills.list",
      method: "GET",
      path: "/usage/dr-drills",
      access: { permissions: ["server.resources.view"], scope: systemScope },
      spec: {
        operationId: "listDrDrills",
        summary: "List recorded disaster-recovery drill receipts and RPO/RTO measurements",
        tags: ["usage"],
        responses: { 200: { description: "Recorded DR drills" } },
      },
      handler: () =>
        present(
          Effect.gen(function* () {
            if (!usage) return unavailable;
            const drills = yield* integration(() => usage.listDrDrills());
            return { status: 200, headers: noStore, body: { drills } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.usage.dr-drills.record",
      method: "POST",
      path: "/usage/dr-drills",
      access: { permissions: ["system.settings.manage"], scope: systemScope },
      spec: {
        operationId: "recordDrDrill",
        summary: "Record a measured RPO/RTO disaster-recovery drill receipt",
        tags: ["usage"],
        responses: { 201: { description: "Recorded drill" }, 400: { description: "Invalid drill payload" } },
      },
      handler: ({ body }) =>
        present(
          Effect.gen(function* () {
            if (!usage) return unavailable;
            const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
            const drill = yield* integration(() =>
              usage.recordDrDrill({
                ...(typeof input.id === "string" ? { id: input.id } : {}),
                scenario: String(input.scenario ?? ""),
                measuredRpoSeconds: Number(input.measuredRpoSeconds),
                measuredRtoSeconds: Number(input.measuredRtoSeconds),
                targetRpoSeconds: Number(input.targetRpoSeconds),
                targetRtoSeconds: Number(input.targetRtoSeconds),
                ...(typeof input.notes === "string" ? { notes: input.notes } : {}),
              }),
            );
            return { status: 201, headers: noStore, body: { drill } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.debug.bundle",
      method: "GET",
      path: "/debug/bundle",
      access: { permissions: ["server.debug.read"], scope: systemScope },
      spec: {
        operationId: "exportDiagnosticsBundle",
        summary: "Export a bounded, deeply-redacted support diagnostics bundle (processes, telemetry, SLO, DR drills, sanitized project summaries)",
        tags: ["debug"],
        responses: { 200: { description: "Redacted diagnostics bundle JSON" } },
      },
      handler: () =>
        present(
          Effect.gen(function* () {
            const generatedAt = new Date(now()).toISOString();
            const processes = diagnostics
              ? yield* integration(() => diagnostics.processes()).pipe(Effect.orElseSucceed(() => null))
              : null;
            const hostTelemetry = telemetry
              ? yield* integration(() => telemetry.host({ limit: 30 })).pipe(Effect.orElseSucceed(() => undefined))
              : undefined;
            const slo = evaluateSloCompliance(hostTelemetry, undefined, now());
            const drDrills = usage
              ? yield* integration(() => usage.listDrDrills()).pipe(Effect.orElseSucceed(() => []))
              : [];
            const projectList = projects
              ? yield* integration(() => projects.list()).pipe(Effect.orElseSucceed(() => []))
              : [];
            const sanitizedProjects = projectList.slice(0, 100).map((project) => ({
              id: project.id,
              name: project.name,
              kind: project.kind,
              status: project.runtime.status,
              createdAt: project.createdAt,
              updatedAt: project.updatedAt,
            }));

            const bundle = redactDiagnosticsPayload({
              schemaVersion: 1,
              generatedAt,
              platformVersion,
              processes,
              telemetry: hostTelemetry ?? null,
              slo,
              drDrills: drDrills.slice(0, 20),
              projects: sanitizedProjects,
            });
            return { status: 200, headers: noStore, body: bundle };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },

    // -------------------------------------------------------------------------
    // Project Planning: Issues, Cycles, Roadmap Milestones
    // -------------------------------------------------------------------------
    {
      id: "runtime.planning.issues.list",
      method: "GET",
      path: "/projects/:projectId/planning/issues",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "listPlanningIssues",
        summary: "List Project planning issues with optional status/priority/cycle/milestone/assignee/label filters",
        tags: ["planning"],
        responses: { 200: { description: "Project issues" } },
      },
      handler: ({ params, query }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const projectId = projectIdOf(params);
            const issues = yield* integration(() =>
              planning.listIssues(projectId, {
                ...(query.get("status") ? { status: query.get("status") as ZelavisPlanningIssueStatus } : {}),
                ...(query.get("priority") ? { priority: query.get("priority") as ZelavisPlanningIssuePriority } : {}),
                ...(query.get("cycleId") ? { cycleId: query.get("cycleId")! } : {}),
                ...(query.get("milestoneId") ? { milestoneId: query.get("milestoneId")! } : {}),
                ...(query.get("assigneeId") ? { assigneeId: query.get("assigneeId")! } : {}),
                ...(query.get("label") ? { label: query.get("label")! } : {}),
              }),
            );
            return { status: 200, headers: noStore, body: { issues } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.issues.create",
      method: "POST",
      path: "/projects/:projectId/planning/issues",
      access: { permissions: ["project.settings.manage"], scope: projectScope },
      spec: {
        operationId: "createPlanningIssue",
        summary: "Create a new issue scoped to a Zelavis Project",
        tags: ["planning"],
        responses: { 201: { description: "Created issue" }, 400: { description: "Invalid issue" } },
      },
      handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const projectId = projectIdOf(params);
            const issue = yield* integration(() =>
              planning.createIssue(projectId, principal?.id ?? "unknown", body),
            );
            return { status: 201, headers: noStore, body: { issue } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.issues.update",
      method: "PATCH",
      path: "/projects/:projectId/planning/issues/:issueId",
      access: { permissions: ["project.settings.manage"], scope: projectScope },
      spec: {
        operationId: "updatePlanningIssue",
        summary: "Update a Project planning issue",
        tags: ["planning"],
        responses: { 200: { description: "Updated issue" }, 404: { description: "Not found" } },
      },
      handler: ({ params, body }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const issue = yield* integration(() =>
              planning.updateIssue(projectIdOf(params), params.issueId ?? "", body),
            );
            return { status: 200, headers: noStore, body: { issue } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.issues.delete",
      method: "DELETE",
      path: "/projects/:projectId/planning/issues/:issueId",
      access: { permissions: ["project.settings.manage"], scope: projectScope },
      spec: {
        operationId: "deletePlanningIssue",
        summary: "Delete a Project planning issue",
        tags: ["planning"],
        responses: { 200: { description: "Deletion status" } },
      },
      handler: ({ params }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const deleted = yield* integration(() =>
              planning.deleteIssue(projectIdOf(params), params.issueId ?? ""),
            );
            return { status: 200, headers: noStore, body: { deleted } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.cycles.list",
      method: "GET",
      path: "/projects/:projectId/planning/cycles",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "listPlanningCycles",
        summary: "List Project cycles with automatic issue progress rollups",
        tags: ["planning"],
        responses: { 200: { description: "Cycles with progress" } },
      },
      handler: ({ params }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const cycles = yield* integration(() => planning.listCycles(projectIdOf(params)));
            return { status: 200, headers: noStore, body: { cycles } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.cycles.create",
      method: "POST",
      path: "/projects/:projectId/planning/cycles",
      access: { permissions: ["project.settings.manage"], scope: projectScope },
      spec: {
        operationId: "createPlanningCycle",
        summary: "Create a time-boxed cycle for a Zelavis Project",
        tags: ["planning"],
        responses: { 201: { description: "Created cycle" }, 400: { description: "Invalid cycle" } },
      },
      handler: ({ params, body }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const cycle = yield* integration(() => planning.createCycle(projectIdOf(params), body));
            return { status: 201, headers: noStore, body: { cycle } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.roadmap.list",
      method: "GET",
      path: "/projects/:projectId/planning/roadmap",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "listPlanningRoadmap",
        summary: "List Project roadmap milestones with automatic completion progress",
        tags: ["planning"],
        responses: { 200: { description: "Roadmap milestones" } },
      },
      handler: ({ params }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const milestones = yield* integration(() => planning.listRoadmap(projectIdOf(params)));
            return { status: 200, headers: noStore, body: { milestones } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.planning.roadmap.create",
      method: "POST",
      path: "/projects/:projectId/planning/roadmap",
      access: { permissions: ["project.settings.manage"], scope: projectScope },
      spec: {
        operationId: "createPlanningMilestone",
        summary: "Create a roadmap milestone for a Zelavis Project",
        tags: ["planning"],
        responses: { 201: { description: "Created milestone" }, 400: { description: "Invalid milestone" } },
      },
      handler: ({ params, body }) =>
        present(
          Effect.gen(function* () {
            if (!planning) return unavailable;
            const milestone = yield* integration(() => planning.createMilestone(projectIdOf(params), body));
            return { status: 201, headers: noStore, body: { milestone } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },

    // -------------------------------------------------------------------------
    // Real-Time Collaboration: Presence, Shared Editing, Threaded Comments, SSE
    // -------------------------------------------------------------------------
    {
      id: "runtime.collaboration.presence.heartbeat",
      method: "POST",
      path: "/projects/:projectId/collaboration/presence",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "heartbeatCollaborationPresence",
        summary: "Publish a presence heartbeat and receive active peers on the surface",
        tags: ["collaboration"],
        responses: { 200: { description: "Updated presence and peers" } },
      },
      handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) =>
        present(
          integration(() => {
            if (!collab) return unavailable;
            const result = collab.heartbeat(
              projectIdOf(params),
              { id: principal?.id ?? "unknown" },
              body,
            );
            return { status: 200, headers: noStore, body: result };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.presence.list",
      method: "GET",
      path: "/projects/:projectId/collaboration/presence",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "listCollaborationPresence",
        summary: "List live active peers on a Project or specific surface",
        tags: ["collaboration"],
        responses: { 200: { description: "Live presence peers" } },
      },
      handler: ({ params, query }) =>
        present(
          integration(() => {
            if (!collab) return unavailable;
            const peers = collab.listPresence(projectIdOf(params), query.get("surfaceId") ?? undefined);
            return { status: 200, headers: noStore, body: { peers } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.document.get",
      method: "GET",
      path: "/projects/:projectId/collaboration/document",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "getCollaborationDocument",
        summary: "Read the current versioned collaborative document for a surface",
        tags: ["collaboration"],
        responses: { 200: { description: "Shared document state" } },
      },
      handler: ({ params, query }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const document = yield* integration(() =>
              collab.getDocument(projectIdOf(params), query.get("surfaceId") ?? ""),
            );
            return { status: 200, headers: noStore, body: { document } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.document.update",
      method: "PUT",
      path: "/projects/:projectId/collaboration/document",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "updateCollaborationDocument",
        summary: "Apply an optimistic CAS collaborative document update",
        tags: ["collaboration"],
        responses: { 200: { description: "Updated document" }, 409: { description: "Revision conflict" } },
      },
      handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const document = yield* integration(() =>
              collab.updateDocument(projectIdOf(params), principal?.id ?? "unknown", body),
            );
            return { status: 200, headers: noStore, body: { document } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.comments.list",
      method: "GET",
      path: "/projects/:projectId/collaboration/comments",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "listCollaborationComments",
        summary: "List threaded comments on a Project or surface",
        tags: ["collaboration"],
        responses: { 200: { description: "Comments" } },
      },
      handler: ({ params, query }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const comments = yield* integration(() =>
              collab.listComments(projectIdOf(params), query.get("surfaceId") ?? undefined),
            );
            return { status: 200, headers: noStore, body: { comments } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.comments.create",
      method: "POST",
      path: "/projects/:projectId/collaboration/comments",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "createCollaborationComment",
        summary: "Create a threaded comment or reply on a Project surface",
        tags: ["collaboration"],
        responses: { 201: { description: "Created comment" } },
      },
      handler: ({ params, body, principal }: { params: Record<string, string>; body: unknown; principal?: ZelavisPrincipal }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const comment = yield* integration(() =>
              collab.addComment(projectIdOf(params), { id: principal?.id ?? "unknown" }, body),
            );
            return { status: 201, headers: noStore, body: { comment } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.comments.update",
      method: "PATCH",
      path: "/projects/:projectId/collaboration/comments/:commentId",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "updateCollaborationComment",
        summary: "Edit or resolve/unresolve a collaboration comment",
        tags: ["collaboration"],
        responses: { 200: { description: "Updated comment" }, 404: { description: "Not found" } },
      },
      handler: ({ params, body }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const comment = yield* integration(() =>
              collab.updateComment(projectIdOf(params), params.commentId ?? "", body),
            );
            return { status: 200, headers: noStore, body: { comment } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.comments.delete",
      method: "DELETE",
      path: "/projects/:projectId/collaboration/comments/:commentId",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "deleteCollaborationComment",
        summary: "Delete a collaboration comment",
        tags: ["collaboration"],
        responses: { 200: { description: "Deletion status" } },
      },
      handler: ({ params }) =>
        present(
          Effect.gen(function* () {
            if (!collab) return unavailable;
            const deleted = yield* integration(() =>
              collab.deleteComment(projectIdOf(params), params.commentId ?? ""),
            );
            return { status: 200, headers: noStore, body: { deleted } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(errorResponse(cause)))),
        ),
    },
    {
      id: "runtime.collaboration.stream",
      method: "GET",
      path: "/projects/:projectId/collaboration/stream",
      access: { permissions: ["project.view"], scope: projectScope },
      spec: {
        operationId: "streamCollaborationEvents",
        summary: "Stream real-time presence, shared editing, and comment events over SSE",
        tags: ["collaboration"],
        responses: { 200: { description: "text/event-stream of collaboration events" } },
      },
      handler: ({ params, request }: { params: Record<string, string>; request: Request }) => {
        if (!collab) return unavailable;
        const projectId = projectIdOf(params);
        const encoder = new TextEncoder();
        let unsubscribe: (() => void) | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (event: string, data: unknown) => {
              Effect.runSync(
                Effect.try({
                  try: () => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
                  catch: () => {
                    unsubscribe?.();
                  },
                }).pipe(Effect.ignore),
              );
            };
            send("ready", { projectId, peers: collab.listPresence(projectId) });
            unsubscribe = collab.subscribe(projectId, (event) => send(event.type, event));
            request.signal.addEventListener("abort", () => {
              unsubscribe?.();
              Effect.runSync(Effect.try({ try: () => controller.close(), catch: () => undefined }).pipe(Effect.ignore));
            });
          },
          cancel() {
            unsubscribe?.();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive",
          },
        });
      },
    },
  ];
}
