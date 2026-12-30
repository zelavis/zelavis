import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { APP_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createMemorySystemStore, ZELAVIS_VERSION, zelavis } from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { bundledServiceRegistry } from "./_bundled-services.mjs";
import { zelavisUiFrontend } from "@zelavis/ui/frontend";

const OWNER = { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] };

test("GET /runtime/menu serves Platform's versioned, caller-filtered menu with live System Store namespaces", async (t) => {
  let principal = OWNER;
  const systemStore = createMemorySystemStore();
  await systemStore.set("zelavis.platform.projects", "demo", { id: "demo" });

  const runtime = await zelavis({
    role: "platform",
    systemStore,
    frontend: zelavisUiFrontend,
    serviceRegistry: await bundledServiceRegistry(),
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const through = (input, init) => runtime.fetch(new Request(input, init));
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: through,
  });

  // Owner gets full Platform menu + version metadata + revision
  const ownerMenu = await client.runtime.menu();
  assert.equal(ownerMenu.format, "zelavis.runtime-menu");
  assert.equal(ownerMenu.schemaVersion, 1);
  assert.equal(ownerMenu.menuType, "slide-v1");
  assert.equal(ownerMenu.menuVersion, 1);
  assert.deepEqual(ownerMenu.contentContract, { type: "zelavis.content", version: 1 });
  assert.equal(ownerMenu.zelavisVersion, ZELAVIS_VERSION);
  assert.equal(ownerMenu.role, "platform");
  assert.ok(ownerMenu.revision.length > 0);
  assert.deepEqual(
    ownerMenu.items.map((item) => item.title),
    ["Projects", "Auth", "Marketplace", "Server", "Frontend", "Extensions", "Assistant", "Settings"],
  );
  // Platform never leaks Project-only sections onto its root slide
  assert.equal(ownerMenu.items.some((item) => item.title === "Content"), false);
  const settings = ownerMenu.items.find((item) => item.title === "Settings");
  assert.deepEqual(settings.items.map(({ title, path }) => [title, path]), [
    ["Overview", "/settings"],
    ["Email", "/settings/email"],
    ["Appearance", "/settings/appearance"],
    ["App runtimes", "/settings/app-runtimes"],
  ]);
  // Platform Auth shares the exact same unified order as Project Auth: Overview -> Users -> Roles -> Permissions
  const auth = ownerMenu.items.find((item) => item.title === "Auth");
  assert.equal(auth.target, "native");
  assert.deepEqual(
    auth.items.map((item) => item.title),
    ["Overview", "Users", "Roles", "Permissions"],
  );
  assert.equal(auth.items[0].target, "native");
  // Platform Server -> Database matches the unified Database layout: Overview, API Explorer, System Tables (with live System Store namespaces)
  const server = ownerMenu.items.find((item) => item.title === "Server");
  assert.deepEqual(
    server.items.map((item) => item.title),
    ["Overview", "Database", "Storage", "Workloads", "Domains", "Resources", "Fabric", "Isolation", "Security", "Backups", "Logs", "Terminal"],
  );
  assert.equal(server.items.some((item) => item.title === "Access"), false);
  const serverDb = server.items.find((item) => item.path === "/server/database");
  assert.deepEqual(
    serverDb.items.map((item) => item.title),
    ["Overview", "API Explorer", "System Tables"],
  );
  const platformSystemTables = serverDb.items.find((item) => item.title === "System Tables");
  assert.ok(platformSystemTables.items.some((item) => item.title === "zelavis.platform.projects"));

  // Structural skeleton mode (`includeDynamic: false`) omits dynamic System Tables namespaces
  const staticMenu = await client.runtime.menu({ includeDynamic: false });
  const staticDb = staticMenu.items.find((item) => item.title === "Server").items.find((item) => item.path === "/server/database");
  assert.deepEqual(staticDb.items.map((item) => item.title), ["Overview", "API Explorer"]);

  // Unprivileged authenticated customer sees ONLY Projects (server-side filtering!)
  principal = { id: "cust", type: "user", roles: ["customer"], permissions: [], grants: [] };
  const customerMenu = await client.runtime.menu();
  assert.deepEqual(customerMenu.items.map((item) => item.title), ["Projects"]);

  // Anonymous caller sees no authenticated items
  principal = undefined;
  const anonMenu = await client.runtime.menu();
  assert.deepEqual(anonMenu.items, []);
});

