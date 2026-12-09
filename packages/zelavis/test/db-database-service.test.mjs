import assert from "node:assert/strict";
import test from "node:test";
import { createServiceRuntime } from "../dist/core/index.js";
import { defineDatabaseService } from "../dist/db/index.js";
import { TenantDivided, TenantMoving, TimeSeriesMapFailed } from "../dist/db/errors.js";
import { openTemporaryDatabase } from "./_database.mjs";

/**
 * The dashboard's own principal: an operator browsing the database.
 *
 * `database.inspect` is what lets a caller name the Tenant it addresses, which
 * every case below does. An App client holds no inspect authority and is
 * confined to its own Tenant; that boundary is covered separately.
 */
const operator = {
  id: "operator",
  type: "user",
  permissions: ["database.inspect", "database.read", "database.write", "database.define"],
};

const call = (route, { service, params = {}, query = "", body, principal = operator } = {}) =>
  route.handler({
    service,
    params,
    query: new URLSearchParams(query),
    body,
    principal,
    headers: {},
    request: undefined,
  });

const routeOf = (service, id) => {
  const routes = service.api.v1;
  const found = routes.find((route) => route.id === id);
  assert.ok(found, `route ${id} should exist`);
  return found;
};

test("the database service mounts the same routes on the db runtime API", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const runtime = await createServiceRuntime({
    services: [defineDatabaseService(api)],
    prefix: "/api",
  });

  assert.equal(runtime.services["@zelavis/db"].service, api);
  assert.equal("services" in runtime.services["@zelavis/db"], false);
  assert.deepEqual(
    runtime.routes.map((route) => route.fullPath),
    [
      "/api/database/tenants",
      "/api/database/tenants/overview",
      "/api/database/tenants/:tenantId",
      "/api/database/tenants/:tenantId/branch",
      "/api/database/tenants/:tenantId/merge",
      "/api/database/workflows/executions",
      "/api/database/tenants/:tenantId/recovery",
      "/api/database/tenants/:tenantId/export",
"/api/database/followers/feed",
      "/api/database/followers/partitions",
      "/api/database/followers/declarations",
      "/api/database/followers/:partition/stats",
      "/api/database/followers/:partition/records",
      "/api/database/followers/:partition/log",
      "/api/database/followers/:partition/holds",
      "/api/database/followers/:partition/holds/:holdId",
      "/api/database/followers/:partition/lease",
      "/api/database/followers/:partition/lease/promote",
      "/api/database/followers/:partition/lease/demote",
      "/api/database/followers/:partition/acknowledgments",
      "/api/database/followers/:partition/acknowledgments",
            "/api/database/entities/:type/:id/messages",
      "/api/database/entities/:type/:id/messages/:messageKey",
      "/api/database/entities/:type/:id/messages/:messageKey/cancel",
      "/api/database/entities/:type/:id/state",
      "/api/database/entities/:type/:id/mailbox",
      "/api/database/entities/:type/list",
      "/api/database/maintenance/images",
      "/api/database/maintenance/images",
      "/api/database/maintenance/backup-schedules",
      "/api/database/maintenance/backup-schedules",
      "/api/database/maintenance/backup-schedules/:name",
      "/api/database/maintenance/backup-schedules/:name/run",
      "/api/database/maintenance/backup-runs",
      "/api/database/maintenance/backup-schedules/:name/runs/:runId/verify",
      "/api/database/maintenance/backup-schedules/:name/drill",
      "/api/database/maintenance/backup-schedules/:name/runs/:runId/restore",
      "/api/database/shards",
      "/api/database/shards/operation",
      "/api/database/shards/place",
      "/api/database/shards/:shardId/release",
      "/api/database/shards/:shardId/replicate",
      "/api/database/shards/:shardId/unreplicate",
      "/api/database/maintenance/storage",
      "/api/database/maintenance/storage",
      "/api/database/maintenance/images/prune",
      "/api/database/maintenance/images/:name/verify",
      "/api/database/maintenance/images/:name",
      "/api/database/cross-tenant-indexes",
      "/api/database/cross-tenant-indexes",
      "/api/database/cross-tenant-indexes/:name",
      "/api/database/cross-tenant-indexes/:name",
      "/api/database/cross-tenant-indexes/:name/refresh",
      "/api/database/cross-tenant-indexes/:name/query",
      "/api/database/menu/tables",
      "/api/database/events/read",
      "/api/database/health",
      "/api/database/documents/collections",
      "/api/database/documents/collections/:collection/modalities",
      "/api/database/documents/collections",
      "/api/database/documents/collections/:collection",
      "/api/database/documents/write",
      "/api/database/documents/:collection",
      "/api/database/documents/:collection/:id",
      "/api/database/documents/:collection/by-ids",
      "/api/database/documents/:collection/search-statistics",
      "/api/database/documents/:collection/scatter",
      "/api/database/documents/:collection/query",
      "/api/database/documents/:collection/page",
      "/api/database/documents/:collection/traverse",
      "/api/database/documents/:collection/covariance",
      "/api/database/documents/:collection/histogram",
      "/api/database/documents/:collection/imports/plan",
      "/api/database/documents/:collection/imports/run",
      "/api/database/documents/:collection/imports/verify",
      "/api/database/documents/:collection/summarize",
      "/api/database/documents/:collection/summarize-by",
      "/api/database/documents/collections/:collection/count",
      "/api/database/documents/collections/:collection/exists",
      "/api/database/documents/:collection/related",
      "/api/database/documents/:collection/analyzer",
      "/api/database/documents/:collection/columns",
      "/api/database/documents/:collection/geometry",
      "/api/database/documents/:collection/embedding",
      "/api/database/documents/:collection/indexes",
      "/api/database/documents/:collection/indexes/:name",
      "/api/database/documents/:collection/checks",
      "/api/database/documents/:collection/checks/:name",
      "/api/database/documents/:collection/references",
      "/api/database/documents/:collection/references/:name",
      "/api/database/documents/:collection/:id",
      "/api/database/documents/:collection/:id",
      "/api/database/kv/:namespace/:key",
      "/api/database/kv/:namespace/:key",
      "/api/database/kv/:namespace/:key/exists",
      "/api/database/kv/:namespace/:key",
      "/api/database/kv/:namespace/scan",
      "/api/database/kv/:namespace/changes",
      "/api/database/kv/:namespace/write",
      "/api/database/kv/:namespace",
      "/api/database/kv/:namespace",
      "/api/database/outbox/messages",
      "/api/database/outbox/messages",
      "/api/database/outbox/messages/remove",
      "/api/database/schemas/collections/export",
      "/api/database/schemas/collections/import",
      "/api/database/schemas/collections/types",
      "/api/database/schemas/collections",
      "/api/database/schemas/collections/activations",
      "/api/database/schemas/collections/activations/resume",
      "/api/database/schemas/:collection",
      "/api/database/schemas/:collection",
      "/api/database/schemas/:collection/activate",
      "/api/database/schemas/:collection/validate",
      "/api/database/aggregates",
      "/api/database/aggregates",
      "/api/database/aggregates/:name",
      "/api/database/aggregates/:name/refresh",
      "/api/database/aggregates/:name",
      "/api/database/timeseries/series",
      "/api/database/timeseries/:series/range",
      "/api/database/timeseries/:series/aggregate",
      "/api/database/timeseries/:series/windows",
      "/api/database/timeseries/:series/moving",
      "/api/database/timeseries/:series/histogram",
      "/api/database/timeseries/:series/interpolate",
      "/api/database/timeseries/:series/ingest",
      "/api/database/maintenance/system/views",
      "/api/database/maintenance/system/views/:view",
      "/api/database/maintenance/documents/rewrite",
      "/api/database/maintenance/backups/export",
      "/api/database/maintenance/backups/restore",
    ],
  );
});

