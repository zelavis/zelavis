---
"zelavis": patch
---

Allow reissued `committed` RocksDB shard grants to recover when a Project restarts after commit before the initial commit grant reached the Agent, align the Agent's pinned `@harperfast/rocksdb-js` prebuilds with `2.15.0` and its `preparing` grant timeout with the 60-second download budget, and remove legacy `rocksdb` capability shims in favor of `storageEngines` and System Store state upgrades.
