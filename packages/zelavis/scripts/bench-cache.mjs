// pnpm --filter zelavis bench:cache (requires both server executables, see cache-server.mjs).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { startRemoteShardAgent } from "../test/_remote-shard-fixture.mjs";
import { documentsFor } from "../dist/db/documents.js";
import { openShardOverKv } from "../dist/db/kv-store.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { cacheServer } from "./cache-server.mjs";

const servers = [];
const rows = [];
const median = values => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1);
const time = async (count, call) => {
  const start = performance.now();
  for (let i = 0; i < count; i++) await call(i);
  return (performance.now() - start) * 1000 / count;
};
const collection = "posts";
const query = { collection, where: [{ path: "category", value: 0 }] };
const batch = Array.from({ length: 512 }, (_, i) => ({
  _tag: "Insert", collection, id: String(i),
  data: { category: i % 16, title: "title-" + i, body: createHash("shake256", { outputLength: 3072 }).update(String(i)).digest("base64") },
}));
const modes = () => [
  ["off", false], ["native", {}],
  ...servers.map(({ shared }) => [shared.provider, { adaptive: false, maxBytes: 0, shared }]),
  ...servers.map(({ shared }) => ["native+" + shared.provider, { adaptive: false, shared }]),
];

async function run(engine) {
  const root = await mkdtemp(join(tmpdir(), "zv-bench-cache-"));
  const configs = modes();
  try {
    const samples = new Map(configs.map(([name]) => [name, { hit: [], miss: [], mixed: [] }]));
    for (let round = 0; round < 3; round++) {
      for (let step = 0; step < configs.length; step++) {
        const [mode, cache] = configs[(step + 2 * round) % configs.length];
        const db = await openNodeDatabase({
          directory: join(root, "shards"), engine: { name: engine }, cache, backups: false, crossTenantRefresh: false,
        });
        try {
          const docs = db.api.forTenant("benchmark").documents;
          if (!round && !step) {
            await docs.createCollection({ name: collection, columns: ["title", "category"] });
            for (let i = 0; i < batch.length; i += 64) await docs.write({ operations: batch.slice(i, i + 64) });
          }
          let title = (await docs.findById({ collection, id: "0" })).data.title;
          const read = async (input = query) => {
            const found = await docs.findMany(input);
            assert.equal(found.length, 32);
            assert.equal(found.find(row => row.id === "0").data.title, title);
          };
          const update = async i => {
            title = [mode, round, i].join("-");
            await docs.update({ collection, id: "0", mode: "merge", data: { title } });
          };
          await update("warm");
          for (let i = 0; i < 15; i++) await read();
          const before = db.cacheStats();
          const sample = samples.get(mode);
          sample.hit.push(await time(120, () => read()));
          if (cache) {
            const counter = cache.maxBytes === 0 ? "sharedHits" : "hits";
            assert.equal(db.cacheStats()[counter] - before[counter], 120, mode + " did not use the requested layer");
          }
          // Different limits select the same 32 records, with a different key on every call.
          sample.miss.push(await time(32, i => read({ ...query, limit: 50 + i })));
          if (cache) assert.equal(db.cacheStats().misses - before.misses, 32);
          sample.mixed.push(await time(120, i => i % 20 === 0 ? update(i) : read()));
          if (cache) assert.equal(db.cacheStats().providerErrors, 0);
        } finally { await db.close(); }
      }
    }
    for (const [mode, sample] of samples) rows.push({
      engine, mode, hitUs: median(sample.hit), missUs: median(sample.miss), mixedUs: median(sample.mixed),
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}
// Two independent authenticated TLS clients alternate requests to one Agent.
// Time the entire wire round trip, including admission, snapshots and answer encoding.
async function remote() {
  const results = [];
  for (const [mode, cache] of modes()) {
    const host = await startRemoteShardAgent({ shards: { cache }, autoClose: false });
    try {
      await host.commit("bench");
      await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        const writer = yield* openShardOverKv("bench", yield* host.engine("bench"));
        const docs = documentsFor(writer.partition("benchmark"), "benchmark");
        yield* docs.createCollection({ name: collection, columns: ["title", "category"] });
        yield* docs.write({ operations: batch.filter(op => op.data.category === 0) });
        const clients = [yield* host.reads("bench"), yield* host.reads("bench")];
        const read = async (i, input = query) => {
          const result = await Effect.runPromise(clients[i % 2].run({
            partition: "benchmark", routedBy: 1, op: "documents.findMany", input,
          }));
          assert.equal(result.length, 32);
        };
        yield* Effect.promise(async () => {
          const hits = [], misses = [];
          for (let i = 0; i < 30; i++) await read(i);
          const counter = cache && cache.maxBytes === 0 ? "sharedHits" : "hits";
          for (let round = 0; round < 3; round++) {
            const before = host.agent.shardCacheStats();
            hits.push(await time(40, i => read(i)));
            if (cache) assert.equal(host.agent.shardCacheStats()[counter] - before[counter], 40);
            misses.push(await time(16, i => read(i, { ...query, limit: 50 + 16 * round + i })));
            if (cache) {
              assert.equal(host.agent.shardCacheStats().misses - before.misses, 16);
              assert.equal(host.agent.shardCacheStats().providerErrors, 0);
            }
          }
          results.push({ mode, hitUs: median(hits), missUs: median(misses) });
        });
      })));
    } finally { await host.close(); }
  }
  console.log("Loopback HTTPS shard Agent, two alternating clients, median µs/op over three rounds.");
  console.table(results);
}

try {
  for (const provider of ["redis", "valkey"]) {
    const server = await cacheServer(provider);
    servers.push(server);
    console.log(provider, server.version);
  }
  for (const engine of ["sqlite", "rocksdb", "lmdb"]) await run(engine);
  console.log("Median µs/op over three rounds. 32 × 4 KiB results. Mixed is 95% reads, 5% updates.");
  console.table(rows);
  await remote();
} finally { for (const server of servers) await server.stop(); }
