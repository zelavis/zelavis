import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import type { BoundingBox } from "../db/spatial.js";
import type {
  ZelavisAppCapabilityManifest,
  ZelavisGeneratedAppTypes,
} from "../core/capabilities/types.js";
import type { GraphQLExecutionResult } from "../core/capabilities/graphql.js";
import type { JsonRpcResponseObject } from "../core/capabilities/jsonrpc.js";
import { DEFAULT_CONNECT_PACKAGE, DEFAULT_CONNECT_SERVICE } from "../core/capabilities/connect.js";
import {
  buildSoapRequestEnvelope,
  DEFAULT_SOAP_TARGET_NAMESPACE,
  parseSoapResponseEnvelope,
  type SoapFaultDetail,
  type SoapProtocolVersion,
} from "../core/capabilities/soap.js";
import { integrationValue, present } from "../core/runtime/effect-boundary.js";
import type {
  ZelavisClientRequestOptions,
  ZelavisMcpCallResult,
  ZelavisMcpClient,
  ZelavisMcpClientTool,
} from "./fetch.js";

export interface ZelavisAppClientOptions {
  /** Explicit Tenant ID (requires `database.inspect` when addressing another Tenant). */
  readonly tenantId?: string;
}

export interface ZelavisDynamicCollectionClient<TRecord = Record<string, unknown>> {
  list(input?: {
    readonly limit?: number;
    readonly first?: number;
    readonly offset?: number;
    readonly after?: string;
    readonly orderBy?: string;
    readonly direction?: "asc" | "desc";
    readonly select?: readonly string[];
    readonly format?: "document" | "row";
  }): Promise<{
    readonly documents?: readonly Record<string, unknown>[];
    readonly rows?: readonly Record<string, unknown>[];
    readonly edges?: readonly { readonly cursor: string; readonly node: Record<string, unknown> }[];
    readonly pageInfo?: { readonly hasNextPage: boolean; readonly startCursor: string | null; readonly endCursor: string | null };
  }>;
  query(input?: {
    readonly equals?: Partial<TRecord>;
    readonly where?: readonly Record<string, unknown>[];
    readonly related?: readonly {
      readonly edge?: string;
      readonly reference?: string;
      readonly id?: string;
      readonly equals?: Readonly<Record<string, unknown>>;
      readonly where?: readonly Record<string, unknown>[];
    }[];
    readonly orderBy?: readonly { readonly path: string; readonly direction?: "asc" | "desc" }[];
    readonly limit?: number;
    readonly first?: number;
    readonly offset?: number;
    readonly after?: string;
    readonly select?: readonly string[];
    readonly format?: "document" | "row";
  }): Promise<{
    readonly documents?: readonly Record<string, unknown>[];
    readonly rows?: readonly Record<string, unknown>[];
    readonly edges?: readonly { readonly cursor: string; readonly node: Record<string, unknown> }[];
    readonly pageInfo?: { readonly hasNextPage: boolean; readonly startCursor: string | null; readonly endCursor: string | null };
  }>;
  get(
    idOrInput:
      | string
      | {
          readonly id: string;
          readonly select?: readonly string[];
          readonly format?: "document" | "row";
        },
  ): Promise<Record<string, unknown>>;
  create(
    input:
      | { readonly data: TRecord; readonly id?: string; readonly idempotencyKey?: string }
      | TRecord,
  ): Promise<Record<string, unknown>>;
  update(
    idOrInput:
      | string
      | {
          readonly id: string;
          readonly data: Partial<TRecord>;
          readonly mode?: "merge" | "replace";
          readonly expectedVersion?: number;
          readonly idempotencyKey?: string;
        },
    patch?: Partial<TRecord>,
  ): Promise<Record<string, unknown>>;
  delete(
    idOrInput: string | { readonly id: string; readonly expectedVersion?: number },
  ): Promise<{ readonly deleted: boolean; readonly id: string }>;
  search(
    queryOrInput:
      | string
      | {
          readonly search: string;
          readonly fuzzy?: boolean;
          readonly prefix?: boolean;
          readonly highlight?: boolean;
          readonly limit?: number;
        },
  ): Promise<{ readonly documents: readonly Record<string, unknown>[] }>;
  aggregate(input: {
    readonly measure: string;
    readonly op?: "count" | "sum" | "avg" | "min" | "max" | "variance" | "stddev" | "countDistinct";
    readonly groupBy?: string;
    readonly groups?: number;
    readonly equals?: Partial<TRecord>;
    readonly where?: readonly Record<string, unknown>[];
    readonly related?: readonly {
      readonly edge?: string;
      readonly reference?: string;
      readonly id?: string;
      readonly equals?: Readonly<Record<string, unknown>>;
      readonly where?: readonly Record<string, unknown>[];
    }[];
  }): Promise<Record<string, unknown>>;
  related(input: {
    readonly id: string;
    readonly edge: string;
    readonly direction?: "outbound" | "inbound";
    readonly maxDepth?: number;
    readonly limit?: number;
  }): Promise<Record<string, unknown>>;
  spatial(input: {
    readonly field?: string;
    readonly limit?: number;
  } & ({ readonly near: readonly [number, number]; readonly radiusMeters: number } | { readonly within: BoundingBox })): Promise<{ readonly documents: readonly Record<string, unknown>[] }>;
  similar(input: {
    readonly vector: readonly number[];
    readonly k?: number;
    readonly search?: string;
  }): Promise<{ readonly documents: readonly Record<string, unknown>[] }>;
}

