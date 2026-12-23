import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createMemorySystemStore,
  createProjectManager,
  zelavis,
} from "../dist/index.js";
import {
  applyMaskRulesToDocument,
  normalizeProjectCloneInput,
  sanitizeTenantBackupForClone,
  ZelavisCloneValidationError,
} from "../dist/platform/project-cloning.js";
import { cloneNativeProjectData } from "../dist/adapters/projects/_node-project-clone.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { ZELAVIS_DB_BACKUP_V1 } from "../dist/db/backup.js";

test("clone input validation, data masking strategies, and backup outbox scrubbing behave deterministically", () => {
  const now = new Date("2026-12-08T12:00:00.000Z");
  const normalized = normalizeProjectCloneInput(
    { id: "shop", name: "Shop" },
    {
      branch: "pr-42",
      ttlMs: 3600_000,
      mask: [
        { collection: "customers", fields: ["email"], strategy: "hash" },
        { collection: "customers", fields: ["profile.phone"], strategy: "redact" },
        { collection: "*", fields: ["secretNote"], strategy: "null" },
      ],
    },
    now,
  );
  assert.equal(normalized.name, "Shop (pr-42)");
  assert.equal(normalized.branch, "pr-42");
  assert.equal(normalized.expiresAt, "2026-12-08T13:00:00.000Z");
  assert.equal(normalized.includeMedia, true);
  assert.equal(normalized.pauseWorkloads, true);

  assert.throws(
    () => normalizeProjectCloneInput({ id: "shop", name: "Shop" }, { ttlMs: 5000, expiresAt: "2026-12-09T00:00:00.000Z" }, now),
    ZelavisCloneValidationError,
  );
  assert.throws(
    () => normalizeProjectCloneInput({ id: "shop", name: "Shop" }, { mask: [{ collection: "users", fields: ["__proto__.admin"] }] }, now),
    ZelavisCloneValidationError,
  );

  const doc = {
    name: "Alice",
    email: "alice@example.com",
    profile: { phone: "+1-555-0199", city: "Belgrade" },
    secretNote: "keep private",
  };
  const first = applyMaskRulesToDocument("customers", "acme", doc, normalized.mask);
  const second = applyMaskRulesToDocument("customers", "acme", doc, normalized.mask);
  assert.equal(first.masked, true);
  assert.equal(first.data.name, "Alice");
  assert.match(first.data.email, /^masked:[0-9a-f]{12}$/);
  assert.equal(first.data.email, second.data.email, "hash masking must be deterministic");
  assert.equal(first.data.profile.phone, "[redacted]");
  assert.equal(first.data.profile.city, "Belgrade");
  assert.equal(first.data.secretNote, null);

  const sanitized = sanitizeTenantBackupForClone(
    {
      format: ZELAVIS_DB_BACKUP_V1,
      tenantId: "acme",
      exportedAt: now.toISOString(),
      events: [
        {
          kind: "put",
          seq: 1,
          version: 1,
          at: now.getTime(),
          identity: { namespace: "doc/customers", key: "c1" },
          body: Buffer.from(JSON.stringify({ id: "c1", collection: "customers", data: doc, version: 1 }), "utf8").toString("base64"),
          manifest: { columns: { email: doc.email, name: doc.name }, terms: ["alice@example.com"] },
        },
        {
          kind: "put",
          seq: 2,
          version: 1,
          at: now.getTime(),
          identity: { namespace: "zv.outbox", key: "ob1" },
          body: Buffer.from(JSON.stringify({ topic: "webhook", url: "https://prod.example" }), "utf8").toString("base64"),
        },
      ],
    },
    normalized.mask,
  );
  assert.equal(sanitized.documentsCopied, 1);
  assert.equal(sanitized.documentsMasked, 1);
  assert.equal(sanitized.backup.events.length, 1, "pending production outbox event must be stripped");
  assert.equal(sanitized.backup.events[0].manifest.columns.email, undefined, "masked column must be scrubbed from index manifest");
  assert.deepEqual(sanitized.backup.events[0].manifest.terms, [], "search terms on masked docs must be cleared");
});

