// What a returned commit survives is a choice made when a database opens:
// `crash` (the default) or `power`. Each engine either keeps the stronger
// promise or refuses it; none quietly gives the weaker one.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { sqliteKvEngineOver } from "../dist/db/engines/sqlite-kv.js";
import { makeRocksdbJsEngine, makeRocksdbJsStore } from "../dist/db/engines/rocksdb-js.js";
import { engineAvailable } from "./_engine-available.mjs";

const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zv-durability-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("sqlite flushes every commit only when asked for power", (t) => {
  const dir = temp(t);
  // Both pragmas are per connection, so they are read on the connection the engine writes through.
  const settings = (durability) => {
    const file = join(dir, `s-${durability}.sqlite`);
    const db = new DatabaseSync(file);
    try {
      sqliteKvEngineOver(db, { openReader: () => new DatabaseSync(file, { readOnly: true }), durability });
      return { synchronous: db.prepare("PRAGMA synchronous").get().synchronous, fullfsync: db.prepare("PRAGMA fullfsync").get().fullfsync };
    } finally { db.close(); }
  };
  // fullfsync: on macOS a plain fsync leaves the commit in the drive's cache, where a power cut loses it.
  assert.deepEqual(settings("crash"), { synchronous: 1, fullfsync: 0 }, "NORMAL: the WAL survives a crash");
  assert.deepEqual(settings("power"), { synchronous: 2, fullfsync: 1 }, "FULL with F_FULLFSYNC: every commit reaches the device");
});

test("openNodeDatabase validates durability, refuses what an engine cannot keep, and reports it in health", async (t) => {
  const dir = temp(t);
  await assert.rejects(openNodeDatabase({ directory: join(dir, "a"), engine: { durability: "sometimes" } }), /Unsupported durability "sometimes"/);
  await assert.rejects(openNodeDatabase({ directory: join(dir, "c"), engine: { flush: true } }), /accepts name and durability/);
  for (const durability of [undefined, "power"]) {
    const opened = await openNodeDatabase({ directory: join(dir, `d-${durability}`), ...(durability ? { engine: { durability } } : {}) });
    try {
      assert.deepEqual(opened.api.context.storage, { engine: "sqlite", durability: durability ?? "crash" });
      await opened.api.forTenant("acme").documents.createCollection({ name: "notes" });
      await opened.api.forTenant("acme").documents.insert({ collection: "notes", id: "a", data: { n: 1 } });
    } finally { await opened.close(); }
    const reopened = await openNodeDatabase({ directory: join(dir, `d-${durability}`), ...(durability ? { engine: { durability } } : {}) });
    try { assert.equal((await reopened.api.forTenant("acme").documents.findById({ collection: "notes", id: "a" })).data.n, 1); }
    finally { await reopened.close(); }
  }
});

test("rocksdb opens and writes with power durability", async (t) => {
  const dir = temp(t);
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const shard = yield* makeRocksdbJsStore("r", dir, { durability: "power" });
    const store = shard.partition("acme");
    yield* store.transact((txn) => txn.put(1, new TextEncoder().encode("x"), { terms: [], columns: [], measures: [], edges: [] }, { namespace: "n", key: "k" }));
    assert.equal((yield* store.stats).records, 1);
  })));
});

test("rocksdb groups ready transactions into one WAL sync and checks conditions in order", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const originalSync = RocksDatabase.prototype.syncWal;
  const originalTransaction = RocksDatabase.prototype.transaction;
  let commits = 0;
  let syncs = 0;
  let release;
  let entered;
  const inSync = new Promise((resolve) => { entered = resolve; });
  RocksDatabase.prototype.transaction = function (...args) {
    return originalTransaction.apply(this, args).then((value) => { commits++; return value; });
  };
  RocksDatabase.prototype.syncWal = function () {
    syncs++;
    entered();
    return new Promise((resolve) => { release = () => resolve(originalSync.call(this)); });
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", temp(t), "power");
      const key = Uint8Array.of(1);
      const write = (value) => [{ op: "put", key, value: Uint8Array.of(value) }];
      const check = (value) => [{ key, value: value === undefined ? undefined : Uint8Array.of(value) }];
      const pending = Effect.runPromise(Effect.all([
        engine.conditionalWrite(write(1), check(undefined)),
        engine.conditionalWrite(write(9), check(undefined)),
        engine.conditionalWrite(write(2), check(1)),
      ], { concurrency: "unbounded" }));
      let answered = false;
      pending.then(() => { answered = true; }, () => { answered = true; });
      yield* Effect.promise(() => inSync);
      assert.equal(commits, 2);
      assert.equal(syncs, 1);
      assert.equal(answered, false);
      const finish = release;
      release = undefined;
      finish();
      assert.deepEqual(yield* Effect.promise(() => pending), [true, false, true]);
      assert.deepEqual([...(yield* engine.get(key))], [2]);
    })));
  } finally {
    if (release) release();
    RocksDatabase.prototype.transaction = originalTransaction;
    RocksDatabase.prototype.syncWal = originalSync;
  }
});

