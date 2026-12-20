import { Context, Effect, Stream } from "effect";
import type { CursorMismatch, DbError, EventGap, ReplicaDiverged, StoreError, TenantNotEmpty } from "./errors.js";
import type { DbObject, IndexManifest, ObjectIdentity, PartitionKey, Seq } from "./model.js";
import type { KvEngine } from "./kv.js";
import type { ShardId } from "./topology.js";
import type { AppliedEvent, DbEvent, EventCursor, ReadEventsOptions } from "./events.js";
import type { OrderedValue } from "./keys.js";
import type { Query, RangeBound } from "./query.js";

declare const OrderedCursorBrand: unique symbol;

/**
 * Where an ordered read stopped, to continue from.
 *
 * Opaque like an event cursor, and bound to the partition, column and direction
 * it came from: a position in one order means nothing in another.
 */
export type OrderedCursor = string & { readonly [OrderedCursorBrand]: true };

export interface OrderedReadInput {
  readonly column: string;
  /** Ascending unless `"desc"`. Equal values tie-break by identifier in the same direction. */
  readonly direction?: "asc" | "desc";
  readonly lower?: RangeBound;
  readonly upper?: RangeBound;
  /** Only objects this query also matches. */
  readonly where?: Query;
  /** Rows per page: 100 unless given. */
  readonly limit?: number;
  /** Continue after the page this cursor ended. */
  readonly after?: OrderedCursor;
}

export interface OrderedRow {
  readonly seq: Seq;
  readonly value: OrderedValue;
  /** Continue after this row: a page can end on any row, not only the last. */
  readonly cursor: OrderedCursor;
}

export interface OrderedPage {
  readonly rows: ReadonlyArray<OrderedRow>;
  /** Present only when more rows follow. */
  readonly next?: OrderedCursor;
}

export interface OrderedExtent {
  readonly min?: OrderedValue;
  readonly max?: OrderedValue;
}

/**
 * A write handle scoped to one transaction.
 *
 * Every lens write for an object lands together or none does. A per-key `put`
 * with no batch primitive cannot express that, which means a crash between two
 * lens writes leaves a partial index — exactly the state an "all-or-nothing"
 * guarantee is supposed to prevent.
 */
/** Where a resolve starts and how much of it to read. */
export interface ResolveOptions {
  /** Only identifiers above this one. */
  readonly after?: Seq;
  /** At most this many. */
  readonly limit?: number;
  /**
   * A query every match is known to satisfy — a collection's own postings —
   * which drives a query with no windowed form of its own (a range or prefix
   * alone) a window at a time, checking each candidate. The caller vouches
   * for it: an identifier outside `within` is never returned by the windowed
   * read, but may be once a read falls back to evaluating the query whole.
   */
  readonly within?: Query;
}

export interface Txn {
  readonly put: (
    seq: Seq,
    bytes: Uint8Array,
    manifest: IndexManifest,
    identity?: ObjectIdentity,
  ) => Effect.Effect<void, DbError>;

  /** Remove an object and every posting its manifest recorded. */
  readonly retract: (seq: Seq) => Effect.Effect<void, DbError>;

  /**
   * The next identifier, allocated inside this transaction: a change that
   * creates records commits them and their identifiers together, or neither,
   * and costs no commit of its own per record.
   */
  readonly allocate: Effect.Effect<Seq, DbError>;

  /**
   * This transaction, with the events its puts and retractions append stamped `at` (epoch milliseconds, a safe integer
   * of at least 0) instead of the time they are written. For the data-layout migration only: it replays an earlier
   * engine's history, whose events happened when that engine accepted them. An event's time is otherwise always when
   * its write was accepted, so nothing else passes one.
   */
  readonly stampedAt: (at: number) => Txn;
}

/**
 * Reading and replicating the log.
 *
 * Continuation is by opaque cursor rather than offset so that physical
 * positions stay inside the driver and cannot be mistaken for a logical order
 * shared across shards.
 */
export interface EventsApi {
  readonly read: (options?: ReadEventsOptions) => Stream.Stream<DbEvent, DbError>;

