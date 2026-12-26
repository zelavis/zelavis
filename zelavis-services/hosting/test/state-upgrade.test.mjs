import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Effect } from "effect";
import { openTemporaryDatabase } from "../../../packages/zelavis/test/_database.mjs";
import { runtimeApiFor } from "../../../packages/zelavis/dist/db/runtime-api.js";
import { hostingPlans } from "../dist/plans.js";
import { hostingStore } from "../dist/runtime.js";
import { upgradeHostingState } from "../dist/state-upgrade.js";

// Written by the published packages: four plans, and two Projects a customer created on the first.
const published = JSON.parse(await readFile(new URL("fixtures/hosting-1.0.0-alpha.1.json", import.meta.url), "utf8"));
const collections = ["hosting_plans", "hosting_provisions"];

async function stored(t, records) {
  const { database } = await openTemporaryDatabase(t);
  const store = hostingStore(runtimeApiFor(database));
  for (const collection of collections) {
    await Effect.runPromise(store.ensure(collection));
    for (const { id, data } of records[collection]) await store.documents.insert({ collection, id, data });
  }
  const read = async collection => Object.fromEntries((await store.documents.findMany({ collection, limit: 50 })).map(({ id, data }) => [id, data]));
  return { store, read, upgrade: () => Effect.runPromise(upgradeHostingState(store, collections)) };
}

test("the plans and provisions of the published release keep what they sold", async t => {
  const { store, read, upgrade } = await stored(t, published);
  await upgrade();
  const plans = await read("hosting_plans");
  assert.deepEqual(Object.fromEntries(Object.entries(plans).map(([id, record]) => [id, record.current.limits])), {
    starter: { projects: 2, zelavis: true },
    anything: { projects: 1, zelavis: true },
    wordpress: { projects: 1, zelavis: false, recipes: ["@zelavis/wordpress"] },
    mixed: { projects: 1, zelavis: true, recipes: ["@zelavis/wordpress"] },
  });
  for (const { id, data } of published.hosting_plans) {
    assert.deepEqual({ ...plans[id].current, limits: undefined }, { ...data.current, limits: undefined });
    assert.equal((await Effect.runPromise(hostingPlans(store).requirePlan(id))).id, id, "the current release reads it");
  }
  const provisions = await read("hosting_provisions");
  for (const { id, data } of published.hosting_provisions) {
    const { recipeName, ...kept } = data;
    assert.equal(recipeName, "@zelavis/app");
    assert.deepEqual(provisions[id], { ...kept, kind: "zelavis" });
    assert.deepEqual((await store.documents.findById({ collection: "hosting_state", id: `hosting_provisions:${id}` })).data, { original: data });
  }
  await upgrade();
  assert.deepEqual([await read("hosting_plans"), await read("hosting_provisions")], [plans, provisions], "a second start changes nothing");
});

test("an upgrade cut short is finished by the next start", async t => {
  const { store, read, upgrade } = await stored(t, published);
  await upgrade();
  const whole = await read("hosting_plans");
  const [first] = published.hosting_plans;
  await store.documents.delete({ collection: "hosting_state", id: "format" });
  await store.documents.update({ collection: "hosting_plans", id: first.id, data: first.data, mode: "replace" });
  await upgrade();
  assert.deepEqual(await read("hosting_plans"), whole);
});

test("an unfinished plan and a recipe Project are carried over, and an unknown shape stops the upgrade before it changes anything", async t => {
  const [plan] = published.hosting_plans, [provision] = published.hosting_provisions;
  const records = { hosting_plans: [{ id: plan.id, data: { current: plan.data.current, pending: plan.data.current } }],
    hosting_provisions: [{ id: provision.id, data: { ...provision.data, recipeName: "@zelavis/wordpress", state: "reserved" } }] };
  const good = await stored(t, records);
  await good.upgrade();
  assert.equal((await good.read("hosting_plans"))[plan.id].pending.limits.zelavis, true);
  assert.deepEqual((await good.read("hosting_provisions"))[provision.id], { ...records.hosting_provisions[0].data, kind: "recipe" });

  const { recipeName: _recipeName, ...shapeless } = provision.data;
  const bad = await stored(t, { ...records, hosting_provisions: [{ id: provision.id, data: shapeless }] });
  await assert.rejects(bad.upgrade(), error => /hosting_provisions\/h-[a-z0-9]+ has no published shape/.test(error.message));
  assert.deepEqual((await bad.read("hosting_plans"))[plan.id], records.hosting_plans[0].data);
});
