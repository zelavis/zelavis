import { trimTrailing } from "../core/trim.js";
import { isFiniteNumber, isRecord } from "../core/json-validation.js";
import * as Effect from "effect/Effect";
import {
  applyLensOutputFormat,
  buildRelayPageEnvelope,
  combineCapabilityInputSchema,
  normalizeLensSelectFields,
  parseSelectQueryParam,
  type ZelavisCapabilityDescriptor,
  type ZelavisCapabilityProducer,
  type ZelavisCapabilityProducerOutput,
  type ZelavisCollectionLensSummary,
  type ZelavisInterfaceExposurePolicy,
  type ZelavisLensOutputFormat,
  type ZelavisLensProjection,
  type ZelavisResourceDescriptor,
} from "../core/capabilities/index.js";
import type { ZelavisAccessRequirement, ZelavisPrincipal } from "../core/runtime/contracts.js";
import { principalHasPermission } from "../core/runtime/request-dispatcher.js";
import { integration, present } from "../core/runtime/effect-boundary.js";
import type {
  Collection,
  DocumentCursor,
  DocumentFilter,
  DocumentSort,
  MeasureOperation,
  SpatialFilter,
} from "./documents.js";
import type { JsonObject } from "./json.js";
import type { TenantRuntimeApi } from "./runtime-api.js";
import type {
  CollectionField,
  CollectionFieldEntry,
  StoredCollectionSchema,
} from "./schema/index.js";
import { isReservedCollectionName } from "./naming.js";
import { deriveDeclarations, type DerivedDeclarations } from "./schema/semantics.js";

/**
 * Projects `zelavis/db` active `StoredCollectionSchema` records and their
 * `semantics.ts` Data Lens declarations (`analyzer`, `measures`, `edges`,
 * `spatial`, `embedding`) into the unified `ZelavisCapabilityGraph` and executes
 * those domain capabilities directly against `TenantRuntimeApi.documents`.
 */

const FILE_REFERENCE_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  required: ["kind", "path", "href", "metadataHref"],
  properties: {
    kind: { type: "string", enum: ["file"] },
    path: { type: "string" },
    href: { type: "string" },
    metadataHref: { type: "string" },
    size: { type: "number" },
    updatedAt: { type: "string" },
    contentType: { type: "string" },
    checksum: { type: "string" },
  },
  additionalProperties: true,
};

const GEOMETRY_JSON_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  description: "GeoJSON geometry in WGS84 [longitude, latitude] coordinates.",
  required: ["type", "coordinates"],
  properties: {
    type: {
      type: "string",
      enum: ["Point", "LineString", "Polygon", "MultiLineString", "MultiPolygon"],
    },
    coordinates: {
      type: "array",
      description: "WGS84 coordinate tuple(s) ([lon, lat] for Point).",
    },
  },
  additionalProperties: false,
};

function fieldDescription(field: CollectionField): string {
  const parts = [
    field.label,
    field.description && field.description !== field.label ? field.description : undefined,
    field.helpText ? `(${field.helpText})` : undefined,
  ].filter((item): item is string => Boolean(item && item.trim()));
  return parts.join(" — ");
}

export function collectionFieldToJsonSchema(field: CollectionField): Record<string, unknown> {
  const description = fieldDescription(field);
  switch (field._tag) {
    case "TextField":
    case "LongTextField":
    case "SlugField": {
      return {
        type: "string",
        ...(description ? { description } : {}),
        ...(field._tag !== "SlugField" && field.minLength !== undefined ? { minLength: field.minLength } : {}),
        ...(field._tag !== "SlugField" && field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
        ...(field._tag !== "LongTextField" && field.pattern ? { pattern: field.pattern } : {}),
      };
    }
    case "RichTextField":
      return {
        type: "string",
        ...(description ? { description: `${description} (Rich text)` } : { description: "Rich text content" }),
      };
    case "UrlField":
      return {
        type: "string",
        format: "uri",
        ...(description ? { description } : {}),
      };
    case "DateTimeField":
      return {
        type: "string",
        format: "date-time",
        ...(description ? { description } : {}),
      };
    case "NumberField":
      return {
        type: field.integer ? "integer" : "number",
        ...(description ? { description } : {}),
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {}),
      };
    case "IntegerField":
      return {
        type: "integer",
        ...(description ? { description } : {}),
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {}),
      };
    case "BooleanField":
      return {
        type: "boolean",
        ...(description ? { description } : {}),
      };
    case "SelectField":
      return {
        type: "string",
        ...(field.options.length > 0 ? { enum: [...field.options] } : {}),
        ...(description ? { description } : {}),
      };
    case "MultiSelectField":
      return {
        type: "array",
        items: {
          type: "string",
          ...(field.options.length > 0 ? { enum: [...field.options] } : {}),
        },
        ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
        ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
        ...(description ? { description } : {}),
      };
    case "ImageField":
    case "AudioField":
    case "VideoField":
    case "FileField":
      return {
        ...FILE_REFERENCE_JSON_SCHEMA,
        ...(description ? { description } : {}),
      };
    case "ReferenceField": {
      const refItem: Record<string, unknown> = {
        type: "object",
        required: ["collection", "id"],
        properties: {
          collection: { type: "string", enum: [field.collection] },
          id: { type: "string", description: `Target \`${field.collection}\` document ID.` },
        },
        additionalProperties: false,
      };
      if (field.multiple === true) {
        return {
          type: "array",
          items: refItem,
          ...(description ? { description } : {}),
        };
      }
      return {
        ...refItem,
        ...(description ? { description } : {}),
      };
    }
    case "JsonField":
      return {
        ...(description ? { description } : { description: "Arbitrary JSON value" }),
      };
    case "GeometryField":
      return {
        ...GEOMETRY_JSON_SCHEMA,
        description: `${description ? `${description} — ` : ""}WGS84 geometry indexed at cell resolution ${field.resolution}.`,
      };
    case "VectorField":
      return {
        type: "array",
        items: { type: "number" },
        minItems: field.dimension,
        maxItems: field.dimension,
        description: `${description ? `${description} — ` : ""}${field.dimension}-dim embedding (${field.model}@${field.modelVersion}, ${field.metric}).`,
      };
    case "RepeaterField":
      return {
        type: "array",
        items: collectionFieldsToJsonSchema(field.fields, { partial: false }),
        ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
        ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
        ...(description ? { description } : {}),
      };
  }
}

