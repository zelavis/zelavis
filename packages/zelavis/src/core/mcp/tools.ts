import { trimTrailing } from "../trim.js";
import { capabilityFromResolvedRoute, projectCapabilitiesToMcpTools } from "../capabilities/registry.js";
export { isNonToolInfrastructureRoute, MAX_MCP_TOOL_NAME_LENGTH, MCP_TOOL_NAME_PATTERN, normalizeMcpToolName } from "./route-policy.js";
import * as Base64 from "effect/encoding/Base64";
import type {
  ZelavisHttpMethod,
  ZelavisResolvedRoute,
  ZelavisRouteParamSchema,
  ZelavisRouteSpec,
  ZelavisServerRoute,
} from "../runtime/contracts.js";

/**
 * Pure, runtime-neutral MCP tool derivation and HTTP request mapping for Zelavis routes.
 *
 * Converts mounted `ZelavisResolvedRoute` definitions (and OpenAPI 3.1 documents
 * for remote CLI bridges) into MCP Tool descriptors with JSON Schema 2020-12
 * `inputSchema`/`outputSchema`, behavioral hint annotations, and deterministic
 * argument-to-HTTP-request marshaling.
 */

export interface ZelavisMcpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface ZelavisMcpToolDefinition {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly routeId: string;
  readonly method: ZelavisHttpMethod;
  readonly pathTemplate: string;
  readonly pathParamNames: readonly string[];
  readonly wildcardParamName?: string;
  readonly queryParamSpecs: Readonly<Record<string, ZelavisRouteParamSchema>>;
  readonly acceptsRawBytes?: boolean;
  readonly hasExplicitBodySchema: boolean;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
    readonly $defs?: Readonly<Record<string, Record<string, unknown>>>;
    readonly [key: string]: unknown;
  };
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations: ZelavisMcpToolAnnotations;
  readonly tags?: readonly string[];
}

export class ZelavisMcpInvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisMcpInvalidParamsError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface DeriveMcpToolsOptions {
  /**
   * Typed Project subsystem routes (`database`, `storage`) to project onto a
   * Platform runtime's Project Gateway paths (`/runtime/projects/:projectId/...`)
   * when those Gateway passthrough routes are mounted.
   */
  readonly projectGatewayRoutes?: {
    readonly apiPrefixPath: string;
    readonly databaseRoutes?: readonly ZelavisServerRoute<any>[];
    readonly storageRoutes?: readonly ZelavisServerRoute<any>[];
  };
}

function projectSubsystemRoutesForPlatform(
  mountedRoutes: readonly ZelavisResolvedRoute<any>[],
  gateway: NonNullable<DeriveMcpToolsOptions["projectGatewayRoutes"]>,
): ZelavisResolvedRoute<any>[] {
  const hasDataGateway = mountedRoutes.some((r) =>
    /\/runtime\/projects\/:[^/]+\/data\/\*path$/.test(r.fullPath),
  );
  const hasProxyGateway = mountedRoutes.some((r) =>
    /\/runtime\/projects\/:[^/]+\/proxy\/\*path$/.test(r.fullPath),
  );
  const projected: ZelavisResolvedRoute<any>[] = [];
  const base = trimTrailing(gateway.apiPrefixPath, "/");

  if (hasDataGateway && gateway.databaseRoutes) {
    for (const route of gateway.databaseRoutes) {
      if (route.id === "database.menu.tables") continue;
      const fullPath = route.path.startsWith("/followers/")
        ? `${base}/runtime/projects/:projectId${route.path}`
        : `${base}/runtime/projects/:projectId/data${route.path}`;
      projected.push({
        endpointGroup: {
          id: "project.database",
          context: undefined,
          origin: { type: "subsystem", subsystem: "project-database" },
        },
        route: {
          ...route,
          spec: route.spec
            ? {
                ...route.spec,
                pathParams: {
                  projectId: {
                    type: "string",
                    required: true,
                    description: "Target Zelavis Project ID",
                  },
                  ...(route.spec.pathParams ?? {}),
                },
              }
            : undefined,
        },
        fullPath,
      });
    }
  }

  if (hasProxyGateway && gateway.storageRoutes) {
    const innerPrefix = "/zelavis/api/v1";
    for (const route of gateway.storageRoutes) {
      const fullPath = `${base}/runtime/projects/:projectId/proxy${innerPrefix}/storage${route.path}`;
      projected.push({
        endpointGroup: {
          id: "project.storage",
          context: undefined,
          origin: { type: "subsystem", subsystem: "project-storage" },
        },
        route: {
          ...route,
          spec: route.spec
            ? {
                ...route.spec,
                pathParams: {
                  projectId: {
                    type: "string",
                    required: true,
                    description: "Target Zelavis Project ID",
                  },
                  ...(route.spec.pathParams ?? {}),
                },
              }
            : undefined,
        },
        fullPath,
      });
    }
  }

  return projected;
}

