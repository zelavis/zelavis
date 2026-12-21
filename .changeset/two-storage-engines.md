---
"zelavis": major
"@zelavis/ui": major
---

Limit persistent database engines and image destinations to SQLite and RocksDB. SQLite remains the default. Unsupported engine names fail explicitly. Databases and backups from the removed adapter cannot be opened in this release. No migration tool is provided for that adapter.
