import assert from "node:assert/strict";
import test from "node:test";

import {
  createMemorySystemStore,
  createProjectManager,
  isAutoUpdateEligible,
  normalizeProjectUpdatePolicy,
  zelavis,
} from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { runCli } from "../dist/cli/commands.js";

const OWNER = { principal: { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] } };
const VIEWER = {
  principal: {
    id: "viewer",
    type: "user",
    roles: ["viewer"],
    permissions: [],
    grants: [{ permission: "project.view", scope: { type: "project", projectId: "site" } }],
  },
};

function recipe(name, version) {
  return {
    service: { name, kind: "app", version, marketplace: { title: name }, project: { runtimeKinds: ["native"] } },
    specifier: name,
    status: "available",
    source: "community",
  };
}

function projectRuntime() {
  const running = new Set();
  const events = [];
  return {
    events,
    name: "test-runtime",
    runtimeKinds: ["native"],
    capabilities: () => ({ statelessRuntimeReplicas: false }),
    async prepare(project, lock) { events.push(`prepare ${project.id} ${lock.version}`); },
    async start(project) { running.add(project.id); events.push(`start ${project.id} ${project.recipe.version}`); return { status: "running", url: "http://127.0.0.1:1" }; },
    async stop(id) { running.delete(id); events.push(`stop ${id}`); return { status: "stopped" }; },
    async status(id) { return running.has(id) ? { status: "running", url: "http://127.0.0.1:1" } : { status: "stopped" }; },
    async logs() { return []; },
    async destroy(id) { running.delete(id); },
    async close() {},
  };
}

test("normalizeProjectUpdatePolicy and isAutoUpdateEligible validate channels, major boundaries, and UTC windows", () => {
  assert.deepEqual(normalizeProjectUpdatePolicy({ mode: "manual" }), { mode: "manual" });
  assert.deepEqual(normalizeProjectUpdatePolicy({ mode: "auto" }), { mode: "auto", channel: "patch" });
  assert.deepEqual(
    normalizeProjectUpdatePolicy({ mode: "auto", channel: "minor", window: { startHourUtc: 22, endHourUtc: 4 } }),
    { mode: "auto", channel: "minor", window: { startHourUtc: 22, endHourUtc: 4 } },
  );

  for (const invalid of [
    null,
    "auto",
    { mode: "nightly" },
    { mode: "manual", channel: "patch" },
    { mode: "auto", channel: "major" },
    { mode: "auto", window: { startHourUtc: 3, endHourUtc: 3 } },
    { mode: "auto", window: { startHourUtc: -1, endHourUtc: 4 } },
    { mode: "auto", window: { startHourUtc: 0, endHourUtc: 24 } },
    { mode: "auto", extra: true },
  ]) {
    assert.throws(() => normalizeProjectUpdatePolicy(invalid), /Update policy|window|Unknown/);
  }

  const patchPolicy = normalizeProjectUpdatePolicy({ mode: "auto", channel: "patch", window: { startHourUtc: 2, endHourUtc: 5 } });
  assert.equal(isAutoUpdateEligible("1.0.0", "1.0.1", patchPolicy, 1), false, "outside window");
  assert.equal(isAutoUpdateEligible("1.0.0", "1.0.1", patchPolicy, 2), true, "at window start");
  assert.equal(isAutoUpdateEligible("1.0.0", "1.0.1", patchPolicy, 5), false, "at window end (exclusive)");
  assert.equal(isAutoUpdateEligible("1.0.0", "1.1.0", patchPolicy, 3), false, "minor jump refused on patch channel");
  assert.equal(isAutoUpdateEligible("1.0.0", "2.0.0", patchPolicy, 3), false, "major jump always refused");

  const overnightMinor = normalizeProjectUpdatePolicy({ mode: "auto", channel: "minor", window: { startHourUtc: 22, endHourUtc: 4 } });
  assert.equal(isAutoUpdateEligible("1.0.1", "1.2.0", overnightMinor, 23), true);
  assert.equal(isAutoUpdateEligible("1.0.1", "1.2.0", overnightMinor, 2), true);
  assert.equal(isAutoUpdateEligible("1.0.1", "1.2.0", overnightMinor, 12), false);
  assert.equal(isAutoUpdateEligible("1.2.0", "2.0.0", overnightMinor, 23), false, "major jump refused on minor channel too");
});

