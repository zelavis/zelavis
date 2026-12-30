import test from "node:test";
import assert from "node:assert/strict";
import { panelsFor, resolveTrail, workspacePanels, trailForLocation, trailForNavigation, activeItemIndex, createMenuStore } from "../app/navigation-model.ts";
import { canAccess, findMenuItemForPath, managedProjectMenu, parseRuntimeMenuEnvelope, parseRuntimeMenuItems, rebaseProjectMenu, stoppedProjectMenu } from "../app/navigation-menu.ts";

const ownerAccess = { principal: { type: "user", id: "owner", roles: ["owner"], permissions: ["*"] } };
const project = { id: "customer café", name: "Customer", recipe: {} };

test("authenticated customers can reach Projects with empty or exact scoped grants", () => {
  const access = { principal: { type: "user", id: "customer", roles: ["customer"], permissions: [], grants: [] } };
  assert.equal(canAccess(access, { authenticated: true }), true);
  assert.equal(canAccess(undefined, { authenticated: true }), false);
  const requirement = { permissions: ["project.view"], scope: { type: "project", projectId: "one" } };
  access.principal.grants.push({ permission: "project.view", scope: { type: "project", projectId: "one" } });
  assert.equal(canAccess(access, requirement), true);
  assert.equal(canAccess(access, { permissions: ["project.view"] }), false);
  assert.equal(canAccess(access, { permissions: ["project.view"], scope: { type: "project", projectId: "other" } }), false);
  assert.equal(canAccess(access, { permissions: ["project.view"], scope: { type: "project" } }), false);
  access.principal.grants = [{ permission: "*", scope: { type: "project" } }];
  assert.equal(canAccess(access, requirement), false);
  access.principal.grants = [{ permission: "server.manage", scope: { type: "system" } }];
  assert.equal(canAccess(access, { permissions: ["server.manage"] }), true);
});

test("parseRuntimeMenuItems sanitizes paths and rebases instance-relative menus recursively", () => {
  const raw = [
    { id: "overview", title: "Overview", path: "/", icon: "overview", target: "native" },
    { id: "auth", title: "Auth", path: "/auth", icon: "auth", target: "native", items: [{ id: "users", title: "Users", path: "/users", target: "native" }] },
    { id: "bad-proto", title: "Evil", path: "//evil.example/steal", target: "native" },
    { id: "bad-trav", title: "Traversal", path: "/../../etc/passwd", target: "native" },
    { id: "bad-rel", title: "Relative", path: "javascript:alert(1)", target: "native" },
  ];
  const platform = parseRuntimeMenuItems(raw);
  assert.deepEqual(platform.map(item => item.path), ["/", "/auth"]);
  assert.deepEqual(platform[1].items.map(item => item.path), ["/users"]);

  const nested = parseRuntimeMenuItems(raw, "/projects/outer/projects/inner");
  assert.deepEqual(nested.map(item => item.path), ["/projects/outer/projects/inner", "/projects/outer/projects/inner/auth"]);
  assert.deepEqual(nested[1].items.map(item => item.path), ["/projects/outer/projects/inner/users"]);
});

