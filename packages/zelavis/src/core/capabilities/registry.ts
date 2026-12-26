import * as Effect from "effect/Effect";
import { integration, present } from "../runtime/effect-boundary.js";
import type {
  ZelavisAccessRequirement,
  ZelavisResolvedRoute,
  ZelavisRouteParamSchema,
} from "../runtime/contracts.js";
import {
  isNonToolInfrastructureRoute,
  MAX_MCP_TOOL_NAME_LENGTH,
  normalizeMcpToolName,
} from "../mcp/route-policy.js";
import type { ZelavisMcpToolDefinition } from "../mcp/tools.js";
import { graphqlInterfaceLens } from "./graphql.js";
import { soapInterfaceLens } from "./soap.js";
import { jsonRpcInterfaceLens } from "./jsonrpc.js";
import { odataInterfaceLens } from "./odata.js";
import { connectInterfaceLens } from "./connect.js";
import type {
  ZelavisAppCapabilityManifest,
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
  ZelavisCapabilityOrigin,
  ZelavisCapabilityPlane,
  ZelavisGeneratedAppTypes,
  ZelavisInterfaceExposurePolicy,
  ZelavisInterfaceLensId,
  ZelavisResourceDescriptor,
} from "./types.js";

export interface ZelavisCapabilityProducerOutput {
  readonly resources?: readonly ZelavisResourceDescriptor[];
  readonly capabilities: readonly ZelavisCapabilityDescriptor[];
}

export interface ZelavisCapabilityProducer<TContext = unknown> {
  readonly id: string;
  produce(
    context: TContext,
  ): Promise<ZelavisCapabilityProducerOutput> | ZelavisCapabilityProducerOutput;
}

export interface ZelavisInterfaceLens<TProjected = unknown, TOptions = unknown> {
  readonly id: ZelavisInterfaceLensId;
  readonly description: string;
  project(graph: ZelavisCapabilityGraph, options?: TOptions): TProjected;
}

