import "./fuzor-source.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { createNodeHttpServer } from "../../../dist/adapters/network/node-http.js";
import { buildRuntimeMenu } from "../../../dist/index.js";
import { closeNodeServer } from "zelavis/runtimes/node";
import { serverNavigationMenu } from "../src/server-navigation.ts";
import { zelavisUiFrontend } from "../src/frontend.ts";
import { mountOf, requestIntoBuild, responseOutOfBuild } from "../src/mount-rewrite.ts";

// Keep the API isolated while serving the compiled views through the production HTTP boundary and asset loader.
// Fuzor's standalone Node server is not the server an installed Zelavis dashboard uses.
const mount = mountOf("/zelavis");
const hasFuzorIcon = existsSync(new URL("../node_modules/fuzor/dist/ui/components/icon/index.js", import.meta.url));

let revision = 1, saved = 0, denySave = false;
const documents = [{ id: "row-a", version: 1, data: { title: "Server A", count: 1, "literal.key": true, ["__proto__"]: { independent: true }, constructor: "database field" } }, { id: "row-b", version: 1, data: { title: "Server B", count: 2 } }];
const project = { id: "view-lab", name: "View laboratory", kind: "zelavis", engineVersion: "2.0.0-alpha.47", runtime: { status: "running" } };
const api = "/zelavis/api/v1", proxy = `${api}/runtime/projects/view-lab/proxy${api}`;
const fixtureService = { name: "@fixture/page", scope: "extension", status: "installed", apiPath: `${api}/plugins/fixture`, menus: [{ title: "Fixture page", path: "/fixture/page", page: { src: `${api}/runtime/service-page-assets/%40fixture%2Fpage/dist/dashboard.html` } }] };
let schemas = [{ collection: "articles", version: 1, active: true, description: "Articles for editors.", interfaces: { lenses: { custom: false } }, fields: [{ name: "title", field: { _tag: "TextField", label: "Article title", required: true } }, { name: "count", field: { _tag: "IntegerField", label: "Article count", required: false } }] }];
const config = { access: { mode: "owner", label: "Owner", principal: { id: "owner", type: "user", permissions: ["*"], roles: ["owner"] } }, services: [{ name: "@zelavis/new-ui", scope: "system", apiPath: api + "/plugins/newui", menus: [serverNavigationMenu] }], serviceRegistry: [fixtureService], rootPath: "/zelavis", api: { basePath: api }, capabilities: { database: { available: true, used: true } } };
const marketplaceFixtures = [
  { name: "@fixture/app", version: "1.0.0", kind: "app", scope: "system", status: "installed", marketplace: { title: "Fixture App" } },
  { name: "@fixture/plugin", version: "1.2.3", kind: "plugin", scope: "extension", status: "available", installVia: "acquire", marketplace: { title: "Fixture Plugin" } },
  { name: "@fixture/theme", version: "1.0.0", kind: "frontend", scope: "extension", status: "available", installVia: "acquire", marketplace: { title: "Fixture Frontend" } }
];
config.serviceRegistry.push(...marketplaceFixtures.map(service => structuredClone(service)));
const projectRegistry = config.serviceRegistry.map(service => structuredClone(service));
const observed = [];
const installs = new Set(); let approvalDecisions = 0, uploaded = false, signedOut = false;
const thread = { id: "thread-1", title: "Qualification", messages: [{ id: "reply-1", role: "assistant", content: "![untrusted image](https://example.test/image.png)" }] };
const approval = { id: "approval-1", label: "Delete Project", target: { kind: "project", id: "view-lab" }, irreversible: true, status: "pending" };

