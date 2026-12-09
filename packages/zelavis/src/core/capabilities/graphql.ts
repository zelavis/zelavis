import * as Effect from "effect/Effect";
import { evaluate, integration, present, unwrapFailure, type IntegrationFailure } from "../runtime/effect-boundary.js";
import {
  createLensRelationBatchLoader,
  normalizeLensSelectFields,
  type ZelavisLensProjection,
} from "./lens-kernel.js";
import { isCapabilityVisibleInLens, type ZelavisInterfaceLens } from "./registry.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
  ZelavisResourceDescriptor,
} from "./types.js";

/**
 * Runtime-neutral, zero-dependency GraphQL Interface Lens for Zelavis.
 *
 * Projects any `ZelavisCapabilityGraph` into:
 * 1. A standard GraphQL SDL (`schema.graphql`) with per-collection object/input
 *    types, nested `ReferenceField` relation fields, Data-Lens query fields,
 *    and workload/entity fields.
 * 2. A bounded lexer, parser, validator, and Effect-orchestrated executor
 *    supporting queries, mutations, variables, aliases, fragments,
 *    `@include`/`@skip`, `__schema`/`__type`/`__typename` introspection, and
 *    batched (zero N+1) nested relation resolution.
 */

export const MAX_GRAPHQL_QUERY_BYTES = 64 * 1024;
export const MAX_GRAPHQL_TOKENS = 4_096;
export const MAX_GRAPHQL_DEPTH = 12;
export const MAX_GRAPHQL_SELECTIONS = 256;
export const MAX_GRAPHQL_ALIASES = 64;
export const MAX_GRAPHQL_RELATION_DEPTH = 4;
export const DEFAULT_MAX_GRAPHQL_COMPLEXITY = 1_000;

export interface GraphQLQueryLimits {
  readonly maxDepth?: number;
  readonly maxComplexity?: number;
}

export interface GraphQLComplexityReport {
  readonly depth: number;
  readonly complexity: number;
  readonly maxDepth: number;
  readonly maxComplexity: number;
}

export interface GraphQLEdgeFieldInfo {
  readonly fieldName: string;
  readonly edgeName: string;
  readonly targetCollection: string;
  readonly targetDocumentType: string;
}

export interface GraphQLCollectionTypeInfo {
  readonly collection: string;
  readonly recordTypeName: string;
  readonly documentTypeName: string;
  readonly edgeTypeName: string;
  readonly pageTypeName: string;
  readonly changeEventTypeName: string;
  readonly inputTypeName: string;
  readonly patchInputTypeName: string;
  readonly edges: readonly GraphQLEdgeFieldInfo[];
}

export interface GraphQLSubscriptionFieldInfo {
  readonly fieldName: string;
  readonly collection: string;
  readonly changeEventTypeName: string;
  readonly documentTypeName: string;
  readonly readCapability: ZelavisCapabilityDescriptor;
}

export interface GraphQLArgInfo {
  readonly name: string;
  readonly gqlType: string;
  readonly required: boolean;
  readonly description?: string;
}

export interface GraphQLRootFieldInfo {
  readonly fieldName: string;
  readonly operation: "query" | "mutation";
  readonly capability: ZelavisCapabilityDescriptor;
  readonly args: readonly GraphQLArgInfo[];
  readonly returnType: string;
  /** Non-null when this field returns a collection Document or Page, enabling nested edge resolution. */
  readonly resultCollection?: string;
  readonly resultKind: "document" | "page" | "delete" | "json";
  readonly wrapBodyUnderInput?: boolean;
}

export interface GraphQLIntrospectionType {
  readonly kind: "SCALAR" | "OBJECT" | "INPUT_OBJECT" | "ENUM";
  readonly name: string;
  readonly description?: string;
  readonly fields?: readonly {
    readonly name: string;
    readonly description?: string;
    readonly args: readonly {
      readonly name: string;
      readonly description?: string;
      readonly type: GraphQLIntrospectionTypeRef;
      readonly defaultValue: null;
    }[];
    readonly type: GraphQLIntrospectionTypeRef;
    readonly isDeprecated: boolean;
    readonly deprecationReason: null;
  }[];
  readonly inputFields?: readonly {
    readonly name: string;
    readonly description?: string;
    readonly type: GraphQLIntrospectionTypeRef;
    readonly defaultValue: null;
  }[];
  readonly enumValues?: readonly {
    readonly name: string;
    readonly description?: string;
    readonly isDeprecated: boolean;
    readonly deprecationReason: null;
  }[];
  readonly interfaces?: readonly [];
  readonly possibleTypes?: null;
}

export interface GraphQLIntrospectionTypeRef {
  readonly kind: "SCALAR" | "OBJECT" | "INPUT_OBJECT" | "ENUM" | "LIST" | "NON_NULL";
  readonly name: string | null;
  readonly ofType: GraphQLIntrospectionTypeRef | null;
}

export interface ZelavisGraphQLProjection {
  readonly revision: string;
  readonly sdl: string;
  readonly queryFields: ReadonlyMap<string, GraphQLRootFieldInfo>;
  readonly mutationFields: ReadonlyMap<string, GraphQLRootFieldInfo>;
  readonly subscriptionFields: ReadonlyMap<string, GraphQLSubscriptionFieldInfo>;
  readonly collectionTypesByCollection: ReadonlyMap<string, GraphQLCollectionTypeInfo>;
  readonly collectionTypesByDocType: ReadonlyMap<string, GraphQLCollectionTypeInfo>;
  readonly introspectionTypes: ReadonlyMap<string, GraphQLIntrospectionType>;
}

export interface GraphQLExecutionError {
  readonly message: string;
  readonly path?: readonly (string | number)[];
  readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface GraphQLExecutionResult {
  readonly data?: Record<string, unknown> | null;
  readonly errors?: readonly GraphQLExecutionError[];
}

export interface ExecuteGraphQLOptions {
  readonly projection: ZelavisGraphQLProjection;
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly operationName?: string;
  /** Optional query depth and cost complexity bounds (defaults: depth 12, complexity 1000). */
  readonly limits?: GraphQLQueryLimits;
  readonly invokeCapability: (
    capability: ZelavisCapabilityDescriptor,
    args: Record<string, unknown>,
    projection?: ZelavisLensProjection,
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
  /**
   * Batched relation loader invoked at most once per (targetCollection, depth)
   * when a query selects nested `ReferenceField` edges on collection documents.
   * When `select` is provided, only those `data` field paths are projected in `zelavis/db`.
   */
  readonly resolveRelatedDocuments?: (
    targetCollection: string,
    ids: readonly string[],
    select?: readonly string[],
  ) => Promise<ReadonlyMap<string, Record<string, unknown>>>;
}

// ---------------------------------------------------------------------------
// Naming & SDL Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitIdentifierWords(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0);
}

function toPascalCase(raw: string): string {
  const words = splitIdentifierWords(raw);
  if (words.length === 0) return "Resource";
  const joined = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
  return /^[A-Za-z_]/.test(joined) ? joined : `T${joined}`;
}

function toCamelCase(raw: string): string {
  const pascal = toPascalCase(raw);
  const camel = pascal[0]!.toLowerCase() + pascal.slice(1);
  return /^[A-Za-z_]/.test(camel) ? camel : `f_${camel}`;
}

function sanitizeGqlFieldName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+/, "");
  if (cleaned.length === 0) return "field";
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `f_${cleaned}`;
}