export interface ZelavisInterfaceLensRegistry {
  register<TProjected, TOptions = unknown>(
    lens: ZelavisInterfaceLens<TProjected, TOptions>,
  ): ZelavisInterfaceLensRegistry;
  get<TProjected = unknown, TOptions = unknown>(
    id: ZelavisInterfaceLensId,
  ): ZelavisInterfaceLens<TProjected, TOptions> | undefined;
  list(): readonly ZelavisInterfaceLens[];
  project<TProjected = unknown, TOptions = unknown>(
    id: ZelavisInterfaceLensId,
    graph: ZelavisCapabilityGraph,
    options?: TOptions,
  ): TProjected;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Deterministic 64-bit FNV-1a hex digest (runtime-neutral, zero `node:crypto` imports).
 */
export function computeCapabilityGraphRevision(
  resources: readonly ZelavisResourceDescriptor[],
  capabilities: readonly ZelavisCapabilityDescriptor[],
): string {
  const summary = JSON.stringify({ resources, capabilities });
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < summary.length; i += 1) {
    const code = summary.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function isCapabilityVisibleInLens(
  capability: Pick<ZelavisCapabilityDescriptor, "exposure" | "http">,
  lensId: ZelavisInterfaceLensId,
): boolean {
  const exposure = capability.exposure;
  if (!exposure) return true;
  if (exposure.enabled === false) return false;
  const lenses = exposure.lenses;
  if (!lenses) return true;
  if (lenses[lensId] === false) return false;
  if (lensId === "openapi" && lenses[capability.http.style] === false) {
    return false;
  }
  return true;
}

export function isCapabilityPublic(capability: Pick<ZelavisCapabilityDescriptor, "access">): boolean {
  return capability.access === undefined;
}

function extractPathParameters(pathTemplate: string): {
  pathParamNames: string[];
  wildcardParamName?: string;
} {
  const normalized = pathTemplate.replace(/\{([^{}]+)\}/g, ":$1");
  const matches = normalized.match(/[:*]([a-zA-Z0-9_]+)/g) ?? [];
  const pathParamNames: string[] = [];
  let wildcardParamName: string | undefined;
  for (const token of matches) {
    const name = token.slice(1);
    pathParamNames.push(name);
    if (token.startsWith("*")) {
      wildcardParamName = name;
    }
  }
  return {
    pathParamNames,
    ...(wildcardParamName ? { wildcardParamName } : {}),
  };
}

function formatAccessSummary(
  access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[],
  exposure?: ZelavisInterfaceExposurePolicy,
): string | undefined {
  if (exposure?.publicRead) return "Public read access enabled.";
  if (exposure?.publicInvoke) return "Public invocation enabled.";
  if (exposure?.permissions && exposure.permissions.length > 0) {
    return `Permissions: ${exposure.permissions.join(", ")}.`;
  }
  if (!access) return undefined;
  const list = Array.isArray(access) ? access : [access];
  const permissions = new Set<string>();
  const roles = new Set<string>();
  let requiresAuth = false;
  for (const item of list) {
    if (item.authenticated) requiresAuth = true;
    for (const p of item.permissions ?? []) permissions.add(p);
    for (const r of item.roles ?? []) roles.add(r);
  }
  const parts: string[] = [];
  if (permissions.size > 0) parts.push(`Permissions: ${[...permissions].join(", ")}`);
  if (roles.size > 0) parts.push(`Roles: ${[...roles].join(", ")}`);
  if (parts.length === 0 && requiresAuth) parts.push("Requires authentication");
  return parts.length > 0 ? parts.join("; ") : undefined;
}

export function combineCapabilityInputSchema(options: {
  pathParamNames: readonly string[];
  pathParams: Readonly<Record<string, ZelavisRouteParamSchema>>;
  queryParams: Readonly<Record<string, ZelavisRouteParamSchema>>;
  bodySchema?: Readonly<Record<string, unknown>>;
  bodyRequired?: boolean;
  bodyDescription?: string;
  acceptsRawBytes?: boolean;
  openBody?: boolean;
}): ZelavisCapabilityDescriptor["input"]["combinedJsonSchema"] {
  const properties: Record<string, Record<string, unknown>> = {};
  const required = new Set<string>();
  let defs: Record<string, Record<string, unknown>> | undefined;
  let allowAdditional = options.openBody === true;

  for (const paramName of options.pathParamNames) {
    const spec = options.pathParams[paramName];
    properties[paramName] = {
      type: spec?.type ?? "string",
      description: spec?.description ?? `Path parameter \`${paramName}\``,
      ...(spec?.enum ? { enum: [...spec.enum] } : {}),
      ...(spec?.default !== undefined ? { default: spec.default } : {}),
      ...(Array.isArray(spec?.examples) ? { examples: [...spec.examples] } : {}),
    };
    required.add(paramName);
  }

  for (const [queryName, spec] of Object.entries(options.queryParams)) {
    if (Object.hasOwn(properties, queryName)) continue;
    properties[queryName] = {
      type: spec.type,
      ...(spec.description ? { description: spec.description } : {}),
      ...(spec.enum ? { enum: [...spec.enum] } : {}),
      ...(spec.default !== undefined ? { default: spec.default } : {}),
      ...(Array.isArray(spec.examples) ? { examples: [...spec.examples] } : {}),
    };
    if (spec.required) {
      required.add(queryName);
    }
  }

  if (options.acceptsRawBytes) {
    properties.content = {
      type: "string",
      description: "UTF-8 text content to upload (provide either `content` or `contentBase64`).",
    };
    properties.contentBase64 = {
      type: "string",
      description: "Base64-encoded binary content to upload.",
    };
    properties.contentType = {
      type: "string",
      description: "Optional MIME Content-Type header for the uploaded bytes.",
    };
  } else if (options.bodySchema && isPlainObject(options.bodySchema)) {
    const bodySchema = options.bodySchema;
    if (isPlainObject(bodySchema.$defs)) {
      defs = { ...(bodySchema.$defs as Record<string, Record<string, unknown>>) };
    }
    if (bodySchema.type === "object" && isPlainObject(bodySchema.properties)) {
      const bodyProps = bodySchema.properties as Record<string, unknown>;
      const bodyReq = Array.isArray(bodySchema.required)
        ? bodySchema.required.filter((k): k is string => typeof k === "string")
        : [];
      for (const [key, rawProp] of Object.entries(bodyProps)) {
        if (Object.hasOwn(properties, key)) continue;
        if (isPlainObject(rawProp)) {
          properties[key] = { ...rawProp };
        }
      }
      if (options.bodyRequired !== false) {
        for (const reqKey of bodyReq) {
          required.add(reqKey);
        }
      }
      if (bodySchema.additionalProperties === true) {
        allowAdditional = true;
      }
    } else if (bodySchema.type === "object" && bodySchema.properties === undefined) {
      allowAdditional = true;
    } else {
      properties.body = {
        ...bodySchema,
        ...(options.bodyDescription && bodySchema.description === undefined
          ? { description: options.bodyDescription }
          : {}),
      };
      if (options.bodyRequired) {
        required.add("body");
      }
    }
  }

  return {
    type: "object",
    properties,
    ...(required.size > 0 ? { required: [...required] } : {}),
    additionalProperties: allowAdditional,
    ...(options.bodySchema?.type === "object" && Array.isArray(options.bodySchema.oneOf)
      ? { oneOf: options.bodySchema.oneOf }
      : {}),
    ...(defs && Object.keys(defs).length > 0 ? { $defs: defs } : {}),
  };
}

/**
 * Converts a mounted `ZelavisResolvedRoute` into a canonical `ZelavisCapabilityDescriptor`,
 * returning `undefined` when the route is non-tool infrastructure (assets, redirects, wildcards).
 */
export function capabilityFromResolvedRoute(
  resolved: ZelavisResolvedRoute<any>,
  plane: ZelavisCapabilityPlane = "platform",
): ZelavisCapabilityDescriptor | undefined {
  if (isNonToolInfrastructureRoute(resolved)) return undefined;
  const { endpointGroup, route, fullPath } = resolved;
  const spec = route.spec;
  const rawName = spec?.mcp?.name ?? spec?.operationId ?? route.id;
  const name = normalizeMcpToolName(rawName);
  const { pathParamNames } = extractPathParameters(fullPath);
  const pathParams = spec?.pathParams ?? {};
  const queryParams = spec?.queryParams ?? {};
  const acceptsRawBytes =
    route.id === "storage.files.write" ||
    route.id === "storage.uploads.receive" ||
    (route.method === "PUT" && (/\/storage\/files\/\*path$/.test(fullPath) || /\/storage\/uploads\/:[^/]+$/.test(fullPath)));

  const bodySchema = spec?.requestBody?.schema;
  const combinedJsonSchema = combineCapabilityInputSchema({
    pathParamNames,
    pathParams,
    queryParams,
    bodySchema,
    bodyRequired: spec?.requestBody?.required,
    bodyDescription: spec?.requestBody?.description,
    acceptsRawBytes,
    openBody: !acceptsRawBytes && !bodySchema && ["POST", "PUT", "PATCH"].includes(route.method),
  });

  let outputSchema: Record<string, unknown> | undefined;
  if (spec?.responses) {
    for (const status of [200, 201, 202]) {
      const candidate = spec.responses[status]?.schema;
      if (isPlainObject(candidate) && candidate.type === "object") {
        outputSchema = candidate;
        break;
      }
    }
  }

  const originSource: Extract<ZelavisCapabilityOrigin, { kind: "route" }>["source"] =
    endpointGroup.origin.type === "service"
      ? "plugin"
      : endpointGroup.origin.type === "subsystem"
        ? "subsystem"
        : endpointGroup.origin.type === "infrastructure"
          ? "infrastructure"
          : "platform";

  const resource = typeof route.meta?.pluginResource === "string" ? route.meta.pluginResource : undefined;
  const action = typeof route.meta?.pluginAction === "string" ? route.meta.pluginAction : undefined;
  const style: "rest" | "rpc" = resource && action && route.method === "POST" ? "rpc" : "rest";

  const summary = spec?.summary?.trim();
  const detail = spec?.description?.trim();
  const accessNote = formatAccessSummary(route.access);
  const descLines: string[] = [];
  if (summary && detail && detail !== summary) {
    descLines.push(summary, detail);
  } else if (detail) {
    descLines.push(detail);
  } else if (summary) {
    descLines.push(summary);
  }
  const metaLine = [`[${route.method} ${fullPath}]`, accessNote].filter(Boolean).join(" — ");
  descLines.push(metaLine);

  return {
    id: route.id,
    name,
    plane,
    origin: {
      kind: "route",
      source: originSource,
      ...(endpointGroup.origin.type === "service" ? { serviceName: endpointGroup.origin.serviceName } : {}),
    },
    ...(resource ? { resource } : {}),
    ...(action ? { action } : {}),
    ...(spec?.mcp?.title ?? summary ? { title: spec?.mcp?.title ?? summary } : {}),
    ...(summary ? { summary } : {}),
    description: descLines.join("\n\n"),
    ...(spec?.tags ? { tags: spec.tags } : {}),
    http: {
      method: route.method,
      path: fullPath,
      style,
    },
    input: {
      pathParams,
      queryParams,
      ...(bodySchema ? { bodySchema } : {}),
      ...(spec?.requestBody?.required !== undefined ? { bodyRequired: spec.requestBody.required } : {}),
      ...(spec?.requestBody?.description ? { bodyDescription: spec.requestBody.description } : {}),
      ...(acceptsRawBytes ? { acceptsRawBytes: true } : {}),
      combinedJsonSchema,
    },
    ...(outputSchema ? { outputSchema } : {}),
    semantics: {
      readOnly: spec?.mcp?.readOnly ?? (route.method === "GET"),
      destructive: spec?.mcp?.destructive ?? (route.method === "DELETE"),
      idempotent: spec?.mcp?.idempotent ?? (route.method === "GET" || route.method === "PUT" || route.method === "DELETE"),
      openWorld: spec?.mcp?.openWorld ?? false,
    },
    ...(route.access ? { access: route.access } : {}),
  };
}

/**
 * Projects a single `ZelavisCapabilityDescriptor` into a `ZelavisMcpToolDefinition`.
 */
export function projectCapabilityToMcpTool(
  capability: ZelavisCapabilityDescriptor,
): ZelavisMcpToolDefinition {
  const { pathParamNames, wildcardParamName } = extractPathParameters(capability.http.path);
  return {
    name: capability.name,
    ...(capability.title ? { title: capability.title } : {}),
    description: capability.description,
    routeId: capability.id,
    method: capability.http.method,
    pathTemplate: capability.http.path,
    pathParamNames,
    ...(wildcardParamName ? { wildcardParamName } : {}),
    queryParamSpecs: capability.input.queryParams,
    ...(capability.input.acceptsRawBytes ? { acceptsRawBytes: true } : {}),
    hasExplicitBodySchema: Boolean(capability.input.bodySchema || capability.input.acceptsRawBytes),
    inputSchema: capability.input.combinedJsonSchema,
    ...(capability.outputSchema ? { outputSchema: capability.outputSchema } : {}),
    annotations: {
      ...(capability.title ? { title: capability.title } : {}),
      readOnlyHint: capability.semantics.readOnly,
      destructiveHint: capability.semantics.destructive,
      idempotentHint: capability.semantics.idempotent,
      openWorldHint: capability.semantics.openWorld,
    },
    ...(capability.tags ? { tags: capability.tags } : {}),
  };
}

export function projectCapabilitiesToMcpTools(
  capabilities: readonly ZelavisCapabilityDescriptor[],
): readonly ZelavisMcpToolDefinition[] {
  const usedNames = new Set<string>();
  return capabilities.map((capability) => {
    const baseName = normalizeMcpToolName(capability.name);
    let name = baseName;
    for (let index = 2; usedNames.has(name); index += 1) {
      const suffix = `_${index}`;
      name = `${baseName.slice(0, MAX_MCP_TOOL_NAME_LENGTH - suffix.length)}${suffix}`;
    }
    usedNames.add(name);
    return projectCapabilityToMcpTool({ ...capability, name });
  });
}

export interface OpenApiLensOptions {
  readonly title?: string;
  readonly version?: string;
  readonly description?: string;
  readonly serverUrl?: string;
}

/**
 * Projects a `ZelavisCapabilityGraph` into an OpenAPI 3.1.0 specification,
 * embedding domain `ZelavisResourceDescriptor` schemas under `components.schemas`.
 */
export function projectGraphToOpenApi(
  graph: ZelavisCapabilityGraph,
  options: OpenApiLensOptions = {},
): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  const tagSet = new Set<string>();
  const componentSchemas: Record<string, unknown> = {};

  for (const resource of graph.resources) {
    if (resource.exposure?.enabled === false || resource.exposure?.lenses?.openapi === false) continue;
    if (resource.schema) {
      componentSchemas[resource.name] = {
        ...resource.schema,
        ...(resource.description && resource.schema.description === undefined
          ? { description: resource.description }
          : {}),
      };
    }
  }

  for (const cap of graph.capabilities) {
    if (!isCapabilityVisibleInLens(cap, "openapi")) continue;
    const openApiPath = cap.http.path
      .replace(/\*([a-zA-Z0-9_]+)/g, "{$1}")
      .replace(/:([a-zA-Z0-9_]+)/g, "{$1}");
    const methodKey = cap.http.method.toLowerCase();
    const { pathParamNames } = extractPathParameters(cap.http.path);

    const parameters: Record<string, unknown>[] = [];
    for (const pName of pathParamNames) {
      const pSpec = cap.input.pathParams[pName];
      parameters.push({
        name: pName,
        in: "path",
        required: true,
        ...(pSpec?.description ? { description: pSpec.description } : {}),
        schema: {
          type: pSpec?.type ?? "string",
          ...(pSpec?.enum ? { enum: [...pSpec.enum] } : {}),
        },
      });
    }
    for (const [qName, qSpec] of Object.entries(cap.input.queryParams)) {
      parameters.push({
        name: qName,
        in: "query",
        required: Boolean(qSpec.required),
        ...(qSpec.description ? { description: qSpec.description } : {}),
        schema: {
          type: qSpec.type,
          ...(qSpec.enum ? { enum: [...qSpec.enum] } : {}),
          ...(qSpec.default !== undefined ? { default: qSpec.default } : {}),
        },
      });
    }

    for (const tag of cap.tags ?? []) tagSet.add(tag);
    const isPublic = isCapabilityPublic(cap);

    const operation: Record<string, unknown> = {
      operationId: cap.name,
      ...(cap.summary ?? cap.title ? { summary: cap.summary ?? cap.title } : {}),
      description: cap.description,
      ...(cap.tags && cap.tags.length > 0 ? { tags: [...cap.tags] } : {}),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(cap.input.bodySchema
        ? {
            requestBody: {
              required: cap.input.bodyRequired ?? true,
              ...(cap.input.bodyDescription ? { description: cap.input.bodyDescription } : {}),
              content: {
                "application/json": {
                  schema: cap.input.bodySchema,
                },
              },
            },
          }
        : {}),
      responses: {
        "200": {
          description: cap.summary ?? "Successful response",
          ...(cap.outputSchema
            ? {
                content: {
                  "application/json": {
                    schema: cap.outputSchema,
                  },
                },
              }
            : {}),
        },
      },
      ...(!isPublic ? { security: [{ bearerAuth: [] }] } : {}),
    };

    if (!paths[openApiPath]) paths[openApiPath] = {};
    paths[openApiPath]![methodKey] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: options.title ?? (graph.projectId ? `Zelavis App API (${graph.projectId})` : "Zelavis App API"),
      version: options.version ?? "v1",
      description:
        options.description ??
        "Auto-generated OpenAPI 3.1 specification projected from the Zelavis Capability & Resource Graph.",
    },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    ...(tagSet.size > 0 ? { tags: [...tagSet].sort().map((name) => ({ name })) } : {}),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      ...(Object.keys(componentSchemas).length > 0 ? { schemas: componentSchemas } : {}),
    },
  };
}

