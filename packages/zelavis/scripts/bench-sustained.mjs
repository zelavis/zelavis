// Run on a disposable disk. The live document bodies alone should exceed RAM.
// Compare fresh engines in separate processes with the same per-Tenant streams.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { performance, createHistogram } from "node:perf_hooks";
import { setImmediate, setTimeout } from "node:timers/promises";
import { DEFAULT_LOCAL_SHARDS, openNodeDatabase } from "../dist/db/node-host.js";

const engine = process.env.ENGINE;
assert.ok(["sqlite", "rocksdb"].includes(engine), "Choose ENGINE=sqlite or ENGINE=rocksdb");
const profile = process.env.PROFILE ?? "capacity";
assert.ok(["capacity", "paced"].includes(profile), "Choose PROFILE=capacity or PROFILE=paced");
const paced = profile === "paced";
const rate = 300;
const bufferMiB = Number(process.env.ROCKSDB_BUFFER_MIB ?? 0);
assert.ok(Number.isSafeInteger(bufferMiB) && bufferMiB >= 0 && bufferMiB <= 65536);
if (bufferMiB) {
  assert.equal(engine, "rocksdb", "ROCKSDB_BUFFER_MIB is specific to RocksDB");
  const { RocksDatabase } = await import("@harperfast/rocksdb-js");
  RocksDatabase.config({ writeBufferManagerSize: bufferMiB * 2 ** 20 });
}
const rows = Number(process.env.ROWS_PER_TENANT ?? 7168);
const seconds = Number(process.env.SECONDS_PER_PHASE ?? 90);
assert.ok(Number.isSafeInteger(rows) && rows >= 32 && rows <= 1000000);
assert.ok(Number.isSafeInteger(seconds) && seconds >= 1 && seconds <= 3600);
const tenants = 16;
const collection = "articles";
const bodyBytes = 16384;
const liveBytes = tenants * rows * bodyBytes;
const log = (event, data) => console.log(JSON.stringify({ engine, event, ...data }));
const space = () => {
  const { bavail, bsize } = statfsSync(".");
  return bavail * bsize;
};
const checkSpace = () => assert.ok(space() > 2 ** 31, "Less than 2 GiB free");
assert.ok(space() > 3 * liveBytes + 2 ** 31, "Insufficient free space for the fixture and event log");
const directory = mkdtempSync(join(process.cwd(), "zv-sustained-"));
const diskKiB = () => Number(execFileSync("du", ["-sk", directory], { encoding: "utf8" }).split(/\s/)[0]);
const open = (durability) => openNodeDatabase({
  directory: join(directory, "shards"), engine: { name: engine, durability },
  backups: false, cache: paced ? { shared: false } : false, crossTenantRefresh: false,
});

// Pick four independent clients per shard, avoiding accidental routing skew.
function clients(db) {
  const names = [];
  for (const shard of DEFAULT_LOCAL_SHARDS) {
    for (let i = 0, count = 0; count < tenants / DEFAULT_LOCAL_SHARDS.length; i++) {
      assert.ok(i < 10000);
      const name = "tenant-" + i;
      if (db.api.shardOf(name) === shard) {
        names.push(name);
        count++;
      }
    }
  }
  return names.map(name => db.api.forTenant(name).documents);
}

function random(seed) {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
}

// Deterministic high-entropy content. Keep the body out of secondary indexes.
function body(tenant, row) {
  const bytes = Buffer.allocUnsafe(bodyBytes * 3 / 4);
  const next = random(1 + tenant * rows + row);
  for (let i = 0; i < bytes.length; i += 4) bytes.writeUInt32LE(next(), i);
  return bytes.toString("base64");
}

async function seed() {
  const db = await open("crash");
  const started = performance.now();
  try {
    for (const [tenant, docs] of clients(db).entries()) {
      checkSpace();
      await docs.createCollection({ name: collection, columns: ["rank", "stock"] });
      for (let first = 0; first < rows; first += 64) {
        const operations = Array.from({ length: Math.min(64, rows - first) }, (_, index) => {
          const rank = first + index;
          return { _tag: "Insert", collection, id: "p" + rank, data: { rank, stock: 0, body: body(tenant, rank) } };
        });
        const results = await docs.write({ operations });
        assert.equal(results.length, operations.length);
        assert.ok(results.every(result => result._tag === "Inserted"));
      }
      log("seed", { tenant, elapsedMs: Math.round(performance.now() - started),
        freeMiB: Math.floor(space() / 2 ** 20), rssMiB: Math.round(process.memoryUsage.rss() / 2 ** 20) });
    }
  } finally {
    await db.close();
  }
  log("loaded", { diskKiB: diskKiB(), elapsedMs: Math.round(performance.now() - started) });
}