test("health reports the topology now that a sharded database answers it", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);

  const response = await call(routeOf(service, "database.health"), { service: api });

  assert.equal(response.body.status, "ok");
  assert.equal(response.body.shards, 2);
  assert.equal(response.body.partitionMapVersion, 1);
  assert.ok(response.body.virtualRanges > 0);
});

test("the tables menu lists a Tenant's collections and its system views", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  await api.forTenant("acme").documents.createCollection({ name: "products" });

  const response = await call(routeOf(service, "database.menu.tables"), {
    service: api,
    query: "tenantId=acme",
  });

  assert.deepEqual(
    response.body.items.map((item) => item.title),
    [
      "products",
      "System · Collections",
      "System · Events",
      "System · Schemas",
      "System · Projections",
      "System · Time series",
    ],
  );
});

test("tagged failures choose their own status code", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const createCollection = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const queryView = routeOf(service, "database.system-views.query");

  const created = await call(createCollection, {
    service: api,
    body: { tenantId: "acme", name: "products" },
  });
  const duplicate = await call(createCollection, {
    service: api,
    body: { tenantId: "acme", name: "products" },
  });
  const reserved = await call(createCollection, {
    service: api,
    body: { tenantId: "acme", name: "zv_secret" },
  });
  const missingCollection = await call(insert, {
    service: api,
    params: { collection: "absent" },
    body: { tenantId: "acme", data: {} },
  });
  const missingTenant = await call(createCollection, {
    service: api,
    body: { name: "products" },
  });
  const unknownView = await call(queryView, {
    service: api,
    params: { view: "nonsense" },
    query: "tenantId=acme",
  });

  assert.equal(created.status, 201);
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /already exists/);
  assert.equal(reserved.status, 400);
  assert.match(reserved.body.error, /reserved/);
  assert.equal(missingCollection.status, 404);
  assert.match(missingCollection.body.error, /does not exist/);
  assert.equal(missingTenant.status, 400);
  assert.match(missingTenant.body.error, /Tenant ID/);
  assert.equal(unknownView.status, 404);
  assert.match(unknownView.body.error, /Unknown logical database system view/);
});

