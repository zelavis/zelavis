import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect } from "effect";
import { signCachePermit } from "../dist/core/agent/app-shard-grant.js";
import { documentsFor } from "../dist/db/documents.js";
import { makeRemoteKvEngine } from "../dist/db/engines/remote-kv.js";
import { openShardOverKv } from "../dist/db/kv-store.js";
import { makeShardHttp } from "../dist/db/engines/remote-shard-http.js";
import { cacheStream } from "../dist/adapters/network/_query-cache-stream.js";
import { createCacheStorage } from "../dist/adapters/agent/_query-cache.js";
import { cacheCluster } from "../scripts/cache-cluster.mjs";
import { binary, cacheServer } from "../scripts/cache-server.mjs";

test("native cache shares results across processes, isolates scopes and recovers after a peer crash", { timeout: 90000 }, async t => {
  const cluster = await cacheCluster();
  t.after(cluster.close);
  const { dispatcher, agents, readers: [a, b], destinations } = cluster;
  assert.equal(new Set([a.pid, b.pid, ...Array.from(agents.values(), peer => peer.pid)]).size, 4);
  const directory = await dispatcher.cacheDirectory("catalog", 1);
  assert.equal(directory.peers.length, 2);
  await a.open(undefined, directory);
  await b.open(undefined, { ...directory, peers: [...directory.peers].reverse() });
  assert.equal((await a.read(0, 24)).misses, 24);
  assert.equal((await b.read(0, 24)).shared, 24);
  assert.equal((await b.read(0, 24)).hits, 24);
  await a.read(0, 1, { size: 2 });
  assert.equal((await b.read(0, 1, { size: 2 })).misses, 1);
  for (const other of [await dispatcher.cacheDirectory("other", 1), await dispatcher.cacheDirectory("catalog", 2)]) {
    await b.open(undefined, other);
    assert.equal((await b.read(0)).shared, 0);
  }
  const peer = directory.peers[0];
  let trust = cluster.trust;
  const storage = createCacheStorage({ nodeId: peer.nodeId, agentId: destinations[peer.nodeId].agentId, trust: () => trust });
  const put = { op: "put", token: peer.token, id: "zv:q:1:" + "A".repeat(43), value: Buffer.alloc(48), ttl: 30 };
  const serve = async body => {
    const handle = await Effect.runPromise(storage.authorize(body.token));
    return handle ? handle(body) : { status: 401 };
  };
  const existing = await Effect.runPromise(storage.authorize(put.token));
  assert.equal((await serve(put)).status, 200);
  const frame = (await serve({ ...put, op: "get" })).frame;
  assert.equal(frame.readUInt32BE(), put.value.length);
  assert.deepEqual(frame.subarray(4), put.value);
  trust = { ...trust, revokedKeyIds: [cluster.keyId] };
  assert.equal(existing(put).status, 401);
  assert.equal((await serve(put)).status, 401);
  trust = cluster.trust;
  assert.equal((await serve({ ...put, ttl: 0 })).status, 400);
  assert.equal((await serve({ ...put, token: directory.peers[1].token })).status, 401);
  assert.equal((await serve({ ...put, token: "bogus" })).status, 401);
  const expired = await signCachePermit(cluster.privateKey, "entries", {
    keyId: cluster.keyId, nodeId: peer.nodeId, agentId: destinations[peer.nodeId].agentId,
    digest: "A".repeat(43), issuedAt: Date.now() - 1500, expiresAt: Date.now() - 1000,
  });
  assert.equal((await serve({ ...put, token: expired })).status, 401);
  assert.equal((await serve({ ...put, value: Buffer.alloc(300_000) })).status, 400);
  await sleep(40);
  assert.equal((await serve({ ...put, op: "get" })).frame, undefined);
  const transport = makeShardHttp(peer, "/v1/shards/kv", 2000);
  try {
    const reply = await Effect.runPromise(transport.post("test", JSON.stringify({ access: peer.token, protocol: 1, op: "get", key: "AA" })));
    assert.equal(reply.status, 401);
  } finally { await Effect.runPromise(transport.close); }

  // Force the ring on every lookup so the recovery counts are independent of timing.
  await a.open({ maxBytes: 0, adaptive: false }, directory);
  await b.open({ maxBytes: 0, adaptive: false }, directory);
  await agents.get("peer-1").stop(true);
  const partial = await a.read(0, 24);
  assert.ok(partial.shared > 0 && partial.misses > 0);
  assert.ok(partial.errors > 0);
  await cluster.start("peer-1");
  await sleep(1100);
  const recovered = await a.read(0, 24);
  assert.equal(recovered.errors, 0);
  assert.equal(recovered.misses, partial.misses);
  assert.equal((await b.read(0, 24)).shared, 24);
  await b.call({ action: "write", options: { title: "changed" } });
  assert.equal((await b.read(0, 1, { options: { title: "changed" } })).misses, 1);
  assert.equal((await a.read(0)).title, "seed");
});

