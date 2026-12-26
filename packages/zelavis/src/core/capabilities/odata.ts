import { trimTrailing } from "../trim.js";
import * as Effect from "effect/Effect";
import { evaluate, integration, present, unwrapFailure } from "../runtime/effect-boundary.js";
import { normalizeLensSelectFields, type ZelavisLensProjection, type ZelavisLensRelationInclude } from "./lens-kernel.js";
import { isCapabilityVisibleInLens, type ZelavisInterfaceLens } from "./registry.js";
import { escapeXmlText } from "./soap.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
  ZelavisResourceDescriptor,
} from "./types.js";

/**
 * Runtime-neutral, zero-dependency OData v4 Interface Lens.
 *
 * Projects any `ZelavisCapabilityGraph` into:
 * 1. An OData v4 Service Document (`GET /app/odata`).
 * 2. An OData v4 CSDL XML Metadata Document (`GET /app/odata/$metadata`)
 *    mapping collections -> `EntityType` / `EntitySet`, fields -> EDM `Property`,
 *    and `ReferenceField` edges -> `NavigationProperty`.
 * 3. A bounded OData v4 system query option compiler (`$select`, `$filter`,
 *    `$orderby`, `$top`, `$skip`, `$count`, `$expand`) that pushes field
 *    projections, filters, ordering, and batched relation expansion directly
 *    through `zelavis/db` via the unified lens execution kernel.
 */

export const ODATA_VERSION = "4.0";
export const MAX_ODATA_FILTER_LENGTH = 4096;
export const MAX_ODATA_FILTER_CLAUSES = 32;

export interface ODataEntitySetInfo {
  readonly name: string;
  readonly entityTypeName: string;
  readonly resource: ZelavisResourceDescriptor;
  readonly listCapability?: ZelavisCapabilityDescriptor;
  readonly queryCapability?: ZelavisCapabilityDescriptor;
  readonly getCapability?: ZelavisCapabilityDescriptor;
  readonly createCapability?: ZelavisCapabilityDescriptor;
  readonly updateCapability?: ZelavisCapabilityDescriptor;
  readonly deleteCapability?: ZelavisCapabilityDescriptor;
}

export interface ODataProjectionOptions {
  readonly namespace?: string;
  readonly serviceRootUrl?: string;
}

export interface ODataProjection {
  readonly revision: string;
  readonly namespace: string;
  readonly serviceRootUrl: string;
  readonly serviceDocument: Readonly<Record<string, unknown>>;
  readonly metadataXml: string;
  readonly entitySets: ReadonlyMap<string, ODataEntitySetInfo>;
}