test("a missing document is 404 even though the store answers with undefined", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  await api.forTenant("acme").documents.createCollection({ name: "products" });

  const response = await call(routeOf(service, "database.documents.get"), {
    service: api,
    params: { collection: "products", id: "absent" },
    query: "tenantId=acme",
  });

  assert.equal(response.status, 404);
});

test("KV routes read and write the same collection records", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  await api.forTenant("acme").documents.createCollection({ name: "settings" });

  const stored = await call(routeOf(service, "database.kv.set"), {
    service: api,
    params: { namespace: "settings", key: "theme" },
    body: { tenantId: "acme", value: { mode: "dark" }, ifAbsent: true },
  });
  assert.equal(stored.body.version, 1);
  assert.deepEqual(
    (await api.forTenant("acme").documents.findById({ collection: "settings", id: "theme" })).data,
    { mode: "dark" },
  );

  const found = await call(routeOf(service, "database.kv.get"), {
    service: api,
    params: { namespace: "settings", key: "theme" },
    query: "tenantId=acme",
  });
  assert.deepEqual(found.body.value, { mode: "dark" });

  const page = await call(routeOf(service, "database.kv.scan"), {
    service: api,
    params: { namespace: "settings" },
    body: { tenantId: "acme", prefix: "the" },
  });
  assert.deepEqual(page.body.entries.map((entry) => entry.key), ["theme"]);

  const changesRoute = routeOf(service, "database.kv.changes");
  const changes = await call(changesRoute, {
    service: api,
    params: { namespace: "settings" },
    body: { tenantId: "acme" },
  });
  assert.deepEqual(changes.body.changes.map((change) => [change.type, change.key]), [["set", "theme"]]);
  assert.equal(changes.body.more, false);
  assert.deepEqual(
    changes.body,
    await api.forTenant("acme").kv.changes("settings"),
    "HTTP answers exactly what the JS API answers",
  );
  const caughtUp = await call(changesRoute, {
    service: api,
    params: { namespace: "settings" },
    body: { tenantId: "acme", after: changes.body.cursor },
  });
  assert.deepEqual(caughtUp.body, { changes: [], cursor: changes.body.cursor, more: false });
});

test("schemas are saved, activated and listed per Tenant", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const save = routeOf(service, "database.schemas.save");
  const field = (name) => ({
    name,
    field: { _tag: "TextField", label: name, required: true },
  });

  const first = await call(save, {
    service: api,
    params: { collection: "products" },
    body: { tenantId: "acme", version: 1, activate: true, fields: [field("name")] },
  });
  await call(save, {
    service: api,
    params: { collection: "products" },
    body: { tenantId: "acme", version: 2, fields: [field("name"), field("status")] },
  });
  const activated = await call(routeOf(service, "database.schemas.activate"), {
    service: api,
    params: { collection: "products" },
    body: { tenantId: "acme", version: 2 },
  });
  const listed = await call(routeOf(service, "database.schemas.versions.list"), {
    service: api,
    params: { collection: "products" },
    query: "tenantId=acme",
  });
  const otherTenant = await call(routeOf(service, "database.schemas.list"), {
    service: api,
    query: "tenantId=globex",
  });

  assert.equal(first.status, 201);
  assert.equal(activated.body.version, 2);
  assert.deepEqual(
    listed.body.schemas.map((schema) => ({
      version: schema.version,
      active: schema.active,
    })),
    [
      { version: 1, active: false },
      { version: 2, active: true },
    ],
  );
  assert.deepEqual(otherTenant.body.collections, []);
});

test("a write that violates the active schema is a 400 naming the field", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const tenant = api.forTenant("acme");
  await tenant.documents.createCollection({ name: "products" });
  await tenant.schemas.save({
    collection: "products",
    version: 1,
    activate: true,
    fields: [
      { name: "name", field: { _tag: "TextField", label: "Name", required: true } },
    ],
  });

  const response = await call(routeOf(service, "database.documents.insert"), {
    service: api,
    params: { collection: "products" },
    body: { tenantId: "acme", data: { name: 42 } },
  });

  assert.equal(response.status, 400);
  assert.match(response.body.error, /name/);
});

