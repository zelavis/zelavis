import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Effect } from "effect";
import { assertProjectStateCanReturn, openCurrentProjectState, returnProjectState } from "../dist/adapters/runtime/_project-state-upgrade.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { ZELAVIS_VERSION } from "../dist/version.js";

// Records and descriptors read from installations of these published releases, each of which created and ran both
// Projects. They are not written by hand: a shape no release stored proves nothing about an upgrade.
const published = JSON.parse(await readFile(new URL("./fixtures/published-project-state.json", import.meta.url), "utf8"));
const versions = Object.keys(published);
const latest = "2.0.0-alpha.47";
const run = Effect.runPromise;

async function installation(t, version, change = value => value) {
  const root = await mkdtemp(join(tmpdir(), "zelavis-project-state-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { records, descriptors } = change(structuredClone(published[version]));
  const storeFile = join(root, "system", "zelavis.sqlite"), projectsDirectory = join(root, "projects");
  const store = createLocalSqliteSystemStore({ filename: storeFile });
  for (const { namespace, key, value } of records) store.set(namespace, key, value);
  store.close();
  const db = new DatabaseSync(storeFile);
  for (const { namespace, key, updatedAt } of records) db.prepare("UPDATE zelavis_system_records SET updated_at = ? WHERE namespace = ? AND record_key = ?").run(updatedAt, namespace, key);
  db.close();
  for (const [id, value] of Object.entries(descriptors)) {
    await mkdir(join(projectsDirectory, id), { recursive: true });
    await writeFile(join(projectsDirectory, id, "project.json"), JSON.stringify(value));
  }
  const backupFile = `${storeFile}.before`;
  return { storeFile, backupFile, projectsDirectory, records,
    open: (selected = Effect.succeed(true), engineLocks = true) => run(openCurrentProjectState({
      store: createLocalSqliteSystemStore({ filename: storeFile }), projectsDirectory, backupFile, engineLocks, selected })),
    stored: (file = storeFile) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return Object.fromEntries(db.prepare("SELECT namespace, record_key, value_json, updated_at FROM zelavis_system_records ORDER BY namespace, record_key").all()
          .map(row => [`${row.namespace}/${row.record_key}`, { value: JSON.parse(row.value_json), updatedAt: row.updated_at }]));
      } finally { db.close(); }
    } };
}
const until = async check => { for (let i = 0; i < 100; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } assert.fail("the condition was not met in time"); };
const project = (records, key) => records.find(record => record.namespace === "projects" && record.key === key).value;

for (const version of versions) test(`Projects stored by ${version} become native Projects on the engine they had, and go back unchanged`, async t => {
  const installed = await installation(t, version), before = installed.stored();
  const store = await installed.open();
  for (const id of ["nexus", "dormant"]) {
    const { value, updatedAt } = store.get("projects", id), original = project(installed.records, id);
    assert.equal(value.engineVersion, version, "the exact engine is kept, also where the record never named it");
    assert.equal(value.isolationMode, "process");
    for (const field of ["recipe", "recipeStatus", "recipeHistory"]) assert.equal(field in value, false);
    for (const field of ["id", "name", "kind", "desiredState", "runtime", "createdAt", "updatedAt"]) assert.deepEqual(value[field], original[field]);
    assert.equal(updatedAt, before[`projects/${id}`].updatedAt);
  }
  assert.deepEqual(store.get("isolation", "policy").value, { minimum: "auto", docker: false });
  store.close();
  assert.deepEqual(installed.stored(installed.backupFile), before, "the backup is the whole store as it was");
  const converted = installed.stored();
  (await installed.open()).close();
  assert.deepEqual(installed.stored(), converted, "opening it again changes nothing");

  await run(assertProjectStateCanReturn(installed.storeFile, version));
  await run(returnProjectState({ storeFile: installed.storeFile, backupFile: `${installed.storeFile}.return`, version }));
  const { "isolation/policy": _policy, ...returned } = installed.stored();
  assert.deepEqual(returned, before);
});

