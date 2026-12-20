import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Effect, Deferred, Fiber } from "effect";
import { documentsFor } from "../dist/db/documents.js";
import { memoryKvEngine } from "../dist/db/engines/memory-kv.js";
import { openShardOverKv } from "../dist/db/kv-store.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { makeQueryCache } from "../dist/db/query-cache.js";
import { binary, cacheServer } from "../scripts/cache-server.mjs";
import { engineAvailable } from "./_engine-available.mjs";

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "zv-query-cache-"));
  let db;
  t.after(async () => { await db?.close(); await rm(directory, { recursive: true, force: true }); });
  const close = async () => { await db?.close(); db = undefined; };
  const reopen = async (cache, name = "sqlite") => {
    await close();
    db = await openNodeDatabase({ directory: join(directory, "shards"), engine: { name }, cache, backups: false, crossTenantRefresh: false });
    return db;
  };
  return { reopen, close, directory: join(directory, "shards") };
}
const collection = "posts";
const query = { collection, where: [{ path: "tag", value: "private-tag" }] };
const docs = (db, tenant = "one") => db.api.forTenant(tenant).documents;
async function seed(db, tenant = "one") {
  const api = docs(db, tenant);
  await api.createCollection({ name: collection });
  await api.insert({ collection, id: "1", data: { tag: "private-tag", body: tenant } });
  return api;
}
for (const name of ["sqlite", "rocksdb", "lmdb"]) {
  test(name + " defaults to snapshot-validated results, isolated by Tenant, operation, input and revision",
    { skip: name === "lmdb" && !engineAvailable("lmdb") }, async t => {
      const db = await (await setup(t)).reopen(undefined, name);
      const first = await seed(db);
      const second = await seed(db, "two");
      const a = await first.findMany(query);
      a[0].data.body = "mutated";
      assert.equal((await docs(db).findMany(query))[0].data.body, "one");
      assert.equal(db.cacheStats().hits, 1);
      assert.equal((await second.findMany(query))[0].data.body, "two");
      assert.deepEqual((await first.findMany({ ...query, select: ["tag"] }))[0].data, { tag: "private-tag" });
      assert.equal((await first.findPage(query)).documents.length, 1);
      assert.equal((await first.findPage(query)).documents.length, 1);
      assert.equal(db.cacheStats().hits, 2);
      await first.update({ collection, id: "1", mode: "merge", data: { tag: "other" } });
      assert.deepEqual(await first.findMany(query), []);
      assert.deepEqual((await first.findPage(query)).documents, []);
      await db.api.dropTenant("one");
      await seed(db);
      assert.equal((await docs(db).findMany(query))[0].data.body, "one");
      assert.equal(db.cacheStats().hits, 2);
    });
}

test("a pinned snapshot keeps its own cached answer across a live commit", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const store = (yield* openShardOverKv("shard", memoryKvEngine())).partition("one");
  const cache = makeQueryCache();
  const api = documentsFor(store, "one", undefined, cache);
  yield* api.createCollection({ name: collection });
  yield* api.insert({ collection, id: "1", data: { tag: "private-tag", body: "before" } });
  const read = () => api.findMany(query);
  yield* store.reading(Effect.gen(function* () {
    assert.equal((yield* read())[0].data.body, "before");
    yield* api.update({ collection, id: "1", mode: "merge", data: { body: "after" } });
    assert.equal((yield* read())[0].data.body, "before");
    assert.equal(cache.stats().hits, 1);
  }));
  assert.equal((yield* read())[0].data.body, "after");
  assert.equal(cache.stats().misses, 2);
}))));

test("summaries expire on a measure change", async t => {
  const db = await (await setup(t)).reopen();
  const api = docs(db);
  await api.createCollection({ name: collection, measures: [{ name: "price", path: "price" }] });
  await api.insert({ collection, id: "1", data: { price: 4 } });
  const sum = () => api.summarize({ collection, measure: "price", op: "sum" });
  assert.equal((await sum()).value, 4);
  assert.equal((await sum()).value, 4);
  assert.equal(db.cacheStats().hits, 1);
  await api.update({ collection, id: "1", mode: "merge", data: { price: 8 } });
  assert.equal((await sum()).value, 8);
  assert.equal(db.cacheStats().hits, 1);
});