test("cloneNativeProjectData performs verified backup/restore, masks fields, copies media, pauses workloads, and excludes auth/secrets", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "zelavis-native-clone-"));
  let targetDb;
  let targetStore;
  t.after(async () => {
    try {
      await targetDb?.close();
      await targetStore?.close?.();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const sourceRoot = join(root, "source", ".zelavis");
  const targetRoot = join(root, "target", ".zelavis");
  const sourceShards = join(sourceRoot, "data", "primary", "shards");
  mkdirSync(sourceShards, { recursive: true });
  mkdirSync(join(sourceRoot, "files", "uploads"), { recursive: true });
  mkdirSync(join(sourceRoot, "runtime"), { recursive: true });

  // Seed source database with a user tenant and the internal auth tenant.
  const sourceDb = await openNodeDatabase({ directory: sourceShards, crossTenantRefresh: false });
  await sourceDb.api.forTenant("acme").documents.createCollection({ name: "customers" });
  await sourceDb.api.forTenant("acme").documents.insert({
    collection: "customers",
    id: "cust-1",
    data: { name: "Ada", email: "ada@prod.example", profile: { phone: "555-0100" } },
  });
  await sourceDb.api.forTenant("service:zelavis-auth").documents.createCollection({ name: "sessions" });
  await sourceDb.api.forTenant("service:zelavis-auth").documents.insert({
    collection: "sessions",
    id: "sess-prod-1",
    data: { token: "prod-session-token-secret" },
  });
  await sourceDb.close();

  // Seed source media file.
  writeFileSync(join(sourceRoot, "files", "uploads", "logo.txt"), "brand-logo-bytes");

  // Seed source System Store with workloads, secrets, master key, run logs, and safe settings.
  const sourceStore = createLocalSqliteSystemStore({ filename: join(sourceRoot, "runtime", "zelavis.sqlite") });
  await sourceStore.set("zelavis.workloads.definitions", "wk-1", {
    id: "wk-1",
    projectId: "shop",
    type: "webhook",
    name: "stripe-hook",
    enabled: true,
    secret: "whsec_live_123",
  });
  await sourceStore.set("zelavis.workloads.runs", "run-1", { id: "run-1", status: "completed" });
  await sourceStore.set("zelavis.service-secrets:@acme/payments", "apiKey", { ciphertext: "sealed-live-key" });
  await sourceStore.set("zelavis.master-secret", "current", { key: "prod-master" });
  await sourceStore.set("zelavis.dashboard.settings", "theme", { theme: "dark" });
  await sourceStore.close?.();

  const summary = await cloneNativeProjectData({
    sourceDataRoot: sourceRoot,
    targetDataRoot: targetRoot,
    sourceProjectId: "shop",
    targetProjectId: "shop-pr-7",
    includeMedia: true,
    pauseWorkloads: true,
    mask: [
      { collection: "customers", fields: ["email"], strategy: "hash" },
      { collection: "customers", fields: ["profile.phone"], strategy: "redact" },
    ],
  });

  assert.equal(summary.verifiedBackup, true);
  assert.equal(summary.tenantsCopied, 1);
  assert.equal(summary.documentsCopied, 1);
  assert.equal(summary.documentsMasked, 1);
  assert.equal(summary.mediaFilesCopied, 1);
  assert.equal(summary.workloadsPaused, 1);
  assert.equal(summary.secretsExcluded, true);
  assert.equal(summary.sessionsExcluded, true);

  // Verify target database contents & auth exclusion.
  targetDb = await openNodeDatabase({ directory: join(targetRoot, "data", "primary", "shards"), crossTenantRefresh: false });
  const targetPartitions = await targetDb.api.partitions();
  assert.ok(targetPartitions.includes("acme"));
  assert.ok(!targetPartitions.includes("service:zelavis-auth"), "production auth sessions must never be copied");
  const clonedCustomer = await targetDb.api.forTenant("acme").documents.findById({ collection: "customers", id: "cust-1" });
  assert.equal(clonedCustomer.data.name, "Ada");
  assert.match(clonedCustomer.data.email, /^masked:[0-9a-f]{12}$/);
  assert.equal(clonedCustomer.data.profile.phone, "[redacted]");

  // Verify media file copied.
  assert.equal(readFileSync(join(targetRoot, "files", "uploads", "logo.txt"), "utf8"), "brand-logo-bytes");

  // Verify target System Store: workloads paused & secret stripped, secrets/runs excluded, safe settings preserved.
  targetStore = createLocalSqliteSystemStore({ filename: join(targetRoot, "runtime", "zelavis.sqlite") });
  const targetNamespaces = (await targetStore.namespaces()).map((n) => n.namespace);
  assert.ok(targetNamespaces.includes("zelavis.workloads.definitions"));
  assert.ok(targetNamespaces.includes("zelavis.dashboard.settings"));
  assert.ok(!targetNamespaces.includes("zelavis.service-secrets:@acme/payments"));
  assert.ok(!targetNamespaces.includes("zelavis.master-secret"));
  assert.ok(!targetNamespaces.includes("zelavis.workloads.runs"));

  const [clonedWorkload] = await targetStore.list("zelavis.workloads.definitions");
  assert.equal(clonedWorkload.value.projectId, "shop-pr-7");
  assert.equal(clonedWorkload.value.enabled, false, "copied workloads must be paused by default");
  assert.equal(clonedWorkload.value.secret, undefined, "webhook secrets must be stripped");
});

test("Project manager, HTTP routes, and SDK support cloning, scoped authority, rollback cleanup, and preview pruning", async (t) => {
  const systemStore = createMemorySystemStore();
  let failNextClone = false;
  const destroyed = [];
  const running = new Set();

  const driver = {
    name: "memory-test",
    runtimeKinds: ["native"],
    availableKinds: ["native"],
    capabilities: () => ({
      isolationBoundary: "process",
      secureIsolation: false,
      supportsLiveUpdate: false,
      supportsManagedApps: false,
    }),
    async prepare() {},
    async start(project) {
      running.add(project.id);
      return { status: "running", url: `http://127.0.0.1:4000/${project.id}` };
    },
    async stop(id) {
      running.delete(id);
      return { status: "stopped" };
    },
    async status(id) {
      return running.has(id) ? { status: "running", url: `http://127.0.0.1:4000/${id}` } : { status: "stopped" };
    },
    async logs() { return []; },
    async destroy(id) {
      running.delete(id);
      destroyed.push(id);
    },
    async close() {},
    async cloneData(input) {
      if (failNextClone) throw new Error("Simulated backup verification failure");
      return {
        verifiedBackup: true,
        tenantsCopied: 1,
        documentsCopied: 3,
        documentsMasked: input.mask.length > 0 ? 3 : 0,
        mediaFilesCopied: input.includeMedia ? 2 : 0,
        workloadsPaused: 0,
        secretsExcluded: true,
        sessionsExcluded: true,
      };
    },
  };

  // Boot Platform runtime wrapping this project runtime driver.
  const runtime = await zelavis({
    systemStore,
    projectRuntime: driver,
    serviceRegistry: {
      catalog: [{
        service: { name: "@zelavis/app", kind: "app", version: "1.0.0", api: {}, service: {} },
        specifier: "@zelavis/app",
        status: "available",
        source: "official",
        order: 0,
      }],
    },
    subsystems: { auth: false, database: false, fabric: false },
  });
  t.after(() => runtime.close());

  const owner = { principal: { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] } };
  const viewerOnly = { principal: { id: "viewer", type: "user", grants: [{ permission: "project.view", scope: { type: "project", projectId: "prod-app" } }] } };
  const creatorOnly = { principal: { id: "creator", type: "user", grants: [{ permission: "projects.create", scope: { type: "system" } }] } };

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init), owner),
  });

  await client.projects.create({ id: "prod-app", name: "Prod App", recipeName: "@zelavis/app", start: true });
  // Seed a Platform-level workload belonging to prod-app.
  await systemStore.set("zelavis.workloads.definitions", "cron-billing", {
    id: "cron-billing",
    projectId: "prod-app",
    type: "schedule",
    name: "billing",
    enabled: true,
    secret: "cron-live-secret",
  });

  // Authority checks: requires BOTH project.view on source AND projects.create.
  const rViewer = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/projects/prod-app/clone", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ branch: "pr-1" }) }), viewerOnly);
  assert.equal(rViewer.status, 403);
  const rCreator = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/projects/prod-app/clone", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ branch: "pr-1" }) }), creatorOnly);
  assert.equal(rCreator.status, 403);

  // Clone through SDK with branch, TTL, and masking.
  const preview = await client.projects.clone("prod-app", {
    id: "prod-app-pr-42",
    branch: "pr-42",
    ttlMs: 3600_000,
    mask: [{ collection: "users", fields: ["email"], strategy: "redact" }],
  });
  assert.equal(preview.id, "prod-app-pr-42");
  assert.equal(preview.recipe.name, "@zelavis/app");
  assert.equal(preview.clone?.sourceProjectId, "prod-app");
  assert.equal(preview.clone?.branch, "pr-42");
  assert.ok(typeof preview.clone?.expiresAt === "string");
  assert.equal(preview.clone?.summary.documentsMasked, 3);
  assert.equal(preview.clone?.summary.workloadsPaused, 1);
  assert.equal(preview.runtime.status, "running");

  // Confirm Platform-level copied workload was paused & secret stripped.
  const allWorkloads = await systemStore.list("zelavis.workloads.definitions");
  const clonedWk = allWorkloads.find((w) => w.value.projectId === "prod-app-pr-42");
  assert.ok(clonedWk);
  assert.equal(clonedWk.value.enabled, false);
  assert.equal(clonedWk.value.secret, undefined);

  // Failed clone rolls back completely and removes the half-created target Project.
  failNextClone = true;
  await assert.rejects(
    client.projects.clone("prod-app", { id: "prod-app-failed", branch: "broken" }),
    (error) => error.status === 500,
  );
  failNextClone = false;
  const listedAfterFail = (await client.projects.list()).projects.map((p) => p.id);
  assert.ok(!listedAfterFail.includes("prod-app-failed"), "failed clone must be cleaned up");
  assert.ok(destroyed.includes("prod-app-failed"));

  // Dry-run prune before expiry finds nothing; after expiry dry-run reports preview without deleting.
  const beforeExp = await client.projects.pruneExpiredPreviews({ dryRun: true });
  assert.equal(beforeExp.expired.length, 0);

  const futureNow = new Date(Date.parse(preview.clone.expiresAt) + 60_000).toISOString();
  const dry = await client.projects.pruneExpiredPreviews({ dryRun: true, now: futureNow });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.expired.map((e) => e.id), ["prod-app-pr-42"]);
  assert.equal(dry.removed.length, 0);
  assert.ok((await client.projects.list()).projects.some((p) => p.id === "prod-app-pr-42"));

  // Live prune removes the expired preview through full deletion while keeping prod-app intact.
  const pruned = await client.projects.pruneExpiredPreviews({ now: futureNow });
  assert.deepEqual(pruned.removed, ["prod-app-pr-42"]);
  assert.equal(pruned.failed.length, 0);
  const remaining = (await client.projects.list()).projects.map((p) => p.id);
  assert.ok(!remaining.includes("prod-app-pr-42"));
  assert.ok(remaining.includes("prod-app"), "source Project must remain intact");
  assert.ok(destroyed.includes("prod-app-pr-42"));
});
