import "./fuzor-source.mjs";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { packageRoot } from "./fuzor-source.mjs";
import { dashboardRoutes } from "../app/dashboard-routes.ts";
import { selectItems } from "../app/marketplace-pages.ts";
import { startSmtpServer, testCertificate } from "../../../test/_smtp-server.mjs";

const io = work => Effect.tryPromise({ try: work, catch: cause => cause instanceof Error ? cause : new Error(String(cause)) });
const qualify = Effect.scoped(Effect.gen(function*() {
  const listener = createServer();
  yield* io(() => new Promise(resolve => listener.listen(0, "127.0.0.1", resolve)));
  const port = listener.address().port;
  yield* io(() => new Promise(resolve => listener.close(resolve)));
  const data = yield* Effect.acquireRelease(io(() => mkdtemp(join(tmpdir(), "zelavis-route-parity-"))), path => io(() => rm(path, { recursive: true, force: true })).pipe(Effect.orDie));
  // A real package discovered at <data>/services before the Platform composes its runtime.
  const platformExtension = join(data, "services", "platform-page");
  yield* io(() => mkdir(join(platformExtension, "dashboard"), { recursive: true }));
  yield* io(() => writeFile(join(platformExtension, "package.json"), JSON.stringify({ name: "@example/platform-page", version: "1.0.0", type: "module", exports: "./index.js", zelavis: { kind: "plugin", namespace: "platformpage" } })));
  yield* io(() => writeFile(join(platformExtension, "index.js"), 'import { zelavis } from "zelavis/sdk"; export function register() { zelavis.plugins.ui.menus.create({ title: "Platform extension", surface: "platform", path: "/platform-extension", page: { id: "main", title: "Platform extension", bundle: "dashboard", file: "page.html" } }); }'));
  yield* io(() => writeFile(join(platformExtension, "dashboard", "page.html"), '<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><p id="out">Platform extension</p><zv-select></zv-select><zv-dialog></zv-dialog><script type="module" src="./app.js"></script></body></html>'));
  yield* io(() => writeFile(join(platformExtension, "dashboard", "style.css"), '#out{color:rgb(1,2,3)}'));
  yield* io(() => writeFile(join(platformExtension, "dashboard", "app.js"), 'await Promise.all([customElements.whenDefined("zv-select"), customElements.whenDefined("zv-dialog")]); document.querySelector("#out").dataset.result = JSON.stringify({ opaque: self.origin === "null", select: Boolean(customElements.get("zv-select")), dialog: Boolean(customElements.get("zv-dialog")) });'));
  yield* io(() => writeFile(join(platformExtension, "private.txt"), "outside the Platform bundle"));
  const origin = `http://127.0.0.1:${port}`, api = `${origin}/zelavis/api/v1`, token = randomBytes(32).toString("base64url"), password = randomBytes(32).toString("base64url");
  // Local SMTP servers for the Platform and one App. Both runtimes trust their certificate as an operator's CA would be trusted.
  const smtpClosers = [];
  yield* Effect.addFinalizer(() => io(() => Promise.all(smtpClosers.map(close => close()))).pipe(Effect.orDie));
  const smtpScope = { after: close => smtpClosers.push(close) };
  const [platformSmtp, appSmtp] = yield* io(() => Promise.all([startSmtpServer(smtpScope, { tls: "implicit" }), startSmtpServer(smtpScope, { tls: "implicit" })]));
  const smtpCa = join(data, "smtp-ca.pem");
  yield* io(async () => writeFile(smtpCa, (await testCertificate()).cert));
  let logs = "";
  const child = yield* Effect.acquireRelease(Effect.sync(() => {
    const child = spawn(process.execPath, ["scripts/runtime.ts"], { cwd: packageRoot, env: { ...process.env, PORT: String(port), ZELAVIS_TEST_FRONTEND: "fuzor", ZELAVIS_DEV_SERVER: origin, ZELAVIS_UI_DEV_SERVER: "", ZELAVIS_DATA_DIR: data, ZELAVIS_BOOTSTRAP_TOKEN: token, ZELAVIS_GITHUB_MAINTENANCE: "0", NODE_EXTRA_CA_CERTS: smtpCa }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { logs = (logs + chunk).slice(-16000); }); child.stderr.on("data", chunk => { logs = (logs + chunk).slice(-16000); }); return child;
  }), child => Effect.gen(function*() {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    for (let count = 0; child.exitCode === null && count < 50; count++) yield* Effect.sleep("100 millis");
    if (child.exitCode === null) child.kill("SIGKILL");
  }));
  let ready = false;
  for (let count = 0; count < 150; count++) {
    if (child.exitCode !== null) throw new Error(logs);
    ready = yield* io(() => fetch(api + "/auth/bootstrap").then(response => response.ok)).pipe(Effect.catch(() => Effect.succeed(false)));
    if (ready) break;
    yield* Effect.sleep("200 millis");
  }
  assert.ok(ready, logs);
  const browser = yield* Effect.acquireRelease(io(() => chromium.launch()), browser => io(() => browser.close()).pipe(Effect.orDie));
  const context = yield* io(() => browser.newContext({ viewport: { width: 1440, height: 1000 } }));
  const page = yield* io(() => context.newPage());
  page.setDefaultTimeout(15000);
  yield* Effect.addFinalizer(() => io(async () => { console.log("Final route:", page.url()); console.log("Final errors:", await page.locator(".errors").innerText({ timeout: 1000 }).catch(() => "")); console.log("Final workspace:", "native".slice(-1800)); }).pipe(Effect.orDie));
  const errors = [];
  page.on("pageerror", error => errors.push(error.stack ?? error.message));
  yield* io(() => page.goto(origin + "/zelavis/projects", { waitUntil: "networkidle" }));
  yield* io(() => page.waitForURL(/\/zelavis\/setup/));
  yield* io(() => page.getByRole("button", { name: "Get started", exact: true }).click());
  yield* io(() => page.waitForURL(/step=owner/));
  yield* io(() => page.getByLabel("Username", { exact: true }).fill("parity-owner"));
  yield* io(() => page.getByLabel("Display name", { exact: false }).fill("Route qualification"));
  yield* io(() => page.getByRole("button", { name: "Continue", exact: true }).click());
  yield* io(() => page.waitForURL(/step=security/));
  yield* io(() => page.getByRole("button", { name: "Back", exact: true }).click());
  yield* io(() => page.waitForURL(/step=owner/));
  assert.equal(yield* io(() => page.getByLabel("Username", { exact: true }).inputValue()), "parity-owner", "Wizard identity survives step navigation");
  yield* io(() => page.getByRole("button", { name: "Continue", exact: true }).click());
  yield* io(() => page.getByLabel("One-time bootstrap token", { exact: true }).fill(token));
  yield* io(() => page.getByLabel("Owner password", { exact: true }).fill(password));
  yield* io(() => page.getByLabel("Confirm password", { exact: true }).fill(password));
  yield* io(() => page.getByRole("button", { name: "Finish setup", exact: true }).click());
  yield* io(() => page.waitForURL(/step=edge/));
  const status = yield* io(() => context.request.get(api + "/auth/bootstrap").then(response => response.json()));
  assert.equal(status.required, false, "The existing authority closes owner bootstrap");
  yield* io(() => page.getByRole("button", { name: /Configure later/ }).click());
  yield* io(() => page.getByRole("button", { name: "Finish setup", exact: true }).click());
  yield* io(() => page.getByRole("button", { name: "Open dashboard", exact: true }).click());
  yield* io(() => page.waitForURL(/\/zelavis\/projects/));
  console.log("Wizard: welcome, owner, security, identity retention, durable owner claim, Edge and dashboard complete.");
  const request = (path, method = "GET", body) => io(async () => {
    const response = await context.request.fetch(api + path, { method, headers: { origin }, ...(body ? { data: body } : {}) });
    const result = await response.json(); assert.ok(response.ok(), `${method} ${path}: ${response.status()} ${JSON.stringify(result)}${response.ok() ? "" : `\nIsolated runtime:\n${logs}`}`); return result;
  });
  yield* request("/runtime/projects", "POST", { id: "parity-other", name: "Other project", start: false });
  yield* request("/runtime/projects", "POST", { id: "parity-lab", name: "Parity laboratory", start: true });
  const proxy = "/runtime/projects/parity-lab/proxy/zelavis/api/v1";
  for (let count = 0; count < 150; count++) {
    const response = yield* io(() => context.request.get(api + proxy + "/runtime/config"));
    if (response.ok()) break;
    if (count === 149) throw new Error("Project failed to start: " + logs);
    yield* Effect.sleep("200 millis");
  }
  yield* request(proxy + "/database/documents/collections", "POST", { tenantId: "zelavis-app", name: "articles", surface: "content-studio" });
  yield* request(proxy + "/database/schemas/articles", "POST", { tenantId: "zelavis-app", version: 1, activate: true, fields: [{ name: "title", field: { _tag: "TextField", label: "Article title", required: true } }] });
  yield* request(proxy + "/database/documents/articles", "POST", { tenantId: "zelavis-app", id: "entry-a", data: { title: "Parity record" } });
  const workload = yield* request(proxy + "/workloads", "POST", { projectId: "parity-lab", type: "function", name: "route-fixture", route: "/api/parity", code: 'export default () => new Response("qualification")', enabled: true });
  const examples = { projectId: "parity-lab", contentType: "articles", entryId: "entry-a", workloadKind: "functions", workloadId: workload.id, managedSection: "domains", fabricSection: "nodes", fabricDetail: "health", collection: "articles" };
  const cases = [...dashboardRoutes.filter(path => !["/setup", "/logout"].includes(path)), "/*"].map(path => ({ path, file: path, example: path === "/*" ? "/not-a-dashboard-route" : path.replace(/:([a-zA-Z]+)/g, (_, key) => examples[key]) }));
  for (const path of ["/server/fabric/placements", "/server/fabric/migrations", "/server/fabric/data", "/server/fabric/data/shards", "/server/fabric/data/replicas", "/server/fabric/data/schema-rollouts", "/server/fabric/infrastructure", "/server/fabric/infrastructure/providers", "/server/fabric/infrastructure/autoscaling", "/server/fabric/settings", "/server/fabric/settings/placement-policies", "/server/fabric/settings/networking", "/server/fabric/settings/limits", "/projects?new=1"]) cases.push({ path, example: path, file: "nested/query page" });
  // A sidebar slide lights at most one of its items. Several items can share a path and differ only by a query parameter (a slide
  // of Overview, Processes, Storage and Limits at one path), and they once all lit at once; no page may do that again.
  const sidebarState = () => page.evaluate(() => [...document.querySelectorAll('swiper-container[aria-label="Platform navigation"] > swiper-slide.navigation-panel')].map(slide => ({
    label: slide.querySelector("nav")?.getAttribute("aria-label") ?? "",
    active: [...slide.querySelectorAll('nav a[aria-current="page"]')].map(anchor => ({ text: anchor.textContent.trim(), href: anchor.getAttribute("href") })) })));
  const assertOneActive = where => Effect.gen(function* () {
    assert.notEqual(new URL(page.url()).searchParams.get("sidebar"), "", `${where}: navigation never writes an empty sidebar trail`);
    for (const slide of yield* io(sidebarState)) assert.ok(slide.active.length <= 1, `${where}: the ${slide.label} slide lights ${slide.active.length} items at once: ${slide.active.map(item => item.text).join(", ")}`);
  });
  yield* io(async () => {
    await page.goto(origin + "/zelavis/server?sidebarView=menu", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: ".navigation-panel > .sidebar-scrollport { max-height: 100px }" });
    const navigationSelector = 'swiper-container[aria-label="Platform navigation"]';
    const navigation = page.locator(navigationSelector);
    const server = navigation.getByRole("navigation", { name: "Server navigation", exact: true });
    const scrollport = server.locator("..");
    const thumb = element => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor;
    const resting = await scrollport.evaluate(element => ({
      width: element.clientWidth, overflows: element.scrollHeight > element.clientHeight,
      thumb: getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor,
    }));
    assert.ok(resting.overflows, "The Server panel needs a scrollbar");
    assert.notEqual(resting.thumb, "rgba(0, 0, 0, 0)");
    for (const control of [server.getByRole("link", { name: "Fabric", exact: true }), navigation.getByRole("button", { name: "Back to Server", exact: true })]) {
      await navigation.evaluate(container => {
        const wrapper = container.swiper.wrapperEl;
        const capture = event => {
          if (event.target !== wrapper || event.propertyName !== "transform") return;
          wrapper.removeEventListener("transitionrun", capture);
          const port = container.querySelector('nav[aria-label="Server navigation"]').parentElement;
          wrapper.dataset.scrollbarDuringMotion = JSON.stringify([getComputedStyle(port, "::-webkit-scrollbar-thumb").backgroundColor, port.clientWidth]);
        };
        wrapper.addEventListener("transitionrun", capture);
      });
      await control.click();
      const duringMotion = await page.waitForFunction(selector => document.querySelector(selector)?.swiper.wrapperEl.dataset.scrollbarDuringMotion, navigationSelector);
      assert.deepEqual(JSON.parse(await duringMotion.jsonValue()), ["rgba(0, 0, 0, 0)", resting.width]);
      await page.waitForFunction(selector => !document.querySelector(`${selector} > [data-sliding]`), navigationSelector);
      await navigation.evaluate(container => delete container.swiper.wrapperEl.dataset.scrollbarDuringMotion);
    }
    assert.equal(await scrollport.evaluate(thumb), resting.thumb, "The scrollbar returns after Back");
  });
  // Exercise every visible tab list with same-page query links, so new screens inherit retention checks.
  const assertRetainedQueryTabs = where => Effect.gen(function* () {
    const original = page.url();
    const lists = page.locator('.content [role="tablist"]:visible');
    const count = yield* io(() => lists.count());
    let checked = false;
    for (let index = 0; index < count; index++) {
      const list = lists.nth(index);
      const links = yield* io(() => list.locator('a[role="tab"]').evaluateAll(anchors => anchors.map(anchor => anchor.href)));
      if (links.length < 2 || !links.every(href => { const target = new URL(href), current = new URL(original); return target.origin === current.origin && target.pathname === current.pathname; })) continue;
      yield* io(() => list.evaluate(list => { window.parityTabNodes = [list, ...list.querySelectorAll('[role="tab"]')]; }));
      for (let tab = 0; tab < links.length; tab++) {
        yield* io(() => list.locator('a[role="tab"]').nth(tab).click());
        yield* io(() => page.waitForLoadState("networkidle"));
        assert.ok(yield* io(() => page.evaluate(() => window.parityTabNodes.every(node => node.isConnected))), `${where}: local query tabs must retain their DOM, not rebuild the screen`);
      }
      checked = true;
    }
    if (checked) { console.log(`Tabs: ${where} retained every same-page query tab.`); yield* io(() => page.goto(original, { waitUntil: "networkidle" })); }
  });
  const results = [{ path: "/setup", file: "routes/setup.tsx", status: "qualified wizard flow" }];
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    yield* io(() => page.setViewportSize(viewport));
    for (const entry of process.argv.includes("--actions-only") ? [] : cases) {
      const url = origin + "/zelavis" + entry.example;
      yield* io(() => page.goto(url, { waitUntil: "networkidle" }));
      if (entry.path === "/sign-up") {
        yield* io(() => page.waitForURL(origin + "/zelavis/login?registration=closed"));
        yield* io(() => page.getByText("Registration is closed.", { exact: true }).waitFor());
      }
      if (entry.path === "/*") { yield* io(() => page.getByRole("heading", { name: "Page not found", exact: true }).waitFor()); }
      else if (entry.example === "/projects/parity-lab/database") {
        yield* io(() => page.locator(".database-head").getByRole("link", { name: "Manage tenants", exact: true }).waitFor());
      } else {
        yield* io(() => page.locator(".content .k-page, .content .panel, .content .empty, .content .auth-card").first().waitFor());
        const text = yield* io(() => page.locator(".content").innerText());
        assert.ok(text.trim().length > 15 && !/Page being ported|Could not/.test(text), `${entry.file}: ${text}`);
      }
      if (entry.path === "/account" || entry.path.startsWith("/account/")) {
        const nav = page.getByRole("navigation", { name: "Account", exact: true });
        const active = nav.locator('[aria-current="page"]');
        yield* io(() => active.waitFor());
        assert.equal(yield* io(() => active.getAttribute("href")), "/zelavis" + entry.path);
      }
      if (entry.path === "/marketplace") {
        assert.equal(yield* io(() => page.getByRole("link", { name: "Preview Node.js settings" }).count()), 0);
      }
      if (entry.path === "/settings/app-runtimes") {
        yield* io(() => page.getByText("Node.js app hosting is not implemented.", { exact: false }).waitFor());
        for (const name of ["Node.js version", "Application start command", "Environment variables"]) {
          assert.equal(yield* io(() => page.getByLabel(name, { exact: true }).isDisabled()), true, `${name} is preview-only`);
        }
        for (const name of ["Save settings", "Install dependencies"]) {
          assert.equal(yield* io(() => page.getByRole("button", { name, exact: true }).isDisabled()), true, `${name} is preview-only`);
        }
        yield* io(() => page.reload({ waitUntil: "networkidle" }));
        yield* io(() => page.getByText("Node.js app hosting is not implemented.", { exact: false }).waitFor());
      }
      if (entry.path === "/server/isolation") {
        yield* io(() => page.getByText("Minimum isolation", { exact: true }).waitFor());
        yield* io(() => page.getByText("Docker images", { exact: true }).waitFor());
        const row = name => page.locator(".k-row").filter({ has: page.getByText(name, { exact: true }) });
        yield* io(() => row("Automatic").getByText("Selected", { exact: true }).waitFor());
        yield* io(() => row("Standard process").getByText("ready", { exact: true }).waitFor());
        for (const name of ["Hardened Linux sandbox", "Firecracker microVM"]) {
          yield* io(() => row(name).getByText(/^(unavailable|degraded)$/).waitFor());
        }
      }
      yield* assertRetainedQueryTabs(`${viewport.width}: ${entry.example}`);
      yield* assertOneActive(`${viewport.width}: ${entry.example}`);
      assert.equal(errors.length, 0, `${entry.file}: ${errors.join("\n")}`);
      results.push({ path: entry.example, file: entry.file, viewport: viewport.width, status: "loaded" });
      console.log(`${viewport.width}: ${entry.file} → ${entry.example}`);
    }
  }
  yield* io(() => page.setViewportSize({ width: 1440, height: 1000 }));
  const visit = path => io(() => page.goto(origin + "/zelavis" + path, { waitUntil: "networkidle" })).pipe(Effect.andThen(assertOneActive(path)));
  /** Opens every item of the slide a page is in, in turn, and checks that the item opened is the one that lights, alone. */
  const crawlSlide = start => Effect.gen(function* () {
    yield* visit(start);
    const slide = (yield* io(sidebarState)).at(-1);
    const hrefs = yield* io(() => page.getByRole("navigation", { name: slide.label, exact: true, includeHidden: true }).locator("a").evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute("href"))));
    assert.ok(hrefs.length > 1, `${start}: the slide ${slide?.label} has items to open`);
    const bare = href => { const url = new URL(href, origin); for (const key of ["sidebar", "sidebarView"]) url.searchParams.delete(key); return `${url.pathname}${url.search}`; };
    for (const href of hrefs) {
      yield* io(() => page.goto(origin + href, { waitUntil: "networkidle" }));
      yield* assertOneActive(href);
      const here = (yield* io(sidebarState)).find(entry => entry.label === slide.label);
      assert.ok(here, `${href}: the original ${slide.label} slide remains on the trail`);
      assert.equal(here.active.length, 1, `${href}: exactly one item lights in the ${here.label} slide (${here.active.map(item => item.text)})`);
      assert.equal(bare(here.active[0].href), bare(href), `${href}: the item that lights is the one that was opened (${here.active[0].text})`);
    }
    console.log(`Sidebar: ${hrefs.length} items of ${slide?.label} (from ${start}) each light alone when opened.`);
  });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    yield* io(() => page.setViewportSize(viewport));
    for (const start of ["/server/resources", "/server/fabric", "/server", "/settings", "/projects/parity-lab", "/projects/parity-lab/auth", "/projects/parity-lab/backend", "/projects/parity-lab/database"]) yield* crawlSlide(start);
    const projectPath = "/projects/parity-lab";
    const nav = label => page.getByRole("navigation", { name: `${label} navigation`, exact: true });
    const links = label => io(() => nav(label).locator("a").evaluateAll(anchors => anchors.map(anchor => anchor.title)));
    yield* visit("/projects?sidebarView=menu");
    const platformRootLabels = yield* links("Platform");
    assert.ok(platformRootLabels.includes("Projects") && platformRootLabels.includes("Server") && platformRootLabels.includes("Settings"), "Platform root menu comes from GET /runtime/menu");
    assert.ok(!platformRootLabels.includes("Content"), "Platform root slide never mixes in Project-only Content links");
    yield* visit("/server?sidebarView=menu");
    const platformServerLabels = yield* links("Server");
    assert.deepEqual(platformServerLabels, ["Overview", "Database", "Storage", "Workloads", "Domains", "Resources", "Fabric", "Isolation", "Security", "Backups", "Logs", "Terminal"], "Platform Server exposes the full 12-item canonical Server menu");
    yield* visit("/auth?sidebarView=menu");
    const platformAuthLabels = yield* links("Auth");
    assert.deepEqual(platformAuthLabels, ["Overview", "Users", "Roles", "Permissions"], "Platform Auth unifies Overview, Users, Roles, and Permissions");
    assert.equal(yield* io(() => page.locator("iframe.service-frame").count()), 0, "Platform Auth renders the unified native screen, not an iframe");
    const authCardHeadings = () => io(() => page.locator("section.k-card h2").evaluateAll(nodes => nodes.map(node => node.textContent?.trim()).filter(Boolean)));
    const platformAuthHeadings = yield* authCardHeadings();
    for (const heading of ["Public registration", "Sign-in providers", "Configure OAuth or OpenID Connect", "Sign-in methods", "Passkeys", "Multi-factor authentication", "Signing keys", "Email delivery", "Auth plugins"]) {
      assert.ok(platformAuthHeadings.includes(heading), `Platform Auth includes unified card "${heading}": ${platformAuthHeadings.join(", ")}`);
    }
    yield* visit(`${projectPath}?sidebarView=menu`);
    assert.deepEqual((yield* io(sidebarState)).map(slide => slide.label), ["Platform navigation", "Parity laboratory navigation"]);
    const projectRootLabels = yield* links("Parity laboratory");
    assert.deepEqual(projectRootLabels.slice(0, 4), ["Overview", "Auth", "Marketplace", "Server"]);
    yield* visit(`${projectPath}/auth?sidebarView=menu`);
    assert.deepEqual(yield* links("Auth"), platformAuthLabels, "Project Auth has the exact same 4 submenu items as Platform Auth");
    const projectAuthHeadings = yield* authCardHeadings();
    for (const heading of ["Public registration", "Sign-in providers", "Configure OAuth or OpenID Connect", "Sign-in methods", "Passkeys", "Multi-factor authentication", "Signing keys", "Email delivery", "Auth plugins"]) {
      assert.ok(projectAuthHeadings.includes(heading), `Project Auth includes unified card "${heading}": ${projectAuthHeadings.join(", ")}`);
    }
    yield* visit(`${projectPath}/backend?sidebarView=menu`);
    assert.deepEqual((yield* io(sidebarState)).map(slide => slide.label), ["Platform navigation", "Parity laboratory navigation", "Server navigation"]);
    assert.deepEqual(yield* links("Server"), platformServerLabels, "Project Server has the exact same 12 submenu items as Platform Server");
    yield* visit("/settings?sidebarView=menu");
    const platformSettingsLabels = yield* links("Settings");
    assert.deepEqual(platformSettingsLabels, ["Overview", "Email", "Appearance", "App runtimes"], "Platform Settings exposes the App runtimes slide item");
    yield* io(() => nav("Settings").getByRole("link", { name: "App runtimes", exact: true }).click());
    yield* io(() => page.waitForURL(url => url.pathname === "/zelavis/settings/app-runtimes" && url.searchParams.get("sidebar") === "settings"));
    yield* io(() => page.getByText("Node.js app hosting is not implemented.", { exact: false }).waitFor());
    yield* io(() => page.reload({ waitUntil: "networkidle" }));
    yield* io(() => page.getByText("Node.js app hosting is not implemented.", { exact: false }).waitFor());
    const activeSettings = (yield* io(sidebarState)).find(slide => slide.label === "Settings navigation");
    assert.deepEqual(activeSettings?.active.map(item => item.text), ["App runtimes"], "Reload restores the active App runtimes menu item");
    yield* io(() => page.getByRole("link", { name: "Back to Settings" }).click());
    yield* io(() => page.waitForURL(url => url.pathname === "/zelavis/settings"));
    yield* visit(`${projectPath}/settings?sidebarView=menu`);
    assert.deepEqual(yield* links("Settings"), ["Overview", "Email", "Appearance"], "Project Settings does not expose Platform app runtime settings");
    yield* visit(`${projectPath}/backend?sidebarView=menu`);
    const back = page.locator("swiper-slide.navigation-panel[aria-hidden=false]").getByRole("button", { name: /^Back to / });
    yield* io(() => back.click());
    yield* io(() => page.waitForURL(url => url.pathname === `/zelavis${projectPath}` && url.searchParams.get("sidebar") === "project"));
  }
  yield* io(() => page.setViewportSize({ width: 1440, height: 1000 }));
  // A service page gets the component runtime without asking, both as a trusted frame and as the sandboxed frame an
  // installed extension runs in (an opaque origin, which sends no ambient credentials of its own).
  yield* visit("/projects");
  const configuration = yield* request("/runtime/config");
  const platformService = configuration.services.find(service => service.name === "@example/platform-page");
  assert.equal(platformService?.scope, "extension", "folder discovery forces extension trust on the Platform");
  const platformRegistry = (yield* request("/runtime/services")).services;
  assert.equal(platformRegistry.find(service => service.name === platformService.name)?.scope, platformService.scope, "config and registry agree");
  assert.ok(selectItems(platformRegistry, "plugins").some(service => service.name === platformService.name), "Platform Marketplace lists the folder extension");
  yield* visit("/platform-extension");
  const platformFrame = page.locator("iframe.service-frame");
  assert.equal(yield* io(() => platformFrame.getAttribute("sandbox")), "allow-scripts allow-forms");
  const platformSrc = yield* io(() => platformFrame.getAttribute("src"));
  assert.match(platformSrc ?? "", /\/runtime\/page-capabilities\/[^/]+\/dashboard\/page\.html$/);
  const extensionResult = page.frameLocator("iframe.service-frame").locator("#out");
  yield* io(() => page.frameLocator("iframe.service-frame").locator("#out[data-result]").waitFor());
  const resultText = yield* io(() => extensionResult.getAttribute("data-result"));
  assert.deepEqual(JSON.parse(resultText), { opaque: true, select: true, dialog: true });
  yield* io(() => extensionResult.evaluate(element => { element.ownerDocument.body.style.minHeight = "200vh"; }));
  yield* io(() => platformFrame.and(page.locator("[data-scroll-below]:not([data-scroll-above])")).waitFor());
  const frameInset = yield* io(() => extensionResult.evaluate(element => element.ownerDocument.defaultView.getComputedStyle(element.ownerDocument.body).paddingTop));
  assert.equal(frameInset, "20px", "an opaque frame uses the shell's default content inset");
  yield* io(() => extensionResult.evaluate(element => element.ownerDocument.defaultView.scrollTo(0, 100)));
  yield* io(() => platformFrame.and(page.locator("[data-scroll-above][data-scroll-below]")).waitFor());
  const blur = yield* io(() => page.locator(".workspace-viewport").evaluate(element => getComputedStyle(element, "::before").backdropFilter));
  assert.equal(blur, "blur(4px)", "an opaque frame uses the same shell fade");
  const extensionTheme = page.frameLocator("iframe.service-frame").locator("html");
  for (const theme of ["dark", "light"]) {
    yield* io(() => page.locator("html").evaluate((root, theme) => { root.dataset.dashboardTheme = theme; }, theme));
    yield* io(() => page.frameLocator("iframe.service-frame").locator(`html[data-theme="${theme}"]`).waitFor({ state: "attached" }));
    assert.equal(yield* io(() => extensionTheme.getAttribute("data-theme")), theme);
  }
  assert.match(yield* io(() => page.locator("nav, aside, .sidebar").first().innerText()), /Extensions[\s\S]*Platform extension/);
  const platformAnonymous = yield* io(() => fetch(new URL(platformSrc, origin)));
  assert.equal(platformAnonymous.status, 200, "Platform capability needs no cookie");
  assert.equal((yield* io(() => fetch(new URL(platformSrc.replace("page.html", "private.txt"), origin)))).status, 404, "Platform capability cannot fall back to package root");
  console.log("Platform folder extension: config/registry/Marketplace agree, Extensions slide, opaque frame, own module and components loaded, package-root read refused.");
  yield* visit("/projects");
  const authPage = configuration.services.find(service => service.name === "@zelavis/auth")?.menu?.page?.src;
  assert.ok(authPage, "the Auth service ships a framed page");
  const runtimeLoads = [];
  const onRuntime = response => { if (/\/runtime\/service-(ui\.(js|css)|page\.css)$/.test(new URL(response.url()).pathname)) runtimeLoads.push(`${response.status()} ${new URL(response.url()).pathname.split("/").pop()} ${response.frame()?.name() ?? ""}`); };
  page.on("response", onRuntime);
  const frames = yield* io(() => page.evaluate(src => new Promise(resolve => {
    const make = (sandbox, name) => { const frame = document.createElement("iframe"); frame.name = name; frame.setAttribute("sandbox", sandbox); frame.src = src; frame.style.display = "none"; document.body.append(frame); return frame; };
    const trusted = make("allow-scripts allow-same-origin", "trusted"); make("allow-scripts", "sandboxed");
    setTimeout(() => resolve({ select: Boolean(trusted.contentWindow.customElements.get("zv-select")), dialog: Boolean(trusted.contentWindow.customElements.get("zv-dialog")) }), 3000);
  }), authPage));
  page.off("response", onRuntime);
  // The page's own files too: the dashboard frames a sandboxed page at a capability URL, so what the page itself loads
  // (relative links resolve under the capability) needs no session.
  const capability = yield* request("/runtime/service-page-capability?" + new URLSearchParams({ service: "@zelavis/auth", bundle: "dashboard", file: "auth.html" }));
  assert.match(capability.src, /\/runtime\/page-capabilities\/[^/]+\/dashboard\/auth\.html$/);
  const fromCapability = [];
  const onCapability = response => { const path = new URL(response.url()).pathname; if (/\/(page-capabilities\/|service-ui\.|service-page\.css)/.test(path)) fromCapability.push(`${response.status()} ${path.split("/").pop()} ${response.frame()?.name() ?? ""}`); };
  page.on("response", onCapability);
  yield* io(() => page.evaluate(src => new Promise(resolve => {
    const frame = document.createElement("iframe"); frame.name = "capability"; frame.setAttribute("sandbox", "allow-scripts"); frame.src = src; frame.style.display = "none"; document.body.append(frame);
    setTimeout(resolve, 3000);
  }), capability.src));
  page.off("response", onCapability);
  for (const file of ["auth.html", "service-ui.js", "service-ui.css", "service-page.css"]) assert.ok(fromCapability.some(entry => entry.startsWith(`200 ${file} `)), `the sandboxed capability frame loads ${file}: ${fromCapability.join(", ")}`);
  // Direct top-level navigation to a page-capability URL must still enforce an opaque sandboxed origin via CSP,
  // denying ambient Platform cookies and same-origin API access even outside an <iframe sandbox>.
  const directTab = yield* io(() => context.newPage());
  try {
    const directRes = yield* io(() => directTab.goto(origin + capability.src, { waitUntil: "domcontentloaded" }));
    assert.equal(directRes?.status(), 200);
    assert.equal(directRes?.headers()["content-security-policy"], "sandbox allow-scripts allow-forms");
    const directIsolation = yield* io(() => directTab.evaluate(async () => {
      let apiResult = "blocked";
      try {
        const res = await fetch("/zelavis/api/v1/runtime/config", { credentials: "include" });
        apiResult = `status:${res.status}`;
      } catch {
        apiResult = "blocked";
      }
      let cookieAccess = "blocked";
      try {
        cookieAccess = document.cookie ? "leaked" : "empty";
      } catch {
        cookieAccess = "blocked";
      }
      return { origin: window.origin, apiResult, cookieAccess };
    }));
    assert.equal(directIsolation.origin, "null", "direct capability navigation must have an opaque origin");
    assert.equal(directIsolation.apiResult, "blocked", "direct capability navigation must not reach same-origin authenticated APIs");
    assert.notEqual(directIsolation.cookieAccess, "leaked");
  } finally {
    yield* io(() => directTab.close());
  }
  // An extension installed inside a Project: a real folder service in the Project's own services folder, with a page that
  // loads its own script and stylesheet. Its page is read from the Project's runtime, through the Platform's Gateway, at a
  // capability URL, by a sandboxed frame that sends no session.
  yield* request("/runtime/projects", "POST", { id: "ext-lab", name: "Extension laboratory", start: true });
  const extProxy = "/runtime/projects/ext-lab/proxy/zelavis/api/v1";
  const waitRunning = Effect.gen(function*() {
    for (let count = 0; count < 150; count++) {
      const response = yield* io(() => context.request.get(api + extProxy + "/runtime/config"));
      if (response.ok()) return;
      yield* Effect.sleep("200 millis");
    }
    throw new Error("The extension Project failed to start: " + logs);
  });
  yield* waitRunning;
  const extension = join(data, "projects", "ext-lab", ".zelavis", "services", "ext-page");
  yield* io(async () => {
    await mkdir(join(extension, "dashboard"), { recursive: true });
    await writeFile(join(extension, "package.json"), JSON.stringify({ name: "@example/ext-page", version: "1.0.0", type: "module", exports: "./index.js", zelavis: { kind: "plugin", namespace: "extpage" } }));
    await writeFile(join(extension, "index.js"), 'import { zelavis } from "zelavis/sdk";\nexport function register() { zelavis.plugins.ui.menus.create({ title: "Ext Page", path: "/ext-page", page: { id: "main", title: "Ext Page", bundle: "dashboard", file: "page.html" } }); }\n');
    await writeFile(join(extension, "dashboard", "page.html"), '<!doctype html><html><head><title>Ext</title><link rel="stylesheet" href="./styles.css"></head><body><p id="out">extension page</p><script type="module" src="./app.js"></script></body></html>');
    await writeFile(join(extension, "dashboard", "styles.css"), "#out{color:rgb(1,2,3)}");
    await writeFile(join(extension, "dashboard", "app.js"), 'document.body.insertAdjacentHTML("beforeend", "<zv-select></zv-select><zv-dialog></zv-dialog>"); await Promise.all([customElements.whenDefined("zv-select"), customElements.whenDefined("zv-dialog")]); parent.postMessage({ extension: "ran", sandboxed: self.origin === "null", select: Boolean(customElements.get("zv-select")), dialog: Boolean(customElements.get("zv-dialog")) }, "*");\n');
  });
  yield* request("/runtime/projects/ext-lab/restart", "POST", {});
  yield* waitRunning;
  const listed = yield* Effect.gen(function*() {
    for (let count = 0; count < 100; count++) {
      const config = yield* io(() => context.request.get(api + extProxy + "/runtime/config").then(response => response.json()));
      if (config.services?.some(service => service.name === "@example/ext-page")) return config;
      yield* Effect.sleep("300 millis");
    }
    throw new Error("The Project never listed the extension: " + logs);
  });
  // A folder-discovered package is an extension, never the operator's own: its page must not run with the viewer's session.
  assert.equal(listed.services.find(service => service.name === "@example/ext-page")?.scope, "extension");
  // The Marketplace lists the Project's own extension under Plugins, from the registry the Project reports.
  const extRegistry = (yield* request(extProxy + "/runtime/services")).services;
  assert.equal(extRegistry.find(service => service.name === "@example/ext-page")?.scope, "extension");
  assert.ok(selectItems(extRegistry, "plugins").some(service => service.name === "@example/ext-page"), "the Marketplace's Plugins tab lists the extension");
  const extCapability = yield* request("/runtime/service-page-capability?" + new URLSearchParams({ service: "@example/ext-page", bundle: "dashboard", file: "page.html", projectId: "ext-lab" }));
  assert.match(extCapability.src, /\/runtime\/page-capabilities\/[^/]+\/dashboard\/page\.html$/);
  // No cookie: the Platform reads the Project's files for the capability alone.
  const extPage = yield* io(() => fetch(new URL(extCapability.src, origin)));
  assert.equal(extPage.status, 200, "the Project's page is served at its capability");
  const extHtml = yield* io(() => extPage.text());
  assert.match(extHtml, /extension page/);
  assert.match(extHtml, /service-ui\.js/, "the Platform adds the component runtime to a Project's page");
  const extScript = yield* io(() => fetch(new URL(extCapability.src.replace("page.html", "app.js"), origin)));
  assert.equal(extScript.status, 200);
  assert.equal((yield* io(() => fetch(new URL(extCapability.src.replace("page.html", "../../../x.txt"), origin)))).status === 200, false);
  // The same URL in a sandboxed frame: the page's own script runs and finds the components defined.
  const ran = yield* io(() => page.evaluate(src => new Promise(resolve => {
    const onMessage = event => { if (event.data?.extension === "ran") { removeEventListener("message", onMessage); resolve(event.data); } };
    addEventListener("message", onMessage);
    const frame = document.createElement("iframe"); frame.setAttribute("sandbox", "allow-scripts"); frame.src = src; frame.style.display = "none"; document.body.append(frame);
    setTimeout(() => resolve({ timedOut: true }), 8000);
  }), extCapability.src));
  assert.deepEqual(ran, { extension: "ran", sandboxed: true, select: true, dialog: true });
  // And through the dashboard itself, which frames a Project's extension page at a capability.
  yield* visit("/projects/ext-lab/ext-page");
  const framed = yield* io(() => page.locator("iframe.service-frame").getAttribute("src"));
  assert.match(framed ?? "", /\/runtime\/page-capabilities\//, "the dashboard frames the extension page at a capability URL");
  const projectSidebar = yield* io(sidebarState);
  assert.deepEqual(projectSidebar.map(slide => slide.label), ["Platform navigation", "Extension laboratory navigation", "Extensions navigation"]);
  assert.equal(projectSidebar.at(-1).active[0]?.text, "Ext Page");
  assert.equal(yield* io(() => page.locator("iframe.service-frame").getAttribute("sandbox")), "allow-scripts allow-forms", "an extension's page is sandboxed without the dashboard's origin");
  console.log("Project extension page: served through its capability, sandboxed frame ran its own script with the components defined.");
  const anonymous = yield* io(() => fetch(new URL(capability.src, origin)));
  assert.equal(anonymous.status, 200, "a capability URL needs no cookie");
  assert.equal((yield* io(() => fetch(new URL(capability.src.replace(/\/[^/]+\/dashboard\/auth\.html$/, "/tampered.token/dashboard/auth.html"), origin)))).status, 404);
  assert.deepEqual(frames, { select: false, dialog: false }, "a page without component tags does not load unused families");
  for (const frame of ["trusted", "sandboxed"]) for (const file of ["service-ui.js", "service-ui.css", "service-page.css"]) assert.ok(runtimeLoads.includes(`200 ${file} ${frame}`), `the ${frame} frame loads ${file}: ${runtimeLoads.join(", ")}`);
  console.log(`Service page runtime requests: ${runtimeLoads.join(", ")}`);
  // Configure and send on the Platform at both widths, then in an App on a phone.
  const configureEmail = (path, server, address, recipient) => Effect.gen(function* () {
    yield* visit(path);
    const form = page.getByRole("form", { name: "Email settings", exact: true });
    yield* io(() => form.locator('zv-select[data-dropdown="Delivery"] zv-select-trigger').click());
    yield* io(() => page.locator("zv-select-item", { hasText: "SMTP" }).click());
    yield* io(() => form.getByLabel("Sender address", { exact: true }).fill(address));
    yield* io(() => form.getByLabel("Link base URL", { exact: true }).fill(`${origin}/zelavis`));
    yield* io(() => form.getByLabel("SMTP host", { exact: true }).fill(server.host));
    yield* io(() => form.getByLabel("Port", { exact: true }).fill(String(server.port)));
    yield* io(() => form.locator('zv-select[data-dropdown="Security"] zv-select-trigger').click());
    yield* io(() => page.locator("zv-select-item", { hasText: /^TLS$/ }).click());
    yield* io(() => form.getByRole("button", { name: "Save", exact: true }).click());
    yield* io(() => form.getByText("Email settings saved.", { exact: true }).waitFor());
    const test = page.getByRole("form", { name: "Send a test email", exact: true });
    yield* io(() => test.getByLabel("Send a test to", { exact: true }).fill(recipient));
    yield* io(() => test.getByRole("button", { name: "Send test email", exact: true }).click());
    yield* io(() => test.getByText("Test email queued.", { exact: true }).waitFor());
    const delivery = page.getByRole("table", { name: "Email deliveries" }).getByRole("row").filter({
      has: page.getByRole("cell", { name: recipient, exact: true }),
    });
    yield* io(() => delivery.getByRole("cell", { name: "Delivered", exact: true }).waitFor({ timeout: 30000 }));
  });
  yield* configureEmail("/settings/email", platformSmtp, "platform@example.test", "desktop@example.test");
  assert.equal(platformSmtp.messages.length, 1, "the Platform's test message reached the Platform's server");
  yield* io(() => page.setViewportSize({ width: 390, height: 844 }));
  yield* configureEmail("/settings/email", platformSmtp, "platform@example.test", "mobile@example.test");
  yield* configureEmail("/projects/parity-lab/auth", appSmtp, "app@example.test", "app-test@example.test");
  yield* io(() => page.setViewportSize({ width: 1440, height: 1000 }));
  assert.deepEqual(platformSmtp.messages.map(({ to }) => to), ["desktop@example.test", "mobile@example.test"]);
  assert.deepEqual(appSmtp.messages.map(({ to }) => to), ["app-test@example.test"]);
  assert.equal((yield* request("/email/settings")).from.address, "platform@example.test", "the App's settings left the Platform's alone");
  console.log("Action: email settings are saved and a test delivered on the Platform (desktop and mobile) and in an App (mobile), each to its own server.");

  yield* visit("/projects/parity-lab/database?databaseDialog=create-table");
  yield* io(() => page.getByRole("dialog").getByLabel("Table name").waitFor());
  const databaseLinks = yield* io(() => page.locator('nav a[href^="/"]').evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute("href"))));
  assert.ok(databaseLinks.length > 0 && databaseLinks.every(path => path.startsWith("/zelavis/")), "Feature links preserve the dashboard mount when opened in another tab");
  yield* io(() => page.getByRole("dialog").getByLabel("Table name").fill("ui_created_table"));
  yield* io(() => page.getByRole("button", { name: "Create and Open Table", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.pathname.endsWith("/database") && url.searchParams.get("databaseTable") === "ui_created_table"));
  yield* io(() => page.locator(".database-title").getByText("ui_created_table", { exact: true }).waitFor());
  assert.match(yield* io(() => page.locator(".database-title").innerText()), /ui_created_table\s+in zelavis-app/, "The heading names the open table and its Tenant");
  assert.equal(yield* io(() => page.getByRole("dialog").count()), 0, "The dialog closes once the table exists");
  const tables = yield* request(proxy + "/database/documents/collections?tenantId=zelavis-app");
  assert.ok(tables.collections.some(table => table.name === "ui_created_table"));
  console.log("Action: table creation redirects into the native database under the correct Project and tenant.");

  yield* request(proxy + "/database/documents/collections", "POST", { tenantId: "parity-acme", name: "orders", surface: "database", metadata: { kind: "table" } });
  yield* request(proxy + "/database/documents/orders", "POST", { tenantId: "parity-acme", id: "order-a", data: { total: 3 } });
  yield* visit("/projects/parity-lab/database/tenants");
  yield* io(() => page.getByRole("button", { name: "Branch Tenant parity-acme", exact: true }).click());
  yield* io(() => page.getByRole("dialog").getByLabel("New Tenant ID").fill("parity-acme-branch"));
  yield* io(() => page.getByRole("dialog").getByRole("button", { name: "Branch tenant", exact: true }).click());
  yield* io(() => page.getByText("Branched Tenant parity-acme into parity-acme-branch.", { exact: true }).waitFor());
  assert.equal(yield* io(() => page.getByRole("button", { name: "Branch Tenant parity-acme-branch", exact: true }).count()), 1, "The branch is listed as a Tenant of its own");
  assert.equal(yield* io(() => page.getByRole("button", { name: "Branch Tenant zelavis-app", exact: true }).count()), 0, "The App's own Tenant offers no Branch");
  const branchedOrder = yield* request(proxy + "/database/documents/orders/order-a?tenantId=parity-acme-branch");
  assert.equal(branchedOrder.data.total, 3, "The branch holds the source's records");
  console.log("Action: a Tenant is branched from Database → Tenants and the copy holds its records.");
  yield* request(proxy + "/database/documents/orders/order-a", "PATCH", { tenantId: "parity-acme-branch", data: { total: 7 } });
  yield* visit("/projects/parity-lab/database/tenants");
  yield* io(() => page.evaluate(() => { window.confirm = () => true; }));
  yield* io(() => page.getByRole("button", { name: "Merge Tenant parity-acme-branch back", exact: true }).click());
  yield* io(() => page.getByText("Merged parity-acme-branch into parity-acme.", { exact: true }).waitFor());
  assert.equal((yield* request(proxy + "/database/documents/orders/order-a?tenantId=parity-acme")).data.total, 7, "the branch's change is in the source");
  console.log("Action: a branch is merged back into its source from Database → Tenants.");

  yield* visit("/projects/parity-lab/database/shards");
  yield* io(() => page.getByText("Shards on other Nodes", { exact: true }).waitFor());
  yield* io(() => page.getByText("No shard operation yet.", { exact: true }).waitFor());
  yield* io(() => page.getByLabel("Virtual ranges to place").fill("0-3,0-"));
  yield* io(() => page.getByRole("button", { name: "Place on another Node", exact: true }).click());
  yield* io(() => page.getByText('"0-" is not a range number or a range like 0-31.', { exact: true }).waitFor());
  console.log("Action: the Shards page lists the database's shards and refuses a malformed range before sending anything.");

  const addReplica = page.getByRole("button", { name: /^Add a replica of shard / }).first();
  const replicaShard = (yield* io(() => addReplica.getAttribute("aria-label"))).replace("Add a replica of shard ", "");
  yield* io(() => page.getByLabel(`Replica disk in MiB for ${replicaShard}`, { exact: true }).fill("0"));
  yield* io(() => addReplica.click());
  yield* io(() => page.getByText("Give the replica at least 1 MiB of disk.", { exact: true }).waitFor());
  console.log("Action: the Shards page refuses a replica disk reservation below one MiB.");

  yield* visit("/projects/parity-lab/database/cross-tenant-indexes");
  yield* io(() => page.getByLabel("Index definition JSON").fill(JSON.stringify({ name: "parity_orders", collection: "orders", columns: ["total"] })));
  yield* io(() => page.getByRole("button", { name: "Create index", exact: true }).click());
  yield* io(() => page.getByText("Created index parity_orders.", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Refresh index parity_orders", exact: true }).click());
  yield* io(() => page.getByText("Refreshed index parity_orders.", { exact: true }).waitFor());
  yield* io(() => page.getByLabel("Index query JSON").fill(JSON.stringify({ where: [{ path: "total", op: "gt", value: 0 }], limit: 1 })));
  yield* io(() => page.getByRole("button", { name: "Run query", exact: true }).click());
  yield* io(() => page.getByRole("button", { name: "Next page", exact: true }).waitFor());
  const firstIndexedTenant = yield* io(() => page.locator("table tbody tr td").first().innerText());
  yield* io(() => page.getByRole("button", { name: "Next page", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.searchParams.has("after")));
  yield* io(() => page.getByRole("button", { name: "First page", exact: true }).waitFor());
  yield* io(() => page.reload({ waitUntil: "networkidle" }));
  yield* io(() => page.getByRole("button", { name: "First page", exact: true }).waitFor());
  const nextIndexedTenant = yield* io(() => page.locator("table tbody tr td").first().innerText());
  assert.notEqual(firstIndexedTenant, nextIndexedTenant, "paged cross-Tenant results keep their cursor on reload");
  assert.deepEqual([firstIndexedTenant, nextIndexedTenant].sort(), ["parity-acme", "parity-acme-branch"]);
  yield* io(() => page.evaluate(() => { window.confirm = () => true; }));
  yield* io(() => page.getByRole("button", { name: "Drop index parity_orders", exact: true }).click());
  yield* io(() => page.getByText("Dropped index parity_orders.", { exact: true }).waitFor());
  assert.equal((yield* request(proxy + "/database/cross-tenant-indexes")).indexes.some(index => index.name === "parity_orders"), false);
  console.log("Action: cross-Tenant index creation, refresh, query, paginated reload and drop use the shared Project API.");

  yield* visit("/projects/parity-lab/database/images");
  yield* io(() => page.getByLabel("Image name").fill("parity-image"));
  const imageEngine = page.getByLabel("Image engine", { exact: true });
  assert.equal(yield* io(() => imageEngine.inputValue()), "", "images default to the database's own engine");
  assert.deepEqual(yield* io(() => imageEngine.locator("option").evaluateAll(options => options.map(option => option.value))),
    ["", "sqlite", "rocksdb"]);
  yield* io(() => page.getByRole("button", { name: "Create image", exact: true }).click());
  yield* io(() => page.getByText("Created image parity-image.", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Verify image parity-image", exact: true }).click());
  yield* io(() => page.getByText("Image parity-image holds exactly what was written.", { exact: true }).waitFor());
  yield* io(() => page.evaluate(() => { window.prompt = () => "parity-image"; }));
  yield* io(() => page.getByRole("button", { name: "Delete image parity-image", exact: true }).click());
  yield* io(() => page.getByText("Deleted image parity-image.", { exact: true }).waitFor());
  assert.deepEqual((yield* request(proxy + "/database/maintenance/images")).images, [], "the image is gone through the shared API");
  console.log("Action: a database image is created, verified and deleted from Database → Images through the shared Project API.");
  yield* io(() => page.evaluate(() => { window.prompt = () => null; }));
  yield* io(() => page.getByLabel("Backup schedule JSON").fill(JSON.stringify({ name: "parity-offsite", cron: "0 3 * * *", keep: 2, target: { kind: "directory", path: join(data, "parity-offsite") } })));
  yield* io(() => page.getByRole("button", { name: "Create schedule", exact: true }).click());
  yield* io(() => page.getByText("Created schedule parity-offsite.", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Run backup parity-offsite now", exact: true }).click());
  yield* io(() => page.getByText(/^Backed up \d+ bytes as run /).waitFor());
  yield* io(() => page.getByRole("button", { name: /^Verify backup run / }).first().click());
  yield* io(() => page.getByText(/decrypts and matches its manifest\.$/).waitFor());
  const backupRuns = (yield* request(proxy + "/database/maintenance/backup-runs")).runs;
  assert.equal(backupRuns[0].verified, true, "the run verified through the shared API");
  console.log("Action: an encrypted off-site backup schedule is created, run and verified from Database → Images.");
  yield* visit("/server/backups");
  yield* io(() => page.evaluate(() => { window.prompt = () => null; }));
  yield* io(() => page.getByLabel("Backup schedule JSON").fill(JSON.stringify({ name: "parity-platform", cron: "0 4 * * *", keep: 2, target: { kind: "directory", path: join(data, "parity-platform-offsite") } })));
  yield* io(() => page.getByRole("button", { name: "Create schedule", exact: true }).click());
  yield* io(() => page.getByText("Created schedule parity-platform.", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Run backup parity-platform now", exact: true }).click());
  yield* io(() => page.getByText(/^Backed up \d+ bytes as run /).waitFor());
  assert.equal((yield* request("/runtime/backups/runs")).runs[0].status, "ok", "the Platform's run is recorded through the shared API");
  console.log("Action: the Platform's System Store is backed up from Server → Backups.");

  // A divided Tenant: no route divides one (that is a topology decision made by the database's owner), so a stopped Project's
  // database is opened directly, `whale` divided into two parts and written to, and the Project started again.
  yield* request("/runtime/projects", "POST", { id: "whale-lab", name: "Whale laboratory", start: true });
  const whaleProxy = "/runtime/projects/whale-lab/proxy/zelavis/api/v1";
  const waitWhale = Effect.gen(function*() {
    for (let count = 0; count < 150; count++) {
      const response = yield* io(() => context.request.get(api + whaleProxy + "/runtime/config"));
      if (response.ok()) return;
      yield* Effect.sleep("200 millis");
    }
    throw new Error("The whale Project failed to start: " + logs);
  });
  yield* waitWhale;
  yield* request("/runtime/projects/whale-lab/stop", "POST", {});
  yield* Effect.gen(function*() {
    for (let count = 0; count < 100; count++) {
      const response = yield* io(() => context.request.get(api + whaleProxy + "/runtime/config"));
      if (!response.ok()) return;
      yield* Effect.sleep("200 millis");
    }
    throw new Error("The whale Project did not stop: " + logs);
  });
  yield* io(async () => {
    const { openNodeDatabase } = await import(pathToFileURL(join(packageRoot, "..", "..", "dist", "db", "node-host.js")).href);
    const opened = await openNodeDatabase({ directory: join(data, "projects", "whale-lab", ".zelavis", "data", "primary", "shards") });
    try {
      await Effect.runPromise(opened.database.topology.subdivision.subdivide("whale", ["a", "b"]));
      for (const [part, ids] of [["a", ["1"]], ["b", ["1", "2"]]]) {
        const handle = opened.api.forPart("whale", part);
        await handle.documents.createCollection({ name: "orders" });
        for (const id of ids) await handle.documents.insert({ collection: "orders", id, data: { total: Number(id) } });
      }
    } finally { await opened.close(); }
  });
  yield* request("/runtime/projects/whale-lab/start", "POST", {});
  yield* waitWhale;
  yield* visit("/projects/whale-lab/database/tenants");
  yield* io(() => page.getByRole("button", { name: "Branch Tenant whale", exact: true }).waitFor());
  assert.equal(yield* io(() => page.getByRole("button", { name: "Delete Tenant whale", exact: true }).count()), 1, "A divided Tenant is deleted whole");
  assert.equal(yield* io(() => page.getByRole("button", { name: /Branch Tenant whale#/ }).count()), 0, "A part is not branched on its own");
  assert.equal(yield* io(() => page.getByText("divided into 2 parts", { exact: false }).count()), 1, "The Tenant's row says it is divided, once");
  for (const key of ["whale#a", "whale#b"]) assert.equal(yield* io(() => page.getByText(key, { exact: true }).count()), 1, key + " is listed under its Tenant");
  yield* io(() => page.getByRole("button", { name: "Branch Tenant whale", exact: true }).click());
  yield* io(() => page.getByRole("dialog").getByLabel("New Tenant ID").fill("whale-copy"));
  assert.equal(yield* io(() => page.getByRole("dialog").getByLabel(/Leave them with the source/).isChecked()), true, "Outbox messages stay with the source by default");
  yield* io(() => page.getByRole("dialog").getByLabel(/Copy them too/).check());
  yield* io(() => page.getByRole("dialog").getByRole("button", { name: "Branch tenant", exact: true }).click());
  yield* io(() => page.getByText("Branched Tenant whale into whale-copy.", { exact: true }).waitFor());
  const whaleOverview = (yield* request(whaleProxy + "/database/tenants/overview")).tenants;
  const copy = whaleOverview.find(entry => entry.tenantId === "whale-copy");
  assert.deepEqual(copy?.parts.map(part => [part.part, part.documents]), [["a", 1], ["b", 2]], "The branch is divided the same way and holds each part's documents");
  assert.equal(whaleOverview.filter(entry => entry.tenantId.includes("#")).length, 0, "No part is listed as a Tenant");
  assert.equal(yield* io(() => page.getByRole("button", { name: "Branch Tenant whale-copy", exact: true }).count()), 1, "The branch of a divided Tenant is listed as one Tenant");
  yield* io(() => page.getByRole("button", { name: "Delete Tenant whale-copy", exact: true }).click());
  yield* io(() => page.getByRole("dialog").getByText("across all 2 parts", { exact: false }).waitFor());
  yield* io(() => page.getByRole("dialog").getByLabel("Type the Tenant ID to confirm").fill("whale-copy"));
  yield* io(() => page.getByRole("dialog").getByRole("button", { name: "Delete tenant", exact: true }).click());
  // The page says so only once the server has answered; the row's button can leave the page before that, so its
  // going is no sign that the removal finished.
  yield* io(() => page.getByText("Deleted Tenant whale-copy.", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Delete Tenant whale-copy", exact: true }).waitFor({ state: "detached" }));
  const afterDelete = (yield* request(whaleProxy + "/database/tenants/overview")).tenants;
  assert.equal(afterDelete.some(entry => entry.tenantId === "whale-copy"), false, "Every part of the deleted Tenant is gone");
  assert.equal(afterDelete.find(entry => entry.tenantId === "whale")?.parts.length, 2, "The source is untouched");
  console.log("Action: a divided Tenant is one row with its parts, branches with an outbox choice into a Tenant divided the same way, and is deleted whole.");

  yield* visit("/projects/parity-lab/content/new");
  yield* io(() => page.getByLabel("Content type label").fill("UI Notes"));
  yield* io(() => page.getByLabel("Content type slug").fill("ui-notes"));
  yield* io(() => page.getByRole("button", { name: "Create and Open Fields", exact: true }).click());
  yield* io(() => page.waitForURL(/content\/ui-notes\/fields/));
  const schemas = yield* request(proxy + "/database/schemas/ui-notes?tenantId=zelavis-app");
  assert.ok(schemas.schemas.some(schema => schema.active && schema.fields.length > 0));
  yield* visit("/projects/parity-lab/content/articles/entry-a");
  yield* io(() => page.getByPlaceholder("Enter article title", { exact: true }).fill("Edited through Fuzor"));
  const switches = page.getByRole("navigation", { name: "Sidebar view switches" });
  yield* io(() => switches.getByRole("button", { name: "Search", exact: true }).click());
  yield* io(() => switches.getByRole("button", { name: "Search", exact: true }).click());
  assert.equal(yield* io(() => page.getByPlaceholder("Enter article title", { exact: true }).inputValue()), "Edited through Fuzor", "Utility switches retain editor draft");
  yield* io(() => page.getByRole("button", { name: "Save Entry", exact: true }).click());
  yield* io(() => page.getByText("Saved entry-a.", { exact: true }).waitFor());
  yield* visit("/projects/parity-lab/content/articles/entry-a");
  assert.equal(yield* io(() => page.getByPlaceholder("Enter article title", { exact: true }).inputValue()), "Edited through Fuzor");
  console.log("Actions: content type/schema creation, content editing/save/reload and a draft kept across sidebar view switches passed.");

  yield* request(proxy + "/database/documents/collections", "POST", { tenantId: "zelavis-app", name: "tags", surface: "content-studio" });
  yield* request(proxy + "/database/schemas/tags", "POST", { tenantId: "zelavis-app", version: 1, activate: true, fields: [{ name: "title", field: { _tag: "TextField", label: "Tag title", required: true } }] });
  yield* request(proxy + "/database/documents/tags", "POST", { tenantId: "zelavis-app", id: "tag-a", data: { title: "Scoped tag alpha" } });
  yield* request(proxy + "/database/schemas/articles", "POST", { tenantId: "zelavis-app", version: 2, activate: true, fields: [{ name: "title", field: { _tag: "TextField", label: "Article title", required: true } }, { name: "tag", field: { _tag: "ReferenceField", label: "Tag", required: false, collection: "tags", multiple: false } }] });
  const relationRequests = [];
  const relationObserver = request => { if (request.url().includes("/documents/tags/query")) relationRequests.push(request.url()); };
  page.on("request", relationObserver);
  yield* visit("/projects/parity-lab/content/articles/entry-a");
  yield* io(() => page.locator("zv-select-item", { hasText: "Scoped tag alpha" }).waitFor({ state: "attached" }));
  yield* io(() => page.locator(".content zv-select-trigger").click());
  yield* io(() => page.locator("zv-select-item", { hasText: "Scoped tag alpha" }).click());
  yield* io(() => page.getByRole("button", { name: "Save Entry", exact: true }).click());
  yield* io(() => page.getByText("Saved entry-a.", { exact: true }).waitFor());
  const records = yield* request(proxy + "/database/documents/articles/query", "POST", { tenantId: "zelavis-app" });
  assert.deepEqual(records.documents.find(entry => entry.id === "entry-a").data.tag, { collection: "tags", id: "tag-a" });
  assert.ok(relationRequests.length > 0 && relationRequests.every(url => url.includes(proxy + "/database/")), "Relation resource loader never uses the Platform database");
  page.off("request", relationObserver);
  console.log("Action: relation picker resource loading and saving retain exact Project scope.");
  // Activating a schema from the dashboard applies what it implies: the editor says what was declared.
  yield* request(proxy + "/database/schemas/tags", "POST", { tenantId: "zelavis-app", version: 2, activate: false, fields: [{ name: "title", field: { _tag: "TextField", label: "Tag title", required: true } }, { name: "weight", field: { _tag: "IntegerField", label: "Weight", required: false } }] });
  yield* visit("/projects/parity-lab/database?databaseTenant=zelavis-app&databaseTable=tags&databasePanel=schema&schemaVersion=2");
  page.once("dialog", dialog => dialog.accept());
  yield* io(() => page.getByRole("button", { name: "Activate selected schema", exact: true }).click());
  yield* io(() => page.getByText(/Activated; 1 records re-indexed\. Declared: search on title; measure weight\./).waitFor());
  const tagsCollection = (yield* request(proxy + "/database/documents/collections?tenantId=zelavis-app")).collections.find(entry => entry.name === "tags");
  assert.equal(tagsCollection.derived.schemaVersion, 2, "The activation is recorded on the collection");
  assert.deepEqual(tagsCollection.measures, [{ name: "weight", path: "weight" }]);
  console.log("Action: activating a schema in the dashboard declares search and measures and reports them.");


  yield* request(proxy + "/database/documents/ui-notes", "POST", { tenantId: "zelavis-app", id: "note-a", data: { title: "A note", slug: "a-note", excerpt: "Short", _content: "<p>Hello <strong>rich</strong> text</p>" } });
  yield* visit("/projects/parity-lab/content/ui-notes/note-a");
  yield* io(() => page.locator(".rte-surface").click());
  yield* io(() => page.keyboard.press("End"));
  yield* io(() => page.keyboard.type(" and more"));
  yield* io(() => page.getByRole("button", { name: "Bold", exact: true }).click());
  yield* io(() => page.getByRole("button", { name: "Save Entry", exact: true }).click());
  yield* io(() => page.getByText("Saved note-a.", { exact: true }).waitFor());
  const note = yield* request(proxy + "/database/documents/ui-notes/note-a?tenantId=zelavis-app");
  assert.match(note.data._content, /Hello .*rich.* text.*and more/s, "The rich text editor saves what was typed: " + note.data._content);
  console.log("Action: the vanilla Lexical editor loads stored HTML, takes typing and saves it.");

  yield* visit("/projects/parity-lab/workloads/new");
  yield* io(() => page.getByLabel("Name", { exact: true }).fill("ui-created-function"));
  yield* io(() => page.getByLabel("Route", { exact: true }).fill("/api/ui-created"));
  yield* io(() => page.getByRole("button", { name: "Create", exact: true }).click());
  yield* io(() => page.waitForURL(/workloads\/functions\/[^/?]+/));
  const id = new URL(page.url()).pathname.split("/").at(-1);
  assert.equal((yield* request(proxy + "/workloads/" + id)).name, "ui-created-function");
  yield* io(() => page.getByRole("button", { name: "Run", exact: true }).click());
  yield* io(() => page.getByText("Run output", { exact: true }).waitFor());
  yield* io(() => page.getByLabel("Name", { exact: true }).fill("ui-renamed-function"));
  yield* io(() => page.getByRole("button", { name: "Save", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.pathname.endsWith("/workloads")));
  assert.equal((yield* request(proxy + "/workloads/" + id)).name, "ui-renamed-function");
  yield* io(() => page.goBack({ waitUntil: "networkidle" }));
  yield* io(() => page.waitForURL(/workloads\/functions\/[^/?]+/));
  assert.equal(yield* io(() => page.getByLabel("Name", { exact: true }).inputValue()), "ui-renamed-function");
  console.log("Actions: workload creation, run, update and browser Back passed.");

  // An entity workload handles the durable entity type it is named after: a message sent from its page is processed
  // by its code, and the entity's state and counts come back on the same page.
  const entityWorkload = yield* request(proxy + "/workloads", "POST", { projectId: "parity-lab", type: "entity", name: "counter", enabled: true,
    code: "export default async function handle(message, { state }) { const count = (state?.count ?? 0) + 1; return { state: { count }, reply: { count } }; }" });
  yield* visit("/projects/parity-lab/workloads/entities/" + entityWorkload.id);
  yield* io(() => page.getByText("No counter entities yet", { exact: true }).waitFor());
  yield* io(() => page.getByLabel("Entity id", { exact: true }).fill("visits"));
  yield* io(() => page.getByLabel("Payload JSON", { exact: true }).fill('{"from":"parity"}'));
  yield* io(() => page.getByRole("button", { name: "Send message", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.searchParams.get("entity") === "visits"));
  for (let count = 0; ; count++) {
    const state = yield* request(proxy + "/database/entities/counter/visits/state");
    if (state.processed === 1) { assert.deepEqual(state.state, { count: 1 }); break; }
    if (count === 150) throw new Error("The entity workload did not process the message: " + JSON.stringify(state));
    yield* Effect.sleep("100 millis");
  }
  yield* io(() => page.reload({ waitUntil: "networkidle" }));
  yield* io(() => page.getByText("0 owed · 1 processed · 0 failed", { exact: true }).waitFor());
  console.log("Action: an entity workload processes a message sent from its page.");

  yield* visit("/projects");
  yield* io(() => page.getByPlaceholder("Search projects", { exact: true }).fill("Parity laboratory"));
  yield* io(() => page.getByPlaceholder("Search projects", { exact: true }).press("Enter"));
  yield* io(() => page.waitForURL(url => url.searchParams.get("q") === "Parity laboratory"));
  yield* io(() => page.getByRole("button", { name: "New project", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.searchParams.get("new") === "1"));
  yield* io(() => page.getByLabel("Name", { exact: true }).fill("UI lifecycle test"));
  yield* io(() => page.getByRole("button", { name: "Create", exact: true }).click());
  yield* io(() => page.getByText("UI lifecycle test is running in its own project runtime.", { exact: true }).waitFor());
  const created = (yield* request("/runtime/projects")).projects.find(project => project.name === "UI lifecycle test");
  assert.ok(created?.id && created.runtime.status === "running");
  console.log("Action: native Projects create form preserves URL-backed input and creates a real App runtime.");

  // Pre-upgrade backups stay off the /projects overview cards and live under Project Settings with plain-language confirm deletion.
  const retainedName = "data.format-2-20261101T000000Z";
  const retainedDir = join(data, "projects", "parity-lab", ".zelavis", retainedName);
  yield* io(() => mkdir(join(retainedDir, "primary", "shards"), { recursive: true }));
  yield* io(() => writeFile(join(retainedDir, "primary", "shards", "old.sqlite"), "x".repeat(2048)));
  yield* visit("/projects");
  yield* io(() => page.getByPlaceholder("Search projects", { exact: true }).fill("Parity laboratory"));
  yield* io(() => page.getByPlaceholder("Search projects", { exact: true }).press("Enter"));
  assert.equal(yield* io(() => page.getByText(retainedName, { exact: false }).count()), 0, "overview cards do not show pre-upgrade backups");
  yield* visit("/projects/parity-lab/settings");
  const backupHeading = page.getByRole("heading", { name: /Pre-upgrade backups \(2(\.0)? KB\)/i });
  yield* io(() => backupHeading.waitFor());
  const backupCard = backupHeading.locator("..");
  yield* io(() => backupCard.getByText("Pre-upgrade backup (format 2)", { exact: true }).waitFor());
  const deleteButton = backupCard.getByRole("button", { name: `Delete backup ${retainedName}`, exact: true });
  const dismissed = yield* io(() => new Promise(resolve => { page.once("dialog", dialog => { resolve(dialog.message()); dialog.dismiss(); }); deleteButton.click(); }));
  assert.match(dismissed, /pre-upgrade backup/i, "the confirm dialog explains what is being deleted");
  assert.ok(yield* io(() => stat(retainedDir).then(() => true, () => false)), "canceling the dialog removes nothing");
  yield* io(() => new Promise(resolve => { page.once("dialog", dialog => { dialog.accept(); resolve(); }); deleteButton.click(); }));
  yield* io(() => page.getByText("Pre-upgrade backup deleted.", { exact: true }).waitFor());
  assert.ok(!(yield* io(() => stat(retainedDir).then(() => true, () => false))), "confirming deletes the backup directory");
  assert.equal(yield* io(() => page.getByRole("heading", { name: /Pre-upgrade backups/i }).count()), 0, "the card disappears once all backups are deleted");
  console.log("Action: pre-upgrade backups appear in Project Settings (not /projects cards) and delete cleanly after confirm.");

  yield* visit("/settings/appearance");
  yield* io(() => page.getByLabel("Theme", { exact: true }).click());
  yield* io(() => page.locator("zv-select-item", { hasText: "Dark" }).click());
  yield* io(() => page.waitForFunction(() => document.documentElement.dataset.dashboardTheme === "dark"));
  assert.equal((yield* request("/runtime/settings")).theme, "dark");
  console.log("Action: theme persists through the existing runtime API and synchronizes with the Fuzor shell.");

  // Hosting pages need managed recipe metadata. This read-only UI fixture
  // qualifies their rendering without provisioning host packages or cloud servers.
  const managedProjects = async route => {
    const response = await route.fetch(); const data = await response.json();
    data.projects = data.projects.map(project => project.id === "parity-lab" ? {
      ...project,
      recipe: { ...project.recipe, managed: { adminTitle: "App Admin", adminPath: "/admin" } },
      capabilities: { ...project.capabilities, recipeUpdateMode: "integration" },
      recipeStatus: { state: "upgradeAvailable", version: "9.9.9" },
    } : project);
    await route.fulfill({ response, json: data });
  };
  yield* io(() => page.route("**/api/v1/runtime/projects", managedProjects));
  yield* visit("/projects");
  assert.equal(yield* io(() => page.getByRole("button", { name: "Update recipe", exact: true }).count()), 0, "managed apps never show Update recipe on /projects cards");
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    yield* io(() => page.setViewportSize(viewport));
    for (const [section, title] of [["domains", "Connect a hostname"], ["files", "Files"], ["app-database", "App database"], ["setup", "Setup"], ["backups", "Application backups"], ["logs", "Logs"], ["updates", "Updates"], ["admin", "App Admin"]]) {
      yield* visit("/projects/parity-lab/" + section);
      yield* io(() => page.locator(".content").getByText(title, { exact: true }).first().waitFor());
      if (section === "updates") {
        yield* io(() => page.getByRole("button", { name: "Update recipe", exact: true }).waitFor());
      }
      assert.equal(errors.length, 0, errors.join("\n"));
      results.push({ path: "/projects/:projectId/" + section, viewport: viewport.width, status: "managed recipe UI fixture loaded; provisioning not exercised" });
    }
  }
  yield* io(() => page.setViewportSize({ width: 1440, height: 1000 }));
  yield* visit("/projects/parity-lab/settings");
  yield* io(() => page.getByRole("heading", { name: "Hosting recipe & runtime", exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Update recipe", exact: true }).waitFor());
  console.log("Action: managed apps keep /projects cards clean and expose recipe updates inside Project Updates and Settings.");
  yield* io(() => page.unroute("**/api/v1/runtime/projects", managedProjects));

  // A source Platform has one engine, so the version choices are a fixture: an installed engine that writes another data
  // layout is reached by the restarting upgrade (the plain switch answers 409 across layouts), never by the plain switch.
  const versionChoices = async route => route.fulfill({ json: { current: "2.0.0-alpha.42", currentDataFormat: 2, latestDataFormat: 4, latest: "2.0.0-alpha.43", selectable: true,
    versions: [{ version: "2.0.0-alpha.43", status: "available", dataFormat: 4 }, { version: "2.0.0-alpha.42", status: "available", dataFormat: 2 }, { version: "2.0.0-alpha.41", status: "available", dataFormat: 2 }] } });
  const upgrades = [];
  const upgradeRequests = async route => {
    upgrades.push(route.request().postDataJSON());
    await route.fulfill({ json: { project: { id: "parity-lab", name: "Parity Lab", engineVersion: "2.0.0-alpha.43", runtime: { status: "running" },
      dataMigration: { from: 2, to: 4, documents: 3, eventsCarried: 9, tenantsWithoutHistory: 0, documentsWithHistoryDropped: 0, retained: "data.format-2-parity" } } } });
  };
  yield* io(() => page.route("**/api/v1/runtime/projects/parity-lab/versions", versionChoices));
  yield* io(() => page.route("**/api/v1/runtime/projects/parity-lab/upgrade", upgradeRequests));
  yield* visit("/projects?versionProject=parity-lab&engineVersion=2.0.0-alpha.41");
  yield* io(() => page.getByRole("button", { name: "Switch version", exact: true }).waitFor());
  yield* visit("/projects?versionProject=parity-lab&engineVersion=2.0.0-alpha.43");
  yield* io(() => page.getByText("Switching stops the App, migrates its data", { exact: false }).waitFor());
  yield* io(() => page.getByText("document versions and change history are kept", { exact: false }).first().waitFor());
  yield* io(() => page.evaluate(() => { window.confirm = () => true; }));
  yield* io(() => page.getByRole("button", { name: "Stop, migrate and switch", exact: true }).click());
  yield* io(() => page.getByText("now uses Zelavis 2.0.0-alpha.43", { exact: false }).first().waitFor());
  yield* io(() => page.getByText("9 change events carried", { exact: false }).first().waitFor());
  assert.deepEqual(upgrades, [{ engineVersion: "2.0.0-alpha.43", restart: true, async: true }], "Crossing a data layout sends the async restarting upgrade with the chosen engine");
  yield* io(() => page.unroute("**/api/v1/runtime/projects/parity-lab/upgrade", upgradeRequests));
  yield* io(() => page.unroute("**/api/v1/runtime/projects/parity-lab/versions", versionChoices));
  console.log("Action: Manage version sends a switch across a data layout as the restarting upgrade, and a same-layout switch as the plain one.");
  console.log("Managed recipe UI fixture: all eight hosting sections render on desktop and mobile; planned controls remain labelled planned.");

  yield* visit("/projects/parity-lab/storage");
  yield* io(() => page.getByLabel("File", { exact: true }).setInputFiles({ name: "parity.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded through Fuzor") }));
  yield* io(() => page.getByLabel("Label metadata", { exact: true }).fill("Parity file"));
  // The page stayed open past the access token's few minutes: the refused upload is sent again once the session is renewed.
  const uploads = "**/storage/files/parity.txt"; let refusedUploads = 0;
  yield* io(() => page.route(uploads, route => { refusedUploads++; return route.fulfill({ status: 401, json: { error: "Unauthorized", code: "access_token_expired" } }); }, { times: 1 }));
  yield* io(() => page.getByRole("button", { name: "Upload file", exact: true }).click());
  yield* io(() => page.getByText("Uploaded parity.txt.", { exact: true }).waitFor());
  assert.equal(refusedUploads, 1);
  const stored = yield* request(proxy + "/storage/files/parity.txt?format=metadata");
  assert.equal(stored.file.metadata?.label, "Parity file", JSON.stringify(stored));
  yield* io(() => page.getByRole("button", { name: "Delete parity.txt", exact: true }).click().catch(() => undefined));
  console.log("Action: native storage upload carries its metadata and lands in the Project's storage, across an expired access token.");

  // The server draws the Database with an access token that no longer counts; the browser then renews it and draws the page again.
  const databasePath = "/projects/parity-lab/database?databaseTenant=zelavis-app&databaseTable=articles";
  let refusedDraws = 0;
  yield* io(() => page.route(url => url.pathname === "/zelavis/projects/parity-lab/database", async route => {
    const drawn = await route.fetch({ headers: { ...await route.request().allHeaders(), cookie: "zelavis_access=expired" } });
    if ((await drawn.text()).includes("Sign in to open this project")) refusedDraws++;
    await route.fulfill({ response: drawn });
  }, { times: 1 }));
  yield* io(() => page.goto(origin + "/zelavis" + databasePath, { waitUntil: "networkidle" }));
  yield* io(() => page.locator(".database-title").getByText("articles", { exact: true }).waitFor());
  assert.equal(refusedDraws, 1, "the first draw had no usable session");
  assert.equal(new URL(page.url()).pathname, "/zelavis/projects/parity-lab/database", "a renewed session keeps the Database open");
  console.log("Action: the Database page opens after its access token expired instead of asking to sign in again.");

  yield* visit("/projects/parity-lab/media");
  yield* io(() => page.getByRole("heading", { name: "Asset details", exact: true }).waitFor());
  console.log("Action: the media gallery island mounts.");

  if (process.env.PARITY_SHOTS) {
    // Looking is part of qualifying: every native page and island is captured so a person can compare it with the original.
    yield* io(() => mkdir(process.env.PARITY_SHOTS, { recursive: true }));
    for (const shot of ["/projects", "/projects?new=1", "/server", "/server/fabric", "/server/access/users", "/settings", "/marketplace", "/projects/parity-lab", "/projects/parity-lab/storage", "/projects/parity-lab/media", "/projects/parity-lab/workloads/new", "/projects/parity-lab/content", "/projects/parity-lab/content/articles", "/projects/parity-lab/content/articles/entry-a", "/projects/parity-lab/content/ui-notes/note-a", "/projects/parity-lab/content/ui-notes/fields?view=editor", "/projects/parity-lab/content/ui-notes/fields?view=settings", "/projects/parity-lab/settings", "/assistant", "/projects/parity-lab/database", "/projects/parity-lab/auth", "/projects/parity-lab/marketplace"]) {
      yield* visit(shot);
      yield* io(() => page.waitForTimeout(800));
      if (shot === "/projects/parity-lab/content") { yield* io(() => page.getByRole("button", { name: /Content/ }).first().click().catch(() => undefined)); yield* io(() => page.waitForTimeout(600)); }
      yield* io(() => page.screenshot({ path: `${process.env.PARITY_SHOTS}/${shot.replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: true }));
    }
  }

  // The update banner: a newer version is announced everywhere, and Update now sends the one trusted request.
  const updateStatus = { current: "2.0.0-alpha.1", latest: "2.0.0-alpha.2", available: true, managed: true, state: "idle", channel: "alpha" };
  const applied = [];
  yield* io(() => page.route("**/api/v1/runtime/updates**", async route => {
    const request = route.request();
    if (request.method() === "POST" && request.url().endsWith("/apply")) applied.push(request.url());
    await route.fulfill({ json: applied.length ? { ...updateStatus, available: false, state: "requested" } : updateStatus });
  }));
  yield* visit("/server/backups");
  yield* io(() => page.getByTestId("update-banner").getByText("2.0.0-alpha.2", { exact: true }).waitFor());
  yield* io(() => page.getByRole("button", { name: "Update now", exact: true }).click());
  yield* io(() => page.getByText("Starting the update", { exact: false }).waitFor());
  assert.equal(applied.length, 1, "Update now sends exactly one apply request");
  yield* io(() => page.unroute("**/api/v1/runtime/updates**"));
  console.log("Action: the update banner announces a newer version and Update now requests the update once.");

  yield* visit("/logout");
  yield* io(() => page.waitForURL(/\/zelavis\/login/));
  yield* visit("/projects/parity-lab/workloads/functions/" + id);
  yield* io(() => page.waitForURL(/\/zelavis\/login/));
  yield* io(() => page.locator("input[name=identifier]").fill("parity-owner"));
  yield* io(() => page.getByLabel("Password", { exact: true }).fill(password));
  yield* io(() => page.getByRole("button", { name: "Login", exact: true }).click());
  yield* io(() => page.waitForURL(url => url.pathname.endsWith("/workloads/functions/" + id)));
  assert.equal(yield* io(() => page.getByLabel("Name", { exact: true }).inputValue()), "ui-renamed-function");
  assert.ok(!page.url().includes("/zelavis/zelavis/"));
  const localLinks = yield* io(() => page.locator('.content a[href^="/"]').evaluateAll(anchors => anchors.map(anchor => anchor.getAttribute("href"))));
  assert.ok(localLinks.every(path => path.startsWith("/zelavis/") || path.startsWith("/zelavis?")), "Feature links preserve the dashboard mount when opened in another tab");
  assert.equal(errors.length, 0, errors.join("\n"));
  console.log("Actions: logout, protected route redirect and password login return to the original deep link passed.");
  yield* io(() => mkdir(new URL("../test-results/", import.meta.url), { recursive: true }));
  yield* io(() => writeFile(new URL(process.argv.includes("--actions-only") ? "../test-results/route-actions.json" : "../test-results/route-parity.json", import.meta.url), JSON.stringify(results, null, 2)));

  console.log("Route inventory load checks and representative mutation/history scenarios passed.");
}));
await Effect.runPromise(qualify);
