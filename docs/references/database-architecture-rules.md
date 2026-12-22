# Database Architecture Rules

`zelavis/db` is the database. A payload is written once and projected through
document, column, measure, and graph lenses that hold only pointers back to a
shared, partition-local identifier space, so a predicate spanning several data
models is one set intersection rather than an exchange between engines. Its
event log is the source of truth for writes and the replication stream.

One engine holds one shard, and a shard holds many partitions — a tenant, a
part of a divided tenant, or a reserved partition (`zv.global`, `zv.topology`).
Every key a partition writes begins with `[0x01][partition name]`, so a
partition owns one contiguous key range with its own identifiers, its own log
and its own writer, and it can be copied, listed or removed as a range. Only
the shard's writer claim and layout marker live outside the partitions.

Key rules:

- Writes go through the documents API. There is no raw SQL surface and one must
  not be reintroduced: it was the last way to reach storage without the
  guarantees the documents API exists to provide. Being the only door is also
  where the at-most-once guard lives: a write may carry an `idempotencyKey`, and
  its receipt is written in the same transaction as the change, so there is no
  moment where the write has happened and the key has not been noted.
- App data authority distinguishes `database.read`, `database.write` and
  `database.define` (`project.data.read|write|define` on the Gateway). Collection,
  schema, index, analyzer, spatial, embedding, check and reference definition
  changes require define; record writers cannot disable their own constraints.
  The data Gateway delegates only these concrete data permissions and the
  child checks each operation, including POST reads. Operator scatter still
  goes through the Project proxy and requires inspect. The App change feed
  (`events.read`, HTTP `events/read`, CLI `data changes`) reads the same bounded
  Tenant event log; keep its returned cursor even for empty filtered pages.
  Service-account CLI grants are explicit: `--permission` is Platform-wide,
  `--project` plus repeated `--project-permission` is Project-scoped. Never
  infer operator permissions merely because a Project was named.
- Storage is an ordered key-value engine. Lenses are key ranges, a posting is a
  key with no value, and a transaction is one atomic batch with reads overlaying
  it. An engine implements `get`, `scan`, `write` and `close`; nothing above it
  knows which engine it is. SQLite and RocksDB are the only supported
  persistent engines. SQLite ships with Node and is the default. RocksDB
  is an optional runtime peer. Test both in the workspace. Reject unknown
  engine names without aliases or fallback.
- The original native App shards use SQLite. Fabric pins every additional
  placement's engine in its ledger and starts the Project's RocksDB policy
  when it reserves a new primary on another Node. Later new primaries use
  RocksDB, and replicas inherit their primary's engine. The Agent persists
  the grant's engine and acquires the fixed prebuilt binding on first use
  under its own data directory. This optional acquisition runs after base
  installation, using only pinned, digest-checked npm tarballs without
  lifecycle scripts or a compiler. Existing placements retain their engine.
- What a returned commit survives is an open-time choice, `durability`:
  `crash` (default) or `power` (a device flush before a commit returns; on
  macOS SQLite needs `fullfsync` for that), reported by
  health. RocksDB requires a binding with `syncWal` to open in `power`
  mode. SQLite groups ready batches in one transaction in `sqlite-kv.ts`.
  RocksDB commits each batch separately and shares a WAL sync in `power`
  mode. Keep each batch atomic and check its conditions after the preceding
  batches. A refused or failed batch leaves the others intact. Always answer
  every queued batch and wait for the required durability before reporting
  success. Under Node, SQLite checkpoints run on one process-wide thread
  (`sqlite-checkpointer.ts`), never inside a commit; SQLite's own checkpoint stays
  on as a raised backstop, never off, so the log is bounded without that thread.
  A test that needs commits still in the log opens its shard with
  `checkpoints: "engine"`, and a test closes its databases before removing
  their directory. Follower acknowledgments
  (`writeAcknowledged`) are reported only after the follower commits, and a
  missed policy fails with `FollowersNotAcknowledged` without undoing the write.
  A follower on another host reads its leader through the leader transport
  (`db/leader.ts`: `GET|POST …/database/followers/*`, `database.replicate`,
  `client.followers`, `zelavis followers`) as a `LeaderSource` (`remoteLeader`),
  so the same `levelFollower`/`followLeader` code runs on both sides; carried
  failures (`CursorCompacted`, `LogCompacted`, …) cross it as themselves, and
  acknowledgments are filed with the leader (`db.followers.acknowledgments`).
  Never add a second follower algorithm for the remote case.
