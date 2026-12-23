import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createHttpPoolAuthority } from "../dist/platform/http-pool-authority.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { createHttpPoolPeer, createHttpPoolWitness } from "../dist/adapters/network/_http-pool-witness.js";
import { createMemorySystemStore } from "../dist/system-store.js";
import { createInMemoryDomainBindingStore } from "../dist/domain-binding.js";

const projectId = "web";
const artifact = "a".repeat(64);
const lock = "b".repeat(64);
function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), "zv-witness-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("durable HTTP authority survives restart, rejects foreign deployments and fences outstanding ingress before promotion", async t => {
  const filename = join(workspace(t), "state.sqlite");
  let time = 1700000000000;
  let store;
  const open = () => {
    store = createLocalSqliteSystemStore({ filename });
    return createHttpPoolAuthority({ store, projectId, artifact, nodes: ["a", "b"], now: () => time });
  };
  let witness = open();
  t.after(() => store.close());
  const call = (node, method, epoch, extra) => witness.command(node,
    { method, projectId, lock, artifact, session: node + "-session", epoch, ...extra });
  await assert.rejects(call("a", "acquire", 0));
  await assert.rejects(call("c", "join"));
  await assert.rejects(call("a", "join", 0, { projectId: "other" }));
  await assert.rejects(call("b", "join", 0, { artifact: "e".repeat(64) }));
  assert.equal(await call("a", "join"), true);
  await assert.rejects(call("b", "join", 0, { lock: "c".repeat(64) }));
  assert.equal(await call("b", "join"), true);
  assert.equal((await call("a", "acquire", 0)).granted, true);
  assert.equal(await call("b", "validate", 1, { session: "a-session", nodeId: "a" }), false);
  store.close();
  witness = open();
  assert.equal((await witness.current()).epoch, 1);
  assert.equal((await call("b", "acquire", 1)).reason, "owned");
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const pending = witness.route(async (claim, signal) => {
    assert.equal(claim.nodeId, "a");
    started.resolve(signal);
    return reply.promise;
  });
  const fence = await started.promise;
  time += 60001;
  await assert.rejects(witness.route(assert.fail));
  const attempts = await Promise.all([call("b", "acquire", 1), call("a", "acquire", 1)]);
  assert.deepEqual(attempts.map(result => result.granted), [true, false]);
  assert.equal(fence.aborted, true);
  reply.resolve("late reply");
  await assert.rejects(pending);
  assert.equal((await call("a", "renew", 1)).granted, false);
  assert.equal((await call("a", "release", 1)).granted, false);
  assert.equal(await witness.route(async claim => claim.epoch), 2);
  await witness.setEnabled(false);
  store.close();
  witness = open();
  await assert.rejects(witness.route(assert.fail));
  await assert.rejects(call("a", "join"));
  await witness.setEnabled(true);
  assert.equal(await call("b", "validate", 2), false);
  assert.equal((await call("a", "acquire", 2)).placement.epoch, 3);
});

test("witness needs explicit first initialization, exclusive ownership, distinct certificates and verified public domains", async t => {
  const root = workspace(t);
  const credentials = name => {
    const key = join(root, name);
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-days", "1", "-subj", "/CN=" + name, "-addext", "subjectAltName=DNS:zelavis-pool.internal",
      "-keyout", key, "-out", key + ".crt"], { stdio: "ignore" });
    return { cert: readFileSync(key + ".crt", "utf8"), key: readFileSync(key, "utf8") };
  };
  const identity = credentials("witness"), a = credentials("a"), b = credentials("b");
  const peers = { a: { cert: a.cert, origin: "https://127.0.0.1:2344" }, b: { cert: b.cert, origin: "https://127.0.0.1:2345" } };
  const domainBindings = createInMemoryDomainBindingStore([
    { host: "web.test", projectId, verifiedAt: new Date().toISOString() },
    { host: "pending.test", projectId },
    { host: "other.test", projectId: "other", verifiedAt: new Date().toISOString() },
  ]);
  const options = { projectId, artifact, directory: join(root, "store"), identity, peers, domainBindings };
  await assert.rejects(createHttpPoolWitness(options));
  await assert.rejects(createHttpPoolWitness({ ...options, initialize: true, peers: { a: peers.a, b: peers.a } }));
  const first = await createHttpPoolWitness({ ...options, initialize: true });
  await assert.rejects(createHttpPoolWitness(options), /reserved/);
  for (const host of ["other.test", "pending.test", "unknown.test"]) {
    assert.equal((await first.forward(new Request("https://" + host))).status, 404);
  }
  assert.equal((await first.forward(new Request("https://web.test"))).status, 503);
  await first.close();
  await assert.rejects(createHttpPoolWitness({ ...options, projectId: "other" }));
  const second = await createHttpPoolWitness(options);
  await second.close();
  const store = createMemorySystemStore();
  const peer = createHttpPoolPeer({ store, identity: a, nodeId: "a", projectId, witness: { cert: identity.cert, origin: "https://127.0.0.1:2346" },
    localPoolUrl: assert.fail, observeTraffic: assert.fail });
  await store.set("projects", projectId, { id: projectId, name: "test", kind: "zelavis", runtimeKind: "native",
    runtime: { status: "stopped" }, isolationMode: "container", capabilities: { statelessRuntimeReplicas: true, persistentFilesystem: false, managedDatabase: false },
    recipe: { name: "web", specifier: "web", title: "Test", version: "1", runtimeKinds: ["native"],
      install: { driver: "oci", method: "test", image: "web@sha256:" + artifact, software: "1", requires: [], persistent: true } } });
  await assert.rejects(peer.follow(), /Invalid HTTP pool/);
});