/**
 * Derives the complete list of MCP Tool definitions from mounted `ZelavisResolvedRoute`
 * entries (plus typed Project subsystem routes when running on a Platform Gateway).
 */
export function deriveMcpToolsFromRoutes(
  routes: readonly ZelavisResolvedRoute<any>[],
  options?: DeriveMcpToolsOptions,
): readonly ZelavisMcpToolDefinition[] {
  const projected = options?.projectGatewayRoutes
    ? projectSubsystemRoutesForPlatform(routes, options.projectGatewayRoutes)
    : [];
  const capabilities = [...routes, ...projected].flatMap((route) => {
    const capability = capabilityFromResolvedRoute(route);
    return capability ? [capability] : [];
  });
  return projectCapabilitiesToMcpTools(capabilities);
}

/**
 * Derives MCP Tool definitions from a Zelavis OpenAPI 3.1 JSON specification
 * for embedders that only have the external OpenAPI document.
 */
export function deriveMcpToolsFromOpenApi(
  openApiDoc: unknown,
  extraRoutes: readonly ZelavisResolvedRoute<any>[] = [],
): readonly ZelavisMcpToolDefinition[] {
  if (!isPlainObject(openApiDoc) || !isPlainObject(openApiDoc.paths)) {
    return [];
  }
  const synthesized: ZelavisResolvedRoute<any>[] = [];
  for (const [openApiPath, rawMethods] of Object.entries(openApiDoc.paths)) {
    if (!isPlainObject(rawMethods)) continue;
    // Convert `{param}` back to `:param` (or `*path` for trailing wildcard paths).
    const routerPath = openApiPath.replace(/\{([^{}]+)\}/g, (_m, key: string, offset: number) => {
      const isTrailingPath = key === "path" && offset + key.length + 2 === openApiPath.length;
      return isTrailingPath ? `*${key}` : `:${key}`;
    });
    for (const [rawMethod, rawOp] of Object.entries(rawMethods)) {
      const upper = rawMethod.toUpperCase();
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(upper) || !isPlainObject(rawOp)) {
        continue;
      }
      const method = upper as ZelavisHttpMethod;
      const operationId = typeof rawOp.operationId === "string" ? rawOp.operationId : `${method}_${routerPath}`;
      const pathParams: Record<string, ZelavisRouteParamSchema> = {};
      const queryParams: Record<string, ZelavisRouteParamSchema> = {};
      if (Array.isArray(rawOp.parameters)) {
        for (const p of rawOp.parameters) {
          if (!isPlainObject(p) || typeof p.name !== "string") continue;
          const schemaObj = isPlainObject(p.schema) ? p.schema : {};
          const pType: ZelavisRouteParamSchema["type"] =
            schemaObj.type === "number" || schemaObj.type === "integer" || schemaObj.type === "boolean"
              ? schemaObj.type
              : "string";
          const entry: ZelavisRouteParamSchema = {
            type: pType,
            ...(p.required === true ? { required: true } : {}),
            ...(typeof p.description === "string" ? { description: p.description } : {}),
            ...(Array.isArray(schemaObj.enum) && schemaObj.enum.every((e): e is string => typeof e === "string")
              ? { enum: schemaObj.enum }
              : {}),
          };
          if (p.in === "path") pathParams[p.name] = entry;
          else if (p.in === "query") queryParams[p.name] = entry;
        }
      }
      let requestBody: ZelavisRouteSpec["requestBody"] | undefined;
      if (isPlainObject(rawOp.requestBody) && isPlainObject(rawOp.requestBody.content)) {
        const jsonMedia = rawOp.requestBody.content["application/json"];
        if (isPlainObject(jsonMedia) && isPlainObject(jsonMedia.schema)) {
          requestBody = {
            required: rawOp.requestBody.required === true,
            ...(typeof rawOp.requestBody.description === "string" ? { description: rawOp.requestBody.description } : {}),
            schema: jsonMedia.schema,
          };
        }
      }
      const responses: Record<number, { description: string; schema?: Record<string, unknown> }> = {};
      if (isPlainObject(rawOp.responses)) {
        for (const [code, rawResp] of Object.entries(rawOp.responses)) {
          const numCode = Number(code);
          if (!Number.isInteger(numCode) || !isPlainObject(rawResp)) continue;
          const respContent = isPlainObject(rawResp.content) ? rawResp.content["application/json"] : undefined;
          const respSchema = isPlainObject(respContent) && isPlainObject(respContent.schema)
            ? respContent.schema
            : undefined;
          responses[numCode] = {
            description: typeof rawResp.description === "string" ? rawResp.description : "Response",
            ...(respSchema ? { schema: respSchema } : {}),
          };
        }
      }
      const tags = Array.isArray(rawOp.tags)
        ? rawOp.tags.filter((t): t is string => typeof t === "string")
        : undefined;
      synthesized.push({
        endpointGroup: {
          id: tags?.[0] ?? "openapi",
          context: undefined,
          origin: { type: "subsystem", subsystem: tags?.[0] ?? "openapi" },
        },
        route: {
          id: operationId,
          method,
          path: routerPath,
          spec: {
            operationId,
            ...(typeof rawOp.summary === "string" ? { summary: rawOp.summary } : {}),
            ...(typeof rawOp.description === "string" ? { description: rawOp.description } : {}),
            ...(tags ? { tags } : {}),
            ...(Object.keys(pathParams).length > 0 ? { pathParams } : {}),
            ...(Object.keys(queryParams).length > 0 ? { queryParams } : {}),
            ...(requestBody ? { requestBody } : {}),
            ...(Object.keys(responses).length > 0 ? { responses } : {}),
          },
          handler: () => ({ status: 501 }),
        },
        fullPath: routerPath,
      });
    }
  }
  return deriveMcpToolsFromRoutes([...synthesized, ...extraRoutes]);
}

