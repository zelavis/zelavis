# zelavis

## 2.0.0-alpha.48

### Major Changes

- 662e7c3: Change the license of the Platform from MIT to GNU AGPL-3.0-only. The SDK, the service and recipe contracts and the official services stay MIT. Plugins, recipes and frontends that use only the MIT-licensed SDK, HTTP APIs and manifest contracts may use any license. Releases up to `2.0.0-alpha.47` keep the license they were published under.
- b08b786: Remove the bundled `@zelavis/app` Project recipe package and run native Zelavis Projects directly in the Project role with one exact `engineVersion` pin and no `recipe`, `recipeStatus`, `recipeHistory`, or `recipeUpdateMode` fields.
  
  Breaking change, with automatic upgrades from every release up to `2.0.0-alpha.47`:
  - **Update now** converts stored Projects, and each stays on its engine until you upgrade it. Projects made by releases up to `alpha.15`, which recorded no engine, start again after `zelavis projects upgrade <id>`. An interrupted or failed update returns to the previous release with its own records.
  - The Platform can go back to `alpha.26` or later while no Project was created on, upgraded to or isolated by the new release. A downgrade without `--live` is refused.
  - A copy from npm or a source checkout whose Projects hold data older than `alpha.45` wrote is refused with nothing changed. Move its data to a server installation to bring it forward.
  - An installation over a release that kept its master secret in the System Store keeps that secret.
  - A Project upgrade that stops before its earlier data was moved no longer leaves the Project unable to start.
  - `ZelavisProjectCreateInput`, `POST /runtime/projects`, `POST /runtime/projects/:id/upgrade`, and `zelavis projects create|upgrade` enforce exclusive native (`engineVersion`) vs recipe (`recipeName`, `method`, `softwareVersion`, `installHostPackages`, `dataLayoutOnly`) options. `zelavis migrate-source <directory>` rewrites code that named `@zelavis/app`.
  - `@zelavis/hosting` plan limits require explicit `zelavis: boolean` alongside optional `recipes?: string[]`, and provisions persist `kind: "zelavis" | "recipe"`. Existing plans and provisions are converted when the service starts. A plan that named no recipes now sells native Projects only. Update the service right after the Platform.
  - Native Firecracker guest profiles remove `APP_VERSION` from `SHA256SUMS`.
  - Third-party recipes (such as WordPress) retain their recipe locks, acquisition, managed integration, and upgrade lifecycle unchanged.
- ae17509: Remove the LMDB engine and limit persistent database engines and image destinations to SQLite and RocksDB. SQLite remains the default. Unsupported engine names fail explicitly. Databases, images and backups written with LMDB cannot be opened in this release, and no migration tool is provided. If you chose LMDB, stay on your current release or export the data there first. Databases on SQLite, the default, are not affected.
- 1d58147: Replace deployment backends with Zelavis Isolation. Use Server → Isolation, `client.isolation` or `zelavis isolation` to inspect automatic selection, require a minimum or enable Docker for pinned HTTP images. Images use private networking by default. Choose a single writer with local snapshots or an explicitly stateless pool. Scale Hardened Linux HTTP modules and Docker images across approved workers using fixed counts or measured connection and request load. Replace the four-slot ceiling with budget admission and support automatic HTTPS coordinator failover for embedded stateless pools through a SQLite witness or three redundant ingresses with a dedicated etcd quorum. Pin peer identities using mutual TLS. Roll pinned image updates one healthy slot at a time and export encrypted stopped-writer snapshots manually or on an opt-in SFTP timer. The old routes, SDK, CLI, permissions and package subpath are removed. **Update now** renames `server.backends.view` and `server.backends.manage` to `server.isolation.view` and `server.isolation.manage` in stored API keys, accounts, roles and pending invitations, and going back to an earlier release restores them. `zelavis migrate-source <directory>` rewrites your own code and lists what it cannot. Fabric retains placement authority. Guard sandbox storage, restart, cloning, release changes and migration policy revisions.

### Minor Changes

- 662e7c3: Describe and call an App through more interfaces. An App derives its operations from its collections and workloads and serves them as OpenAPI, TypeScript types, GraphQL, SOAP, JSON-RPC, OData and Connect, and as MCP tools limited to what the caller may do. Use `zelavis app`, `zelavis types`, `zelavis mcp`, the SDK or the new API Explorer in the dashboard.
- 662e7c3: Give the Assistant more tools and set spending limits for it. A reply you stop keeps the text written so far. Deleting an account also deletes its Assistant threads.
- 662e7c3: Give the Platform and every App the same dashboard. Each runtime describes its own menu at `GET /runtime/menu`, so an App shows the pages its version has. Auth, Server, Extensions and Settings look and work the same in both. The Database page adds saved views, pinned columns and a preview of what a schema change does to existing data. The sidebar keeps its place while the page refreshes in the background.
- 983d3af: Cache repeated Tenant document queries in memory on SQLite and RocksDB. Clusters share encrypted results through Fabric Agents by default. Each cache lookup checks the committed partition revision inside its own snapshot. Hosts can choose local caching alone, Redis or Valkey, or disable caching. Native peers reuse authenticated TLS streams. All shared providers automatically bypass lookups and fills when measured costs outweigh reuse. They probe less often while sharing stays slow and resume on a faster hit. Set `cache.adaptive` to `false` to opt out.
- 662e7c3: Keep the master secret outside the data directory without any setup, export it for recovery and rotate it with `zelavis master-secret`. If you are locked out and have no working email, stop the Platform and run `zelavis recover-owner` on the server to set a new owner password.
- 662e7c3: Move a Platform onto replicated storage with `zelavis ha cutover`. It checks the copy before switching and returns to the original data if any step fails. Example Pacemaker and DRBD configuration for a second Platform server is in the repository under `distribution/ha`. You set up and test that failover yourself.
- 662e7c3: Look after Projects with less work:
  
  - Clone a Project for testing, with chosen fields masked, secrets and sessions left out, workloads paused and an optional expiry date.
  - Let a Project install recipe updates by itself. This is off until you turn it on for that Project.
  - Restore a managed app from a backup in one step.
  - Upgrading a managed app Project also brings its private Zelavis data to the current layout.
- 662e7c3: See and control more of the servers. `zelavis metrics` and the Resources page show live use of the host and each Project, with alerts and export to Prometheus or OpenTelemetry. A failed switch to HTTPS can be rolled back or tried again, and certificate requests respect the waiting time the authority asks for. Set when workers may update. Cloud servers that were emptied are removed automatically.

### Patch Changes

- 7a1199f: Stop and recover Project processes reliably on a busy Linux host. A process that was exiting at that moment, even an unrelated one, no longer fails the Agent with "Unverifiable kernel process identity". The Platform log now says why an interrupted update could not be settled yet.
- 7ddf7cb: Keep dashboard work going when the short-lived access token expires. File uploads, Assistant messages, service pages and API Explorer calls now renew the session and send the request again, and the Database page no longer asks a signed-in person to sign in.
- 3c89164: Update Effect to 4.2.1. Schedules without a time zone now keep their local time when the clocks change.
  
  Sagas on `db.workflowEngine` are safer to stop and replay:
  
  - An interrupted saga stays interrupted after a restart. Before, its completed steps could be undone and the saga then run to the end.
  - Shutting down no longer undoes the steps of a running saga, and each step is undone once however often the saga was replayed.
  - A step cut off because the saga was woken runs again instead of failing the saga.
  - Starting the same execution several times at once runs it once, and every saga waiting on the same child is woken.
  - Dates and error classes in payloads and results come back as such after a restart, instead of as plain JSON.
  - An interrupt no longer reverses a saga that finishes on its own.
  
  Key/value namespaces have a new `keys` read, which lists every live key at one moment.
- d08dd04: Keep track of where a Project runs when it moves to its standby server. Opening the Project at the wrong moment could make Zelavis forget the new server, a Project stopped at that moment could be started again, and a Project that had just moved could be started on the old server.
- 2ff5c52: Answer requests with very long runs of `/` or `.` in the path or Host header at once. Trimming them took quadratic time, so a single 15 KB request, sent without signing in, held the whole process for a third of a second.
- ed75d3e: New bundled Zelavis Apps now prefer Firecracker on a qualified host, then Hardened Linux, then standard process execution. Existing Projects keep their stored isolation mode through a Platform update. Compatible process-mode Apps can opt into a scheduled Firecracker migration with verification before cutover.
- ae17509: Support RocksDB power durability by synchronizing its write-ahead log before acknowledging commits. Ready transactions share a bounded WAL sync. Bindings without WAL synchronization refuse that durability.
- ae17509: Keep existing App shards on their pinned engine and use RocksDB for new primaries when the App scales out to another Node. The Agent installs the verified prebuilt binding on demand. Replicas inherit their primary's engine.
- eda2cfa: When an app needs a program the server does not have, the error names the smallest package set that provides it. An app missing only MariaDB was told to install the WordPress set, with a web server and PHP it does not use.
- 1d58147: Fix RocksDB writes, lookups and ordered scans for long indexed values. Restores and drills automatically add missing engine labels to verified copies of older backups. Drills open RocksDB backups with the RocksDB driver.

## 2.0.0-alpha.47

### Patch Changes

- b460688: Run Project engine and recipe upgrades asynchronously with live progress tracking (`POST /zelavis/api/v1/runtime/projects/:id/upgrade` with `async: true` returning `202 Accepted`, SDK `async` option, CLI `zelavis projects upgrade --async`, and dashboard polling), avoiding 30-second request timeouts on slow upgrades.
  
  Automatically remove empty pre-upgrade backups after a committed data-layout migration, keep non-empty backups safely retained, and move pre-upgrade backup management from the Projects overview cards into **Project → Settings**.

## 2.0.0-alpha.46

### Minor Changes

- db75481: Add operator-approved service principals, sealed in-process Platform access, lifecycle revocation and Marketplace permission consent.

### Patch Changes

- ecf2021: Keep App authentication records out of Database browsing, apply signup attempt limits before password hashing, and preserve pending OAuth second-factor sign-ins across engine restarts. Sign-in method lists stay responsive when an OpenID Connect issuer is slow.
- db75481: Add sealed per-service credentials and runtime-owned service workers. Authorize
  Ecommerce operations and add hosted checkout, customer portals, atomic signed
  provider events and durable fulfillment delivery, with Stripe settings and payment
  support on the Platform and native Apps.
- baf5c69: Keep native App engine upgrades responsive under dashboard traffic by reusing unchanged release metadata and avoiding duplicate verification within an upgrade step.
- 19b519a: Prevent intermittent HTTP 502 responses during live Platform updates and speed up App upgrades and rollbacks by disabling loopback keep-alive socket pooling on private host-to-worker/site fetches and moving full release artifact verification off the main event loop.
- db75481: Add Hosting Provider, an optional Platform service for selling Project plans
  through Ecommerce, enforcing quotas, and suspending Projects when payment lapses.
  
  Keep local Marketplace services scoped as extensions and let sandboxed service
  pages offer hosted links in the dashboard.
- baf5c69: Preserve existing MariaDB files when a restored or interrupted Project database is missing its initialization marker.
- 9f35b3f: Rename the exported `ZelavisStorageCoreServiceOptions` type to `ZelavisStorageSubsystemOptions`, and call the Platform's auth, database, storage, Fabric and workloads "subsystems" throughout messages and docs.

## 2.0.0-alpha.45

### Minor Changes

- 7fe8fb5: Add durable, default-closed registration settings for the Platform and each App. Password signup and first-time OAuth enrollment use the same policy. Existing users can sign in while signup is closed. Operators can read and change each policy through HTTP, SDK, and CLI.
- 7fe8fb5: Add conditional human account access administration through HTTP, SDK and CLI for the Platform and each App. Enforce delegated authority, protect privileged identities and rotate sessions atomically when access changes. Filter signed-in Project inventory by exact view grants.
- 7fe8fb5: Add password login and owner-enabled signup on native App site origins and Edge previews. Scope browser cookies and bearer routing to each Project and expose only the public Auth pages and self-session operations at site ingress.
- 7fe8fb5: Connect exact Project hostnames using DNS TXT proof. Platform owners can grant customers Project-scoped domain access. The dashboard, SDK and CLI share the same verification, activation and withdrawal operations.

### Patch Changes

- 7fe8fb5: Data-layout migrations now preserve references and graph links in compacted partitions when the target appears in a later import batch. App-wide replicated collections are refreshed after their documents have been restored.
- 9a5b41e: During a managed app recipe upgrade, Zelavis holds incoming requests until Caddy confirms that its reload finished. Provisioning and installation also retry transient download failures.
- d4ff459: Event cursors now name the life of the Tenant that issued them. A cursor held across Tenant removal and recreation is
  refused with `CursorFromAnotherLife` (HTTP 409, code `cursor-from-another-life`). The consumer can read again from the
  beginning. A move, a follower, and a copy keep the Tenant life. A branch can continue its source's cursors and merge
  back only within the source life it was branched from.

  The Project upgrade to data layout 5 reads layouts 2 and 4. It carries document history when the source log is intact.
  Layout 4 also keeps pending outbox messages, durable entity and workflow state, idempotency receipts, saved schema
  activations, and materialized aggregate definitions and results. App-wide collections are carried and cross-Tenant
  indexes rebuild from the migrated documents. Aggregate checkpoint cursors, derived time-series state, and old event
  cursors do not carry over. A compacted partition carries its final state. The upgrade refuses layout-4 branches
  because recreating them would sever their lineage. It also refuses divided Tenants and databases with shards or replicas
  on other Nodes.
- 7987555: A data-layout migration now replays document puts and deletions for live collections with uncompacted logs. It keeps their order, revisions, and times so time series can rebuild the same points. A compacted partition carries its final document state. The export is checked against the earlier engine's own reads, so a shard whose log reached that engine's export limit is refused instead of migrated with missing writes. A change-feed cursor issued before the migration is still refused; its consumer reads the feed from the start. Activating a schema now writes a collection's documents back only when the schema changes what they index, so an activation that changes no lens adds no change events.
- 5744998: A data-layout migration now keeps each document's version, creation and update times and expiry. Before, versions restarted at one, so a client holding a version read before the migration could later have a stale `expectedVersion` write accepted, once the document had been written that many times again, and overwrite newer data. Change-feed consumers restart from the beginning with a new cursor after migration.
- 9a5b41e: Installed Project hosts use less memory. They verify each selected engine in a short-lived process and keep supervising the engine after verification finishes. On systemd installations, the OOM scores favor reclaiming memory from Project processes first, and the Project Agent continues supervising other Projects after a child is killed. Live updates apply the refreshed scores to running services.
- 7fe8fb5: Retrying a completed workflow that returns no value now reads its saved result. Workflow replay also reuses saved activity and durable deferred results when their encoded value is undefined.

## 2.0.0-alpha.44

### Patch Changes

- 8a1210d: Verify installed engines on a worker thread, so the engine checks before a data migration no longer wait behind a busy Platform's request handling: the combined data migration and recipe upgrade of a managed WordPress Project fell from 75–89 s to about 55 s in the update gate. On a native App, **Manage version** now moves to an engine that writes another data layout with **Stop, migrate and switch** (the restarting upgrade) instead of the plain switch, which the Platform refuses across layouts. A call to a remote shard's Agent is now refused at its 15 s deadline even while it waits for a pooled connection; before, a silent Agent could hold a write until the Gateway gave up at 30 s.

## 2.0.0-alpha.43

### Minor Changes

- 0f0457f: Accounts and media can be imported from other systems: `POST /auth/accounts/import` (`client.auth.admin.importAccounts`, `zelavis auth import-accounts`) carries over profiles and PBKDF2-SHA256 passwords (Zelavis or Django format) and lists accounts whose hashes need a reset, and `POST storage/import` (`client.storage(projectId).import`, `zelavis storage import`) copies files from an S3-compatible bucket in resumable, checksummed pages.
- 0f0457f: A branch can be merged back into the Tenant it came from: per document from the branch point, applying what only the branch changed through the source's own writes, with conflicts (changed differently on both sides) settled explicitly per document and nothing written while one is unsettled. Available as `db.mergeBranch`, `POST …/tenants/:id/merge`, `client.projects.mergeTenantBranch`, `zelavis projects merge-branch` and the dashboard's Merge back; the Tenants overview reports `branchedFrom`.
- 0f0457f: Count collection documents in constant time using namespace counters maintained
  atomically with each record change. Replication, restore, copy, rollback, replay
  and reindexing maintain the same counts. The pre-release shard layout is now v4;
  older development layouts are explicitly refused and must be recreated.
- 4f6719c: Add holds on a partition's log. A reader that copies records and then follows the log takes a hold (`store.holdLog({ id, position, ttlMillis })`, `releaseLog`), and `compact` goes only as far as the lowest live hold and reports where it was held (`heldAt`) instead of refusing, so a long copy of a busy Tenant is not started over by every compaction pass. A hold is renewable, only ever raised, ends with its time (at most ten minutes) and is limited to 64 a partition; one below the compaction point is refused (`LogCompacted`). Branching a Tenant, a moved or followed copy and the export stream hold their source this way. Holds are in-process like the writer and only prevent starvation: the readers' own detection stays what keeps them correct.
- 0f0457f: Persist cross-Tenant index refresh timestamps and failures across restarts. Add a native dashboard page for defining, listing, refreshing, querying, paging and dropping indexes through the shared Project API.
- d57e446: Add cross-Tenant indexes to `zelavis/db`. `db.crossTenantIndexes` keeps one collection's documents from every Tenant in a partition of its own, fed from each Tenant's event log through a per-partition cursor that is committed with the entries it produced, so a live query across Tenants reads one partition instead of asking every Tenant. A Tenant that moves carries on from its cursor; one compacted past it, or removed and written again, is derived again from its records. Plugins' `service:` Tenants are never read. Indexes refresh in the background shortly after writes and on a sweep, and are available as HTTP routes under `database/cross-tenant-indexes`, `client.crossTenantIndexes(projectId)` and `zelavis cross-tenant-indexes`. Defining one needs the new `database.indexes.manage` permission, carried by `project.runtime.manage`; querying needs `database.inspect`.
  
  Partitions now record an `incarnation` with their first write, kept by a move or a follower's copy and new after a partition is removed, exposed in `PartitionStats`.
  
  A shard a move has left now keeps the partition-map version that moved the Tenant, and refuses a call routed by an older map with `TenantRelocated` instead of answering it from an emptied partition.
- 0f0457f: Separate App schema and collection/index definition authority (`project.data.define` / `database.define`) from record writes. Delegate exact data grants through the Project Gateway so POST queries work for read-only clients. Add the bounded Tenant change feed to HTTP, SDK and CLI, and distinguish collection updates/deletion in domain events. Allocate bulk-write identifiers and idempotency receipts in the data transaction instead of committing each allocation separately.
- 0f0457f: Collections can be filled from another system's CSV, NDJSON or JSON export: `imports.plan` (dry run with row-numbered problems and a checksum), `imports.run` (bounded, idempotent, resumable batches) and `imports.verify` (content and checksum comparison for cutover), through the SDK, `POST …/documents/:collection/imports/plan|run|verify` and `zelavis data import-plan|import-run|import-verify --file`.
- 4f99eca: A Project's data layout can change between releases, and the upgrade migrates it. Engine releases declare the data layout they write. A Platform update never moves a Project across a layout
  change: a native App keeps its engine, and a managed app's bound App stays on the engine that wrote its data (also after a restart), and its Project reports `dataLayout` so its card offers
  the upgrade even when its recipe is current. **Update recipe** then stops the Project, exports its database with the engine that wrote it, recreates collections, documents and schemas with the
  current one, verifies them, and swaps them in with the original data kept as `data.format-<n>-<time>`; a failure puts the original back. The response carries a `dataMigration` report. Document
  versions, change history and event positions restart, and idempotency receipts are dropped. The migration needs free space of about 3.5 times the data and fails, naming them, on record kinds it
  cannot recreate yet.
  Time series are not carried (their points are derived from the restarted event log; register the series again and rebuild it). The kept data is listed and removed from each Project card, over
  HTTP (`GET|DELETE /runtime/projects/:id/retained-data`), the SDK (`projects.retainedData`, `removeRetainedData`) and the CLI (`zelavis projects retained-data|remove-retained-data`).
- 0f0457f: Database images record a SHA-256 digest per shard and can be verified, deleted and pruned to the newest N, through HTTP, the SDK (`verifyDatabaseImage`, `deleteDatabaseImage`, `pruneDatabaseImages`), the CLI (`verify-image`, `delete-image`, `prune-images`) and a new Database → Images dashboard page.
- 4f6719c: Add database images: a physical backup of the whole database made through the ordered key-value interface alone, so any engine images into any other. `db.maintenance.image(destination)` copies every shard (topology and global included) from one snapshot each into an empty engine; on a Node host `POST database/maintenance/images` (`{ name, engine? }`), `GET database/maintenance/images`, `client.projects.createDatabaseImage` and `databaseImages`, and `zelavis projects create-image <id> <name> [--storage sqlite|rocksdb|libsql]` and `images <id>` write it as an ordinary shard directory under the database's `images/` folder, named, renamed into place only once whole. An image opens as a database in the engine it was written in. There is deliberately no restore route: replacing the live database is the operator's, with the Project stopped. All need `database.backup`.
- 0f0457f: Sagas across Tenants run on Effect's workflow model with a durable engine recorded in the database (`db.workflowEngine`): each completed step is recorded and never run again, compensations run on failure, unfinished executions resume after a restart, `tenantWriteActivity` writes each Tenant exactly once and `startFromOutbox` starts executions from a Tenant's outbox. Recorded executions are listed through `GET …/database/workflows/executions`, `client.projects.workflowExecutions` and `zelavis projects workflows`.
- 4326e6b: Give every Tenant its own storage partition in `zelavis/db`. Everything a Tenant stores (records, postings, its event log, identities, counters) now lives in one key range of its shard, with its own identifiers, its own log positions and its own writer. Isolation follows from the key layout rather than from each lens remembering to scope itself, and a transaction cannot touch another Tenant's keys. Shards written by earlier builds are refused with a format error: delete and recreate development databases.
  
  Confine full-text search and geometry to the Tenant and collection being queried. Term and cell postings were filed under the bare field path, so a search or a geometry filter with no other clause could return another Tenant's documents, or documents from another collection, and fuzzy search matched another Tenant's words.
  
  Stop a Tenant's event stream from stalling behind other writes. `events.read` returns `{ events, cursor, more }`: `cursor` moves past every log entry the read looked at, matching or not, and one read looks at a bounded stretch of the log. Projections and the KV change feed (`kv.namespace(name).changes()`, `POST …/kv/:namespace/changes`, `zelavis data kv-changes`) use the same page shape. Event ids are `${tenant}:${record}:${version}` and `nodeId` is the node that accepted the write, so both survive a move.
  
  Move Tenants verbatim. A move seeds the destination from a consistent image of the source (its records, then the log written while they were copied), keeps identifiers and log positions, fences the source inside the final commit, and keeps only the fence on the old shard, so cursors, projection checkpoints, idempotency receipts and graph links carry on. Backup export is consistent under concurrent writes, and a restore carries graph links to the new identifiers instead of naming whatever the destination gave those numbers to.
  
  Stop counters from wrapping. Identifiers are 48-bit and log positions and meta counters 64-bit; a full partition refuses with `PartitionExhausted` instead of reusing a number. A deleted record leaves a tombstone, so re-applying an old put no longer brings it back, and a follower's `apply` refuses a gap (`EventGap`) or a different event at a position it already holds (`ReplicaDiverged`).
  
  Bound reads and upkeep. A query reads each clause up to a cap and checks broad clauses per candidate against the record instead of reading them in full; an update rewrites only the postings that changed; `measure` is sparse. Sealing, reindexing, rebuilding, snapshots and compaction write in bounded batches; a rebuild or reindex cut off by a crash leaves the partition refusing reads (`LensesRebuilding`) until the database opens and finishes it, and a snapshot no longer holds the writer while it copies. Maintenance status is reported per Tenant partition from stored counters.
  
  Replicated collections may now hold graph edges between themselves; an edge to a collection that is not replicated is still refused.
  
  Stop reading the writer before every write. A partition keeps its revision, lens state and move fence instead of reading them, and the shard's writer generation and session, ahead of each commit; the conditional commit checks all of them, and a refused or failed commit makes the next operation read afresh. The move fence is now the partition's own and the store refuses every change behind it with `TenantMoving` (a 409 over HTTP), including time-series points, projection checkpoints and restores that previously wrote to the shard being left; it is never copied, so a moved Tenant takes writes on its new shard as soon as routing points there.
  
  Make time-series ingestion exact. Each batch of points now commits together with the place in the log it reached, so an ingest cut off by a crash, an engine failure or a move and then run again stores every point once; before, it duplicated the points written since the last checkpoint. `timeSeries.rebuild` builds a new generation beside the series reads use and replaces it in the same commit as its last points, so a rebuild cut off part way leaves the old series serving instead of a partly cleared one. Projection `apply` is documented as at least once and should be idempotent by `eventId`, and `projections.rebuild` clears the checkpoint before its reset, so an interrupted rebuild restarts from the beginning. `ingest`, `rebuild` and projection runs fail with a typed `TenantMoving` while a tenant is moved, a full log fails with `PartitionExhausted` (`resource: "log"`), and a move whose copy disagrees with its source fails with `TenantMoveFailed` instead of an untyped error.
  
  Let a collection index only the fields it queries. `createCollection({ columns })` (HTTP `columns` on collection creation, CLI `--columns`) indexes just those fields, each covering the fields below it, and `documents.setColumns` (`POST …/documents/:collection/columns`, `client.data(id).collections.setColumns`, `zelavis data set-columns`) changes the choice and rewrites the documents under it. Equality, `in`, ranges and single-field order on any other field fail with `UnindexedField` (400) instead of scanning; a reference must read a declared field. A document with 28 fields and four declared writes 47% fewer bytes on insert and stores 56% less once the log is compacted than the same collection indexing every field. A time-series mapper that throws or returns an unstorable point fails the ingest with `TimeSeriesMapFailed` (422) naming the event, and addressing a divided tenant as a whole throws `TenantDivided`, and an unknown part `UnknownPart` (both 400), instead of untyped errors.
  
  Read only what a page returns. `resolve(query, { after, limit })` reads the matching identifiers a window at a time from a cursor and stops once the caller has enough, so `findPage` in the default identifier order and `findMany` with a limit and no order read about a page's worth of postings and only the records they return, instead of the whole match on every call (and, for `findMany`, every matching record). A filter made only of ranges or text prefixes is driven by the collection's own postings (`within`), each document checked, and a call that spends the probe cap in checks without filling its page evaluates the filter whole instead, so thinly scattered matches cost no more than before.
  
  Resume an interrupted move from where it stopped: a seed marks itself unfinished until its last batch (`stats.seeding`), so a resume carries a finished copy on from the target's head and copies again only when the seed was cut off or the source has compacted past it. Restore an empty or purged tenant under the backup's own identifiers, reserving them first (`reserve`) so nothing written meanwhile can take one; a merge, or a tenant where live records hold some of them, still remaps. A backup no longer carries time-series state, which is a position in the old log, and applying an event marks its identifier taken. The documents implementation is split by concern into `document-*.ts` modules behind the unchanged `documents.ts` surface.
