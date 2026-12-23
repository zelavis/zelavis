import assert from "node:assert/strict";
import test from "node:test";
import { Deferred, Effect, Fiber } from "effect";
import { frameReader } from "../dist/adapters/network/_query-cache-stream.js";
import { cacheCosts } from "../dist/db/cache-cost.js";
import { cachedReads, makeQueryCache } from "../dist/db/query-cache.js";
import { MAX_ENVELOPE } from "../dist/db/query-envelope.js";

test("the cost model charges misses, samples all-hit traffic, and rechecks after cooldown", () => {
  const groups = cacheCosts();
  const slow = groups("expensive-network");
  for (let i = 0; i < 24; i++) {
    assert.equal(slow.choose(i), "share");
    slow.hit(0.7);
  }
  for (let i = 0; i < 3; i++) {
    assert.equal(slow.choose(25 + i), "sample");
    slow.releaseSample();
    slow.database(0.1);
  }
  for (let i = 0; i < 128; i++) assert.equal(slow.choose(30 + i), "bypass");
  assert.equal(slow.choose(160), "probe");
  assert.equal(slow.choose(161), "bypass", "only one probe may run");
  slow.finishProbe(162, 0.8);
  for (const count of [256, 512, 1024, 1024]) {
    for (let i = 0; i < count; i++) assert.equal(slow.choose(163), "bypass");
    assert.equal(slow.choose(164), "probe");
    slow.finishProbe(165, 0.8);
  }
  assert.equal(slow.choose(16165), "probe", "the wall clock caps the wait for low traffic");
  slow.finishProbe(16166, 0.14);
  assert.equal(slow.choose(16167), "probe", "confirm the improvement on a warm connection");
  slow.finishProbe(16168, 0.04);
  assert.equal(slow.choose(16169), "share");
  for (let i = 0; i < 24; i++) {
    if (i % 6 === 0) slow.database(4, 0.4);
    else slow.hit(0.2);
  }
  assert.equal(slow.choose(16170), "share", "a faster provider returns to use");
  const warm = groups("profitable");
  warm.hit(25);
  for (let i = 1; i < 24; i++) warm.hit(0.1);
  for (let i = 0; i < 3; i++) assert.equal(warm.choose(0), "sample");
  assert.equal(warm.choose(0), "share", "parallel requests cannot issue unlimited samples");
  for (let i = 0; i < 3; i++) {
    warm.releaseSample();
    warm.database(0.5);
  }
  for (let i = 0; i < 24 * 8; i++) {
    assert.equal(warm.choose(i), "share");
    warm.hit(0.1);
  }
  assert.equal(warm.choose(200), "sample", "a profitable path is eventually remeasured");
  const mixed = groups("large-results");
  for (let i = 0; i < 12; i++) {
    mixed.hit(0.4);
    mixed.database(0.5, 0.6);
  }
  assert.equal(mixed.choose(1), "bypass");
  assert.equal(groups("projected-results").choose(2), "share");
  assert.equal(mixed.choose(2001), "probe");
  mixed.finishProbe(2002);
  assert.equal(mixed.choose(2003), "bypass", "a failed or interrupted probe backs off");
  assert.equal(mixed.choose(6002), "probe");
  mixed.finishProbe(6003, 0.2);
  assert.equal(mixed.choose(6004), "share");
  for (let i = 0; i < 512; i++) groups("group-" + i);
  assert.notEqual(groups("large-results"), mixed);
  assert.equal(groups("x".repeat(1025)), undefined);
});

test("adaptive bypass skips both network calls, keeps local hits and never double-executes a load", async () => {
  for (const adaptive of [true, false]) {
    let calls = 0, gets = 0, puts = 0;
    const cache = makeQueryCache({ adaptive }, {
      get: () => Effect.sync(() => { gets++; return undefined; }),
      put: () => Effect.sync(() => { puts++; }),
    });
    const read = i => Effect.runPromise(cache.read("revision-" + i, value => typeof value === "number",
      Effect.sync(() => { calls++; return i; }), true, undefined, () => "one-family"));
    for (let i = 0; i < 40; i++) assert.equal(await read(i), i);
    assert.equal(await read(39), 39);
    assert.equal(calls, 40);
    assert.equal(gets, adaptive ? 24 : 40);
    assert.equal(puts, gets);
    assert.equal(cache.stats().bypasses, adaptive ? 16 : 0);
    assert.equal(cache.stats().hits, 1);
  }
});