- **Scalability is rule one for the database and the Fabric.** Anything that lists, follows, replicates or fences a
  database costs the number of changes in steady state, never the number of Tenants, and its authority state does not
  grow with them: the change feed is a fixed ring, listings are paged with nothing held between pages, a Project's
  failover lease is one record whatever its size, and acknowledged positions are not kept per Tenant (the lease names
  its one promotable standby instead). A full listing is the rare resync path and may be as long as the data. A change
  that adds a per-Tenant read, record or loop to a hot path or to the authority needs a different design.
- Append to the log before projecting into the lenses. A crash must leave an
  event whose projection can be replayed, never a lens row with no event behind
  it. `rebuildLenses` re-derives every lens from the log alone and is the check
  that this holds.
- Ordered KV store commits must atomically check the shard's writer generation
  and session, and the partition's revision observed before dependent reads.
  Advance the revision with every protected batch, including replication,
  allocation, maintenance and format upgrades. Generation acquisition is conditional and never wraps.
  That conditional commit is the check: a partition handle keeps its revision,
  lens state and fence rather than reading them, or the writer, before every
  write, and a refused or failed commit drops what it kept so the next
  operation reads afresh. A shard store keeps one handle per partition; a
  second writer on the same claim is caught by the revision, never trusted.
  Reject unsupported coordination; do not emulate shared-writer fencing with
  a read followed by an unconditional write. RocksDB's exclusive-file mode
  provides local single-process ownership only. Keep current ownership
  metadata through recovery. Restoring an old authority snapshot requires a
  separate disaster-recovery protocol.
- A partition admits one writer at a time. Every partition write reads state
  and writes it back changed, so two in flight on an asynchronous engine read
  the same value and one is lost. Writers to different partitions on one shard
  do not wait for each other; the engine applies each batch atomically. Reads
  take no permit. Nothing holding the permit may call another write to the same
  partition, or it waits on itself.
- What Zelavis takes from Effect Cluster is decided in
  [docs/references/effect-cluster-decision.md](effect-cluster-decision.md):
  its Entity model becomes native durable entities whose mailbox lives in the
  Tenant's partition (handler writes and the processed mark in one batch), never
  Cluster's lease-only `Sharding`/`RunnerStorage` as placement or writer authority.
  Singleton duties (index refresh, backup schedules, workflow resumption,
  schedules) run where the writer claim is held. Every channel states its
  delivery guarantee; nothing claims exactly-once delivery.
- Durable entities (`db/entities.ts`, `tenant.entities`, `db.entities.serve`) keep
  an entity's messages, pending markers and state as records in its Tenant's
  partition. A handler answers a step; its writes, outbox messages, state and
  reply commit with the message's processed mark through `documents.write`'s
  internal `WRITE_ALONG` hook, and that commit re-checks the pending marker's
  version, so a message is never finished twice. Never run a handler inside the
  transaction, and never mark a message processed in a batch of its own. In a
  Project the enabled `entity` workloads are the handlers by name.
- Offline editing and independent multi-writer replication are reviewed in
  [docs/references/offline-replication-decision.md](offline-replication-decision.md).
  Keep fenced single-writer authority and adapter-neutral event replication.
  Device-local proposals are not commits; CRDT/custom/LWW policies require a
  separately approved operation and collection specification before runtime code.
- A record is one value — version, identity, manifest and body — so one read
  is the whole record and no copy of one is torn. Retracting a record leaves
  its version and the log position that retracted it, and every application of
  an event is by version, retracted records included: an event older than what
  is held changes nothing, so a late or repeated event never brings back what
  was removed. `events.follow`/`followAll` additionally keep the leader's log
  positions: a repeated position is compared and skipped, a different event at
  a held position is `ReplicaDiverged`, and a position past the next is
  `EventGap`.
- Identifiers are 48-bit and log positions and counters 64-bit, per partition.
  Each is refused at its limit (`PartitionExhausted` for identifiers), never
  wrapped: a wrapped identifier names a record that already exists.
- Document values, and anything a query compares or orders, use one order: the
  ordered lens's (`compareOrderedValues` in `db/keys.ts`) — booleans, then
  numbers, then strings by code point, then null. Never `localeCompare` or any
  other host order for them, including when sorting in memory: a result sorted
  in memory must match the same result read from an index, on every host.
