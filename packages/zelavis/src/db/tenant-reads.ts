import type { QueryCache } from "./query-cache.js";
import { isPlainJson } from "./read-json.js";
export { isPlainJson, jsonSizeWithin } from "./read-json.js";
/** Named, data-only Tenant reads that can run against a shard reader. */
import { Effect, Exit, Schema } from "effect";
import { aggregatesFor, type AggregatesApi } from "./aggregates.js";
import type { SharedDocumentsApi } from "./database.js";
import { documentsFor } from "./documents.js";
import type { DocumentsApi } from "./document-model.js";
import { domainEventsFor, type DomainEventsApi } from "./domain-events.js";
import { StoreError, PartitionUnavailable, CrossPartitionQuery, SchemaMigrationBlocked, MessageExists, InvalidMessage, IdempotencyKeyReused, TenantMoving, TenantRelocated, TenantDivided, UnknownPart, TenantMoveFailed, PlacementInUse, UnknownShard, WriterFenced, LeaseStillHeld, FollowerBehind, LeaseOwnedByAnother, NotDesignatedStandby, NoWriterLease, PartitionLeased, ForeignCursor, CursorFromAnotherLife, CursorMismatch, UnsupportedOrdering, InvalidIndex, IndexExists, UniqueViolation, CheckViolation, ReferenceViolation, InvalidConstraint, UnanalyzedCollection, UnindexedField, UnindexedGeometry, UnembeddedCollection, VectorShapeMismatch, InvalidVectorQuery, UnknownMeasure, UnknownEdge, UnknownReference, ConstraintExists, InvalidCollectionName, CollectionExists, CollectionNotFound, DocumentNotFound, DocumentConflict, CrossTenantIndexNotFound, CrossTenantIndexExists, CrossTenantIndexRefreshing, InvalidCrossTenantIndex, ProjectionNotFound, InvalidDocumentValue, SchemaVersionExists, SchemaTransferRefused, InvalidMeasureQuery, AggregateRefused, AggregateNotFound, AggregateChanged, SchemaNotFound, SchemaActivationRefused, SchemaViolation, TimeSeriesNotFound, TimeSeriesMapFailed, BackupTenantMismatch, TenantNotDroppable, BranchNotMergeable, TenantNotBranchable, InvalidExport, InvalidBackup, InvalidImport, DividedRestoreIncomplete, InvalidImage, TenantNotEmpty, InvalidRestoreMode, BackupFormatUnsupported, PartitionMapInvalid, RangeNotEmpty, PlacementCatalogInvalid, SubdivisionInvalid, PlacementImmutable, ReplicationUnsupported, UnknownSystemView, CursorCompacted, LogCompacted, PartitionExhausted, EventGap, ReplicaDiverged, FollowersNotAcknowledged, LensesRebuilding, TenantBranching, InvalidEntityMessage, MailboxFull, InvalidFollowerRequest, ShardPlacementUnavailable, ShardPlacementRefused, ShardOperationInProgress, ShardInUse, ShardOperationInvalid, ReadBudgetExceeded, TransactionConflict, TransactionTooLarge } from "./errors.js";
import type { Json } from "./json.js";
import { outboxFor, type OutboxApi } from "./outbox.js";
import { schemasFor } from "./schemas.js";
import type { ObjectStoreApi } from "./store.js";
import type { PartitionKey } from "./model.js";
import { GLOBAL_TENANT } from "./topology.js";