export function collectionFieldsToJsonSchema(
  fields: readonly CollectionFieldEntry[],
  options: { readonly partial?: boolean } = {},
): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const entry of fields) {
    properties[entry.name] = collectionFieldToJsonSchema(entry.field);
    if (!options.partial && entry.field.required) {
      required.push(entry.name);
    }
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function quoteTs(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : JSON.stringify(value);
}

function fieldToTs(field: CollectionField): string {
  switch (field._tag) {
    case "TextField":
    case "LongTextField":
    case "RichTextField":
    case "SlugField":
    case "UrlField":
    case "DateTimeField":
      return "string";
    case "NumberField":
    case "IntegerField":
      return "number";
    case "BooleanField":
      return "boolean";
    case "SelectField":
      return field.options.length === 0
        ? "never"
        : [...new Set(field.options)].map((v) => JSON.stringify(v)).join(" | ");
    case "MultiSelectField": {
      const union = field.options.length === 0
        ? "never"
        : [...new Set(field.options)].map((v) => JSON.stringify(v)).join(" | ");
      return `ReadonlyArray<${union}>`;
    }
    case "ImageField":
    case "AudioField":
    case "VideoField":
    case "FileField":
      return "FileReference";
    case "JsonField":
      return "JsonValue";
    case "ReferenceField": {
      const ref = `{ readonly collection: ${JSON.stringify(field.collection)}; readonly id: string }`;
      return field.multiple === true ? `ReadonlyArray<${ref}>` : ref;
    }
    case "GeometryField":
      return "GeometryValue";
    case "VectorField":
      return `ReadonlyArray<number>`;
    case "RepeaterField":
      return `ReadonlyArray<${collectionFieldsToTypeScript(field.fields)}>`;
  }
}

export function collectionFieldsToTypeScript(fields: readonly CollectionFieldEntry[]): string {
  if (fields.length === 0) return "Readonly<Record<string, unknown>>";
  const body = fields
    .map(({ name, field }) => `readonly ${quoteTs(name)}${field.required ? "" : "?"}: ${fieldToTs(field)};`)
    .join(" ");
  return `{ ${body} }`;
}

function documentEnvelopeSchema(dataSchema: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    required: ["id", "collection", "data", "version", "createdAt", "updatedAt"],
    properties: {
      id: { type: "string", description: "Document identifier." },
      collection: { type: "string", description: "Collection name." },
      data: dataSchema,
      version: { type: "integer", description: "Monotonic document version for optimistic concurrency." },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
    additionalProperties: true,
  };
}

function resolveCollectionAccess(
  mode: "read" | "write",
  exposure?: ZelavisInterfaceExposurePolicy,
): ZelavisAccessRequirement | readonly ZelavisAccessRequirement[] | undefined {
  if (mode === "read" && exposure?.publicRead === true) {
    return undefined;
  }
  const hasOwnerField = typeof exposure?.ownerField === "string" && exposure.ownerField.length > 0;
  if (mode === "read" && (exposure?.authenticatedRead === true || (hasOwnerField && exposure?.authenticatedRead !== false))) {
    return [{ permissions: ["database.read"] }, { authenticated: true }];
  }
  if (mode === "write" && exposure?.authenticatedWrite === true) {
    return [{ permissions: ["database.write"] }, { authenticated: true }];
  }
  if (exposure?.permissions && exposure.permissions.length > 0) {
    return { permissions: [...exposure.permissions] };
  }
  return {
    permissions: [mode === "read" ? "database.read" : "database.write"],
  };
}

function summarizeLenses(declarations: DerivedDeclarations): ZelavisCollectionLensSummary {
  return {
    hasFullTextSearch: declarations.analyzer !== undefined,
    measures: declarations.measures.map((m) => m.name),
    edges: declarations.edges.map((e) => ({ name: e.name, targetCollection: e.collection })),
    ...(declarations.spatial
      ? { spatial: { fields: [...declarations.spatial.fields], resolution: declarations.spatial.resolution } }
      : {}),
    ...(declarations.embedding
      ? {
          embedding: {
            field: declarations.embedding.field,
            dimension: declarations.embedding.dimension,
            metric: declarations.embedding.metric,
            model: declarations.embedding.model,
            modelVersion: declarations.embedding.modelVersion,
          },
        }
      : {}),
  };
}

export interface CompileCollectionCapabilitiesOptions {
  /** Base path prefix for App domain routes, e.g. `/zelavis/api/v1/app`. */
  readonly appApiPrefix: string;
  readonly surface?: "database" | "content-studio";
}

/**
 * Compiles one active `StoredCollectionSchema` into a `ZelavisResourceDescriptor`
 * and its CRUD + Data-Lens `ZelavisCapabilityDescriptor`s.
 */
export function compileCollectionSchemaCapabilities(
  schema: StoredCollectionSchema,
  options: CompileCollectionCapabilitiesOptions,
): {
  readonly resource: ZelavisResourceDescriptor;
  readonly capabilities: readonly ZelavisCapabilityDescriptor[];
} {
  const collection = schema.collection;
  const exposure = schema.interfaces;
  const declarations = deriveDeclarations(schema.version, schema.fields);
  const dataLenses = summarizeLenses(declarations);
  const fullDataSchema = collectionFieldsToJsonSchema(schema.fields, { partial: false });
  const partialDataSchema = collectionFieldsToJsonSchema(schema.fields, { partial: true });
  const tsRecordType = collectionFieldsToTypeScript(schema.fields);
  const docSchema = documentEnvelopeSchema(fullDataSchema);
  const docListSchema: Record<string, unknown> = {
    type: "object",
    required: ["documents"],
    properties: {
      documents: { type: "array", items: docSchema },
    },
    additionalProperties: true,
  };

  const surface = options.surface;
  const tag = surface === "content-studio" ? `content:${collection}` : `collection:${collection}`;
  const base = `${trimTrailing(options.appApiPrefix, "/")}/collections/${encodeURIComponent(collection)}`;
  const readAccess = resolveCollectionAccess("read", exposure);
  const writeAccess = resolveCollectionAccess("write", exposure);

  const resource: ZelavisResourceDescriptor = {
    id: `collection:${collection}`,
    kind: "collection",
    name: collection,
    plane: "project",
    title: collection,
    description:
      schema.description ??
      `${surface === "content-studio" ? "Content type" : "Collection"} \`${collection}\` (active schema v${schema.version}).`,
    version: schema.version,
    ...(surface ? { surface } : {}),
    schema: fullDataSchema,
    typescriptType: tsRecordType,
    dataLenses,
    ...(exposure ? { exposure } : {}),
  };

  if (exposure?.enabled === false) {
    return { resource, capabilities: [] };
  }

  const capabilities: ZelavisCapabilityDescriptor[] = [];

  // 1. list (GET /collections/<col>)
  const listQueryParams = {
    limit: { type: "integer" as const, description: "Maximum number of documents to return (1..500).", default: 50 },
    first: { type: "integer" as const, description: "Relay cursor pagination page size alias for `limit` (1..500)." },
    offset: { type: "integer" as const, description: "Number of matching documents to skip." },
    after: { type: "string" as const, description: "Opaque Relay cursor returned by `pageInfo.endCursor` to fetch the next page." },
    orderBy: { type: "string" as const, description: "Optional field path to sort by." },
    direction: { type: "string" as const, enum: ["asc", "desc"], description: "Sort direction." },
    select: { type: "string" as const, description: "Optional comma-separated `data` field paths to project inside `zelavis/db`." },
    format: { type: "string" as const, enum: ["document", "row"], description: "Output Lens shape: nested `document` (default) or flat tabular `row`." },
  };
  capabilities.push({
    id: `collections.${collection}.list`,
    name: `collections.${collection}.list`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "list",
    title: `List ${collection}`,
    summary: `List documents in \`${collection}\``,
    description: `Lists documents from \`${collection}\` (schema v${schema.version}) with optional pagination and ordering.`,
    tags: [tag, "collections"],
    http: { method: "GET", path: base, style: "rest" },
    input: {
      pathParams: {},
      queryParams: listQueryParams,
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: [],
        pathParams: {},
        queryParams: listQueryParams,
      }),
    },
    outputSchema: docListSchema,
    typescript: {
      inputType: `{ readonly limit?: number; readonly offset?: number; readonly orderBy?: string; readonly direction?: "asc" | "desc" }`,
      outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>> }`,
    },
    semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
    ...(readAccess ? { access: readAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 2. query (POST /collections/<col>/query)
  const queryBodySchema: Record<string, unknown> = {
    type: "object",
    properties: {
      equals: {
        ...partialDataSchema,
        description: "Exact field equality filters typed to this collection's schema.",
      },
      where: {
        type: "array",
        description: "Structured `zelavis/db` DocumentFilter predicates.",
        items: { type: "object", additionalProperties: true },
      },
      related: {
        type: "array",
        description: "Nested relation filter pushdowns (`{ edge, id?, equals?, where? }`) resolved against target collections.",
        items: { type: "object", additionalProperties: true },
      },
      orderBy: {
        type: "array",
        items: {
          type: "object",
          required: ["path"],
          properties: {
            path: { type: "string" },
            direction: { type: "string", enum: ["asc", "desc"] },
          },
        },
      },
      limit: { type: "integer", default: 50 },
      first: { type: "integer", description: "Relay cursor pagination page size alias for `limit` (1..500)." },
      offset: { type: "integer" },
      after: { type: "string", description: "Opaque Relay cursor returned by `pageInfo.endCursor`." },
      select: {
        type: "array",
        items: { type: "string" },
        description: "Optional `data` field paths to project inside `zelavis/db`.",
      },
      format: {
        type: "string",
        enum: ["document", "row"],
        description: "Output Lens shape: nested `document` (default) or flat tabular `row`.",
      },
    },
    additionalProperties: false,
  };
  capabilities.push({
    id: `collections.${collection}.query`,
    name: `collections.${collection}.query`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "query",
    title: `Query ${collection}`,
    summary: `Query \`${collection}\` with structured filters`,
    description: `Queries \`${collection}\` using typed field equality filters or structured predicates.`,
    tags: [tag, "collections"],
    http: { method: "POST", path: `${base}/query`, style: "rpc" },
    input: {
      pathParams: {},
      queryParams: {},
      bodySchema: queryBodySchema,
      bodyRequired: false,
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: [],
        pathParams: {},
        queryParams: {},
        bodySchema: queryBodySchema,
        bodyRequired: false,
      }),
    },
    outputSchema: docListSchema,
    typescript: {
      inputType: `{ readonly equals?: Partial<ZelavisAppCollections[${JSON.stringify(collection)}]>; readonly where?: ReadonlyArray<Record<string, unknown>>; readonly orderBy?: ReadonlyArray<{ readonly path: string; readonly direction?: "asc" | "desc" }>; readonly limit?: number; readonly offset?: number }`,
      outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>> }`,
    },
    semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
    ...(readAccess ? { access: readAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 3. get (GET /collections/<col>/:id)
  const idPathParams = {
    id: { type: "string" as const, required: true, description: `Document ID in \`${collection}\`.` },
  };
  capabilities.push({
    id: `collections.${collection}.get`,
    name: `collections.${collection}.get`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "get",
    title: `Get ${collection} by ID`,
    summary: `Read one \`${collection}\` document by ID`,
    description: `Fetches a single document from \`${collection}\` by its identifier.`,
    tags: [tag, "collections"],
    http: { method: "GET", path: `${base}/:id`, style: "rest" },
    input: {
      pathParams: idPathParams,
      queryParams: {},
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: ["id"],
        pathParams: idPathParams,
        queryParams: {},
      }),
    },
    outputSchema: docSchema,
    typescript: {
      inputType: `{ readonly id: string }`,
      outputType: `ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>`,
    },
    semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
    ...(readAccess ? { access: readAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 4. create (POST /collections/<col>)
  const createBodySchema: Record<string, unknown> = {
    type: "object",
    required: ["data"],
    properties: {
      id: { type: "string", description: "Optional explicit document ID." },
      idempotencyKey: { type: "string", description: "Optional at-most-once idempotency key." },
      data: fullDataSchema,
    },
    additionalProperties: false,
  };
  capabilities.push({
    id: `collections.${collection}.create`,
    name: `collections.${collection}.create`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "create",
    title: `Create ${collection}`,
    summary: `Insert a validated \`${collection}\` document`,
    description: `Validates \`data\` against \`${collection}\` schema v${schema.version} and inserts the document.`,
    tags: [tag, "collections"],
    http: { method: "POST", path: base, style: "rest" },
    input: {
      pathParams: {},
      queryParams: {},
      bodySchema: createBodySchema,
      bodyRequired: true,
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: [],
        pathParams: {},
        queryParams: {},
        bodySchema: createBodySchema,
        bodyRequired: true,
      }),
    },
    outputSchema: docSchema,
    typescript: {
      inputType: `{ readonly id?: string; readonly idempotencyKey?: string; readonly data: ZelavisAppCollections[${JSON.stringify(collection)}] }`,
      outputType: `ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>`,
    },
    semantics: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
    ...(writeAccess ? { access: writeAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 5. update (PATCH /collections/<col>/:id)
  const updateBodySchema: Record<string, unknown> = {
    type: "object",
    required: ["data"],
    properties: {
      data: partialDataSchema,
      mode: { type: "string", enum: ["merge", "replace"], default: "merge", description: "Merge fields (default) or replace the full document." },
      expectedVersion: { type: "integer", description: "Optional optimistic-concurrency version check." },
      idempotencyKey: { type: "string", description: "Optional at-most-once idempotency key." },
    },
    additionalProperties: false,
  };
  capabilities.push({
    id: `collections.${collection}.update`,
    name: `collections.${collection}.update`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "update",
    title: `Update ${collection}`,
    summary: `Update an existing \`${collection}\` document`,
    description: `Updates \`${collection}\` document \`:id\` (merging or replacing \`data\`) and validates against schema v${schema.version}.`,
    tags: [tag, "collections"],
    http: { method: "PATCH", path: `${base}/:id`, style: "rest" },
    input: {
      pathParams: idPathParams,
      queryParams: {},
      bodySchema: updateBodySchema,
      bodyRequired: true,
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: ["id"],
        pathParams: idPathParams,
        queryParams: {},
        bodySchema: updateBodySchema,
        bodyRequired: true,
      }),
    },
    outputSchema: docSchema,
    typescript: {
      inputType: `{ readonly id: string; readonly data: Partial<ZelavisAppCollections[${JSON.stringify(collection)}]>; readonly mode?: "merge" | "replace"; readonly expectedVersion?: number; readonly idempotencyKey?: string }`,
      outputType: `ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>`,
    },
    semantics: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
    ...(writeAccess ? { access: writeAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 6. delete (DELETE /collections/<col>/:id)
  const deleteQueryParams = {
    expectedVersion: { type: "integer" as const, description: "Optional optimistic-concurrency version check." },
  };
  capabilities.push({
    id: `collections.${collection}.delete`,
    name: `collections.${collection}.delete`,
    plane: "project",
    origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "document" },
    resource: collection,
    action: "delete",
    title: `Delete ${collection}`,
    summary: `Delete a \`${collection}\` document by ID`,
    description: `Deletes document \`:id\` from \`${collection}\`.`,
    tags: [tag, "collections"],
    http: { method: "DELETE", path: `${base}/:id`, style: "rest" },
    input: {
      pathParams: idPathParams,
      queryParams: deleteQueryParams,
      combinedJsonSchema: combineCapabilityInputSchema({
        pathParamNames: ["id"],
        pathParams: idPathParams,
        queryParams: deleteQueryParams,
      }),
    },
    outputSchema: {
      type: "object",
      required: ["deleted", "id"],
      properties: {
        deleted: { type: "boolean" },
        id: { type: "string" },
      },
      additionalProperties: false,
    },
    typescript: {
      inputType: `{ readonly id: string; readonly expectedVersion?: number }`,
      outputType: `{ readonly deleted: boolean; readonly id: string }`,
    },
    semantics: { readOnly: false, destructive: true, idempotent: true, openWorld: false },
    ...(writeAccess ? { access: writeAccess } : {}),
    ...(exposure ? { exposure } : {}),
  });

  // 7. Data Lens: Full-Text Search (iff `declarations.analyzer` exists)
  if (declarations.analyzer !== undefined) {
    const analyzedFields = declarations.analyzer.fields.join(", ");
    const searchBodySchema: Record<string, unknown> = {
      type: "object",
      required: ["search"],
      properties: {
        search: { type: "string", description: `Full-text query searched across [${analyzedFields}].` },
        fuzzy: { type: "boolean", description: "Allow fuzzy edit-distance matching." },
        prefix: { type: "boolean", description: "Match query terms as prefixes." },
        highlight: { type: "boolean", description: "Include highlighted snippets." },
        limit: { type: "integer", default: 25 },
      },
      additionalProperties: false,
    };
    capabilities.push({
      id: `collections.${collection}.search`,
      name: `collections.${collection}.search`,
      plane: "project",
      origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "search" },
      resource: collection,
      action: "search",
      title: `Search ${collection}`,
      summary: `Full-text BM25 search over \`${collection}\` (${analyzedFields})`,
      description: `Runs full-text search through the \`zelavis/db\` prose search lens over fields: ${analyzedFields}.`,
      tags: [tag, "collections", "lens:search"],
      http: { method: "POST", path: `${base}/search`, style: "rpc" },
      input: {
        pathParams: {},
        queryParams: {},
        bodySchema: searchBodySchema,
        bodyRequired: true,
        combinedJsonSchema: combineCapabilityInputSchema({
          pathParamNames: [],
          pathParams: {},
          queryParams: {},
          bodySchema: searchBodySchema,
          bodyRequired: true,
        }),
      },
      outputSchema: docListSchema,
      typescript: {
        inputType: `{ readonly search: string; readonly fuzzy?: boolean; readonly prefix?: boolean; readonly highlight?: boolean; readonly limit?: number }`,
        outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>> }`,
      },
      semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
      ...(readAccess ? { access: readAccess } : {}),
      ...(exposure ? { exposure } : {}),
    });
  }

  // 8. Data Lens: Measure Aggregation (iff `declarations.measures.length > 0`)
  if (declarations.measures.length > 0) {
    const measureNames = declarations.measures.map((m) => m.name);
    const ops: readonly MeasureOperation[] = ["count", "sum", "avg", "min", "max", "variance", "stddev", "countDistinct"];
    const aggBodySchema: Record<string, unknown> = {
      type: "object",
      required: ["measure"],
      properties: {
        measure: {
          type: "string",
          enum: measureNames,
          description: `Declared numeric measure field (${measureNames.join(", ")}).`,
        },
        op: {
          type: "string",
          enum: [...ops],
          default: "sum",
          description: "Aggregation operation over the measure lens.",
        },
        groupBy: {
          type: "string",
          description: "Optional field path to group summaries by.",
        },
        groups: {
          type: "integer",
          description: "Maximum number of groups when `groupBy` is supplied.",
        },
        equals: {
          ...partialDataSchema,
          description: "Optional field equality filter narrowing the summarized set.",
        },
        where: {
          type: "array",
          description: "Optional structured `zelavis/db` DocumentFilter predicates narrowing the summarized set.",
          items: { type: "object", additionalProperties: true },
        },
        related: {
          type: "array",
          description: "Optional nested relation filter pushdowns (`{ edge, id?, equals?, where? }`) narrowing the summarized set.",
          items: { type: "object", additionalProperties: true },
        },
      },
      additionalProperties: false,
    };
    const measureUnionTs = measureNames.map((m) => JSON.stringify(m)).join(" | ");
    capabilities.push({
      id: `collections.${collection}.aggregate`,
      name: `collections.${collection}.aggregate`,
      plane: "project",
      origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "measure" },
      resource: collection,
      action: "aggregate",
      title: `Aggregate ${collection}`,
      summary: `Summarize numeric measures (${measureNames.join(", ")}) in \`${collection}\``,
      description: `Computes count/sum/avg/min/max/variance/stddev over the \`zelavis/db\` measure lens for \`${collection}\`.`,
      tags: [tag, "collections", "lens:measure"],
      http: { method: "POST", path: `${base}/aggregate`, style: "rpc" },
      input: {
        pathParams: {},
        queryParams: {},
        bodySchema: aggBodySchema,
        bodyRequired: true,
        combinedJsonSchema: combineCapabilityInputSchema({
          pathParamNames: [],
          pathParams: {},
          queryParams: {},
          bodySchema: aggBodySchema,
          bodyRequired: true,
        }),
      },
      outputSchema: {
        type: "object",
        properties: {
          summary: { type: "object", additionalProperties: true },
          groups: { type: "array", items: { type: "object", additionalProperties: true } },
        },
        additionalProperties: true,
      },
      typescript: {
        inputType: `{ readonly measure: ${measureUnionTs}; readonly op?: "count" | "sum" | "avg" | "min" | "max" | "variance" | "stddev" | "countDistinct"; readonly groupBy?: string; readonly groups?: number; readonly equals?: Partial<ZelavisAppCollections[${JSON.stringify(collection)}]> }`,
        outputType: `{ readonly count: number; readonly sum: number; readonly avg: number | null; readonly min: number | null; readonly max: number | null; readonly groups?: ReadonlyArray<Record<string, unknown>> }`,
      },
      semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
      ...(readAccess ? { access: readAccess } : {}),
      ...(exposure ? { exposure } : {}),
    });
  }

  // 9. Data Lens: Graph / Reference Traversal (iff `declarations.edges.length > 0`)
  if (declarations.edges.length > 0) {
    const edgeNames = declarations.edges.map((e) => e.name);
    const edgeTargets = declarations.edges.map((e) => `${e.name} -> ${e.collection}`).join(", ");
    const relatedBodySchema: Record<string, unknown> = {
      type: "object",
      required: ["id", "edge"],
      properties: {
        id: { type: "string", description: `Starting \`${collection}\` document ID.` },
        edge: {
          type: "string",
          enum: edgeNames,
          description: `Declared graph edge to traverse (${edgeTargets}).`,
        },
        direction: {
          type: "string",
          enum: ["outbound", "inbound"],
          default: "outbound",
          description: "Follow outbound links from this document or inbound links to it.",
        },
        maxDepth: {
          type: "integer",
          default: 1,
          description: "Maximum graph hops (1..8).",
        },
        limit: {
          type: "integer",
          default: 50,
        },
      },
      additionalProperties: false,
    };
    const edgeUnionTs = edgeNames.map((e) => JSON.stringify(e)).join(" | ");
    capabilities.push({
      id: `collections.${collection}.related`,
      name: `collections.${collection}.related`,
      plane: "project",
      origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "graph" },
      resource: collection,
      action: "related",
      title: `Traverse ${collection} graph links`,
      summary: `Follow graph edges (${edgeTargets}) from \`${collection}\``,
      description: `Traverses declared reference edges (${edgeTargets}) using the \`zelavis/db\` graph lens.`,
      tags: [tag, "collections", "lens:graph"],
      http: { method: "POST", path: `${base}/related`, style: "rpc" },
      input: {
        pathParams: {},
        queryParams: {},
        bodySchema: relatedBodySchema,
        bodyRequired: true,
        combinedJsonSchema: combineCapabilityInputSchema({
          pathParamNames: [],
          pathParams: {},
          queryParams: {},
          bodySchema: relatedBodySchema,
          bodyRequired: true,
        }),
      },
      outputSchema: {
        type: "object",
        required: ["documents"],
        properties: {
          documents: { type: "array", items: { type: "object", additionalProperties: true } },
          visited: { type: "integer" },
          maxDepthReached: { type: "integer" },
        },
        additionalProperties: true,
      },
      typescript: {
        inputType: `{ readonly id: string; readonly edge: ${edgeUnionTs}; readonly direction?: "outbound" | "inbound"; readonly maxDepth?: number; readonly limit?: number }`,
        outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<Record<string, unknown>>>; readonly visited?: number; readonly maxDepthReached?: number }`,
      },
      semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
      ...(readAccess ? { access: readAccess } : {}),
      ...(exposure ? { exposure } : {}),
    });
  }

  // 10. Data Lens: Spatial Query (iff `declarations.spatial` exists)
  if (declarations.spatial !== undefined) {
    const geoFields = [...declarations.spatial.fields];
    const spatialBodySchema: Record<string, unknown> = {
      type: "object",
      oneOf: [{ required: ["near", "radiusMeters"] }, { required: ["within"] }],
      properties: {
        field: {
          type: "string",
          enum: geoFields,
          default: geoFields[0],
          description: `Indexed WGS84 geometry field (${geoFields.join(", ")}).`,
        },
        near: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "Center WGS84 coordinate `[longitude, latitude]`.",
        },
        radiusMeters: {
          type: "number",
          description: "Great-circle search radius in meters.",
        },
        within: {
          type: "object",
          description: "Bounding box in WGS84 degrees. A box crossing the antimeridian has west greater than east.",
          properties: Object.fromEntries(["west", "south", "east", "north"].map((side) => [side, { type: "number" }])),
          required: ["west", "south", "east", "north"],
          additionalProperties: false,
        },
        limit: {
          type: "integer",
          default: 50,
        },
      },
      additionalProperties: false,
    };
    const geoUnionTs = geoFields.map((f) => JSON.stringify(f)).join(" | ");
    capabilities.push({
      id: `collections.${collection}.spatial`,
      name: `collections.${collection}.spatial`,
      plane: "project",
      origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "spatial" },
      resource: collection,
      action: "spatial",
      title: `Spatial search in ${collection}`,
      summary: `Find \`${collection}\` documents near a WGS84 coordinate or within a bounding box`,
      description: `Queries the \`zelavis/db\` spatial cell index (resolution ${declarations.spatial.resolution}) over [${geoFields.join(", ")}].`,
      tags: [tag, "collections", "lens:spatial"],
      http: { method: "POST", path: `${base}/spatial`, style: "rpc" },
      input: {
        pathParams: {},
        queryParams: {},
        bodySchema: spatialBodySchema,
        bodyRequired: true,
        combinedJsonSchema: combineCapabilityInputSchema({
          pathParamNames: [],
          pathParams: {},
          queryParams: {},
          bodySchema: spatialBodySchema,
          bodyRequired: true,
        }),
      },
      outputSchema: docListSchema,
      typescript: {
        inputType: `{ readonly field?: ${geoUnionTs}; readonly limit?: number } & ({ readonly near: readonly [number, number]; readonly radiusMeters: number } | { readonly within: { readonly west: number; readonly south: number; readonly east: number; readonly north: number } })`,
        outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>> }`,
      },
      semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
      ...(readAccess ? { access: readAccess } : {}),
      ...(exposure ? { exposure } : {}),
    });
  }

  // 11. Data Lens: Vector Similarity (iff `declarations.embedding` exists)
  if (declarations.embedding !== undefined) {
    const emb = declarations.embedding;
    const similarBodySchema: Record<string, unknown> = {
      type: "object",
      required: ["vector"],
      properties: {
        vector: {
          type: "array",
          items: { type: "number" },
          minItems: emb.dimension,
          maxItems: emb.dimension,
          description: `Query vector (${emb.dimension} floats from ${emb.model}@${emb.modelVersion}, compared by ${emb.metric}).`,
        },
        k: {
          type: "integer",
          default: 10,
          description: "Number of nearest neighbors to return.",
        },
        search: {
          type: "string",
          description: "Optional full-text query for Reciprocal Rank Fusion hybrid search.",
        },
      },
      additionalProperties: false,
    };
    capabilities.push({
      id: `collections.${collection}.similar`,
      name: `collections.${collection}.similar`,
      plane: "project",
      origin: { kind: "collection", collection, schemaVersion: schema.version, ...(surface ? { surface } : {}), dataLens: "vector" },
      resource: collection,
      action: "similar",
      title: `Vector similarity search in ${collection}`,
      summary: `Find nearest \`${collection}\` documents on \`${emb.field}\` (${emb.model}@${emb.modelVersion})`,
      description: `Queries the \`zelavis/db\` vector lens on \`${emb.field}\` (${emb.dimension} dims, ${emb.metric} metric, ${emb.model}@${emb.modelVersion}).`,
      tags: [tag, "collections", "lens:vector"],
      http: { method: "POST", path: `${base}/similar`, style: "rpc" },
      input: {
        pathParams: {},
        queryParams: {},
        bodySchema: similarBodySchema,
        bodyRequired: true,
        combinedJsonSchema: combineCapabilityInputSchema({
          pathParamNames: [],
          pathParams: {},
          queryParams: {},
          bodySchema: similarBodySchema,
          bodyRequired: true,
        }),
      },
      outputSchema: docListSchema,
      typescript: {
        inputType: `{ readonly vector: ReadonlyArray<number>; readonly k?: number; readonly search?: string }`,
        outputType: `{ readonly documents: ReadonlyArray<ZelavisDocument<ZelavisAppCollections[${JSON.stringify(collection)}]>> }`,
      },
      semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false },
      ...(readAccess ? { access: readAccess } : {}),
      ...(exposure ? { exposure } : {}),
    });
  }

  return { resource, capabilities };
}

export interface CollectionCapabilityProducerContext {
  readonly tenantRuntime?: TenantRuntimeApi;
  readonly appApiPrefix: string;
}

/**
 * Capability producer that inspects a Tenant's active `StoredCollectionSchema`s
 * (plus collection surface metadata) and emits domain resources + capabilities.
 */
export function createCollectionCapabilityProducer(): ZelavisCapabilityProducer<CollectionCapabilityProducerContext> {
  return {
    id: "zelavis.db.collections",
    produce: (ctx): Promise<ZelavisCapabilityProducerOutput> =>
      present(
        Effect.gen(function* () {
          if (!ctx.tenantRuntime) {
            return { resources: [], capabilities: [] };
          }
          const tenant = ctx.tenantRuntime;
          const [summaries, collectionsMeta] = yield* Effect.all(
            [
              integration(() => tenant.schemas.listCollections()),
              integration(() => tenant.documents.listCollections()),
            ],
            { concurrency: 2 },
          );
          const surfaceByName = new Map<string, Collection["surface"]>();
          for (const col of collectionsMeta) {
            surfaceByName.set(col.name, col.surface);
          }

          const activeSummaries = summaries.filter(
            (s) => s.activeVersion !== null && !isReservedCollectionName(s.collection),
          );

          const activeSchemas = yield* Effect.forEach(
            activeSummaries,
            (s) => integration(() => tenant.schemas.getActive(s.collection)),
            { concurrency: 4 },
          );

          const resources: ZelavisResourceDescriptor[] = [];
          const capabilities: ZelavisCapabilityDescriptor[] = [];
          for (const stored of activeSchemas) {
            if (!stored) continue;
            const compiled = compileCollectionSchemaCapabilities(stored, {
              appApiPrefix: ctx.appApiPrefix,
              surface: surfaceByName.get(stored.collection),
            });
            resources.push(compiled.resource);
            capabilities.push(...compiled.capabilities);
          }
          return { resources, capabilities };
        }),
      ),
  };
}

function equalsToWhereFilters(equalsObj: unknown): DocumentFilter[] {
  if (!equalsObj || typeof equalsObj !== "object" || Array.isArray(equalsObj)) {
    return [];
  }
  const filters: DocumentFilter[] = [];
  for (const [field, value] of Object.entries(equalsObj as Record<string, unknown>)) {
    if (value === undefined) continue;
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      filters.push({ path: field, op: "eq", value } as DocumentFilter);
    }
  }
  return filters;
}