function formatGqlDescription(text: string | undefined, indent: string): string {
  if (!text || !text.trim()) return "";
  const safe = text.trim().replace(/"""/g, '\\"""');
  return `${indent}"""\n${indent}${safe.replace(/\r?\n/g, `\n${indent}`)}\n${indent}"""\n`;
}

function parseTypeRef(typeStr: string): GraphQLIntrospectionTypeRef {
  const trimmed = typeStr.trim();
  if (trimmed.endsWith("!")) {
    return { kind: "NON_NULL", name: null, ofType: parseTypeRef(trimmed.slice(0, -1)) };
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return { kind: "LIST", name: null, ofType: parseTypeRef(trimmed.slice(1, -1)) };
  }
  const scalars = new Set(["ID", "String", "Int", "Float", "Boolean", "JSON"]);
  if (scalars.has(trimmed)) {
    return { kind: "SCALAR", name: trimmed, ofType: null };
  }
  if (trimmed.endsWith("Input")) {
    return { kind: "INPUT_OBJECT", name: trimmed, ofType: null };
  }
  return { kind: "OBJECT", name: trimmed, ofType: null };
}

function jsonSchemaPropToGqlType(
  prop: Record<string, unknown> | undefined,
  required: boolean,
  forInput: boolean,
): string {
  const bang = required ? "!" : "";
  if (!prop) return `JSON${bang}`;
  const t = prop.type;
  if (t === "string") return `String${bang}`;
  if (t === "integer") return `Int${bang}`;
  if (t === "number") return `Float${bang}`;
  if (t === "boolean") return `Boolean${bang}`;
  if (t === "array") {
    const items = isPlainObject(prop.items) ? prop.items : undefined;
    const inner = jsonSchemaPropToGqlType(items, true, forInput);
    return `[${inner}]${bang}`;
  }
  if (t === "object") {
    if (!forInput && isPlainObject(prop.properties) && "kind" in prop.properties && "href" in prop.properties) {
      return `FileReference${bang}`;
    }
    return `JSON${bang}`;
  }
  return `JSON${bang}`;
}

function allocateUniqueName(base: string, used: Set<string>): string {
  let candidate = sanitizeGqlFieldName(base);
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}_${suffix}`)) {
    suffix += 1;
  }
  const unique = `${candidate}_${suffix}`;
  used.add(unique);
  return unique;
}

function buildCapabilityArgs(
  cap: ZelavisCapabilityDescriptor,
  collectionType?: GraphQLCollectionTypeInfo,
): { readonly args: readonly GraphQLArgInfo[]; readonly wrapBodyUnderInput: boolean } {
  if (cap.origin.kind === "collection" && collectionType) {
    if (cap.action === "create") {
      return {
        wrapBodyUnderInput: false,
        args: [
          { name: "data", gqlType: `${collectionType.inputTypeName}!`, required: true, description: "Validated document payload." },
          { name: "id", gqlType: "ID", required: false, description: "Optional explicit document ID." },
          { name: "idempotencyKey", gqlType: "String", required: false, description: "Optional at-most-once idempotency key." },
        ],
      };
    }
    if (cap.action === "update") {
      return {
        wrapBodyUnderInput: false,
        args: [
          { name: "id", gqlType: "ID!", required: true, description: "Document ID." },
          { name: "data", gqlType: `${collectionType.patchInputTypeName}!`, required: true, description: "Partial or replacement payload." },
          { name: "mode", gqlType: "String", required: false, description: 'Update mode: "merge" or "replace".' },
          { name: "expectedVersion", gqlType: "Int", required: false, description: "Optimistic concurrency version check." },
          { name: "idempotencyKey", gqlType: "String", required: false, description: "Optional at-most-once idempotency key." },
        ],
      };
    }
    if (cap.action === "get") {
      return {
        wrapBodyUnderInput: false,
        args: [{ name: "id", gqlType: "ID!", required: true, description: "Document ID." }],
      };
    }
    if (cap.action === "delete") {
      return {
        wrapBodyUnderInput: false,
        args: [
          { name: "id", gqlType: "ID!", required: true, description: "Document ID." },
          { name: "expectedVersion", gqlType: "Int", required: false, description: "Optimistic concurrency version check." },
        ],
      };
    }
  }

  const combined = cap.input.combinedJsonSchema;
  const props = isPlainObject(combined.properties) ? (combined.properties as Record<string, unknown>) : {};
  const requiredSet = new Set<string>(
    Array.isArray(combined.required)
      ? combined.required.filter((k): k is string => typeof k === "string")
      : [],
  );

  const propEntries = Object.entries(props);
  if (propEntries.length === 0) {
    if (cap.input.bodySchema && cap.http.method !== "GET" && cap.http.method !== "DELETE") {
      return {
        wrapBodyUnderInput: true,
        args: [{ name: "input", gqlType: "JSON", required: false, description: "JSON payload." }],
      };
    }
    return { wrapBodyUnderInput: false, args: [] };
  }

  const args: GraphQLArgInfo[] = [];
  for (const [key, rawProp] of propEntries) {
    const propObj = isPlainObject(rawProp) ? rawProp : undefined;
    const isReq = requiredSet.has(key);
    const gqlType = key === "id" || key === "entityId"
      ? `ID${isReq ? "!" : ""}`
      : jsonSchemaPropToGqlType(propObj, isReq, true);
    args.push({
      name: sanitizeGqlFieldName(key),
      gqlType,
      required: isReq,
      ...(typeof propObj?.description === "string" ? { description: propObj.description } : {}),
    });
  }
  return { wrapBodyUnderInput: false, args };
}

/**
 * Projects a `ZelavisCapabilityGraph` into a complete GraphQL SDL, root field
 * table, nested collection relation metadata, and introspection catalogue.
 */
export function projectGraphToGraphQL(graph: ZelavisCapabilityGraph): ZelavisGraphQLProjection {
  const visibleCaps = graph.capabilities.filter((cap) => isCapabilityVisibleInLens(cap, "graphql"));
  const visibleCollections = new Set<string>();
  for (const cap of visibleCaps) {
    if (cap.origin.kind === "collection") {
      visibleCollections.add(cap.origin.collection);
    }
  }

  const collectionResources = graph.resources.filter(
    (r) =>
      r.kind === "collection" &&
      visibleCollections.has(r.name) &&
      isCapabilityVisibleInLens({ exposure: r.exposure, http: { method: "GET", path: "", style: "rest" } }, "graphql"),
  );

  const collectionTypesByCollection = new Map<string, GraphQLCollectionTypeInfo>();
  const collectionTypesByDocType = new Map<string, GraphQLCollectionTypeInfo>();
  const usedTypeNames = new Set<string>([
    "Query",
    "Mutation",
    "Subscription",
    "JSON",
    "FileReference",
    "DeleteReceipt",
    "PageInfo",
  ]);

  // First pass: assign deterministic GraphQL type names for each visible collection.
  const baseInfoByCollection = new Map<
    string,
    {
      resource: ZelavisResourceDescriptor;
      pascal: string;
      recordTypeName: string;
      documentTypeName: string;
      edgeTypeName: string;
      pageTypeName: string;
      changeEventTypeName: string;
      inputTypeName: string;
      patchInputTypeName: string;
    }
  >();

  for (const resource of collectionResources) {
    let pascal = toPascalCase(resource.name);
    while (usedTypeNames.has(`${pascal}Document`) || usedTypeNames.has(`${pascal}Record`)) {
      pascal = `${pascal}_`;
    }
    const recordTypeName = `${pascal}Record`;
    const documentTypeName = `${pascal}Document`;
    const edgeTypeName = `${pascal}Edge`;
    const pageTypeName = `${pascal}Page`;
    const changeEventTypeName = `${pascal}ChangeEvent`;
    const inputTypeName = `${pascal}Input`;
    const patchInputTypeName = `${pascal}PatchInput`;
    usedTypeNames.add(recordTypeName);
    usedTypeNames.add(documentTypeName);
    usedTypeNames.add(edgeTypeName);
    usedTypeNames.add(pageTypeName);
    usedTypeNames.add(changeEventTypeName);
    usedTypeNames.add(inputTypeName);
    usedTypeNames.add(patchInputTypeName);
    baseInfoByCollection.set(resource.name, {
      resource,
      pascal,
      recordTypeName,
      documentTypeName,
      edgeTypeName,
      pageTypeName,
      changeEventTypeName,
      inputTypeName,
      patchInputTypeName,
    });
  }

  // Second pass: resolve nested `ReferenceField` edges pointing to visible collections.
  for (const [colName, base] of baseInfoByCollection) {
    const edges: GraphQLEdgeFieldInfo[] = [];
    const usedEdgeFields = new Set<string>(["id", "collection", "version", "createdAt", "updatedAt", "data"]);
    for (const edge of base.resource.dataLenses?.edges ?? []) {
      const target = baseInfoByCollection.get(edge.targetCollection);
      if (!target) continue;
      const fieldName = allocateUniqueName(toCamelCase(edge.name), usedEdgeFields);
      edges.push({
        fieldName,
        edgeName: edge.name,
        targetCollection: edge.targetCollection,
        targetDocumentType: target.documentTypeName,
      });
    }
    const info: GraphQLCollectionTypeInfo = {
      collection: colName,
      recordTypeName: base.recordTypeName,
      documentTypeName: base.documentTypeName,
      edgeTypeName: base.edgeTypeName,
      pageTypeName: base.pageTypeName,
      changeEventTypeName: base.changeEventTypeName,
      inputTypeName: base.inputTypeName,
      patchInputTypeName: base.patchInputTypeName,
      edges,
    };
    collectionTypesByCollection.set(colName, info);
    collectionTypesByDocType.set(info.documentTypeName, info);
  }

  const queryFields = new Map<string, GraphQLRootFieldInfo>();
  const mutationFields = new Map<string, GraphQLRootFieldInfo>();
  const usedQueryNames = new Set<string>(["__schema", "__type", "__typename"]);
  const usedMutationNames = new Set<string>();

  for (const cap of visibleCaps) {
    const isQuery = cap.semantics.readOnly;
    const colInfo =
      cap.origin.kind === "collection"
        ? collectionTypesByCollection.get(cap.origin.collection)
        : undefined;

    let rawFieldName: string;
    let returnType = "JSON";
    let resultKind: GraphQLRootFieldInfo["resultKind"] = "json";
    let resultCollection: string | undefined;

    if (cap.origin.kind === "collection" && colInfo) {
      const pascal = toPascalCase(cap.origin.collection);
      const camel = toCamelCase(cap.origin.collection);
      if (cap.action === "list") {
        rawFieldName = `${camel}List`;
        returnType = `${colInfo.pageTypeName}!`;
        resultKind = "page";
        resultCollection = colInfo.collection;
      } else if (cap.action === "query") {
        rawFieldName = `${camel}Query`;
        returnType = `${colInfo.pageTypeName}!`;
        resultKind = "page";
        resultCollection = colInfo.collection;
      } else if (cap.action === "get") {
        rawFieldName = `${camel}Get`;
        returnType = colInfo.documentTypeName;
        resultKind = "document";
        resultCollection = colInfo.collection;
      } else if (cap.action === "search") {
        rawFieldName = `${camel}Search`;
        returnType = `${colInfo.pageTypeName}!`;
        resultKind = "page";
        resultCollection = colInfo.collection;
      } else if (cap.action === "spatial") {
        rawFieldName = `${camel}Spatial`;
        returnType = `${colInfo.pageTypeName}!`;
        resultKind = "page";
        resultCollection = colInfo.collection;
      } else if (cap.action === "similar") {
        rawFieldName = `${camel}Similar`;
        returnType = `${colInfo.pageTypeName}!`;
        resultKind = "page";
        resultCollection = colInfo.collection;
      } else if (cap.action === "aggregate") {
        rawFieldName = `${camel}Aggregate`;
        returnType = "JSON!";
      } else if (cap.action === "related") {
        rawFieldName = `${camel}Related`;
        returnType = "JSON!";
      } else if (cap.action === "create") {
        rawFieldName = `create${pascal}`;
        returnType = `${colInfo.documentTypeName}!`;
        resultKind = "document";
        resultCollection = colInfo.collection;
      } else if (cap.action === "update") {
        rawFieldName = `update${pascal}`;
        returnType = `${colInfo.documentTypeName}!`;
        resultKind = "document";
        resultCollection = colInfo.collection;
      } else if (cap.action === "delete") {
        rawFieldName = `delete${pascal}`;
        returnType = "DeleteReceipt!";
        resultKind = "delete";
      } else {
        rawFieldName = `${camel}${toPascalCase(cap.action ?? "op")}`;
      }
    } else if (cap.origin.kind === "workload") {
      const pascal = toPascalCase(cap.origin.workloadName);
      if (cap.origin.workloadType === "function") {
        rawFieldName = `invoke${pascal}`;
      } else if (cap.origin.workloadType === "job") {
        rawFieldName = `enqueue${pascal}`;
      } else if (cap.origin.workloadType === "entity") {
        rawFieldName = cap.action === "state" ? `${toCamelCase(cap.origin.workloadName)}EntityState` : `send${pascal}Entity`;
      } else {
        rawFieldName = `trigger${pascal}Schedule`;
      }
    } else {
      rawFieldName = toCamelCase(cap.name);
    }

    const fieldName = allocateUniqueName(rawFieldName, isQuery ? usedQueryNames : usedMutationNames);
    const { args, wrapBodyUnderInput } = buildCapabilityArgs(cap, colInfo);
    const info: GraphQLRootFieldInfo = {
      fieldName,
      operation: isQuery ? "query" : "mutation",
      capability: cap,
      args,
      returnType,
      ...(resultCollection ? { resultCollection } : {}),
      resultKind,
      ...(wrapBodyUnderInput ? { wrapBodyUnderInput: true } : {}),
    };
    if (isQuery) queryFields.set(fieldName, info);
    else mutationFields.set(fieldName, info);
  }

  // Emit GraphQL SDL and build introspection type table simultaneously.
  const sdlLines: string[] = [
    `# Auto-generated GraphQL SDL from Zelavis Capability Graph (revision ${graph.revision})`,
    `scalar JSON`,
    ``,
    `type FileReference {`,
    `  kind: String!`,
    `  path: String!`,
    `  href: String!`,
    `  metadataHref: String!`,
    `  size: Int`,
    `  updatedAt: String`,
    `  contentType: String`,
    `  checksum: String`,
    `}`,
    ``,
    `type DeleteReceipt {`,
    `  deleted: Boolean!`,
    `  id: ID!`,
    `}`,
    ``,
    `type PageInfo {`,
    `  hasNextPage: Boolean!`,
    `  startCursor: String`,
    `  endCursor: String`,
    `}`,
    ``,
  ];

  const introspectionTypes = new Map<string, GraphQLIntrospectionType>();
  for (const scalar of ["ID", "String", "Int", "Float", "Boolean", "JSON"]) {
    introspectionTypes.set(scalar, { kind: "SCALAR", name: scalar });
  }
  introspectionTypes.set("FileReference", {
    kind: "OBJECT",
    name: "FileReference",
    interfaces: [],
    fields: [
      { name: "kind", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "path", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "href", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "metadataHref", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "size", args: [], type: parseTypeRef("Int"), isDeprecated: false, deprecationReason: null },
      { name: "updatedAt", args: [], type: parseTypeRef("String"), isDeprecated: false, deprecationReason: null },
      { name: "contentType", args: [], type: parseTypeRef("String"), isDeprecated: false, deprecationReason: null },
      { name: "checksum", args: [], type: parseTypeRef("String"), isDeprecated: false, deprecationReason: null },
    ],
  });
  introspectionTypes.set("DeleteReceipt", {
    kind: "OBJECT",
    name: "DeleteReceipt",
    interfaces: [],
    fields: [
      { name: "deleted", args: [], type: parseTypeRef("Boolean!"), isDeprecated: false, deprecationReason: null },
      { name: "id", args: [], type: parseTypeRef("ID!"), isDeprecated: false, deprecationReason: null },
    ],
  });
  introspectionTypes.set("PageInfo", {
    kind: "OBJECT",
    name: "PageInfo",
    interfaces: [],
    fields: [
      { name: "hasNextPage", args: [], type: parseTypeRef("Boolean!"), isDeprecated: false, deprecationReason: null },
      { name: "startCursor", args: [], type: parseTypeRef("String"), isDeprecated: false, deprecationReason: null },
      { name: "endCursor", args: [], type: parseTypeRef("String"), isDeprecated: false, deprecationReason: null },
    ],
  });

  for (const [colName, info] of collectionTypesByCollection) {
    const resource = baseInfoByCollection.get(colName)!.resource;
    const props = isPlainObject(resource.schema?.properties)
      ? (resource.schema!.properties as Record<string, unknown>)
      : {};
    const reqSet = new Set<string>(
      Array.isArray(resource.schema?.required)
        ? resource.schema!.required.filter((k): k is string => typeof k === "string")
        : [],
    );

    const recordFields: NonNullable<GraphQLIntrospectionType["fields"]>[number][] = [];
    const inputFields: NonNullable<GraphQLIntrospectionType["inputFields"]>[number][] = [];
    const patchFields: NonNullable<GraphQLIntrospectionType["inputFields"]>[number][] = [];

    sdlLines.push(`${formatGqlDescription(resource.description, "")}type ${info.recordTypeName} {`);
    const propEntries = Object.entries(props);
    if (propEntries.length === 0) {
      sdlLines.push(`  _raw: JSON`);
      recordFields.push({ name: "_raw", args: [], type: parseTypeRef("JSON"), isDeprecated: false, deprecationReason: null });
    } else {
      for (const [key, rawProp] of propEntries) {
        const propObj = isPlainObject(rawProp) ? rawProp : undefined;
        const fieldName = sanitizeGqlFieldName(key);
        const outType = jsonSchemaPropToGqlType(propObj, reqSet.has(key), false);
        const inType = jsonSchemaPropToGqlType(propObj, reqSet.has(key), true);
        const patchType = jsonSchemaPropToGqlType(propObj, false, true);
        const desc = typeof propObj?.description === "string" ? propObj.description : undefined;
        sdlLines.push(`${formatGqlDescription(desc, "  ")}  ${fieldName}: ${outType}`);
        recordFields.push({
          name: fieldName,
          ...(desc ? { description: desc } : {}),
          args: [],
          type: parseTypeRef(outType),
          isDeprecated: false,
          deprecationReason: null,
        });
        inputFields.push({
          name: fieldName,
          ...(desc ? { description: desc } : {}),
          type: parseTypeRef(inType),
          defaultValue: null,
        });
        patchFields.push({
          name: fieldName,
          ...(desc ? { description: desc } : {}),
          type: parseTypeRef(patchType),
          defaultValue: null,
        });
      }
    }
    sdlLines.push(`}`, ``);

    // Input & PatchInput types
    sdlLines.push(`input ${info.inputTypeName} {`);
    if (inputFields.length === 0) {
      sdlLines.push(`  _raw: JSON`);
      inputFields.push({ name: "_raw", type: parseTypeRef("JSON"), defaultValue: null });
    } else {
      for (const f of inputFields) {
        const t = f.type.kind === "NON_NULL" ? `${f.type.ofType?.name ?? "JSON"}!` : (f.type.name ?? "JSON");
        const rendered = propEntries.find(([k]) => sanitizeGqlFieldName(k) === f.name);
        const propObj = rendered && isPlainObject(rendered[1]) ? rendered[1] : undefined;
        sdlLines.push(`  ${f.name}: ${jsonSchemaPropToGqlType(propObj, reqSet.has(rendered?.[0] ?? f.name), true)}`);
        void t;
      }
    }
    sdlLines.push(`}`, ``);

    sdlLines.push(`input ${info.patchInputTypeName} {`);
    if (patchFields.length === 0) {
      sdlLines.push(`  _raw: JSON`);
      patchFields.push({ name: "_raw", type: parseTypeRef("JSON"), defaultValue: null });
    } else {
      for (const [key, rawProp] of propEntries) {
        const propObj = isPlainObject(rawProp) ? rawProp : undefined;
        sdlLines.push(`  ${sanitizeGqlFieldName(key)}: ${jsonSchemaPropToGqlType(propObj, false, true)}`);
      }
    }
    sdlLines.push(`}`, ``);

    // Document wrapper type with nested ReferenceField edge fields!
    const docFields: NonNullable<GraphQLIntrospectionType["fields"]>[number][] = [
      { name: "id", args: [], type: parseTypeRef("ID!"), isDeprecated: false, deprecationReason: null },
      { name: "collection", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "version", args: [], type: parseTypeRef("Int!"), isDeprecated: false, deprecationReason: null },
      { name: "createdAt", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "updatedAt", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
      { name: "data", args: [], type: parseTypeRef(`${info.recordTypeName}!`), isDeprecated: false, deprecationReason: null },
    ];
    sdlLines.push(`type ${info.documentTypeName} {`);
    sdlLines.push(`  id: ID!`);
    sdlLines.push(`  collection: String!`);
    sdlLines.push(`  version: Int!`);
    sdlLines.push(`  createdAt: String!`);
    sdlLines.push(`  updatedAt: String!`);
    sdlLines.push(`  data: ${info.recordTypeName}!`);
    for (const edge of info.edges) {
      const desc = `Linked \`${edge.targetCollection}\` document resolved via the \`${edge.edgeName}\` ReferenceField edge lens.`;
      sdlLines.push(`${formatGqlDescription(desc, "  ")}  ${edge.fieldName}: ${edge.targetDocumentType}`);
      docFields.push({
        name: edge.fieldName,
        description: desc,
        args: [],
        type: parseTypeRef(edge.targetDocumentType),
        isDeprecated: false,
        deprecationReason: null,
      });
    }
    sdlLines.push(`}`, ``);

    sdlLines.push(`type ${info.edgeTypeName} {`);
    sdlLines.push(`  cursor: String!`);
    sdlLines.push(`  node: ${info.documentTypeName}!`);
    sdlLines.push(`}`, ``);

    sdlLines.push(`type ${info.pageTypeName} {`);
    sdlLines.push(`  documents: [${info.documentTypeName}!]!`);
    sdlLines.push(`  edges: [${info.edgeTypeName}!]!`);
    sdlLines.push(`  pageInfo: PageInfo!`);
    sdlLines.push(`}`, ``);

    sdlLines.push(`type ${info.changeEventTypeName} {`);
    sdlLines.push(`  eventId: ID!`);
    sdlLines.push(`  cursor: String!`);
    sdlLines.push(`  type: String!`);
    sdlLines.push(`  collection: String!`);
    sdlLines.push(`  documentId: ID`);
    sdlLines.push(`  revision: Int!`);
    sdlLines.push(`  timestamp: String!`);
    sdlLines.push(`  document: ${info.documentTypeName}`);
    sdlLines.push(`}`, ``);

    introspectionTypes.set(info.recordTypeName, { kind: "OBJECT", name: info.recordTypeName, description: resource.description, interfaces: [], fields: recordFields });
    introspectionTypes.set(info.documentTypeName, { kind: "OBJECT", name: info.documentTypeName, interfaces: [], fields: docFields });
    introspectionTypes.set(info.edgeTypeName, {
      kind: "OBJECT",
      name: info.edgeTypeName,
      interfaces: [],
      fields: [
        { name: "cursor", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
        { name: "node", args: [], type: parseTypeRef(`${info.documentTypeName}!`), isDeprecated: false, deprecationReason: null },
      ],
    });
    introspectionTypes.set(info.pageTypeName, {
      kind: "OBJECT",
      name: info.pageTypeName,
      interfaces: [],
      fields: [
        { name: "documents", args: [], type: parseTypeRef(`[${info.documentTypeName}!]!`), isDeprecated: false, deprecationReason: null },
        { name: "edges", args: [], type: parseTypeRef(`[${info.edgeTypeName}!]!`), isDeprecated: false, deprecationReason: null },
        { name: "pageInfo", args: [], type: parseTypeRef("PageInfo!"), isDeprecated: false, deprecationReason: null },
      ],
    });
    introspectionTypes.set(info.changeEventTypeName, {
      kind: "OBJECT",
      name: info.changeEventTypeName,
      interfaces: [],
      fields: [
        { name: "eventId", args: [], type: parseTypeRef("ID!"), isDeprecated: false, deprecationReason: null },
        { name: "cursor", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
        { name: "type", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
        { name: "collection", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
        { name: "documentId", args: [], type: parseTypeRef("ID"), isDeprecated: false, deprecationReason: null },
        { name: "revision", args: [], type: parseTypeRef("Int!"), isDeprecated: false, deprecationReason: null },
        { name: "timestamp", args: [], type: parseTypeRef("String!"), isDeprecated: false, deprecationReason: null },
        { name: "document", args: [], type: parseTypeRef(info.documentTypeName), isDeprecated: false, deprecationReason: null },
      ],
    });
    introspectionTypes.set(info.inputTypeName, { kind: "INPUT_OBJECT", name: info.inputTypeName, inputFields });
    introspectionTypes.set(info.patchInputTypeName, { kind: "INPUT_OBJECT", name: info.patchInputTypeName, inputFields: patchFields });
  }

  // Root Query type
  const queryIntroFields: NonNullable<GraphQLIntrospectionType["fields"]>[number][] = [];
  sdlLines.push(`type Query {`);
  if (queryFields.size === 0) {
    sdlLines.push(`  _empty: Boolean`);
    queryIntroFields.push({ name: "_empty", args: [], type: parseTypeRef("Boolean"), isDeprecated: false, deprecationReason: null });
  } else {
    for (const field of queryFields.values()) {
      const argSig = field.args.length > 0
        ? `(${field.args.map((a) => `${a.name}: ${a.gqlType}`).join(", ")})`
        : "";
      sdlLines.push(`${formatGqlDescription(field.capability.summary ?? field.capability.description, "  ")}  ${field.fieldName}${argSig}: ${field.returnType}`);
      queryIntroFields.push({
        name: field.fieldName,
        ...(field.capability.summary ? { description: field.capability.summary } : {}),
        args: field.args.map((a) => ({
          name: a.name,
          ...(a.description ? { description: a.description } : {}),
          type: parseTypeRef(a.gqlType),
          defaultValue: null,
        })),
        type: parseTypeRef(field.returnType),
        isDeprecated: false,
        deprecationReason: null,
      });
    }
  }
  sdlLines.push(`}`, ``);
  introspectionTypes.set("Query", { kind: "OBJECT", name: "Query", interfaces: [], fields: queryIntroFields });

  // Root Mutation type (emitted when at least one mutation capability exists)
  if (mutationFields.size > 0) {
    const mutIntroFields: NonNullable<GraphQLIntrospectionType["fields"]>[number][] = [];
    sdlLines.push(`type Mutation {`);
    for (const field of mutationFields.values()) {
      const argSig = field.args.length > 0
        ? `(${field.args.map((a) => `${a.name}: ${a.gqlType}`).join(", ")})`
        : "";
      sdlLines.push(`${formatGqlDescription(field.capability.summary ?? field.capability.description, "  ")}  ${field.fieldName}${argSig}: ${field.returnType}`);
      mutIntroFields.push({
        name: field.fieldName,
        ...(field.capability.summary ? { description: field.capability.summary } : {}),
        args: field.args.map((a) => ({
          name: a.name,
          ...(a.description ? { description: a.description } : {}),
          type: parseTypeRef(a.gqlType),
          defaultValue: null,
        })),
        type: parseTypeRef(field.returnType),
        isDeprecated: false,
        deprecationReason: null,
      });
    }
    sdlLines.push(`}`, ``);
    introspectionTypes.set("Mutation", { kind: "OBJECT", name: "Mutation", interfaces: [], fields: mutIntroFields });
  }

  // Root Subscription type (emitted when at least one readable collection exists)
  const subscriptionFields = new Map<string, GraphQLSubscriptionFieldInfo>();
  const usedSubNames = new Set<string>();
  for (const [colName, colInfo] of collectionTypesByCollection) {
    const readCap = visibleCaps.find(
      (c) =>
        c.origin.kind === "collection" &&
        c.origin.collection === colName &&
        (c.action === "list" || c.action === "get"),
    );
    if (!readCap) continue;
    const fieldName = allocateUniqueName(`${toCamelCase(colName)}Changed`, usedSubNames);
    subscriptionFields.set(fieldName, {
      fieldName,
      collection: colName,
      changeEventTypeName: colInfo.changeEventTypeName,
      documentTypeName: colInfo.documentTypeName,
      readCapability: readCap,
    });
  }
  if (subscriptionFields.size > 0) {
    const subIntroFields: NonNullable<GraphQLIntrospectionType["fields"]>[number][] = [];
    sdlLines.push(`type Subscription {`);
    for (const sub of subscriptionFields.values()) {
      const desc = `Stream live \`zelavis/db\` event-log changes for \`${sub.collection}\` over GraphQL SSE.`;
      sdlLines.push(`${formatGqlDescription(desc, "  ")}  ${sub.fieldName}(documentId: ID, after: String): ${sub.changeEventTypeName}!`);
      subIntroFields.push({
        name: sub.fieldName,
        description: desc,
        args: [
          { name: "documentId", description: "Optional document ID filter.", type: parseTypeRef("ID"), defaultValue: null },
          { name: "after", description: "Optional event cursor to resume streaming from.", type: parseTypeRef("String"), defaultValue: null },
        ],
        type: parseTypeRef(`${sub.changeEventTypeName}!`),
        isDeprecated: false,
        deprecationReason: null,
      });
    }
    sdlLines.push(`}`, ``);
    introspectionTypes.set("Subscription", { kind: "OBJECT", name: "Subscription", interfaces: [], fields: subIntroFields });
  }

  return {
    revision: graph.revision,
    sdl: `${sdlLines.join("\n").trimEnd()}\n`,
    queryFields,
    mutationFields,
    subscriptionFields,
    collectionTypesByCollection,
    collectionTypesByDocType,
    introspectionTypes,
  };
}

export const graphqlInterfaceLens: ZelavisInterfaceLens<ZelavisGraphQLProjection> = {
  id: "graphql",
  description: "Projects the Capability & Resource Graph into a GraphQL SDL schema and executable query/mutation table.",
  project: projectGraphToGraphQL,
};

// ---------------------------------------------------------------------------
// Bounded GraphQL Lexer & Recursive-Descent Parser
// ---------------------------------------------------------------------------

type TokenKind = "NAME" | "INT" | "FLOAT" | "STRING" | "PUNCT" | "EOF";
interface Token {
  readonly kind: TokenKind;
  readonly value: string;
}

class GraphQLSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphQLSyntaxError";
  }
}

function tokenizeGraphQL(source: string): Token[] {
  if (new TextEncoder().encode(source).byteLength > MAX_GRAPHQL_QUERY_BYTES) {
    throw new GraphQLSyntaxError(`GraphQL query exceeds maximum size of ${MAX_GRAPHQL_QUERY_BYTES} bytes.`);
  }
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    if (tokens.length >= MAX_GRAPHQL_TOKENS) {
      throw new GraphQLSyntaxError(`GraphQL query exceeds maximum token limit (${MAX_GRAPHQL_TOKENS}).`);
    }
    const ch = source[i]!;
    // Whitespace and commas (commas are insignificant in GraphQL)
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "," || ch === "\uFEFF") {
      i += 1;
      continue;
    }
    // Line comments
    if (ch === "#") {
      while (i < len && source[i] !== "\n" && source[i] !== "\r") i += 1;
      continue;
    }
    // Spread `...`
    if (ch === "." && source[i + 1] === "." && source[i + 2] === ".") {
      tokens.push({ kind: "PUNCT", value: "..." });
      i += 3;
      continue;
    }
    // Single-char punctuation
    if ("{}()[]:=!@$".includes(ch)) {
      tokens.push({ kind: "PUNCT", value: ch });
      i += 1;
      continue;
    }
    // Block string `"""..."""` or standard string `"..."`
    if (ch === '"') {
      if (source[i + 1] === '"' && source[i + 2] === '"') {
        i += 3;
        let out = "";
        let closed = false;
        while (i < len) {
          if (source[i] === "\\" && source.slice(i + 1, i + 4) === '"""') {
            out += '"""';
            i += 4;
            continue;
          }
          if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
            i += 3;
            closed = true;
            break;
          }
          out += source[i]!;
          i += 1;
        }
        if (!closed) throw new GraphQLSyntaxError("Unterminated GraphQL block string.");
        tokens.push({ kind: "STRING", value: out });
        continue;
      }
      i += 1;
      let out = "";
      let closed = false;
      while (i < len) {
        const c = source[i]!;
        if (c === "\n" || c === "\r") throw new GraphQLSyntaxError("Unterminated GraphQL string literal.");
        if (c === '"') {
          i += 1;
          closed = true;
          break;
        }
        if (c === "\\") {
          const next = source[i + 1];
          if (next === undefined) throw new GraphQLSyntaxError("Unterminated escape in GraphQL string.");
          if (next === '"') out += '"';
          else if (next === "\\") out += "\\";
          else if (next === "/") out += "/";
          else if (next === "b") out += "\b";
          else if (next === "f") out += "\f";
          else if (next === "n") out += "\n";
          else if (next === "r") out += "\r";
          else if (next === "t") out += "\t";
          else if (next === "u") {
            const hex = source.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new GraphQLSyntaxError("Invalid unicode escape.");
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          } else {
            throw new GraphQLSyntaxError(`Invalid escape sequence "\\${next}".`);
          }
          i += 2;
          continue;
        }
        out += c;
        i += 1;
      }
      if (!closed) throw new GraphQLSyntaxError("Unterminated GraphQL string literal.");
      tokens.push({ kind: "STRING", value: out });
      continue;
    }
    // Numbers
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const start = i;
      if (source[i] === "-") i += 1;
      if (i >= len || source[i]! < "0" || source[i]! > "9") {
        throw new GraphQLSyntaxError("Invalid number token in GraphQL query.");
      }
      while (i < len && source[i]! >= "0" && source[i]! <= "9") i += 1;
      let isFloat = false;
      if (source[i] === ".") {
        isFloat = true;
        i += 1;
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i += 1;
      }
      if (source[i] === "e" || source[i] === "E") {
        isFloat = true;
        i += 1;
        if (source[i] === "+" || source[i] === "-") i += 1;
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i += 1;
      }
      tokens.push({ kind: isFloat ? "FLOAT" : "INT", value: source.slice(start, i) });
      continue;
    }
    // Identifiers
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
      const start = i;
      i += 1;
      while (
        i < len &&
        ((source[i]! >= "a" && source[i]! <= "z") ||
          (source[i]! >= "A" && source[i]! <= "Z") ||
          (source[i]! >= "0" && source[i]! <= "9") ||
          source[i] === "_")
      ) {
        i += 1;
      }
      tokens.push({ kind: "NAME", value: source.slice(start, i) });
      continue;
    }
    throw new GraphQLSyntaxError(`Unexpected character "${ch}" in GraphQL query.`);
  }

  tokens.push({ kind: "EOF", value: "" });
  return tokens;
}

