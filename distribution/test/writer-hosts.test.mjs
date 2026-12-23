import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";

import { Zelavis, createMemorySystemStore } from "../../packages/zelavis/dist/index.js";
import { nodeAdapter } from "../../packages/zelavis/dist/adapters/node.js";
import { createLocalSqliteSystemStore } from "../../packages/zelavis/dist/adapters/storage/_sqlite-system-store.js";
import { createRemoteProjectAgent } from "../../packages/zelavis/dist/adapters/agent/_remote-project-agent.js";
import { createZelavisClient } from "../../packages/zelavis/dist/sdk/fetch.js";
import { systemStoreLeaseStore } from "../../packages/zelavis/dist/platform/writer-lease-store.js";
import {
  acquireWriter,
  holdWriter,
  promoteFollower,
  renewWriter,
} from "../../packages/zelavis/dist/db/writer-lease.js";
import { StoreError } from "../../packages/zelavis/dist/db/errors.js";

import {
  WriterAuditLedger,
  auditWriterClockSafety,
  preflightWriterHostsLab,
  runWriterHostsLiveMatrix,
  summarizeWriterTrial,
} from "../scripts/qualify-writer-hosts.mjs";
import { EXIT_INVALID } from "../scripts/failover/lab.mjs";

const execFileAsync = promisify(execFile);
const RUNNER_PATH = resolve(new URL("../scripts/qualify-writer-hosts.mjs", import.meta.url).pathname);
const OWNER = { principal: { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] } };
const API = "http://127.0.0.1/zelavis/api/v1/runtime";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failTag = (exit) => (Exit.isFailure(exit)
  ? exit.cause.reasons.map((r) => r.error).find((e) => e !== undefined)?._tag
  : undefined);