test("until the host commits the release, the records on disk stay readable by the earlier one, with every write", async t => {
  const installed = await installation(t, latest), before = installed.stored();
  let committed = false;
  const store = await installed.open(Effect.sync(() => committed));
  assert.deepEqual(installed.stored(), before);
  await assert.rejects(access(installed.backupFile));
  assert.equal(store.get("projects", "nexus").value.recipe, undefined);
  assert.deepEqual(store.list("projects").map(record => record.value.isolationMode), ["process", "process"]);
  assert.deepEqual(store.page("projects", { limit: 10 }).records, store.list("projects"));
  assert.equal(store.get("isolation", "policy").value.minimum, "auto");

  const read = store.get("projects", "nexus");
  const written = store.compareAndSet("projects", "nexus", read.updatedAt, { ...read.value, desiredState: "stopped" }, read.value);
  assert.equal(written.value.recipe, undefined);
  assert.equal(store.compareAndSet("projects", "nexus", read.updatedAt, read.value, read.value), undefined, "a stale writer still loses");
  store.set("projects", "dormant", { ...store.get("projects", "dormant").value, name: "Renamed" });
  const pending = installed.stored();
  assert.deepEqual(pending["projects/nexus"].value, { ...before["projects/nexus"].value, desiredState: "stopped" });
  assert.deepEqual(pending["projects/dormant"].value, { ...before["projects/dormant"].value, name: "Renamed" });

  committed = true;
  await until(() => installed.stored()["project-state-upgrade/nexus"] !== undefined);
  const converted = installed.stored();
  assert.equal(converted["projects/nexus"].value.recipe, undefined);
  assert.equal(converted["projects/nexus"].value.desiredState, "stopped");
  assert.equal(converted["projects/dormant"].value.name, "Renamed");
  const last = store.get("projects", "nexus");
  assert.ok(store.compareAndSet("projects", "nexus", last.updatedAt, { ...last.value, desiredState: "running" }, last.value));
  assert.equal(installed.stored()["projects/nexus"].value.recipe, undefined);
  store.close();
  assert.deepEqual(installed.stored(installed.backupFile)["projects/nexus"], pending["projects/nexus"], "the backup is taken when the records change, not before");
});

test("an update that ends before the commit leaves the earlier release's own records, and a retry starts from them", async t => {
  const installed = await installation(t, latest), before = installed.stored();
  const abandoned = await installed.open(Effect.succeed(false));
  assert.equal(abandoned.get("projects", "nexus").value.recipe, undefined);
  abandoned.close();
  assert.deepEqual(installed.stored(), before);
  // The earlier release keeps working in between.
  const earlier = createLocalSqliteSystemStore({ filename: installed.storeFile });
  earlier.set("projects", "nexus", { ...before["projects/nexus"].value, name: "Changed meanwhile" });
  earlier.close();
  (await installed.open()).close();
  assert.equal(installed.stored()["projects/nexus"].value.name, "Changed meanwhile");
  assert.equal(installed.stored(installed.backupFile)["projects/nexus"].value.name, "Changed meanwhile", "a retry never reuses an older backup");
});

