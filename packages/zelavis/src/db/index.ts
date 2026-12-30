/**
 * `zelavis/db` — a multi-model object store.
 *
 * One payload is written once and projected through several index lenses that
 * hold pointers back to a shared, partition-local identifier space. Because
 * every lens addresses the same space, a predicate spanning documents, columns
 * and edges resolves as one sorted-set intersection rather than an exchange
 * between separate engines.
 *
 * Locality is declared, not inferred: see `PartitionKey`.
 */
export * from "./json.js";
export * from "./naming.js";
export * from "./system-store.js";
export * from "./model.js";
export * as Schema from "./schema/index.js";
export * from "./errors.js";
export * from "./query.js";
export * from "./events.js";
export * as Postings from "./postings.js";
export * from "./store.js";
export * from "./keys.js";
export * from "./kv.js";
export * from "./kv-store.js";
export * from "./documents.js";
export { makeQueryCache, type QueryCache, type QueryCacheOptions, type QueryCacheStats } from "./query-cache.js";
export * from "./key-value.js";
export * from "./key-value-effect.js";
export * from "./topology.js";
export * from "./domain-events.js";
export * from "./projections.js";
export * from "./schemas.js";
export * from "./schema-activation.js";
export * from "./schema-transfer.js";
export * from "./aggregates.js";
export * from "./imports.js";
export { deriveDeclarations, type DerivedDeclarations, type SkippedDeclaration } from "./schema/semantics.js";
export * from "./time-series.js";
export * from "./tenancy.js";
export * from "./backup.js";
export * from "./divided-backup.js";
export * from "./branch-merge.js";
export * from "./workflow-engine.js";
export * from "./export-stream.js";
export * from "./outbox.js";
export * from "./topology-store.js";
export * from "./system-views.js";
export * from "./scatter.js";
export * from "./cross-tenant-index.js";
export * from "./movement.js";
export * from "./followers.js";
export * from "./writer-lease.js";
export * from "./writer-lease-http.js";
export * from "./session-token.js";
export { replicaRetryDelayMillis } from "./shard-replicas.js";
export * from "./leader.js";
export * from "./entities.js";
export * from "./replication.js";
export * from "./migrations.js";
export * from "./runtime-api.js";
export * from "./database.js";
export * from "./database-service.js";
export * from "./stemmer.js";
export * from "./search-parser.js";
export * from "./vectors.js";
export * from "./collection-capabilities.js";
