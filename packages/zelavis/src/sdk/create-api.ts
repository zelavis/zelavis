import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { evaluate, present, integrationValue, unwrapFailure } from "../core/runtime/effect-boundary.js";
import {
  requireActivePluginContext,
  getActivePluginContext,
  type PluginExecutionContext,
} from "../core/service/context.js";
import type {
  ZelavisRouteMcpMetadata,
  ZelavisRuntimeServiceMenuDefinition,
  ZelavisServerRoute,
  ZelavisRouteContext,
} from "../core/runtime/contracts.js";
import type { ZelavisInterfaceExposurePolicy } from "../core/capabilities/types.js";
import {
  extractFunctionDocstring,
  mergeDocstrings,
  parseDocstring,
  type ParsedDocstring,
} from "../core/runtime/docstring.js";
import { writeWorkloadSourceContract } from "../app/workloads/contracts.js";
import { compileOperationSpec, schemaToJsonSchema } from "../core/runtime/schema-spec.js";
import type { ZelavisServiceMenuDefinition } from "../core/service/definition.js";
import { validateOperationName } from "./plugins.js";

export type PluginApiTree = Record<string, unknown>;

export const PLUGIN_ACTION_META: unique symbol = Symbol.for("zelavis.plugin_action_meta");

export interface PluginActionMetadata<
  TInput extends Schema.Top = Schema.Top,
  TOutput extends Schema.Top = Schema.Top,
> {
  readonly summary?: string;
  readonly description?: string;
  readonly docstring?: string;
  readonly input?: TInput;
  readonly output?: TOutput;
  readonly access?: ZelavisServerRoute["access"];
  readonly mcp?: ZelavisRouteMcpMetadata;
}

export type AnnotatedPluginAction<TArgs extends readonly any[] = any[], TReturn = unknown> = ((
  ...args: TArgs
) => TReturn) & {
  readonly [PLUGIN_ACTION_META]: PluginActionMetadata;
};

/**
 * Attaches Effect `Schema` input/output contracts, descriptions, and MCP hints
 * to a `zelavis.createAPI` action method while keeping it directly callable in JS.
 */
export function definePluginAction<
  TInput extends Schema.Top = Schema.Schema<unknown>,
  TOutput extends Schema.Top = Schema.Schema<unknown>,
  TReturn = TOutput["Type"] | Promise<TOutput["Type"]>,