type AstValue =
  | { readonly kind: "Variable"; readonly name: string }
  | { readonly kind: "Int"; readonly value: number }
  | { readonly kind: "Float"; readonly value: number }
  | { readonly kind: "String"; readonly value: string }
  | { readonly kind: "Boolean"; readonly value: boolean }
  | { readonly kind: "Null" }
  | { readonly kind: "Enum"; readonly value: string }
  | { readonly kind: "List"; readonly values: readonly AstValue[] }
  | { readonly kind: "Object"; readonly fields: readonly { readonly name: string; readonly value: AstValue }[] };

interface AstDirective {
  readonly name: string;
  readonly args: Readonly<Record<string, AstValue>>;
}

type AstSelection =
  | {
      readonly kind: "Field";
      readonly alias?: string;
      readonly name: string;
      readonly args: Readonly<Record<string, AstValue>>;
      readonly directives: readonly AstDirective[];
      readonly selections?: readonly AstSelection[];
    }
  | {
      readonly kind: "FragmentSpread";
      readonly name: string;
      readonly directives: readonly AstDirective[];
    }
  | {
      readonly kind: "InlineFragment";
      readonly typeCondition?: string;
      readonly directives: readonly AstDirective[];
      readonly selections: readonly AstSelection[];
    };

interface AstVariableDef {
  readonly name: string;
  readonly defaultValue?: AstValue;
}