test("backups are exported and restored through the Tenant", async (t) => {
  const source = await openTemporaryDatabase(t);
  const target = await openTemporaryDatabase(t);
  const service = defineDatabaseService(source.api);
  await source.api.forTenant("acme").documents.createCollection({ name: "products" });
  await source.api.forTenant("acme").documents.insert({
    collection: "products",
    id: "p1",
    data: { name: "Coffee" },
  });

  const exported = await call(routeOf(service, "database.backups.export"), {
    service: source.api,
    body: { tenantId: "acme" },
  });
  const restored = await call(routeOf(service, "database.backups.restore"), {
    service: target.api,
    body: { tenantId: "acme", backup: exported.body },
  });
  const mismatched = await call(routeOf(service, "database.backups.restore"), {
    service: target.api,
    body: { tenantId: "globex", backup: exported.body },
  });

  assert.equal(exported.body.tenantId, "acme");
  assert.ok(restored.body.events > 0);
  assert.equal(
    (
      await target.api
        .forTenant("acme")
        .documents.findById({ collection: "products", id: "p1" })
    ).data.name,
    "Coffee",
  );
  assert.equal(mismatched.status, 400);
});

test("listing time series names the Tenant that owns them", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const list = routeOf(service, "database.timeseries.list");

  const scoped = await call(list, { service: api, query: "tenantId=acme" });
  const unscoped = await call(list, { service: api });

  assert.deepEqual(scoped.body.series, []);
  assert.equal(unscoped.status, 400);
  assert.match(unscoped.body.error, /Tenant ID/);
});

test("documents page through a collection in order, and a misused cursor is a 400", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const createCollection = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const page = routeOf(service, "database.documents.page");
  const params = { collection: "products" };

  await call(createCollection, { service: api, body: { tenantId: "acme", name: "products" } });
  for (const [id, price] of [["a", 30], ["b", 10], ["c", 20], ["d", 40], ["e", 10]]) {
    await call(insert, { service: api, params, body: { tenantId: "acme", id, data: { price } } });
  }

  const seen = [];
  let after;
  for (let pages = 0; pages < 10; pages++) {
    const response = await call(page, {
      service: api, params,
      body: { tenantId: "acme", orderBy: [{ path: "price" }], limit: 2, ...(after === undefined ? {} : { after }) },
    });
    assert.ok(Array.isArray(response.body.documents), "a page carries its documents");
    assert.ok(response.body.documents.length > 0, "no empty page");
    seen.push(...response.body.documents.map((document) => document.id));
    after = response.body.next;
    if (after === undefined) break;
  }
  // Ties keep insertion order, so b before e.
  assert.deepEqual(seen, ["b", "e", "c", "a", "d"]);

  const first = await call(page, {
    service: api, params, body: { tenantId: "acme", orderBy: [{ path: "price" }], limit: 2 },
  });
  const otherRead = await call(page, {
    service: api, params,
    body: { tenantId: "acme", orderBy: [{ path: "price", direction: "desc" }], after: first.body.next },
  });
  const twoSorts = await call(page, {
    service: api, params, body: { tenantId: "acme", orderBy: [{ path: "price" }, { path: "id" }] },
  });
  const tooMany = await call(page, { service: api, params, body: { tenantId: "acme", limit: 5000 } });

  assert.equal(otherRead.status, 400);
  assert.equal(typeof otherRead.body.error, "string");
  assert.equal(twoSorts.status, 400);
  assert.match(twoSorts.body.error, /composite index/);
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error, /limit/);
});

test("an index created through the service lets a page order by two fields", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const params = { collection: "products" };
  const createIndex = routeOf(service, "database.indexes.create");
  const page = routeOf(service, "database.documents.page");

  await call(routeOf(service, "database.collections.create"), { service: api, body: { tenantId: "acme", name: "products" } });
  for (const [id, category, price] of [["a", "tea", 3], ["b", "coffee", 5], ["c", "tea", 1]]) {
    await call(routeOf(service, "database.documents.insert"), {
      service: api, params, body: { tenantId: "acme", id, data: { category, price } },
    });
  }
  const orderBy = [{ path: "category" }, { path: "price", direction: "desc" }];

  const refused = await call(page, { service: api, params, body: { tenantId: "acme", orderBy } });
  const created = await call(createIndex, {
    service: api, params, body: { tenantId: "acme", name: "by_category_price", fields: orderBy },
  });
  const invalid = await call(createIndex, { service: api, params, body: { tenantId: "acme", name: "none", fields: [] } });
  const taken = await call(createIndex, {
    service: api, params, body: { tenantId: "acme", name: "by_category_price", fields: [{ path: "price" }] },
  });
  const ordered = await call(page, { service: api, params, body: { tenantId: "acme", orderBy } });
  const dropped = await call(routeOf(service, "database.indexes.drop"), {
    service: api, params: { ...params, name: "by_category_price" }, query: "tenantId=acme",
  });

  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /composite index/);
  assert.equal(created.status, 201);
  assert.equal(created.body.state, "ready");
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /1 to 8 fields/);
  assert.equal(taken.status, 409);
  assert.deepEqual(ordered.body.documents.map((document) => document.id), ["b", "a", "c"]);
  assert.deepEqual(dropped.body, { dropped: true });
});