- f88cb26: Emit messages with a write. `documents.write({ emit })` records each message in the Tenant's outbox in the same transaction as the batch's changes, so a message exists exactly when the change it describes does, and `outbox.emit` emits one on its own. `outbox.read({ after, limit, topic })` returns messages in commit order with the same `{ messages, cursor, more }` paging as event reads; delivery is at least once, so consumers deduplicate by message id and `outbox.remove({ ids })` what they have handled. An id the outbox holds is refused (`MessageExists`, 409) and a malformed message (`InvalidMessage`, 400). The same through HTTP (`…/database/outbox/messages`, `emit` on `…/documents/write`), the SDK (`client.data(id).outbox`, `emit` on `documents.write`) and the CLI (`zelavis data outbox`, `outbox-emit`, `outbox-remove`, `--emit`). Reading needs only data-read authority.
  
  Read several steps from one moment. Every engine now takes snapshots (a read transaction on a second connection for SQLite and libSQL, a RocksDB transaction, remote libSQL's read transaction, an immutable array in memory), and document, KV, event and time-series reads and backup exports each answer from one, so a query no longer sees a write that landed between resolving its matches and reading them. Writes and a partition's own beliefs always read the shard as it is. SQLite and libSQL engines must be files: an in-memory database has no second connection to read a snapshot from, and is refused.
  
  Stop binding a Tenant handle to a shard. Each operation now runs against the placement routing names as it starts, under an in-process lease, so a handle taken before a move works after it (it used to keep writing to the old shard, refused for ever, and reading it empty), and no operation spans two placements. Once routing moves, a move waits for operations still using the old shard (`drainTimeout`, default 30 seconds; past it `PlacementInUse` with routing moved, finished by `resume`) and then removes the Tenant from the old shard entirely, fence included, instead of leaving a fence there for ever.
  
  Count every partition with data as a Tenant on its shard. Occupancy used to be a marker written with a Tenant's first collection and removed with its last, so a Tenant holding only messages, time series or history was not moved with its range and its data was stranded on the old shard. A Tenant whose collections are all gone now stays listed, since its log and identifiers move with it.
  
  Keep followers level. `levelFollower` brings a follower partition level with its leader from its own head, copying it again only when carrying on cannot be exact (nothing copied, a seed cut off, a leader compacted past it, or a follower that diverged or ran ahead, each reported), and `followLeader` keeps one level until interrupted; a move uses the same driver, with bounded catch-up rounds. Event reads take an inclusive `from` cursor.
  
  A move's seed of a compacted source now writes the copy's first snapshot, so a moved Tenant can still `rebuildLenses`. `terms()` no longer lists a word whose postings are all tombstoned. A `purge` restore retracts a page of records per transaction instead of reading the whole Tenant into memory and committing once per record; projections and time series carry on across a restore and end where a rebuild would.
- 0f0457f: Spread cross-Tenant indexes across bounded immutable shard placements, with
  ordered page merging and query-bound continuations. Add geometry, vectors and
  non-unique composite declarations through HTTP, SDK, CLI and dashboard forms.
  Persist re-derivation markers and refuse queries after an interrupted rebuild
  until refresh completes, instead of returning stale or incomplete entries.
- 0f0457f: A divided Tenant is backed up whole: one file holding a backup per part (`zelavis.db-backup.divided.v1`), restored part by part into a Tenant divided the same way, with an `empty` restore checking every part before writing any. The backup routes, `client.projects.exportTenant|restoreTenant`, `zelavis projects export-tenant|restore-tenant` and the dashboard's Back up carry both formats.
- 0f0457f: Durable entities: actors whose mailbox and state live in their Tenant's partition. `tenant.entities.send` keeps a
  message until a handler has processed it, one at a time per entity in arrival order; a handler's document writes,
  outbox messages, new state and reply commit with the message's processed mark, so its database effects land exactly
  once over at-least-once delivery, across crashes. A `primaryKey` dedupes resends, `deliverAt` delays a message,
  failed attempts are retried with a doubling pause and then marked `failed`, messages can be cancelled, and a mailbox
  holds at most 4096 unfinished messages. `db.entities.serve` runs handlers by type; in a Project the enabled `entity`
  workloads are the handlers. HTTP `…/database/entities/*`, `client.data(projectId).entities`, `zelavis entities`, and
  an entity workload's dashboard page show its entities, state and mailbox and send messages. The docs gain a table of
  what every channel promises about delivery.
- ac78c91: Durable Workloads. A job run is a message in its Tenant's mailbox, kept until the job's code has handled it
  (`workloads run` enqueues it, with `tenantId`, `input`, `primaryKey` and `deliverAt`). A schedule's next wake is a
  pending message saved before it is due and armed only where the database's writer runs; a fire missed during downtime
  runs once. An inbound webhook (`POST workloads/webhooks/:projectId/:name`) is verified by an optional HMAC secret,
  saved before it is answered and keyed by the provider's event id, so retries are recognised. An outbound webhook
  delivers outbox messages with topic `webhook.<name>` to its `url` at least once with an `Idempotency-Key` header.
  Webhook secrets are write-only. The entity runner now keeps an in-memory due index and sleeps until the earliest
  due time instead of reading every partition each second; its `sweepInterval` is a five-minute safety net. The
  delivery-guarantees page lists each channel.
  
  Writer leases and follower failover. A partition's writer lease (`{ owner, epoch, expiresAt, acknowledgedHead }`,
  changed only by compare-and-set) gates every change to the partition, so a writer that was paused past its lease is
  refused at its first write, before any follower may be promoted. A follower is promoted only when the lease has
  expired or been released and its copy holds the highest acknowledged position (`allowDataLoss` reports what may be
  lost); one compare-and-set raises the epoch. `db.writerLeases.hold|standby`, `GET followers/:partition/lease`,
  `POST followers/:partition/lease/promote|demote`, `client.followers(projectId).lease|promote|demote` and
  `zelavis followers lease|promote|demote`. A leased partition cannot be moved or removed until released. The Fabric
  planner never plans more than one replica of a runtime that holds a database. Inbound webhooks accept timestamped
  signatures (`signatureScheme: "timestamped"`), and the workload runner no longer polls: it is woken by definition
  changes, outbox commits and due times.
  
  The Platform serves the writer-lease authority at `/runtime/writer-leases/:partition`, with `httpLeaseStore`,
  `client.writerLeases` and `zelavis leases` for runtimes on other hosts. `pnpm release:qualify:failover` qualifies
  failover in separate containers (a `SIGKILL`, a partition and an unacknowledged tail). Requests to a leader are now
  interruptible, so a follower whose leader is partitioned can still be stopped and a standby promoted.
  
  Followers find the new writer from the lease alone (`endpoint`, `db.writerLeases.follow`), accepting data loss in a
  promotion needs `database.failover.accept-data-loss`, and the Platform audits every change of writer
  (`GET /runtime/writer-lease-audit`, `client.writerLeases.audit()`, `zelavis leases audit`).
  
  A writer lease can name its `standby`, the one follower its acknowledgments wait for; only that follower is promoted
  without accepting data loss (`NotDesignatedStandby`), so an acknowledged write is held by the follower that is promoted.
  
  Following and failing over a whole database scale with the changes, not the Tenants. The leader's change feed is a fixed
  ring (`feed`, replacing `changes`, which read every partition on every call), partitions are listed a page at a time
  (`partitions`), `followers.followAll` follows a database by the feed, and a Project fails over as one: a single lease
  over the whole database (`writerLeases.holdDatabase|standbyDatabase|followDatabase`) gates every shard with one check per
  write and always names its standby. A single write reached a follower in a median 5 ms with 500 Tenants and 6 ms with 4,000.
  `remoteChanges` keeps its shape over the feed; `zelavis followers feed|partitions` and `client.followers(id).feed|partitions`
  replace `changes`.
  
  A Project runtime's start is guarded by its whole-database writer lease: with `ZELAVIS_LEASE_AUTHORITY`, `_TOKEN`, `_NODE` and
  `_STANDBY` set it takes the lease before its database opens (`openNodeDatabase({ lease })`), or does not open; another node's
  lease is taken only as the lapsed writer's named standby, and a runtime superseded while serving stops.
  
  Projects can be lease-guarded by the Platform that starts them: with `ZELAVIS_PROJECT_LEASES_URL`, `_NODE` and `_STANDBY` set it gives
  each Project a lease capability (an HMAC over the Project and node, `/runtime/project-leases/:scope`) that opens that Project's lease
  for that node only, and the runtime takes the lease before serving.
  
  A node that follows one leader and leads a third now wakes its own followers: what a follower applies touches its change feed
  like a write does (followers chain).
- 0f0457f: An export page now holds at most `limit` entries in all: a divided Tenant's parts share it, a fair share each, starting each call where the last stopped, and the cursor's bound grows with the number of parts. A divided Tenant's restore that fails after earlier parts were restored answers `DividedRestoreIncomplete`, naming the parts restored and that a `purge` restore completes it.
- 4f6719c: Add the export stream: a Tenant read out a page at a time, its records and then every change since, from an opaque cursor. Apply the entries by version; once a page says `consistent` they are the Tenant as of one log position, and the same cursor keeps delivering changes, so one operation copies, backs up and feeds. Nothing is pinned between calls but the Tenant's log, held only until the export is consistent. A divided Tenant is one export whose entries name their part, consistent once every part is. Available as `db.exportPage` and `tenant.backups.exportPage`, `POST database/tenants/:tenantId/export` (needs `database.backup`), `client.projects.exportTenantPage` and `zelavis projects export-stream [--after CURSOR] [--limit N] [--until-consistent] [--output FILE]`. A bad cursor or limit is `InvalidExport` (400); a cursor the log has outrun is `CursorCompacted`/`LogCompacted` (now 409). `backups.exportTenant` is built on the stream, so a large Tenant's backup no longer holds a read snapshot for its length. `examples/analytics-feed` is a dependency-free consumer that keeps an analytics copy current, with a guide.
- 0f0457f: Account import carries bcrypt (`$2a$`/`$2b$`/`$2y$`, Django `bcrypt_sha256`), scrypt (Django) and Firebase Authentication's modified scrypt passwords (with the project's `hashConfig` and each account's `passwordSalt`). They are verified in plain JavaScript over Web Crypto, yielding as they run, and replaced by Zelavis's own PBKDF2 hash at their owner's first sign-in; the import report lists them in `rehashOnSignIn`.
- 0f0457f: Backups of managed apps, and restore drills on another machine. Each named directory of a recipe manifest says how a
  backup captures it (`backup: "files" | "recipe"`), and a managed app's Project backups gain an `app` component: the
  `files` directories copied as they are, and what the recipe's `backup` phase makes of the rest. The MariaDB recipes dump
  their database in one transaction while the site serves, with the shared `dumpMariaDb` from `zelavis/recipe` and the
  `mariadb-dump` they now pin beside `mariadbd` (the host's where they fall back to it, the image's own in the container
  method). A drill checks the `app` component. `drillFrom` drills any run on a machine holding nothing but the target and
  the recovery key: `POST …/runtime/backups/drills`, `client.runtime.backups.drillFrom`, `zelavis backups drill-from`.
  The release gate `pnpm release:qualify:backups` backs up a serving WordPress Project, drills and restores it, and
  drills the same run on a second, fresh machine.
- 0f0457f: Measures gain covariance and histograms, read from the measure lens alone, and Tenants gain materialized aggregates: immutable definitions whose results are published together with the log position they were computed at, through the SDK (`documents.covariance|histogram`, `aggregates.*`), HTTP and the CLI.
- 0f0457f: Each Project chooses its storage durability (`crash` or `power`), recorded beside its shards and used from its next start: `GET|PUT …/database/maintenance/storage`, `client.projects.databaseStorage|setDatabaseStorage`, `zelavis projects storage --durability`, and the dashboard's Database → Images page.
- 0f0457f: Scheduled backups capture a whole Project (database image, a consistent copy of its runtime store, and its media) and the Platform backs up its own System Store on its own schedules (`runtime/backups`, `client.runtime.backups`, `zelavis backups`, Server → Backups). A restored System Store is applied host-locally with the Platform stopped by `zelavis system-store import`.
- 0f0457f: Compaction now stops at a Tenant's stored snapshot, which with the log after it becomes the recovery horizon: a Tenant whose log was compacted can still be branched as of any point from its snapshot on, and `recoveryWindow` reports that reach.
- 0f0457f: Followers on other hosts. The leader's database serves everything a follower pass reads over its versioned API —
  partition stats, records and log a page at a time, holds on the log, acknowledgments, and a change feed of which
  partitions moved — through `GET|POST …/database/followers/*` (`database.replicate`, granted with
  `project.runtime.manage`), `client.followers(projectId)` and `zelavis followers`. `remoteLeader`, `remoteAcknowledgments`
  and `remoteChanges` in `zelavis/db` make that the same source `levelFollower` and `followLeader` read in-process, so a
  follower on another host seeds, carries on, re-seeds after compaction (the leader's `CursorCompacted` arrives as itself)
  and acknowledges what it committed, and the leader's `writeAcknowledged` waits on it. `db.followers.follow` keeps a
  partition of a database a follower and tells its cross-Tenant indexes after every pass; `followLeader` takes `wakeups`
  (the change feed) so a follower wakes on a write instead of polling. Log holds move with a partition: a move carries the
  live holds to the target. Cross-Tenant indexes take `crossTenantRefresh.notifications`, so a write they did not see is
  read without waiting for the sweep.
- 0f0457f: Remove the libSQL and remote libSQL storage adapters, public subpaths, optional peers and configuration. SQLite remains the default. RocksDB remains optional. Unsupported engine names are refused explicitly rather than falling back to another engine. Replication continues through Zelavis's engine-neutral event log.
- 0f0457f: Backup restore drills: restore a schedule's newest run into a fresh directory, open it, and record what it held with measured RTO and RPO, for Projects (`drillBackup`, `zelavis projects drill-backup`) and the Platform (`client.runtime.backups.drill`, `zelavis backups drill`), with a Drill button in the dashboard.
- 0f0457f: Scheduled, encrypted, off-site backups: cron schedules (Effect `Cron`) that image the whole database, seal it with AES-256-GCM per part under a per-schedule key answered once as `recoveryKey`, and write it to an S3-compatible bucket or directory that passed the conditional-write probe, manifest last; retention, recorded runs, verification and restore through HTTP, the SDK, the CLI and the dashboard's Database → Images.
- 0f0457f: Activating a schema version now declares what it implies, safely: prose fields become searchable, numeric fields measures, a single reference an edge, and the new `GeometryField` (`coordinates: "wgs84"`, `resolution`) and `VectorField` (`model`, `modelVersion`, `dimension`, `metric`) the spatial index and the embedding. Nothing is inferred from a field that does not state it, hand-made declarations are kept, and the next activation replaces only what the previous one derived. Activation is a durable workflow: intent, apply and re-derive postings, publish in one transaction; one whose declarations stored documents break is refused (`SchemaActivationRefused`, 400) and leaves the collection as it was, and one cut off by a crash finishes when the database opens. The answer carries `activation: { applied, skipped, documents }`. Pending activations are listed and resumed through `tenant.schemas.pendingActivations`/`resumeActivations`, `GET|POST data/schemas/collections/activations[/resume]`, `client.data(p).schemas.activations()`/`resumeActivations()` and `zelavis data schema-activations`/`resume-schema-activations`. The dashboard's content-type builder and schema editor offer Geometry and Vector fields and report what an activation declared.
- 0f0457f: Add bounded logical-schema import/export and standalone TypeScript generation
  through the database API, HTTP, SDK and CLI. Imports default to dry run, preflight
  immutable-version conflicts and activate only when explicitly requested. Schema
  versions are now claimed atomically under the partition writer.
- 0f0457f: Require explicit `--project-permission` grants when creating a Project-scoped service account. Naming a Project no longer silently adds operator, settings, identity or data authority; Platform-wide `--permission` grants remain separate.
- 0f0457f: The SDK client gains deadlines (`timeoutMs`), cancellation (`signal`), opt-in retries that repeat only idempotent requests or writes carrying an idempotency key (Effect `Schedule`, exponential backoff with jitter), typed failures (`ZelavisClientHttpError` with `code`, `operation` and `retryable`; `ZelavisClientTransportError`; `ZelavisClientAbortError`) and `pages()` for every cursor-paged operation.
- 0f0457f: Add phrase-pair postings, query-time synonyms, globally comparable scatter text ranking and bounded text/vector reciprocal-rank fusion. Expose typed search statistics, hybrid queries and operator scatter through HTTP, SDK and CLI with validation and parity coverage.
- 0f0457f: Databases take a `durability` choice when they open: `crash` (default) or `power`, which flushes every commit to the device on SQLite and is refused by RocksDB. Database health reports the engine and durability. Followers can acknowledge the positions they hold, and `writeAcknowledged` waits for a number of them before a write is treated as kept, failing with `FollowersNotAcknowledged` without undoing it.
- 0f0457f: Project storage gains quotas (total and per-file bytes, enforced on every write, import and upload) and signed, single-use direct uploads: an HMAC-bound link a browser sends bytes to without credentials, staged with their SHA-256 until an authorized caller confirms them, with abandoned uploads cleaned up. Available through `storage/quota`, `storage/uploads*`, the Platform's public `runtime/projects/:id/uploads/:token`, the SDK storage client, `zelavis storage quota|set-quota|create-upload|upload|confirm-upload|cleanup-uploads`, and the dashboard's storage page.
- b7e5333: Back up and restore a Tenant from the SDK and the CLI, and choose the restore mode over HTTP. `client.projects.exportTenant(projectId, { tenantId? })` and `client.projects.restoreTenant(projectId, backup, { into?, tenantId? })`, and `zelavis projects export-tenant <id> [--tenant T] [--output FILE]` and `zelavis projects restore-tenant <id> --file FILE [--into empty|purge|merge]`, reach the database's backup routes through the Project proxy and need `project.runtime.manage`. The restore route now takes `into` (`empty`, `purge`, `merge`); it used to ignore it and always restore as `empty`, so a purge or merge restore could only be run in-process. A restore mode that is not one of the three is refused with `InvalidRestoreMode` (400) before anything is written, where the JS API used to replay the backup over live data without checking that the Tenant was empty. The runtime API's `restoreTenant` takes the same options and returns the whole result (`tenantId`, `events`, `removed`, `superseded`).
- 362ae43: Branch a Tenant: `db.branchTenant(tenant, into, { outbox })` makes `into` a new Tenant holding a copy of `tenant` as of one position of its log (records, history, definitions, projection and time-series state and idempotency receipts), taken while the source keeps taking writes and while it may be moved: only the branch is leased for the copy, the source is read a page at a time. The source's undelivered outbox messages stay with it by default (`outbox: "leave"`, retracted in the branch's own log after the branch point) or are copied with `outbox: "copy"`. The branch keeps the source's identifiers and log positions and records its lineage, so a cursor or checkpoint from before the branch point carries on in it. A divided Tenant branches into one divided the same way, part by part, each part as of its own position (per-part consistency only; there is no one moment across parts). Until a copy is whole it answers `TenantBranching`; running the branch again, or opening the database again, finishes one that was cut off. Also `POST database/tenants/:tenantId/branch` (needs `database.restore`), `client.projects.branchTenant`, `zelavis projects branch-tenant --tenant T --to NEW [--outbox leave|copy]` and a Branch action on the dashboard's Database → Tenants page. Merging a branch back is not supported.
- 0f0457f: A Tenant can be recovered as it was at a past moment: `branchTenant` takes `asOf` (a change-feed cursor) or `asOfTime`, replaying the source's log from empty into a new Tenant while that log was never compacted, and `recoveryWindow` reports how far back each partition reaches. Both are on HTTP, the SDK (`branchTenant`, `tenantRecoveryWindow`), the CLI (`branch-tenant --as-of|--as-of-time`, `recovery-window`) and the dashboard's Branch dialog.
- 0f0457f: Removing a Tenant now handles divided Tenants (every part, the division kept), gives the Tenant back writable when calls do not drain in time instead of leaving it fenced, and finishes a removal cut off by a crash when the database opens. A cut-off branch whose source is gone is removed at open, and one waiting on a relocation finishes when the relocation does. The dashboard deletes divided Tenants and asks explicitly where a branch's outbox messages go.
- 4f6719c: `db.tenants` and the Tenants overview (`GET database/tenants/overview`, `client.projects.tenants`, `zelavis projects tenants`) now report Tenants, not partition keys: a divided Tenant is one entry with no shard of its own and a `parts` list (each part that holds data, with its shard, tables, documents, records and bytes), and its counts are the parts' sums. `db.partitions` (and `DatabaseRuntimeApi.partitions`) lists the partition keys, `DatabaseRuntimeApi.partsOf` and `forPart` reach a divided Tenant's parts, and `ZelavisTenantSummary.shard` is optional. The dashboard's Database → Tenants page shows a divided Tenant as one row with its parts, offers Branch on it and no Delete (which is refused for a divided Tenant). A divided Tenant's branch is consistent within each part, not across them; this is documented rather than changed.

### Patch Changes

- 0f0457f: Bun Project runtimes back up their runtime store and media like Node's: the runtime-store component copies the SQLite file through `bun:sqlite` there.
- 0f0457f: The CLI gains `zelavis nodes trust` and `zelavis data kv-has`, closing the last gaps an automated check now enforces: every public operation has a typed SDK method and a CLI command, or a stated exemption.
- bf41f4b: On a desktop screen the dashboard's sidebar no longer opens a Projects slide that repeats the overview page. Projects is an ordinary item of the root slide with the projects listed under it, and a project still opens its own slide with Back to the root. On a narrow screen, where the sidebar is the whole app, the slide stays. "Create project" is no longer highlighted on the Projects page, and the top bar reads "Projects".
- b2e08f1: A Platform update no longer moves a managed app's bound App to an engine that writes a different data layout. Engine
  releases now declare the data format they write (`runtime-artifact.json` `metadata.dataFormat`; a release that declares
  none is read as format 2, which every release up to alpha.42 wrote). A running bound App follows the Platform's engine
  only when both formats are equal; otherwise it stays on the engine that wrote its data, says why in its logs, and waits
  for its own recipe upgrade.
  
  The same rule applies when a bound App's host starts cold (after a reboot or crash): it starts on the engine its host last
  selected rather than being reset to the Platform's.
- ec60fac: Let long Platform handovers finish after the control request body has arrived. If the selection reply is interrupted, the installer finishes the inventory acknowledgement and verifies the selected generation before reporting success.

- c29d32a: A managed App waiting for a data-layout upgrade keeps serving requests without repeatedly querying its private host for the same engine decision.

## 2.0.0-alpha.42

### Patch Changes

- 65e65af: Refuse `install --stage-only --dry-run` before release preparation and correct installer guidance for default Traefik ingress and private management listeners.
  
  Correct Debian package removal to inspect its lifecycle argument and stop the Platform, ingress, dashboard socket and updater activation. Management requests can no longer restart the removed Platform. The removal hook leaves running services alone during package upgrades.

## 2.0.0-alpha.41

### Patch Changes

- e3cd867: Keep the dashboard, login, Project status, logs and repair APIs available during
  Project Agent conversion. Resume recovered sites before private integrations
  finish starting, and release expired or failed recovery holds so one Project
  cannot leave the Platform and other sites permanently unavailable. Allow cold
  Project hosts to finish their bounded startup before declaring them failed.
  
  Keep unused hosting backends lazy during conversion, include private integration
  failures in the owning Project's logs, and show App hosts and workers in their
  Project diagnostics.
  Private Project runtimes restore asynchronously after public recovery, with
  separate per-Project deadlines. Qualification covers both the previous-release
  update and the direct pre-survival Agent conversion on two CPUs and 4 GB.

## 2.0.0-alpha.40

### Patch Changes