const upstream = createServer(async (req, res) => {
  const path = new URL(req.url, "http://fixture").pathname;
  const send = (value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  if (path === `${api}/runtime/config`) return send(config);
  if (path === `${proxy}/runtime/config`) return send({ ...config, serviceRegistry: projectRegistry });
  if (path === `${api}/runtime/menu`) {
    return send(await buildRuntimeMenu({
      role: "platform",
      principal: config.access.principal,
      capabilities: config.capabilities,
      services: config.services,
      includeDynamic: false,
    }));
  }
  if (path === `${proxy}/runtime/menu`) {
    return send(await buildRuntimeMenu({
      role: "project",
      principal: config.access.principal,
      capabilities: { database: { available: true }, auth: { available: true }, storage: { available: true }, workloads: { available: true }, site: { available: true } },
      services: [],
      includeDynamic: false,
    }));
  }
  if (path === `${api}/auth/bootstrap`) return send({ available: true, required: false, tokenRequired: true, methods: ["usernamePassword"] });
  if (path === `${api}/auth/registration`) return send({ enabled: false, providers: [] });
  if (!req.headers.cookie?.includes("view-session=owner")) return send({ error: "Unauthorized" }, 401);
  observed.push({ path, cookie: req.headers.cookie });
  if (path === `${api}/auth/session` && req.method === "DELETE") { signedOut = true; return send({ ok: true }); }
  if (path.endsWith("/runtime/service-page-assets/%40fixture%2Fpage/dist/dashboard.html")) { res.writeHead(200, { "content-type": "text/html" }); return res.end('<!doctype html><title>Fixture page</title><p>Sandboxed plugin page</p>'); }
  if (path === `${api}/plugins/fixture/ping` || path === `${proxy}/plugins/fixture/ping`) return send({ target: path });
  if (path === `${api}/runtime/access`) return send(config.access);
  if (path.endsWith("/runtime/settings")) return send({ rootPath: "/zelavis", apiBasePath: api, runtimeEngine: { current: "node", desired: "node", available: ["node"], restartRequired: false }, theme: "auto", pageBuilderEnabled: false, preferences: {}, persistence: "runtime", editable: { rootPath: true, runtimeEngine: true, theme: true, pageBuilder: true }, restartRequired: false });
  if (path === `${api}/runtime/system-store/namespaces`) return send({ namespaces: [] });
  if (path === `${api}/runtime/projects`) return send({ projects: [project] });
  if (req.method === "POST") {
    const lifecyclePath = `${api}/runtime/projects/view-lab/`;
    const action = path.startsWith(lifecyclePath) ? path.slice(lifecyclePath.length) : "";
    if (["start", "stop", "restart"].includes(action)) {
      project.runtime.status = action === "stop" ? "stopped" : "running";
      return send({ project });
    }
  }
  if (path === `${api}/runtime/projects/view-lab/domains`) return send({ domains: [{ hostname: "app.example.com", tlsMode: "external", dns: "manual", state: "active", revision: 1, publicUrl: "https://app.example.com/" }] });
  if (path === `${api}/runtime/projects/view-lab/domains/hosted-zones`) return send({ zones: [] });
  if (path === `${proxy}/database/documents/collections`) return send({ collections: [{ name: "articles", tenantId: "tenant-a", surface: "database", documentCount: 2 }] });
  if (path === `${proxy}/database/schemas`) return send({ collections: [] });
  if (path === `${proxy}/database/menu/tables`) return send({ items: [{ title: "Articles", search: { databaseTenant: "tenant-a", databaseTable: "articles" } }] });
  let text = ""; for await (const chunk of req) text += chunk; const body = text && req.headers["content-type"]?.includes("application/json") ? JSON.parse(text) : {};
  if (path === `${api}/runtime/assistant/threads`) return send({ threads: [thread] });
  if (path === `${api}/runtime/assistant/threads/thread-1`) return send({ thread, approvals: [approval] });
  if (path === `${api}/runtime/assistant/threads/thread-1/approvals/approval-1`) {
    assert.equal(body.confirm, "view-lab"); assert.equal(body.decision, "approve"); approvalDecisions++; approval.status = "executed"; return send({ approval });
  }
  if (path === `${api}/runtime/assistant/threads/thread-1/messages`) { thread.messages.push({ id: "reply-2", role: "assistant", content: `Received: ${body.content}` }); return send({ thread }); }
  if (path === `${api}/runtime/assistant/provider`) return send({ source: "stored", model: "test-model", provider: "openai", hasApiKey: true });
  if (path === `${api}/runtime/assistant/audit`) return send({ records: [] });
  if (path === `${api}/runtime/edge/onboard`) return send({ status: "configured" });
  if (path === `${api}/runtime/services` || path === `${proxy}/runtime/services`) {
    if (req.method === "POST") {
      assert.equal(body.packageSource, "npm:@fixture/plugin@1.2.3"); installs.add(path);
      const inventory = path.startsWith(proxy) ? projectRegistry : config.serviceRegistry;
      inventory.find(service => service.name === "@fixture/plugin").status = "installed";
    }
    return send({ services: [fixtureService, { name: "@fixture/plugin", version: "1.2.3", kind: "plugin", scope: "extension", status: installs.has(path) ? "installed" : "available", installVia: "acquire" }] });
  }
  if (path === `${proxy}/storage/files`) return send({ files: uploaded ? [{ path: "assets/test.txt", size: 4, contentType: "text/plain" }] : [] });
  if (path === `${proxy}/storage/files/assets/test.txt` && req.method === "PUT") { assert.equal(text, "test"); uploaded = true; return send({ file: { path: "assets/test.txt" } }); }
  if (path === `${proxy}/database/schemas/articles`) {
    if (req.method === "POST") {
      assert.equal(body.tenantId, "tenant-a");
      if (schemas.some(schema => schema.version === body.version)) return send({ error: "Schema version already exists" }, 409);
      if (body.activate) schemas = schemas.map(schema => ({ ...schema, active: false }));
      const schema = { collection: "articles", version: body.version, active: body.activate, fields: body.fields, description: body.description, interfaces: body.interfaces }; schemas.push(schema); return send(schema);
    }
    return send({ collection: "articles", schemas });
  }
  if (path === `${proxy}/database/schemas/articles/activate`) { assert.equal(body.tenantId, "tenant-a"); schemas = schemas.map(schema => ({ ...schema, active: schema.version === body.version })); return send(schemas.find(schema => schema.active)); }
  if (body.tenantId && body.tenantId !== "tenant-a") return send({ error: "Forbidden tenant" }, 403);
  if (path === `${proxy}/database/documents/articles/page` || path === `${proxy}/database/documents/articles/query`) return send({ documents: documents.map(row => ({ ...row, data: { ...row.data, revision } })) });
  if (path === `${proxy}/database/tenants`) return send({ tenants: ["tenant-a"] });
  if (path === `${proxy}/database/documents/articles/row-a` && req.method === "PATCH") {
    if (denySave || body.expectedVersion !== documents[0].version) return send({ error: "Version conflict" }, 409);
    documents[0] = { ...documents[0], data: body.data, version: documents[0].version + 1 }; saved++; return send({ document: documents[0] });
  }
  return send({ error: `Unknown fixture route: ${path}` }, 404);
});
let app, browser;
const previous = process.env.ZELAVIS_DEV_SERVER;
try {
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamOrigin = `http://127.0.0.1:${upstream.address().port}`;
  process.env.ZELAVIS_DEV_SERVER = upstreamOrigin;
  const fixtureFetch = async request => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers); headers.set("origin", upstreamOrigin);
    return fetch(new URL(url.pathname + url.search, upstreamOrigin), { method: request.method, headers, signal: request.signal, ...(request.method === "GET" || request.method === "HEAD" ? {} : { body: await request.text() }) });
  };
  const frontend = await zelavisUiFrontend({ rootPath: mount, createRuntimeConfig: async () => config, fetch: fixtureFetch });
  const { handler: buildHandler } = await import(new URL("../.fuzor/dist-backend/entry.mjs", import.meta.url));
  const handler = async request => { const entering = requestIntoBuild(request, mount); return entering ? responseOutOfBuild(await buildHandler(entering), mount) : new Response("Not found", { status: 404 }); };
  app = createNodeHttpServer({ fetch: async request => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(`${mount}/api/`)) return fixtureFetch(request);
    const result = await handler(request);
    if (result.status !== 404 || !["GET", "HEAD"].includes(request.method) || !url.pathname.startsWith(`${mount}/assets/`)) return result;
    const asset = await frontend.bundleStore.read(undefined, url.pathname.slice(mount.length + 1));
    if (!asset) return result;
    await result.body?.cancel();
    return new Response(asset.body, { headers: { "content-type": asset.contentType, "cache-control": asset.cacheControl } });
  } });
  await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${app.address().port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  await context.addCookies([{ name: "view-session", value: "owner", url: origin }]);
  const page = await context.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // Native refresh must retain a real frame before either application code or startup data is ready.
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const noJs = await browser.newPage({ javaScriptEnabled: false, viewport });
    await noJs.goto(`${origin}/zelavis/marketplace`, { waitUntil: "load" });
    assert.ok(await noJs.locator(".header").isVisible(), "the document supplies the header without JavaScript");
    assert.ok(await noJs.locator("#workspace").isVisible(), "the document supplies the workspace without JavaScript");
    assert.ok(await noJs.locator("[data-shell-footer]").isVisible(), "the document supplies the footer without JavaScript");
    assert.equal((await noJs.locator("body").innerText()).includes("Connecting to Zelavis"), false);
    await noJs.close();
    const startup = await context.newPage(), startupErrors = [];
    startup.on("pageerror", error => startupErrors.push(error.message));
    await startup.setViewportSize(viewport);
    await startup.goto(`${origin}/zelavis/marketplace`, { waitUntil: "networkidle" });
    await startup.getByRole("tab", { name: /^Apps/ }).waitFor();
    await startup.addInitScript(() => {
      localStorage.setItem("theme", "dark");
      const capture = () => {
        const selectors = ["#dashboard-shell", ".header", ".main", "#dashboard-navigation", "#workspace", "[data-shell-footer]"];
        const nodes = selectors.map(selector => document.querySelector(selector));
        if (nodes.every(Boolean) && !window.startupShell) window.startupShell = { selectors, nodes, detached: false };
        if (window.startupShell && window.startupShell.nodes.some(node => !node.isConnected)) window.startupShell.detached = true;
      };
      new MutationObserver(capture).observe(document, { childList: true, subtree: true });
      capture();
    });
    let releaseScripts, releaseData, blockedScripts = 0, blockedData = 0;
    const scriptGate = new Promise(resolve => { releaseScripts = resolve; });
    const dataGate = new Promise(resolve => { releaseData = resolve; });
    await startup.route("**/*", async route => {
      const request = route.request();
      if (request.resourceType() === "script") { blockedScripts++; await scriptGate; }
      else if (request.url().includes("/api/v1/runtime/config") || request.url().includes("/api/v1/auth/bootstrap")) { blockedData++; await dataGate; }
      await route.continue();
    });
    try {
      await startup.reload({ waitUntil: "commit" });
      await startup.locator(".header").waitFor({ state: "visible" });
      await startup.waitForFunction(() => Boolean(window.startupShell));
      const header = await startup.locator(".header").boundingBox();
      const rail = await startup.locator("#dashboard-navigation").boundingBox();
      const footer = await startup.locator("[data-shell-footer]").boundingBox();
      const workspace = await startup.locator("#workspace").boundingBox();
      assert.ok(blockedScripts > 0, "the application scripts are actually held");
      assert.ok(await startup.locator("[data-screen-content] .shell-workspace-pending").isVisible());
      assert.equal(await startup.locator("html").getAttribute("data-dashboard-theme"), "dark", "saved appearance applies before application startup");
      releaseScripts();
      await startup.waitForFunction(() => document.querySelector("#dashboard-shell")?.classList.contains("dashboard-starting"));
      for (let attempt = 0; blockedData === 0 && attempt < 750; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(blockedData > 0, "startup data is actually held after the scripts load");
      assert.ok(await startup.locator(".header").isVisible());
      assert.ok(await startup.locator("#workspace").isVisible());
      assert.ok(await startup.locator("[data-shell-footer]").isVisible());
      assert.equal(await startup.getByRole("heading", { name: "Fixture App", exact: true }).count(), 0, "private workspace data has not appeared while startup is held");
      releaseData();
      await startup.getByRole("tab", { name: /^Apps/ }).waitFor();
      await startup.waitForFunction(() => !document.querySelector("#dashboard-shell")?.classList.contains("dashboard-starting"));
      assert.ok(await startup.evaluate(() => !window.startupShell.detached && window.startupShell.nodes.every((node, index) => node === document.querySelector(window.startupShell.selectors[index]))), "startup adopts every frame node from the document");
      const nextHeader = await startup.locator(".header").boundingBox(), nextFooter = await startup.locator("[data-shell-footer]").boundingBox();
      for (const key of ["x", "y", "width", "height"]) {
        assert.ok(Math.abs(header[key] - nextHeader[key]) < 1, `header ${key} stays stable through startup`);
        assert.ok(Math.abs(footer[key] - nextFooter[key]) < 1, `footer ${key} stays stable through startup: ${JSON.stringify(footer)} -> ${JSON.stringify(nextFooter)}`);
      }
      if (viewport.width >= 1024) {
        assert.deepEqual(await startup.locator("#dashboard-navigation").boundingBox(), rail, "the desktop sidebar stays in place through startup");
      }
      const nextWorkspace = await startup.locator("#workspace").boundingBox();
      for (const key of ["x", "y", "width"]) assert.ok(Math.abs(workspace[key] - nextWorkspace[key]) < 1, `workspace ${key} stays stable through startup: ${JSON.stringify(workspace)} -> ${JSON.stringify(nextWorkspace)}`);
      assert.equal((await startup.locator("body").innerText()).includes("Connecting to Zelavis"), false);
      assert.deepEqual(startupErrors, [], "shell adoption raises no browser errors");
      await startup.evaluate(() => localStorage.removeItem("theme"));
    } finally { releaseScripts(); releaseData(); await startup.close(); }
  }
  console.log("Static shell: desktop/mobile HTML frame without JavaScript, native refresh with held scripts/data, prepaint appearance and retained frame geometry passed.");
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${origin}/zelavis/marketplace?sidebarView=content`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: /^Apps/ }).waitFor();
    const workspace = page.locator("#workspace");
    await workspace.evaluate(element => {
      const spacer = document.createElement("div");
      spacer.style.height = "1600px";
      element.append(spacer);
    });
    const header = page.locator(".header");
    const headerTop = (await header.boundingBox()).y;
    const bounds = await workspace.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 650);
    await page.waitForFunction(() => document.querySelector("#workspace").scrollTop > 0);
    await page.mouse.wheel(-650, 2500);
    await page.waitForFunction(() => {
      const workspace = document.querySelector("#workspace");
      return workspace.scrollTop + workspace.clientHeight >= workspace.scrollHeight - 1;
    });
    assert.equal((await header.boundingBox()).y, headerTop);
    assert.deepEqual(await page.evaluate(() => ({
      x: window.scrollX, y: window.scrollY,
      width: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      height: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      overscroll: getComputedStyle(document.documentElement).overscrollBehavior,
    })), { x: 0, y: 0, width: 0, height: 0, overscroll: "none" });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("Workspace: native content scrolls inside a fixed desktop and mobile shell.");
  const route = `${origin}/zelavis/projects/view-lab/database?databaseTenant=tenant-a&databaseTable=articles&databaseRow=row-a&sidebar=projects/project/database`;
  // A trackpad click often moves slightly between pointerdown and pointerup.
  // Swiper must not consume mouse clicks, even while touch swiping is disabled.
  const pointerClick = async (locator, drift) => {
    await locator.click({ trial: true, timeout: 5000 }).catch(async error => { console.error("Sidebar state:", page.url(), await page.locator("body").innerText(), "Workspace:", await page.frameLocator("iframe[data-feature-workspace]").locator("body").innerText().catch(() => "none"), "Observed:", observed); throw error; });
    const box = await locator.boundingBox(); assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + drift, y);
    await page.mouse.up();
  };
  for (const width of [1440, 390]) {
    const mobile = width === 390;
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${origin}/zelavis/?sidebarView=menu`, { waitUntil: "networkidle" });
    await page.waitForSelector(".dashboard[data-menu-ready]");
    const platformNav = page.getByRole("navigation", { name: "Platform navigation", exact: true });
    const rootRows = () => platformNav.locator("a").evaluateAll(anchors => anchors.map(anchor => {
      const icon = anchor.querySelector(".sidebar-item-icon");
      return { title: anchor.title, element: icon?.localName, name: icon?.getAttribute("name"), artwork: icon?.matches("svg") ? icon.querySelector("path")?.getAttribute("d") : icon?.querySelector("svg path")?.getAttribute("d") };
    }));
    const platformRows = await rootRows();
    assert.ok(platformRows.every(row => row.artwork), "each root item renders its icon");
    if (hasFuzorIcon) assert.ok(platformRows.every(row => row.element === "fz-icon" && row.name?.startsWith("zelavis:")), "the sidebar renders the official Fuzor icon component");
    assert.equal(await page.locator('.navigation-panel nav a[href*="/projects/view-lab"]').count(), 0);
    const projectsLink = platformNav.getByRole("link", { name: "Projects", exact: true });
    await projectsLink.locator("svg").waitFor();
    assert.equal(await projectsLink.locator(".sidebar-item-icon").getAttribute("aria-hidden"), "true");
    await projectsLink.click();
    await page.waitForURL(url => url.pathname === "/zelavis/projects" && !url.searchParams.has("sidebar"));
    const card = page.locator("[data-screen-content] article").filter({ has: page.getByRole("heading", { name: "View laboratory", exact: true }) });
    const trigger = card.getByRole("button", { name: "Runtime actions for View laboratory", exact: true });
    const menu = card.getByRole("menu");
    await page.locator('[data-screen-content]:not([aria-busy]) button[aria-haspopup="menu"][aria-expanded="false"][aria-label="Runtime actions for View laboratory"]').waitFor();
    const search = page.getByRole("searchbox", { name: "Search projects" });
    await search.click();
    const outline = await search.evaluate(input => {
      const workspace = input.closest("#workspace");
      const area = workspace.getBoundingClientRect();
      const field = input.getBoundingClientRect();
      const style = getComputedStyle(input);
      const outset = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return {
        visible: input.matches(":focus-visible") && style.outlineStyle !== "none" && outset > 0,
        fits: field.top - outset >= area.top && field.left - outset >= area.left
          && field.bottom + outset <= area.top + workspace.clientHeight
          && field.right + outset <= area.left + workspace.clientWidth,
      };
    });
    assert.deepEqual(outline, { visible: true, fits: true }, "the Projects search focus ring fits inside the workspace");
    assert.equal(await menu.count(), 0, "lifecycle menu starts closed");
    if (mobile) {
      await trigger.tap();
      await menu.getByRole("menuitem", { name: "Stop", exact: true }).tap();
      await page.getByText("View laboratory stopped.", { exact: true }).waitFor();
      await trigger.tap();
      await menu.getByRole("menuitem", { name: "Start", exact: true }).tap();
      await page.getByText("View laboratory started.", { exact: true }).waitFor();
    } else {
      await trigger.press("ArrowDown");
      await menu.waitFor();
      await menu.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Runtime actions for View laboratory");
      await trigger.press("ArrowDown");
      await menu.waitFor();
      await menu.press("Home");
      const highlighted = menu.locator("[data-highlighted]");
      await highlighted.filter({ hasText: /^Stop$/ }).waitFor();
      await menu.press("ArrowDown");
      await highlighted.filter({ hasText: /^Restart$/ }).waitFor();
      await menu.press("Enter");
      await page.getByText("View laboratory restarted.", { exact: true }).waitFor();
    }
    await menu.waitFor({ state: "hidden" });
    await card.getByRole("link", { name: "Open", exact: true }).click();
    await page.waitForURL(url => url.pathname === "/zelavis/projects/view-lab");
    if (mobile) await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    const projectNav = page.getByRole("navigation", { name: "View laboratory navigation", exact: true });
    await projectNav.getByRole("link", { name: "Server", exact: true }).waitFor();
    const projectRows = await projectNav.locator("a").evaluateAll(anchors => anchors.map(anchor => {
      const icon = anchor.querySelector(".sidebar-item-icon");
      return { title: anchor.title, element: icon?.localName, name: icon?.getAttribute("name"), artwork: icon?.matches("svg") ? icon.querySelector("path")?.getAttribute("d") : icon?.querySelector("svg path")?.getAttribute("d") };
    }));
    assert.ok(projectRows.every(row => row.artwork), "each Project menu item renders its icon");
    if (hasFuzorIcon) assert.ok(projectRows.every(row => row.element === "fz-icon" && row.name?.startsWith("zelavis:")), "the Project slide renders the official Fuzor icon component");
    await page.locator("swiper-slide.navigation-panel[aria-hidden=false]").getByRole("button", { name: "Back to Platform", exact: true }).click();
    await page.waitForURL(url => url.pathname === "/zelavis/projects" || url.pathname === "/zelavis/");
    assert.equal(await page.locator('.navigation-panel nav a[title="View laboratory"]').count(), 0);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  project.runtime.status = "provisioning";
  try {
    await page.goto(`${origin}/zelavis/projects`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Runtime actions for View laboratory" }).click();
    assert.equal(await page.getByRole("menuitem", { name: "Restart" }).getAttribute("aria-disabled"), "true");
  } finally {
    project.runtime.status = "running";
  }
  console.log("Projects: touch Start and Stop, keyboard Restart and Escape, and disabled Restart while provisioning passed.");
  await page.goto(`${origin}/zelavis/`, { waitUntil: "networkidle" });
  // The sidebar is rebuilt once when the Platform's full menu arrives; interact after that.
  await page.waitForSelector(".dashboard[data-menu-ready]");
  const screen = page.locator("[data-screen-content]");
  const previousScreen = await screen.locator("input[aria-label='Search projects']").elementHandle();
  let releaseNavigation;
  const navigationGate = new Promise(resolve => { releaseNavigation = resolve; });
  const holdNavigation = async route => { await navigationGate; await route.continue(); };
  await page.route("**/api/v1/auth/bootstrap", holdNavigation);
  try {
    await pointerClick(page.getByRole("link", { name: "Server", exact: true }), 1);
    await page.waitForURL(/\/zelavis\/server\?sidebar=server/, { timeout: 10000 });
    await page.waitForSelector('[data-screen-content][aria-busy="true"]');
    assert.ok(await previousScreen.isVisible(), "the outgoing screen remains visible while navigation waits for data");
    assert.ok(await screen.evaluate(element => element.inert), "the outgoing screen cannot act on the destination URL");
    assert.ok(await page.getByRole("button", { name: "Back to Platform", exact: true }).isEnabled(), "the sidebar stays usable");
    releaseNavigation();
    await page.waitForSelector('[data-screen-content]:not([aria-busy])');
    assert.equal(await previousScreen.evaluate(element => element.isConnected), false, "the previous screen is replaced after the destination loads");
    assert.equal(await screen.evaluate(element => element.inert), false, "the destination is interactive");
  } finally {
    releaseNavigation();
    await page.unroute("**/api/v1/auth/bootstrap", holdNavigation);
  }
  await pointerClick(page.getByRole("button", { name: "Back to Platform", exact: true }), 1);
  await page.waitForURL(/\/zelavis\/$/, { timeout: 10000 });
  // Compiled Fuzor server view (Domains): renders its static form card and compile-time
  // layout-matched skeletons immediately while /_fuzor/data is pending, then swaps atomically
  // to real keyed domain cards and remembers geometry for repeat visits.
  let releaseDomainsData;
  const domainsGate = new Promise(resolve => { releaseDomainsData = resolve; });
  const holdDomainsData = async route => { await domainsGate; await route.continue(); };
  await page.route("**/_fuzor/data/**", holdDomainsData);
  try {
    await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/zelavis/projects/view-lab/domains";
      link.dataset.testDomainsNav = "1";
      document.body.append(link);
      link.click();
      link.remove();
    });
    await page.waitForURL(/\/zelavis\/projects\/view-lab\/domains/, { timeout: 10000 });
    await page.locator("fz-router.server-workspace [data-domains-connect]").waitFor();
    assert.ok(await page.locator("fz-router.server-workspace").getByRole("heading", { name: "Connect a hostname", exact: true }).isVisible(), "static Domains card renders immediately without waiting for data");
    const skeletons = page.locator("fz-router.server-workspace [data-project-domains] [data-fz-skeleton]");
    assert.equal(await skeletons.count(), 2, "compile-time layout-matched skeleton cards appear while data is pending");
    assert.equal(await skeletons.first().getAttribute("aria-hidden"), "true");
    assert.equal(await skeletons.first().evaluate(el => el.inert), true);
    assert.equal(await page.locator("fz-router.server-workspace [data-domains-workspace]").getAttribute("data-fz-state"), "pending");
    releaseDomainsData();
    await page.locator('fz-router.server-workspace [data-domain="app.example.com"]').waitFor();
    assert.equal(await skeletons.count(), 0, "skeleton cards are removed atomically when real rows commit");
    assert.equal(await page.locator("fz-router.server-workspace [data-domains-workspace]").getAttribute("data-fz-state"), "ready");
    assert.equal(await page.locator("fz-router.server-workspace a[data-domain-open]").getAttribute("href"), "https://app.example.com/");
  } finally {
    releaseDomainsData();
    await page.unroute("**/_fuzor/data/**", holdDomainsData);
  }
  // Second visit adapts skeleton count from compile-time default (2) to observed row count (1).
  await page.goBack();
  await page.waitForURL(/\/zelavis\/$/, { timeout: 10000 });
  let releaseSecondDomainsData;
  const secondDomainsGate = new Promise(resolve => { releaseSecondDomainsData = resolve; });
  const holdSecondDomainsData = async route => { await secondDomainsGate; await route.continue(); };
  await page.route("**/_fuzor/data/**", holdSecondDomainsData);
  try {
    await page.goForward();
    await page.waitForURL(/\/zelavis\/projects\/view-lab\/domains/, { timeout: 10000 });
    assert.equal(await page.locator("fz-router.server-workspace [data-project-domains] [data-fz-skeleton]").count(), 1, "repeat visit adapts skeleton count to observed geometry");
    releaseSecondDomainsData();
    await page.locator('fz-router.server-workspace [data-domain="app.example.com"]').waitFor();
  } finally {
    releaseSecondDomainsData();
    await page.unroute("**/_fuzor/data/**", holdSecondDomainsData);
  }
  await page.goBack();
  await page.waitForURL(/\/zelavis\/$/, { timeout: 10000 });
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.waitForURL(/sidebarView=menu/);
  await pointerClick(page.getByRole("link", { name: "Server", exact: true }), 1);
  await page.waitForURL(/\/zelavis\/server\?sidebar=server&sidebarView=menu/, { timeout: 10000 });
  // The page finishes loading and the sidebar settles; a key pressed before that can land on a rebuilt control.
  await page.waitForSelector(".content .k-page", { state: "attached" });
  await page.getByRole("button", { name: "Back to Platform", exact: true }).press("Enter");
  await page.waitForURL(/\/zelavis\/\?sidebarView=menu$/, { timeout: 10000 }).catch(error => { throw new Error(`${error.message} (at ${page.url()})`); });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector(".dashboard[data-menu-ready]");
  assert.equal(new URL(page.url()).searchParams.has("sidebar"), false, "mobile root reload needs no empty trail");
  await page.getByRole("link", { name: "Server", exact: true }).click();
  await page.waitForURL(/sidebar=server/);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.waitForURL(/\/zelavis\/\?sidebarView=menu$/);
  await page.getByRole("link", { name: "Server", exact: true }).click({ trial: true });
  const touch = await context.newCDPSession(page);
  const swipe = async (startX, endX) => {
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y: 650 }] });
    for (let step = 1; step <= 8; step++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: startX + (endX - startX) * step / 8, y: 650 }] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await page.getByRole("link", { name: "Server", exact: true }).click({ trial: true });
  await swipe(700, 100);
  await page.waitForURL(/sidebarView=content/, { timeout: 10000 });
  await page.getByRole("button", { name: "Back to navigation", exact: true }).click({ trial: true });
  await swipe(100, 700);
  await page.waitForURL(/sidebarView=menu/, { timeout: 10000 });
  await touch.detach();
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("Sidebar: desktop/mobile trackpad drift and keyboard Back navigate on the first click; real touch swipes still synchronize the URL");
  for (const width of [1440, 390, 320]) {
    const mobile = width < 1024;
    const height = 900;
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/zelavis/settings${mobile ? "/appearance" : ""}?sidebarView=content`, { waitUntil: "networkidle" });
    const workspace = page.locator("#workspace");
    const card = workspace.locator(".k-page > .k-card").first();
    await card.waitFor();
    const settings = await card.evaluate(element => ({
      gap: parseFloat(getComputedStyle(element.parentElement).rowGap),
      radius: getComputedStyle(element).borderTopLeftRadius,
    }));
    const header = page.locator(".header");
    const headerBounds = await header.boundingBox();
    assert.equal(headerBounds.y, settings.gap, "top bar is inset from the top");
    assert.ok(await header.evaluate(element => element.scrollWidth <= element.clientWidth), "top bar controls fit within the inset");
    assert.equal(width - headerBounds.x - headerBounds.width, settings.gap, "top bar is inset from the right");
    const cardBounds = await card.boundingBox();
    assert.equal(cardBounds.x, headerBounds.x, "Settings cards align with the left edge of the top bar");
    assert.equal(cardBounds.width, headerBounds.width, "Settings cards match the top bar width");
    assert.deepEqual(await header.evaluate(element => {
      const { borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius } = getComputedStyle(element);
      return [borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius];
    }), Array(4).fill(settings.radius), "top bar matches the Settings corners");
    if (mobile) {
      assert.equal(headerBounds.x, settings.gap, "top bar is inset from the left on mobile");
      assert.equal((await workspace.boundingBox()).x, 0, "mobile content uses the full viewport");
      await page.getByRole("button", { name: "Open navigation", exact: true }).click();
      await page.waitForURL(/sidebarView=menu/);
    }
    const rail = page.locator("#dashboard-navigation");
    const bounds = await rail.boundingBox();
    const top = mobile ? (await page.locator(".main").boundingBox()).height : 0;
    assert.equal(bounds.x, settings.gap);
    assert.equal(bounds.y - top, settings.gap);
    assert.equal(height - bounds.y - bounds.height, settings.gap);
    const iconBottoms = await rail.locator("[data-shell-footer] svg").evaluateAll(icons => icons.map(icon => icon.getBoundingClientRect().bottom));
    assert.deepEqual(iconBottoms, Array(5).fill(bounds.y + bounds.height - settings.gap), "utility icons use the shared gap above the sidebar bottom");
    const switchRadius = await rail.getByRole("button", { name: "Home", exact: true }).evaluate(button => getComputedStyle(button).borderRadius);
    assert.equal(switchRadius, "8px", "keep the utility buttons' reference radius");
    assert.equal(settings.radius, switchRadius, "dashboard surfaces use the utility buttons' radius");
    if (mobile) {
      assert.equal(width - bounds.x - bounds.width, settings.gap);
      assert.equal(bounds.y - headerBounds.y - headerBounds.height, settings.gap);
    } else {
      assert.equal(headerBounds.x - bounds.x - bounds.width, settings.gap);
      assert.equal(cardBounds.y - headerBounds.y - headerBounds.height, settings.gap);
      const lastCard = workspace.locator(".k-page > .k-card").last();
      const lastBefore = await lastCard.boundingBox();
      assert.ok(lastBefore.y + lastBefore.height > bounds.y + bounds.height, "the Settings page extends below the workspace");
      await page.locator("#workspace[data-scroll-below]:not([data-scroll-above])").waitFor();
      await workspace.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; });
      await page.locator("#workspace[data-scroll-above][data-scroll-below]").waitFor();
      const viewport = page.locator(".workspace-viewport");
      const fades = await viewport.evaluate(element => ["::before", "::after"].map(part => {
        const style = getComputedStyle(element, part);
        const edge = part === "::before" ? style.insetBlockStart : style.insetBlockEnd;
        return [style.position, edge, style.backdropFilter];
      }));
      assert.deepEqual(fades, Array(2).fill(["absolute", "0px", "blur(4px)"]), "both fades cover the fixed viewport edges");
      assert.deepEqual(await viewport.boundingBox(), await workspace.boundingBox(), "the fades end at the same edges that clip the scrolling content");
      if (process.argv.includes("--screenshots")) await page.screenshot({ path: "/tmp/zelavis-workspace-scroll-fade.png" });
      await workspace.evaluate(element => { element.scrollTop = element.scrollHeight; });
      await page.locator("#workspace[data-scroll-above]:not([data-scroll-below])").waitFor();
      const scrolledBounds = await workspace.boundingBox();
      const lastAfter = await lastCard.boundingBox();
      assert.equal(scrolledBounds.y, headerBounds.y + headerBounds.height, "the scroll fade meets the bottom of the top bar");
      assert.ok(Math.abs(lastAfter.y + lastAfter.height - bounds.y - bounds.height) < 1, "the last Settings card aligns with the sidebar at the end of the scroll");
    }
    const corners = await rail.evaluate(element => {
      const { borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius } = getComputedStyle(element);
      return [borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius];
    });
    assert.deepEqual(corners, Array(4).fill(settings.radius));
  }
  console.log("Dashboard: the sidebar and top bar share the Settings cards’ gap and corner radius on desktop and mobile.");
  for (const viewport of [{ width: 1440, height: 360 }, { width: 390, height: 360 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${origin}/zelavis/server?sidebar=server&sidebarView=menu`, { waitUntil: "networkidle" });
    const rail = page.locator("#dashboard-navigation");
    const panel = rail.locator('swiper-container[aria-label="Platform navigation"] .navigation-panel[aria-hidden="false"]');
    const menu = panel.locator(".sidebar-scrollport");
    const heading = panel.getByRole("button", { name: "Back to Platform", exact: true });
    const navigation = menu.getByRole("navigation", { name: "Server navigation" });
    await navigation.waitFor();
    const assertScrollport = async panel => {
      const geometry = await panel.evaluate(element => {
        const aside = element.closest("aside");
        const sidebar = aside.getBoundingClientRect(), scrollport = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          edge: sidebar.right - parseFloat(getComputedStyle(aside).borderRightWidth) - scrollport.right,
          inset: parseFloat(style.paddingInlineEnd),
          thumb: getComputedStyle(element, "::-webkit-scrollbar").width,
          thumbColor: getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
          overflow: element.scrollHeight - element.clientHeight,
        };
      });
      assert.ok(Math.abs(geometry.edge) < 1, "the sidebar scrollport ends at its inside edge");
      assert.ok(geometry.inset >= 14 && geometry.overflow > 0, "inset content overflows within the sidebar");
      assert.equal(geometry.thumb, "3px");
      return geometry.thumbColor;
    };
    await page.locator("html").evaluate(root => { root.dataset.dashboardTheme = "light"; });
    assert.equal(await assertScrollport(menu), "rgb(201, 201, 201)");
    await menu.and(page.locator("[data-scroll-below]:not([data-scroll-above])")).waitFor();
    const menuBounds = await menu.boundingBox();
    const headingBounds = await heading.boundingBox();
    assert.ok(headingBounds.y + headingBounds.height <= menuBounds.y, "the Back button sits above the scrollport");
    assert.equal(menuBounds.y, (await navigation.getByRole("link").first().boundingBox()).y, "the scrollbar begins at the first menu item");
    const footer = rail.locator(".sidebar-switches");
    const footerTop = (await footer.boundingBox()).y;
    await page.mouse.move(menuBounds.x + 30, menuBounds.y + menuBounds.height / 2);
    await page.mouse.wheel(0, 160);
    await page.waitForFunction(() =>
      document.querySelector('#dashboard-navigation .navigation-panel[aria-hidden="false"] .sidebar-scrollport')?.scrollTop > 0);
    assert.deepEqual(await heading.boundingBox(), headingBounds, "the Back button stays fixed when the menu scrolls");
    assert.equal((await footer.boundingBox()).y, footerTop, "sidebar footer stays fixed when the menu scrolls");
    await menu.and(page.locator("[data-scroll-above]")).waitFor();
    assert.equal(await menu.evaluate(element => getComputedStyle(element, "::before").backdropFilter), "blur(4px)");
    await menu.evaluate(element => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; });
    await menu.and(page.locator("[data-scroll-above][data-scroll-below]")).waitFor();
    assert.equal(await menu.evaluate(element => getComputedStyle(element, "::after").backdropFilter), "blur(4px)");
    if (viewport.width === 1440 && process.argv.includes("--screenshots")) await page.screenshot({ path: "/tmp/zelavis-sidebar-scroll-fade.png" });
    await page.mouse.move(viewport.width - 5, 5);
    await page.locator("html").evaluate(root => { root.dataset.dashboardTheme = "dark"; });
    assert.equal(await assertScrollport(menu), "rgb(90, 90, 96)");
    await footer.getByRole("button", { name: "Account", exact: true }).click();
    const utility = rail.locator('.sidebar-utilities .utility-panel[aria-hidden="false"] .sidebar-scrollport');
    await utility.getByRole("button", { name: "Log out", exact: true }).waitFor({ state: "attached" });
    await assertScrollport(utility);
    await utility.and(page.locator("[data-scroll-below]")).waitFor();
    await page.locator("html").evaluate(root => { root.dataset.dashboardTheme = "light"; });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("Sidebar: the menu and utility scrollports reach the edge with a 3px thumb in both themes.");

  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`${origin}/zelavis/server/resources`, { waitUntil: "networkidle" });
    await page.locator(".content .actions").getByRole("button", { name: "Overview", exact: true }).waitFor();
    const accessReads = observed.filter(entry => entry.path === `${api}/runtime/access`).length;
    await page.evaluate(() => {
      window.resourceTabs = [...document.querySelectorAll(".content .actions button")];
      window.resourcePage = window.resourceTabs[0].closest(".k-page");
      window.resourceRemoved = [];
      window.resourceObserver = new MutationObserver(records => {
        for (const record of records) for (const node of record.removedNodes) {
          if (node === window.resourcePage || window.resourceTabs.some(tab => node === tab || node.contains(tab))) window.resourceRemoved.push(node.nodeName);
        }
      });
      window.resourceObserver.observe(document.querySelector(".content"), { childList: true, subtree: true });
    });
    for (const [title, view] of [["Processes", "processes"], ["Storage", "storage"], ["Limits", "limits"], ["Overview", ""]]) {
      const tab = page.locator(".content .actions").getByRole("button", { name: title, exact: true });
      await tab.click();
      await page.waitForURL(url => (url.searchParams.get("resourceView") ?? "") === view);
      await page.waitForFunction(title => [...document.querySelectorAll(".content .actions button")].some(button => button.textContent === title && button.getAttribute("aria-pressed") === "true"), title);
      assert.ok(await page.evaluate(() => window.resourceTabs.every(tab => tab.isConnected && document.querySelector(".content").contains(tab))), `${title}: tab buttons retain their DOM identity`);
      assert.equal(await tab.evaluate(tab => tab === document.activeElement), true, `${title}: focus stays on the clicked tab`);
      assert.deepEqual(await page.locator(".content .k-page h2:visible").allTextContents(), title === "Overview" ? ["Processes", "Limits"] : [title], `${title}: only the selected view panels are visible`);
      assert.deepEqual(await page.evaluate(() => window.resourceRemoved), [], `${title}: navigation never removes the page or its buttons`);
    }
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('.content .actions button[aria-pressed="true"]')?.textContent === "Limits");
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('.content .actions button[aria-pressed="true"]')?.textContent === "Overview");
    assert.ok(await page.evaluate(() => window.resourceTabs.every(tab => tab.isConnected)));
    await page.evaluate(() => window.resourceObserver.disconnect());
    assert.equal(observed.filter(entry => entry.path === `${api}/runtime/access`).length, accessReads, "local view navigation never re-runs the screen loader");
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${origin}/zelavis/server/resources?resourceView=storage`, { waitUntil: "networkidle" });
  await page.locator(".content .actions").getByRole("button", { name: "Storage", exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.content .actions button[aria-pressed="true"]')?.textContent === "Storage");
  const accessBeforeDataQuery = observed.filter(entry => entry.path === `${api}/runtime/access`).length;
  await page.evaluate(() => {
    const link = Object.assign(document.createElement("a"), { id: "fixture-data-query", href: "?resourceView=storage&dataPage=2", textContent: "Fixture data query" });
    document.querySelector(".content .k-page").append(link);
  });
  await page.locator("#fixture-data-query").click();
  await page.waitForURL(/dataPage=2/);
  await page.waitForFunction(() => !document.querySelector("#fixture-data-query") && document.querySelector('.content .actions button[aria-pressed="true"]')?.textContent === "Storage");
  assert.ok(observed.filter(entry => entry.path === `${api}/runtime/access`).length > accessBeforeDataQuery, "an undeclared data query still reloads and revalidates access");
  console.log("Resources: framework-owned desktop/mobile view retention, uninterrupted focus, deep links and Back/Forward passed; data queries still reload and revalidate access.");
  await page.goto(route, { waitUntil: "networkidle" });
  for (const projectScope of [false, true]) {
    const path = projectScope ? "/projects/view-lab/marketplace" : "/marketplace";
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto(`${origin}/zelavis${path}`, { waitUntil: "networkidle" });
      const tabs = page.getByRole("tablist", { name: "Marketplace sections" });
      await tabs.getByRole("tab", { name: /^Apps/ }).waitFor();
      assert.equal(await tabs.getByRole("tab", { name: /^Frontends/ }).getAttribute("aria-disabled"), projectScope ? null : "true");
      const accessReads = observed.filter(entry => entry.path === `${api}/runtime/access`).length;
      await page.getByLabel("Search the marketplace", { exact: true }).fill("Unsubmitted draft");
      await page.evaluate(() => {
        window.marketplaceRefs = [...document.querySelectorAll('.content [role="tab"], .content input[type="search"], .content .k-page')];
        window.marketplaceRemoved = [];
        window.marketplaceObserver = new MutationObserver(records => {
          for (const record of records) for (const node of record.removedNodes) if (window.marketplaceRefs.some(ref => node === ref || node.contains(ref))) window.marketplaceRemoved.push(node.nodeName);
        });
        window.marketplaceObserver.observe(document.querySelector(".content"), { childList: true, subtree: true });
      });
      for (const title of projectScope ? ["Plugins", "Frontends", "Apps"] : ["Plugins", "Apps"]) {
        const tab = tabs.getByRole("tab", { name: new RegExp(`^${title}`) });
        await tab.click();
        await page.waitForURL(url => (url.searchParams.get("tab") ?? "apps") === title.toLowerCase());
        await page.waitForFunction(title => [...document.querySelectorAll('.content [role="tab"]')].some(tab => tab.textContent.startsWith(title) && tab.getAttribute("aria-selected") === "true"), title);
        assert.ok(await page.evaluate(() => window.marketplaceRefs.every(ref => ref.isConnected)), `${path}: ${title} retains the toolbar, tabs and page`);
        assert.deepEqual(await page.evaluate(() => window.marketplaceRemoved), [], `${path}: no loading/rebuild while switching ${title}`);
        assert.equal(await tab.evaluate(tab => document.activeElement === tab), true, `${path}: ${title} keeps focus`);
        assert.equal(await page.getByLabel("Search the marketplace", { exact: true }).inputValue(), "Unsubmitted draft");
        assert.equal(await page.getByRole("list", { name: title, exact: true }).count(), 1);
      }
      await page.goBack();
      const backTo = projectScope ? "Frontends" : "Plugins";
      await page.waitForFunction(title => [...document.querySelectorAll('.content [role="tab"]')].some(tab => tab.textContent.startsWith(title) && tab.getAttribute("aria-selected") === "true"), backTo);
      await page.goForward();
      await page.waitForFunction(() => [...document.querySelectorAll('.content [role="tab"]')].some(tab => tab.textContent.startsWith("Apps") && tab.getAttribute("aria-selected") === "true"));
      assert.equal(observed.filter(entry => entry.path === `${api}/runtime/access`).length, accessReads, "Marketplace tab switches stay local");
      await page.evaluate(() => window.marketplaceObserver.disconnect());
      await page.getByRole("list", { name: "Apps", exact: true }).getByRole("button", { name: "Create project", exact: true }).click();
      await page.getByLabel("Project name", { exact: true }).fill("Retained project draft");
      await tabs.getByRole("tab", { name: /^Plugins/ }).click();
      await tabs.getByRole("tab", { name: /^Apps/ }).click();
      assert.equal(await page.getByLabel("Project name", { exact: true }).inputValue(), "Retained project draft");
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/zelavis${path}`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: /^Plugins/ }).click();
    const plugins = page.getByRole("list", { name: "Plugins", exact: true });
    const installedResponse = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/runtime/services"));
    await plugins.getByRole("button", { name: "Install", exact: true }).click();
    assert.equal(new URL((await installedResponse).url()).pathname, `${projectScope ? proxy : api}/runtime/services`);
    await plugins.getByText("Installed", { exact: true }).waitFor();
    assert.ok(installs.has(`${projectScope ? proxy : api}/runtime/services`), "retained Marketplace actions use their exact scope");
  }
  console.log("Marketplace: platform/project tabs retain DOM, focus, search and create drafts on desktop/mobile; Back/Forward, deep links and scoped installs passed.");
  // Keep this inventory and its mutations local to Marketplace qualification.
  config.serviceRegistry.splice(1); projectRegistry.splice(1); installs.clear();
  await page.goto(route, { waitUntil: "networkidle" });
  const refresh = async () => {
    const before = await page.locator(".server-view-status span").innerText();
    revision++;
    await page.getByRole("button", { name: "Refresh records", exact: true }).click();
    await page.waitForFunction(before => document.querySelector(".server-view-status span")?.textContent !== before, before);
  };
  for (const library of ["glide"]) {
    await page.goto(route, { waitUntil: "networkidle" });
    await page.getByLabel("Selected record JSON").waitFor({ timeout: 10000 }).catch(async error => { console.error("Database boot:", errors, observed, (await page.locator("body").innerText()).slice(-2500)); throw error; });
    const json = page.getByLabel("Selected record JSON");
    const queryRow = await page.evaluate(() => ["grid-filter", "grid-sort"].map(name => { const box = document.querySelector(`.${name}`)?.getBoundingClientRect(); return box && { top: box.top, bottom: box.bottom, right: box.right }; }));
    assert.ok(queryRow.every(Boolean) && Math.abs(queryRow[0].top - queryRow[1].top) < 2, `Filter and sort share one desktop row: ${JSON.stringify(queryRow)}`);
    if (process.argv.includes("--screenshots") && library === "glide") await page.screenshot({ path: "/tmp/new-ui-database-query-row.png" });
    // The dropdowns are fuzor/ui selects: a styled list in place of the browser's, keyboard-operable, and still firing `change`.
    const direction = page.locator('zv-select[data-dropdown="Sort direction"]');
    await page.evaluate(() => { window.directionChanges = 0; document.querySelector('zv-select[data-dropdown="Sort direction"]').addEventListener("change", () => { window.directionChanges += 1; }); });
    await direction.locator("zv-select-trigger").click();
    await page.locator("zv-select-item", { hasText: "descending" }).waitFor({ state: "visible", timeout: 5000 });
    if (process.argv.includes("--screenshots") && library === "glide") await page.screenshot({ path: "/tmp/new-ui-dropdown-open.png" });
    if (process.argv.includes("--screenshots") && library === "glide") {
      await page.evaluate(() => { document.documentElement.dataset.dashboardTheme = "dark"; });
      await page.screenshot({ path: "/tmp/new-ui-dropdown-dark.png" });
      await page.evaluate(() => { delete document.documentElement.dataset.dashboardTheme; });
      await page.setViewportSize({ width: 390, height: 800 });
      await page.screenshot({ path: "/tmp/new-ui-dropdown-mobile.png" });
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
    await page.locator("zv-select-item", { hasText: "descending" }).click();
    await page.waitForFunction(() => document.querySelector('zv-select[data-dropdown="Sort direction"] zv-select-value').textContent === "descending", null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.directionChanges), 1, "Choosing an item raises one change event");
    assert.equal(await page.evaluate(() => document.querySelector('zv-select[data-dropdown="Sort direction"]').value), "desc");
    // A dropdown inside the Create Table dialog is not clipped by the dialog's own scrolling.
    await page.goto(route + "&databaseDialog=create-table", { waitUntil: "networkidle" });
    await page.locator('zv-select[data-dropdown="Tenant"] zv-select-trigger').click();
    const choice = page.locator('zv-dialog-content zv-select-item').first();
    await choice.waitFor({ state: "visible", timeout: 5000 }).catch(async error => { await page.screenshot({ path: "/tmp/new-ui-dropdown-dialog-fail.png" }); console.error(await page.evaluate(() => { const item = document.querySelector("zv-dialog-content zv-select-item"), content = document.querySelector("zv-dialog-content zv-select-content"); return JSON.stringify({ items: document.querySelectorAll("zv-dialog-content zv-select-item").length, content: content?.outerHTML.slice(0, 300), style: item && getComputedStyle(item).display, rect: item?.getBoundingClientRect() }); })); throw error; });
    const [itemBox, dialogBox] = await Promise.all([choice.boundingBox(), page.locator("zv-dialog-content").boundingBox()]);
    assert.ok(itemBox && dialogBox && itemBox.y >= dialogBox.y && itemBox.y + itemBox.height <= dialogBox.y + dialogBox.height + 1, `Tenant choices stay visible: ${JSON.stringify({ itemBox, dialogBox })}`);
    // The dropdown is form-associated: a real browser's FormData sees its value, with no hidden native control behind it.
    const submitted = await page.evaluate(() => ({ tenant: new FormData(document.querySelector("zv-dialog-content form")).get("tenantId"), hidden: document.querySelectorAll('zv-select[data-dropdown="Tenant"] select').length }));
    assert.deepEqual(submitted, { tenant: "tenant-a", hidden: 0 });
    if (process.argv.includes("--screenshots") && library === "glide") await page.screenshot({ path: "/tmp/new-ui-dropdown-dialog.png" });
    await page.goto(route, { waitUntil: "networkidle" });
    await json.fill(JSON.stringify({ title: `Utility draft ${library}` }));
    const switches = page.getByRole("navigation", { name: "Sidebar view switches" });
    const footerBoxes = await switches.getByRole("button").evaluateAll(buttons => buttons.map(button => ({ top: button.getBoundingClientRect().top, width: button.getBoundingClientRect().width })));
    assert.equal(footerBoxes.length, 5);
    assert.ok(footerBoxes.every(box => Math.abs(box.top - footerBoxes[0].top) < 1 && box.width > 30), "Five usable footer controls share one horizontal row");
    await page.evaluate(() => { window.utilityInput = document.querySelector('[aria-label="Selected record JSON"]'); });
    await switches.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByText("Owner dashboard", { exact: true }).waitFor();
    if (process.argv.includes("--screenshots") && library === "glide") await page.screenshot({ path: "/tmp/new-ui-sidebar-account.png" });
    await page.getByRole("button", { name: "Settings ›", exact: true }).click();
    await page.getByRole("link", { name: "Global settings", exact: true }).waitFor();
    await page.goBack();
    await page.getByText("Owner dashboard", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Settings ›", exact: true }).click();
    await page.getByRole("button", { name: "Language ›", exact: true }).click();
    await page.getByRole("button", { name: "Deutsch (Deutschland)", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Deutsch (Deutschland)", exact: true }).getAttribute("aria-pressed"), "true");
    await switches.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("searchbox", { name: "Search Zelavis" }).fill("laboratory");
    await page.getByText("No matching destinations.", { exact: true }).waitFor();
    await page.getByRole("searchbox", { name: "Search Zelavis" }).fill("Projects");
    assert.equal(await page.locator(".sidebar-utilities").getByRole("link", { name: "Projects", exact: true }).getAttribute("href"), "/zelavis/projects");
    await switches.getByRole("button", { name: "Notifications", exact: true }).click();
    await page.getByRole("link", { name: "Security checklist", exact: true }).waitFor();
    await switches.getByRole("button", { name: "Assistant", exact: true }).click();
    assert.match(await page.getByRole("link", { name: "Open chat", exact: true }).getAttribute("href"), /project=view-lab/);
    assert.equal(await page.locator(".sidebar-utilities").getByRole("link", { name: /view laboratory/i }).count(), 0);
    await page.locator(".sidebar-utilities").getByRole("button", { name: "Back to navigation", exact: true }).click();
    assert.ok(await page.evaluate(() => window.utilityInput === document.querySelector('[aria-label="Selected record JSON"]')), `${library}: utilities retain input identity`);
    assert.equal(JSON.parse(await json.inputValue()).title, `Utility draft ${library}`);
    const first = JSON.parse(await json.inputValue());
    await json.fill(JSON.stringify({ ...first, title: `Unsaved ${library}` }, null, 2));
    await page.evaluate(() => { const swiper = document.querySelector("swiper-container"); window.viewIdentity = { input: document.querySelector('[aria-label="Selected record JSON"]'), client: document.querySelector("fz-client[data-fz-component]"), swiper, index: swiper.swiper.activeIndex, grid: document.querySelector(".database-grid").firstElementChild }; });
    await refresh();
    assert.equal(JSON.parse(await json.inputValue()).title, `Unsaved ${library}`);
    assert.ok(await page.evaluate(() => { const id = window.viewIdentity; return id.input === document.querySelector('[aria-label="Selected record JSON"]') && id.client === document.querySelector("fz-client[data-fz-component]") && id.swiper === document.querySelector("swiper-container") && id.index === id.swiper.swiper.activeIndex && id.grid === document.querySelector(".database-grid").firstElementChild; }), `${library}: state and DOM owners retained`);
    await page.getByRole("button", { name: "Stage record JSON", exact: true }).click();
    await refresh();
    assert.equal(await page.getByRole("button", { name: "Save changes", exact: true }).isEnabled(), true);
    await page.reload({ waitUntil: "networkidle" });
    await page.getByLabel("Selected record JSON").waitFor();
    assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).title, `Unsaved ${library}`);
    assert.equal(await page.getByRole("button", { name: "Save changes", exact: true }).isEnabled(), true);
    denySave = true;
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.getByText(/Save stopped; remaining drafts are retained/).waitFor();
    denySave = false;
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.getByText("1 record saved.", { exact: true }).waitFor();
    assert.equal(documents[0].data.title, `Unsaved ${library}`);
    console.log(`${library}: retained grid/inspector/sidebar and draft; failed save retained draft; retry persisted it`);
  }
  assert.equal(saved, 1);
  // Turning a tablet moves the workspace between the two layouts; whoever is typing keeps the field and the caret.
  const typed = page.getByLabel("Selected record JSON"), before = await typed.inputValue();
  await page.setViewportSize({ width: 1024, height: 768 });
  await typed.focus();
  await typed.evaluate(box => box.setSelectionRange(1, 1));
  for (const [width, height] of [[768, 1024], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(narrow => Boolean(document.querySelector("[data-shell-mobile] #workspace")) === narrow, width < 1024);
    await page.keyboard.type(" ");
  }
  assert.equal(await typed.inputValue(), `${before[0]}  ${before.slice(1)}`, "Typing continues at the caret after a tablet is turned");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => { window.viewIdentity = { swiper: document.querySelector("swiper-container"), client: document.querySelector("fz-client[data-fz-component]") }; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Selected record JSON").fill('{"title":"Mobile draft"}');
  const mobileSwitches = page.getByRole("navigation", { name: "Sidebar view switches" });
  await mobileSwitches.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Settings ›", exact: true }).click();
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Global settings", exact: true }).waitFor();
  if (process.argv.includes("--screenshots")) await page.screenshot({ path: "/tmp/new-ui-sidebar-mobile-settings.png" });
  await page.locator(".sidebar-utilities").getByRole("button", { name: "Back to Account", exact: true }).click();
  await page.locator(".sidebar-utilities").getByRole("button", { name: "Back to navigation", exact: true }).click();
  await page.getByLabel("Selected record JSON").waitFor({ state: "visible" });
  assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).title, "Mobile draft");
  await page.evaluate(() => { window.viewIdentity = { swiper: document.querySelector("swiper-container"), client: document.querySelector("fz-client[data-fz-component]") }; });

  await mobileSwitches.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.waitForURL(url => url.searchParams.get("sidebarView") === "menu" && !url.searchParams.has("sidebarUtility"));
  await page.goBack();
  await page.getByRole("button", { name: "Log out", exact: true }).waitFor();
  await page.goBack();
  await page.getByLabel("Selected record JSON").waitFor({ state: "visible" });
  assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).title, "Mobile draft");
  assert.ok(await page.evaluate(() => window.viewIdentity.swiper === document.querySelector("swiper-container") && window.viewIdentity.client === document.querySelector("fz-client[data-fz-component]")));
  await page.reload({ waitUntil: "networkidle" });
  await page.getByLabel("Selected record JSON").waitFor({ state: "visible" });
  assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).title, "Mobile draft");
  await refresh();
  assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).title, "Mobile draft", "Restored unstaged text survives another server update");
  assert.ok(observed.some(entry => entry.path.includes("/projects/view-lab/proxy/") && entry.cookie.includes("view-session=owner")));
  const foreign = await context.request.get(route.replace("tenant-a", "foreign")); assert.ok((await foreign.text()).includes("Database request failed (403)"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Feature workspaces now use their original React route modules. Their real
  // actions, protected navigation and settings are qualified in test-route-parity.
  // Keep this fixture focused on native Fuzor grids, sidebar state and SDK grants.
  for (const [path, target] of [["/fixture/page", `${api}/plugins/fixture/ping`], ["/projects/view-lab/fixture/page", `${proxy}/plugins/fixture/ping`]]) {
    await page.goto(`${origin}/zelavis${path}`, { waitUntil: "networkidle" });
    const iframe = page.locator('iframe[title="Fixture page"]'); await iframe.waitFor();
    assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts allow-forms");
    const frame = await (await iframe.elementHandle()).contentFrame();
    assert.ok(await frame.evaluate(() => { try { void parent.document.body; return false; } catch { return true; } }), "Sandboxed page cannot read dashboard DOM");
    const response = await frame.evaluate(() => new Promise(resolve => { const receive = event => { if (event.data.zelavis === "service-page-response" && event.data.id === "ping") { removeEventListener("message", receive); resolve(event.data); } }; addEventListener("message", receive); parent.postMessage({ zelavis: "service-page-request", id: "ping", path: "/ping" }, "*"); }));
    assert.equal(response.body.target, target); assert.equal(response.status, 200);
    const forbidden = await frame.evaluate(() => new Promise(resolve => { const receive = event => { if (event.data.zelavis === "service-page-response" && event.data.id === "escape") { removeEventListener("message", receive); resolve(event.data); } }; addEventListener("message", receive); parent.postMessage({ zelavis: "service-page-request", id: "escape", path: "../runtime/access" }, "*"); }));
    assert.match(forbidden.error, /own API/);
    await page.reload({ waitUntil: "networkidle" }); await page.locator('iframe[title="Fixture page"]').waitFor();
  }
  await page.goto(route + "&databasePanel=schema", { waitUntil: "networkidle" });
  await page.getByLabel("Schema fields JSON").waitFor();
  const collectionAccess = page.getByRole("region", { name: "API & Access", exact: true });
  await collectionAccess.getByRole("heading", { name: "API & Access", exact: true }).waitFor();
  assert.equal(await collectionAccess.getByRole("button", { name: "Save API & Access" }).isDisabled(), true);
  await collectionAccess.getByRole("checkbox", { name: "MCP tools", exact: true }).uncheck();
  await collectionAccess.getByRole("button", { name: "Save API & Access" }).click();
  await page.getByText("Saved API & Access in schema v2.", { exact: true }).waitFor();
  assert.deepEqual(schemas.at(-1).fields, schemas[0].fields, "An API & Access save preserves the fields");
  assert.equal(schemas.at(-1).description, "Articles for editors.");
  assert.equal(schemas.at(-1).interfaces.lenses.mcp, false);
  assert.equal(schemas.at(-1).interfaces.lenses.custom, false);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await collectionAccess.getByRole("checkbox", { name: "MCP tools", exact: true }).isChecked(), false);
  const fieldName = page.getByLabel("Field name", { exact: true }); await fieldName.fill("published");
  await page.getByLabel("Field label", { exact: true }).fill("Published");
  await page.getByLabel("Field type", { exact: true }).click();
  await page.locator("zv-select-item", { hasText: "Boolean" }).click();
  await page.getByRole("button", { name: "Add field", exact: true }).click();
  await page.getByRole("button", { name: "Refresh records", exact: true }).click();
  await page.getByText("published · BooleanField", { exact: false }).waitFor();
  await page.reload({ waitUntil: "networkidle" }); await page.getByLabel("Schema fields JSON").waitFor();
  assert.equal(JSON.parse(await page.getByLabel("Schema fields JSON").inputValue()).at(-1).name, "published");
  await page.getByRole("button", { name: "Save and activate new schema version", exact: true }).click();
  await page.locator("zv-select-item", { hasText: "v3 · active" }).waitFor({ state: "attached" });
  assert.equal(schemas.at(-1).fields.at(-1).name, "published");
  assert.equal(schemas.at(-1).interfaces.lenses.mcp, false, "A field edit preserves the active access policy");
  await page.getByRole("button", { name: "Records", exact: true }).click();
  await page.getByLabel("Article title", { exact: true }).waitFor();
  await page.getByLabel("Article title", { exact: true }).fill("Typed draft");
  await page.getByLabel("Published", { exact: true }).check();
  assert.equal(JSON.parse(await page.getByLabel("Selected record JSON").inputValue()).published, true);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByLabel("Article title", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Article title", { exact: true }).inputValue(), "Typed draft");
  assert.equal(await page.getByLabel("Published", { exact: true }).isChecked(), true);
  await page.getByRole("button", { name: "Stage record JSON", exact: true }).click();
  await page.getByLabel("Article title", { exact: true }).fill("Later unstaged draft");
  const firstSave = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/documents/articles/row-a"));
  await page.getByRole("button", { name: "Save changes", exact: true }).click(); assert.equal((await firstSave).status(), 200);
  await page.getByText("1 record saved.", { exact: true }).waitFor();
  assert.equal(documents[0].data.title, "Typed draft");
  assert.equal(await page.getByLabel("Article title", { exact: true }).inputValue(), "Later unstaged draft");
  await page.getByRole("button", { name: "Stage record JSON", exact: true }).click();
  const secondSave = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/documents/articles/row-a"));
  await page.getByRole("button", { name: "Save changes", exact: true }).click(); assert.equal((await secondSave).status(), 200);
  assert.equal(documents[0].data.title, "Later unstaged draft");
  await page.getByText("1 record saved.", { exact: true }).waitFor();
  await page.getByLabel("Article title", { exact: true }).fill("Discard me");
  await page.getByRole("button", { name: "Discard changes", exact: true }).click();
  assert.equal(await page.getByLabel("Article title", { exact: true }).inputValue(), "Later unstaged draft");
  console.log("Sandboxed service pages and broker grants in both scopes, schema versions and typed draft reload recovery passed.");
  await page.getByRole("navigation", { name: "Sidebar view switches" }).getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await page.waitForURL(/\/zelavis\/login/);
  assert.ok(signedOut, "Account logout calls the existing session endpoint");
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("zelavis:new-ui:drafts:1:")).length), 0, "Logout clears tab draft journals");
  console.log("Sidebar utilities: five footer switches, destination search and scoped chat, Account/Settings/Language, desktop input identity, mobile reload/Back and logout passed.");
  assert.equal(errors.length, 0, errors.join("\n"));
  console.log("Generated SSR registry, project proxy authorization, and the Glide grid adapter passed against the isolated API fixture.");
} finally {
  await browser?.close(); if (app) await closeNodeServer(app);
  await new Promise(resolve => upstream.close(resolve));
  if (previous === undefined) delete process.env.ZELAVIS_DEV_SERVER; else process.env.ZELAVIS_DEV_SERVER = previous;
}
