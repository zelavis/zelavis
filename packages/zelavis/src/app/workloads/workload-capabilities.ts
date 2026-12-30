import { trimTrailing } from "../../core/trim.js";
import * as Effect from "effect/Effect";
import { messagePayloadValidator, readWorkloadSourceContract } from "./contracts.js";
import {
  combineCapabilityInputSchema,
  type ZelavisCapabilityDescriptor,
  type ZelavisCapabilityProducer,
  type ZelavisCapabilityProducerOutput,
  type ZelavisInterfaceExposurePolicy,
  type ZelavisResourceDescriptor,
} from "../../core/capabilities/index.js";
import type { ZelavisAccessRequirement, ZelavisPrincipal } from "../../core/runtime/contracts.js";
import {
  extractModuleJsDocs,
} from "../../core/runtime/docstring.js";
import { evaluate, integration, present } from "../../core/runtime/effect-boundary.js";
import {
  applyDocstringToInputJsonSchema,
} from "../../core/runtime/schema-spec.js";
import type { TenantRuntimeApi } from "../../db/runtime-api.js";
import {
  enqueueJobWorkload,
  invokeFunctionWorkload,
  triggerWorkloadSchedule,
  type WorkloadDefinition,
  type WorkloadsDatabase,
  type WorkloadsStore,
} from "./workloads-service.js";