interface AstOperation {
  readonly operation: "query" | "mutation" | "subscription";
  readonly name?: string;
  readonly variableDefs: readonly AstVariableDef[];
  readonly selections: readonly AstSelection[];
}

interface AstFragmentDef {
  readonly name: string;
  readonly typeCondition: string;
  readonly selections: readonly AstSelection[];
}

interface AstDocument {
  readonly operations: readonly AstOperation[];
  readonly fragments: ReadonlyMap<string, AstFragmentDef>;
}

function parseGraphQLDocument(source: string): AstDocument {
  const tokens = tokenizeGraphQL(source);
  let pos = 0;
  let selectionCount = 0;
  let aliasCount = 0;

  const peek = () => tokens[pos]!;
  const next = () => tokens[pos++]!;
  const expectPunct = (value: string) => {
    const t = next();
    if (t.kind !== "PUNCT" || t.value !== value) {
      throw new GraphQLSyntaxError(`Expected "${value}", found "${t.value || t.kind}".`);
    }
  };
  const expectName = (): string => {
    const t = next();
    if (t.kind !== "NAME") {
      throw new GraphQLSyntaxError(`Expected identifier, found "${t.value || t.kind}".`);
    }
    return t.value;
  };

  const skipTypeAnnotation = (depth: number): void => {
    if (depth > MAX_GRAPHQL_DEPTH) throw new GraphQLSyntaxError("Type annotation nesting exceeds maximum depth.");
    if (peek().kind === "PUNCT" && peek().value === "[") {
      next();
      skipTypeAnnotation(depth + 1);
      expectPunct("]");
    } else {
      expectName();
    }
    if (peek().kind === "PUNCT" && peek().value === "!") {
      next();
    }
  };

  const parseValue = (depth: number): AstValue => {
    if (depth > MAX_GRAPHQL_DEPTH) throw new GraphQLSyntaxError("Input value exceeds maximum nesting depth.");
    const t = peek();
    if (t.kind === "PUNCT" && t.value === "$") {
      next();
      return { kind: "Variable", name: expectName() };
    }
    if (t.kind === "INT") {
      next();
      return { kind: "Int", value: Number.parseInt(t.value, 10) };
    }
    if (t.kind === "FLOAT") {
      next();
      return { kind: "Float", value: Number.parseFloat(t.value) };
    }
    if (t.kind === "STRING") {
      next();
      return { kind: "String", value: t.value };
    }
    if (t.kind === "NAME") {
      next();
      if (t.value === "true") return { kind: "Boolean", value: true };
      if (t.value === "false") return { kind: "Boolean", value: false };
      if (t.value === "null") return { kind: "Null" };
      return { kind: "Enum", value: t.value };
    }
    if (t.kind === "PUNCT" && t.value === "[") {
      next();
      const values: AstValue[] = [];
      while (!(peek().kind === "PUNCT" && peek().value === "]")) {
        values.push(parseValue(depth + 1));
      }
      expectPunct("]");
      return { kind: "List", values };
    }
    if (t.kind === "PUNCT" && t.value === "{") {
      next();
      const fields: { name: string; value: AstValue }[] = [];
      while (!(peek().kind === "PUNCT" && peek().value === "}")) {
        const name = expectName();
        expectPunct(":");
        fields.push({ name, value: parseValue(depth + 1) });
      }
      expectPunct("}");
      return { kind: "Object", fields };
    }
    throw new GraphQLSyntaxError(`Unexpected token "${t.value || t.kind}" in value.`);
  };

  const parseArguments = (depth: number): Record<string, AstValue> => {
    const args: Record<string, AstValue> = {};
    if (!(peek().kind === "PUNCT" && peek().value === "(")) return args;
    next();
    while (!(peek().kind === "PUNCT" && peek().value === ")")) {
      const name = expectName();
      expectPunct(":");
      args[name] = parseValue(depth + 1);
    }
    expectPunct(")");
    return args;
  };

  const parseDirectives = (depth: number): AstDirective[] => {
    const directives: AstDirective[] = [];
    while (peek().kind === "PUNCT" && peek().value === "@") {
      next();
      const name = expectName();
      const args = parseArguments(depth + 1);
      directives.push({ name, args });
    }
    return directives;
  };

  const parseSelectionSet = (depth: number): AstSelection[] => {
    if (depth > MAX_GRAPHQL_DEPTH) {
      throw new GraphQLSyntaxError(`GraphQL selection depth exceeds limit (${MAX_GRAPHQL_DEPTH}).`);
    }
    expectPunct("{");
    const selections: AstSelection[] = [];
    while (!(peek().kind === "PUNCT" && peek().value === "}")) {
      selectionCount += 1;
      if (selectionCount > MAX_GRAPHQL_SELECTIONS) {
        throw new GraphQLSyntaxError(`GraphQL query exceeds maximum selection count (${MAX_GRAPHQL_SELECTIONS}).`);
      }
      if (peek().kind === "PUNCT" && peek().value === "...") {
        next();
        if (peek().kind === "NAME" && peek().value !== "on") {
          const name = expectName();
          const directives = parseDirectives(depth + 1);
          selections.push({ kind: "FragmentSpread", name, directives });
        } else {
          let typeCondition: string | undefined;
          if (peek().kind === "NAME" && peek().value === "on") {
            next();
            typeCondition = expectName();
          }
          const directives = parseDirectives(depth + 1);
          const nested = parseSelectionSet(depth + 1);
          selections.push({
            kind: "InlineFragment",
            ...(typeCondition ? { typeCondition } : {}),
            directives,
            selections: nested,
          });
        }
        continue;
      }

      const firstName = expectName();
      let alias: string | undefined;
      let name = firstName;
      if (peek().kind === "PUNCT" && peek().value === ":") {
        next();
        alias = firstName;
        name = expectName();
        aliasCount += 1;
        if (aliasCount > MAX_GRAPHQL_ALIASES) {
          throw new GraphQLSyntaxError(`GraphQL query exceeds maximum alias count (${MAX_GRAPHQL_ALIASES}).`);
        }
      }
      const args = parseArguments(depth + 1);
      const directives = parseDirectives(depth + 1);
      const nested = peek().kind === "PUNCT" && peek().value === "{"
        ? parseSelectionSet(depth + 1)
        : undefined;
      selections.push({
        kind: "Field",
        ...(alias ? { alias } : {}),
        name,
        args,
        directives,
        ...(nested ? { selections: nested } : {}),
      });
    }
    expectPunct("}");
    return selections;
  };

  const operations: AstOperation[] = [];
  const fragments = new Map<string, AstFragmentDef>();

  while (peek().kind !== "EOF") {
    const t = peek();
    if (t.kind === "PUNCT" && t.value === "{") {
      operations.push({
        operation: "query",
        variableDefs: [],
        selections: parseSelectionSet(1),
      });
      continue;
    }
    if (t.kind === "NAME" && (t.value === "query" || t.value === "mutation" || t.value === "subscription")) {
      const op = next().value as "query" | "mutation" | "subscription";
      const name = peek().kind === "NAME" ? expectName() : undefined;
      const variableDefs: AstVariableDef[] = [];
      if (peek().kind === "PUNCT" && peek().value === "(") {
        next();
        while (!(peek().kind === "PUNCT" && peek().value === ")")) {
          expectPunct("$");
          const varName = expectName();
          expectPunct(":");
          skipTypeAnnotation(1);
          let defaultValue: AstValue | undefined;
          if (peek().kind === "PUNCT" && peek().value === "=") {
            next();
            defaultValue = parseValue(1);
          }
          variableDefs.push({ name: varName, ...(defaultValue ? { defaultValue } : {}) });
        }
        expectPunct(")");
      }
      parseDirectives(1);
      operations.push({
        operation: op,
        ...(name ? { name } : {}),
        variableDefs,
        selections: parseSelectionSet(1),
      });
      continue;
    }
    if (t.kind === "NAME" && t.value === "fragment") {
      next();
      const name = expectName();
      const onWord = expectName();
      if (onWord !== "on") throw new GraphQLSyntaxError(`Expected "on" in fragment "${name}".`);
      const typeCondition = expectName();
      parseDirectives(1);
      const selections = parseSelectionSet(1);
      fragments.set(name, { name, typeCondition, selections });
      continue;
    }
    throw new GraphQLSyntaxError(`Unexpected definition "${t.value || t.kind}".`);
  }

  return { operations, fragments };
}