async function until(read, accept, what, deadline = 60_000) {
  const end = Date.now() + deadline;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (accept(last)) return last;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}; last: ${JSON.stringify(last)}`);
}

async function generateCert(root, name) {
  const keyFile = join(root, `${name}.key`);
  const certFile = join(root, `${name}.crt`);
  await execFileAsync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyFile, "-out", certFile, "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
  ]);
  return {
    keyFile,
    certFile,
    keyPem: await readFile(keyFile, "utf8"),
    certPem: await readFile(certFile, "utf8"),
  };
}

test("seeded lease protocol: wrong designation, lagging head, renewal racing expiry, paused writer fence, and new partition during outage", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const store = createMemorySystemStore();
    const leases = systemStoreLeaseStore(store);

    // NoWriterLease when absent
    assert.equal(
      failTag(yield* Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-b", ttlMillis: 3000, followerHead: 0 }))),
      "NoWriterLease",
    );

    // Acquire lease for agent-a with designated standby agent-b
    const first = yield* acquireWriter(leases, { partition: "p1", owner: "agent-a", ttlMillis: 3000, standby: "agent-b" });
    assert.equal(first.epoch, 1);
    const renewed = yield* renewWriter(leases, first, { ttlMillis: 3000, acknowledgedHead: 12 });
    assert.equal(renewed.acknowledgedHead, 12);

    // Active lease refused with LeaseStillHeld
    assert.equal(
      failTag(yield* Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-b", ttlMillis: 3000, followerHead: 12 }))),
      "LeaseStillHeld",
    );

    // Advance past expiry
    yield* TestClock.adjust("3100 millis");

    // Wrong designation refused with NotDesignatedStandby
    assert.equal(
      failTag(yield* Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-c", ttlMillis: 3000, followerHead: 20 }))),
      "NotDesignatedStandby",
    );

    // Lagging head refused with FollowerBehind (omitting allowDataLoss)
    assert.equal(
      failTag(yield* Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-b", ttlMillis: 3000, followerHead: 11 }))),
      "FollowerBehind",
    );

    // Partition whose FIRST write landed during a partition (head 0 < required 1) is also refused
    const freshPart = yield* acquireWriter(leases, { partition: "p-new-during-partition", owner: "agent-a", ttlMillis: 3000, standby: "agent-b" });
    yield* renewWriter(leases, freshPart, { ttlMillis: 3000, acknowledgedHead: 1 });
    yield* TestClock.adjust("3100 millis");
    assert.equal(
      failTag(yield* Effect.exit(promoteFollower(leases, { partition: "p-new-during-partition", owner: "agent-b", ttlMillis: 3000, followerHead: 0 }))),
      "FollowerBehind",
    );

    // Concurrent promotion race: exactly one CAS winner
    const [r1, r2] = yield* Effect.all([
      Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-b", ttlMillis: 3000, followerHead: 12, successor: "agent-a" })),
      Effect.exit(promoteFollower(leases, { partition: "p1", owner: "agent-b", ttlMillis: 3000, followerHead: 12, successor: "agent-a" })),
    ], { concurrency: 2 });
    const successes = [r1, r2].filter(Exit.isSuccess);
    assert.equal(successes.length, 1, "exactly one CAS promotion wins");
    assert.equal(successes[0].value.lostPositions, 0);
    assert.equal(successes[0].value.lease.epoch, 2);

    // Seeded race: renewal racing expiry/promotion across 25 deterministic rounds
    for (let round = 0; round < 25; round += 1) {
      const part = `race-${round}`;
      const w = yield* acquireWriter(leases, { partition: part, owner: "agent-a", ttlMillis: 1000, standby: "agent-b" });
      yield* renewWriter(leases, w, { ttlMillis: 1000, acknowledgedHead: round + 1 });
      yield* TestClock.adjust("1000 millis");
      const [ren, prom] = yield* Effect.all([
        Effect.exit(renewWriter(leases, w, { ttlMillis: 1000, acknowledgedHead: round + 2 })),
        Effect.exit(promoteFollower(leases, { partition: part, owner: "agent-b", ttlMillis: 1000, followerHead: round + 1, successor: "agent-a" })),
      ], { concurrency: 2 });
      const current = (yield* leases.read(part))?.lease;
      assert.ok(current);
      if (Exit.isSuccess(prom)) {
        assert.equal(current.owner, "agent-b");
        assert.equal(current.epoch, 2);
        // Old writer renewal after promotion must be fenced
        assert.equal(failTag(yield* Effect.exit(renewWriter(leases, w, { ttlMillis: 1000 }))), "WriterFenced");
      } else {
        assert.equal(Exit.isSuccess(ren), true);
        assert.equal(current.owner, "agent-a");
        assert.equal(current.epoch, 1);
        assert.equal(failTag(prom), "LeaseStillHeld");
      }
    }

    // Freeze old writer across lease expiry: gate MUST refuse fresh write upon resume
    let activeGate;
    let frozen = false;
    const freezableLeases = {
      read: (p) => frozen ? Effect.fail(new StoreError({ op: "lease.read", cause: "process frozen" })) : leases.read(p),
      create: (l) => frozen ? Effect.fail(new StoreError({ op: "lease.create", cause: "process frozen" })) : leases.create(l),
      replace: (o, l) => frozen ? Effect.fail(new StoreError({ op: "lease.replace", cause: "process frozen" })) : leases.replace(o, l),
    };
    const fakeStore = {
      partition: "p-paused",
      guard: (gate) => Effect.sync(() => { activeGate = gate; }),
    };
    const scope = yield* Scope.make();
    const handle = yield* holdWriter({
      leases: freezableLeases,
      store: fakeStore,
      owner: "agent-a",
      ttlMillis: 1000,
      standby: "agent-b",
      releaseOnClose: false,
    }).pipe(Scope.provide(scope));
    assert.equal(yield* handle.writable, true);
    // Simulate frozen writer across lease expiry while standby promotes
    frozen = true;
    yield* TestClock.adjust("1200 millis");
    const promotedDuringFreeze = yield* promoteFollower(leases, {
      partition: "p-paused",
      owner: "agent-b",
      ttlMillis: 1000,
      followerHead: 0,
      successor: "agent-a",
    });
    assert.equal(promotedDuringFreeze.lease.epoch, 2);
    // Writer wakes up and attempts a fresh write before any renewal could land
    frozen = false;
    const gateExit = yield* Effect.exit(activeGate);
    assert.equal(failTag(gateExit), "WriterFenced", "frozen old writer is refused at gate upon resume");
    yield* Scope.close(scope, Exit.void);
  }).pipe(Effect.provide(TestClock.layer())));
});

test("unreachable lease authority produces StoreError, stops unsafe writes, and ledger separates uncertain vs acknowledged outcomes", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const inner = systemStoreLeaseStore(createMemorySystemStore());
    let reachable = true;
    const flakyLeases = {
      read: (p) => reachable ? inner.read(p) : Effect.fail(new StoreError({ op: "lease.read", cause: "network partition" })),
      create: (l) => reachable ? inner.create(l) : Effect.fail(new StoreError({ op: "lease.create", cause: "network partition" })),
      replace: (o, l) => reachable ? inner.replace(o, l) : Effect.fail(new StoreError({ op: "lease.replace", cause: "network partition" })),
    };

    let activeGate;
    const scope = yield* Scope.make();
    const handle = yield* holdWriter({
      leases: flakyLeases,
      store: { partition: "p-net", guard: (g) => Effect.sync(() => { activeGate = g; }) },
      owner: "agent-a",
      ttlMillis: 1000,
      standby: "agent-b",
    }).pipe(Scope.provide(scope));
    assert.equal(yield* handle.writable, true);

    // Cut authority connectivity while writer stays reachable to clients
    reachable = false;
    yield* TestClock.adjust("850 millis");
    const gateExit = yield* Effect.exit(activeGate);
    assert.equal(failTag(gateExit), "WriterFenced", "unreachable lease store fences writer once margin lapses");

    // Verify independent audit ledger separates acknowledged, uncertain, and refused writes
    const ledger = new WriterAuditLedger();
    ledger.recordAck("doc-1", { secret: "payload-1" }, 1);
    ledger.recordUncertain("doc-2", { secret: "payload-2" }, "ack timeout during partition");
    ledger.recordRefused("doc-3", { secret: "payload-3" }, "WriterFenced: lease-expired");

    const verification = ledger.verify(new Map([["doc-1", { secret: "payload-1" }]]));
    assert.equal(verification.ok, true);
    assert.equal(verification.acknowledgedCount, 1);
    assert.equal(verification.uncertainAbsent.length, 1);
    assert.equal(verification.refusedCount, 1);

    // Missing acknowledged write MUST fail verification
    const lostAck = ledger.verify(new Map());
    assert.equal(lostAck.ok, false);
    assert.deepEqual(lostAck.missingAcknowledged, ["doc-1"]);

    // Clock safety audit catches unsafe skew/pause without positive fencing
    assert.equal(auditWriterClockSafety({ ttlMillis: 30_000, maxClockSkewMs: 250, maxInFlightCommitMs: 1_000 }).safe, true);
    assert.equal(auditWriterClockSafety({ ttlMillis: 3_000, maxClockSkewMs: 500, maxInFlightCommitMs: 500, positiveHostFencing: false }).safe, false);
    assert.equal(auditWriterClockSafety({ ttlMillis: 3_000, maxClockSkewMs: 500, maxInFlightCommitMs: 500, positiveHostFencing: true }).safe, true);

    // Log redaction check
    const summary = summarizeWriterTrial({
      ownerBefore: "agent-a",
      epochBefore: 1,
      ownerAfter: "agent-b",
      epochAfter: 2,
      lostPositions: 0,
      note: "token=leak-me-12345 -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    });
    assert.doesNotMatch(JSON.stringify(summary), /leak-me-12345|BEGIN PRIVATE KEY/);

    reachable = true;
    yield* Scope.close(scope, Exit.void);
  }).pipe(Effect.provide(TestClock.layer())));
});

test("remote-to-remote two-promotion failover (A -> B -> A) across two authenticated remote Agents with independent Platform C and Platform restart", { timeout: 240_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zv-writer-hosts-"));
  const saved = Object.fromEntries(["URL", "NODE", "STANDBY", "TTL_MILLIS"].map((key) => [key, process.env[`ZELAVIS_PROJECT_LEASES_${key}`]]));
  let zv;
  let agentA;
  let agentB;
  let systemStore;
  let trust = { keys: [] };

  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const answer = await zv.fetch(new Request(`http://127.0.0.1:${server.address().port}${request.url}`, {
        method: request.method,
        headers: request.headers,
        ...(hasBody ? { body: Buffer.concat(chunks) } : {}),
      }));
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[`ZELAVIS_PROJECT_LEASES_${key}`];
      else process.env[`ZELAVIS_PROJECT_LEASES_${key}`] = value;
    }
    await agentA?.close().catch(() => undefined);
    await agentB?.close().catch(() => undefined);
    await zv?.close().catch(() => undefined);
    systemStore?.close?.();
    server.close();
    await rm(root, { recursive: true, force: true });
  });

  const asOwner = (method, path, body) => zv.fetch(new Request(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), OWNER);
  const json = async (method, path, body) => {
    const answer = await asOwner(method, path, body);
    return { status: answer.status, body: await answer.json().catch(() => undefined) };
  };
  const lease = async () => (await json("GET", "/writer-leases/leased")).body?.lease;

  const certA = await generateCert(root, "agent-a");
  const certB = await generateCert(root, "agent-b");

  const startAgentA = async () => createRemoteProjectAgent({
    dataDirectory: join(root, "node-a"),
    host: "localhost",
    port: 0,
    keyPem: certA.keyPem,
    certPem: certA.certPem,
    trust: () => trust,
    agentId: "agent-a",
    nodeId: "node-a",
  });
  const startAgentB = async () => createRemoteProjectAgent({
    dataDirectory: join(root, "node-b"),
    host: "localhost",
    port: 0,
    keyPem: certB.keyPem,
    certPem: certB.certPem,
    trust: () => trust,
    agentId: "agent-b",
    nodeId: "node-b",
  });

  agentA = await startAgentA();
  agentB = await startAgentB();
  const urlA = agentA.address;
  const urlB = agentB.address;
  const addrA = new URL(urlA);
  const addrB = new URL(urlB);
  // Keep fixed ports across agent restart so Platform's remote node table reconnects to the same pinned agent address.
  const portA = Number(addrA.port);
  const portB = Number(addrB.port);
  const reopenAgentA = () => createRemoteProjectAgent({
    dataDirectory: join(root, "node-a"),
    host: "localhost",
    port: portA,
    keyPem: certA.keyPem,
    certPem: certA.certPem,
    trust: () => trust,
    agentId: "agent-a",
    nodeId: "node-a",
  });
  const reopenAgentB = () => createRemoteProjectAgent({
    dataDirectory: join(root, "node-b"),
    host: "localhost",
    port: portB,
    keyPem: certB.keyPem,
    certPem: certB.certPem,
    trust: () => trust,
    agentId: "agent-b",
    nodeId: "node-b",
  });

  process.env.ZELAVIS_PROJECT_LEASES_URL = `http://127.0.0.1:${server.address().port}/zelavis/api/v1`;
  process.env.ZELAVIS_PROJECT_LEASES_NODE = "node-a";
  process.env.ZELAVIS_PROJECT_LEASES_STANDBY = "node-b";
  process.env.ZELAVIS_PROJECT_LEASES_TTL_MILLIS = "10000";

  const makePlatform = () => new Zelavis({
    adapter: nodeAdapter({
      dataDirectory: join(root, "platform-c"),
      projects: {
        remoteDispatch: {
          localNodeId: "node-c",
          nodes: {
            "node-a": { url: urlA, agentId: "agent-a", caFile: certA.certFile },
            "node-b": { url: urlB, agentId: "agent-b", caFile: certB.certFile },
          },
        },
      },
    }),
  });

  zv = makePlatform();
  assert.equal((await asOwner("GET", "/config")).status, 200);
  systemStore = createLocalSqliteSystemStore({ filename: join(root, "platform-c", "system", "zelavis.sqlite") });
  trust = (await systemStore.get("fabric.agent-trust.v1", "platform")).value;

  // Access control check: unauthorized caller cannot read/write writer leases
  const anonLease = await zv.fetch(new Request(`${API}/writer-leases/leased`), { principal: { id: "anon", type: "anonymous" } });
  assert.ok([401, 403].includes(anonLease.status), "unauthorized writer-lease access must be denied");

  // Create lease-guarded Project on Platform C -> placed on remote Agent A with standby on remote Agent B
  const created = await json("POST", "/projects", { id: "leased", name: "Leased", recipeName: "@zelavis/app", start: true });
  assert.equal(created.status, 201, JSON.stringify(created.body));

  const initialProject = await until(
    async () => (await json("GET", "/projects/leased")).body?.project,
    (p) => p?.placement?.nodeId === "node-a" && p?.standby?.nodeId === "node-b" && p?.standby?.status === "dispatched",
    "writer on remote Agent A and standby on remote Agent B",
  );
  assert.equal(initialProject.placement.nodeId, "node-a");
  assert.equal(initialProject.standby.nodeId, "node-b");

  const firstLease = await until(lease, (v) => v?.owner === "node-a" && v.epoch >= 1, "initial lease on node-a");

  // Stream unique writes tracked by independent audit ledger
  const ledger = new WriterAuditLedger();
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => zv.fetch(new Request(input, init), OWNER),
  });
  await until(async () => {
    try { await client.data("leased").collections.create({ name: "notes" }); return true; } catch { return false; }
  }, Boolean, "collection creation through Gateway to remote Agent A");

  for (let i = 1; i <= 3; i += 1) {
    const id = `a-${i}`;
    const data = { text: `written on remote agent-a #${i}`, seq: i };
    await client.data("leased").documents.insert("notes", { id, data });
    ledger.recordAck(id, data, firstLease.epoch);
  }

  // Wait for standby Agent B to hold all partitions level
  const followers = client.followers("leased");
  await until(async () => {
    const listing = (await followers.partitions()).partitions;
    const behind = [];
    for (const { partition, head } of listing) {
      const held = (await followers.acknowledgments(partition)).followers.find((entry) => entry.name === "node-b");
      if (head > 0 && (held === undefined || held.position < head)) behind.push(partition);
    }
    return { behind, count: listing.length };
  }, (s) => s.behind.length === 0 && s.count > 1, "standby Agent B level on all partitions");

  // First failover (A -> B): stop remote Agent A directly by its scoped handle
  await agentA.close();
  agentA = undefined;

  const promotedB = await until(lease, (v) => v?.owner === "node-b" && v.epoch > firstLease.epoch, "Agent B lease takeover", 60_000);
  assert.ok(promotedB.epoch > firstLease.epoch);
  const movedB = await until(
    async () => (await json("GET", "/projects/leased")).body?.project,
    (p) => p?.placement?.nodeId === "node-b",
    "Platform C placement convergence to Agent B",
    60_000,
  );
  assert.equal(movedB.placement.nodeId, "node-b");

  // Verify all writes from A are readable through Gateway on B
  for (const [id] of ledger.acknowledged) {
    const doc = await until(
      async () => { try { return await client.data("leased").documents.get("notes", id); } catch { return undefined; } },
      (d) => d?.data?.text !== undefined,
      `read ${id} on Agent B`,
    );
    assert.equal(WriterAuditLedger.hashPayload(doc.data), ledger.acknowledged.get(id).hash);
  }

  // Simulate Platform C restart / failover while Agent B is active writer
  server.closeAllConnections();
  await zv.close();
  zv = makePlatform();
  assert.equal((await asOwner("GET", "/config")).status, 200);
  const afterPlatformRestart = await until(
    async () => (await json("GET", "/projects/leased")).body?.project,
    (p) => p?.placement?.nodeId === "node-b",
    "Platform C2 preserves placement on active writer Agent B after restart",
    60_000,
  );
  assert.equal(afterPlatformRestart.placement.nodeId, "node-b");
  const leaseAfterRestart = await until(lease, (v) => v?.owner === "node-b" && v.epoch >= promotedB.epoch, "lease preserved on node-b");
  assert.ok(leaseAfterRestart.epoch >= promotedB.epoch);

  // Restore Agent A so it joins as standby once Platform C2 acquires placement after Platform C1's placement lease expires
  agentA = await reopenAgentA();
  await until(
    async () => (await json("GET", "/projects/leased")).body?.project,
    (p) => p?.placement?.nodeId === "node-b" && !p?.placement?.error && p?.standby?.nodeId === "node-a" && p?.standby?.status === "dispatched",
    "Platform C2 to take over placement on Agent B and dispatch restored Agent A as standby",
    105_000,
  );

  // Write fresh documents on Agent B and wait for standby Agent A to catch up
  for (let i = 1; i <= 2; i += 1) {
    const id = `b-${i}`;
    const data = { text: `written on remote agent-b #${i}`, seq: 10 + i };
    await until(async () => {
      try { await client.data("leased").documents.insert("notes", { id, data }); return true; } catch { return false; }
    }, Boolean, `insert ${id} on Agent B`);
    ledger.recordAck(id, data, leaseAfterRestart.epoch);
  }
  await until(async () => {
    const listing = (await followers.partitions()).partitions;
    const behind = [];
    for (const { partition, head } of listing) {
      const held = (await followers.acknowledgments(partition)).followers.find((entry) => entry.name === "node-a");
      if (head > 0 && (held === undefined || held.position < head)) behind.push(partition);
    }
    return behind.length;
  }, (behind) => behind === 0, "standby Agent A level with Agent B", 90_000);

  // Second failover (B -> A): stop remote Agent B directly by its scoped handle
  const beforeSecond = await lease();
  await agentB.close();
  agentB = undefined;

  const promotedA = await until(lease, (v) => v?.owner === "node-a" && v.epoch > beforeSecond.epoch, "Agent A second failover takeover", 60_000);
  assert.ok(promotedA.epoch > beforeSecond.epoch);
  await until(
    async () => (await json("GET", "/projects/leased")).body?.project,
    (p) => p?.placement?.nodeId === "node-a",
    "Platform C placement convergence back to Agent A",
    60_000,
  );

  // Verify EVERY acknowledged document from both A and B matches exact content
  const observed = new Map();
  for (const [id] of ledger.acknowledged) {
    const doc = await until(
      async () => { try { return await client.data("leased").documents.get("notes", id); } catch { return undefined; } },
      (d) => d?.data?.text !== undefined,
      `read ${id} after second failover`,
      60_000,
    );
    observed.set(id, doc.data);
  }
  const verified = ledger.verify(observed);
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.acknowledgedCount, 5);
  assert.equal(verified.missingAcknowledged.length, 0);

  // Reopen Agent B for clean teardown verification
  agentB = await reopenAgentB();
});

