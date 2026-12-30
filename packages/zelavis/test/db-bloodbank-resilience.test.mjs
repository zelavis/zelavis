import test from "node:test";
import assert from "node:assert/strict";
import { Effect, Exit, Scope } from "effect";
import { openTemporaryDatabase } from "./_database.mjs";
import {
  awaitSessionToken,
  formatSessionToken,
  handoverWriter,
  holdWriter,
  memoryLeaseStore,
  parseSessionToken,
  replicaRetryDelayMillis,
  sessionTokenFromStats,
} from "../dist/db/index.js";

test("handoverWriter and holdWriter.handover transfer a live lease immediately without waiting for TTL expiry", async () => {
  const leases = memoryLeaseStore();
  let guardFn = undefined;
  const store = {
    partition: "app",
    guard: (fn) => Effect.sync(() => { guardFn = fn; }),
  };

  const scope = Effect.runSync(Scope.make());
  try {
    const handle = await Effect.runPromise(holdWriter({
      leases,
      store,
      owner: "node-a",
      ttlMillis: 10_000,
      standby: "node-b",
      endpoint: "https://node-a.local",
    }).pipe(Effect.provideService(Scope.Scope, scope)));

    assert.equal(await Effect.runPromise(handle.writable), true);

    // Wrong standby is refused without modifying lease.
    const wrongExit = await Effect.runPromise(Effect.exit(handoverWriter(leases, await Effect.runPromise(handle.lease), {
      to: "node-c",
      ttlMillis: 10_000,
      followerHead: 10,
    })));
    assert.equal(Exit.isFailure(wrongExit), true);
    assert.match(String(wrongExit.cause), /NotDesignatedStandby/);

    // Lagging standby is refused without losing acknowledged writes.
    const lagExit = await Effect.runPromise(Effect.exit(handoverWriter(leases, { ...(await Effect.runPromise(handle.lease)), acknowledgedHead: 5 }, {
      to: "node-b",
      ttlMillis: 10_000,
      followerHead: 4,
    })));
    assert.equal(Exit.isFailure(lagExit), true);
    assert.match(String(lagExit.cause), /FollowerBehind/);

    // Cooperative handover transfers epoch 1 -> 2 immediately and fences node-a at once.
    const started = performance.now();
    const transferred = await Effect.runPromise(handle.handover({
      to: "node-b",
      followerHead: 5,
      endpoint: "https://node-b.local",
      successor: "node-a",
    }));
    const elapsedMs = performance.now() - started;

    assert.equal(transferred.owner, "node-b");
    assert.equal(transferred.epoch, 2);
    assert.equal(transferred.standby, "node-a");
    assert.equal(transferred.endpoint, "https://node-b.local");
    assert.ok(elapsedMs < 1000, `expected sub-second handover, got ${elapsedMs}ms`);

    // Old writer's gate immediately refuses writes with WriterFenced.
    assert.equal(await Effect.runPromise(handle.writable), false);
    assert.ok(guardFn);
    const fencedExit = await Effect.runPromise(Effect.exit(guardFn));
    assert.equal(Exit.isFailure(fencedExit), true);
    assert.match(String(fencedExit.cause), /WriterFenced/);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

test("SessionToken round-trips, validates malformed strings, and enforces replica read-your-writes & incarnation safety", async (t) => {
  const token = { partition: "app", incarnation: "inc-42", head: 17 };
  const wire = formatSessionToken(token);
  assert.ok(wire.startsWith("zvst1:"));
  assert.deepEqual(parseSessionToken(wire), token);

  assert.equal(parseSessionToken(""), undefined);
  assert.equal(parseSessionToken("bad-prefix"), undefined);
  assert.equal(parseSessionToken("zvst1:!!!"), undefined);
  assert.equal(parseSessionToken("zvst1:" + Buffer.from(JSON.stringify({ p: "app", i: "inc", h: -1 })).toString("base64url")), undefined);

  // Immediately satisfied when replica is at or ahead of token.head.
  const immediate = await Effect.runPromise(awaitSessionToken({
    stats: Effect.succeed({ incarnation: "inc-42", head: 17 }),
    token,
    timeoutMillis: 500,
  }));
  assert.equal(immediate.head, 17);

  // Waits cleanly while replica catches up asynchronously.
  let replicaHead = 15;
  setTimeout(() => { replicaHead = 18; }, 40);
  const caughtUp = await Effect.runPromise(awaitSessionToken({
    stats: Effect.sync(() => ({ incarnation: "inc-42", head: replicaHead })),
    token,
    timeoutMillis: 1_000,
    pollMillis: 10,
  }));
  assert.equal(caughtUp.head, 18);

  // Fails with FollowerBehind if replica never reaches token.head before timeout.
  const behindExit = await Effect.runPromise(Effect.exit(awaitSessionToken({
    stats: Effect.succeed({ incarnation: "inc-42", head: 10 }),
    token,
    timeoutMillis: 30,
    pollMillis: 10,
  })));
  assert.equal(Exit.isFailure(behindExit), true);
  assert.match(String(behindExit.cause), /FollowerBehind/);

  // Fails with CursorFromAnotherLife if replica holds a different incarnation.
  const otherLifeExit = await Effect.runPromise(Effect.exit(awaitSessionToken({
    stats: Effect.succeed({ incarnation: "inc-99", head: 100 }),
    token,
    timeoutMillis: 500,
  })));
  assert.equal(Exit.isFailure(otherLifeExit), true);
  assert.match(String(otherLifeExit.cause), /CursorFromAnotherLife/);

  // Works directly with a real database partition's stats.
  const { database: db } = await openTemporaryDatabase(t);
  const tenant = db.forTenant("app");
  await Effect.runPromise(tenant.documents.createCollection({ name: "players" }));
  await Effect.runPromise(tenant.documents.insert({ collection: "players", data: { name: "Nova" } }));
  const stats = await Effect.runPromise(db.maintenance.status);
  assert.ok(stats.length > 0);
  assert.equal(sessionTokenFromStats("app", { head: 0, incarnation: undefined }), undefined);
  assert.deepEqual(sessionTokenFromStats("app", { head: 3, incarnation: "abc" }), { partition: "app", incarnation: "abc", head: 3 });
});

test("replicaRetryDelayMillis applies bounded exponential backoff (5s -> 10s -> 20s -> 30s cap)", () => {
  assert.equal(replicaRetryDelayMillis(0), 5_000);
  assert.equal(replicaRetryDelayMillis(1), 10_000);
  assert.equal(replicaRetryDelayMillis(2), 20_000);
  assert.equal(replicaRetryDelayMillis(3), 30_000);
  assert.equal(replicaRetryDelayMillis(10), 30_000);
});