// ---------------------------------------------------------------------------
// Bounded GraphQL Executor (with Batched Edge Resolution & Introspection)
// ---------------------------------------------------------------------------

function resolveAstValue(
  ast: AstValue,
  variables: Readonly<Record<string, unknown>>,
): unknown {
  switch (ast.kind) {
    case "Variable":
      return variables[ast.name];
    case "Int":
    case "Float":
    case "String":
    case "Boolean":
    case "Enum":
      return ast.value;
    case "Null":
      return null;
    case "List":
      return ast.values.map((v) => resolveAstValue(v, variables));
    case "Object": {
      const out: Record<string, unknown> = {};
      for (const field of ast.fields) {
        const val = resolveAstValue(field.value, variables);
        if (val !== undefined) out[field.name] = val;
      }
      return out;
    }
  }
}

function shouldIncludeSelection(
  directives: readonly AstDirective[],
  variables: Readonly<Record<string, unknown>>,
): boolean {
  for (const dir of directives) {
    if (dir.name === "skip") {
      const val = dir.args.if ? resolveAstValue(dir.args.if, variables) : false;
      if (val === true) return false;
    }
    if (dir.name === "include") {
      const val = dir.args.if ? resolveAstValue(dir.args.if, variables) : true;
      if (val === false) return false;
    }
  }
  return true;
}

type FieldSelection = Extract<AstSelection, { kind: "Field" }>;

function collectFields(
  selections: readonly AstSelection[],
  typeName: string,
  fragments: ReadonlyMap<string, AstFragmentDef>,
  variables: Readonly<Record<string, unknown>>,
  visitedFragments: Set<string> = new Set(),
): FieldSelection[] {
  const fields: FieldSelection[] = [];
  for (const sel of selections) {
    if (!shouldIncludeSelection(sel.directives, variables)) continue;
    if (sel.kind === "Field") {
      fields.push(sel);
    } else if (sel.kind === "InlineFragment") {
      if (!sel.typeCondition || sel.typeCondition === typeName) {
        fields.push(...collectFields(sel.selections, typeName, fragments, variables, visitedFragments));
      }
    } else {
      if (visitedFragments.has(sel.name)) continue;
      const frag = fragments.get(sel.name);
      if (!frag) continue;
      if (frag.typeCondition !== typeName) continue;
      const nextVisited = new Set(visitedFragments);
      nextVisited.add(sel.name);
      fields.push(...collectFields(frag.selections, typeName, fragments, variables, nextVisited));
    }
  }
  return fields;
}

function projectPlainSelection(
  value: unknown,
  selections: readonly AstSelection[] | undefined,
  typeName: string,
  fragments: ReadonlyMap<string, AstFragmentDef>,
  variables: Readonly<Record<string, unknown>>,
): unknown {
  if (value === null || value === undefined) return null;
  if (!selections || selections.length === 0) return value;
  if (Array.isArray(value)) {
    return value.map((item) => projectPlainSelection(item, selections, typeName, fragments, variables));
  }
  if (!isPlainObject(value)) return value;
  const fields = collectFields(selections, typeName, fragments, variables);
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const outKey = field.alias ?? field.name;
    if (field.name === "__typename") {
      out[outKey] = typeName;
      continue;
    }
    const rawVal = value[field.name];
    out[outKey] = field.selections
      ? projectPlainSelection(rawVal, field.selections, "JSON", fragments, variables)
      : (rawVal ?? null);
  }
  return out;
}

function extractTargetRefId(doc: Record<string, unknown>, edgeName: string): string | undefined {
  const data = isPlainObject(doc.data) ? doc.data : undefined;
  const ref = data ? data[edgeName] : undefined;
  if (isPlainObject(ref) && typeof ref.id === "string" && ref.id.length > 0) {
    return ref.id;
  }
  return undefined;
}

function extractDocumentPushdownFields(
  selections: readonly AstSelection[] | undefined,
  colInfo: GraphQLCollectionTypeInfo,
  fragments: ReadonlyMap<string, AstFragmentDef>,
  variables: Readonly<Record<string, unknown>>,
): readonly string[] | undefined {
  if (!selections || selections.length === 0) return undefined;
  const docFields = collectFields(selections, colInfo.documentTypeName, fragments, variables);
  const selectedDataFields: string[] = [];
  let sawUnselectedDataScalar = false;
  for (const field of docFields) {
    if (field.name === "data") {
      if (!field.selections || field.selections.length === 0) {
        // Scalar JSON `data` with no sub-selection needs the whole `data` object.
        sawUnselectedDataScalar = true;
        break;
      }
      const dataSubFields = collectFields(field.selections, colInfo.recordTypeName, fragments, variables);
      for (const sf of dataSubFields) {
        if (sf.name !== "__typename") {
          selectedDataFields.push(sf.name);
        }
      }
      continue;
    }
    const edgeInfo = colInfo.edges.find((e) => e.fieldName === field.name);
    if (edgeInfo) {
      selectedDataFields.push(edgeInfo.edgeName);
    }
  }
  if (sawUnselectedDataScalar) return undefined;
  return normalizeLensSelectFields(selectedDataFields);
}