test("before the commit, a change the earlier shape cannot hold is refused, and a deleted Project does not come back as an old one", async t => {
  const installed = await installation(t, latest);
  let committed = false;
  const store = await installed.open(Effect.sync(() => committed));
  const { value } = store.get("projects", "nexus");
  for (const change of [{ engineVersion: "2.0.0-alpha.99" }, { isolationMode: "hardened-os" }, { runtimeUpdate: { id: "one" } }]) {
    assert.throws(() => store.set("projects", "nexus", { ...value, ...change }), /until the Platform's own update has finished/);
  }
  assert.equal(store.delete("projects", "dormant"), true);
  const recreated = { ...value, id: "dormant", engineVersion: ZELAVIS_VERSION, isolationMode: "microvm" };
  store.set("projects", "dormant", recreated);
  committed = true;
  await until(() => installed.stored()["project-state-upgrade/nexus"] !== undefined);
  assert.deepEqual(store.get("projects", "dormant").value, recreated);
  assert.equal(installed.stored()["project-state-upgrade/dormant"], undefined);
  store.close();
});

test("a store the release cannot take over is refused whole, naming every Project, and nothing is written", async t => {
  const cases = [
    [value => { value.recipe.name = "@example/app"; }, /"nexus" does not name the recipe/],
    [value => { value.runtimeKind = "docker"; }, /"nexus" uses the unsupported runtime kind "docker"/],
    [value => { value.isolationMode = "chroot"; }, /"nexus" stores the isolation mode "chroot", which no published native Project had/],
    [value => { value.runtimeUpdate = { id: "one" }; }, /"nexus" has an unfinished engine update/],
    [value => { value.placement = { runtimeNodeId: "node-2" }; }, /"nexus" is placed on another server/],
    [value => { value.engineVersion = "latest"; }, /"nexus" names no exact engine version/],
    [value => { value.engineVersion = "2.0.0-alpha.46"; }, /"nexus" names engine 2\.0\.0-alpha\.46, but its files are locked to 2\.0\.0-alpha\.47/],
    [value => { value.id = "other"; }, /"nexus" has a malformed record/],
  ];
  for (const [change, reason] of cases) {
    const installed = await installation(t, latest, state => {
      change(project(state.records, "nexus"));
      project(state.records, "dormant").runtimeKind = "docker";
      return state;
    });
    const before = installed.stored();
    await assert.rejects(installed.open(), error => {
      const text = String(error.cause?.message ?? error.message);
      assert.match(text, reason); assert.match(text, /"dormant" uses the unsupported/); assert.match(text, /nothing was changed/);
      return true;
    });
    assert.deepEqual(installed.stored(), before);
  }
  const unlocked = await installation(t, "2.0.0-alpha.15", state => { delete state.descriptors.nexus; return state; });
  await assert.rejects(unlocked.open(), /"nexus" records no engine version/);
});

test("a damaged record in the current shape is left to the runtime, and does not stop the Platform or the Projects beside it", async t => {
  for (const damage of [value => { delete value.isolationMode; }, value => { value.isolationMode = "chroot"; }, value => { delete value.engineVersion; }]) {
    const installed = await installation(t, latest, state => {
      const value = project(state.records, "nexus");
      delete value.recipe; value.isolationMode = "process";
      damage(value);
      return state;
    });
    const before = installed.stored(), store = await installed.open();
    assert.deepEqual(store.get("projects", "nexus").value, before["projects/nexus"].value);
    assert.equal(store.get("projects", "dormant").value.engineVersion, latest);
    store.close();
    await assert.rejects(run(assertProjectStateCanReturn(installed.storeFile, latest)), /"nexus"/);
  }
});

// The key and value under which shards written by these releases name their data format, read from such shards.
const publishedMarkers = { "2.0.0-alpha.42": ["09666f726d617400", "00000002"], "2.0.0-alpha.44": ["00666f726d617400", "0000000000000004"], "2.0.0-alpha.47": ["00666f726d617400", "0000000000000005"] };
async function writeShard(projectsDirectory, id, name, marker) {
  const shards = join(projectsDirectory, id, ".zelavis", "data", "primary", "shards");
  await mkdir(shards, { recursive: true });
  const db = new DatabaseSync(join(shards, name));
  db.exec("CREATE TABLE kv (key BLOB PRIMARY KEY, value BLOB NOT NULL)");
  if (marker) db.prepare("INSERT INTO kv VALUES (?, ?)").run(...marker.map(hex => Buffer.from(hex, "hex")));
  db.close();
}

test("a package-manager copy is refused before anything is stored when this release cannot read a Project's data", async t => {
  for (const [version, format] of [["2.0.0-alpha.42", 2], ["2.0.0-alpha.44", 4]]) {
    const installed = await installation(t, latest), before = installed.stored();
    await writeShard(installed.projectsDirectory, "nexus", "shard-0.sqlite", publishedMarkers[version]);
    // The shard map of format 2 names no format of its own.
    await writeShard(installed.projectsDirectory, "nexus", "zv.topology.sqlite", format === 2 ? undefined : publishedMarkers[version]);
    await assert.rejects(installed.open(Effect.succeed(true), false), new RegExp(`"nexus" holds data in layout ${format}, and this release reads layout 5.*start the release that ran it again`));
    assert.deepEqual(installed.stored(), before);
    const kept = await installed.open(Effect.succeed(true), true);
    assert.equal(kept.get("projects", "nexus").value.engineVersion, latest, "an installation that has the Project's engine takes it over");
    kept.close();
  }
  const current = await installation(t, "2.0.0-alpha.42");
  await writeShard(current.projectsDirectory, "nexus", "shard-0.sqlite", publishedMarkers[latest]);
  const store = await current.open(Effect.succeed(true), false);
  assert.equal(store.get("projects", "nexus").value.engineVersion, ZELAVIS_VERSION, "what the data says counts, not the release that created the Project");
  store.close();
});

test("a Platform goes back only when the earlier release can run every Project", async t => {
  for (const [change, reason] of [
    [store => store.set("projects", "created", { ...store.get("projects", "nexus").value, id: "created", engineVersion: ZELAVIS_VERSION }), /"created" was created on engine/],
    [store => store.set("projects", "nexus", { ...store.get("projects", "nexus").value, engineVersion: "2.0.0-alpha.99" }), /"nexus" was upgraded from engine 2\.0\.0-alpha\.47 to 2\.0\.0-alpha\.99/],
    [store => store.set("projects", "nexus", { ...store.get("projects", "nexus").value, isolationMode: "hardened-os" }), /"nexus" has the isolation mode "hardened-os"/],
  ]) {
    const installed = await installation(t, latest), store = await installed.open();
    change(store); store.close();
    const before = installed.stored();
    await assert.rejects(run(assertProjectStateCanReturn(installed.storeFile, latest)), reason);
    await assert.rejects(run(returnProjectState({ storeFile: installed.storeFile, backupFile: `${installed.storeFile}.return`, version: latest })), reason);
    assert.deepEqual(installed.stored(), before);
  }
});

test("what changed on this release survives going back to the earlier one and updating again", async t => {
  const installed = await installation(t, latest);
  const store = await installed.open();
  store.set("projects", "nexus", { ...store.get("projects", "nexus").value, name: "Renamed", desiredState: "stopped" });
  store.close();
  await run(returnProjectState({ storeFile: installed.storeFile, backupFile: `${installed.storeFile}.return`, version: latest }));
  const original = project(installed.records, "nexus");
  assert.deepEqual(installed.stored()["projects/nexus"].value, { ...original, name: "Renamed", desiredState: "stopped" });
  (await installed.open()).close();
  assert.equal(installed.stored()["projects/nexus"].value.name, "Renamed");
  assert.equal(installed.stored()["projects/nexus"].value.recipe, undefined);
});

test("a Platform backup made by an earlier release is upgraded by the start after its import", async t => {
  const installed = await installation(t, "2.0.0-alpha.42");
  (await installed.open()).close();
  const current = installed.stored(), lines = `${installed.storeFile}.jsonl`;
  await writeFile(lines, installed.records.map(record => JSON.stringify(record)).join("\n"));
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../dist/cli.js", import.meta.url)),
    "system-store", "import", lines, "--confirm", "import", "--replace", "--data-dir", join(installed.storeFile, "..", "..")]);
  assert.equal(installed.stored()["projects/nexus"].value.recipe.name, "@zelavis/app");
  (await installed.open()).close();
  for (const id of ["nexus", "dormant"]) assert.deepEqual(installed.stored()[`projects/${id}`].value, current[`projects/${id}`].value);
});