test("constraints refuse through the service with the status each deserves", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const update = routeOf(service, "database.documents.update");

  await call(create, { service: api, body: { tenantId: "acme", name: "authors" } });
  const made = await call(create, {
    service: api,
    body: {
      tenantId: "acme", name: "posts",
      indexes: [{ name: "by_slug", fields: [{ path: "slug" }], unique: true }],
      checks: [{ name: "rated", where: [{ path: "stars", op: "lte", value: 5 }] }],
      references: [{ name: "author", path: "authorId", collection: "authors" }],
    },
  });
  const put = (id, data) => call(insert, { service: api, params: { collection: "posts" }, body: { tenantId: "acme", id, data } });
  const first = await put("p1", { slug: "a", stars: 3 });
  const taken = await put("p2", { slug: "a" });
  const unrated = await put("p3", { stars: 9 });
  const orphan = await put("p4", { authorId: "ghost" });
  const change = (body) => call(update, {
    service: api, params: { collection: "posts", id: "p1" }, body: { tenantId: "acme", data: { stars: 4 }, ...body },
  });
  const stale = await change({ precondition: [{ path: "stars", value: 2 }] });
  const outdated = await change({ expectedVersion: 7 });
  const current = await change({ expectedVersion: 1, precondition: [{ path: "stars", value: 3 }] });

  assert.equal(made.status, 201);
  assert.ok((first.status ?? 200) < 300);
  assert.equal(taken.status, 409);
  assert.match(taken.body.error, /by_slug/);
  assert.equal(unrated.status, 400);
  assert.match(unrated.body.error, /rated/);
  assert.equal(orphan.status, 409);
  assert.match(orphan.body.error, /ghost/);
  assert.equal(stale.status, 409);
  assert.equal(outdated.status, 409);
  assert.equal(current.body.version, 2);
});

test("checks, references and a rewrite are reachable over HTTP", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const remove = routeOf(service, "database.documents.delete");
  const posts = { collection: "posts" };
  const put = (id, data) => call(insert, { service: api, params: posts, body: { tenantId: "acme", id, data } });

  for (const name of ["authors", "posts"]) {
    await call(create, { service: api, body: { tenantId: "acme", name } });
  }
  await call(insert, { service: api, params: { collection: "authors" }, body: { tenantId: "acme", id: "a1", data: {} } });
  await put("p1", { stars: 3, authorId: "a1", status: "draft" });

  const check = await call(routeOf(service, "database.checks.add"), {
    service: api, params: posts,
    body: { tenantId: "acme", name: "rated", where: [{ path: "stars", op: "lte", value: 5 }] },
  });
  const reference = await call(routeOf(service, "database.references.add"), {
    service: api, params: posts,
    body: { tenantId: "acme", name: "author", path: "authorId", collection: "authors", onDelete: "restrict" },
  });
  const overrated = await put("p2", { stars: 9 });
  const orphan = await put("p3", { authorId: "ghost" });
  const held = await call(remove, {
    service: api, params: { collection: "authors", id: "a1" }, query: "tenantId=acme",
  });
  // A delete carries its conditions in the query string, where it has no body.
  const stale = await call(remove, {
    service: api, params: { collection: "posts", id: "p1" },
    query: `tenantId=acme&precondition=${encodeURIComponent(JSON.stringify([{ path: "status", value: "live" }]))}`,
  });
  const wrongVersion = await call(remove, {
    service: api, params: { collection: "posts", id: "p1" }, query: "tenantId=acme&expectedVersion=7",
  });
  const rewritten = await call(routeOf(service, "database.documents.rewrite"), {
    service: api, body: { tenantId: "acme", collection: "posts" },
  });
  const droppedCheck = await call(routeOf(service, "database.checks.drop"), {
    service: api, params: { collection: "posts", name: "rated" }, query: "tenantId=acme",
  });
  const droppedReference = await call(routeOf(service, "database.references.drop"), {
    service: api, params: { collection: "posts", name: "author" }, query: "tenantId=acme",
  });
  const allowed = await put("p4", { stars: 9, authorId: "ghost" });

  assert.equal(check.status, 201);
  assert.equal(reference.body.onDelete, "restrict");
  assert.equal(overrated.status, 400);
  assert.match(overrated.body.error, /rated/);
  assert.equal(orphan.status, 409);
  assert.equal(held.status, 409);
  assert.equal(stale.status, 409);
  assert.equal(wrongVersion.status, 409);
  assert.deepEqual(rewritten.body, { collections: 1, documents: 1 });
  assert.deepEqual([droppedCheck.body, droppedReference.body], [{ dropped: true }, { dropped: true }]);
  assert.ok((allowed.status ?? 200) < 300, "with both constraints gone, the write lands");
});