/**
 * Projects a `ZelavisCapabilityGraph` into the wire discovery manifest consumed
 * by `client.app(...)` and `zelavis app`.
 */
export function projectGraphToManifest(
  graph: ZelavisCapabilityGraph,
): ZelavisAppCapabilityManifest {
  return {
    format: "zelavis.app-capabilities",
    version: 1,
    ...(graph.projectId ? { projectId: graph.projectId } : {}),
    tenantId: graph.tenantId ?? "app",
    revision: graph.revision,
    resources: graph.resources.filter((r) => r.exposure?.enabled !== false),
    capabilities: graph.capabilities
      .filter((c) => isCapabilityVisibleInLens(c, "sdk") || isCapabilityVisibleInLens(c, "cli"))
      .map((c) => ({
        id: c.id,
        name: c.name,
        origin: c.origin,
        ...(c.resource ? { resource: c.resource } : {}),
        ...(c.action ? { action: c.action } : {}),
        ...(c.title ? { title: c.title } : {}),
        ...(c.summary ? { summary: c.summary } : {}),
        description: c.description,
        ...(c.tags ? { tags: c.tags } : {}),
        method: c.http.method,
        path: c.http.path,
        style: c.http.style,
        inputSchema: c.input.combinedJsonSchema,
        ...(c.outputSchema ? { outputSchema: c.outputSchema } : {}),
        semantics: c.semantics,
        public: isCapabilityPublic(c),
      })),
  };
}

