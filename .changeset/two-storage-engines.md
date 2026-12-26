---
"zelavis": major
"@zelavis/ui": major
---

Remove the LMDB engine and limit persistent database engines and image destinations to SQLite and RocksDB. SQLite remains the default. Unsupported engine names fail explicitly. Databases, images and backups written with LMDB cannot be opened in this release, and no migration tool is provided. If you chose LMDB, stay on your current release or export the data there first. Databases on SQLite, the default, are not affected.
