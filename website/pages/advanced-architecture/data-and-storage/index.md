---
layout: docs
title: "Multi-Model Sharded Database"
description: "Inside zelavis/db: append-only event log, multi-lens projections, SQLite and RocksDB engines, local physical sharding, remote shards, writer leases, and exact-layout migrations."
---

# Multi-Model Sharded Database

The database layer (`zelavis/db`) is the deepest architectural differentiator
in Zelavis. Rather than bolting a separate document store, time-series store,
graph store, queue, and sharding proxy together, Zelavis runs **one
event-sourced, tenant-aware object store** on a swappable ordered key-value
engine and projects each payload through multiple lenses.

## One Event Log, Four Lenses

Every mutation in a Zelavis App database appends an ordered, deterministic
event record to its Tenant partition log (or App-wide partition log). From that
single source of truth, the store maintains four queryable lenses plus durable
coordination primitives:

| Lens / Primitive | What it provides | Backed by |
|---|---|---|
| **Document lens** | Schema-validated JSON documents, optimistic concurrency (`expectedVersion`), TTL expiry, references, and secondary indexes. | Ordered KV + inverted posting indexes |
| **Column lens** | Declared typed columns extracted from document payloads for range queries, sorting, and tabular projection. | Ordered KV column projections |
| **Measure lens** | Time-series rollups, aggregates, and checkpoints derived deterministically from document history. | Partition log replay + checkpoint keys |
| **Graph lens** | Typed edges and traversal links between documents, maintained consistently with document lifecycle events. | Ordered KV adjacency entries |
| **KV, Outbox & Workflows** | Direct key-value operations, transactional outbox messages committed atomically with document writes, durable job/schedule/webhook entities, and idempotency receipts. | Same transactional write batch as the event log |

Because every lens derives from the same append-only log, transactional writes
can update documents, emit outbox events, and record idempotency receipts in
one atomic commit — and downstream analytics or replicas can consume a single
ordered change stream per Tenant.

## Swappable Storage Engines: SQLite and RocksDB

All store logic speaks to an **ordered key-value interface** rather than raw
SQL dialect features. Two storage engines are supported:

- **SQLite (default):** Zero external daemon, WAL mode with explicit fsync and
  integrity checks (`PRAGMA quick_check`), fast single-host and sharded local
  reads, compact physical backups via `VACUUM INTO`.
- **RocksDB (scale-out):** LSM-tree ordered key-value engine
  (`@harperfast/rocksdb-js`) for write-heavy or large-footprint workloads where
  SQLite's page-level write amplification becomes the bottleneck. On worker
  Nodes, RocksDB does not need to be pre-installed manually — when a Project
  places its first remote `rocksdb` shard on a supported worker, the Node Agent
  automatically fetches and integrity-verifies the pinned prebuild on demand
  into node-local `<agent-data>/agent/storage-engines/rocksdb` (no npm
  lifecycle scripts and no local compiler).

Both engines share the same store semantics, event log format, lenses, and
physical image backup interface (`zelavis projects create-image <id> <name>
--storage sqlite|rocksdb` converts byte-for-byte through the ordered KV
interface). Both libSQL targets are retired and not supported.

## Local Physical Sharding from Creation

Traditional platforms start with one monolithic database file and later force a
painful architectural rewrite when data outgrows one disk or node. Official
Zelavis Apps take the opposite approach:

- **Physically sharded from day one:** Even on a single Node, one logical App
  database maps stable virtual shard ranges across multiple physical SQLite
  files under the Project's data directory.
- **`tenant_id` is the normal first partition key:** Each Tenant maps cleanly
  to a virtual shard range. Queries inside a Tenant hit one shard; cross-Tenant
  queries use declared cross-Tenant indexes or bounded scatter-gather.
- **Exceptional Tenant subdivision:** When one single Tenant grows far larger
  than its peers, Zelavis can divide that Tenant into parts that each route and
  store like a Tenant of their own, while keeping unified Tenant totals and
  part-tagged export streams.
- **Same topology for scale-out:** Placing a shard on a remote Node uses the
  exact same virtual-range routing table and online relocation flow (copy →
  fenced catch-up → atomic route switch) that already works locally.

## Remote Shards, Read Budgets, and Durability Replicas

