import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Zelavis } from "../dist/index.js";
import { nodeAdapter } from "../dist/adapters/node.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import {
  collectionToSystemNamespace,
  createDatabaseSystemStore,
  migrateSystemStoreRecords,
  SYSTEM_TENANT_ID,
  systemNamespaceToCollection,
} from "../dist/db/index.js";
import { systemStoreIdentitySource } from "../dist/auth/import/sources.js";
import * as Effect from "effect/Effect";
import { openTemporaryDatabase } from "./_database.mjs";
import { runtimeApiFor } from "../dist/db/runtime-api.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { zelavisUiFrontend } from "@zelavis/ui/frontend";

const OWNER = { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] };

test("systemNamespaceToCollection and collectionToSystemNamespace form a collision-free bijection", () => {
  const samples = [
    "projects",
    "platform",
    "assistant-owner-threads",
    "zelavis.platform.projects",
    "zelavis.platform.auth",
    "service:billing",
    "foo_bar",
    "foo__bar",
    "a.b",
    "a_b",
    "zv_internal",
    "zv.global",
    "ns_already",
    "123-starts-with-digit",
    "café/naïve",
  ];
  const encoded = new Set();
  for (const ns of samples) {
    const col = systemNamespaceToCollection(ns);
    assert.match(col, /^[A-Za-z_][A-Za-z0-9_-]*$/, `invalid collection name ${col} for ${ns}`);
    assert.ok(!col.startsWith("zv_") && !col.startsWith("zv."), `reserved prefix in ${col}`);
    assert.ok(!encoded.has(col), `collision for ${ns} -> ${col}`);
    encoded.add(col);
    assert.equal(collectionToSystemNamespace(col), ns);
  }
});

test("createDatabaseSystemStore implements full ZelavisSystemStore semantics on zelavis/db", async (t) => {
  const { database: db } = await openTemporaryDatabase(t);
  const store = createDatabaseSystemStore(runtimeApiFor(db));

  assert.deepEqual(await store.namespaces(), []);
  assert.equal(await store.get("zelavis.platform.projects", "missing"), undefined);

  const first = await store.setIfAbsent("zelavis.platform.projects", "p1", { id: "p1", v: 1 });
  assert.equal(first.created, true);
  const dup = await store.setIfAbsent("zelavis.platform.projects", "p1", { id: "p1", v: 2 });
  assert.equal(dup.created, false);
  assert.deepEqual(dup.record.value, { id: "p1", v: 1 });

  // CAS with wrong value (ABA guard) fails; CAS with exact updatedAt + value succeeds.
  assert.equal(
    await store.compareAndSet("zelavis.platform.projects", "p1", first.record.updatedAt, { id: "p1", v: 3 }, { id: "p1", v: 999 }),
    undefined,
  );
  const updated = await store.compareAndSet(
    "zelavis.platform.projects",
    "p1",
    first.record.updatedAt,
    { id: "p1", v: 2 },
    { id: "p1", v: 1 },
  );
  assert.ok(updated);
  assert.deepEqual(updated.value, { id: "p1", v: 2 });
  assert.notEqual(updated.updatedAt, first.record.updatedAt);

  // Paging & namespaces across multiple namespaces.
  for (const key of ["c", "a", "b"]) await store.set("items", key, key);
  assert.deepEqual(await store.namespaces(), [
    { namespace: "items", recordCount: 3 },
    { namespace: "zelavis.platform.projects", recordCount: 1 },
  ]);
  const p1 = await store.page("items", { limit: 2 });
  assert.deepEqual(p1.records.map((r) => r.key), ["a", "b"]);
  assert.equal(p1.next, "b");
  const p2 = await store.page("items", { limit: 2, after: p1.next });
  assert.deepEqual(p2.records.map((r) => r.key), ["c"]);
  assert.equal(p2.next, undefined);

  // CAS delete fails on stale timestamp, succeeds on current timestamp.
  assert.equal(await store.compareAndDelete("zelavis.platform.projects", "p1", first.record.updatedAt), false);
  assert.equal(await store.compareAndDelete("zelavis.platform.projects", "p1", updated.updatedAt, { id: "p1", v: 2 }), true);
  assert.equal(await store.get("zelavis.platform.projects", "p1"), undefined);
});

