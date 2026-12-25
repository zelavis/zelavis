import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect } from "effect";

import { createMemorySystemStore } from "../dist/index.js";
import {
  DEFAULT_STORAGE_ENGINE,
  SCALE_OUT_STORAGE_ENGINE,
  STORAGE_ENGINES,
  storageEngineLabel,
  storageEnginesFromLabels,
} from "../dist/db/storage-engine.js";
import {
  LOCAL_STORAGE_ENGINES,
  getLocalStorageEngine,
  identifyUnlabeledBackupEngine,
  shardStoragePath,
} from "../dist/db/engines/registry.js";
import { createAppShardPlacementAuthority } from "../dist/platform/app-data-placement.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import {
  createLogicalSystemStoreTransferDriver,
  transferPlatformState,
} from "../dist/adapters/runtime/_node-platform-state-cutover.js";

test("LOCAL_STORAGE_ENGINES exhaustively covers STORAGE_ENGINES with capability probes and backup identification", async () => {
  for (const engine of STORAGE_ENGINES) {
    const descriptor = getLocalStorageEngine(engine);
    assert.equal(descriptor.name, engine);
    assert.equal(LOCAL_STORAGE_ENGINES[engine], descriptor);
    assert.equal(typeof descriptor.openKv, "function");
    assert.equal(typeof descriptor.openShard, "function");
    assert.equal(typeof descriptor.shardPath, "function");
    assert.equal(typeof descriptor.matchesUnlabeledBackup, "function");
    assert.equal(shardStoragePath("/data/shards", "s0", engine), descriptor.shardPath("/data/shards", "s0"));
  }

  assert.equal(await Effect.runPromise(getLocalStorageEngine("sqlite").supportsPowerDurability), true);
  assert.equal(identifyUnlabeledBackupEngine(new Set(["__topology__.sqlite"]), "__topology__"), "sqlite");
  assert.equal(
    identifyUnlabeledBackupEngine(new Set(["__topology__/ZELAVIS-FORMAT.json", "__topology__/CURRENT"]), "__topology__"),
    "rocksdb",
  );
  // Ambiguous (matches both) or missing must return undefined.
  assert.equal(
    identifyUnlabeledBackupEngine(
      new Set(["__topology__.sqlite", "__topology__/ZELAVIS-FORMAT.json", "__topology__/CURRENT"]),
      "__topology__",
    ),
    undefined,
  );
  assert.equal(identifyUnlabeledBackupEngine(new Set(["__topology__/unknown"]), "__topology__"), undefined);
});

test("storageEngineLabel and storageEnginesFromLabels map node capability labels generically", () => {
  assert.equal(storageEngineLabel(SCALE_OUT_STORAGE_ENGINE), "zelavis.storage.rocksdb");
  assert.deepEqual(storageEnginesFromLabels(undefined), [DEFAULT_STORAGE_ENGINE]);
  assert.deepEqual(storageEnginesFromLabels({ [storageEngineLabel("rocksdb")]: "ready" }), ["sqlite", "rocksdb"]);
  assert.deepEqual(storageEnginesFromLabels({ [storageEngineLabel("rocksdb")]: "offline" }), ["sqlite"]);
});

test("app-data-placement honors node.storageEngines capability lists without legacy rocksdb boolean", async () => {
  const store = createMemorySystemStore();
  let remoteEngines = ["sqlite"];
  const service = createAppShardPlacementAuthority({
    store,
    allocation: () => ({
      projectId: "proj-cap",
      generation: 1,
      allowedNodeIds: ["node-b"],
      cpuCores: 4,
      memoryBytes: 1_000_000,
      diskBytes: 1_000_000,
    }),
    nodes: () => [
      { id: "node-a", ready: true, cpuCores: 4, memoryBytes: 1_000_000, diskBytes: 1_000_000, storageEngines: ["sqlite"] },
      { id: "node-b", ready: true, cpuCores: 4, memoryBytes: 1_000_000, diskBytes: 1_000_000, storageEngines: remoteEngines },
    ],
  });
  const req = {
    protocolVersion: 1,
    intent: "allocate",
    operationId: "op-cap-1",
    projectId: "proj-cap",
    shardId: "shard-1",
    virtualRanges: [0, 1],
    mapVersion: 1,
    expectedRevision: 0,
    resources: { cpuCores: 1, memoryBytes: 100, diskBytes: 100 },
    durability: "crash",
  };
  const refused = await service.request("proj-cap", req, { nodeId: "node-a" });
  assert.equal(refused.granted, false);
  assert.equal(refused.reason, "rocksdb-unavailable");

  remoteEngines = ["sqlite", "rocksdb"];
  const granted = await service.request("proj-cap", req, { nodeId: "node-a" });
  assert.equal(granted.granted, true);
  assert.equal(granted.placement.nodeId, "node-b");
  assert.equal(granted.placement.engine, "rocksdb");
});

test("ZelavisSystemStore.exportSnapshot verifies and snapshots local SQLite stores cleanly", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zv-sys-snap-"));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const sourceFile = join(dir, "source.sqlite");
  const targetFile = join(dir, "snapshot.sqlite");
  const source = createLocalSqliteSystemStore({ filename: sourceFile });
  t.after(() => source.close?.());
  source.set("platform.test", "k1", { ok: true });
  source.set("platform.test", "k2", { count: 42 });

  const { recordCount } = await source.exportSnapshot(targetFile);
  assert.equal(recordCount, 2);

  const reopened = createLocalSqliteSystemStore({ filename: targetFile });
  t.after(() => reopened.close?.());
  assert.deepEqual((await reopened.get("platform.test", "k1"))?.value, { ok: true });
  assert.deepEqual((await reopened.get("platform.test", "k2"))?.value, { count: 42 });
});

test("createLogicalSystemStoreTransferDriver transfers non-SQLite System Stores through transferPlatformState", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-logical-cutover-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const sourceDir = join(root, "source");
  const targetDir = join(root, "target");
  await mkdir(join(sourceDir, "identity-database", "shards", "identity-0"), { recursive: true });
  await mkdir(targetDir, { recursive: true });
  // Simulate a RocksDB-shaped shard directory inside identity-database to verify engine-agnostic copy.
  await writeFile(join(sourceDir, "identity-database", "shards", "identity-0", "CURRENT"), "MANIFEST-000001\n");
  await writeFile(join(sourceDir, "identity-database", "shards", "identity-0", "LOCK"), "");

  const sourceStore = createMemorySystemStore();
  sourceStore.set("auth.principals", "owner", { role: "owner" });
  sourceStore.set("fabric.placements", "p1", { nodeId: "node-1", epoch: 3 });
  const targetStore = createMemorySystemStore();

  const driver = createLogicalSystemStoreTransferDriver({
    openSource: () => Effect.succeed(sourceStore),
    openTarget: () => Effect.succeed(targetStore),
  });
  const result = await Effect.runPromise(transferPlatformState({
    sourceDirectory: sourceDir,
    targetDirectory: targetDir,
    installationId: "logical-ha-test",
    systemStoreDriver: driver,
  }));

  assert.equal(result.systemRecordCount, 2);
  assert.equal(result.installationId, "logical-ha-test");
  assert.deepEqual((await targetStore.get("auth.principals", "owner"))?.value, { role: "owner" });
  assert.deepEqual((await targetStore.get("fabric.placements", "p1"))?.value, { nodeId: "node-1", epoch: 3 });
});