test("rebaseProjectMenu keeps Platform and Project in separate slides, overlays Domains & Marketplace, and never leaks Platform menus", () => {
  const control = {
    access: ownerAccess,
    services: [
      {
        name: "@zelavis/marketplace",
        scope: "system",
        menus: [
          { title: "Marketplace", path: "/marketplace", surface: "platform", order: 30 },
          { title: "Marketplace", path: "/marketplace", surface: "root", access: { permissions: ["project.marketplace.manage"], scope: { type: "project", projectIdParam: "projectId" } } },
        ],
      },
      { name: "@zelavis/core-thing", scope: "system", menu: { title: "Core Thing", path: "/core-thing", surface: "core" } },
      { name: "@example/ext-thing", scope: "extension", menu: { title: "Extension Thing", path: "/ext-thing", surface: "core" } },
      { name: "@zelavis/shell-thing", scope: "system", menu: { title: "Shell Thing", path: "/shell-thing", surface: "platform" } },
    ],
  };

  // Simulated child Zelavis runtime `GET /runtime/menu` payload (instance-relative paths, same unified order)
  const childRuntimeItems = [
    { id: "overview", title: "Overview", path: "/", icon: "overview", target: "native" },
    { id: "auth", title: "Auth", path: "/auth", icon: "auth", target: "native", items: [{ id: "overview", title: "Overview", path: "/auth", target: "native" }, { id: "users", title: "Users", path: "/users", target: "native" }, { id: "roles", title: "Roles", path: "/roles", target: "native" }] },
    { id: "server", title: "Server", path: "/backend", icon: "server", panelId: "server", target: "native", items: [{ id: "overview", title: "Overview", path: "/backend", target: "native" }, { id: "database", title: "Database", path: "/database", target: "native" }, { id: "storage", title: "Storage", path: "/storage", target: "native" }, { id: "workloads", title: "Workloads", path: "/workloads", target: "native" }, { id: "resources", title: "Resources", path: "/resources", target: "native" }, { id: "fabric", title: "Fabric", path: "/fabric", target: "native" }, { id: "isolation", title: "Isolation", path: "/isolation", target: "native" }, { id: "security", title: "Security", path: "/security", target: "native" }, { id: "backups", title: "Backups", path: "/backups", target: "native" }, { id: "logs", title: "Logs", path: "/logs", target: "native" }, { id: "terminal", title: "Terminal", path: "/terminal", target: "native" }] },
    { id: "content", title: "Content", path: "/content", icon: "content", target: "native" },
    { id: "media", title: "Media", path: "/media", icon: "media", target: "native" },
    { id: "frontend", title: "Frontend", path: "/frontend", icon: "frontend", target: "native" },
    { id: "extensions", title: "Extensions", path: "/extensions", icon: "extensions", target: "native", items: [{ id: "agents", title: "Agents", path: "/agents", target: "native" }, { id: "own", title: "Own Extension", path: "/own-ext", target: "service-page" }] },
    { id: "settings", title: "Settings", path: "/settings", icon: "settings", panelId: "settings", target: "native", items: [{ id: "project-settings", title: "Project Settings", path: "/settings", target: "native" }] },
  ];

  const menu = rebaseProjectMenu(childRuntimeItems, { control, project });
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const titles = items => items.map(item => item.title);

  assert.deepEqual(titles(menu), ["Overview", "Auth", "Marketplace", "Server", "Content", "Media", "Frontend", "Extensions", "Settings"]);
  assert.deepEqual(titles(menu.find(item => item.title === "Server").items), ["Overview", "Database", "Storage", "Workloads", "Domains", "Resources", "Fabric", "Isolation", "Security", "Backups", "Logs", "Terminal", "Core Thing"]);

  const allTitles = items => items.flatMap(item => [item.title, ...(item.items ? allTitles(item.items) : [])]);
  assert.ok(!allTitles(menu).includes("Extension Thing"), "Platform extension is not offered to Projects");
  assert.ok(!allTitles(menu).includes("Shell Thing"), "platform-surface menus never cross into a Project");

  // Platform and Project Server/Settings panel IDs stay strictly isolated (never collide!)
  const platformItems = [
    { id: "projects", title: "Projects", path: "/projects", icon: "projects" },
    { id: "server", title: "Server", path: "/server", icon: "server", panelId: "server", items: [{ title: "Overview", path: "/server" }, { title: "Nodes", path: "/server/nodes" }] },
    { id: "settings", title: "Settings", path: "/settings", icon: "settings", panelId: "settings", items: [{ title: "Overview", path: "/settings" }] },
  ];
  const withPlatform = workspacePanels(panelsFor(project.id, project), platformItems);
  const panels = workspacePanels(withPlatform, menu, project.id);

  const platformServer = panels.find(p => p.id === "server");
  assert.equal(platformServer.path, "/server");
  assert.deepEqual(platformServer.items.map(i => i.label), ["Overview", "Nodes"]);

  const projectPanel = panels.find(p => p.id === "project");
  const projectServerBranch = projectPanel.items.find(i => i.label === "Server").branch;
  assert.notEqual(projectServerBranch, "server", "Project Server slide never overwrites Platform Server slide");
  assert.equal(panels.find(p => p.id === projectServerBranch).path, `${base}/backend`);

  // Trails inside the Project stay under Platform -> Customer -> <Section>
  const readTrail = path => trailForNavigation(panels, new URL(`http://test${base}${path}`), []).map(panel => panel.label);
  assert.deepEqual(readTrail(""), ["Platform", "Customer"]);
  assert.deepEqual(readTrail("/auth"), ["Platform", "Customer", "Auth"]);
  assert.deepEqual(readTrail("/domains"), ["Platform", "Customer", "Server"]);
});