- d07cc80: Update the separately supervised Linux Project Agent with the Platform while preserving Project process identities, placement custody and private App-host control. Durable process records, authenticated reconnectable host commands, kernel locks and client reconnection also recover surviving workloads after an Agent crash. Ordinary stops still stop workloads, and uninstall fences the owned unit cgroup.

  An Agent installed before this protocol needs one explicit conversion during Update now: Projects restart once while management and preview admission wait for recovery. Later Agent replacements preserve their processes. Agent failure is reported separately from the committed Platform engine. User-mode embedded Agents receive new code when their persistent host next starts; remote-worker and Bun replacement are not qualified by this Linux system-installation path.

## 2.0.0-alpha.39

### Patch Changes

- c038a76: The terminal fills its window: it was fitted to nine columns because the island holding it was an inline element, which also made typed text hard to follow. API keys are now a section of Server → Access with presets (Debug read-only, Operator, Project client), one-time display, rotation and revocation. A new read-only diagnostic, `zelavis debug processes` (`client.debug.processes`, `GET /runtime/debug/processes`, permission `server.debug.read`), lists the Platform account's Zelavis processes with secrets removed and flags a command running more than once side by side.
- 84b8e68: Two more read-only diagnostics behind `server.debug.read`: `zelavis debug updates` shows the last ten finished updates with the installer's output, which the updater now keeps so a failed update can still be read after the next attempt; `zelavis debug project <id>` gathers one Project's record, runtime log, related Platform log entries and processes in one answer.
- 5745c67: A Platform update is no longer rolled back because a Project is down. After the new engine takes over, a Project that is stopped or failed is reported in the log and left to the normal restoration of Projects that should be running; only a Project running at the wrong address, or stuck mid-transition, still fails the update.

## 2.0.0-alpha.38

### Patch Changes

- acf44d8: A Platform update no longer fails because a Project has leftover duplicate processes. When adopting a Project's running processes, identical extra copies of a process the plan already adopted (left by a replacement an earlier failed update never stopped) are stopped instead of making the whole adoption fail, and a genuine mismatch now names the process and the field that differs.
- c8c7ff0: A Project never runs two copies of the same process. Before a recipe process starts, any uncontrolled process of that Project running the exact same command (left behind when an engine was lost mid-start, or a failed update) is stopped first.

## 2.0.0-alpha.37

### Patch Changes

- 3548515: The Marketplace no longer offers a version your Zelavis cannot run. Each version on the allow-list now names the oldest Zelavis it needs, so a server is offered every app, plugin and frontend at the newest version it runs, and creating or upgrading a Project picks that version too. Installing a version that needs a newer Zelavis is refused before anything is downloaded, with a message naming the version to update to.
- 659cb13: The dashboard is now built with Fuzor. It is the same dashboard to use: every page is there and every page is now native: the Database workspace uses three grid libraries with draft recovery, Content Studio, Workloads, Storage and Media, the Marketplaces, Server and Fabric, the Assistant, Settings and the first-run setup were rebuilt, and **Update now** is in the shell on every page. Uploads from the dashboard keep their label, alt text and purpose (the Gateway removed them before). One build now mounts at any root path (`/zelavis`, `/admin`, `/`), the dashboard calls the Platform it runs in directly rather than over a guessed address, and the package ships only built output that needs nothing installed beside it. The previous React dashboard stays in the repository as `@zelavis/ui-legacy`, private and no longer shipped. Development uses the Fuzor checkout next to the repository when there is one, and the pinned npm release otherwise.
- 16739cd: Recipe updates that move an app to a new layout keep its site answering throughout. Reading a Project while it crossed to a new layout reported it stopped, and that closed its preview listener, so visitors were refused for a few seconds; a crossing Project now stays running to readers and to Edge. Processes a live upgrade starts now run from the new recipe's root, so after the next Platform update they are taken over instead of being started a second time (a duplicate web server, and a PHP-FPM that restarted every 15 seconds). Apps already upgraded by an earlier release are taken over too. A new release gate qualifies these against a server with a history: apps made by old releases, carried by live updates onto the new release, and every recipe upgrade answered without a single failed request.

## 2.0.0-alpha.36

### Patch Changes

- f803d6d: A managed app whose integration host had kept running through several Platform updates could fail **Update recipe** with "Recipe manifest does not match contract 1", because that host loaded the new recipe with its own older code. A host now checks only that a recipe is the locked one, never its content, so later recipes cannot trip it, and a host from an earlier release that cannot read a recipe it is about to load is replaced first. The app's own processes keep serving while it is. Requests that fail with a reference ID now record the full error under that ID in **Server → Logs** and the service journal, so the reference always leads to the cause.

## 2.0.0-alpha.35

### Patch Changes

- f7202e9: A recipe update that failed with "Update recovery required" is now recovered when the Platform reconciles, such as after **Update now**. Before, the recovery restarted the app's previous processes without the Project's placement, so the Agent refused them again and the Project stayed stuck. The app then runs on its previous recipe and can be updated again.

## 2.0.0-alpha.34

### Patch Changes

- f869f2a: A recipe update that replaces an app's processes, such as DokuWiki moving to the new `app/` layout, now works after the Platform has been updated. After **Update now**, the Platform takes over running apps without the placement it had handed out, so a replacement process was refused by the Agent ("A process could not be started") and the update needed recovery. The Platform now hands the current placement to every process it starts, including for apps it took over. A failed update of this kind is recovered when the Platform next starts, including through **Update now**.

## 2.0.0-alpha.33

### Patch Changes

- a68c62c: Creating a Project from an app or upgrading one now installs the app's newest listed version first, on the server, when it is not installed yet. This works the same from the dashboard, the API, the SDK and the CLI. A WordPress site created while WordPress came with the Platform now upgrades with one click: before, the Upgrade button failed with "listed in the Marketplace but not installed yet". App cards in the Marketplace no longer offer **Update**, because each Project keeps its own version and moves only when you upgrade it. Plugins and frontends keep their **Update** button.

## 2.0.0-alpha.32

### Patch Changes

- 2492a84: Upgrading a Project to a recipe the Marketplace lists but this server has not installed now works from the dashboard: **Upgrade** installs the recipe first, then upgrades. This is the case of a WordPress site created while WordPress came with the Platform. Before, the upgrade ran from the listing, which carries no install instructions, and failed with "Integration updates cannot change the app's deployment contract". Through the API, SDK and CLI such an upgrade is now refused with a message saying to install the recipe first.

## 2.0.0-alpha.31

### Patch Changes

- 43f76c4: Creating a Project from the form works again for a recipe the Platform bundles but has not switched on yet, such as Zelavis App. The form tried to download it from npm, the Platform refused, and no Project was created. It now installs each recipe the way the Marketplace does: a listed package is downloaded, a bundled one is switched on where it is.
- fc4b2dd: An installed app, plugin or frontend that the Marketplace now offers at a newer version shows **Update to** that version, and updating it takes effect at once. Before, installing a newer WordPress recipe was accepted but ignored until the Platform restarted, so Projects never offered the upgrade. The Platform picks the version from its allow-list, as it does for its own updates. After updating a recipe, its Projects offer **Upgrade** straight away. The same update is available as `POST /runtime/services/:name/update`, `client.marketplace.update(name)` and `zelavis marketplace update <name>`. `client.marketplace.services()` and `zelavis marketplace updates` list what can be updated.

## 2.0.0-alpha.30

### Patch Changes

- 7185b50: A third-party app's Project now keeps the application, and only the application, in `app/`: its site in `app/site` and its database in `app/db`. Everything Zelavis runs it with (web server and PHP configuration, pid files, logs, temporary files) lives in `.zelavis/server` instead, so recipe updates, new dashboard features and Platform updates never touch the application's folder. WordPress, DokuWiki, Drupal, Joomla, TYPO3 and PrestaShop use this layout (recipe contract 2). An existing Project moves to it with an ordinary recipe upgrade, live and without stopping: its site and database stay exactly where they are, only the Platform's own files move out of `app/`.
- e540a0d: A WordPress Project created before the recipe-based WordPress (alpha.26) upgrades from the dashboard while it runs: the Platform fetches what the new recipe needs while the site keeps serving, then holds the site's requests for the few seconds it takes to stop the old processes, take its folders over into the new layout (the same files, database, address, password and admin login) and start the new ones. Visitors wait instead of getting an error, and if anything goes wrong the earlier setup is put back and started again. Site previews and a Project's own domains now wait the same way during any such switch, instead of answering that the site is not running.

## 2.0.0-alpha.29

### Patch Changes

- da0251b: A Project that keeps failing to start is no longer prepared and failed again every 15 seconds: automatic starts back off after each failure (15 seconds, doubling, up to an hour), its failure reason stays on the Project, and starting, stopping, updating, upgrading or deleting it tries again at once.

## 2.0.0-alpha.28

### Patch Changes