export interface ZelavisTaggedEntityMessageInput {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly primaryKey?: string;
  readonly deliverAt?: string;
}

export interface ZelavisDynamicEntityInstanceClient {
  readonly messages: Readonly<Record<string, (input: ZelavisTaggedEntityMessageInput) => Promise<unknown>>>;
  send(input?: {
    readonly tag?: string;
    readonly payload?: Record<string, unknown>;
    readonly primaryKey?: string;
    readonly deliverAt?: string;
  }): Promise<unknown>;
  state(): Promise<unknown>;
}

export interface ZelavisAppWorkloadsClient {
  readonly functions: Readonly<Record<string, (input?: Record<string, unknown>) => Promise<unknown>>>;
  readonly jobs: Readonly<
    Record<
      string,
      (input?: Record<string, unknown>) => Promise<{ readonly duplicate: boolean; readonly message: unknown }>
    >
  >;
  readonly entities: Readonly<Record<string, (entityId: string) => ZelavisDynamicEntityInstanceClient>>;
  readonly schedules: Readonly<Record<string, { trigger(): Promise<unknown> }>>;
}

export interface ZelavisAppClient {
  readonly projectId?: string;
  readonly mcp: ZelavisMcpClient;
  capabilities(): Promise<ZelavisAppCapabilityManifest>;
  openApi(): Promise<Record<string, unknown>>;
  types(): Promise<ZelavisGeneratedAppTypes>;
  graphql(
    query: string,
    variables?: Readonly<Record<string, unknown>>,
    operationName?: string,
  ): Promise<GraphQLExecutionResult>;
  graphqlSchema(): Promise<{ readonly revision: string; readonly sdl: string }>;
  graphqlSubscribe(
    query: string,
    options?: {
      readonly variables?: Readonly<Record<string, unknown>>;
      readonly operationName?: string;
      readonly after?: string;
      readonly replay?: boolean;
      readonly maxEvents?: number;
      readonly pollMs?: number;
      readonly windowMs?: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<Response>;
  jsonRpc<T = unknown>(
    method: string,
    params?: Readonly<Record<string, unknown>> | readonly unknown[],
    id?: string | number,
  ): Promise<JsonRpcResponseObject & { readonly result?: T }>;
  jsonRpcBatch(
    calls: readonly {
      readonly method: string;
      readonly params?: Readonly<Record<string, unknown>> | readonly unknown[];
      readonly id?: string | number | null;
    }[],
  ): Promise<readonly JsonRpcResponseObject[]>;
  openRpc(): Promise<Record<string, unknown>>;
  odataService(): Promise<Record<string, unknown>>;
  odataMetadata(): Promise<{ readonly revision: string; readonly xml: string }>;
  odataQuery(
    entitySet: string,
    params?: Readonly<Record<string, string | number | boolean>>,
  ): Promise<Record<string, unknown>>;
  protoSchema(): Promise<{
    readonly revision: string;
    readonly packageName: string;
    readonly serviceName: string;
    readonly fullServiceName: string;
    readonly proto: string;
  }>;
  connectCall<T = Record<string, unknown>>(
    method: string,
    payload?: Readonly<Record<string, unknown>>,
    options?: { readonly service?: string },
  ): Promise<T>;
  soap(
    operation: string,
    args?: Readonly<Record<string, unknown>>,
    options?: { readonly version?: SoapProtocolVersion; readonly targetNamespace?: string },
  ): Promise<{
    readonly status: number;
    readonly version: SoapProtocolVersion;
    readonly result?: unknown;
    readonly fault?: SoapFaultDetail;
    readonly xml: string;
  }>;
  soapRaw(
    envelopeXml: string,
    options?: { readonly soapAction?: string; readonly version?: SoapProtocolVersion },
  ): Promise<{ readonly status: number; readonly contentType: string; readonly xml: string }>;
  wsdl(): Promise<{ readonly revision: string; readonly wsdl: string }>;
  readonly collections: Readonly<Record<string, ZelavisDynamicCollectionClient>>;
  readonly workloads: ZelavisAppWorkloadsClient;
}

export interface ZelavisAppClientShape {
  readonly collections: object;
  readonly workloads: object;
}

export type ZelavisTypedAppConnection<Shape extends ZelavisAppClientShape> =
  Omit<ZelavisAppClient, keyof ZelavisAppClientShape> & Shape;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decode the completed JSON-RPC messages from a JSON or finite SSE response. */
export function readMcpMessages(response: Response): Promise<readonly unknown[]> {
  return present(Effect.gen(function* () {
    const text = yield* integrationValue(response.text());
    if (!text.trim()) return [];
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      return text.split(/\r?\n\r?\n/).flatMap((event) => {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart()).join("\n");
        return data ? [JSON.parse(data) as unknown] : [];
      });
    }
    return [JSON.parse(text) as unknown];
  }));
}