test("native and managed Project domain menus require exact view and domain grants", () => {
  const grant = (permission, projectId = project.id) => ({ permission, scope: { type: "project", projectId } });
  const principal = { type: "user", id: "customer", permissions: [], grants: [] };
  const control = { access: { principal }, services: [] };

  // Stopped native Zelavis App
  const nativeVisible = () => {
    const menu = stoppedProjectMenu(control, project);
    return (menu.find(item => item.title === "Server")?.items ?? []).some(item => item.title === "Domains");
  };
  principal.grants = [grant("project.domains.manage")];
  assert.equal(nativeVisible(), false);
  principal.grants = [grant("project.view"), grant("project.domains.manage", "other")];
  assert.equal(nativeVisible(), false);
  principal.grants.push(grant("project.domains.view"));
  assert.equal(nativeVisible(), true);

  // Managed App
  const managed = { ...project, recipe: { managed: { adminTitle: "App Admin" } } };
  const managedVisible = () =>
    managedProjectMenu({ control, project: managed, runtime: { services: [] }, content: [], tables: [], workloads: {} })
      .some(item => item.title === "Domains");
  principal.grants = [grant("project.domains.manage")];
  assert.equal(managedVisible(), false);
  principal.grants = [grant("project.view"), grant("project.domains.manage", "other")];
  assert.equal(managedVisible(), false);
  principal.grants.push(grant("project.domains.view"));
  assert.equal(managedVisible(), true);
});

test("distinct destinations with the same label both remain in the sidebar", () => {
  const panels = workspacePanels(panelsFor(project.id, project), [
    { title: "Tools", path: "/first", items: [{ title: "Settings", path: "/first/settings" }] },
    { title: "Tools", path: "/second", items: [{ title: "Settings", path: "/second/settings" }] },
    { title: "Table", path: "/database", search: { databaseTenant: "one" } },
    { title: "Table", path: "/database", search: { databaseTenant: "two" } },
  ], project.id);
  const [first, second, ...tables] = panels.find(panel => panel.id === "project").items;
  assert.notEqual(first.branch, second.branch);
  assert.equal(panels.find(panel => panel.id === first.branch).items[0].path, "/first/settings");
  assert.equal(panels.find(panel => panel.id === second.branch).items[0].path, "/second/settings");
  assert.deepEqual(tables.map(item => item.path), ["/database?databaseTenant=one", "/database?databaseTenant=two"]);
});

test("permission-filtered navigation removes provisional server links and preserves the Project", () => {
  const base = panelsFor("one", { id: "one", name: "One" });
  const platform = workspacePanels(base, [{ title: "Projects", path: "/projects" }]);
  const scoped = workspacePanels(platform, [{ title: "Overview", path: "/projects/one" }], "one");
  assert.deepEqual(scoped[0].items.map(item => item.label), ["Projects"]);
  assert.equal(scoped.find(panel => panel.id === "project").label, "One");
});

test("reconstructs Project domain ancestry and validates explicit URL trails", () => {
  const panels = panelsFor(project.id, project);
  assert.deepEqual(resolveTrail(panels, ["project", "database"], null).map(p => p.id), ["platform", "project", "database"]);
  assert.deepEqual(resolveTrail(panels, ["server"], "projects/project").map(p => p.id), ["platform", "project"]);
  assert.deepEqual(resolveTrail(panels, ["server"], "").map(p => p.id), ["platform"]);
  assert.deepEqual(resolveTrail(panels, [], "server/project/database").map(p => p.id), ["platform", "server"]);
});

test("parent landing URLs always identify the corresponding page and encoded Project", () => {
  const panels = panelsFor(project.id, project);
  assert.equal(panels.find(p => p.id === "project").path, "/projects/customer%20caf%C3%A9");
  assert.equal(panels.find(p => p.id === "server").path, "/server");
  for (const panel of panels) for (const item of panel.items) assert.ok(item.path.startsWith("/"));
});

test("managed Project menus expose only used native capabilities", () => {
  const managed = { ...project, recipe: { managed: true } };
  const panels = panelsFor(project.id, managed, { capabilities: { database: { available: true, used: false }, auth: { available: true, used: true } } });
  assert.deepEqual(panels.find(p => p.id === "project").items.map(i => i.label), ["Overview", "Auth", "Marketplace"]);
});

