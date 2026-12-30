import { trimTrailing } from "../core/trim.js";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  buildCapabilityGraph,
  computeCapabilityGraphRevision,
  connectInterfaceLens,
  createInterfaceLensRegistry,
  executeConnectRequest,
  executeGraphQL,
  executeJsonRpcRequest,
  executeODataRequest,
  executeSoapRequest,
  formatSoapFaultEnvelope,
  graphqlInterfaceLens,
  isCapabilityVisibleInLens,
  jsonRpcInterfaceLens,
  mcpInterfaceLens,
  normalizeLensSelectFields,
  odataInterfaceLens,
  ODATA_VERSION,
  openapiInterfaceLens,
  parseODataEntitySegment,
  prepareGraphQLSubscription,
  projectCapabilityToMcpTool,
  soapInterfaceLens,
  typescriptInterfaceLens,
  type ZelavisCapabilityDescriptor,
  type ZelavisCapabilityGraph,
  type ZelavisCapabilityProducer,
  type ZelavisInterfaceLens,
  type ZelavisInterfaceLensId,
  type ZelavisLensExecutionPlan,
  type ZelavisLensExecutionResult,
} from "../core/capabilities/index.js";
import { createToolListSubscriptions } from "../core/mcp/subscriptions.js";
import { buildMcpToolRequest, createZelavisMcpHttpHandler, type ZelavisMcpHttpHandler } from "../core/mcp/index.js";
import type {
  ZelavisEndpointGroup,
  ZelavisPrincipal,
  ZelavisRouteContext,
  ZelavisRouteResponse,
  ZelavisServerExecutionContext,
} from "../core/runtime/contracts.js";
import { principalHasPermission } from "../core/runtime/request-dispatcher.js";
import { requestConnectionUpgrade } from "../core/runtime/connection-upgrade.js";
import { evaluate, integration, integrationValue, present, unwrapFailure } from "../core/runtime/effect-boundary.js";
import {
  CollectionCapabilityExecutionError,
  compileCollectionSchemaCapabilities,
  createCollectionCapabilityProducer,
  executeCollectionCapability,
} from "../db/collection-capabilities.js";
import { TenantNotPermitted } from "../db/database-service.js";
import {
  APP_TENANT_ID,
  AUTH_TENANT_ID,
  isValidTenantId,
  isReservedCollectionName,
  LEGACY_AUTH_SETTINGS_TENANT_ID,
} from "../db/naming.js";
import { deriveDeclarations } from "../db/schema/semantics.js";
import { isRecord } from "../core/json-validation.js";
import type { DatabaseRuntimeApi } from "../db/runtime-api.js";
import type { EventCursor } from "../db/events.js";
import { tenantOfPartition } from "../db/topology.js";
import {
  compileWorkloadCapabilities,
  createWorkloadCapabilityProducer,
  executeWorkloadCapability,
  WorkloadCapabilityExecutionError,
} from "./workloads/workload-capabilities.js";
import type { WorkloadsStore } from "./workloads/workloads-service.js";
import { createRealtimeRoomHub, RealtimeRoomError } from "./workloads/realtime-rooms.js";
import { attachRealtimeSubscriptionsSocket } from "./realtime-subscriptions.js";

export interface AppCapabilitiesServiceOptions {
  readonly projectId?: string;
  readonly appApiPrefix?: string;
  readonly database?: DatabaseRuntimeApi;
  readonly workloadsStore?: WorkloadsStore;
  readonly extraProducers?: readonly ZelavisCapabilityProducer<AppCapabilityBuildContext>[];
  readonly extraLenses?: readonly ZelavisInterfaceLens<any, any>[];
  readonly allowedMcpOrigins?: readonly string[];
  readonly getRuntimeDispatch?: () =>
    | ((request: Request, executionContext?: ZelavisServerExecutionContext) => Promise<Response>)
    | undefined;
}

export interface AppCapabilityBuildContext {
  readonly projectId?: string;
  readonly tenantId: string;
  readonly appApiPrefix: string;
  readonly tenantRuntime?: ReturnType<DatabaseRuntimeApi["forTenant"]>;
  readonly workloadsStore?: WorkloadsStore;
}

export interface AppCapabilitiesController {
  graphForTenant(tenantId: string): Promise<ZelavisCapabilityGraph>;
  executePlan(
    plan: ZelavisLensExecutionPlan,
    context?: {
      readonly principal?: ZelavisPrincipal;
      readonly platform?: ZelavisServerExecutionContext["platform"];
      readonly request?: Request;
      readonly baseOrigin?: string;
    },
  ): Promise<ZelavisLensExecutionResult>;
  close(): Promise<void>;
}

function mayChooseTenant(principal: ZelavisPrincipal | undefined): boolean {
  return principal?.type !== "anonymous" && principalHasPermission(principal, "database.inspect");
}

export function resolveAppTenantId(
  requestedRaw: string | null | undefined,
  principal: ZelavisPrincipal | undefined,
): string {
  const ownRaw =
    principal?.type !== "anonymous" && typeof principal?.metadata?.tenantId === "string" && principal.metadata.tenantId.length > 0
      ? principal.metadata.tenantId
      : undefined;
  const requested = typeof requestedRaw === "string" && requestedRaw.trim().length > 0
    ? requestedRaw.trim()
    : undefined;

  if (requested && ownRaw && requested !== ownRaw && !mayChooseTenant(principal)) {
    throw new TenantNotPermitted("This caller may only address its own Tenant.");
  }
  if (requested && !ownRaw && requested !== APP_TENANT_ID && !mayChooseTenant(principal)) {
    throw new TenantNotPermitted("This caller may only address its own Tenant.");
  }

  const resolved = requested ?? ownRaw ?? APP_TENANT_ID;
  if (!isValidTenantId(resolved)) {
    throw new TypeError(`Invalid Tenant ID "${resolved}".`);
  }
  const baseTenant = tenantOfPartition(resolved);
  if (baseTenant === AUTH_TENANT_ID || baseTenant === LEGACY_AUTH_SETTINGS_TENANT_ID) {
    throw new TenantNotPermitted("Auth storage is only available through the Auth API.");
  }
  return resolved;
}

class AppCapabilityHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "AppCapabilityHttpError";
    this.status = status;
  }
}

function canUseCapability(
  cap: ZelavisCapabilityDescriptor,
  principal: ZelavisPrincipal | undefined,
): boolean {
  if (!cap.access) return true;
  if (!principal || principal.type === "anonymous") return false;
  const alternatives = Array.isArray(cap.access) ? cap.access : [cap.access];
  return alternatives.some((entry) =>
    entry.permissions?.every((permission: string) => principalHasPermission(principal, permission, entry.scope)) ?? true,
  );
}

function authorizeAppCapability(
  cap: ZelavisCapabilityDescriptor,
  principal: ZelavisPrincipal | undefined,
  lens: ZelavisInterfaceLensId,
): void {
  if (!isCapabilityVisibleInLens(cap, lens)) {
    throw new AppCapabilityHttpError(404, "Capability is disabled on this interface.");
  }
  if (!canUseCapability(cap, principal)) {
    const anonymous = !principal || principal.type === "anonymous";
    throw new AppCapabilityHttpError(anonymous ? 401 : 403, anonymous
      ? "Authentication is required." : "Missing required permission.");
  }
}

function graphVisibleTo(graph: ZelavisCapabilityGraph, principal: ZelavisPrincipal | undefined): ZelavisCapabilityGraph {
  const capabilities = graph.capabilities.filter((cap) => canUseCapability(cap, principal));
  const resources = graph.resources.filter((resource) => capabilities.some((cap) =>
    (cap.origin.kind === "collection" && resource.kind === "collection" && cap.origin.collection === resource.name) ||
    (cap.origin.kind === "workload" && resource.kind === "workload" &&
      cap.origin.workloadName === resource.name && cap.origin.workloadType === resource.surface) ||
    (cap.origin.kind === "extension" && resource.kind === "extension" && cap.origin.resource === resource.name),
  ));
  return { ...graph, resources, capabilities, revision: computeCapabilityGraphRevision(resources, capabilities) };
}

function mapAppError(raw: unknown): ZelavisRouteResponse {
  const err = unwrapFailure(raw);
  if (err instanceof AppCapabilityHttpError) {
    return { status: err.status, body: { error: err.message } };
  }
  if (err instanceof CollectionCapabilityExecutionError) {
    return { status: err.status, body: { error: err.message } };
  }
  if (err instanceof WorkloadCapabilityExecutionError) {
    return { status: err.status, body: { error: err.message } };
  }
  if (err instanceof RealtimeRoomError) {
    return { status: err.status, body: { error: err.message } };
  }
  if (err instanceof TenantNotPermitted) {
    return { status: 403, body: { error: err.message } };
  }
  if (err && typeof err === "object" && "_tag" in err) {
    const tag = String((err as { _tag: unknown })._tag);
    if (tag === "DocumentConflict") {
      return { status: 409, body: { error: err instanceof Error ? err.message : "Document version conflict." } };
    }
    if (tag === "CollectionNotFound" || tag === "DocumentNotFound") {
      return { status: 404, body: { error: err instanceof Error ? err.message : "Resource not found." } };
    }
  }
  if (err instanceof TypeError) {
    return { status: 400, body: { error: err.message } };
  }
  return {
    status: 500,
    body: { error: "App capability request failed." },
  };
}