export const TENANT_READ_OPS = [
  "documents.count", "documents.modalities", "documents.listCollections", "documents.collectionExists",
  "documents.findById", "documents.findByIds", "documents.findMany", "documents.findPage", "documents.searchStatistics",
  "documents.withRelated", "documents.traverse", "documents.summarize", "documents.covariance",
  "documents.histogram", "documents.summarizeBy",
  "shared.listCollections", "shared.collectionExists", "shared.findById", "shared.findByIds", "shared.findMany", "shared.findPage",
  "events.read", "aggregates.list", "aggregates.get", "outbox.read",
] as const;
export type TenantReadOp = (typeof TENANT_READ_OPS)[number];
/** Similarity queries depend on the writer's mutable projection index. */
export const isShardTenantRead = (op: TenantReadOp, input: unknown): boolean => {
  const query = op === "documents.findMany" || op === "documents.findPage" || op === "shared.findMany" || op === "shared.findPage";
  return !query || typeof input !== "object" || input === null || !Object.hasOwn(input, "similar");
};
export interface TenantReadRequest {
  readonly protocol: 1;
  readonly partition: PartitionKey;
  readonly routedBy: number;
  readonly op: TenantReadOp;
  readonly input: Json | null;
}
export interface RemoteTenantReads {
  readonly run: (request: Omit<TenantReadRequest, "protocol">) => Effect.Effect<unknown, unknown>;
}
export interface TenantReads {
  readonly documents: Pick<DocumentsApi, "count" | "modalities" | "listCollections" | "collectionExists" | "findById" | "findByIds" |
    "findMany" | "findPage" | "searchStatistics" | "withRelated" | "traverse" | "summarize" | "covariance" | "histogram" |
    "summarizeBy">;
  readonly shared: SharedDocumentsApi;
  readonly events: Pick<DomainEventsApi, "read">;
  readonly aggregates: Pick<AggregatesApi, "list" | "get">;
  readonly outbox: Pick<OutboxApi, "read">;
}
export const TENANT_READ_MEMBERS = Object.fromEntries(TENANT_READ_OPS.map((op) => [op, op.split(".")])) as unknown as
  Readonly<Record<TenantReadOp, readonly [keyof TenantReads, string]>>;

const stores = new WeakMap<TenantReads, ObjectStoreApi>();
export const tenantReadsOver = (store: ObjectStoreApi, shared: ObjectStoreApi, tenant: PartitionKey, cache?: QueryCache): TenantReads => {
  const records = schemasFor(store, tenant);
  const documents = documentsFor(store, tenant, records, cache);
  const api: TenantReads = {
    documents, events: domainEventsFor(store, tenant), aggregates: aggregatesFor(store, documents, tenant),
    outbox: outboxFor(store, documents),
    shared: documentsFor(shared, GLOBAL_TENANT, schemasFor(shared, GLOBAL_TENANT)),
  };
  stores.set(api, store);
  return api;
};
export const runTenantRead = (api: TenantReads, op: TenantReadOp, input: Json | null): Effect.Effect<unknown, unknown> =>
  Effect.suspend(() => {
    if (!isShardTenantRead(op, input)) return Effect.die(new TypeError("a similarity read must run on the writer"));
    const store = stores.get(api);
    if (store === undefined) return Effect.die(new TypeError("Tenant reads require a store"));
    const [group, name] = TENANT_READ_MEMBERS[op];
    const member: unknown = (api[group] as unknown as Record<string, unknown>)[name];
    if (Effect.isEffect(member)) {
      return input === null ? store.reading(member as Effect.Effect<unknown, unknown>) : Effect.die(new TypeError(`${op} takes no input`));
    }
    if (typeof member !== "function") return Effect.die(new TypeError(`Unknown Tenant read: ${op}`));
    const effect = (member as (input: Json | null) => Effect.Effect<unknown, unknown>)(input);
    return store.reading(effect);
  });

const READ_ERRORS = { StoreError, PartitionUnavailable, CrossPartitionQuery, SchemaMigrationBlocked, MessageExists, InvalidMessage, IdempotencyKeyReused, TenantMoving, TenantRelocated, TenantDivided, UnknownPart, TenantMoveFailed, PlacementInUse, UnknownShard, WriterFenced, LeaseStillHeld, FollowerBehind, LeaseOwnedByAnother, NotDesignatedStandby, NoWriterLease, PartitionLeased, ForeignCursor, CursorFromAnotherLife, CursorMismatch, UnsupportedOrdering, InvalidIndex, IndexExists, UniqueViolation, CheckViolation, ReferenceViolation, InvalidConstraint, UnanalyzedCollection, UnindexedField, UnindexedGeometry, UnembeddedCollection, VectorShapeMismatch, InvalidVectorQuery, UnknownMeasure, UnknownEdge, UnknownReference, ConstraintExists, InvalidCollectionName, CollectionExists, CollectionNotFound, DocumentNotFound, DocumentConflict, CrossTenantIndexNotFound, CrossTenantIndexExists, CrossTenantIndexRefreshing, InvalidCrossTenantIndex, ProjectionNotFound, InvalidDocumentValue, SchemaVersionExists, SchemaTransferRefused, InvalidMeasureQuery, AggregateRefused, AggregateNotFound, AggregateChanged, SchemaNotFound, SchemaActivationRefused, SchemaViolation, TimeSeriesNotFound, TimeSeriesMapFailed, BackupTenantMismatch, TenantNotDroppable, BranchNotMergeable, TenantNotBranchable, InvalidExport, InvalidBackup, InvalidImport, DividedRestoreIncomplete, InvalidImage, TenantNotEmpty, InvalidRestoreMode, BackupFormatUnsupported, PartitionMapInvalid, RangeNotEmpty, PlacementCatalogInvalid, SubdivisionInvalid, PlacementImmutable, ReplicationUnsupported, UnknownSystemView, CursorCompacted, LogCompacted, PartitionExhausted, EventGap, ReplicaDiverged, FollowersNotAcknowledged, LensesRebuilding, TenantBranching, InvalidEntityMessage, MailboxFull, InvalidFollowerRequest, ShardPlacementUnavailable, ShardPlacementRefused, ShardOperationInProgress, ShardInUse, ShardOperationInvalid, ReadBudgetExceeded, TransactionConflict, TransactionTooLarge } as const;
export const READ_ERROR_TAGS = Object.keys(READ_ERRORS);