- A posting is a key in the live tier or a bit in a sealed blob, and a read is
  the live keys united with each value's blobs less that value's tombstones — a
  tombstone cancels only its own value's posting, which matters for a prefix
  that spans several values — and why `terms()` lists a word known only to
  blobs only while some posting survives that word's own tombstones. Blobs are immutable: `db.maintenance`
  seals the live postings into segments of 65536 identifiers, and anything
  removed afterwards leaves a tombstone rather than editing one. So a removal
  path must go through the store's own helpers — deleting a posting key
  directly leaves whatever a blob still claims. Sealing merges rather than
  rebuilds, touching only the segments a live posting or tombstone falls in, so
  the blobs accumulate across seals; `reindexLenses` is what re-derives them
  from the manifests when that accumulation needs checking. After its first
  full sweep a seal reads only the groups marked dirty since, and the same
  helpers write those marks — a posting written around them is never sealed
  until the next reindex. A seal writes each blob before deleting the live keys
  and tombstones it settles, so its batches can be bounded without ever
  leaving a tombstone gone while a blob still claims the posting.
- Every scalar of a document is a column posting unless its collection
  declares `columns`, the fields it queries; then only those (each covering
  the fields below it) are, which is what keeps a wide document from writing
  an index entry per field. Equality, `in`, ranges and single-field order on
  any other field are refused (`UnindexedField`), never run as a scan;
  filters checked per document still work. A reference must read a declared
  field. Changing the columns (`setColumns`) rewrites the collection's
  documents, the way `analyze` does.
- A composite index is a column of the ordered lens whose value is the
  document's tuple, encoded by `orderedTuple` so that string order is tuple
  order; the store knows nothing of it. A document write reads its collection's
  indexes inside its transaction, and a backfill reads each document inside the
  transaction that rewrites it. Both then run under the store's one writer,
  which is the only thing keeping a write from missing an index created
  alongside it and a backfill from overwriting a newer write: never move either
  read out of the transaction.
- A document write checks what it depends on — the id, the version, a
  precondition, a unique value, a check, a reference — inside the transaction
  that writes it (`transactChecked` in `document-core.ts`), never before it: only
  there does the store's one writer keep the answer true until the write
  lands, and a failure there discards the whole batch. Reads inside a
  transaction see committed state, not the transaction's own writes, so a
  change that writes one record twice builds the second write from the first
  (as `releaseReferences` and `linkTargets` do), never from a second read.
- The data-layout migration is the one writer that replays history: `REPLAY_HISTORY` (`document-writes.ts`) writes an
  earlier engine's document events one for one, in order, each stamped with its original time (`Txn.stampedAt`), with
  lenses derived by the current engine and no refusals or cascades, because each event is a write the earlier engine
  already judged and its cascades are events of their own. Its `Settle` request then holds the final state to today's
  constraints inside a transaction. Nothing else stamps a time or skips a check, and both stay symbol-keyed so no
  transport can reach them.
- The layout-4-to-5 migration exports App-wide data explicitly and restores live durable records with their
  names, versions and lenses. Keep idempotency receipts alongside workflows so a resumed step cannot duplicate a
  committed write. Rebuild cross-Tenant indexes from their definitions and omit checkpoints into the old log.
  Refuse branch lineage that the new log cannot represent. Verify both published source layouts, including
  layout 4 with outbox, entities, workflows, aggregates and cross-Tenant indexes.
