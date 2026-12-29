# Supported storage engines

The only supported persistent engines are Node SQLite (default) and RocksDB
(for scale-out). Require both in workspace tests. Reject unsupported engine
names when opening databases, creating images and recovering backups. By
owner decision the removal of LMDB in `2.0.0-alpha.48` has no migration or
compatibility path ([exact scope](../../AGENTS.md#upgrade-policy)). The usual
release upgrade policy still applies to other changes.

The 2026-10-30 decision retired both libSQL targets, their public package
exports, peer/dev dependencies and configuration. Do not add a compatibility
alias, quietly substitute SQLite, or replace them with Turso Database.

The reason is maintenance cost and architectural fit, rather than an assumption
that an acquisition makes software unusable. Supabase announced its acquisition
of Turso on [October 2, 2026](https://supabase.com/blog/supabase-is-acquiring-turso)
and said existing customers continue. The [libSQL project](https://github.com/tursodatabase/libsql#readme)
still describes itself as maintained, but directs new feature development to
Turso's separate Rust implementation. [Turso's own FAQ](https://github.com/tursodatabase/turso#how-is-turso-database-different-from-tursos-libsql)
says that implementation replaces libSQL as its intended direction.

Zelavis uses ordered KV storage and owns replication, routing and fencing above
the engine boundary. Maintaining another SQLite binding, its native packaging
and remote SQL protocol offers insufficient distinct value for that work. Keep
the engine boundary open; future adapters need a concrete benefit and must pass
conditional commit, snapshot, conformance and crash-recovery qualification.
Never treat a storage engine's replication or concurrency features as a second
placement/writer authority.

The original App shards and their replicas use SQLite. Fabric reserves the
first off-writer new primary on a RocksDB-capable Agent, pins its engine, and
records the Project's switch for future new primaries. A replica inherits
its primary's engine. The System Store upgrader populates SQLite on pre-`2.0.0-alpha.48`
ledger entries without an engine, and release and reuse preserve a shard identity's engine. Only a
verified RocksDB grant triggers the Agent's post-install acquisition of the
pinned prebuild from npm. SQLite-only deployments use the base package.

Published historical changelog entries and explicitly historical benchmark data
remain history, not a list of supported engines. Current docs, CLI/SDK types,
runtime selection and marketing must name only the supported engines. No
existing database is automatically converted or deleted by this removal.
