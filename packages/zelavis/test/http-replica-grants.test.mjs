import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { Effect } from "effect";
import { createReplicaHost } from "../dist/adapters/agent/_http-replica-host.js";
import { createMemorySystemStore } from "../dist/system-store.js";

test("worker grants survive restart, reject stale renewals and retire on expiry", async t => {
  const server = createServer((_, response) => response.end("ok")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const store = createMemorySystemStore();
  const calls = [];
  const digest = "f".repeat(64);
  const worker = {
    artifacts: [digest],
    execute: async (_, args) => {
      calls.push(args.action);
      return { running: true, port: server.address().port };
    },
  };
  let agent = createReplicaHost(store, worker);
  const run = (action, issued = Date.now(), extra = {}) => Effect.runPromise(agent.dispatch(
    { projectId: "demo", issuedAt: issued, expiresAt: issued + 30000 },
    JSON.stringify({ operation: "zelavis.docker-project", args: {
      project: "demo", slot: "1", network: "bridge", image: "demo@sha256:" + digest,
      storage: "none", action, ...extra,
    } }),
  ));
  for (const slot of ["0", "00", "01", "-1", "1000"]) await assert.rejects(run("start", Date.now(), { slot }));
  await assert.rejects(run("start", Date.now(), { storage: "resume" }));
  await assert.rejects(run("start", Date.now(), { project: "other" }));
  assert.deepEqual(calls, []);
  const initial = Date.now();
  assert.ok((await run("start")).running);
  t.mock.timers.tick(15000);
  await run("renew");
  await assert.rejects(run("renew", initial));
  await assert.rejects(run("stop", initial));
  agent.close();
  agent = createReplicaHost(store, worker);
  t.mock.timers.tick(46000);
  await Effect.runPromise(agent.sweep());
  assert.equal((await run("status")).running, true);
  t.mock.timers.tick(15000);
  assert.equal((await run("status")).running, false);
  await assert.rejects(run("renew"));
  await Effect.runPromise(agent.sweep());
  await Effect.runPromise(agent.sweep());
  assert.deepEqual(calls, ["start", "status", "status", "stop"]);
  agent.close();
});

test("coordinator closes existing streams and refuses new traffic when the witness is lost", { timeout: 10000 }, async t => {
  const { openLocalHttpPool } = await import("../dist/adapters/network/_local-http-pool.js");
  const { createConnection, createServer } = await import("node:net");
  let live = true;
  let accepted = 0;
  const server = createServer(socket => {
    accepted++;
    socket.write("ready");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  t.mock.timers.enable({ apis: ["setInterval"] });
  const pool = await Effect.runPromise(openLocalHttpPool(0, async () => {
    if (!live) throw Error("witness offline");
    return true;
  }));
  t.after(() => pool.close());
  pool.publish(new Map([[0, { port: server.address().port }]]));
  const connect = () => createConnection(Number(new URL(pool.url).port), "127.0.0.1");
  const first = connect();
  assert.equal(String((await once(first, "data"))[0]), "ready");
  const closed = once(first, "close");
  live = false;
  t.mock.timers.tick(5000);
  await closed;
  await once(connect(), "close");
  assert.equal(accepted, 1);
});
