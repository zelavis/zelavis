import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Effect } from "effect";
import { isPreRoleProjectDescriptor, preRoleEngineVersion } from "../dist/adapters/project-engine/v1/descriptor.js";
import { isNativeProjectDescriptor } from "../dist/adapters/_node-project-role.js";
import { installedEngineTarget, isLocalNativeDescriptor } from "../dist/adapters/project-engine/descriptor.js";
import { packRemoteProjectSnapshot } from "../dist/adapters/agent/_remote-project-snapshot.js";
import { freezeNodeProjectRelease, restoreNodeProjectRelease, verifyNodeProjectRelease } from "../dist/adapters/projects/_node-project-release.js";
import { createNodeProcessProjectRuntime } from "../dist/adapters/projects/_node-project-runtime.js";
import { createNodeRuntimeCatalog } from "../dist/adapters/runtime/_node-runtime-catalog.js";
import { sealNodeRuntimeArtifact } from "../dist/adapters/runtime/_node-runtime-artifact.js";
import { digestArtifactDirectory } from "../dist/adapters/recipes/_recipe-artifact.js";
import { publishedDataFormat } from "../dist/adapters/storage/_published-data-format.js";
import { ZELAVIS_VERSION } from "../dist/version.js";

// Descriptors written by published releases (see project-state-upgrade.test.mjs). The release trees here only carry
// what selection reads; real earlier engines are started by distribution/scripts/qualify-native-upgrade.sh.
const published = JSON.parse(await readFile(new URL("./fixtures/published-project-state.json", import.meta.url), "utf8"));
const pinned = "2.0.0-alpha.44", next = "2.0.0-alpha.99";
const run = Effect.runPromise;

async function release(directory, version, role) {
  const root = join(directory, version);
  const files = { "manifest.json": JSON.stringify({ name: "zelavis", version, platform: process.platform, architecture: process.arch, nodeVersion: process.versions.node }),
    "platform/package.json": JSON.stringify({ name: "zelavis", version }), "bin/zelavis": "launcher", "runtime/node/bin/node": "node" };
  for (const name of ["_node-runtime-worker", "_node-runtime-protocol", "_node-platform-engine", "_node-project-engine", ...(role ? ["_node-project-role"] : [])]) files[`platform/dist/adapters/${name}.js`] = `// ${version}`;
  for (const [path, bytes] of Object.entries(files)) { await mkdir(join(root, path, ".."), { recursive: true }); await writeFile(join(root, path), bytes); }
  for (const path of ["bin/zelavis", "runtime/node/bin/node"]) await chmod(join(root, path), 0o755);
  return { version, digest: (await run(sealNodeRuntimeArtifact(root))).digest };
}

async function installed(t, version = pinned) {
  const root = await mkdtemp(join(tmpdir(), "zelavis-pinned-engine-"));
  const releases = join(root, "releases"), directory = join(root, "projects");
  const old = await release(releases, pinned, false), current = await release(releases, next, true);
  const descriptor = structuredClone(published[version].descriptors.nexus);
  if (descriptor.engine.runtime) descriptor.engine.runtime.digest = old.digest;
  const recipe = join(directory, "nexus", ".zelavis", "recipe", "package");
  await mkdir(recipe, { recursive: true });
  await writeFile(join(recipe, "package.json"), JSON.stringify({ name: descriptor.recipe.name, version: descriptor.recipe.version }));
  descriptor.recipe.artifact.digest = await digestArtifactDirectory(recipe);
  const file = join(directory, "nexus", "project.json");
  await writeFile(file, JSON.stringify(descriptor));
  const driver = createNodeProcessProjectRuntime({ directory, runtimeCatalog: { directory: releases, rootOwned: false } });
  t.after(async () => { await driver.close(); await rm(root, { recursive: true, force: true }); });
  const project = { id: "nexus", name: "Renamed", kind: "zelavis", runtimeKind: "native", isolationMode: "process", engineVersion: preRoleEngineVersion(descriptor),
    desiredState: "running", createdAt: descriptor.createdAt, updatedAt: descriptor.updatedAt, capabilities: descriptor.capabilities, runtime: { driver: "node-process", status: "stopped" } };
  return { releases, directory, old, current, descriptor, driver, project, read: async () => JSON.parse(await readFile(file, "utf8")), write: value => writeFile(file, JSON.stringify(value)) };
}