test("rocksdb isolates transaction failures and reports a shared WAL sync failure to every committed writer", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const originalSync = RocksDatabase.prototype.syncWal;
  const originalTransaction = RocksDatabase.prototype.transaction;
  let transactions = 0;
  let syncs = 0;
  let failSync = false;
  RocksDatabase.prototype.transaction = function (...args) {
    if (++transactions === 2) return Promise.reject(new Error("transaction failed"));
    return originalTransaction.apply(this, args);
  };
  RocksDatabase.prototype.syncWal = function () {
    syncs++;
    return failSync ? Promise.reject(new Error("sync failed")) : originalSync.call(this);
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", temp(t), "power");
      const write = (key) => [{ op: "put", key: Uint8Array.of(key), value: Uint8Array.of(key) }];
      const results = yield* Effect.all([1, 2, 3].map((key) => Effect.result(engine.write(write(key)))), { concurrency: "unbounded" });
      assert.deepEqual(results.map((result) => result._tag), ["Success", "Failure", "Success"]);
      assert.match(String(results[1].failure.cause), /transaction failed/);
      assert.equal(syncs, 1);
      assert.deepEqual([...(yield* engine.get(Uint8Array.of(1)))], [1]);
      assert.equal(yield* engine.get(Uint8Array.of(2)), undefined);
      assert.deepEqual([...(yield* engine.get(Uint8Array.of(3)))], [3]);
      failSync = true;
      const failed = yield* Effect.all([
        ...[4, 5, 6].map((key) => Effect.result(engine.write(write(key)))),
        Effect.result(engine.conditionalWrite(write(7), [{ key: Uint8Array.of(1), value: undefined }])),
      ], { concurrency: "unbounded" });
      assert.deepEqual(failed.map((result) => result._tag), ["Failure", "Failure", "Failure", "Success"]);
      for (const result of failed.slice(0, 3)) assert.equal(result.failure.op, "rocksdb-js.syncWal");
      assert.equal(failed[3].success, false);
      assert.equal(syncs, 2);
    })));
  } finally {
    RocksDatabase.prototype.transaction = originalTransaction;
    RocksDatabase.prototype.syncWal = originalSync;
  }
});

test("rocksdb reloads partition state after an ambiguous WAL sync failure", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const original = RocksDatabase.prototype.syncWal;
  let failNext = false;
  RocksDatabase.prototype.syncWal = function () {
    if (failNext) {
      failNext = false;
      return Promise.reject(new Error("sync failed"));
    }
    return original.call(this);
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const store = (yield* makeRocksdbJsStore("r", temp(t), { durability: "power" })).partition("acme");
      const put = (seq) => store.transact((txn) => txn.put(seq, Uint8Array.of(seq),
        { terms: [], columns: [], measures: [], edges: [] }, { namespace: "n", key: String(seq) }));
      yield* put(1);
      failNext = true;
      const failed = yield* Effect.result(put(2));
      assert.equal(failed._tag, "Failure");
      yield* put(3);
      assert.equal((yield* store.stats).records, 3);
    })));
  } finally { RocksDatabase.prototype.syncWal = original; }
});

test("rocksdb bounds each sync group", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const originalSync = RocksDatabase.prototype.syncWal;
  const originalTransaction = RocksDatabase.prototype.transaction;
  let commits = 0;
  const groups = [];
  RocksDatabase.prototype.transaction = function (...args) {
    return originalTransaction.apply(this, args).then((value) => { commits++; return value; });
  };
  RocksDatabase.prototype.syncWal = function () {
    groups.push(commits);
    commits = 0;
    return originalSync.call(this);
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", temp(t), "power");
      yield* Effect.all(Array.from({ length: 65 }, (_, key) =>
        engine.write([{ op: "put", key: Uint8Array.of(key + 1), value: Uint8Array.of(key) }])),
      { concurrency: "unbounded", discard: true });
      assert.equal(groups.reduce((sum, group) => sum + group, 0), 65);
      assert.ok(groups.length >= 2);
      assert.ok(groups.every((group) => group > 0 && group <= 64));
    })));
  } finally {
    RocksDatabase.prototype.transaction = originalTransaction;
    RocksDatabase.prototype.syncWal = originalSync;
  }
});