test("Fabric fits 1000 ten-millicore slots exactly and reports the shortfall after losing one node", async () => {
  const { planFabricProjectPlacements } = await import("../dist/core/fabric/index.js");
  const nodes = Array.from({ length: 10 }, (_, index) => ({
    id: "worker-" + index, roles: ["worker"], status: "ready", labels: { ["zelavis.http." + artifact]: "ready" },
    capacity: { cpuCores: 1, memoryBytes: 1600 * 1048576 },
  }));
  const request = {
    identity: { workloadId: projectId }, projectKind: "web",
    capabilities: { statelessRuntimeReplicas: true }, httpPool: { coordinator: nodes[0].id, artifact },
    resources: { cpuCores: 0.01, memoryBytes: 16 * 1048576 }, replicaPolicy: { mode: "fixed", replicas: 1000 },
  };
  const full = planFabricProjectPlacements(nodes, [request]);
  assert.equal(full.replicas.length, 1000);
  assert.equal(full.replicas[0].runtimeNodeId, nodes[0].id);
  assert.equal(full.replicas.at(-1).replicaIndex, 999);
  nodes[9].status = "unavailable";
  const reduced = planFabricProjectPlacements(nodes, [request]);
  assert.equal(reduced.replicas.length, 900);
  assert.equal(reduced.unplaced.length, 100);
  assert.deepEqual(reduced.replicas.filter(r => r.runtimeNodeId === nodes[9].id), []);
});

test("three ingresses share the epoch, fence delayed replies and fail closed on minority reads", async () => {
  const { createHttpPoolQuorum } = await import("../dist/platform/http-pool-quorum.js");
  let state = { revision: "0", live: false }, available = true;
  let beforeWrite;
  const quorum = {
    async read() {
      if (!available) throw Error("no majority");
      return structuredClone(state);
    },
    async commit(previous, value, live) {
      beforeWrite?.();
      if (!available || previous.revision !== state.revision || previous.live !== state.live) return false;
      state = { revision: String(+state.revision + 1), value: JSON.parse(JSON.stringify(value)), live };
      return true;
    },
  };
  const open = (initialize = false, binding = "e".repeat(64)) => createHttpPoolQuorum({
    projectId, artifact, binding, nodes: ["a", "b"], quorum, initialize,
  });
  await assert.rejects(open());
  const a = await open(true), b = await open(), c = await open();
  await assert.rejects(open(true, "f".repeat(64)));
  const call = (server, node, method, epoch, extra) => server.command(node,
    { method, projectId, artifact, lock, session: node + "-session", epoch, ...extra });
  await call(a, "a", "join");
  await assert.rejects(call(b, "b", "join", 0, { lock: "c".repeat(64) }));
  await call(b, "b", "join");
  const results = await Promise.all([call(a, "a", "acquire", 0), call(b, "b", "acquire", 0)]);
  assert.equal(results.filter(r => r.granted).length, 1);
  const old = (await c.current()).nodeId, next = old === "a" ? "b" : "a";
  const started = Promise.withResolvers(), complete = Promise.withResolvers();
  const response = c.route(async () => { started.resolve(); return complete.promise; });
  await started.promise;
  assert.equal((await call(b, next, "acquire", 1)).reason, "owned");
  beforeWrite = () => { state.live = false; };
  assert.equal((await call(a, old, "renew", 1)).granted, false);
  beforeWrite = undefined;
  assert.equal((await c.current()).state, "released");
  await assert.rejects(c.route(assert.fail));
  assert.equal((await call(b, next, "acquire", 1)).placement.epoch, 2);
  complete.resolve("late");
  await assert.rejects(response);
  assert.equal((await call(a, old, "release", 1)).granted, false);
  assert.equal(await c.route(async owner => owner.nodeId), next);
  available = false;
  await assert.rejects(c.route(assert.fail));
  await assert.rejects(call(b, next, "renew", 2));
  available = true;
  await a.setEnabled(false);
  await assert.rejects(c.route(assert.fail));
  await assert.rejects(call(b, next, "acquire", 2));
  await b.setEnabled(true);
  assert.equal((await call(a, old, "acquire", 2)).placement.epoch, 3);
  assert.equal((await (await open()).current()).epoch, 3);
});

test("short lease choices are restricted to replicated HTTP deployments", async () => {
  const { httpPoolLeaseMs } = await import("../dist/platform/http-pool-quorum.js");
  assert.equal(httpPoolLeaseMs(), 3000);
  for (const ms of [2000, 3000, 5000, 10000]) assert.equal(httpPoolLeaseMs(ms), ms);
  for (const ms of [0, 10, 1000, 2500, 60000, NaN, "2000", null]) assert.throws(() => httpPoolLeaseMs(ms));
});