const FORWARDED_CALLER_HEADERS = new Set(["authorization", "cookie", "origin"]);

function sanitizeCallerHeaders(source: Headers | undefined): Headers {
  const headers = new Headers();
  if (!source) return headers;
  source.forEach((value, key) => {
    const lower = key.toLowerCase();
    // Never forward internal `x-zelavis-*` Gateway authority headers from external callers.
    if (lower.startsWith("x-zelavis-")) return;
    if (FORWARDED_CALLER_HEADERS.has(lower) || lower.startsWith("x-file-meta-")) {
      headers.set(key, value);
    }
  });
  return headers;
}

function encodePathSegment(name: string, rawValue: unknown, wildcard: boolean): string {
  if (rawValue === undefined || rawValue === null) {
    throw new ZelavisMcpInvalidParamsError(`Missing required path parameter "${name}".`);
  }
  if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") {
    throw new ZelavisMcpInvalidParamsError(`Path parameter "${name}" must be a string, number, or boolean.`);
  }
  const text = String(rawValue);
  if (text.length === 0) {
    throw new ZelavisMcpInvalidParamsError(`Path parameter "${name}" cannot be empty.`);
  }
  if (wildcard) {
    const parts = text.split("/");
    if (parts.some((part) => part.length === 0 || part === "." || part === "..")) {
      throw new ZelavisMcpInvalidParamsError(`Invalid wildcard path parameter "${name}".`);
    }
    return parts.map((part) => encodeURIComponent(part)).join("/");
  }
  if (text === "." || text === ".." || text.includes("/")) {
    throw new ZelavisMcpInvalidParamsError(`Invalid path parameter "${name}".`);
  }
  return encodeURIComponent(text);
}