test("CLI --check without ZELAVIS_LAB_FILE exits 2 with redacted JSON; preflight and interrupted live matrix clean up cleanly", async (t) => {
  const env = { ...process.env };
  delete env.ZELAVIS_LAB_FILE;
  let exitCode = 0;
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(process.execPath, [RUNNER_PATH, "--check"], { env, encoding: "utf8" }));
  } catch (error) {
    exitCode = error.code;
    stdout = error.stdout ?? "";
  }
  assert.equal(exitCode, EXIT_INVALID);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.outcome, "blocked");
  assert.equal(parsed.cleanup, "untouched");
  assert.equal(parsed.runtime, "app");

  const stateDir = await mkdtemp(join(tmpdir(), "zv-writer-matrix-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const lab = {
    runId: randomUUID(),
    disposable: true,
    hosts: [
      { id: "agent-a", ssh: "lab-a", machineId: "mid-a", failureDomain: "rack-a" },
      { id: "agent-b", ssh: "lab-b", machineId: "mid-b", failureDomain: "rack-b" },
      { id: "platform-c", ssh: "lab-c", machineId: "mid-c", failureDomain: "rack-c" },
    ],
    distinctFailureDomains: 3,
    sharedPhysicalDomains: false,
  };
  const mockSsh = async (alias, cmd) => {
    if (cmd.includes("/etc/machine-id")) return `mid-${alias.slice(-1)}`;
    if (cmd.includes("NTPSynchronized")) return "yes";
    return "ok";
  };

  const preflight = await preflightWriterHostsLab(lab, { sshRunner: mockSsh });
  assert.equal(preflight.ok, true);

  const steps = [];
  const aborted = await runWriterHostsLiveMatrix(lab, {
    stateDir,
    sshRunner: mockSsh,
    installSignalHandlers: false,
    faultDriver: async (_lab, ctx) => {
      ctx.stopLoad(() => steps.push("stop-writer-load"));
      await ctx.recordFault("cut-replication", "agent-a", () => steps.push("heal-replication"));
      ctx.recheckAuthority(() => { steps.push("recheck-leases"); return true; });
      await ctx.registerResource("temp-project", () => steps.push("remove-project"));
      ctx.abort("SIGTERM");
      throw new Error("interrupted");
    },
  });
  assert.equal(aborted.outcome, "fail");
  assert.equal(aborted.cleanup, "clean");
  assert.deepEqual(steps, ["stop-writer-load", "heal-replication", "recheck-leases", "remove-project"]);
});