test("a Platform that does not finish its first start leaves the records to the release before it", { timeout: 60_000 }, async t => {
  const installed = await installation(t, latest), before = installed.stored();
  const store = createLocalSqliteSystemStore({ filename: installed.storeFile });
  store.set("platform", "master-secret", "a".repeat(64));
  store.close();
  const port = await new Promise((resolve, reject) => {
    const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
  await assert.rejects(promisify(execFile)(process.execPath, [fileURLToPath(new URL("../dist/cli.js", import.meta.url)),
    "serve", "--host", "127.0.0.1", "--port", String(port), "--data-dir", join(installed.storeFile, "..", "..")], { env: { ...process.env, ZELAVIS_MASTER_SECRET: "b".repeat(64) }, timeout: 45_000 }), /disagrees with the legacy secret/);
  for (const id of ["nexus", "dormant"]) assert.deepEqual(installed.stored()[`projects/${id}`], before[`projects/${id}`]);
});

test("where no release is kept beside the Platform, every native Project runs on the Platform's engine", async t => {
  const installed = await installation(t, "2.0.0-alpha.15");
  const store = await installed.open(undefined, false);
  assert.deepEqual(store.list("projects").map(record => record.value.engineVersion), [ZELAVIS_VERSION, ZELAVIS_VERSION]);
  store.set("projects", "nexus", { ...store.get("projects", "nexus").value, engineVersion: "2.0.0-alpha.1", isolationMode: "hardened-os" });
  store.close();
  const next = await installed.open(undefined, false);
  assert.equal(next.get("projects", "nexus").value.engineVersion, ZELAVIS_VERSION);
  assert.equal(next.get("projects", "nexus").value.isolationMode, "hardened-os", "isolation someone chose is never lowered");
  next.close();
});

test("a recipe-backed Project gains only its isolation mode, and one needing more than a process is refused", async t => {
  const app = { id: "site", name: "Site", kind: "wordpress", runtimeKind: "native", recipe: { name: "@zelavis/wordpress", version: "1.0.0", specifier: "@zelavis/wordpress", runtimeKinds: ["native"] }, desiredState: "running" };
  const withApp = install => state => { state.records.push({ namespace: "projects", key: "site", updatedAt: "2026-12-01T00:00:00.000Z", value: { ...app, recipe: { ...app.recipe, ...(install ? { install } : {}) } } }); return state; };
  const installed = await installation(t, latest, withApp());
  (await installed.open()).close();
  assert.deepEqual(installed.stored()["projects/site"].value, { ...app, isolationMode: "process" });
  await run(returnProjectState({ storeFile: installed.storeFile, backupFile: `${installed.storeFile}.return`, version: latest }));
  assert.deepEqual(installed.stored()["projects/site"].value, app);
  for (const install of [{ driver: "oci" }, { driver: "js", httpModule: "server.js" }]) {
    await assert.rejects((await installation(t, latest, withApp(install))).open(), /"site" requires an explicit isolation mode/);
  }
});

test("the stored Docker choice carries over, and a policy no release wrote is refused", async t => {
  const policy = change => state => { Object.assign(state.records.find(record => record.key === "policy").value, change); return state; };
  const docker = await installation(t, latest, policy({ enabledBackends: ["native", "docker"] }));
  (await docker.open()).close();
  assert.deepEqual(docker.stored()["isolation/policy"].value, { minimum: "auto", docker: true });
  await assert.rejects((await installation(t, latest, policy({ isolationModes: { native: "microvm" } }))).open(), /isolation modes, which no published release wrote/);
  await assert.rejects((await installation(t, latest, policy({ enabledBackends: "native" }))).open(), /policy is malformed/);
});

test("pre-alpha.48 shard placements without an engine upgrade to sqlite and return cleanly, while RocksDB placements block return", async t => {
  const legacyPlacement = {
    protocolVersion: 1, state: "committed", operationId: "op-1", projectId: "nexus", incarnation: "inc-1",
    shardId: "shard-2", role: "primary", nodeId: "node-b", allocationGeneration: 1, mapVersion: 1,
    virtualRanges: [0, 1], resources: { cpuCores: 1, memoryBytes: 100, diskBytes: 100 }, durability: "crash",
    revision: 1, requestFingerprint: "fp", epoch: 1, projectEpoch: 1,
  };
  const legacyLedger = { protocolVersion: 1, incarnation: "inc-1", revision: 1, placements: [legacyPlacement], usedOperationIds: ["op-1"] };
  const withLedger = state => {
    state.records.push({ namespace: "fabric.app-data-placement.v1", key: "nexus", updatedAt: "2026-12-01T00:00:00.000Z", value: legacyLedger });
    return state;
  };
  const installed = await installation(t, latest, withLedger);
  // Before release commit: reads see engine: "sqlite", disk keeps pre-alpha.48 shape.
  const staged = await installed.open(Effect.succeed(false));
  assert.equal(staged.get("fabric.app-data-placement.v1", "nexus").value.placements[0].engine, "sqlite");
  assert.equal(installed.stored()["fabric.app-data-placement.v1/nexus"].value.placements[0].engine, undefined);
  assert.throws(() => staged.set("fabric.app-data-placement.v1", "nexus", {
    ...legacyLedger, scaledOut: true, placements: [{ ...legacyPlacement, engine: "rocksdb" }],
  }), /RocksDB shard placement/);
  staged.close();
  // Once committed: persisted with engine: "sqlite", and return strips it back.
  (await installed.open()).close();
  assert.equal(installed.stored()["fabric.app-data-placement.v1/nexus"].value.placements[0].engine, "sqlite");
  await run(returnProjectState({ storeFile: installed.storeFile, backupFile: `${installed.storeFile}.return`, version: latest }));
  assert.equal(installed.stored()["fabric.app-data-placement.v1/nexus"].value.placements[0].engine, undefined);
  // A RocksDB shard placement blocks returning to an earlier release.
  (await installed.open()).close();
  const raw = createLocalSqliteSystemStore({ filename: installed.storeFile });
  raw.set("fabric.app-data-placement.v1", "nexus", { ...legacyLedger, scaledOut: true, placements: [{ ...legacyPlacement, engine: "rocksdb" }] });
  raw.close();
  await assert.rejects(run(assertProjectStateCanReturn(installed.storeFile, latest)), /RocksDB shard placements/);
});