function readMcpResult(response: Response, id: string): Promise<unknown> {
  return present(Effect.gen(function* () {
    const messages = yield* integrationValue(readMcpMessages(response));
    const message = messages.find((value): value is Record<string, unknown> =>
      isPlainRecord(value) && value.id === id,
    );
    if (isPlainRecord(message?.error)) {
      throw new Error(`${String(message.error.message)} (${String(message.error.code)})`);
    }
    if (!response.ok || !message || !("result" in message)) {
      throw new Error(`MCP request failed or returned no result (HTTP ${response.status}).`);
    }
    return message.result;
  }));
}

const MCP_VERSION = "2026-07-28";
export const MCP_VERSION_METADATA = "io.modelcontextprotocol/protocolVersion";

export function mcpRoutingHeaders(method: string, params: Record<string, unknown>, version: string): Headers {
  const headers = new Headers({ "MCP-Protocol-Version": version, "Mcp-Method": method });
  const name = method === "resources/read" ? params.uri
    : method === "tools/call" || method === "prompts/get" ? params.name : undefined;
  if (typeof name === "string") {
    const ascii = /^[\x21-\x7e]+$/.test(name) && !name.startsWith("=?base64?");
    headers.set("Mcp-Name", ascii ? name : `=?base64?${Base64.encode(new TextEncoder().encode(name))}?=`);
  }
  return headers;
}

