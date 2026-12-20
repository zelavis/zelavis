import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { Effect } from "effect";
import { createMemorySystemStore, createProjectManager } from "../dist/index.js";
import { lowestTrafficHour, trafficHour } from "../dist/isolation/firecracker/migration-policy.js";
import { capturePortableProject, checkPortableProject, restorePortableProject } from "../dist/adapters/firecracker/_project-snapshot.js";

const DAY = Date.UTC(2026, 11, 10);
const HOUR = 3_600_000;
const POLICY = { enabled: true, window: { startHourUtc: 2, endHourUtc: 5 } };

test("only fully observed approved UTC hours compete for the lowest traffic window", () => {
  const examples = [2, 3, 4].map((hour, index) => ({ hour: trafficHour(DAY - 24 * HOUR + hour * HOUR), requests: [120, 25, 45][index] }));
  assert.equal(lowestTrafficHour(POLICY, examples.slice(1), DAY + 3 * HOUR), undefined);
  assert.equal(lowestTrafficHour(POLICY, examples, DAY + 3 * HOUR), 3);
  assert.equal(lowestTrafficHour(POLICY, examples, DAY + 8 * 24 * HOUR), undefined);
  const midnight = { enabled: true, window: { startHourUtc: 23, endHourUtc: 1 } };
  assert.equal(lowestTrafficHour(midnight, [{ hour: trafficHour(DAY - HOUR), requests: 9 }, { hour: trafficHour(DAY), requests: 1 }], DAY + 4 * HOUR), 0);
});

async function eventually(predicate) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return;
    await sleep(5);
  }
  assert.fail("Timed out waiting for the Firecracker migration transition.");
}

async function fixture(t) {
  const backingStore = createMemorySystemStore();
  let loseCommitReply = false;
  let onTrafficRead;
  const store = { ...backingStore, async get(namespace, key) {
    const value = await backingStore.get(namespace, key);
    if (namespace === "project-firecracker-traffic" && onTrafficRead) await onTrafficRead();
    return value;
  }, async set(namespace, key, value) {
    const result = await backingStore.set(namespace, key, value);
    if (namespace === "projects" && value.firecrackerMigration?.status === "migrated" && loseCommitReply) {
      loseCommitReply = false;
      throw new Error("Lost Project commit acknowledgment");
    }
    return result;
  } };
  const calls = [];
  const running = new Set();
  const guests = new Set();
  const address = port => ({ status: "running", url: `http://127.0.0.1:${port}` });
  let time = DAY + 2 * HOUR;
  let transfer = () => Promise.resolve();
  let discard = () => Promise.resolve();
  const manager = await createProjectManager({
    store, autoReconcile: false, now: () => new Date(time),
    projectRecipes: [{ service: { name: "@zelavis/app", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } }, specifier: "@zelavis/app", status: "installed", source: "official" }],
    runtime: {
      name: "fixture-project-runtime", runtimeKinds: ["native"], capabilities: () => ({ statelessRuntimeReplicas: false }),
      async prepare() {}, async close() {},
      async status(id) {
        if (running.has(id)) return address(10000);
        return guests.has(id) ? address(10001) : { status: "stopped" };
      },
      async start(project) { calls.push(`${project.id}:source-start`); running.add(project.id); return address(10000); },
      async stop(id) { calls.push(`${id}:stop`); running.delete(id); return { status: "stopped" }; },
      async quiesceIngress(id) { calls.push(`${id}:drain`); },
      async resumeIngress(id) { calls.push(`${id}:resume`); },
    },
    firecrackerMigration: {
      async candidate(project) { return { ...project, isolationMode: "microvm", engineVersion: "1.0.0" }; },
      async prepare(project) { calls.push(`${project.id}:warm`); assert.ok(running.has(project.id)); },
      async transfer(project) {
        calls.push(`${project.id}:transfer`);
        assert.ok(!running.has(project.id));
        assert.notEqual((await store.get("projects", project.id)).value.isolationMode, "microvm");
        const result = await transfer(project);
        guests.add(project.id);
        return result ?? address(10001);
      },
      async discard(project) { calls.push(`${project.id}:discard`); await discard(project); guests.delete(project.id); },
    },
  });
  t.after(() => manager.close());
  async function create(id, optIn = true) {
    const project = await manager.create({ id, name: id, recipeName: "@zelavis/app" });
    assert.equal(project.runtime.status, "running");
    if (optIn) await manager.setFirecrackerMigration(id, POLICY);
    if (optIn) await store.set("project-firecracker-traffic", id, { revision: (await manager.firecrackerMigration(id)).migration.revision, samples: [2, 3, 4].map((hour, index) => ({
      hour: trafficHour(DAY - 24 * HOUR + hour * HOUR), requests: [80, 2, 40][index],
    })) });
  }
  const state = async (id) => (await manager.firecrackerMigration(id)).migration?.status;
  return { manager, store, calls, running, create, state, pauseRead(fn) { onTrafficRead = fn; }, setTime(value) { time = value; }, setTransfer(fn) { transfer = fn; },
    setDiscard(fn) { discard = fn; }, loseCommitReply() { loseCommitReply = true; } };
}