export interface TaggedJson { readonly _tag: string; readonly [field: string]: Json }
export type TenantReadExit =
  | { readonly value?: Json }
  | { readonly failure: TaggedJson }
  | { readonly defect: TaggedJson | { readonly message: string } };

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const tagged = (error: unknown): TaggedJson | undefined => {
  if (typeof error !== "object" || error === null || !("_tag" in error) || typeof error._tag !== "string" || !Object.hasOwn(READ_ERRORS, error._tag)) return undefined;
  const result: { _tag: string; [field: string]: Json } = { _tag: error._tag };
  for (const [key, value] of Object.entries(error)) {
    if (key === "_tag" || key === "message" || key === "stack" || (key === "cause" && !isPlainJson(value).ok)) continue;
    if (value !== undefined && isPlainJson(value).ok) result[key] = value as Json;
  }
  // Error.cause is non-enumerable, including StoreError's schema field.
  if ("cause" in error && error.cause !== undefined && isPlainJson(error.cause).ok) result.cause = error.cause as Json;
  return result;
};
export const encodeReadExit = (exit: Exit.Exit<unknown, unknown>): TenantReadExit => {
  if (Exit.isSuccess(exit)) {
    if (exit.value === undefined) return {};
    const check = isPlainJson(exit.value);
    return check.ok ? { value: exit.value as Json } : { defect: { message: `the answer is not JSON at ${check.path}` } };
  }
  const reason = exit.cause.reasons[0];
  if (reason?._tag === "Fail") {
    const carried = tagged(reason.error);
    return carried === undefined ? { defect: { message: messageOf(reason.error) } } : { failure: carried };
  }
  if (reason?._tag === "Die") return { defect: tagged(reason.defect) ?? { message: messageOf(reason.defect) } };
  return { defect: { message: "the read was interrupted" } };
};
export const decodeReadExit = (op: TenantReadOp, answer: unknown): Effect.Effect<unknown, unknown> => {
  const broken = () => Effect.die(new StoreError({ op: `remote-read.${op}`, cause: "invalid read exit" }));
  if (typeof answer !== "object" || answer === null || Array.isArray(answer) || !isPlainJson(answer).ok) return broken();
  const keys = Object.keys(answer);
  if (keys.length === 0) return Effect.succeed(undefined);
  if (keys.length !== 1) return broken();
  if ("value" in answer) return Effect.succeed(answer.value);
  const kind = "failure" in answer ? "failure" : "defect" in answer ? "defect" : undefined;
  if (kind === undefined) return broken();
  const detail = (answer as Record<string, unknown>)[kind];
  if (typeof detail !== "object" || detail === null || Array.isArray(detail)) return broken();
  if ("_tag" in detail && typeof detail._tag === "string" && Object.hasOwn(READ_ERRORS, detail._tag)) {
    const tag = detail._tag as keyof typeof READ_ERRORS;
    return Schema.decodeUnknownEffect(READ_ERRORS[tag] as unknown as Schema.Decoder<unknown>)(detail).pipe(
      Effect.catch(() => broken()),
      Effect.flatMap((error) => kind === "failure" ? Effect.fail(error) : Effect.die(error)),
    );
  }
  if (kind === "defect" && !("_tag" in detail) && "message" in detail && typeof detail.message === "string") return Effect.die(new Error(detail.message));
  return broken();
};