- A breaking Project database layout change bumps `CURRENT_FORMAT`. The release ships an automatic migrator
  for every layout covered by the [upgrade policy](../../AGENTS.md#upgrade-policy) and the ten most recent distinct
  previously shipped Project database layouts, or all if fewer. Count layouts separately from major
  versions and take the union. One explicit Project upgrade migrates directly to the new layout.
  Platform **Update now** preserves existing Project engine locks and data. Verify every source layout with
  data from a published engine, validate the migrated state before selecting it, and retain the original
  engine and data for recovery. See the
  [prepublish checks](../../.agents/skills/zelavis-release-maintainer/SKILL.md#storage-layout-releases).
- A read that joins two collections answers the named collection's query first
  and turns the ids it returns into an equality union over the referencing
  field's own postings (`relatedFilters` in `document-reads.ts`), so a join stays a
  set operation over the one dense identifier space. Never read the
  referencing collection and filter it in memory, and never let a reference
  the collection does not declare pass as a clause matching everything or
  nothing: that is `UnknownReference`.
- A change that writes more than once in one transaction — a batch, a delete
  cascading or clearing what names it — threads one `Pending` overlay and
  reads every document, id and unique value through it. A transaction sees
  committed state, so a second write built on a fresh read undoes the first,
  and two writes each pass a check the other already answered. Atomicity stops
  at one partition: a transaction writes only its own partition's keys, so two
  tenants that share a shard never commit together, and nothing relies on a
  colocation a move would end. There is no cross-partition write, a scatter
  reads, and a write spanning tenants or parts is a workflow (an orchestrated
  saga with idempotent steps and compensations) — never two-phase commit.
  Sagas run on `effect/workflow` over `db.workflowEngine` (`workflow-engine.ts`,
  the one file that touches that unstable API): executions, activity results,
  deferreds and clocks are recorded in the global partition, a recorded step
  never runs again, unfinished executions resume when their workflow registers,
  Tenant writes go through `tenantWriteActivity` (idempotency key per step),
  and `startFromOutbox` starts them from a Tenant's outbox. For nearly every Tenant the partition is the Tenant. A Tenant
  too large for one Shard may be divided into parts, and then the partition is
  the part: `db.forTenant` refuses a divided Tenant rather than answering for a
  fraction of it, `db.forPart` reaches one, and a question about the whole is a
  scatter over `topology.subdivision.keysOf`. Below routing a part is a Tenant,
  so it keeps the same isolation and local intersection within itself.
- A scan that stops early passes `limit` to `engine.scan` rather than cutting
  the stream with `Stream.take`. A stream pulls an iterable thousands of
  entries at a time, so a take of a few rows still reads thousands; the limit
  is what lets an engine stop at the source. Every engine honours it, and
  `test/db-kv-engines.test.mjs` holds each to the same answers.
- One payload written through either door (documents or KV) answers the same
  through every lens — id/key, equality, range and order, terms, measures,
  edges, geometry, similarity — after a backfill, on a follower and after a
  restore, on every engine: `test/db-multimodal-conformance.test.mjs` is that
  matrix, checked against an exact model. A new lens or write path joins it.
- Search phrase acceleration uses adjacent word-pair postings: two words are
  exact, longer phrases verify candidate order. Synonyms expand single words at
  query time. Ranked scatter sums matching-corpus statistics before scoring each
  partition, never merges incomparable local BM25 scores. It provides no
  cross-partition snapshot. Text plus vector uses bounded weighted reciprocal
  rank fusion under the same structured filters; qualify it against exact
  rankings (`test/db-search-ranking.test.mjs`). HTTP/SDK/CLI carry hybrid options,
  corpus statistics and operator-only scatter together.
- One transaction is one batch, and that is the whole durability story: a
  killed process loses no commit that returned, and a write-ahead log
  truncated by a power cut costs a suffix rather than leaving holes. Upkeep
  runs in batches of bounded size, and an interrupted pass is either a state
  the reader already handles (a seal, a compaction, a snapshot under an id
  nothing names yet) or one the partition refuses: `rebuildLenses` and
  `reindexLenses` run behind a persisted mark, reads and writes fail with
  `LensesRebuilding` until the last batch clears it, and a database finishes an
  interrupted run when it opens (`resumeMaintenance`).
  `test/db-durability.test.mjs` holds the store to all of it by killing real
  processes; anything that makes a write span two batches breaks it.
- A scan of a partition's records begun at log position `p`, followed by the
  events after `p` applied by version, is the partition as of the last of them.
  This holds because records are single values, versions only grow and
  identifiers are never reused, and it is how a copy is taken without stopping
  the writer: `seed` (and with it `db.movement` and `levelFollower`) and
  `snapshot` rely on it. Keep them on it rather than locking the writer for the
  length of a copy. A seed of a source that has compacted writes what it
  copies as the copy's first snapshot too, recorded at the compaction point in
  its last batch, so the copy can still `rebuildLenses`.
- A read of several steps — resolving a query, then reading what it named —
  answers from one snapshot of its shard (`store.reading`; every engine's
  `snapshot`: a read transaction on a second connection for SQLite,
  a RocksDB transaction, an array the memory
  engine never mutates). Document, KV, event, time-series reads and a backup
  export each run in one. Writes, upkeep and the beliefs a partition handle
  keeps (its revision, lens state, fence and relocation) never read a snapshot: a stale
  fence kept as current would let a write through that the partition refuses.
  So everything under the writer's permit reads the engine as it is, and so do
  the reads that fill a belief; a snapshot is taken at its first read, never
  later.
- A query reads each clause only up to a cap (`probeCap`, 4096): a clause that
  fits is an exact set; an AND checks its broad clauses per candidate against
  the candidate's manifest, and an ordered read checks a broad `where` per row.
  That check (`holds` and `inRange` in `kv-store.ts`) must give exactly the
  lens's answer — the lens's one order, a one-sided range kept to its bound's
  kind — and `test/db-bounded-evaluation.test.mjs` compares the two.
- A read that stops early — a page after a cursor, or the first matches of an
  unsorted read — resolves with options (`resolve(query, { after, limit })`):
  a window of identifiers at a time, each window the cap rounded down to a
  power of two so it never straddles a sealed segment, jumping to the next
  identifier any posting list holds and stopping once the caller has enough.
  Terms, equalities and edges are one seek per window; ranges and term
  prefixes are checked per candidate. `findPage` in identifier order and
  `findMany` with a limit and no order or search read only what they return.
  A range or term prefix alone has no windowed form; given `within` (a list
  every match is known to be in — documents pass their collection's postings)
  it is driven by that list, each candidate checked, and a read spends at most
  the cap in checks before evaluating the query whole, once: thinly scattered
  matches cost no more than they did. `test/db-windowed-resolve.test.mjs`
  holds the windowed answer to the whole one across window and page sizes.
- The log is the source of truth up to the compaction point, not forever.
  Records are the snapshot, so `db.maintenance` compacts by truncating the log
  — after which storage tracks live objects rather than every write ever
  taken — and drops retracted records whose retraction is behind the cut,
  since nothing can replay an older event for them any more. Anything reading history must therefore
  handle being cut off rather than assume it can reach the beginning: an old
  cursor fails with `CursorCompacted`, `rebuildLenses` refuses with
  `LogCompacted`, and the state-reading equivalents (`reindexLenses` for
  postings, a state-derived export for backups) are what still work.
- An event cursor names its partition, the life of that partition
  (`PartitionStats.incarnation`: set by the first write, kept by a copy, a
  move or a follower, new once the partition is removed and written again) and
  a position in that life's log. A read refuses a cursor of another life with
  `CursorFromAnotherLife`; never read its position as a place in the new log,
  which skips every event of the new life up to it and tells nobody. Do not try
  to make positions unique across lives instead: a removal leaves nothing
  behind and a new life may be routed to another shard, so only the cursor can
  say which log it belongs to. A branch's lineage names each ancestor's life,
  so a source cursor carries on in the branch only up to the branch point of
  the life it was branched from. Position 0 is the start of every life.
  Cursors are stored inside the data (projection checkpoints, time-series
  state), so their encoding is part of the data layout (`CURRENT_FORMAT`), and
  changing it is a layout change crossed through the data-layout migration.
- The log is the transactional outbox: every write's event is in the batch
  that makes the change. A tenant's event read (and the KV change feed built on
  it) looks at a bounded stretch of the log and returns `{ events, cursor,
  more }`, where `cursor` moves past everything it looked at, matching or not.
  Consumers continue from that cursor, never from the last matching event, or a
  long run of other writes is read again forever. App code that must emit a
  message with a write does it through the same batch: `documents.write({
  emit })` records each message in the tenant's `zv.outbox` records inside the
  transaction that commits the changes, so the message exists exactly when
  they do. `outbox.read` pages the log the same way, skipping messages since
  removed; delivery is at least once, so consumers deduplicate by message id
  and `outbox.remove` what they have handled. A message id the outbox holds is
  refused, never replaced.
- A consumer that writes into the partition whose log it reads commits each
  batch of what it derives together with the cursor that batch reached, in one
  transaction, re-reading its cursor inside it (`txn.allocate` hands out
  identifiers there) — never the derived writes in one transaction and the
  cursor in another, which repeats or skips work when a run is cut off between
  them. A time series does this, and rebuilds into a new generation that
  replaces the one reads use in the same transaction as its last points, so an
  interrupted rebuild leaves the old series whole. A projection's `apply`
  writes outside the store, so it is at least once: it must be idempotent,
  keyed by `eventId`, and a rebuild clears the checkpoint before its reset.
  A materialized aggregate (`aggregates.refresh`) computes from one snapshot
  and publishes its results with that snapshot's log head as `checkpoint`, in
  one transaction that refuses to publish if the head moved: never a result
  newer or older than its checkpoint.
- A partition map carries routing and no data, so changing where an occupied
  range points is a relocation, not a map edit. `db.movement` copies the
  tenant's partition as it is (`seed`, then the source's log by `followAll` at
  the positions it holds there), unfenced, fences writes only for the last
  catch-up, and moves routing last; every step is recorded so an interrupted
  one resumes, carrying the copy on from the target's head — the target's
  positions are the source's — unless its seed never finished (`stats.seeding`,
  set by a seed's first batch and cleared by its last) or the source has
  compacted past that head, when it copies again (`levelFollower`, which also
  copies again a target ahead of or diverging from its source; a pass applies
  a bounded number of batches, so a tenant written faster than it is copied
  ends each round and the fence ends the rounds). Identifiers and positions are the source's own, so edges, event
  cursors and projection checkpoints carry on after a move. The fence is the
  partition's own (`ObjectStoreApi.fence`), never copied, and the store checks
  it under the partition's writer for every change — documents, time series,
  checkpoints, a restore, an allocated identifier — so a change either committed
  before it or is refused, and one last catch-up after fencing is complete. Routing is one record for every tenant in a
  rebalance, so it moves once, after all of them are copied — applying it while
  one was still uncopied would route a tenant to a shard that does not hold it.
  `topology.update` still refuses an occupied range.
- A tenant handle is never bound to a shard. Each operation it runs — every
  store call inside it, nested operations included — goes to the one placement
  routing names as the operation starts (`PartitionRouter.operations`), so a
  handle taken before a move works after it and no operation spans two
  placements: an identifier taken from the source's counter and written on the
  target was never copied, and the next write there could be handed it again.
  An operation holds an in-process lease on its placement until it ends (a
  stream until it is consumed); upkeep visits a partition only where routing
  places it, under one too. After routing moves, a move waits — up to
  `drainTimeout`, then `PlacementInUse` with routing moved and the source
  intact and fenced, for a resume — until no lease on the source is held, then
  drops the source partition whole, fence included: nothing can arrive there
  any more. Leases are in-process because the writer is; a restart holds none.
  What the source keeps is the map version that moved the tenant
  (`ShardStoreApi.relocate`), one of the shard's own records outside the
  partition's range and written in a batch before the first removal. Every
  routed call carries the map version it was routed by (`RoutedBy`, set by the
  router in the same step as the shard), and a partition refuses a call routed
  by an older map with `TenantRelocated` rather than answer it empty: an empty
  answer from a shard a tenant left reads as an empty tenant. The version only
  rises, and a call nobody routed is not checked. The in-process router is
  never behind its own moves, so there it is a defect; it exists for routers
  that hold a map of their own.
- A shard's tenants are the partitions holding any key, the reserved
  `zv.`-prefixed ones aside (`tenantsOn`), never a marker some layer has to
  remember to write. A tenant whose collections are gone still holds its log,
  identifier counter and receipts — and maybe time series or messages — and a
  move that left them behind would let it start identifiers and positions over
  under every cursor handed out before.
- Crossing partitions is a separate API, never a fallback. `forTenant` is
  single-partition by construction; `db.scatter` is the only thing that fans
  out, and it reports what each leg cost. A live question across Tenants does
  not fan out at all: it reads a cross-Tenant index (`db.crossTenantIndexes`),
  one collection's documents from every Tenant copied into a bounded set of
  derived shard placements. The index is derived, never authoritative: it follows each
  Tenant partition's log from a cursor kept per partition and committed in the
  same transaction as the entries that batch produced, and it trusts a cursor
  only in the partition life it was read in (`PartitionStats.incarnation`,
  written with a partition's first batch, kept by a copy, new after a removal).
  A cursor compacted past or from another life derives that partition's
  entries again from its records. Its refresh reads a partition soon after a
  write in this process or one its `notifications` stream names (a writer's
  change feed, `remoteChanges`; a follow loop); the sweep is the backstop. Plugins' `service:` partitions are never
  read. Defining one needs `database.indexes.manage`; querying needs
  `database.inspect`. A `Seq` names an object only together
  with its partition, so anything crossing that boundary carries both — and a
  query naming a bare identifier, an edge above all, is refused rather than run
  somewhere it means something else.
  Definitions freeze 1–32 derived shards; a source partition hashes to one so
  its entries and cursor still commit together. Query pages merge bounded chunks
  from those placements, with incarnation/query-bound continuation. Geometry,
  vectors and non-unique composites use source paths. A durable re-derivation
  marker refuses queries until complete; refresh resumes it after interruption.
  Index refresh status (last successful full pass and failures) is persisted in
  its registry. Database → Cross-Tenant Indexes consumes the public operations;
  query, selected index and continuation belong in the URL.
- A branch (`db.branchTenant`) is a new Tenant copied from another as of one
  position of its log, by `seed` with `{ branch: true }`: the records, then the
  source's log up to the position read once they were copied and no further,
  so the branch is the source at exactly that position however the source was
  written meanwhile. It keeps the source's identifiers, versions and positions,
  takes a new `incarnation`, and records its lineage (the partitions whose log
  it shares and up to where), which is the one way a partition accepts a cursor
  another issued: only up to that branch point, where both logs are the same.
  That is what keeps copied checkpoints and time-series cursors valid; never
  rewrite them instead. The lineage is written with the first batch and the
  seeding mark cleared with the last, all under the target's writer, and while
  the mark stands the partition refuses every read and write
  (`TenantBranching`); running the branch again, or the database opening,
  starts it over. Only the target is leased for the copy: the source is read a
  page per routed call (`scanRecords`), so it can move meanwhile and the next
  page is read where it went; never hold the source for the whole copy. What a
  branch leaves behind (`leave`, the outbox by default) is copied and then
  retracted in the branch's own log while the mark stands, never skipped in
  the copy, which would break the shared log; the namespaces are recorded
  beside the mark so a resume leaves the same ones. A divided Tenant branches
  part by part into a Tenant divided the same way, each part as of its own position:
  per-part consistency only, with no one moment across the parts. That is a
  decision, not a gap: cross-part writes are sagas, so a single cut could still
  catch one half done, and it would cost a primitive that holds several writers.
  `db.tenants` and `tenants/overview` report Tenants, a divided one as a single
  entry carrying its `parts` (`db.partitions` lists the keys). Merging back
  (`db.mergeBranch`, documented in `website/pages/api/database/index.md`) works
  per document from the branch point, no default winner, nothing written while
  a conflict is unsettled, writes through the source's documents API checked
  against the versions read, repeatable by state. A branch as of a past
  position (`asOf`, `asOfTime`) is made from the source's log, replayed from
  empty or from its stored snapshot; compaction never cuts past that snapshot,
  so snapshot plus log is the recovery horizon, and a point before it is
  refused (`LogCompacted`); `recoveryWindow`
  reports the reach. Its position is recorded with the seeding mark
  (`stats.asOf`) so a resume is as of the same point. A cut-off branch whose
  source is gone is removed at open; one
  waiting on a relocation finishes when the relocation does. A Tenant removal
  fences, drains and then removes; one that cannot drain lifts its fence, and
  one cut off after removing began is finished at open (its `removed` fence is
  the tombstone). A divided Tenant is removed part by part and stays divided.
- A reader that copies records and then follows the log (a copy, a branch, a
  follower, an export) takes a hold on the source's log (`holdLog`: a named,
  renewable, raise-only claim with a time limit, at most 64 a partition, taken under
  the permit `compact` takes) so compaction goes only as far as the lowest live
  hold and reports `heldAt` instead of refusing. A hold only prevents starvation:
  holds live with the writer, a move carries the live holds to the target before
  routing points there and again before the source is dropped, a remote reader
  holds through the leader transport, and correctness stays with the readers' own
  detection (`CursorCompacted`, `LogCompacted`). Never hold a source for a whole long read through a snapshot
  instead; a pinned read transaction is the failure this replaces.
- The export stream (`exportPage`, `db/export-stream.ts`) is the one way a
  Tenant is read out online: a page of records and a page of the log per call,
  entries applied by version, `consistent` once the log has been read to its end
  after the last record was, and true from then on. Its cursor is opaque, bound to
  the partition and its life, validated, and bounded; the hold lasts only until it is
  consistent; a divided Tenant is one export with a cursor per part, consistent per
  part. `exportTenant` is built on it, and so should any consumer (OLAP feed, replica,
  backup): do not reintroduce a snapshot-pinned export.
- A database image (`maintenance.image`) is a physical backup made through the
  ordered key-value interface alone: every key of every shard (topology and global
  included) from one snapshot per shard into an empty engine of any kind. It must
  stay engine-agnostic: no SQLite-specific, file-copy or engine-native path as the
  contract, and no raw-key import that bypasses the documents API. An image opens as an
  ordinary database; restoring one is an operator act with the Project stopped, never a
  route, because the database being replaced cannot authorize its own replacement.
  A native OLAP engine is never part of the core runtime (no native dependency): an
  analytics store is an external consumer of the export stream.
- Scheduled off-site backups (`node-backups.ts`) are images packed and sealed
  with AES-256-GCM per part (run and position as additional data), written to
  a target that passed `probeFileStorageGuarantees`, each object `ifAbsent`,
  the manifest last as the commit point. Each schedule has its own key,
  answered once as `recoveryKey`; credentials and keys are never answered back.
  A run is named components (`BackupComponent`): a Project captures
  `database`, `runtime` (`VACUUM INTO` of its runtime store) and `media`, and a
  managed app's Project also `app` (its recipe's named directories, see the app
  folder rule); the Platform captures `system-store` as records, applied only
  host-locally with the Platform stopped (`zelavis system-store import`,
  maintenance ownership). A drill opens what it restored; `drillFrom` drills a
  run on a machine holding only the target and the recovery key, recording
  nothing there.