function extractRootFieldProjection(
  field: FieldSelection,
  fieldInfo: GraphQLRootFieldInfo,
  projection: ZelavisGraphQLProjection,
  fragments: ReadonlyMap<string, AstFragmentDef>,
  variables: Readonly<Record<string, unknown>>,
): ZelavisLensProjection | undefined {
  if (!fieldInfo.resultCollection || !field.selections || field.selections.length === 0) {
    return undefined;
  }
  const colInfo = projection.collectionTypesByCollection.get(fieldInfo.resultCollection);
  if (!colInfo) return undefined;

  if (fieldInfo.resultKind === "document") {
    const fields = extractDocumentPushdownFields(field.selections, colInfo, fragments, variables);
    return fields ? { fields } : undefined;
  }
  if (fieldInfo.resultKind === "page") {
    const pageFields = collectFields(field.selections, colInfo.pageTypeName, fragments, variables);
    const allFields: string[] = [];
    let needsAllDataFields = false;
    let wantsCursors = Boolean(field.args.after || field.args.first);

    for (const pf of pageFields) {
      if (pf.name === "edges" || pf.name === "pageInfo") {
        wantsCursors = true;
      }
      if (pf.name === "documents") {
        const docSelected = extractDocumentPushdownFields(pf.selections, colInfo, fragments, variables);
        if (!docSelected) needsAllDataFields = true;
        else allFields.push(...docSelected);
      } else if (pf.name === "edges" && pf.selections) {
        const edgeFields = collectFields(pf.selections, colInfo.edgeTypeName, fragments, variables);
        for (const ef of edgeFields) {
          if (ef.name !== "node") continue;
          const docSelected = extractDocumentPushdownFields(ef.selections, colInfo, fragments, variables);
          if (!docSelected) needsAllDataFields = true;
          else allFields.push(...docSelected);
        }
      }
    }
    const normalized = needsAllDataFields ? undefined : normalizeLensSelectFields(allFields);
    if (!normalized && !wantsCursors) return undefined;
    return {
      ...(normalized ? { fields: normalized } : {}),
      ...(wantsCursors ? { includeCursors: true } : {}),
    };
  }
  return undefined;
}

function projectCollectionDocuments(options: {
  readonly docs: readonly Record<string, unknown>[];
  readonly colInfo: GraphQLCollectionTypeInfo;
  readonly selections: readonly AstSelection[] | undefined;
  readonly projection: ZelavisGraphQLProjection;
  readonly fragments: ReadonlyMap<string, AstFragmentDef>;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly resolveRelatedDocuments?: ExecuteGraphQLOptions["resolveRelatedDocuments"];
  readonly relationDepth: number;
}): Effect.Effect<readonly Record<string, unknown>[], IntegrationFailure> {
  return Effect.gen(function* () {
    const { docs, colInfo, selections, projection, fragments, variables, resolveRelatedDocuments, relationDepth } = options;
    if (!selections || selections.length === 0) return docs;
    const fields = collectFields(selections, colInfo.documentTypeName, fragments, variables);

    // Batch-resolve every requested ReferenceField edge across all sibling documents at this level!
    const edgeDocsByField = new Map<string, ReadonlyMap<string, Record<string, unknown>>>();
    if (resolveRelatedDocuments && relationDepth < MAX_GRAPHQL_RELATION_DEPTH) {
      for (const field of fields) {
        const edgeInfo = colInfo.edges.find((e) => e.fieldName === field.name);
        if (!edgeInfo) continue;
        const ids = new Set<string>();
        for (const doc of docs) {
          const targetId = extractTargetRefId(doc, edgeInfo.edgeName);
          if (targetId) ids.add(targetId);
        }
        if (ids.size > 0) {
          const targetColInfo = projection.collectionTypesByCollection.get(edgeInfo.targetCollection);
          const targetSelect = targetColInfo
            ? extractDocumentPushdownFields(field.selections, targetColInfo, fragments, variables)
            : undefined;
          const loaded = yield* integration(() =>
            resolveRelatedDocuments(edgeInfo.targetCollection, [...ids], targetSelect),
          );
          edgeDocsByField.set(edgeInfo.fieldName, loaded);
        }
      }
    }

    // For each edge field that has nested selections, batch-project its target documents recursively.
    const projectedEdgeTargets = new Map<string, Map<string, Record<string, unknown>>>();
    for (const field of fields) {
      const edgeInfo = colInfo.edges.find((e) => e.fieldName === field.name);
      if (!edgeInfo) continue;
      const loadedMap = edgeDocsByField.get(edgeInfo.fieldName);
      if (!loadedMap || loadedMap.size === 0) continue;
      const targetColInfo = projection.collectionTypesByCollection.get(edgeInfo.targetCollection);
      const entries = [...loadedMap.entries()];
      if (targetColInfo) {
        const projected = yield* projectCollectionDocuments({
          docs: entries.map(([, doc]) => doc),
          colInfo: targetColInfo,
          selections: field.selections,
          projection,
          fragments,
          variables,
          resolveRelatedDocuments,
          relationDepth: relationDepth + 1,
        });
        const byId = new Map<string, Record<string, unknown>>();
        for (let idx = 0; idx < entries.length; idx += 1) {
          byId.set(entries[idx]![0], projected[idx]!);
        }
        projectedEdgeTargets.set(field.alias ?? field.name, byId);
      }
    }

    return docs.map((doc) => {
      const out: Record<string, unknown> = {};
      for (const field of fields) {
        const outKey = field.alias ?? field.name;
        if (field.name === "__typename") {
          out[outKey] = colInfo.documentTypeName;
          continue;
        }
        const edgeInfo = colInfo.edges.find((e) => e.fieldName === field.name);
        if (edgeInfo) {
          const targetId = extractTargetRefId(doc, edgeInfo.edgeName);
          const projectedMap = projectedEdgeTargets.get(outKey);
          out[outKey] = targetId && projectedMap ? (projectedMap.get(targetId) ?? null) : null;
          continue;
        }
        if (field.name === "data") {
          out[outKey] = projectPlainSelection(
            doc.data,
            field.selections,
            colInfo.recordTypeName,
            fragments,
            variables,
          );
          continue;
        }
        out[outKey] = doc[field.name] ?? null;
      }
      return out;
    });
  });
}

function resolveIntrospectionRootField(
  field: FieldSelection,
  projection: ZelavisGraphQLProjection,
  fragments: ReadonlyMap<string, AstFragmentDef>,
  variables: Readonly<Record<string, unknown>>,
): unknown {
  if (field.name === "__typename") return "Query";
  if (field.name === "__schema") {
    const schemaObj = {
      queryType: { name: "Query" },
      mutationType: projection.mutationFields.size > 0 ? { name: "Mutation" } : null,
      subscriptionType: projection.subscriptionFields.size > 0 ? { name: "Subscription" } : null,
      types: [...projection.introspectionTypes.values()],
      directives: [],
    };
    return projectPlainSelection(schemaObj, field.selections, "__Schema", fragments, variables);
  }
  if (field.name === "__type") {
    const nameVal = field.args.name ? resolveAstValue(field.args.name, variables) : undefined;
    const found = typeof nameVal === "string" ? projection.introspectionTypes.get(nameVal) : undefined;
    return found
      ? projectPlainSelection(found, field.selections, "__Type", fragments, variables)
      : null;
  }
  return null;
}

const GRAPHQL_DEFAULT_LIST_MULTIPLIER = 10;
const GRAPHQL_MAX_LIST_MULTIPLIER = 100;
const GRAPHQL_EDGE_MULTIPLIER = 5;