test("closing rocksdb waits for queued WAL sync and refuses new writes", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const original = RocksDatabase.prototype.syncWal;
  let release;
  let entered;
  const inSync = new Promise((resolve) => { entered = resolve; });
  RocksDatabase.prototype.syncWal = function () {
    entered();
    return new Promise((resolve) => { release = () => resolve(original.call(this)); });
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", temp(t), "power");
      const write = Effect.runPromise(engine.write([{ op: "put", key: Uint8Array.of(1), value: Uint8Array.of(2) }]));
      yield* Effect.promise(() => inSync);
      let closed = false;
      const close = Effect.runPromise(engine.close).then(() => { closed = true; });
      yield* Effect.sleep("10 millis");
      assert.equal(closed, false);
      const refused = yield* Effect.result(engine.write([{ op: "put", key: Uint8Array.of(3), value: Uint8Array.of(4) }]));
      assert.equal(refused._tag, "Failure");
      assert.match(String(refused.failure.cause), /closing/);
      const finish = release;
      release = undefined;
      finish();
      yield* Effect.promise(() => write);
      yield* Effect.promise(() => close);
      assert.equal(closed, true);
    })));
  } finally {
    if (release) release();
    RocksDatabase.prototype.syncWal = original;
  }
});

test("rocksdb waits for WAL sync and surfaces a sync failure", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const original = RocksDatabase.prototype.syncWal;
  const dir = temp(t);
  let release;
  let entered;
  let calls = 0;
  let shouldFail = false;
  const inSync = new Promise((resolve) => { entered = resolve; });
  RocksDatabase.prototype.syncWal = function () {
    if (shouldFail) return Promise.reject(new Error("sync failed"));
    if (++calls > 1) return original.call(this);
    entered();
    return new Promise((resolve) => { release = () => resolve(original.call(this)); });
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", dir, "power");
      const write = Effect.runPromise(engine.write([{ op: "put", key: Uint8Array.of(1), value: Uint8Array.of(2) }]));
      let answered = false;
      write.then(() => { answered = true; }, () => { answered = true; });
      yield* Effect.promise(() => inSync);
      assert.equal(answered, false);
      const next = Effect.runPromise(engine.write([{ op: "put", key: Uint8Array.of(5), value: Uint8Array.of(6) }]));
      yield* Effect.sleep("10 millis");
      assert.equal(yield* engine.get(Uint8Array.of(5)), undefined);
      release();
      yield* Effect.promise(() => write);
      yield* Effect.promise(() => next);
      assert.equal(calls, 2);
      shouldFail = true;
      const failure = yield* Effect.result(engine.write([{ op: "put", key: Uint8Array.of(3), value: Uint8Array.of(4) }]));
      assert.equal(failure._tag, "Failure");
      assert.equal(failure.failure.op, "rocksdb-js.syncWal");
      assert.match(String(failure.failure.cause), /sync failed/);
    })));
  } finally { RocksDatabase.prototype.syncWal = original; }
});

test("interrupting a rocksdb writer cannot release its permit before WAL sync", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const original = RocksDatabase.prototype.syncWal;
  let release;
  let entered;
  let calls = 0;
  const inSync = new Promise((resolve) => { entered = resolve; });
  RocksDatabase.prototype.syncWal = function () {
    if (++calls > 1) return original.call(this);
    entered();
    return new Promise((resolve) => { release = () => resolve(original.call(this)); });
  };
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const engine = yield* makeRocksdbJsEngine("r", temp(t), "power");
      const controller = new AbortController();
      const first = Effect.runPromise(engine.write([{ op: "put", key: Uint8Array.of(1), value: Uint8Array.of(2) }]), { signal: controller.signal }).then(() => "success", () => "interrupted");
      yield* Effect.promise(() => inSync);
      controller.abort();
      const second = Effect.runPromise(engine.write([{ op: "put", key: Uint8Array.of(3), value: Uint8Array.of(4) }]));
      yield* Effect.sleep("10 millis");
      assert.equal(yield* engine.get(Uint8Array.of(3)), undefined);
      release();
      assert.equal(yield* Effect.promise(() => first), "interrupted");
      yield* Effect.promise(() => second);
      assert.equal(calls, 2);
    })));
  } finally { RocksDatabase.prototype.syncWal = original; }
});