test("only a published release's own descriptor is one of an engine from before the direct Project role", () => {
  for (const [version, { descriptors }] of Object.entries(published)) for (const descriptor of Object.values(descriptors)) {
    assert.equal(isPreRoleProjectDescriptor(descriptor), true, version);
    assert.equal(preRoleEngineVersion(descriptor), version);
    assert.equal(isNativeProjectDescriptor(descriptor), false);
    for (const change of [{ recipe: undefined }, { recipe: { ...descriptor.recipe, name: "@example/app" } }, { recipe: { ...descriptor.recipe, artifact: undefined } },
      { recipe: { ...descriptor.recipe, artifact: { digest: [descriptor.recipe.artifact.digest] } } },
      { kind: "wordpress" }, { runtimeKind: "docker" }, { id: "../nexus" }, { engine: undefined }, { engineVersion: "2.0.0-alpha.99" }]) {
      assert.equal(isPreRoleProjectDescriptor({ ...descriptor, ...change }), false, `${version} ${JSON.stringify(change).slice(0, 80)}`);
    }
  }
});

test("only the versioned adapter and upgrader know the published native recipe format", async () => {
  for (const file of ["project", "adapters/_node-project-runner", "adapters/_node-platform-engine", "adapters/_node-project-role",
    "adapters/projects/_local-project-runtime", "adapters/projects/_node-project-runtime", "adapters/projects/_node-project-release",
    "adapters/agent/_remote-project-snapshot", "adapters/runtime/_node-project-host"]) {
    const source = await readFile(new URL(`../src/${file}.ts`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /project-engine\/v[0-9]+\/|preRole|pre-role-project|@zelavis\/app["']|exporterForUnlocked/i, file);
  }
});

test("only the matching Project and release can use a pinned recipe as a native engine", async t => {
  const { directory, descriptor, old, current, driver, project, read } = await installed(t);
  const root = join(directory, "nexus");
  assert.equal(isLocalNativeDescriptor(descriptor, "nexus"), true);
  assert.equal(isLocalNativeDescriptor(descriptor, "other"), false);
  assert.deepEqual(installedEngineTarget(descriptor, pinned), { target: "recipe", digest: old.digest });
  assert.throws(() => installedEngineTarget(descriptor, next), /exact runtime engine lock/);
  const disguised = { ...descriptor, engineVersion: next, engine: { ...descriptor.engine, runtime: current } };
  assert.equal(isLocalNativeDescriptor(disguised, "nexus"), false);
  assert.throws(() => installedEngineTarget(disguised, next), /invalid descriptor/);
  await assert.rejects(packRemoteProjectSnapshot(directory, "nexus"), /another Node cannot start/);
  await assert.rejects(run(freezeNodeProjectRelease(root, root, next)), /mismatched engine version/);
  const frozen = await run(freezeNodeProjectRelease(root, root, pinned));
  await assert.rejects(run(verifyNodeProjectRelease(root, "nexus", { ...frozen, version: next })), /mismatched engine version/);

  await driver.prepare({ ...project, engineVersion: next }, undefined);
  const upgraded = await read();
  assert.deepEqual(installedEngineTarget(upgraded, next), { target: "native", digest: current.digest });
  await rm(join(root, ".zelavis", "recipe"), { recursive: true });
  await run(restoreNodeProjectRelease(root, "nexus", frozen));
  assert.deepEqual(await read(), descriptor);
  assert.deepEqual(await run(freezeNodeProjectRelease(root, root, pinned)), frozen);
});

test("a direct engine selection never reads a retained descriptor from an earlier upgrade", async t => {
  const { directory, driver, project, read } = await installed(t);
  const target = { ...project, engineVersion: next };
  await driver.prepare(target, undefined);
  const active = await read();
  await writeFile(join(directory, "nexus", ".zelavis", "pre-role-project.json"), "null");
  await driver.prepare(target, undefined);
  assert.deepEqual(await read(), active);
  await assert.rejects(driver.prepare(project, undefined), /Project descriptor/);
  assert.deepEqual(await read(), active);
});

test("a Project stays on its earlier engine with that engine's own descriptor", async t => {
  const { driver, project, descriptor, directory, old, read } = await installed(t);
  await driver.prepare(project, undefined);
  assert.deepEqual(await read(), { ...descriptor, name: "Renamed" });
  const frozen = await run(freezeNodeProjectRelease(join(directory, "nexus"), join(directory, "nexus"), pinned));
  const { record } = await run(verifyNodeProjectRelease(join(directory, "nexus"), "nexus", frozen));
  assert.deepEqual(record.recipe, descriptor.recipe);
  assert.deepEqual(record.engine.runtime, old);
  const versions = await driver.versions(project);
  assert.equal(versions.current, pinned);
  assert.deepEqual(versions.versions.map(value => [value.version, value.status]), [[next, "available"], [pinned, "available"]]);
});

test("a Project does not start on an earlier engine whose installed bytes are not the ones it is locked to", async t => {
  const { driver, project, descriptor, read, write } = await installed(t);
  const changed = { ...descriptor, engine: { ...descriptor.engine, runtime: { ...descriptor.engine.runtime, digest: `sha256:${"0".repeat(64)}` } } };
  await write(changed);
  await assert.rejects(driver.prepare(project, undefined), /differs from this Project's exact runtime lock/);
  assert.deepEqual(await read(), changed);
  assert.equal((await driver.versions(project)).versions.find(entry => entry.version === pinned).status, "unavailable");
});

test("the Project's own upgrade moves it to the native descriptor, and a failed one returns it", async t => {
  const { driver, project, descriptor, current, read } = await installed(t);
  await driver.prepare({ ...project, engineVersion: next }, undefined);
  const upgraded = await read();
  assert.equal(isNativeProjectDescriptor(upgraded), true);
  assert.deepEqual(upgraded.engine, { createdWith: descriptor.engine.createdWith, runtime: current });
  await driver.abandonUpgrade("nexus");
  await driver.prepare(project, undefined);
  assert.deepEqual(await read(), { ...descriptor, name: "Renamed" });
});

test("no other Project can move to an engine from before the direct Project role", async t => {
  const { driver, project } = await installed(t);
  await assert.rejects(driver.resolveVersion({ ...project, id: "other", engineVersion: next }, pinned), /does not support the direct native Project role/);
  await assert.rejects(driver.prepare({ ...project, id: "other" }, undefined), /does not support the direct native Project role/);
});

test("a Project from before engine locks is not started on an engine nobody recorded; its upgrade moves it", async t => {
  const { driver, project, read } = await installed(t, "2.0.0-alpha.15");
  await assert.rejects(driver.prepare(project, undefined), /created by Zelavis 2\.0\.0-alpha\.15, which recorded no engine of its own\. Upgrade the Project/);
  await driver.prepare({ ...project, engineVersion: next }, undefined);
  assert.equal((await read()).engineVersion, next);
});

test("the data of a Project without an engine lock is exported by the newest installed release that wrote its layout", async t => {
  const { releases } = await installed(t);
  const catalog = createNodeRuntimeCatalog({ directory: releases, rootOwned: false });
  await assert.rejects(run(catalog.exporterForUnlocked("2.0.0-alpha.9", 2)), /No installed release from 2\.0\.0-alpha\.9 on can read this Project's data\. Stage one, such as 2\.0\.0-alpha\.42/);
  for (const version of ["2.0.0-alpha.9", "2.0.0-alpha.15"]) for (const path of ["runtime/node/bin/node", "platform/dist/db/node-host.js"]) {
    await mkdir(join(releases, version, path, ".."), { recursive: true }); await writeFile(join(releases, version, path), "");
  }
  assert.equal((await run(catalog.exporterForUnlocked("2.0.0-alpha.9", 2))).version, "2.0.0-alpha.15");
  await assert.rejects(run(catalog.exporterForUnlocked("2.0.0-alpha.9", 4)), /Stage one, such as 2\.0\.0-alpha\.44/);
  assert.equal(await run(catalog.projectRole("2.0.0-alpha.15")), false);
  assert.equal(await run(catalog.projectRole(next)), true);
  assert.notEqual(ZELAVIS_VERSION, pinned);
});

test("a Project's shards name the format that wrote them, and disagreeing ones are refused", async t => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-data-format-")), shards = join(root, "data", "primary", "shards");
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await run(publishedDataFormat(root)), undefined);
  await mkdir(shards, { recursive: true });
  const shard = (name, key, value) => {
    const db = new DatabaseSync(join(shards, name));
    db.exec("CREATE TABLE kv (key BLOB PRIMARY KEY, value BLOB NOT NULL)");
    if (key) db.prepare("INSERT INTO kv VALUES (?, ?)").run(Buffer.from(key, "hex"), Buffer.from(value, "hex"));
    db.close();
  };
  shard("zv.topology.sqlite");
  assert.equal(await run(publishedDataFormat(root)), undefined);
  shard("shard-0.sqlite", "09666f726d617400", "00000002");
  assert.equal(await run(publishedDataFormat(root)), 2);
  shard("shard-1.sqlite", "00666f726d617400", "0000000000000005");
  await assert.rejects(run(publishedDataFormat(root)), /different data formats \(2, 5\)/);
});