test("a provider that accepts connections but never replies cannot stall database reads", { timeout: 5000 }, async t => {
  const sockets = new Set();
  const server = createServer(socket => { sockets.add(socket); socket.on("error", () => {}); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  const db = await (await setup(t)).reopen({ shared: {
    provider: "redis", url: "redis://127.0.0.1:" + server.address().port, namespace: "offline",
    secret: Buffer.alloc(32).toString("base64url"), timeoutMs: 100,
  } });
  const api = await seed(db);
  assert.equal((await api.findMany(query))[0].data.body, "one");
  assert.equal(db.cacheStats().providerErrors, 1);
  assert.equal((await api.findMany(query))[0].data.body, "one");
  assert.equal(db.cacheStats().hits, 1);
});

test("bounded memory, expiration, bypass and disabling", async t => {
  const { reopen } = await setup(t);
  const db = await reopen({ maxBytes: 1200, ttlMs: 200 });
  const api = await seed(db);
  for (let i = 1; i <= 8; i++) await api.findMany({ collection, limit: i });
  assert.ok(db.cacheStats().evictions > 0);
  assert.ok(db.cacheStats().bytes <= 1200);
  await api.findMany(query);
  await new Promise(resolve => setTimeout(resolve, 220));
  await api.findMany(query);
  assert.equal(db.cacheStats().hits, 0);
  await api.createCollection({ name: "big", columns: ["title"] });
  await api.insert({ collection: "big", id: "1", data: { body: "a".repeat(300000) } });
  for (let i = 0; i < 2; i++) assert.equal((await api.findMany({ collection: "big" }))[0].data.body.length, 300000);
  assert.equal(db.cacheStats().hits, 0);
  const off = await reopen(false);
  assert.equal((await docs(off).findMany(query)).length, 1);
  assert.equal(off.cacheStats(), undefined);
});

test("in-flight reads coalesce and interruption releases waiters", () => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const cache = makeQueryCache();
  const check = value => typeof value === "number";
  const gate = Deferred.makeUnsafe();
  let calls = 0;
  const load = Effect.gen(function* () { calls++; yield* Deferred.await(gate); return 42; });
  const one = yield* Effect.forkScoped(cache.read("key", check, load));
  const two = yield* Effect.forkScoped(cache.read("key", check, load));
  yield* Effect.yieldNow;
  yield* Deferred.succeed(gate, undefined);
  assert.deepEqual([yield* Fiber.join(one), yield* Fiber.join(two)], [42, 42]);
  assert.equal(calls, 1);
  assert.equal(cache.stats().coalesced, 1);
  const stuck = yield* Effect.forkScoped(cache.read("another", check, Effect.never));
  const retry = yield* Effect.forkScoped(cache.read("another", check, Effect.succeed(12)));
  yield* Effect.yieldNow;
  yield* Fiber.interrupt(stuck);
  assert.equal(yield* Fiber.join(retry), 12);
}))));

for (const provider of ["redis", "valkey"]) {
  test(provider + " serves another open, rejects poisoned data and falls back when offline",
    { skip: binary(provider) ? false : "set ZELAVIS_TEST_" + provider.toUpperCase() + "_SERVER to run the real service" }, async t => {
      const server = await cacheServer(provider);
      t.after(server.stop);
      const { reopen, close, directory } = await setup(t);
      const cache = { ttlMs: 120_000, shared: { ...server.shared, timeoutMs: 1000 } };
      let db = await reopen(cache);
      const first = await seed(db);
      const expected = await first.findMany(query);
      const keys = await server.control.keys("zv:q:*");
      assert.equal(keys.length, 1);
      const value = await server.control.get(keys[0]);
      assert.ok(!keys[0].includes("private-tag") && !value.includes("private-tag"));
      assert.ok(await server.control.pTTL(keys[0]) > 0);
      // A new Node process cannot see any of this process's memory or client connections.
      await close();
      const worker = `
        import { openNodeDatabase } from "./dist/db/node-host.js";
        const { directory, cache, query } = JSON.parse(process.env.TEST_CACHE_INPUT);
        const db = await openNodeDatabase({ directory, cache, backups: false, crossTenantRefresh: false });
        try {
          const result = await db.api.forTenant("one").documents.findMany(query);
          console.log(JSON.stringify({ result, hits: db.cacheStats().sharedHits }));
        } finally { await db.close(); }
      `;
      const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", worker], {
        cwd: new URL("../", import.meta.url), timeout: 30_000,
        env: { ...process.env, TEST_CACHE_INPUT: JSON.stringify({ directory, cache, query }) },
      });
      assert.deepEqual(JSON.parse(stdout), { result: expected, hits: 1 });
      db = await reopen(cache);
      assert.deepEqual(await docs(db).findMany(query), expected);
      assert.equal(db.cacheStats().sharedHits, 1);
      assert.deepEqual(await docs(db).findMany(query), expected);
      assert.equal(db.cacheStats().hits, 1);
      db = await reopen({ ...cache, maxBytes: 0 });
      await server.control.set(keys[0], "invalid");
      assert.deepEqual(await docs(db).findMany(query), expected);
      assert.equal(db.cacheStats().providerErrors, 1);
      await docs(db).update({ collection, id: "1", data: { body: "new" }, mode: "merge" });
      assert.equal((await docs(db).findMany(query))[0].data.body, "new");
      const other = (await server.control.keys("zv:q:*")).find(key => key !== keys[0]);
      await server.control.set(other, value);
      assert.equal((await docs(db).findMany(query))[0].data.body, "new");
      assert.equal(db.cacheStats().providerErrors, 2);
      await server.stop();
      assert.equal((await docs(db).findMany(query))[0].data.body, "new");
      assert.deepEqual(await docs(db).findMany({ collection, where: [{ path: "tag", value: "absent" }] }), []);
    });
}
