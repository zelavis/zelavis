import { makeQueryCache, type QueryCache } from "./query-cache.js";
import { shardReplicasOver } from "./shard-replicas.js";
import { type Duration, Effect, Exit, Option, PubSub, Scope, Stream, SubscriptionRef } from "effect";
import type { DbError, FollowerBehind, InvalidExport, LeaseOwnedByAnother, LeaseStillHeld, NoWriterLease, NotDesignatedStandby, StoreError } from "./errors.js";
import type { KvEngine } from "./kv.js";
import { PartitionUnavailable, ShardInUse, TenantRelocated } from "./errors.js";
import { shardPlacementOver, type ShardPlacementApi, type ShardPlacementHost } from "./shard-placement.js";
import { BranchNotMergeable, InvalidConstraint, TenantDivided, TenantNotBranchable, TenantNotDroppable, UnknownPart, type PlacementInUse } from "./errors.js";
import { documentsFor, type DocumentsApi, type DocumentWritten } from "./documents.js";
import { CARRY_SNAPSHOT, type CarrySnapshotInput } from "./document-writes.js";
import type { ObjectIdentity, PartitionKey } from "./model.js";
import { domainEventsFor, type DomainEventsApi } from "./domain-events.js";
import { projectionsFor, type ProjectionsApi } from "./projections.js";
import { schemasFor } from "./schemas.js";
import { activationFor, type SchemasApi } from "./schema-activation.js";
import { timeSeriesFor, type TimeSeriesApi } from "./time-series.js";
import { backupsFor, type BackupsApi } from "./backup.js";
import { outboxFor, type OutboxApi } from "./outbox.js";
import {
  initPartitionMap,
  initPlacementCatalog,
  initSubdivisionCatalog,
  tenantsOn,
  topologyFor,
  type TopologyApi,
} from "./topology-store.js";
import { systemViewsFor, type SystemViewsApi } from "./system-views.js";
import { scatterOver, type ScatterApi } from "./scatter.js";
import {
  crossTenantIndexesOver, type CrossTenantIndexesApi, type CrossTenantRefreshOptions,
} from "./cross-tenant-index.js";
import { movementOver, type MovementApi } from "./movement.js";
import { migrationsFor, type MigrationsApi } from "./migrations.js";
import { replicationOver, type ReplicationApi } from "./replication.js";
import { partitionRouter } from "./routing.js";
import { TENANT_READ_OPS, TENANT_READ_MEMBERS, isShardTenantRead, type TenantReadOp, type RemoteTenantReads } from "./tenant-reads.js";
import type { Json } from "./json.js";
import type { LeaderSource, ObjectStoreApi, ShardStoreApi } from "./store.js";
import type { EventCursor } from "./events.js";
import { exportDividedPage, type ExportPage, type ExportPageInput } from "./export-stream.js";
import { makeChangeFeed } from "./change-feed.js";
import { followersOver, shardLeader, type DatabaseLeader, type FollowersApi } from "./leader.js";
import {
  followWriter, holdWriter, startWriter, standby as standbyFor, type HoldWriterInput, type LeaseStore, type Promotion, type StandbyInput, type WriterHandle,
} from "./writer-lease.js";
import { entitiesFor, serveEntities, type EntitiesApi, type EntityServeOptions, type EntityWake } from "./entities.js";
import { keyValueFor, type KeyValueApi } from "./key-value.js";
import { isReservedTenantId, isValidCollectionName, SERVICE_TENANT_PREFIX } from "./naming.js";
import { OUTBOX_NAMESPACE } from "./tenancy.js";
import {
  GLOBAL_SHARD,
  GLOBAL_TENANT,
  PART_SEPARATOR,
  partitionKeyFor,
  tenantOfPartition,
  shardFor,
  shardsOf,
  TOPOLOGY_SHARD,
  type PartitionMap,
  type ShardId,
  type TenantId,
} from "./topology.js";

/** Everything scoped to one tenant, on the shard the map places it. */
export interface TenantApi {
  readonly documents: DocumentsApi;
  /** The same records addressed as key/value data: collection = namespace, document id = key. */
  readonly kv: KeyValueApi;
  readonly events: DomainEventsApi;
  readonly projections: ProjectionsApi;
  readonly schemas: SchemasApi;
  readonly aggregates: AggregatesApi;
  /** Documents read in from another system's CSV or JSON export; see `ImportsApi`. */
  readonly imports: ImportsApi;
  readonly timeSeries: TimeSeriesApi;
  readonly backups: BackupsApi;
  /** Messages emitted with this tenant's writes, read back in the order they were committed. */
  readonly outbox: OutboxApi;
  /** Durable entities: actors whose mailbox and state live in this Tenant's partition; see `entities.ts`. */
  readonly entities: EntitiesApi;

  /**
   * Bring documents forward from one schema version to another.
   *
   * Separate from `schemas` because activating a version and rewriting what was
   * written under the old one are different decisions: the first changes what
   * is accepted next, the second changes what is already there.
   */
  readonly migrations: MigrationsApi;
  /** The dashboard read surface, built from the APIs above rather than storage. */
  readonly systemViews: SystemViewsApi;

  /**
   * App-scoped collections replicated onto this tenant's shard.
   *
   * Read-only, and physically local: that is the whole point of paying to
   * replicate. It is a separate handle rather than part of `documents` because
   * the two are different data — a query cannot intersect across them, since
   * they are different tenants and so address different lens keys.
   *
   * What it shows is as fresh as the last `db.replication.refresh`, not as
   * fresh as the last write to the global store.
   */
  readonly shared: SharedDocumentsApi;
}

/**
 * The read half of `DocumentsApi`.
 *
 * A replica has no writer: writing here would make a shard's copy disagree with
 * the store it is a copy of, and the next refresh would silently discard it.
 */
export type SharedDocumentsApi = Pick<
  DocumentsApi,
  "listCollections" | "collectionExists" | "findById" | "findByIds" | "findMany" | "findPage"
>;

/**
 * Storage upkeep, addressed per shard.
 *
 * Compaction is the operation that decides whether a tenant's storage tracks
 * its live objects or every write it has ever taken, so it belongs on the
 * database rather than only on the store an operator cannot reach.
 */
export interface MaintenanceApi {
  /** What each shard holds and how far its log has been cut. */
  readonly status: Effect.Effect<ReadonlyArray<ShardMaintenance>, DbError>;

  /** Cut every shard's log back to its most recent `keep` events. */
  readonly compact: (options?: {
    readonly keep?: number;
  }) => Effect.Effect<ReadonlyArray<ShardCompaction>, DbError>;

  /** Re-derive every shard's postings from its stored manifests. */
  readonly reindex: Effect.Effect<ReadonlyArray<ShardReindex>, DbError>;

  /**
   * Write every shard's live records down as of its current position.
   *
   * What keeps a rebuild from history possible after compaction has cut it.
   */
  readonly snapshot: Effect.Effect<ReadonlyArray<ShardSnapshot>, DbError>;

  /**
   * Copy every shard — the topology and global shards with the rest — as it stands, into an empty engine each of `destination` opens: a physical
   * backup through the ordered key-value interface alone, so any engine images into any other and
   * the result is an ordinary shard directory that engine opens as a database. Each shard is copied
   * from one snapshot, so each partition in it is as of one moment; partitions are independent
   * writers, so there is no one moment across them (use the export stream for a Tenant as of one
   * log position per part without holding a snapshot). The snapshot is held for the copy, which is
   * raw bytes and quick; writers carry on. `destination` opens a shard's engine, closed when its copy ends.
   */
  readonly image: (
    destination: (shard: ShardId) => Effect.Effect<KvEngine, StoreError, Scope.Scope>,
  ) => Effect.Effect<ReadonlyArray<ShardImage>, DbError>;

  /**
   * Fold every shard's postings into immutable blobs.
   *
   * The read-side counterpart to compaction: compaction stops storage growing
   * with history, sealing stops a wide query costing one b-tree entry per
   * object it matches.
   */
  readonly seal: Effect.Effect<ReadonlyArray<ShardSeal>, DbError>;
}

/**
 * Upkeep reports, one row per partition: a partition is what owns a log, a
 * compaction point and a seal, and a shard holds as many as it holds tenants.
 */
export interface ShardMaintenance {
  readonly shard: ShardId;
  readonly partition: PartitionKey;
  readonly records: number;
  readonly bytes: number;
  readonly compactedTo: number;
}

export interface ShardImage {
  readonly shard: ShardId;
  /** Keys copied, and the bytes of their keys and values. */
  readonly keys: number;
  readonly bytes: number;
}

export interface ShardCompaction {
  readonly shard: ShardId;
  readonly partition: PartitionKey;
  readonly removed: number;
  readonly compactedTo: number;
  /** Set when a reader's hold kept the pass from going as far as it was asked: where it was held. */
  readonly heldAt?: number;
}

export interface ShardReindex {
  readonly shard: ShardId;
  readonly partition: PartitionKey;
  readonly records: number;
}

export interface ShardSnapshot {
  readonly shard: ShardId;
  readonly partition: PartitionKey;
  readonly records: number;
  readonly position: number;
}

export interface ShardSeal {
  readonly shard: ShardId;
  readonly partition: PartitionKey;
  readonly segments: number;
  readonly postings: number;
  readonly examined: number;
}

export interface ShardsApi {
  /** Shards open now (the reserved two excluded), sorted by code point. */
  readonly list: Effect.Effect<ReadonlyArray<ShardId>>;
  /** Open `shard` through `openShard` in a scope of its own (a child of the database's), unless open. */
  readonly open: (shard: ShardId) => Effect.Effect<void, DbError>;
  /** Close a shard nothing names; `ShardInUse` while the map, a pending move or a partition on it does. */
  readonly close: (shard: ShardId) => Effect.Effect<void, DbError | ShardInUse>;
  /** The partitions on an open shard that are the database's own (`zv.`-prefixed: a cross-Tenant index's entries, a plugin's records), which moving ranges does not carry away. */
  readonly reserved: (shard: ShardId) => Effect.Effect<ReadonlyArray<string>, DbError>;
}

export interface DatabaseApi {
  /**
   * The logical boundary applications work against.
   *
   * A tenant is the locality unit: everything belonging to one lives on one
   * shard, which is what keeps a cross-model query a local intersection. The
   * shard it lives on is a placement decision, not something the caller states.
   *
   * Refuses a tenant that has been divided, because there is no one shard to
   * answer for: see `forPart`. That refusal is the point — handing back one
   * part would answer a question about a fraction of the tenant as though it
   * were about all of it.
   */
  readonly forTenant: (tenant: TenantId) => TenantApi;

