import { trimEnds } from "../core/trim.js";
import { isPositiveInteger } from "../core/json-validation.js";
import { Cause, Effect } from "effect";
import { evaluate, integration, present, integrationValue, unwrapFailure } from "../core/runtime/effect-boundary.js";
import {
  createMappedJsonErrorResponse,
  type ZelavisPrincipal,
  type ZelavisServerErrorStatusRule,
  type ZelavisEndpointGroup,
  type ZelavisRuntimeService,
  type ZelavisServerRoute,
} from "../core/index.js";
import { STORAGE_ENGINES } from "./storage-engine.js";
import { RESTORE_MODES } from "./backup.js";
import { followerFailureBody } from "./leader.js";
import { APP_TENANT_ID, AUTH_TENANT_ID, LEGACY_AUTH_SETTINGS_TENANT_ID, SERVICE_TENANT_PREFIX, SYSTEM_TENANT_ID } from "./naming.js";
import { collectionToSystemNamespace } from "./system-store.js";
import type { AggregateDefinition } from "./aggregates.js";
import type { ImportSource } from "./imports.js";
import type { MergeResolution } from "./branch-merge.js";
import type { DatabaseRuntimeApi } from "./runtime-api.js";
import { partitionKeyFor, tenantOfPartition } from "./topology.js";
import type {
  CollectionSurface,
  DocumentCursor,
  DocumentFilter,
  DocumentSort,
  JsonObject,
  IndexDefinition,
  IndexField,
  CheckConstraint,
  ReferenceConstraint,
  RelatedFilter,
  DocumentWrite,
  OutboxEmit,
  Analyzer,
  Document,
  HighlightOptions,
  SpatialFilter,
  SpatialIndex,
  EmbeddingIndex,
  EdgeDefinition,
  MeasureDefinition,
  LinkFilter,
  SimilarFilter,
  MeasureOperation,
} from "./documents.js";
import type {
  AggregateOperation,
  InterpolateInput,
  MovingInput,
  RangeInput,
  TagFilter,
  WindowsInput,
} from "./time-series.js";
import type { KeyValueWrite, KvCursor } from "./key-value.js";
import type { CrossTenantIndexDefinition } from "./cross-tenant-index.js";
import { readHybridSearch, readSearchStatistics } from "./search-options.js";

function readBodyObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {};
  }

  return body as Record<string, unknown>;
}

/**
 * The at-most-once key a write may carry.
 *
 * Retrying is normal over a network, and a caller that never saw the response
 * cannot tell whether its insert happened. The key lets the store answer the
 * retry with the first attempt's result rather than applying it twice.
 */
function readIdempotencyKey(
  input: Record<string, unknown>,
): { idempotencyKey?: string } {
  const key = readString(input.idempotencyKey);
  return key ? { idempotencyKey: key } : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Refused because the caller asked for a Tenant that is not its own.
 *
 * Distinct from a malformed request: the request is well formed and the answer
 * is that this caller may not have it, which is a 403 rather than a 400.
 */
export class TenantNotPermitted extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantNotPermitted";
  }
}

/**
 * Whether this caller may name the Tenant it addresses.
 *
 * `database.inspect` is the operator's view of the database — the dashboard
 * browsing tables across an installation — so it carries the right to say
 * which Tenant. An App client holds `database.read`/`database.write` and no
 * inspect authority, and is confined to the Tenant the Platform signed for it.
 */
function mayChooseTenant(principal: ZelavisPrincipal | undefined): boolean {
  if (!principal) return false;
  // A wildcard holds every permission, exactly as the dispatcher reads one.
  const holds = (permission: string) =>
    permission === "database.inspect" || permission === "server.database.inspect" || permission === "*";
  if (principal.permissions?.some(holds)) return true;
  return Boolean(principal.grants?.some((grant) => holds(grant.permission)));
}

const SYSTEM_SENSITIVE_KEY =
  /secret|password|credential|token|private[-_]?key|master[-_]?key|api[-_]?key|encrypted|authorization[-_]?flow|authority|signing|bearer/u;

function redactJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        key,
        SYSTEM_SENSITIVE_KEY.test(key.toLowerCase()) ? "[redacted]" : redactJsonValue(child),
      ]),
    );
  }
  return value;
}

function redactSystemDocument<D extends { readonly id: string; readonly data: JsonObject }>(doc: D): D {
  const data = doc.data as Record<string, unknown>;
  const ns = typeof data.namespace === "string" ? data.namespace : "";
  const key = typeof data.key === "string" ? data.key : doc.id;
  const wholeRedacted =
    SYSTEM_SENSITIVE_KEY.test(`${ns}:${key}`.toLowerCase()) ||
    (ns === "zelavis.platform.auth" && key.startsWith("session:"));
  const redactedData: JsonObject = wholeRedacted
    ? ({ ...data, value: "[redacted]" } as JsonObject)
    : (redactJsonValue(data) as JsonObject);
  return { ...doc, data: redactedData };
}

function readOnlySystemTenantError(): never {
  throw new TenantNotPermitted("The Platform System Store tenant is read-only through the Database API.");
}

const guardedDatabaseCache = new WeakMap<DatabaseRuntimeApi, DatabaseRuntimeApi>();

function guardDatabaseForHttp(database: DatabaseRuntimeApi): DatabaseRuntimeApi {
  if (!database || typeof database.forTenant !== "function") return database;
  const cached = guardedDatabaseCache.get(database);
  if (cached) return cached;
  const deny = (): never => readOnlySystemTenantError();
  const isSystem = (tenantId: string) => tenantOfPartition(tenantId) === SYSTEM_TENANT_ID;

  const wrapped: DatabaseRuntimeApi = {
    ...database,
    branchTenant: (sourceTenant, targetTenant, options) => {
      if (isSystem(sourceTenant) || isSystem(targetTenant)) readOnlySystemTenantError();
      return database.branchTenant(sourceTenant, targetTenant, options);
    },
    mergeBranch: (branchTenant, options) => {
      if (isSystem(branchTenant)) readOnlySystemTenantError();
      return database.mergeBranch(branchTenant, options);
    },
    dropTenant: (tenantId) => {
      if (isSystem(tenantId)) readOnlySystemTenantError();
      return database.dropTenant(tenantId);
    },
    restoreTenantBackup: (tenantId, backup, options) => {
      if (isSystem(tenantId)) readOnlySystemTenantError();
      return database.restoreTenantBackup(tenantId, backup, options);
    },
    forTenant: (tenantId) => {
      const tenant = database.forTenant(tenantId);
      if (!isSystem(tenantId)) return tenant;
      return {
        ...tenant,
        documents: {
          ...tenant.documents,
          createCollection: deny,
          dropCollection: deny,
          insert: deny,
          update: deny,
          delete: deny,
          write: deny,
          transaction: deny,
          rewrite: deny,
          createIndex: deny,
          dropIndex: deny,
          setColumns: deny,
          analyze: deny,
          locate: deny,
          embed: deny,
          findById: (input) =>
            present(Effect.map(integration(() => tenant.documents.findById(input)), (doc) => (doc ? redactSystemDocument(doc) : undefined))),
          findByIds: (input) =>
            present(Effect.map(integration(() => tenant.documents.findByIds(input)), (docs) => docs.map(redactSystemDocument))),
          findMany: (input) =>
            present(Effect.map(integration(() => tenant.documents.findMany(input)), (docs) => docs.map(redactSystemDocument))),
          findPage: (input) =>
            present(Effect.map(integration(() => tenant.documents.findPage(input)), (page) => ({
              ...page,
              documents: page.documents.map(redactSystemDocument),
            }))),
          traverse: (input) =>
            present(Effect.map(integration(() => tenant.documents.traverse(input)), (result) => ({
              ...result,
              documents: result.documents.map(redactSystemDocument),
            }))),
        },
        kv: {
          ...tenant.kv,
          set: deny,
          remove: deny,
          clear: deny,
          write: deny,
          get: (namespace, key) =>
            present(Effect.map(integration(() => tenant.kv.get(namespace, key)), (entry) =>
              entry
                ? {
                    ...entry,
                    value: SYSTEM_SENSITIVE_KEY.test(`${namespace}:${key}`.toLowerCase())
                      ? ({ redacted: "[redacted]" } as JsonObject)
                      : (redactJsonValue(entry.value) as JsonObject),
                  }
                : undefined,
            )),
          scan: (namespace, options) =>
            present(Effect.map(integration(() => tenant.kv.scan(namespace, options)), (page) => ({
              ...page,
              entries: page.entries.map((entry) => ({
                ...entry,
                value: SYSTEM_SENSITIVE_KEY.test(`${namespace}:${entry.key}`.toLowerCase())
                  ? ({ redacted: "[redacted]" } as JsonObject)
                  : (redactJsonValue(entry.value) as JsonObject),
              })),
            }))),
        },
        events: {
          ...tenant.events,
          read: (input) =>
            present(Effect.map(integration(() => tenant.events.read(input)), (page) => ({
              ...page,
              events: page.events.map((event) => ({
                ...event,
                payload: redactJsonValue(event.payload) as JsonObject,
              })),
            }))),
        },
        schemas: {
          ...tenant.schemas,
          save: deny,
          activate: deny,
          import: deny,
        },
        aggregates: {
          ...tenant.aggregates,
          define: deny,
          drop: deny,
        },
        imports: {
          ...tenant.imports,
          run: deny,
        },
        projections: {
          ...tenant.projections,
          run: deny,
          rebuild: deny,
        },
        entities: {
          ...tenant.entities,
          send: deny,
          cancel: deny,
        },
        outbox: {
          ...tenant.outbox,
          emit: deny,
        },
      };
    },
  };
  guardedDatabaseCache.set(database, wrapped);
  return wrapped;
}

function databaseTenantIsVisible(tenantId: string): boolean {
  const tenant = tenantOfPartition(tenantId);
  return tenant !== AUTH_TENANT_ID && tenant !== LEGACY_AUTH_SETTINGS_TENANT_ID;
}

function requireVisibleDatabaseTenant(tenantId: string): string {
  if (!databaseTenantIsVisible(tenantId)) {
    throw new TenantNotPermitted("Auth storage is only available through the Auth API.");
  }
  return tenantId;
}

/**
 * Whether the caller may accept data loss in a failover promotion: an owner-level right of its own, not implied by
 * `database.replicate` (which lets a follower read and acknowledge). A wildcard holds it, as for every permission.
 */
const ACCEPT_DATA_LOSS = "database.failover.accept-data-loss";
function mayAcceptDataLoss(principal: ZelavisPrincipal | undefined): boolean {
  if (!principal) return false;
  const holds = (permission: string) => permission === ACCEPT_DATA_LOSS || permission === "*";
  return Boolean(principal.permissions?.some(holds) || principal.grants?.some((grant) => holds(grant.permission)));
}

/** Reads the Tenant a write-shaped schema request addresses. */
/** An import's source from a request body; the import itself validates every field. */
function importSourceOf(collection: string, input: Record<string, unknown>): ImportSource {
  return {
    collection,
    format: (readString(input.format) ?? "") as ImportSource["format"],
    text: typeof input.text === "string" ? input.text : "",
    ...(typeof input.idField === "string" ? { idField: input.idField } : {}),
    ...(input.types !== null && typeof input.types === "object" && !Array.isArray(input.types) ? { types: input.types as ImportSource["types"] } : {}),
    ...(typeof input.mode === "string" ? { mode: input.mode as ImportSource["mode"] } : {}),
  };
}

function tenantOf(
  service: DatabaseRuntimeApi,
  input: Record<string, unknown>,
  principal?: ZelavisPrincipal,
) {
  return service.forTenant(readTenantId(input.tenantId, principal));
}

/**
 * The Tenant a request addresses.
 *
 * The caller's own Tenant is the default and, for an App client, the only
 * answer: it arrives on the principal because the Platform resolved it from
 * the authenticated identity and signed it into the Gateway envelope. A
 * request may still name a Tenant, but naming a different one is an operator
 * act and is refused to anyone without inspect authority — otherwise every
 * App client could read every other Tenant by editing one field.
 */
function readTenantId(value: unknown, principal?: ZelavisPrincipal): string {
  const own = readString(principal?.metadata?.tenantId);
  const requested = readString(value);
  if (requested && requested !== own && !mayChooseTenant(principal)) {
    throw new TenantNotPermitted(
      "This caller may only address its own Tenant.",
    );
  }
  const tenantId = requested ?? own;
  if (!tenantId) throw new TypeError("A Tenant ID is required.");
  if (tenantOfPartition(tenantId) === SYSTEM_TENANT_ID && !mayChooseTenant(principal)) {
    throw new TenantNotPermitted("Inspecting the Platform System Store tenant requires database inspect authority.");
  }
  return requireVisibleDatabaseTenant(tenantId);
}

const VALID_COLLECTION_SURFACES = new Set<CollectionSurface>([
  "content-studio",
  "database",
]);

function readCollectionSurface(value: unknown): CollectionSurface | undefined {
  return typeof value === "string" && VALID_COLLECTION_SURFACES.has(value as CollectionSurface)
    ? (value as CollectionSurface)
    : undefined;
}

function readJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("A JSON object is required.");
  }

  return value as JsonObject;
}

const MEASURE_OPERATIONS = [
  "count", "sum", "avg", "min", "max", "variance", "stddev", "countDistinct",
] as const satisfies ReadonlyArray<MeasureOperation>;

function readMeasureOperation(value: unknown): MeasureOperation {
  const found = MEASURE_OPERATIONS.find((operation) => operation === value);
  if (found !== undefined) return found;

  // Listed from the one place that knows them; see the time-series operations.
  throw new TypeError(
    `Measure op must be one of ${MEASURE_OPERATIONS.map((operation) => `"${operation}"`).join(", ")}.`,
  );
}

function readMeasureName(value: unknown): string {
  const name = readString(value);
  if (!name) throw new TypeError("A measure name is required.");
  return name;
}

/**
 * The clauses every filtering read shares.
 *
 * Decoded in one place so a query, a page and an aggregate narrow by the same
 * words: an endpoint that read `linked` only on some of them would answer a
 * different question depending on which one was asked.
 */
function readQueryClauses(input: Record<string, unknown>) {
  return {
    where: readFilters(input.where),
    ...(Array.isArray(input.related)
      ? { related: input.related as ReadonlyArray<RelatedFilter> }
      : {}),
    ...(typeof input.search === "string" ? { search: input.search } : {}),
    ...(input.hybrid === undefined ? {} : { hybrid: readHybridSearch(input.hybrid) }),
    ...(input.statistics === undefined ? {} : { statistics: readSearchStatistics(input.statistics) }),
    ...(typeof input.fuzzy === "boolean" || typeof input.fuzzy === "number" ? { fuzzy: input.fuzzy } : {}),
    ...(typeof input.prefix === "boolean" ? { prefix: input.prefix } : {}),
    ...(typeof input.highlight === "boolean" || (input.highlight && typeof input.highlight === "object")
      ? { highlight: input.highlight as HighlightOptions | boolean }
      : {}),
    ...(input.geometry && typeof input.geometry === "object"
      ? { geometry: input.geometry as SpatialFilter }
      : {}),
    ...(input.linked && typeof input.linked === "object"
      ? { linked: input.linked as LinkFilter }
      : {}),
  };
}

function readFilters(value: unknown): DocumentFilter[] {
  return Array.isArray(value) ? (value as DocumentFilter[]) : [];
}

function readSort(value: unknown): DocumentSort[] {
  return Array.isArray(value) ? (value as DocumentSort[]) : [];
}

function readStrings(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new TypeError(`${name} must be an array of strings.`);
  }
  return value as string[];
}

/** A cross-Tenant index definition as sent; the database checks what it means. */
function readCrossTenantIndexDefinition(input: Record<string, unknown>): CrossTenantIndexDefinition {
  if (typeof input.name !== "string") throw new TypeError("name must be a string.");
  if (typeof input.collection !== "string") throw new TypeError("collection must be a string.");
  const columns = input.columns === undefined ? undefined : readStrings(input.columns, "columns");
  for (const name of ["analyzer", "spatial", "embedding"]) {
    const value = input[name];
    if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) throw new TypeError(`${name} must be an object.`);
  }
  if (input.indexes !== undefined && !Array.isArray(input.indexes)) throw new TypeError("indexes must be an array.");
  return {
    name: input.name, collection: input.collection,
    ...(columns === undefined ? {} : { columns }),
    ...(input.shards === undefined ? {} : { shards: readStrings(input.shards, "shards") }),
    ...(input.analyzer === undefined ? {} : { analyzer: input.analyzer as Analyzer }),
    ...(input.spatial === undefined ? {} : { spatial: input.spatial as SpatialIndex }),
    ...(input.embedding === undefined ? {} : { embedding: input.embedding as EmbeddingIndex }),
    ...(input.indexes === undefined ? {} : { indexes: input.indexes as ReadonlyArray<IndexDefinition> }),
  };
}

/** Filters carried in a query string, where a body would be the wrong shape. */
function readFilterQuery(value: string | null): DocumentFilter[] | undefined {
  if (value === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError("precondition must be a JSON array of filters.");
  }
  if (!Array.isArray(parsed)) throw new TypeError("precondition must be a JSON array of filters.");
  return readFilters(parsed);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readQueryNumber(value: string | null): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new TypeError("Expected an integer.");
  return parsed;
}

function readOptionalTimeSeriesBoundary(
  value: unknown,
  name: string,
): number | string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new TypeError(`${name} must be a number or non-empty string.`);
}

function readTimeSeriesOrder(value: unknown): RangeInput["order"] {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (value === "asc" || value === "desc") {
    return value;
  }

  throw new TypeError('order must be either "asc" or "desc".');
}

const TIME_SERIES_AGGREGATE_OPERATIONS = [
  "avg", "sum", "min", "max", "count", "quantile", "first", "last", "delta", "rate",
] as const satisfies ReadonlyArray<AggregateOperation>;

function readTimeSeriesAggregateOperation(value: unknown): AggregateOperation {
  const found = TIME_SERIES_AGGREGATE_OPERATIONS.find((operation) => operation === value);
  if (found !== undefined) return found;

  // Listed from the one place that knows them, so adding an operation cannot
  // leave this message describing the set it used to accept.
  throw new TypeError(
    `Time-series aggregate op must be one of ${
      TIME_SERIES_AGGREGATE_OPERATIONS.map((operation) => `"${operation}"`).join(", ")
    }.`,
  );
}

function readRequiredNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a number.`);
  }

  return value;
}

function readOptionalTagFilter(value: unknown): TagFilter | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("tags must be an object.");
  }

  const result: Record<string, string | ReadonlyArray<string>> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") {
      result[k] = v;
    } else if (Array.isArray(v) && v.every((item) => typeof item === "string")) {
      result[k] = v as ReadonlyArray<string>;
    } else {
      throw new TypeError(`Tag "${k}" must be a string or array of strings.`);
    }
  }

  return result;
}

function readOptionalTimeSeriesFill(value: unknown): WindowsInput["fill"] {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (value === "none" || value === "zero" || value === "previous" || value === "linear") {
    return value;
  }

  throw new TypeError('fill must be "none", "zero", "previous", or "linear".');
}

function readOptionalInterpolateMethod(value: unknown): InterpolateInput["method"] {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (value === "linear" || value === "previous" || value === "next") {
    return value;
  }

  throw new TypeError('method must be "linear", "previous", or "next".');
}

function readMovingWindow(value: unknown): MovingInput["window"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("window must be an object specifying count or time.");
  }

  const obj = value as Record<string, unknown>;
  if ("count" in obj) {
    const count = obj.count;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0) {
      throw new TypeError("window.count must be an integer > 0.");
    }
    return { count };
  }

  if ("time" in obj) {
    const time = obj.time;
    if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) {
      throw new TypeError("window.time must be a number > 0.");
    }
    return { time };
  }

  throw new TypeError("window must specify either count or time.");
}

function readOptionalNumberArray(value: unknown, name: string): ReadonlyArray<number> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!Array.isArray(value) || !value.every((item) => typeof item === "number" && Number.isFinite(item))) {
    throw new TypeError(`${name} must be an array of numbers.`);
  }

  return value;
}

function readOptionalNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a number.`);
  }

  return value;
}

type TaggedFailure = { readonly _tag: string } & Record<string, unknown>;