export interface ODataExecutionResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface ExecuteODataOptions {
  readonly projection: ODataProjection;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly entitySet: string;
  readonly entityId?: string;
  readonly query: URLSearchParams;
  readonly body?: unknown;
  readonly invokeCapability: (
    capability: ZelavisCapabilityDescriptor,
    args: Record<string, unknown>,
    projection?: ZelavisLensProjection,
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPascalIdentifier(raw: string): string {
  const parts = raw
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "Entity";
  const joined = parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("");
  return /^[A-Za-z_]/.test(joined) ? joined : `E${joined}`;
}

function jsonSchemaPropToEdmType(prop: Record<string, unknown> | undefined): string {
  if (!prop) return "Edm.String";
  if (prop.type === "string") {
    if (prop.format === "date-time") return "Edm.DateTimeOffset";
    return "Edm.String";
  }
  if (prop.type === "integer") return "Edm.Int64";
  if (prop.type === "number") return "Edm.Double";
  if (prop.type === "boolean") return "Edm.Boolean";
  if (prop.type === "array") {
    const item = isPlainRecord(prop.items) ? prop.items : undefined;
    return `Collection(${jsonSchemaPropToEdmType(item)})`;
  }
  return "Edm.String";
}

/**
 * Projects a `ZelavisCapabilityGraph` into an OData v4 Service Document,
 * CSDL v4 `$metadata` XML, and entity-set dispatch table.
 */
export function projectGraphToOData(
  graph: ZelavisCapabilityGraph,
  options: ODataProjectionOptions = {},
): ODataProjection {
  const namespace = options.namespace ?? "Zelavis.App";
  const serviceRootUrl = trimTrailing(options.serviceRootUrl ?? "/zelavis/api/v1/app/odata", "/");
  const entitySets = new Map<string, ODataEntitySetInfo>();

  const visibleCaps = graph.capabilities.filter((cap) => isCapabilityVisibleInLens(cap, "odata"));
  const capsByCollection = new Map<string, Map<string, ZelavisCapabilityDescriptor>>();
  for (const cap of visibleCaps) {
    if (cap.origin.kind !== "collection" || !cap.action) continue;
    let map = capsByCollection.get(cap.origin.collection);
    if (!map) {
      map = new Map();
      capsByCollection.set(cap.origin.collection, map);
    }
    map.set(cap.action, cap);
  }

  for (const resource of graph.resources) {
    if (resource.kind !== "collection") continue;
    if (!isCapabilityVisibleInLens({ exposure: resource.exposure, http: { method: "GET", path: "", style: "rest" } }, "odata")) {
      continue;
    }
    const actions = capsByCollection.get(resource.name);
    if (!actions || actions.size === 0) continue;
    entitySets.set(resource.name, {
      name: resource.name,
      entityTypeName: toPascalIdentifier(resource.name),
      resource,
      listCapability: actions.get("list"),
      queryCapability: actions.get("query"),
      getCapability: actions.get("get"),
      createCapability: actions.get("create"),
      updateCapability: actions.get("update"),
      deleteCapability: actions.get("delete"),
    });
  }

  const serviceDocument = {
    "@odata.context": `${serviceRootUrl}/$metadata`,
    value: [...entitySets.values()].map((es) => ({
      name: es.name,
      kind: "EntitySet",
      url: es.name,
    })),
  };

  const entityTypeXml: string[] = [];
  const entitySetXml: string[] = [];

  for (const es of entitySets.values()) {
    const props = isPlainRecord(es.resource.schema?.properties)
      ? (es.resource.schema!.properties as Record<string, unknown>)
      : {};
    const reqSet = new Set(
      Array.isArray(es.resource.schema?.required)
        ? es.resource.schema!.required.filter((k): k is string => typeof k === "string")
        : [],
    );
    const propLines: string[] = [
      `        <Key><PropertyRef Name="_id"/></Key>`,
      `        <Property Name="_id" Type="Edm.String" Nullable="false"/>`,
      `        <Property Name="_collection" Type="Edm.String" Nullable="false"/>`,
      `        <Property Name="_version" Type="Edm.Int64" Nullable="false"/>`,
      `        <Property Name="_createdAt" Type="Edm.DateTimeOffset" Nullable="false"/>`,
      `        <Property Name="_updatedAt" Type="Edm.DateTimeOffset" Nullable="false"/>`,
    ];
    for (const [fieldName, rawProp] of Object.entries(props)) {
      const propObj = isPlainRecord(rawProp) ? rawProp : undefined;
      const edmType = jsonSchemaPropToEdmType(propObj);
      const nullable = reqSet.has(fieldName) ? "false" : "true";
      propLines.push(
        `        <Property Name="${escapeXmlText(fieldName)}" Type="${escapeXmlText(edmType)}" Nullable="${nullable}"/>`,
      );
    }
    const navBindings: string[] = [];
    for (const edge of es.resource.dataLenses?.edges ?? []) {
      const target = entitySets.get(edge.targetCollection);
      if (!target) continue;
      propLines.push(
        `        <NavigationProperty Name="${escapeXmlText(edge.name)}" Type="${escapeXmlText(namespace)}.${escapeXmlText(target.entityTypeName)}"/>`,
      );
      navBindings.push(
        `          <NavigationPropertyBinding Path="${escapeXmlText(edge.name)}" Target="${escapeXmlText(target.name)}"/>`,
      );
    }

    entityTypeXml.push(
      `      <EntityType Name="${escapeXmlText(es.entityTypeName)}">\n${propLines.join("\n")}\n      </EntityType>`,
    );
    if (navBindings.length > 0) {
      entitySetXml.push(
        `        <EntitySet Name="${escapeXmlText(es.name)}" EntityType="${escapeXmlText(namespace)}.${escapeXmlText(es.entityTypeName)}">\n${navBindings.join("\n")}\n        </EntitySet>`,
      );
    } else {
      entitySetXml.push(
        `        <EntitySet Name="${escapeXmlText(es.name)}" EntityType="${escapeXmlText(namespace)}.${escapeXmlText(es.entityTypeName)}"/>`,
      );
    }
  }

  const metadataXml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">`,
    `  <edmx:DataServices>`,
    `    <Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="${escapeXmlText(namespace)}">`,
    ...entityTypeXml,
    `      <EntityContainer Name="Container">`,
    ...entitySetXml,
    `      </EntityContainer>`,
    `    </Schema>`,
    `  </edmx:DataServices>`,
    `</edmx:Edmx>`,
    "",
  ].join("\n");

  return {
    revision: graph.revision,
    namespace,
    serviceRootUrl,
    serviceDocument,
    metadataXml,
    entitySets,
  };
}

export const odataInterfaceLens: ZelavisInterfaceLens<ODataProjection, ODataProjectionOptions> = {
  id: "odata",
  description: "Projects the Capability Graph into an OData v4 Service Document, CSDL $metadata XML, and query/CRUD handlers.",
  project: projectGraphToOData,
};

// ---------------------------------------------------------------------------
// Bounded OData v4 System Query Option Parsers ($filter, $orderby, $expand)
// ---------------------------------------------------------------------------

function parseODataLiteral(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (trimmed === "null") return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  const num = Number(trimmed);
  if (trimmed.length > 0 && Number.isFinite(num)) return num;
  throw new Error(`Unsupported OData literal value: "${trimmed}".`);
}

function splitODataTopLevelAnd(expr: string): string[] {
  const parts: string[] = [];
  let inQuote = false;
  let depth = 0;
  let start = 0;

  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]!;
    if (ch === "'") {
      if (inQuote && expr[i + 1] === "'") {
        i += 1;
        continue;
      }
      inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\s/.test(ch)) {
      const rest = expr.slice(i);
      const match = /^\s+and\s+/i.exec(rest);
      if (match) {
        parts.push(expr.slice(start, i).trim());
        i += match[0].length - 1;
        start = i + 1;
      }
    }
  }
  const tail = expr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Compiles a bounded OData v4 `$filter` expression into `zelavis/db` `DocumentFilter[]`.
 * Supports `eq`, `ne`, `gt`, `ge`, `lt`, `le`, `and`, `contains(field,'val')`,
 * `startswith(field,'val')`, and `endswith(field,'val')`.
 */
