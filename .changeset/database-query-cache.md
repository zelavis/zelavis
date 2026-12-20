---
"zelavis": minor
---

Cache repeated Tenant document queries in memory on SQLite, RocksDB and LMDB. Clusters share encrypted results through Fabric Agents by default. Each cache lookup checks the committed partition revision inside its own snapshot. Hosts can choose local caching alone, Redis or Valkey, or disable caching. Native peers reuse authenticated TLS streams. All shared providers automatically bypass lookups and fills when measured costs outweigh reuse. They probe less often while sharing stays slow and resume on a faster hit. Set `cache.adaptive` to `false` to opt out.