test("Node Platform auto-migrates legacy system/zelavis.sqlite into zelavis/db, redacts secrets on /database/*, and serves unified Database menu", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "zv-platform-db-parity-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  // Seed a legacy system/zelavis.sqlite store before first boot.
  const legacy = createLocalSqliteSystemStore({ filename: join(dataDir, "system", "zelavis.sqlite") });
  await legacy.set("custom.ns", "public-row", { label: "hello", nested: { apiKey: "secret-key-123" } });
  await legacy.set("zelavis.platform.auth", "session:abc", { token: "session-secret-xyz" });
  legacy.close?.();

  const zv = new Zelavis({
    adapter: nodeAdapter({
      dataDirectory: dataDir,
      services: false,
      projects: false,
      terminal: false,
    }),
    frontend: zelavisUiFrontend,
  });
  t.after(() => zv.close());

  const fetchAsOwner = (url, init) => zv.fetch(new Request(url, init), { principal: OWNER });
  const client = createZelavisClient({ baseUrl: "http://localhost", rootPath: "/zelavis", fetch: fetchAsOwner });

  // 1. Legacy records migrated cleanly into zelavis/db under Tenant `zelavis-system`.
  const migratedNs = await client.runtime.systemStore.records("custom.ns");
  assert.equal(migratedNs.records.length, 1);
  assert.equal(migratedNs.records[0].value.label, "hello");
  assert.equal(migratedNs.records[0].value.nested.apiKey, "[redacted]");

  // 2. Platform `/database/*` exposes `zelavis-system` read-only with secret redaction.
  const tenantsRes = await (await fetchAsOwner("http://localhost/zelavis/api/v1/database/tenants")).json();
  assert.ok(tenantsRes.tenants.includes(SYSTEM_TENANT_ID));

  const customCol = systemNamespaceToCollection("custom.ns");
  const pageRes = await (await fetchAsOwner(
    `http://localhost/zelavis/api/v1/database/documents/${encodeURIComponent(customCol)}/page`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: SYSTEM_TENANT_ID, limit: 25 }),
    },
  )).json();
  assert.equal(pageRes.documents.length, 1);
  assert.equal(pageRes.documents[0].data.value.label, "hello");
  assert.equal(pageRes.documents[0].data.value.nested.apiKey, "[redacted]");

  const authCol = systemNamespaceToCollection("zelavis.platform.auth");
  const authDocRes = await (await fetchAsOwner(
    `http://localhost/zelavis/api/v1/database/documents/${encodeURIComponent(authCol)}/session%3Aabc?tenantId=${SYSTEM_TENANT_ID}`,
  )).json();
  assert.equal(authDocRes.data.value, "[redacted]");

  // 3. Writes/deletes on `zelavis-system` through `/database/*` are refused with 403.
  const mutateRes = await fetchAsOwner(
    `http://localhost/zelavis/api/v1/database/documents/${encodeURIComponent(customCol)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: SYSTEM_TENANT_ID, id: "evil", data: { hack: true } }),
    },
  );
  assert.equal(mutateRes.status, 403);

  // 4. Platform `GET /runtime/menu` now exposes the exact unified `zelavis/db` Database tree!
  const menu = await client.runtime.menu();
  const server = menu.items.find((item) => item.title === "Server");
  const db = server.items.find((item) => item.path === "/server/database");
  const systemTables = db.items.find((item) => item.title === "System Tables");
  assert.ok(systemTables, "Platform Server -> Database has System Tables");
  const sysTitles = systemTables.items.map((item) => item.title);
  for (const expected of ["Tenants", "Cross-Tenant Indexes", "Shards", "Images"]) {
    assert.ok(sysTitles.includes(expected), `Platform System Tables includes ${expected}`);
  }
  assert.ok(sysTitles.includes("custom.ns"), "Migrated System Store collection appears with its human-readable namespace");
});

test("migrateSystemStoreRecords preserves updatedAt so legacy Auth sourceFingerprint stays identical", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "zv-system-store-fp-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const legacy = createLocalSqliteSystemStore({ filename: join(dataDir, "zelavis.sqlite") });
  t.after(() => legacy.close?.());
  const r1 = await legacy.set("zelavis.platform.auth", "account:acc_1", { id: "acc_1", email: "owner@example.com" });
  const r2 = await legacy.set("zelavis.platform.auth.bootstrap", "first-owner", { status: "complete" });
  const expectedFp = await Effect.runPromise(systemStoreIdentitySource(legacy).fingerprint());

  // Wait briefly so any freshly generated timestamp would differ.
  await new Promise((r) => setTimeout(r, 15));

  const { database: db } = await openTemporaryDatabase(t);
  const dbStore = createDatabaseSystemStore(runtimeApiFor(db));
  await migrateSystemStoreRecords(legacy, dbStore);

  assert.equal((await dbStore.get("zelavis.platform.auth", "account:acc_1"))?.updatedAt, r1.updatedAt);
  assert.equal((await dbStore.get("zelavis.platform.auth.bootstrap", "first-owner"))?.updatedAt, r2.updatedAt);
  const migratedFp = await Effect.runPromise(systemStoreIdentitySource(dbStore).fingerprint());
  assert.equal(migratedFp, expectedFp);

  // Second run is a complete no-op (0 records rewritten).
  const second = await migrateSystemStoreRecords(legacy, dbStore);
  assert.equal(second.records, 0);
});
