---
layout: docs
title: "Storage Engine Abstraction"
description: "How zelavis/db isolates all multi-model, sharding, replication, backup, and remote-shard logic behind an ordered binary key-value engine contract, plus the exact seam for future storage engines."
---

# Storage Engine Abstraction

Zelavis separates **database semantics** (documents, columns, time-series
measures, graphs, inverted postings, transactions, event logs, sharding,
relocation, writer leases, images, and encrypted backups) from **byte storage**
through two explicit, narrow interfaces:

1. **`KvEngine` / `KvReader`** (`packages/zelavis/src/db/kv.ts`) — the ordered
   binary key-value contract underneath every Zelavis App database, local or
   remote shard, and Platform identity/services database.
2. **`ZelavisSystemStore`** (`packages/zelavis/src/system-store.ts`) — the
   logical namespace/key/CAS contract underneath Platform control-plane state.

Nothing above `KvEngine` imports SQLite, RocksDB, or any native storage driver.

---

## Why Ordered Binary KV (and Not Generic Key-Value Wrappers)

General-purpose KV libraries (such as unordered string maps offering only
`get`/`set`/`delete`) do not satisfy Zelavis's indexing requirements:

- **Lexicographic byte order is mandatory:** Posting lists, column indexes,
  graph edges, and partition event logs are encoded into byte-comparable keys
  (`keys.ts`). Range queries and posting intersections walk sorted runs in
  order; an unordered store would force full-keyspace scans and in-memory
  re-sorting.
- **Atomic multi-key batches are mandatory:** A single document write appends
  the event log entry, updates the document payload, maintains column/search/
  measure/graph projections, emits transactional outbox rows, and records
  idempotency receipts in **one atomic write batch**.
- **Point-in-time snapshots are mandatory:** Multi-step reads (query planner
  resolving postings, then fetching document records) must observe one
  consistent state even while concurrent writes land.
- **Effect v4 (`Effect`, `Stream`, `Scope`) from the start:** Async, remote,
  or native-thread storage drivers implement the exact same interface without
  redesigning the store above them.

---

## The `KvEngine` / `KvReader` Contract

Every storage engine in `zelavis/db` implements `KvEngine`
(`packages/zelavis/src/db/kv.ts`):

```ts
export interface KvReader {
  readonly get: (key: Uint8Array) => Effect.Effect<Uint8Array | undefined, StoreError>;
  readonly scan: (prefix: Uint8Array, options?: KvScanOptions) => Stream.Stream<KvEntry, StoreError>;
  readonly bounded?: (budget: KvReadBudget) => KvReader;
}

export interface KvEngine {
  readonly get: (key: Uint8Array) => Effect.Effect<Uint8Array | undefined, StoreError>;
  readonly scan: (prefix: Uint8Array, options?: KvScanOptions) => Stream.Stream<KvEntry, StoreError>;
  readonly write: (writes: ReadonlyArray<KvWrite>) => Effect.Effect<void, StoreError>;
  readonly conditionalWrite?: (
    writes: ReadonlyArray<KvWrite>,
    conditions: ReadonlyArray<KvCondition>,
  ) => Effect.Effect<boolean, StoreError>;
  readonly coordination?: "engine" | "host" | "remote";
  readonly snapshot: Effect.Effect<KvReader, StoreError, Scope.Scope>;
  readonly bounded?: (budget: KvReadBudget) => KvReader;
  readonly close: Effect.Effect<void>;
}
```

### Required Behavioral Invariants

Any engine implementing `KvEngine` must uphold six strict guarantees:

| Invariant | Exact Rule |
|---|---|
| **Prefix-bounded range scans (`scanRange`)** | `scan(prefix, { from?, to?, reverse?, limit? })` operates strictly on the half-open byte interval `[lo, hi)` inside `[prefix, prefixEnd(prefix))`. `from` and `to` may only narrow the prefix, never widen it into another lens or Tenant. `limit` stops at the source iterator rather than buffering excess entries. |
| **Atomic batch writes (`write`)** | All `put` and `delete` entries in `writes` commit together or none do. |
| **True conditional writes (`conditionalWrite`)** | Every `KvCondition` (`{ key, value: Uint8Array \| undefined }`) is checked atomically inside the same destination transaction/serialization domain as `writes`. Returning `false` leaves every key untouched. **Read-then-unconditional-write fallbacks are forbidden.** |
| **Durability levels (`KvDurability`)** | `"crash"` (default): survives process termination without holes or torn commits. `"power"`: every acknowledged commit is flushed to persistent storage before returning. An engine that cannot guarantee `"power"` must explicitly refuse it rather than silently downgrading. |
| **Scoped point-in-time snapshots (`snapshot`)** | Acquires a consistent read-only `KvReader` bound to an Effect `Scope` (SQLite read transaction, RocksDB snapshot-isolated transaction, or immutable in-memory view). Closing the scope releases underlying reader resources deterministically. |
| **Pre-copy read budgets (`bounded`)** | Optional capability required for remote shard reads. Checks `KvReadBudget` (`remainingEntries`, `remainingBytes`, `spend`) **before** copying values into memory, defecting with `ReadBudgetExceeded` rather than returning a partial answer or allocating unbounded memory. Both direct reads and snapshots must enforce the budget (`boundedEngine`). |

### Composable Serialization & Group Commit (`exclusiveKvEngine`)

Embedded engines whose native file lock guarantees single-process ownership do
not need to re-implement compare-and-set batching or group-committed fsync.
`packages/zelavis/src/db/engines/exclusive-kv.ts` wraps any `KvEngine` with:

- A scoped per-file `Semaphore` serializing `write` and `conditionalWrite`
  (`coordination: "engine"`).
- Optional bounded group commit (up to 64 queued transactions / 16 MiB per
  batch, 256 concurrent admission permits) sharing one `sync` flush per group
  for `"power"` durability.
- Ordered, uninterruptible close draining in-flight groups before closing the
  underlying engine.

---

## Shipped `KvEngine` Implementations

Five implementations prove the contract across local, embedded, decorated, and
networked storage:

| Implementation | Location | Backing Mechanism | Snapshots | Bounded Reads |
|---|---|---|---|---|
| **Memory** | `db/engines/memory-kv.ts` | Sorted in-memory array (tests & ephemeral hosts) | Immutable array copy | Supported |
| **SQLite** | `db/engines/sqlite-kv.ts`, `node-sqlite.ts` | Host-native `node:sqlite` or `bun:sqlite` + background WAL checkpoint worker on Node | Dedicated read-only connection transaction | Supported |
| **RocksDB** | `db/engines/rocksdb-js.ts` | `@harperfast/rocksdb-js` (local or on-demand verified prebuild on worker Agents) | Snapshot-isolated RocksDB `Transaction` | Supported (`makeBoundedRocksdbJsEngine`) |
| **Exclusive KV Decorator** | `db/engines/exclusive-kv.ts` | Wraps any exclusive local `KvEngine` with mutex CAS + group-committed fsync | Delegates to inner engine | Delegates to inner engine |
| **Remote KV** | `db/engines/remote-kv.ts` | Pinned-CA HTTPS client to a worker Agent's `createRemoteShardHost` with 120 s epoch-fenced tokens | Server-side scoped snapshot handle + paginated cursors | Enforced server-side on the worker Agent |

Because `database.maintenance.image(...)` copies keys and values strictly
through `KvEngine.scan` and `KvEngine.write`, physical images and encrypted
backups (`node-images.ts`, `node-backups.ts`) convert byte-for-byte between
any supported local engines without decoding documents or replaying events.

---

## The `ZelavisSystemStore` Contract

Platform control-plane metadata (Projects, placement records, writer leases,
Auth sessions/principals, service secrets, master-secret fingerprint) uses a
separate logical contract in `packages/zelavis/src/system-store.ts`:

- `namespaces()`, `page(namespace, { limit, after })`, `list(namespace)`
- `get`, `set`, `setIfAbsent`, `delete`
- `compareAndSet(namespace, key, expectedUpdatedAt, value, expectedValue?)`
  (with ABA protection via optional `expectedValue`)
- `compareAndDelete(namespace, key, expectedUpdatedAt, expectedValue?)`
- Optional `exportSnapshot(destinationPath)` for engine-native verified atomic snapshots
- Optional idempotent `close()`

Shipped implementations are `createMemorySystemStore` (`system-store.ts`),
`_sqlite-system-store.ts` (Node), and `_bun-sqlite-system-store.ts` (Bun).