test("a join is asked for as data and answered over HTTP", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const query = routeOf(service, "database.documents.query");
  const page = routeOf(service, "database.documents.page");

  await call(create, { service: api, body: { tenantId: "acme", name: "authors" } });
  await call(create, {
    service: api,
    body: {
      tenantId: "acme", name: "posts",
      references: [{ name: "author", path: "authorId", collection: "authors" }],
    },
  });
  for (const [id, data] of [["a1", { country: "fr" }], ["a2", { country: "de" }]]) {
    await call(insert, { service: api, params: { collection: "authors" }, body: { tenantId: "acme", id, data } });
  }
  for (const [id, data] of [["p1", { authorId: "a1" }], ["p2", { authorId: "a2" }], ["p3", { authorId: "a1" }]]) {
    await call(insert, { service: api, params: { collection: "posts" }, body: { tenantId: "acme", id, data } });
  }
  const related = [{ reference: "author", where: [{ path: "country", value: "fr" }] }];
  const params = { collection: "posts" };

  const queried = await call(query, { service: api, params, body: { tenantId: "acme", related } });
  const paged = await call(page, { service: api, params, body: { tenantId: "acme", related, limit: 1 } });
  const unknown = await call(query, {
    service: api, params, body: { tenantId: "acme", related: [{ reference: "editor" }] },
  });

  assert.deepEqual(queried.body.documents.map((document) => document.id), ["p1", "p3"]);
  assert.deepEqual(paged.body.documents.map((document) => document.id), ["p1"]);
  assert.ok(paged.body.next, "a joined page continues like any other");
  assert.equal(unknown.status, 404);
  assert.match(unknown.body.error, /no reference named "editor"/);
});

test("a batch of document changes is applied as one over HTTP", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const write = routeOf(service, "database.documents.write");
  const get = routeOf(service, "database.documents.get");

  await call(create, { service: api, body: { tenantId: "acme", name: "authors" } });
  await call(create, {
    service: api,
    body: {
      tenantId: "acme", name: "posts",
      checks: [{ name: "rated", where: [{ path: "stars", op: "lte", value: 5 }] }],
      references: [{ name: "author", path: "authorId", collection: "authors" }],
    },
  });

  // The post names an author the same batch inserts.
  const landed = await call(write, {
    service: api,
    body: {
      tenantId: "acme",
      operations: [
        { _tag: "Insert", collection: "authors", id: "a1", data: { name: "Ann" } },
        { _tag: "Insert", collection: "posts", id: "p1", data: { authorId: "a1", stars: 3 } },
      ],
    },
  });
  const refused = await call(write, {
    service: api,
    body: {
      tenantId: "acme",
      operations: [
        { _tag: "Insert", collection: "authors", id: "a2", data: { name: "Bo" } },
        { _tag: "Insert", collection: "posts", id: "p2", data: { authorId: "a2", stars: 9 } },
      ],
    },
  });
  const orphan = await call(get, {
    service: api, params: { collection: "authors", id: "a2" }, query: "tenantId=acme",
  });

  assert.deepEqual(landed.body.written.map((entry) => entry._tag), ["Inserted", "Inserted"]);
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /rated/);
  assert.equal(orphan.status, 404, "the author its batch also asked for is not there either");
});

test("a search is declared and answered over HTTP", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const query = routeOf(service, "database.documents.query");
  const page = routeOf(service, "database.documents.page");
  const params = { collection: "posts" };

  await call(create, {
    service: api,
    body: {
      tenantId: "acme", name: "posts",
      analyzer: { fields: ["title"], version: 1, stopWords: ["the"] },
    },
  });
  await call(create, { service: api, body: { tenantId: "acme", name: "plain" } });
  for (const [id, title] of [["a", "The Quick Brown Fox"], ["b", "Brown bread"], ["c", "Something else"]]) {
    await call(insert, { service: api, params, body: { tenantId: "acme", id, data: { title } } });
  }

  const searched = await call(query, { service: api, params, body: { tenantId: "acme", search: "brown" } });
  const narrowed = await call(query, { service: api, params, body: { tenantId: "acme", search: "quick brown" } });
  const paged = await call(page, { service: api, params, body: { tenantId: "acme", search: "brown", limit: 1 } });
  const unanalyzed = await call(query, {
    service: api, params: { collection: "plain" }, body: { tenantId: "acme", search: "brown" },
  });

  assert.deepEqual(searched.body.documents.map((d) => d.id).sort(), ["a", "b"]);
  assert.deepEqual(narrowed.body.documents.map((d) => d.id), ["a"]);
  assert.equal(paged.body.documents.length, 1);
  assert.ok(paged.body.next, "a searched page continues like any other");
  assert.equal(unanalyzed.status, 400);
  assert.match(unanalyzed.body.error, /no analyzer/);
});