test("the opt-in job waits for the measured window and migrates a single Project at a time", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  await f.create("bravo");
  await f.create("charlie", false);
  f.calls.length = 0;
  await f.manager.reconcile();
  assert.deepEqual(f.calls, []);
  const gate = Promise.withResolvers();
  f.setTransfer(() => gate.promise);
  f.setTime(DAY + 3 * HOUR + 1_000);
  try {
    await f.manager.reconcile();
    await eventually(() => f.calls.includes("alpha:transfer"));
    await f.manager.reconcile();
    assert.deepEqual(f.calls, ["alpha:warm", "alpha:drain", "alpha:stop", "alpha:transfer"]);
  } finally { gate.resolve(); }
  await eventually(async () => await f.state("alpha") === "migrated");
  assert.equal((await f.store.get("projects", "alpha")).value.isolationMode, "microvm");
  assert.equal((await f.store.get("projects", "alpha")).value.storageReady, true);
  await eventually(async () => { await f.manager.reconcile(); return await f.state("bravo") === "migrated"; });
  assert.equal(await f.state("charlie"), undefined);
});

test("the job records traffic for complete hours after opt-in", async t => {
  const f = await fixture(t);
  await f.create("alpha", false);
  f.setTime(DAY + 2 * HOUR - 30_000);
  await f.manager.setFirecrackerMigration("alpha", { enabled: true, window: { startHourUtc: 2, endHourUtc: 3 } });
  await f.manager.reconcile();
  for (let elapsed = 0; elapsed <= HOUR; elapsed += 30_000) {
    f.setTime(DAY + 2 * HOUR + elapsed);
    if (elapsed === 0 || elapsed === 30_000) f.manager.observeProjectTraffic("alpha");
    await f.manager.reconcile();
  }
  const samples = await f.store.get("project-firecracker-traffic", "alpha");
  assert.deepEqual(samples.value.samples, [{ hour: trafficHour(DAY + 2 * HOUR), requests: 2 }]);
  assert.equal(await f.state("alpha"), "watching");
  f.setTime(DAY + 26 * HOUR);
  await f.manager.reconcile();
  await eventually(async () => await f.state("alpha") === "migrated");
});

test("failed verification keeps the source fenced until the guest is proved discarded", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  f.calls.length = 0;
  f.setTransfer(async () => { throw new Error("Checksum mismatch after guest restart"); });
  f.setDiscard(async () => { throw new Error("Guest Agent unavailable"); });
  f.setTime(DAY + 3 * HOUR + 500);
  await f.manager.reconcile();
  await eventually(() => f.calls.includes("alpha:discard"));
  assert.equal(await f.state("alpha"), "recovering");
  await assert.rejects(f.manager.start("alpha"), /migration recovery/);
  assert.equal(f.running.has("alpha"), false);
  f.setDiscard(async () => {});
  await eventually(async () => { await f.manager.reconcile(); return await f.state("alpha") === "failed"; });
  assert.deepEqual(f.calls.slice(-2), ["alpha:discard", "alpha:source-start"]);
  assert.notEqual((await f.store.get("projects", "alpha")).value.isolationMode, "microvm");
});