- A restore says what to do about data already there — refuse, purge, or merge
  — and never guesses. Its label must name the tenant it is restored into, and
  it writes only into that tenant's own partition, so nothing in a backup can
  reach another tenant's records. An empty or purged tenant gets the backup's
  own identifiers back, reserved before anything is written (`reserve`) so
  nothing written meanwhile can take one; a retired record at one only lifts
  the restored versions. A merge, or a tenant where live records hold some of
  them, remaps them, and edges with them. Checkpoints and time-series state
  are positions in the old log, so a backup carries neither. A restore into the
  tenant a backup came from writes into that tenant's own log — a purge's
  retractions, then the backup's records — so its projections and series carry
  on from where they were and end where a rebuild over the whole log ends. A
  purge works a page of records per transaction, never the whole tenant at once.
- A schema version governs what is accepted next, never what is already
  stored: activating one rewrites no document's data. It does declare what the
  version implies safely (`deriveDeclarations`: prose → analyzer, numbers →
  measures, a single reference → edge, `GeometryField`/`VectorField` → spatial
  and embedding only because they state the coordinate model or the model,
  version, dimension and metric), and activation is a durable workflow
  (`schema-activation.ts`): intent, apply and re-derive postings, publish in
  one transaction that checks the intent and the collection's derived version.
  Refused activations restore the previous declarations; interrupted ones
  finish at open. Documents are written back only when a derived declaration
  changes what they post (an activation that changes no lens adds no event); a
  mark committed with the declarations (`zv.schema.rederiving`) stands until
  that backfill is done, so a run cut off partway is finished by the next one
  and never taken for done because the declarations already match. Hand-made declarations are never replaced by derived ones. `tenant.migrations` is the separate,
  explicit operation that brings stored documents forward, and its instructions
  are data rather than functions — inspectable, and reviewable before they run.