export class CollectionCapabilityExecutionError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "CollectionCapabilityExecutionError";
    this.status = status;
  }
}

/**
 * Executes a compiled collection CRUD or Data-Lens action directly against
 * `TenantRuntimeApi`, enforcing active schema validation and lens preconditions.
 */
export function executeCollectionCapability(input: {
  readonly tenant: TenantRuntimeApi;
  readonly schema: StoredCollectionSchema;
  readonly action:
    | "list"
    | "query"
    | "get"
    | "create"
    | "update"
    | "delete"
    | "search"
    | "aggregate"
    | "related"
    | "spatial"
    | "similar";
  readonly id?: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
  /** Optional pushed-down Lens projection (`fields`, `include`, `includeCursors`, and `format: "document" | "row"`). */
  readonly projection?: ZelavisLensProjection;
  /** Verified caller principal for row-level ownership (`interfaces.ownerField`) enforcement. */
  readonly principal?: ZelavisPrincipal;
  /** Optional caller authorization check before pushing down cross-collection relation filters or includes. */
  readonly canReadCollection?: (targetCollection: string) => Promise<boolean> | boolean;
}): Promise<{ readonly status: number; readonly body: unknown }> {
  return present(
    Effect.gen(function* () {
      const { tenant, schema, action, principal } = input;
      const collection = schema.collection;
      const bodyObj =
        input.body && typeof input.body === "object" && !Array.isArray(input.body)
          ? (input.body as Record<string, unknown>)
          : {};
      const rawOwnerField = schema.interfaces?.ownerField;
      const ownerField = typeof rawOwnerField === "string" && rawOwnerField.trim().length > 0 ? rawOwnerField.trim() : undefined;
      const isWriteAction = action === "create" || action === "update" || action === "delete";
      const hasBroadPermission = isWriteAction
        ? principalHasPermission(principal, "database.write")
        : principalHasPermission(principal, "database.read");
      const enforceRowOwnership = ownerField !== undefined && !hasBroadPermission && !(action !== "create" && action !== "update" && action !== "delete" && schema.interfaces?.publicRead === true);
      if (enforceRowOwnership && (!principal || principal.type === "anonymous")) {
        throw new CollectionCapabilityExecutionError(401, "Authentication is required.");
      }
      const ownerId = enforceRowOwnership ? principal!.id : undefined;
      const ownerWhere: readonly DocumentFilter[] =
        enforceRowOwnership && ownerField !== undefined && ownerId !== undefined
          ? [{ path: ownerField, op: "eq", value: ownerId } as DocumentFilter]
          : [];
      const isOwnedDoc = (doc: { readonly data?: unknown }): boolean => {
        if (!enforceRowOwnership || ownerField === undefined || ownerId === undefined) return true;
        return isRecord(doc.data) && doc.data[ownerField] === ownerId;
      };
      const declarations = deriveDeclarations(schema.version, schema.fields);
      const bodySelect = Array.isArray(bodyObj.select)
        ? bodyObj.select.filter((item): item is string => typeof item === "string")
        : undefined;
      const rawSelect = normalizeLensSelectFields(
        input.projection?.fields ?? bodySelect ?? parseSelectQueryParam(input.query.get("select")),
      );
      const selectFields = rawSelect && input.projection?.include && input.projection.include.length > 0
        ? normalizeLensSelectFields([
            ...rawSelect,
            ...input.projection.include
              .map((inc) => declarations.edges.find((e) => e.name === inc.edge || e.path === inc.edge)?.name)
              .filter((p): p is string => Boolean(p)),
          ])
        : rawSelect;
      const rawFormat = input.projection?.format ?? bodyObj.format ?? input.query.get("format");
      const outputFormat: ZelavisLensOutputFormat = rawFormat === "row" ? "row" : "document";

      const resolveRelationFilters = (
        rawRelated: unknown,
      ): Effect.Effect<{ readonly empty: boolean; readonly filters: readonly DocumentFilter[] }, unknown> =>
        Effect.gen(function* () {
          if (!Array.isArray(rawRelated) || rawRelated.length === 0) {
            return { empty: false, filters: [] };
          }
          const filters: DocumentFilter[] = [];
          for (const rawClause of rawRelated) {
            if (!isRecord(rawClause)) {
              throw new CollectionCapabilityExecutionError(400, "Each `related` filter clause must be an object.");
            }
            const edgeName =
              typeof rawClause.edge === "string"
                ? rawClause.edge
                : typeof rawClause.reference === "string"
                  ? rawClause.reference
                  : "";
            const edgeDecl = declarations.edges.find((e) => e.name === edgeName || e.path === edgeName);
            if (!edgeDecl) {
              throw new CollectionCapabilityExecutionError(
                400,
                `Unknown relation edge "${edgeName}" on collection "${collection}".`,
              );
            }
            if (isReservedCollectionName(edgeDecl.collection)) {
              throw new CollectionCapabilityExecutionError(403, "Related collection is unavailable to this caller.");
            }
            if (input.canReadCollection) {
              const allowed = yield* integration(() => Promise.resolve(input.canReadCollection!(edgeDecl.collection)));
              if (!allowed) {
                throw new CollectionCapabilityExecutionError(403, "Related collection is unavailable to this caller.");
              }
            }
            const targetWhere: DocumentFilter[] = [
              ...equalsToWhereFilters(rawClause.equals),
              ...(Array.isArray(rawClause.where) ? (rawClause.where as DocumentFilter[]) : []),
            ];
            let targetIds: string[];
            if (typeof rawClause.id === "string" && rawClause.id.length > 0) {
              if (targetWhere.length === 0) {
                targetIds = [rawClause.id];
              } else {
                const matched = yield* integration(() =>
                  tenant.documents.findMany({
                    collection: edgeDecl.collection,
                    where: targetWhere,
                    limit: 500,
                  }),
                );
                targetIds = matched.some((d) => d.id === rawClause.id) ? [rawClause.id] : [];
              }
            } else {
              const matched = yield* integration(() =>
                tenant.documents.findMany({
                  collection: edgeDecl.collection,
                  ...(targetWhere.length > 0 ? { where: targetWhere } : {}),
                  limit: 500,
                }),
              );
              targetIds = matched.map((d) => d.id);
            }
            if (targetIds.length === 0) {
              return { empty: true, filters: [] };
            }
            filters.push({
              path: edgeDecl.path,
              op: "in",
              value: targetIds,
            } as unknown as DocumentFilter);
          }
          return { empty: false, filters };
        });

      const attachIncludedRelations = (
        docs: readonly Record<string, unknown>[],
      ): Effect.Effect<readonly Record<string, unknown>[], unknown> =>
        Effect.gen(function* () {
          const includes = input.projection?.include;
          if (!includes || includes.length === 0 || docs.length === 0) return docs;
          const expandedMaps = new Map<string, ReadonlyMap<string, Record<string, unknown>>>();
          for (const inc of includes) {
            const edgeDecl = declarations.edges.find((e) => e.name === inc.edge || e.path === inc.edge);
            if (!edgeDecl || isReservedCollectionName(edgeDecl.collection)) continue;
            if (input.canReadCollection) {
              const allowed = yield* integration(() => Promise.resolve(input.canReadCollection!(edgeDecl.collection)));
              if (!allowed) continue;
            }
            const ids = new Set<string>();
            for (const doc of docs) {
              const data = isRecord(doc.data) ? doc.data : undefined;
              const refVal = data ? data[edgeDecl.name] : undefined;
              if (typeof refVal === "string" && refVal.length > 0) {
                ids.add(refVal);
              } else if (isRecord(refVal) && typeof refVal.id === "string" && refVal.id.length > 0) {
                ids.add(refVal.id);
              } else if (Array.isArray(refVal)) {
                for (const item of refVal) {
                  if (typeof item === "string" && item.length > 0) ids.add(item);
                  else if (isRecord(item) && typeof item.id === "string" && item.id.length > 0) {
                    ids.add(item.id);
                  }
                }
              }
            }
            if (ids.size === 0) continue;
            const incSelect = normalizeLensSelectFields(inc.fields);
            const relatedDocs = yield* integration(() =>
              tenant.documents.findByIds({
                collection: edgeDecl.collection,
                ids: [...ids],
                ...(incSelect ? { select: incSelect } : {}),
              }),
            );
            const byId = new Map<string, Record<string, unknown>>();
            for (const rDoc of relatedDocs) {
              byId.set(rDoc.id, rDoc as unknown as Record<string, unknown>);
            }
            expandedMaps.set(edgeDecl.name, byId);
          }
          if (expandedMaps.size === 0) return docs;
          return docs.map((doc) => {
            const nextDoc: Record<string, unknown> = { ...doc };
            const data = isRecord(doc.data) ? doc.data : undefined;
            for (const inc of includes) {
              const edgeDecl = declarations.edges.find((e) => e.name === inc.edge || e.path === inc.edge);
              if (!edgeDecl) continue;
              const map = expandedMaps.get(edgeDecl.name);
              const refVal = data ? data[edgeDecl.name] : undefined;
              if (typeof refVal === "string") {
                nextDoc[edgeDecl.name] = map?.get(refVal) ?? null;
              } else if (Array.isArray(refVal)) {
                nextDoc[edgeDecl.name] = refVal
                  .map((item) =>
                    typeof item === "string"
                      ? map?.get(item)
                      : isRecord(item) && typeof item.id === "string"
                        ? map?.get(item.id)
                        : undefined,
                  )
                  .filter((item): item is Record<string, unknown> => item !== undefined);
              } else if (isRecord(refVal) && typeof refVal.id === "string") {
                nextDoc[edgeDecl.name] = map?.get(refVal.id) ?? null;
              } else {
                nextDoc[edgeDecl.name] = null;
              }
            }
            return nextDoc;
          });
        });

      const finish = (status: number, body: unknown) => ({
        status,
        body: applyLensOutputFormat(body, outputFormat),
      });

      if (action === "list") {
        const rawFirst = input.query.get("first");
        const rawLimit = input.query.get("limit") ?? rawFirst;
        const limit = rawLimit !== null ? Math.min(500, Math.max(1, Number(rawLimit) || 50)) : 50;
        const rawOffset = input.query.get("offset");
        const offset = rawOffset !== null ? Math.max(0, Number(rawOffset) || 0) : undefined;
        const afterCursor = input.query.get("after") ?? undefined;
        const orderByField = input.query.get("orderBy") ?? undefined;
        const direction = input.query.get("direction") === "desc" ? ("desc" as const) : ("asc" as const);
        const wantCursors = Boolean(afterCursor || rawFirst !== null || input.projection?.includeCursors);

        if (wantCursors && offset === undefined) {
          const page = yield* integration(() =>
            tenant.documents.findPage({
              collection,
              ...(ownerWhere.length > 0 ? { where: [...ownerWhere] } : {}),
              limit,
              ...(afterCursor ? { after: afterCursor as DocumentCursor } : {}),
              ...(orderByField ? { orderBy: [{ path: orderByField, direction }] } : {}),
              ...(selectFields ? { select: selectFields } : {}),
              cursors: true,
            }),
          );
          const docs = yield* attachIncludedRelations(page.documents as unknown as readonly Record<string, unknown>[]);
          return finish(
            200,
            buildRelayPageEnvelope({
              documents: docs,
              cursors: page.cursors,
              next: page.next,
            }),
          );
        }

        const rawDocs = yield* integration(() =>
          tenant.documents.findMany({
            collection,
            ...(ownerWhere.length > 0 ? { where: [...ownerWhere] } : {}),
            limit,
            ...(offset !== undefined ? { offset } : {}),
            ...(orderByField ? { orderBy: [{ path: orderByField, direction }] } : {}),
            ...(selectFields ? { select: selectFields } : {}),
          }),
        );
        const documents = yield* attachIncludedRelations(rawDocs as unknown as readonly Record<string, unknown>[]);
        return finish(200, { documents });
      }

      if (action === "query") {
        const eqFilters = equalsToWhereFilters(bodyObj.equals);
        const rawWhere = Array.isArray(bodyObj.where) ? (bodyObj.where as DocumentFilter[]) : [];
        const rel = yield* resolveRelationFilters(bodyObj.related);
        if (rel.empty) {
          const wantCursors = Boolean(bodyObj.after || bodyObj.first !== undefined || input.projection?.includeCursors);
          return finish(
            200,
            wantCursors
              ? buildRelayPageEnvelope({ documents: [] })
              : { documents: [] },
          );
        }
        const where = [...eqFilters, ...rawWhere, ...rel.filters, ...ownerWhere];
        const rawLimit = typeof bodyObj.limit === "number"
          ? bodyObj.limit
          : typeof bodyObj.first === "number"
            ? bodyObj.first
            : undefined;
        const limit = rawLimit !== undefined ? Math.min(500, Math.max(1, rawLimit)) : 50;
        const offset = typeof bodyObj.offset === "number" ? Math.max(0, bodyObj.offset) : undefined;
        const afterCursor = typeof bodyObj.after === "string" && bodyObj.after.length > 0 ? bodyObj.after : undefined;
        const orderBy = Array.isArray(bodyObj.orderBy) ? (bodyObj.orderBy as DocumentSort[]) : undefined;
        const wantCursors = Boolean(afterCursor || bodyObj.first !== undefined || input.projection?.includeCursors);

        if (wantCursors && offset === undefined) {
          const page = yield* integration(() =>
            tenant.documents.findPage({
              collection,
              ...(where.length > 0 ? { where } : {}),
              ...(orderBy ? { orderBy } : {}),
              limit,
              ...(afterCursor ? { after: afterCursor as DocumentCursor } : {}),
              ...(selectFields ? { select: selectFields } : {}),
              cursors: true,
            }),
          );
          const docs = yield* attachIncludedRelations(page.documents as unknown as readonly Record<string, unknown>[]);
          return finish(
            200,
            buildRelayPageEnvelope({
              documents: docs,
              cursors: page.cursors,
              next: page.next,
            }),
          );
        }

        const rawDocs = yield* integration(() =>
          tenant.documents.findMany({
            collection,
            ...(where.length > 0 ? { where } : {}),
            ...(orderBy ? { orderBy } : {}),
            limit,
            ...(offset !== undefined ? { offset } : {}),
            ...(selectFields ? { select: selectFields } : {}),
          }),
        );
        const documents = yield* attachIncludedRelations(rawDocs as unknown as readonly Record<string, unknown>[]);
        return finish(200, { documents });
      }

      if (action === "get") {
        if (!input.id) {
          throw new CollectionCapabilityExecutionError(400, "Document ID is required.");
        }
        const doc = yield* integration(() =>
          tenant.documents.findById({
            collection,
            id: input.id!,
            ...(selectFields && !enforceRowOwnership ? { select: selectFields } : {}),
          }),
        );
        if (!doc || !isOwnedDoc(doc)) {
          throw new CollectionCapabilityExecutionError(404, `Document "${input.id}" not found in "${collection}".`);
        }
        const projected = selectFields && enforceRowOwnership
          ? (yield* integration(() => tenant.documents.findById({ collection, id: input.id!, select: selectFields }))) ?? doc
          : doc;
        const expanded = yield* attachIncludedRelations([projected as unknown as Record<string, unknown>]);
        return finish(200, expanded[0]!);
      }

      if (action === "create") {
        const rawData = bodyObj.data;
        if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
          throw new CollectionCapabilityExecutionError(400, "Request body must contain a `data` object.");
        }
        const dataRecord: Record<string, unknown> = { ...(rawData as Record<string, unknown>) };
        if (enforceRowOwnership && ownerField !== undefined && ownerId !== undefined) {
          if (dataRecord[ownerField] !== undefined && dataRecord[ownerField] !== ownerId) {
            throw new CollectionCapabilityExecutionError(403, "Cannot create a document owned by another account.");
          }
          dataRecord[ownerField] = ownerId;
        }
        const data = dataRecord as JsonObject;
        const validation = yield* integration(() => tenant.schemas.validate(collection, data));
        if (!validation.valid) {
          throw new CollectionCapabilityExecutionError(
            400,
            `Schema validation failed for "${collection}": ${validation.issues.map((i) => `${i.path} ${i.message}`).join("; ")}`,
          );
        }
        const exists = yield* integration(() => tenant.documents.collectionExists(collection));
        if (!exists) {
          yield* integration(() =>
            tenant.documents.createCollection({
              name: collection,
              ...(declarations.analyzer ? { analyzer: declarations.analyzer } : {}),
              ...(declarations.measures.length > 0 ? { measures: declarations.measures } : {}),
              ...(declarations.edges.length > 0 ? { edges: declarations.edges } : {}),
              ...(declarations.spatial ? { spatial: declarations.spatial } : {}),
              ...(declarations.embedding ? { embedding: declarations.embedding } : {}),
            }),
          );
        }
        const created = yield* integration(() =>
          tenant.documents.insert({
            collection,
            ...(typeof bodyObj.id === "string" && bodyObj.id.length > 0 ? { id: bodyObj.id } : {}),
            ...(typeof bodyObj.idempotencyKey === "string" && bodyObj.idempotencyKey.length > 0
              ? { idempotencyKey: bodyObj.idempotencyKey }
              : {}),
            data,
          }),
        );
        return { status: 201, body: created };
      }

      if (action === "update") {
        if (!input.id) {
          throw new CollectionCapabilityExecutionError(400, "Document ID is required.");
        }
        const rawPatchData = bodyObj.data;
        if (!rawPatchData || typeof rawPatchData !== "object" || Array.isArray(rawPatchData)) {
          throw new CollectionCapabilityExecutionError(400, "Request body must contain a `data` object.");
        }
        const mode: "merge" | "replace" = bodyObj.mode === "replace" ? "replace" : "merge";
        const current = yield* integration(() => tenant.documents.findById({ collection, id: input.id! }));
        if (!current) {
          throw new CollectionCapabilityExecutionError(404, `Document "${input.id}" not found in "${collection}".`);
        }
        if (!isOwnedDoc(current)) {
          throw new CollectionCapabilityExecutionError(403, "Cannot modify a document owned by another account.");
        }
        const patchRecord: Record<string, unknown> = { ...(rawPatchData as Record<string, unknown>) };
        if (enforceRowOwnership && ownerField !== undefined && ownerId !== undefined) {
          if (patchRecord[ownerField] !== undefined && patchRecord[ownerField] !== ownerId) {
            throw new CollectionCapabilityExecutionError(403, "Cannot transfer document ownership to another account.");
          }
          if (mode === "replace") patchRecord[ownerField] = ownerId;
        }
        const patchData = patchRecord as JsonObject;
        const candidateData: JsonObject =
          mode === "replace"
            ? patchData
            : ({ ...current.data, ...patchData } as JsonObject);
        const validation = yield* integration(() => tenant.schemas.validate(collection, candidateData));
        if (!validation.valid) {
          throw new CollectionCapabilityExecutionError(
            400,
            `Schema validation failed for "${collection}": ${validation.issues.map((i) => `${i.path} ${i.message}`).join("; ")}`,
          );
        }
        const updated = yield* integration(() =>
          tenant.documents.update({
            collection,
            id: input.id!,
            data: patchData,
            mode,
            ...(typeof bodyObj.expectedVersion === "number" ? { expectedVersion: bodyObj.expectedVersion } : {}),
            ...(typeof bodyObj.idempotencyKey === "string" ? { idempotencyKey: bodyObj.idempotencyKey } : {}),
          }),
        );
        return { status: 200, body: updated };
      }

      if (action === "delete") {
        if (!input.id) {
          throw new CollectionCapabilityExecutionError(400, "Document ID is required.");
        }
        if (enforceRowOwnership) {
          const current = yield* integration(() => tenant.documents.findById({ collection, id: input.id! }));
          if (!current) {
            throw new CollectionCapabilityExecutionError(404, `Document "${input.id}" not found in "${collection}".`);
          }
          if (!isOwnedDoc(current)) {
            throw new CollectionCapabilityExecutionError(403, "Cannot delete a document owned by another account.");
          }
        }
        const rawExpected = input.query.get("expectedVersion");
        const expectedVersion = rawExpected !== null ? Number(rawExpected) : undefined;
        const deleted = yield* integration(() =>
          tenant.documents.delete({
            collection,
            id: input.id!,
            ...(expectedVersion !== undefined && Number.isSafeInteger(expectedVersion) ? { expectedVersion } : {}),
          }),
        );
        return { status: 200, body: { deleted, id: input.id } };
      }

      if (action === "search") {
        if (!declarations.analyzer) {
          throw new CollectionCapabilityExecutionError(400, `Collection "${collection}" has no full-text search lens.`);
        }
        const search = typeof bodyObj.search === "string" ? bodyObj.search.trim() : "";
        if (!search) {
          throw new CollectionCapabilityExecutionError(400, "`search` query string is required.");
        }
        const limit = typeof bodyObj.limit === "number" ? Math.min(200, Math.max(1, bodyObj.limit)) : 25;
        const documents = yield* integration(() =>
          tenant.documents.findMany({
            collection,
            search,
            ...(ownerWhere.length > 0 ? { where: [...ownerWhere] } : {}),
            ...(typeof bodyObj.fuzzy === "boolean" ? { fuzzy: bodyObj.fuzzy } : {}),
            ...(typeof bodyObj.prefix === "boolean" ? { prefix: bodyObj.prefix } : {}),
            ...(typeof bodyObj.highlight === "boolean" ? { highlight: bodyObj.highlight } : {}),
            limit,
            ...(selectFields ? { select: selectFields } : {}),
          }),
        );
        return finish(200, { documents });
      }

      if (action === "aggregate") {
        const measure = typeof bodyObj.measure === "string" ? bodyObj.measure : "";
        if (!declarations.measures.some((m) => m.name === measure)) {
          throw new CollectionCapabilityExecutionError(400, `Unknown measure "${measure}" on collection "${collection}".`);
        }
        const op = (typeof bodyObj.op === "string" ? bodyObj.op : "sum") as MeasureOperation;
        const eqFilters = equalsToWhereFilters(bodyObj.equals);
        const rawWhere = Array.isArray(bodyObj.where) ? (bodyObj.where as DocumentFilter[]) : [];
        const rel = yield* resolveRelationFilters(bodyObj.related);
        if (rel.empty) {
          if (typeof bodyObj.groupBy === "string" && bodyObj.groupBy.length > 0) {
            return { status: 200, body: { groups: [] } };
          }
          return { status: 200, body: { value: 0, documents: 0 } };
        }
        const where = [...eqFilters, ...rawWhere, ...rel.filters, ...ownerWhere];
        if (typeof bodyObj.groupBy === "string" && bodyObj.groupBy.length > 0) {
          const groups = yield* integration(() =>
            tenant.documents.summarizeBy({
              collection,
              measure,
              op,
              groupBy: bodyObj.groupBy as string,
              ...(typeof bodyObj.groups === "number" ? { groups: bodyObj.groups } : {}),
              ...(where.length > 0 ? { where } : {}),
            }),
          );
          return { status: 200, body: { groups } };
        }
        const summary = yield* integration(() =>
          tenant.documents.summarize({
            collection,
            measure,
            op,
            ...(where.length > 0 ? { where } : {}),
          }),
        );
        return { status: 200, body: summary };
      }

      if (action === "related") {
        const startId = typeof bodyObj.id === "string" ? bodyObj.id : "";
        const edgeName = typeof bodyObj.edge === "string" ? bodyObj.edge : "";
        const edgeDecl = declarations.edges.find((e) => e.name === edgeName);
        if (!startId || !edgeDecl) {
          throw new CollectionCapabilityExecutionError(400, `Valid \`id\` and declared \`edge\` are required on "${collection}".`);
        }
        if (enforceRowOwnership) {
          const startDoc = yield* integration(() => tenant.documents.findById({ collection, id: startId }));
          if (!startDoc || !isOwnedDoc(startDoc)) {
            throw new CollectionCapabilityExecutionError(404, `Document "${startId}" not found in "${collection}".`);
          }
        }
        const direction: "outbound" | "inbound" = bodyObj.direction === "inbound" ? "inbound" : "outbound";
        const maxDepth = typeof bodyObj.maxDepth === "number" ? Math.min(8, Math.max(1, bodyObj.maxDepth)) : 1;
        const limit = typeof bodyObj.limit === "number" ? Math.min(200, Math.max(1, bodyObj.limit)) : 50;
        if (maxDepth > 1 && direction === "outbound" && edgeDecl.collection === collection) {
          const traversed = yield* integration(() =>
            tenant.documents.traverse({
              collection,
              id: startId,
              edge: edgeName,
              maxDepth,
              maxVisits: limit,
            }),
          );
          return { status: 200, body: traversed };
        }
        const targetCollection = direction === "outbound" ? edgeDecl.collection : collection;
        const documents = yield* integration(() =>
          tenant.documents.findMany({
            collection: targetCollection,
            linked: {
              collection,
              id: startId,
              edge: edgeName,
              direction,
            },
            limit,
            ...(selectFields ? { select: selectFields } : {}),
          }),
        );
        return finish(200, { documents });
      }

      if (action === "spatial") {
        if (!declarations.spatial) {
          throw new CollectionCapabilityExecutionError(400, `Collection "${collection}" has no spatial lens.`);
        }
        const field = typeof bodyObj.field === "string" ? bodyObj.field : declarations.spatial.fields[0]!;
        if (!declarations.spatial.fields.includes(field)) {
          throw new CollectionCapabilityExecutionError(400, `Field "${field}" is not spatially indexed on "${collection}".`);
        }
        const { near, radiusMeters, within } = bodyObj;
        let geometryFilter: SpatialFilter;
        if (within !== undefined) {
          if (near !== undefined || radiusMeters !== undefined || !isRecord(within)) {
            throw new CollectionCapabilityExecutionError(400, "Provide either a bounding box or a center and radius.");
          }
          const { west, south, east, north } = within;
          if (!isFiniteNumber(west) || !isFiniteNumber(south) || !isFiniteNumber(east) || !isFiniteNumber(north) ||
              Math.abs(west) > 180 || Math.abs(east) > 180 || Math.abs(south) > 90 || Math.abs(north) > 90 || south > north) {
            throw new CollectionCapabilityExecutionError(400, "Invalid WGS84 bounding box.");
          }
          geometryFilter = { field, within: { west, south, east, north } };
        } else {
          if (!Array.isArray(near) || near.length !== 2 || !isFiniteNumber(near[0]) || !isFiniteNumber(near[1]) ||
              Math.abs(near[0]) > 180 || Math.abs(near[1]) > 90 || !isFiniteNumber(radiusMeters) || radiusMeters <= 0) {
            throw new CollectionCapabilityExecutionError(400, "A WGS84 center and positive radiusMeters are required.");
          }
          geometryFilter = { field, near: [near[0], near[1]], radius: radiusMeters };
        }
        const limit = typeof bodyObj.limit === "number" ? Math.min(200, Math.max(1, bodyObj.limit)) : 50;
        const documents = yield* integration(() =>
          tenant.documents.findMany({
            collection,
            geometry: geometryFilter,
            ...(ownerWhere.length > 0 ? { where: [...ownerWhere] } : {}),
            limit,
            ...(selectFields ? { select: selectFields } : {}),
          }),
        );
        return finish(200, { documents });
      }

      // action === "similar"
      if (!declarations.embedding) {
        throw new CollectionCapabilityExecutionError(400, `Collection "${collection}" has no vector embedding lens.`);
      }
      const emb = declarations.embedding;
      const vector = bodyObj.vector;
      if (
        !Array.isArray(vector) ||
        vector.length !== emb.dimension ||
        !vector.every((n): n is number => typeof n === "number" && Number.isFinite(n))
      ) {
        throw new CollectionCapabilityExecutionError(
          400,
          `\`vector\` must be an array of ${emb.dimension} finite numbers.`,
        );
      }
      const k = typeof bodyObj.k === "number" ? Math.min(200, Math.max(1, bodyObj.k)) : 10;
      const search = typeof bodyObj.search === "string" && bodyObj.search.trim().length > 0 ? bodyObj.search.trim() : undefined;
      const documents = yield* integration(() =>
        tenant.documents.findMany({
          collection,
          similar: {
            field: emb.field,
            vector,
            k,
          },
          ...(ownerWhere.length > 0 ? { where: [...ownerWhere] } : {}),
          ...(search ? { search } : {}),
          limit: k,
          ...(selectFields ? { select: selectFields } : {}),
        }),
      );
      return finish(200, { documents });
    }),
  );
}