function quoteTsKey(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value)
    ? value
    : JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function jsonSchemaToTsType(schema: Readonly<Record<string, unknown>> | undefined, depth = 0): string {
  if (!schema || depth > 8) return "unknown";
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  }
  const type = schema.type;
  if (type === "string") return "string";
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  if (type === "null") return "null";
  if (type === "array") {
    const items = isPlainObject(schema.items) ? jsonSchemaToTsType(schema.items, depth + 1) : "unknown";
    return `ReadonlyArray<${items}>`;
  }
  if (type === "object") {
    const props = isPlainObject(schema.properties) ? (schema.properties as Record<string, unknown>) : undefined;
    if (!props || Object.keys(props).length === 0) {
      return "Readonly<Record<string, unknown>>";
    }
    const reqSet = new Set<string>(
      Array.isArray(schema.required)
        ? schema.required.filter((k): k is string => typeof k === "string")
        : [],
    );
    const fields = Object.entries(props).map(([key, rawProp]) => {
      const propObj = isPlainObject(rawProp) ? rawProp : undefined;
      const opt = reqSet.has(key) ? "" : "?";
      return `readonly ${quoteTsKey(key)}${opt}: ${jsonSchemaToTsType(propObj, depth + 1)};`;
    });
    return `{ ${fields.join(" ")} }`;
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return schema.anyOf
      .map((member) => (isPlainObject(member) ? jsonSchemaToTsType(member, depth + 1) : "unknown"))
      .join(" | ");
  }
  return "unknown";
}