- Locality is declared, not inferred. Everything sharing a `PartitionKey` lives
  on one node, which is what keeps the intersection cheap. Tenant scoping is
  structural — the tenant is the partition, the first part of every key it
  writes — never a predicate a caller can omit, and never something each lens
  has to remember to name.
- Identifiers are dense and partition-local: each partition hands out its own.
  Global identity is `(PartitionKey, Seq)`; a globally unique id, or one shared
  by every tenant on a shard, would make posting sets sparse and destroy scan
  locality.
- Queries are data, not closures. A closure cannot cross a node boundary, so a
  router that accepts one can only ever answer locally.
- `DatabaseCollection.surface` is a first-class field. Use
  `surface: "content-studio"` for Content Studio content types and
  `surface: "database"` for raw database tables. Do not bury `surface` inside
  `metadata`.
- Schemas, projections, time series, events, and system views are all
  Tenant-scoped. A surface reaching them without a Tenant would show one Tenant
  another's definitions.
- Dashboard system views are built from the Tenant APIs, never from storage, so
  a view cannot name a physical table or survive into another Tenant's data.
- Names beginning with `zv` are reserved for Zelavis internals and must be
  rejected as collection names.

Bundle storage keys are authority boundaries. Validate the Project/system
owner, service identity, bundle identifier, storage prefix, and relative asset
path independently before composing a key. Filesystem root containment alone
does not prevent one Project from traversing into another Project's namespace.

System tables are not document collections. Tables such as `zv_collections`,
`zv_events`, `zv_schemas`, `zv_time_series_checkpoints`, and
`zv_time_series_points` are raw internal SQL tables. They are not created
through `createCollection`, are not accessed through `documents.*`, and are not
part of the collection event pipeline. Names beginning with `zv_` are reserved
for Zelavis internals and must be rejected as collection names.

Dashboard system views must be logical, shard-aware capabilities exposed by
`zelavis/db`; they must never select a physical shard's internal table or
raw SQL endpoint. Until those logical views exist, keep physical `zv_*` tables
out of the dashboard entirely.