test("dynamic tables preserve tenant selection and group read-only system views", () => {
  const menu = { items: [{ title: "Orders", search: { databaseTenant: "tenant/a", databaseTable: "orders" } }, { title: "System · Events", search: { databaseTenant: "tenant/a", databaseSystemView: "events" } }] };
  const panels = panelsFor(project.id, project, undefined, menu);
  const database = panels.find(p => p.id === "database");
  const table = database.items.find(i => i.label === "Orders");
  assert.equal(new URL(table.path, "http://test").searchParams.get("databaseTenant"), "tenant/a");
  assert.equal(new URL(table.path, "http://test").searchParams.get("databaseTable"), "orders");
  const trail = resolveTrail(panels, [], "projects/project/database/system-tables");
  assert.equal(trail.at(-1).id, "system-tables");
  assert.equal(new URL(trail.at(-1).path, "http://test").searchParams.get("databaseSystemView"), "events");
});

test("explicit Project routes recover their domain without an invented section parameter", async () => {
  const { dashboardSection } = await import("../app/routes.ts");
  assert.equal(dashboardSection("/projects/project/storage", { projectId: "project" }), "storage");
  assert.equal(dashboardSection("/projects/project/marketplace", { projectId: "project" }), "marketplace");
  assert.equal(dashboardSection("/projects/p%2Fx/auth/users", { projectId: "p/x" }), "auth/users");
  assert.equal(dashboardSection("/projects/project", { projectId: "project" }), undefined);
  assert.equal(dashboardSection("/server/domains", { section: "domains" }), "domains");
  assert.equal(dashboardSection("/projects/project/storage", {}), undefined);
});

test("workspace menu descendants survive URL serialization and restore their deepest search view", async () => {
  const panels = workspacePanels(panelsFor("p", { id: "p", name: "P", recipe: {} }), [
    { title: "Server", path: "/projects/p/backend", items: [{ title: "Workloads", path: "/projects/p/workloads", items: [{ title: "Functions", path: "/projects/p/workloads/functions" }] }] },
    { title: "Content", path: "/projects/p/content", items: [{ title: "Articles", path: "/projects/p/content/articles", items: [{ title: "Fields", path: "/projects/p/content/articles/fields" }] }] },
  ], "p");
  const trail = trailForLocation(panels, new URL("http://test/zelavis/projects/p/workloads/functions"));
  assert.deepEqual(resolveTrail(panels, [], trail.join("/")).map(panel => panel.id), ["platform", ...trail]);
  assert.equal(resolveTrail(panels, [], trail.join("/")).at(-1).label, "Workloads");
  assert.ok(panels.every(panel => !panel.id.includes("/")));
  assert.ok(panels.find(panel => panel.id === "server"), "Platform branch remains available in Project workspaces");
});