/**
 * Projects a `ZelavisCapabilityGraph` into standalone `.d.ts` TypeScript declarations
 * covering active Collections (including Data-Lens methods) and App Workloads/Entities.
 */
export function projectGraphToTypeScript(
  graph: ZelavisCapabilityGraph,
): ZelavisGeneratedAppTypes {
  const lines: string[] = [
    `// Auto-generated from Zelavis Capability Graph (revision ${graph.revision}).`,
    `// Zero runtime imports — safe to commit directly into application source.`,
    `export type JsonValue = null | boolean | number | string | ReadonlyArray<JsonValue> | { readonly [key: string]: JsonValue };`,
    `export interface FileReference { readonly kind: "file"; readonly path: string; readonly href: string; readonly metadataHref: string; readonly size?: number; readonly updatedAt?: string; readonly contentType?: string; readonly metadata?: Readonly<Record<string, string>>; readonly checksum?: string; }`,
    `export type Position = readonly [number, number];`,
    `export type GeometryValue = { readonly type: "Point"; readonly coordinates: Position } | { readonly type: "LineString"; readonly coordinates: ReadonlyArray<Position> } | { readonly type: "Polygon" | "MultiLineString"; readonly coordinates: ReadonlyArray<ReadonlyArray<Position>> } | { readonly type: "MultiPolygon"; readonly coordinates: ReadonlyArray<ReadonlyArray<ReadonlyArray<Position>>> };`,
    `export interface ZelavisDocument<T> { readonly id: string; readonly collection: string; readonly data: T; readonly version: number; readonly createdAt: string; readonly updatedAt: string; }`,
    ``,
  ];

  const collections = graph.resources.filter(
    (r) => r.kind === "collection" && isCapabilityVisibleInLens({ exposure: r.exposure, http: { method: "GET", path: "", style: "rest" } }, "typescript"),
  );

  lines.push(`export interface ZelavisAppCollections {`);
  for (const col of collections) {
    const tsShape = col.typescriptType ?? jsonSchemaToTsType(col.schema);
    lines.push(`  readonly ${quoteTsKey(col.name)}: ${tsShape};`);
  }
  lines.push(`}`);
  lines.push(``);

  // Per-collection client methods (including only Data Lenses actually active on each collection!)
  lines.push(`export interface ZelavisTypedCollectionsClient {`);
  for (const col of collections) {
    const colCaps = graph.capabilities.filter(
      (c) => c.origin.kind === "collection" && c.origin.collection === col.name &&
        isCapabilityVisibleInLens(c, "typescript") && isCapabilityVisibleInLens(c, "sdk"),
    );
    lines.push(`  readonly ${quoteTsKey(col.name)}: {`);
    for (const cap of colCaps) {
      if (!cap.action) continue;
      const inType = cap.typescript?.inputType ?? jsonSchemaToTsType(cap.input.combinedJsonSchema);
      const outType = cap.typescript?.outputType ?? (cap.outputSchema ? jsonSchemaToTsType(cap.outputSchema) : "unknown");
      const docComment = cap.summary ? `    /** ${cap.summary.replace(/\*\//g, "* /")} */\n` : "";
      lines.push(`${docComment}    ${quoteTsKey(cap.action)}(input${cap.input.combinedJsonSchema.required?.length ? "" : "?"}: ${inType}): Promise<${outType}>;`);
    }
    lines.push(`  };`);
  }
  lines.push(`}`);
  lines.push(``);

  // Workload client methods grouped by workload family (`functions`, `jobs`, `entities`, `schedules`)
  const workloadCaps = graph.capabilities.filter(
    (c) => c.origin.kind === "workload" &&
      isCapabilityVisibleInLens(c, "typescript") && isCapabilityVisibleInLens(c, "sdk"),
  );
  const fnCaps = workloadCaps.filter((c) => c.origin.kind === "workload" && c.origin.workloadType === "function");
  const jobCaps = workloadCaps.filter((c) => c.origin.kind === "workload" && c.origin.workloadType === "job");
  const entityNames = [
    ...new Set(
      workloadCaps
        .filter((c) => c.origin.kind === "workload" && c.origin.workloadType === "entity")
        .map((c) => (c.origin.kind === "workload" ? c.origin.workloadName : "")),
    ),
  ].filter(Boolean);

  lines.push(`export interface ZelavisTypedWorkloadsClient {`);
  lines.push(`  readonly functions: {`);
  for (const cap of fnCaps) {
    const wName = cap.origin.kind === "workload" ? cap.origin.workloadName : cap.name;
    const inType = cap.typescript?.inputType ?? jsonSchemaToTsType(cap.input.combinedJsonSchema);
    const outType = cap.typescript?.outputType ?? (cap.outputSchema ? jsonSchemaToTsType(cap.outputSchema) : "unknown");
    lines.push(`    ${quoteTsKey(wName)}(input${cap.input.combinedJsonSchema.required?.length ? "" : "?"}: ${inType}): Promise<${outType}>;`);
  }
  lines.push(`  };`);
  lines.push(`  readonly jobs: {`);
  for (const cap of jobCaps) {
    const wName = cap.origin.kind === "workload" ? cap.origin.workloadName : cap.name;
    const inType = cap.typescript?.inputType ?? jsonSchemaToTsType(cap.input.combinedJsonSchema);
    lines.push(`    ${quoteTsKey(wName)}(input${cap.input.combinedJsonSchema.required?.length ? "" : "?"}: ${inType}): Promise<{ readonly message: unknown; readonly duplicate: boolean }>;`);
  }
  lines.push(`  };`);
  lines.push(`  readonly entities: {`);
  for (const eName of entityNames) {
    lines.push(`    ${quoteTsKey(eName)}(entityId: string): {`);
    const entityCaps = workloadCaps.filter((cap) =>
      cap.origin.kind === "workload" && cap.origin.workloadType === "entity" && cap.origin.workloadName === eName,
    );
    if (entityCaps.some((cap) => cap.action === "send" && cap.origin.kind === "workload" && !cap.origin.messageTag)) {
      lines.push(`      send(input?: { readonly tag?: string; readonly payload?: Readonly<Record<string, unknown>>; readonly primaryKey?: string; readonly deliverAt?: string }): Promise<unknown>;`);
    }
    const messages = entityCaps.filter((cap) => cap.origin.kind === "workload" && cap.origin.messageTag !== undefined);
    if (messages.length) {
      lines.push(`      readonly messages: {`);
      for (const cap of messages) {
        if (cap.origin.kind !== "workload" || !cap.origin.messageTag) continue;
        lines.push(`        ${quoteTsKey(cap.origin.messageTag)}(input: ${jsonSchemaToTsType(cap.input.bodySchema)}): Promise<unknown>;`);
      }
      lines.push(`      };`);
    }
    if (entityCaps.some((cap) => cap.action === "state")) lines.push(`      state(): Promise<unknown>;`);
    lines.push(`    };`);
  }
  lines.push(`  };`);
  lines.push(`  readonly schedules: {`);
  for (const cap of workloadCaps) {
    if (cap.origin.kind === "workload" && cap.origin.workloadType === "schedule") {
      lines.push(`    readonly ${quoteTsKey(cap.origin.workloadName)}: { trigger(): Promise<unknown> };`);
    }
  }
  lines.push(`  };`);
  lines.push(`}`);
  lines.push(``);
  lines.push(`export interface ZelavisTypedAppClient {`);
  lines.push(`  readonly collections: ZelavisTypedCollectionsClient;`);
  lines.push(`  readonly workloads: ZelavisTypedWorkloadsClient;`);
  lines.push(`}`);

  return {
    filename: "zelavis-app.d.ts",
    revision: graph.revision,
    source: `${lines.join("\n")}\n`,
  };
}