- ec1e06e: Requests to a Project keep flowing while its Zelavis version is switched or its recipe is updated live: the Platform finds and reaches the Project without waiting for the operation (a managed app's integration runtime aside), so they pause only for the moment the engine is handed over instead of for the whole switch (which could exceed 30 seconds).
- b14db6c: Deleting a third-party app Project (WordPress, DokuWiki, Drupal, Joomla, TYPO3, PrestaShop) no longer breaks the next Project created from the same recipe with "The recipe package has no readable package.json." Projects of one recipe version share its runtime, which now runs from a copy kept beside the Projects instead of inside the first one; copies no Project uses are removed when the Platform starts.
- da2994f: A plugin or frontend installed, updated or uninstalled on a running Platform now takes effect without a restart: the Platform hands traffic to a fresh engine of the same release through the same handover that applies updates, so requests wait briefly instead of failing and no previous code stays loaded. Installing a Project recipe needs no reload; the next Project created or upgraded uses it.

## 2.0.0-alpha.27

### Patch Changes

- fd2b31c: The Platform now records the cause behind every "Action failed, Reference: …" message in a bounded, redacted log (and the service journal), read from Server → Logs, `client.logs.read`, `GET /runtime/logs` and `zelavis logs --ref`. Server → Terminal (`client.terminal`, `/runtime/terminal*`, `zelavis terminal`) gives principals with `server.terminal.use` a shell inside tmux as the Platform's unprivileged account, with a fixed `terminal` host package set that installs tmux. A recipe that is only in the Marketplace catalogue is installed before a Project is created from it (the Marketplace and the Projects form do it, and the server refuses otherwise), and the installed package then replaces its catalogue listing, so the Project is locked with the recipe's install methods instead of none. A service installed at runtime stays extension-scoped in the service list once the Platform recomposes, so its dashboard page stays sandboxed and its menus are not offered inside Projects.

## 2.0.0-alpha.26

### Patch Changes

- 7c7dab2: WordPress is now a recipe (`defineRecipe` install and start phases) run by the Platform's recipe runtime instead of a hand-written runtime module. Phases run in their own process under Node's permission model, the process plan is supervised and adopted after a restart, and the WordPress release is pinned in the recipe's `zelavis.project.install` manifest. A stopped WordPress Project made by an earlier version upgrades to it from the Upgrade action: its folders are renamed into the new layout and its ports, database password and socket identity are carried over, so its address, content, uploads and admin login stay as they were (the move is journaled and is reversed if anything fails). New Projects use the new layout.
  
  A running Project made from a recipe with a process plan now upgrades to a newer recipe without stopping: the new plan is reconciled against the running processes, unchanged ones keep serving, configuration-only changes reload in place and only changed processes are replaced in dependency order, with a durable journal and rollback to the previous plan on any failure.
  
  Managed apps (WordPress and any recipe that declares `managed`) upgrade their processes and their Zelavis integration in one transaction while running, and a recipe upgraded while stopped prepares the app the next time it starts.
  
  A recipe can place its data directories by name (`directories` in the manifest, `context.directories.named`). A running Project upgrades to a recipe that names another path without touching its data, and the data moves, atomically, the next time the Project starts from a stop.
  
  While a launch change replaces a serving process, public requests wait at the gateway instead of failing. `@zelavis/dokuwiki` is a second managed recipe (Nginx and PHP-FPM, no database) on the same path, and WordPress now declares its site and database directories by name.
  
  Recipes can declare `setup` values (templates over the Project's ports, directories, sockets, account and generated secrets) for an application's own installer: `projects setup <id> [--reveal]`, `client.projects.setup|revealSetup` and `GET|POST /projects/:id/setup[/reveal]`; revealing needs `project.setup.reveal` and is audited. `@zelavis/joomla` is the first recipe to use them. Host package sets `php-stack` and `mariadb-server` join `wordpress-stack`; `@zelavis/dokuwiki` uses `php-stack` alone.
  
  The dashboard has a Setup page for managed Projects (values, a Reveal secrets button and recent reveals), and the reveal trail is readable through HTTP, SDK and CLI (`projects setup-audit`). `@zelavis/wordpress` now needs the `php-stack` and `mariadb-server` sets; `@zelavis/typo3` is a fourth managed recipe.
  
  Recipes bring their own PHP: manifest `runtimes` pin a build per platform (address, SHA-256, size), unpacked once into `<data>/runtimes/<sha256>/` and offered as commands. WordPress, DokuWiki, Joomla and TYPO3 no longer need PHP on the host, run the PHP version they pin, and an upgrade can switch builds. The host package sets are now `nginx` and `mariadb-server`.
  
  Recipes bring their own web server too: all five managed recipes (WordPress, DokuWiki, Joomla, TYPO3, new `@zelavis/prestashop`) pin Caddy next to their PHP, so only MariaDB is still taken from the host (`mariadb-server`), and DokuWiki needs nothing from it. The recipe host unpacks `.zip` archives with plain Node, retries downloads that stumble, and the Platform prunes runtime builds no Project names.
  
  New `@zelavis/drupal` (Drupal 11.4.9 from drupal.org, pinned): the sixth managed recipe, on its own PHP 8.4 and Caddy, with Drupal's web installer fed from the Project's setup values. A runtime download may list up to three `mirrors` (other places holding the same archive, tried in order; the digest is the only trust).
  
  Recipes bring their own MariaDB on Linux x86_64 (pinned official 11.4.9 build as the `mariadbd`, `mariadb-install-db` and `mariadb` runtimes); a runtime's `hostRequirement` names the host requirement used on platforms without a build. WordPress, Joomla, TYPO3, PrestaShop and the new Drupal no longer need the `mariadb-server` host package there.
  
  WordPress, Joomla, TYPO3, PrestaShop and Drupal offer a second install method, `container`, that runs MariaDB from the official image (pinned by digest) through the operator's own Docker; the database code of all five is now one shared helper in `zelavis/recipe`. A process can be ready on its server's greeting (`readiness.greeting`), and `RecipeContext.account` carries numeric `uid`/`gid`.

## 2.0.0-alpha.25

### Patch Changes

- Enable Traefik as production ingress without requiring a domain. Publish a canonical HTTP fallback to the persistent Platform listener, keep fresh management listeners private, refuse foreign web-port owners, and activate ingress through Update now without restarting the proxy or Project processes. Publish watched Traefik configuration with a supported file extension and use Effect orchestration for adapter operations.

## 2.0.0-alpha.24

### Patch Changes

- Fix Database sidebar tables in native Apps and managed apps' bound Zelavis backends. Load the actual Project table catalogue, retain each table's Tenant, group logical system views separately, and revalidate persisted state after creation instead of keeping a local event copy. Empty databases return an empty catalogue without inventing a Tenant.

  Add Server → Database for read-only Platform System Store tables and paginated records, with secret values redacted and system-scoped `server.database.inspect` authorization. Expose matching HTTP, SDK (`client.runtime.systemStore`) and CLI (`zelavis system-store`) operations. Custom System Store adapters must implement namespace enumeration and bounded pages.

## 2.0.0-alpha.23

### Patch Changes

- Fix packaged dashboard hydration by keeping host bootstrap scripts out of the generated head's hydration order and using matching rewritten asset URLs in HTML and modules. Project Open shows loading progress, and runtime resolution releases waiting route loaders on API errors, redirects and cancellation without allowing an earlier navigation to resolve a later one. Production browser coverage now exercises Open and reload on desktop and mobile. Remove stale workspace overrides so React and React DOM use the declared 19.3.0 versions required by the React Router v8 stack.

## 2.0.0-alpha.22

### Patch Changes

- Fix managed Project Open routing using the exact verified frozen recipe definition. Preserve managed metadata in npm catalogues and reject stale release metadata. Existing WordPress Projects open through their private Zelavis runtime without changing recipe versions or interrupting the app. Overview loading leaves unused native API sections hidden.

## 2.0.0-alpha.21

### Patch Changes

- Managed third-party apps now have an ordinary private Zelavis App runtime with Auth, Database, Storage and Workloads available by default. Service setup exposes the native APIs, and successful API use automatically reveals the existing dashboard sections without adding a second Project card. Usage and workload state persist across recipe handovers and restarts, while the third-party app's processes and files remain untouched. Existing bound runtimes follow the qualified parent engine through the persistent host; native App engine pins stay unchanged.

## 2.0.0-alpha.20

### Patch Changes

- Activate managed app recipes’ SDK menus, REST/setup endpoints, operation discovery and disk-backed pages immediately in a Project-scoped integration runtime using the shared Effect handover. Keep third-party processes, app files, configuration and data untouched. Route managed control requests through the Project Gateway, correctly proxy scoped-package assets and refresh page URLs with recipe versions. Recover live integration selection and adopt its Agent host separately from the app supervisor. Qualify native App switches using version reports from plugins executing inside both real engines, rather than descriptor fields alone.

## 2.0.0-alpha.19

### Patch Changes

- Refresh managed app recipe integrations without stopping or provisioning the app. Stage verified recipe snapshots, persist the update intent, and commit metadata while preserving software, runtime configuration, data and process custody. Interrupted integration commits restore the previous recipe. The dashboard distinguishes managed Update recipe from native App engine upgrades; native Apps retain the shared Platform/App zero-downtime handover.

## 2.0.0-alpha.18

### Patch Changes

- Expose exact installed Zelavis App engine versions in the dashboard, SDK, HTTP API and CLI. New Apps default to the latest qualified engine; explicit selection freezes that engine's bundled App recipe. Running switches share the existing handover and durable rollback while preserving data and preview addresses.

  Keep future dashboard updates automatic when private Node pins and installed systemd templates change. Refresh host assets through the existing root inventory acknowledgement and qualify the packed candidate against the actual previous npm release before publishing, including App upgrades and downgrades under traffic.

## 2.0.0-alpha.17

### Patch Changes

- Settle cancelled Project reconciliation when preparation fails during shutdown, preventing an unhandled Promise rejection while keeping resource cleanup failures visible.

- Ship the published WordPress 7.1.3-alpha.2 recipe as the fresh-install default in the bundled allow-list. Refuse Platform releases whose shipped allow-list defaults differ from the qualified official service versions; publish changed services and refresh the snapshot before building the Platform.

## 2.0.0-alpha.16

### Patch Changes

- Share Node Platform and App engine factories, and use Effect scopes to close HTTP before stores during shutdown and failed startup. Add shared Effect admission and handover primitives and a Node supervisor with streaming ingress, exclusive writer transfer, generation checks and rollback, exercised against both actual runtime compositions.

  Add immutable recipe snapshots, a scoped kernel-locked journal with flushed release/generation checkpoints, and a Gateway broker that preserves replay protection and queued authorization across worker replacement. Reserve a fresh generation for every update attempt, including aborted drains, and bound the complete readiness probe.

  Run native Apps behind a persistent host and allow qualified running recipe upgrades through the existing HTTP, SDK, CLI and dashboard action. Persist an unfinished Project update, freeze the candidate separately, and acknowledge the Platform recipe lock before admission resumes. Failed lock commits roll back; reconciliation settles lost replies from proved host selection. Preserve deletion precedence and re-key surviving Gateway hosts over the Agent pipe.

  Seal full engine artifacts including their private Node and dependency-link graph, execute installed App locks through the exact release catalog, and retain qualified engine versions during Platform updates. Stage releases through the same script-disabled npm transport used by installations.

  Run the main Platform behind the same persistent host. Dashboard updates prepare an immutable release, drain accepted requests, transfer exclusive store ownership, probe adoption of running Projects, and acknowledge the root-owned receipt, current link and public version descriptor before resuming traffic. Preview listeners share admission and remain bound during transfer and rollback. User installations use the same handover.

  Enable the separately supervised Project Agent for every system installation; remove the optional Agent flag. Adopt WordPress daemon handles by exact execution identity and put Linux Unix sockets in shared installation data so the Platform and Agent can use them across separate private temporary directories. Preserve Project placement custody across engine replacement. Unexpected engine exit wakes the host for supervised restart.

  Explicit native App recipe upgrades select the latest qualified installed engine. New Apps use that same default, even on an older parent; parent upgrades and rollbacks preserve existing App engine pins. Public older-version selection controls remain planned.

  Breaking installation transition: installations without the persistent host and versioned runtime inventory need one full local installer run, which restarts the old process. The live installer refuses unsupported handover protocols; there is no legacy execution shim.

  Persist status refreshes under the same Project lifecycle permit as upgrades so a stale read cannot overwrite a recipe lock, update intent or deletion tombstone. Fleet views remain read-only for Fabric scheduling. Keep ordinary Platform startup ready while desired-running Projects reconcile asynchronously; require adoption proof only for engine handover.

## 2.0.0-alpha.15

### Patch Changes

- Use Effect v4 for Project lifecycle, native runtime drivers, recipe rollback and update orchestration; preserve durable deletion progress on interruption and enforce mandatory Effect usage.

## 2.0.0-alpha.14

### Patch Changes

- Fix custom recipe upgrades to freeze and execute the selected version, including relative imports, and restore the previous recipe and host descriptor when preparation fails. Allow exact-Project deletion after provisioning fails before a descriptor exists while preserving genuine cleanup errors. Refresh failed dashboard actions and show pending deletion with disabled lifecycle controls and explicit Retry deletion.

## 2.0.0-alpha.13

### Patch Changes

- Publish local Project sites through stable, separate HTTP preview ports. Dashboard site and WordPress Admin links use the server hostname instead of a private loopback address. Preserve site redirects and login cookies while withholding Platform credentials and refusing cross-origin cookie mutations.

## 2.0.0-alpha.12

### Minor Changes

- Expose the initial `zelavis/recipe` Effect v4 authoring contract with strict immutable manifests, independent software versions, explicit method selection, opaque secret references and validated process dependency plans. Project driver integration remains planned.

  Add `zelavis agent --operations-only` to execute signed installed host operations while refusing all process commands and leaving Project state unopened. The dedicated root endpoint and WordPress provisioning are delivered by the host-stack change in this release.
- Provision the WordPress host stack through a separately supervised, operation-only root Agent with signed, bounded requests and explicit server.packages.install authorization. System installs and updates configure the broker automatically; Project processes remain unprivileged. Project creation exposes the same package-install opt-in through the dashboard, HTTP, SDK and CLI. Package installation preserves existing host services and suppresses package-triggered starts; uninstall restores only the owned policy.

  Separate WordPress software pins from recipe revisions. The recipe no longer invokes APT or sudo or asks operators to run the Platform as root; its pinned WordPress archive is unchanged.

### Patch Changes

- bbe74e4: A Project created from a marketplace recipe the installation never installed (for example WordPress on a fresh server) no longer fails with "not shipped with this Platform". Preparing the Project fetches the exact locked version through the allow-list gate (authorized before the fetch, digest checked after) and freezes it into the Project.

## 2.0.0-alpha.11

### Patch Changes

- 4105a52: Updates no longer interrupt the dashboard. systemd holds each instance's port in a socket unit, an update prepares the new release while the old one keeps serving and then swaps once, so connections queue instead of being refused (no failed requests in a test that probed every 50 ms). Named instances update from their own dashboard, and user-mode installs (macOS, Linux without systemd) update by selecting the new release and asking for a restart. Run the installer once to add the socket; every update after that is live.

## 2.0.0-alpha.10

### Minor Changes

- 587d43e: Update a server from its own dashboard. The Platform checks npm for a newer version on its channel (at start and every six hours), a banner offers **Update now** on every page, and Settings has an Updates card; `zelavis update status|check|apply [--wait]`, `client.updates` and `GET /runtime/updates`, `POST /runtime/updates/check` and `/apply` do the same (`system.updates.view` / `system.updates.manage`). The unprivileged Platform only drops a request; a root-owned `zelavis-update.path` unit starts `zelavis update --run`, which looks up the newest version itself (never taking one from the request), refuses anything not newer, runs the installer embedded in the installed release, waits for the new release to answer, and rolls back to the previous release if it does not. The installer sets the two units up for the default system instance, `zelavis doctor` reports whether updates are armed (`update-watch`), and complete uninstall removes the units and the `<data>/update` folder. User-mode installs, named instances and macOS still update by running the installer again.

## 2.0.0-alpha.9

### Minor Changes

- 5027eb8: A server install ends with a URL you can open. The default instance of a systemd installation now listens on all interfaces at port 3000 instead of loopback, and the installer prints `http://<server-ip>:3000/zelavis` with the first-owner token, so there is no SSH tunnel to set up. The token still decides who may claim the owner account, the address is plain HTTP until the setup wizard's hostname step adds HTTPS, and there is no loopback-only server mode. User-mode installs and named instances stay on `127.0.0.1` unless given `--public`. Re-running the installer applies the new bind.

## 2.0.0-alpha.8

### Patch Changes

- e2f9e9c: Fix the Platform service crash-looping on a real Linux host. The Edge ownership lock lives in the root-owned installation prefix, and SQLite writes a database header (needing a journal file in that directory) the first time anyone locks an empty file, which the unprivileged service user cannot do, so every start failed with a misleading "already reserved". The installer now initializes the lock file as root and the service only takes the lock. Re-running the installer repairs an existing install. Ownership errors now name the real cause instead of always saying the lock is reserved.

## 2.0.0-alpha.7

### Patch Changes

- 02a8ba1: Remove the last native dependency. The local System Store now uses Node's built-in `node:sqlite` instead of `better-sqlite3`, which ships no prebuilt binaries and so needed a compiler (`make`, a C++ toolchain) on the server and failed to install on a plain Debian/Ubuntu host. The bootstrap no longer rebuilds anything, and the launcher silences Node's experimental-SQLite warning. The installed tree is plain JavaScript on the private Node.

## 2.0.0-alpha.6

### Minor Changes

- f22ba11: Install named Linux/systemd instances with isolated data, config, accounts,
  tokens, ports and independently selected private-Node releases. All entries
  continue using one TypeScript installation plan and canonical release templates.
  Only default may own host Edge, enforced by its persistent record and kernel
  reservation; secondary instances run with Edge off. Doctor and complete removal
  select an instance locally. Removing one preserves shared releases, commands,
  unit templates and package state until the last instance is removed. Debian
  packages own only an incoming payload; persistent releases and current links
  are installer-owned, so package upgrades retain versions selected by other instances.
  Receipts now record the selected port and Edge authority; old pre-release
  receipts are refused without migration. Zero-downtime updates remain planned.

  Exclude handed-down allow-list cache files and their exact atomic-write temporary
  names before collecting remote Project snapshots, avoiding a rename race during
  Agent dispatch while continuing to refuse other local Project data.
  Register graceful CLI shutdown before HTTP readiness so an immediate service
  stop closes the selected instance's data ownership cleanly.
- 9a51a3c: Add host-local installation ownership guards and read-only `zelavis doctor`. Install/removal are serialized by a kernel-released installer lock; Node/Bun Platform startup and maintenance share one data guard. Current receipts record source, entry, mode, instance, version and paths, and package/create installs use the same receipt-owned removal inventory. Foreign layouts, live data owners and occupied port 3000 are refused; force only permits command replacement. Old pre-release receipt shapes are refused without migration.

  Create forwards the invoking PATH only for conflict inspection while privileged bootstrap commands retain a fixed trusted PATH. Doctor reports installation, service, port and Agent host-feature state without changing files or taking locks. System repair/upgrade can stop and restart a matching owned Platform; zero-downtime updates and named instances remain planned.
- 15e0ed3: Move native release installation and complete uninstall into inspectable TypeScript plans with an injectable host. The installer entries now call `zelavis install` (`--from-release` for a staged tree such as a Debian package's); release templates remain the source for units and configuration. Keep existing tokens, account ownership and foreign-command diagnostics. Native services now bind to 127.0.0.1 by default; `--public` explicitly binds to all interfaces. Package acquisition, create-command changes, singleton locks and named instances remain planned.
- 57ba50a: Distribute through npm alone. A release is the published `zelavis` package: `install.sh` and `npm create zelavis` fetch the Node version the release pins from nodejs.org (checked against its published SHA-256) and the exact package from npm, run `npm install` with install scripts off and rebuild only `better-sqlite3`, then run `zelavis install --from-npm`, which assembles the release tree from the package's own installation assets. There are no release archives, GitHub release workflow, APT repository build, GPG keys, signing keys or CI secrets, and `zelavis install --from package` and `--source` are replaced by `--from-npm`.

  Host operations are plain manifests in the root-owned operations tree (the Agent refuses a manifest that is not a regular root-owned file that is not group- or world-writable when root ownership is required) and the Agent no longer takes `--operation-trust`. The marketplace allow-list is plain JSON served over https from `https://zelavis.com/allowlist.json`: the signed envelope, trusted keys and mirror sources are gone, while the sequence floor, expiry, https-only, no-redirect and size bounds stay. Release is `npm publish`; `pnpm allowlist publish` writes the list the website serves. The Platform-to-Agent authority key is unchanged. Receipts record entry `script` instead of `archive`, and the complete-uninstall inventory no longer covers an APT source or keyring.
- 1c5ecbc: Replace folder scaffolding with a machine installation through the shared Zelavis installer. Create selects the exact Platform version and uses a private Node in system or user mode. System elevation acquires a fresh root-owned tree rather than executing package-cache files as root.

  Add `zelavis install --from-npm <prepared-tree>` and `--user`, preserve the versioned release layout, and include user data/configuration/token/receipt in complete uninstall. The launcher never falls back to host Node. Singleton locking, doctor and named instances remain planned.

## 2.0.0-alpha.5

### Patch Changes

- Services resolve `zelavis` and `effect` from the Platform and must carry the rest; update and uninstall report when a restart is advisable; unreferenced installed packages are pruned; `npm create zelavis` scaffolds a Platform with a services folder.

## 2.0.0-alpha.4

### Major Changes

- Resolve the bundled core services from the distribution instead of node_modules.

  `zelavis` ships `@zelavis/app`, `@zelavis/auth`, `@zelavis/marketplace` and
  `@zelavis/ui` inside its own `services/` folder, but resolved them by bare name
  through `import.meta.resolve`, which looks in `node_modules` and finds nothing
  there. Making that work required declaring all four as registry dependencies,
  so the package could not be installed until each had been published on its own
  — and two of them never had been.

  Resolution now falls back to the folder that already ships beside the code.
  Both the importer and the manifest resolver consult an index of
  `services/*/package.json` when ordinary resolution finds nothing. An installed
  copy of the same name still wins, because the fallback runs only after the
  normal path fails, and the importer falls through only on `ERR_MODULE_NOT_FOUND`
  so a package that throws while loading still surfaces its own error.

  The four names are devDependencies now. The distribution installs and runs
  standalone.

## 2.0.0-alpha.3

### Major Changes

- cd26722: Name core auth as core, and remove the last way to switch a feature off in code.

  Accounts, sessions, credentials, and roles/permissions are part of Zelavis
  itself, so the service is now `zelavis/auth`, alongside `zelavis/platform`,
  `zelavis/fabric`, and `zelavis/app`. Scoped `@zelavis/*` names belong to
  installable packages, which frees `@zelavis/auth` for the plugin layer that
  brings OAuth and the providers extending it.

  Providers declare `zelavis/auth:credentials`. Capability owners may now be core
  service names as well as package names, since both own capabilities.

  `frontend: false` is gone. Having no frontend is expressed by installing none,
  and the root path says so — a second code-level switch meant the same thing
  twice and let the two contradict each other. Two tests were passing a frontend
  factory *and* `frontend: false` as duplicate keys, silently supplying a
  frontend that was then discarded.

  What that flag really encoded was the kind of runtime, so `role` now says it:
  a Platform leads `/` to its root path, and a Project serves its own "no
  frontend yet" placeholder rather than bouncing to a Platform page.

  The no-frontend page is now served only at the root path. It previously claimed
  every path beneath it, the way an installed frontend does — but an installed
  frontend routes those paths client-side and this page routes nothing, so a
  mistyped path was answered with 200 HTML instead of a 404.
- c56a596: `@zelavis/cli` is now `zelavis/cli`. The command layer moves into the Platform
  package as its own build target, keeping the same `zelavis` binary and the same
  separation between parsing commands and composing a runtime — as modules rather
  than as published packages.

  A CLI is not swappable the way a frontend is: nobody installs a different one.
  A separate package published an artifact with a single consumer and a version
  that had to match this one exactly.

  The binary now loads the dashboard when it is present and runs without it when
  it is not. `@zelavis/ui` is an optional dependency, so an installation ships
  with a dashboard and keeps working after removing it — the API unchanged, the
  root path saying no frontend is installed.

  **Breaking:** anything importing `@zelavis/cli` imports `zelavis/cli` instead.
- 874e983: Move password sign-in and the OAuth client into Zelavis itself, and remove the
  auth plugins.

  Password auth was two nearly identical plugins — one keyed on an email address,
  one on a username — that the distribution copied into the services
  folder on first boot. That seeding existed because a Platform with no
  credential provider can never create its first owner, which made the plugin
  mandatory in everything but name. It is now one built-in provider that decides
  from the identifier which kind it was given, and the seeding machinery is gone.

  `@zelavis/auth` is gone too. Core already ran the Authorization Code flow —
  holding the state, nonce, and PKCE verifier — so the plugin only wrapped the
  client around it. Those are the parts of a redirect flow that are dangerous to
  get wrong and identical for every provider, so they are written and audited
  once rather than per plugin.

  What stays extensible is what is actually vendor-specific. A plugin declaring
  `zelavis/auth:oauth` supplies one identity provider's endpoints and claim
  mapping; Google, GitHub, and a generic OIDC builder ship in the box. The
  credentials an installation was issued are the operator's and are configured
  through `/auth/oauth/connections`, where the client secret is write-only.

  `@zelavis/app-auth-oidc` remains, narrowed to a JWT bearer authenticator for
  callers already holding a token from an issuer.

  Breaking: the provider name is `password`, not `email-password` or
  `username-password`, and `zelavis bootstrap` defaults to it.
- 48dbb58: Store on an ordered key-value engine, and retire the SQL store.

  Lenses are key ranges rather than tables. A posting list is the entries under
  one prefix, already sorted; a posting is a key with no value, because the key is
  the fact. That is what the column-family design was reaching for, and it is what
  lets an engine with no tables back the same semantics — which is the point:
  RocksDB is now a driver rather than a rewrite.

  A transaction is one atomic batch instead of a BEGIN/COMMIT window, with reads
  overlaying the pending writes. That second part is not optional: a put after a
  retract of the same identifier must observe the retraction, or it re-reads a
  manifest the batch already removed. It also removes the hazard that forced the
  old gateway to be synchronous — there is no open transaction for a concurrent
  caller to write into, so an asynchronous engine is now a driver.

  `sqlite-store.ts` and the SQL gateway are deleted rather than kept alongside.
  Two stores meant two definitions of retraction, cursors and event replay, and
  the one nobody opened would drift until it was wrong in a way nothing caught.

  Key encoding is the part that had to be exact. Identifiers are fixed-width
  big-endian so 2 sorts before 10 in bytes; strings are terminated so ("ab","c")
  cannot collide with ("a","bc"); each lens takes a tag so a scan cannot leave its
  namespace. `0x00` escapes to `0x01 0x01` rather than the obvious `0x00 0xFF`,
  which would make the encoding of a value containing a null begin with the
  encoding of the value truncated before it — and the prefix range does not save
  that, because the escape sorts below the incremented bound.

  libSQL keys travel as hex text. Binding a Buffer to a SELECT panics inside
  libsql 0.5.29's native layer, so the driver encodes around an upstream bug; hex
  preserves order, so scans behave identically.

  Correctness is established by running the existing object-store, event-log and
  document contracts against the new store unchanged, rather than by new tests
  written to agree with new code.
- 48dbb58: Replace the document-first SQL database with `zelavis/dbnew`.

  The database service is now built on the multi-model object store, both
  construction sites open a sharded database through `zelavis/dbnew/node`, and its
  shards close on runtime shutdown. `src/app/db` is removed rather than deprecated:
  around ten thousand lines, its adapters, its export subpaths, and the seven test
  files that exercised it structurally. What those tests covered is asserted
  against `dbnew` instead, by tests written against the behaviour rather than
  ported from the implementation.

  It lands as one change because it cannot land as several. Pointing the service at
  the new store forces both construction sites, a `Zelavis` member with its own
  lifetime, the `core.database` slot, and two shape guards; those force removing
  the old database, whose tests assert a service it would no longer have. Split
  across commits it leaves the tree unbuildable between them.

  No URL changed. The Tenant was added to the schema and system-view routes in an
  earlier change specifically so that switching the store would not also move the
  API underneath the dashboard, and so a break in one could not be mistaken for a
  break in the other.

  Two capabilities are genuinely gone rather than moved. The raw SQL surface was
  the last way to reach storage without the guarantees the documents API exists to
  provide, and it is not coming back. `@zelavis/app-db-libsql` went with the driver
  contract it was built on, so only the Node SQLite driver ships today — engine
  swappability is a claim the code does not currently back, and restoring it means
  writing a libSQL driver for `dbnew`.

  Not yet included: real topology on `/database/health`, which only became
  truthful once `dbnew` served the endpoint.
- 81c8c07: The Platform no longer depends on `@zelavis/ui`. It was a hard dependency
  imported at module load, so removing the package stopped `zelavis` from loading
  at all rather than leaving an installation with no frontend.

  A frontend is now supplied through the new `frontend` option, and
  `@zelavis/ui/frontend` exports the dashboard as one. An installation with no
  frontend serves its complete API and explains itself at the root path instead
  of returning a 404. `coreServices.dashboard: false` still serves nothing there,
  which is Zelavis embedded as an API on purpose rather than a missing frontend.

  Design tokens for service pages come from the installed frontend, falling back
  to a neutral baseline in the browser's own colours so a service page renders
  legibly with no frontend at all.

  **Breaking:** an application composing `zelavis()` or `new Zelavis()` and
  expecting a dashboard must now pass `frontend: zelavisUiFrontend` from
  `@zelavis/ui/frontend`.
- 48dbb58: Update the database runtime to Effect `4.0.0-rc.112` and validate it with the
  Effect language service during package typechecks.

  The low-level Effect database API now exposes argument-free reads such as
  `documents.listCollections`, `schemas.listCollections`, `projections.list`,
  `timeSeries.list`, and `backups.exportTenant` directly as lazy Effect values.
  The promise-facing Node/runtime API retains its existing method syntax. Numeric
  wire and schema fields now reject `NaN` and infinities through `Schema.Finite`.
- 3bf1481: Rename the auth core to identity, so it stops sharing a name with the package
  that configures it.

  Three names collided. `zelavis/app/auth` was the import subpath for the engine —
  accounts, sessions, credentials, password verification, OAuth discovery and
  flow. `"zelavis/auth"` was that engine's service name and capability owner, a
  string that looked like an import path but resolved to nothing. `@zelavis/auth`
  was, and still is, a separate removable package that only contributes the Auth
  settings page and a catalogue of installable auth plugins. The engine's own
  source warned that the two were "close enough to confuse, and getting it wrong
  would produce a catalogue nothing ever appears in."

  The engine is now identity:

  - `zelavis/app/auth` → `zelavis/app/identity`, and the export subpath with it.
  - Service name and capability owner `"zelavis/auth"` → `"zelavis/identity"`, so
    the string and the import path finally agree. Extensions declare
    `zelavis/identity:credentials` and `zelavis/identity:oauth`.
  - `auth-service.ts` → `identity-service.ts`, `core/create-auth.ts` →
    `core/create-identity.ts`, `createAuth` → `createIdentity`, `authService` →
    `identityService`, `createAuthSubsystem` → `createIdentitySubsystem`.
  - Subsystem-level types take the new prefix: `AuthApi` → `IdentityApi`, and the
    same for `AuthSubsystem`, `AuthContext`, `AuthRepositories`, `AuthEntity`,
    `AuthDocumentStore`, `AuthService*`, `AuthMethod*`, `AuthBootstrap*`,
    `AuthAuthorizationFlow*` and the domain errors.

  Types whose subject is the act of signing in keep `Auth`, because they are about
  authentication rather than identity: `AuthAttemptState`, `AuthRateLimitError`,
  `AuthInvalidCredentialsError`, `AuthSecurityEvent` and their neighbours.
  `IdentityRateLimitError` would have been less accurate than what it replaced.

  `@zelavis/auth` keeps its name. It is what a person opens to configure sign-in,
  and "Auth" is the word they look for; the subsystem gets the precise term and
  the page keeps the familiar one. Its extension-owner constant is renamed to
  `IDENTITY_EXTENSION_OWNER` and now points at `zelavis/identity`, and
  `@zelavis/app-auth-oidc` declares against the new owner — without that change it
  would have gone on declaring against a capability nothing owns and silently
  vanished from the catalogue.

  `.github/copilot-instructions.md` claimed "`@zelavis/auth` owns the auth core,"
  which was the inversion this rename exists to prevent. It now says which package
  owns what.

  Pending changesets from earlier work still name `zelavis/auth`; they describe
  changes made under that name and are left as written.
- d6a33d1: Replace `defineService` with a manifest-based plugin contract. Plugins and
  services now declare themselves through a validated `package.json` manifest
  (`"zelavis": { "kind": ... }`, ESM `type` and `exports`, no legacy `main`) and
  author their behavior through the official `zelavis/sdk` surface —
  `zelavis.menu`, `zelavis.routes`, `zelavis.commands`, `zelavis.events`, and
  `zelavis.services` — bound to an explicit plugin execution context.

  Route definitions carry typed operation specs and the runtime generates an
  OpenAPI 3.1 document for every mounted service at
  `/zelavis/api/v1/runtime/openapi.json`.

  Plugin manifest resolution moved out of the runtime core: hosts install a
  `ZelavisServiceManifestResolver` (the Node and Bun adapters install the local
  filesystem one), keeping filesystem plugin scanning out of core. A runtime
  service's `api` is now optional so `kind: "provider"` plugins can register
  through a domain contract without mounting HTTP routes.

  `defineService` and the `zelavisEcommerceService` alias are removed with no
  compatibility shims. Import `ecommercePlugin` from `@zelavis/ecommerce` and move
  plugin configuration into `package.json`. The unrelated marketplace helpers
  `defineServiceCatalogEntry` and `defineServiceCatalog` are unchanged.
- aa3d4e2: Remove `coreServices`.

  The name claimed the Platform had a second, privileged way to install services.
  It did not: what the option held was the Platform's own subsystems, and every
  member was either infrastructure or a policy switch. Services come from the
  services folder and the registry endpoints, and only from there.

  - `subsystems` on `zelavis(...)` carries `auth`, `database`, `fabric`,
    `storage`, `workloads`, and `site`. `site` replaces `website`, which was
    never a service — the placeholder it mounts is the frontend one, and the flag
    decides whether the installation owns `/` or lives under its root path.
  - `frontend` absorbs `coreServices.dashboard`, and accepts a factory, an object
    (`factory`, `title`, `subtitle`, `devServerUrl`, `clientRoutes`), or `false`.
    The dashboard option predated frontends being a first-class concept; by the
    end every field it carried was about the frontend, and `clientRoutes` already
    fell back to the routes the frontend declared for itself.
  - `runtimeSettingsStore` carries the settings store, which is a resource.
    Reaching it through the dashboard option meant an installation that turned
    its dashboard off also lost the Platform's own settings persistence.

  Passing `coreServices` is refused with a message naming its replacement rather
  than silently ignored: dropping it quietly would leave a caller believing they
  had turned `auth` or `site` off while it was still running.

  Also fixes subsystem option merging dropping `fabric` — the merge listed its
  members by hand and omitted one, so an adapter and a host that both configured
  the Fabric silently lost one of them.
- 48dbb58: Rename the store to `zelavis/db`, its drivers to engines, and `product-services` to `services`, in the repo and on disk.

  `dbnew` was only ever a name for "not the old one", and the old one is gone. The
  subpaths become `zelavis/db`, `zelavis/db/node`, `zelavis/db/node-sqlite` and
  `zelavis/db/libsql`, and the backup format identifier follows.

  `adapters` became `engines`, which is what they are: a driver is a handle to a
  storage engine, not an adapter between two APIs. `node-database.ts` moved out of
  that folder to `db/node-host.ts`, because opening a database for a promise-based
  host is not an engine and sat there only by accident.

  `product-services` said who shipped a package rather than what it is. The folder
  is now `packages/zelavis/services`, and so is the runtime directory an operator
  drops services into: `<dataDirectory>/services`. Leaving the runtime one behind
  would have kept the old name in the place users actually read it — in the error
  that tells them where to put a service, and on the page shown when no frontend
  is installed — while the repo folder it echoed had come to mean something else.

  Also removes `packages/zelavis/adapters`, which had already lost its tracked
  contents in the database cutover and was surviving as stale build output.
- a770ab4: Retire the built-in website content model.

  The website core service owned a fixed page shape and rendered it with a single
  hardcoded HTML template. Services have long had a richer mechanism for serving a
  frontend — `ZelavisServiceAppDefinition`, with bundles, SPA and MPA modes, a
  shell, and a dev URL — so the page model was a weaker parallel path.

  A Project that has not chosen a frontend now serves an explicit placeholder at
  its public paths, answering `503` with `no-store` and `noindex` rather than a
  `404`, so an unfinished Project reads as unfinished rather than broken. Control
  plane and API paths keep their own `404`s.

  Removes `renderWebsitePage`, the website page types, the database and file
  storage page stores, and the `website/pages` endpoints. The `@zelavis/website`
  service is replaced by `@zelavis/frontend`, and the dashboard's Website area
  becomes Frontend.
- 2272870: Consolidate the reusable server/Fabric engine, built-in App recipe, App Auth,
  App Database, Workloads, and trusted Platform services into the unified
  `zelavis` package with focused public subpaths. Add typed runtime lifecycle,
  artifact/provider contracts, deterministic Fabric replica planning, and exact
  per-Project App version locks that parent Platform upgrades preserve. Project
  deletion now persists resumable cleanup progress and removes Project-owned
  Assistant threads, domain bindings, bundle assets, and runtime data before the
  registry record disappears.

  This intentionally removes the previous standalone package entry points and is
  a breaking release with no compatibility aliases.

### Minor Changes

- d2b22c4: Run the Agent as its own process.

  `zelavis agent` serves the process command contract over a unix socket, and a
  host opts in with `projects.agentEndpoint`. The Project drivers are unchanged —
  they were put behind the contract for exactly this, so a second implementation
  changes the transport rather than three supervisors.

  The operator supervises the Agent themselves, so it is restarted on its own
  terms rather than inheriting the Platform's lifetime. A Platform that dies no
  longer takes supervision down with it: the Agent keeps running the Projects,
  and disconnecting is not stopping.

  Reclamation follows the ownership. Processes whose Platform disconnected are
  stopped by the next Platform's boot sweep, because nothing can drive them any
  more — a record-only check would skip them forever, since the record names the
  still-running Agent as their owner. A live Platform's processes are left alone.

  The Node adapter now owns one Agent for all three Project drivers and reclaims
  through it while composing, so an installation that boots and starts nothing
  still cleans up after a crashed Platform.

  Trust rests on filesystem permissions: a 0700 endpoint directory and a 0600
  socket, with a shared token as a second lock for a path that turns out more
  permissive than intended.

  Not yet included: re-attaching to Projects an earlier Platform started. The new
  Platform has no handles to them, so it reclaims and starts fresh, and
  `survivesControlPlaneRestart` stays false.
- 49177f0: Run local Project processes through the Agent command contract.

  Three drivers each supervised their own children: the Node Project runtime, the
  server frontend runtime, and native WordPress. Each had its own `spawn`, its own
  line splitting, its own SIGTERM-then-SIGKILL escalation, and its own answer to
  what happens to a child when the Platform exits — two of them had no answer at
  all, so a Platform crash left their processes running.

  They now issue commands through `ZelavisAgentProcessRunner`. The Agent's
  existing host operation contract describes a short, registered, digest-pinned
  program; a Project runtime is the other shape — it announces readiness on its
  own stdout, serves for as long as the Platform wants it, and has to be given a
  chance to finish when stopped. The new contract covers that shape: line output,
  escalation, a stop that resolves only once the process is actually gone, and an
  exit that reports whether the Platform asked for it.

  Doing this before a remote Agent exists is the point: the local runner is the
  first implementation of one contract rather than the thing a remote Agent would
  have to be retrofitted around. Each driver takes an `agent` option and defaults
  to the local runner, so nothing about single-host behaviour changes.

  Native WordPress no longer hands the Platform's entire environment — bootstrap
  token, provider credentials, signing keys — to nginx, php-fpm, its database, or
  the one-shot setup commands beside them. Host package installation (`brew`,
  `apt`, `sudo`) opts back in explicitly, because those are configured through
  environment variables an operator sets and they run as the operator
  provisioning their own machine rather than as anything a Project influences.
- 71c1c4f: Re-attach to Projects an earlier Platform started.

  A Platform behind a separately supervised Agent used to reclaim what it found
  running and start again, because it had no handles to those processes. It now
  takes them back instead. The Agent keeps a bounded tail of each process's
  output and hands a reconnecting client the processes for a workload along with
  what it missed; the Node driver re-derives readiness from that replay, which is
  the only place the bound address exists — the Project announced it while no
  Platform was connected.

  Adoption runs before reclamation while the host composes, so a Project that
  never stopped serving is taken over rather than killed and restarted. Restarting
  is not a harmless alternative: it drops the connections the Project is serving,
  and for a Project with a persisted port it collides with the copy still
  listening. What remains after adoption is what nothing can drive, and that is
  what gets reclaimed.

  `survivesControlPlaneRestart` is now read from the runner rather than hardcoded
  `false` in three drivers. It is a property of where processes actually run, and
  it is true behind an Agent.

  Two cases are handled explicitly rather than assumed away: a Project whose
  readiness line has aged out of the buffer is reported running without an
  address, instead of being routed to a guessed one; and reconciliation stops an
  adopted Project whose desired state is stopped, so "stopped" does not quietly
  mean "stopped, unless it survived a crash".
- 61cde5e: Credential providers reach Platform auth by being installed, and nothing else.

  The `authMethods` constructor option and the `coreServices.auth.methods` path
  are gone. They were a second way to provide a service, and the two disagreed: a
  provider handed to composition never entered the registry, so it could not be
  listed, disabled, or updated the way the same provider installed normally
  could. A provider now arrives through one path — installation — whether from the
  services folder, the registry endpoints, or the marketplace.

  Auth providers declare `@zelavis/auth:credentials` instead of `provider:auth`,
  naming the plugin they extend rather than a bare domain.

  The distribution seeds its bundled services into
  `<dataDirectory>/services` on first boot, the way a CMS lays down its
  bundled plugins. From then on the operator owns them: a deleted service stays
  deleted rather than reappearing on the next restart.

  Fixes three defects found while proving this end to end:

  - The services folder could only host self-contained packages. Anything
    importing `zelavis/app/auth` — nearly every real plugin — failed to load,
    because a package outside `node_modules` cannot resolve its peer dependency.
    The running Platform is now linked into the folder where Node's resolution
    walk looks for it.
  - Manifest-declared capabilities never reached the loaded service, so an
    installed provider registered and was then never discovered by the plugin it
    named.
  - `@zelavis/app-auth-email-password` default-exported its factory function
    rather than a service, so the loader produced no service object at all.
- 3bf1481: Complete the first official Auth client surface and separate software,
  Platform, and Project identities.

  The typed SDK now covers password registration and sign-in, OAuth redirects,
  identity linking, session inspection/rotation/logout, Project provider
  settings, and Platform service-account creation, token rotation, and
  revocation. The CLI exposes the same service-account lifecycle.

  Zelavis App Projects ship password registration and persist their own OAuth or
  OpenID Connect configuration in the Project database. The Project Auth page
  can configure GitHub, Google, and issuer-discovered OIDC providers without
  sharing secrets with the Platform or another Project.

  Platform Access can create scoped service identities for Fluxgent, CI, agents,
  and other software. Their one-time tokens authenticate as `service`
  principals, can be rotated or revoked, and no longer require copying an owner's
  browser session into an application.
- 313b7a2: Add the auth settings page as a product service, and stop a stale session
  cookie from locking people out.

  `@zelavis/auth` is a page, not an auth implementation. Accounts, sessions,
  credentials, password verification and the OAuth flow stay in Zelavis, where an
  installation cannot run without them. What a package can usefully own is the
  face: a settings page showing how people sign in, the OAuth providers
  configured for this installation, and a catalogue of the plugins that extend
  auth — scoped to `zelavis/auth`, because a general list of everything
  installable does not say which of it is a sign-in method.

  Removing it costs the page, not the ability to sign in. It ships beside
  `@zelavis/ui` and `@zelavis/marketplace` and is loaded through the same plugin
  loader an installed third-party service goes through, so its menu reaches the
  dashboard through the ordinary extension path rather than a private one.

  Core auth no longer contributes its own dashboard menu. With both contributing
  one, the sidebar carried two "Auth" entries and the one without a page led
  nowhere.

  Fixes a lockout: a session cookie that no longer resolves — expired, revoked,
  or left over from another installation on the same host — made the request fail
  outright, so the public sign-in and bootstrap endpoints answered 401 and the
  only way through was clearing cookies by hand. A cookie is ambient, attached by
  the browser whether or not the caller meant to authenticate, so one that does
  not resolve now means "not signed in". A bearer token is an assertion the
  caller chose to make, and an invalid one is still an error.

  Discovery failures also name the URL that could not be reached, rather than
  surfacing the transport's "fetch failed".
- 48dbb58: `restoreTenant` can restore into a tenant that already holds data.

  Restoring is not one operation: putting a tenant back as it was and folding a
  copy of it into what is there now are different intentions with different right
  answers, so the mode is the caller's to choose. `empty` refuses and stays the
  default, because it is the only one that cannot lose anything. `purge` discards
  what the tenant holds and leaves it as the backup describes it. `merge` writes
  the backup over records sharing a name and leaves the rest alone.

  A backup whose identities name a different tenant is now refused whatever its
  envelope says. Those identities are lens keys, and a merge looks them up to
  decide what to write over — so a mislabelled backup would have written over the
  tenant they really belong to on the same shard.
- 493e2b5: Add a host-local complete-uninstall API and packaged CLI flow with an
  inspectable dry run, exact destructive confirmation, installer-owned resource
  cleanup, persisted custom-path and account-ownership receipts, isolated removal
  tests, and operator documentation.
- 7bf02e0: `@zelavis/ui` is now `kind: "frontend"` rather than a plugin that happens to
  serve HTML. Its manifest declares the frontend it is — a static frontend over
  the `build/client` bundle the package already ships — so validating it against
  the frontend contract passes rather than being a label.

  It stays composed rather than loaded from that manifest, which is what lets it
  supply an `app.shell`. The installation's root path is a runtime setting, so
  the built SPA's absolute asset references are rewritten per request, and a JSON
  manifest cannot express a render function.
- 3663b43: Order pages by several fields with composite indexes.

  A collection declares indexes — `createIndex({ collection, name, fields })`, or
  `indexes` on `createCollection` — each a list of fields in order with a
  direction and a null placement (`nulls: "first" | "last"`, last by default in
  either direction). `findPage` and `findMany` read an index for an order made of
  its fields, or exactly its reverse, after any leading fields an equality filter
  fixes. A first page of 50 by two fields over 50k documents takes about 7 ms,
  where `findPage` refused the order and `findMany` sorted every match in memory
  (1.2 s).

  An index created over existing documents writes each one back with its new
  posting while other writes carry on, and answers reads once it is complete;
  `dropIndex` removes one. `findPage` still refuses an order of several fields no
  index serves, and says what index would. Single-field sorts take
  `nulls: "first"` as well.

  Every document write now reads its collection's indexes inside its
  transaction, which costs inserts about 8% on a collection without any.

  The database service mounts `POST /database/documents/:collection/indexes` and
  `DELETE /database/documents/:collection/indexes/:name`.
- 9957059: Enforce unique, check and reference constraints, and preconditions, in the transaction that writes.

  Document writes now read, check and write in one transaction under the store's
  single writer: the id, the version, the data a merge builds on, the schema, the
  idempotency receipt and the move fence. Two racing updates can no longer both
  build on one version, and a refused keyed write records no receipt.

  - `unique: true` on an index refuses a second document with the same values.
    A document missing one of them is not held to it, as SQL treats NULL. An
    index created over documents that already break it is not created, and the
    error names two of them.
  - `checks` on a collection are filters every document must satisfy, stored as
    data; a field with no value passes, as a NULL passes a SQL CHECK. `addCheck`
    validates the documents already there.
  - `references` name a document in another collection of the same tenant.
    Deleting a named document restricts (the default), cascades, or sets the
    field to null, all in the delete's own transaction. `addReference` validates
    the documents already there.
  - `precondition` on `update` and `delete` is a compare-and-set on field values,
    alongside `expectedVersion`.

  Unconstrained writes run as before; enforcing a unique index, a check and a
  reference together costs about a third of insert throughput.
- de5f3fe: Apply several document changes as one.

  `documents.write` takes a list of inserts, updates and deletes and applies them
  in a single transaction: all of them land or none does. Every check a single
  write makes is made against what the batch has written so far as well as what
  is committed, so changes can depend on each other — a post may name an author
  the same batch inserts, a document deleted earlier in the batch is gone for the
  changes after it — while two changes may not take one unique value. A violation
  anywhere refuses the whole batch.

  Atomicity stops where a tenant does: a tenant lives on one shard, there is no
  write spanning shards, and `db.scatter` reads rather than writes. A change set
  spanning tenants is several batches, each atomic on its own.

  `POST /database/documents/write` carries a batch. Deleting a document that
  others name now resolves each of those documents once, with every field naming
  it cleared together, instead of once per reference.
- f68f2da: Follow a document's typed links as a lens.

  A collection can declare an `EdgeDefinition`: a name, the field holding the
  target id or ids, and the collection those ids name. Writes resolve each target
  and post it on the edge lens, and `findMany` and `findPage` take a `linked`
  clause naming a document and one of its declared edges, answering with the
  documents it links to.

  A reference already holds one id, so following one is a lookup, and asking which
  documents name a given one is an ordinary column filter. An edge is the case
  those do not cover: it holds a list, so following it is a posting scan, and
  because the postings are the neighbours' own identifiers the result intersects
  with everything else the target collection indexes. That is the point of making
  it a lens rather than a field -- `where`, `search` and `geometry` narrow the
  neighbours before they are read, instead of filtering them afterwards. Links
  also page, because an intersection has no order of its own to lose.

  The field may hold a single id as well as an array; one link is a short list.
  A document may link to itself, and a document written in one batch may link to
  another written earlier in the same batch, because targets resolve through the
  same transaction overlay that references already use. A link naming a document
  that does not exist is refused as a `ReferenceViolation` at the write.

  Edge postings were already carried by the store -- keyed, sealable, dropped on
  retraction, and re-derived by a reindex -- but nothing populated them. They are
  filled in now from the resolution the constraint pass was already performing, so
  a write costs no extra read. A rewrite re-derives them on its own path, and
  re-derives rather than re-checks: a target that has since gone leaves the link
  unposted instead of failing the rewrite.

  Stated limits: this is outbound only. The lens keys a posting by the source
  document, so an inbound posting would have to be written into the target's
  manifest and re-version it on every source write; asking which documents link to
  a given one is not supported here. There is no bounded traversal, no shortest
  path, reachability or component query, and no edge properties or first-class
  edge objects yet. A `linked` clause is refused across more than one shard by the
  existing scatter check, since an edge names a partition-local identifier.
  Links resolve as each change in a batch is applied, in order, so two documents
  that link to each other cannot be written in one batch: the first of the pair
  names a document that exists nowhere yet, and the batch is refused.
- 3dbc353: Make the newer database capabilities reachable over the wire.

  Search and geometry were wired into the versioned endpoints when they landed;
  the capabilities after them were not. A collection could declare an embedding,
  typed edges or measures in process but not through `POST /collections`, a query
  could not carry `linked` or `similar`, and `summarize`, `summarizeBy` and `embed`
  had no runtime method or route at all. They do now:

  - `POST /:collection/summarize` and `POST /:collection/summarize-by` aggregate a
    declared measure, grouped or not, narrowed by the same clauses a query takes.
  - `linked` reaches the query and page routes; `similar` reaches the query route,
    and deliberately not the page route, because an order by score has no cursor
    that survives a write.
  - `embedding`, `edges` and `measures` can be declared when a collection is
    created.
  - `embed`, `summarize` and `summarizeBy` are on the runtime API beside `analyze`
    and `locate`.

  Four domain errors reached the wire as `500`s, because they were in none of the
  status sets: a measure or an edge the collection does not declare is a `404`, as
  an unknown reference already was, and a malformed vector query or a vector of the
  wrong shape is a `400`, as an unanalyzed collection already was. A caller's
  mistake now reads as one.

  The clauses every filtering read shares are decoded in one place, so a query, a
  page and an aggregate narrow by the same words -- an endpoint that understood
  `linked` on only some of them would answer a different question depending on
  which was asked.
- 48dbb58: Choose a storage engine when opening a database, defaulting to SQLite.

  Four engines shipped with no way to ask for one: the host hardcoded SQLite, so
  the choice was a code edit rather than configuration. `openNodeDatabase` now
  takes `engine`, and every engine is reachable through the same host with the
  same behaviour.

  SQLite is the default because it is the only engine that needs nothing
  installed — a default that can fail to install is not a default. The others are
  optional peer dependencies and say which package is missing when one is asked
  for and absent.

  RocksDB performed well on larger working sets with a cold cache.
  libSQL is for replicating from a remote primary rather than for local speed.

  `openLibsqlDatabase` and `makeLibsqlDatabase` are removed. They existed only
  because the host could not select an engine, and keeping a second way to open a
  libSQL database would mean two paths to maintain and one of them going stale.
- 2ffffbb: Complete spatial geometry capabilities in `zelavis/db`:
  - Line geometries (`GeoLineString` and `GeoMultiLineString`) indexed with H3 cell sampling along segments at resolution + parent ancestors.
  - Edge-to-edge intersection for polygons and lines without requiring interior vertices.
  - Nearest-neighbour candidate ordering and distance cursor pagination in `findMany` and `findPage`, with `distance` in metres exposed on matching documents.
  - Documented and enforced denial-of-service budgets for geometry vertices (`MAX_GEOMETRY_VERTICES = 10_000`) and rings (`MAX_GEOMETRY_RINGS = 500`).
- 88c4f0e: Inbound adjacency and bounded graph traversal (Graph Slice Two).

  A collection with declared `EdgeDefinition`s can now be queried for inbound links:
  answering "which documents link to document X", narrowing candidates through `where`,
  `search`, or `geometry` before reading.

  Inbound adjacency is implemented with zero target document re-versioning: reverse
  edge postings are keyed under `Tag.EdgeReverse` (`0x10`) as `[Tag.EdgeReverse][edgeType][dstSeq][srcSeq]`,
  and are owned entirely by the source document's lifecycle and manifest. Retractions,
  rewrites, and segment sealing operate on both forward and reverse edge postings
  without modifying target document manifests, payloads, or version numbers.

  In addition, `documents.traverse` provides bounded breadth-first graph traversal
  across declared edge types with cycle detection, configurable traversal `direction`
  (`outbound`, `inbound`, or `both`), `maxDepth`, `maxVisits`, and per-hop filter
  intersection. The traverse capability is exposed over HTTP at `POST /:collection/traverse`.
- 694ae12: Run a store on a libSQL database reachable only over the network.

  The `libsql` engine covers local files and embedded replicas through libSQL's
  synchronous binding. `libsql-remote` covers the case that binding cannot: a
  database that lives elsewhere, reached with `@libsql/client` (an optional peer).
  A `turso://` address is accepted for the one Turso prints.

  It implements the key-value contract directly rather than through the shared
  SQLite layer, which needs a synchronous handle: range bounds and limits are
  pushed into the statement so a page costs one round trip and the rows it
  returns, and a write is one `batch` in write mode — all of it lands or none
  does, which is the only transaction mechanism the store above it asks for.

  Verified against a real Turso database, and the contract tests skip when
  `TURSO_URL` and `TURSO_TOKEN` are unset. Prefer an embedded replica wherever a
  local file is possible: here every read is a round trip.
- 7e5cc15: Aggregate a collection without reading its documents.

  A collection can declare a `MeasureDefinition`: a name and the field holding a
  number. Writes keep that number in the measure lens, and `summarize` answers
  `count`, `sum`, `avg`, `min`, `max`, `variance`, `stddev` and `countDistinct`
  over it, with `summarizeBy` grouping the answer by a field.

  The filters run first. Whatever `where`, `search`, `geometry` and `linked`
  admit is resolved to a set of identifiers, and only then is the measure read --
  as one dense vector indexed by identifier, so summing a million documents reads
  a million doubles rather than a million payloads. Grouping reads its keys from
  the ordered lens alongside the identifiers, so it does not touch the documents
  either.

  Only finite numbers are kept. A field that is absent, null, a string, an object
  or a non-finite number has no measure posting, and such a document is not
  counted -- which is why `avg` divides by the documents that carried a value
  rather than by the documents that matched. A stored zero is a value and counts;
  the dense vector cannot tell the two apart on its own, so presence comes from
  the field's own ordered postings rather than from a zero in the vector.

  Every answer carries `documents` alongside its `value`, so a caller can see what
  the number was computed over instead of inferring it.

  Stated limits: one measure per answer -- covariance and other two-measure
  statistics need a form that names both, and are not here. Variance and standard
  deviation are population, not sample. Histograms answer with a distribution
  rather than a number and need their own surface. There are no materialized
  aggregate projections yet, so every answer is computed when it is asked for.
- 62b2e91: Add ranges, sorting and cursor pagination to `zelavis/db`, served by a new ordered lens.

  Values now have one defined order, identical on every host: booleans, then
  numbers, then strings by code point (no locale and no normalization), then
  null. Every scalar document field is indexed in that order, and every storage
  engine can scan a key range in either direction to read it.

  - `gt`, `gte`, `lt`, `lte` and `between` are serializable query nodes that
    combine with `and` and `or`. A range compares like with like: `lt(price, 5)`
    is numbers below five, never booleans or null.
  - `store.ordered` reads a page of objects in value order in either direction,
    ties broken by identifier, with an opaque cursor; `store.extent` returns a
    column's lowest and highest value.
  - Document comparisons (`gt`, `gte`, `lt`, `lte`) are answered by the index
    instead of being filtered after it, and `eq` and `in` are exact about type:
    `10` no longer matches `"10"`.
  - A one-field `orderBy` reads the index instead of sorting every match.
    Documents whose field is null or absent come last in either direction.
  - `documents.findPage` and `POST /database/documents/:collection/page` return a
    page and a `next` cursor that is present only when another document follows.
    Ordering a page by several fields is refused until composite indexes exist.

  Every scalar field is now indexed twice, for equality and for order, so writes
  take about 1.8 times as long and use about 30% more disk. Merging the two
  indexes is the next step.
- ffb15fc: Repair documents indexed under older rules, and reach every constraint over HTTP.

  `documents.rewrite()` writes documents back so their postings are the ones the
  lenses derive today. It is what repairs documents written before the typed
  scalar lens, whose numbers and booleans were indexed as text and so were missed
  by a typed equality, a range or an order; a reindex cannot, because it
  re-derives postings from the stored manifests and those are what is wrong. It
  takes one collection or every one of the tenant's, and is mounted at
  `POST /database/maintenance/documents/rewrite`.

  Checks and references can now be added and dropped over HTTP
  (`POST`/`DELETE /database/documents/:collection/checks` and `/references`), and
  a delete takes `expectedVersion` and a JSON `precondition` in its query string,
  where the method has no body.

  An insert hands the collection record it already read to the write instead of
  reading it again: 4.0k inserts/s against 3.3k/s, measured in one run.
- 2833e08: Join collections through their references.

  `findMany` and `findPage` take a `related` clause — `{ reference, where?, id? }`
  — for documents whose reference names a document matching something else. The
  named collection answers its own query first, and the ids it returns become an
  equality union over the referencing field's existing postings, so a join is a
  set operation over the dense identifier space rather than a scan of either
  side: over 20k posts across 2k authors, the posts of one country's authors take
  33.7 ms against 154.9 ms for reading every post, resolving its author and
  filtering; by id, 0.2 ms.

  `withRelated` resolves what documents you already hold name, reading each named
  document once however many name it. `db.scatter` carries a join to every tenant
  it asks, and a join stays inside one tenant because a reference does. A
  reference the collection does not declare is `UnknownReference`, so a mistyped
  name is refused rather than quietly matching nothing.

  Over HTTP, `related` is accepted by the query and page routes.
- 503b6c0: Re-seal only what changed since the last seal.

  Once a store has been sealed, every posting write marks the group it lands in,
  and the next seal visits only the marked groups instead of every posting still
  live. A value an earlier seal declined as too sparse is no longer read again by
  every seal after it: re-sealing 2,000 changed objects of 200k takes 0.19 s,
  down from 0.66 s. The first seal, and the first after a reindex or a rebuild,
  still sweeps every posting.

  `db.seal` reports, per shard, how many live postings the seal `examined`.
- 48dbb58: Add a RocksDB storage engine.

  The engine the lens design was originally drawn for, and it needed no
  accommodation: `get`, a bounded iterator and an atomic write batch are exactly
  the key-value interface, so it is four methods and nothing above it changed.
  That was the point of moving the store off SQL.

  Its single keyspace and absent column families cost nothing. Each lens already
  takes a leading key tag, which gives it the disjoint range column families would
  have provided — the emulation the original design expected to need turned out to
  be the design.

  It is also the first asynchronous engine, which is only safe because a
  transaction is one batch rather than an open window another caller could write
  into. The interface was typed for that from the start.

  RocksDB joins the engine conformance suite and runs the object-store contract,
  so it is held to the same ordering, prefix isolation, batch atomicity and binary
  fidelity as every other engine rather than being trusted because it is a
  database.

  `rocksdb` is an optional peer dependency, so an installation that does not ask
  for the engine does not carry a native build.
- 0e6fdc5: Order and page documents across tenants and shards.

  `db.scatter.findMany` with an `orderBy` now merges every tenant's ordered run
  by value, tenant by tenant among equals, instead of re-sorting the rows by
  tenant and id; with a `limit`, each tenant is read only that far. The new
  `db.scatter.findPage` pages the same merge: its cursor holds a position per
  tenant, a page reads a share of itself from each tenant and tops up the ones
  the merge drains, and a continued read keeps the tenants and the order it began
  with. Across 20 tenants on 4 shards a page of 50 takes about 5 ms whether they
  hold 1,000 documents each or 5,000. An order some tenant cannot page is refused
  with that tenant named.

  `findPage({ cursors: true })` returns the cursor after every document, and
  `compareDocuments(orderBy)` exposes the order `findMany` and `findPage` use.
- ebab0bb: feat(db): BM25 relevance scoring, ranking, and phrase search

  Full-text search now ranks results by BM25 relevance score when no explicit `orderBy` is passed, scoring by term frequency, field token lengths, candidate inverse document frequency (IDF), and proximity boosts. Quoted phrase queries (`"quick brown"`) are verified consecutively against analyzed fields, and matching documents carry an optional numeric `score`.
- 6aac906: Support prefix matching (`comput*` / `prefix: true`), fuzzy matching (`macbok~` / `~N` / `fuzzy: true`), and snippet highlights (`<mark>...</mark>`) in `zelavis/db` search queries.
- c5147b4: Support language-aware stemming (`language: "en"`, English Porter stemmer) in collection analyzers and rich boolean search query expressions (`AND`, `OR`, `NOT`, `-`, `&&`, `||`, `!`), grouping with parentheses `(...)`, and field scoping (`field:term`, `field:"phrase"`, `field:prefix*`, `field:fuzzy~`) in `zelavis/db`.
- 89cf8f8: Search a collection's text by terms it declares how to make.

  A collection can declare an `Analyzer`: which fields become searchable, NFC
  normalization, case folding, stop words, a minimum term length, the language
  (recorded, not yet acted on), and a version. Writes turn those fields into term
  postings, and `findMany` and `findPage` take a `search` string analyzed the same
  way — every word must appear, a word counts in any analyzed field, and the whole
  thing is one more set that intersects with filters, ranges and joins.

  `documents.analyze` declares or changes the rule and rewrites every document
  under it, since the terms already stored are what a search reads. Searching a
  collection with no analyzer fails with `UnanalyzedCollection` rather than
  answering "no matches" to a question that was never askable. Over HTTP, `search`
  is accepted by the query and page routes, and `analyzer` on collection creation.

  This is term search, not ranked full text: no positions, phrases, prefix or
  fuzzy matching, no BM25 scores or highlights. Those need storage this does not
  add — positions need their own key shape, and scoring needs document lengths and
  term frequencies — and are tracked as the next slice.
- 8801b18: Answer equality, ranges and order from one typed, sealable scalar lens.

  The equality index and the ordered index are now one. A manifest's `columns`
  carry typed scalar values — `10`, `"10"` and `true` are three different values
  — and one posting per value answers `equals`, every range and every order.
  Writes are back to one posting per field: about 6.5k objects/s at 50k objects
  of five fields, against 2.9k/s with two indexes.

  The scalar lens seals into segment blobs like the others, and ordered reads
  merge those blobs with the live postings, so a sealed store pages as fast as a
  live one while wide equality filters keep sealing's speedup (14× on a wide
  column, 180× intersecting a selective filter with a wide one). A value is
  sealed only once it has 64 postings in a segment: a unique value gains nothing
  from a blob and would cost ordered reads a decode per row.

  `equals(column, value)` takes a typed value, and the manifest's separate
  `ordered` field is gone. A store written in the older layout is re-indexed
  the first time it opens.
- 1b40406: Keep a rebuild possible after compaction, with snapshots.

  `reindexLenses` re-derives the lenses from the stored manifests and works
  whatever happened to the log. `rebuildLenses` re-derives them from the log
  itself — the operation that catches a manifest that is wrong instead of
  trusting it — and compaction used to take it away for good.

  `store.snapshot` now writes every live record down together with the log
  position it covers, in a single batch that also drops the previous snapshot: an
  interrupted snapshot leaves the store exactly as it was, and a store never holds
  two snapshots or none. `rebuildLenses` starts from the newest snapshot and
  replays only the events after it, and still refuses with `LogCompacted` when no
  snapshot covers what compaction cut, since those events are genuinely gone.

  `db.maintenance.snapshot` takes one per shard, alongside `compact`, `reindex`
  and `seal`. A snapshot costs one key per live record.
- b1c76c5: Index and query geometry.

  A collection can declare a `SpatialIndex`: which fields hold GeoJSON, an H3
  resolution, and a version. Writes cover each geometry in cells and post them on
  the term lens along with their ancestors, so a coarse query still meets a finely
  indexed document. `findMany` and `findPage` take a `geometry` filter — `near` a
  point within a radius in metres, `within` a bounding box, or `intersects` a
  shape — and `locate` changes the index, rewriting documents under it.

  Cells only produce candidates. The exact check runs on the real coordinates, so
  what comes back is what the geometry admits: a document sharing a cell with the
  centre but lying outside the radius does not appear.

  Stated limits: distance is haversine on a sphere, about 0.3% from WGS84;
  `intersects` holds when either shape contains a vertex of the other, so two
  shapes crossing edge to edge with no vertex inside either are missed; coverings
  are capped and coarsened to fit, with an over-large geometry carrying a sentinel
  so it stays findable. Boxes crossing the antimeridian are split at the line.
  Nearest-neighbour ordering is not included.

  `h3-js` is an optional peer, needed only by collections that index geometry.
- ca8af30: Answer time-series windows from the ordered lens.

  A point now carries its instant as a single ordered posting instead of five
  bucket postings, and a window is one exact range over it. That removes the
  interval cover of buckets, the clause-count backstop, the fallback that
  answered a very wide window by reading the whole series, and the trimming that
  coarse buckets made necessary.

  Ingest rises from about 2.6k to 3.2k points/s over 20k points, on four fewer
  postings each; read times are unchanged within noise, which is what the change
  is for — the cover was cheap to query but expensive to write and to keep
  correct. Tag filters are untouched.

  `BucketSize`, the `bucket` option on a time-series definition, `bucket` on its
  summary and the `coverBuckets` helper are removed, and the time-series system
  view no longer carries a bucket column. A series whose points were written
  under the old scheme answers from those postings until `rebuild` replays it.
- 79ebf23: Aggregate a time series by its endpoints and its distribution.

  `aggregate` gains `quantile`, `first`, `last`, `delta` and `rate` alongside the
  `avg`, `sum`, `min`, `max` and `count` it already had. A quantile takes `p` as a
  fraction from 0 to 1 -- 0.5 is the median, 0.99 the ninety-ninth percentile --
  and interpolates between the two values it falls between, so the median of an
  even number of points is the midpoint of the middle two rather than an arbitrary
  one of the pair. A rate is the change between the window's first and last point
  divided by the seconds between them.

  The four endpoint operations sort by time before answering, which the folds that
  were there before did not have to do. Points come back in posting order -- the
  order they were written -- and that is invisible to `sum` or `max` but decides
  the answer for `first`, `delta` and `rate`: a point written late for an early
  instant would otherwise be taken for the end of the window. A quantile likewise
  sorts, by value.

  Window bounds stay closed on both sides, so `start` and `end` are included. An
  empty window answers zero, as it already did. A window holding one point -- or
  several sharing an instant -- spans no time, so its rate is zero rather than a
  division by it. A `quantile` without a usable `p` is a defect rather than an
  error, as a bad page limit already is: it is a mistake in the call, not a
  property of the data.

  Over HTTP the aggregate route takes `p` as well, and its validation now lists
  the operations from the one place that knows them, so adding another cannot
  leave the error message describing the set it used to accept.

  Stated limits: these are the operations that answer with a single number, which
  is what `aggregate` returns. Moving windows, histograms and interpolation answer
  with a series and need a surface of their own, so they are not here. Neither are
  rollups, downsampling or retention. The HTTP aggregate route still does not pass
  `tags` through, though the runtime API does.
- 0dd7c6d: Time-Series Slice Two: series and distribution operations, gap filling, and HTTP tag filter support.

  Added operations that answer with a series or distribution rather than a single aggregate number:
  - `timeSeries.windows`: tumbling buckets and sliding windows (`step < interval`) with configurable aggregation operations and gap filling (`fill`: `"none" | "zero" | "previous" | "linear"`).
  - `timeSeries.moving`: rolling window aggregations across time durations or point counts.
  - `timeSeries.histogram`: value frequency distributions with configurable bin counts, explicit boundaries, or fixed step widths, alongside statistical summaries (`min`, `max`, `count`, `sum`, `avg`).
  - `timeSeries.interpolate`: regular time-grid resampling with `"linear"`, `"previous"`, or `"next"` interpolation methods.
  - HTTP Routes: mounted `POST /timeseries/:series/windows`, `/moving`, `/histogram`, `/interpolate`, and `/ingest`.
  - HTTP Tag Filtering: wired tag filter support into `POST /timeseries/:series/range` and `/aggregate` so tags are honoured over the wire as well as in process.
- 907894c: Approximate nearest neighbour index (ANN / usearch) and findPage score pagination.

  - **Approximate Index & Rebuildable Projection**: Supported `usearch` as an optional
    peer dependency. Vectors remain stored authoritatively in the documents, and
    the approximate index is an in-memory projection that can be dropped and rebuilt
    from documents at any time via `rebuildVectorIndex` and `dropVectorIndex`.
  - **Similarity on `findPage` with Score Cursor**: Added `similar` filter on `findPage`.
    Paging order is score descending (`score DESC, seq ASC`), with a cursor that
    reliably survives concurrent writes (`phase: "score", score, seq`).
  - **Per-Read Metric Selection**: `SimilarFilter.metric` allows overriding the
    collection's declared metric per query (`cosine`, `dot`, `euclidean`).
  - **Quantized Storage**: Added support for vector quantization formats (`"f32" | "f16" | "i8" | "b1"`)
    declared on `EmbeddingIndex` and validated on creation and embedding.
  - **Recall Measurement**: Added `measureRecall(groundTruth, approximate)` to benchmark
    recall@k of the approximate index against the exact ground truth.
- 0a2c8c7: Search a collection's embeddings by closeness.

  A collection can declare an `EmbeddingIndex`: which field holds the vector, how
  many elements it has, how two of them are compared — cosine, dot or euclidean —
  and a version. `findMany` takes a `similar` clause naming that field, a query
  vector and a `k`, and answers with the `k` closest documents, closest first.

  The search is exact, not approximate. Every document the rest of the query
  admits is compared, which is what makes the other clauses matter: `where`,
  `search` and `geometry` narrow the candidates before anything is scored, so a
  similarity read under a narrow filter costs what that filter returns rather than
  what the collection holds. Ties break by identifier, so the same query over the
  same documents answers in the same order every time.

  The vectors stay in the documents, which remain the authoritative state. They
  are posted to no lens, so there is no second copy to fall out of date and
  nothing to re-derive when documents are rewritten. `embed` declares the index on
  a collection that already holds documents: it records the shape, reads every
  document against it, and withdraws the declaration if one does not match, rather
  than leaving a collection promising a shape its own documents do not keep. A
  write whose vector has the wrong length, or holds a value that is not a finite
  number, is refused as a `VectorShapeMismatch`; a field holding nothing is not a
  fault, and such a document simply never answers a similarity read.

  The model and its version can be recorded on the index. They are stored rather
  than enforced: vectors from two different models are not comparable, and a
  search mixing them returns nonsense in the shape of an answer, so writing the
  identity down is what lets a reader notice that it happened.

  Stated limits: `similar` is not on `findPage`, because an order by score has no
  cursor that survives a write. It cannot be combined with `orderBy`. `normalize`
  scales vectors for the comparison only — the document keeps the vector it was
  given. There is no approximate index yet: this is the exact baseline that one
  would have to be measured against for recall.
- 48dbb58: Add a libSQL driver, over the same store logic as the built-in one.

  Removing the old database took `@zelavis/app-db-libsql` with it, because it was
  built on the driver contract that went. This restores the engine, and does it
  without a second implementation: both drivers meet a small synchronous gateway,
  so retraction, manifests, events, cursors and posting evaluation exist once. Two
  copies of that logic would not diverge visibly — they would diverge into one
  engine quietly returning different rows.

  It uses libSQL's synchronous binding rather than `@libsql/client`. The
  asynchronous client would make every statement a promise, and a transaction
  built from promises on one connection is one another caller can write inside;
  that needs serialization designed rather than assumed. The synchronous binding
  covers local files and embedded replicas syncing from a primary, which is the
  case worth having first.

  Two differences between the engines are handled in the driver rather than pushed
  into the store. libSQL binds `Buffer` but not a bare `Uint8Array`, and it returns
  blobs as a `Buffer` from `get` but an `ArrayBuffer` from `all` and `iterate`.
  Rows are only rebuilt when they actually carry a blob, because posting scans
  return rows of plain integers and are the hottest path in the engine.

  `libsql` is an optional peer dependency: an installation that does not ask for
  the engine should not have to carry it.

  Not yet included: remote-only libSQL, which needs the asynchronous client and
  therefore the transaction serialization above.
- 48dbb58: Add a multi-model object store with its own event log.

  `zelavis/dbnew` writes a payload once and projects it through document, column,
  measure and graph lenses that hold only pointers back to a shared,
  partition-local identifier space. Because every lens addresses the same space, a
  predicate spanning several data models is one set intersection rather than an
  exchange between separate engines. Measured on a million synthetic objects,
  three specialist stores would have to ship roughly 1,363 identifiers between
  themselves for every row such a query returns; sharing the space removes that
  entirely. The lenses cost 1.79x the payload in derived storage, a ratio that
  moved by four thousandths across a fivefold change in scale.

  Locality is declared, not inferred. Everything sharing a `PartitionKey` is
  guaranteed to live together, which is what keeps that intersection cheap.
  Identifiers are dense and partition-local so posting sets stay small, and global
  identity is the pair rather than one global sequence — so a single-partition
  deployment today is a placement fact rather than an architectural commitment,
  and never needs repartitioning to become several.

  The event log is the source of truth. Writes append before projecting, so a
  crash leaves an event whose projection can be replayed rather than a lens row
  with no event behind it, and the lenses can be re-derived from the log alone.
  Cursors are opaque and carry their partition, keeping physical positions inside
  the driver where nothing can mistake a SQLite autoincrement for a logical global
  order. Opening a partition claims the next writer generation and fences the
  previous holder, including when both sit on one Node. Followers apply events
  idempotently by sequence and version, so an interrupted range can be
  re-consumed without duplicating work.

  Postings are a sorted array or a bitset, chosen per set by density. The shape
  matters more than the compression: a sorted run has to be walked to be
  intersected, while a bitset can be probed, so a selective predicate stays cheap
  against an arbitrarily unselective one — which is what a developer writes
  without thinking about it. Intersecting the two widest predicates from the
  design study drops from 26.4ms to 0.13ms, and postings are 10.7x smaller. The
  remaining cost of a wide query is now the b-tree scan that feeds the
  intersection rather than the intersection itself.

  Two contracts are shaped for what comes later. Queries are data rather than
  closures, because a closure cannot cross a network boundary and a router that
  takes one could only ever answer locally. Partition handles are held in a
  `LayerMap` rather than a cache, because eviction has to close the file; dropping
  the handle would leak descriptors and risk corruption on a WAL database.

  Not yet included: cross-partition resolution, snapshots — rebuilding replays all
  history rather than live objects — postings stored as bitmap blobs, which would
  remove the remaining scan but needs immutable segments and compaction, and any
  durability testing, so `synchronous=NORMAL` is configured rather than proven.
- 14f77fd: A static frontend can declare `frontend.assetBase` — the path its own asset
  references were built against, such as `/assets/`. The Platform rewrites those
  references to wherever the frontend is actually mounted, so one build serves
  from `/zelavis`, from `/`, or from anywhere else without being rebuilt.

  Only the declared base is rewritten, and only where it starts a quoted string.
  Rewriting every absolute reference would also rewrite links to API routes,
  which are not the bundle's to move, and matching anywhere in a file would
  rewrite prose and sourcemap comments.

  This is what a JSON manifest could not express before: serving one build from a
  configurable mount required a render function, which is why the dashboard had
  to be composed into the Platform rather than installed like any other frontend.
- 727a371: Give every installation a default frontend.

  The outermost installation previously returned `404` at `/`, which reads as a
  broken installation rather than a working one. It now uses the dashboard as its
  default frontend, so `/` leads there — the installation that runs the dashboard
  is its own product.

  A Project runtime does not run the dashboard and exists to host something that
  has not been chosen yet, so it keeps serving the frontend placeholder until a
  Frontend is installed. Neither shadows control-plane or API paths, which keep
  their own `404`s.
- 7d8b5e6: Make Fabric placement decide where a Project runs.

  Reconciliation reads the placement plan's assignments, not only its refusals. A
  Project the planner placed on another node is no longer started on this host,
  and one already running here when it moves away is stopped — running it anyway
  would contradict the Fabric, and on a fleet where every host reconciles, every
  host would reach the same conclusion and run its own copy. An explicit `start`
  is refused for the same reason, naming the node.

  `ZelavisProjectDispatcher` is the seam for handing such a Project to the node
  that owns it; without one, the Project is left stopped with the node recorded
  on the Project record, so "why is this not running" has an answer that survives
  the next runtime status poll. The Fabric's placement inventory now reports that
  node rather than asserting everything is local.

  Unchanged for a single-node installation: a host that does not know which node
  it is, and a planner that fails, both start everything locally as before.
- 4d3ba56: Reconciliation now enforces Project placement groups. A Project whose owner
  cannot be placed, or whose ownership forms a cycle, is left stopped rather than
  started somewhere its group does not permit.

  It acts on ownership failures only. Capacity and node eligibility are
  scheduling answers, and the local runtime driver does not schedule, so treating
  them as refusals would stop Projects on a single-node installation that models
  no capacity at all.

  A host with no Fabric, a plan containing no owned Projects, and a failing
  planner all reconcile exactly as before.
- 493e2b5: Add a guided `zelavis setup` terminal wizard and a first-open dashboard setup
  wizard, both backed by the existing durable first-owner bootstrap operation.
- d6be1ca: Add the Frontend contract.

  A package declares `"zelavis": { "kind": "frontend", "frontend": { ... } }` with
  a `runtime` of `static` or `server`. The runtime is declared, never inferred: a
  `start` script says nothing about whether a process should be spawned, and
  guessing would make that decision depend on a heuristic.

  Static frontends reuse the existing service `app` definition, including its SPA
  and MPA modes, rather than growing a parallel file server, and they load without
  a JavaScript entry because they are files rather than code. Bundle paths are
  validated to stay inside the package.

  Server frontends validate but do not install yet: they need a supervised process
  and a routed target through the Project runtime, so they are refused with a
  message that explains why rather than installing something that serves nothing.
  Their start command is argv rather than a shell string, so a manifest cannot
  smuggle shell metacharacters into process spawning.

  Malformed frontends are refused at manifest validation, so a mistake surfaces at
  install rather than as a broken site on first visit.
- 09ca0f1: Add the `frontends` marketplace category and Project ownership.

  A frontend must carry the `frontends` category and depend on `zelavis` to be
  listed in the marketplace. Listing is a promise that the frontend integrates —
  that it can consume the menu and content APIs rather than only rendering — so it
  is checked rather than assumed. A frontend that does neither is still
  installable; it simply cannot be listed.

  Projects can now own Projects. An owned Project is excluded from the Platform's
  project list, is deleted with its owner through a durable cleanup participant
  that runs before the owner's own runtime data, and its ownership survives a
  restart. Reconciliation still sees owned Projects, because ownership is a
  lifecycle boundary rather than a display rule.

  This is the foundation for running a `server` frontend: it needs a process, a
  data directory, a lifecycle, logs, and a routed target, which is what a Project
  already is. Nested ownership is refused until placement grouping exists.
- ddc8b7a: A frontend package can now be installed and run as an owned Project.

  Frontends are selectable as Project recipes, which they were not — recipes were
  filtered to `kind: "app"`, so an installed frontend package could never be
  chosen. A frontend recipe always produces a Project of kind `frontend`,
  whatever the package is called, because the runtime driver routes on that kind.

  The Node adapter supplies the server-frontend driver it never wired, along with
  a resolver that finds an installed package by walking up from its locked
  specifier to the nearest `package.json`, bounded by the directory packages are
  installed into. A frontend that was never installed is refused rather than
  guessed at.

  Preparing a frontend now also writes the Project record the local runtime reads
  back to route `stop`, `logs`, and `destroy`, which take a Project id rather than
  a descriptor. A frontend that wrote only its own metadata could be started and
  then never stopped.
- ae6614c: Route a Project's public paths to its server frontend.

  The Gateway now forwards a Project's public surface to its running server
  frontend, while `/zelavis/*` stays with the Zelavis runtime that owns the
  control plane.

  A frontend never receives a Platform authority envelope. The envelope exists so
  a Zelavis runtime can enforce the caller's permissions; a frontend is
  third-party application code, and handing it a signed claim about a Platform
  principal would give arbitrary code Platform authority.

  A frontend that is not yet running, or an ownership lookup that fails, falls
  back to the Project's own runtime rather than taking the site down.
- 8f57dc5: Make a frontend installable at any mount, not only the one it was built for.

  A static bundle bakes its client-side router base path into the page it serves,
  so the Platform rewrote React Router's `basename` literal on the way out. That
  worked only because the Platform knew which framework it was serving: a
  frontend could be supplied by an installation, but never installed at a path of
  someone's choosing, which is the one thing a frontend manifest could not
  express.

  A frontend now declares `frontend.basePathGlobal` in its manifest, and the
  Platform defines that global on the served page with the mount path. Nothing in
  core knows what reads it. `@zelavis/ui` declares it and ships a small script
  that applies the value to its router before hydration, so one build serves from
  `/`, `/zelavis`, or anywhere else. The `basename` rewrite is gone.

  Fixes unquoted CSS references never being rewritten. Both rewriters anchored on
  an opening quote, but CSS writes `url(/assets/font.woff2)` with none — so every
  font and background image on a mounted installation pointed at the server root
  and 404ed. Verified in a browser: the dashboard now renders at `/admin` with
  fonts loading from `/admin/assets/`.

  The injected value escapes `<` as well as JSON-encoding it. The HTML parser
  ends a script element at the first `</script>` even inside a string literal, so
  a mount containing one would otherwise close the element.
- 48dbb58: Add `db.movement`, which relocates a tenant's records so an occupied range can
  be re-placed.

  A partition map carries routing and no data, which is why `topology.update`
  refuses to move a range tenants are standing on — the records would stay put
  while every read went to the new shard and found nothing. That refusal is
  correct and was also a dead end: a map could only ever be changed where it did
  not matter.

  Relocation is deliberately not a transaction, since there is no atomic write
  across two shards. It is a sequence whose every intermediate state is one a
  reader can safely be in, recorded as it goes so an interruption resumes rather
  than needing repair: copy the tenant while it is still being written to, catch
  the copy up from the source log in rounds, fence writes for the last round
  alone, move the routing, then drop the source. The tenant is never unreadable,
  and it is unwritable only for that last round — proportional to what arrived
  during the round before it rather than to how much the tenant holds.

  Routing is now read from the topology on every call rather than from the map a
  database opened with, so `forTenant`, `shardOf`, `partitionMap` and the health
  endpoint all follow a relocation instead of describing the layout as it used to
  be.
- 48dbb58: Compact the database event log, so storage tracks live objects rather than
  every write ever taken.

  Payloads, manifests and identities already are the snapshot and postings are
  derivable from manifests, which makes compaction log truncation rather than a
  separate snapshot format. `db.maintenance` exposes it per shard along with
  `status` and `reindex`.

  Reading history now has to handle being cut off: a cursor from before the cut
  fails with `CursorCompacted`, a full replay refuses with `LogCompacted`, and
  the state-reading paths are what still work — `reindexLenses` re-derives
  postings from stored manifests, and a backup exports from state once history no
  longer reaches back far enough to rebuild the tenant.
- 48dbb58: Add `tenant.migrations`, which brings stored documents forward from one schema
  version to another.

  Activating a version changes what is accepted from that moment on and leaves
  everything already written exactly as it was. That stays the default — a schema
  change should never silently rewrite data — but validation rejects unknown keys,
  so removing a single field is enough to put every existing document out of step
  with the active version. Migration is the deliberate other half.

  Instructions are data (`Rename`, `Set`, `Default`, `Drop`) rather than a
  function, for the same reason a query here is a value: a closure cannot be
  inspected, logged, or reviewed before it runs. `plan` reports what separates two
  versions, which fields will be discarded, and which differences the caller still
  has to answer.

  The decision is all-or-nothing even though the writes are not. Every document is
  transformed and checked against the new version before anything is activated or
  written, so a migration that would leave documents invalid refuses rather than
  getting halfway — and because every instruction is idempotent, an interrupted
  one is finished by asking for it again.
- 61a9b45: Name a capability owner written with the wrong scope marker, instead of letting
  it fail silently.

  A capability owner may be a bare service name (`zelavis/identity`) or a package
  (`@acme/shop`), and both are legal. That means `@zelavis/identity` is a
  perfectly valid owner which simply nobody is: it differs from the real service
  by one character, never matches it, and produces no error. The extension is
  grouped under an owner nothing reads, the settings page filtering on the real
  owner drops it, and the symptom is a catalogue that is merely empty — the
  failure the auth core's own source predicted before it was renamed.

  The listing could not report it either, because an owner nobody answers to
  looked exactly like one that is simply not installed yet: both were
  `ownerInstalled: false`. Extension points now also carry `ownerKnown`, which
  separates the two.

  `misscopedExtensionOwners` reports an extension point whose owner becomes a real
  service by adding or removing its scope marker, and a service discovered with
  one is now warned about at startup, naming the capability it declared and the
  owner it meant. It is deliberately narrower than "this owner is unknown":
  extending a service that is not installed here is ordinary and is the common
  shape of an unknown owner, so reporting those would bury the one case that is
  always a mistake. The service still loads — the rest of the package is fine, and
  refusing it would turn a typo into a Platform that will not start.
- d64fec1: Add native-Web request authentication, opaque persisted sessions, Web Crypto
  password hashing, Basic/JWT/JWKS verifiers, and the OIDC bearer plugin. Move
  Auth plugins out of the unified package and replace the retired child-service
  graph with capability-discovered provider registration contracts. Add
  provider-owned credential enrollment, token-gated first-owner bootstrap, real
  Platform dashboard login/logout, session cookies and rotation, same-origin
  cookie issuance and mutation enforcement, and permission gates for critical
  control-plane endpoints.
- 60afafa: Add an official native WordPress Project recipe with automatic host-stack provisioning, dedicated Nginx, PHP-FPM, and MariaDB lifecycle, robust Homebrew executable discovery and short private runtime sockets, actionable lifecycle errors, and managed-project dashboard creation and navigation. Persist explicit per-Project runtime assignments and recipe compatibility, expose native runtime availability through the API and dashboard, repair historical records to native, and reject unavailable Docker assignments without changing existing Projects.

  Add backend-neutral deployment capability detection and durable administrator policy, a read-only Node Docker probe, permission-gated backend endpoints and Server UI, and a verified authority-gated host-operation executor foundation. Backend choice is now server policy rather than an ordinary Project creation option; Docker installation, Docker Project execution, migration, and hardened native isolation remain explicitly unavailable.

  Centralize deployment adapters under the new `zelavis/backends` surface with built-in `native` and `docker` modules. Add `zelavis/agent` contracts and a durable Agent operation journal with stable identity, operation-bound HMAC authority, atomic leases, bounded concurrency, replay-safe IDs, restart recovery, redacted audit summaries, and permission-gated read endpoints. Separately supervised IPC and registered privileged installation operations remain future work.
- d7bd476: Add an identity provider by pasting its issuer URL, and list plugin extensions
  by what they extend.

  Every OpenID Connect issuer publishes its endpoints at
  `/.well-known/openid-configuration`. Configuring a connection with an `issuer`
  reads that document and registers the provider, so Google, Microsoft, Okta,
  Auth0, Keycloak, or a company's own SSO is a URL rather than a plugin or a
  release. The document's own `issuer` must match the URL requested and every
  endpoint must be https, because one of them supplies the keys that decide
  whether an ID token is genuine.

  Google's constants are gone as a result: it is ordinary OIDC. GitHub stays,
  because it issues no ID token and its profile endpoint and claim mapping are
  real code rather than a list of URLs. That is the line for shipping a provider
  definition at all.

  `GET /runtime/extensions` lists services that extend another, grouped by what
  they extend, optionally narrowed with `?owner=`. `zelavis extensions [--for
  <service>]` is the same over the command line, and each service in the registry
  listing now carries `extends`, so a general catalogue can leave extensions out
  and show them beside the plugin they extend instead. Installing an extension
  whose owner is absent is refused rather than silently doing nothing.

  Fixes capability parsing reading any unknown prefix as a service. `app:project`
  is a domain namespace, and treating it as an owner invented an extension point
  called "app" with the shipped Project recipes listed under it. A service owner
  is now recognised by containing a `/`, which every service name does.
- 48dbb58: Store postings as immutable bitmap blobs, so a wide query stops costing one
  b-tree entry per object it matches.

  `db.maintenance.seal` folds the live postings into segments of 65536
  identifiers — a dense bitmap or a sparse offset list, chosen per segment. Writes
  keep their cheap shape because a blob is never edited: what is written after a
  seal lands in the live tier beside it, and what is removed from a sealed lens
  leaves a tombstone that the read subtracts.

  Sealing is incremental. A segment is read, merged and written back only where a
  live posting or a tombstone falls inside it, so a periodic seal costs what
  changed rather than what is stored.

  At 200k objects and 600k postings: a wide term 305 ms → 27 ms, a wide column
  77 ms → 6 ms, and a selective predicate intersected with an unselective one
  279 ms → 1.4 ms. Re-sealing after touching 1% of them takes 0.09s against 4.11s
  for the first seal.
- 48dbb58: Document writes accept an idempotency key, so a retry is answered rather than
  applied twice.

  The API being replaced took a key when appending an event. There is no append
  here — writes reach the log only through the documents API — so the guard
  belongs where the write enters. `insert`, `update` and `delete` take an optional
  `idempotencyKey`, and a repeat carrying it returns what the first attempt
  returned.

  The receipt is written in the same transaction as the change it describes.
  Recorded afterwards, there would be a window in which the write had happened and
  the key had not been noted, which is exactly the window a retry falls into.

  A key offered for a different request is refused with `IdempotencyKeyReused`
  rather than answered with the stored outcome, an attempt that failed spends no
  key, and `forgetIdempotencyKeys` sweeps receipts — they grow with requests
  rather than with data, and how long a retry may arrive is the caller's question.
- 48dbb58: Add `db.scatter`, the explicit contract for questions that span partitions.

  Everything else in the database is deliberately partition-local, which is what
  makes the common case cheap and is exactly what a cross-partition question gives
  up. So this is a surface a caller reaches for on purpose rather than one the
  ordinary APIs fall back to: it fans out per shard for lens queries and per
  tenant for document queries, and every result carries its legs so the cost is
  visible per part.

  It refuses two things rather than answering them. A query naming a
  partition-local identifier — an edge above all — means a different object on
  every shard, so scattering one would return rows that look like matches and are
  not. And a shard the partition map does not have is an error, because reading
  the rest quietly would answer a narrower question in the shape of the asked one.

  Stores gain `identityOf`, the reverse of `lookup`, so an identifier handed
  across a partition boundary can be turned back into a name.
- d8d6880: Give `zelavis/db` a declared placement class and a home for App-scoped data.

  `PlacementClass` names the three scopes a collection can have: `partitioned`
  (tenant-scoped, routed by the partition map, and the default for anything
  undeclared), `global` (App-scoped, one reserved store no map places), and
  `replicated` (App-scoped, copied onto every placed shard — named but not yet
  implemented). A placement catalog lives beside the partition map in the same
  store, records only deviations from the default, and is validated on open and
  refused if it has dropped or reclassified an internal. Declaring a class is
  idempotent and immutable afterwards: reclassifying moves data, so it belongs to
  relocation rather than to a catalog write.

  `db.global` is new — the same surface a tenant gets, over one reserved tenant in
  one reserved store, for plan definitions, feature flags and shared lookup tables
  that would otherwise be copied into every tenant or kept outside the database.
  Creating a collection there catalogues it as `global`. Because App-scoped data
  is isolated by the same structural tenancy that separates customers, a global
  `plans` and a tenant's `plans` are simply different collections and cannot
  collide — no App-wide name reservation, and no cross-tenant check on create.

  The global store is compacted, reindexed, snapshotted and sealed with every
  other store, and `scatter` never reads it: it is not a partition, and a write
  there is not atomic with a write to any tenant.

  `zv.topology` is now classified through the catalog instead of being
  special-cased in `makeDatabase`, and `TOPOLOGY_SHARD` moves to the topology
  module beside `ShardId`. Tenant routing is unchanged.
- 8443cb8: Ship the public `zelavis` executable for running the long-lived Platform OS and
  replace obsolete embedded-framework bootstrap commands with endpoint-backed
  operator commands.

  Add a shared release-staging model for self-contained archives, Debian packages,
  and signed APT repositories. Operating-system artifacts carry a pinned private
  Node runtime while the npm package remains available to Node-managed hosts.
- 81554ed: Make a fresh installation adoptable: ship a credential provider and add
  `zelavis bootstrap`.

  The Platform had a first-owner endpoint, password hashing, and a provider
  registry, and `@zelavis/app-auth-email-password` had implemented the provider
  itself — but nothing installed one. A shipped `zelavis serve` reported
  `providers: []` and answered `POST /auth/bootstrap` with `Unknown
  authentication provider`, so there was no supported way to create the first
  account on a new box.

  The binary now loads that provider the way it loads the dashboard: an optional
  dependency, absent without breaking anything. Hosts embedding the Platform
  offer providers through a new public `authMethods` option, because
  `new Zelavis(...)` refuses `coreServices` and `serviceRegistry` and so
  previously had no way to supply one. The library still names no provider of its
  own.

  `zelavis bootstrap` claims the first owner against a running Platform, and
  `zelavis bootstrap status` reports whether an owner is still needed, whether the
  bootstrap token is configured, and which providers are installed. The password
  comes from an echo-suppressed prompt or `--password-stdin`; `--password` is
  refused rather than accepted, because an argument is readable in shell history
  and in the process list.
- 8887ddb: Unified plugin operations across HTTP, JS SDK, and CLI with typed contracts:

  - Declarative plugin operations via `zelavis.operations.create` exposed at `/zelavis/api/v1/plugins/<namespace>/<resource>`, `client.plugins.<namespace>.<resource>.<action>()`, and `zelavis plugins <namespace> <resource> <action>`.
  - CLI ergonomics: support for `--data <json>`, `--data-stdin`, `--file -` (stdin), and `--flag=value` syntax.
  - Migrated `@zelavis/ecommerce` endpoints to declared operations with OpenAPI specs and typed `EcommercePluginClient` augmenting `PluginApiRegistry`.
- d8d6880: Add a scoped Project metadata update route and SDK method, plus a matching CLI
  rename command, so clients can manage the canonical Project name without
  maintaining a local alias.
- 820e6fd: Standardize **Project recipe** as the create-project term across the runtime,
  API, dashboard, and documentation. Project recipes remain services with
  `kind: "app"`; a `plugin` extends the Platform or a Project runtime without
  being something a Project can be created from.

  Rename the recipe discovery endpoint to
  `GET /zelavis/api/v1/runtime/project-recipes`, rename project creation input
  from `appServiceName` to `recipeName`, and expose the locked Project definition
  as `project.recipe` instead of `project.app`. Existing persisted Project records
  using the former `app` field are migrated and rewritten on read.
- 493e2b5: Add the proxy-neutral Zelavis Edge switch transaction, canonical route publication
  store, Traefik dynamic compiler, release-signed Agent host operations for staging,
  validation, unit control, probing, atomic active exchange, drain, and rollback, Traefik
  edge adapter and certificate distributor, distributed fencing and startup reconciliation
  with crash recovery for interrupted cutovers, stale-generation publication refusal,
  alternate-adapter conformance proving roundtrip proxy switching (Traefik -> Caddy -> Traefik)
  preserves canonical routes, hostnames, certs, and projects with zero mutations,
  Edge certificate controller with pure RFC 8555 ACME v2 client, ASN.1 DER PKCS#10 CSR generator,
  AES-256-GCM encrypted private key confidentiality in System Store, HTTP-01 challenge responder,
  Traefik port 80 challenge bypass, automated renewal scheduling, and first-run hostname
  onboarding with DNS preflight across HTTP, SDK, CLI setup, and the dashboard setup wizard.
- d54621c: Forward verified public domains to the Project that owns them.

  A request arriving on a verified bound domain is forwarded to that Project,
  choosing its running server frontend when there is one and falling back to the
  Project runtime otherwise.

  Forwarding is anonymous. A visitor has no Platform identity and the target may
  be third-party frontend code, so no Platform credentials are relayed and no
  authority envelope is signed or sent. Only a verified binding is routable:
  anyone can point DNS at a host, and verification is what proves the operator
  controls it.

  The Project's own `set-cookie` is preserved, unlike on the Gateway path, because
  the response is served from the Project's own domain rather than the Platform
  origin. The Project's control plane is not published on a bound domain.

  An unbound host falls through to the installation's own root behaviour, and a
  stopped Project answers `503` rather than hanging.
- 48dbb58: Time series `range` and `aggregate` accept a tag filter.

  Points were already indexed by tag; nothing read those postings. A filter now
  does: every named tag must match, a tag given several values matches any of
  them, and both compose with the time window rather than replacing it.

  It is worth most exactly where the window gives up. Past the bucket-clause limit
  a range stops naming buckets and asks for the whole series — with a filter, that
  fallback is intersected with the tag, so the query costs the tag rather than the
  series.
- 0bf279e: Reclaim the Project processes a crashed Platform left running.

  A Platform killed outright — SIGKILL, an OOM kill, a power loss — runs no
  shutdown, so its Project processes keep going. They keep their ports, keep
  answering requests, and keep their database files open, while the Platform that
  replaces them has no memory of them at all. The observed result was a WordPress
  Project reported as running whose new nginx logged
  `bind() ... Address already in use`, with traffic served by the process from
  before the crash.

  The Agent runner now records every process it starts, and stops what a previous
  Platform left behind: a full sweep on the first start after boot, and a
  per-workload reclaim before that workload starts again. Stopped rather than
  adopted — a child's output arrives over pipes owned by the process that spawned
  it, so once that process is gone there is nothing to reattach to.

  A leftover is identified by how long it has been running rather than by its
  command line, because daemons rewrite their own argv: php-fpm reports itself as
  `php-fpm: master process (...)`, which contains nothing of the path that was
  executed. A record whose owning Platform is still alive is left alone, and a
  process whose age does not match its record is never signalled.

  The native WordPress readiness waits also now fail when the process they are
  waiting for has exited, so a stale listener on a reused port cannot be mistaken
  for a successful start.

  Also fixes a regression: reconciliation started Projects outside their lifecycle
  lock, so a start could interleave with a concurrent stop.
- d8d6880: Add a provider-neutral remote environment identity, health, session, process,
  and cursor-based event replay contract with matching tenant-scoped HTTP routes
  and SDK methods. The Node adapter now projects the supervised Zelavis Agent
  process runner onto that contract, including stdin, signals, termination,
  bounded incarnation-aware output replay, and reattachment of active session
  processes after a Platform restart.
- e4eb275: Refuse edges on a `replicated` collection where they are declared, rather than
  as a defect raised later by whichever write first produced one.

  An edge names a record by identifier and every replica reallocates those, so a
  replicated collection cannot carry one. That was previously caught when the
  record was copied, which meant an ordinary `insert` died with no way to report
  why: `DocumentsApi` has no error channel for a replication failure. The same
  condition reported a typed error from `db.replication.refresh`, so identical
  misconfiguration failed in two different shapes.

  `db.global.documents.createCollection` now refuses an `edges` definition on a
  name declared `replicated`, returning `InvalidConstraint` — which the collection
  API already reports for a constraint it cannot accept, so no error channel had
  to widen. The opposite order was already refused: creating an undeclared
  collection through `db.global` claims it as `global`, and a class does not
  change afterwards, so a collection created with edges can never become
  replicated.

  There is no other way for a collection to gain edges, so the state is now
  unreachable and the checks in `replication` are assertions rather than an
  expected path. A `global` collection may still declare edges freely, since
  nothing copies it.
- 6b293f4: Implement the `replicated` placement class, so App-scoped data can be read from
  a tenant's own shard without a fan-out.

  `db.replication.refresh` materializes every `replicated` collection onto every
  placed shard, and `tenant.shared` is the read-only view of what landed there.
  The read is physically local — same shard, no second store opened, no partition
  crossed — which is the whole point of paying to replicate.

  The copy is a snapshot rather than a log tail, deliberately. A retraction
  carries only a `Seq` and no identity, so a log follower has to remember what
  every identifier stood for in order to apply a delete; `movement` can hold that
  map in memory because a move is one bounded operation, but replication never
  ends and survives restarts, so the same map would have to be persisted and would
  grow with the data. A snapshot needs no such memory. The cost is the size of the
  replicated data per refresh rather than the size of the change, which is the
  right trade only while replicated collections stay small and read-mostly.

  Refreshing is explicit and runs when a database opens, so a write to a
  replicated collection reaches tenant-local reads at the next refresh rather than
  when it commits. There is no cross-store transaction.

  Two things are refused rather than silently got wrong: a replicated collection
  carrying edges fails with `ReplicationUnsupported`, because an edge names a
  record by an identifier every replica reallocates; and the tenant occupancy
  marker is never copied, so a replica cannot make the App look like an occupant
  of a shard and mislead a rebalance.

  Creating a collection through `db.global` now claims it as `global` only when
  the name is undeclared, so declaring `replicated` first and creating it second
  is how a replicated collection is made.
- 4f8f3ef: Carry writes to `replicated` collections to every shard as they happen, so a
  tenant-local read no longer waits for an explicit `db.replication.refresh`.

  The naive version of this — running a refresh after each write — would cost the
  whole collection per shard on every insert, so a batch of a hundred rows would
  pay for a hundred full copies. It is not needed: a refresh compares whole states
  only because nothing tells it what moved, and a write knows exactly. Writes now
  propagate by identity, one record per shard. Deletes travel the same way, and
  the retraction problem that ruled out log-tailing does not arise, because the
  caller names the identity rather than leaving it to be recovered from a `Seq`.

  A change that is not one record's still re-levels: `rewrite`, index, check,
  reference, analyzer and embedding changes rewrite the manifest of every document
  in the collection, so there is no single identity to carry. These are rare next
  to writing a document, which is what makes the expensive answer right there and
  wrong on the write path.

  `db.replication.refresh` remains, and still runs when a database opens — it is
  what levels a shard that joined while the database was closed, or one left
  behind by an interrupted pass.

  Adds `ObjectStoreApi.manifestOf`, since copying a single record previously meant
  reading the whole partition through `liveRecords` just to find its manifest.

  A write that would produce an edge in a replicated collection now fails rather
  than replicating a pointer that means something else on every shard. It surfaces
  as a defect, because `DocumentsApi` has no error channel for a replication
  failure; `refresh` still reports the same condition as a typed
  `ReplicationUnsupported`.
- abcce55: Publish an OpenAPI document that describes the API this runtime actually
  serves.

  The spec re-resolved endpoints from the service list using a different prefix
  than mounting used, and none of the service prefixes — so it published
  `/api/auth/accounts` for an endpoint served at `/zelavis/api/v1/auth/accounts`.
  Every path in it was wrong. It now reads the routes mounting produced, so the
  document and the router cannot drift apart.

  It also described only routes carrying a `spec` field. Nothing in the
  Platform's own control plane carries one, so a fresh installation published
  fourteen auth paths out of fifty-nine routes while looking complete. Every
  mounted route is described now; ones nobody has annotated are marked
  `x-zelavis-undocumented` and take their operation id from the route id, so a
  reader can tell which endpoints exist but have no inputs and responses written
  down yet.

  The document now carries a `servers` entry naming the origin it was fetched
  from, and the router's `*rest` wildcards are converted to OpenAPI `{rest}`
  rather than being emitted as literal asterisks.

  `runtime/openapi` is served alongside `runtime/openapi.json`. The extensionless
  path is what a reader tries first, and answering it with a 404 read as though
  the Platform published no spec at all.
- 509067a: Scaffold a frontend from a `create-*` package.

  `POST /runtime/services` accepts `scaffoldFrom` alongside `packageSource`. The
  create package is acquired through the same verified npm path as any other
  install — so the installation's source policy governs what can run — and its
  declared bin runs as a child under Node's permission model with the network
  closed: no child processes, no native addons, reads confined to the package and
  the run directory, writes confined to the output directory, and the outbound
  network primitives removed from the module layer the child sees.

  Deliberately not `npx`, which would resolve and install a dependency tree from
  whatever registry npm is configured with and leave the source policy
  decorative. What the run produces is validated as a Zelavis frontend and
  registered like any other installed package, so it is immediately selectable as
  a Project recipe.

  This is a boundary against a create package doing something unexpected, not an
  OS sandbox; an operator running genuinely untrusted create packages still wants
  container isolation around the Platform.
- 55ee49f: Run `server` frontends as Project-owned runtimes.

  A server frontend — an application that brings its own HTTP server — is now
  executed by a Project runtime driver rather than refused. The driver spawns the
  manifest's declared argv with a Platform-allocated port, waits for that port to
  accept connections, and reports a routable loopback URL.

  Readiness is a port check rather than a protocol handshake: an arbitrary
  frontend knows nothing about Zelavis, so the only portable signal is that it
  bound the port it was told to use. A frontend that exits before binding fails
  with its own stderr attached, and one that never binds times out rather than
  hanging the lifecycle.

  The driver reuses the Project environment allow-list and log bounds instead of a
  second copy, so a frontend never inherits Platform secrets. A static frontend is
  refused a process, because it does not need one.
- 28bde9d: Collapse the service kind taxonomy to `app`, `frontend`, and `plugin`, and
  enforce it at manifest validation.

  `frontend` was missing from `ZelavisServiceKind` despite being the kind the
  Platform branches on most — it has its own load path, a `zelavis.frontend`
  manifest block, and Gateway routing. Meanwhile `core`, `web-app`, `website`,
  `dashboard-extension`, `provider`, and `template` were declared, documented,
  and never read by anything.

  `core` is removed rather than kept: it described who shipped a service rather
  than what it is, which `scope` (`system` versus `extension`) already carries
  and which the dashboard now enforces. Every service the Platform composes is a
  `plugin`. A provider is discovered by its capability (`provider:auth`), never
  by a kind.

  An unrecognised kind is now refused. It previously loaded fine and produced a
  service that silently never participated in anything, which is also how the
  union drifted out of date in the first place.
- 36a7877: Serve a component library service pages render with, and rebuild the
  marketplace page on it.

  A service page runs in its own document and inherits nothing from the
  dashboard. The design tokens at `runtime/service-page.css` closed half that gap;
  a page still wrote the markup for every card, badge, field, and empty state
  itself, which is why the marketplace page was a placeholder built from bare
  `div`s and a private copy of the layout rules.

  `runtime/service-elements.js` now serves an element library — `zv-page`,
  `zv-section`, `zv-card`, `zv-stack`, `zv-row`, `zv-title`, `zv-badge`,
  `zv-button`, `zv-field`, `zv-empty`, `zv-status` — and a frontend may supply its
  own through `serviceElementsScript`, exactly as it supplies the stylesheet.
  Components belong to a design system, and the Platform ships a baseline only so
  a page is never left composing nothing.

  Each element renders into a shadow root, so a page's CSS cannot reach in and a
  component's rules cannot leak out, while the tokens still reach the components
  because custom properties inherit through shadow boundaries — the seam that lets
  a frontend restyle every service page in the installation.

  The frame stays. Shadow DOM scopes styles, not scripts, and rendering an
  installed service's page inside the dashboard's document would give its code the
  dashboard's origin and session.
- 43540af: Discover services from a `services` folder on the server, and let a
  plugin declare whose contract it satisfies.

  The folder was only ever a convention — the shipped placeholder told operators
  to drop a frontend package into `services`, and nothing scanned it. The
  Node adapter now reads `<dataDirectory>/services/*/package.json` at
  boot, validates each manifest, and registers what it finds through the same
  importer and validation as any installed service. Scoped packages nest one
  level deeper, as in `node_modules`. Pass `services: false` to scan
  nothing.

  Discovery refuses rather than trusts: an `exports` entry resolving outside its
  own package directory, a missing entry file, an invalid manifest, and any
  package claiming a reserved core service name are all skipped with a reason.
  A package that fails to load is skipped too, so one broken download cannot stop
  a Platform from booting.

  Capabilities may now be owned by the package that defines them —
  `@zelavis/auth:credentials` alongside the existing `provider:auth` — and are
  validated at manifest time. Domain-namespaced capabilities say what interface a
  plugin implements but never whose contract it satisfies, so two commerce
  plugins both scanning `provider:payments` pick up each other's providers.
  Discovery stays a flat scan with no parent/child graph: naming an owner asks to
  be considered by it and grants nothing, and the owning plugin still validates
  every provider against its own registration contract.

  Also fixes runtime option merging silently dropping `manifestResolver`, which
  discarded the adapter-supplied resolver whenever adapter and host options were
  combined.
- d03bd81: Add conditional writes to file storage, and a probe that checks a store enforces them.

  `storage.put` takes an optional `condition`: `{ ifAbsent: true }` creates only
  where nothing is stored, and `{ ifMatch: etag }` replaces only the version a
  reader saw. Entries now carry that `etag`. A condition that does not hold
  rejects with `ZelavisStorageConditionError` and writes nothing. S3-compatible
  storage sends `If-None-Match` and `If-Match`; local storage creates by hard
  link, which is exact across processes, and compares and replaces under a
  per-object queue, which is exact within one process.

  `probeFileStorageGuarantees(storage)` asks a store directly whether it keeps
  the guarantees a lease or a fence rests on, in the four steps celld runs before
  a node serves: a create applies, a second create is rejected, an update with
  the current version applies, an update with a stale one is rejected, and every
  read returns the last write. Some stores accept the conditional headers and
  ignore them. The probe names that failure rather than letting it surface later
  as two owners of one thing.
- 565846d: Let a Tenant too large for one shard be divided into parts.

  A Tenant is the locality unit, and everything belonging to one living on one
  shard is what makes a cross-model query a local intersection rather than a
  network exchange. A Tenant that does not fit on a shard is the one case that
  bargain cannot be kept, and until now there was nothing to do about it:
  `AGENTS.md` promised that exceptional Tenants would eventually scale Shards, but
  no code did.

  `topology.subdivision.subdivide(tenant, parts)` declares a Tenant divided.
  `db.forPart(tenant, part)` reaches one part, and `db.forTenant` now **refuses** a
  divided Tenant rather than handing back one part — answering a question about a
  fraction as though it were about the whole is precisely the quiet wrong answer
  this design exists to avoid. A question about the whole Tenant is a `scatter`
  over `topology.subdivision.keysOf(tenant)`, which is explicit and reports what it
  cost.

  Below routing a part is simply a Tenant. Tenancy here is structural — part of
  every namespace and lens key — so a part with a compound key gets the same
  isolation, the same dense identifier space and the same local intersection
  *within itself* from machinery that already existed. Storage, lenses, movement,
  scatter and backup needed no changes; only routing and a registry are new.

  Dividing is a routing decision and carries no data, so it is refused for a
  Tenant that already holds records, for the same reason `topology.update` refuses
  an occupied range: the records would stay under the undivided key while reads
  went to parts that do not hold them. Re-keying an occupied Tenant into parts is
  a migration rather than a routing change, and is not part of this.

  Atomicity now stops at one partition rather than one Tenant. For every undivided
  Tenant — which is nearly all of them — the partition is the Tenant and nothing
  changes. `AGENTS.md` is updated to match.
- 48dbb58: Time series ranges stay indexed however long they are.

  A range spanning more than 400 buckets used to give up naming them and scan the
  whole series. Points are now indexed at five widths, each eight times the last,
  so a range is covered by whole coarse blocks in the middle and finer ones at its
  edges. Ten years of days costs under thirty clauses; the cap survives only as a
  backstop against a range of a million years.

  The cost is one posting per level on each point written, which sealing folds
  into blobs. Points are derived state, so an existing series takes the new index
  by being rebuilt.
- 1b8c0b7: Enforce writer generations inside physical SQLite writes.

  A writer claims a generation before it may mutate a shard, and every write
  transaction re-reads the durable fence. A superseded writer — one partitioned,
  paused, or holding a stale topology — is rejected by the shard it is trying to
  write to, rather than trusted to notice it lost ownership.

  The fence is persisted, so it survives reopening the database and holds across
  processes. Taking over advances it; re-claiming the same generation is allowed
  so a restart does not need a new one; claiming an older generation is refused.

  Fencing is advertised through `DatabaseCapabilities.writerFencing` and an
  optional `DatabaseDriver.claimWriterGeneration`. A driver that does not
  implement it stays unfenced, which remains the embedded single-process default.
  The sharded driver claims each shard at the generation its topology says owns
  it, before its first write.

### Patch Changes

- df8fcf2: Add a tabbed schema builder to the database dashboard.
- a59cfad: Describe every control-plane operation in the OpenAPI document.

  Routes across runtime, platform, auth, fabric, database, workloads, the Project
  and workload proxies, and the frontend front doors now declare an operation id,
  a summary, tags, and their responses. A client generated from the document
  names its methods after the operation rather than after a route id, and nothing
  the Platform serves is left marked `x-zelavis-undocumented` — that marker now
  belongs to installed services that ship a route without a `spec`.
- 448e097: Stop one installation of Zelavis silently replacing or shadowing another, and
  report which one is running.

  The command name is shared by installs that cannot see each other. A Debian
  package links `/usr/bin/zelavis`, the archive installer links
  `/usr/local/bin/zelavis`, and `npm install --global zelavis` writes into npm's
  prefix, which is commonly that same `/usr/local/bin`. Two failures followed.
  The archive installer's `ln -sfn` replaced an npm install without a word. And
  because `/usr/local/bin` precedes `/usr/bin` on Debian and Ubuntu, an npm
  install shadows a packaged one with nothing overwritten: both are present,
  both look healthy, and `zelavis` quietly means the npm copy.

  The archive installer now refuses to replace a `zelavis` it did not create,
  naming what the path resolves to and how to proceed — remove the other
  install, set `ZELAVIS_BIN_DIR` elsewhere, or set `ZELAVIS_FORCE_BIN=1` to
  replace it deliberately. Its own link from an earlier release is still
  replaced, so upgrades are unaffected.

  Shadowing cannot be refused, because nothing is overwritten: path order alone
  decides. Both the archive installer and the Debian package's `postinst` now
  warn when `zelavis` on the path resolves somewhere other than the copy just
  installed. The Debian package warns rather than failing, because refusing an
  install over path order would break `apt upgrade`.

  `zelavis --version` now also prints the installation it is running from —
  packaged, npm, or a source checkout — resolved through symlinks. The version
  alone cannot distinguish two installs that may hold the same version, so this
  is what turns "the upgrade did not take effect" into a question that answers
  itself. The bare version stays on the first line.
- 344368e: Add the first Zelavis CLI package with React Router and Next.js bootstrap commands.
- ac8daa0: Stop the CLI defaulting its Platform data directory to the current working
  directory.

  `zelavis serve` and `zelavis agent` resolved their data directory to
  `.zelavis` relative to wherever the command was typed, so running the same
  installation from two directories served two unrelated Platforms — different
  owners, different Tenants, different databases — with nothing on screen saying
  so. `cd` was effectively part of the address.

  The default is now the user's data directory: `$XDG_DATA_HOME/zelavis` when
  that variable names an absolute path, otherwise `~/.local/share/zelavis`. A
  relative `$XDG_DATA_HOME` is ignored, as the specification requires. The full
  chain is `--data-dir`, then `ZELAVIS_DATA_DIR`, then that default.

  Packaged installations are unaffected: their systemd units set
  `ZELAVIS_DATA_DIR=/var/lib/zelavis`, which is resolved ahead of the default, so
  `.deb` and archive installs keep the FHS location a system service belongs in.
  What changes is the npm path, where no installer has chosen a location.

  The embedded adapters are deliberately unchanged. `nodeAdapter`/`bunAdapter`
  still default to `.zelavis` relative to the application, because two
  applications embedding Zelavis on one machine must not silently share one
  global directory. A relative `.zelavis` also remains correct for Project-scoped
  state stored inside a Project's own directory.
- 7a32736: Refresh the core prerelease line after the release workflow cleanup.
- 349549b: Every database operation now has a route, and a test that keeps it that way.

  Five operations were reachable in process and nowhere else: `analyze`,
  `locate`, `embed`, `withRelated` and `collectionExists`. They have routes now --
  `POST /:collection/analyzer`, `/geometry` and `/embedding` to declare and
  rewrite under an analyzer, a spatial index or an embedding; `POST
  /:collection/related` to resolve what a page of documents references; and `GET
  /collections/:collection/exists`.

  The test is the point of this change. Wiring a capability is a separate step
  from building one, nothing failed when it was skipped, and so it kept being
  skipped -- three slices in a row shipped something the HTTP surface could not
  reach, including an operation added to the runtime API one change earlier
  without a route to call it.

  Coverage is derived rather than listed. A hand-maintained map of operation to
  route would rot in exactly the way the thing it is meant to catch rots, so the
  test wraps the tenant API in a recorder, invokes every route the service mounts,
  and asserts that every method a caller can reach in process was reached by one
  of them. A capability added without a route now fails the build instead of
  waiting to be noticed.
- 0e6fdc5: Stop bounded scans at the engine.

  `KvScanOptions` takes a `limit`, and every engine honours it — SQLite with
  `LIMIT`, the others by closing their iterator. The store passes it wherever it
  reads only part of a range. A stream pulls an iterable thousands of entries at
  a time, so a scan cut short by the stream still read up to 4,096 rows: a first
  page of 50 over 50k documents drops from 6.6 ms to 0.6 ms.
- 54c5aec: Serialize writes to a store, so concurrent writers no longer lose commits.

  A commit reads the event log's next position and writes it back advanced;
  `nextSeq`, sealing, compaction and both lens rebuilds read state and write it
  back the same way. On an engine whose reads and writes are asynchronous, two
  of those in flight at once read the same value, and the second write replaced
  the first. On RocksDB, 31 of 32 concurrent commits returned successfully
  and left no event behind. SQLite and libSQL were unaffected only because
  their drivers never interleaved.

  Each store now admits one writer at a time. Reads take no permit and still see
  committed state, and nothing holding the permit waits on another write, so
  the lock cannot deadlock against itself. `db-concurrent-commits.test.mjs`
  holds every engine to it.
- 3db7ee9: Take ecommerce out of the Platform.

  Core knew about a product it does not ship. Its capability union listed
  `@zelavis/ecommerce:payments`, its doc comments used the plugin as an example,
  its test suite carried three ecommerce test files plus a 250-line block
  creating customers, products and orders, and its `test` script built three
  ecommerce packages before it could run — so the Platform could not test itself
  without building a shopping cart, and a change to a cart could fail the
  Platform's suite.

  Core's capability hints now list only the Platform's own services; a capability
  owned by a plugin is that plugin's to name. Examples in doc comments use a
  neutral `@acme/shop`.

  The ecommerce tests moved to the plugin, which gained a test runner, and the
  persistence coverage moved with them rather than being dropped. What core
  needs from a plugin — that it mounts, receives its setup context, and is handed
  platform resources — is covered against a fixture that belongs to nobody.

  The manifest consistency check now discovers workspace services instead of
  listing them. A hand-maintained list is what let two payment gateways ship with
  no `zelavis` block and a removed `kind`; discovery immediately found that a
  `frontend` is exempt from the `main` rule, which a list would have missed.

  Verified by deleting every ecommerce `dist` and running the Platform's suite.
- 3808410: Take the dependency backlog: TypeScript 7, ESLint 10, `@types/node` 26,
  better-sqlite3 13, swiper 14, Changesets 3, and the GitHub Actions from v4 to
  v7.

  TypeScript 7 removed `baseUrl` and refuses non-relative `paths`, which four
  example projects used to reach workspace sources. Their mappings are relative
  now. It also stopped resolving ambient node types implicitly for those
  projects, so each declares what it actually has: `types: ["node"]` where the
  example uses node builtins, and `types: []` for the fetch-native example, which
  depends on none and previously borrowed them by accident.

  The `typeRoots` overrides are gone with it. They existed to work around pnpm's
  non-hoisted layout, and each example now declares its own `@types/node`, so
  default resolution finds it by walking up from the tsconfig.
- 12e430f: Payment gateways declare `@zelavis/ecommerce:payments`.

  They declared `provider:payments`, a bare domain namespace that says what a
  gateway implements and never whose contract it satisfies — so a second commerce
  plugin scanning for it would collect these gateways too, and neither plugin
  could tell. Naming the owner also places them: a gateway now appears under
  `@zelavis/ecommerce` in `GET /runtime/extensions` and on that plugin's own
  settings page, rather than in a general catalogue where a payment gateway sits
  beside a dashboard theme.

  Both gateways also declared `kind: "provider"`, a kind removed when the
  taxonomy collapsed to `app | frontend | plugin`, and neither package.json
  carried a `zelavis` block at all — so installing either would have been refused
  at manifest validation. They only ever worked composed in code.

  Installing a gateway without `@zelavis/ecommerce` is now refused rather than
  appearing to work: the commerce plugin is what discovers it, so on its own it
  would look enabled and process nothing.

  Also corrects the capability hints in `zelavis/core`, which still listed
  `@zelavis/auth:credentials` after core auth was renamed to `zelavis/auth`.
- 51386bd: The ecommerce plugin declares its menu through the SDK, and the plugin loader
  stops dropping what a plugin declares.

  The authoring guide's Rule 4 tells plugin authors to use `zelavis/sdk` for
  menus, routes, commands and events. The flagship example plugin used a `menu`
  field on its exported object instead — which works, because the loader merges
  both, but a first-party plugin contradicting a documented rule is how the rule
  stops sticking. It now calls `zelavis.plugins.ui.menus.create`.

  That only works inside a plugin execution context, so the plugin has to be
  loaded rather than imported and passed around as a live object. Which turned up
  the real problem: `loadPluginPackage` built its service object field by field
  and omitted `setup`, `runtimeServices`, `app`, `project`, `scope` and
  `authenticators`. The ecommerce plugin registers its whole `commerce` API
  during setup, so installing it as a package produced a service with a menu and
  no endpoints, while composing the same object in code worked — the supported
  path was the broken one.

  Breaking: `ecommercePlugin` can no longer be imported and used directly. Load
  it through `loadPluginPackage` with the exported `ECOMMERCE_MANIFEST`, which is
  what an installation does.

  Also clears what an audit of the first-party plugins turned up:

  - Both payment gateways still carried a legacy `main` field, which the manifest
    contract refuses — so even with the `zelavis` block added they could not have
    been installed.
  - `@zelavis/ecommerce` declared its capabilities only on the service object,
    not in its manifest, unlike every other plugin.
  - `@zelavis/app-auth-oidc` exported an `oidcService` alias nothing imported.
  - The ecommerce README documented `kind: "provider"`, removed with the taxonomy.

  A test now validates every first-party manifest against the real contract, so
  they cannot drift back.
- 78b5839: Give the ecommerce plugin a working dashboard, with a payments settings page.

  Its menu never reached the dashboard. The plugin adds its routes during setup,
  so it carries no `basePath`, service, or routes of its own — and the mount
  check looked for exactly those, dropping a menu with five pages while the
  plugin looked installed. A service contributing only a menu or page assets is
  mounted now, because a menu is a contribution too.

  The pages would not have rendered anyway. They pointed at `bundle: "dashboard"`,
  which resolves through the bundle store, and nothing ever uploaded them into
  one — every page answered "Service asset not found". They ship as page assets
  now, generated from the same editable HTML on disk, which needs no upload step.

  A new Payments page lists the gateways this installation can take payments
  through and the plugins that extend `@zelavis/ecommerce`, so a payment gateway
  is chosen where it means something rather than in a general catalogue. Stripe
  and PayPal carry marketplace titles for it, since a list of package names says
  less than the gateway an operator is choosing between.
- 6a8c8c2: Automatically detect and resolve package.json manifests across all services and plugins, eliminate manifest.ts files, and extract @zelavis/app as an official kind: "app" service.
- 6f057e5: Stop returning internal exception messages to clients.

  An unexpected failure now answers with a generic message and a correlation id
  rather than the exception's own text, which routinely names filesystem paths,
  module specifiers, SQL fragments, and internal service names. The full cause
  still reaches the error lifecycle event, carrying the same correlation id, so an
  operator can join a support report to the real error.

  Useful errors are unchanged. A 4xx status means a mapping rule recognized the
  failure as a problem with the caller's request, so validation and conflict
  messages are returned verbatim; typed domain errors keep their message at any
  status. Only unrecognized 5xx failures are genericized.

  The Project child runtime answered every failure as a `400` carrying the raw
  exception message, bypassing the policy entirely; it now uses the shared
  mapping.
- 36f7a76: Restore a green typecheck on main.

  Align every `lexical` and `@lexical/*` package on `^0.49.0`. `@lexical/link`
  and `@lexical/rich-text` were left on `^0.46.0` by separate dependency bumps, so
  `HeadingNode` and `QuoteNode` came from a different copy of the library than the
  `ElementNode` they must be assignable to.

  Export only the runtime-neutral backend contracts from the root entrypoint. The
  concrete Native and Docker deployment backends import `node:` built-ins, and
  re-exporting them from the root meant a fetch-native host could not typecheck
  `zelavis` at all. They remain available through the `zelavis/backends` subpath,
  which is where the Node adapter already imports them from.
- 8f99bdf: Harden the Project Gateway trust boundary.

  Gateway proxy targets are pinned to the selected Project runtime origin. The
  wildcard path was resolved with `new URL(reference, base)`, so a value such as
  `https:/example.com/pwn` resolved to a different origin and the Platform issued
  the request there. The path is now treated as opaque segments, with traversal,
  control characters, and malformed encoding rejected.

  Platform credentials are no longer relayed into Project runtimes. `cookie` and
  `authorization` authenticate the caller to the Platform, and a Project runtime
  is ordinary Project code rather than a trusted peer. Client-supplied
  `x-zelavis-*` authority headers and hop-by-hop headers are stripped, and
  `set-cookie` is dropped from proxied responses so a Project cannot overwrite the
  Platform session cookie.

  Proxy verbs are authorized separately: reads require `project.view`, mutations
  require `project.runtime.manage`. `project.view` was previously blanket
  mutation authority against the child runtime.

  Scope matching fails closed. A stored grant that omitted its `projectId` or
  `serviceName` matched every Project or service of that type, and an unresolved
  route parameter weakened the requirement instead of denying it.

  Project runtimes no longer derive authority from unsigned headers. Four
  ordinary request headers produced a `permissions: ["*"]` system principal, and
  the runtime listens on loopback, so any local process could assert them.
  Authority is now a short-lived envelope signed with a per-runtime secret,
  verified for audience, expiry, and single use, and carrying the caller's own
  Project permissions rather than a wildcard.

  Project children no longer inherit the Platform environment. Spawning with all
  of `process.env` exposed the bootstrap token, provider credentials, signing
  keys, and database URLs to Project code; only variables a Node process needs to
  run are forwarded now.

  Project lifecycle transitions are serialized. Creation used a read-then-write
  existence check, so two concurrent creates could both provision the same
  identifier; it now claims the identifier atomically with `setIfAbsent`. Start,
  stop, restart, and delete run through a per-Project queue, so a stale write can
  no longer land after a newer one — previously a concurrent stop could write a
  Project record back after deletion had removed it. Stop also refuses a Project
  that is already being deleted.

  Resource budgets are explicit where input was previously unbounded. Request
  bodies are read with a byte ceiling and refused with `413` — `Content-Length`
  is checked first as a cheap rejection, but the stream is also measured so a
  lying or absent header cannot bypass the budget. Gateway request and response
  bodies are capped and the downstream request carries a timeout and the caller's
  abort signal. Child stdout no longer retains an unbounded partial line, and an
  over-long log message is truncated explicitly rather than retained whole.
  Fabric placement planning caps batch size, replica counts, identifier lengths,
  and constraint entries.

  Error-to-response mapping is centralized. Runtime composition repeated a
  parallel fallback that had already diverged, reporting an oversized body as
  `500` from one path and `413` from the other.

  The native Node HTTP host has an error boundary. Request conversion, runtime
  dispatch, and response streaming could all throw outside the dispatcher's own
  mapping, leaving the client with no response and the process with an unhandled
  rejection. Failures now answer `400` or `500`, or destroy the socket when
  headers are already sent, and the server declares explicit header, request,
  keep-alive, and header-count budgets. Requests also carry an abort signal so
  handlers can stop when the client goes away.

  Local state files are owner-only. The System Store database and its WAL
  sidecars are created `0600` inside a `0700` directory, and Project directories
  and `project.json` follow the same rule, so a permissive umask or shared
  service account no longer exposes Platform, Auth, and Project state to other
  local users. `ZelavisSystemStore` gains an optional, idempotent `close()` that
  Platform shutdown calls, so a repeatedly constructed embedded runtime no longer
  retains database handles until process exit.

  Fabric projections are accurate. Only a running Project maps to an `active`
  placement — `stopping` and `stopped` Projects were reported as active, and any
  future status would have been too, because the mapping defaulted to active
  rather than using an allow-list. A draining node now degrades the fleet summary
  instead of reporting `ready`. In fixed replica mode `replicas` is the default
  ceiling, so `{ mode: "fixed", replicas: 3 }` no longer silently resolves to a
  single replica when `maxReplicas` is omitted; an explicit `maxReplicas` still
  caps it.

  Service source policy is explicit and opt-in. Remote loading defaulted to on,
  plaintext `http:` shared a flag with `https:`, and `data:` URLs and arbitrary
  filesystem paths were not gated at all. Each scheme is now enabled separately
  through `services.sources`, with everything off by default; code the Platform
  itself installed into its managed service directory is exempt, since it arrived
  through the permission-gated install path. Installing a service remains a
  code-execution-level action — the goal is to make that authority hard to
  misuse, not to imply plugins are sandboxed.

  Service package extraction is bounded: entry count, per-entry expansion, total
  expanded bytes, and compression ratio, with duplicate normalized paths and
  ZIP64 archives rejected rather than misread. Extraction uses a
  collision-resistant temporary directory instead of a timestamp.

  Plugin manifest resolution is supplied per runtime instead of installed
  process-globally, so two embedded runtimes in one process no longer affect each
  other's service loading. The `setServiceManifestResolver` /
  `getServiceManifestResolver` globals are removed.

  Confirmed dead code is removed and `noUnusedLocals` is enabled so it cannot
  accumulate again. `noUnusedParameters` stays off deliberately:
  `ZelavisServerFetchHandler<TService>` carries a public generic that callers
  supply even though the declaration body does not reference it.
- d64fec1: Harden App event concurrency, raw SQL collection protection, bundle namespace isolation, local file containment, and Project Gateway authorization for Auth administration.
- 727d95d: Stop a completed host operation from crashing its host process when the kernel
  recycles the leader's pid.

  The Node host-operation executor kills the operation's process group both at the
  deadline and when its leader exits, so that descendants cannot outlive the
  operation or hold its output pipes open. By the time the `exit` handler runs the
  leader has been reaped and its pid is free, and `signalGroup` swallowed only
  `ESRCH` — the group being gone. A pid the kernel has already recycled into a
  group the executor may not signal answers `EPERM` instead, which is the same
  benign race, and that error was rethrown from inside an EventEmitter callback.
  Any operation that finished normally could therefore take the host process down,
  and the odds rise with the pid churn of a loaded host.

  `EPERM` is now treated exactly as `ESRCH` is. This was surfaced by an
  adversarial test failing four of six full-suite runs while passing standalone;
  a new test pins the behavior by refusing every process-group signal.
- 36b8646: Stop serving the Platform control plane on a Project's domain.

  A hostname bound to a Project is that Project's, not the Platform's. Requests to
  `/zelavis` on a verified bound domain now answer `404` instead of returning a
  Platform login page on every customer domain. The control-plane API was already
  authenticated there, so this closes an exposure rather than a breach.

  Enforced ahead of dispatch: the dashboard route matches before the public
  forwarder runs, and route `host` fields are an allow-list resolved at
  composition time while bindings are added and verified while the Platform runs.
- 60afafa: Fix Node HTTP requests carrying a body being cancelled mid-handler. The
  per-request abort signal was driven from `IncomingMessage`'s `close` event,
  which fires as soon as the request stream is drained — that is, the moment the
  dispatcher parses the body — so every `POST`/`PUT`/`PATCH` handler awaiting
  outbound work was aborted immediately. Most visibly, creating a table in a
  Project failed with `Project "<id>" did not respond within 30000ms.` even though
  the Project runtime answered normally. The signal now follows the response,
  which closes only when the response finishes or the client really disconnects.

  The Project Gateway also no longer reports a caller-side abort as a Project
  timeout; it answers `499` with a distinct message instead.
- d3c94f4: Project authority now carries into the Project's own runtime services. A
  Project runs its own workloads, storage, and database services, and each
  enforces its own permissions — but nothing mapped Platform Project permissions
  onto them, so an owner holding full authority arrived inside their own Project
  with none of them and those screens returned 403.

  Viewing a Project implies seeing what runs in it; managing its runtime implies
  changing what runs in it. Destructive operations stay behind runtime
  management rather than riding along with view, and the forwarded envelope is
  still a named list rather than a wildcard.
- e03f7ce: Verify what a consumer actually receives from `npm install zelavis`.

  Every existing test imports `../dist/...` directly, so the suite passes whether
  or not those files were ever published. The package has 35 export subpaths,
  each promising a JavaScript entry and a type declaration, and nothing checked
  that they still lead anywhere in the tarball.

  This packs the real artifact and works only with what comes out of it: every
  `exports` target and its `.d.ts` is present, everything `files` promises
  shipped, the package loads in a bare consumer with only its declared
  dependencies, the runtime-neutral subpaths load without the optional database
  engines, and the published `bin` runs.

  The DB engine subpaths are deliberately excluded from the load checks: their
  engines are peer dependencies, so failing to import them without an install is
  correct behaviour rather than a defect.
- d1ce99d: Bring the plugin API guide into the docs, and correct guidance the recent
  changes made wrong.

  The guide covering `package.json` classification, the three service kinds, the
  SDK surface, menus, routes, commands, events and nested services now ships as
  `guides/plugin-api.md` rather than living outside the repository. Two things it
  carried are corrected against the source it defers to: the auth capability is
  `zelavis/auth:oauth` since core auth was renamed, and `zelavis.services.add()`
  is documented as a module-evaluation API, with `setup(context)` and
  `context.addService` as what a service built from the registry, a database, or
  platform resources uses instead.

  Corrected elsewhere: `AGENTS.md` described `coreServices.dashboard.devServerUrl`
  and discovery by `provider:auth`; the access-control page said password methods
  are plugins under `plugins/`; two pages showed the removed `kind: "provider"`;
  the service-authoring guide cited a deleted package; the CLI page used the
  pre-rename `@zelavis/auth:credentials`; and the composition guide documented
  `frontend: false`.

  The core-platform skill gains what this work settled: capabilities name the
  service that owns them, core names no capability owned by a product it does not
  ship, features are not switched off in code, and the loader must carry
  everything a plugin declares.
- 3bf1481: Make remote environment persistence failure-safe and reconcile process state
  after session reattachment. A session whose tenant projection cannot be written
  is closed, a process whose projection cannot be written is terminated, and
  providers may expose their attached processes so missing, stale, and orphaned
  tenant process records are repaired on resume. Add idempotent, tenant-scoped
  per-run usage records for provider token, context, cache, model, and billing-unit
  reports.
- d83f942: Remove `coreServices` from the public `Zelavis` class options and keep built-in services managed by the runtime defaults.

  Add `zelavis services` CLI commands for listing, registering, installing, and disabling runtime services through the official runtime API.

  Update generated bootstrap examples to export the Zelavis runtime singleton directly when no per-request platform context is required.
- 8e31941: Retire the `zelavis.service.json` sidecar. Services and plugins are configured
  through the `package.json` `zelavis` namespace and standard ESM `exports`, the
  same as any other npm package.

  Uploaded service packages now read their entry from `package.json` `exports`
  through the shared manifest validator. A package configured only by the retired
  sidecar is refused rather than silently installed.
- 6bf7f95: Close the last open RocksDB defect: a scan over a corrupted block no longer
  ends silently.

  `@harperfast/rocksdb-js` saw RocksDB's iterator fail and returned "done"
  instead of surfacing the error, so a scan across a corrupt block handed the
  caller a truncated result set with nothing to indicate it was short. Silent
  truncation is worse than a crash — a short answer that looks complete is
  acted on.

  Fixed upstream in 2.9.1, which throws when a range iterator fails. The test
  that recorded this was marked `todo`; it now passes, and is kept as a
  regression guard rather than deleted, because only the iterator path ever
  swallowed the error — the point read and the corrupt manifest pointer always
  failed correctly and are checked separately.

  This also clears the condition the engine evaluation set for itself: the
  `rocksdb-js` engine's remaining known correctness gap is closed.
- 48dbb58: Prove what `synchronous = NORMAL` promises, rather than assuming it.

  In WAL mode that setting does not fsync on every commit, which trades two
  guarantees against each other. A killed process must lose nothing it had already
  committed; a power cut may lose recent transactions but must never leave the
  database torn. Both are now tested by killing real processes: a `SIGKILL`ed
  writer loses no committed transaction on any of the four engines, and a
  write-ahead log truncated mid-frame recovers a prefix of what was written rather
  than a set with holes in it.

  Also covers the maintenance passes: a seal killed halfway leaves every query
  answering as it did, because the read handles a store that is part sealed and
  part live.
- 8a8156c: Run the native WordPress stack when the Platform is root.

  A Platform installed as a system service runs as root, and the code invited that
  — `provisionNativeWordPressPackages` has an explicit root branch for apt. It
  installed the packages and then could not start the Project.

  Four things had to hold at once, each only visible once the one before it was
  fixed:

  - MariaDB refuses to run as root at all unless told which user to become, and
    installing `mariadb-server-core` leaves no `mysql` account to name.
  - An account that owns the Project files still cannot reach them unless every
    directory above is traversable, and the Platform's data directory is created
    0700 by root. The execute bit is added, never the read bit, stopping at the
    first directory the Platform does not own — so a directory can be walked
    through by something that knows the path and still cannot be listed.
  - PHP-FPM's master creates the pool's socket while it is still root, so without
    `listen.owner` it lands root-owned and nginx — which dropped to the same
    account the pool did — answers 502.
  - nginx needs a `user` directive to drop its workers, but only when started as
    root; an unprivileged nginx warns about it.

  The daemons share one account rather than the conventional `mysql`/`www-data`
  split: they serve a single Project and its files, so one identity keeps
  ownership coherent, and it is the shape per-Project Unix identities will need.

  CI checks both identities now. Testing only the unprivileged one is how this
  stayed broken.
- 344ace8: Resolve the PHP-FPM group by name instead of assuming it matches the user.

  The root fix set `group` and `listen.group` to the account's username. On Debian
  that is invisible — `www-data` belongs to a group called `www-data` — and on
  macOS an ordinary user belongs to `staff`, so PHP-FPM refused to start with
  "cannot get gid for group" and every WordPress Project on a Mac failed.

  The group is now read with `id -gn`: the resolved account's group when the
  Platform is root, the running user's otherwise.

  Found by running the Homebrew provisioning path for the first time, which also
  confirmed that path works: from a Mac with none of the packages installed,
  WordPress comes up in under a minute.
- 40314af: Give nginx every temp path it may create, and prove WordPress provisioning.

  The generated nginx config redirected `client_body_temp_path`,
  `proxy_temp_path` and `fastcgi_temp_path` into the Project's own directory but
  left `uwsgi_temp_path` and `scgi_temp_path` unset. nginx creates a directory for
  every module it was built with, whether the config mentions it or not, so on
  Debian it fell back to `/var/lib/nginx/uwsgi` and failed its own config test
  with a permission error. Homebrew's nginx defaults to a prefix the user owns,
  which is why every macOS run passed.

  Found by finally running the provisioning path. Every earlier WordPress test had
  been on a host that already had nginx, PHP and MariaDB, so the half of the
  promise that says an operator installs nothing had never executed. It does now,
  in CI and reproducibly on a laptop: from a bare Debian host the driver installs
  the packages through apt and brings WordPress up in about twenty seconds,
  verified by the site answering WordPress's own redirect to
  `wp-admin/install.php` — which it only does once `wp-config.php` exists and the
  database is reachable.

  The check refuses to run where the packages are already installed, because a
  pass there would look like evidence and be none.
- 5359178: Expose built-in core service APIs through `Zelavis` instances and stop re-exporting the full `@zelavis/db` runtime API from the main package.
- Updated dependencies [313b7a2]
- Updated dependencies [6a8c8c2]
- Updated dependencies [3bf1481]
- Updated dependencies [28bde9d]
  - @zelavis/auth@1.1.0-alpha.3
  - @zelavis/app@1.0.1-alpha.3
  - @zelavis/marketplace@1.1.0-alpha.3

## 1.0.1-alpha.2

### Patch Changes

- Add a tabbed schema builder to the database dashboard.
  - @zelavis/server@1.0.1-alpha.2
  - @zelavis/db@1.0.1-alpha.2
  - @zelavis/auth@1.0.1-alpha.2

## 1.0.1-alpha.1

### Patch Changes

- Refresh the core prerelease line after the release workflow cleanup.
- Updated dependencies
  - @zelavis/server@1.0.1-alpha.1
  - @zelavis/db@1.0.1-alpha.1
  - @zelavis/auth@1.0.1-alpha.1

## 1.0.1-alpha.0

### Patch Changes

- patch release script
  - @zelavis/server@1.0.1-alpha.0
  - @zelavis/db@1.0.1-alpha.0
  - @zelavis/auth@1.0.1-alpha.0

## 1.0.0

### Major Changes

- Rename the runtime config API

### Patch Changes

- Improve database route stability
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @zelavis/auth@1.0.0
  - @zelavis/server@1.0.0
  - @zelavis/db@1.0.0
