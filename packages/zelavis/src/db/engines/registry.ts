import { join } from "node:path";
import { Effect, type Scope } from "effect";
import type { StoreError } from "../errors.js";
import type { KvDurability, KvEngine } from "../kv.js";
import type { OpenShardOptions } from "../kv-store.js";
import { DEFAULT_STORAGE_ENGINE, STORAGE_ENGINES, type EngineName } from "../storage-engine.js";
import type { ShardStoreApi } from "../store.js";
import type { ShardId } from "../topology.js";
import { makeNodeSqliteEngine, makeNodeSqliteStore } from "./node-sqlite.js";
import { FORMAT_FILE, makeRocksdbJsEngine, makeRocksdbJsStore, rocksdbSupportsPower } from "./rocksdb-js.js";

/**
 * Capability and lifecycle descriptor for a local persistent `KvEngine`.
 *
 * `LOCAL_STORAGE_ENGINES` is keyed exhaustively by `EngineName`, so adding a new
 * entry to `STORAGE_ENGINES` requires registering its opener, durability probe,
 * on-disk path layout, and unlabeled-backup detector in one place.
 */
export interface LocalStorageEngineDescriptor {
  readonly name: EngineName;
  /** Whether remote Agents must accept a `preparing` grant before `committed` (e.g. on-demand engine install). */
  readonly requiresPrepareBeforeCommit: boolean;
  /** Open a raw `KvEngine` for one shard inside `directory`. */
  readonly openKv: (
    shard: ShardId,
    directory: string,
    durability?: KvDurability,
  ) => Effect.Effect<KvEngine, StoreError, Scope.Scope>;
  /** Open a full `ShardStoreApi` for one shard inside `directory`. */
  readonly openShard: (
    shard: ShardId,
    directory: string,
    options?: OpenShardOptions & { readonly durability?: KvDurability },
  ) => Effect.Effect<ShardStoreApi, StoreError, Scope.Scope>;
  /** Probe whether the current runtime binding supports `"power"` durability. */
  readonly supportsPowerDurability: Effect.Effect<boolean, StoreError>;
  /** Human-readable error message when `"power"` durability is unavailable. */
  readonly powerDurabilityUnavailableReason?: string;
  /** Primary on-disk file or directory path for one shard inside `directory`. */
  readonly shardPath: (directory: string, shard: ShardId) => string;
  /** Detect whether an unlabeled historical backup file set belongs to this engine. */
  readonly matchesUnlabeledBackup: (paths: ReadonlySet<string>, shard: string) => boolean;
}

export const LOCAL_STORAGE_ENGINES: Readonly<Record<EngineName, LocalStorageEngineDescriptor>> = {
  sqlite: {
    name: "sqlite",
    requiresPrepareBeforeCommit: false,
    openKv: (shard, directory, durability) => makeNodeSqliteEngine(shard, directory, durability),
    openShard: (shard, directory, options) => makeNodeSqliteStore(shard, directory, options),
    supportsPowerDurability: Effect.succeed(true),
    shardPath: (directory, shard) => join(directory, `${shard}.sqlite`),
    matchesUnlabeledBackup: (paths, shard) => paths.has(`${shard}.sqlite`),
  },
  rocksdb: {
    name: "rocksdb",
    requiresPrepareBeforeCommit: true,
    openKv: (shard, directory, durability) => makeRocksdbJsEngine(shard, directory, durability),
    openShard: (shard, directory, options) => makeRocksdbJsStore(shard, directory, options),
    supportsPowerDurability: rocksdbSupportsPower,
    powerDurabilityUnavailableReason: "rocksdb power durability requires a binding with syncWal; upgrade @harperfast/rocksdb-js",
    shardPath: (directory, shard) => join(directory, shard),
    matchesUnlabeledBackup: (paths, shard) =>
      paths.has(join(shard, FORMAT_FILE)) && paths.has(join(shard, "CURRENT")),
  },
};

export const getLocalStorageEngine = (
  engine: EngineName = DEFAULT_STORAGE_ENGINE,
): LocalStorageEngineDescriptor => LOCAL_STORAGE_ENGINES[engine];

/** Identify an unlabeled historical backup's engine if and only if exactly one registered engine matches. */
export const identifyUnlabeledBackupEngine = (
  paths: ReadonlySet<string>,
  shard: string,
): EngineName | undefined => {
  let matched: EngineName | undefined;
  for (const engine of STORAGE_ENGINES) {
    if (LOCAL_STORAGE_ENGINES[engine].matchesUnlabeledBackup(paths, shard)) {
      if (matched !== undefined) return undefined;
      matched = engine;
    }
  }
  return matched;
};

/** Primary on-disk path (file or directory) for one shard under `directory`. */
export const shardStoragePath = (
  directory: string,
  shard: ShardId,
  engine: EngineName = DEFAULT_STORAGE_ENGINE,
): string => getLocalStorageEngine(engine).shardPath(directory, shard);