export function parseODataFilter(rawFilter: string): readonly Record<string, unknown>[] {
  if (rawFilter.length > MAX_ODATA_FILTER_LENGTH) {
    throw new Error(`OData $filter exceeds maximum length (${MAX_ODATA_FILTER_LENGTH} characters).`);
  }
  const clauses = splitODataTopLevelAnd(rawFilter.trim());
  if (clauses.length > MAX_ODATA_FILTER_CLAUSES) {
    throw new Error(`OData $filter exceeds maximum clause count (${MAX_ODATA_FILTER_CLAUSES}).`);
  }
  const filters: Record<string, unknown>[] = [];
  for (let clause of clauses) {
    while (clause.startsWith("(") && clause.endsWith(")")) {
      clause = clause.slice(1, -1).trim();
    }
    const fnMatch = /^(contains|startswith|endswith)\(\s*([A-Za-z_][A-Za-z0-9_./-]*)\s*,\s*('(?:[^']|'')*')\s*\)$/i.exec(clause);
    if (fnMatch) {
      const fnName = fnMatch[1]!.toLowerCase();
      const fieldPath = fnMatch[2]!.replace(/\//g, ".");
      const value = parseODataLiteral(fnMatch[3]!);
      const op = fnName === "startswith" ? "startsWith" : fnName === "endswith" ? "endsWith" : "contains";
      filters.push({ path: fieldPath, op, value });
      continue;
    }

    const cmpMatch = /^([A-Za-z_][A-Za-z0-9_./-]*)\s+(eq|ne|gt|ge|lt|le)\s+(.+)$/i.exec(clause);
    if (cmpMatch) {
      const fieldPath = cmpMatch[1]!.replace(/\//g, ".");
      const odataOp = cmpMatch[2]!.toLowerCase();
      const opMap: Record<string, string> = {
        eq: "eq",
        ne: "neq",
        gt: "gt",
        ge: "gte",
        lt: "lt",
        le: "lte",
      };
      const value = parseODataLiteral(cmpMatch[3]!);
      filters.push({ path: fieldPath, op: opMap[odataOp]!, value });
      continue;
    }

    throw new Error(`Unsupported OData $filter clause: "${clause}".`);
  }
  return filters;
}

export function parseODataOrderBy(
  rawOrderBy: string | null,
): readonly { readonly path: string; readonly direction: "asc" | "desc" }[] | undefined {
  if (!rawOrderBy || !rawOrderBy.trim()) return undefined;
  const out: { readonly path: string; readonly direction: "asc" | "desc" }[] = [];
  for (const part of rawOrderBy.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const field = tokens[0]!.replace(/\//g, ".");
    const dirRaw = (tokens[1] ?? "asc").toLowerCase();
    if (dirRaw !== "asc" && dirRaw !== "desc") {
      throw new Error(`Invalid OData $orderby direction "${tokens[1]}" for field "${field}".`);
    }
    out.push({ path: field, direction: dirRaw });
  }
  return out.length > 0 ? out : undefined;
}

export function parseODataExpand(rawExpand: string | null): readonly ZelavisLensRelationInclude[] | undefined {
  if (!rawExpand || !rawExpand.trim()) return undefined;
  const includes: ZelavisLensRelationInclude[] = [];
  for (const part of rawExpand.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const paren = /^([A-Za-z_][A-Za-z0-9_-]*)\(\s*\$select=([^)]+)\)$/.exec(trimmed);
    if (paren) {
      const fields = normalizeLensSelectFields(paren[2]!.split(";").join(",").split(","));
      includes.push({ edge: paren[1]!, ...(fields ? { fields } : {}) });
    } else if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed)) {
      includes.push({ edge: trimmed });
    }
  }
  return includes.length > 0 ? includes : undefined;
}