test("rocksdb refuses power when the installed binding lacks WAL sync", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  const original = RocksDatabase.prototype.syncWal;
  RocksDatabase.prototype.syncWal = undefined;
  try {
    const dir = temp(t);
    const result = await Effect.runPromise(Effect.scoped(Effect.result(makeRocksdbJsEngine("r", dir, "power"))));
    assert.equal(result._tag, "Failure");
    assert.match(String(result.failure.cause), /requires a binding with syncWal/);
    const opened = await openNodeDatabase({ directory: join(dir, "shards"), engine: { name: "rocksdb" }, backups: false });
    try {
      assert.throws(() => opened.api.storageChoice.set("power"), /requires a binding with syncWal/);
      assert.deepEqual(opened.api.storageChoice.get(), { engine: "rocksdb", durability: "crash" });
    } finally { await opened.close(); }
  } finally { RocksDatabase.prototype.syncWal = original; }
});

test("rocksdb records power durability and reopens without weakening it", { skip: !engineAvailable("@harperfast/rocksdb-js") }, async (t) => {
  const directory = join(temp(t), "shards");
  const options = { directory, engine: { name: "rocksdb" }, backups: false };
  const first = await openNodeDatabase(options);
  try {
    assert.deepEqual(first.api.storageChoice.set("power"), { engine: "rocksdb", durability: "crash", pending: "power" });
  } finally { await first.close(); }
  const second = await openNodeDatabase(options);
  try {
    assert.deepEqual(second.api.context.storage, { engine: "rocksdb", durability: "power" });
    const docs = second.api.forTenant("acme").documents;
    await docs.createCollection({ name: "notes" });
    await docs.insert({ collection: "notes", id: "a", data: { n: 1 } });
  } finally { await second.close(); }
  const third = await openNodeDatabase(options);
  try {
    assert.deepEqual(third.api.storageChoice.get(), { engine: "rocksdb", durability: "power" });
    assert.equal((await third.api.forTenant("acme").documents.findById({ collection: "notes", id: "a" })).data.n, 1);
  } finally { await third.close(); }
});

test("a database records its durability for its next open, reports it pending until then, and the routes, SDK and CLI agree", async (t) => {
  const { defineDatabaseService } = await import("../dist/db/index.js");
  const { createZelavisClient } = await import("../dist/sdk/fetch.js");
  const { runProjectsCommand } = await import("../dist/cli/projects.js");
  const dir = temp(t);
  const directory = join(dir, "primary", "shards");
  const first = await openNodeDatabase({ directory });
  const routes = defineDatabaseService(first.api).api.v1;
  const route = (method) => routes.find((entry) => entry.path === "/maintenance/storage" && entry.method === method);
  const call = async (method, body) => { const answer = await route(method).handler({ service: first.api, params: {}, query: new URLSearchParams(), body, principal: undefined }); return answer.body; };
  const fetch = async (input, init) => new Response(JSON.stringify(await call(init?.method ?? "GET", init?.body ? JSON.parse(init.body) : undefined)), { status: 200, headers: { "content-type": "application/json" } });
  const client = createZelavisClient({ baseUrl: "http://zv.test", rootPath: "/zelavis", fetch });
  const cli = async (args) => {
    const originalFetch = globalThis.fetch, originalLog = console.log, lines = [];
    globalThis.fetch = fetch; console.log = (line) => lines.push(String(line));
    try { await runProjectsCommand([...args, "--url", "http://zv.test/zelavis", "--json"]); } finally { globalThis.fetch = originalFetch; console.log = originalLog; }
    return JSON.parse(lines.join("\n")).storage;
  };
  try {
    assert.deepEqual(await call("GET"), { engine: "sqlite", durability: "crash" });
    assert.deepEqual(await client.projects.setDatabaseStorage("p1", { durability: "power" }), { engine: "sqlite", durability: "crash", pending: "power" });
    assert.deepEqual(await cli(["storage", "p1"]), { engine: "sqlite", durability: "crash", pending: "power" });
    assert.match((await call("PUT", { durability: "sometimes" })).error, /crash or power/);
  } finally { await first.close(); }
  const second = await openNodeDatabase({ directory });
  try {
    assert.deepEqual(second.api.storageChoice.get(), { engine: "sqlite", durability: "power" }, "the next open uses the recorded choice");
    assert.deepEqual(second.api.context.storage, { engine: "sqlite", durability: "power" });
  } finally { await second.close(); }
});