test("a cache stream accepts split headers and payloads and refuses malformed lengths and extra data", () => {
  for (const headerSize of [4, 58]) {
    const data = Buffer.alloc(headerSize + 100, 7);
    data.writeUInt32BE(100);
    const received = [];
    const read = frameReader(headerSize, (header, bytes) => received.push([Buffer.from(header), bytes]), () => assert.fail("valid frame rejected"));
    for (const byte of data) read(Buffer.from([byte]));
    read(data);
    assert.deepEqual(received, Array.from({ length: 2 }, () => [data.subarray(0, headerSize), data.subarray(headerSize)]));
    for (const size of [0, 28, MAX_ENVELOPE + 1, 0xffffffff]) {
      let invalid = 0;
      const frame = Buffer.alloc(headerSize + 1);
      frame.writeUInt32BE(size);
      frameReader(headerSize, () => assert.fail("malformed frame accepted"), () => { invalid++; })(frame);
      assert.equal(invalid, 1);
    }
  }
});

test("unavailable peers do not teach the cache to bypass a recovered server", async () => {
  let available = false;
  const cache = makeQueryCache({ maxBytes: 0 }, {
    get: () => Effect.succeed(available ? "2" : null),
    put: () => Effect.die("cannot publish to an unavailable peer"),
  });
  const read = () => Effect.runPromise(cache.read("key", Number.isInteger, Effect.succeed(2)));
  for (let i = 0; i < 48; i++) assert.equal(await read(), 2);
  available = true;
  assert.equal(await read(), 2);
  assert.equal(cache.stats().sharedHits, 1);
  assert.equal(cache.stats().bypasses, 0);
});

test("a learned bypass skips the revision lookup and switches back on the first faster shared hit", async t => {
  let now = 0, revisions = 0, loads = 0, gets = 0, latency = 5;
  t.mock.method(performance, "now", () => now);
  const store = {
    partition: "one",
    cacheRevision: Effect.sync(() => { revisions++; return "version"; }),
  };
  const cache = makeQueryCache({ maxBytes: 0 }, {
    get: () => Effect.sync(() => { gets++; now += latency; return "[]"; }),
    put: () => Effect.die("unexpected miss"),
  });
  const api = cachedReads(store, cache, {
    findMany: () => Effect.sync(() => { loads++; now += 1; return []; }),
  });
  const read = () => Effect.runPromise(api.findMany({ collection: "posts", limit: 50 }));
  for (let i = 0; i < 27; i++) await read();
  assert.equal(gets, 24);
  assert.equal(loads, 3);
  await read();
  const before = revisions;
  for (let i = 0; i < 127; i++) await read();
  assert.equal(revisions, before);
  assert.equal(cache.stats().bypasses, 128);
  assert.equal(loads, 131);
  await read();
  assert.equal(cache.stats().probes, 1);
  assert.equal(gets, 25);
  for (let i = 0; i < 256; i++) await read();
  assert.equal(gets, 25);
  latency = 0.25;
  for (let i = 0; i < 32; i++) await read();
  assert.equal(cache.stats().probes, 2);
  assert.equal(gets, 57);
  assert.equal(cache.stats().sharedHits, 57);
  assert.equal(revisions, before + 33);
  assert.equal(loads, 387);
});

test("concurrent callers bypass an outstanding probe and interruption releases its slot", () =>
  Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    let calls = 0;
    const started = Deferred.makeUnsafe();
    const cache = makeQueryCache({ maxBytes: 0 }, {
      get: () => ++calls === 25 ? Effect.andThen(Deferred.succeed(started, undefined), Effect.never) : Effect.succeed(undefined),
      put: () => Effect.void,
    });
    const read = key => cache.read(key, Number.isInteger, Effect.succeed(42), true, undefined, () => "one-shape");
    for (let i = 0; i < 24 + 128; i++) yield* read("one");
    const probing = yield* Effect.forkScoped(read("one"));
    yield* Deferred.await(started);
    assert.equal(yield* read("two"), 42);
    assert.equal(calls, 25);
    yield* Fiber.interrupt(probing);
    for (let i = 0; i < 256; i++) yield* read("one");
    assert.equal(calls, 25);
    assert.equal(yield* read("one"), 42);
    assert.equal(calls, 26);
    assert.equal(cache.stats().probes, 2);
  }))));

test("a faster database keeps priority after a transient improvement and the backoff is bounded", () => {
  const window = cacheCosts()("fluctuating");
  for (let i = 0; i < 21; i++) window.hit(10);
  for (let i = 0; i < 3; i++) window.database(1, 0.1);
  assert.equal(window.choose(0), "bypass");
  assert.equal(window.choose(2000), "probe");
  window.finishProbe(2001, 4);
  for (let i = 0; i < 2; i++) {
    assert.equal(window.choose(2002), "probe");
    window.finishProbe(2002, 2);
  }
  assert.equal(window.choose(2003), "bypass");
  assert.equal(window.choose(6002), "probe");
  window.finishProbe(6003, 0.5);
  assert.equal(window.choose(6004), "share");
  for (let i = 0; i < 24; i++) window.hit(9);
  for (let i = 0; i < 128; i++) assert.equal(window.choose(6010), "bypass");
  assert.equal(window.choose(6011), "probe", "recovery reset backoff to the initial 128");
});