function detectFragmentCycle(
  selections: readonly AstSelection[],
  fragments: ReadonlyMap<string, AstFragmentDef>,
  stack: Set<string>,
): string | undefined {
  for (const sel of selections) {
    if (sel.kind === "FragmentSpread") {
      if (stack.has(sel.name)) return sel.name;
      const frag = fragments.get(sel.name);
      if (!frag) continue;
      const nextStack = new Set(stack);
      nextStack.add(sel.name);
      const found = detectFragmentCycle(frag.selections, fragments, nextStack);
      if (found) return found;
    } else if (sel.kind === "InlineFragment") {
      const found = detectFragmentCycle(sel.selections, fragments, stack);
      if (found) return found;
    } else if (sel.selections) {
      const found = detectFragmentCycle(sel.selections, fragments, stack);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Static depth and complexity cost analyzer for parsed GraphQL operations.
 * Expands fragments/inline fragments, detects circular fragment spreads, and
 * bounds list/relation fan-out before any capability is invoked.
 */
export function analyzeGraphQLOperation(input: {
  readonly doc: AstDocument;
  readonly operation: AstOperation;
  readonly projection: ZelavisGraphQLProjection;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly limits?: GraphQLQueryLimits;
}): { readonly ok: true; readonly report: GraphQLComplexityReport } | { readonly ok: false; readonly error: GraphQLExecutionError } {
  const { doc, operation, projection, variables, limits } = input;
  const maxDepth = limits?.maxDepth ?? MAX_GRAPHQL_DEPTH;
  const maxComplexity = limits?.maxComplexity ?? DEFAULT_MAX_GRAPHQL_COMPLEXITY;

  const cyclic = detectFragmentCycle(operation.selections, doc.fragments, new Set());
  if (cyclic) {
    return {
      ok: false,
      error: {
        message: `Circular fragment spread "${cyclic}" is not allowed.`,
        extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
      },
    };
  }

  let observedMaxDepth = 0;

  const measureSelectionSet = (
    selections: readonly AstSelection[],
    parentTypeName: string,
    depth: number,
    multiplier: number,
  ): number => {
    if (depth > observedMaxDepth) observedMaxDepth = depth;
    const fields = collectFields(selections, parentTypeName, doc.fragments, variables);
    let cost = 0;

    for (const field of fields) {
      if (field.name === "__typename") {
        cost += 1;
        continue;
      }
      if (depth === 1 && (field.name === "__schema" || field.name === "__type")) {
        cost += 20;
        if (field.selections) {
          const introDepth = measurePlainDepth(field.selections, doc.fragments, depth + 1);
          if (introDepth > observedMaxDepth) observedMaxDepth = introDepth;
        }
        continue;
      }

      if (depth === 1) {
        const rootTable =
          operation.operation === "query"
            ? projection.queryFields
            : operation.operation === "mutation"
              ? projection.mutationFields
              : undefined;
        const rootInfo = rootTable?.get(field.name);
        const subInfo =
          operation.operation === "subscription"
            ? projection.subscriptionFields.get(field.name)
            : undefined;
        if (rootInfo && rootInfo.resultKind === "page" && rootInfo.resultCollection) {
          const rawLimit = field.args.limit
            ? resolveAstValue(field.args.limit, variables)
            : field.args.first
              ? resolveAstValue(field.args.first, variables)
              : undefined;
          const listMult =
            typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
              ? Math.min(GRAPHQL_MAX_LIST_MULTIPLIER, Math.max(1, Math.ceil(rawLimit)))
              : GRAPHQL_DEFAULT_LIST_MULTIPLIER;
          const colInfo = projection.collectionTypesByCollection.get(rootInfo.resultCollection);
          const childCost = field.selections && colInfo
            ? measureSelectionSet(field.selections, colInfo.pageTypeName, depth + 1, multiplier * listMult)
            : 1;
          cost += multiplier + childCost;
          continue;
        }
        if (rootInfo && rootInfo.resultKind === "document" && rootInfo.resultCollection) {
          const colInfo = projection.collectionTypesByCollection.get(rootInfo.resultCollection);
          const childCost = field.selections && colInfo
            ? measureSelectionSet(field.selections, colInfo.documentTypeName, depth + 1, multiplier)
            : 1;
          cost += multiplier + childCost;
          continue;
        }
        if (subInfo) {
          const childCost = field.selections
            ? measureSelectionSet(field.selections, subInfo.changeEventTypeName, depth + 1, multiplier)
            : 1;
          cost += multiplier + childCost;
          continue;
        }
        cost += multiplier;
        if (field.selections) {
          cost += measureSelectionSet(field.selections, "JSON", depth + 1, multiplier);
        }
        continue;
      }

      // Page -> documents / edges
      const pageCol = [...projection.collectionTypesByCollection.values()].find(
        (c) => c.pageTypeName === parentTypeName,
      );
      if (pageCol) {
        if (field.name === "documents" && field.selections) {
          cost += measureSelectionSet(field.selections, pageCol.documentTypeName, depth + 1, multiplier);
          continue;
        }
        if (field.name === "edges" && field.selections) {
          cost += measureSelectionSet(field.selections, pageCol.edgeTypeName, depth + 1, multiplier);
          continue;
        }
        if (field.name === "pageInfo" && field.selections) {
          cost += measureSelectionSet(field.selections, "PageInfo", depth + 1, 1);
          continue;
        }
      }

      // Edge -> node
      const edgeCol = [...projection.collectionTypesByCollection.values()].find(
        (c) => c.edgeTypeName === parentTypeName,
      );
      if (edgeCol && field.name === "node" && field.selections) {
        cost += measureSelectionSet(field.selections, edgeCol.documentTypeName, depth + 1, multiplier);
        continue;
      }

      // ChangeEvent -> document
      const eventCol = [...projection.collectionTypesByCollection.values()].find(
        (c) => c.changeEventTypeName === parentTypeName,
      );
      if (eventCol && field.name === "document" && field.selections) {
        cost += measureSelectionSet(field.selections, eventCol.documentTypeName, depth + 1, multiplier);
        continue;
      }

      // Document -> nested ReferenceField edge or data
      const docCol = projection.collectionTypesByDocType.get(parentTypeName);
      if (docCol) {
        const edge = docCol.edges.find((e) => e.fieldName === field.name);
        if (edge) {
          const edgeMult = multiplier * GRAPHQL_EDGE_MULTIPLIER;
          cost += edgeMult;
          if (field.selections) {
            cost += measureSelectionSet(field.selections, edge.targetDocumentType, depth + 1, edgeMult);
          }
          continue;
        }
        if (field.name === "data" && field.selections) {
          cost += measureSelectionSet(field.selections, docCol.recordTypeName, depth + 1, multiplier);
          continue;
        }
      }

      // Leaf or nested JSON scalar/object field
      cost += Math.max(1, Math.floor(multiplier / 10));
      if (field.selections) {
        cost += measureSelectionSet(field.selections, "JSON", depth + 1, multiplier);
      }
    }

    return cost;
  };

  const measurePlainDepth = (
    selections: readonly AstSelection[],
    fragments: ReadonlyMap<string, AstFragmentDef>,
    currentDepth: number,
  ): number => {
    let deepest = currentDepth;
    for (const sel of selections) {
      if (sel.kind === "Field" && sel.selections) {
        deepest = Math.max(deepest, measurePlainDepth(sel.selections, fragments, currentDepth + 1));
      } else if (sel.kind === "InlineFragment") {
        deepest = Math.max(deepest, measurePlainDepth(sel.selections, fragments, currentDepth));
      } else if (sel.kind === "FragmentSpread") {
        const frag = fragments.get(sel.name);
        if (frag) {
          deepest = Math.max(deepest, measurePlainDepth(frag.selections, fragments, currentDepth));
        }
      }
    }
    return deepest;
  };

  const rootTypeName =
    operation.operation === "query"
      ? "Query"
      : operation.operation === "mutation"
        ? "Mutation"
        : "Subscription";
  const complexity = measureSelectionSet(operation.selections, rootTypeName, 1, 1);

  if (observedMaxDepth > maxDepth) {
    return {
      ok: false,
      error: {
        message: `GraphQL query depth (${observedMaxDepth}) exceeds maximum allowed depth (${maxDepth}).`,
        extensions: {
          code: "GRAPHQL_DEPTH_EXCEEDED",
          depth: observedMaxDepth,
          maxDepth,
        },
      },
    };
  }
  if (complexity > maxComplexity) {
    return {
      ok: false,
      error: {
        message: `GraphQL query complexity (${complexity}) exceeds maximum allowed cost (${maxComplexity}).`,
        extensions: {
          code: "GRAPHQL_COMPLEXITY_EXCEEDED",
          cost: complexity,
          maxCost: maxComplexity,
        },
      },
    };
  }
  return {
    ok: true,
    report: { depth: observedMaxDepth, complexity, maxDepth, maxComplexity },
  };
}

export interface PreparedGraphQLSubscription {
  readonly outputKey: string;
  readonly fieldInfo: GraphQLSubscriptionFieldInfo;
  readonly collection: string;
  readonly documentId?: string;
  readonly after?: string;
  readonly selectFields?: readonly string[];
  readonly needsDocument: boolean;
  readonly complexity: GraphQLComplexityReport;
  readonly projectEvent: (
    event: {
      readonly eventId: string;
      readonly cursor: string;
      readonly type: string;
      readonly collection: string;
      readonly documentId?: string;
      readonly revision: number;
      readonly timestamp: string;
    },
    doc?: Record<string, unknown> | null,
  ) => Promise<GraphQLExecutionResult>;
}

/**
 * Parses and validates a GraphQL `subscription` operation against a
 * `ZelavisGraphQLProjection`, enforcing depth/complexity guards and returning
 * the subscribed collection filter plus a live event projector for SSE streaming.
 */
export function prepareGraphQLSubscription(options: {
  readonly projection: ZelavisGraphQLProjection;
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly operationName?: string;
  readonly limits?: GraphQLQueryLimits;
  readonly resolveRelatedDocuments?: ExecuteGraphQLOptions["resolveRelatedDocuments"];
}):
  | { readonly ok: true; readonly subscription: PreparedGraphQLSubscription }
  | { readonly ok: false; readonly errors: readonly GraphQLExecutionError[] } {
  let doc: AstDocument;
  try {
    doc = parseGraphQLDocument(options.query);
  } catch (err) {
    return {
      ok: false,
      errors: [{ message: err instanceof Error ? err.message : "Invalid GraphQL subscription.", extensions: { code: "GRAPHQL_PARSE_FAILED" } }],
    };
  }
  let operation: AstOperation | undefined;
  if (options.operationName) {
    operation = doc.operations.find((op) => op.name === options.operationName);
    if (!operation) {
      return {
        ok: false,
        errors: [{ message: `Unknown operation named "${options.operationName}".`, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
      };
    }
  } else if (doc.operations.length === 1) {
    operation = doc.operations[0]!;
  } else {
    return {
      ok: false,
      errors: [{ message: "Must provide operationName if document contains multiple operations.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
    };
  }
  if (operation.operation !== "subscription") {
    return {
      ok: false,
      errors: [{ message: "Expected a GraphQL `subscription` operation.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
    };
  }

  const resolvedVars: Record<string, unknown> = { ...(options.variables ?? {}) };
  for (const vDef of operation.variableDefs) {
    if (resolvedVars[vDef.name] === undefined && vDef.defaultValue !== undefined) {
      resolvedVars[vDef.name] = resolveAstValue(vDef.defaultValue, resolvedVars);
    }
  }

  const analysis = analyzeGraphQLOperation({
    doc,
    operation,
    projection: options.projection,
    variables: resolvedVars,
    limits: options.limits,
  });
  if (!analysis.ok) {
    return { ok: false, errors: [analysis.error] };
  }

  const rootSelections = collectFields(operation.selections, "Subscription", doc.fragments, resolvedVars);
  if (rootSelections.length !== 1) {
    return {
      ok: false,
      errors: [{ message: "A GraphQL subscription must select exactly one root field.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
    };
  }
  const rootField = rootSelections[0]!;
  const fieldInfo = options.projection.subscriptionFields.get(rootField.name);
  if (!fieldInfo) {
    return {
      ok: false,
      errors: [{ message: `Cannot subscribe to field "${rootField.name}" on type "Subscription".`, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
    };
  }

  const rawDocId = rootField.args.documentId ? resolveAstValue(rootField.args.documentId, resolvedVars) : undefined;
  const rawAfter = rootField.args.after ? resolveAstValue(rootField.args.after, resolvedVars) : undefined;
  const documentId = typeof rawDocId === "string" && rawDocId.length > 0 ? rawDocId : undefined;
  const after = typeof rawAfter === "string" && rawAfter.length > 0 ? rawAfter : undefined;

  const colInfo = options.projection.collectionTypesByCollection.get(fieldInfo.collection);
  const eventSelections = rootField.selections
    ? collectFields(rootField.selections, fieldInfo.changeEventTypeName, doc.fragments, resolvedVars)
    : [];
  const docSelection = eventSelections.find((f) => f.name === "document");
  const selectFields =
    docSelection && colInfo
      ? extractDocumentPushdownFields(docSelection.selections, colInfo, doc.fragments, resolvedVars)
      : undefined;
  const outputKey = rootField.alias ?? rootField.name;

  return {
    ok: true,
    subscription: {
      outputKey,
      fieldInfo,
      collection: fieldInfo.collection,
      ...(documentId ? { documentId } : {}),
      ...(after ? { after } : {}),
      ...(selectFields ? { selectFields } : {}),
      needsDocument: Boolean(docSelection),
      complexity: analysis.report,
      projectEvent: (event, resolvedDoc) =>
        present(
          Effect.gen(function* () {
            let projectedDoc: unknown = null;
            if (docSelection && resolvedDoc && colInfo) {
              const batchedLoader = options.resolveRelatedDocuments
                ? createLensRelationBatchLoader(options.resolveRelatedDocuments)
                : undefined;
              const projected = yield* projectCollectionDocuments({
                docs: [resolvedDoc],
                colInfo,
                selections: docSelection.selections,
                projection: options.projection,
                fragments: doc.fragments,
                variables: resolvedVars,
                resolveRelatedDocuments: batchedLoader,
                relationDepth: 0,
              });
              projectedDoc = projected[0] ?? null;
            }
            const eventRecord: Record<string, unknown> = {
              eventId: event.eventId,
              cursor: event.cursor,
              type: event.type,
              collection: event.collection,
              documentId: event.documentId ?? null,
              revision: event.revision,
              timestamp: event.timestamp,
              document: projectedDoc,
            };
            const out: Record<string, unknown> = {};
            if (eventSelections.length === 0) {
              out[outputKey] = eventRecord;
            } else {
              const evtObj: Record<string, unknown> = {};
              for (const ef of eventSelections) {
                const k = ef.alias ?? ef.name;
                if (ef.name === "__typename") evtObj[k] = fieldInfo.changeEventTypeName;
                else if (ef.name === "document") evtObj[k] = projectedDoc;
                else evtObj[k] = eventRecord[ef.name] ?? null;
              }
              out[outputKey] = evtObj;
            }
            return { data: out };
          }),
        ),
    },
  };
}

/**
 * Executes a GraphQL query or mutation document against a projected
 * `ZelavisGraphQLProjection`, routing every root operation through
 * `invokeCapability` (enforcing Zelavis's real auth, Tenant, and exposure rules).
 */
export function executeGraphQL(options: ExecuteGraphQLOptions): Promise<GraphQLExecutionResult> {
  return present(
    Effect.gen(function* () {
      const parsedResult = yield* Effect.result(
        evaluate(() => parseGraphQLDocument(options.query)),
      );
      if (parsedResult._tag === "Failure") {
        const failure = unwrapFailure(parsedResult.failure);
        const msg = failure instanceof Error ? failure.message : "Invalid GraphQL query.";
        return { errors: [{ message: msg, extensions: { code: "GRAPHQL_PARSE_FAILED" } }] };
      }

      const doc = parsedResult.success;
      if (doc.operations.length === 0) {
        return { errors: [{ message: "GraphQL document contains no operation.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] };
      }

      let operation: AstOperation | undefined;
      if (options.operationName) {
        operation = doc.operations.find((op) => op.name === options.operationName);
        if (!operation) {
          return {
            errors: [{ message: `Unknown operation named "${options.operationName}".`, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
          };
        }
      } else if (doc.operations.length === 1) {
        operation = doc.operations[0]!;
      } else {
        return {
          errors: [{ message: "Must provide operationName if query contains multiple operations.", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }],
        };
      }

      if (operation.operation === "subscription") {
        return {
          errors: [{
            message: "GraphQL subscriptions require SSE streaming (`Accept: text/event-stream` or `GET /app/graphql/subscriptions`).",
            extensions: { code: "GRAPHQL_SUBSCRIPTION_REQUIRES_STREAM" },
          }],
        };
      }

      const resolvedVars: Record<string, unknown> = { ...(options.variables ?? {}) };
      for (const vDef of operation.variableDefs) {
        if (resolvedVars[vDef.name] === undefined && vDef.defaultValue !== undefined) {
          resolvedVars[vDef.name] = resolveAstValue(vDef.defaultValue, resolvedVars);
        }
      }

      // Enforce depth, complexity cost, and cycle-free fragment validation BEFORE any DB/capability execution!
      const complexityCheck = analyzeGraphQLOperation({
        doc,
        operation,
        projection: options.projection,
        variables: resolvedVars,
        limits: options.limits,
      });
      if (!complexityCheck.ok) {
        return { errors: [complexityCheck.error] };
      }

      // Wrap relation resolver in a per-request DataLoader cache to guarantee zero duplicate lookups.
      const cachedRelationLoader = options.resolveRelatedDocuments
        ? createLensRelationBatchLoader(options.resolveRelatedDocuments)
        : undefined;

      const rootTypeName = operation.operation === "query" ? "Query" : "Mutation";
      const rootTable = operation.operation === "query"
        ? options.projection.queryFields
        : options.projection.mutationFields;
      const rootSelections = collectFields(operation.selections, rootTypeName, doc.fragments, resolvedVars);

      const data: Record<string, unknown> = {};
      const errors: GraphQLExecutionError[] = [];

      const executeOneRootField = (field: FieldSelection) =>
        Effect.gen(function* () {
          const outKey = field.alias ?? field.name;
          if (field.name === "__typename") {
            data[outKey] = rootTypeName;
            return;
          }
          if (operation!.operation === "query" && (field.name === "__schema" || field.name === "__type")) {
            data[outKey] = resolveIntrospectionRootField(field, options.projection, doc.fragments, resolvedVars);
            return;
          }

          const fieldInfo = rootTable.get(field.name);
          if (!fieldInfo) {
            errors.push({
              message: `Cannot query field "${field.name}" on type "${rootTypeName}".`,
              path: [outKey],
              extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
            });
            data[outKey] = null;
            return;
          }

          const rawArgs: Record<string, unknown> = {};
          for (const [argName, astVal] of Object.entries(field.args)) {
            const resolved = resolveAstValue(astVal, resolvedVars);
            if (resolved !== undefined) rawArgs[argName] = resolved;
          }
          for (const argSpec of fieldInfo.args) {
            if (argSpec.required && (rawArgs[argSpec.name] === undefined || rawArgs[argSpec.name] === null)) {
              errors.push({
                message: `Argument "${argSpec.name}" of required type "${argSpec.gqlType}" was not provided.`,
                path: [outKey],
                extensions: { code: "BAD_USER_INPUT" },
              });
              data[outKey] = null;
              return;
            }
          }

          const invokePayload: Record<string, unknown> =
            fieldInfo.wrapBodyUnderInput && isPlainObject(rawArgs.input)
              ? (rawArgs.input as Record<string, unknown>)
              : rawArgs;

          const pushedProjection = extractRootFieldProjection(
            field,
            fieldInfo,
            options.projection,
            doc.fragments,
            resolvedVars,
          );

          const callResult = yield* Effect.result(
            integration(() => options.invokeCapability(fieldInfo.capability, invokePayload, pushedProjection)),
          );
          if (callResult._tag === "Failure") {
            const err = unwrapFailure(callResult.failure);
            errors.push({
              message: err instanceof Error ? err.message : "Capability execution failed.",
              path: [outKey],
              extensions: { code: "INTERNAL_SERVER_ERROR" },
            });
            data[outKey] = null;
            return;
          }

          const { status, body } = callResult.success;
          if (status >= 400) {
            const errMessage =
              isPlainObject(body) && typeof body.error === "string"
                ? body.error
                : `Operation failed with status ${status}.`;
            errors.push({
              message: errMessage,
              path: [outKey],
              extensions: { status, code: status === 401 ? "UNAUTHENTICATED" : status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : "BAD_USER_INPUT" },
            });
            data[outKey] = null;
            return;
          }

          if (fieldInfo.resultKind === "page" && fieldInfo.resultCollection) {
            const colInfo = options.projection.collectionTypesByCollection.get(fieldInfo.resultCollection);
            const rawDocs = isPlainObject(body) && Array.isArray(body.documents)
              ? (body.documents.filter(isPlainObject) as Record<string, unknown>[])
              : [];
            const rawEdges: Record<string, unknown>[] = isPlainObject(body) && Array.isArray(body.edges)
              ? (body.edges.filter(isPlainObject) as Record<string, unknown>[])
              : rawDocs.map((node, idx): Record<string, unknown> => ({ cursor: String(node.id ?? idx), node }));
            const rawPageInfo = isPlainObject(body) && isPlainObject(body.pageInfo)
              ? body.pageInfo
              : {
                  hasNextPage: false,
                  startCursor: rawEdges.length > 0 ? String(rawEdges[0]!.cursor ?? "") : null,
                  endCursor: rawEdges.length > 0 ? String(rawEdges[rawEdges.length - 1]!.cursor ?? "") : null,
                };
            if (colInfo && field.selections) {
              const pageFields = collectFields(field.selections, colInfo.pageTypeName, doc.fragments, resolvedVars);
              const pageOut: Record<string, unknown> = {};
              for (const pf of pageFields) {
                const pKey = pf.alias ?? pf.name;
                if (pf.name === "__typename") {
                  pageOut[pKey] = colInfo.pageTypeName;
                } else if (pf.name === "documents") {
                  pageOut[pKey] = yield* projectCollectionDocuments({
                    docs: rawDocs,
                    colInfo,
                    selections: pf.selections,
                    projection: options.projection,
                    fragments: doc.fragments,
                    variables: resolvedVars,
                    resolveRelatedDocuments: cachedRelationLoader,
                    relationDepth: 0,
                  });
                } else if (pf.name === "edges") {
                  const edgeFields = pf.selections
                    ? collectFields(pf.selections, colInfo.edgeTypeName, doc.fragments, resolvedVars)
                    : [];
                  const nodeSel = edgeFields.find((ef) => ef.name === "node");
                  const edgeNodes = rawEdges
                    .map((edge) => (isPlainObject(edge.node) ? edge.node : undefined))
                    .filter((n): n is Record<string, unknown> => n !== undefined);
                  const projectedNodes = nodeSel
                    ? yield* projectCollectionDocuments({
                        docs: edgeNodes,
                        colInfo,
                        selections: nodeSel.selections,
                        projection: options.projection,
                        fragments: doc.fragments,
                        variables: resolvedVars,
                        resolveRelatedDocuments: cachedRelationLoader,
                        relationDepth: 0,
                      })
                    : edgeNodes;
                  pageOut[pKey] = rawEdges.map((edge, idx) => {
                    if (edgeFields.length === 0) {
                      return { cursor: edge.cursor ?? null, node: projectedNodes[idx] ?? null };
                    }
                    const edgeObj: Record<string, unknown> = {};
                    for (const ef of edgeFields) {
                      const eKey = ef.alias ?? ef.name;
                      if (ef.name === "__typename") edgeObj[eKey] = colInfo.edgeTypeName;
                      else if (ef.name === "cursor") edgeObj[eKey] = edge.cursor ?? null;
                      else if (ef.name === "node") edgeObj[eKey] = projectedNodes[idx] ?? null;
                      else edgeObj[eKey] = edge[ef.name] ?? null;
                    }
                    return edgeObj;
                  });
                } else if (pf.name === "pageInfo") {
                  pageOut[pKey] = projectPlainSelection(
                    rawPageInfo,
                    pf.selections,
                    "PageInfo",
                    doc.fragments,
                    resolvedVars,
                  );
                } else {
                  pageOut[pKey] = isPlainObject(body) ? (body[pf.name] ?? null) : null;
                }
              }
              data[outKey] = pageOut;
              return;
            }
          }

          if (fieldInfo.resultKind === "document" && fieldInfo.resultCollection && isPlainObject(body)) {
            const colInfo = options.projection.collectionTypesByCollection.get(fieldInfo.resultCollection);
            if (colInfo) {
              const projected = yield* projectCollectionDocuments({
                docs: [body],
                colInfo,
                selections: field.selections,
                projection: options.projection,
                fragments: doc.fragments,
                variables: resolvedVars,
                resolveRelatedDocuments: cachedRelationLoader,
                relationDepth: 0,
              });
              data[outKey] = projected[0] ?? null;
              return;
            }
          }

          data[outKey] = projectPlainSelection(
            body,
            field.selections,
            fieldInfo.resultKind === "delete" ? "DeleteReceipt" : "JSON",
            doc.fragments,
            resolvedVars,
          );
        });

      // GraphQL spec: queries execute in bounded parallel; mutations execute sequentially.
      yield* Effect.forEach(rootSelections, executeOneRootField, {
        concurrency: operation.operation === "mutation" ? 1 : 4,
      });

      return {
        data,
        ...(errors.length > 0 ? { errors } : {}),
      };
    }),
  );
}