/** Read declaration metadata without evaluating saved workload code. */
function describeWorkload(workload: WorkloadDefinition) {
  const exported = readWorkloadSourceContract(workload.code);
  const docs = extractModuleJsDocs(workload.code);
  const doc = docs.get("default") ?? docs.get("handler") ?? docs.get("handle");
  return {
    summary: workload.description ?? exported.description ?? doc?.summary,
    description: workload.description ?? exported.description ?? doc?.description ?? doc?.summary,
    inputSchema: applyDocstringToInputJsonSchema(workload.inputSchema ?? exported.inputSchema, doc),
    outputSchema: workload.outputSchema ?? exported.outputSchema,
    messages: workload.messages ?? exported.messages,
    interfaces: workload.interfaces,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveWorkloadAccess(
  workloadType: WorkloadDefinition["type"],
  mode: "read" | "invoke" | "manage",
  exposure?: ZelavisInterfaceExposurePolicy,
): ZelavisAccessRequirement | readonly ZelavisAccessRequirement[] | undefined {
  if ((workloadType === "function" || workloadType === "room") && mode === "invoke" && exposure?.publicInvoke === true) {
    return undefined;
  }
  if (mode === "read" && exposure?.publicRead === true) {
    return undefined;
  }
  if (mode === "invoke" && exposure?.authenticatedInvoke === true) {
    return [
      { permissions: ["database.write"] },
      { permissions: ["workloads.manage"] },
      { authenticated: true },
    ];
  }
  if (mode === "read" && exposure?.authenticatedRead === true) {
    return [
      { permissions: ["database.read"] },
      { permissions: ["workloads.view"] },
      { permissions: ["workloads.manage"] },
      { authenticated: true },
    ];
  }
  if (exposure?.permissions && exposure.permissions.length > 0) {
    return { permissions: [...exposure.permissions] };
  }
  if (mode === "manage" || workloadType === "schedule") {
    return { permissions: ["workloads.manage"] };
  }
  if (mode === "read") {
    return [{ permissions: ["database.read"] }, { permissions: ["workloads.view"] }, { permissions: ["workloads.manage"] }];
  }
  // App clients holding `database.write` or operators holding `workloads.manage` may invoke functions/jobs/entities.
  return [
    { permissions: ["database.write"] },
    { permissions: ["workloads.manage"] },
  ];
}

export interface CompileWorkloadCapabilitiesOptions {
  readonly appApiPrefix: string;
}

export function compileWorkloadCapabilities(
  workload: WorkloadDefinition,
  options: CompileWorkloadCapabilitiesOptions,
): Promise<{
  readonly resource?: ZelavisResourceDescriptor;
  readonly capabilities: readonly ZelavisCapabilityDescriptor[];
}> {
  return present(
    Effect.gen(function* () {
      // Provider webhooks are inbound signature-verified ingress, never callable tools.
      if (!workload.enabled || workload.type === "webhook") {
        return { capabilities: [] };
      }

      const contract = describeWorkload(workload);
      const exposure = contract.interfaces;
      const basePrefix = `${trimTrailing(options.appApiPrefix, "/")}/workloads`;

      const resource: ZelavisResourceDescriptor = {
        id: `workload:${workload.type}:${workload.name}`,
        kind: "workload",
        name: workload.name,
        plane: "project",
        title: `${workload.name} (${workload.type})`,
        description:
          contract.description ??
          contract.summary ??
          `${workload.type} workload \`${workload.name}\`.`,
        version: workload.updatedAt,
        surface: workload.type,
        ...(contract.inputSchema ? { schema: contract.inputSchema } : {}),
        ...(exposure ? { exposure } : {}),
      };

      if (exposure?.enabled === false) {
        return { resource, capabilities: [] };
      }

      if (workload.type === "function") {
        const bodySchema: Record<string, unknown> = contract.inputSchema ?? {
          type: "object",
          additionalProperties: true,
          description: `JSON payload passed to function workload \`${workload.name}\`.`,
        };
        const hasRequiredFields = Array.isArray(bodySchema.required) && bodySchema.required.length > 0;
        const access = resolveWorkloadAccess("function", "invoke", exposure);
        const cap: ZelavisCapabilityDescriptor = {
          id: `workloads.functions.${workload.name}`,
          name: `workloads.functions.${workload.name}`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "function",
            workloadName: workload.name,
          },
          resource: "functions",
          action: workload.name,
          title: contract.summary ?? `Invoke function ${workload.name}`,
          summary: contract.summary ?? `Invoke App function \`${workload.name}\``,
          description:
            contract.description ??
            contract.summary ??
            `Executes Project function workload \`${workload.name}\`${workload.route ? ` (route \`${workload.route}\`)` : ""}.`,
          tags: ["workloads", "functions"],
          http: {
            method: "POST",
            path: `${basePrefix}/functions/${encodeURIComponent(workload.name)}`,
            style: "rpc",
          },
          input: {
            pathParams: {},
            queryParams: {},
            bodySchema,
            bodyRequired: hasRequiredFields,
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: [],
              pathParams: {},
              queryParams: {},
              bodySchema,
              bodyRequired: hasRequiredFields,
            }),
          },
          ...(contract.outputSchema ? { outputSchema: contract.outputSchema } : {}),
          semantics: {
            readOnly: false,
            destructive: false,
            idempotent: false,
            openWorld: false,
          },
          ...(access ? { access } : {}),
          ...(exposure ? { exposure } : {}),
        };
        return { resource, capabilities: [cap] };
      }

      if (workload.type === "job") {
        const payloadSchema: Record<string, unknown> = contract.inputSchema ?? {
          type: "object",
          additionalProperties: true,
          description: `Payload delivered to job \`${workload.name}\`.`,
        };
        const jobBodySchema: Record<string, unknown> = {
          type: "object",
          properties: {
            input: payloadSchema,
            primaryKey: {
              type: "string",
              description: "Optional idempotency key deduplicating repeated job enqueues.",
            },
            deliverAt: {
              type: "string",
              format: "date-time",
              description: "Optional ISO-8601 timestamp delaying execution until that instant.",
            },
          },
          ...(Array.isArray(payloadSchema.required) && payloadSchema.required.length > 0
            ? { required: ["input"] }
            : {}),
          additionalProperties: false,
        };
        const access = resolveWorkloadAccess("job", "invoke", exposure);
        const cap: ZelavisCapabilityDescriptor = {
          id: `workloads.jobs.${workload.name}`,
          name: `workloads.jobs.${workload.name}`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "job",
            workloadName: workload.name,
          },
          resource: "jobs",
          action: workload.name,
          title: contract.summary ?? `Enqueue job ${workload.name}`,
          summary: contract.summary ?? `Enqueue durable background job \`${workload.name}\``,
          description:
            contract.description ??
            `Enqueues a durable run of job \`${workload.name}\` in the caller's Tenant mailbox.`,
          tags: ["workloads", "jobs"],
          http: {
            method: "POST",
            path: `${basePrefix}/jobs/${encodeURIComponent(workload.name)}`,
            style: "rpc",
          },
          input: {
            pathParams: {},
            queryParams: {},
            bodySchema: jobBodySchema,
            bodyRequired: Boolean(jobBodySchema.required),
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: [],
              pathParams: {},
              queryParams: {},
              bodySchema: jobBodySchema,
              bodyRequired: Boolean(jobBodySchema.required),
            }),
          },
          outputSchema: {
            type: "object",
            required: ["duplicate", "message"],
            properties: {
              duplicate: { type: "boolean" },
              message: { type: "object", additionalProperties: true },
            },
            additionalProperties: true,
          },
          semantics: {
            readOnly: false,
            destructive: false,
            idempotent: false,
            openWorld: false,
          },
          ...(access ? { access } : {}),
          ...(exposure ? { exposure } : {}),
        };
        return { resource, capabilities: [cap] };
      }

      if (workload.type === "entity") {
        const entityPathParams = {
          entityId: {
            type: "string" as const,
            required: true,
            description: `Identifier of the \`${workload.name}\` durable entity instance.`,
          },
        };
        const sendProperties = {
          tag: {
            type: "string",
            default: "message",
            description: "Message tag routed to the entity handler.",
          },
          payload: contract.inputSchema ?? {
            type: "object",
            additionalProperties: true,
            description: "JSON message payload.",
          },
          primaryKey: {
            type: "string",
            description: "Optional idempotency key for at-most-once message delivery.",
          },
          deliverAt: {
            type: "string",
            format: "date-time",
            description: "Optional scheduled delivery timestamp.",
          },
        };
        const sendBodySchema = { type: "object", properties: sendProperties, additionalProperties: false };
        const invokeAccess = resolveWorkloadAccess("entity", "invoke", exposure);
        const readAccess = resolveWorkloadAccess("entity", "read", exposure);

        const sendCap: ZelavisCapabilityDescriptor = {
          id: `workloads.entities.${workload.name}.send`,
          name: `workloads.entities.${workload.name}.send`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "entity",
            workloadName: workload.name,
          },
          resource: `entity:${workload.name}`,
          action: "send",
          title: `Send message to ${workload.name} entity`,
          summary: contract.summary ?? `Deliver a message to \`${workload.name}\` entity \`:entityId\``,
          description:
            contract.description ??
            `Appends a durable message to \`${workload.name}\` entity \`:entityId\` in the caller's Tenant.`,
          tags: ["workloads", "entities", `entity:${workload.name}`],
          http: {
            method: "POST",
            path: `${basePrefix}/entities/${encodeURIComponent(workload.name)}/:entityId/send`,
            style: "rpc",
          },
          input: {
            pathParams: entityPathParams,
            queryParams: {},
            bodySchema: sendBodySchema,
            bodyRequired: false,
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: ["entityId"],
              pathParams: entityPathParams,
              queryParams: {},
              bodySchema: sendBodySchema,
              bodyRequired: false,
            }),
          },
          semantics: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
          ...(invokeAccess ? { access: invokeAccess } : {}),
          ...(exposure ? { exposure } : {}),
        };

        const stateCap: ZelavisCapabilityDescriptor = {
          id: `workloads.entities.${workload.name}.state`,
          name: `workloads.entities.${workload.name}.state`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "entity",
            workloadName: workload.name,
          },
          resource: `entity:${workload.name}`,
          action: "state",
          title: `Read ${workload.name} entity state`,
          summary: `Read current state of \`${workload.name}\` entity \`:entityId\``,
          description: `Reads the committed durable state of \`${workload.name}\` entity \`:entityId\`.`,
          tags: ["workloads", "entities", `entity:${workload.name}`],
          http: {
            method: "GET",
            path: `${basePrefix}/entities/${encodeURIComponent(workload.name)}/:entityId/state`,
            style: "rest",
          },
          input: {
            pathParams: entityPathParams,
            queryParams: {},
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: ["entityId"],
              pathParams: entityPathParams,
              queryParams: {},
            }),
          },
          ...(contract.outputSchema ? { outputSchema: contract.outputSchema } : {}),
          semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
          ...(readAccess ? { access: readAccess } : {}),
          ...(exposure ? { exposure } : {}),
        };

        const messageCaps = Object.entries(contract.messages ?? {}).map(([tag, message]): ZelavisCapabilityDescriptor => {
          const { $defs, ...payloadSchema } = message.inputSchema;
          const bodySchema = {
            type: "object",
            required: ["payload"],
            additionalProperties: false,
            properties: { payload: payloadSchema, primaryKey: sendProperties.primaryKey, deliverAt: sendProperties.deliverAt },
            ...($defs ? { $defs } : {}),
          };
          const summary = `Send \`${tag}\` to \`${workload.name}\``;
          return {
            ...sendCap,
            id: `${sendCap.id}.${tag}`,
            name: `${sendCap.name}.${tag}`,
            origin: { kind: "workload", workloadId: workload.id, workloadType: "entity", workloadName: workload.name, messageTag: tag },
            summary,
            title: summary,
            description: message.description ?? summary,
            http: { ...sendCap.http, path: `${sendCap.http.path}/${encodeURIComponent(tag)}` },
            input: {
              pathParams: entityPathParams,
              queryParams: {},
              bodySchema,
              bodyRequired: true,
              combinedJsonSchema: combineCapabilityInputSchema({
                pathParamNames: ["entityId"], pathParams: entityPathParams, queryParams: {}, bodySchema, bodyRequired: true,
              }),
            },
          };
        });
        return { resource, capabilities: [sendCap, stateCap, ...messageCaps] };
      }

      if (workload.type === "room") {
        const roomPathParams = {
          roomId: {
            type: "string" as const,
            required: true,
            description: `Identifier of the \`${workload.name}\` realtime room instance.`,
          },
        };
        const readAccess = resolveWorkloadAccess("room", "read", exposure);
        const connectAccess = resolveWorkloadAccess("room", "invoke", exposure);
        const listCap: ZelavisCapabilityDescriptor = {
          id: `workloads.rooms.${workload.name}.list`,
          name: `workloads.rooms.${workload.name}.list`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "room",
            workloadName: workload.name,
          },
          resource: "rooms",
          action: "list",
          title: `List active ${workload.name} rooms`,
          summary: `List active realtime rooms for \`${workload.name}\``,
          description: contract.description ?? `Lists currently active instances of realtime room \`${workload.name}\`.`,
          tags: ["workloads", "rooms", `room:${workload.name}`],
          http: {
            method: "GET",
            path: `${basePrefix}/rooms/${encodeURIComponent(workload.name)}`,
            style: "rest",
          },
          input: {
            pathParams: {},
            queryParams: {},
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: [],
              pathParams: {},
              queryParams: {},
            }),
          },
          semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
          ...(readAccess ? { access: readAccess } : {}),
          ...(exposure ? { exposure } : {}),
        };
        const stateCap: ZelavisCapabilityDescriptor = {
          id: `workloads.rooms.${workload.name}.state`,
          name: `workloads.rooms.${workload.name}.state`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "room",
            workloadName: workload.name,
          },
          resource: "rooms",
          action: "state",
          title: `Read ${workload.name} room state`,
          summary: `Read live state of realtime room \`${workload.name}\``,
          description: `Reads the live in-memory state snapshot of room \`${workload.name}\` instance \`:roomId\`.`,
          tags: ["workloads", "rooms", `room:${workload.name}`],
          http: {
            method: "GET",
            path: `${basePrefix}/rooms/${encodeURIComponent(workload.name)}/:roomId/state`,
            style: "rest",
          },
          input: {
            pathParams: roomPathParams,
            queryParams: {},
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: ["roomId"],
              pathParams: roomPathParams,
              queryParams: {},
            }),
          },
          semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
          ...(readAccess ? { access: readAccess } : {}),
          ...(exposure ? { exposure } : {}),
        };
        const wsCap: ZelavisCapabilityDescriptor = {
          id: `workloads.rooms.${workload.name}.connect`,
          name: `workloads.rooms.${workload.name}.connect`,
          plane: "project",
          origin: {
            kind: "workload",
            workloadId: workload.id,
            workloadType: "room",
            workloadName: workload.name,
          },
          resource: "rooms",
          action: "connect",
          title: `Connect to ${workload.name} room`,
          summary: `Open a WebSocket connection to realtime room \`${workload.name}\``,
          description: `Upgrades to a live binary/JSON WebSocket connection on room \`${workload.name}\` instance \`:roomId\`.`,
          tags: ["workloads", "rooms", `room:${workload.name}`],
          http: {
            method: "GET",
            path: `${basePrefix}/rooms/${encodeURIComponent(workload.name)}/:roomId/ws`,
            style: "rest",
          },
          input: {
            pathParams: roomPathParams,
            queryParams: {},
            combinedJsonSchema: combineCapabilityInputSchema({
              pathParamNames: ["roomId"],
              pathParams: roomPathParams,
              queryParams: {},
            }),
          },
          semantics: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
          ...(connectAccess ? { access: connectAccess } : {}),
          ...(exposure ? { exposure } : {}),
        };
        return { resource, capabilities: [listCap, stateCap, wsCap] };
      }

      // workload.type === "schedule"
      const manageAccess = resolveWorkloadAccess("schedule", "manage", exposure);
      const scheduleCap: ZelavisCapabilityDescriptor = {
        id: `workloads.schedules.${workload.name}.trigger`,
        name: `workloads.schedules.${workload.name}.trigger`,
        plane: "project",
        origin: {
          kind: "workload",
          workloadId: workload.id,
          workloadType: "schedule",
          workloadName: workload.name,
        },
        resource: "schedules",
        action: workload.name,
        title: `Trigger schedule ${workload.name}`,
        summary: contract.summary ?? `Trigger scheduled workload \`${workload.name}\` immediately`,
        description:
          contract.description ??
          `Triggers an immediate run of scheduled workload \`${workload.name}\`${workload.schedule ? ` (cron \`${workload.schedule}\`)` : ""}.`,
        tags: ["workloads", "schedules"],
        http: {
          method: "POST",
          path: `${basePrefix}/schedules/${encodeURIComponent(workload.name)}/trigger`,
          style: "rpc",
        },
        input: {
          pathParams: {},
          queryParams: {},
          combinedJsonSchema: combineCapabilityInputSchema({
            pathParamNames: [],
            pathParams: {},
            queryParams: {},
          }),
        },
        semantics: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
        ...(manageAccess ? { access: manageAccess } : {}),
        ...(exposure ? { exposure } : {}),
      };
      return { resource, capabilities: [scheduleCap] };
    }),
  );
}

export interface WorkloadCapabilityProducerContext {
  readonly workloadsStore?: WorkloadsStore;
  readonly tenantId: string;
  readonly projectId?: string;
  readonly appApiPrefix: string;
}

export function createWorkloadCapabilityProducer(): ZelavisCapabilityProducer<WorkloadCapabilityProducerContext> {
  return {
    id: "zelavis.app.workloads",
    produce: (ctx): Promise<ZelavisCapabilityProducerOutput> =>
      present(
        Effect.gen(function* () {
          if (!ctx.workloadsStore) {
            return { resources: [], capabilities: [] };
          }
          const allWorkloads = yield* integration(() =>
            Promise.resolve(
              ctx.workloadsStore!.list(ctx.projectId ? { projectId: ctx.projectId } : undefined),
            ),
          );
          const compiled = yield* Effect.forEach(
            allWorkloads.filter((workload) => workload.type !== "schedule" || workload.tenant === ctx.tenantId),
            (w) =>
              integration(() =>
                compileWorkloadCapabilities(w, { appApiPrefix: ctx.appApiPrefix }),
              ),
            { concurrency: 4 },
          );
          const resources: ZelavisResourceDescriptor[] = [];
          const capabilities: ZelavisCapabilityDescriptor[] = [];
          for (const item of compiled) {
            if (item.resource) resources.push(item.resource);
            capabilities.push(...item.capabilities);
          }
          return { resources, capabilities };
        }),
      ),
  };
}

export class WorkloadCapabilityExecutionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "WorkloadCapabilityExecutionError";
    this.status = status;
  }
}

export function executeWorkloadCapability(input: {
  readonly store: WorkloadsStore;
  readonly database?: WorkloadsDatabase;
  readonly tenant?: TenantRuntimeApi;
  readonly tenantId: string;
  readonly workload: WorkloadDefinition;
  readonly action: "invokeFunction" | "enqueueJob" | "entitySend" | "entityState" | "triggerSchedule";
  readonly entityId?: string;
  readonly messageTag?: string;
  readonly request: Request;
  readonly body: unknown;
  readonly principal?: ZelavisPrincipal;
}): Promise<{ readonly status: number; readonly headers?: Record<string, string>; readonly body: unknown }> {
  return present(
    Effect.gen(function* () {
      const { store, database, tenant, tenantId, workload, action, principal } = input;
      if (!workload.enabled) {
        throw new WorkloadCapabilityExecutionError(404, `Workload "${workload.name}" is disabled.`);
      }

      if (action === "invokeFunction") {
        const reqWithJson = new Request(input.request.url, {
          method: "POST",
          headers: input.request.headers,
          body: input.body !== undefined ? JSON.stringify(input.body) : "{}",
        });
        const res = yield* integration(() => invokeFunctionWorkload(store, workload, reqWithJson, {
          principal,
          tenantId,
          tenant,
          database,
        }));
        let parsedBody: unknown = res.body;
        if (typeof res.body === "string" && res.headers?.["content-type"]?.includes("json")) {
          const decoded = yield* Effect.result(
            evaluate((): unknown => JSON.parse(res.body as string)),
          );
          if (decoded._tag === "Success") parsedBody = decoded.success;
        }
        return {
          status: res.status,
          ...(res.headers ? { headers: res.headers } : {}),
          body: parsedBody,
        };
      }

      if (action === "enqueueJob") {
        const bodyObj = isPlainObject(input.body) ? input.body : {};
        const jobPayload = "input" in bodyObj || "primaryKey" in bodyObj || "deliverAt" in bodyObj
          ? { ...bodyObj, tenantId }
          : { input: bodyObj, tenantId };
        const enqueued = yield* integration(() => enqueueJobWorkload(database, workload, jobPayload));
        return { status: 200, body: enqueued };
      }

      if (action === "entitySend") {
        if (!tenant) {
          throw new WorkloadCapabilityExecutionError(503, "Project database is unavailable for entity messaging.");
        }
        if (!input.entityId) {
          throw new WorkloadCapabilityExecutionError(400, "entityId is required.");
        }
        const bodyObj = isPlainObject(input.body) ? input.body : {};
        const tag = input.messageTag ?? (typeof bodyObj.tag === "string" && bodyObj.tag.length > 0 ? bodyObj.tag : "message");
        const messages = workload.messages ?? readWorkloadSourceContract(workload.code).messages;
        const contract = messages && Object.hasOwn(messages, tag) ? messages[tag] : undefined;
        if (input.messageTag && !contract) throw new WorkloadCapabilityExecutionError(404, "Unknown entity message tag.");
        if (contract && !isPlainObject(bodyObj.payload)) {
          throw new WorkloadCapabilityExecutionError(400, "A JSON payload object is required for this message tag.");
        }
        const payload = isPlainObject(bodyObj.payload) ? bodyObj.payload : bodyObj;
        if (contract && !messagePayloadValidator(contract)(payload)) {
          throw new WorkloadCapabilityExecutionError(400, "Message payload does not match the declared schema.");
        }
        const sent = yield* integration(() =>
          tenant.entities.send({
            type: workload.name,
            id: input.entityId!,
            tag,
            payload: payload as Record<string, never>,
            ...(typeof bodyObj.primaryKey === "string" ? { primaryKey: bodyObj.primaryKey } : {}),
            ...(typeof bodyObj.deliverAt === "string" ? { deliverAt: bodyObj.deliverAt } : {}),
          }),
        );
        return { status: 200, body: sent };
      }

      if (action === "entityState") {
        if (!tenant) {
          throw new WorkloadCapabilityExecutionError(503, "Project database is unavailable for entity state.");
        }
        if (!input.entityId) {
          throw new WorkloadCapabilityExecutionError(400, "entityId is required.");
        }
        const state = yield* integration(() =>
          tenant.entities.state({
            type: workload.name,
            id: input.entityId!,
          }),
        );
        return { status: 200, body: state ?? { state: null } };
      }

      // action === "triggerSchedule"
      if (!tenant || workload.tenant !== tenantId) {
        throw new WorkloadCapabilityExecutionError(404, "Schedule not found in this Tenant.");
      }
      const enqueued = yield* integration(() => triggerWorkloadSchedule(tenant, workload));
      return { status: 200, body: enqueued };
    }),
  );
}