/**
 * Parses an OData entity path segment such as `orders('ord-1')` or `orders/ord-1`
 * into `{ entitySet, entityId? }`.
 */
export function parseODataEntitySegment(segment: string): { readonly entitySet: string; readonly entityId?: string } {
  const match = /^([^(]+)\((['"]?)([^)'"]+)\2\)$/.exec(segment);
  if (match) {
    return { entitySet: match[1]!, entityId: match[3]! };
  }
  return { entitySet: segment };
}

function odataError(status: number, code: string, message: string): ODataExecutionResponse {
  return {
    status,
    headers: {
      "content-type": "application/json; odata.metadata=minimal",
      "odata-version": ODATA_VERSION,
      "cache-control": "no-store",
    },
    body: {
      error: {
        code,
        message,
      },
    },
  };
}

function projectRowWithExpandedRelations(
  doc: Record<string, unknown>,
  expandedEdges: readonly string[],
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (doc.id !== undefined) row._id = doc.id;
  if (doc.collection !== undefined) row._collection = doc.collection;
  if (doc.version !== undefined) row._version = doc.version;
  if (doc.createdAt !== undefined) row._createdAt = doc.createdAt;
  if (doc.updatedAt !== undefined) row._updatedAt = doc.updatedAt;
  if (isPlainRecord(doc.data)) {
    for (const [k, v] of Object.entries(doc.data)) {
      row[k] = v;
    }
  } else {
    for (const [k, v] of Object.entries(doc)) {
      if (!expandedEdges.includes(k)) row[k] = v;
    }
  }
  for (const edge of expandedEdges) {
    const val = doc[edge];
    if (Array.isArray(val)) {
      row[edge] = val.map((item) => (isPlainRecord(item) ? projectRowWithExpandedRelations(item, []) : item));
    } else if (isPlainRecord(val)) {
      row[edge] = projectRowWithExpandedRelations(val, []);
    } else if (val === null) {
      row[edge] = null;
    }
  }
  return row;
}

/**
 * Executes an OData v4 entity-set or single-entity request against a projected
 * `ODataProjection`, compiling system query options directly into the unified
 * lens execution kernel.
 */
export function executeODataRequest(options: ExecuteODataOptions): Promise<ODataExecutionResponse> {
  return present(
    Effect.gen(function* () {
      const es = options.projection.entitySets.get(options.entitySet);
      if (!es) {
        return odataError(404, "NotFound", `OData EntitySet "${options.entitySet}" was not found.`);
      }

      const baseHeaders = {
        "content-type": "application/json; odata.metadata=minimal",
        "odata-version": ODATA_VERSION,
        "cache-control": "no-store",
      };

      const rawSelect = options.query.get("$select");
      const selectFields = rawSelect
        ? normalizeLensSelectFields(
            rawSelect
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0 && !s.startsWith("_")),
          )
        : undefined;
      const expand = parseODataExpand(options.query.get("$expand"));
      const expandedEdgeNames = (expand ?? []).map((inc) => inc.edge);

      // GET single entity
      if (options.method === "GET" && options.entityId) {
        const cap = es.getCapability;
        if (!cap) return odataError(405, "MethodNotAllowed", `Reading single entities is disabled on "${es.name}".`);
        const res = yield* Effect.result(
          integration(() =>
            options.invokeCapability(
              cap,
              { id: options.entityId },
              {
                ...(selectFields ? { fields: selectFields } : {}),
                ...(expand ? { include: expand } : {}),
                format: "document",
              },
            ),
          ),
        );
        if (res._tag === "Failure") {
          const err = unwrapFailure(res.failure);
          return odataError(500, "InternalError", err instanceof Error ? err.message : "OData read failed.");
        }
        if (res.success.status >= 400) {
          const msg = isPlainRecord(res.success.body) && typeof res.success.body.error === "string"
            ? res.success.body.error
            : `OData read failed (${res.success.status}).`;
          return odataError(res.success.status, "RequestFailed", msg);
        }
        const entity = isPlainRecord(res.success.body)
          ? projectRowWithExpandedRelations(res.success.body, expandedEdgeNames)
          : res.success.body;
        return {
          status: 200,
          headers: baseHeaders,
          body: {
            "@odata.context": `${options.projection.serviceRootUrl}/$metadata#${encodeURIComponent(es.name)}/$entity`,
            ...(isPlainRecord(entity) ? entity : { value: entity }),
          },
        };
      }

      // GET entity set (query/list)
      if (options.method === "GET") {
        const parsedQuery = yield* Effect.result(
          evaluate(() => {
            const rawFilter = options.query.get("$filter");
            const where = rawFilter && rawFilter.trim() ? parseODataFilter(rawFilter) : undefined;
            const orderBy = parseODataOrderBy(options.query.get("$orderby"));
            const rawTop = options.query.get("$top");
            const top = rawTop !== null ? Math.min(500, Math.max(1, Number.parseInt(rawTop, 10) || 50)) : 50;
            const rawSkip = options.query.get("$skip");
            const skip = rawSkip !== null ? Math.max(0, Number.parseInt(rawSkip, 10) || 0) : undefined;
            const wantCount = options.query.get("$count")?.toLowerCase() === "true";
            return { where, orderBy, top, skip, wantCount };
          }),
        );
        if (parsedQuery._tag === "Failure") {
          const err = unwrapFailure(parsedQuery.failure);
          return odataError(400, "BadRequest", err instanceof Error ? err.message : "Invalid OData query.");
        }
        const { where, orderBy, top, skip, wantCount } = parsedQuery.success;
        const useQueryCap = Boolean(where && where.length > 0) || Boolean(orderBy && orderBy.length > 1);
        const cap = useQueryCap ? (es.queryCapability ?? es.listCapability) : (es.listCapability ?? es.queryCapability);
        if (!cap) return odataError(405, "MethodNotAllowed", `Listing entities is disabled on "${es.name}".`);

        const args: Record<string, unknown> =
          cap.action === "query"
            ? {
                ...(where && where.length > 0 ? { where } : {}),
                ...(orderBy ? { orderBy } : {}),
                limit: top,
                ...(skip !== undefined ? { offset: skip } : {}),
              }
            : {
                limit: top,
                ...(skip !== undefined ? { offset: skip } : {}),
                ...(orderBy && orderBy[0] ? { orderBy: orderBy[0].path, direction: orderBy[0].direction } : {}),
              };

        const res = yield* Effect.result(
          integration(() =>
            options.invokeCapability(cap, args, {
              ...(selectFields ? { fields: selectFields } : {}),
              ...(expand ? { include: expand } : {}),
              format: "document",
            }),
          ),
        );
        if (res._tag === "Failure") {
          const err = unwrapFailure(res.failure);
          return odataError(500, "InternalError", err instanceof Error ? err.message : "OData query failed.");
        }
        if (res.success.status >= 400) {
          const msg = isPlainRecord(res.success.body) && typeof res.success.body.error === "string"
            ? res.success.body.error
            : `OData query failed (${res.success.status}).`;
          return odataError(res.success.status, "RequestFailed", msg);
        }

        const rawDocs = isPlainRecord(res.success.body) && Array.isArray(res.success.body.documents)
          ? res.success.body.documents.filter(isPlainRecord)
          : [];
        const rows = rawDocs.map((doc) => projectRowWithExpandedRelations(doc, expandedEdgeNames));
        return {
          status: 200,
          headers: baseHeaders,
          body: {
            "@odata.context": `${options.projection.serviceRootUrl}/$metadata#${encodeURIComponent(es.name)}`,
            ...(wantCount ? { "@odata.count": rows.length } : {}),
            value: rows,
          },
        };
      }

      // POST create entity
      if (options.method === "POST") {
        const cap = es.createCapability;
        if (!cap) return odataError(405, "MethodNotAllowed", `Creating entities is disabled on "${es.name}".`);
        if (!isPlainRecord(options.body)) {
          return odataError(400, "BadRequest", "OData POST requires a JSON object body.");
        }
        const rawId = typeof options.body._id === "string" ? options.body._id : undefined;
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options.body)) {
          if (!k.startsWith("@odata.") && !k.startsWith("_")) {
            data[k] = v;
          }
        }
        const res = yield* Effect.result(
          integration(() => options.invokeCapability(cap, { ...(rawId ? { id: rawId } : {}), data })),
        );
        if (res._tag === "Failure") {
          const err = unwrapFailure(res.failure);
          return odataError(500, "InternalError", err instanceof Error ? err.message : "OData create failed.");
        }
        if (res.success.status >= 400) {
          const msg = isPlainRecord(res.success.body) && typeof res.success.body.error === "string"
            ? res.success.body.error
            : `OData create failed (${res.success.status}).`;
          return odataError(res.success.status, "RequestFailed", msg);
        }
        const created = isPlainRecord(res.success.body)
          ? projectRowWithExpandedRelations(res.success.body, [])
          : res.success.body;
        return {
          status: 201,
          headers: baseHeaders,
          body: {
            "@odata.context": `${options.projection.serviceRootUrl}/$metadata#${encodeURIComponent(es.name)}/$entity`,
            ...(isPlainRecord(created) ? created : { value: created }),
          },
        };
      }

      // PATCH update entity
      if (options.method === "PATCH") {
        const cap = es.updateCapability;
        if (!cap || !options.entityId) {
          return odataError(405, "MethodNotAllowed", `Updating entities is disabled on "${es.name}".`);
        }
        if (!isPlainRecord(options.body)) {
          return odataError(400, "BadRequest", "OData PATCH requires a JSON object body.");
        }
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options.body)) {
          if (!k.startsWith("@odata.") && !k.startsWith("_")) {
            data[k] = v;
          }
        }
        const res = yield* Effect.result(
          integration(() => options.invokeCapability(cap, { id: options.entityId, data, mode: "merge" })),
        );
        if (res._tag === "Failure") {
          const err = unwrapFailure(res.failure);
          return odataError(500, "InternalError", err instanceof Error ? err.message : "OData update failed.");
        }
        if (res.success.status >= 400) {
          const msg = isPlainRecord(res.success.body) && typeof res.success.body.error === "string"
            ? res.success.body.error
            : `OData update failed (${res.success.status}).`;
          return odataError(res.success.status, "RequestFailed", msg);
        }
        const updated = isPlainRecord(res.success.body)
          ? projectRowWithExpandedRelations(res.success.body, [])
          : res.success.body;
        return {
          status: 200,
          headers: baseHeaders,
          body: {
            "@odata.context": `${options.projection.serviceRootUrl}/$metadata#${encodeURIComponent(es.name)}/$entity`,
            ...(isPlainRecord(updated) ? updated : { value: updated }),
          },
        };
      }

      // DELETE entity
      const cap = es.deleteCapability;
      if (!cap || !options.entityId) {
        return odataError(405, "MethodNotAllowed", `Deleting entities is disabled on "${es.name}".`);
      }
      const res = yield* Effect.result(
        integration(() => options.invokeCapability(cap, { id: options.entityId })),
      );
      if (res._tag === "Failure") {
        const err = unwrapFailure(res.failure);
        return odataError(500, "InternalError", err instanceof Error ? err.message : "OData delete failed.");
      }
      if (res.success.status >= 400) {
        const msg = isPlainRecord(res.success.body) && typeof res.success.body.error === "string"
          ? res.success.body.error
          : `OData delete failed (${res.success.status}).`;
        return odataError(res.success.status, "RequestFailed", msg);
      }
      return {
        status: 204,
        headers: { "odata-version": ODATA_VERSION, "cache-control": "no-store" },
        body: null,
      };
    }),
  );
}