export const openapiInterfaceLens: ZelavisInterfaceLens<Record<string, unknown>, OpenApiLensOptions> = {
  id: "openapi",
  description: "Projects the Capability & Resource Graph into an OpenAPI 3.1.0 specification.",
  project: projectGraphToOpenApi,
};

export const mcpInterfaceLens: ZelavisInterfaceLens<readonly ZelavisMcpToolDefinition[]> = {
  id: "mcp",
  description: "Projects the Capability Graph into Model Context Protocol (MCP) tool definitions.",
  project: (graph) => projectCapabilitiesToMcpTools(
    graph.capabilities.filter((cap) => isCapabilityVisibleInLens(cap, "mcp")),
  ),
};

export const sdkInterfaceLens: ZelavisInterfaceLens<ZelavisAppCapabilityManifest> = {
  id: "sdk",
  description: "Projects the Capability Graph into the dynamic JS SDK & CLI discovery manifest.",
  project: projectGraphToManifest,
};

export const typescriptInterfaceLens: ZelavisInterfaceLens<ZelavisGeneratedAppTypes> = {
  id: "typescript",
  description: "Projects the Capability & Resource Graph into standalone TypeScript (.d.ts) declarations.",
  project: projectGraphToTypeScript,
};

/**
 * Creates a pluggable Interface Lens registry pre-populated with Zelavis's
 * first-class lenses (`openapi`, `mcp`, `sdk`, `typescript`) and open to custom
 * lenses (such as `graphql`, `jsonrpc`, or `soap`).
 */
