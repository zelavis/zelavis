---
"zelavis": patch
---

Support RocksDB power durability by synchronizing its write-ahead log before acknowledging commits. Ready transactions share a bounded WAL sync. Bindings without WAL synchronization refuse that durability.