During live `2 -> 3` HA storage cutover (`zelavis ha cutover`), the cutover
orchestrator (`_node-platform-state-cutover.ts`) never imports SQLite directly.
Instead it delegates System Store transfer to a `PlatformSystemStoreTransferDriver`:

- **`sqliteSystemStoreTransferDriver`** (default for local SQLite System
  Stores) delegates to `snapshotSqliteSystemStoreFile` in
  `adapters/storage/_sqlite-system-store.ts` (`VACUUM INTO`, `PRAGMA quick_check`,
  and exact record-count parity).
- **`createLogicalSystemStoreTransferDriver`** transfers any non-SQLite
  `ZelavisSystemStore` purely via `namespaces()`, `page()`, and `set()` with
  exact record-count verification.
- Meanwhile, `identity-database/` and `services-database/` are transferred
  engine-agnostically while closed (preserving SQLite, RocksDB, or any future
  closed on-disk shard layout).

---

## Adding a Future Storage Engine: Unified Extension Seam

Every layer above and around `KvEngine` is designed so adding a third persistent
storage engine requires **zero changes** to database semantics, lenses,
postings, replication, movement, leases, backups, remote KV transport, grant
signing, placement capability checks, or live HA cutover:

| Layer | Unified Extension Mechanism |
|---|---|
| **1. Engine registry & types** | `db/storage-engine.ts` defines the single source of truth (`STORAGE_ENGINES`, `EngineName`, `DEFAULT_STORAGE_ENGINE`, `SCALE_OUT_STORAGE_ENGINE`, `storageEngineLabel`, `storageEnginesFromLabels`). `db/engines/registry.ts` defines an exhaustive `Record<EngineName, LocalStorageEngineDescriptor>` — adding a new engine name to `STORAGE_ENGINES` produces a compile-time error until its `openKv`, `openShard`, `supportsPowerDurability`, `requiresPrepareBeforeCommit`, `shardPath`, and `matchesUnlabeledBackup` entries are registered. |
| **2. Local host, images & backup upgrades** | `db/node-host.ts`, `db/node-images.ts`, and `db/node-backup-upgrade.ts` dispatch purely through `getLocalStorageEngine` and `identifyUnlabeledBackupEngine` (zero hardcoded `switch` statements or engine-specific durability checks). New backups carry `.zelavis-backup-engine` so restored backups identify their engine generically. |
| **3. Remote shard grants & high-water store** | `core/agent/app-shard-grant.ts` derives domain-separated Ed25519 signing contexts (`zelavis-app-shard-<engine>-grant-v1\n`) and `schemaVersion: 2` high-water records automatically for any non-default `EngineName` while preserving `schemaVersion: 1` for the default engine. |
| **4. Worker Agent capability advertisement & placement** | `_remote-shard-host.ts` registers an exhaustive `Record<EngineName, RemoteShardEngineDriver>` and advertises `storageEngines: ReadonlyArray<EngineName>` over `/v1/health`. `remote-node-sources.ts` maps advertised engines into `zelavis.storage.<engine>=ready` Fabric labels, and `platform/app-data-placement.ts` filters candidate Nodes through generic `nodeSupportsEngine(node, engine)` capability checks. |
| **5. Platform System Store live cutover** | `ZelavisSystemStore` supports optional native `exportSnapshot`, and `_node-platform-state-cutover.ts` delegates through `PlatformSystemStoreTransferDriver` (`sqliteSystemStoreTransferDriver` or `createLogicalSystemStoreTransferDriver`). |

### Policy Note

Per Zelavis's storage engine policy, **SQLite** (default) and **RocksDB**
(scale-out) remain the only two supported persistent storage engines today.
Maintaining the strict `KvEngine` contract alongside the exhaustive
`LOCAL_STORAGE_ENGINES` registry and capability-driven placement/cutover layers
guarantees that any future engine can plug in cleanly without breaking existing
subsystems.

## Related

- [Multi-Model Sharded Database](/advanced-architecture/data-and-storage/)
- [Process Model and Live Handover](/advanced-architecture/system-internals/)
- [Zero-Downtime Scaling and HA](/advanced-architecture/scaling-and-ha-progression/)