export function createInterfaceLensRegistry(
  extraLenses: readonly ZelavisInterfaceLens<any, any>[] = [],
): ZelavisInterfaceLensRegistry {
  const lenses = new Map<string, ZelavisInterfaceLens<any, any>>([
    [openapiInterfaceLens.id, openapiInterfaceLens],
    [mcpInterfaceLens.id, mcpInterfaceLens],
    [sdkInterfaceLens.id, sdkInterfaceLens],
    [typescriptInterfaceLens.id, typescriptInterfaceLens],
    [graphqlInterfaceLens.id, graphqlInterfaceLens],
    [soapInterfaceLens.id, soapInterfaceLens],
    [jsonRpcInterfaceLens.id, jsonRpcInterfaceLens],
    [odataInterfaceLens.id, odataInterfaceLens],
    [connectInterfaceLens.id, connectInterfaceLens],
  ]);
  for (const lens of extraLenses) {
    lenses.set(lens.id, lens);
  }
  const api: ZelavisInterfaceLensRegistry = {
    register(lens) {
      lenses.set(lens.id, lens);
      return api;
    },
    get(id) {
      return lenses.get(id);
    },
    list() {
      return [...lenses.values()];
    },
    project(id, graph, options) {
      const lens = lenses.get(id);
      if (!lens) {
        throw new Error(`Interface lens "${id}" is not registered.`);
      }
      return lens.project(graph, options);
    },
  };
  return api;
}