function io() {
  if (process.platform !== "linux") return {};
  const stats = readFileSync("/proc/self/io", "utf8");
  return Object.fromEntries([...stats.matchAll(/^(read_bytes|write_bytes): (\d+)/gm)].map(([, key, value]) => [key, Number(value)]));
}
function summary(histogram) {
  const ms = p => +(histogram.percentile(p) / 1000).toFixed(2);
  return { n: histogram.count, p50: ms(50), p95: ms(95), p99: ms(99), max: histogram.max / 1000 };
}

// One outstanding request per client. Paced arrivals include any time spent
// queued behind the previous request or waiting for the event loop to run.
async function drive(db, phase, duration, seed, writePercent, receipts) {
  const docs = clients(db);
  const hist = { all: createHistogram(), read: createHistogram(), page: createHistogram(), update: createHistogram() };
  const initial = io();
  const cpu = process.cpuUsage();
  const start = performance.now();
  let tick = start, count = 0, failed = false;
  const results = await Promise.allSettled(docs.map(async (client, tenant) => {
    const next = random(seed + tenant);
    let after, slot = tenant;
    try {
      while (!failed && (paced ? slot < duration * rate : performance.now() - start < duration * 1000)) {
        const due = start + slot * 1000 / rate;
        if (paced) {
          while (performance.now() < due) await setTimeout(due - performance.now());
          assert.ok(performance.now() - due < 10000, "Paced workload fell over ten seconds behind");
          slot += tenants;
        }
        const choice = next() % 100;
        const row = next() % (paced && next() % 100 < 80 ? Math.ceil(rows / 10) : rows);
        const id = "p" + row;
        const op = choice < 5 ? "page" : choice < 5 + writePercent ? "update" : "read";
        const before = paced ? due : performance.now();
        if (op === "read") {
          const doc = await client.findById({ collection, id });
          assert.equal(doc.data.rank, row);
          assert.equal(doc.data.body.length, bodyBytes);
        } else if (op === "update") {
          const stock = next();
          await client.update({ collection, id, data: { stock }, mode: "merge" });
          receipts.set(tenant, { row, stock });
        } else {
          const page = await client.findPage({ collection, orderBy: [{ path: "rank" }], limit: 10, after });
          assert.ok(page.documents.length > 0 && page.documents.length <= 10);
          after = page.next;
        }
        const now = performance.now();
        const us = Math.max(1, Math.round((now - before) * 1000));
        hist[op].record(us);
        hist.all.record(us);
        if (now - tick >= 10000) {
          checkSpace();
          log("window", { phase, seconds: Math.round((now - start) / 1000),
            ops: Math.round(1000 * (hist.all.count - count) / (now - tick)),
            rssMiB: Math.round(process.memoryUsage.rss() / 2 ** 20) });
          count = hist.all.count;
          tick = now;
        }
        await setImmediate();
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }));
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  const elapsedMs = performance.now() - start;
  if (paced) assert.equal(hist.all.count, duration * rate);
  const usage = process.cpuUsage(cpu);
  const bytes = Object.fromEntries(Object.entries(io()).map(([key, value]) => [key, value - initial[key]]));
  log("phase", { phase, writePercent, elapsedMs, ops: Math.round(hist.all.count * 1000 / elapsedMs),
    latencyMs: Object.fromEntries(Object.entries(hist).map(([name, h]) => [name, summary(h)])),
    cpuSeconds: (usage.system + usage.user) / 1e6, ...bytes });
}

async function run() {
  const phases = paced ? [["paced", "crash", 20]] : [
    ["mixed", "crash", 20], ["writes", "crash", 50], ["power", "power", 20],
  ];
  for (const [phase, durability, writes] of phases) {
    checkSpace();
    const db = await open(durability);
    const receipts = new Map();
    try {
      assert.deepEqual(db.api.context.storage, { engine, durability });
      await drive(db, phase + "-warmup", Math.min(10, seconds), 2000, writes, receipts);
      await drive(db, phase, seconds, 3000, writes, receipts);
    } finally {
      await db.close();
    }
    if (seconds >= 10) assert.equal(receipts.size, tenants);
    const reopened = await open(durability);
    try {
      for (const [tenant, docs] of clients(reopened).entries()) {
        if (!receipts.has(tenant)) continue;
        const { row, stock } = receipts.get(tenant);
        const found = await docs.findById({ collection, id: "p" + row });
        assert.equal(found.data.stock, stock);
        assert.equal(found.data.body, body(tenant, row));
      }
    } finally {
      await reopened.close();
    }
    assert.ok(receipts.size > 0);
    log("verified", { phase, diskKiB: diskKiB(), tenants: receipts.size });
  }
}

try {
  log("config", { node: process.version, ram: totalmem(), profile, seconds, tenants, rows, bodyBytes, liveBytes, bufferMiB });
  await seed();
  await run();
} finally {
  rmSync(directory, { recursive: true, force: true });
}