When an operator configures a Project's shard allocation (`zelavis
shard-placement set-allocation`), an App can place virtual ranges onto remote
worker Nodes:

1. **Grant & Fencing:** The App requests capacity (selecting `sqlite` or
   `rocksdb` per shard); Platform Fabric picks an eligible Node and commits a
   shard grant at a monotonically rising epoch. For a `rocksdb` shard, the
   grant prepares the target first and the worker Agent installs the pinned
   RocksDB prebuild on demand if not already cached. The remote Node Agent
   stores the shard's SQLite or RocksDB files under its own node-local data
   directory (`<agent-data>/shards/<hash>/`) and rejects any request whose
   signed 120-second shard access token carries an older epoch. Restarting the
   Project raises the epoch so a previous process can never write again.
2. **Relocation without in-place byte moves:** Moving a shard between Nodes
   allocates a new shard on the destination, relocates Tenants via copy +
   fenced catch-up + final routing cutover, and releases the old shard.
3. **Bounded remote reads:** Eligible Tenant reads and scatter legs execute
   directly on the shard's hosting Node — for **both SQLite and RocksDB**
   remote shards — under strict resource budgets
   (defaults: 4 concurrent reads per shard, 16 per Agent, 10-second deadline,
   32 MiB answer limit, and a work budget of 32 MiB stored data / 262,144
   entries / 4,194,304 postings). Exceeding the budget returns HTTP 422
   `read-budget-exceeded` whole rather than stalling the Agent or returning a
   partial answer.
4. **Durability replicas:** A local or remote shard can attach one durability
   copy on a different Node, fed from the primary's partition logs. Primary
   writes complete independently of the replica. Ordinary shard replicas are
   **non-promotable** and stay outside Tenant routing — multi-writer behavior
   is never implied.

## Lease-Guarded App Writer Failover

For App Projects that require automated writer failover across Nodes without
data loss, Zelavis provides an explicit **writer-lease** mode
(`ZELAVIS_PROJECT_LEASES_*`):

- A designated standby follows the primary writer's event log continuously.
- The System Store holds the authoritative writer lease `{ owner, epoch,
  acknowledgedHead }`.
- If the active writer fails or partitions, the old writer stops accepting
  writes once its lease expires (fenced locally), and the standby promotes via
  a single compare-and-set (CAS) in the System Store **only when its log head
  has reached `acknowledgedHead`** (`lostPositions === 0`).
- Fabric reconciles committed Project placement to the winning writer epoch and
  rejects stale dispatch and old Gateway grants.
- Lease-guarded Projects currently refuse remote shards (combining writer
  leases with remote shard grants requires a separate design).

## Platform Stores vs Project Stores

Zelavis strictly separates control-plane state from customer App data:

| Store | Path | Owner | Purpose |
|---|---|---|---|
| **Platform System Store** | `<data>/system/zelavis.sqlite` | Platform Engine | Projects, placements (`fabric.project-ownership.v1`), writer leases (`zelavis.db.writer-leases`), Auth sessions/principals/grants, service secrets, master secret fingerprint. |
| **Platform Identity Database** | `<data>/identity-database/shards/*` | Platform Engine | Platform users' private Auth database and scheduled backup metadata. |
| **Platform Services Database** | `<data>/services-database/shards/*` | Platform Engine | Private durable store for trusted Platform services (reached via `core.database` only). |
| **Project Databases** | `<agent-data>/projects/<id>/...` | Project Engine (via Node Agent) | Isolated per-Project multi-model sharded database (or third-party DB for managed apps). Never co-located in the Platform System Store or on the Platform HA DRBD volume. |

## Exact Data Layout Versioning and Migrations

Every engine release declares its exact `metadata.dataFormat` layout number and
**refuses to open any other layout**. There are no dual-format runtime parsers
or silent on-the-fly schema hacks:

- Updating the Platform never silently alters a Project's database layout;
  native Apps stay pinned to their exact engine version until upgraded.
- Crossing a layout version (for example layout 2 or 4 → layout 5, which binds
  event cursors to Tenant lives) runs an explicit, verified offline migration:
  1. Stop the App engine (for managed apps, the third-party website keeps
     serving while only the private bound Zelavis runtime stops).
  2. Export all partitions using the **old** engine under its own pinned Node.
  3. Replay document history, collections, constraints, outbox messages,
     durable entities, workflows, and idempotency receipts into a fresh
     database using the **new** engine, verifying every count and document.
  4. Atomically swap the new database in while preserving the untouched source
     beside it as `data.format-<n>-<timestamp>` until explicitly removed by the
     operator (`zelavis projects remove-retained-data`).
  5. If startup or recording fails, restore the original engine and data
     automatically.

## Related

- [Storage Engine Abstraction](/advanced-architecture/storage-abstraction/)
- [Database API](/api/database/)
- [Updating Without Downtime — Data Layout Changes](/architecture/updates/#data-layout-changes)
- [Zero-Downtime Scaling and HA](/advanced-architecture/scaling-and-ha-progression/)