/**
 * Finds the tagged failure a rejection carries.
 *
 * The database fails in Effect's error channel with schema-tagged errors, and
 * the runtime boundary turns that channel into a rejected promise. What arrives
 * is usually the tagged error itself, but a failure crossing an extra boundary
 * can arrive wrapped, so the small set of wrappers is unwrapped here rather
 * than every route learning about them.
 */
function taggedFailureOf(error: unknown, depth = 0): TaggedFailure | undefined {
  if (!error || typeof error !== "object" || depth > 3) return undefined;
  const candidate = error as Record<string, unknown>;
  if (typeof candidate._tag === "string") return candidate as TaggedFailure;
  return (
    taggedFailureOf(candidate.cause, depth + 1) ??
    taggedFailureOf(candidate.error, depth + 1)
  );
}

const CONFLICT_TAGS = new Set([
  "MailboxFull",
  "CollectionExists",
  "ConstraintExists",
  "IndexExists",
  "ReferenceViolation",
  "UniqueViolation",
  "DocumentConflict",
  "SchemaVersionExists",
  "CrossTenantIndexRefreshing",
  "AggregateChanged",
  "MessageExists",
  "CrossTenantIndexExists",
  // Refused only while a move is fenced; the same request succeeds once
  // routing points at the new shard.
  "TenantMoving",
  // Fenced and not yet removed: the same request succeeds once the calls using the Tenant finish.
  "PlacementInUse",
  // A branch into the Tenant was cut off; running the same branch again finishes it.
  "TenantBranching",
  // An export or event read the log was compacted under: start again from a new export.
  "CursorCompacted",
  "LogCompacted",
  // A cursor kept from before the Tenant was removed and written again: read its changes again from the start.
  "CursorFromAnotherLife",
]);

const NOT_FOUND_TAGS = new Set([
  "AggregateNotFound",
  "CollectionNotFound",
  "UnknownEdge",
  "UnknownMeasure",
  "DocumentNotFound",
  "ProjectionNotFound",
  "SchemaNotFound",
  "TimeSeriesNotFound",
  "UnknownReference",
  "UnknownSystemView",
  "CrossTenantIndexNotFound",
]);

const BAD_REQUEST_TAGS = new Set([
  "InvalidEntityMessage",
  "InvalidFollowerRequest",
  "InvalidDocumentValue",
  "BackupFormatUnsupported",
  "CursorMismatch",
  "UnsupportedOrdering",
  "BackupTenantMismatch",
  "CheckViolation",
  "InvalidCollectionName",
  "UnanalyzedCollection",
  "UnindexedGeometry",
  "UnembeddedCollection",
  "InvalidVectorQuery",
  "VectorShapeMismatch",
  "InvalidConstraint",
  "InvalidIndex",
  "PartitionMapInvalid",
  "RangeNotEmpty",
  "SchemaViolation",
  "TenantNotEmpty",
  "TenantNotDroppable",
  "TenantNotBranchable",
  "BranchNotMergeable",
  "InvalidRestoreMode",
  "InvalidMessage",
  "InvalidKeyValueExpiration",
  "KeyValueCursorMismatch",
  "InvalidKeyValueEncoding",
  "TenantDivided",
  "UnknownPart",
  "UnindexedField",
  "InvalidCrossTenantIndex",
  "InvalidExport",
  "InvalidImport",
  "InvalidBackup",
  "InvalidImage",
  "SchemaActivationRefused",
  "SchemaTransferRefused",
  "InvalidMeasureQuery",
  "AggregateRefused",
]);

/**
 * A caller-facing sentence for a tagged failure.
 *
 * A schema-tagged error carries structured fields and an empty `message`, and
 * a 4xx body is the useful half of an API, so the fields are rendered here
 * rather than shipping `{"error": ""}` to whoever made the request.
 */
function describeTaggedFailure(failure: TaggedFailure): string {
  switch (failure._tag) {
    case "CollectionExists":
      return `Collection "${failure.name}" already exists.`;
    case "CollectionNotFound":
      return `Collection "${failure.name}" does not exist.`;
    case "InvalidCollectionName":
      return `Collection name "${failure.name}" is invalid: ${failure.reason}.`;
    case "InvalidDocumentValue":
      return `Document field "${failure.path}" in collection "${failure.collection}" is invalid: ${failure.reason}.`;
    case "DocumentNotFound":
      return `Document "${failure.id}" does not exist in collection "${failure.collection}".`;
    case "DocumentConflict":
      return `Document "${failure.id}" in collection "${failure.collection}" conflicts: ${failure.reason}.`;
    case "ProjectionNotFound":
      return `Projection "${failure.name}" is not defined.`;
    case "SchemaVersionExists":
      return `Schema version ${failure.version} for collection "${failure.collection}" already exists.`;
    case "SchemaNotFound":
      return `Schema version ${failure.version} for collection "${failure.collection}" does not exist.`;
    case "SchemaActivationRefused":
      return `Schema version ${failure.version} of collection "${failure.collection}" was not activated: ${failure.reason}.`;
    case "AggregateNotFound":
      return `Aggregate "${failure.name}" is not defined.`;
    case "AggregateRefused":
    case "AggregateChanged":
      return `Aggregate "${failure.name}": ${failure.reason}.`;
    case "InvalidMeasureQuery":
      return `Invalid measure query: ${failure.reason}.`;
    case "SchemaTransferRefused":
      return `Schema transfer refused: ${failure.reason}.`;
    case "CrossTenantIndexRefreshing":
      return `Cross-Tenant index "${failure.name}" is rebuilding partition "${failure.partition}"; refresh it before querying.`;
    case "SchemaViolation": {
      const issues = Array.isArray(failure.issues)
        ? (failure.issues as ReadonlyArray<{ path: string; message: string }>)
            .map((issue) => `${issue.path}: ${issue.message}`)
            .join("; ")
        : "";
      return `Document does not satisfy schema version ${failure.schemaVersion} of collection "${failure.collection}"${issues ? `: ${issues}` : "."}`;
    }
    case "TimeSeriesNotFound":
      return `Time series "${failure.name}" is not defined.`;
    case "UnindexedGeometry":
      return `Collection "${failure.collection}" does not index geometry at "${failure.field}".`;
    case "UnanalyzedCollection":
      return `Collection "${failure.collection}" has no analyzer, so it has nothing to search.`;
    case "UnknownReference":
      return `Collection "${failure.collection}" has no reference named "${failure.name}".`;
    case "UnknownSystemView":
      return `Unknown logical database system view "${failure.name}".`;
    case "BackupTenantMismatch":
      return `This backup belongs to Tenant "${failure.received}", not "${failure.expected}".`;
    case "BackupFormatUnsupported":
      return `Unsupported backup format "${failure.format}".`;
    case "TenantNotEmpty":
      return `Tenant "${failure.tenant}" already holds data; restoring would orphan it.`;
    case "MessageExists":
      return `The outbox already holds a message with id "${failure.id}".`;
    case "InvalidMessage":
      return `Not a message: ${failure.reason}.`;
    case "InvalidRestoreMode":
      return `Restore mode "${failure.mode}" is not one of ${RESTORE_MODES.join(", ")}.`;
    case "PartitionMapInvalid":
      return `Partition map version ${failure.version} is invalid: ${failure.reason}.`;
    case "RangeNotEmpty":
      return `Range ${failure.range} cannot move from "${failure.from}" to "${failure.to}" while tenants stand on it.`;
    case "CursorMismatch":
      return `This cursor cannot continue the read: ${failure.reason}.`;
    case "UnsupportedOrdering":
      return `This order is not supported: ${failure.reason}.`;
    case "InvalidIndex":
      return `Index "${failure.name}" on collection "${failure.collection}" is invalid: ${failure.reason}.`;
    case "IndexExists":
      return `Collection "${failure.collection}" already has an index named "${failure.name}": ${failure.reason}.`;
    case "UniqueViolation":
      return `Document "${failure.id}" in collection "${failure.collection}" repeats the values index "${failure.index}" holds for "${failure.holder}".`;
    case "CheckViolation":
      return `Document "${failure.id}" in collection "${failure.collection}" fails check "${failure.check}": ${failure.reason}.`;
    case "ReferenceViolation":
      return `Document "${failure.id}" in collection "${failure.collection}" breaks reference "${failure.reference}": ${failure.reason}.`;
    case "InvalidConstraint":
      return `Constraint "${failure.name}" on collection "${failure.collection}" is invalid: ${failure.reason}.`;
    case "ConstraintExists":
      return `Collection "${failure.collection}" already has a constraint named "${failure.name}".`;
    case "TenantDivided":
    case "UnknownPart":
      // These carry their own sentence: they are thrown synchronously too.
      return String(failure.message);
    case "UnindexedField":
      return `Collection "${failure.collection}" does not index "${failure.path}"; add it to the collection's columns to query or order by it.`;
    case "TimeSeriesMapFailed":
      return `Time series "${failure.series}" could not map event ${failure.eventId}: ${failure.reason}.`;
    case "TenantMoving":
      return failure.to === "removed"
        ? `Tenant "${failure.tenant}" is being removed; it refuses changes.`
        : `Tenant "${failure.tenant}" is being moved to another shard; retry shortly.`;
    case "CrossTenantIndexNotFound":
      return `No cross-Tenant index is named "${failure.name}".`;
    case "CrossTenantIndexExists":
      return `A cross-Tenant index named "${failure.name}" already exists; drop it to define it differently.`;
    case "InvalidCrossTenantIndex":
      return `Cross-Tenant index "${failure.name}": ${failure.reason}.`;
    case "InvalidExport":
    case "InvalidImport":
    case "InvalidBackup":
    case "InvalidImage":
      return String(failure.reason);
    case "CursorCompacted":
    case "LogCompacted":
      return `The log this export was following was compacted past ${String(failure.compactedTo)}; start the export again.`;
    case "CursorFromAnotherLife":
      return `Tenant "${failure.partition}" was removed and written again since this cursor was issued, so it names a place in a log that is gone; read its changes again from the start.`;
    case "TenantNotDroppable":
      return `Tenant "${failure.tenant}" cannot be removed: ${failure.reason}.`;
    case "TenantNotBranchable":
      return `Tenant "${failure.tenant}" cannot be branched into "${failure.into}": ${failure.reason}.`;
    case "BranchNotMergeable":
      return `Tenant "${failure.branch}" cannot be merged${failure.into ? ` into "${failure.into}"` : ""}: ${failure.reason}.`;
    case "TenantBranching":
      return `Tenant "${failure.tenant}" is an unfinished branch of "${failure.from}"; run the same branch again to finish it, or remove the Tenant.`;
    case "ReadBudgetExceeded":
      return `This read passed the ${String(failure.limit)} limit (${String(failure.max)}) of a read on another Node and was refused, with nothing returned; narrow it with a filter or a smaller page and ask again.`;
    case "PlacementInUse":
      return `Tenant "${failure.partition}" is still in use by ${failure.calls} calls; it refuses changes and removal can be repeated.`;
    default:
      return failure._tag;
  }
}

const databaseErrorRules: readonly ZelavisServerErrorStatusRule[] = [
  {
    matches: (error) => error instanceof TenantNotPermitted,
    status: 403,
  },
  {
    matches: (error) => error instanceof TypeError,
    status: 400,
  },
  {
    matches: (error) => CONFLICT_TAGS.has(taggedFailureOf(error)?._tag ?? ""),
    status: 409,
  },
  {
    matches: (error) => NOT_FOUND_TAGS.has(taggedFailureOf(error)?._tag ?? ""),
    status: 404,
  },
  {
    matches: (error) => BAD_REQUEST_TAGS.has(taggedFailureOf(error)?._tag ?? ""),
    status: 400,
  },
  {
    // The request was fine; the App's own mapper could not make points of
    // the data. Said, rather than hidden behind a 500, so it can be fixed.
    matches: (error) => taggedFailureOf(error)?._tag === "TimeSeriesMapFailed",
    status: 422,
  },
];

/**
 * A follower route's failure: a failure a follower acts on is a 409 carrying its name and fields
 * (`followerFailureBody`), so a follower on another host gets the same tagged error back.
 */
function followerErrorResponse(cause: Cause.Cause<unknown>) {
  const error = unwrapFailure(Cause.squash(cause));
  const body = followerFailureBody(taggedFailureOf(error) ?? error);
  return body.code === undefined ? databaseErrorResponse(error, 400) : { status: 409, body };
}

/** A shard route's failure: the Platform's refusal carries its code, an unreachable Platform is a 503. */
function shardErrorResponse(cause: Cause.Cause<unknown>) {
  const error = unwrapFailure(Cause.squash(cause));
  const failure = taggedFailureOf(error);
  const fields = failure as unknown as { readonly reason?: string; readonly operationId?: string; readonly kind?: string; readonly phase?: string; readonly shard?: string } | undefined;
  switch (failure?._tag) {
    case "ShardPlacementUnavailable":
      return { status: 503, body: { error: describeTaggedFailure(failure), code: "unavailable" } };
    case "ShardPlacementRefused":
      return { status: 409, body: { error: describeTaggedFailure(failure), code: fields?.reason ?? "refused" } };
    case "ShardOperationInProgress":
      return { status: 409, body: { error: describeTaggedFailure(failure), code: "operation-in-progress", operationId: fields?.operationId, kind: fields?.kind, phase: fields?.phase } };
    case "ShardInUse":
      return { status: 409, body: { error: describeTaggedFailure(failure), code: "shard-in-use" } };
    case "ShardOperationInvalid":
      return { status: 400, body: { error: describeTaggedFailure(failure), code: "invalid-request" } };
    default:
      return databaseErrorResponse(error, 400);
  }
}

function databaseErrorResponse(error: unknown, fallback = 500) {
  const failure = taggedFailureOf(error);
  if (failure?._tag === "StoreError" && typeof failure.op === "string" && failure.op.startsWith("remote-read.") &&
      typeof failure.shard === "string") {
    return { status: 503, body: { error: `Remote shard "${failure.shard}" is unavailable.`, code: "shard-unavailable" } };
  }
  // The read was refused for the work it asked for, whole: it is not an unavailable shard, and asking again unchanged refuses again.
  if (failure?._tag === "ReadBudgetExceeded") {
    return { status: 422, body: { error: describeTaggedFailure(failure), code: "read-budget-exceeded", limit: failure.limit, max: failure.max } };
  }
  // A change-feed reader acts on this one by itself, starting over, so it is named as well as described.
  if (failure?._tag === "CursorFromAnotherLife") {
    return { status: 409, body: { error: describeTaggedFailure(failure), code: "cursor-from-another-life" } };
  }
  return createMappedJsonErrorResponse(
    failure ? Object.assign(new Error(describeTaggedFailure(failure)), { _tag: failure._tag }) : error,
    databaseErrorRules,
    fallback,
  );
}

export type DatabaseServiceDefinition = ZelavisRuntimeService<DatabaseRuntimeApi>;

