import assert from "node:assert/strict";
import test from "node:test";
import { createMemorySystemStore, zelavis } from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { runCli } from "../dist/cli/commands.js";
import { ZELAVIS_VERSION } from "../dist/version.js";

const owner = { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] };
const digest = version => `sha256:${(version.startsWith("1") ? "a" : "b").repeat(64)}`;
async function platform(t, failCommit = false, installed = ["2.0.0", "1.0.0"]) {
  const store = createMemorySystemStore(), selected = new Map(), running = new Set(), prepared = [];
  let inject = false;
  const guarded = { ...store, async set(namespace, id, value) {
    if (inject && value.engineVersion === "2.0.0") { inject = false; throw Error("Rejected engine lock commit"); }
    return store.set(namespace, id, value);
  } };
  const runtime = {
    name: "qualified-fixture", runtimeKinds: ["native"],
    capabilities: () => ({ zeroDowntimeUpdates: true, independentRuntimeVersion: true }), supportsLiveUpdate: () => true,
    async versions(project) { return { selectable: true, current: project ? selected.get(project.id) : undefined, latest: installed[0], versions: installed.map(version => ({ version, status: "available" })) }; },
    async resolveVersion(_project, version = installed[0]) {
      if (!installed.includes(version)) throw Error("Unavailable installed engine");
      return { engineVersion: version };
    },
    async prepare(project, recipe) {
      assert.equal(recipe, undefined, "native Projects must be prepared with undefined recipe");
      prepared.push({ id: project.id, engineVersion: project.engineVersion });
      if (failCommit && selected.has(project.id) && selected.get(project.id) !== project.engineVersion && project.engineVersion === "2.0.0") inject = true;
      selected.set(project.id, project.engineVersion);
    },
    async start(project) { running.add(project.id); return { status: "running", url: "http://127.0.0.1:1" }; },
    async stop(id) { running.delete(id); return { status: "stopped" }; },
    async status(id) { return { status: running.has(id) ? "running" : "stopped", ...(running.has(id) ? { url: "http://127.0.0.1:1" } : {}) }; },
    async prepareUpdate(previous, candidate) {
      return { mode: "engine", previous: { version: selected.get(previous.id), digest: digest(selected.get(previous.id)) },
        target: { version: candidate.engineVersion, digest: digest(candidate.engineVersion) } };
    },
    async applyUpdate(id, update, commit) {
      selected.set(id, update.target.version);
      try { if (failCommit) inject = true; await commit("target"); }
      catch (error) { selected.set(id, update.previous.version); await commit("previous"); throw error; }
      return this.status(id);
    },
    async recoverUpdate(id, update) { return selected.get(id) === update.target.version ? "target" : "previous"; },
    async logs() { return []; }, async destroy(id) { selected.delete(id); running.delete(id); }, async close() {},
  };
  const zv = await zelavis({ systemStore: guarded, projectRuntime: runtime, serviceRegistry: { catalog: [] } });
  t.after(() => zv.close());
  const fetcher = (url, init) => zv.fetch(new Request(url, init), { principal: owner });
  const client = createZelavisClient({ baseUrl: "http://localhost", fetch: fetcher });
  return { zv, client, fetcher, selected, store, prepared };
}

test("empty registry creates native Projects directly without recipe fields, and live switches preserve runtime URL", async t => {
  const { client, selected, store } = await platform(t);
  assert.deepEqual(await client.projects.recipes(), []);
  const latest = await client.projects.create({ id: "latest", name: "Latest" });
  assert.equal(latest.kind, "zelavis");
  assert.equal(latest.engineVersion, "2.0.0");
  assert.equal("recipe" in latest, false);
  assert.equal("recipeStatus" in latest, false);
  assert.equal("recipeHistory" in latest, false);
  assert.equal(latest.capabilities.recipeUpdateMode, undefined);
  const old = await client.projects.create({ id: "old", name: "Old", engineVersion: "1.0.0" });
  assert.equal(old.kind, "zelavis");
  assert.equal(old.engineVersion, "1.0.0");
  assert.equal("recipe" in old, false);
  const versions = await client.projects.versions(old.id);
  assert.equal(versions.current, "1.0.0");
  assert.equal((await client.projects.versions()).latest, "2.0.0");
  for (const version of ["2.0.0", "1.0.0"]) {
    const changed = await client.projects.switchVersion(old.id, version);
    assert.equal(changed.engineVersion, version);
    assert.equal("recipe" in changed, false);
    assert.equal(changed.runtime.status, "running"); assert.equal(changed.runtime.url, old.runtime.url);
    assert.equal(changed.runtimeUpdate, undefined); assert.equal(selected.get(old.id), version);
    const stored = (await store.get("projects", old.id)).value;
    assert.equal(stored.engineVersion, version);
    assert.equal("recipe" in stored, false);
  }
});

test("create and upgrade reject mixed, removed-recipe and invalid inputs before claiming an id", async t => {
  const { client, store, prepared } = await platform(t);
  for (const bad of [
    { id: "removed", name: "Removed", recipeName: "@zelavis/app" },
    { id: "blank-recipe", name: "Blank", recipeName: "   " },
    { id: "mixed", name: "Mixed", recipeName: "acme/blog", engineVersion: "1.0.0" },
    { id: "method-native", name: "Method", method: "js" },
    { id: "software-native", name: "Software", softwareVersion: "1.0.0" },
    { id: "packages-native", name: "Packages", installHostPackages: false },
    { id: "bad-start", name: "BadStart", start: "yes" },
    { id: "a".repeat(257), name: "TooLong" },
    { id: "long-ver", name: "LongVer", engineVersion: `1.0.0-${"a".repeat(60)}` },
  ]) {
    await assert.rejects(client.projects.create(bad), { status: 400 }, JSON.stringify(bad));
    assert.equal(await store.get("projects", bad.id), undefined);
  }
  assert.equal(prepared.length, 0);
  const created = await client.projects.create({ id: "valid", name: "Valid", engineVersion: "1.0.0" });
  assert.equal(created.engineVersion, "1.0.0");
  await assert.rejects(client.projects.upgrade("valid", { recipeName: "acme/blog" }), { status: 400 });
  await assert.rejects(client.projects.upgrade("valid", { dataLayoutOnly: false }), { status: 400 });
  await assert.rejects(client.projects.upgrade("valid", { extra: true }), { status: 400 });
});