test("a table URL opens the Database slide and a system view URL the System Tables slide", () => {
  const rebased = rebaseProjectMenu([
    {
      id: "server",
      title: "Server",
      path: "/backend",
      items: [
        {
          id: "database",
          title: "Database",
          path: "/database",
          items: [
            { title: "Create Table", path: "/database", search: { databaseDialog: "create-table" } },
            { title: "API Explorer", path: "/database/api" },
            { title: "orders", path: "/database", search: { databaseTenant: "zelavis-app", databaseTable: "orders" } },
            { title: "Plugin Tables", path: "/database", search: { databaseTenant: "service:auth", databaseTable: "settings" }, items: [{ title: "auth · settings", path: "/database", search: { databaseTenant: "service:auth", databaseTable: "settings" } }] },
            {
              title: "System Tables",
              path: "/database",
              search: { databaseSystemView: "events" },
              items: [
                { title: "Tenants", path: "/database/tenants" },
                { title: "Cross-Tenant Indexes", path: "/database/cross-tenant-indexes" },
                { title: "Shards", path: "/database/shards" },
                { title: "Images", path: "/database/images" },
                { title: "Events", path: "/database", search: { databaseSystemView: "events" } },
                { title: "Schemas", path: "/database", search: { databaseSystemView: "schemas" } },
              ],
            },
          ],
        },
      ],
    },
  ], { control: { services: [], access: ownerAccess }, project });
  const panels = workspacePanels(panelsFor(project.id, project), rebased, project.id);
  const trail = (pathname, search = "") => trailForLocation(panels, new URL(`http://test/projects/${encodeURIComponent(project.id)}/database${pathname}${search}`));
  const last = ids => ids.at(-1);
  assert.match(last(trail("", "?databaseTenant=zelavis-app&databaseTable=orders")), /database$/);
  assert.match(last(trail("/api")), /database$/);
  assert.match(last(trail("/tenants")), /system-tables$/);
  assert.match(last(trail("/cross-tenant-indexes")), /system-tables$/);
  assert.match(last(trail("/shards")), /system-tables$/);
  assert.match(last(trail("/images")), /system-tables$/);
  assert.match(last(trail("", "?databaseTenant=zelavis-app&databaseSystemView=events")), /system-tables$/);
  assert.match(last(trail("", "?databaseTenant=service%3Aauth&databaseTable=settings")), /plugin-tables$/);
  assert.match(last(trail("", "?databaseTenant=service%3Aauth&databaseSystemView=schemas")), /system-tables$/);

  // Only the slide a page belongs to lights up
  const base = `/projects/${encodeURIComponent(project.id)}/database`;
  const holder = panels.find(panel => panel.items.some(item => item.label === "Plugin Tables"));
  const sysPanel = panels.find(panel => panel.items.some(item => item.label === "Tenants"));
  const active = (panel, pathname, search = "") => {
    const url = new URL(`http://test${base}${pathname}${search}`);
    const t = trailForLocation(panels, url);
    const index = activeItemIndex(panel.items, { current: url.pathname, search: url.searchParams, trail: t });
    return index < 0 ? undefined : panel.items[index].label;
  };
  assert.equal(active(holder, "/api"), "API Explorer");
  assert.equal(active(holder, "/tenants"), "System Tables");
  assert.equal(active(sysPanel, "/tenants"), "Tenants");
  assert.equal(active(sysPanel, "/cross-tenant-indexes"), "Cross-Tenant Indexes");
  assert.equal(active(sysPanel, "/shards"), "Shards");
  assert.equal(active(holder, "", "?databaseTenant=zelavis-app&databaseTable=orders"), "orders");
  assert.equal(active(holder, "", "?databaseSystemView=events"), "System Tables");
  assert.equal(active(holder, "", "?databaseTenant=service%3Aauth&databaseTable=settings"), "Plugin Tables");
});

test("items that share a path and differ by a query parameter never light together", () => {
  const items = [
    { path: "/server/resources" },
    { path: "/server/resources?resourceView=processes" },
    { path: "/server/resources?resourceView=storage" },
    { path: "/server/resources?resourceView=limits" },
  ];
  const at = (search) => activeItemIndex(items, { current: "/server/resources", search: new URLSearchParams(search), trail: [] });
  assert.equal(at(""), 0);
  assert.equal(at("resourceView=processes"), 1);
  assert.equal(at("resourceView=storage"), 2);
  assert.equal(at("resourceView=limits"), 3);
  assert.equal(at("resourceView=nonsense"), 0);
  assert.equal(at("resourceView=storage&sidebar=resources&sidebarView=content"), 2);
  assert.equal(at("somethingElse=1&resourceView=limits"), 3);
  assert.equal(activeItemIndex(items, { current: "/server/other", search: new URLSearchParams(), trail: [] }), -1);
  assert.equal(activeItemIndex([{ path: "/a" }, { path: "/a" }], { current: "/a", search: new URLSearchParams(), trail: [] }), 0);
});

test("one slide opened from several items names one branch, and only the page's own item lights", () => {
  const items = [{ path: "/projects/a", branch: "project" }, { path: "/projects/b", branch: "project" }, { path: "/projects/c", branch: "project" }];
  const at = (current) => activeItemIndex(items, { current, search: new URLSearchParams(), trail: ["project"] });
  assert.equal(at("/projects/b"), 1);
  assert.equal(at("/projects/b/database"), 1);
  assert.equal(at("/projects/zzz"), -1);
});