function defineDatabaseRootService(
  database: DatabaseRuntimeApi,
): DatabaseServiceDefinition {
  return {
    name: "@zelavis/db",
    kind: "plugin" as const,
    basePath: "database",
    service: database,
    api: {
      v1: [
        {
          id: "database.tenants.list",
          spec: {
            operationId: "listDatabaseTenants",
            summary: "List Database Tenants holding data",
            description:
              "What an operator surface offers as a choice. Tenants are discovered from the shards that hold them, not from who has a credential.",
            tags: ["database"],
            responses: { 200: { description: "Tenants" } },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/tenants",
          handler: ({ service }) => present(Effect.gen(function* () {
    return {
            body: { tenants: (yield* integrationValue(service.tenants())).filter(databaseTenantIsVisible) },
          };
  })),
        },
        {
          id: "database.tenants.overview",
          spec: {
            operationId: "overviewDatabaseTenants",
            summary: "List Database Tenants with what they hold",
            description:
              "Each Tenant's shard, number of tables, documents, stored records and the bytes of their bodies. A divided Tenant is one entry with no shard of its own: its `parts` list each part's shard, tables, documents, records and bytes, and the Tenant's counts are their sums (a part holding nothing is not listed). Documents are counted from each collection's identifiers in the index (linear in the collection, no document is read). Stored records are what the partition keeps, so a table's own definition counts beside its documents; they and the bytes are kept by the database as it writes. A Tenant whose tables were all dropped is still listed: it keeps its history.",
            tags: ["database"],
            responses: { 200: { description: "Tenants with shard, tables, records and bytes" } },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/tenants/overview",
          handler: ({ service }) => present(Effect.gen(function* () {
            const names = yield* integrationValue(service.tenants());
            const usage = new Map((yield* integrationValue(service.tenantUsage())).map((row) => [row.tenant, row]));
            const measure = (partition: string, tenantApi: ReturnType<typeof service.forTenant>) => Effect.gen(function* () {
              const documents = tenantApi.documents;
              const collections = yield* integration(() => documents.listCollections());
              let documentCount = 0;
              for (const collection of collections) documentCount += yield* integration(() => documents.count(collection.name));
              const held = usage.get(partition);
              return { shard: held?.shard ?? service.shardOf(partition), tables: collections.length, documents: documentCount, records: held?.records ?? 0, bytes: held?.bytes ?? 0 };
            });
            const tenants = [];
            for (const tenantId of names.filter(databaseTenantIsVisible)) {
              const parts = service.partsOf(tenantId);
              // A branch says where it came from, so it can be merged back.
              const origin = yield* integrationValue(service.branchedFrom(tenantId));
              const branchedFrom = origin === undefined ? {} : { branchedFrom: origin };
              if (parts === undefined) {
                tenants.push({ tenantId, ...(yield* measure(tenantId, service.forTenant(tenantId))), ...branchedFrom });
                continue;
              }
              // A divided Tenant is one entry carrying its parts; its counts are theirs added up.
              const held: Array<{ part: string; shard: string; tables: number; documents: number; records: number; bytes: number }> = [];
              for (const part of parts) {
                const key = partitionKeyFor(tenantId, part);
                if (usage.has(key)) held.push({ part, ...(yield* measure(key, service.forPart(tenantId, part))) });
              }
              const sum = (field: "tables" | "documents" | "records" | "bytes") => held.reduce((total, entry) => total + entry[field], 0);
              tenants.push({ tenantId, tables: sum("tables"), documents: sum("documents"), records: sum("records"), bytes: sum("bytes"), parts: held, ...branchedFrom });
            }
            return { body: { tenants } };
          })),
        },
        {
          id: "database.tenants.drop",
          spec: {
            operationId: "dropDatabaseTenant",
            summary: "Remove a Tenant and everything it holds",
            description:
              "Irreversible: the Tenant's records, event log and history are removed, not archived. Refused for a reserved Tenant, the App's own Tenant (zelavis-app), a plugin's service: Tenant, one holding nothing, the caller's own Tenant, and while a relocation is pending. The body must repeat the Tenant ID as `confirm`. A divided Tenant is removed with all its parts and stays divided. From the start every change to the Tenant is refused; if calls still use it past the drain timeout the answer is 409, nothing was removed, and the Tenant takes changes again. A removal cut off by a crash is finished when the database next opens.",
            tags: ["database"],
            pathParams: { tenantId: { type: "string", required: true, description: "Tenant ID" } },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { type: "string", description: "The Tenant ID again, to confirm" } },
              },
            },
            responses: {
              200: { description: "The Tenant, how many records it held, and its shard or each part's" },
              400: { description: "Not confirmed, or the Tenant cannot be removed" },
              409: { description: "Calls still use the Tenant; repeat the request" },
            },
          },
          method: "DELETE",
          access: { permissions: ["database.drop"] },
          path: "/tenants/:tenantId",
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const tenantId = params.tenantId;
            if (input.confirm !== tenantId) {
              return { status: 400, body: { error: `Removing a Tenant needs { "confirm": "${tenantId}" }: the Tenant ID repeated.` } };
            }
            if (readString(principal?.metadata?.tenantId) === tenantId) {
              return { status: 400, body: { error: "A caller cannot remove its own Tenant." } };
            }
            // The two Tenants other things stand on are not removed through the API at all, whoever asks.
            if (tenantId === APP_TENANT_ID) {
              return { status: 400, body: { error: `Tenant "${tenantId}" is the App's own Tenant, which the App and the dashboard stand on; it cannot be removed. Drop its tables instead.` } };
            }
            if (tenantId.startsWith(SERVICE_TENANT_PREFIX)) {
              return { status: 400, body: { error: `Tenant "${tenantId}" belongs to a plugin and cannot be removed; uninstall the plugin or drop its tables instead.` } };
            }
            return { body: yield* integration(() => service.dropTenant(tenantId)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.tenants.branch",
          spec: {
            operationId: "branchDatabaseTenant",
            summary: "Branch a Tenant into a new Tenant",
            description:
              "Makes `into` a new Tenant holding a copy of the Tenant as of one position of its log: its records, history, collections, schemas, projections and time-series state and idempotency receipts. The source's undelivered outbox messages stay with it (`outbox: \"leave\"`, the default) unless `outbox` is `\"copy\"`. The source keeps taking writes, and can be moved, while it is copied; nothing written after the branch point reaches the branch, and nothing written to the branch reaches the source. There is no merging back. A divided Tenant's branch is divided into the same parts, each copied from its counterpart. Refused for a reserved Tenant, the App's own Tenant (zelavis-app), a plugin's service: Tenant or a part's key on either side, a source holding nothing, a target already holding data or divided otherwise, and while a relocation is pending. A branch that was cut off answers 409 on every use of the target until the same request is repeated or the database next opens.",
            tags: ["database"],
            pathParams: { tenantId: { type: "string", required: true, description: "The Tenant to branch" } },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["into"],
                properties: {
                  into: { type: "string", description: "The new Tenant's ID" },
                  outbox: { type: "string", enum: ["leave", "copy"], description: "Leave the source's undelivered outbox messages with it (default), or copy them" },
                  asOf: { type: "string", description: "Branch the source as of this cursor of its change feed instead of its present (undivided Tenants)" },
                  asOfTime: { type: "string", description: "Branch the source as of this ISO 8601 time: the last change written at or before it, in every part" },
                },
              },
            },
            responses: {
              200: { description: "The branch: how many records and events it copied, with its shard and the cursor its log ends at, or per part for a divided Tenant" },
              400: { description: "The Tenant cannot be branched there" },
              409: { description: "The target is an unfinished branch; repeat the request" },
            },
          },
          method: "POST",
          access: { permissions: ["database.restore"] },
          path: "/tenants/:tenantId/branch",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const tenantId = params.tenantId;
            const into = readString(input.into);
            if (into === undefined || into.length === 0) {
              return { status: 400, body: { error: `Branching a Tenant needs { "into": "<new Tenant ID>" }.` } };
            }
            // The App's own Tenant holds the Project's accounts, which are never copied into another Tenant.
            if (tenantId === APP_TENANT_ID || into === APP_TENANT_ID) {
              return { status: 400, body: { error: `Tenant "${APP_TENANT_ID}" is the App's own Tenant; it is neither branched nor branched into.` } };
            }
            const outbox = input.outbox;
            if (outbox !== undefined && outbox !== "leave" && outbox !== "copy") {
              return { status: 400, body: { error: `"outbox" is "leave" or "copy".` } };
            }
            for (const key of ["asOf", "asOfTime"] as const) {
              if (input[key] !== undefined && typeof input[key] !== "string") return { status: 400, body: { error: `"${key}" is a string.` } };
            }
            return { body: yield* integration(() => service.branchTenant(tenantId, into, {
              ...(outbox === undefined ? {} : { outbox }),
              ...(typeof input.asOf === "string" ? { asOf: input.asOf as import("./events.js").EventCursor } : {}),
              ...(typeof input.asOfTime === "string" ? { asOfTime: input.asOfTime } : {}),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.tenants.merge",
          spec: {
            operationId: "mergeDatabaseBranch",
            summary: "Merge a branch back into the Tenant it was branched from",
            description: "Compares what the branch and its source each changed after the branch point, per document. What only the branch changed is applied to the source through its own writes, checked against the versions read; what both changed differently is a conflict, settled only by `resolve` naming the side to keep per document (or `{ collection, keep: \"source\" }` for a collection definition). With any conflict unsettled, or with `dryRun`, nothing is written and the answer is the plan. Collections the branch created are created in the source. Key-value entries, outbox messages, schema versions and series are not merged; their namespaces are listed in `unmerged`. A merge cut off part way is repeated: what already carries the branch's state is left. A divided branch is planned part by part before any part is written.",
            tags: ["database"],
            pathParams: { tenantId: { type: "string", required: true, description: "The branch" } },
            requestBody: { required: false, schema: { type: "object", properties: {
              into: { type: "string", description: "The source; refused when it is not the one the branch came from" },
              dryRun: { type: "boolean" },
              resolve: { type: "array", items: { type: "object", required: ["collection", "keep"], properties: { collection: { type: "string" }, id: { type: "string" }, keep: { type: "string", enum: ["source", "branch"] } } } },
            } } },
            responses: { 200: { description: "{ branch, into, dryRun, merged, writes, deletes, conflictCount, partitions }" }, 400: { description: "Not a branch, or the merge is refused" }, 409: { description: "The source was written meanwhile; repeat the merge" } },
          },
          method: "POST",
          access: { permissions: ["database.restore"] },
          path: "/tenants/:tenantId/merge",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (input.resolve !== undefined && !Array.isArray(input.resolve)) return { status: 400, body: { error: `"resolve" is a list of { collection, id?, keep: "source" | "branch" }.` } };
            const resolve: MergeResolution[] = [];
            for (const entry of (input.resolve ?? []) as unknown[]) {
              const value = entry !== null && typeof entry === "object" ? entry as Record<string, unknown> : {};
              if (typeof value.collection !== "string" || (value.keep !== "source" && value.keep !== "branch") || (value.id !== undefined && typeof value.id !== "string")) {
                return { status: 400, body: { error: `Each "resolve" entry is { collection, id?, keep: "source" | "branch" }.` } };
              }
              resolve.push({ collection: value.collection, keep: value.keep, ...(typeof value.id === "string" ? { id: value.id } : {}) });
            }
            return { body: yield* integration(() => service.mergeBranch(params.tenantId, {
              ...(typeof input.into === "string" ? { into: input.into } : {}),
              ...(input.dryRun === true ? { dryRun: true } : {}),
              resolve,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.workflows.executions",
          spec: {
            operationId: "listWorkflowExecutions",
            summary: "Recorded workflow executions",
            description: "The executions the database's durable workflow engine has recorded (sagas across Tenants): workflow, execution id, parent, whether its result is recorded, and how many activities completed. Workflows themselves are code registered by the Project; this is their state. At most `limit` (1 to 1000).",
            tags: ["database"],
            responses: { 200: { description: "{ executions }" } },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/workflows/executions",
          handler: ({ service, query }) => present(Effect.gen(function* () {
            const limit = Number(query.get("limit") ?? 100);
            return { body: { executions: yield* integrationValue(service.workflowExecutions(Number.isSafeInteger(limit) ? limit : 100)) } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.tenants.recovery",
          spec: {
            operationId: "databaseTenantRecoveryWindow",
            summary: "How far back a Tenant can be branched",
            description: "Per partition (each part of a divided Tenant): the earliest and latest log positions a branch can be as of, and when those changes were written. While a log was never compacted it reaches back to its start; once compacted, only the present.",
            tags: ["database"],
            pathParams: { tenantId: { type: "string", required: true, description: "Tenant ID" } },
            responses: { 200: { description: "{ tenant, partitions: [{ part?, earliest, latest, compactedTo, earliestAt?, latestAt? }] }" }, 400: { description: "A reserved Tenant" } },
          },
          method: "GET",
          access: { permissions: ["database.restore"] },
          path: "/tenants/:tenantId/recovery",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            const tenantId = requireVisibleDatabaseTenant(params.tenantId);
            return { body: yield* integration(() => service.recoveryWindow(tenantId)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.tenants.export",
          spec: {
            operationId: "exportDatabaseTenantPage",
            summary: "Read a Tenant out as a stream, a page at a time",
            description:
              "Its records, then every change since, from the `cursor` the last page gave (none starts an export). Apply the entries by version: once a page says `consistent` they are the Tenant as of one log position, and it stays true while the cursor is followed, so the same route copies a Tenant, backs it up and tails it. A divided Tenant is one export whose entries name their `part`, consistent once every part is, each as of its own position. Nothing is held open between pages but the Tenant's log, until the export is consistent; a cursor that falls behind compaction is refused (`CursorCompacted`) and the export starts over. `limit` (1 to 1024, default 256) is the most entries a page holds; a divided Tenant's parts share it, each advancing in turn.",
            tags: ["database"],
            pathParams: { tenantId: { type: "string", required: true, description: "The Tenant to export" } },
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  cursor: { type: "string", description: "The cursor the last page gave; omit to start" },
                  limit: { type: "integer", description: "The most entries a page holds, 1 to 1024" },
                },
              },
            },
            responses: {
              200: { description: "{ tenantId, entries, cursor, consistent, parts? }" },
              400: { description: "The Tenant cannot be exported, or the cursor is not its own" },
              409: { description: "The log the export was following was compacted; start again" },
            },
          },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/tenants/:tenantId/export",
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const tenantId = yield* evaluate(() => readTenantId(params.tenantId, principal));
            const cursor = input.cursor;
            const limit = input.limit;
            if (cursor !== undefined && typeof cursor !== "string") return { status: 400, body: { error: `"cursor" is the string the last page gave.` } };
            if (limit !== undefined && typeof limit !== "number") return { status: 400, body: { error: `"limit" is a number from 1 to 1024.` } };
            return { body: yield* integration(() => service.exportPage(tenantId, {
              ...(cursor === undefined ? {} : { cursor }),
              ...(limit === undefined ? {} : { limit }),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.followers.feed",
          spec: {
            operationId: "databaseFollowerFeed",
            summary: "Which partitions were written since a follower last looked",
            description: "The leader's change feed for followers on other hosts. `cursor` is where the caller last looked (the `cursor` of the previous answer); without one the answer is the current position and `resync: true`. Otherwise it names the partitions written since the cursor, oldest touch first, each once, at most 1000 (`more` to ask again at once); when none is owed it waits up to `timeoutMillis` (0 to 60000, default 25000) for a write. Its cost is the number of changes, never the number of partitions, and it keeps a fixed ring of recent touches: a cursor from another life of the leader, or further back than the ring, answers `resync: true`, and the caller lists the partitions (`partitions`) and compares each one's head with its own. A request lost, or a follower restarted, misses nothing.",
            tags: ["database"],
            requestBody: { required: false, schema: { type: "object", properties: {
              cursor: { type: "string", description: "The cursor the previous answer returned" },
              partitions: { type: "array", items: { type: "string" }, description: "Only these partitions (at most 10000 in one request)" },
              timeoutMillis: { type: "integer", description: "How long to wait for a write, 0 to 60000" },
              declarations: { type: "integer", description: "The `declarations` of the previous answer: when the leader has declared a placement class or divided a Tenant since, the answer is owed at once" },
            } } },
            responses: { 200: { description: "{ cursor, partitions, resync, more, declarations }" }, 400: { description: "A malformed cursor or a bound exceeded" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/feed",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const cursor = input.cursor;
            const partitions = input.partitions;
            const timeoutMillis = input.timeoutMillis;
            const declarations = input.declarations;
            if (declarations !== undefined && typeof declarations !== "number") return { status: 400, body: { error: `"declarations" is the one a previous answer returned.` } };
            if (cursor !== undefined && typeof cursor !== "string") return { status: 400, body: { error: `"cursor" is the one a previous answer returned.` } };
            if (partitions !== undefined && (!Array.isArray(partitions) || partitions.some((partition) => typeof partition !== "string"))) {
              return { status: 400, body: { error: `"partitions" is a list of partition names.` } };
            }
            if (timeoutMillis !== undefined && typeof timeoutMillis !== "number") return { status: 400, body: { error: `"timeoutMillis" is a number from 0 to 60000.` } };
            return { body: yield* integration(() => service.followers.feed({
              ...(cursor === undefined ? {} : { cursor }),
              ...(partitions === undefined ? {} : { partitions: partitions as string[] }),
              ...(timeoutMillis === undefined ? {} : { timeoutMillis }),
              ...(declarations === undefined ? {} : { declarations }),
            }), { interruptible: true }) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.partitions",
          spec: {
            operationId: "databaseFollowerPartitions",
            summary: "The partitions the leader holds, with their log heads",
            description: "The Tenant partitions a page at a time in a stable order, each with its log head: what a follower lists to start, and again after a resync. `after` is the `next` of the previous page; a page holds 1 to 1000 partitions. Nothing is held between pages, so a database of any size is listed with the same memory.",
            tags: ["database"],
            requestBody: { required: false, schema: { type: "object", properties: {
              after: { type: "string", description: "The `next` the previous page returned" },
              limit: { type: "integer", description: "1 to 1000; 1000 unless given" },
            } } },
            responses: { 200: { description: "{ partitions: [{ partition, head }], next? }" }, 400: { description: "A bound exceeded" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/partitions",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const after = input.after;
            const limit = input.limit;
            if (after !== undefined && typeof after !== "string") return { status: 400, body: { error: `"after" is the "next" of the previous page.` } };
            if (limit !== undefined && typeof limit !== "number") return { status: 400, body: { error: `"limit" is a number from 1 to 1000.` } };
            return { body: yield* integration(() => service.followers.partitions({
              ...(after === undefined ? {} : { after }),
              ...(limit === undefined ? {} : { limit }),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.declarations",
          spec: {
            operationId: "databaseFollowerDeclarations",
            summary: "The placement classes and divisions a follower must declare",
            description: "What this database has declared and carries no data: which collections are placed as `global` or `replicated`, and which Tenants are divided into parts. A follower of the whole database reads this once at the start of every resync and declares what it lacks, so a promoted copy routes and reads as the leader did.",
            tags: ["database"],
            responses: { 200: { description: "{ placements: { version, collections }, subdivisions: { version, tenants } }" } },
          },
          method: "GET",
          access: { permissions: ["database.replicate"] },
          path: "/followers/declarations",
          handler: ({ service }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.declarations()) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.stats",
          spec: {
            operationId: "databaseFollowerLeaderStats",
            summary: "What the leader's partition holds",
            description: "Records, bytes, log head, compaction point, last identifier, whether a seed is unfinished, and the partition's incarnation and lineage: what a follower compares its own copy against.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            responses: { 200: { description: "Partition stats" }, 400: { description: "A reserved partition" } },
          },
          method: "GET",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/stats",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.stats(params.partition)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.records",
          spec: {
            operationId: "databaseFollowerLeaderRecords",
            summary: "A page of the leader's records",
            description: "The partition's records in identifier order after `after`, at most `limit` (1 to 512), retired ones included, bodies as base64: what a follower's seed copies, a page per call, while the leader keeps taking writes.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            requestBody: { required: true, schema: { type: "object", properties: {
              after: { type: "integer", description: "The identifier the last page ended at" },
              limit: { type: "integer", description: "1 to 512" },
            }, required: ["limit"] } },
            responses: { 200: { description: "{ records }" }, 400: { description: "A reserved partition or a bound exceeded" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/records",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (input.after !== undefined && typeof input.after !== "number") return { status: 400, body: { error: `"after" is the identifier the last page ended at.` } };
            return { body: yield* integration(() => service.followers.records(params.partition, {
              ...(input.after === undefined ? {} : { after: input.after as number }),
              limit: input.limit as number,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.log",
          spec: {
            operationId: "databaseFollowerLeaderLog",
            summary: "A page of the leader's log",
            description: "Events after the cursor `after`, or from the cursor `from` with that event included (how a follower compares the last event it holds), at most `limit` (1 to 512), with the leader's own cursors and positions. A cursor the leader compacted past is refused with `code: CursorCompacted`, and the follower copies again.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            requestBody: { required: true, schema: { type: "object", properties: {
              after: { type: "string" }, from: { type: "string" }, limit: { type: "integer", description: "1 to 512" },
            }, required: ["limit"] } },
            responses: { 200: { description: "{ events }" }, 400: { description: "A reserved partition, a cursor not its own, or a bound exceeded" }, 409: { description: "The cursor was compacted past" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/log",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (input.after !== undefined && typeof input.after !== "string") return { status: 400, body: { error: `"after" is a cursor the log gave.` } };
            if (input.from !== undefined && typeof input.from !== "string") return { status: 400, body: { error: `"from" is a cursor the log gave.` } };
            return { body: yield* integration(() => service.followers.log(params.partition, {
              ...(input.after === undefined ? {} : { after: input.after as string }),
              ...(input.from === undefined ? {} : { from: input.from as string }),
              limit: input.limit as number,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.holds.take",
          spec: {
            operationId: "databaseFollowerHoldLog",
            summary: "Hold the leader's log while a follower copies",
            description: "Keep the partition's log from being compacted past `position` for `ttlMillis` (at most ten minutes) under the hold `id`, renewed by asking again and only ever raised. Taken on the leader's own placement, and carried to the target if the partition moves. A position already compacted past is refused with `code: LogCompacted`.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            requestBody: { required: true, schema: { type: "object", properties: {
              id: { type: "string" }, position: { type: "integer" }, ttlMillis: { type: "integer" },
            }, required: ["id", "position", "ttlMillis"] } },
            responses: { 200: { description: "{ position }" }, 400: { description: "A reserved partition or a bound exceeded" }, 409: { description: "Already compacted past" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/holds",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (typeof input.id !== "string" || typeof input.position !== "number" || typeof input.ttlMillis !== "number") {
              return { status: 400, body: { error: `A hold is an "id", a "position" and a "ttlMillis".` } };
            }
            return { body: yield* integration(() => service.followers.hold(params.partition, { id: input.id as string, position: input.position as number, ttlMillis: input.ttlMillis as number })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.holds.release",
          spec: {
            operationId: "databaseFollowerReleaseLog",
            summary: "End a follower's hold on the leader's log",
            description: "Releasing a hold that is not held, or has expired, changes nothing.",
            tags: ["database"],
            pathParams: { ...{ partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } }, holdId: { type: "string", required: true, description: "The hold's id" } },
            responses: { 200: { description: "{ released }" }, 400: { description: "A reserved partition" } },
          },
          method: "DELETE",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/holds/:holdId",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.release(params.partition, params.holdId)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.lease",
          spec: {
            operationId: "databaseFollowerWriterLease",
            summary: "A partition's writer lease",
            description: "Who holds the partition's writer lease, at which epoch, until when, and the highest log position its followers had acknowledged; `held` says whether this database holds it. 400 when no lease store is configured.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key" } },
            responses: { 200: { description: "{ partition, lease?, expired?, held }" }, 400: { description: "No lease store, or a reserved partition" } },
          },
          method: "GET",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/lease",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.lease(params.partition)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.promote",
          spec: {
            operationId: "databaseFollowerPromote",
            summary: "Take over a partition's writer lease with this follower copy",
            description: "Promotes this database's copy of the partition to its writer: the lease must have expired or been released (409 `LeaseStillHeld`), and the copy must hold the highest position the old writer's followers acknowledged (409 `FollowerBehind`) unless `allowDataLoss`. One compare-and-set raises the epoch, so of two followers promoting at once one wins. The database then guards the partition with the lease, refusing a stale writer's changes, until `demote`. Stop following the partition before promoting it.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key" } },
            requestBody: { required: true, schema: { type: "object", required: ["owner", "ttlMillis"], properties: {
              owner: { type: "string", description: "Names the new writer" },
              ttlMillis: { type: "integer", description: "The lease's time to live, 100 to 600000; renewed every third of it" },
              allowDataLoss: { type: "boolean", description: "Promote although acknowledged positions are missing; the answer says how many. Needs database.failover.accept-data-loss (403 otherwise); the lease authority audits it" },
            } } },
            responses: { 200: { description: "{ lease, lostPositions }" }, 409: { description: "LeaseStillHeld, FollowerBehind, NoWriterLease or LeaseOwnedByAnother" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/lease/promote",
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (input.allowDataLoss === true && !mayAcceptDataLoss(principal)) {
              return { status: 403, body: { error: `Accepting data loss in a promotion needs ${ACCEPT_DATA_LOSS}.` } };
            }
            return { body: yield* integration(() => service.followers.promote(params.partition, {
              owner: input.owner as string, ttlMillis: input.ttlMillis as number,
              ...(input.allowDataLoss === undefined ? {} : { allowDataLoss: input.allowDataLoss as boolean }),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.demote",
          spec: {
            operationId: "databaseFollowerDemote",
            summary: "Give up the writer lease this database holds",
            description: "Removes the lease guard and releases the lease, so a follower can be promoted at once instead of after the time to live. `released: false` when this database held no lease for the partition.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key" } },
            responses: { 200: { description: "{ released }" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/lease/demote",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.demote(params.partition)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.acknowledge",
          spec: {
            operationId: "databaseFollowerAcknowledge",
            summary: "Report how far a follower holds the leader's log",
            description: "Sent by a follower after its own commit: `follower` holds the partition's log through `position`. Positions only rise, so a late or repeated report changes nothing. A write the leader runs with an acknowledgment policy (`writeAcknowledged`) waits on these reports.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            requestBody: { required: true, schema: { type: "object", properties: {
              follower: { type: "string", description: "The follower's name, 1 to 128 characters" }, position: { type: "integer" },
            }, required: ["follower", "position"] } },
            responses: { 200: { description: "{ follower, position }" }, 400: { description: "A reserved partition or a malformed report" } },
          },
          method: "POST",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/acknowledgments",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return { body: yield* integration(() => service.followers.acknowledge(params.partition, { follower: input.follower as string, position: input.position as number })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.followers.acknowledgments",
          spec: {
            operationId: "databaseFollowerAcknowledgments",
            summary: "How far each follower holds the leader's log",
            description: "Each follower that reported for the partition since the leader opened, with the highest position it reported.",
            tags: ["database"],
            pathParams: { partition: { type: "string", required: true, description: "The Tenant, or a divided Tenant's part key, being followed" } },
            responses: { 200: { description: "{ partition, followers: [{ name, position }] }" }, 400: { description: "A reserved partition" } },
          },
          method: "GET",
          access: { permissions: ["database.replicate"] },
          path: "/followers/:partition/acknowledgments",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.followers.acknowledgments(params.partition)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(followerErrorResponse(cause))))),
        },
        {
          id: "database.entities.send",
          method: "POST",
          path: "/entities/:type/:id/messages",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "sendEntityMessage",
            summary: "Send a message to a durable entity",
            description: "Keeps the message in the entity's mailbox, in its Tenant's partition, until a handler for its type has processed it: one at a time per entity, in the order they arrived, its writes, state and reply committed with its processed mark. A `primaryKey` names the message: sending the same key again answers the message already kept (`duplicate: true`) for as long as finished messages are kept. `deliverAt` holds it until then. A mailbox takes at most 4096 unfinished messages (409 `MailboxFull`).",
            tags: ["entities"],
            pathParams: { type: { type: "string", required: true, description: "The entity type" }, id: { type: "string", required: true, description: "The entity id" } },
            requestBody: { required: true, schema: { type: "object", required: ["tag", "payload"], properties: {
              tenantId: { type: "string", description: "Tenant ID; the caller's own when omitted" },
              tag: { type: "string", description: "What the message asks for" },
              payload: { type: "object", description: "The message's JSON body" },
              primaryKey: { type: "string", description: "Names the message, so a resend is recognised" },
              deliverAt: { type: "string", description: "Not processed before this time (ISO 8601)" },
            } } },
            responses: { 201: { description: "{ message, duplicate: false }" }, 200: { description: "{ message, duplicate: true }" }, 400: { description: "Not a message" }, 409: { description: "The mailbox is full" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const primaryKey = readString(input.primaryKey);
            const deliverAt = readString(input.deliverAt);
            const sent = yield* integration(() => tenantOf(service, input, principal).entities.send({
              type: params.type, id: params.id, tag: input.tag as string, payload: input.payload as JsonObject,
              ...(primaryKey === undefined ? {} : { primaryKey }), ...(deliverAt === undefined ? {} : { deliverAt }),
            }));
            return { status: sent.duplicate ? 200 : 201, body: sent };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.entities.message",
          method: "GET",
          path: "/entities/:type/:id/messages/:messageKey",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "getEntityMessage",
            summary: "Read one message of a durable entity",
            description: "Its status (`pending`, `processed`, `failed`, `cancelled`), attempts, last error and, once processed, the handler's reply.",
            tags: ["entities"],
            pathParams: { ...{ type: { type: "string", required: true, description: "The entity type" }, id: { type: "string", required: true, description: "The entity id" } }, messageKey: { type: "string", required: true, description: "The message's key" } },
            queryParams: { tenantId: { type: "string", required: false, description: "Tenant ID; the caller's own when omitted" } },
            responses: { 200: { description: "The message" }, 404: { description: "No such message" } },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
            const message = yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).entities.message({ type: params.type, id: params.id, messageKey: params.messageKey }));
            return message === undefined ? { status: 404, body: { error: "No such message." } } : { body: message };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.entities.cancel",
          method: "POST",
          path: "/entities/:type/:id/messages/:messageKey/cancel",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "cancelEntityMessage",
            summary: "Cancel a message a durable entity has not processed yet",
            description: "A message already finished stays as it is and answers `cancelled: false`. A handler still running for it cannot finish it afterwards.",
            tags: ["entities"],
            pathParams: { ...{ type: { type: "string", required: true, description: "The entity type" }, id: { type: "string", required: true, description: "The entity id" } }, messageKey: { type: "string", required: true, description: "The message's key" } },
            requestBody: { required: false, schema: { type: "object", properties: { tenantId: { type: "string", description: "Tenant ID; the caller's own when omitted" } } } },
            responses: { 200: { description: "{ cancelled, message? }" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => tenantOf(service, readBodyObject(body), principal).entities.cancel({ type: params.type, id: params.id, messageKey: params.messageKey })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.entities.state",
          method: "GET",
          path: "/entities/:type/:id/state",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "getEntityState",
            summary: "Read a durable entity's state and counts",
            tags: ["entities"],
            pathParams: { type: { type: "string", required: true, description: "The entity type" }, id: { type: "string", required: true, description: "The entity id" } },
            queryParams: { tenantId: { type: "string", required: false, description: "Tenant ID; the caller's own when omitted" } },
            responses: { 200: { description: "{ type, id, state, pending, processed, failed, updatedAt }" }, 404: { description: "The entity was never sent a message" } },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
            const state = yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).entities.state({ type: params.type, id: params.id }));
            return state === undefined ? { status: 404, body: { error: "No such entity." } } : { body: state };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.entities.mailbox",
          method: "GET",
          path: "/entities/:type/:id/mailbox",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "readEntityMailbox",
            summary: "The messages a durable entity still owes, oldest first",
            tags: ["entities"],
            pathParams: { type: { type: "string", required: true, description: "The entity type" }, id: { type: "string", required: true, description: "The entity id" } },
            queryParams: { ...{ tenantId: { type: "string", required: false, description: "Tenant ID; the caller's own when omitted" } }, after: { type: "string", required: false, description: "The `next` the last page gave" }, limit: { type: "integer", required: false, description: "1 to 1000, default 100" } },
            responses: { 200: { description: "{ messages, next? }" } },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
            const after = query.get("after") ?? undefined;
            const limit = query.get("limit");
            return { body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).entities.mailbox({
              type: params.type, id: params.id, ...(after === undefined ? {} : { after }), ...(limit === null ? {} : { limit: Number(limit) }),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.entities.list",
          method: "GET",
          path: "/entities/:type/list",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "listEntities",
            summary: "The durable entities of a type, by id",
            tags: ["entities"],
            pathParams: { type: { type: "string", required: true, description: "The entity type" } },
            queryParams: { ...{ tenantId: { type: "string", required: false, description: "Tenant ID; the caller's own when omitted" } }, after: { type: "string", required: false, description: "The `next` the last page gave" }, limit: { type: "integer", required: false, description: "1 to 1000, default 100" } },
            responses: { 200: { description: "{ entities, next? }" } },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
            const after = query.get("after") ?? undefined;
            const limit = query.get("limit");
            return { body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).entities.list({
              type: params.type, ...(after === undefined ? {} : { after }), ...(limit === null ? {} : { limit: Number(limit) }),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.images.create",
          spec: {
            operationId: "createDatabaseImage",
            summary: "Make a physical backup of the whole database",
            description:
              "Copies every shard, byte for byte through the ordered key-value interface and from one snapshot per shard, into a new image `name` on the host: an ordinary shard directory of a local engine (`sqlite` or `rocksdb`). Omitting `engine` uses the database's own engine. It is quick because nothing is decoded and holds a read snapshot only for the copy; writers carry on, and each partition in the image is as of one moment. The image is opened by pointing a database at its directory with the engine it was written in; restoring one replaces the live database, which the operator does with the Project stopped, so there is no route for it. For a Tenant as of one log position without any snapshot, or for a portable backup, use the export stream.",
            tags: ["database"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string", description: "The image's name: 1 to 64 letters, digits, dots, dashes or underscores" },
                  engine: { type: "string", enum: [...STORAGE_ENGINES], description: "The engine to write it in" },
                },
              },
            },
            responses: {
              200: { description: "The image: its name, engine, keys, bytes and each shard's share" },
              400: { description: "The name or engine is not allowed, the name is taken, or this host cannot write images" },
            },
          },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/images",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const name = readString(input.name);
            const engine = input.engine === undefined ? undefined : readString(input.engine);
            if (name === undefined || name.length === 0) return { status: 400, body: { error: `Making an image needs { "name": "<image name>" }.` } };
            if (input.engine !== undefined && engine === undefined) return { status: 400, body: { error: `"engine" is a string.` } };
            return { body: yield* integration(() => service.images.create(name, engine === undefined ? undefined : { engine })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.images.list",
          spec: {
            operationId: "listDatabaseImages",
            summary: "List the database's physical backups",
            description: "The images this host holds, oldest name first, each with its engine, keys, bytes and per-shard shares. Only finished images are listed.",
            tags: ["database"],
            responses: { 200: { description: "{ images }" } },
          },
          method: "GET",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/images",
          handler: ({ service }) => present(Effect.gen(function* () {
            return { body: { images: yield* integrationValue(service.images.list()) } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.schedules.list",
          spec: { operationId: "backups_schedules_list", summary: "List backup schedules", description: "Each schedule with its cron, retention, target kind and location (never its credentials), key fingerprint and next run.", tags: ["database"], responses: { 200: { description: "List backup schedules" }, 400: { description: "Refused, with the reason" } } },
          method: "GET",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-schedules",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            return { body: { schedules: yield* integrationValue(service.backups.schedules()) } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.schedules.create",
          spec: { operationId: "backups_schedules_create", summary: "Create a backup schedule", description: "Probes the target for conditional writes, generates the schedule's 256-bit key and answers it once as recoveryKey: keep it off this host. Runs then follow the cron expression.", tags: ["database"], responses: { 200: { description: "Create a backup schedule" }, 400: { description: "Refused, with the reason" } } },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-schedules",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.backups.createSchedule(readBodyObject(body) as never)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.schedules.delete",
          spec: { operationId: "backups_schedules_delete", summary: "Delete a backup schedule", description: "Stops the schedule; runs already at the target stay there. The body repeats its name as confirm.", tags: ["database"], responses: { 200: { description: "Delete a backup schedule" }, 400: { description: "Refused, with the reason" } } },
          method: "DELETE",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-schedules/:name",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            if (readBodyObject(body).confirm !== params.name) return { status: 400, body: { error: `Deleting a schedule needs { "confirm": "${params.name}" }.` } };
            return { body: yield* integration(() => service.backups.deleteSchedule(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.schedules.run",
          spec: { operationId: "backups_schedules_run", summary: "Run a backup schedule now", description: "Makes, encrypts and uploads a run now, outside the schedule's times, and prunes older runs past its retention. Answers the run's record.", tags: ["database"], responses: { 200: { description: "Run a backup schedule now" }, 400: { description: "Refused, with the reason" } } },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-schedules/:name/run",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.backups.runNow(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.runs.list",
          spec: { operationId: "backups_runs_list", summary: "List backup runs", description: "Recorded runs, newest first, with status, size, verification and restore outcomes; ?schedule= narrows to one.", tags: ["database"], responses: { 200: { description: "List backup runs" }, 400: { description: "Refused, with the reason" } } },
          method: "GET",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-runs",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            const schedule = query.get("schedule") ?? undefined;
            return { body: { runs: yield* integrationValue(service.backups.runs(schedule)) } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.runs.verify",
          spec: { operationId: "backups_runs_verify", summary: "Verify a backup run", description: "Downloads and decrypts every part of the run and checks its digest against the manifest; records verified and verifiedAt.", tags: ["database"], responses: { 200: { description: "Verify a backup run" }, 400: { description: "Refused, with the reason" } } },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/backup-schedules/:name/runs/:runId/verify",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.backups.verify(params.name, params.runId)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.runs.drill",
          spec: { operationId: "backups_runs_drill", summary: "Drill a backup schedule's restore", description: "Restores the schedule's newest finished run (or ?runId=) into a fresh directory, opens it as a database, records what it held, how long recovery took (rtoMs) and how old its data was (rpoMs), and removes the copy.", tags: ["database"], responses: { 200: { description: "The run, with its drill" }, 400: { description: "Refused, with the reason" } } },
          method: "POST",
          access: { permissions: ["database.restore"] },
          path: "/maintenance/backup-schedules/:name/drill",
          handler: ({ service, params, query }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.backups.drill(params.name, query.get("runId") ?? undefined)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.runs.restore",
          spec: { operationId: "backups_runs_restore", summary: "Restore a backup run to an image", description: "Decrypts the run into an image directory on this host (restoredTo), which opens as a database with its engine; swapping it in is done with the Project stopped. recoveryKey is needed only when the host's copy of the key is gone.", tags: ["database"], responses: { 200: { description: "Restore a backup run to an image" }, 400: { description: "Refused, with the reason" } } },
          method: "POST",
          access: { permissions: ["database.restore"] },
          path: "/maintenance/backup-schedules/:name/runs/:runId/restore",
          handler: ({ service, params, body, query }) => present(Effect.gen(function* () {
            const key = readBodyObject(body).recoveryKey;
            return { body: yield* integration(() => service.backups.restore(params.name, params.runId, typeof key === "string" ? { recoveryKey: key } : undefined)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.shards.list",
          spec: { operationId: "listDatabaseShards", summary: "The database's shards and the shard operation", description: "Every shard with where it lives (this Node or another) and how many virtual ranges the partition map places on it, and any replica with its status and lag. Also includes the latest shard operation.", tags: ["database"], responses: { 200: { description: "{ shards, operation }" } } },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/shards",
          handler: ({ service }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.shards.list()) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.shards.operation",
          spec: { operationId: "getDatabaseShardOperation", summary: "The latest shard operation", description: "The shard operation in progress, or the one that last finished or failed; `null` when there has been none.", tags: ["database"], responses: { 200: { description: "{ operation }" } } },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/shards/operation",
          handler: ({ service }) => present(Effect.gen(function* () {
            return { body: { operation: yield* integration(() => service.shards.operation()) } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.shards.place",
          spec: { operationId: "placeDatabaseShard", summary: "Place virtual ranges on a shard on another Node", description: "Asks the Platform for a shard on a Node it chooses within the Project's allocation, activates it and moves the ranges' Tenants onto it. Answers 202 with the recorded operation, which carries on in the background and resumes after any interruption.", tags: ["database"], requestBody: { required: true, schema: { type: "object", required: ["virtualRanges", "resources"], properties: { virtualRanges: { type: "array", items: { type: "integer", minimum: 0 }, minItems: 1, maxItems: 4096 }, resources: { type: "object", required: ["cpuCores", "memoryBytes", "diskBytes"], properties: { cpuCores: { type: "number" }, memoryBytes: { type: "number" }, diskBytes: { type: "number" } } }, shardId: { type: "string" } } } }, responses: { 202: { description: "{ operation }" }, 400: { description: "Invalid ranges or resources" }, 409: { description: "An operation is in progress, or the Platform refused" }, 503: { description: "This database has no Platform channel" } } },
          method: "POST",
          access: { permissions: ["database.shards.manage"] },
          path: "/shards/place",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const resources = input.resources as { cpuCores?: unknown; memoryBytes?: unknown; diskBytes?: unknown } | undefined;
            if (!Array.isArray(input.virtualRanges) || resources === undefined || resources === null || typeof resources !== "object" ||
                typeof resources.cpuCores !== "number" || typeof resources.memoryBytes !== "number" || typeof resources.diskBytes !== "number" ||
                (input.shardId !== undefined && typeof input.shardId !== "string")) {
              return { status: 400, body: { error: "The body is { virtualRanges: number[], resources: { cpuCores, memoryBytes, diskBytes }, shardId? }.", code: "invalid-request" } };
            }
            const operation = yield* integration(() => service.shards.place({
              virtualRanges: input.virtualRanges as number[],
              resources: { cpuCores: resources.cpuCores as number, memoryBytes: resources.memoryBytes as number, diskBytes: resources.diskBytes as number },
              ...(typeof input.shardId === "string" ? { shardId: input.shardId } : {}),
            }));
            return { status: 202, body: { operation } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.shards.release",
          spec: { operationId: "releaseDatabaseShard", summary: "Give a shard on another Node back", description: "Moves the shard's ranges to `into`, closes the shard and releases it at the Platform, which removes the Node's storage. Answers 202 with the recorded operation.", tags: ["database"], requestBody: { required: true, schema: { type: "object", required: ["into"], properties: { into: { type: "string" } } } }, responses: { 202: { description: "{ operation }" }, 400: { description: "The shard is not on another Node, or `into` is unknown" }, 409: { description: "An operation is in progress" }, 503: { description: "This database has no Platform channel" } } },
          method: "POST",
          access: { permissions: ["database.shards.manage"] },
          path: "/shards/:shardId/release",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const into = readBodyObject(body).into;
            if (typeof into !== "string" || into === "") {
              return { status: 400, body: { error: "The body is { into: shardId }.", code: "invalid-request" } };
            }
            const operation = yield* integration(() => service.shards.release(params.shardId!, { into }));
            return { status: 202, body: { operation } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.shards.replicate",
          spec: { operationId: "replicateDatabaseShard", summary: "Give a shard a replica on another Node", description: "Reserves a durability copy of the shard on a Node other than its own, opens it and keeps it level from the shard's log. The replica is never read or promoted. Answers 202 with the recorded operation.", tags: ["database"], requestBody: { required: true, schema: { type: "object", required: ["resources"], properties: { resources: { type: "object", required: ["diskBytes"], properties: { diskBytes: { type: "integer", minimum: 1 } } } } } }, responses: { 202: { description: "{ operation }" }, 400: { description: "Invalid shard or disk reservation" }, 409: { description: "An operation is in progress or the Platform refused" }, 503: { description: "The Platform channel is unavailable" } } },
          method: "POST",
          access: { permissions: ["database.shards.manage"] },
          path: "/shards/:shardId/replicate",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const diskBytes = readBodyObject(readBodyObject(body).resources).diskBytes;
            if (!isPositiveInteger(diskBytes)) {
              return { status: 400, body: { error: "The body is { resources: { diskBytes: positive integer } }.", code: "invalid-request" } };
            }
            const operation = yield* integration(() => service.shards.replicate(params.shardId!, { diskBytes }));
            return { status: 202, body: { operation } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.shards.unreplicate",
          spec: { operationId: "unreplicateDatabaseShard", summary: "Remove a shard's replica", description: "Stops the copy and releases its storage at its Node. Answers 202 with the recorded operation.", tags: ["database"], responses: { 202: { description: "{ operation }" }, 400: { description: "The shard has no replica" }, 409: { description: "An operation is in progress or the Platform refused" }, 503: { description: "The Platform channel is unavailable" } } },
          method: "POST",
          access: { permissions: ["database.shards.manage"] },
          path: "/shards/:shardId/unreplicate",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            const operation = yield* integration(() => service.shards.unreplicate(params.shardId!));
            return { status: 202, body: { operation } };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(shardErrorResponse(cause))))),
        },
        {
          id: "database.storage.get",
          spec: { operationId: "getDatabaseStorage", summary: "The database's storage durability", description: "The engine and the durability the database runs with (crash: a returned commit survives the process being killed; power: it survives a power cut too), and `pending` when a different one is recorded for its next start.", tags: ["database"], responses: { 200: { description: "{ engine, durability, pending? }" }, 400: { description: "This host does not record a choice" } } },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/maintenance/storage",
          handler: ({ service }) => service.storageChoice === undefined
            ? { status: 400, body: { error: "This database's host does not record a storage choice." } }
            : { body: service.storageChoice.get() },
        },
        {
          id: "database.storage.set",
          spec: { operationId: "setDatabaseStorage", summary: "Choose the database's storage durability", description: "Records `durability` (crash or power) for the database's next start: a Project uses it from its next start. An engine that cannot keep the selected durability refuses to open.", tags: ["database"], requestBody: { required: true, schema: { type: "object", required: ["durability"], properties: { durability: { type: "string", enum: ["crash", "power"] } } } }, responses: { 200: { description: "{ engine, durability, pending? }" }, 400: { description: "Refused, with the reason" } } },
          method: "PUT",
          access: { permissions: ["database.define"] },
          path: "/maintenance/storage",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            if (service.storageChoice === undefined) return { status: 400, body: { error: "This database's host does not record a storage choice." } };
            const choice = service.storageChoice;
            return { body: yield* evaluate(() => choice.set(readBodyObject(body).durability as never)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.images.prune",
          spec: {
            operationId: "pruneDatabaseImages",
            summary: "Keep only the newest database images",
            description: "Removes every image but the newest `keep` (1 to 1000), oldest first. Retention never removes every image.",
            tags: ["database"],
            requestBody: { required: true, schema: { type: "object", required: ["keep"], properties: { keep: { type: "integer", minimum: 1, maximum: 1000 } } } },
            responses: { 200: { description: "{ removed, kept }: image names" }, 400: { description: "keep is out of range, or this host cannot write images" } },
          },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/images/prune",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const keep = readBodyObject(body).keep;
            if (typeof keep !== "number") return { status: 400, body: { error: `Pruning images needs { "keep": <newest images to keep> }.` } };
            return { body: yield* integration(() => service.images.prune(keep)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.images.verify",
          spec: {
            operationId: "verifyDatabaseImage",
            summary: "Check a database image against what was written",
            description: "Reads every shard of the image back and compares its keys and the SHA-256 of its keys and values with what was recorded when it was written. `ok` is false when any shard differs or cannot be opened, each such shard naming its problem.",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Image name" } },
            responses: { 200: { description: "{ name, ok, verifiedAt, shards }" }, 400: { description: "No such image, or this host cannot write images" } },
          },
          method: "POST",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/images/:name/verify",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.images.verify(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.images.remove",
          spec: {
            operationId: "removeDatabaseImage",
            summary: "Remove a database image",
            description: "Removes the image for good. The body must repeat its name as `confirm`.",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Image name" } },
            requestBody: { required: true, schema: { type: "object", required: ["confirm"], properties: { confirm: { type: "string" } } } },
            responses: { 200: { description: "{ name, bytes }" }, 400: { description: "Not confirmed, no such image, or this host cannot write images" } },
          },
          method: "DELETE",
          access: { permissions: ["database.backup"] },
          path: "/maintenance/images/:name",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            if (readBodyObject(body).confirm !== params.name) {
              return { status: 400, body: { error: `Removing an image needs { "confirm": "${params.name}" }: its name repeated.` } };
            }
            return { body: yield* integration(() => service.images.remove(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.crossTenantIndexes.list",
          spec: {
            operationId: "listCrossTenantIndexes",
            summary: "List cross-Tenant indexes",
            description:
              "Each index's definition, how many Tenant partitions it follows, its durable last full-refresh time, and persisted refresh failures.",
            tags: ["database"],
            responses: { 200: { description: "{ indexes }" } },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/cross-tenant-indexes",
          handler: ({ service }) => present(Effect.gen(function* () {
            return { body: { indexes: yield* integration(() => service.crossTenantIndexes.list()) } };
          })),
        },
        {
          id: "database.crossTenantIndexes.define",
          spec: {
            operationId: "defineCrossTenantIndex",
            summary: "Define a cross-Tenant index",
            description:
              "One collection's documents from every Tenant (plugins' service: Tenants excluded), kept current from each Tenant's log in the background, so a query reads a bounded set of derived placements, independent of Tenant count. The definition is fixed: drop the index and define it again to change it.",
            tags: ["database"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["name", "collection"],
                properties: {
                  name: { type: "string", description: "Letters, numbers, underscores and hyphens, like a collection name" },
                  collection: { type: "string", description: "The collection every Tenant contributes" },
                  columns: { type: "array", items: { type: "string" }, description: "Fields a query may filter, range over and order by; every scalar field when omitted" },
                  analyzer: { type: "object", description: "Fields made searchable as text: { fields, version, fold?, stopWords?, minLength?, language?, phrases?, synonyms? }" },
                  shards: { type: "array", items: { type: "string" }, description: "1 to 32 fixed derived placements; current data shards by default" },
                  spatial: { type: "object", description: "Geometry declaration over source paths" },
                  embedding: { type: "object", description: "Vector declaration over a source path" },
                  indexes: { type: "array", description: "At most 16 non-unique composite indexes over source paths" },
                },
              },
            },
            responses: {
              200: { description: "The index" },
              400: { description: "A definition that cannot be built" },
              409: { description: "An index with that name exists" },
            },
          },
          method: "POST",
          access: { permissions: ["database.indexes.manage"] },
          path: "/cross-tenant-indexes",
          handler: ({ service, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return { body: yield* integration(() => service.crossTenantIndexes.define(readCrossTenantIndexDefinition(input))) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.crossTenantIndexes.get",
          spec: {
            operationId: "getCrossTenantIndex",
            summary: "Read one cross-Tenant index",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Index name" } },
            responses: { 200: { description: "The index" }, 404: { description: "No such index" } },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/cross-tenant-indexes/:name",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.crossTenantIndexes.get(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))))),
        },
        {
          id: "database.crossTenantIndexes.drop",
          spec: {
            operationId: "dropCrossTenantIndex",
            summary: "Drop a cross-Tenant index",
            description: "Removes the index and everything it holds. The Tenants' own documents are untouched.",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Index name" } },
            responses: { 200: { description: "{ name, entries }" }, 404: { description: "No such index" } },
          },
          method: "DELETE",
          access: { permissions: ["database.indexes.manage"] },
          path: "/cross-tenant-indexes/:name",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            return { body: yield* integration(() => service.crossTenantIndexes.drop(params.name)) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))))),
        },
        {
          id: "database.crossTenantIndexes.refresh",
          spec: {
            operationId: "refreshCrossTenantIndex",
            summary: "Bring a cross-Tenant index up to date now",
            description: "Reads every Tenant's log from the index's cursor for it, instead of waiting for the background refresh.",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Index name" } },
            responses: { 200: { description: "{ index, partitions, applied, rederived, removed, failures }" }, 404: { description: "No such index" } },
          },
          method: "POST",
          access: { permissions: ["database.indexes.manage"] },
          path: "/cross-tenant-indexes/:name/refresh",
          handler: ({ service, params }) => present(Effect.gen(function* () {
            const [result] = yield* integration(() => service.crossTenantIndexes.refresh(params.name));
            return { body: result };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))))),
        },
        {
          id: "database.crossTenantIndexes.query",
          spec: {
            operationId: "queryCrossTenantIndex",
            summary: "Query a cross-Tenant index",
            description:
              "One page of matches from every Tenant, read from the index alone. Filters and order use the source documents' field paths and must be declared columns. Answers as of the last refresh, given as refreshedAt.",
            tags: ["database"],
            pathParams: { name: { type: "string", required: true, description: "Index name" } },
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  where: { type: "array", description: "Filters on the source documents' fields" },
                  tenants: { type: "array", items: { type: "string" }, description: "Only these Tenants" },
                  search: { type: "string", description: "Words to find in the analyzed fields" },
                  fuzzy: { description: "When true or edit distance (1 or 2), terms match fuzzily" },
                  prefix: { type: "boolean", description: "When true, terms match as prefixes" },
                  orderBy: { type: "array", description: "Declared columns to order by" },
                  geometry: { type: "object", description: "Spatial filter on a declared source field" },
                  similar: { type: "object", description: "Similarity query on the declared source vector" },
                  limit: { type: "number", description: "Matches per page: 1 to 1000, 50 when omitted" },
                  after: { type: "string", description: "The next cursor from the previous page" },
                },
              },
            },
            responses: {
              200: { description: "{ matches: [{ tenant, part?, id, version, data, updatedAt }], next?, refreshedAt? }" },
              400: { description: "An undeclared field, a bad cursor or limit" },
              404: { description: "No such index" },
              409: { description: "Interrupted re-derivation: refresh before querying" },
            },
          },
          method: "POST",
          access: { permissions: ["database.inspect"] },
          path: "/cross-tenant-indexes/:name/query",
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const limit = readNumber(input.limit, 50);
            if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new TypeError("limit must be an integer from 1 to 1000.");
            if (input.after !== undefined && typeof input.after !== "string") throw new TypeError("after must be the next cursor from a previous page.");
            if (input.search !== undefined && typeof input.search !== "string") throw new TypeError("search must be a string.");
            if (input.prefix !== undefined && typeof input.prefix !== "boolean") throw new TypeError("prefix must be a boolean.");
            if (input.fuzzy !== undefined && typeof input.fuzzy !== "boolean" && typeof input.fuzzy !== "number") throw new TypeError("fuzzy must be a boolean or an edit distance.");
            const tenants = input.tenants === undefined ? undefined : readStrings(input.tenants, "tenants");
            return {
              body: yield* integration(() => service.crossTenantIndexes.query({
                index: params.name,
                where: readFilters(input.where),
                orderBy: readSort(input.orderBy),
                limit,
                ...(tenants === undefined ? {} : { tenants }),
                ...(input.geometry === undefined ? {} : { geometry: input.geometry as SpatialFilter }),
                ...(input.similar === undefined ? {} : { similar: input.similar as SimilarFilter }),
                ...(input.search === undefined ? {} : { search: input.search as string }),
                ...(input.fuzzy === undefined ? {} : { fuzzy: input.fuzzy as boolean | number }),
                ...(input.prefix === undefined ? {} : { prefix: input.prefix as boolean }),
                ...(input.after === undefined ? {} : { after: input.after as DocumentCursor }),
              })),
            };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.menu.tables",
          spec: {
            operationId: "listDatabaseTablesMenu",
            summary: "List tables as dashboard menu items",
            tags: ["database"],
            responses: {
              200: { description: "Menu items" },
            },
          },
          method: "GET",
          access: { permissions: ["database.inspect"] },
          path: "/menu/tables",
          handler: ({ service, query, principal }) => present(Effect.gen(function* () {
            // Include every visible Tenant when no Tenant was requested.
            const requested = query.get("tenantId");
            const tenantIds = requested
              ? [yield* evaluate(() => readTenantId(requested, principal))]
              : (yield* integration(() => service.partitions())).filter(databaseTenantIsVisible);
            const several = tenantIds.length > 1;

            const items = [];
            for (const tenantId of tenantIds) {
              const collections = yield* integration(() => service.forTenant(tenantId).documents.listCollections());
              for (const collection of [...collections].sort((left, right) =>
                left.name.localeCompare(right.name))) {
                const displayName = tenantId === SYSTEM_TENANT_ID
                  ? collectionToSystemNamespace(collection.name)
                  : collection.name;
                items.push({
                  // The Tenant travels in the route state, so opening a table
                  // opens the one that was listed rather than a same-named
                  // table belonging to somebody else.
                  title: several ? `${tenantId} · ${displayName}` : displayName,
                  path: "/database",
                  pageLabel: "Database",
                  search: { databaseTenant: tenantId, databaseTable: collection.name },
                });
              }
            }
            const own = readString(principal?.metadata?.tenantId);
            const viewTenant = tenantIds[0] ?? (own !== undefined && databaseTenantIsVisible(own) ? own : undefined);
            if (!viewTenant) return { body: { items } };
            for (const view of service.forTenant(viewTenant).systemViews.list()) {
              items.push({
                title: `System · ${view.title}`,
                path: "/database",
                pageLabel: "Database",
                search: { databaseTenant: viewTenant, databaseSystemView: view.name },
              });
            }
            return { body: { items } };
          })),
        },
        {
          id: "database.events.read",
          method: "POST",
          path: "/events/read",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "readDataChanges",
            summary: "Read one bounded page of the caller's Tenant change feed",
            tags: ["database"],
            requestBody: { required: false, schema: { type: "object", properties: {
              tenantId: { type: "string" }, collection: { type: "string" }, documentId: { type: "string" },
              after: { type: "string" }, limit: { type: "number" },
            } } },
            responses: { 200: { description: "{ events, cursor?, more }; continue from cursor even when events is empty" }, 400: { description: "Invalid limit or cursor" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            for (const key of ["collection", "documentId", "after"] as const) {
              if (input[key] !== undefined && typeof input[key] !== "string") throw new TypeError(`${key} must be a string.`);
            }
            const limit = input.limit ?? 100;
            if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
              throw new TypeError("limit must be an integer from 1 to 1000.");
            }
            return { body: yield* integration(() => tenantOf(service, input, principal).events.read({
              ...(typeof input.collection === "string" ? { collection: input.collection } : {}),
              ...(typeof input.documentId === "string" ? { documentId: input.documentId } : {}),
              ...(typeof input.after === "string" ? { after: input.after as import("./events.js").EventCursor } : {}),
              limit,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.health",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/health",
          spec: {
            operationId: "healthCheck",
            summary: "Database health check",
            tags: ["database"],
            responses: {
              200: { description: "Health check response" },
            },
          },
          // Shard count and partition-map version are the two facts an operator
          // needs to tell one topology from another, and they are honest only
          // now that a real sharded database answers this route.
          handler: ({ service }) => ({
            body: {
              status: "ok",
              nodeId: service.context.nodeId,
              shards: service.topology.shards.length,
              virtualRanges: service.topology.virtualRanges,
              partitionMapVersion: service.topology.partitionMapVersion,
              ...(service.storageChoice !== undefined ? { storage: service.storageChoice.get() }
                : service.context.storage === undefined ? {} : { storage: service.context.storage }),
            },
          }),
        },
      ],
    },
  };
}

/**
 * Embeddable one-service form of the database HTTP API.
 *
 * The Platform uses `defineDatabaseEndpointGroups`; this flattened form keeps
 * the low-level runtime convenient without reintroducing a nested service
 * graph.
 */
function wrapRoutesWithGuard(
  routes: readonly ZelavisServerRoute<DatabaseRuntimeApi>[] | undefined,
): readonly ZelavisServerRoute<DatabaseRuntimeApi>[] {
  return (routes ?? []).map((route) => ({
    ...route,
    handler: (ctx) => route.handler({ ...ctx, service: guardDatabaseForHttp(ctx.service) }),
  }));
}

export function defineDatabaseService(
  database: DatabaseRuntimeApi,
): DatabaseServiceDefinition {
  const root = defineDatabaseRootService(database);
  const children = [
    defineDatabaseDocumentsService(database),
    defineDatabaseKeyValueService(database),
    defineDatabaseOutboxService(database),
    defineDatabaseSchemasService(database),
    defineDatabaseAggregatesService(database),
    defineDatabaseTimeSeriesService(database),
    defineDatabaseMaintenanceService(database),
  ];
  return {
    ...root,
    api: {
      v1: wrapRoutesWithGuard(
        [
          ...(root.api?.v1 ?? []),
          ...children.flatMap((child) =>
            (child.api?.v1 ?? []).map((route) => ({
              ...route,
              path: `/${[child.basePath ?? child.name, route.path]
                .map((part) => trimEnds(part, "/"))
                .filter(Boolean)
                .join("/")}`,
            })),
          ),
        ],
      ),
    },
  };
}

/** Native database HTTP surfaces, mounted without creating service identities. */
export function defineDatabaseEndpointGroups(
  database: DatabaseRuntimeApi,
): readonly ZelavisEndpointGroup<DatabaseRuntimeApi>[] {
  const [root, ...children] = [
    defineDatabaseRootService(database),
    defineDatabaseDocumentsService(database),
    defineDatabaseKeyValueService(database),
    defineDatabaseOutboxService(database),
    defineDatabaseSchemasService(database),
    defineDatabaseAggregatesService(database),
    defineDatabaseTimeSeriesService(database),
    defineDatabaseMaintenanceService(database),
  ];
  const origin = { type: "subsystem", subsystem: "database" } as const;

  return [
    {
      id: "database",
      basePath: root.basePath,
      api: { v1: wrapRoutesWithGuard(root.api?.v1) },
      context: database,
      authenticators: root.authenticators,
      origin,
    },
    ...children.map((child) => ({
      id: `database:${child.name}`,
      basePath: [root.basePath, child.basePath ?? child.name]
        .filter(Boolean)
        .join("/"),
      api: { v1: wrapRoutesWithGuard(child.api?.v1) },
      context: database,
      authenticators: child.authenticators,
      origin,
    })),
  ];
}

/**
 * The HTTP form of the tenant's outbox. Reading is a GET, so a caller that may
 * only read data can consume messages; emitting and removing are writes.
 */
export function defineDatabaseOutboxService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "outbox",
    basePath: "outbox",
    service: database,
    api: {
      v1: [
        {
          id: "database.outbox.read",
          method: "GET",
          path: "/messages",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "readOutbox",
            summary: "Read the tenant's outbox messages in the order they were committed",
            tags: ["outbox"],
            queryParams: {
              tenantId: { type: "string", description: "Tenant ID; the caller's own when omitted" },
              after: { type: "string", description: "The cursor a previous read returned" },
              limit: { type: "number", description: "Messages per page, 1 to 1000 (default 100)" },
              topic: { type: "string", description: "Only messages with this topic" },
            },
            responses: { 200: { description: "{ messages, cursor, more }: continue from `cursor`" } },
          },
          handler: ({ service, query, principal }) => present(Effect.gen(function* () {
            const limit = readQueryNumber(query.get("limit"));
            const after = readString(query.get("after"));
            const topic = readString(query.get("topic"));
            return {
              body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).outbox.read({
                ...(after === undefined ? {} : { after: after as never }),
                ...(limit === undefined ? {} : { limit }),
                ...(topic === undefined ? {} : { topic }),
              })),
            };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.outbox.emit",
          method: "POST",
          path: "/messages",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "emitOutboxMessage",
            summary: "Emit one message to the tenant's outbox",
            tags: ["outbox"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["topic", "payload"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID; the caller's own when omitted" },
                  topic: { type: "string", description: "What the message is about, 1 to 256 characters" },
                  payload: { type: "object", description: "The message's JSON body" },
                  id: { type: "string", description: "The message's id, generated when absent; one already held is refused" },
                  idempotencyKey: { type: "string", description: "Emit at most once per key" },
                },
              },
            },
            responses: {
              201: { description: "{ id }: the message's id, settled when not given" },
              400: { description: "Not a message" },
              409: { description: "The outbox already holds a message with this id" },
            },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const id = readString(input.id);
            return {
              status: 201,
              body: yield* integration(() => tenantOf(service, input, principal).outbox.emit({
                topic: input.topic as string,
                payload: input.payload as JsonObject,
                ...(id === undefined ? {} : { id }),
                ...readIdempotencyKey(input),
              })),
            };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.outbox.remove",
          method: "POST",
          path: "/messages/remove",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "removeOutboxMessages",
            summary: "Remove handled messages from the tenant's outbox by id",
            tags: ["outbox"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["ids"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID; the caller's own when omitted" },
                  ids: { type: "array", description: "Up to 1000 message ids; ids not held are skipped" },
                },
              },
            },
            responses: { 200: { description: "{ removed }" }, 400: { description: "Not a list of ids" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return {
              body: yield* integration(() => tenantOf(service, input, principal).outbox.remove({
                ids: input.ids as ReadonlyArray<string>,
              })),
            };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
      ],
    },
  };
}

/** The HTTP form of the tenant KV lens. */
export function defineDatabaseKeyValueService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "kv",
    basePath: "kv",
    service: database,
    api: {
      v1: [
        {
          id: "database.kv.get",
          method: "GET",
          path: "/:namespace/:key",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "getKeyValue",
            summary: "Read one key from a collection through its KV lens",
            tags: ["key-value"],
            pathParams: {
              namespace: { type: "string", required: true },
              key: { type: "string", required: true },
            },
            queryParams: { tenantId: { type: "string", required: true } },
            responses: { 200: { description: "Entry" }, 404: { description: "Missing key" } },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const entry = yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal))
                .kv.get(params.namespace, params.key));
              return entry === undefined
                ? { status: 404, body: { error: "Key not found." } }
                : { body: entry };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.kv.set",
          method: "PUT",
          path: "/:namespace/:key",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "setKeyValue",
            summary: "Insert or replace one key through the shared document store",
            tags: ["key-value"],
            pathParams: {
              namespace: { type: "string", required: true },
              key: { type: "string", required: true },
            },
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Stored entry" }, 409: { description: "Version conflict" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenant = tenantOf(service, input, principal);
              return {
                body: yield* integration(() => tenant.kv.set(params.namespace, params.key, readJsonObject(input.value), {
                  ...readIdempotencyKey(input),
                  ...(input.ifAbsent === true ? { ifAbsent: true } : {}),
                  ...(typeof input.expectedVersion === "number"
                    ? { expectedVersion: input.expectedVersion }
                    : {}),
                  ...(typeof input.expiresAt === "string" ? { expiresAt: input.expiresAt } : {}),
                  ...(typeof input.ttlMs === "number" ? { ttlMs: input.ttlMs } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.kv.has",
          method: "GET",
          path: "/:namespace/:key/exists",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "hasKeyValue",
            summary: "Check whether a key exists",
            tags: ["key-value"],
            pathParams: {
              namespace: { type: "string", required: true },
              key: { type: "string", required: true },
            },
            queryParams: { tenantId: { type: "string", required: true } },
            responses: { 200: { description: "Existence" } },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              return {
                body: {
                  exists: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal))
                    .kv.has(params.namespace, params.key)),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.kv.remove",
          method: "DELETE",
          path: "/:namespace/:key",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "removeKeyValue",
            summary: "Remove one key",
            tags: ["key-value"],
            pathParams: {
              namespace: { type: "string", required: true },
              key: { type: "string", required: true },
            },
            requestBody: { required: false, schema: { type: "object" } },
            responses: { 200: { description: "Whether a key was removed" }, 409: { description: "Version conflict" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              return {
                body: {
                  deleted: yield* integration(() => tenantOf(service, input, principal).kv.remove(
                    params.namespace,
                    params.key,
                    {
                      ...readIdempotencyKey(input),
                      ...(typeof input.expectedVersion === "number"
                        ? { expectedVersion: input.expectedVersion }
                        : {}),
                    },
                  )),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.kv.scan",
          method: "POST",
          path: "/:namespace/scan",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "scanKeyValues",
            summary: "Page through keys in one namespace",
            tags: ["key-value"],
            pathParams: { namespace: { type: "string", required: true } },
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Entries and an optional continuation" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              return {
                body: yield* integration(() => tenantOf(service, input, principal).kv.scan(params.namespace, {
                  ...(typeof input.prefix === "string" ? { prefix: input.prefix } : {}),
                  ...(typeof input.lower === "string" ? { lower: input.lower } : {}),
                  ...(typeof input.upper === "string" ? { upper: input.upper } : {}),
                  ...(input.direction === "asc" || input.direction === "desc"
                    ? { direction: input.direction }
                    : {}),
                  ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
                  ...(typeof input.after === "string" ? { after: input.after as KvCursor } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.kv.changes",
          method: "POST",
          path: "/:namespace/changes",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "readKeyValueChanges",
            summary: "Read the event-backed change feed for one KV namespace",
            tags: ["key-value"],
            pathParams: { namespace: { type: "string", required: true } },
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Ordered key changes, the cursor to continue from, and whether more follow" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              return {
                body: yield* integration(() => tenantOf(service, input, principal).kv.changes(params.namespace, {
                  ...(typeof input.after === "string" ? { after: input.after as never } : {}),
                  ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.kv.write",
          method: "POST",
          path: "/:namespace/write",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "writeKeyValues",
            summary: "Apply several KV changes atomically",
            tags: ["key-value"],
            pathParams: { namespace: { type: "string", required: true } },
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Ordered write results" }, 409: { description: "Conflict" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              if (!Array.isArray(input.operations)) throw new TypeError("operations must be a list.");
              return {
                body: {
                  written: yield* integration(() => tenantOf(service, input, principal).kv.write(
                    params.namespace,
                    input.operations as ReadonlyArray<KeyValueWrite>,
                    readIdempotencyKey(input),
                  )),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.kv.size",
          method: "GET",
          path: "/:namespace",
          access: { permissions: ["database.read"] },
          spec: {
            operationId: "sizeKeyValueNamespace",
            summary: "Count keys in one namespace",
            tags: ["key-value"],
            pathParams: { namespace: { type: "string", required: true } },
            queryParams: { tenantId: { type: "string", required: true } },
            responses: { 200: { description: "Key count" } },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              return {
                body: {
                  size: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal))
                    .kv.size(params.namespace)),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.kv.clear",
          method: "DELETE",
          path: "/:namespace",
          access: { permissions: ["database.write"] },
          spec: {
            operationId: "clearKeyValueNamespace",
            summary: "Remove every key in one namespace",
            tags: ["key-value"],
            pathParams: { namespace: { type: "string", required: true } },
            requestBody: { required: false, schema: { type: "object" } },
            responses: { 200: { description: "Number removed" } },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
              return {
                body: {
                  removed: yield* integration(() => tenantOf(service, readBodyObject(body), principal).kv.clear(params.namespace)),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
      ],
    },
  };
}

export function defineDatabaseMaintenanceService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "maintenance",
    basePath: "maintenance",
    service: database,
    api: {
      v1: [
        {
          id: "database.system-views.list",
          spec: {
            operationId: "listDatabaseSystemViews",
            summary: "List the maintenance views this database exposes",
            tags: ["database"],
            responses: {
              200: { description: "Views" },
            },
          },
          method: "GET",
          path: "/system/views",
          access: { permissions: ["database.inspect"] },
          handler: ({ service, query, principal }) => ({
            body: {
              views: service
                .forTenant(readTenantId(query.get("tenantId"), principal))
                .systemViews.list(),
            },
          }),
        },
        {
          id: "database.system-views.query",
          spec: {
            operationId: "queryDatabaseSystemView",
            summary: "Read one maintenance view",
            tags: ["database"],
            responses: {
              200: { description: "Rows" },
              404: { description: "No such view" },
            },
          },
          method: "GET",
          path: "/system/views/:view",
          access: { permissions: ["database.inspect"] },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              return {
                body: yield* integration(() => service
                  .forTenant(readTenantId(query.get("tenantId"), principal))
                  .systemViews.query({
                  name: params.view,
                  limit: readQueryNumber(query.get("limit")),
                  after: query.get("after") ?? undefined,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.rewrite",
          method: "POST",
          access: { permissions: ["database.write"] },
          path: "/documents/rewrite",
          spec: {
            operationId: "rewriteDocuments",
            summary: "Write documents back so their postings match today's lenses",
            tags: ["database"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  collection: { type: "string", description: "One collection; every one when omitted" },
                },
              },
            },
            responses: {
              200: { description: "How many collections and documents were written back" },
              400: { description: "Bad request" },
              404: { description: "No such collection" },
            },
          },
          handler: ({ service, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.rewrite(
                  typeof input.collection === "string" ? { collection: input.collection } : undefined,
                )),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.backups.export",
          spec: {
            operationId: "exportDatabaseBackup",
            summary: "Export a database backup",
            tags: ["database"],
            requestBody: {
              required: false,
              schema: {
                type: "object",
                properties: {
                  tenantId: { type: "string", description: "The Tenant to export; the caller's own when omitted" },
                },
              },
            },
            responses: {
              200: { description: "Backup exported" },
              400: { description: "Export failed" },
            },
          },
          method: "POST",
          path: "/backups/export",
          access: { permissions: ["database.backup"] },
          handler: ({ service, body, principal })  => present(Effect.gen(function* () {
              const input = readBodyObject(body);
              // A divided Tenant comes out whole: one backup per part, in one file.
              return {
                body: yield* integration(() => service.backupTenant(readTenantId(input.tenantId, principal))),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.backups.restore",
          spec: {
            operationId: "restoreDatabaseBackup",
            summary: "Restore a database backup",
            tags: ["database"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["backup"],
                properties: {
                  backup: { type: "object", description: "A backup as the export route returns it" },
                  tenantId: { type: "string", description: "The Tenant to restore into; the backup's own when omitted, and it must match" },
                  into: {
                    type: "string",
                    enum: [...RESTORE_MODES],
                    description: "What to do about data the Tenant already holds: refuse unless empty (the default), purge it first, or merge over it record by record",
                  },
                },
              },
            },
            responses: {
              200: { description: "Backup restored: { tenantId, events, removed, superseded }" },
              400: { description: "Restore refused or failed" },
            },
          },
          method: "POST",
          path: "/backups/restore",
          access: { permissions: ["database.restore"] },
          handler: ({ service, body, principal })  => present(Effect.gen(function* () {
              const input = readBodyObject(body);
              if (!input.backup || typeof input.backup !== "object" || Array.isArray(input.backup)) {
                throw new TypeError("A database backup object is required.");
              }
              const backup = input.backup as { tenantId?: unknown };
              // Restore is reached through the Tenant now, so the request has
              // to name one. A caller that states it keeps the mismatch guard
              // meaningful; one that does not gets the Tenant the backup was
              // taken from, which is what the replaced route did.
              // The mode is passed as sent: the restore refuses one it does not
              // have, so a transport cannot read it differently.
              return {
                body: yield* integration(() => service.restoreTenantBackup(
                  readTenantId(input.tenantId ?? backup.tenantId, principal),
                  backup as never,
                  input.into === undefined ? undefined : { into: input.into as never })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
      ],
    },
  };
}

export function defineDatabaseDocumentsService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "documents",
    basePath: "documents",
    service: database,
    api: {
      v1: [
        {
          id: "database.collections.list",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections",
          spec: {
            operationId: "listCollections",
            summary: "List collections",
            tags: ["database"],
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "List of collections" },
              400: { description: "Bad request" },
            },
          },
          handler: ({ service, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return {
                body: {
                  collections: yield* integration(() => service
                    .forTenant(tenantId)
                    .documents.listCollections()),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.collections.modalities",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections/:collection/modalities",
          spec: {
            operationId: "inspectCollectionModalities",
            summary: "Inspect which data modalities have a declared interpretation",
            tags: ["database"],
            pathParams: { collection: { type: "string", required: true } },
            queryParams: { tenantId: { type: "string", required: true } },
            responses: { 200: { description: "Modality readiness" }, 404: { description: "Collection not found" } },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              return {
                body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal))
                  .documents.modalities(params.collection)),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.collections.create",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/collections",
          spec: {
            operationId: "createCollection",
            summary: "Create a collection",
            tags: ["database"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["name", "tenantId"],
                properties: {
                  name: { type: "string" },
                  tenantId: { type: "string" },
                  surface: { type: "string" },
                  metadata: { type: "object", additionalProperties: true },
                  indexes: { type: "array", description: "Composite indexes, each { name, fields, unique? }" },
                  checks: { type: "array", description: "Check constraints, each { name, where }" },
                  references: { type: "array", description: "References, each { name, path, collection, onDelete? }" },
                  analyzer: { type: "object", description: "How text becomes terms: { fields, version, ... }" },
                  spatial: { type: "object", description: "How geometry becomes cells: { fields, resolution, version }" },
                  embedding: { type: "object", description: "Which field holds a vector: { field, dimension, metric, version }" },
                  edges: { type: "array", description: "Typed links, each { name, path, collection }" },
                  measures: { type: "array", description: "Numeric fields to aggregate, each { name, path }" },
                  columns: {
                    type: "array",
                    items: { type: "string" },
                    description: "The fields indexed for equality, ranges and order; omit to index every field",
                  },
                },
              },
            },
            responses: {
              201: { description: "Collection created" },
              400: { description: "Bad request" },
              409: { description: "Conflict" },
            },
          },
          handler: ({ service, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const name = readString(input.name);
            if (!name) {
              return {
                status: 400,
                body: {
                  error: "A collection name is required.",
                },
              };
            }

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                status: 201,
                body: yield* integration(() => service.forTenant(tenantId).documents.createCollection({
                  name,
                  surface: readCollectionSurface(input.surface),
                  metadata:
                    input.metadata &&
                    typeof input.metadata === "object" &&
                    !Array.isArray(input.metadata)
                      ? (input.metadata as Record<string, unknown>)
                      : undefined,
                  indexes: Array.isArray(input.indexes)
                    ? (input.indexes as ReadonlyArray<IndexDefinition>)
                    : undefined,
                  checks: Array.isArray(input.checks)
                    ? (input.checks as ReadonlyArray<CheckConstraint>)
                    : undefined,
                  references: Array.isArray(input.references)
                    ? (input.references as ReadonlyArray<ReferenceConstraint>)
                    : undefined,
                  analyzer: input.analyzer && typeof input.analyzer === "object"
                    ? (input.analyzer as Analyzer)
                    : undefined,
                  spatial: input.spatial && typeof input.spatial === "object"
                    ? (input.spatial as SpatialIndex)
                    : undefined,
                  embedding: input.embedding && typeof input.embedding === "object"
                    ? (input.embedding as EmbeddingIndex)
                    : undefined,
                  edges: Array.isArray(input.edges)
                    ? (input.edges as ReadonlyArray<EdgeDefinition>)
                    : undefined,
                  measures: Array.isArray(input.measures)
                    ? (input.measures as ReadonlyArray<MeasureDefinition>)
                    : undefined,
                  // Passed as given: the database refuses anything that is not
                  // a list of field paths, with the reason.
                  columns: input.columns === undefined ? undefined : (input.columns as ReadonlyArray<string>),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 409))));
})),
        },
        {
          id: "database.collections.drop",
          method: "DELETE",
          access: { permissions: ["database.define"] },
          path: "/collections/:collection",
          spec: {
            operationId: "dropCollection",
            summary: "Remove a collection and every document in it",
            description:
              "Refused while another collection references this one. Creating a collection without this made a database that only accumulates.",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "The collection to remove." },
            },
            responses: {
              200: { description: "Whether a collection was removed" },
              404: { description: "No such collection" },
              409: { description: "Another collection still references it" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  dropped: yield* integration(() => service.forTenant(tenantId).documents.dropCollection({
                    name: params.collection,
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.write",
          method: "POST",
          access: { permissions: ["database.write"] },
          path: "/write",
          spec: {
            operationId: "writeDocuments",
            summary: "Apply several document changes as one",
            tags: ["documents"],
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "operations"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  operations: {
                    type: "array",
                    description: "Changes, each { _tag: Insert | Upsert | Update | Delete, collection, ... }",
                  },
                  emit: {
                    type: "array",
                    description: "Outbox messages committed with the changes, each { topic, payload, id? }",
                  },
                },
              },
            },
            responses: {
              200: { description: "What each change did, in the order asked" },
              400: { description: "A change nothing allows, which refuses the whole batch" },
              404: { description: "Not found" },
              409: { description: "A conflict, which refuses the whole batch" },
            },
          },
          handler: ({ service, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              if (!Array.isArray(input.operations)) {
                throw new TypeError("operations must be a list of changes.");
              }
              if (input.emit !== undefined && !Array.isArray(input.emit)) {
                throw new TypeError("emit must be a list of messages.");
              }
              return {
                body: {
                  written: yield* integration(() => service.forTenant(tenantId).documents.write({
                    ...readIdempotencyKey(input),
                    operations: input.operations as ReadonlyArray<DocumentWrite>,
                    ...(input.emit === undefined ? {} : { emit: input.emit as ReadonlyArray<OutboxEmit> }),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.documents.insert",
          method: "POST",
          access: { permissions: ["database.write"] },
          path: "/:collection",
          spec: {
            operationId: "insertDocument",
            summary: "Insert a document into a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "data"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  id: { type: "string", description: "Optional document ID" },
                  data: { type: "object", additionalProperties: true, description: "Document data" },
                },
              },
            },
            responses: {
              201: { description: "Document created successfully" },
              400: { description: "Validation error" },
              409: { description: "Conflict or revision mismatch" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                status: 201,
                body: yield* integration(() => service.forTenant(tenantId).documents.insert({
                  collection: params.collection,
                  ...readIdempotencyKey(input),
                  id: readString(input.id),
                  data: readJsonObject(input.data),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.documents.get",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/:collection/:id",
          spec: {
            operationId: "getDocument",
            summary: "Get document by ID",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
              id: { type: "string", required: true, description: "Document ID" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "Document retrieved successfully" },
              400: { description: "Validation error" },
              404: { description: "Document not found" },
            },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
            const found = yield* Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return { document: yield* integration(() => service.forTenant(tenantId).documents.findById({
                collection: params.collection,
                id: params.id,
              })) };
            }).pipe(Effect.catchCause((cause) => Effect.succeed({ failure: databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400) })));
            if ("failure" in found) return found.failure;

            if (!found.document) {
              return {
                status: 404,
                body: {
                  error: "Document not found.",
                },
              };
            }

            return { body: found.document };
          })),
        },
        {
          id: "database.documents.getMany",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/by-ids",
          spec: {
            operationId: "getDocumentsByIds",
            summary: "Get multiple documents by ID",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["ids"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  ids: { type: "array", description: "Document IDs to retrieve" },
                  select: { type: "array", description: "Optional top-level data field paths to project" },
                },
              },
            },
            responses: {
              200: { description: "Documents retrieved successfully" },
              400: { description: "Validation error" },
            },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const ids = readStrings(input.ids, "ids");
            if (ids.length > 1000) {
              throw new TypeError("ids must contain at most 1000 document IDs.");
            }
            const select = input.select === undefined ? undefined : readStrings(input.select, "select");
            return {
              body: {
                documents: yield* integration(() => tenantOf(service, input, principal).documents.findByIds({
                  collection: params.collection,
                  ids,
                  ...(select !== undefined ? { select } : {}),
                })),
              },
            };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.searchStatistics",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/search-statistics",
          spec: {
            operationId: "searchStatistics",
            summary: "Read the matching text corpus statistics for global BM25 ranking",
            tags: ["documents"],
            requestBody: { required: true, schema: { type: "object", required: ["search"], properties: {
              tenantId: { type: "string" }, search: { type: "string" }, where: { type: "array" },
              related: { type: "array" }, fuzzy: {}, prefix: { type: "boolean" },
              geometry: { type: "object" }, linked: { type: "object" },
            } } },
            responses: { 200: { description: "Corpus size, analyzed length and document frequencies" }, 400: { description: "Invalid query" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            if (typeof input.search !== "string") throw new TypeError("search must be a string.");
            return { body: yield* integration(() => tenantOf(service, input, principal).documents.searchStatistics({
              collection: params.collection, ...readQueryClauses(input), search: input.search as string,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.scatter",
          method: "POST",
          access: { permissions: ["database.inspect"] },
          path: "/:collection/scatter",
          spec: {
            operationId: "scatterDocuments",
            summary: "Query across Tenants with global text ranking and per-leg costs",
            tags: ["documents"],
            requestBody: { required: true, schema: { type: "object", properties: {
              tenants: { type: "array" }, search: { type: "string" }, where: { type: "array" },
              related: { type: "array" }, orderBy: { type: "array" }, fuzzy: {}, prefix: { type: "boolean" },
              limit: { type: "number" }, perTenantLimit: { type: "number" },
            } } },
            responses: { 200: { description: "Rows with Tenant/shard identity, costs and truncation" }, 400: { description: "Invalid scatter" } },
          },
          handler: ({ service, params, body }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            const tenants = input.tenants === undefined ? undefined : readStrings(input.tenants, "tenants");
            if (tenants !== undefined && (tenants.length > 1024 || tenants.some((tenant) => tenant.length === 0))) {
              throw new TypeError("tenants must contain at most 1024 non-empty Tenant IDs.");
            }
            if (input.search !== undefined && typeof input.search !== "string") throw new TypeError("search must be a string.");
            const limit = input.limit ?? 100, perTenantLimit = input.perTenantLimit ?? limit;
            for (const [name, value] of [["limit", limit], ["perTenantLimit", perTenantLimit]] as const) {
              if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1000) {
                throw new TypeError(`${name} must be an integer from 1 to 1000.`);
              }
            }
            const visible = tenants?.map(requireVisibleDatabaseTenant)
              ?? (yield* integration(() => service.partitions())).filter(databaseTenantIsVisible);
            return { body: yield* integration(() => service.scatter({
              collection: params.collection,
              tenants: visible,
              where: readFilters(input.where), orderBy: readSort(input.orderBy),
              ...(Array.isArray(input.related) ? { related: input.related as ReadonlyArray<RelatedFilter> } : {}),
              ...(typeof input.search === "string" ? { search: input.search } : {}),
              ...(typeof input.fuzzy === "boolean" || typeof input.fuzzy === "number" ? { fuzzy: input.fuzzy } : {}),
              ...(typeof input.prefix === "boolean" ? { prefix: input.prefix } : {}),
              limit: limit as number, perTenantLimit: perTenantLimit as number,
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.query",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/query",
          spec: {
            operationId: "queryDocuments",
            summary: "Query documents",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  where: { type: "array", description: "Filters" },
                  related: { type: "array", description: "Joins, each { reference, where?, id? }" },
                  search: { type: "string", description: "Words, prefixes (comput*), fuzzy terms (macbok~), or quoted \"phrases\" to find in analyzed fields, ranked by BM25 relevance" },
                  fuzzy: { description: "When true or edit distance (1 or 2), terms match fuzzily within edit distance" },
                  prefix: { type: "boolean", description: "When true, terms match as prefixes (search-as-you-type)" },
                  highlight: { description: "When true or HighlightOptions, highlights matching terms in analyzed fields" },
                  geometry: { type: "object", description: "A spatial filter: { field, near+radius | within | intersects }" },
                  linked: { type: "object", description: "Only what a document links to or what links to it: { collection, id, edge, direction? }" },
                  similar: { type: "object", description: "Closest first by embedding: { field, vector, k }" },
                  hybrid: { type: "object", description: "Text/vector reciprocal-rank fusion: { text?, vector?, k?, depth? }" },
                  statistics: { type: "object", description: "Global BM25 corpus: { documents, length, frequencies }" },
                  orderBy: { type: "array", description: "Sorts" },
                  limit: { type: "number" },
                  offset: { type: "number" },
                },
              },
            },
            responses: {
              200: { description: "Query results" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  documents: yield* integration(() => service.forTenant(tenantId).documents.findMany({
                    collection: params.collection,
                    ...readQueryClauses(input),
                    ...(input.similar && typeof input.similar === "object"
                      ? { similar: input.similar as SimilarFilter }
                      : {}),
                    orderBy: readSort(input.orderBy),
                    limit: readNumber(input.limit, 100),
                    offset: readNumber(input.offset, 0),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.page",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/page",
          spec: {
            operationId: "pageDocuments",
            summary: "Page through documents in order",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  where: { type: "array", description: "Filters" },
                  related: { type: "array", description: "Joins, each { reference, where?, id? }" },
                  search: { type: "string", description: "Words, prefixes (comput*), fuzzy terms (macbok~), or quoted \"phrases\" to find in the analyzed fields" },
                  fuzzy: { description: "When true or edit distance (1 or 2), terms match fuzzily within edit distance" },
                  prefix: { type: "boolean", description: "When true, terms match as prefixes (search-as-you-type)" },
                  highlight: { description: "When true or HighlightOptions, highlights matching terms in analyzed fields" },
                  geometry: { type: "object", description: "A spatial filter: { field, near+radius | within | intersects }" },
                  linked: { type: "object", description: "Only what a document links to or what links to it: { collection, id, edge, direction? }" },
                  orderBy: { type: "array", description: "One field, or several that a composite index serves" },
                  limit: { type: "number", description: "Documents per page: 1 to 1000, 50 when omitted" },
                  after: { type: "string", description: "The next cursor from the previous page" },
                },
              },
            },
            responses: {
              200: { description: "One page, and a next cursor only when more documents follow" },
              400: { description: "A cursor from another read, an order no index serves, or a bad limit" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              const limit = readNumber(input.limit, 50);
              if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
                throw new TypeError("limit must be an integer from 1 to 1000.");
              }
              if (input.after !== undefined && typeof input.after !== "string") {
                throw new TypeError("after must be the next cursor from a previous page.");
              }
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.findPage({
                  collection: params.collection,
                  ...readQueryClauses(input),
                  orderBy: readSort(input.orderBy),
                  limit,
                  ...(input.after === undefined ? {} : { after: input.after as DocumentCursor }),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.traverse",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/traverse",
          spec: {
            operationId: "traverseDocuments",
            summary: "Bounded breadth-first traversal along declared graph edges",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name of starting document" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "id", "edge"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  id: { type: "string", description: "Starting document ID" },
                  edge: { type: "string", description: "Edge name to traverse" },
                  edgeCollection: { type: "string", description: "Collection that declares the edge (optional)" },
                  direction: { type: "string", enum: ["outbound", "inbound", "both"], description: "Traversal direction" },
                  maxDepth: { type: "number", description: "Maximum traversal depth (default: 1, max: 20)" },
                  maxVisits: { type: "number", description: "Maximum documents to visit (default: 100, max: 1000)" },
                  where: { type: "array", description: "Filters applied to traversed documents" },
                },
              },
            },
            responses: {
              200: { description: "Traversed documents and traversal steps" },
              404: { description: "Not found or unknown edge" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.traverse({
                  collection: params.collection,
                  id: String(input.id ?? ""),
                  edge: String(input.edge ?? ""),
                  ...(typeof input.edgeCollection === "string" ? { edgeCollection: input.edgeCollection } : {}),
                  ...(input.direction === "outbound" || input.direction === "inbound" || input.direction === "both"
                    ? { direction: input.direction }
                    : {}),
                  ...(typeof input.maxDepth === "number" ? { maxDepth: input.maxDepth } : {}),
                  ...(typeof input.maxVisits === "number" ? { maxVisits: input.maxVisits } : {}),
                  ...(Array.isArray(input.where) ? { where: readFilters(input.where) } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.covariance", method: "POST", access: { permissions: ["database.read"] }, path: "/:collection/covariance",
          spec: {
            operationId: "covarianceMeasures", summary: "Covariance over declared measures", tags: ["documents"],
            requestBody: { required: true, schema: { type: "object", required: ["measure"], properties: { measure: { type: "string" } } } },
            responses: { 200: { description: "Measure result" }, 400: { description: "Invalid measure or aggregate options" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              return { body: yield* integration(() => tenantOf(service, input, principal).documents.covariance({
                collection: params.collection, measure: readMeasureName(input.measure), ...readQueryClauses(input), with: readMeasureName(input.with), ...(input.sample === undefined ? {} : { sample: input.sample as boolean }),
              })) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
          })),
        },
        {
          id: "database.documents.histogram", method: "POST", access: { permissions: ["database.read"] }, path: "/:collection/histogram",
          spec: {
            operationId: "histogramMeasures", summary: "Histogram over declared measures", tags: ["documents"],
            requestBody: { required: true, schema: { type: "object", required: ["measure"], properties: { measure: { type: "string" } } } },
            responses: { 200: { description: "Measure result" }, 400: { description: "Invalid measure or aggregate options" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              return { body: yield* integration(() => tenantOf(service, input, principal).documents.histogram({
                collection: params.collection, measure: readMeasureName(input.measure), ...readQueryClauses(input), ...(input.bins === undefined ? {} : { bins: input.bins as number }), ...(input.boundaries === undefined ? {} : { boundaries: input.boundaries as ReadonlyArray<number> }), ...(input.min === undefined ? {} : { min: input.min as number }), ...(input.max === undefined ? {} : { max: input.max as number }),
              })) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
          })),
        },
        {
          id: "database.documents.imports.plan", method: "POST", access: { permissions: ["database.read"] }, path: "/:collection/imports/plan",
          spec: {
            operationId: "planImport", summary: "Dry-run an import", tags: ["documents"],
            description: "Parses every row, maps CSV text to the declared types, checks ids, the collection's active schema and (for insert) ids already held, and answers the problems and a SHA-256 checksum of the rows. Writes nothing.",
            requestBody: { required: true, schema: { type: "object", required: ["format", "text"], properties: {
              format: { type: "string", enum: ["csv", "ndjson", "json"] }, text: { type: "string", description: "The export, at most 8 MiB" },
              idField: { type: "string" }, types: { type: "object" }, mode: { type: "string", enum: ["insert", "upsert"] },
            } } },
            responses: { 200: { description: "Import plan result" }, 400: { description: "The source, its options or its plan were refused" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return { body: yield* integration(() => tenantOf(service, input, principal).imports.plan(importSourceOf(params.collection, input))) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.imports.run", method: "POST", access: { permissions: ["database.write"] }, path: "/:collection/imports/run",
          spec: {
            operationId: "runImport", summary: "Write an import's rows", tags: ["documents"],
            description: "Writes rows from offset, at most limit (1 to 5000) per call, in idempotent atomic batches named by importId and the source checksum: repeating a run writes nothing twice. Answers next while rows remain. The first call (offset 0) refuses a source whose plan has problems.",
            requestBody: { required: true, schema: { type: "object", required: ["format", "text", "importId"], properties: {
              format: { type: "string", enum: ["csv", "ndjson", "json"] }, text: { type: "string", description: "The export, at most 8 MiB" },
              idField: { type: "string" }, types: { type: "object" }, mode: { type: "string", enum: ["insert", "upsert"] },
              importId: { type: "string" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 5000 },
            } } },
            responses: { 200: { description: "Import run result" }, 400: { description: "The source, its options or its plan were refused" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return { body: yield* integration(() => tenantOf(service, input, principal).imports.run({
              ...importSourceOf(params.collection, input),
              importId: readString(input.importId) ?? "",
              ...(typeof input.offset === "number" ? { offset: input.offset } : {}),
              ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
            })) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.imports.verify", method: "POST", access: { permissions: ["database.read"] }, path: "/:collection/imports/verify",
          spec: {
            operationId: "verifyImport", summary: "Compare an import with what is stored", tags: ["documents"],
            description: "Reads every row's document back and answers what is missing or different, the source and stored checksums, and ok when they all match.",
            requestBody: { required: true, schema: { type: "object", required: ["format", "text"], properties: {
              format: { type: "string", enum: ["csv", "ndjson", "json"] }, text: { type: "string", description: "The export, at most 8 MiB" },
              idField: { type: "string" }, types: { type: "object" }, mode: { type: "string", enum: ["insert", "upsert"] },
            } } },
            responses: { 200: { description: "Import verify result" }, 400: { description: "The source, its options or its plan were refused" } },
          },
          handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return { body: yield* integration(() => tenantOf(service, input, principal).imports.verify(importSourceOf(params.collection, input))) };
          }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.summarize",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/summarize",
          spec: {
            operationId: "summarizeDocuments",
            summary: "Aggregate a declared measure",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "measure", "op"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  measure: { type: "string", description: "A measure the collection declares" },
                  op: { type: "string", description: "count, sum, avg, min, max, variance, stddev or countDistinct" },
                  where: { type: "array", description: "Filters" },
                  related: { type: "array", description: "Joins, each { reference, where?, id? }" },
                  search: { type: "string", description: "Words or quoted \"phrases\" to find in the analyzed fields" },
                  geometry: { type: "object", description: "A spatial filter" },
                  linked: { type: "object", description: "Only what a document links to or what links to it: { collection, id, edge, direction? }" },
                },
              },
            },
            responses: {
              200: { description: "The value, and the documents it was computed over" },
              400: { description: "An operation or measure the collection cannot answer" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.summarize({
                  collection: params.collection,
                  measure: readMeasureName(input.measure),
                  op: readMeasureOperation(input.op),
                  ...readQueryClauses(input),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.summarizeBy",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/summarize-by",
          spec: {
            operationId: "summarizeDocumentsBy",
            summary: "Aggregate a declared measure, grouped",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "measure", "op", "groupBy"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  measure: { type: "string", description: "A measure the collection declares" },
                  op: { type: "string", description: "count, sum, avg, min, max, variance, stddev or countDistinct" },
                  groupBy: { type: "string", description: "The field whose values separate the groups" },
                  groups: { type: "number", description: "Groups to return: 100 when omitted, at most 1000" },
                  where: { type: "array", description: "Filters" },
                  related: { type: "array", description: "Joins, each { reference, where?, id? }" },
                  search: { type: "string", description: "Words or quoted \"phrases\" to find in the analyzed fields" },
                  geometry: { type: "object", description: "A spatial filter" },
                  linked: { type: "object", description: "Only what a document links to or what links to it: { collection, id, edge, direction? }" },
                },
              },
            },
            responses: {
              200: { description: "One answer per value at the grouped field" },
              400: { description: "An operation or measure the collection cannot answer" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              const groupBy = readString(input.groupBy);
              if (!groupBy) throw new TypeError("A field to group by is required.");
              return {
                body: {
                  groups: yield* integration(() => service.forTenant(tenantId).documents.summarizeBy({
                    collection: params.collection,
                    measure: readMeasureName(input.measure),
                    op: readMeasureOperation(input.op),
                    groupBy,
                    ...(input.groups === undefined
                      ? {}
                      : { groups: readRequiredNumber(input.groups, "groups") }),
                    ...readQueryClauses(input),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.collections.count",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections/:collection/count",
          spec: {
            operationId: "countCollection",
            summary: "How many documents a collection holds",
            description: "Counted from the collection's identifiers in the index, without reading documents; linear in the collection.",
            tags: ["database"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "The document count" },
              400: { description: "Bad request" },
              404: { description: "No such collection" },
            },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return { body: { count: yield* integration(() => service.forTenant(tenantId).documents.count(params.collection)) } };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))))),
        },
        {
          id: "database.collections.exists",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections/:collection/exists",
          spec: {
            operationId: "collectionExists",
            summary: "Whether a collection exists",
            tags: ["database"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "Whether the collection exists" },
              400: { description: "Bad request" },
            },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return {
                body: {
                  exists: yield* integration(() => service.forTenant(tenantId).documents.collectionExists(params.collection)),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.related",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/related",
          spec: {
            operationId: "withRelated",
            summary: "Resolve the documents these documents reference",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "documents"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  documents: { type: "array", description: "Documents whose references to resolve" },
                  references: { type: "array", description: "Which references; every declared one when omitted" },
                },
              },
            },
            responses: {
              200: { description: "Each document, and what its references name" },
              404: { description: "A reference the collection does not declare" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  documents: yield* integration(() => service.forTenant(tenantId).documents.withRelated({
                    collection: params.collection,
                    documents: Array.isArray(input.documents)
                      ? (input.documents as ReadonlyArray<Document>)
                      : [],
                    ...(Array.isArray(input.references)
                      ? { references: input.references as ReadonlyArray<string> }
                      : {}),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.analyzer",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/analyzer",
          spec: {
            operationId: "analyzeCollection",
            summary: "Declare how a collection's text becomes terms, and rewrite under it",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "analyzer"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  analyzer: { type: "object", description: "{ fields, version, fold?, stopWords?, minLength?, language? }" },
                },
              },
            },
            responses: {
              200: { description: "The analyzer, and how many documents were rewritten" },
              400: { description: "An analyzer that cannot be used" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              if (!input.analyzer || typeof input.analyzer !== "object") {
                throw new TypeError("An analyzer is required.");
              }
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.analyze({
                  collection: params.collection,
                  analyzer: input.analyzer as Analyzer,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.documents.columns",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/columns",
          spec: {
            operationId: "setCollectionColumns",
            summary: "Choose which fields a collection indexes, and rewrite under the choice",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "columns"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  columns: {
                    type: ["array", "null"],
                    items: { type: "string" },
                    description: "The fields indexed for equality, ranges and order; null indexes every field",
                  },
                },
              },
            },
            responses: {
              200: { description: "The columns, and how many documents were rewritten" },
              400: { description: "Columns that cannot be used" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              if (!("columns" in input)) throw new TypeError("columns is required: a list of field paths, or null.");
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.setColumns({
                  collection: params.collection,
                  columns: input.columns as ReadonlyArray<string> | null,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.documents.geometry",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/geometry",
          spec: {
            operationId: "locateCollection",
            summary: "Declare how a collection's geometry becomes cells, and rewrite under it",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "spatial"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  spatial: { type: "object", description: "{ fields, resolution, version }" },
                },
              },
            },
            responses: {
              200: { description: "The spatial index, and how many documents were rewritten" },
              400: { description: "An index that cannot be used" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              if (!input.spatial || typeof input.spatial !== "object") {
                throw new TypeError("A spatial index is required.");
              }
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.locate({
                  collection: params.collection,
                  spatial: input.spatial as SpatialIndex,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.documents.embedding",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/embedding",
          spec: {
            operationId: "embedCollection",
            summary: "Declare which field holds an embedding, and hold the collection to it",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "embedding"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  embedding: { type: "object", description: "{ field, dimension, metric, version, normalize?, model? }" },
                },
              },
            },
            responses: {
              200: { description: "The embedding, and how many documents were read against it" },
              400: { description: "A declaration its own documents fail, or one that cannot be used" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              if (!input.embedding || typeof input.embedding !== "object") {
                throw new TypeError("An embedding is required.");
              }
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.embed({
                  collection: params.collection,
                  embedding: input.embedding as EmbeddingIndex,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.indexes.create",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/indexes",
          spec: {
            operationId: "createIndex",
            summary: "Add a composite index to a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "name", "fields"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  name: { type: "string", description: "Index name" },
                  fields: { type: "array", description: "Fields in order, each { path, direction?, nulls? }" },
                },
              },
            },
            responses: {
              201: { description: "The index, ready to answer reads" },
              400: { description: "An index definition that cannot be built" },
              404: { description: "Not found" },
              409: { description: "The name is taken by an index over other fields" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                status: 201,
                body: yield* integration(() => service.forTenant(tenantId).documents.createIndex({
                  collection: params.collection,
                  name: typeof input.name === "string" ? input.name : "",
                  fields: Array.isArray(input.fields) ? (input.fields as ReadonlyArray<IndexField>) : [],
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.indexes.drop",
          method: "DELETE",
          access: { permissions: ["database.define"] },
          path: "/:collection/indexes/:name",
          spec: {
            operationId: "dropIndex",
            summary: "Remove a composite index from a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
              name: { type: "string", required: true, description: "Index name" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "Whether an index by that name was removed" },
              400: { description: "Bad request" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return {
                body: {
                  dropped: yield* integration(() => service.forTenant(tenantId).documents.dropIndex({
                    collection: params.collection,
                    name: params.name,
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.checks.add",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/checks",
          spec: {
            operationId: "addCheck",
            summary: "Add a check constraint to a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "name", "where"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  name: { type: "string", description: "Check name" },
                  where: { type: "array", description: "Filters every document must satisfy" },
                },
              },
            },
            responses: {
              201: { description: "The check, which every document satisfies" },
              400: { description: "A definition that cannot be enforced, or a document that fails it" },
              404: { description: "Not found" },
              409: { description: "The name is taken" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                status: 201,
                body: yield* integration(() => service.forTenant(tenantId).documents.addCheck({
                  collection: params.collection,
                  name: typeof input.name === "string" ? input.name : "",
                  where: readFilters(input.where),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.checks.drop",
          method: "DELETE",
          access: { permissions: ["database.define"] },
          path: "/:collection/checks/:name",
          spec: {
            operationId: "dropCheck",
            summary: "Remove a check constraint from a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
              name: { type: "string", required: true, description: "Check name" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "Whether a check by that name was removed" },
              400: { description: "Bad request" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return {
                body: {
                  dropped: yield* integration(() => service.forTenant(tenantId).documents.dropCheck({
                    collection: params.collection,
                    name: params.name,
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.references.add",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/references",
          spec: {
            operationId: "addReference",
            summary: "Add a reference from a collection to another",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "The collection holding the field" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "name", "path", "collection"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  name: { type: "string", description: "Reference name" },
                  path: { type: "string", description: "The field holding the id" },
                  collection: { type: "string", description: "The collection the id names a document of" },
                  onDelete: { type: "string", description: "restrict, cascade or set-null" },
                },
              },
            },
            responses: {
              201: { description: "The reference, which every document satisfies" },
              400: { description: "A definition that cannot be enforced" },
              404: { description: "Not found" },
              409: { description: "The name is taken, or a document names nothing" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                status: 201,
                body: yield* integration(() => service.forTenant(tenantId).documents.addReference({
                  from: params.collection,
                  name: typeof input.name === "string" ? input.name : "",
                  path: typeof input.path === "string" ? input.path : "",
                  collection: typeof input.collection === "string" ? input.collection : "",
                  ...(typeof input.onDelete === "string"
                    ? { onDelete: input.onDelete as ReferenceConstraint["onDelete"] }
                    : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.references.drop",
          method: "DELETE",
          access: { permissions: ["database.define"] },
          path: "/:collection/references/:name",
          spec: {
            operationId: "dropReference",
            summary: "Remove a reference from a collection",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "The collection holding the field" },
              name: { type: "string", required: true, description: "Reference name" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "Whether a reference by that name was removed" },
              400: { description: "Bad request" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              return {
                body: {
                  dropped: yield* integration(() => service.forTenant(tenantId).documents.dropReference({
                    collection: params.collection,
                    name: params.name,
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.documents.update",
          method: "PATCH",
          access: { permissions: ["database.write"] },
          path: "/:collection/:id",
          spec: {
            operationId: "updateDocument",
            summary: "Update document",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
              id: { type: "string", required: true, description: "Document ID" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "data"],
                properties: {
                  tenantId: { type: "string", description: "Tenant ID" },
                  data: { type: "object", additionalProperties: true, description: "Document data" },
                  mode: { type: "string", description: "Update mode (merge or replace)" },
                  expectedVersion: { type: "number", description: "The version the document must be at" },
                  precondition: { type: "array", description: "Filters the document must match as it stands" },
                },
              },
            },
            responses: {
              200: { description: "Document updated" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service.forTenant(tenantId).documents.update({
                  collection: params.collection,
                  ...readIdempotencyKey(input),
                  id: params.id,
                  data: readJsonObject(input.data),
                  mode: input.mode === "replace" ? "replace" : "merge",
                  ...(typeof input.expectedVersion === "number" ? { expectedVersion: input.expectedVersion } : {}),
                  ...(Array.isArray(input.precondition) ? { precondition: readFilters(input.precondition) } : {}),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.documents.delete",
          method: "DELETE",
          access: { permissions: ["database.write"] },
          path: "/:collection/:id",
          spec: {
            operationId: "deleteDocument",
            summary: "Delete document",
            tags: ["documents"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
              id: { type: "string", required: true, description: "Document ID" },
            },
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
              expectedVersion: { type: "number", description: "The version the document must be at" },
              precondition: {
                type: "string",
                description: "Filters the document must match, as a JSON array",
              },
            },
            responses: {
              200: { description: "Document deleted" },
              400: { description: "Bad request" },
              409: { description: "The document is not as the caller expected" },
            },
          },
          handler: ({ service, params, query, principal })  => present(Effect.gen(function* () {
              const tenantId = readTenantId(query.get("tenantId"), principal);
              const expectedVersion = readQueryNumber(query.get("expectedVersion"));
              const precondition = readFilterQuery(query.get("precondition"));
              return {
                body: {
                  deleted: yield* integration(() => service.forTenant(tenantId).documents.delete({
                    collection: params.collection,
                    id: params.id,
                    ...(expectedVersion === undefined ? {} : { expectedVersion }),
                    ...(precondition === undefined ? {} : { precondition }),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
      ],
    },
  };
}

export function defineDatabaseSchemasService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "schemas",
    basePath: "schemas",
    service: database,
    api: {
      v1: [
        {
          id: "database.schemas.export",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/collections/export",
          spec: {
            operationId: "exportLogicalSchemas", summary: "Export portable logical schema versions", tags: ["schemas"],
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Logical schema result" }, 400: { description: "Invalid or conflicting schema" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const tenant = tenantOf(service, input, principal);
              return { body: yield* integration(() => tenant.schemas.export({ collections: input.collections as ReadonlyArray<string> | undefined })) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
          })),
        },
        {
          id: "database.schemas.import",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/collections/import",
          spec: {
            operationId: "importLogicalSchemas", summary: "Preflight or import logical schema versions", tags: ["schemas"],
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Logical schema result" }, 400: { description: "Invalid or conflicting schema" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const tenant = tenantOf(service, input, principal);
              return { body: yield* integration(() => tenant.schemas.import(input as unknown as Parameters<typeof tenant.schemas.import>[0])) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
          })),
        },
        {
          id: "database.schemas.types",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/collections/types",
          spec: {
            operationId: "typesLogicalSchemas", summary: "Generate standalone TypeScript from logical schemas", tags: ["schemas"],
            requestBody: { required: true, schema: { type: "object" } },
            responses: { 200: { description: "Logical schema result" }, 400: { description: "Invalid or conflicting schema" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            return yield* Effect.gen(function* () {
              const input = readBodyObject(body);
              const tenant = tenantOf(service, input, principal);
              return { body: yield* integration(() => tenant.schemas.types({ collections: input.collections as ReadonlyArray<string> | undefined })) };
            }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
          })),
        },
        {
          id: "database.schemas.list",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections",
          spec: {
            operationId: "listSchemas",
            summary: "List schema collections",
            tags: ["schemas"],
            responses: {
              200: { description: "List of schemas" },
            },
          },
          handler: ({ service, query, principal }) => present(Effect.gen(function* () {
    return {
            body: {
              collections: (yield* integrationValue(service
                .forTenant(readTenantId(query.get("tenantId"), principal))
                .schemas.listCollections())),
            },
          };
  })),
        },
        {
          id: "database.schemas.activations.list",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/collections/activations",
          spec: {
            operationId: "listSchemaActivations",
            summary: "List schema activations recorded and not yet published",
            tags: ["schemas"],
            responses: { 200: { description: "Pending activations" } },
          },
          handler: ({ service, query, principal }) => present(Effect.gen(function* () {
            return {
              body: {
                activations: yield* integrationValue(service
                  .forTenant(readTenantId(query.get("tenantId"), principal))
                  .schemas.pendingActivations()),
              },
            };
          })),
        },
        {
          id: "database.schemas.activations.resume",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/collections/activations/resume",
          spec: {
            operationId: "resumeSchemaActivations",
            summary: "Run every pending schema activation again",
            tags: ["schemas"],
            responses: { 200: { description: "How many were published" } },
          },
          handler: ({ service, body, principal }) => present(Effect.gen(function* () {
            const input = readBodyObject(body);
            return {
              body: { published: yield* integration(() => tenantOf(service, input, principal).schemas.resumeActivations()) },
            };
          })),
        },
        {
          id: "database.schemas.versions.list",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/:collection",
          spec: {
            operationId: "listSchemaVersions",
            summary: "List schema versions for a collection",
            tags: ["schemas"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            responses: {
              200: { description: "List of schema versions" },
            },
          },
          handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
    return {
            body: {
              collection: params.collection,
              schemas: (yield* integrationValue(service
                .forTenant(readTenantId(query.get("tenantId"), principal))
                .schemas.listVersions(params.collection))),
            },
          };
  })),
        },
        {
          id: "database.schemas.save",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection",
          spec: {
            operationId: "saveSchema",
            summary: "Save a schema",
            tags: ["schemas"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["version", "fields"],
                properties: {
                  version: { type: "number" },
                  activate: { type: "boolean" },
                  fields: { type: "array" },
                },
              },
            },
            responses: {
              201: { description: "Schema saved" },
              400: { description: "Bad request" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              const fields = input.fields;
              if (!Array.isArray(fields)) {
                return {
                  status: 400,
                  body: { error: "fields must be an array of field definitions." },
                };
              }
              return {
                status: 201,
                body: yield* integration(() => tenantOf(service, input, principal).schemas.save({
                  collection: params.collection,
                  version: readRequiredNumber(input.version, "Schema version"),
                  activate: input.activate === true,
                  ...(typeof input.description === "string" ? { description: input.description } : {}),
                  ...(input.interfaces && typeof input.interfaces === "object" && !Array.isArray(input.interfaces)
                    ? { interfaces: input.interfaces as never }
                    : {}),
                  fields: fields as never,
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
        {
          id: "database.schemas.activate",
          method: "POST",
          access: { permissions: ["database.define"] },
          path: "/:collection/activate",
          spec: {
            operationId: "activateSchema",
            summary: "Activate a schema version",
            tags: ["schemas"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["version"],
                properties: {
                  version: { type: "number" },
                },
              },
            },
            responses: {
              200: { description: "Schema activated, with what its activation declared" },
              400: { description: "The declarations it implies do not hold for stored documents" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              return {
                body: yield* integration(() => tenantOf(service, input, principal).schemas.activate(
                  params.collection,
                  readRequiredNumber(input.version, "Schema version"),
                )),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.schemas.validate",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:collection/validate",
          spec: {
            operationId: "validateData",
            summary: "Validate data against schema",
            tags: ["schemas"],
            pathParams: {
              collection: { type: "string", required: true, description: "Collection name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["data"],
                properties: {
                  data: { type: "object", additionalProperties: true },
                },
              },
            },
            responses: {
              200: { description: "Validation successful" },
              400: { description: "Validation failed" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);
 return yield* Effect.gen(function* () {
              return {
                body: yield* integration(() => tenantOf(service, input, principal).schemas.validate(
                  params.collection,
                  readJsonObject(input.data),
                )),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
})),
        },
      ],
    },
  };
}

/** Stored aggregate definitions and cached measure results in one Tenant partition. */
export function defineDatabaseAggregatesService(database: DatabaseRuntimeApi): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return { name: "aggregates", basePath: "aggregates", service: database, api: { v1: [
    {
      id: "database.aggregates.list", method: "GET", path: "/", access: { permissions: ["database.read"] },
      spec: { operationId: "listAggregate", summary: "List materialized aggregates", tags: ["aggregates"], responses: { 200: { description: "Aggregate result" }, 400: { description: "Invalid definition or measure query" }, 404: { description: "No such aggregate" }, 409: { description: "Source changed; retry refresh" } } },
      handler: ({ service, query, principal }) => present(Effect.gen(function* () {
        return yield* Effect.gen(function* () {

          return { body: { aggregates: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).aggregates.list()) } };
        }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
      })),
    },
    {
      id: "database.aggregates.define", method: "POST", path: "/", access: { permissions: ["database.define"] },
      spec: { operationId: "defineAggregate", summary: "Define materialized aggregates", tags: ["aggregates"], responses: { 200: { description: "Aggregate result" }, 400: { description: "Invalid definition or measure query" }, 404: { description: "No such aggregate" }, 409: { description: "Source changed; retry refresh" } } },
      handler: ({ service, body, principal }) => present(Effect.gen(function* () {
        return yield* Effect.gen(function* () {
          const input = readBodyObject(body);
          return { body: yield* integration(() => tenantOf(service, input, principal).aggregates.define(input as unknown as AggregateDefinition)) };
        }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
      })),
    },
    {
      id: "database.aggregates.get", method: "GET", path: "/:name", access: { permissions: ["database.read"] },
      spec: { operationId: "getAggregate", summary: "Get materialized aggregates", tags: ["aggregates"], responses: { 200: { description: "Aggregate result" }, 400: { description: "Invalid definition or measure query" }, 404: { description: "No such aggregate" }, 409: { description: "Source changed; retry refresh" } } },
      handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
        return yield* Effect.gen(function* () {

          return { body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).aggregates.get(params.name)) };
        }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
      })),
    },
    {
      id: "database.aggregates.refresh", method: "POST", path: "/:name/refresh", access: { permissions: ["database.define"] },
      spec: { operationId: "refreshAggregate", summary: "Refresh materialized aggregates", tags: ["aggregates"], responses: { 200: { description: "Aggregate result" }, 400: { description: "Invalid definition or measure query" }, 404: { description: "No such aggregate" }, 409: { description: "Source changed; retry refresh" } } },
      handler: ({ service, params, body, principal }) => present(Effect.gen(function* () {
        return yield* Effect.gen(function* () {
          const input = readBodyObject(body);
          return { body: yield* integration(() => tenantOf(service, input, principal).aggregates.refresh(params.name)) };
        }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
      })),
    },
    {
      id: "database.aggregates.drop", method: "DELETE", path: "/:name", access: { permissions: ["database.define"] },
      spec: { operationId: "dropAggregate", summary: "Drop materialized aggregates", tags: ["aggregates"], responses: { 200: { description: "Aggregate result" }, 400: { description: "Invalid definition or measure query" }, 404: { description: "No such aggregate" }, 409: { description: "Source changed; retry refresh" } } },
      handler: ({ service, params, query, principal }) => present(Effect.gen(function* () {
        return yield* Effect.gen(function* () {

          return { body: yield* integration(() => service.forTenant(readTenantId(query.get("tenantId"), principal)).aggregates.drop(params.name)) };
        }).pipe(Effect.catchCause(cause => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))));
      })),
    },
  ] } };
}

export function defineDatabaseTimeSeriesService(
  database: DatabaseRuntimeApi,
): ZelavisRuntimeService<DatabaseRuntimeApi> {
  return {
    name: "timeseries",
    basePath: "timeseries",
    service: database,
    api: {
      v1: [
        {
          id: "database.timeseries.list",
          method: "GET",
          access: { permissions: ["database.read"] },
          path: "/series",
          spec: {
            operationId: "listTimeSeries",
            summary: "List time series",
            tags: ["timeseries"],
            queryParams: {
              tenantId: { type: "string", required: true, description: "Tenant ID" },
            },
            responses: {
              200: { description: "List of time series" },
              400: { description: "Bad request" },
            },
          },
          // A series belongs to a Tenant here, where the replaced database kept
          // definitions outside the Tenant boundary. Listing therefore has to
          // say whose series it wants.
          handler: ({ service, query, principal })  => present(Effect.gen(function* () {
              return {
                body: {
                  series: yield* integration(() => service
                    .forTenant(readTenantId(query.get("tenantId"), principal))
                    .timeSeries.list()),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 400))))),
        },
        {
          id: "database.timeseries.range",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/range",
          spec: {
            operationId: "queryTimeSeriesRange",
            summary: "Query time series range",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string" },
                  start: { type: "number" },
                  end: { type: "number" },
                  limit: { type: "number" },
                  order: { type: "string" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Time series points" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  points: yield* integration(() => service
                    .forTenant(tenantId)
                    .timeSeries.range(params.series, {
                    start: readOptionalTimeSeriesBoundary(input.start, "start"),
                    end: readOptionalTimeSeriesBoundary(input.end, "end"),
                    limit: readNumber(input.limit, 100),
                    order: readTimeSeriesOrder(input.order),
                    tags: readOptionalTagFilter(input.tags),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.aggregate",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/aggregate",
          spec: {
            operationId: "aggregateTimeSeries",
            summary: "Aggregate time series",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "op"],
                properties: {
                  tenantId: { type: "string" },
                  op: { type: "string" },
                  start: { type: "number" },
                  end: { type: "number" },
                  p: { type: "number" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Aggregated value" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  value: yield* integration(() => service
                    .forTenant(tenantId)
                    .timeSeries.aggregate(params.series, {
                    op: readTimeSeriesAggregateOperation(input.op),
                    start: readOptionalTimeSeriesBoundary(input.start, "start"),
                    end: readOptionalTimeSeriesBoundary(input.end, "end"),
                    ...(input.p === undefined ? {} : { p: readRequiredNumber(input.p, "p") }),
                    tags: readOptionalTagFilter(input.tags),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.windows",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/windows",
          spec: {
            operationId: "queryTimeSeriesWindows",
            summary: "Query time series windows",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "interval"],
                properties: {
                  tenantId: { type: "string" },
                  interval: { type: "number", description: "Window duration in milliseconds" },
                  step: { type: "number", description: "Step between consecutive window starts in milliseconds" },
                  op: { type: "string", description: "Aggregate operation (default: avg)" },
                  start: { type: "number" },
                  end: { type: "number" },
                  fill: { type: "string", enum: ["none", "zero", "previous", "linear"] },
                  p: { type: "number" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Time series buckets" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  buckets: yield* integration(() => service
                    .forTenant(tenantId)
                    .timeSeries.windows(params.series, {
                    interval: readRequiredNumber(input.interval, "interval"),
                    ...(input.step === undefined ? {} : { step: readRequiredNumber(input.step, "step") }),
                    ...(input.op === undefined ? {} : { op: readTimeSeriesAggregateOperation(input.op) }),
                    start: readOptionalTimeSeriesBoundary(input.start, "start"),
                    end: readOptionalTimeSeriesBoundary(input.end, "end"),
                    fill: readOptionalTimeSeriesFill(input.fill),
                    ...(input.p === undefined ? {} : { p: readRequiredNumber(input.p, "p") }),
                    tags: readOptionalTagFilter(input.tags),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.moving",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/moving",
          spec: {
            operationId: "queryTimeSeriesMoving",
            summary: "Query time series moving aggregate",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "window"],
                properties: {
                  tenantId: { type: "string" },
                  window: {
                    type: "object",
                    description: "Rolling window by count or time duration in ms",
                  },
                  op: { type: "string", description: "Aggregate operation (default: avg)" },
                  start: { type: "number" },
                  end: { type: "number" },
                  p: { type: "number" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Moving window points" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  points: yield* integration(() => service
                    .forTenant(tenantId)
                    .timeSeries.moving(params.series, {
                    window: readMovingWindow(input.window),
                    ...(input.op === undefined ? {} : { op: readTimeSeriesAggregateOperation(input.op) }),
                    start: readOptionalTimeSeriesBoundary(input.start, "start"),
                    end: readOptionalTimeSeriesBoundary(input.end, "end"),
                    ...(input.p === undefined ? {} : { p: readRequiredNumber(input.p, "p") }),
                    tags: readOptionalTagFilter(input.tags),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.histogram",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/histogram",
          spec: {
            operationId: "queryTimeSeriesHistogram",
            summary: "Query time series histogram",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string" },
                  bins: { type: "number", description: "Number of equal-width bins" },
                  boundaries: { type: "array", items: { type: "number" } },
                  step: { type: "number" },
                  min: { type: "number" },
                  max: { type: "number" },
                  start: { type: "number" },
                  end: { type: "number" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Histogram result" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service
                  .forTenant(tenantId)
                  .timeSeries.histogram(params.series, {
                  ...(input.bins === undefined ? {} : { bins: readRequiredNumber(input.bins, "bins") }),
                  boundaries: readOptionalNumberArray(input.boundaries, "boundaries"),
                  ...(input.step === undefined ? {} : { step: readRequiredNumber(input.step, "step") }),
                  min: readOptionalNumber(input.min, "min"),
                  max: readOptionalNumber(input.max, "max"),
                  start: readOptionalTimeSeriesBoundary(input.start, "start"),
                  end: readOptionalTimeSeriesBoundary(input.end, "end"),
                  tags: readOptionalTagFilter(input.tags),
                })),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.interpolate",
          method: "POST",
          access: { permissions: ["database.read"] },
          path: "/:series/interpolate",
          spec: {
            operationId: "queryTimeSeriesInterpolate",
            summary: "Query time series interpolation",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId", "step"],
                properties: {
                  tenantId: { type: "string" },
                  step: { type: "number", description: "Grid step in milliseconds" },
                  method: { type: "string", enum: ["linear", "previous", "next"] },
                  start: { type: "number" },
                  end: { type: "number" },
                  tags: { type: "object", description: "Filter points by tags" },
                },
              },
            },
            responses: {
              200: { description: "Interpolated points" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: {
                  points: yield* integration(() => service
                    .forTenant(tenantId)
                    .timeSeries.interpolate(params.series, {
                    step: readRequiredNumber(input.step, "step"),
                    method: readOptionalInterpolateMethod(input.method),
                    start: readOptionalTimeSeriesBoundary(input.start, "start"),
                    end: readOptionalTimeSeriesBoundary(input.end, "end"),
                    tags: readOptionalTagFilter(input.tags),
                  })),
                },
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
        {
          id: "database.timeseries.ingest",
          method: "POST",
          access: { permissions: ["database.write"] },
          path: "/:series/ingest",
          spec: {
            operationId: "ingestTimeSeries",
            summary: "Ingest time series from event log",
            tags: ["timeseries"],
            pathParams: {
              series: { type: "string", required: true, description: "Series name" },
            },
            requestBody: {
              required: true,
              schema: {
                type: "object",
                required: ["tenantId"],
                properties: {
                  tenantId: { type: "string" },
                },
              },
            },
            responses: {
              200: { description: "Ingest result" },
              404: { description: "Not found" },
            },
          },
          handler: ({ service, params, body, principal })  => present(Effect.gen(function* () {
            const input = readBodyObject(body);

 return yield* Effect.gen(function* () {
              const tenantId = readTenantId(input.tenantId, principal);
              return {
                body: yield* integration(() => service
                  .forTenant(tenantId)
                  .timeSeries.ingest(params.series)),
              };
            }).pipe(Effect.catchCause((cause) => Effect.succeed(databaseErrorResponse(unwrapFailure(Cause.squash(cause)), 404))));
})),
        },
      ],
    },
  };
}
