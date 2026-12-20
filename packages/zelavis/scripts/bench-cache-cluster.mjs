// pnpm --filter zelavis bench:cache:cluster
import assert from "node:assert/strict";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { Transform } from "node:stream";
import { cacheCluster } from "./cache-cluster.mjs";
import { cacheServer } from "./cache-server.mjs";

// Add latency to the small request only. TLS bytes pass through unchanged.
// This is a synthetic delay, not a measurement between physical machines.
async function delayedEndpoint(url, proxies, delay) {
  const target = new URL(url);
  const port = Number(target.port);
  const sockets = new Set();
  const server = createServer(client => {
    const upstream = createConnection({ host: target.hostname, port });
    const close = () => { client.destroy(); upstream.destroy(); sockets.delete(client); };
    sockets.add(client);
    for (const socket of [client, upstream]) {
      socket.setNoDelay(true);
      socket.once("error", close);
      socket.once("close", close);
    }
    client.pipe(new Transform({
      transform(chunk, _, done) {
        if (delay.ms) setTimeout(() => done(null, chunk), delay.ms);
        else done(null, chunk);
      },
    })).pipe(upstream);
    upstream.pipe(client);
  });
  server.listen(0, target.hostname);
  await once(server, "listening");
  proxies.push(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  target.port = String(server.address().port);
  return target.href;
}

const tls = process.argv.includes("--tls");
console.log(tls ? "All shared providers use TLS" : "Redis and Valkey use TCP, native uses TLS");
const cluster = await cacheCluster();
const servers = [], proxies = [];
try {
  for (const provider of ["redis", "valkey"]) {
    const server = await cacheServer(provider, { tls });
    servers.push(server);
    console.log(provider, server.version);
  }
  const modes = [
    ["off", false], ["local", { shared: false }], ["native", { adaptive: false }],
    ...servers.map(server => [server.shared.provider, { adaptive: false, shared: server.shared }]),
  ];
  const median = samples => +samples.sort((a, b) => a - b)[1].toFixed(1);
  console.log("Two independent reader processes, two TLS Agents. Closed SQLite fixture copied at one revision.");
  console.log("Median µs/query of three rounds. Each round measures 32 first fills, 32 reads from a second cold process and 96 warm reads.");
  for (const projected of [false, true]) {
    const samples = new Map(modes.map(([name]) => [name, { fill: [], second: [], warm: [] }]));
    for (let round = 0; round < 3; round++) {
      for (let n = 0; n < modes.length; n++) {
        const [name, cache] = modes[(n + round * 2) % modes.length];
        const peers = await cluster.dispatcher.cacheDirectory("catalog", 1);
        const [a, b] = round % 2 ? [...cluster.readers].reverse() : cluster.readers;
        const start = 100 + round * 50;
        for (const reader of [a, b]) {
          await reader.open(cache, peers, servers.find(server => server.shared.provider === name)?.ca);
          const ready = await reader.read(0, 8, { projected });
          assert.equal(ready.errors, 0, JSON.stringify({ name, round, projected, ready }));
        }
        const fill = await a.read(start, 32, { projected });
        const second = await b.read(start, 32, { projected });
        const warm = await b.read(start, 96, { projected, same: true });
        assert.equal(fill.misses, cache === false ? 0 : 32);
        assert.equal(second.shared, ["off", "local"].includes(name) ? 0 : 32, JSON.stringify({ name, round, projected, fill, second }));
        assert.equal(warm.hits, cache === false ? 0 : 96);
        assert.equal(fill.errors + second.errors + warm.errors, 0);
        const sample = samples.get(name);
        sample.fill.push(fill.us);
        sample.second.push(second.us);
        sample.warm.push(warm.us);
      }
    }
    console.log(projected ? "32 projected titles" : "32 full 4 KiB documents");
    console.table(Array.from(samples, ([mode, sample]) => ({
      mode, fillUs: median(sample.fill), secondNodeUs: median(sample.second), localWarmUs: median(sample.warm),
    })));
  }
  // Keep the receiver's local cache empty to observe provider versus database
  // selection directly. Each mode gets a fresh set of timing observations.
  const [writer, reader] = cluster.readers;
  const autoRows = [];
  for (const [mode, cache] of modes.slice(2)) {
    const ca = servers.find(server => server.shared.provider === mode)?.ca;
    for (const [query, empty, same] of [["empty lookup", true, true], ["32 titles", false, true], ["unique misses", true, false]]) {
      const peers = await cluster.dispatcher.cacheDirectory("adaptive", 1);
      const input = { empty, projected: true, same };
      await writer.open(cache, peers, ca);
      await writer.read(600, 1, input);
      for (const adaptive of [false, true]) {
        await reader.open({ ...cache, adaptive, maxBytes: 0 }, peers, ca);
        const first = await reader.read(same ? 600 : adaptive ? 620 : 610, 1, input);
        assert.equal(first.errors, 0);
        assert.equal(first.shared, same ? 1 : 0);
        // Disjoint ranges within the same limit bucket and with no matching rows.
        const sample = await reader.read(same ? 600 : adaptive ? 800 : 640, 144, input);
        assert.equal(sample.errors, 0);
        if (same) {
          assert.equal(sample.shared + sample.bypasses + sample.samples, 144);
          if (!adaptive) assert.equal(sample.shared, 144);
        } else {
          assert.equal(sample.misses, 144);
          assert.equal(sample.bypasses, adaptive ? 121 : 0);
        }
        autoRows.push({ mode, query, adaptive, us: +sample.us.toFixed(1),
          shared: sample.shared, samples: sample.samples, bypasses: sample.bypasses });
      }
    }
  }
  console.log("Automatic selection, 144 requests per row, receiver local storage disabled.");
  console.table(autoRows);

  const repeated = { projected: true, same: true };
  await reader.open(false);
  await reader.read(500, 8, repeated);
  const direct = await reader.read(500, 144, repeated);
  const slowRows = [], sustained = [];
  const count = 4096;
  // Bracket each sustained run with equal numbers of direct reads, to reduce
  // bias from CPU frequency, garbage collection and the order of the runs.
  async function baseline() {
    await reader.open(false);
    await reader.read(500, 145, repeated);
    return (await reader.read(500, count / 2, repeated)).us;
  }
  for (const [mode, cache] of modes.slice(2)) {
    const ca = servers.find(server => server.shared.provider === mode)?.ca;
    const before = await baseline();
    const directory = await cluster.dispatcher.cacheDirectory("delay", 1);
    await writer.open(cache, directory, ca);
    assert.equal((await writer.read(500, 1, repeated)).errors, 0);
    const delayed = { ...cache, maxBytes: 0 };
    const delay = { ms: 2 };
    if (cache.shared) {
      delayed.shared = { ...cache.shared, url: await delayedEndpoint(cache.shared.url, proxies, delay) };
    } else {
      for (const peer of directory.peers) peer.url = await delayedEndpoint(peer.url, proxies, delay);
    }
    for (const adaptive of [false, true]) {
      await reader.open({ ...delayed, adaptive }, directory, ca);
      const ready = await reader.read(500, 1, repeated);
      assert.equal(ready.shared, 1, JSON.stringify({ mode, adaptive, ready }));
      const sample = await reader.read(500, 144, repeated);
      assert.equal(sample.errors, 0);
      assert.equal(sample.shared + sample.bypasses + sample.samples, 144);
      if (!adaptive) assert.equal(sample.shared, 144);
      slowRows.push({ mode, adaptive, us: +sample.us.toFixed(1), shared: sample.shared,
        samples: sample.samples, bypasses: sample.bypasses });
      if (!adaptive) continue;
      assert.ok(sample.bypasses > 0, mode + " never chose SQLite");
      // Count all network probes in the sustained time. Leave the live
      // connection and cache open across the change in network conditions.
      const steady = await reader.read(500, count, repeated);
      assert.equal(steady.errors + steady.samples, 0);
      assert.ok(steady.probes >= 6);
      assert.equal(steady.shared, steady.probes);
      assert.equal(steady.bypasses + steady.probes, count);
      delay.ms = 0;
      const recovery = await reader.read(500, 1027, repeated);
      assert.equal(recovery.errors, 0);
      assert.ok(recovery.probes >= 1 && recovery.probes <= 3, JSON.stringify({ mode, recovery }));
      const resumed = await reader.read(500, 32, repeated);
      assert.equal(resumed.shared, 32, mode + " failed to resume sharing");
      assert.equal(resumed.probes + resumed.errors, 0);
      const after = await baseline();
      const directUs = (before + after) / 2;
      sustained.push({ mode, directUs: +directUs.toFixed(1), withProbesUs: +steady.us.toFixed(1),
        overheadPct: +(100 * (steady.us / directUs - 1)).toFixed(2), probes: steady.probes,
        bypasses: steady.bypasses, beforeRecovery: recovery.bypasses, recoveryProbes: recovery.probes, resumedHits: resumed.shared });
    }
  }
  console.log("32 titles, 144 reads, 2 ms simulated request delay, no receiver storage. Direct SQLite µs:", +direct.us.toFixed(1));
  console.table(slowRows);
  console.log("After learning, 4096 reads including probes vs 4096 direct reads. Delay removed live, then 1027 recovery reads and 32 verification reads.");
  console.table(sustained);
} finally {
  for (const close of proxies) close();
  await cluster.close();
  for (const server of servers) await server.stop();
}