  /**
   * One part of a tenant that is divided across shards.
   *
   * A tenant too large for one shard is the one case the locality bargain
   * cannot be kept: everything belonging to one tenant living on one shard is
   * what makes a cross-model query a local intersection, and a tenant that does
   * not fit has to give that up. Dividing makes the loss explicit rather than
   * letting the shard fill — each part is a partition of its own, no write
   * spans two, and a question about the whole tenant is a `scatter` over
   * `topology.subdivision.keysOf`.
   *
   * Below routing a part is simply a tenant, so it gets the same isolation and
   * the same local intersection *within itself* that an undivided tenant gets.
   */
  readonly forPart: (tenant: TenantId, part: string) => TenantApi;

  /**
   * Data belonging to the App rather than to any one tenant.
   *
   * The same surface a tenant gets, because that is what it structurally is:
   * one reserved tenant in one reserved store that no partition map places.
   * Plan definitions, feature flags and shared lookup tables live here instead
   * of being copied into every tenant or kept outside the database entirely.
   *
   * It is not a partition, so `scatter` never reads it, and a write here is not
   * atomic with a write to any tenant: the two are different stores, and this
   * database has no cross-store transaction.
   */
  readonly global: TenantApi;

  /**
   * A durable `effect/workflow` engine recorded in the global partition: workflows that span Tenants or parts
   * (sagas) run on it, with each completed activity recorded so it never runs again, compensations through
   * `Workflow.withCompensation`, and unfinished executions resumed when their workflow is registered. Provide it
   * once per process; see `workflow-engine.ts`.
   */
  readonly workflowEngine: DatabaseWorkflowEngine;
  /** The executions the engine has recorded; see `WorkflowExecutionSummary`. */
  readonly workflowExecutions: (limit?: number) => Effect.Effect<ReadonlyArray<WorkflowExecutionSummary>>;

  /** Which shard currently holds a tenant. Placement detail, exposed for operators. */
  readonly shardOf: (tenant: TenantId) => ShardId;

  /**
   * Every tenant holding data, across every shard.
   *
   * The database is the only honest answer to this. A list built from whoever
   * has an account would name tenants that hold nothing and miss tenants whose
   * account is gone, because holding data and having a credential are
   * different facts. Each shard already records its own occupants; this is
   * that reading, deduplicated, for an operator looking at the whole database. A divided Tenant is
   * one entry, named once however many of its parts hold data (see `partitions` for the parts' keys,
   * and `topology.subdivision.partsOf` for the parts it is divided into).
   */
  readonly tenants: Effect.Effect<ReadonlyArray<TenantId>, DbError>;

  /**
   * Every partition holding data: a Tenant, or one part of a divided Tenant under its part key
   * (`whale#a`). `tenants` is these with the parts folded back into the Tenant they belong to.
   */
  readonly partitions: Effect.Effect<ReadonlyArray<TenantId>, DbError>;

  /**
   * Remove a Tenant: its records, event log, lenses and meta, in bounded batches, and with them its
   * history. There is no undo and no archive; back it up first.
   *
   * From the moment it starts every change to the Tenant is refused (`TenantMoving`, the same fence a
   * relocation uses), and it waits up to the drain timeout for calls still using it. When they do not
   * finish it lifts its fence and fails with `PlacementInUse`: nothing was removed and the Tenant takes
   * writes again. Once drained it removes the Tenant in bounded batches; a removal cut off by a crash
   * leaves the fence standing, and the database finishes it when it next opens. A Tenant written to
   * afterwards starts again from nothing, with identifiers and log positions beginning over, so a cursor
   * handed out before the removal means nothing to it. A divided Tenant is removed part by part, all
   * parts fenced and drained before any is removed; its division stays, so it is the same empty divided
   * Tenant afterwards. Refused for a reserved Tenant, one holding nothing, and while any relocation is
   * pending. Global data is not the Tenant's and stays.
   */
  readonly dropTenant: (tenant: TenantId) => Effect.Effect<TenantRemoval, DbError | TenantNotDroppable | PlacementInUse>;

  /**
   * Make `into` a new Tenant holding a copy of `tenant`: its records, its log up to one position, and
   * everything defined in it — collections, schemas, projections, time series and idempotency
   * receipts — as of that position. `tenant` keeps taking writes while it is copied; the branch is the
   * source as of the position it read when its records were copied, and nothing written after that
   * reaches it. Only the branch is leased for the whole copy: the source is read a page per call, so it
   * can be moved while it is branched.
   *
   * Outbox messages the source has not yet had removed are its to deliver, so by default the branch
   * leaves them behind (`outbox: "leave"`): they are retracted in the branch's own log, after the
   * branch point, before anything can read them. `outbox: "copy"` keeps them, for a branch whose
   * consumer is to deliver them again. Receipts stay either way: the writes they guard are in the
   * branch too.
   *
   * The branch keeps the source's identifiers, versions and log positions, so its edges hold, and a
   * cursor or checkpoint from the source up to the branch point carries on in it. It is a Tenant of its
   * own from then on: writes to either never reach the other, and there is no merging back. A divided
   * source makes `into` divided into the same parts and branches each part into its counterpart, each
   * as of a position of its own. Until a copy is whole every read and write of its target fails with
   * `TenantBranching`; a branch cut off is started over by the same call, or when the database next
   * opens. Refused for a reserved or plugin Tenant on either side, a name holding the part separator,
   * a source holding nothing, a target already holding data or divided otherwise, the same name twice,
   * and while any relocation is pending.
   */
  readonly branchTenant: (
    tenant: TenantId,
    into: TenantId,
    options?: BranchTenantOptions,
  ) => Effect.Effect<TenantBranch, DbError | TenantNotBranchable>;

  /**
   * Merge a branch back into the Tenant it was branched from: what only the branch changed since the branch
   * point is applied to the source, what both changed differently is a conflict the caller settles per document
   * (`resolve`), and with any left unsettled nothing is written. See `branch-merge.ts`.
   */
  readonly mergeBranch: (branch: TenantId, options?: MergeOptions) => Effect.Effect<BranchMerge, MergeFailure>;

  /** The Tenant `tenant` was branched from, if it was (a divided one by its first part holding anything). */
  readonly branchedFrom: (tenant: TenantId) => Effect.Effect<TenantId | undefined, DbError>;

  /** How far back `branchTenant` can recover a Tenant, part by part; see `RecoveryWindow`. */
  readonly recoveryWindow: (tenant: TenantId) => Effect.Effect<RecoveryWindow, DbError | TenantNotBranchable>;

  /**
   * One page of a Tenant read out as a stream: its records, then every change since, from the cursor
   * the last page gave (none starts an export). See `ExportPage`: pages are applied by version, and
   * `consistent` says when what has been received is one position's state. A divided Tenant is one
   * export whose pages advance every part and tag each entry with its part; it is consistent once every
   * part is, each as of its own position. Needs no snapshot held between calls, only the log held until
   * the export is consistent. Refused for a reserved name; a cursor from another Tenant, or from before
   * the Tenant was removed and written again, is a `StoreError`.
   */
  readonly exportPage: (tenant: TenantId, input?: ExportPageInput) => Effect.Effect<ExportPage, DbError | InvalidExport>;

  /**
   * The map in force now, not the one this database opened with.
   *
   * A relocation changes where tenants live, so a snapshot taken at open would
   * describe the layout as it used to be while reads went somewhere else.
   */
  readonly partitionMap: PartitionMap;

  /** Inspect and change where ranges are placed. */
  readonly topology: TopologyApi;

  /**
   * Relocate tenants so an occupied range can be re-placed.
   *
   * `topology.update` refuses to move a range tenants are standing on, because
   * a map carries routing and no data. This is what makes such a change
   * possible at all: it moves the records first, then the routing.
   */
  readonly movement: MovementApi;

  /** Shards opened and closed while the database runs. */
  readonly shards: ShardsApi;

  /**
   * Placing virtual ranges on a shard hosted by another Node, and giving it back: a durable
   * operation resumed after any interruption.
   */
  readonly shardPlacement: ShardPlacementApi;

  /** Compaction and reindexing, per shard. */
  readonly maintenance: MaintenanceApi;

  /**
   * Materializing App-scoped data onto every shard.
   *
   * Explicit rather than automatic, and it runs when a database opens. A write
   * to a `replicated` collection reaches `tenant.shared` at the next refresh,
   * not at the moment it commits.
   */
  readonly replication: ReplicationApi;

  /**
   * Questions that span partitions.
   *
   * Separate from `forTenant` because it is a different bargain, not a wider
   * version of the same one: the cost is the widest predicate on every
   * partition touched, nothing can be intersected across them, and the answer
   * has no ordering that means anything. A caller reaching for this should be
   * choosing it.
   */
  readonly scatter: ScatterApi;

  /**
   * One collection's documents from every Tenant, kept current from each
   * Tenant's log, so a live question across Tenants reads one partition
   * instead of asking every Tenant. Eventually consistent; see
   * `cross-tenant-index.ts`.
   */
  readonly crossTenantIndexes: CrossTenantIndexesApi;

  /**
   * Following partitions across hosts: the leader side a follower elsewhere reads through the leader
   * transport (routed sources, acknowledgments, the change feed), and following a leader into this
   * database. See `leader.ts`.
   */
  readonly followers: FollowersApi;
  /** The routed data currently held by one shard, for following that shard alone. */
  readonly shardLeaderFor: (shard: ShardId) => DatabaseLeader;