test("geometry is declared and queried over HTTP", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const create = routeOf(service, "database.collections.create");
  const insert = routeOf(service, "database.documents.insert");
  const query = routeOf(service, "database.documents.query");
  const params = { collection: "places" };
  const at = (lon, lat) => ({ type: "Point", coordinates: [lon, lat] });

  await call(create, {
    service: api,
    body: {
      tenantId: "acme", name: "places",
      spatial: { fields: ["where"], resolution: 9, version: 1 },
    },
  });
  await call(create, { service: api, body: { tenantId: "acme", name: "plain" } });
  for (const [id, lon, lat] of [["gate", 13.3777, 52.5163], ["eiffel", 2.2945, 48.8584]]) {
    await call(insert, { service: api, params, body: { tenantId: "acme", id, data: { where: at(lon, lat) } } });
  }

  const near = await call(query, {
    service: api, params,
    body: { tenantId: "acme", geometry: { field: "where", near: [13.3777, 52.5163], radius: 2000 } },
  });
  const wide = await call(query, {
    service: api, params,
    body: { tenantId: "acme", geometry: { field: "where", near: [13.3777, 52.5163], radius: 5000000 } },
  });
  const unindexed = await call(query, {
    service: api, params: { collection: "plain" },
    body: { tenantId: "acme", geometry: { field: "where", near: [0, 0], radius: 10 } },
  });

  assert.deepEqual(near.body.documents.map((d) => d.id), ["gate"]);
  assert.deepEqual(wide.body.documents.map((d) => d.id).sort(), ["eiffel", "gate"]);
  assert.equal(unindexed.status, 400);
  assert.match(unindexed.body.error, /does not index geometry/);
});

test("a collection declares its edges and measures over HTTP, and aggregates over them", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const tenantId = "acme";

  // Declared through the endpoint, not in process: the point of this test is
  // that the three declarations added since search and geometry are reachable.
  const created = await call(routeOf(service, "database.collections.create"), {
    service: api,
    body: {
      tenantId,
      name: "items",
      edges: [{ name: "related", path: "related", collection: "items" }],
      measures: [{ name: "price", path: "price" }],
    },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.measures, [{ name: "price", path: "price" }]);

  const insert = (id, data) =>
    call(routeOf(service, "database.documents.insert"), {
      service: api,
      params: { collection: "items" },
      body: { tenantId, id, data },
    });
  await insert("a", { price: 10, region: "eu", related: [] });
  await insert("b", { price: 20, region: "eu", related: ["a"] });
  await insert("c", { price: 30, region: "us", related: ["a", "b"] });

  const summary = await call(routeOf(service, "database.documents.summarize"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, measure: "price", op: "sum" },
  });
  assert.deepEqual(summary.body, { value: 60, documents: 3 });

  const filtered = await call(routeOf(service, "database.documents.summarize"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, measure: "price", op: "avg", where: [{ path: "region", value: "eu" }] },
  });
  assert.deepEqual(filtered.body, { value: 15, documents: 2 });

  const grouped = await call(routeOf(service, "database.documents.summarizeBy"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, measure: "price", op: "sum", groupBy: "region" },
  });
  assert.deepEqual(
    grouped.body.groups.map((group) => [group.key, group.value, group.documents]),
    [["eu", 30, 2], ["us", 30, 1]],
  );

  // A link filter reaches the query route, which it could not before.
  const linked = await call(routeOf(service, "database.documents.query"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, linked: { collection: "items", id: "c", edge: "related" } },
  });
  assert.deepEqual(linked.body.documents.map((doc) => doc.id).sort(), ["a", "b"]);

  // Inbound edge traversal via query route
  const inbound = await call(routeOf(service, "database.documents.query"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, linked: { collection: "items", id: "a", edge: "related", direction: "inbound" } },
  });
  assert.deepEqual(inbound.body.documents.map((doc) => doc.id).sort(), ["b", "c"]);

  // Traverse endpoint
  const traversed = await call(routeOf(service, "database.documents.traverse"), {
    service: api,
    params: { collection: "items" },
    body: { tenantId, id: "c", edge: "related", direction: "outbound" },
  });
  assert.deepEqual(traversed.body.documents.map((doc) => doc.id).sort(), ["a", "b"]);
  assert.equal(traversed.body.maxDepthReached, 1);
});