test("selection uses query specificity, ignores shell state and canonicalizes landing paths", () => {
  const items = [{ path: "/" }, { path: "/projects?view=all" }, { path: "/projects?view=all&tab=recent" }];
  const at = (current, search) => activeItemIndex(items, { current, search: new URLSearchParams(search), trail: [] });
  assert.equal(at("/projects/", ""), 0);
  assert.equal(at("/", "view=all&tab=recent"), 2);
  assert.equal(at("/projects", "view=all&tab=other"), 1);
  assert.equal(at("/projects", "view=other&tab=recent"), 0);
  assert.equal(activeItemIndex([{ path: "/projects?sidebar=projects&sidebarView=menu" }], { current: "/", search: new URLSearchParams(), trail: [] }), 0);
  const dialog = [{ path: "/database?databaseTable=orders" }, { path: "/database?databaseDialog=create-table" }];
  assert.equal(activeItemIndex(dialog, { current: "/database", search: new URLSearchParams("databaseTable=orders&databaseDialog=create-table"), trail: [] }), 0);
});

test("a Project's menu survives the Platform's menu being reported after it", () => {
  const store = createMenuStore();
  const projectMenuItems = [{ title: "Server", path: "/projects/trellix/backend" }];
  const platformMenuItems = [{ title: "Server", path: "/server" }];
  store.set("trellix", projectMenuItems);
  store.set(undefined, platformMenuItems);
  assert.equal(store.get("trellix"), projectMenuItems);
  assert.equal(store.get(undefined), platformMenuItems);
  assert.equal(store.get("other"), undefined);
});

test("the Marketplace lists an extension under Plugins and keeps trusted services out of that tab", async () => {
  const { selectItems } = await import("../app/marketplace-pages.ts");
  const registry = [
    { name: "@zelavis/auth", kind: "plugin", scope: "system", status: "installed" },
    { name: "@example/ext-page", kind: "plugin", scope: "extension", status: "installed" },
    { name: "@example/available", kind: "plugin", scope: "extension", status: "available" },
    { name: "@acme/site", kind: "app", scope: "system", status: "installed" },
  ];
  assert.deepEqual(selectItems(registry, "plugins").map(item => item.name), ["@example/ext-page", "@example/available"]);
  assert.deepEqual(selectItems(registry, "apps").map(item => item.name), ["@acme/site"]);
});

test("Projects links to the overview in Platform and Project navigation", () => {
  for (const panels of [panelsFor(), panelsFor(project.id, project)]) {
    const root = panels.find(panel => panel.id === "platform");
    assert.equal(root.items.find(item => item.label === "Projects").path, "/projects");
  }
});

test("parseRuntimeMenuEnvelope supports both older runtimes and newer version-skewed Projects with fallback hints", () => {
  // Older runtime: omits menuType, menuVersion, contentContract
  const legacy = parseRuntimeMenuEnvelope({
    format: "zelavis.runtime-menu",
    schemaVersion: 1,
    zelavisVersion: "2.0.0-alpha.40",
    items: [{ id: "overview", title: "Overview", path: "/", target: "native" }],
  }, "/projects/old");
  assert.equal(legacy.menuType, "slide-v1");
  assert.equal(legacy.menuVersion, 1);
  assert.equal(legacy.contentVersion, 1);
  assert.equal(legacy.items[0].path, "/projects/old");

  // Newer Project runtime running ahead of the Platform: declares a future section with a fallback hint
  const newer = parseRuntimeMenuEnvelope({
    format: "zelavis.runtime-menu",
    schemaVersion: 1,
    menuType: "slide-v1",
    menuVersion: 2,
    contentContract: { type: "zelavis.content", version: 2 },
    zelavisVersion: "2.5.0",
    items: [
      {
        id: "realtime-mesh",
        title: "Realtime Mesh",
        path: "/realtime-mesh",
        target: "native",
        contentVersion: 2,
        minDashboardVersion: "2.5.0",
        fallback: { kind: "api-explorer", path: "/database/api", summary: "Inspect mesh nodes via the App API." },
      },
    ],
  }, "/projects/future");
  assert.equal(newer.menuVersion, 2);
  assert.equal(newer.contentVersion, 2);
  assert.equal(newer.zelavisVersion, "2.5.0");
  const matched = findMenuItemForPath(newer.items, "/projects/future/realtime-mesh");
  assert.equal(matched?.title, "Realtime Mesh");
  assert.equal(matched?.fallback?.path, "/projects/future/database/api");
  assert.equal(matched?.fallback?.summary, "Inspect mesh nodes via the App API.");
});