test("reconcile honors manual default, patch/minor channels, and UTC maintenance windows", async (t) => {
  const store = createMemorySystemStore();
  const runtime = projectRuntime();
  let shippedVersion = "1.0.0";
  let currentUtc = new Date("2026-11-29T14:00:00.000Z");

  const manager = await createProjectManager({
    store,
    runtime,
    projectRecipes: async () => [recipe("acme/site", shippedVersion)],
    now: () => currentUtc,
  });
  t.after(() => manager.close());

  await manager.create({ id: "site", name: "Site", recipeName: "acme/site" });
  assert.deepEqual(await manager.updatePolicy("site"), { mode: "manual" });

  // Ship 1.0.1: manual default never auto-upgrades on reconcile
  shippedVersion = "1.0.1";
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.0.0");

  // Opt into auto patch updates with a 02:00-05:00 UTC maintenance window
  await manager.setUpdatePolicy("site", {
    mode: "auto",
    channel: "patch",
    window: { startHourUtc: 2, endHourUtc: 5 },
  });

  // At 14:00 UTC (outside window), reconcile leaves 1.0.0 untouched
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.0.0");

  // Inside the 02:00-05:00 UTC window, reconcile upgrades 1.0.0 -> 1.0.1
  currentUtc = new Date("2026-11-29T03:00:00.000Z");
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.0.1");

  // Ship 1.1.0: patch channel refuses a minor bump even inside the window
  shippedVersion = "1.1.0";
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.0.1");

  // Switch policy to minor channel -> reconcile upgrades 1.0.1 -> 1.1.0
  await manager.setUpdatePolicy("site", {
    mode: "auto",
    channel: "minor",
    window: { startHourUtc: 2, endHourUtc: 5 },
  });
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.1.0");

  // Ship 2.0.0: major versions are never auto-upgraded
  shippedVersion = "2.0.0";
  await manager.reconcile();
  assert.equal((await manager.get("site")).recipe.version, "1.1.0");
});

test("update-policy has HTTP, SDK, and CLI parity and enforces permissions", async (t) => {
  const store = createMemorySystemStore();
  const runtime = projectRuntime();
  const zv = await zelavis({
    systemStore: store,
    projectRuntime: runtime,
    serviceRegistry: { catalog: [recipe("acme/site", "1.0.0")] },
  });
  t.after(() => zv.close());

  const ownerFetch = (url, init) => zv.fetch(new Request(url, init), OWNER);
  const viewerFetch = (url, init) => zv.fetch(new Request(url, init), VIEWER);
  const client = createZelavisClient({ baseUrl: "http://localhost", fetch: ownerFetch });
  const viewerClient = createZelavisClient({ baseUrl: "http://localhost", fetch: viewerFetch });

  await client.projects.create({ id: "site", name: "Site", recipeName: "acme/site" });
  assert.deepEqual(await viewerClient.projects.updatePolicy("site"), { mode: "manual" });

  // Viewer cannot mutate the update policy (requires project.runtime.manage)
  await assert.rejects(() => viewerClient.projects.setUpdatePolicy("site", { mode: "auto", channel: "patch" }));

  const updated = await client.projects.setUpdatePolicy("site", {
    mode: "auto",
    channel: "minor",
    window: { startHourUtc: 1, endHourUtc: 4 },
  });
  assert.equal(updated.mode, "auto");
  assert.equal(updated.channel, "minor");
  assert.deepEqual(updated.window, { startHourUtc: 1, endHourUtc: 4 });

  // CLI parity: read and reset to manual
  const original = { fetch: globalThis.fetch, log: console.log, error: console.error };
  const out = [];
  globalThis.fetch = ownerFetch;
  console.log = (value) => out.push(value);
  try {
    await runCli(["projects", "update-policy", "site", "--url", "http://localhost/zelavis", "--json"]);
    assert.equal(JSON.parse(out.pop()).channel, "minor");

    await runCli([
      "projects",
      "set-update-policy",
      "site",
      "--data",
      JSON.stringify({ mode: "manual" }),
      "--url",
      "http://localhost/zelavis",
      "--json",
    ]);
    assert.equal(JSON.parse(out.pop()).mode, "manual");
  } finally {
    globalThis.fetch = original.fetch;
    console.log = original.log;
    console.error = original.error;
  }
});