test("the job rolls back if the guest readiness check returns an invalid snapshot", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  f.calls.length = 0;
  f.setTransfer(async () => ({ status: "failed" }));
  f.setTime(DAY + 3 * HOUR + 500);
  await f.manager.reconcile();
  await eventually(async () => await f.state("alpha") === "failed");
  assert.deepEqual(f.calls, ["alpha:warm", "alpha:drain", "alpha:stop", "alpha:transfer", "alpha:discard", "alpha:source-start"]);
});

test("a lost commit reply leaves the committed Firecracker writer in service", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  await f.create("bravo");
  f.calls.length = 0;
  f.loseCommitReply();
  f.setTime(DAY + 3 * HOUR + 500);
  await eventually(async () => { await f.manager.reconcile(); return await f.state("bravo") === "migrated"; });
  assert.equal(await f.state("alpha"), "migrated");
  assert.equal((await f.store.get("projects", "alpha")).value.isolationMode, "microvm");
  assert.equal((await f.store.get("projects", "alpha")).value.storageReady, true);
  assert.equal(f.running.has("alpha"), false);
  assert.deepEqual(f.calls.filter(call => call.startsWith("alpha:")), ["alpha:warm", "alpha:drain", "alpha:stop", "alpha:transfer"]);
});

test("reconciliation recovers an interrupted cutover outside the approved window", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  await f.manager.stop("alpha");
  const project = (await f.store.get("projects", "alpha")).value;
  await f.store.set("projects", "alpha", {
    ...project, desiredState: "running",
    firecrackerMigration: { ...project.firecrackerMigration, status: "transferring", attempt: "a".repeat(32) },
  });
  f.calls.length = 0;
  f.setTime(DAY + 6 * HOUR);
  await f.manager.reconcile();
  await eventually(async () => await f.state("alpha") === "failed");
  assert.deepEqual(f.calls, ["alpha:discard", "alpha:source-start"]);
  assert.equal(f.running.has("alpha"), true);
});

test("portable data restore preserves bytes and refuses unsafe or existing guest paths", async t => {
  const dir = await mkdtemp(join(tmpdir(), "zv-fc-transfer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "source", ".zelavis");
  const guest = join(dir, "guest");
  await mkdir(join(root, "runtime"), { recursive: true });
  await mkdir(join(root, "files"));
  await writeFile(join(root, "runtime", "zelavis.sqlite"), "runtime-data");
  await writeFile(join(root, "files", "a b.txt"), "media-data");
  await symlink("/etc/passwd", join(root, "files", "outside"));
  await assert.rejects(Effect.runPromise(checkPortableProject(root)), /link/);
  await rm(join(root, "files", "outside"));
  const attempt = "a".repeat(32);
  const snapshot = await Effect.runPromise(capturePortableProject(root, "tenant-app", attempt));
  await assert.rejects(Effect.runPromise(restorePortableProject(guest, JSON.stringify({ ...snapshot, checksum: "corrupt" }))), /checksum/);
  const restored = await Effect.runPromise(restorePortableProject(guest, JSON.stringify(snapshot)));
  assert.equal(restored.checksum, snapshot.checksum);
  assert.equal(await readFile(join(guest, "projects", "tenant-app", ".zelavis", "files", "a b.txt"), "utf8"), "media-data");
  await assert.rejects(Effect.runPromise(restorePortableProject(guest, JSON.stringify(snapshot))), /overwrite/);
});

test("a policy edit invalidates an already selected Firecracker maintenance hour", async t => {
  const f = await fixture(t);
  await f.create("alpha");
  f.calls.length = 0;
  f.setTime(DAY + 3 * HOUR + 1000);
  const read = Promise.withResolvers(), resume = Promise.withResolvers();
  f.pauseRead(() => { read.resolve(); return resume.promise; });
  const pass = f.manager.reconcile();
  await read.promise;
  try {
    await f.manager.setFirecrackerMigration("alpha", { enabled: true, window: { startHourUtc: 9, endHourUtc: 10 } });
  } finally { resume.resolve(); }
  await pass;
  await f.manager.reconcile();
  assert.equal(await f.state("alpha"), "watching");
  assert.deepEqual(f.calls, []);
});