  /** The newest cursor in this partition, or undefined when the log is empty. */
  readonly head: Effect.Effect<EventCursor | undefined, DbError>;

  /**
   * Apply an event produced elsewhere.
   *
   * Deterministic and idempotent: applying the same event twice leaves the same
   * state, so a follower may safely re-consume an overlapping range after an
   * interruption. This is the follower half of replication and does not make
   * the follower writable.
   */
  readonly apply: (event: AppliedEvent) => Effect.Effect<void, DbError>;

  /**
   * Apply an event read from the same partition's log on its writer, at the
   * position it holds there.
   *
   * What a follower uses to keep the leader's history rather than only its
   * state: the event lands at the leader's position, so the follower's cursors
   * and the leader's mean the same thing. An event at a position the follower
   * already holds is checked against what is there and skipped, and refused as
   * `ReplicaDiverged` when it differs; one past the next position is refused as
   * `EventGap`, because applying it would leave a hole nothing fills.
   */
  readonly follow: (event: DbEvent) => Effect.Effect<void, DbError | EventGap | ReplicaDiverged>;

  /** `follow` for a run of events, in one transaction. */
  readonly followAll: (
    events: ReadonlyArray<DbEvent>,
  ) => Effect.Effect<void, DbError | EventGap | ReplicaDiverged>;
}

/**
 * A record as a partition holds it: what exists, or what is left of something
 * that was retracted — its last version and the position that retracted it,
 * kept so a late event older than the retraction changes nothing.
 */
export type RecordState =
  | {
    readonly live: true;
    readonly version: number;
    readonly identity?: ObjectIdentity;
    readonly manifest: IndexManifest;
    readonly body: Uint8Array;
  }
  | { readonly live: false; readonly version: number; readonly retiredAt: number };

/** What `seed` copied. */
export interface SeedResult {
  /** Records copied, retired ones included. */
  readonly records: number;
  /** The position the copied log continues from: the source's compaction point. */
  readonly head: number;
  /**
   * For a branch, the source position the copy is as of: its log was followed
   * up to here and no further, so the branch is the source at that moment.
   */
  readonly through?: number;
  /** For a branch, the source's events applied after the records were copied. */
  readonly applied?: number;
}

/** How `seed` fills its partition. */
export interface SeedOptions {
  /**
   * Make this partition a new Tenant branched from the source rather than a
   * copy of the same one. The copy is taken as of one source position, its
   * whole log up to there included, and it is a new life of its own (a new
   * `incarnation`). It records its lineage, so a cursor the source handed out
   * up to that position, and one a checkpoint copied with it holds, names the
   * same place in this log. Until the copy is whole every read and write here
   * fails with `TenantBranching`; a partition left that way by an interrupted
   * branch is started over by seeding it as a branch again.
   */
  readonly branch?: boolean;
  /**
   * For a branch: identity namespaces whose records it does not keep. They
   * are copied with everything else, so the log stays the source's up to the
   * branch point, and then retracted in the branch's own log before the copy
   * is finished — so no read of the branch ever finds them. Recorded with the
   * unfinished branch (`stats.leaving`), so whatever starts it over can leave
   * the same ones behind.
   */
  readonly leave?: ReadonlyArray<string>;
  /**
   * For a branch: the source position it is to be as of, when that is not the
   * source's present. Only a source whose log is whole from its start can
   * answer this (its compaction point is 0): the branch is then made from the
   * log alone, replayed from empty up to `asOf`, never from the records, which
   * are the present. Refused with `LogCompacted` otherwise, and with a
   * `StoreError` for a position past the source's head. Recorded with the
   * unfinished branch (`stats.asOf`), so whatever starts it over is as of the
   * same position.
   */
  readonly asOf?: number;
}