export function createMcpSubclient(options: {
  readonly endpoint: string;
  readonly mcpPath: string;
  readonly request: (path: string, init?: ZelavisClientRequestOptions) => Promise<Response>;
}): ZelavisMcpClient {
  const sendMcp = (message?: unknown, headers?: HeadersInit, signal?: AbortSignal): Promise<Response> => {
    const mergedHeaders = new Headers(headers);
    if (!mergedHeaders.has("accept")) {
      mergedHeaders.set("accept", "application/json, text/event-stream");
    }
    return options.request(options.mcpPath, {
      method: "POST",
      headers: mergedHeaders,
      signal,
      body: (isPlainRecord(message)
        ? message
        : { jsonrpc: "2.0", id: 1, method: "ping", params: {} }) as object,
    });
  };

  const rpc = <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
    present(Effect.gen(function* () {
      const meta = isPlainRecord(params._meta) ? params._meta : {};
      const response = yield* integrationValue(sendMcp({
        jsonrpc: "2.0",
        id: method,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/clientInfo": { name: "zelavis-sdk", version: "2" },
            "io.modelcontextprotocol/clientCapabilities": {},
            ...meta,
            [MCP_VERSION_METADATA]: MCP_VERSION,
          },
        },
      }, mcpRoutingHeaders(method, params, MCP_VERSION)));
      return (yield* integrationValue(readMcpResult(response, method))) as T;
    }));

  return {
    endpoint: options.endpoint,
    request: sendMcp,
    rpc,
    listTools: () =>
      present(
        integrationValue(rpc<{ tools?: readonly ZelavisMcpClientTool[] }>("tools/list", {})).pipe(
          Effect.map((res) => res?.tools ?? []),
        ),
      ),
    callTool: (name, args = {}) =>
      present(
        integrationValue(rpc<ZelavisMcpCallResult>("tools/call", { name, arguments: args })).pipe(
          Effect.map((res) => res ?? { content: [] }),
        ),
      ),
  };
}