test("a caller's mistake is answered as one, not as a server fault", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const tenantId = "acme";

  await call(routeOf(service, "database.collections.create"), {
    service: api,
    body: { tenantId, name: "plain" },
  });

  // A measure the collection does not declare is a 404, as an unknown
  // reference already is -- not the 500 these used to fall through to.
  const unknown = await call(routeOf(service, "database.documents.summarize"), {
    service: api,
    params: { collection: "plain" },
    body: { tenantId, measure: "nope", op: "sum" },
  });
  assert.equal(unknown.status, 404);

  // An operation that does not exist is refused before anything is read.
  const badOp = await call(routeOf(service, "database.documents.summarize"), {
    service: api,
    params: { collection: "plain" },
    body: { tenantId, measure: "price", op: "median" },
  });
  assert.equal(badOp.status, 400);
  assert.match(String(badOp.body.error), /countDistinct/);
});


test("an empty database menu needs no fabricated Tenant and discovers later tables", async t => {
  const { api } = await openTemporaryDatabase(t);
  const route = routeOf(defineDatabaseService(api), "database.menu.tables");
  assert.deepEqual((await call(route, { service: api })).body.items, []);
  for (const tenant of ["a", "b"]) await api.forTenant(tenant).documents.createCollection({ name: "invoices" });
  const items = (await call(route, { service: api })).body.items;
  assert.deepEqual(items.filter(item => item.search.databaseTable).map(item => [item.title, item.search.databaseTenant]),
    [["a · invoices", "a"], ["b · invoices", "b"]]);
});

test("a write refused because its tenant is mid-move is a conflict that says to retry", async () => {
  const moving = new TenantMoving({ tenant: "acme", from: "shard-0", to: "shard-1" });
  const api = { forTenant: () => ({ documents: { insert: () => Promise.reject(moving) } }) };
  const service = defineDatabaseService(api);
  const response = await call(routeOf(service, "database.documents.insert"), {
    service: api,
    params: { collection: "posts" },
    body: { tenantId: "acme", data: {} },
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, 'Tenant "acme" is being moved to another shard; retry shortly.');
});

test("a divided tenant addressed as a whole is a bad request naming its parts, and a failing mapper is said rather than hidden", async () => {
  const divided = { forTenant: () => { throw new TenantDivided({ tenant: "whale", parts: ["a", "b"] }); } };
  const refused = await call(routeOf(defineDatabaseService(divided), "database.documents.insert"), {
    service: divided,
    params: { collection: "posts" },
    body: { tenantId: "whale", data: {} },
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /divided into a, b/);

  const mapFailed = new TimeSeriesMapFailed({ series: "views", eventId: "acme:4:1", reason: "Invalid time series timestamp: x" });
  const broken = { forTenant: () => ({ timeSeries: { ingest: () => Promise.reject(mapFailed) } }) };
  const response = await call(routeOf(defineDatabaseService(broken), "database.timeseries.ingest"), {
    service: broken, params: { series: "views" }, body: { tenantId: "acme" }, query: "tenantId=acme",
  });
  assert.equal(response.status, 422);
  assert.match(response.body.error, /could not map event acme:4:1/);
});

test("declared columns over HTTP: created with the collection, refused for other fields, changed by their own route", async (t) => {
  const { api } = await openTemporaryDatabase(t);
  const service = defineDatabaseService(api);
  const params = { collection: "posts" };
  const created = await call(routeOf(service, "database.collections.create"), {
    service: api, body: { tenantId: "acme", name: "posts", columns: ["status"] },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.columns, ["status"]);
  for (const [id, data] of [["p1", { status: "live", title: "One" }], ["p2", { status: "draft", title: "Two" }]]) {
    await call(routeOf(service, "database.documents.insert"), { service: api, params, body: { tenantId: "acme", id, data } });
  }
  const query = routeOf(service, "database.documents.query");

  const live = await call(query, { service: api, params, body: { tenantId: "acme", where: [{ path: "status", value: "live" }] } });
  assert.deepEqual(live.body.documents.map((document) => document.id), ["p1"]);
  const refused = await call(query, { service: api, params, body: { tenantId: "acme", where: [{ path: "title", value: "Two" }] } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, 'Collection "posts" does not index "title"; add it to the collection\'s columns to query or order by it.');

  const changed = await call(routeOf(service, "database.documents.columns"), {
    service: api, params, body: { tenantId: "acme", columns: ["status", "title"] },
  });
  assert.deepEqual(changed.body, { columns: ["status", "title"], documents: 2 });
  const found = await call(query, { service: api, params, body: { tenantId: "acme", where: [{ path: "title", value: "Two" }] } });
  assert.deepEqual(found.body.documents.map((document) => document.id), ["p2"]);

  const invalid = await call(routeOf(service, "database.documents.columns"), {
    service: api, params, body: { tenantId: "acme", columns: "status" },
  });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /list of field paths/);
});