export function createAppCapabilitiesEndpointGroup(
  options: AppCapabilitiesServiceOptions,
): ZelavisEndpointGroup<AppCapabilitiesController> {
  const appApiPrefix = trimTrailing(options.appApiPrefix ?? "/zelavis/api/v1/app", "/");
  const lensRegistry = createInterfaceLensRegistry(options.extraLenses);
  const collectionProducer = createCollectionCapabilityProducer();
  const workloadProducer = createWorkloadCapabilityProducer();
  const roomHub = createRealtimeRoomHub();

  const producers: readonly ZelavisCapabilityProducer<AppCapabilityBuildContext>[] = [
    {
      id: collectionProducer.id,
      produce: (ctx) =>
        collectionProducer.produce({
          tenantRuntime: ctx.tenantRuntime,
          appApiPrefix: ctx.appApiPrefix,
        }),
    },
    {
      id: workloadProducer.id,
      produce: (ctx) =>
        workloadProducer.produce({
          workloadsStore: ctx.workloadsStore,
          tenantId: ctx.tenantId,
          projectId: ctx.projectId,
          appApiPrefix: ctx.appApiPrefix,
        }),
    },
    ...(options.extraProducers ?? []),
  ];

  const graphForTenant = (tenantId: string): Promise<ZelavisCapabilityGraph> =>
    buildCapabilityGraph({
      plane: "project",
      ...(options.projectId ? { projectId: options.projectId } : {}),
      tenantId,
      producers,
      context: {
        ...(options.projectId ? { projectId: options.projectId } : {}),
        tenantId,
        appApiPrefix,
        ...(options.database ? { tenantRuntime: options.database.forTenant(tenantId) } : {}),
        ...(options.workloadsStore ? { workloadsStore: options.workloadsStore } : {}),
      },
    });

  // A catalogue is immutable for its Tenant and permission-filtered revision.
  // Older MCP clients need the same Effect handler through their handshake.
  const subscribeTools = createToolListSubscriptions();
  const mcpInvocations = new WeakSet<Request>();
  const graphqlInvocations = new WeakSet<Request>();
  const soapInvocations = new WeakSet<Request>();
  const jsonRpcInvocations = new WeakSet<Request>();
  const odataInvocations = new WeakSet<Request>();
  const connectInvocations = new WeakSet<Request>();
  let activeGraphqlSubscriptions = 0;
  const maxGraphqlSubscriptions = 64;
  const handlers = new Map<string, { handler: ZelavisMcpHttpHandler; requests: number }>();
  const maxCatalogues = 64;
  const acquireMcpCatalogue = (tenantId: string, graph: ZelavisCapabilityGraph) =>
    Effect.gen(function* () {
      const key = `${tenantId}:${graph.revision}`;
      const existing = handlers.get(key);
      if (existing) {
        existing.requests += 1;
        handlers.delete(key);
        handlers.set(key, existing);
        return existing;
      }
      const evicted = handlers.size >= maxCatalogues
        ? [...handlers.entries()].find(([, entry]) => entry.requests === 0)
        : undefined;
      if (handlers.size >= maxCatalogues && !evicted) {
        throw new AppCapabilityHttpError(503, "App MCP catalogues are busy.");
      }
      if (evicted) handlers.delete(evicted[0]);
      const tools = mcpInterfaceLens.project(graph);
      const handler = createZelavisMcpHttpHandler({
        name: "zelavis-app",
        allowedOrigins: options.allowedMcpOrigins,
        getTools: () => tools,
        getOpenApiDocument: () => openapiInterfaceLens.project(graph),
        dispatch: (request, executionContext) => {
          const dispatch = options.getRuntimeDispatch?.();
          if (!dispatch) return Promise.resolve(new Response(null, { status: 503 }));
          const url = new URL(request.url);
          url.searchParams.set("tenantId", tenantId);
          const invocation = new Request(url, request);
          mcpInvocations.add(invocation);
          return dispatch(invocation, executionContext);
        },
      });
      const catalogue = { handler, requests: 1 };
      handlers.set(key, catalogue);
      if (evicted) yield* integration(() => evicted[1].handler.close());
      return catalogue;
    });

  const executeLensPlan: AppCapabilitiesController["executePlan"] = (plan, caller) =>
    present(
      Effect.gen(function* () {
        const { capability, lens, args, projection } = plan;
        const principal = caller?.principal;
        const normalizedFields = normalizeLensSelectFields(projection?.fields);
        const outputFormat = projection?.format === "row" ? ("row" as const) : ("document" as const);
        const tenantId = resolveAppTenantId(plan.tenantId, principal);

        if (capability.origin.kind === "collection") {
          if (!options.database) {
            throw new AppCapabilityHttpError(503, "Project database is unavailable.");
          }
          const collection = capability.origin.collection;
          if (!collection || isReservedCollectionName(collection)) {
            throw new AppCapabilityHttpError(404, `Collection "${collection}" not found.`);
          }
          const tenant = options.database.forTenant(tenantId);
          const activeSchema = yield* integration(() => tenant.schemas.getActive(collection));
          if (!activeSchema) {
            throw new AppCapabilityHttpError(
              404,
              `Collection "${collection}" has no active schema in Tenant "${tenantId}".`,
            );
          }
          const action = capability.action as Parameters<typeof executeCollectionCapability>[0]["action"];
          const compiled = compileCollectionSchemaCapabilities(activeSchema, { appApiPrefix });
          const liveCap = compiled.capabilities.find((c) => c.action === action);
          if (!liveCap) {
            throw new AppCapabilityHttpError(
              404,
              `Capability "${String(action)}" is not active on collection "${collection}".`,
            );
          }
          authorizeAppCapability(liveCap, principal, lens);
          if (action === "related" && args.direction !== "inbound") {
            const edge = deriveDeclarations(activeSchema.version, activeSchema.fields).edges.find(
              (item) => item.name === args.edge,
            );
            if (edge && edge.collection !== collection) {
              const target = yield* integration(() => tenant.schemas.getActive(edge.collection));
              const read = target && compileCollectionSchemaCapabilities(target, { appApiPrefix })
                .capabilities.find((candidate) => candidate.action === "get");
              if (!read || isReservedCollectionName(edge.collection) || !canUseCapability(read, principal)) {
                throw new AppCapabilityHttpError(403, "Related collection is unavailable to this caller.");
              }
            }
          }

          const queryParams = new URLSearchParams();
          for (const qKey of Object.keys(liveCap.input.queryParams)) {
            const val = args[qKey];
            if (val !== undefined && val !== null) {
              queryParams.set(qKey, Array.isArray(val) ? val.join(",") : String(val));
            }
          }
          if (args.select !== undefined && !queryParams.has("select")) {
            queryParams.set("select", Array.isArray(args.select) ? args.select.join(",") : String(args.select));
          }
          if (typeof args.format === "string" && !queryParams.has("format")) {
            queryParams.set("format", args.format);
          }
          const docId = typeof args.id === "string" ? args.id : undefined;
          const bodyPayload = isRecord(args.body) ? args.body : args;
          const execRes = yield* integration(() =>
            executeCollectionCapability({
              tenant,
              schema: activeSchema,
              action,
              id: docId,
              query: queryParams,
              body: bodyPayload,
              principal,
              ...(projection ? { projection } : {}),
              canReadCollection: (targetCollection) =>
                present(
                  Effect.gen(function* () {
                    if (isReservedCollectionName(targetCollection)) return false;
                    const targetSchema = yield* integration(() => tenant.schemas.getActive(targetCollection));
                    if (!targetSchema) return false;
                    const readCap = compileCollectionSchemaCapabilities(targetSchema, { appApiPrefix })
                      .capabilities.find((c) => c.action === "get" || c.action === "list");
                    return Boolean(readCap && isCapabilityVisibleInLens(readCap, lens) && canUseCapability(readCap, principal));
                  }),
                ),
            }),
          );
          return {
            status: execRes.status,
            body: execRes.body,
            meta: {
              path: "direct-db" as const,
              dataLens: capability.origin.dataLens,
              pushedProjection: Boolean(normalizedFields && normalizedFields.length > 0),
              ...(normalizedFields ? { pushedFields: normalizedFields } : {}),
              format: outputFormat,
            },
          };
        }

        if (capability.origin.kind === "workload") {
          if (!options.workloadsStore) {
            throw new AppCapabilityHttpError(503, "Project workloads store is unavailable.");
          }
          const workloadType = capability.origin.workloadType;
          const name = capability.origin.workloadName;
          const messageTag = capability.origin.messageTag;
          const list = yield* integration(() =>
            Promise.resolve(
              options.workloadsStore!.list({
                ...(options.projectId ? { projectId: options.projectId } : {}),
                type: workloadType,
              }),
            ),
          );
          const workload = list.find(
            (w) => w.enabled && w.name === name && (w.type !== "schedule" || w.tenant === tenantId),
          );
          if (!workload) {
            throw new AppCapabilityHttpError(404, `${workloadType} workload "${name}" not found.`);
          }
          const compiled = yield* integration(() =>
            compileWorkloadCapabilities(workload, { appApiPrefix }),
          );
          const execAction: Parameters<typeof executeWorkloadCapability>[0]["action"] =
            workloadType === "function"
              ? "invokeFunction"
              : workloadType === "job"
                ? "enqueueJob"
                : workloadType === "schedule"
                  ? "triggerSchedule"
                  : capability.action === "state"
                    ? "entityState"
                    : "entitySend";
          const liveCap = compiled.capabilities.find(
            (candidate) =>
              workloadType !== "entity" ||
              (candidate.origin.kind === "workload" &&
                candidate.origin.messageTag === messageTag &&
                candidate.action === (execAction === "entitySend" ? "send" : "state")),
          );
          if (!liveCap) {
            throw new AppCapabilityHttpError(404, "Workload capability is unavailable.");
          }
          authorizeAppCapability(liveCap, principal, lens);
          const entityId = typeof args.entityId === "string"
            ? args.entityId
            : typeof args.id === "string"
              ? args.id
              : undefined;
          const bodyPayload = isRecord(args.body) ? args.body : args;
          const baseOrigin = caller?.baseOrigin ?? "http://localhost";
          const syntheticReq = caller?.request
            ? new Request(caller.request.url, {
                method: "POST",
                headers: caller.request.headers,
              })
            : new Request(`${baseOrigin}${capability.http.path}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
              });
          const execRes = yield* integration(() =>
            executeWorkloadCapability({
              store: options.workloadsStore!,
              database: options.database,
              tenant: options.database ? options.database.forTenant(tenantId) : undefined,
              tenantId,
              workload,
              action: execAction,
              entityId,
              messageTag,
              request: syntheticReq,
              body: bodyPayload,
              principal,
            }),
          );
          return {
            status: execRes.status,
            body: execRes.body,
            meta: {
              path: "direct-workload" as const,
              pushedProjection: false,
              format: outputFormat,
            },
          };
        }

        // Route / extension capability fallback via runtime dispatch
        const dispatch = options.getRuntimeDispatch?.();
        if (!dispatch) {
          return {
            status: 503,
            body: { error: "App runtime is unavailable." },
            meta: { path: "http-fallback" as const, pushedProjection: false, format: outputFormat },
          };
        }
        const toolDef = projectCapabilityToMcpTool(capability);
        const toolReq = buildMcpToolRequest(toolDef, args, {
          baseOrigin: caller?.baseOrigin ?? "http://localhost",
          callerHeaders: caller?.request?.headers,
        });
        const url = new URL(toolReq.url);
        url.searchParams.set("tenantId", tenantId);
        const invocation = new Request(url, toolReq);
        if (lens === "graphql") graphqlInvocations.add(invocation);
        else if (lens === "soap") soapInvocations.add(invocation);
        else if (lens === "jsonrpc") jsonRpcInvocations.add(invocation);
        else if (lens === "odata") odataInvocations.add(invocation);
        else if (lens === "connect") connectInvocations.add(invocation);
        else if (lens === "mcp") mcpInvocations.add(invocation);
        const response = yield* integration(() =>
          dispatch(invocation, { principal, platform: caller?.platform }),
        );
        const text = yield* integration(() => response.text());
        let parsed: unknown = text;
        if (text.trim().length > 0) {
          const attempt = yield* Effect.result(evaluate((): unknown => JSON.parse(text)));
          if (attempt._tag === "Success") parsed = attempt.success;
        }
        return {
          status: response.status,
          body: parsed,
          meta: { path: "http-fallback" as const, pushedProjection: false, format: outputFormat },
        };
      }).pipe(
        Effect.catchCause((cause) => {
          const mapped = mapAppError(Cause.squash(cause));
          return Effect.succeed({
            status: mapped.status ?? 500,
            body: mapped.body,
            meta: {
              path:
                plan.capability.origin.kind === "collection"
                  ? ("direct-db" as const)
                  : plan.capability.origin.kind === "workload"
                    ? ("direct-workload" as const)
                    : ("http-fallback" as const),
              pushedProjection: false,
              format: plan.projection?.format === "row" ? ("row" as const) : ("document" as const),
            },
          });
        }),
      ),
    );

  const controller: AppCapabilitiesController = {
    graphForTenant,
    executePlan: executeLensPlan,
    close: () => present(Effect.gen(function* () {
      yield* integration(() => roomHub.close());
      const stale = [...handlers.values()];
      handlers.clear();
      yield* Effect.forEach(stale, (entry) => integration(() => entry.handler.close()), { concurrency: 4 });
    })),
  };

  const readRequestedTenant = (ctx: Pick<ZelavisRouteContext, "query">) => ctx.query.get("tenantId");

  const runSafe = (
    fn: () => Effect.Effect<ZelavisRouteResponse, unknown>,
  ): Promise<ZelavisRouteResponse> =>
    present(
      fn().pipe(
        Effect.catchCause((cause) => Effect.succeed(mapAppError(Cause.squash(cause)))),
      ),
    );

  const collectionActions = [
    { suffix: "/query", method: "POST" as const, action: "query" as const, lens: "rpc" as const },
    { suffix: "/search", method: "POST" as const, action: "search" as const, lens: "rpc" as const },
    { suffix: "/aggregate", method: "POST" as const, action: "aggregate" as const, lens: "rpc" as const },
    { suffix: "/related", method: "POST" as const, action: "related" as const, lens: "rpc" as const },
    { suffix: "/spatial", method: "POST" as const, action: "spatial" as const, lens: "rpc" as const },
    { suffix: "/similar", method: "POST" as const, action: "similar" as const, lens: "rpc" as const },
  ];

  const handleCollectionRoute = (
    action: Parameters<typeof executeCollectionCapability>[0]["action"],
    lens: "rest" | "rpc",
  ) =>
    (ctx: ZelavisRouteContext<AppCapabilitiesController>): Promise<ZelavisRouteResponse> =>
      runSafe(() =>
        Effect.gen(function* () {
          if (!options.database) {
            throw new AppCapabilityHttpError(503, "Project database is unavailable.");
          }
          const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
          const collection = ctx.params.collection ?? "";
          if (!collection || isReservedCollectionName(collection)) {
            throw new AppCapabilityHttpError(404, `Collection "${collection}" not found.`);
          }
          const tenant = options.database.forTenant(tenantId);
          const activeSchema = yield* integration(() => tenant.schemas.getActive(collection));
          if (!activeSchema) {
            throw new AppCapabilityHttpError(
              404,
              `Collection "${collection}" has no active schema in Tenant "${tenantId}".`,
            );
          }
          const compiled = compileCollectionSchemaCapabilities(activeSchema, { appApiPrefix });
          const cap = compiled.capabilities.find((c) => c.action === action);
          if (!cap) {
            throw new AppCapabilityHttpError(
              404,
              `Capability "${action}" is not active on collection "${collection}".`,
            );
          }
          const interfaceLens = mcpInvocations.has(ctx.request)
            ? "mcp"
            : graphqlInvocations.has(ctx.request)
              ? "graphql"
              : soapInvocations.has(ctx.request)
                ? "soap"
                : jsonRpcInvocations.has(ctx.request)
                  ? "jsonrpc"
                  : odataInvocations.has(ctx.request)
                    ? "odata"
                    : connectInvocations.has(ctx.request)
                      ? "connect"
                      : lens;
          authorizeAppCapability(cap, ctx.principal, interfaceLens);
          if (action === "related" && isRecord(ctx.body) && ctx.body.direction !== "inbound") {
            const edge = deriveDeclarations(activeSchema.version, activeSchema.fields).edges.find((item) => item.name === (ctx.body as { edge?: unknown }).edge);
            if (edge && edge.collection !== collection) {
              const target = yield* integration(() => tenant.schemas.getActive(edge.collection));
              const read = target && compileCollectionSchemaCapabilities(target, { appApiPrefix })
                .capabilities.find((candidate) => candidate.action === "get");
              if (!read || isReservedCollectionName(edge.collection) || !canUseCapability(read, ctx.principal)) {
                throw new AppCapabilityHttpError(403, "Related collection is unavailable to this caller.");
              }
            }
          }
          return yield* integration(() =>
            executeCollectionCapability({
              tenant,
              schema: activeSchema,
              action,
              id: ctx.params.id,
              query: ctx.query,
              body: ctx.body,
              principal: ctx.principal,
              canReadCollection: (targetCollection) =>
                present(
                  Effect.gen(function* () {
                    if (isReservedCollectionName(targetCollection)) return false;
                    const targetSchema = yield* integration(() => tenant.schemas.getActive(targetCollection));
                    if (!targetSchema) return false;
                    const readCap = compileCollectionSchemaCapabilities(targetSchema, { appApiPrefix })
                      .capabilities.find((c) => c.action === "get" || c.action === "list");
                    return Boolean(readCap && isCapabilityVisibleInLens(readCap, interfaceLens) && canUseCapability(readCap, ctx.principal));
                  }),
                ),
            }),
          );
        }),
      );

  const handleRoomRoute = (mode: "list" | "state" | "connect") =>
    (ctx: ZelavisRouteContext<AppCapabilitiesController>): Promise<ZelavisRouteResponse> =>
      runSafe(() =>
        Effect.gen(function* () {
          if (!options.workloadsStore) {
            throw new AppCapabilityHttpError(503, "Project workloads store is unavailable.");
          }
          const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
          const name = ctx.params.name ?? "";
          const list = yield* integrationValue(
            options.workloadsStore.list({
              ...(options.projectId ? { projectId: options.projectId } : {}),
              type: "room",
            }),
          );
          const workload = list.find((w) => w.enabled && w.name === name);
          if (!workload) {
            throw new AppCapabilityHttpError(404, `room workload "${name}" not found.`);
          }
          const compiled = yield* integration(() =>
            compileWorkloadCapabilities(workload, { appApiPrefix }),
          );
          const cap = compiled.capabilities.find((candidate) => candidate.action === mode);
          if (!cap) {
            throw new AppCapabilityHttpError(404, "Room capability is unavailable.");
          }
          authorizeAppCapability(cap, ctx.principal, "rest");
          if (mode === "list") {
            return { status: 200, body: { rooms: roomHub.listRooms(workload.name, tenantId) } };
          }
          const roomId = ctx.params.roomId ?? "";
          if (!roomId) {
            throw new AppCapabilityHttpError(400, "roomId is required.");
          }
          if (mode === "state") {
            return { status: 200, body: roomHub.getRoomState(workload.name, tenantId, roomId) };
          }
          const upgrade = requestConnectionUpgrade(ctx.request);
          if (!upgrade?.accept) {
            throw new AppCapabilityHttpError(426, "WebSocket upgrade is required to join a realtime room.");
          }
          const socket = yield* integration(() => upgrade.accept!());
          yield* integration(() =>
            roomHub.connect({
              workload,
              roomId,
              tenantId,
              tenant: options.database ? options.database.forTenant(tenantId) : undefined,
              database: options.database,
              principal: ctx.principal,
              socket,
            }),
          );
          return { status: 101, body: null };
        }),
      );

  const handleRealtimeSubscriptionsWs = (
    ctx: ZelavisRouteContext<AppCapabilitiesController>,
  ): Promise<ZelavisRouteResponse> =>
    runSafe(() =>
      Effect.gen(function* () {
        if (!options.database) {
          throw new AppCapabilityHttpError(503, "Project database is unavailable.");
        }
        const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
        const upgrade = requestConnectionUpgrade(ctx.request);
        if (!upgrade?.accept) {
          throw new AppCapabilityHttpError(426, "WebSocket upgrade is required for realtime subscriptions.");
        }
        const pollRaw = Number(ctx.query.get("pollMs"));
        const pollMs = Number.isInteger(pollRaw) && pollRaw >= 25 ? Math.min(2000, pollRaw) : undefined;
        const socket = yield* integration(() => upgrade.accept!());
        attachRealtimeSubscriptionsSocket({
          socket,
          tenant: options.database.forTenant(tenantId),
          principal: ctx.principal,
          appApiPrefix,
          ...(pollMs !== undefined ? { pollMs } : {}),
        });
        return { status: 101, body: null };
      }),
    );

  const handleWorkloadRoute = (
    workloadType: "function" | "job" | "entity" | "schedule",
    execAction: Parameters<typeof executeWorkloadCapability>[0]["action"],
    lens: "rest" | "rpc",
  ) =>
    (ctx: ZelavisRouteContext<AppCapabilitiesController>): Promise<ZelavisRouteResponse> =>
      runSafe(() =>
        Effect.gen(function* () {
          if (!options.workloadsStore) {
            throw new AppCapabilityHttpError(503, "Project workloads store is unavailable.");
          }
          const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
          const name = ctx.params.name ?? "";
          const list = yield* integration(() =>
            Promise.resolve(
              options.workloadsStore!.list({
                ...(options.projectId ? { projectId: options.projectId } : {}),
                type: workloadType,
              }),
            ),
          );
          const workload = list.find((w) => w.enabled && w.name === name && (w.type !== "schedule" || w.tenant === tenantId));
          if (!workload) {
            throw new AppCapabilityHttpError(404, `${workloadType} workload "${name}" not found.`);
          }
          const compiled = yield* integration(() =>
            compileWorkloadCapabilities(workload, { appApiPrefix }),
          );
          const cap = compiled.capabilities.find((candidate) =>
            workloadType !== "entity" || (candidate.origin.kind === "workload" &&
              candidate.origin.messageTag === ctx.params.tag &&
              candidate.action === (execAction === "entitySend" ? "send" : "state")),
          );
          if (!cap) throw new AppCapabilityHttpError(404, "Workload capability is unavailable.");
          const workloadLens = mcpInvocations.has(ctx.request)
            ? "mcp"
            : graphqlInvocations.has(ctx.request)
              ? "graphql"
              : soapInvocations.has(ctx.request)
                ? "soap"
                : jsonRpcInvocations.has(ctx.request)
                  ? "jsonrpc"
                  : odataInvocations.has(ctx.request)
                    ? "odata"
                    : connectInvocations.has(ctx.request)
                      ? "connect"
                      : lens;
          authorizeAppCapability(cap, ctx.principal, workloadLens);
          return yield* integration(() =>
            executeWorkloadCapability({
              store: options.workloadsStore!,
              database: options.database,
              tenant: options.database ? options.database.forTenant(tenantId) : undefined,
              tenantId,
              workload,
              action: execAction,
              entityId: ctx.params.entityId,
              messageTag: ctx.params.tag,
              request: ctx.request,
              body: ctx.body,
              principal: ctx.principal,
            }),
          );
        }),
      );

  return {
    id: "app.capabilities",
    basePath: "/app",
    context: controller,
    origin: { type: "subsystem", subsystem: "app" },
    api: {
      v1: [
        {
          id: "app.capabilities.manifest",
          method: "GET",
          path: "/capabilities",
          spec: {
            operationId: "getAppCapabilities",
            summary: "Read this App's live capability & resource manifest",
            description: "Returns active collection schemas, Data-Lens operations, and workload capabilities for the caller's Tenant.",
            tags: ["app"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "App capability manifest" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const filteredGraph = graphVisibleTo(graph, ctx.principal);
                const manifest = lensRegistry.project("sdk", filteredGraph);
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/json",
                    "cache-control": "no-store",
                    etag: `"${filteredGraph.revision}"`,
                  },
                  body: manifest,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.openapi",
          method: "GET",
          path: "/openapi.json",
          spec: {
            operationId: "getAppOpenApi",
            summary: "Read this App's domain OpenAPI 3.1 specification",
            description: "Projects this App's collections, Data Lenses, and workloads into an OpenAPI 3.1 document without Platform control-plane routes.",
            tags: ["app"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "App OpenAPI 3.1 document" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const doc = lensRegistry.project("openapi", visibleGraph, {
                  serverUrl: "/",
                });
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/json",
                    "cache-control": "no-store",
                    etag: `"${visibleGraph.revision}"`,
                  },
                  body: doc,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.types",
          method: "GET",
          path: "/types.d.ts",
          spec: {
            operationId: "getAppTypes",
            summary: "Generate standalone TypeScript (.d.ts) definitions for this App",
            description: "Emits TypeScript declarations for active collections, Data-Lens methods, and workloads.",
            tags: ["app"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
              format: { type: "string", enum: ["dts", "json"], description: "Return raw `.d.ts` source (`dts`) or `{ filename, revision, source }` JSON (`json`)." },
            },
            responses: { 200: { description: "Generated TypeScript definitions" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                if (!ctx.principal || ctx.principal.type === "anonymous") {
                  throw new AppCapabilityHttpError(401, "Authentication is required to generate App types.");
                }
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const generated = typescriptInterfaceLens.project(graphVisibleTo(graph, ctx.principal));
                if (ctx.query.get("format") === "json") {
                  return {
                    status: 200,
                    headers: { "content-type": "application/json", "cache-control": "no-store", etag: `"${generated.revision}"` },
                    body: generated,
                  };
                }
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/typescript; charset=utf-8",
                    "cache-control": "no-store",
                    etag: `"${generated.revision}"`,
                  },
                  body: generated.source,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.graphql.schema",
          method: "GET",
          path: "/graphql/schema.graphql",
          spec: {
            operationId: "getAppGraphQLSchema",
            summary: "Read this App's projected GraphQL SDL schema",
            description: "Projects active collections, ReferenceField relation edges, Data-Lens queries, and workloads into GraphQL SDL.",
            tags: ["app", "graphql"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
              format: { type: "string", enum: ["sdl", "json"], description: "Return raw SDL text (`sdl`) or `{ revision, sdl }` JSON (`json`)." },
            },
            responses: { 200: { description: "GraphQL SDL schema" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const projection = graphqlInterfaceLens.project(visibleGraph);
                if (ctx.query.get("format") === "json") {
                  return {
                    status: 200,
                    headers: {
                      "content-type": "application/json",
                      "cache-control": "no-store",
                      etag: `"${projection.revision}"`,
                    },
                    body: { revision: projection.revision, sdl: projection.sdl },
                  };
                }
                return {
                  status: 200,
                  headers: {
                    "content-type": "text/plain; charset=utf-8",
                    "cache-control": "no-store",
                    etag: `"${projection.revision}"`,
                  },
                  body: projection.sdl,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.graphql.execute",
          method: "POST",
          path: "/graphql",
          spec: {
            operationId: "executeAppGraphQL",
            summary: "Execute a GraphQL query or mutation against this App's Capability Graph",
            description: "Supports queries, mutations, variables, fragments, aliases, directives, introspection (`__schema`/`__type`), and batched `ReferenceField` relation loading under the caller's Tenant and permissions.",
            tags: ["app", "graphql"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["query"],
                properties: {
                  query: { type: "string" },
                  variables: { type: "object", additionalProperties: true },
                  operationName: { type: "string" },
                },
              },
            },
            responses: { 200: { description: "GraphQL execution result `{ data, errors? }`" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const origin = ctx.request.headers.get("origin");
                if (
                  origin !== null &&
                  origin !== new URL(ctx.request.url).origin &&
                  !options.allowedMcpOrigins?.includes(origin)
                ) {
                  return { status: 403, body: { errors: [{ message: "Cross-origin GraphQL request refused." }] } };
                }
                const rawBody = ctx.body;
                if (!isRecord(rawBody) || typeof rawBody.query !== "string" || !rawBody.query.trim()) {
                  return {
                    status: 400,
                    body: { errors: [{ message: "GraphQL request body must include a non-empty `query` string." }] },
                  };
                }
                const gqlQuery = rawBody.query;
                const gqlVariables = isRecord(rawBody.variables) ? rawBody.variables : undefined;
                const gqlOperationName = typeof rawBody.operationName === "string" ? rawBody.operationName : undefined;
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const projection = graphqlInterfaceLens.project(visibleGraph);
                const baseOrigin = new URL(ctx.request.url).origin;
                const tenant = options.database ? options.database.forTenant(tenantId) : undefined;
                const makeRelationLoader = () =>
                  tenant
                    ? (targetCollection: string, ids: readonly string[], targetSelect?: readonly string[]) =>
                        present(
                          Effect.gen(function* () {
                            const out = new Map<string, Record<string, unknown>>();
                            if (isReservedCollectionName(targetCollection) || ids.length === 0) return out;
                            const readCap = visibleGraph.capabilities.find(
                              (c) =>
                                c.origin.kind === "collection" &&
                                c.origin.collection === targetCollection &&
                                c.action === "get" &&
                                isCapabilityVisibleInLens(c, "graphql") &&
                                canUseCapability(c, ctx.principal),
                            );
                            if (!readCap) return out;
                            const loaded = yield* integration(() =>
                              tenant.documents.findByIds({
                                collection: targetCollection,
                                ids,
                                ...(targetSelect && targetSelect.length > 0 ? { select: targetSelect } : {}),
                              }),
                            );
                            for (const doc of loaded) {
                              out.set(doc.id, doc as unknown as Record<string, unknown>);
                            }
                            return out;
                          }),
                        )
                    : undefined;

                // Support GraphQL-over-SSE when client sends `Accept: text/event-stream` with a `subscription` operation.
                const acceptHeader = ctx.request.headers.get("accept") ?? "";
                if (acceptHeader.includes("text/event-stream") && /^\s*subscription\b/i.test(gqlQuery)) {
                  if (!tenant) {
                    return { status: 503, body: { errors: [{ message: "Project database is unavailable." }] } };
                  }
                  if (activeGraphqlSubscriptions >= maxGraphqlSubscriptions) {
                    return { status: 503, body: { errors: [{ message: "GraphQL subscription capacity reached." }] } };
                  }
                  const prepared = prepareGraphQLSubscription({
                    projection,
                    query: gqlQuery,
                    variables: gqlVariables,
                    operationName: gqlOperationName,
                    resolveRelatedDocuments: makeRelationLoader(),
                  });
                  if (!prepared.ok) {
                    return { status: 400, body: { errors: prepared.errors } };
                  }
                  const sub = prepared.subscription;
                  authorizeAppCapability(sub.fieldInfo.readCapability, ctx.principal, "graphql");
                  const headerAfter = ctx.request.headers.get("last-event-id") ?? undefined;
                  const startAfter = (sub.after ?? ctx.query.get("after") ?? headerAfter) as EventCursor | undefined;
                  const replay = ctx.query.get("replay") === "true";
                  const maxEventsRaw = Number(ctx.query.get("maxEvents"));
                  const maxEvents = Number.isInteger(maxEventsRaw) && maxEventsRaw > 0 ? Math.min(500, maxEventsRaw) : undefined;
                  const pollRaw = Number(ctx.query.get("pollMs"));
                  const pollMs = Number.isInteger(pollRaw) && pollRaw >= 25 ? Math.min(5000, pollRaw) : 200;
                  const windowRaw = Number(ctx.query.get("windowMs"));
                  const windowMs = Number.isInteger(windowRaw) && windowRaw >= 200 ? Math.min(60_000, windowRaw) : 25_000;
                  const encoder = new TextEncoder();

                  let cursor = startAfter;
                  if (!cursor && !replay) {
                    const head = yield* integration(() => tenant.events.read({ collection: sub.collection, limit: 1000 }));
                    cursor = head.cursor;
                  }

                  const stream = Stream.unwrap(
                    Effect.gen(function* () {
                      yield* Effect.acquireRelease(
                        Effect.sync(() => { activeGraphqlSubscriptions += 1; }),
                        () => Effect.sync(() => { activeGraphqlSubscriptions = Math.max(0, activeGraphqlSubscriptions - 1); }),
                      );
                      let emitted = 0;
                      let firstTick = true;
                      const pollChunk = Effect.gen(function* () {
                        if (!firstTick) {
                          yield* Effect.sleep(`${pollMs} millis`);
                        }
                        firstTick = false;
                        if (maxEvents !== undefined && emitted >= maxEvents) {
                          return undefined as Uint8Array | undefined;
                        }
                        const page = yield* integration(
                          () =>
                            tenant.events.read({
                              collection: sub.collection,
                              ...(sub.documentId ? { documentId: sub.documentId } : {}),
                              ...(cursor ? { after: cursor } : {}),
                              limit: maxEvents !== undefined ? Math.max(1, maxEvents - emitted) : 50,
                            }),
                          { interruptible: true },
                        );
                        if (page.cursor) cursor = page.cursor;
                        if (page.events.length === 0) {
                          return encoder.encode(": keep-alive\n\n");
                        }
                        let sseText = "";
                        for (const evt of page.events) {
                          if (maxEvents !== undefined && emitted >= maxEvents) break;
                          let resolvedDoc: Record<string, unknown> | null = null;
                          if (sub.needsDocument && evt.documentId && evt.type !== "document.deleted") {
                            const found = yield* integration(
                              () =>
                                tenant.documents.findById({
                                  collection: sub.collection,
                                  id: evt.documentId!,
                                  ...(sub.selectFields ? { select: sub.selectFields } : {}),
                                }),
                              { interruptible: true },
                            );
                            if (found) resolvedDoc = found as unknown as Record<string, unknown>;
                          }
                          const payload = yield* integration(() => sub.projectEvent(evt, resolvedDoc), {
                            interruptible: true,
                          });
                          sseText += `id: ${evt.cursor}\nevent: next\ndata: ${JSON.stringify(payload)}\n\n`;
                          emitted += 1;
                        }
                        return encoder.encode(sseText);
                      });

                      return Stream.fromEffectRepeat(pollChunk).pipe(
                        Stream.takeWhile((chunk): chunk is Uint8Array => chunk !== undefined),
                        Stream.interruptWhen(Effect.sleep(`${windowMs} millis`)),
                        Stream.catch(() => Stream.empty),
                      );
                    }),
                  );

                  const body = Stream.make(encoder.encode(": subscribed\n\n")).pipe(
                    Stream.concat(stream),
                    Stream.concat(Stream.make(encoder.encode("event: complete\ndata: \n\n"))),
                  );
                  return {
                    status: 200,
                    headers: {
                      "content-type": "text/event-stream; charset=utf-8",
                      "cache-control": "no-store",
                      "x-accel-buffering": "no",
                    } as Record<string, string>,
                    body: Stream.toReadableStream(body),
                  } satisfies ZelavisRouteResponse;
                }

                const result = yield* integration(() =>
                  executeGraphQL({
                    projection,
                    query: gqlQuery,
                    variables: gqlVariables,
                    operationName: gqlOperationName,
                    invokeCapability: (cap, args, pushedProjection) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "graphql",
                          tenantId,
                          args,
                          ...(pushedProjection ? { projection: pushedProjection } : {}),
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                    resolveRelatedDocuments: makeRelationLoader(),
                  }),
                );

                return {
                  status: 200,
                  headers: {
                    "content-type": "application/json",
                    "cache-control": "no-store",
                  } as Record<string, string>,
                  body: result,
                } satisfies ZelavisRouteResponse;
              }),
            ),
        },
        {
          id: "app.capabilities.graphql.subscriptions",
          method: "GET",
          path: "/graphql/subscriptions",
          spec: {
            operationId: "subscribeAppGraphQL",
            summary: "Stream GraphQL real-time collection subscriptions over SSE from the zelavis/db event log",
            description: "Accepts a GraphQL `subscription` query string via `?query=...`, enforces depth/complexity and collection permissions, and streams `event: next` frames over `text/event-stream`.",
            tags: ["app", "graphql"],
            mcp: { exclude: true },
            queryParams: {
              query: { type: "string", required: true, description: "GraphQL subscription operation document." },
              variables: { type: "string", description: "Optional JSON-encoded GraphQL variables." },
              operationName: { type: "string", description: "Optional operation name." },
              after: { type: "string", description: "Optional event cursor to resume from." },
              replay: { type: "string", enum: ["true", "false"], description: "When `true` and `after` is omitted, replay from the start of the log." },
              maxEvents: { type: "integer", description: "Optional bounded maximum number of events to stream before completing." },
              pollMs: { type: "integer", description: "Optional event-log poll interval in milliseconds (25..5000)." },
              windowMs: { type: "integer", description: "Optional stream window duration in milliseconds (200..60000)." },
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "GraphQL-over-SSE stream (`text/event-stream`)" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const gqlQuery = ctx.query.get("query")?.trim() ?? "";
                if (!gqlQuery) {
                  return { status: 400, body: { errors: [{ message: "Query parameter `query` is required." }] } };
                }
                let gqlVariables: Record<string, unknown> | undefined;
                const rawVars = ctx.query.get("variables");
                if (rawVars && rawVars.trim()) {
                  const parsedVars = yield* Effect.result(evaluate((): unknown => JSON.parse(rawVars)));
                  if (parsedVars._tag === "Failure" || !isRecord(parsedVars.success)) {
                    return { status: 400, body: { errors: [{ message: "`variables` must be a valid JSON object." }] } };
                  }
                  gqlVariables = parsedVars.success;
                }
                const gqlOperationName = ctx.query.get("operationName") ?? undefined;
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const tenant = options.database ? options.database.forTenant(tenantId) : undefined;
                if (!tenant) {
                  return { status: 503, body: { errors: [{ message: "Project database is unavailable." }] } };
                }
                if (activeGraphqlSubscriptions >= maxGraphqlSubscriptions) {
                  return { status: 503, body: { errors: [{ message: "GraphQL subscription capacity reached." }] } };
                }
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const projection = graphqlInterfaceLens.project(visibleGraph);
                const prepared = prepareGraphQLSubscription({
                  projection,
                  query: gqlQuery,
                  variables: gqlVariables,
                  operationName: gqlOperationName,
                  resolveRelatedDocuments: (targetCollection, ids, targetSelect) =>
                    present(
                      Effect.gen(function* () {
                        const out = new Map<string, Record<string, unknown>>();
                        if (isReservedCollectionName(targetCollection) || ids.length === 0) return out;
                        const readCap = visibleGraph.capabilities.find(
                          (c) =>
                            c.origin.kind === "collection" &&
                            c.origin.collection === targetCollection &&
                            c.action === "get" &&
                            isCapabilityVisibleInLens(c, "graphql") &&
                            canUseCapability(c, ctx.principal),
                        );
                        if (!readCap) return out;
                        const loaded = yield* integration(() =>
                          tenant.documents.findByIds({
                            collection: targetCollection,
                            ids,
                            ...(targetSelect && targetSelect.length > 0 ? { select: targetSelect } : {}),
                          }),
                        );
                        for (const doc of loaded) {
                          out.set(doc.id, doc as unknown as Record<string, unknown>);
                        }
                        return out;
                      }),
                    ),
                });
                if (!prepared.ok) {
                  return { status: 400, body: { errors: prepared.errors } };
                }
                const sub = prepared.subscription;
                authorizeAppCapability(sub.fieldInfo.readCapability, ctx.principal, "graphql");
                const headerAfter = ctx.request.headers.get("last-event-id") ?? undefined;
                const startAfter = (sub.after ?? ctx.query.get("after") ?? headerAfter) as EventCursor | undefined;
                const replay = ctx.query.get("replay") === "true";
                const maxEventsRaw = Number(ctx.query.get("maxEvents"));
                const maxEvents = Number.isInteger(maxEventsRaw) && maxEventsRaw > 0 ? Math.min(500, maxEventsRaw) : undefined;
                const pollRaw = Number(ctx.query.get("pollMs"));
                const pollMs = Number.isInteger(pollRaw) && pollRaw >= 25 ? Math.min(5000, pollRaw) : 200;
                const windowRaw = Number(ctx.query.get("windowMs"));
                const windowMs = Number.isInteger(windowRaw) && windowRaw >= 200 ? Math.min(60_000, windowRaw) : 25_000;
                const encoder = new TextEncoder();

                let cursor = startAfter;
                if (!cursor && !replay) {
                  const head = yield* integration(() => tenant.events.read({ collection: sub.collection, limit: 1000 }));
                  cursor = head.cursor;
                }

                const stream = Stream.unwrap(
                  Effect.gen(function* () {
                    yield* Effect.acquireRelease(
                      Effect.sync(() => { activeGraphqlSubscriptions += 1; }),
                      () => Effect.sync(() => { activeGraphqlSubscriptions = Math.max(0, activeGraphqlSubscriptions - 1); }),
                    );
                    let emitted = 0;
                    let firstTick = true;
                    const pollChunk = Effect.gen(function* () {
                      if (!firstTick) {
                        yield* Effect.sleep(`${pollMs} millis`);
                      }
                      firstTick = false;
                      if (maxEvents !== undefined && emitted >= maxEvents) {
                        return undefined as Uint8Array | undefined;
                      }
                      const page = yield* integration(
                        () =>
                          tenant.events.read({
                            collection: sub.collection,
                            ...(sub.documentId ? { documentId: sub.documentId } : {}),
                            ...(cursor ? { after: cursor } : {}),
                            limit: maxEvents !== undefined ? Math.max(1, maxEvents - emitted) : 50,
                          }),
                        { interruptible: true },
                      );
                      if (page.cursor) cursor = page.cursor;
                      if (page.events.length === 0) {
                        return encoder.encode(": keep-alive\n\n");
                      }
                      let sseText = "";
                      for (const evt of page.events) {
                        if (maxEvents !== undefined && emitted >= maxEvents) break;
                        let resolvedDoc: Record<string, unknown> | null = null;
                        if (sub.needsDocument && evt.documentId && evt.type !== "document.deleted") {
                          const found = yield* integration(
                            () =>
                              tenant.documents.findById({
                                collection: sub.collection,
                                id: evt.documentId!,
                                ...(sub.selectFields ? { select: sub.selectFields } : {}),
                              }),
                            { interruptible: true },
                          );
                          if (found) resolvedDoc = found as unknown as Record<string, unknown>;
                        }
                        const payload = yield* integration(() => sub.projectEvent(evt, resolvedDoc), {
                          interruptible: true,
                        });
                        sseText += `id: ${evt.cursor}\nevent: next\ndata: ${JSON.stringify(payload)}\n\n`;
                        emitted += 1;
                      }
                      return encoder.encode(sseText);
                    });

                    return Stream.fromEffectRepeat(pollChunk).pipe(
                      Stream.takeWhile((chunk): chunk is Uint8Array => chunk !== undefined),
                      Stream.interruptWhen(Effect.sleep(`${windowMs} millis`)),
                      Stream.catch(() => Stream.empty),
                    );
                  }),
                );

                const body = Stream.make(encoder.encode(": subscribed\n\n")).pipe(
                  Stream.concat(stream),
                  Stream.concat(Stream.make(encoder.encode("event: complete\ndata: \n\n"))),
                );
                return {
                  status: 200,
                  headers: {
                    "content-type": "text/event-stream; charset=utf-8",
                    "cache-control": "no-store",
                    "x-accel-buffering": "no",
                  },
                  body: Stream.toReadableStream(body),
                };
              }),
            ),
        },
        {
          id: "app.capabilities.jsonrpc.openrpc",
          method: "GET",
          path: "/jsonrpc/openrpc.json",
          spec: {
            operationId: "getAppOpenRpc",
            summary: "Read this App's projected OpenRPC 1.3.2 specification",
            description: "Projects caller-visible collections, Data Lenses, and workloads into an OpenRPC 1.3.2 discovery document.",
            tags: ["app", "jsonrpc"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "OpenRPC 1.3.2 document" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const projection = jsonRpcInterfaceLens.project(visibleGraph, {
                  serverUrl: `${reqUrl.origin}${reqUrl.pathname.replace(/\/openrpc\.json$/, "")}`,
                });
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/json",
                    "cache-control": "no-store",
                    etag: `"${projection.revision}"`,
                  },
                  body: projection.openRpc,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.jsonrpc.execute",
          rawRequestBody: true,
          method: "POST",
          path: "/jsonrpc",
          spec: {
            operationId: "executeAppJsonRpc",
            summary: "Execute a JSON-RPC 2.0 single or batch request against this App's Capability Graph",
            description: "Supports JSON-RPC 2.0 single calls, bounded batch arrays, notifications, `rpc.discover`, and pushed-down `_projection`.",
            tags: ["app", "jsonrpc"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "JSON-RPC 2.0 response object or batch array" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const origin = ctx.request.headers.get("origin");
                if (
                  origin !== null &&
                  origin !== new URL(ctx.request.url).origin &&
                  !options.allowedMcpOrigins?.includes(origin)
                ) {
                  return {
                    status: 403,
                    body: { jsonrpc: "2.0", id: null, error: { code: -32003, message: "Cross-origin JSON-RPC request refused." } },
                  };
                }
                const rawText = yield* integration(() => ctx.request.text());
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const baseOrigin = reqUrl.origin;
                const projection = jsonRpcInterfaceLens.project(visibleGraph, {
                  serverUrl: `${baseOrigin}${reqUrl.pathname}`,
                });
                const result = yield* integration(() =>
                  executeJsonRpcRequest({
                    projection,
                    rawBody: rawText,
                    invokeCapability: (cap, args, pushedProjection) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "jsonrpc",
                          tenantId,
                          args,
                          ...(pushedProjection ? { projection: pushedProjection } : {}),
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                  }),
                );
                return {
                  status: result.status,
                  headers: {
                    ...(result.body !== undefined ? { "content-type": "application/json" } : {}),
                    "cache-control": "no-store",
                  },
                  body: result.body ?? null,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.odata.service",
          method: "GET",
          path: "/odata",
          spec: {
            operationId: "getAppODataService",
            summary: "Read this App's OData v4 Service Document",
            tags: ["app", "odata"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "OData v4 Service Document" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const projection = odataInterfaceLens.project(visibleGraph, {
                  serviceRootUrl: `${reqUrl.origin}${trimTrailing(reqUrl.pathname, "/")}`,
                });
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/json; odata.metadata=minimal",
                    "odata-version": ODATA_VERSION,
                    "cache-control": "no-store",
                    etag: `"${projection.revision}"`,
                  },
                  body: projection.serviceDocument,
                };
              }),
            ),
        },
        {
          id: "app.capabilities.odata.metadata",
          method: "GET",
          path: "/odata/$metadata",
          spec: {
            operationId: "getAppODataMetadata",
            summary: "Read this App's OData v4 CSDL XML metadata document",
            tags: ["app", "odata"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "OData v4 CSDL XML ($metadata)" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const projection = odataInterfaceLens.project(visibleGraph, {
                  serviceRootUrl: `${reqUrl.origin}${reqUrl.pathname.replace(/\/\$metadata$/, "")}`,
                });
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/xml; charset=utf-8",
                    "odata-version": ODATA_VERSION,
                    "x-zelavis-capability-revision": projection.revision,
                    "cache-control": "no-store",
                  },
                  body: projection.metadataXml,
                };
              }),
            ),
        },
        ...(["GET", "POST"] as const).map((odataMethod) => ({
          id: odataMethod === "GET" ? "app.capabilities.odata.entitySetGet" : "app.capabilities.odata.entitySetPost",
          method: odataMethod,
          path: "/odata/:entitySet",
          spec: {
            operationId: odataMethod === "GET" ? "queryAppODataEntitySet" : "createAppODataEntity",
            summary: odataMethod === "GET" ? "Query an OData v4 EntitySet" : "Create an OData v4 Entity",
            tags: ["app", "odata"],
            mcp: { exclude: true },
            responses: { 200: { description: "OData v4 JSON response" } },
          },
          handler: (ctx: ZelavisRouteContext<AppCapabilitiesController>) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const baseOrigin = reqUrl.origin;
                const rawSegment = ctx.params.entitySet ?? "";
                const parsed = parseODataEntitySegment(rawSegment);
                const rootPath = reqUrl.pathname.slice(0, reqUrl.pathname.lastIndexOf("/"));
                const projection = odataInterfaceLens.project(visibleGraph, {
                  serviceRootUrl: `${baseOrigin}${rootPath}`,
                });
                return yield* integration(() =>
                  executeODataRequest({
                    projection,
                    method: odataMethod,
                    entitySet: parsed.entitySet,
                    ...(parsed.entityId ? { entityId: parsed.entityId } : {}),
                    query: ctx.query,
                    body: ctx.body,
                    invokeCapability: (cap, args, pushedProjection) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "odata",
                          tenantId,
                          args,
                          ...(pushedProjection ? { projection: pushedProjection } : {}),
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                  }),
                );
              }),
            ),
        })),
        ...(["GET", "PATCH", "DELETE"] as const).map((odataMethod) => ({
          id: `app.capabilities.odata.entity.${odataMethod.toLowerCase()}`,
          method: odataMethod,
          path: "/odata/:entitySet/:id",
          spec: {
            operationId: `odataAppEntity${odataMethod}`,
            summary: `${odataMethod} a single OData v4 Entity by ID`,
            tags: ["app", "odata"],
            mcp: { exclude: true },
            responses: { 200: { description: "OData v4 Entity response" } },
          },
          handler: (ctx: ZelavisRouteContext<AppCapabilitiesController>) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const baseOrigin = reqUrl.origin;
                const withoutId = reqUrl.pathname.slice(0, reqUrl.pathname.lastIndexOf("/"));
                const rootPath = withoutId.slice(0, withoutId.lastIndexOf("/"));
                const projection = odataInterfaceLens.project(visibleGraph, {
                  serviceRootUrl: `${baseOrigin}${rootPath}`,
                });
                return yield* integration(() =>
                  executeODataRequest({
                    projection,
                    method: odataMethod,
                    entitySet: ctx.params.entitySet ?? "",
                    entityId: ctx.params.id ?? "",
                    query: ctx.query,
                    body: ctx.body,
                    invokeCapability: (cap, args, pushedProjection) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "odata",
                          tenantId,
                          args,
                          ...(pushedProjection ? { projection: pushedProjection } : {}),
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                  }),
                );
              }),
            ),
        })),
        {
          id: "app.capabilities.connect.proto",
          method: "GET",
          path: "/connect/schema.proto",
          spec: {
            operationId: "getAppProtoSchema",
            summary: "Read this App's projected proto3 (.proto) schema",
            description: "Projects caller-visible collections, Data Lenses, and workloads into a proto3 service and message contract.",
            tags: ["app", "connect"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
              format: { type: "string", enum: ["proto", "json"], description: "Return raw `.proto` text (`proto`) or `{ revision, packageName, serviceName, proto }` JSON (`json`)." },
            },
            responses: { 200: { description: "Proto3 schema contract" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const projection = connectInterfaceLens.project(visibleGraph);
                if (ctx.query.get("format") === "json") {
                  return {
                    status: 200,
                    headers: {
                      "content-type": "application/json",
                      "cache-control": "no-store",
                      etag: `"${projection.revision}"`,
                    } as Record<string, string>,
                    body: {
                      revision: projection.revision,
                      packageName: projection.packageName,
                      serviceName: projection.serviceName,
                      fullServiceName: projection.fullServiceName,
                      proto: projection.proto,
                    },
                  } satisfies ZelavisRouteResponse;
                }
                return {
                  status: 200,
                  headers: {
                    "content-type": "text/plain; charset=utf-8",
                    "x-zelavis-capability-revision": projection.revision,
                    "cache-control": "no-store",
                  } as Record<string, string>,
                  body: projection.proto,
                } satisfies ZelavisRouteResponse;
              }),
            ),
        },
        {
          id: "app.capabilities.connect.rpc",
          method: "POST",
          path: "/connect/:service/:method",
          spec: {
            operationId: "executeAppConnectRpc",
            summary: "Execute a gRPC / Connect Protocol v1 unary JSON RPC against this App",
            description: "Dispatches `POST /app/connect/<package>.<Service>/<Method>` with Connect status codes and optional `fieldMask` pushdown.",
            tags: ["app", "connect"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "Connect Protocol JSON response" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const origin = ctx.request.headers.get("origin");
                if (
                  origin !== null &&
                  origin !== new URL(ctx.request.url).origin &&
                  !options.allowedMcpOrigins?.includes(origin)
                ) {
                  return {
                    status: 403,
                    headers: { "content-type": "application/json", "connect-protocol-version": "1" },
                    body: { code: "permission_denied", message: "Cross-origin Connect RPC request refused." },
                  };
                }
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const projection = connectInterfaceLens.project(visibleGraph);
                const baseOrigin = new URL(ctx.request.url).origin;
                return yield* integration(() =>
                  executeConnectRequest({
                    projection,
                    serviceName: ctx.params.service ?? "",
                    methodName: ctx.params.method ?? "",
                    payload: ctx.body,
                    invokeCapability: (cap, args, pushedProjection) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "connect",
                          tenantId,
                          args,
                          ...(pushedProjection ? { projection: pushedProjection } : {}),
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                  }),
                );
              }),
            ),
        },
        ...(["/soap/wsdl", "/soap"] as const).map((wsdlPath) => ({
          id: wsdlPath === "/soap/wsdl" ? "app.capabilities.soap.wsdl" : "app.capabilities.soap.wsdlQuery",
          method: "GET" as const,
          path: wsdlPath,
          spec: {
            operationId: wsdlPath === "/soap/wsdl" ? "getAppSoapWsdl" : "getAppSoapWsdlQuery",
            summary: "Read this App's live WSDL 1.1 / XSD 1.0 contract",
            description: "Projects all caller-visible collections, Data Lenses, and workloads into a WS-I document/literal wrapped WSDL 1.1 document.",
            tags: ["app", "soap"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string" as const, description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "WSDL 1.1 XML document" } },
          },
          handler: (ctx: ZelavisRouteContext<AppCapabilitiesController>) =>
            runSafe(() =>
              Effect.gen(function* () {
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const soapEndpointUrl = `${reqUrl.origin}${reqUrl.pathname.replace(/\/wsdl$/, "")}`;
                const projection = soapInterfaceLens.project(visibleGraph, {
                  endpointUrl: soapEndpointUrl,
                });
                return {
                  status: 200,
                  headers: {
                    "content-type": "application/wsdl+xml; charset=utf-8",
                    "x-zelavis-capability-revision": projection.revision,
                    "cache-control": "no-store",
                  },
                  body: projection.wsdl,
                };
              }),
            ),
        })),
        {
          id: "app.capabilities.soap.execute",
          rawRequestBody: true,
          method: "POST",
          path: "/soap",
          spec: {
            operationId: "executeAppSoap",
            summary: "Execute a SOAP 1.1 or SOAP 1.2 XML operation against this App's Capability Graph",
            description: "Accepts SOAP 1.1 (`text/xml`) and SOAP 1.2 (`application/soap+xml`) envelopes with strict XML bounds and XXE protection under the caller's Tenant and permissions.",
            tags: ["app", "soap"],
            mcp: { exclude: true },
            queryParams: {
              tenantId: { type: "string", description: "Optional Tenant ID (requires `database.inspect` when addressing another Tenant)." },
            },
            responses: { 200: { description: "SOAP 1.1 or 1.2 XML response envelope" } },
          },
          handler: (ctx) =>
            runSafe(() =>
              Effect.gen(function* () {
                const contentType = ctx.request.headers.get("content-type");
                const isSoap12 = contentType?.toLowerCase().includes("application/soap+xml") ?? false;
                const soapVersion = isSoap12 ? "1.2" : "1.1";
                const soapContentType = isSoap12 ? "application/soap+xml; charset=utf-8" : "text/xml; charset=utf-8";
                const origin = ctx.request.headers.get("origin");
                if (
                  origin !== null &&
                  origin !== new URL(ctx.request.url).origin &&
                  !options.allowedMcpOrigins?.includes(origin)
                ) {
                  return {
                    status: 403,
                    headers: {
                      "content-type": soapContentType,
                      "cache-control": "no-store",
                    },
                    body: formatSoapFaultEnvelope(soapVersion, {
                      code: "Client",
                      message: "Cross-origin SOAP request refused.",
                      status: 403,
                    }),
                  };
                }
                const xmlBody = yield* integration(() => ctx.request.text());
                const tenantAttempt = yield* Effect.result(
                  evaluate(() => resolveAppTenantId(readRequestedTenant(ctx), ctx.principal)),
                );
                if (tenantAttempt._tag === "Failure") {
                  const mapped = mapAppError(tenantAttempt.failure);
                  const mappedStatus = mapped.status ?? 500;
                  const errMsg = isRecord(mapped.body) && typeof mapped.body.error === "string"
                    ? mapped.body.error
                    : "Tenant access denied.";
                  return {
                    status: mappedStatus,
                    headers: {
                      "content-type": soapContentType,
                      "cache-control": "no-store",
                    },
                    body: formatSoapFaultEnvelope(soapVersion, {
                      code: mappedStatus >= 500 ? "Server" : "Client",
                      message: errMsg,
                      status: mappedStatus,
                    }),
                  };
                }
                const tenantId = tenantAttempt.success;
                const graph = yield* integration(() => graphForTenant(tenantId));
                const visibleGraph = graphVisibleTo(graph, ctx.principal);
                const reqUrl = new URL(ctx.request.url);
                const baseOrigin = reqUrl.origin;
                const projection = soapInterfaceLens.project(visibleGraph, {
                  endpointUrl: `${baseOrigin}${reqUrl.pathname}`,
                });
                const result = yield* integration(() =>
                  executeSoapRequest({
                    projection,
                    xmlBody,
                    soapActionHeader: ctx.request.headers.get("soapaction"),
                    contentTypeHeader: contentType,
                    invokeCapability: (cap, args) =>
                      executeLensPlan(
                        {
                          capability: cap,
                          lens: "soap",
                          tenantId,
                          args,
                        },
                        {
                          principal: ctx.principal,
                          platform: ctx.platform,
                          request: ctx.request,
                          baseOrigin,
                        },
                      ),
                  }),
                );
                return {
                  status: result.status,
                  headers: {
                    "content-type": result.contentType,
                    "cache-control": "no-store",
                  },
                  body: result.xml,
                };
              }),
            ),
        },
        ...(["POST", "GET", "DELETE"] as const).map((mcpMethod) => ({
          id: `app.capabilities.mcp.${mcpMethod.toLowerCase()}`,
          rawRequestBody: true,
          method: mcpMethod,
          path: "/mcp",
          spec: {
            operationId: mcpMethod === "POST" ? "invokeAppMcpRpc" : `appMcpMethod${mcpMethod}`,
            summary: "App-scoped Model Context Protocol (MCP) Streamable HTTP endpoint",
            description: "Serves this App's Tenant-isolated collection, Data-Lens, and workload MCP tools.",
            tags: ["app", "mcp"],
            mcp: { exclude: true },
            responses: (mcpMethod === "POST"
              ? { 200: { description: "JSON-RPC 2.0 or SSE response" } }
              : { 405: { description: "Method not allowed; use POST" } }) as Record<number, { description: string }>,
          },
          handler: (ctx: ZelavisRouteContext<AppCapabilitiesController>) =>
            runSafe(() =>
              Effect.gen(function* () {
                if (mcpMethod !== "POST") {
                  return { status: 405, headers: { allow: "POST" }, body: null };
                }
                const origin = ctx.request.headers.get("origin");
                if (origin !== null && origin !== new URL(ctx.request.url).origin &&
                    !options.allowedMcpOrigins?.includes(origin)) return { status: 403 };
                const tenantId = resolveAppTenantId(readRequestedTenant(ctx), ctx.principal);
                const readGraph = () => graphForTenant(tenantId).then((graph) => graphVisibleTo(graph, ctx.principal));
                const subscription = yield* subscribeTools(ctx.request, () => readGraph().then((graph) => mcpInterfaceLens.project(graph)));
                if (subscription) return subscription;
                const visibleGraph = yield* integration(readGraph);
                return yield* Effect.acquireUseRelease(
                  acquireMcpCatalogue(tenantId, visibleGraph),
                  ({ handler }) => integration(() => handler.handle(ctx.request, {
                    principal: ctx.principal,
                    platform: ctx.platform,
                  })).pipe(
                    Effect.flatMap((response) => integration(() => response.arrayBuffer()).pipe(
                      Effect.map((body) => {
                        const headers = new Headers(response.headers);
                        headers.set("cache-control", "no-store");
                        return {
                          status: response.status,
                          headers,
                          body: body.byteLength > 0 ? new Uint8Array(body) : null,
                        };
                      }),
                    )),
                  ),
                  (entry) => Effect.sync(() => { entry.requests -= 1; }),
                );
              }),
            ),
        })),
        // Collection CRUD & Data-Lens execution routes (specific action suffixes before `/:id`)
        ...collectionActions.map((entry) => ({
          id: `app.collections.${entry.action}`,
          method: entry.method,
          path: `/collections/:collection${entry.suffix}`,
          spec: {
            operationId: `appCollection${entry.action[0]!.toUpperCase()}${entry.action.slice(1)}`,
            summary: `Execute ${entry.action} on an App collection`,
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 200: { description: "Collection capability result" } },
          },
          handler: handleCollectionRoute(entry.action, entry.lens),
        })),
        {
          id: "app.collections.list",
          method: "GET",
          path: "/collections/:collection",
          spec: {
            operationId: "appCollectionList",
            summary: "List documents in an App collection",
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 200: { description: "Documents list" } },
          },
          handler: handleCollectionRoute("list", "rest"),
        },
        {
          id: "app.collections.create",
          method: "POST",
          path: "/collections/:collection",
          spec: {
            operationId: "appCollectionCreate",
            summary: "Insert a validated document into an App collection",
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 201: { description: "Created document" } },
          },
          handler: handleCollectionRoute("create", "rest"),
        },
        {
          id: "app.collections.get",
          method: "GET",
          path: "/collections/:collection/:id",
          spec: {
            operationId: "appCollectionGet",
            summary: "Read a single document from an App collection",
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 200: { description: "Document" } },
          },
          handler: handleCollectionRoute("get", "rest"),
        },
        {
          id: "app.collections.update",
          method: "PATCH",
          path: "/collections/:collection/:id",
          spec: {
            operationId: "appCollectionUpdate",
            summary: "Update a document in an App collection",
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 200: { description: "Updated document" } },
          },
          handler: handleCollectionRoute("update", "rest"),
        },
        {
          id: "app.collections.delete",
          method: "DELETE",
          path: "/collections/:collection/:id",
          spec: {
            operationId: "appCollectionDelete",
            summary: "Delete a document from an App collection",
            tags: ["app", "collections"],
            mcp: { exclude: true },
            responses: { 200: { description: "Deletion receipt" } },
          },
          handler: handleCollectionRoute("delete", "rest"),
        },
        // Workload & Durable Entity execution routes
        {
          id: "app.workloads.functions.invoke",
          method: "POST",
          path: "/workloads/functions/:name",
          spec: {
            operationId: "appInvokeFunctionWorkload",
            summary: "Invoke an App function workload by name",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Function output" } },
          },
          handler: handleWorkloadRoute("function", "invokeFunction", "rpc"),
        },
        {
          id: "app.workloads.jobs.enqueue",
          method: "POST",
          path: "/workloads/jobs/:name",
          spec: {
            operationId: "appEnqueueJobWorkload",
            summary: "Enqueue a durable App job workload by name",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Enqueue receipt" } },
          },
          handler: handleWorkloadRoute("job", "enqueueJob", "rpc"),
        },
        {
          id: "app.workloads.entities.send",
          method: "POST",
          path: "/workloads/entities/:name/:entityId/send",
          spec: {
            operationId: "appSendEntityWorkloadMessage",
            summary: "Send a durable message to an App entity instance",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Delivery receipt" } },
          },
          handler: handleWorkloadRoute("entity", "entitySend", "rpc"),
        },
        {
          id: "app.workloads.entities.sendTagged",
          method: "POST",
          path: "/workloads/entities/:name/:entityId/send/:tag",
          spec: {
            operationId: "appSendTaggedEntityWorkloadMessage",
            summary: "Send a durable message to an App entity instance",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Delivery receipt" } },
          },
          handler: handleWorkloadRoute("entity", "entitySend", "rpc"),
        },
        {
          id: "app.workloads.entities.state",
          method: "GET",
          path: "/workloads/entities/:name/:entityId/state",
          spec: {
            operationId: "appReadEntityWorkloadState",
            summary: "Read committed state of an App entity instance",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Entity state" } },
          },
          handler: handleWorkloadRoute("entity", "entityState", "rest"),
        },
        {
          id: "app.workloads.schedules.trigger",
          method: "POST",
          path: "/workloads/schedules/:name/trigger",
          spec: {
            operationId: "appTriggerScheduleWorkload",
            summary: "Trigger an App schedule workload immediately",
            tags: ["app", "workloads"],
            mcp: { exclude: true },
            responses: { 200: { description: "Run receipt" } },
          },
          handler: handleWorkloadRoute("schedule", "triggerSchedule", "rpc"),
        },
        // Realtime Rooms & Multiplexed Live Collection Subscriptions (WebSockets)
        {
          id: "app.realtime.ws",
          method: "GET",
          path: "/realtime/ws",
          spec: {
            operationId: "appRealtimeSubscriptionsWebSocket",
            summary: "Multiplexed WebSocket stream for live RLS-filtered collection subscriptions",
            tags: ["app", "realtime"],
            mcp: { exclude: true },
            responses: { 101: { description: "WebSocket upgraded" }, 426: { description: "WebSocket upgrade required" } },
          },
          handler: handleRealtimeSubscriptionsWs,
        },
        {
          id: "app.workloads.rooms.list",
          method: "GET",
          path: "/workloads/rooms/:name",
          spec: {
            operationId: "appListRealtimeRooms",
            summary: "List active instances of a realtime room workload",
            tags: ["app", "workloads", "realtime"],
            mcp: { exclude: true },
            responses: { 200: { description: "Active rooms" } },
          },
          handler: handleRoomRoute("list"),
        },
        {
          id: "app.workloads.rooms.state",
          method: "GET",
          path: "/workloads/rooms/:name/:roomId/state",
          spec: {
            operationId: "appReadRealtimeRoomState",
            summary: "Read live in-memory state of a realtime room instance",
            tags: ["app", "workloads", "realtime"],
            mcp: { exclude: true },
            responses: { 200: { description: "Room state snapshot" } },
          },
          handler: handleRoomRoute("state"),
        },
        {
          id: "app.workloads.rooms.ws",
          method: "GET",
          path: "/workloads/rooms/:name/:roomId/ws",
          spec: {
            operationId: "appConnectRealtimeRoomWebSocket",
            summary: "Join a realtime room instance over a binary/JSON WebSocket",
            tags: ["app", "workloads", "realtime"],
            mcp: { exclude: true },
            responses: { 101: { description: "WebSocket upgraded" }, 426: { description: "WebSocket upgrade required" } },
          },
          handler: handleRoomRoute("connect"),
        },
      ],
    },
  };
}