test("a persistent stream isolates concurrent reads, drops late replies and enforces live revocation", { timeout: 60000 }, async t => {
  const cluster = await cacheCluster();
  t.after(cluster.close);
  const [peer] = (await cluster.dispatcher.cacheDirectory("catalog", 1)).peers;
  const agent = cluster.agents.get(peer.nodeId);
  const stream = cacheStream(peer);
  const keys = ["B", "C"].map(letter => "zv:q:1:" + letter.repeat(43));
  const values = [Buffer.alloc(64, 1), Buffer.alloc(140_000, 2)];
  const read = i => Effect.runPromise(stream.exchange(keys[i]).pipe(Effect.timeout(3000)));
  try {
    for (const [i, id] of keys.entries()) await Effect.runPromise(stream.exchange(id, values[i], 30_000));
    const indices = [0, 1, 0, 1, 1, 0];
    assert.deepEqual(await Promise.all(indices.map(read)), indices.map(i => values[i]));
    if (process.platform !== "win32") {
      process.kill(agent.pid, "SIGSTOP");
      try {
        await assert.rejects(Effect.runPromise(stream.exchange(keys[0]).pipe(Effect.timeout(40))), /Timeout/);
      } finally { process.kill(agent.pid, "SIGCONT"); }
      assert.deepEqual(await read(1), values[1]);
    }
    await agent.call({ action: "trust", options: { ...cluster.trust, revokedKeyIds: [cluster.keyId] } });
    await assert.rejects(read(0));
    await agent.call({ action: "trust", options: cluster.trust });
    assert.deepEqual(await read(0), values[0]);
  } finally { await Effect.runPromise(stream.close); }
});

for (const provider of ["redis", "valkey"]) {
  test(provider + " resumes sharing after an unresponsive provider recovers", { skip: !binary(provider), timeout: 90000 }, async t => {
    const server = await cacheServer(provider);
    t.after(server.stop);
    const cluster = await cacheCluster();
    t.after(cluster.close);
    const [a, b] = cluster.readers;
    for (const reader of [a,b]) await reader.open({ maxBytes: 0, shared: { ...server.shared, timeoutMs: 300 } });
    await a.read(0);
    assert.equal((await b.read(0)).shared, 1);
    await server.control.sendCommand(["CLIENT", "PAUSE", "800", "ALL"]);
    assert.equal((await a.read(1)).errors, 1);
    await sleep(1200);
    assert.equal((await a.read(1)).misses, 1);
    assert.equal((await b.read(1)).shared, 1);
  });
}

test("the Platform delivers peers with a committed grant and a cold shard Agent reuses the other Node's entry", { timeout: 60000 }, async t => {
  const cluster = await cacheCluster();
  t.after(cluster.close);
  const { dispatcher, agents } = cluster;
  const target = { nodeId: "peer-1", projectId: "p", incarnation: "i", shardId: "s1", epoch: 1 };
  const grant = state => dispatcher.deliverAppShardGrant({ ...target, state, durability: "crash" });
  await grant("preparing");
  await grant("committed");
  const { token, destination } = await dispatcher.authorizeAppShardAccess(target);
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const access = { current: Effect.succeed(token), renew: Effect.succeed(token) };
    const writer = yield* openShardOverKv("s1", yield* makeRemoteKvEngine({ destination, access }));
    const docs = documentsFor(writer.partition("tenant"), "tenant");
    yield* docs.createCollection({ name: "posts" });
    yield* docs.insert({ collection: "posts", id: "1", data: { title: "remote" } });
  })));
  const read = async () => {
    const http = makeShardHttp(destination, "/v1/shards/reads", 5000);
    try {
      const answer = await Effect.runPromise(http.post("read", JSON.stringify({
        protocol: 1, partition: "tenant", access: token, routedBy: 1, op: "documents.findMany", input: { collection: "posts" },
      })));
      assert.equal(answer.body.value[0].data.title, "remote");
      return agents.get("peer-1").call({ action: "stats" });
    } finally { await Effect.runPromise(http.close); }
  };
  assert.equal((await read()).misses, 1);
  await agents.get("peer-1").stop();
  await cluster.start("peer-1");
  await grant("committed");
  assert.equal((await read()).sharedHits, 1);
});
