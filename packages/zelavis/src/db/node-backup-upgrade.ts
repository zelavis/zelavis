import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { FORMAT_FILE } from "./engines/rocksdb-js.js";
import { InvalidBackup } from "./errors.js";
import type { EngineName } from "./storage-engine.js";
import { GLOBAL_SHARD, TOPOLOGY_SHARD } from "./topology.js";

export const BACKUP_ENGINE = ".zelavis-backup-engine";

const refuse = (reason: string) => new InvalidBackup({ reason });
const failed = (cause: unknown) => refuse(`backup.upgrade: ${cause instanceof Error ? cause.message : String(cause)}`);

/**
 * Upgrade a verified, unpacked database component in place. Published runs without
 * an engine label must identify the same engine on both reserved shards. Never
 * probe by opening a database, since that can create a missing shard.
 */
export const upgradeBackupComponent = (directory: string, files: ReadonlyArray<string>) => Effect.gen(function* () {
  const paths = new Set(files);
  const identify = (shard: string): EngineName | undefined => {
    const sqlite = paths.has(`${shard}.sqlite`);
    const rocksdb = paths.has(join(shard, FORMAT_FILE)) && paths.has(join(shard, "CURRENT"));
    if (sqlite === rocksdb) return undefined;
    return sqlite ? "sqlite" : "rocksdb";
  };
  const engine = identify(TOPOLOGY_SHARD);
  if (engine === undefined || identify(GLOBAL_SHARD) !== engine) {
    return yield* refuse("The restored database has missing or ambiguous storage engine files.");
  }
  const label = join(directory, BACKUP_ENGINE);
  if (!paths.has(BACKUP_ENGINE)) {
    yield* Effect.tryPromise({ try: () => writeFile(label, engine, { flag: "wx", mode: 0o600 }), catch: failed });
    return;
  }
  const recorded = yield* Effect.tryPromise({ try: () => readFile(label, "utf8"), catch: failed });
  if (recorded !== engine) return yield* refuse("The recorded storage engine does not match the restored database.");
});