export interface BuildCapabilityGraphOptions<TContext = unknown> {
  readonly plane: ZelavisCapabilityPlane;
  readonly projectId?: string;
  readonly tenantId?: string;
  readonly producers: readonly ZelavisCapabilityProducer<TContext>[];
  readonly context: TContext;
}

/**
 * Runs all registered `ZelavisCapabilityProducer` instances in bounded parallel,
 * deduplicates tool names deterministically, and returns an immutable
 * `ZelavisCapabilityGraph` with a content-derived `revision`.
 */
export function buildCapabilityGraph<TContext = unknown>(
  options: BuildCapabilityGraphOptions<TContext>,
): Promise<ZelavisCapabilityGraph> {
  return present(
    Effect.gen(function* () {
      const outputs = yield* Effect.forEach(
        options.producers,
        (producer) => integration(() => Promise.resolve(producer.produce(options.context))),
        { concurrency: 4 },
      );

      const resources: ZelavisResourceDescriptor[] = [];
      const seenResources = new Set<string>();
      const capabilities: ZelavisCapabilityDescriptor[] = [];
      const usedNames = new Set<string>();

      for (const output of outputs) {
        for (const resource of output.resources ?? []) {
          if (seenResources.has(resource.id)) continue;
          seenResources.add(resource.id);
          resources.push(resource);
        }
        for (const rawCap of output.capabilities) {
          let name = normalizeMcpToolName(rawCap.name);
          if (usedNames.has(name)) {
            let suffix = 2;
            while (usedNames.has(`${name.slice(0, MAX_MCP_TOOL_NAME_LENGTH - 4)}_${suffix}`)) {
              suffix += 1;
            }
            name = `${name.slice(0, MAX_MCP_TOOL_NAME_LENGTH - 4)}_${suffix}`;
          }
          usedNames.add(name);
          capabilities.push(name === rawCap.name ? rawCap : { ...rawCap, name });
        }
      }

      const revision = computeCapabilityGraphRevision(resources, capabilities);
      return {
        format: "zelavis.capability-graph" as const,
        version: 1 as const,
        plane: options.plane,
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.tenantId ? { tenantId: options.tenantId } : {}),
        revision,
        resources,
        capabilities,
      };
    }),
  );
}