  /**
   * Process durable entities' messages with handlers by type until interrupted, in every partition (see
   * `serveEntities`). Run it where this database's writer is, once.
   */
  /**
   * Writer leases: hold one for a partition this database writes, or stand by as a follower until the writer's
   * lease expires and take over (see `writer-lease.ts`). Both guard the partition with the lease while held, and
   * both carry the highest position followers acknowledged in every renewal unless `acknowledged` is given.
   */
  readonly writerLeases: {
    readonly hold: (input: WriterLeaseHold) => Effect.Effect<WriterHandle, StoreError | LeaseOwnedByAnother | LeaseStillHeld, Scope.Scope>;
    readonly standby: (input: WriterLeaseStandby) => Effect.Effect<WriterHandle & { readonly promotion: Promotion }, DbError, Scope.Scope>;
    /** Hold the writer lease of the whole database (see `DatabaseLeaseHold`) until the scope closes. */
    readonly holdDatabase: (input: DatabaseLeaseHold) => Effect.Effect<WriterHandle, StoreError | LeaseOwnedByAnother | LeaseStillHeld, Scope.Scope>;
    /**
     * Take the whole-database lease the way a starting Project does, or fail (`startWriter`): acquire it when it is free or
     * this node's own, promote this node when it is the lapsed writer's named standby, otherwise refuse. Held until the scope closes.
     */
    readonly startDatabase: (input: DatabaseLeaseStart) => Effect.Effect<WriterHandle, StoreError | LeaseOwnedByAnother | LeaseStillHeld | FollowerBehind | NoWriterLease | NotDesignatedStandby, Scope.Scope>;
    /** Follow whoever holds the whole-database lease, and the new one after a promotion (see `DatabaseLeaseFollow`). */
    readonly followDatabase: (input: DatabaseLeaseFollow) => Effect.Effect<never>;
    /** Stand by for the whole database: follow until the lease lapses, then take it over; the standby it names is promotable. */
    readonly standbyDatabase: (input: DatabaseLeaseStandby) => Effect.Effect<WriterHandle & { readonly promotion: Promotion }, DbError, Scope.Scope>;
    /**
     * Follow whoever holds the partition's writer lease until interrupted, and follow the new writer after a
     * promotion: for a follower that is not the one promoted, and for an old writer that was superseded.
     */
    readonly follow: (input: WriterLeaseFollow) => Effect.Effect<never>;
  };
  readonly entities: {
    readonly serve: (options: EntityServeOptions) => Effect.Effect<never, never, Scope.Scope>;
    /** The handlers `serve` was given changed: messages that waited for a handler are looked at again. */
    readonly handlersChanged: Effect.Effect<void>;
  };
  /**
   * Be told, in this process, when a Tenant commits outbox messages (a write with `emit`, or `outbox.emit`). A hint to
   * read the outbox now: a consumer still reads from its own cursor and keeps a rare full read as a safety net.
   * Returns how to stop listening.
   */
  readonly outbox: { readonly watch: (listener: (tenant: TenantId) => void) => () => void };
}

export interface WriterLeaseHold extends Omit<HoldWriterInput, "store"> {
  readonly partition: PartitionKey;
}
/** The writer a follower reads: its leader transport, and how it is woken and reports what it holds. */
export interface WriterLeader {
  readonly source: LeaderSource;
  /** Wakes a pass when the writer moved (`remoteChanges`), so the follower does not wait for `interval`. */
  readonly wakeups?: Stream.Stream<unknown, never>;
  /** Report what this follower holds to the writer after each pass: what `writeAcknowledged` waits on, and what the writer's lease carries. */
  readonly acknowledgments?: { readonly name: string; readonly to: { readonly acknowledge: (follower: string, position: number) => Effect.Effect<void, DbError> } };
}
/**
 * A lease over the whole database: the Project is the failover unit. It is one record whatever the number of Tenants,
 * and gates every change on every shard at a constant cost, so it scales with the data, not against it. A
 * database-wide lease always names its `standby`: with one promotable follower the acknowledged positions need not be
 * kept per Tenant, because every acknowledged write waited on that follower.
 */
export interface DatabaseLeaseHold extends Omit<HoldWriterInput, "store" | "acknowledged" | "standby"> {
  /** What the lease is keyed by, normally the Project's id. */
  readonly scope: string;
  readonly standby: string;
}
/** What a Project runtime needs to take its lease at start (see `startWriter`). */
export interface DatabaseLeaseStart extends Omit<DatabaseLeaseHold, "lease"> {}

export interface DatabaseLeaseFollow {
  readonly scope: string;
  readonly leases: LeaseStore;
  /** This node: a lease it holds itself is not followed. */
  readonly owner: string;
  /** The writer's database, for a lease's `endpoint`; the lease alone says where the writer is. */
  readonly leaderFor: (endpoint: string) => DatabaseLeader;
  /** What acknowledgments are filed under at the writer; the owner unless given. */
  readonly name?: string;
  /** How long each feed request waits for a write; 25 seconds unless given. */
  readonly timeoutMillis?: number;
  /** How often the lease is read for a change of writer; a second unless given. */
  readonly pollMillis?: number;
}
export interface DatabaseLeaseStandby extends Omit<StandbyInput, "store" | "acknowledged" | "follow">, Omit<DatabaseLeaseFollow, "owner" | "leases"> {}

export interface WriterLeaseFollow {
  readonly partition: PartitionKey;
  readonly leases: LeaseStore;
  /** This node: a lease it holds itself is not followed. */
  readonly owner: string;
  /** The writer to read for a lease's `endpoint`. The lease alone says where the writer is, before and after a promotion. */
  readonly leaderFor: (endpoint: string) => WriterLeader;
  /** How often a pass runs when the writer has not woken it. */
  readonly interval: Duration.Input;
  /** How often the lease is read for a change of writer; a second unless given. */
  readonly pollMillis?: number;
}
export interface WriterLeaseStandby extends Omit<StandbyInput, "store" | "follow">, Omit<WriterLeaseFollow, "owner" | "leases"> {}

/** The highest position any follower has acknowledged for `partition`: what a writer's renewals carry. */
const highestAcknowledged = (followers: FollowersApi, partition: PartitionKey): Effect.Effect<number> =>
  Effect.gen(function* () {
    const acknowledgments = yield* followers.acknowledgments(partition).pipe(Effect.orDie);
    return Math.max(0, ...(yield* acknowledgments.positions).values());
  });

/** What `dropTenant` removed: an undivided Tenant's shard, or each part of a divided one. */
export interface TenantRemoval {
  readonly tenant: TenantId;
  readonly records: number;
  readonly shard?: ShardId;
  readonly parts?: ReadonlyArray<{ readonly part: string; readonly shard: ShardId; readonly records: number }>;
}

/** How `branchTenant` treats what is not simply state. */
export interface BranchTenantOptions {
  /** Leave the source's undelivered outbox messages with it (the default), or copy them too. */
  readonly outbox?: "leave" | "copy";
  /**
   * Make the branch the source as of a past position rather than its present: a cursor the
   * source's change feed handed out. Only for an undivided Tenant (a cursor names one part).
   */
  readonly asOf?: EventCursor;
  /** The same as of a time (ISO 8601): the last change written at or before it, in every part. */
  readonly asOfTime?: string;
}

/**
 * How far back a Tenant can be branched (`asOf`, `asOfTime`), per partition: back to its log's start
 * while the log was never compacted, otherwise only its present.
 */
/** What a merge may fail with: the refusal, or what the source's own writes refuse. */
export type MergeFailure = Effect.Error<ReturnType<typeof mergePartition>>;

export interface RecoveryWindow {
  readonly tenant: TenantId;
  readonly partitions: ReadonlyArray<{
    readonly part?: string;
    /** The earliest position a branch can be as of: 0 while the log is whole, the snapshot's once compacted (the head without one). */
    readonly earliest: number;
    readonly latest: number;
    readonly compactedTo: number;
    /** When the earliest and latest changes in reach were written (epoch milliseconds). */
    readonly earliestAt?: number;
    readonly latestAt?: number;
  }>;
}

/** One partition a branch copied: the whole Tenant, or one part of a divided one. */
export interface PartitionBranch {
  /** The shard the copy lives on. */
  readonly shard: ShardId;
  /** Records copied, retired ones included. */
  readonly records: number;
  /** Events of the source's log copied after its records. */
  readonly events: number;
  /** The end of the copy's log, as a cursor of the branch. */
  readonly cursor?: EventCursor;
}

/**
 * What `branchTenant` made. An undivided Tenant's branch carries its one copy's shard and cursor; a
 * divided one's lists the parts this call copied (`parts`), which leave out any a call cut off had
 * already finished. `records` and `events` are their sums.
 */
export interface TenantBranch {
  readonly tenant: TenantId;
  readonly into: TenantId;
  readonly records: number;
  readonly events: number;
  readonly shard?: ShardId;
  readonly cursor?: EventCursor;
  readonly parts?: ReadonlyArray<PartitionBranch & { readonly part: string }>;
}

export interface MakeDatabaseOptions {
  /** One cache per open database. A fresh bounded memory cache is the default. */
  readonly cache?: false | QueryCache;
  /**
   * The map to adopt the first time an App opens.
   *
   * Ignored afterwards: the stored map is authoritative, so a caller passing a
   * different shard list on a later open cannot silently re-place ranges out
   * from under the data already sitting on them.
   */
  readonly partitionMap: PartitionMap;
  /** Recorded on every emitted event so a reader can tell writers apart. */
  readonly nodeId?: string;
  /**
   * How long a move waits, once routing points at a tenant's new shard, for
   * calls that reached the old one before it moved to finish. Defaults to 30
   * seconds. Past it the move answers `PlacementInUse`, with routing moved and
   * the old shard still holding the tenant, fenced, until a resume clears it.
   */
  readonly drainTimeout?: Duration.Input;
  /**
   * How cross-Tenant indexes are kept current in the background while the
   * database is open, or `false` to refresh them only when asked.
   */
  readonly crossTenantRefresh?: CrossTenantRefreshOptions | false;
  /**
   * Opens one physical shard.
   *
   * Requires a `Scope`, because a shard is an acquired resource that has to be
   * released: the database's lifetime is the shards' lifetime, and saying so in
   * the type is what stops a caller opening one that nothing will close.
   * `origin` is the node every event the shard accepts is recorded as written
   * by; an opener that ignores it records `"local"`.
   */
  readonly openShard: (
    shard: ShardId,
    context: { readonly origin: string },
  ) => Effect.Effect<ShardStoreApi, DbError, Scope.Scope>;
  /** How this database reaches the Platform to place shards on other Nodes; absent, placing is unavailable. */
  readonly shardPlacement?: ShardPlacementHost;
  readonly openReplica?: (shard: ShardId) => Effect.Effect<ShardStoreApi, StoreError, Scope.Scope>;
  readonly remoteReads?: (shard: ShardId) => RemoteTenantReads | undefined;
}

/** How long a move waits for calls still using a tenant's old shard, unless told otherwise. */
/** Where a Tenant being removed is fenced to: no shard. */
const REMOVED = "removed";

const DRAIN_TIMEOUT: Duration.Input = "30 seconds";
/** The pause between tries to open a shard on another Node that was not answering at open. */
const OFFLINE_SHARD_RETRY: Duration.Input = "5 seconds";

/**
 * Open a logical database over a partition map.
 *
 * Every shard the map places a range on is opened up front. The count is fixed
 * and small — an App is sharded from creation rather than gaining shards under
 * load — so routing a tenant is a map lookup rather than an open, and no
 * request pays for a cold file.
 */