test("GET /runtime/menu serves a Project Zelavis instance's own menu with instance-relative paths and live DB/Content/Workloads", async (t) => {
  let principal = OWNER;
  const dir = mkdtempSync(join(tmpdir(), "zv-runtime-menu-"));
  const db = await openNodeDatabase({ directory: join(dir, "shards"), crossTenantRefresh: false });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const runtime = await zelavis({
    role: "project",
    systemStore: createMemorySystemStore(),
    subsystems: {
      database: db.api,
      workloads: true,
    },
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  // Seed a regular DB table, a Content Studio type, a plugin-tenant table, and a function workload
  const appTenant = db.api.forTenant(APP_TENANT_ID);
  await appTenant.documents.createCollection({ name: "orders", surface: "database" });
  await appTenant.documents.createCollection({ name: "posts", surface: "content-studio" });
  await db.api.forTenant("service:billing").documents.createCollection({ name: "invoices", surface: "database" });

  const through = (input, init) => runtime.fetch(new Request(input, init));
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: through,
  });

  await client.json("/workloads", {
    method: "POST",
    body: {
      projectId: "demo-app",
      type: "function",
      name: "send-receipt",
      code: "export default async () => ({ ok: true });",
    },
  });

  const projectMenu = await client.runtime.menu({ projectId: "demo-app" });
  assert.equal(projectMenu.format, "zelavis.runtime-menu");
  assert.equal(projectMenu.schemaVersion, 1);
  assert.equal(projectMenu.zelavisVersion, ZELAVIS_VERSION);
  assert.equal(projectMenu.role, "project");

  // All paths are strictly instance-relative (ready for recursive rebasing at any depth!)
  const assertRelative = (items) => {
    for (const item of items) {
      assert.ok(item.path.startsWith("/") && !item.path.startsWith("//"), `invalid path: ${item.path}`);
      assert.ok(!item.path.startsWith("/projects/"), `child menu must not hardcode parent mount: ${item.path}`);
      if (item.items) assertRelative(item.items);
    }
  };
  assertRelative(projectMenu.items);

  const titles = projectMenu.items.map((item) => item.title);
  assert.deepEqual(titles, ["Overview", "Auth", "Server", "Content", "Frontend", "Extensions", "Assistant", "Settings"]);
  const projectAuth = projectMenu.items.find((item) => item.title === "Auth");
  assert.deepEqual(
    projectAuth.items.map((item) => item.title),
    ["Overview", "Users", "Roles", "Permissions"],
  );
  const projectExtensions = projectMenu.items.find((item) => item.title === "Extensions");
  assert.deepEqual(
    projectExtensions.items.map((item) => item.title),
    ["Overview", "Agents"],
  );
  const projectSettings = projectMenu.items.find((item) => item.title === "Settings");
  assert.deepEqual(
    projectSettings.items.map((item) => item.title),
    ["Overview", "Email", "Appearance"],
  );

  // Live DB tables, Plugin Tables, System Tables, Workloads, and all canonical Server items (parent overlays Domains)
  const server = projectMenu.items.find((item) => item.title === "Server");
  assert.deepEqual(
    server.items.map((item) => item.title),
    ["Overview", "Database", "Storage", "Workloads", "Resources", "Fabric", "Isolation", "Security", "Backups", "Logs", "Terminal"],
  );
  const dbItem = server.items.find((item) => item.title === "Database");
  const dbTopTitles = dbItem.items.map((item) => item.title);
  assert.equal(dbTopTitles[0], "Overview");
  assert.ok(dbTopTitles.includes("Create Table"));
  assert.ok(dbTopTitles.includes("API Explorer"));

  // Server submenus (`Resources`, `Fabric`, `Security`) mirror Platform's canonical structure
  const projectResources = server.items.find((item) => item.title === "Resources");
  assert.deepEqual(projectResources.items.map((item) => item.title), ["Overview", "Processes", "Storage", "Limits"]);
  const projectFabric = server.items.find((item) => item.title === "Fabric");
  assert.deepEqual(
    projectFabric.items.map((item) => item.title),
    ["Overview", "Nodes", "Placements", "Migrations", "Data", "Infrastructure", "Balancing", "Replication", "Backups", "Observability", "Settings"],
  );
  const projectSecurity = server.items.find((item) => item.title === "Security");
  assert.deepEqual(projectSecurity.items.map((item) => item.title), ["Checklist"]);
  assert.ok(dbItem.items.some((item) => item.title === "orders" && item.search?.databaseTable === "orders"));
  for (const moved of ["Tenants", "Cross-Tenant Indexes", "Shards", "Images"]) {
    assert.ok(!dbTopTitles.includes(moved), `${moved} belongs inside System Tables, not top-level Database`);
  }
  const pluginTables = dbItem.items.find((item) => item.title === "Plugin Tables");
  assert.ok(pluginTables.items.some((item) => item.title === "billing · invoices"));
  const systemTables = dbItem.items.find((item) => item.title === "System Tables");
  const sysTitles = systemTables.items.map((item) => item.title);
  for (const expected of ["Tenants", "Cross-Tenant Indexes", "Shards", "Images"]) {
    assert.ok(sysTitles.includes(expected), `${expected} should live inside System Tables`);
  }
  assert.ok(systemTables.items.length > 4);

  const workloadsItem = server.items.find((item) => item.title === "Workloads");
  const functionsItem = workloadsItem.items.find((item) => item.title === "Functions");
  assert.ok(functionsItem.items.some((item) => item.title === "send-receipt"));
  const roomsItem = workloadsItem.items.find((item) => item.title === "Rooms");
  assert.ok(roomsItem);
  assert.equal(roomsItem.path, "/workloads/rooms");
  assert.equal(roomsItem.fallback?.kind, "api-explorer");

  // Live Content Studio types appear under Content
  const contentItem = projectMenu.items.find((item) => item.title === "Content");
  const postsItem = contentItem.items.find((item) => item.title === "posts");
  assert.ok(postsItem);
  assert.deepEqual(postsItem.items.map((item) => item.title), ["Entries", "Fields"]);

  // Caller with only `project.users.manage` sees ONLY Auth -> Users/Roles/Permissions (landing at /users!)
  principal = { id: "user-admin", type: "user", permissions: ["project.users.manage"] };
  const scopedMenu = await client.runtime.menu({ projectId: "demo-app" });
  assert.deepEqual(scopedMenu.items.map((item) => item.title), ["Auth"]);
  assert.equal(scopedMenu.items[0].path, "/users");
  assert.deepEqual(scopedMenu.items[0].items.map((item) => item.title), ["Users", "Roles", "Permissions"]);
});