/** What a partition holds, kept as it changes rather than counted when asked. */
export interface PartitionStats {
  /** Records that exist. */
  readonly records: number;
  /** Their bodies' bytes. */
  readonly bytes: number;
  /** The newest position in the log, or 0 when nothing was ever written. */
  readonly head: number;
  /** The position everything at or below has been compacted away. */
  readonly compactedTo: number;
  /** The last identifier handed out, or 0. */
  readonly nextSeq: number;
  /** A seed began here and did not finish: the records are part of a copy. */
  readonly seeding: boolean;
  /**
   * Names this life of the partition: set by its first write, kept by a copy,
   * new after it is removed and written again. Absent while nothing has been
   * written. A cursor is only meaningful with the incarnation it was read in.
   */
  readonly incarnation?: string;
  /**
   * For a branched partition: each partition whose log positions it shares,
   * nearest first, the life of it the branch was taken from, and the last
   * position it shares with that one.
   */
  readonly lineage?: ReadonlyArray<{ readonly partition: PartitionKey; readonly incarnation: string; readonly upTo: number }>;
  /** For an unfinished branch: the identity namespaces it leaves behind (`SeedOptions.leave`). */
  readonly leaving?: ReadonlyArray<string>;
  /** For an unfinished branch as of a past position: that position (`SeedOptions.asOf`). */
  readonly asOf?: number;
}

export interface ObjectStoreApi {
  /** Opaque partition revision read inside the current snapshot. Absent on stores without safe result reuse. */
  readonly cacheRevision?: Effect.Effect<string | undefined, DbError>;
  /**
   * The partition this handle reads and writes: a tenant, a part of a divided
   * tenant, or one of the reserved partitions. Everything it stores lives in
   * that partition's own key range.
   */
  readonly partition: PartitionKey;

  /** What this partition holds, without reading it. */
  readonly stats: Effect.Effect<PartitionStats, DbError>;

  /** Live records in one identity namespace, in constant time. */
  readonly namespaceSize: (namespace: string) => Effect.Effect<number, DbError>;

  /**
   * Every record, retired ones included, as stored, in identifier order.
   *
   * Each record is one read, so each is whole; the stream as a whole is not
   * one moment, because writes carry on while it is read. A scan begun at log
   * position `p` and finished at `q`, followed by the events after `p` applied
   * by version, is the partition as of `q` — which is what `seed` relies on.
   */
  readonly records: Stream.Stream<{ readonly seq: Seq; readonly record: RecordState }, DbError>;