>(
  metadata: PluginActionMetadata<TInput, TOutput>,
  handler: (input: TInput["Type"], context?: ZelavisRouteContext) => TReturn,
): AnnotatedPluginAction<[input: TInput["Type"], context?: ZelavisRouteContext], TReturn> {
  if (typeof handler !== "function") {
    throw new TypeError("zelavis.action requires a handler function.");
  }
  const wrapped = ((input: TInput["Type"], context?: ZelavisRouteContext) =>
    handler(input, context)) as AnnotatedPluginAction<[input: TInput["Type"], context?: ZelavisRouteContext], TReturn>;
  Object.defineProperty(wrapped, PLUGIN_ACTION_META, {
    value: Object.freeze({ ...metadata }),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return wrapped;
}

export const WORKLOAD_META: unique symbol = Symbol.for("zelavis.workload_meta");

export interface WorkloadMessageMetadata {
  readonly input: Schema.Top;
  readonly description?: string;
}

export interface WorkloadMetadata<
  TInput extends Schema.Top = Schema.Top,
  TOutput extends Schema.Top = Schema.Top,
> {
  readonly summary?: string;
  readonly description?: string;
  readonly docstring?: string;
  readonly input?: TInput;
  readonly output?: TOutput;
  readonly messages?: Readonly<Record<string, WorkloadMessageMetadata>>;
  readonly interfaces?: ZelavisInterfaceExposurePolicy;
}

export type AnnotatedWorkloadHandler<TInput = unknown, TOutput = unknown> = ((
  firstArg: any,
  secondArg?: any,
) => Promise<TOutput> | TOutput) & {
  readonly [WORKLOAD_META]: WorkloadMetadata;
};

/** Serialize a locally authored Effect contract for an uploaded workload module. */
export function workloadContractSource(source: WorkloadMetadata | AnnotatedWorkloadHandler): string {
  const metadata = typeof source === "function" ? source[WORKLOAD_META] : source;
  if (!metadata) throw new TypeError("Expected a workload contract or an annotated handler.");
  const docs = metadata.docstring ? parseDocstring(metadata.docstring) : undefined;
  return writeWorkloadSourceContract({
    description: metadata.description ?? metadata.summary ?? docs?.description ?? docs?.summary,
    inputSchema: metadata.input ? schemaToJsonSchema(metadata.input).jsonSchema : undefined,
    outputSchema: metadata.output ? schemaToJsonSchema(metadata.output).jsonSchema : undefined,
    messages: metadata.messages && Object.fromEntries(Object.entries(metadata.messages).map(([tag, message]) => [
      tag, { description: message.description, inputSchema: schemaToJsonSchema(message.input).jsonSchema },
    ])),
  });
}

/**
 * Wraps an App workload handler (`function`, `job`, or `entity`) with Effect `Schema`
 * input/output contracts, docstrings, and interface exposure policies so the
 * Capability IR projects it across REST/RPC, OpenAPI, JS SDK, CLI, TypeScript, and MCP.
 */
export function defineWorkload<
  TInput extends Schema.Top = Schema.Schema<unknown>,
  TOutput extends Schema.Top = Schema.Schema<unknown>,
>(
  metadata: WorkloadMetadata<TInput, TOutput>,
  handler: (input: TInput["Type"], context?: Record<string, unknown>) => Promise<TOutput["Type"]> | TOutput["Type"],
): AnnotatedWorkloadHandler<TInput["Type"], TOutput["Type"]> {
  if (typeof handler !== "function") {
    throw new TypeError("zelavis.workload requires a handler function.");
  }

  const validateInput = (raw: unknown): TInput["Type"] => {
    if (!metadata.input) return raw as TInput["Type"];
    const codec = Schema.toCodecJson(metadata.input as unknown as Schema.Codec<unknown, unknown>);
    const decoded = Schema.decodeUnknownResult(codec)(raw ?? {});
    if (Result.isFailure(decoded)) {
      throw new Response(
        JSON.stringify({ error: `Invalid workload input: ${decoded.failure.message}` }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return decoded.success as TInput["Type"];
  };

  const wrapped = ((firstArg: unknown, secondArg?: unknown) => {
    // Function workloads receive `{ env, projectId, request, route, workload }` as firstArg.
    if (
      secondArg === undefined &&
      firstArg &&
      typeof firstArg === "object" &&
      "request" in firstArg &&
      (firstArg as { request?: unknown }).request instanceof Request
    ) {
      const fnCtx = firstArg as Record<string, unknown> & { request: Request };
      return present(
        Effect.gen(function* () {
          const text = yield* integrationValue(fnCtx.request.text());
          const rawPayload: unknown = text.trim().length > 0 ? JSON.parse(text) : {};
          const decodedResult = yield* Effect.result(
            evaluate(() => validateInput(rawPayload)),
          );
          if (decodedResult._tag === "Failure") {
            const error = unwrapFailure(decodedResult.failure);
            if (error instanceof Response) {
              return error as unknown as TOutput["Type"];
            }
            throw error;
          }
          return yield* integrationValue(handler(decodedResult.success, fnCtx));
        }),
      );
    }
    // Job and entity workloads receive `(payloadOrMessage, context)`.
    const decoded = validateInput(firstArg);
    return handler(decoded, secondArg as Record<string, unknown> | undefined);
  }) as AnnotatedWorkloadHandler<TInput["Type"], TOutput["Type"]>;

  Object.defineProperty(wrapped, WORKLOAD_META, {
    value: Object.freeze({ ...metadata }),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return wrapped;
}

export interface CreateApiOptions {
  /**
   * Explicit namespace to mount the API under. If omitted, the namespace is
   * inferred from the active plugin execution context.
   */
  namespace?: string;
  /**
   * Whether to automatically register HTTP Web API routes for action methods.
   * Defaults to `true` when called within an active plugin context.
   */
  routes?: boolean;
  /** Access requirements applied to every generated route. */
  access?: ZelavisServerRoute["access"];
}

export type ZelavisMenuApi = {
  create(
    menu: ZelavisRuntimeServiceMenuDefinition | ZelavisServiceMenuDefinition,
  ): ZelavisRuntimeServiceMenuDefinition | ZelavisServiceMenuDefinition;
};

/** Authoring registries are scoped to module evaluation, never shared by runtimes. */
const localApis = new Map<string, PluginApiTree>();
const contextApis = new WeakMap<PluginExecutionContext, Map<string, PluginApiTree>>();
function registry(context = getActivePluginContext()): Map<string, PluginApiTree> {
  if (!context) return localApis;
  let apis = contextApis.get(context);
  if (!apis) contextApis.set(context, apis = new Map());
  return apis;
}

export interface PluginAuthoringApiRegistry {}
export type RegisteredPluginApis = PluginAuthoringApiRegistry & {
  readonly ui: { readonly menus: ZelavisMenuApi };
  readonly [namespace: string]: any;
};

export const pluginsProxy = new Proxy({} as RegisteredPluginApis, {
  get(_target, prop) {
    if (typeof prop !== "string" || prop === "then") return undefined;
    return registry().get(prop) ?? (prop === "ui" ? localApis.get("ui") : undefined);
  },
  has(_target, prop) { return typeof prop === "string" && (registry().has(prop) || prop === "ui"); },
  ownKeys() { return [...new Set(["ui", ...registry().keys()])]; },
  getOwnPropertyDescriptor(_target, prop) {
    if (typeof prop === "string" && (registry().has(prop) || prop === "ui")) {
      return { configurable: true, enumerable: true, value: registry().get(prop) ?? localApis.get("ui") };
    }
    return undefined;
  },
  set() { throw new TypeError("Register plugin APIs with zelavis.createAPI()."); },
});

/**
 * Automatically creates and registers an HTTP Web API route on the active plugin context
 * for a method on a resource.
 */
function registerAutoWebApiRoute(
  routes: ZelavisServerRoute[],
  namespace: string,
  resource: string,
  action: string,
  rawActionHandler: (...args: any[]) => any,
  boundHandler: (...args: any[]) => any,
  access: ZelavisServerRoute["access"],
  moduleDoc: ParsedDocstring | undefined,
): void {
  validateOperationName(resource);
  validateOperationName(action);

  let method: ZelavisServerRoute["method"] = "POST";
  let path = `/${resource}/${action}`;

  if (action === "list" || action === "find") {
    method = "GET";
    path = `/${resource}`;
  } else if (action === "get" || action === "read") {
    method = "GET";
    path = `/${resource}/:id`;
  } else if (action === "create" || action === "add") {
    method = "POST";
    path = `/${resource}`;
  } else if (action === "update" || action === "put") {
    method = "PUT";
    path = `/${resource}/:id`;
  } else if (action === "delete" || action === "remove") {
    method = "DELETE";
    path = `/${resource}/:id`;
  }

  const routeId = `${namespace}.${resource}.${action}`;
  if (
    routes.some(
      (r) =>
        r.id === routeId ||
        (r.meta?.pluginResource === resource && r.meta?.pluginAction === action) ||
        (r.method === method && r.path.replace(/:[^/]+/g, ":param") === path.replace(/:[^/]+/g, ":param")),
    )
  ) {
    throw new TypeError(`Duplicate plugin route: ${method} ${path}`);
  }

  const actionMeta = (rawActionHandler as Partial<Record<typeof PLUGIN_ACTION_META, PluginActionMetadata>>)[PLUGIN_ACTION_META];
  const fnDoc = extractFunctionDocstring(rawActionHandler);
  const explicitDoc = actionMeta?.docstring ? parseDocstring(actionMeta.docstring) : undefined;
  const mergedDoc = mergeDocstrings(explicitDoc, mergeDocstrings(moduleDoc, fnDoc));
  const inputSchema = actionMeta?.input;
  const isQueryMethod = method === "GET" || method === "DELETE";

  const compiledSpec = compileOperationSpec({
    id: routeId,
    operationId: `${namespace}_${resource}_${action}`,
    method,
    path,
    summary: actionMeta?.summary ?? mergedDoc?.summary ?? `${namespace} ${resource} ${action}`,
    description: actionMeta?.description,
    docstring: mergedDoc,
    tags: [namespace, resource],
    schemas: {
      ...(inputSchema && isQueryMethod ? { query: inputSchema } : {}),
      ...(inputSchema && !isQueryMethod ? { body: inputSchema } : {}),
      ...(actionMeta?.output ? { output: actionMeta.output } : {}),
    },
    mcp: actionMeta?.mcp,
    baseSpec: path.includes(":id")
      ? { pathParams: { id: { type: "string", required: true } } }
      : undefined,
  });

  routes.push({
    id: routeId,
    method,
    path,
    access: actionMeta?.access ?? access,
    spec: compiledSpec,
    meta: {
      pluginResource: resource,
      pluginAction: action,
    },
    handler: (reqContext: ZelavisRouteContext) => present(Effect.gen(function* () {
      const queryObj: Record<string, unknown> = {};
      for (const [k, v] of reqContext.query.entries()) {
        const paramType = compiledSpec.queryParams?.[k]?.type;
        if (paramType === "number" || paramType === "integer") {
          const num = Number(v);
          queryObj[k] = Number.isFinite(num) ? num : v;
        } else if (paramType === "boolean") {
          queryObj[k] = v === "true" ? true : v === "false" ? false : v;
        } else {
          queryObj[k] = v;
        }
      }
      let input: unknown = method === "GET" || method === "DELETE"
        ? { ...queryObj, ...reqContext.params }
        : reqContext.params.id
          ? { ...(reqContext.body && typeof reqContext.body === "object" ? (reqContext.body as Record<string, unknown>) : {}), id: reqContext.params.id }
          : reqContext.body;
      if (inputSchema) {
        const codec = Schema.toCodecJson(inputSchema as unknown as Schema.Codec<unknown, unknown>);
        const decoded = Schema.decodeUnknownResult(codec)(input ?? {});
        if (Result.isFailure(decoded)) {
          return {
            status: 400,
            headers: { "content-type": "application/json" },
            body: { error: `Invalid input: ${decoded.failure.message}`, code: "invalid_input" },
          };
        }
        input = decoded.success;
      }
      const result = (yield* integrationValue(boundHandler(input, reqContext)));
      // Returned objects are data, even when they contain status/body/headers.
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: result,
      };
    })),
  });
}

/**
 * Creates and registers a plugin API under `zelavis.plugins.<namespace>`.
 *
 * If called inside an active plugin execution context, any resource methods
 * will also be automatically mounted as versioned HTTP Web API routes.
 */
export function createAPI<T extends PluginApiTree>(
  api: T,
  options?: CreateApiOptions,
): T;
export function createAPI<T extends PluginApiTree>(
  namespace: string,
  api: T,
  options?: CreateApiOptions,
): T;
export function createAPI<T extends PluginApiTree>(
  namespaceOrApi: string | T,
  maybeApiOrOptions?: T | CreateApiOptions,
  options?: CreateApiOptions,
): T {
  let namespace: string;
  let api: T;
  let opts: CreateApiOptions | undefined;

  if (typeof namespaceOrApi === "string") {
    namespace = namespaceOrApi;
    api = maybeApiOrOptions as T;
    opts = options;
  } else {
    const context = getActivePluginContext();
    const inferred = context?.manifest?.zelavis?.namespace;
    opts = maybeApiOrOptions as CreateApiOptions | undefined;
    namespace = opts?.namespace ?? inferred ?? "";
    if (!namespace) {
      throw new TypeError(
        "zelavis.createAPI requires an explicit namespace or an active plugin execution context with a declared namespace.",
      );
    }
    api = namespaceOrApi;
  }

  return registerApi(namespace, api, opts, getActivePluginContext());
}

function registerApi<T extends PluginApiTree>(
  namespace: string,
  api: T,
  opts: CreateApiOptions | undefined,
  context: PluginExecutionContext | undefined,
): T {
  validateOperationName(namespace);
  if (!api || typeof api !== "object" || Array.isArray(api)) {
    throw new TypeError("zelavis.createAPI requires an API definition object.");
  }

  if (context && namespace !== context.manifest.zelavis?.namespace) {
    throw new TypeError("zelavis.createAPI cannot override its manifest namespace.");
  }
  if (!context && namespace === "ui" && localApis.has("ui")) {
    throw new TypeError("The ui authoring namespace is reserved.");
  }
  const apis = context ? registry(context) : localApis;
  const existing = apis.get(namespace) ?? (namespace === "ui" ? localApis.get("ui") : undefined) ?? Object.create(null);
  const registered = { ...existing } as T;
  // Prepare everything before publishing; a failed declaration leaves no partial API.
  const pending = [...(context?.routes ?? [])];
  for (const [resourceName, resourceValue] of Object.entries(api)) {
    validateOperationName(resourceName);
    if (resourceValue && typeof resourceValue === "object" && !Array.isArray(resourceValue)) {
      if (Object.hasOwn(existing, resourceName) && typeof existing[resourceName] !== "object") {
        throw new TypeError(`Duplicate plugin API: ${namespace}.${resourceName}`);
      }
      const resource = { ...(existing[resourceName] as PluginApiTree | undefined) };
      for (const [actionName, actionHandler] of Object.entries(resourceValue)) {
        validateOperationName(actionName);
        if (Object.hasOwn(resource, actionName)) throw new TypeError(`Duplicate plugin API: ${namespace}.${resourceName}.${actionName}`);
        resource[actionName] = typeof actionHandler === "function" ? actionHandler.bind(resourceValue) : actionHandler;
        if (context && opts?.routes !== false && typeof actionHandler === "function") {
          const moduleDoc =
            context.docstrings.get(`${resourceName}.${actionName}`) ??
            context.docstrings.get(actionName);
          registerAutoWebApiRoute(
            pending,
            namespace,
            resourceName,
            actionName,
            actionHandler as (...args: any[]) => any,
            resource[actionName] as (...args: any[]) => any,
            opts?.access,
            moduleDoc,
          );
        }
      }
      (registered as PluginApiTree)[resourceName] = Object.freeze(resource);
    } else {
      if (Object.hasOwn(existing, resourceName)) throw new TypeError(`Duplicate plugin API: ${namespace}.${resourceName}`);
      (registered as PluginApiTree)[resourceName] = resourceValue;
    }
  }
  apis.set(namespace, Object.freeze(registered));
  if (context) context.routes.push(...pending.slice(context.routes.length));

  return registered;
}

// Use the same registration mechanism without capturing an importing plugin context.
registerApi(
  "ui",
  {
    menus: {
      create(
        menu: ZelavisRuntimeServiceMenuDefinition | ZelavisServiceMenuDefinition,
      ): ZelavisRuntimeServiceMenuDefinition | ZelavisServiceMenuDefinition {
        const context = requireActivePluginContext(
          "zelavis.plugins.ui.menus.create",
        );
        context.menus.push(menu);
        return menu;
      },
    },
  },
  { routes: false },
  undefined,
);

export type ZelavisCreateApiFunction = typeof createAPI;