export const makeDatabase = Effect.fn("makeDatabase")(function* (
  options: MakeDatabaseOptions,
) {
  const cache = options.cache === false ? undefined : options.cache ?? makeQueryCache();
  const nodeId = options.nodeId ?? "local";
  const opening = { origin: nodeId };
  const databaseScope = yield* Effect.scope;

  // The topology lives in a store of its own rather than inside a shard: which
  // shard would hold it is exactly the question it answers. Keeping it in a
  // store means a map change is a logged, versioned, fenced write like any
  // other, rather than a file rewritten in place. It is the one partition of
  // its shard, named after it.
  const topologyShard = yield* options.openShard(TOPOLOGY_SHARD, opening);
  const topologyStore = topologyShard.partition(TOPOLOGY_SHARD);
  const partitionMap = yield* initPartitionMap(topologyStore, options.partitionMap);
  // Placed beside the map, in the same store, because both answer where
  // something lives and a reader that had one without the other could route.
  const placementCatalog = yield* initPlacementCatalog(topologyStore);
  const subdivisionCatalog = yield* initSubdivisionCatalog(topologyStore);
  const globalShard = yield* options.openShard(GLOBAL_SHARD, opening);
  const globalStore = globalShard.partition(GLOBAL_TENANT);

  const shards = new Map<ShardId, ShardStoreApi>();
  /** Every shard but the two reserved ones is opened in a scope of its own, so it can be closed alone. */
  const shardScopes = new Map<ShardId, Scope.Closeable>();
  const openShardInOwnScope = (shard: ShardId) =>
    Effect.gen(function* () {
      const child = yield* Scope.fork(databaseScope);
      const store = yield* options.openShard(shard, opening).pipe(
        Scope.provide(child),
        Effect.tapError(() => Scope.close(child, Exit.void)),
      );
      shards.set(shard, store);
      shardScopes.set(shard, child);
    });
  /**
   * A shard another Node hosts may be unreachable when this database opens. The Project still starts: Tenants on the
   * other shards are served, a Tenant on this one is refused (`PartitionUnavailable`), and anything that spans every
   * shard (listings, upkeep, images, scatter, a follower's copy) refuses rather than answer for part of the data. A
   * background loop opens it as soon as it answers. A local shard that will not open still fails the open: that is
   * damage, not distance.
   */
  const unavailable = new Map<ShardId, string>();
  const remoteListed = new Set<ShardId>(options.shardPlacement === undefined ? [] : yield* options.shardPlacement.remote);
  for (const shard of shardsOf(partitionMap)) {
    if (!remoteListed.has(shard)) {
      yield* openShardInOwnScope(shard);
      continue;
    }
    yield* openShardInOwnScope(shard).pipe(Effect.catch((failure) => {
      const reason = "cause" in failure ? String(failure.cause) : failure._tag;
      unavailable.set(shard, reason);
      return Effect.logWarning(`Shard "${shard}" on another Node is unavailable: ${reason}`);
    }));
  }
  /** Refuses while a shard the map names is not open: a question about every shard must not be answered for some. */
  const wholeDatabaseAvailable: Effect.Effect<void, PartitionUnavailable> = Effect.suspend(() => {
    const [first] = unavailable;
    return first === undefined
      ? Effect.void
      : Effect.fail(new PartitionUnavailable({ partition: "*", reason: `shard "${first[0]}" is on another Node and is not answering (${first[1]})` }));
  });

  const topology = topologyFor(topologyStore, partitionMap, shards, placementCatalog, subdivisionCatalog);

  /**
   * Where a tenant lives *now*.
   *
   * Read from the topology on every call rather than from the map this database
   * opened with. A relocation exists to change that answer, and a handle that
   * kept routing by the map it started with would go on reading the shard the
   * records were moved off.
   */
  const shardOf = (tenant: TenantId): ShardId => shardFor(topology.current(), tenant);
  const router = partitionRouter({
    route: (partition) => {
      const map = topology.current();
      return { shard: shardFor(map, partition), version: map.version };
    },
    shards,
    unavailable: (shard) => unavailable.get(shard),
  });
  const drainTimeout = options.drainTimeout ?? DRAIN_TIMEOUT;
  const movement = movementOver({
    topologyStore,
    topology,
    shards,
    drained: (shard, tenant) => router.drained(shard, tenant, drainTimeout),
  });
  const shardsApi: ShardsApi = {
    list: Effect.sync(() => [...shards.keys()].sort()),
    open: (shard) =>
      Effect.gen(function* () {
        if (shards.has(shard)) return;
        yield* openShardInOwnScope(shard);
      }),
    reserved: (shard) =>
      Effect.gen(function* () {
        const store = shards.get(shard);
        return store === undefined ? [] : (yield* store.partitions).filter((partition) => isReservedTenantId(partition)).sort();
      }),
    close: (shard) =>
      Effect.gen(function* () {
        const store = shards.get(shard);
        if (store === undefined) return;
        const child = shardScopes.get(shard);
        if (child === undefined) return;
        if (shardsOf(topology.current()).includes(shard)) {
          return yield* new ShardInUse({ shard, reason: "the partition map places ranges on it" });
        }
        for (const move of yield* movement.pending) {
          if (move.from === shard || move.to === shard || shardsOf(move.map).includes(shard)) {
            return yield* new ShardInUse({ shard, reason: `a relocation of ${move.tenant} names it` });
          }
        }
        if ((yield* store.partitionsPage(undefined, 1)).length > 0) {
          return yield* new ShardInUse({ shard, reason: "it still holds a partition" });
        }
        shards.delete(shard);
        shardScopes.delete(shard);
        yield* Scope.close(child, Exit.void);
      }),
  };

  // Routing may already have left a source shard whose cleanup is unfinished.
  // Earlier phases also need target shards not yet named by the current map.
  for (const move of yield* movement.pending) {
    for (const shard of new Set([move.from, move.to, ...shardsOf(move.map)])) {
      if (!shards.has(shard)) yield* openShardInOwnScope(shard);
    }
  }

  /**
   * A tenant's store, never bound to a shard: each operation of the API built
   * over it runs against where the tenant is routed when it starts (see
   * `partitionRouter`), so no handle keeps using a shard a move took it off.
   */
  const crossTenant = yield* crossTenantIndexesOver({
    globalShard,
    shards,
    tenantsOn,
    routed: (partition) => router.routed(partition),
  });

  /**
   * A partition's store whose changes tell the cross-Tenant indexes to read it
   * soon. Only a hint: their sweep finds what this misses.
   */
  /** Moves on every write in this process, so the follower change feed can wait for one. */
  const writes = yield* SubscriptionRef.make(0);
  /** Which partitions were written, for followers on other hosts: a fixed ring, so it costs the same for any number of Tenants. */
  const feed = makeChangeFeed();
  /** Names a partition on the follower feed, unless it is the database's own. The App-scoped partition is data, not the database's own. */
  const touchFeed = (partition: PartitionKey) => {
    if (!isReservedTenantId(partition) || partition === GLOBAL_TENANT) feed.touch(partition);
  };
  const wrote = (partition: PartitionKey) => {
    touchFeed(partition);
    return Effect.andThen(SubscriptionRef.update(writes, (count) => count + 1), crossTenant.touched(partition));
  };
  /** A declaration is news to followers as much as a write is: it moves the count their feed waits on. */
  const announced: TopologyApi = {
    ...topology,
    placement: { ...topology.placement, declare: (...args) => Effect.tap(topology.placement.declare(...args), () => SubscriptionRef.update(writes, (count) => count + 1)) },
    subdivision: { ...topology.subdivision, subdivide: (...args) => Effect.tap(topology.subdivision.subdivide(...args), () => SubscriptionRef.update(writes, (count) => count + 1)) },
  };
  const watched = (store: ObjectStoreApi, partition: PartitionKey): ObjectStoreApi => ({
    ...store,
    get generation() {
      return store.generation;
    },
    transact: (f) => Effect.tap(store.transact(f), () => wrote(partition)),
    events: {
      ...store.events,
      apply: (event) => Effect.tap(store.events.apply(event), () => wrote(partition)),
    },
  });

  const storeFor = (tenant: TenantId): ObjectStoreApi => watched(router.routed(tenant), tenant);

  /** Whether a partition holds anything where routing places it now. */
  const holds = (partition: PartitionKey) =>
    Effect.gen(function* () {
      const store = shards.get(shardOf(partition));
      return store !== undefined && (yield* tenantsOn(store)).includes(partition);
    });

  /**
   * Branch one partition into another, both already checked. Only the target is leased for the whole
   * copy; the source is read a page per call, each routed to wherever it lives then (`seed`), so a move
   * of the source is never held up by its branch.
   */
  /** Targets a branch in this process is copying into now: not cut off, so never resumed under it. */
  const branching = new Set<PartitionKey>();
  const branchPartition = (from: PartitionKey, to: PartitionKey, leave: ReadonlyArray<string>, asOf?: number) =>
    Effect.gen(function* () {
      const target = storeFor(to);
      const seeded = yield* Effect.acquireUseRelease(
        Effect.sync(() => { branching.add(to); }),
        () => target.seed(storeFor(from), { branch: true, leave, ...(asOf === undefined ? {} : { asOf }) }),
        () => Effect.sync(() => { branching.delete(to); }),
      );
      yield* crossTenant.touched(to);
      const cursor = yield* target.events.head;
      return {
        shard: shardOf(to),
        records: seeded.records,
        events: seeded.applied ?? 0,
        ...(cursor === undefined ? {} : { cursor }),
      } satisfies PartitionBranch;
    });

  // The topology store is a store like any other: it takes writes, so it grows
  // like any other, and upkeep that skipped it would leave the one store an
  // operator never thinks about as the one that never gets compacted.
  const everyShard = (): ReadonlyArray<readonly [ShardId, ShardStoreApi]> => [
    [TOPOLOGY_SHARD, topologyShard],
    [GLOBAL_SHARD, globalShard],
    ...shards,
  ];

  /**
   * Run one piece of upkeep on every partition of every shard, one at a time.
   *
   * A tenant's partition is visited only on the shard routing places it on,
   * and under a lease there, so a move never clears a partition upkeep is
   * still working on, and upkeep never writes into one a move has routed away.
   * The topology, the App's own records and their replicas never move.
   */
  const acrossPartitions = <A>(
    run: (store: ObjectStoreApi) => Effect.Effect<A, DbError>,
  ): Effect.Effect<ReadonlyArray<{ readonly shard: ShardId; readonly partition: PartitionKey; readonly result: A }>, DbError> =>
    // The shards are read when the upkeep runs, not when the database is built: a shard opened or closed since
    // (`ShardsApi`) is neither missed nor visited after it has gone.
    Effect.flatMap(wholeDatabaseAvailable, () => Effect.map(
      Effect.forEach(everyShard(), ([shard, store]) =>
        Effect.flatMap(store.partitions, (partitions) =>
          Effect.forEach(partitions, (partition) =>
            Effect.map(
              shards.has(shard) && partition !== GLOBAL_TENANT
                ? router.placed(shard, partition, run)
                : Effect.map(run(store.partition(partition)), Option.some),
              (result) => Option.map(result, (value) => ({ shard, partition, result: value })),
            )))),
      (rows) => rows.flat().flatMap((row) => (Option.isSome(row) ? [row.value] : [])),
    ));

  const maintenance: MaintenanceApi = {
    status: Effect.map(
      acrossPartitions((store) => store.stats),
      (rows) => rows.map(({ shard, partition, result }) => ({
        shard, partition, records: result.records, bytes: result.bytes, compactedTo: result.compactedTo,
      })),
    ),
    compact: (options) =>
      Effect.map(
        acrossPartitions((store) => store.compact(options)),
        (rows) => rows.map(({ shard, partition, result }) => ({ shard, partition, ...result })),
      ),
    reindex: Effect.map(
      acrossPartitions((store) => store.reindexLenses),
      (rows) => rows.map(({ shard, partition, result }) => ({ shard, partition, records: result })),
    ),
    snapshot: Effect.map(
      acrossPartitions((store) => store.snapshot),
      (rows) => rows.map(({ shard, partition, result }) => ({ shard, partition, ...result })),
    ),
    image: (destination) =>
      Effect.flatMap(wholeDatabaseAvailable, () => Effect.forEach(everyShard(), ([shard, store]) =>
        Effect.scoped(Effect.flatMap(destination(shard), (engine) =>
          Effect.map(store.image(engine), (copied) => ({ shard, ...copied }) satisfies ShardImage))))),
    seal: Effect.map(
      acrossPartitions((store) => store.sealPostings),
      (rows) => rows.map(({ shard, partition, result }) => ({ shard, partition, ...result })),
    ),
  };

  /** Wrap only the named reads; router.operations supplies the pin around each returned effect. */
  const onShardNode = <T extends object>(api: T, key: PartitionKey): T => {
    const result = { ...api } as Record<string, unknown>;
    const groups = new Map<string, Record<string, unknown>>();
    const remote = (op: TenantReadOp, input: unknown, local: () => Effect.Effect<unknown, unknown>) =>
      Effect.flatMap(router.pinnedRoute(key), (pin) => {
        if (pin === undefined) return Effect.die(new Error("a Tenant read ran outside its routed operation"));
        const reads = options.remoteReads?.(pin.shard);
        if (reads === undefined || !isShardTenantRead(op, input)) return local();
        // The client validates JSON before encoding; the table preserves each member's concrete effect type.
        return reads.run({ partition: key, routedBy: pin.version, op, input: (input ?? null) as Json | null }).pipe(
          Effect.catchIf((error) => error instanceof TenantRelocated, Effect.die),
        );
      });
    for (const op of TENANT_READ_OPS) {
      const [group, member] = TENANT_READ_MEMBERS[op];
      const original = result[group];
      if (typeof original !== "object" || original === null) continue;
      let copy = groups.get(group);
      if (!copy) {
        copy = { ...original } as Record<string, unknown>;
        groups.set(group, copy);
        result[group] = copy;
      }
      const local = copy[member];
      if (Effect.isEffect(local)) copy[member] = Effect.suspend(() => remote(op, null, () => local as Effect.Effect<unknown, unknown>));
      else if (typeof local === "function") {
        copy[member] = (input: unknown) => Effect.suspend(() => remote(op, input, () => (local as (input: unknown) => Effect.Effect<unknown, unknown>)(input)));
      }
    }
    return result as T;
  };

  const documentsFor_ = (tenant: TenantId): DocumentsApi => {
    const store = storeFor(tenant);
    return router.operations(onShardNode({ documents: documentsFor(store, tenant, schemasFor(store, tenant), cache) }, tenant).documents, tenant);
  };

  /** Partitions a durable entity was sent a message in, in this process: the entity runner looks at them at once. */
  const entityWakes = yield* PubSub.sliding<EntityWake>(1024);
  /** Listeners told, in this process, that a Tenant committed outbox messages: a delivery duty reads at once. */
  const outboxListeners = new Set<(tenant: TenantId) => void>();
  const outboxCommitted = (tenant: TenantId) => {
    for (const listener of outboxListeners) listener(tenant);
  };
  /**
   * A transaction told what its body staged, so what follows a commit follows only a transaction that wrote: a body
   * that staged nothing commits nothing. A staging seen in an attempt that then conflicted is a spurious hint, never a
   * missed one.
   */
  const transactingAfter = (
    documents: DocumentsApi,
    after: (staged: { readonly wrote: boolean; readonly emitted: boolean }) => Effect.Effect<void>,
  ): DocumentsApi["transaction"] => (body, options) =>
    Effect.suspend(() => {
      const staged = { wrote: false, emitted: false };
      return Effect.tap(
        documents.transaction((tx) => body({
          ...tx,
          insert: (input) => { staged.wrote = true; return tx.insert(input); },
          update: (input) => { staged.wrote = true; return tx.update(input); },
          delete: (input) => { staged.wrote = true; return tx.delete(input); },
          emit: (message) => { staged.emitted = true; return tx.emit(message); },
        }), options),
        () => after(staged),
      );
    });

  /** A write that emits is followed by a notice; the notice is a hint, never the only way to find a message. */
  const announcing = (documents: DocumentsApi, tenant: TenantId): DocumentsApi => ({
    ...documents,
    write: (input) => Effect.tap(documents.write(input), () =>
      Effect.sync(() => { if ((input.emit?.length ?? 0) > 0) outboxCommitted(tenant); })),
    transaction: transactingAfter(documents, (staged) =>
      Effect.sync(() => { if (staged.emitted) outboxCommitted(tenant); })),
  });

  const tenantApiOver = (store: ObjectStoreApi, tenant: TenantId, sharedStore: ObjectStoreApi): TenantApi => {
    const events = domainEventsFor(store, tenant);
    const records = schemasFor(store, tenant);
    const projections = projectionsFor(store, events, tenant);
    const documents = announcing(documentsFor(store, tenant, records, cache), tenant);
    const schemas = activationFor(store, tenant, records, documents);
    const aggregates = aggregatesFor(store, documents, tenant);
    const timeSeries = timeSeriesFor(store, events, tenant);
    // The App's replicated collections as they sit on *this* shard, in the
    // partition of the tenant that owns them. Same shard, so no second store is
    // opened.
    const shared = documentsFor(sharedStore, GLOBAL_TENANT, schemasFor(sharedStore, GLOBAL_TENANT));
    return {
      documents,
      kv: keyValueFor(store, tenant, documents, events),
      events,
      projections,
      aggregates,
      imports: importsFor(documents, schemas),
      schemas,
      timeSeries,
      backups: backupsFor(store, tenant),
      outbox: outboxFor(store, documents),
      entities: entitiesFor(store, documents, tenant, (at) => Effect.asVoid(PubSub.publish(entityWakes, { partition: tenant, at }))),
      migrations: migrationsFor(documents, schemas, tenant),
      systemViews: systemViewsFor({ documents, events, schemas, projections, timeSeries }),
      shared,
    };
  };

  const replication = replicationOver({
    globalStore,
    shards,
    placement: topology.placement,
  });

  /**
   * Carry what a write changed to the replicas, by identity.
   *
   * A refresh has to compare whole states because nothing tells it what moved.
   * A write knows, so it pays one record per shard rather than the collection
   * per shard — which is what makes doing this on every write affordable at
   * all. Dies rather than reports: `DocumentsApi` has no channel for a
   * replication failure, and a copy silently left behind would be worse.
   */
  const propagating = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    changed: (result: A) => ReadonlyArray<ObjectIdentity>,
  ): Effect.Effect<A, E, R> =>
    Effect.tap(effect, (result) =>
      Effect.forEach(
        changed(result),
        (identity) => Effect.orDie(replication.propagate(identity)),
        { discard: true },
      ));

  /**
   * Re-level every replica after a change that is not one record's.
   *
   * An index, an analyzer or an embedding rewrites the manifest of every
   * document in the collection, so there is no single identity to carry. These
   * are rare next to writing a document, which is why the expensive answer is
   * the right one here and the wrong one there.
   */
  const relevelling = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.tap(effect, () => Effect.orDie(replication.refresh));

  const writtenIdentities = (
    written: ReadonlyArray<DocumentWritten>,
  ): ReadonlyArray<ObjectIdentity> =>
    written.map((entry) =>
      entry._tag === "Deleted"
        ? replication.documentIdentity(entry.collection, entry.id)
        : replication.documentIdentity(entry.document.collection, entry.document.id));

  const globalBase = tenantApiOver(watched(globalStore, GLOBAL_TENANT), GLOBAL_TENANT, globalStore);
  const globalDocuments: DocumentsApi = {
    ...globalBase.documents,

    // One document changed: carry that document.
    insert: (input) =>
      propagating(globalBase.documents.insert(input), (document) => [
        replication.documentIdentity(document.collection, document.id),
      ]),
    update: (input) =>
      propagating(globalBase.documents.update(input), (document) => [
        replication.documentIdentity(document.collection, document.id),
      ]),
    delete: (input) =>
      propagating(globalBase.documents.delete(input), () => [
        replication.documentIdentity(input.collection, input.id),
      ]),
    // A compacted snapshot refreshes the replicas once all its targets exist.
    write: (input) => (input as CarrySnapshotInput)[CARRY_SNAPSHOT] !== undefined
      ? globalBase.documents.write(input)
      : propagating(globalBase.documents.write(input), writtenIdentities),

    // A transaction names no change in advance, so what it wrote is found by re-levelling the replicas.
    transaction: transactingAfter(globalBase.documents, (staged) =>
      staged.wrote || staged.emitted ? Effect.orDie(replication.refresh) : Effect.void),

    // The collection itself changed, or every document in it did.
    rewrite: (input) => relevelling(globalBase.documents.rewrite(input)),
    createIndex: (input) => relevelling(globalBase.documents.createIndex(input)),
    dropIndex: (input) => relevelling(globalBase.documents.dropIndex(input)),
    addCheck: (input) => relevelling(globalBase.documents.addCheck(input)),
    dropCheck: (input) => relevelling(globalBase.documents.dropCheck(input)),
    addReference: (input) => relevelling(globalBase.documents.addReference(input)),
    dropReference: (input) => relevelling(globalBase.documents.dropReference(input)),
    analyze: (input) => relevelling(globalBase.documents.analyze(input)),
    embed: (input) => relevelling(globalBase.documents.embed(input)),
    rebuildVectorIndex: (input) => relevelling(globalBase.documents.rebuildVectorIndex(input)),
    dropVectorIndex: (input) => relevelling(globalBase.documents.dropVectorIndex(input)),

    // Catalogued before it is written. A catalog entry naming a collection that
    // does not exist yet routes nothing, while a collection missing from the
    // catalog would be App-scoped data the operator index never names — and the
    // two stores cannot commit together. A name the collection API would reject
    // never reaches the catalog, so the only failures left here are a corrupt
    // one.
    //
    // Only an undeclared name is claimed as `global`. Declaring a class first
    // and creating the collection second is how a `replicated` one is made, and
    // a create that insisted on `global` would refuse it.
    createCollection: (input) =>
      propagating(
        // A replica holds the App's records under the App's own identifiers,
        // so an edge between two replicated collections names the same record
        // on every shard. An edge to anything else would name nothing on a
        // shard, so a replicated collection may only declare edges to
        // replicated collections — its own included. Refused where the edge is
        // declared rather than where it is first written: this is the only way
        // a collection ever gains edges, and a class does not change once it is
        // claimed, which is what leaves the checks in `replication` as
        // assertions.
        (input.edges ?? []).some((edge) =>
          edge.collection !== input.name && topology.placement.classOf(edge.collection) !== "replicated")
          && topology.placement.classOf(input.name) === "replicated"
          ? new InvalidConstraint({
              collection: input.name,
              name: (input.edges ?? []).find((edge) =>
                edge.collection !== input.name && topology.placement.classOf(edge.collection) !== "replicated")!.name,
              reason:
                "a replicated collection's edges must name replicated collections: a replica holds no other records",
            })
          : isValidCollectionName(input.name)
              && topology.placement.classOf(input.name) === "partitioned"
            ? Effect.flatMap(
                Effect.orDie(topology.placement.declare(input.name, "global")),
                () => globalBase.documents.createCollection(input),
              )
            : globalBase.documents.createCollection(input),
        (collection) => [replication.collectionIdentity(collection.name)],
      ),
  };

  const globalApi: TenantApi = { ...globalBase, documents: globalDocuments };

  // A rebuild or reindex cut off by a crash leaves its partition refusing reads
  // and writes until it is finished. Opening is the one moment every shard is
  // open and nothing else writes, so it finishes them before anything reads.
  for (const [, shard] of everyShard()) {
    for (const partition of yield* shard.partitions) {
      yield* shard.partition(partition).resumeMaintenance;
    }
  }

  // Finish an interrupted removal on each shard before resuming branches.
  const recoverRemovals = (shardId: ShardId, shard: ShardStoreApi) => Effect.gen(function* () {
    for (const partition of yield* shard.partitions) {
      const fenced = yield* shard.partition(partition).writable.pipe(
        Effect.as(false),
        Effect.catchTag("TenantMoving", (moving) => Effect.succeed(moving.to === REMOVED)),
        Effect.catchCause(() => Effect.succeed(false)),
      );
      if (!fenced) continue;
      const records = yield* shard.drop(partition);
      yield* Effect.logInfo(`Finished removing "${partition}" from shard "${shardId}" (${records} records)`);
    }
  });
  for (const [shardId, shard] of shards) yield* recoverRemovals(shardId, shard);

  // A branch cut off by a crash leaves its target refusing every read and write.
  // It is started over here, from the source its lineage names and leaving
  // behind what it was leaving. A target whose source has gone can never be
  // finished; nothing could ever read it, so it is removed. One that meets a
  // pending relocation waits for it: finishing the relocation (`movement.resume`
  // or a rebalance) runs this pass again. The database opens regardless.
  const resumeBranches = Effect.gen(function* () {
    let waiting = 0;
    for (const [shardId, shard] of shards) {
      for (const partition of yield* shard.partitions) {
        if (shardOf(partition) !== shardId) continue;
        const stats = yield* shard.partition(partition).stats;
        const from = stats.lineage?.[0]?.partition;
        if (!stats.seeding || from === undefined || branching.has(partition)) continue;
        yield* Effect.gen(function* () {
          if ((yield* movement.pending).length > 0) {
            waiting += 1;
            return yield* Effect.logWarning(`Branch of "${from}" into "${partition}" waits for the pending relocation to finish`);
          }
          if (unavailable.has(shardOf(from))) {
            waiting += 1;
            return yield* Effect.logWarning(`Branch of "${from}" into "${partition}" waits for its source shard to reopen`);
          }
          if (!(yield* holds(from))) {
            const records = yield* shard.drop(partition);
            return yield* Effect.logWarning(`Branch of "${from}" into "${partition}" removed unfinished: "${from}" holds nothing (${records} records)`);
          }
          yield* branchPartition(from, partition, stats.leaving ?? [], stats.asOf);
        }).pipe(Effect.catchCause((cause) =>
          Effect.logWarning(`Branch of "${from}" into "${partition}" not resumed`, cause)));
      }
    }
    return waiting;
  });
  yield* resumeBranches;

  // A shard that joined while the database was closed, or one left behind by an
  // interrupted pass, holds a stale copy until something levels it. Opening is
  // the one moment every shard is known to be reachable.
  yield* replication.refresh;

  // Last, so its first pass reads shards nothing is still finishing.
  if (options.crossTenantRefresh !== false) {
    yield* Effect.forkScoped(crossTenant.background(options.crossTenantRefresh));
  }

  /** A partition's handle, routed like any operation: the Tenant itself, or one part under its part key. */
  const handleOf = (key: TenantId) =>
    router.operations(onShardNode(tenantApiOver(storeFor(key), key, router.routed(GLOBAL_TENANT, key)), key), key);

  // Resume interrupted schema activations after branches have been recovered.
  const recoverSchemas = (shardId: ShardId, shard: ShardStoreApi) => Effect.gen(function* () {
    for (const partition of yield* tenantsOn(shard)) {
      if (shardOf(partition) !== shardId) continue;
      if ((yield* shard.partition(partition).stats).seeding) continue;
      yield* handleOf(partition).schemas.resumeActivations;
    }
  });
  for (const [shardId, shard] of shards) yield* recoverSchemas(shardId, shard);

  // A shard that was not answering at open is tried again, with a bounded pause, until it opens.
  if (unavailable.size > 0) {
    const reopen = Effect.gen(function* () {
      while (unavailable.size > 0) {
        yield* Effect.sleep(OFFLINE_SHARD_RETRY);
        for (const shard of [...unavailable.keys()]) {
          const opened = yield* Effect.result(openShardInOwnScope(shard));
          if (opened._tag === "Failure") continue;
          const store = shards.get(shard)!;
          for (const partition of yield* Effect.orDie(store.partitions)) yield* Effect.orDie(store.partition(partition).resumeMaintenance);
          yield* Effect.orDie(recoverRemovals(shard, store));
          unavailable.delete(shard);
          yield* Effect.orDie(resumeBranches);
          for (const [id, holder] of shards) yield* Effect.orDie(recoverSchemas(id, holder));
          yield* Effect.logInfo(`Shard "${shard}" on another Node is available again.`);
        }
      }
    });
    yield* Effect.forkIn(reopen, databaseScope);
  }

  const partitions = Effect.gen(function* () {
    yield* wholeDatabaseAvailable;
    const found = new Set<TenantId>();
    for (const store of shards.values()) {
      for (const partition of yield* tenantsOn(store)) found.add(partition);
    }
    return [...found].sort();
  });

  /**
   * The partitions a page at a time: the App-scoped partition first, then shard by shard in id order and key order
   * within each; `after` is the last one the previous page ended at. A follower copies every partition, a plugin's
   * private one included, because a standby is a copy and not an App client; the other reserved partitions are the
   * database's own. Nothing is held between pages.
   */
  const partitionsPage = (after: string | undefined, limit: number) =>
    Effect.gen(function* () {
      yield* wholeDatabaseAvailable;
      const ids = [...shards.keys()].sort();
      let index = 0;
      let last: PartitionKey | undefined;
      if (after !== undefined) {
        const at = after.indexOf("\u0001");
        index = Number(after.slice(0, at));
        last = after.slice(at + 1);
        if (at < 0 || !Number.isSafeInteger(index) || index < 0) return { partitions: [] as PartitionKey[] };
      }
      const out: PartitionKey[] = after === undefined ? [GLOBAL_TENANT] : [];
      if (after === undefined && limit === 1) return { partitions: out, next: "0\u0001" };
      for (; index < ids.length; index++, last = undefined) {
        const shard = shards.get(ids[index]!)!;
        for (;;) {
          const raw = yield* shard.partitionsPage(last, Math.max(8, limit - out.length));
          if (raw.length === 0) break;
          for (const partition of raw) {
            last = partition;
            if (!isReservedTenantId(partition)) out.push(partition);
            if (out.length >= limit) return { partitions: out, next: `${index}\u0001${partition}` };
          }
        }
      }
      return { partitions: out };
    });

  const followers = yield* followersOver({
    routed: (partition) => partition === GLOBAL_TENANT ? globalStore : router.routed(partition),
    partitionsPage,
    feed,
    shardFor: (partition) => partition === GLOBAL_TENANT ? globalShard : shards.get(shardOf(partition))!,
    // What a follower applied here is news to this node's own followers too (a chain of followers), as much as a write is.
    changed: (partition) => Effect.andThen(Effect.sync(() => touchFeed(partition)), crossTenant.touched(partition)),
    remove: (partition) => Effect.gen(function* () {
      const shard = shardOf(partition);
      yield* storeFor(partition).fence({ from: shard, to: REMOVED });
      yield* router.drained(shard, partition, drainTimeout).pipe(
        Effect.tapError(() => storeFor(partition).liftFence({ from: shard, to: REMOVED })));
      yield* shards.get(shard)!.drop(partition);
    }),
    writes,
    declarations: {
      current: () => ({ placements: topology.placement.current(), subdivisions: topology.subdivision.current() }),
      declare: (wanted) => Effect.gen(function* () {
        const contradiction = (what: string) => Effect.die(new Error(`This copy contradicts its leader's declarations: ${what}. Nothing but following declares on a follower (placements v${topology.placement.current().version} here, v${wanted.placements.version} there; divisions v${topology.subdivision.current().version} here, v${wanted.subdivisions.version} there).`));
        for (const [collection, placement] of Object.entries(topology.placement.current().collections)) {
          if (wanted.placements.collections[collection] === undefined) return yield* contradiction(`${collection} is declared ${placement} here and not at all there`);
        }
        for (const [collection, placement] of Object.entries(wanted.placements.collections)) {
          if (topology.placement.classOf(collection) !== placement) yield* announced.placement.declare(collection, placement);
        }
        for (const tenant of Object.keys(topology.subdivision.current().tenants)) {
          if (wanted.subdivisions.tenants[tenant] === undefined) return yield* contradiction(`${tenant} is divided here and not there`);
        }
        for (const [tenant, parts] of Object.entries(wanted.subdivisions.tenants)) {
          const held = topology.subdivision.partsOf(tenant);
          if (held === undefined) yield* announced.subdivision.subdivide(tenant, parts);
          else if (held.join("\u0000") !== parts.join("\u0000")) return yield* contradiction(`${tenant} is divided into ${held.join(",")} here and ${parts.join(",")} there`);
        }
      }).pipe(Effect.orDie),
    },
  });

  /** The whole database as one lease subject: a gate installed on every shard, and no single log head. */
  const wholeDatabase = (scope: string) => ({
    partition: scope,
    guard: (gate: Effect.Effect<void, DbError> | undefined) => Effect.forEach([...shards.values()], (shard) => shard.guardShard(gate), { discard: true }),
    stats: Effect.succeed({ head: 0 }),
  });

  /** Follow the whole-database lease's writer: every partition of each writer found, by its feed. */
  const followingDatabase = (input: Pick<DatabaseLeaseFollow, "scope" | "leases" | "owner" | "leaderFor" | "name" | "timeoutMillis" | "pollMillis">): Effect.Effect<never> =>
    followWriter<DatabaseLeader>({
      leases: input.leases, partition: input.scope, owner: input.owner, leaderFor: input.leaderFor,
      ...(input.pollMillis === undefined ? {} : { pollMillis: input.pollMillis }),
      follow: (leader) => followers.followAll(leader, {
        name: input.name ?? input.owner,
        ...(input.timeoutMillis === undefined ? {} : { timeoutMillis: input.timeoutMillis }),
      }),
    });

  /** Follow the lease's writer: each writer found is read through `followers.follow`, with its wakeups and acknowledgments. */
  const followingWriter = (input: WriterLeaseFollow): Effect.Effect<never> =>
    followWriter<WriterLeader>({
      leases: input.leases, partition: input.partition, owner: input.owner, leaderFor: input.leaderFor,
      ...(input.pollMillis === undefined ? {} : { pollMillis: input.pollMillis }),
      follow: (leader) => followers.follow(leader.source, {
        partition: input.partition, interval: input.interval,
        ...(leader.wakeups === undefined ? {} : { wakeups: leader.wakeups }),
        ...(leader.acknowledgments === undefined ? {} : { acknowledgments: leader.acknowledgments }),
      }),
    });

  const shardLeaderFor = (shard: ShardId) => shardLeader({
    shard, followers, shardOf,
    placementsOf: () => topology.current().placements
      .filter((placement) => placement.shard === shard)
      .map(({ from, to }) => `${from}:${to}`).join(","),
    store: () => shards.get(shard),
    routed: (partition) => router.routed(partition),
  });
  const replicas = shardReplicasOver({
    scope: databaseScope,
    ...(options.openReplica === undefined ? {} : { openReplica: options.openReplica }),
    leaderFor: shardLeaderFor,
  });
  const shardOperations = shardPlacementOver({
    topologyStore,
    replicas,
    topology,
    movement,
    shards: shardsApi,
    host: options.shardPlacement,
    scope: databaseScope,
    probe: (shard) => {
      const store = shards.get(shard);
      return store === undefined
        ? Effect.die(new Error(`Shard ${shard} is not open.`))
        : Effect.asVoid(store.partitionsPage(undefined, 1));
    },
  });

  const api = {
    get partitionMap() {
      return topology.current();
    },
    maintenance,
    followers,
    shardLeaderFor,
    writerLeases: {
      hold: (input) => Effect.gen(function* () {
        const acknowledged = input.acknowledged ?? highestAcknowledged(followers, input.partition);
        return yield* holdWriter({ ...input, store: storeFor(input.partition), acknowledged });
      }),
      standby: (input) => Effect.gen(function* () {
        const acknowledged = input.acknowledged ?? highestAcknowledged(followers, input.partition);
        return yield* standbyFor({
          ...input, store: storeFor(input.partition), acknowledged,
          follow: followingWriter(input),
        });
      }),
      follow: (input) => followingWriter(input),
      holdDatabase: (input) => holdWriter({ ...input, store: wholeDatabase(input.scope) }),
      // The replicated copies are derived, not followed: rebuilt from the App-scoped data the standby holds before it writes.
      standbyDatabase: (input) => standbyFor({ ...input, store: wholeDatabase(input.scope), follow: followingDatabase(input) }).pipe(
        Effect.tap(() => Effect.orDie(replication.refresh))),
      followDatabase: (input) => followingDatabase(input),
      startDatabase: (input) => Effect.gen(function* () {
        const lease = yield* startWriter(input.leases, { scope: input.scope, owner: input.owner, ttlMillis: input.ttlMillis, standby: input.standby, ...(input.endpoint === undefined ? {} : { endpoint: input.endpoint }) });
        return yield* holdWriter({ ...input, lease, store: wholeDatabase(input.scope) });
      }),
    },
    entities: {
      serve: (options) => serveEntities({ partitions, entities: (partition) => handleOf(partition).entities, wakes: entityWakes, options }),
      handlersChanged: Effect.asVoid(PubSub.publish(entityWakes, { all: true })),
    },
    outbox: {
      watch: (listener) => {
        outboxListeners.add(listener);
        return () => { outboxListeners.delete(listener); };
      },
    },
    replication,
    scatter: scatterOver({ shards, tenantsOn, shardOf, documentsFor: documentsFor_, complete: Effect.orDie(wholeDatabaseAvailable) }),
    crossTenantIndexes: crossTenant.api,
    shards: shardsApi,
    shardPlacement: shardOperations.api,
    // Finishing a relocation lets a branch that was waiting for it be finished too.
    movement: {
      ...movement,
      resume: Effect.tap(movement.resume, () => resumeBranches),
      rebalance: (next, rebalanceOptions) => Effect.tap(movement.rebalance(next, rebalanceOptions), () => resumeBranches),
    },
    topology: announced,
    shardOf,
    partitions,
    tenants: Effect.map(partitions, (keys) => [...new Set(keys.map(tenantOfPartition))].sort()),
    exportPage: (tenant, input) =>
      Effect.suspend(() => {
        const parts = topology.subdivision.partsOf(tenant);
        if (parts === undefined) return handleOf(tenant).backups.exportPage(input);
        return exportDividedPage(tenant, parts, input ?? {}, (part, cursor, limit) =>
          Effect.suspend(() => handleOf(partitionKeyFor(tenant, part)).backups.exportPage({ ...(cursor === undefined ? {} : { cursor }), limit })));
      }),
    branchTenant: (tenant, into, branchOptions) =>
      Effect.gen(function* () {
        const refuse = (reason: string) => new TenantNotBranchable({ tenant, into, reason });
        for (const name of [tenant, into]) {
          if (isReservedTenantId(name) || name === GLOBAL_TENANT) return yield* refuse(`"${name}" is reserved`);
          if (name.startsWith(SERVICE_TENANT_PREFIX)) return yield* refuse(`"${name}" belongs to a plugin`);
          // A name with the separator would be some divided Tenant's part.
          if (name.includes(PART_SEPARATOR)) return yield* refuse(`"${name}" names a part; branch the Tenant it belongs to`);
        }
        if (tenant === into) return yield* refuse("a Tenant cannot be branched into itself");
        const outbox = branchOptions?.outbox ?? "leave";
        if (outbox !== "leave" && outbox !== "copy") return yield* refuse(`outbox must be "leave" or "copy", not "${String(outbox)}"`);
        if (branchOptions?.asOf !== undefined && branchOptions.asOfTime !== undefined) return yield* refuse("give asOf or asOfTime, not both");
        const asOfTime = branchOptions?.asOfTime === undefined ? undefined : Date.parse(branchOptions.asOfTime);
        if (asOfTime !== undefined && !Number.isFinite(asOfTime)) return yield* refuse(`asOfTime "${branchOptions?.asOfTime}" is not an ISO 8601 time`);
        /** Where a partition's branch is to be as of: its present unless asked otherwise. */
        const pointIn = (key: PartitionKey) =>
          branchOptions?.asOf !== undefined ? Effect.map(storeFor(key).recoveryPoint({ cursor: branchOptions.asOf }), (at): number | undefined => at)
            : asOfTime !== undefined ? Effect.map(storeFor(key).recoveryPoint({ time: asOfTime }), (at): number | undefined => at)
              : Effect.succeed(undefined);
        const compacted = (key: PartitionKey) => (error: { readonly compactedTo: number }) =>
          Effect.fail(refuse(`"${key}" has compacted its log to position ${error.compactedTo} and holds no snapshot reaching that far back; its recovery window starts later (take snapshots to keep one)`));
        const leave = outbox === "leave" ? [OUTBOX_NAMESPACE] : [];
        if ((yield* movement.pending).length > 0) return yield* refuse("a relocation is pending");
        const occupied = () => refuse(`"${into}" already holds data`);
        const parts = topology.subdivision.partsOf(tenant);
        const intoParts = topology.subdivision.partsOf(into);

        if (parts === undefined) {
          if (intoParts !== undefined) return yield* refuse(`"${into}" is divided into parts and "${tenant}" is not`);
          if (!(yield* holds(tenant))) return yield* refuse(`"${tenant}" holds nothing`);
          const asOf = yield* pointIn(tenant);
          const made = yield* branchPartition(tenant, into, leave, asOf).pipe(
            Effect.catchTag("TenantNotEmpty", () => Effect.fail(occupied())),
            Effect.catchTag("LogCompacted", compacted(tenant)),
          );
          return { tenant, into, ...made } satisfies TenantBranch;
        }

        // Divided: `into` is divided the same way, and each part is branched into its counterpart.
        if (branchOptions?.asOf !== undefined) return yield* refuse(`"${tenant}" is divided, and a cursor names one part; use asOfTime`);
        const held: string[] = [];
        for (const part of parts) if (yield* holds(partitionKeyFor(tenant, part))) held.push(part);
        if (held.length === 0) return yield* refuse(`"${tenant}" holds nothing`);
        if (intoParts === undefined) {
          if (yield* holds(into)) return yield* occupied();
          yield* topology.subdivision.subdivide(into, parts).pipe(
            Effect.catchTag("SubdivisionInvalid", (invalid) => Effect.fail(refuse(invalid.reason))),
          );
        } else if (intoParts.length !== parts.length || intoParts.some((part, at) => part !== parts[at])) {
          return yield* refuse(`"${into}" is divided into ${intoParts.join(", ")}, not ${parts.join(", ")}`);
        }
        const made: Array<PartitionBranch & { readonly part: string }> = [];
        for (const part of held) {
          const from = partitionKeyFor(tenant, part);
          const to = partitionKeyFor(into, part);
          // Finished by an earlier call cut off before every part was: not copied again.
          const stats = yield* storeFor(to).stats;
          if (!stats.seeding && stats.lineage?.[0]?.partition === from) continue;
          const asOf = yield* pointIn(from);
          made.push({
            part,
            ...(yield* branchPartition(from, to, leave, asOf).pipe(
              Effect.catchTag("TenantNotEmpty", () => Effect.fail(refuse(`part "${part}" of "${into}" already holds data`))),
              Effect.catchTag("LogCompacted", compacted(from)),
            )),
          });
        }
        if (made.length === 0) return yield* occupied();
        return {
          tenant,
          into,
          records: made.reduce((sum, entry) => sum + entry.records, 0),
          events: made.reduce((sum, entry) => sum + entry.events, 0),
          parts: made,
        } satisfies TenantBranch;
      }),
    branchedFrom: (tenant) =>
      Effect.gen(function* () {
        for (const part of topology.subdivision.partsOf(tenant) ?? [undefined]) {
          const key = part === undefined ? tenant : partitionKeyFor(tenant, part);
          if (!(yield* holds(key))) continue;
          const origin = (yield* storeFor(key).stats).lineage?.[0]?.partition;
          return origin === undefined ? undefined : tenantOfPartition(origin);
        }
        return undefined;
      }),
    mergeBranch: (branch, mergeOptions) =>
      Effect.gen(function* () {
        const refuse = (reason: string, into = mergeOptions?.into ?? "") => new BranchNotMergeable({ branch, into, reason });
        if (isReservedTenantId(branch) || branch === GLOBAL_TENANT || branch.startsWith(SERVICE_TENANT_PREFIX) || branch.includes(PART_SEPARATOR)) {
          return yield* refuse(`"${branch}" is not a Tenant a merge can start from`);
        }
        const parts = topology.subdivision.partsOf(branch);
        const keys = (parts ?? [undefined]).map((part) => ({ part, key: part === undefined ? branch : partitionKeyFor(branch, part) }));
        const plans: Array<{ readonly part: string | undefined; readonly key: PartitionKey; readonly from: PartitionKey; readonly incarnation: string; readonly branchPoint: number }> = [];
        for (const { part, key } of keys) {
          if (!(yield* holds(key))) continue;
          const stats = yield* storeFor(key).stats;
          if (stats.seeding) return yield* refuse(`"${key}" is still being branched`);
          const origin = stats.lineage?.[0];
          if (origin === undefined) return yield* refuse(`"${key}" was not branched from anything`);
          plans.push({ part, key, from: origin.partition, incarnation: origin.incarnation, branchPoint: origin.upTo });
        }
        if (plans.length === 0) return yield* refuse(`"${branch}" holds nothing`);
        const into = tenantOfPartition(plans[0]!.from);
        if (plans.some((plan) => tenantOfPartition(plan.from) !== into)) return yield* refuse("its parts were branched from different Tenants", into);
        if (mergeOptions?.into !== undefined && mergeOptions.into !== into) return yield* refuse(`it was branched from "${into}", not "${mergeOptions.into}"`, into);
        if ((yield* movement.pending).length > 0) return yield* refuse("a relocation is pending", into);
        const run = (dryRun: boolean) => Effect.forEach(plans, (plan) => Effect.gen(function* () {
          if (!(yield* holds(plan.from))) return yield* refuse(`"${plan.from}" holds nothing any more`, into);
          return yield* mergePartition({
            branch: { store: storeFor(plan.key), documents: handleOf(plan.key).documents },
            source: { store: storeFor(plan.from), documents: handleOf(plan.from).documents },
            branchPoint: plan.branchPoint,
            incarnation: plan.incarnation,
            resolve: mergeOptions?.resolve ?? [],
            dryRun,
            ...(plan.part === undefined ? {} : { part: plan.part }),
            refuse: (reason) => refuse(reason, into),
          });
        }));
        // Every part is planned before any is written, so a conflict in one leaves them all as they were.
        let merged = yield* run(true);
        const settled = merged.every((entry) => entry.settled);
        if (settled && mergeOptions?.dryRun !== true) merged = yield* run(false);
        if (settled && mergeOptions?.dryRun !== true) yield* Effect.forEach(plans, (plan) => crossTenant.touched(plan.from), { discard: true });
        return {
          branch, into, dryRun: mergeOptions?.dryRun === true, merged: settled && mergeOptions?.dryRun !== true,
          writes: merged.reduce((sum, entry) => sum + entry.writes, 0),
          deletes: merged.reduce((sum, entry) => sum + entry.deletes, 0),
          conflictCount: merged.reduce((sum, entry) => sum + entry.conflictCount, 0),
          partitions: merged.map(({ settled: _settled, ...entry }) => entry),
        } satisfies BranchMerge;
      }),
    recoveryWindow: (tenant) =>
      Effect.gen(function* () {
        if (isReservedTenantId(tenant) || tenant === GLOBAL_TENANT) return yield* new TenantNotBranchable({ tenant, into: tenant, reason: `"${tenant}" is reserved` });
        const parts = topology.subdivision.partsOf(tenant);
        const partitions: Array<RecoveryWindow["partitions"][number]> = [];
        for (const part of parts ?? [undefined]) {
          const store = storeFor(part === undefined ? tenant : partitionKeyFor(tenant, part));
          const stats = yield* store.stats;
          // A compacted log still reaches back to its snapshot, which compaction never cuts past.
          const snapshotAt = stats.compactedTo === 0 ? 0 : yield* store.snapshotAt;
          const earliest = stats.compactedTo === 0 ? 0 : snapshotAt >= stats.compactedTo ? snapshotAt : stats.head;
          const first = stats.head === 0 ? undefined : [...(yield* Stream.runCollect(store.events.read({ limit: 1 })))][0];
          const head = yield* store.events.head;
          const last = head === undefined ? undefined : [...(yield* Stream.runCollect(store.events.read({ from: head, limit: 1 })))][0];
          partitions.push({
            ...(part === undefined ? {} : { part }),
            earliest, latest: stats.head, compactedTo: stats.compactedTo,
            ...(earliest < stats.head && first !== undefined ? { earliestAt: first.at } : last === undefined ? {} : { earliestAt: last.at }),
            ...(last === undefined ? {} : { latestAt: last.at }),
          });
        }
        return { tenant, partitions } satisfies RecoveryWindow;
      }),
    dropTenant: (tenant) =>
      Effect.gen(function* () {
        if (isReservedTenantId(tenant) || tenant === GLOBAL_TENANT) return yield* new TenantNotDroppable({ tenant, reason: "it is reserved" });
        if ((yield* movement.pending).length > 0) return yield* new TenantNotDroppable({ tenant, reason: "a relocation is pending" });
        const parts = topology.subdivision.partsOf(tenant);
        const targets: Array<{ readonly part?: string; readonly key: TenantId; readonly shard: ShardId }> = [];
        for (const part of parts ?? [undefined]) {
          const key = part === undefined ? tenant : partitionKeyFor(tenant, part);
          const shard = shardOf(key);
          const held = shards.get(shard);
          if (held !== undefined && (yield* tenantsOn(held)).includes(key)) targets.push({ ...(part === undefined ? {} : { part }), key, shard });
        }
        if (targets.length === 0) return yield* new TenantNotDroppable({ tenant, reason: "it holds nothing" });
        // Refuse every change first, then wait out what is running, then remove: nothing can land after the removal began.
        for (const target of targets) yield* storeFor(target.key).fence({ from: target.shard, to: REMOVED });
        yield* Effect.forEach(targets, (target) => router.drained(target.shard, target.key, drainTimeout), { discard: true }).pipe(
          // Nothing was removed yet: the Tenant is given back as it was rather than left refusing changes.
          Effect.tapError(() => Effect.forEach(targets, (target) =>
            storeFor(target.key).liftFence({ from: target.shard, to: REMOVED }), { discard: true })),
        );
        const removed: Array<{ readonly part?: string; readonly shard: ShardId; readonly records: number }> = [];
        for (const target of targets) {
          removed.push({ ...(target.part === undefined ? {} : { part: target.part }), shard: target.shard, records: yield* shards.get(target.shard)!.drop(target.key) });
        }
        // Followers learn of a removal the way they learn of a write: the feed names it, and they ask the leader.
        for (const target of targets) touchFeed(target.key);
        yield* SubscriptionRef.update(writes, (count) => count + 1);
        const records = removed.reduce((sum, entry) => sum + entry.records, 0);
        if (parts === undefined) return { tenant, shard: removed[0]!.shard, records } satisfies TenantRemoval;
        return { tenant, records, parts: removed.map(({ part, shard, records }) => ({ part: part!, shard, records })) } satisfies TenantRemoval;
      }),
    global: globalApi,
    workflowEngine: databaseWorkflowEngine(globalStore),
    workflowExecutions: (limit) => workflowExecutions(globalStore, limit),
    forTenant: (tenant) => {
      // Returning one part's handle would answer questions about a fraction of
      // the tenant as though they were about all of it — the quiet wrong answer
      // this whole design exists to avoid. Naming a part is the only honest way
      // in, so it is required rather than defaulted.
      const parts = topology.subdivision.partsOf(tenant);
      // Synchronous, so refused by throwing — a typed error, which the HTTP
      // routes answer as a bad request naming the parts.
      if (parts !== undefined) throw new TenantDivided({ tenant, parts });
      return router.operations(onShardNode(tenantApiOver(storeFor(tenant), tenant, router.routed(GLOBAL_TENANT, tenant)), tenant), tenant);
    },
    forPart: (tenant, part) => {
      const parts = topology.subdivision.partsOf(tenant);
      if (parts === undefined || !parts.includes(part)) throw new UnknownPart({ tenant, part, parts: parts ?? [] });
      const key = partitionKeyFor(tenant, part);
      return router.operations(onShardNode(tenantApiOver(storeFor(key), key, router.routed(GLOBAL_TENANT, key)), key), key);
    },
  } satisfies DatabaseApi;
  // An unfinished shard operation carries on in the background, now that everything it uses exists.
  if (options.shardPlacement !== undefined) yield* replicas.resume(yield* options.shardPlacement.replicas);
  yield* shardOperations.resume;
  return api;
});
import { aggregatesFor, type AggregatesApi } from "./aggregates.js";
import { importsFor, type ImportsApi } from "./imports.js";
import { mergePartition, type BranchMerge, type MergeOptions } from "./branch-merge.js";
import { databaseWorkflowEngine, workflowExecutions, type DatabaseWorkflowEngine, type WorkflowExecutionSummary } from "./workflow-engine.js";