  /**
   * One page of `records`: at most `limit` of them (1 to 4096), the first
   * after `after`, in identifier order.
   *
   * For work that writes as it goes — retracting what it reads — and so must
   * not hold a scan open across its own commits, nor read everything first.
   */
  readonly scanRecords: (input: {
    readonly after?: Seq;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<{ readonly seq: Seq; readonly record: RecordState }>, DbError>;

  /**
   * Fill this partition, which must hold nothing, from another partition —
   * the same one on another shard, or, with `branch`, a Tenant this one is
   * branched from — keeping its identifiers.
   *
   * Copies every record while the source carries on taking writes, one page
   * per call (`scanRecords`), so a routed source is leased only for a page at
   * a time and can be moved meanwhile; then sets
   * this partition's log at the source's compaction point, so the source's
   * events from there can be applied with `followAll` at the positions they
   * hold on the source: the copy then has the source's state, history and
   * cursors. Refused with `TenantNotEmpty` when this partition holds anything.
   */
  readonly seed: (source: LeaderSource, options?: SeedOptions) => Effect.Effect<SeedResult, DbError | TenantNotEmpty>;

  /**
   * Run `effect` with every read of this shard answered from one snapshot,
   * taken now and released when it ends — so a read of several steps, such as
   * resolving a query and then reading the records it named, sees one state
   * however many writes land meanwhile. Writes inside it, and the checks a
   * write makes, still see the shard as it is. Nested, it joins the snapshot
   * already held. Fails with `StoreError` only when the snapshot cannot be
   * taken.
   */
  readonly reading: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | StoreError, R>;

  /**
   * The writer generation this handle claimed when it opened.
   *
   * A handle whose generation is no longer current is fenced and its writes are
   * refused, including when the stale and current owners share one node.
   */
  readonly generation: number;

  readonly events: EventsApi;

  /**
   * Re-derive every lens from the event log alone.
   *
   * The log is the source of truth; this is the operation that makes that claim
   * checkable rather than aspirational.
   */
  readonly rebuildLenses: Effect.Effect<number, DbError>;

  /**
   * Finish a rebuild or reindex that an interrupted process left under way, and
   * say which it was; nothing when none was. Until it is finished the
   * partition refuses reads and writes with `LensesRebuilding`, so a database
   * runs this for every partition when it opens.
   */
  readonly resumeMaintenance: Effect.Effect<"rebuild" | "reindex" | undefined, DbError>;

  /**
   * Re-derive the postings from the stored manifests.
   *
   * The operation that still works after compaction, because it reads state
   * rather than history. It cannot detect a corrupt manifest; a full replay is
   * what does that.
   */
  readonly reindexLenses: Effect.Effect<number, DbError>;

  /**
   * Fold the live postings into immutable blobs.
   *
   * A posting stored as a bare key costs one b-tree entry to read, so a wide
   * predicate costs as many as it matches however good the set algebra above
   * it is. A blob covers 65536 identifiers, which turns that into one read per
   * 65536. Writes keep their cheap shape: blobs are never edited, so what is
   * written after a seal lands in the live tier beside them and what is removed
   * from one leaves a tombstone.
   */
  readonly sealPostings: Effect.Effect<
    {
      readonly segments: number;
      readonly postings: number;
      /** Live postings the seal read: every one on a sweep, only changed groups after it. */
      readonly examined: number;
    },
    DbError
  >;

  /**
   * Drop history, keeping the most recent `keep` events.
   *
   * Storage grows with writes rather than with live objects, so this is what
   * decides when a tenant outgrows memory. Cursors older than the point
   * returned here stop being continuable.
   */
  readonly compact: (options?: {
    readonly keep?: number;
  }) => Effect.Effect<{ readonly removed: number; readonly compactedTo: number; readonly heldAt?: number; readonly snapshotAt?: number }, DbError>;

  /**
   * Keep the log from being compacted past `position` for `ttlMillis`, so a reader that copies
   * records and then follows the log from there is not cut off by an upkeep pass it never saw.
   *
   * A hold is a named claim (`id`), renewed by asking again and only ever raised, never lowered;
   * it ends when released or when its time is up, so a reader that vanished cannot pin the log
   * for ever. `compact` goes as far as the lowest live hold and no further, and says where it
   * was held (`heldAt`) rather than refusing. A hold below the compaction point is refused
   * (`LogCompacted`): the events it was to keep are already gone. Holds are in-process like the
   * writer, at most 64 per partition and at most 10 minutes each. A move carries the live holds to
   * the target before routing points there and again before the source is dropped, and a holder
   * renewing through routing renews where the partition is now; the reader's own detection
   * (`CursorCompacted`, `LogCompacted`) stays what keeps it correct — a hold only keeps a long read
   * from starving. A reader on another host holds through the leader transport (`leader.ts`), so the
   * hold is taken here, on the leader's own placement.
   */
  readonly holdLog: (input: {
    readonly id: string;
    readonly position: number;
    readonly ttlMillis: number;
  }) => Effect.Effect<{ readonly position: number }, DbError>;

  /** End a hold early. Releasing one that is not held, or has expired, changes nothing. */
  readonly releaseLog: (id: string) => Effect.Effect<void, DbError>;

  /** The live holds, each with the time it has left: what a move carries to the target. */
  readonly heldLogs: Effect.Effect<ReadonlyArray<{ readonly id: string; readonly position: number; readonly ttlMillis: number }>, DbError>;

  /** The position everything at or below has been compacted away. */
  readonly compactedTo: Effect.Effect<number, DbError>;

  /**
   * Write the live records down as of the current position, replacing any
   * earlier snapshot.
   *
   * Compaction drops history, which takes away `rebuildLenses` — the operation
   * that re-derives every lens from the log rather than trusting the stored
   * manifests. A snapshot gives it back: state as of a position, and the log
   * from there on. Written in one batch, so an interrupted snapshot leaves the
   * store as it was.
   */
  readonly snapshot: Effect.Effect<
    { readonly records: number; readonly position: number },
    DbError
  >;

  /**
   * One page of the stored snapshot: at most `limit` (1 to 4096) of its records, the first after `after`,
   * in identifier order. Empty when there is no snapshot.
   */
  readonly scanSnapshot: (input: { readonly after?: Seq; readonly limit: number }) =>
    Effect.Effect<ReadonlyArray<{ readonly seq: Seq; readonly record: RecordState }>, DbError>;

  /** The position the stored snapshot covers, or 0 when there is none. */
  readonly snapshotAt: Effect.Effect<number, DbError>;

  /**
   * Every record that still exists, with what it contributed.
   *
   * The snapshot in the plainest form. A backup uses it where the log no longer
   * reaches back far enough to rebuild the tenant from history.
   */
  readonly liveRecords: Effect.Effect<
    ReadonlyArray<{
      readonly seq: Seq;
      readonly version: number;
      readonly bytes: Uint8Array;
      readonly manifest: IndexManifest;
      readonly identity: ObjectIdentity;
    }>,
    DbError
  >;

  /** Allocate the next dense identifier in this partition. */
  readonly nextSeq: Effect.Effect<Seq, DbError>;

  /**
   * Mark every identifier up to `upTo` taken, so the allocator hands out only
   * identifiers above it: what a restore that keeps a backup's identifiers
   * does before writing them.
   */
  readonly reserve: (upTo: Seq) => Effect.Effect<void, DbError>;

  readonly transact: <A, E, R>(
    f: (txn: Txn) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | DbError, R>;

  /**
   * Fence the partition on the shard a move is taking it from: from here every
   * change to it — a transaction, an allocated identifier, applied or followed
   * events, a seed — fails with `TenantMoving`. Reads, upkeep and removal go
   * on. The check is made under the partition's writer, so a change either
   * committed before the fence or is refused; none lands after it.
   */
  readonly fence: (move: { readonly from: string; readonly to: string }) => Effect.Effect<void, DbError>;

  /**
   * Remove the fence `move` set, and only that one: a fence another operation
   * set since is left standing. For an operation that fenced and then gave up
   * before changing anything, so the partition is left as it found it.
   */
  readonly liftFence: (move: { readonly from: string; readonly to: string }) => Effect.Effect<void, DbError>;

  /**
   * The log position a recovery is to be as of: the one a cursor this
   * partition handed out names, or the last one written at or before `time`
   * (epoch milliseconds; 0 when nothing was). A time is found by reading the
   * log from its start, so its cost is the log's length.
   */
  readonly recoveryPoint: (at: { readonly cursor: EventCursor } | { readonly time: number }) => Effect.Effect<number, DbError>;

  /**
   * The cursor naming `position` in the log of one life of this partition
   * (`PartitionStats.incarnation`), its present one unless `incarnation` names
   * another: continuing from it reads what came after, and a read refuses it
   * once the partition is in a different life (`CursorFromAnotherLife`).
   */
  readonly cursorAt: (position: number, incarnation?: string) => Effect.Effect<EventCursor, DbError>;

  /**
   * Fails with `TenantMoving` when the partition is fenced. Free once the
   * handle knows, which it keeps; for refusing early, before work a commit
   * would refuse anyway.
   */
  readonly writable: Effect.Effect<void, DbError>;

  /**
   * Install (or, with `undefined`, remove) the writer-lease gate: checked under the partition's writer before every
   * change, after the move fence, so a writer that cannot prove it still holds its lease is refused (`WriterFenced`)
   * and nothing lands. At most one gate; installing a second replaces the first. While one is installed the
   * partition cannot be fenced for a move or removal (`PartitionLeased`): release the lease first.
   */
  readonly guard: (gate: Effect.Effect<void, DbError> | undefined) => Effect.Effect<void>;

  readonly read: (seq: Seq) => Effect.Effect<DbObject | undefined, DbError>;

  /**
   * What one record contributed to the lenses.
   *
   * `liveRecords` already carries this for every record at once, which is the
   * wrong shape for anything copying a single record: replicating one document
   * would have to read the whole partition to find its manifest. Empty for a
   * record that contributed nothing, and for one that does not exist — `read`
   * is what distinguishes those.
   */
  readonly manifestOf: (seq: Seq) => Effect.Effect<IndexManifest, DbError>;

  /**
   * Resolve a caller's own identifier to the dense one.
   *
   * A `Seq` is an internal, partition-local allocation; applications address
   * records by names of their own. Binding the two here keeps that mapping
   * unique and transactional, rather than leaving each layer above to invent
   * its own index and its own uniqueness rule.
   */
  readonly lookup: (
    namespace: string,
    key: string,
  ) => Effect.Effect<Seq | undefined, DbError>;

  /**
   * The caller's own name for a dense identifier, if it has one.
   *
   * The reverse of `lookup`. A `Seq` means nothing outside its partition, so
   * anything handing an identifier to a caller who is looking at more than one
   * partition has to turn it back into a name first.
   */
  readonly identityOf: (seq: Seq) => Effect.Effect<ObjectIdentity | undefined, DbError>;

  /** Ordered caller identities, used by logical models such as lexicographic KV. */
  readonly scanIdentities: (input: {
    readonly namespace: string;
    readonly prefix?: string;
    readonly lower?: string;
    readonly upper?: string;
    readonly after?: string;
    readonly direction?: "asc" | "desc";
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly seq: Seq }>, DbError>;

  /**
   * Resolve a query to identifiers in ascending order.
   *
   * A Stream rather than an array: a prefix match can cover a large fraction of
   * a partition. Given options — even empty ones — the answer is read a window
   * of identifiers at a time and only as far as it is consumed, so a page after
   * a cursor, or the first few matches, costs about what it returns rather than
   * the whole match; without options, the whole match is resolved at once.
   */
  readonly resolve: (query: Query, options?: ResolveOptions) => Stream.Stream<Seq, DbError>;

  /**
   * A page of objects in the order of their value in one column.
   *
   * Read from the ordered lens in either direction, so a page costs the keys it
   * passes over rather than a sort of everything that matches. `where` filters
   * during the scan: the order holds, but a selective filter over a wide column
   * passes over many keys to fill a page, and that is the cost to expect.
   */
  readonly ordered: (
    input: OrderedReadInput,
  ) => Effect.Effect<OrderedPage, DbError | CursorMismatch>;

  /**
   * The lowest and highest value in a column, among what `where` matches.
   *
   * Null is not a value here: it sorts last, but a column of prices whose
   * highest is null has no highest price. Unfiltered, each end is one key; a
   * filter makes each end cost the keys it passes over before the first match.
   */
  readonly extent: (column: string, where?: Query) => Effect.Effect<OrderedExtent, DbError>;

  /**
   * A numeric column's values, by identifier.
   *
   * Aggregation reads the measure after the identifier set is known, never
   * during resolution, so the payload store is not touched until the answer is
   * already small. Only records that hold a value are present: a record
   * without one is not a zero.
   */
  readonly measure: (column: string) => Effect.Effect<ReadonlyMap<number, number>, DbError>;

  /** Distinct terms indexed under a field, optionally matching a prefix. */
  readonly terms: (field: string, prefix?: string) => Effect.Effect<ReadonlyArray<string>, DbError>;
}

/**
 * One physical shard: one engine, one writer, many partitions.
 *
 * The shard is what a node opens and fences; a partition is what a query and a
 * transaction address. Each partition owns a contiguous key range on the shard,
 * so it can be listed, copied or removed as a range, and nothing written for
 * one partition can be read through another's handle.
 */
/**
 * What following a partition reads from its leader: the records page by page, the log, and holds on
 * the log while it copies. Every `ObjectStoreApi` is one; so is a leader on another host reached
 * through the leader transport (`remoteLeader` in `leader.ts`). A seed, a follower pass and an export
 * need nothing else from the partition they copy.
 */
export type LeaderSource = Pick<ObjectStoreApi, "partition" | "stats" | "scanRecords" | "holdLog" | "releaseLog" | "snapshotAt" | "scanSnapshot"> & {
  readonly events: Pick<EventsApi, "read">;
};

export interface ShardStoreApi {
  readonly shard: ShardId;

  /** The writer generation this shard handle claimed when it opened. */
  readonly generation: number;

  /**
   * The handle for one partition on this shard: opened once and kept, because
   * the handle is what admits one writer at a time to that partition.
   */
  readonly partition: (partition: PartitionKey) => ObjectStoreApi;

  /**
   * Install (or, with `undefined`, remove) the writer-lease gate of the whole shard: checked under each partition's
   * writer before every change to any partition on it, after the move fence, unless that partition has a gate of its
   * own. This is how one lease guards a whole database at O(1) a write however many Tenants it holds. While it stands
   * no partition can be fenced for a move or removal (`PartitionLeased`).
   */
  readonly guardShard: (gate: Effect.Effect<void, DbError> | undefined) => Effect.Effect<void>;

  /** Partitions holding any key on this shard after `after`, at most `limit`, in key order: a page of `partitions`. */
  readonly partitionsPage: (after: PartitionKey | undefined, limit: number) => Effect.Effect<PartitionKey[], DbError>;

  /** Every partition holding any key on this shard, in key order. */
  readonly partitions: Effect.Effect<ReadonlyArray<PartitionKey>, DbError>;

  /**
   * Remove a partition — records, log, lenses and meta, its fence included —
   * in bounded batches. Answers how many records it held.
   *
   * A tenant moved off a shard is dropped only once no call still uses it
   * there (see `PartitionRouter.drained`), so nothing can arrive afterwards
   * that a fence would have had to refuse.
   */
  readonly drop: (partition: PartitionKey) => Effect.Effect<number, DbError>;

  /**
   * Remove a partition a move has routed away, as `drop` does, leaving behind
   * the partition-map version that moved it.
   *
   * The version is recorded with the shard's own records, outside the range
   * being removed, in a batch of its own before the first removal, so from
   * then on a call routed by an older map (`RoutedBy`) is refused with
   * `TenantRelocated` rather than answered from a partition being emptied or
   * already empty. A later relocation away records its own, higher version; a
   * lower one never replaces it.
   */
  readonly relocate: (partition: PartitionKey, mapVersion: number) => Effect.Effect<number, DbError>;

  /**
   * Copy every key this shard holds — every partition, the layout marker, the writer claim — into
   * `destination`, which must hold nothing, as it stood at one moment.
   *
   * The copy is made through the ordered key-value interface alone, from one snapshot of this engine
   * into another engine of any kind, so what comes out is an ordinary shard that engine can open: a
   * physical backup, not an export. Writers carry on meanwhile; the snapshot is held for the length of
   * the copy, which is raw bytes and quick, and nothing above the engine is decoded or re-derived.
   * A copy cut off leaves the destination partly filled: discard it and copy again.
   */
  readonly image: (destination: KvEngine) => Effect.Effect<{ readonly keys: number; readonly bytes: number }, DbError>;
}

/**
 * The partition-map version the running call was routed by, when a router
 * routed it.
 *
 * A partition a move has left refuses a call routed by a map older than the
 * move (`ShardStoreApi.relocate`). A call nobody routed — upkeep walking a
 * shard, a move copying onto it, a test opening it — names its shard itself
 * and is not checked: it did not come here because of a map.
 */
export const RoutedBy = Context.Reference<number | undefined>("zelavis/db/RoutedBy", {
  defaultValue: () => undefined,
});

/**
 * The partition handle. One per partition; owns that partition's lenses.
 *
 * Deliberately distinct from `DbObject`. Conflating a record with the store
 * that holds records produces a type carrying both a single `seq` and the
 * lenses for an entire collection, which reads as a record but is constructed
 * once per database.
 */
export class ObjectStore extends Context.Service<ObjectStore, ObjectStoreApi>()(
  "zelavis/db/ObjectStore",
) {}