/**
 * Marshals an MCP `tools/call` argument object into a standard Web `Request`
 * ready to execute through `runtime.dispatch` or remote `fetch`.
 */
export function buildMcpToolRequest(
  tool: ZelavisMcpToolDefinition,
  rawArgs: unknown,
  options: {
    readonly baseOrigin: string;
    readonly callerHeaders?: Headers;
  },
): Request {
  if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
    throw new ZelavisMcpInvalidParamsError("Tool arguments must be a JSON object.");
  }
  const args: Record<string, unknown> = rawArgs ? { ...rawArgs } : {};
  const consumed = new Set<string>();

  // 1. Substitute path parameters
  let pathname = tool.pathTemplate;
  for (const paramName of tool.pathParamNames) {
    const isWildcard = tool.wildcardParamName === paramName;
    const encoded = encodePathSegment(paramName, args[paramName], isWildcard);
    consumed.add(paramName);
    pathname = isWildcard
      ? pathname.replace(`*${paramName}`, encoded)
      : pathname.replace(`:${paramName}`, encoded);
  }

  // 2. Build query string
  const searchParams = new URLSearchParams();
  for (const [queryName, querySpec] of Object.entries(tool.queryParamSpecs)) {
    if (consumed.has(queryName)) continue;
    const value = args[queryName];
    consumed.add(queryName);
    if (value === undefined || value === null) {
      if (querySpec.required) {
        throw new ZelavisMcpInvalidParamsError(`Missing required query parameter "${queryName}".`);
      }
      continue;
    }
    searchParams.set(queryName, String(value));
  }

  // For GET/HEAD routes without declared queryParams, pass remaining primitive arguments as query params.
  if (tool.method === "GET") {
    for (const [key, value] of Object.entries(args)) {
      if (consumed.has(key) || value === undefined || value === null) continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        consumed.add(key);
        searchParams.set(key, String(value));
      }
    }
  }

  const headers = sanitizeCallerHeaders(options.callerHeaders);
  let body: BodyInit | undefined;

  // 3. Build request body
  if (tool.acceptsRawBytes) {
    const contentText = args.content;
    const contentBase64 = args.contentBase64;
    const contentType = args.contentType;
    if (typeof contentType === "string" && contentType.trim()) {
      headers.set("content-type", contentType.trim());
    }
    if (typeof contentBase64 === "string") {
      const decoded = Base64.decode(contentBase64);
      if (decoded._tag === "Failure") {
        throw new ZelavisMcpInvalidParamsError("Invalid base64 string in `contentBase64`.");
      }
      body = new Uint8Array(decoded.success);
    } else if (typeof contentText === "string") {
      body = new TextEncoder().encode(contentText);
      if (!headers.has("content-type")) {
        headers.set("content-type", "text/plain; charset=utf-8");
      }
    } else {
      throw new ZelavisMcpInvalidParamsError("Provide either `content` (UTF-8 string) or `contentBase64` (base64 bytes).");
    }
  } else if (tool.method === "POST" || tool.method === "PUT" || tool.method === "PATCH" || tool.method === "DELETE") {
    const remaining: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
      if (!consumed.has(key) && value !== undefined) {
        remaining[key] = value;
      }
    }
    if (Object.keys(remaining).length === 1 && Object.hasOwn(remaining, "body") && tool.inputSchema.properties?.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(remaining.body);
    } else if (Object.keys(remaining).length > 0) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(remaining);
    } else if (tool.method === "POST" || tool.method === "PUT" || tool.method === "PATCH") {
      headers.set("content-type", "application/json");
      body = "{}";
    }
  }

  const url = new URL(pathname.startsWith("/") ? pathname : `/${pathname}`, options.baseOrigin);
  if (searchParams.size > 0) {
    url.search = searchParams.toString();
  }

  return new Request(url.toString(), {
    method: tool.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}