test("a failed handover lock commit restores engine and durable selection", async t => {
  const { client, selected, store } = await platform(t, true);
  const old = await client.projects.create({ id: "old", name: "Old", engineVersion: "1.0.0" });
  await assert.rejects(client.projects.switchVersion(old.id, "2.0.0"), { status: 500 });
  const restored = await client.projects.get(old.id);
  assert.equal(restored.engineVersion, "1.0.0");
  assert.equal("recipe" in restored, false);
  assert.equal(restored.runtime.url, old.runtime.url); assert.equal(restored.runtimeUpdate, undefined);
  assert.equal(selected.get(old.id), "1.0.0"); assert.equal((await store.get("projects", old.id)).value.engineVersion, "1.0.0");
});

test("version controls enforce exact versions, Project permission and deletion precedence", async t => {
  const { client, zv, store } = await platform(t);
  await client.projects.create({ id: "old", name: "Old", engineVersion: "1.0.0" });
  for (const version of ["latest", "^2.0.0", "../2.0.0", ""]) await assert.rejects(client.projects.switchVersion("old", version), { status: 400 });
  await assert.rejects(client.projects.create({ id: "bad", name: "Bad", engineVersion: 17 }), { status: 400 });
  assert.equal(await store.get("projects", "bad"), undefined);
  const viewer = createZelavisClient({ baseUrl: "http://localhost", fetch: (url, init) => zv.fetch(new Request(url, init), { principal: { id: "viewer", type: "user", permissions: ["project.view"] } }) });
  await assert.rejects(viewer.projects.switchVersion("old", "2.0.0"), { status: 403 });
  await assert.rejects(client.projects.versions("missing"), { status: 404 });
  const record = await store.get("projects", "old");
  await store.set("projects", "old", { ...record.value, deletion: { status: "failed", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), participants: ["runtime"], completedParticipants: [], error: "cleanup failed" } });
  await assert.rejects(client.projects.switchVersion("old", "2.0.0"), { status: 409 });
  assert.equal((await store.get("projects", "old")).value.engineVersion, "1.0.0");
});

test("CLI version operations use the SDK routes and return matching locks", async t => {
  const { client, fetcher } = await platform(t);
  await client.projects.create({ id: "old", name: "Old", engineVersion: "1.0.0" });
  const previous = { fetch: globalThis.fetch, log: console.log };
  const output = [];
  try {
    globalThis.fetch = fetcher; console.log = text => output.push(JSON.parse(text));
    await runCli(["projects", "versions", "old", "--json"]);
    await runCli(["projects", "switch-version", "old", "--engine-version", "2.0.0", "--json"]);
    assert.equal(output[0].current, "1.0.0"); assert.equal(output[1].project.engineVersion, "2.0.0");
    assert.equal("recipe" in output[1].project, false);
  } finally { globalThis.fetch = previous.fetch; console.log = previous.log; }
});

test("a stopped version switch restores prepared engine selection if the registry commit fails", async t => {
  const { client, selected } = await platform(t, true);
  await client.projects.create({ id: "stopped", name: "Stopped", engineVersion: "1.0.0", start: false });
  await assert.rejects(client.projects.switchVersion("stopped", "2.0.0"), { status: 500 });
  assert.equal(selected.get("stopped"), "1.0.0");
  assert.equal((await client.projects.get("stopped")).engineVersion, "1.0.0");
  const started = await client.projects.start("stopped");
  assert.equal(started.engineVersion, "1.0.0");
  assert.equal("recipe" in started, false);
  assert.equal(started.runtime.status, "running");
});

test("remote placement cannot be changed through a local engine selector", async t => {
  const { client, store, selected } = await platform(t);
  await client.projects.create({ id: "remote", name: "Remote", engineVersion: "1.0.0", start: false });
  const previous = await store.get("projects", "remote");
  await store.set("projects", "remote", { ...previous.value, placement: { nodeId: "another-node" } });
  assert.equal((await client.projects.versions("remote")).selectable, false);
  await assert.rejects(client.projects.switchVersion("remote", "2.0.0"), { status: 409 });
  assert.equal(selected.get("remote"), "1.0.0");
  assert.equal((await store.get("projects", "remote")).value.engineVersion, "1.0.0");
});

test("auto-update policy chooses the greatest eligible stable engine version and ignores major/prerelease jumps", async t => {
  const { client, selected } = await platform(t, false, ["3.0.0", "2.1.0-alpha.1", "2.1.0", "2.0.1", "2.0.0"]);
  await client.projects.create({ id: "auto", name: "Auto", engineVersion: "2.0.0" });
  await client.projects.setUpdatePolicy("auto", { mode: "auto", channel: "patch" });
  await client.projects.upgrade("auto", { engineVersion: "2.0.1" });
  assert.equal(selected.get("auto"), "2.0.1");
  await assert.rejects(client.projects.upgrade("auto", { engineVersion: "2.0.1" }), { status: 409 });
  assert.equal(ZELAVIS_VERSION.length > 0, true);
});