export function createAppClient(deps: {
  readonly projectId?: string;
  readonly options?: ZelavisAppClientOptions;
  readonly absoluteUrl: (path: string) => string;
  readonly request: (path: string, init?: ZelavisClientRequestOptions) => Promise<Response>;
  readonly json: <T = unknown>(path: string, init?: ZelavisClientRequestOptions) => Promise<T>;
}): ZelavisAppClient {
  const { projectId, options } = deps;
  const basePrefix = projectId
    ? `/runtime/projects/${encodeURIComponent(projectId)}/app`
    : "/app";
  const mcpPath = projectId
    ? `/runtime/projects/${encodeURIComponent(projectId)}/mcp`
    : "/app/mcp";
  const withTenant = (path: string): string => {
    if (!options?.tenantId) return path;
    const separator = path.includes("?") ? "&" : "?";
    return `${path}${separator}tenantId=${encodeURIComponent(options.tenantId)}`;
  };

  const appJson = <T = unknown>(subpath: string, init?: ZelavisClientRequestOptions): Promise<T> =>
    deps.json<T>(withTenant(`${basePrefix}${subpath}`), init);

  const makeCollectionClient = (collection: string): ZelavisDynamicCollectionClient => {
    const colPath = `/collections/${encodeURIComponent(collection)}`;
    return {
      list(input) {
        const qs = new URLSearchParams();
        if (input?.limit !== undefined) qs.set("limit", String(input.limit));
        if (input?.first !== undefined) qs.set("first", String(input.first));
        if (input?.offset !== undefined) qs.set("offset", String(input.offset));
        if (input?.after) qs.set("after", input.after);
        if (input?.orderBy) qs.set("orderBy", input.orderBy);
        if (input?.direction) qs.set("direction", input.direction);
        if (input?.select && input.select.length > 0) qs.set("select", input.select.join(","));
        if (input?.format) qs.set("format", input.format);
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return appJson(`${colPath}${suffix}`, { method: "GET" });
      },
      query(input) {
        return appJson(`${colPath}/query`, { method: "POST", body: (input ?? {}) as object });
      },
      get(idOrInput) {
        const id = typeof idOrInput === "string" ? idOrInput : idOrInput.id;
        const qs = new URLSearchParams();
        if (typeof idOrInput === "object") {
          if (idOrInput.select && idOrInput.select.length > 0) qs.set("select", idOrInput.select.join(","));
          if (idOrInput.format) qs.set("format", idOrInput.format);
        }
        const suffix = qs.toString() ? `?${qs.toString()}` : "";
        return appJson(`${colPath}/${encodeURIComponent(id)}${suffix}`, { method: "GET" });
      },
      create(input) {
        const isEnvelope =
          isPlainRecord(input) &&
          "data" in input &&
          isPlainRecord(input.data) &&
          Object.keys(input).every((k) => k === "data" || k === "id" || k === "idempotencyKey");
        const body = isEnvelope ? input : { data: input };
        return appJson(colPath, { method: "POST", body: body as object });
      },
      update(idOrInput, patch) {
        if (typeof idOrInput === "string") {
          return appJson(`${colPath}/${encodeURIComponent(idOrInput)}`, {
            method: "PATCH",
            body: { data: patch ?? {} },
          });
        }
        const { id, ...rest } = idOrInput;
        return appJson(`${colPath}/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: rest as object,
        });
      },
      delete(idOrInput) {
        const id = typeof idOrInput === "string" ? idOrInput : idOrInput.id;
        const expectedVersion = typeof idOrInput === "object" ? idOrInput.expectedVersion : undefined;
        const qs = expectedVersion !== undefined ? `?expectedVersion=${encodeURIComponent(String(expectedVersion))}` : "";
        return appJson(`${colPath}/${encodeURIComponent(id)}${qs}`, { method: "DELETE" });
      },
      search(queryOrInput) {
        const body = typeof queryOrInput === "string" ? { search: queryOrInput } : queryOrInput;
        return appJson(`${colPath}/search`, { method: "POST", body: body as object });
      },
      aggregate(input) {
        return appJson(`${colPath}/aggregate`, { method: "POST", body: input as object });
      },
      related(input) {
        return appJson(`${colPath}/related`, { method: "POST", body: input as object });
      },
      spatial(input) {
        return appJson(`${colPath}/spatial`, { method: "POST", body: input as object });
      },
      similar(input) {
        return appJson(`${colPath}/similar`, { method: "POST", body: input as object });
      },
    };
  };

  const collectionsProxy = new Proxy(Object.create(null) as Record<string, ZelavisDynamicCollectionClient>, {
    get(_target, prop) {
      if (typeof prop !== "string" || prop === "then") return undefined;
      return makeCollectionClient(prop);
    },
  });

  const functionsProxy = new Proxy(
    Object.create(null) as Record<string, (input?: Record<string, unknown>) => Promise<unknown>>,
    {
      get(_target, prop) {
        if (typeof prop !== "string" || prop === "then") return undefined;
        return (input?: Record<string, unknown>) =>
          appJson(`/workloads/functions/${encodeURIComponent(prop)}`, {
            method: "POST",
            body: (input ?? {}) as object,
          });
      },
    },
  );

  const jobsProxy = new Proxy(
    Object.create(null) as Record<
      string,
      (input?: Record<string, unknown>) => Promise<{ readonly duplicate: boolean; readonly message: unknown }>
    >,
    {
      get(_target, prop) {
        if (typeof prop !== "string" || prop === "then") return undefined;
        return (input?: Record<string, unknown>) =>
          appJson(`/workloads/jobs/${encodeURIComponent(prop)}`, {
            method: "POST",
            body: (input ?? {}) as object,
          });
      },
    },
  );

  const entitiesProxy = new Proxy(
    Object.create(null) as Record<string, (entityId: string) => ZelavisDynamicEntityInstanceClient>,
    {
      get(_target, prop) {
        if (typeof prop !== "string" || prop === "then") return undefined;
        return (entityId: string): ZelavisDynamicEntityInstanceClient => {
          const base = `/workloads/entities/${encodeURIComponent(prop)}/${encodeURIComponent(entityId)}`;
          return {
            send: (input) => appJson(`${base}/send`, { method: "POST", body: input ?? {} }),
            state: () => appJson(`${base}/state`, { method: "GET" }),
            messages: new Proxy(Object.create(null) as ZelavisDynamicEntityInstanceClient["messages"], {
              get(_target, tag) {
                if (typeof tag !== "string" || tag === "then") return undefined;
                return (input: ZelavisTaggedEntityMessageInput) =>
                  appJson(`${base}/send/${encodeURIComponent(tag)}`, { method: "POST", body: input });
              },
            }),
          };
        };
      },
    },
  );

  const schedulesProxy = new Proxy(
    Object.create(null) as Record<string, { trigger(): Promise<unknown> }>,
    {
      get(_target, prop) {
        if (typeof prop !== "string" || prop === "then") return undefined;
        return {
          trigger: () =>
            appJson(`/workloads/schedules/${encodeURIComponent(prop)}/trigger`, {
              method: "POST",
              body: {},
            }),
        };
      },
    },
  );

  return {
    ...(projectId ? { projectId } : {}),
    mcp: createMcpSubclient({
      endpoint: deps.absoluteUrl(withTenant(mcpPath)),
      mcpPath: withTenant(mcpPath),
      request: deps.request,
    }),
    capabilities: () => appJson<ZelavisAppCapabilityManifest>("/capabilities", { method: "GET" }),
    openApi: () => appJson<Record<string, unknown>>("/openapi.json", { method: "GET" }),
    types: () => appJson<ZelavisGeneratedAppTypes>("/types.d.ts?format=json", { method: "GET" }),
    graphql: (query, variables, operationName) =>
      appJson<GraphQLExecutionResult>("/graphql", {
        method: "POST",
        body: {
          query,
          ...(variables !== undefined ? { variables } : {}),
          ...(operationName !== undefined ? { operationName } : {}),
        },
      }),
    graphqlSchema: () =>
      appJson<{ readonly revision: string; readonly sdl: string }>("/graphql/schema.graphql?format=json", {
        method: "GET",
      }),
    graphqlSubscribe: (query, subOptions) => {
      const qs = new URLSearchParams({ query });
      if (subOptions?.variables) qs.set("variables", JSON.stringify(subOptions.variables));
      if (subOptions?.operationName) qs.set("operationName", subOptions.operationName);
      if (subOptions?.after) qs.set("after", subOptions.after);
      if (subOptions?.replay) qs.set("replay", "true");
      if (subOptions?.maxEvents !== undefined) qs.set("maxEvents", String(subOptions.maxEvents));
      if (subOptions?.pollMs !== undefined) qs.set("pollMs", String(subOptions.pollMs));
      if (subOptions?.windowMs !== undefined) qs.set("windowMs", String(subOptions.windowMs));
      return deps.request(withTenant(`${basePrefix}/graphql/subscriptions?${qs.toString()}`), {
        method: "GET",
        headers: { accept: "text/event-stream" },
        ...(subOptions?.signal ? { signal: subOptions.signal } : {}),
      });
    },
    jsonRpc: <T = unknown>(
      method: string,
      params?: Readonly<Record<string, unknown>> | readonly unknown[],
      id: string | number = 1,
    ) =>
      appJson<JsonRpcResponseObject & { readonly result?: T }>("/jsonrpc", {
        method: "POST",
        body: {
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        },
      }),
    jsonRpcBatch: (calls) =>
      appJson<readonly JsonRpcResponseObject[]>("/jsonrpc", {
        method: "POST",
        body: calls.map((c, idx) => ({
          jsonrpc: "2.0",
          ...(c.id === undefined ? { id: idx + 1 } : { id: c.id }),
          method: c.method,
          ...(c.params !== undefined ? { params: c.params } : {}),
        })),
      }),
    openRpc: () => appJson<Record<string, unknown>>("/jsonrpc/openrpc.json", { method: "GET" }),
    odataService: () => appJson<Record<string, unknown>>("/odata", { method: "GET" }),
    odataMetadata: () =>
      present(
        Effect.gen(function* () {
          const response = yield* integrationValue(
            deps.request(withTenant(`${basePrefix}/odata/$metadata`), { method: "GET" }),
          );
          const xml = yield* integrationValue(response.text());
          if (!response.ok) {
            throw new Error(`Failed to fetch OData $metadata (HTTP ${response.status}): ${xml}`);
          }
          return {
            revision: response.headers.get("x-zelavis-capability-revision") ?? "",
            xml,
          };
        }),
      ),
    odataQuery: (entitySet, params) => {
      const qs = new URLSearchParams();
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          qs.set(k, String(v));
        }
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return appJson<Record<string, unknown>>(`/odata/${encodeURIComponent(entitySet)}${suffix}`, {
        method: "GET",
      });
    },
    protoSchema: () =>
      appJson<{
        readonly revision: string;
        readonly packageName: string;
        readonly serviceName: string;
        readonly fullServiceName: string;
        readonly proto: string;
      }>("/connect/schema.proto?format=json", { method: "GET" }),
    connectCall: <T = Record<string, unknown>>(
      method: string,
      payload: Readonly<Record<string, unknown>> = {},
      callOptions?: { readonly service?: string },
    ) => {
      const svc = callOptions?.service ?? `${DEFAULT_CONNECT_PACKAGE}.${DEFAULT_CONNECT_SERVICE}`;
      return appJson<T>(`/connect/${encodeURIComponent(svc)}/${encodeURIComponent(method)}`, {
        method: "POST",
        headers: { "connect-protocol-version": "1" },
        body: payload as object,
      });
    },
    soapRaw: (envelopeXml, soapOptions) =>
      present(
        Effect.gen(function* () {
          const version = soapOptions?.version ?? "1.1";
          const headers: Record<string, string> = {
            "content-type": version === "1.2"
              ? "application/soap+xml; charset=utf-8"
              : "text/xml; charset=utf-8",
          };
          if (soapOptions?.soapAction) {
            headers.soapaction = `"${soapOptions.soapAction}"`;
          }
          const response = yield* integrationValue(
            deps.request(withTenant(`${basePrefix}/soap`), {
              method: "POST",
              headers,
              body: envelopeXml,
            }),
          );
          const xml = yield* integrationValue(response.text());
          return {
            status: response.status,
            contentType: response.headers.get("content-type") ?? headers["content-type"]!,
            xml,
          };
        }),
      ),
    soap: (operation, args = {}, soapOptions) =>
      present(
        Effect.gen(function* () {
          const version = soapOptions?.version ?? "1.1";
          const targetNamespace = soapOptions?.targetNamespace ?? DEFAULT_SOAP_TARGET_NAMESPACE;
          const envelope = buildSoapRequestEnvelope(operation, args, { version, targetNamespace });
          const headers: Record<string, string> = {
            "content-type": version === "1.2"
              ? `application/soap+xml; charset=utf-8; action="${targetNamespace}#${operation}"`
              : "text/xml; charset=utf-8",
            ...(version === "1.1" ? { soapaction: `"${targetNamespace}#${operation}"` } : {}),
          };
          const response = yield* integrationValue(
            deps.request(withTenant(`${basePrefix}/soap`), {
              method: "POST",
              headers,
              body: envelope,
            }),
          );
          const xml = yield* integrationValue(response.text());
          const decoded = parseSoapResponseEnvelope(xml);
          return {
            status: response.status,
            version: decoded.version,
            ...(decoded.result !== undefined ? { result: decoded.result } : {}),
            ...(decoded.fault ? { fault: decoded.fault } : {}),
            xml,
          };
        }),
      ),
    wsdl: () =>
      present(
        Effect.gen(function* () {
          const response = yield* integrationValue(
            deps.request(withTenant(`${basePrefix}/soap/wsdl`), { method: "GET" }),
          );
          const wsdl = yield* integrationValue(response.text());
          if (!response.ok) {
            throw new Error(`Failed to fetch WSDL (HTTP ${response.status}): ${wsdl}`);
          }
          return {
            revision: response.headers.get("x-zelavis-capability-revision") ?? "",
            wsdl,
          };
        }),
      ),
    collections: collectionsProxy,
    workloads: {
      functions: functionsProxy,
      jobs: jobsProxy,
      entities: entitiesProxy,
      schedules: schedulesProxy,
    },
  };
}
