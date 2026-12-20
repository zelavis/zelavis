---
"zelavis": patch
---

Fix RocksDB writes, lookups and ordered scans for long indexed values. Restores and drills automatically add missing engine labels to verified copies of older backups. Drills open RocksDB and LMDB backups with their matching drivers.
