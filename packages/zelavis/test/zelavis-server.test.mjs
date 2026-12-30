import { createMemoryServiceRegistryStore } from "../dist/platform/settings.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { temporaryDatabaseDirectory } from "./_database.mjs";
import {
  createInMemoryBundleStore,
  Zelavis,
  zelavis,
} from "../dist/index.js";
import { loadExamplePlugin } from "./fixtures/example-plugin.mjs";
import { zelavisUiFrontend } from "@zelavis/ui/frontend";

const PLATFORM_OWNER_CONTEXT = {
  principal: { id: "test-owner", type: "user", roles: ["owner"], permissions: ["*"] },
};

function createStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path);
    const body =
      content instanceof Uint8Array ? content : encoder.encode(String(content));
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(body.byteLength, 18);
    local.writeUInt32LE(body.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    localParts.push(local, Buffer.from(name), Buffer.from(body));

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(body.byteLength, 20);
    central.writeUInt32LE(body.byteLength, 24);
    central.writeUInt16LE(name.byteLength, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, Buffer.from(name));

    offset += local.byteLength + name.byteLength + body.byteLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralDirectory.byteLength, 12);
  end.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localParts, centralDirectory, end]));
}

test("zelavis exposes fetch handlers without requiring a mount adapter", async (t) => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    subsystems: { database: { directory: temporaryDatabaseDirectory(t) } },
  });
  t.after(() => runtime.close());

  const response = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config"),
  );

  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.rootPath, "/zelavis");
  assert.equal(payload.api.basePath, "/zelavis/api/v1");
  // Only package-backed services are listed. The Platform's native subsystems
  // are advertised as capabilities instead.
  assert.deepEqual(
    payload.services.map((service) => service.name),
    ["@zelavis/ui"],
  );
  assert.equal(payload.capabilities.server.available, true);
  assert.equal(payload.capabilities.database.available, true);
  assert.equal(payload.capabilities.auth.available, true);
  assert.deepEqual(payload.serviceRegistry, []);
});

test("zelavis includes its native subsystems by default", async (t) => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    subsystems: { database: { directory: temporaryDatabaseDirectory(t) } },
  });
  t.after(() => runtime.close());
  const routes = runtime.routes;

  assert.equal(runtime.services["@zelavis/ui"].name, "@zelavis/ui");
  // Native subsystems mount as endpoint groups, never as services.
  for (const pseudoService of [
    "zelavis/platform",
    "zelavis/fabric",
    "zelavis/auth",
    "@zelavis/db",
    "@zelavis/frontend",
  ]) {
    assert.equal(runtime.services[pseudoService], undefined, pseudoService);
  }
  for (const group of ["platform.control-plane", "fabric", "auth", "database"]) {
    assert.ok(runtime.endpointGroups[group], `${group} endpoint group`);
  }
  assert.ok(routes.some((route) => route.fullPath === "/*path"));
  assert.ok(routes.some((route) => route.fullPath === "/zelavis"));
  // The dashboard's view+asset+fallback used to register one route per
  // asset and an explicit route per client-side path (e.g.
  // `/zelavis/catalog/items` from an installed plugin's menu); now
  // everything under the dashboard mount is handled by a single
  // catch-all that serves bundle bytes or falls back to the shell
  // renderer for SPA deep links.
  assert.ok(routes.some((route) => route.fullPath === "/zelavis/*path"));
  assert.ok(
    routes.some(
      (route) => route.fullPath === "/zelavis/api/v1/runtime/config",
    ),
  );
  assert.ok(
    routes.some((route) => route.fullPath === "/zelavis/api/v1/auth/methods"),
  );
  assert.ok(
    routes.some(
      (route) => route.fullPath === "/zelavis/api/v1/database/health",
    ),
  );
  assert.ok(routes.some((route) => route.route.id === "auth.methods.list"));
  assert.ok(routes.some((route) => route.route.id === "database.health"));
  assert.ok(
    routes.some((route) => route.route.id === "database.collections.list"),
  );

  // Dashboard root: served by the dashboard's shell renderer, which names its own mount and no placeholder.
  const dashboardResponse = await runtime.fetch(
    new Request("http://localhost/zelavis"),
  );
  assert.equal(dashboardResponse.status, 200);
  const dashboardBody = await dashboardResponse.text();
  assert.match(dashboardBody, /<title>Zelavis/);
  assert.match(dashboardBody, /\/zelavis\/assets\//);
  assert.doesNotMatch(dashboardBody, /\/\/zelavis\/assets\//);
  assert.doesNotMatch(dashboardBody, /__zelavis__|"\/assets\//);

  // SPA deep-link: an unmatched client route is caught by `/zelavis/*path`
  // and falls back through `shell.render` to the same shell.
  const settingsResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/projects/project-a/settings"),
  );
  assert.equal(settingsResponse.status, 200);
  assert.match(await settingsResponse.text(), /\/zelavis\/assets\//);

  // A bundle asset path is served by the catch-all reading from the
  // BundleStore, with the right content type and its mount applied.
  const scriptAssetPath = (() => {
    const match = dashboardBody.match(
      /\/zelavis\/assets\/[A-Za-z0-9._-]+\.js(\?[^"'`)\s]*)?/,
    );
    return match ? match[0].replace(/\?.*$/, "") : undefined;
  })();
  assert.ok(scriptAssetPath, "expected a prefixed script asset in the shell");
  const scriptAssetResponse = await runtime.fetch(
    new Request(`http://localhost${scriptAssetPath}`),
  );
  assert.equal(scriptAssetResponse.status, 200);
  assert.match(scriptAssetResponse.headers.get("content-type"), /javascript/);
  const scriptAssetBody = await scriptAssetResponse.text();
  assert.doesNotMatch(scriptAssetBody, /__zelavis__/);
  assert.doesNotMatch(scriptAssetBody, /\/\/zelavis\/assets\//);

  // Unknown deep paths still get the SPA shell so the client router can
  // own routing, but unknown api/* paths get a real 404 from the
  // dashboard's shell renderer.
  const deepLinkResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/unknown/deep/path"),
  );
  assert.equal(deepLinkResponse.status, 200);
  assert.match(await deepLinkResponse.text(), /<title>Zelavis/);

  const unknownApiResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/unknown"),
  );
  assert.equal(unknownApiResponse.status, 404);
  assert.deepEqual(await unknownApiResponse.json(), { error: "Not found" });

  const configRoute = routes.find(
    (route) => route.fullPath === "/zelavis/api/v1/runtime/config",
  );
  const configResponse = await configRoute.route.handler({
    service: configRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: undefined,
    headers: {},
    request: undefined,
  });

  assert.equal(configResponse.status, 200);
  assert.equal(configResponse.body.rootPath, "/zelavis");
  assert.equal(configResponse.body.api.basePath, "/zelavis/api/v1");
  assert.deepEqual(
    configResponse.body.services.map((service) => service.name),
    ["@zelavis/ui"],
  );
  assert.deepEqual(configResponse.body.serviceRegistry, []);
  assert.deepEqual(configResponse.body.runtime, {
    engine: "node",
    availableEngines: ["node", "bun", "deno"],
  });

  const pluginsRoute = routes.find(
    (route) =>
      route.fullPath === "/zelavis/api/v1/runtime/services" &&
      route.route.method === "GET",
  );
  const pluginsResponse = await pluginsRoute.route.handler({
    service: pluginsRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: undefined,
    headers: {},
    request: undefined,
  });

  assert.equal(pluginsResponse.status, 200);
  assert.deepEqual(pluginsResponse.body.services, []);

  const dashboardSettingsRoute = routes.find(
    (route) =>
      route.fullPath === "/zelavis/api/v1/runtime/settings" &&
      route.route.method === "GET",
  );
  const dashboardSettingsResponse = await dashboardSettingsRoute.route.handler({
    service: dashboardSettingsRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: undefined,
    headers: {},
    request: undefined,
  });

  assert.equal(dashboardSettingsResponse.status, 200);
  assert.equal(dashboardSettingsResponse.body.rootPath, "/zelavis");
  assert.equal(dashboardSettingsResponse.body.apiBasePath, "/zelavis/api/v1");
  assert.deepEqual(dashboardSettingsResponse.body.runtimeEngine, {
    current: "node",
    desired: "node",
    available: ["node", "bun", "deno"],
    restartRequired: false,
  });
  assert.equal(dashboardSettingsResponse.body.persistence, "runtime");
  assert.equal(dashboardSettingsResponse.body.restartRequired, false);
  assert.deepEqual(dashboardSettingsResponse.body.preferences, {});
  assert.deepEqual(dashboardSettingsResponse.body.editable, {
    rootPath: true,
    runtimeEngine: true,
    theme: true,
    pageBuilder: true,
  });

  const updateRoute = routes.find(
    (route) =>
      route.fullPath === "/zelavis/api/v1/runtime/settings" &&
      route.route.method === "PATCH",
  );
  const updateResponse = await updateRoute.route.handler({
    service: updateRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: {
      rootPath: "/admin",
      runtimeEngine: "bun",
      theme: "dark",
      preferences: {
        content: {
          pinnedTypes: ["articles"],
          labels: {
            articles: "Articles",
          },
        },
        media: {
          orderedPaths: ["media/hero.jpg"],
        },
      },
    },
    headers: {},
    request: undefined,
  });

  assert.equal(updateResponse.status, 200);
  assert.equal(updateResponse.body.rootPath, "/zelavis");
  assert.equal(updateResponse.body.pendingRootPath, "/admin");
  assert.deepEqual(updateResponse.body.runtimeEngine, {
    current: "node",
    desired: "bun",
    available: ["node", "bun", "deno"],
    restartRequired: true,
  });
  assert.equal(updateResponse.body.theme, "dark");
  assert.equal(updateResponse.body.restartRequired, true);
  assert.deepEqual(updateResponse.body.preferences, {
    content: {
      pinnedTypes: ["articles"],
      labels: {
        articles: "Articles",
      },
    },
    media: {
      orderedPaths: ["media/hero.jpg"],
    },
  });

  const invalidUpdateResponse = await updateRoute.route.handler({
    service: updateRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: {
      theme: "violet",
    },
    headers: {},
    request: undefined,
  });

  assert.equal(invalidUpdateResponse.status, 400);
  assert.match(invalidUpdateResponse.body.error, /Theme must be/);

  const invalidRuntimeEngineResponse = await updateRoute.route.handler({
    service: updateRoute.endpointGroup.context,
    params: {},
    query: new URLSearchParams(),
    body: {
      runtimeEngine: "workerd",
    },
    headers: {},
    request: undefined,
  });

  assert.equal(invalidRuntimeEngineResponse.status, 400);
  assert.match(invalidRuntimeEngineResponse.body.error, /Runtime engine must be/);
});

test("privileged project control routes declare explicit access requirements", async () => {
  const storage = {
    async list() { return []; },
    async get() { return undefined; },
    async put(input) {
      return { ...input, size: input.body.byteLength, updatedAt: new Date() };
    },
    async delete() { return true; },
  };
  const runtime = await zelavis({
    // `dashboard: false` alongside a factory used to mean "no frontend"; the
    // factory was supplied and then ignored. `frontend: false` says it once.
    subsystems: {
      auth: false,
      database: false,
      site: true,
      storage: { storage },
    },
  });
  const routes = new Map(runtime.routes.map((route) => [route.route.id, route.route]));
  const permissions = {
    "storage.files.list": "storage.read",
    "storage.files.write": "storage.write",
    "storage.files.delete": "storage.write",
    "workloads.menu": "workloads.view",
    "workloads.list": "workloads.view",
    "workloads.create": "workloads.manage",
    "workloads.read": "workloads.view",
    "workloads.update": "workloads.manage",
    "workloads.run": "workloads.manage",
    "workloads.logs": "workloads.logs.read",
  };

  for (const [id, permission] of Object.entries(permissions)) {
    assert.deepEqual(routes.get(id)?.access, { permissions: [permission] }, id);
  }
  assert.deepEqual(routes.get("runtime.service-page-asset.read")?.access, {
    authenticated: true,
  });
  assert.deepEqual(routes.get("runtime.isolation.list")?.access, {
    permissions: ["server.isolation.view"],
  });
  assert.deepEqual(routes.get("runtime.projects.update")?.access, {
    permissions: ["project.settings.manage"],
    scope: { type: "project", projectIdParam: "projectId" },
  });
  for (const id of [
    "runtime.agent.read",
    "runtime.agent.operations.list",
    "runtime.agent.operations.get",
  ]) {
    assert.deepEqual(routes.get(id)?.access, {
      permissions: ["server.agents.view"],
    });
  }
  for (const action of ["detect", "policy"]) {
    assert.deepEqual(routes.get(`runtime.isolation.${action}`)?.access, {
      permissions: ["server.isolation.manage"],
    });
  }
  assert.deepEqual(routes.get("runtime.edge.read")?.access, {
    permissions: ["server.edge.view"],
  });
  assert.deepEqual(routes.get("runtime.edge.routes.list")?.access, {
    permissions: ["server.edge.view"],
  });
  assert.deepEqual(routes.get("runtime.edge.onboard.preflight")?.access, {
    permissions: ["server.edge.view"],
  });
  assert.deepEqual(routes.get("runtime.edge.onboard")?.access, {
    permissions: ["server.edge.manage"],
  });
  assert.deepEqual(routes.get("runtime.edge.certificates.list")?.access, {
    permissions: ["server.edge.view"],
  });
  assert.deepEqual(routes.get("runtime.edge.certificates.renew")?.access, {
    permissions: ["server.edge.manage"],
  });
  for (const action of ["plan", "switch", "publish"]) {
    assert.deepEqual(routes.get(`runtime.edge.${action}`)?.access, {
      permissions: ["server.edge.manage"],
    });
  }
  for (const action of ["put", "delete"]) {
    assert.deepEqual(routes.get(`runtime.edge.routes.${action}`)?.access, {
      permissions: ["server.edge.manage"],
    });
  }
  // The Project's public front door stays an explicit public data-plane route.
  assert.equal(routes.get("project.frontend.placeholder")?.access, undefined);
  assert.equal(routes.get("storage.files.read")?.access, undefined);
  for (const method of ["get", "post", "put", "patch", "delete"]) {
    assert.equal(routes.get(`workloads.http.${method}`)?.access, undefined);
  }

  await runtime.close();
});

test("authenticator plugins resolve a bearer independently of interactive sign-in", async (t) => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    serviceRegistry: { catalog: [{
      service: {
        name: "@example/test-authenticator",
        kind: "plugin",
        capabilities: ["zelavis/auth:authenticator"],
        service: { name: "@example/test-authenticator" },
        authenticators: [{
          name: "test-bearer",
          authenticate: ({ request }) => request.headers.get("authorization") === "Bearer disposable-fixture"
            ? { id: "external-user", type: "user" } : undefined,
        }],
      },
      status: "installed",
    }] },
  });
  t.after(() => runtime.close());
  const access = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/access", {
    headers: { authorization: "Bearer disposable-fixture" },
  }));
  assert.equal(access.status, 200);
  assert.equal((await access.json()).principal.id, "external-user");
  const methods = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/auth/methods"));
  assert.ok((await methods.json()).methods.some(method => method.name === "usernamePassword"));
});

test("service registry install state controls service activation on boot", async () => {
  const storeState = [
    {
      name: "@example/catalog",
      status: "installed",
      order: 0,
    },
  ];
  const encoder = new TextEncoder();
  const bundleStore = createInMemoryBundleStore(
    new Map([
      [
        "system/@example/catalog/dashboard/dashboard.html",
        {
          body: encoder.encode("<!doctype html><title>Catalog</title><main>Catalog workspace</main>"),
          contentType: "text/html; charset=utf-8",
        },
      ],
      [
        "system/@example/catalog/dashboard/placeholder.css",
        {
          body: encoder.encode("main { display: grid; }"),
          contentType: "text/css; charset=utf-8",
        },
      ],
    ]),
  );
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    bundleStore,
    serviceRegistry: {
      catalog: [
        {
          service: await loadExamplePlugin(),
          status: "installed",
          source: "official",
          order: 0,
        },
      ],
      store: createMemoryServiceRegistryStore(storeState),
    },
  });

  assert.ok(
    runtime.routes.some(
      (route) => route.fullPath === "/zelavis/api/v1/catalog/health",
    ),
  );

  const configResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config"),
  );
  const config = await configResponse.json();

  assert.equal(config.serviceRegistry[0].status, "installed");
  // The plugin ships its pages in its tracked dashboard directory. The bundle
  // store above is still populated so this test proves the
  // registry state drives activation either way, but the page the menu offers
  // is the one the plugin carries.
  assert.equal(
    config.serviceRegistry[0].menu.page.src,
    "/zelavis/api/v1/runtime/service-page-assets/%40example%2Fcatalog/dashboard/catalog.html",
  );
  // One package, one identity: its endpoint group is not a second service.
  assert.ok(config.services.some((service) => service.name === "@example/catalog"));
  assert.ok(!config.services.some((service) => service.name === "catalog"));

  const servicePageResponse = await runtime.fetch(
    new Request(
      "http://localhost/zelavis/api/v1/runtime/service-page-assets/%40example%2Fcatalog/dashboard/catalog.html",
    ),
    PLATFORM_OWNER_CONTEXT,
  );
  const servicePage = await servicePageResponse.text();

  assert.equal(servicePageResponse.status, 200);
  assert.match(servicePageResponse.headers.get("content-type"), /text\/html/);
  assert.match(servicePage, /Catalog/);
});

test("dashboard service registry can register ESM service sources", async () => {
  const runtime = await zelavis({ frontend: zelavisUiFrontend });
  const specifier =
    "data:text/javascript," +
    encodeURIComponent(`
      export default {
        name: "@example/uploaded-service",
        version: "0.0.1",
        menu: {
          title: "Uploaded",
          path: "/uploaded"
        }
      };
    `);

  const createResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/services", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        specifier,
      }),
    }),
    PLATFORM_OWNER_CONTEXT,
  );
  const created = await createResponse.json();

  assert.equal(createResponse.status, 201);
  assert.ok(
    created.services.some(
      (service) =>
        service.name === "@example/uploaded-service" &&
        service.specifier === undefined &&
        service.status === "available",
    ),
  );

  const storeState = [
    {
      name: "@example/uploaded-service",
      specifier,
      status: "installed",
      source: "community",
    },
  ];
  const loadedRuntime = await zelavis({
    frontend: zelavisUiFrontend,
    serviceRegistry: {
      store: createMemoryServiceRegistryStore(storeState),
    },
  });
  const configResponse = await loadedRuntime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config"),
  );
  const config = await configResponse.json();
  const uploadedService = config.serviceRegistry.find(
    (service) => service.name === "@example/uploaded-service",
  );

  assert.equal(uploadedService.status, "installed");
  assert.equal(uploadedService.specifier, undefined);
  const sources = await loadedRuntime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/services/sources"), PLATFORM_OWNER_CONTEXT,
  );
  assert.equal((await sources.json()).sources.find((entry) => entry.name === uploadedService.name).specifier, specifier);
  assert.equal(uploadedService.menu.path, "/uploaded");
});

test("service dashboard pages can be static HTML files from service bundles", async () => {
  const encoder = new TextEncoder();
  const service = {
    name: "@example/static-pages",
    menu: {
      title: "Static Pages",
      path: "/static-pages",
      page: {
        id: "settings",
        title: "Settings",
        file: "settings.html",
      },
    },
  };
  const bundleStore = createInMemoryBundleStore(
    new Map([
      [
        "system/@example/static-pages/dist/settings.html",
        {
          body: encoder.encode(
            '<!doctype html><html><body><main>Static settings page</main><script type="module" src="./settings.js"></script></body></html>',
          ),
          contentType: "text/html; charset=utf-8",
        },
      ],
      [
        "system/@example/static-pages/dist/settings.js",
        {
          body: encoder.encode("export const ok = true;"),
          contentType: "text/javascript; charset=utf-8",
        },
      ],
    ]),
  );
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    bundleStore,
    serviceRegistry: {
      catalog: [
        {
          service,
          status: "installed",
        },
      ],
    },
  });

  const configResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config"),
  );
  const config = await configResponse.json();

  assert.equal(config.serviceRegistry[0].menu.page.file, "settings.html");
  assert.equal(
    config.serviceRegistry[0].menu.page.src,
    "/zelavis/api/v1/runtime/service-page-assets/%40example%2Fstatic-pages/dist/settings.html",
  );

  const response = await runtime.fetch(
    new Request(
      "http://localhost/zelavis/api/v1/runtime/service-page-assets/%40example%2Fstatic-pages/dist/settings.html",
    ),
    PLATFORM_OWNER_CONTEXT,
  );
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  assert.match(html, /Static settings page/);

  const scriptResponse = await runtime.fetch(
    new Request(
      "http://localhost/zelavis/api/v1/runtime/service-page-assets/%40example%2Fstatic-pages/dist/settings.js",
    ),
    PLATFORM_OWNER_CONTEXT,
  );
  const script = await scriptResponse.text();

  assert.equal(scriptResponse.status, 200);
  assert.match(scriptResponse.headers.get("content-type"), /javascript/);
  assert.match(script, /ok = true/);
});

test("dashboard service upload derives metadata from the selected module", async () => {
  const runtime = await zelavis({ frontend: zelavisUiFrontend });
  const form = new FormData();

  form.set(
    "file",
    new Blob(
      [
        `
          export default {
            name: "@example/picked-service",
            version: "0.0.2",
            menu: {
              title: "Picked",
              path: "/picked"
            }
          };
        `,
      ],
      { type: "text/javascript" },
    ),
    "picked-service.mjs",
  );

  const createResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/services", {
      method: "POST",
      body: form,
    }),
    PLATFORM_OWNER_CONTEXT,
  );
  const created = await createResponse.json();
  const service = created.services.find(
    (service) => service.name === "@example/picked-service",
  );

  assert.equal(createResponse.status, 201);
  assert.equal(service.version, "0.0.2");
  assert.equal(service.status, "available");
  assert.equal(service.specifier, undefined);
  const sources = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/services/sources"), PLATFORM_OWNER_CONTEXT,
  );
  assert.match((await sources.json()).sources.find((entry) => entry.name === service.name).specifier, /^data:text\/javascript;base64,/);
});

test("Zelavis instance recomposes runtime after service activation", async () => {
  const specifier =
    "data:text/javascript," +
    encodeURIComponent(`
      export default {
        name: "@example/runtime-uploaded-service",
        version: "0.0.1",
        menu: {
          title: "Runtime Uploaded",
          path: "/runtime-uploaded"
        },
        setup() {
          return {
            endpointGroups: [
              {
                id: "runtime-uploaded",
                basePath: "/runtime-uploaded",
                context: {},
                origin: { type: "service", serviceName: "@example/runtime-uploaded-service" },
                api: {
                  v1: [
                    {
                      id: "runtime-uploaded.health",
                      method: "GET",
                      path: "/health",
                      handler: () => ({
                        status: 200,
                        body: { ok: true }
                      })
                    }
                  ]
                }
              }
            ]
          };
        }
      };
    `);
  const app = new Zelavis();

  const createResponse = await app.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/services", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "@example/runtime-uploaded-service",
        specifier,
        status: "installed",
      }),
    }),
    PLATFORM_OWNER_CONTEXT,
  );
  const created = await createResponse.json();

  assert.equal(createResponse.status, 201);
  assert.equal(created.activation.status, "active");

  const configResponse = await app.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config"),
  );
  const config = await configResponse.json();

  assert.equal(configResponse.status, 200);
  assert.equal(config.serviceActivation.mode, "runtime");
  assert.equal(config.serviceActivation.capabilities.strategy, "runtime-graph");
  assert.equal(
    config.serviceActivation.capabilities.supportsRuntimeInstall,
    true,
  );
  assert.equal(
    config.serviceActivation.capabilities.supportsUploadedSpecifiers,
    true,
  );

  const healthResponse = await app.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime-uploaded/health"),
  );
  const health = await healthResponse.json();

  assert.equal(healthResponse.status, 200);
  assert.deepEqual(health, { ok: true });
});

test("node adapter resolves uploaded service paths through its service cache importer", async () => {
  const { nodeAdapter } = await import("../dist/adapters/node.js");
  const tempDirectory = await mkdtemp(join(tmpdir(), "zelavis-node-service-"));

  try {
    const servicePath = join(tempDirectory, "uploaded-service.mjs");
    await writeFile(
      servicePath,
      `
        export default {
          name: "@example/node-uploaded-service",
          version: "0.0.1",
          menu: {
            title: "Node Uploaded",
            path: "/node-uploaded",
            items: [
              {
                title: "Settings",
                path: "/node-uploaded/settings"
              }
            ]
          },
          setup() {
            return {
              endpointGroups: [
                {
                  id: "node-uploaded",
                  basePath: "/node-uploaded",
                  context: {},
                  origin: { type: "service", serviceName: "@example/node-uploaded-service" },
                  api: {
                    v1: [
                      {
                        id: "node-uploaded.health",
                        method: "GET",
                        path: "/health",
                        handler: () => ({
                          status: 200,
                          body: { ok: true, source: "node-service-cache" }
                        })
                      }
                    ]
                  }
                }
              ]
            };
          }
        };
      `,
    );

    const app = new Zelavis({
      // Registering a service by absolute path executes code from outside the
      // Platform's managed service directory, so the host must opt in.
      adapter: nodeAdapter({
        dataDirectory: tempDirectory,
        services: { sources: { filesystem: true } },
      }),
    });

    const createResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/services", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          specifier: servicePath,
          status: "installed",
        }),
      }),
      PLATFORM_OWNER_CONTEXT,
    );
    const created = await createResponse.json();

    assert.equal(createResponse.status, 201);
    assert.equal(created.activation.status, "active");

    const healthResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/node-uploaded/health"),
    );
    const health = await healthResponse.json();

    assert.equal(healthResponse.status, 200);
    assert.deepEqual(health, { ok: true, source: "node-service-cache" });

    const configResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/config"),
    );
    const config = await configResponse.json();
    const uploadedMenu = config.serviceRegistry.find(
      (entry) => entry.name === "@example/node-uploaded-service",
    )?.menu;

    assert.equal(uploadedMenu.path, "/node-uploaded");
    assert.equal(uploadedMenu.page, undefined);
    assert.equal(uploadedMenu.items[0].path, "/node-uploaded/settings");
    assert.equal(uploadedMenu.items[0].page, undefined);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("a service package without package.json is refused", async () => {
  const { nodeAdapter } = await import("../dist/adapters/node.js");
  const tempDirectory = await mkdtemp(join(tmpdir(), "zelavis-legacy-service-"));

  try {
    const app = new Zelavis({
      adapter: nodeAdapter({ dataDirectory: tempDirectory }),
    });
    // The retired sidecar must not be honoured: configuration lives in
    // package.json under the `zelavis` namespace.
    const packageBytes = createStoredZip({
      "zelavis.service.json": JSON.stringify({ entry: "./dist/index.mjs" }),
      "dist/index.mjs": "export default { name: \"@example/legacy\", api: {} };\n",
    });

    const response = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/services/packages", {
        method: "POST",
        headers: {
          "content-type": "application/zip",
          "x-zelavis-file-name": "legacy-service.zip",
        },
        body: packageBytes,
      }),
      PLATFORM_OWNER_CONTEXT,
    );

    assert.notEqual(
      response.status,
      201,
      "a package configured only by zelavis.service.json must not install",
    );
    await app.close();
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("node adapter installs uploaded ZIP service packages", async () => {
  const { nodeAdapter } = await import("../dist/adapters/node.js");
  const tempDirectory = await mkdtemp(join(tmpdir(), "zelavis-node-package-"));

  try {
    const app = new Zelavis({
      adapter: nodeAdapter({ dataDirectory: tempDirectory }),
    });
    const packageBytes = createStoredZip({
      // Service packages are configured through package.json, the same as any
      // other npm package; the retired zelavis.service.json is not read.
      "package.json": JSON.stringify({
        name: "@example/zip-uploaded-service",
        version: "0.0.3",
        type: "module",
        exports: "./dist/index.mjs",
        zelavis: { kind: "plugin", namespace: "example" },
      }),
      "dist/index.mjs": `
        import { zelavis } from ${JSON.stringify(new URL("../dist/sdk/fetch.js", import.meta.url).href)};
        export function register() {
          zelavis.createAPI({ health: { list() { return { ok: true, source: "zip-package" }; } } });
        }
      `,
    });
    const form = new FormData();
    form.set(
      "file",
      new Blob([packageBytes], { type: "application/zip" }),
      "zip-uploaded-service.zip",
    );
    form.set("status", "installed");

    const configResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/config"),
    );
    const config = await configResponse.json();

    assert.equal(
      config.serviceActivation.capabilities.supportsPackageUploads,
      true,
    );

    const createResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/services", {
        method: "POST",
        body: form,
      }),
      PLATFORM_OWNER_CONTEXT,
    );
    const created = await createResponse.json();
    assert.equal(createResponse.status, 201, JSON.stringify(created));
    const service = created.services.find(
      (service) => service.name === "@example/zip-uploaded-service",
    );

    assert.equal(createResponse.status, 201);
    assert.equal(created.activation.status, "active");
    assert.equal(service.version, "0.0.3");
    assert.equal(service.status, "installed");
    assert.equal(service.specifier, undefined);
    const sources = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/services/sources"), PLATFORM_OWNER_CONTEXT,
    );
    assert.match((await sources.json()).sources.find((entry) => entry.name === service.name).specifier,
      /services\/packages\/[a-f0-9]{64}\/dist\/index\.mjs$/);

    const healthResponse = await app.fetch(
      new Request("http://localhost/zelavis/api/v1/plugins/example/health"),
    );
    const health = await healthResponse.json();

    assert.equal(healthResponse.status, 200);
    assert.deepEqual(health, { ok: true, source: "zip-package" });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("zelavis can disable the database subsystem", async () => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    subsystems: {
      database: false,
    },
  });

  assert.ok(runtime.endpointGroups.auth);
  assert.equal(runtime.endpointGroups.database, undefined);
  assert.ok(
    runtime.routes.every((route) => !route.route.id.startsWith("database.")),
  );
});

test("zelavis can disable the auth subsystem", async (t) => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    subsystems: {
      auth: false,
      database: { directory: temporaryDatabaseDirectory(t) },
    },
  });
  t.after(() => runtime.close());

  assert.equal(runtime.endpointGroups.auth, undefined);
  assert.ok(runtime.endpointGroups.database);
  assert.ok(
    runtime.routes.every((route) => !route.route.id.startsWith("auth.")),
  );
});

test("the frontend cannot be switched off in code", async () => {
  // There is no `frontend: false`. Having no frontend is expressed by
  // installing none, and a second code-level switch meant the same thing twice
  // — a factory could be supplied and then silently ignored.
  const withFrontend = await zelavis({ frontend: zelavisUiFrontend });
  const withoutFrontend = await zelavis({});

  // Whichever it is, the root path answers and the API is identical.
  for (const runtime of [withFrontend, withoutFrontend]) {
    const root = await runtime.fetch(new Request("http://localhost/zelavis/"));
    assert.equal(root.status, 200);
    const config = await runtime.fetch(
      new Request("http://localhost/zelavis/api/v1/runtime/config"),
    );
    assert.equal(config.status, 200);
    assert.ok(runtime.endpointGroups.auth);
  }

  assert.match(await (await withFrontend.fetch(
    new Request("http://localhost/zelavis/"),
  )).text(), /<title>Zelavis/u);
  assert.match(await (await withoutFrontend.fetch(
    new Request("http://localhost/zelavis/"),
  )).text(), /No frontend installed/u);
});

test("zelavis uses a configurable root path for dashboard and APIs", async (t) => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    rootPath: "/admin",
    api: {
      version: "v2",
    },
    subsystems: { database: { directory: temporaryDatabaseDirectory(t) } },
  });
  t.after(() => runtime.close());
  const routes = runtime.routes;

  // Dashboard mounting points still appear in the route table — the
  // index + a catch-all that picks up all sub-paths (asset serving and
  // SPA-deep-link fallback) — and the API endpoints stay explicit.
  assert.ok(routes.some((route) => route.fullPath === "/admin"));
  assert.ok(routes.some((route) => route.fullPath === "/admin/*path"));
  assert.ok(
    routes.some((route) => route.fullPath === "/admin/api/v2/runtime/config"),
  );
  assert.ok(
    routes.some((route) => route.fullPath === "/admin/api/v2/auth/methods"),
  );
  assert.ok(
    routes.some((route) => route.fullPath === "/admin/api/v2/database/health"),
  );

  // Shell at the dashboard root, exercised end-to-end through the
  // dispatcher: every asset reference carries the configured root path.
  const dashboardResponse = await runtime.fetch(
    new Request("http://localhost/admin"),
  );
  assert.equal(dashboardResponse.status, 200);
  const dashboardBody = await dashboardResponse.text();
  assert.match(dashboardBody, /\/admin\/assets\//);
  assert.doesNotMatch(dashboardBody, /\/\/admin\/assets\//);
  assert.doesNotMatch(dashboardBody, /__zelavis__|"\/assets\//);

  // Pick any script asset out of the bundle and fetch it through the
  // catch-all. The bundle store applies the same root path to its contents.
  const manifestAssetPath = collectScriptAssetPath(dashboardBody);
  assert.ok(manifestAssetPath, "should reference at least one prefixed asset");
  const scriptAssetResponse = await runtime.fetch(
    new Request(`http://localhost${manifestAssetPath.replace(/\?.*$/, "")}`),
  );
  assert.equal(scriptAssetResponse.status, 200);
  const scriptAssetBody = await scriptAssetResponse.text();
  assert.doesNotMatch(scriptAssetBody, /__zelavis__/);
  assert.doesNotMatch(scriptAssetBody, /\/\/admin\/assets\//);
  assert.doesNotMatch(scriptAssetBody, /[`"']\/assets\//);
});

function collectScriptAssetPath(html) {
  const match = html.match(/\/admin\/assets\/[A-Za-z0-9._-]+\.js(\?[^"'`)\s]*)?/);
  return match ? match[0] : undefined;
}

test("zelavis supports mounting at the root path when explicitly configured", async () => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    rootPath: "/",
  });

  assert.ok(runtime.routes.some((route) => route.fullPath === "/"));
  assert.ok(
    runtime.routes.some(
      (route) => route.fullPath === "/api/v1/runtime/config",
    ),
  );

  const response = await runtime.fetch(
    new Request("http://localhost/api/v1/runtime/config"),
  );

  assert.equal(response.status, 200);

  const payload = await response.json();
  assert.equal(payload.rootPath, "/");
  assert.equal(payload.api.basePath, "/api/v1");
});

test("zelavis can redirect dashboard routes to a UI dev server", async () => {
  const runtime = await zelavis({
    frontend: {
      factory: zelavisUiFrontend,
      devServerUrl: "http://127.0.0.1:3001",
    },
  });

  const settingsResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/projects/project-a/settings?tab=auth", {
      redirect: "manual",
    }),
  );
  assert.equal(settingsResponse.status, 307);
  assert.equal(
    settingsResponse.headers.get("location"),
    "http://127.0.0.1:3001/projects/project-a/settings?tab=auth",
  );

  const nestedResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/nested/panel", {
      redirect: "manual",
    }),
  );
  assert.equal(nestedResponse.status, 307);
  assert.equal(
    nestedResponse.headers.get("location"),
    "http://127.0.0.1:3001/nested/panel",
  );

  const apiResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/config", {
      redirect: "manual",
    }),
  );
  assert.equal(apiResponse.status, 200);
  assert.equal(apiResponse.headers.get("location"), null);

  // No per-asset routes are registered when the dev server short-circuit
  // is active — the synthesized `/zelavis/*path` route handles everything.
  assert.ok(
    runtime.routes.every(
      (route) => !route.route.id.startsWith("dashboard.assets"),
    ),
  );
});

test("zelavis preserves a mounted dev-server dashboard base path", async () => {
  const runtime = await zelavis({
    frontend: {
      factory: zelavisUiFrontend,
      devServerUrl: "http://127.0.0.1:3001/zelavis",
    },
  });

  const rootResponse = await runtime.fetch(
    new Request("http://localhost/zelavis", { redirect: "manual" }),
  );
  assert.equal(rootResponse.status, 307);
  assert.equal(
    rootResponse.headers.get("location"),
    "http://127.0.0.1:3001/zelavis/",
  );

  const settingsResponse = await runtime.fetch(
    new Request("http://localhost/zelavis/projects/project-a/settings?tab=auth", {
      redirect: "manual",
    }),
  );
  assert.equal(settingsResponse.status, 307);
  assert.equal(
    settingsResponse.headers.get("location"),
    "http://127.0.0.1:3001/zelavis/projects/project-a/settings?tab=auth",
  );
});

test("zelavis keeps the Platform server control plane when optional mounted services are disabled", async () => {
  const runtime = await zelavis({
    subsystems: {
      auth: false,
      database: false,
      email: false,
      site: false,
      workloads: false,
    },
  });

  // The front-door page is always present: having no frontend is a state the
  // installation explains, not one it can be configured out of.
  assert.deepEqual(Object.keys(runtime.services), []);
  assert.ok(runtime.endpointGroups["platform.control-plane"]);
  assert.ok(runtime.endpointGroups["@zelavis/no-frontend"]);
  assert.ok(runtime.endpointGroups.fabric);
  assert.deepEqual(
    runtime.routes.map((route) => route.route.id).filter(
      (id) => id !== "platform.frontend.missing",
    ),
    [
      "runtime.config",
      "runtime.menu",
      "runtime.plugin-operations.list",
      "runtime.services.read",
      "runtime.services.sources",
      "runtime.marketplace.allowlist.read",
      "runtime.marketplace.allowlist.refresh",
      "runtime.terminal.status",
      "runtime.terminal.open",
      "runtime.terminal.input",
      "runtime.terminal.output",
      "runtime.terminal.resize",
      "runtime.terminal.close",
      "runtime.backups.schedules.list",
      "runtime.backups.schedules.create",
      "runtime.backups.schedules.delete",
      "runtime.backups.schedules.run",
      "runtime.backups.runs.list",
      "runtime.backups.runs.verify",
      "runtime.backups.drill",
      "runtime.backups.drills.foreign",
      "runtime.backups.runs.restore",
      "runtime.debug.processes",
      "runtime.debug.project",
      "runtime.debug.updates",
      "runtime.metrics.host",
      "runtime.metrics.project",
      "runtime.logs.read",
      "runtime.updates.read",
      "runtime.updates.check",
      "runtime.updates.apply",
      "runtime.extensions.read",
      "runtime.services.create",
      "runtime.services.updateToListed",
      "runtime.service-page-styles.read",
      "runtime.service-elements.read",
      "runtime.service-ui-js.read",
      "runtime.service-ui-css.read",
      "runtime.service-ui-module.read",
      "runtime.service-page-capability.read",
      "runtime.page-capability.read",
      "runtime.service-page-asset.read",
      "runtime.services.update",
      "runtime.settings.read",
      "runtime.settings.update",
      "runtime.openapi.bare",
      "runtime.openapi",
      "runtime.mcp.post",
      "runtime.mcp.get",
      "runtime.mcp.delete",
      "runtime.system-store.namespaces",
      "runtime.system-store.records",
      "runtime.nodes.list",
      "runtime.nodes.platform",
      "runtime.nodes.enrollments.create",
      "runtime.nodes.enroll",
      "runtime.nodes.trust",
      "runtime.nodes.audit",
      "runtime.nodes.update-policy.get",
      "runtime.nodes.update-policy.set",
      "runtime.nodes.remove",
      "runtime.usage.records.create",
      "runtime.usage.projects.summary",
      "runtime.usage.projects.quota.set",
      "runtime.usage.dr-drills.list",
      "runtime.usage.dr-drills.record",
      "runtime.debug.bundle",
      "runtime.planning.issues.list",
      "runtime.planning.issues.create",
      "runtime.planning.issues.update",
      "runtime.planning.issues.delete",
      "runtime.planning.cycles.list",
      "runtime.planning.cycles.create",
      "runtime.planning.roadmap.list",
      "runtime.planning.roadmap.create",
      "runtime.collaboration.presence.heartbeat",
      "runtime.collaboration.presence.list",
      "runtime.collaboration.document.get",
      "runtime.collaboration.document.update",
      "runtime.collaboration.comments.list",
      "runtime.collaboration.comments.create",
      "runtime.collaboration.comments.update",
      "runtime.collaboration.comments.delete",
      "runtime.collaboration.stream",
      "runtime.shardPlacement.get",
      "runtime.shardPlacement.setAllocation",
      "runtime.projectShards.list",
      "runtime.projectShards.request",
      "runtime.projectShards.activate",
      "runtime.projectShards.access",
      "runtime.projectShards.release",
      "runtime.writerLeases.read",
      "runtime.writerLeases.write",
      "runtime.writerLeases.audit",
      "runtime.projectLeases.read",
      "runtime.projectLeases.write",
      "runtime.cloud.read",
      "runtime.cloud.connect",
      "runtime.cloud.disconnect",
      "runtime.cloud.policy.read",
      "runtime.cloud.policy.set",
    "runtime.cloud.scaling.read",
    "runtime.cloud.scaling.set",
      "runtime.cloud.nodes.list",
      "runtime.cloud.nodes.request",
      "runtime.cloud.nodes.release",
      "runtime.agent.read",
      "runtime.agent.operations.list",
      "runtime.agent.operations.get",
      "runtime.terminal.install",
      "runtime.host-operations.catalog",
      "runtime.host-operations.submit",
      "runtime.host-operations.audit",
      "runtime.host-operations.get",
      "runtime.environment.identity",
      "runtime.environment.health",
      "runtime.environment.sessions.create",
      "runtime.environment.sessions.update",
      "runtime.environment.sessions.get",
      "runtime.environment.sessions.usage.record",
      "runtime.environment.sessions.close",
      "runtime.environment.sessions.events",
      "runtime.environment.processes.start",
      "runtime.environment.processes.get",
      "runtime.environment.processes.operate",
      "runtime.edge.read",
      "runtime.edge.plan",
      "runtime.edge.switch",
      "runtime.edge.routes.list",
      "runtime.edge.routes.put",
      "runtime.edge.routes.delete",
      "runtime.edge.publish",
      "runtime.edge.onboard.preflight",
      "runtime.edge.onboard",
      "runtime.edge.certificates.list",
      "runtime.edge.certificates.renew",
      "runtime.isolation.list",
      "runtime.isolation.detect",
      "runtime.isolation.storage",
      "runtime.isolation.policy",
      "runtime.access",
      "runtime.project-recipes.list",
      "runtime.assistant.audit.list",
      "runtime.assistant.limits.get",
      "runtime.assistant.limits.set",
      "runtime.assistant.owners.cleanup",
      "runtime.assistant.provider.get",
      "runtime.assistant.provider.set",
      "runtime.assistant.provider.clear",
      "runtime.assistant.project-provider.get",
      "runtime.assistant.project-provider.set",
      "runtime.assistant.project-provider.clear",
      "runtime.assistant.threads.list",
      "runtime.assistant.threads.create",
      "runtime.assistant.threads.get",
      "runtime.assistant.messages.create",
      "runtime.assistant.threads.delete",
      "runtime.assistant.approvals.decide",
      "runtime.assistant.messages.stream",
      "runtime.registrar.providers",
      "runtime.registrar.connection",
      "runtime.registrar.connect",
      "runtime.registrar.disconnect",
      "runtime.registrar.contact",
      "runtime.registrar.set-contact",
      "runtime.registrar.availability",
      "runtime.registrar.quote",
      "runtime.registrar.order",
      "runtime.registrar.orders",
      "runtime.registrar.order-status",
      "runtime.registrar.domains",
      "runtime.registrar.nameservers",
      "runtime.edge.dns.providers",
      "runtime.edge.dns.connect",
      "runtime.edge.dns.disconnect",
      "runtime.edge.dns.provider-zones",
      "runtime.edge.dns.zones",
      "runtime.edge.dns.adopt-zone",
      "runtime.edge.dns.release-zone",
      "runtime.edge.dns.wildcard",
      "runtime.edge.dns.zone-records.list",
      "runtime.edge.dns.zone-records.create",
      "runtime.edge.dns.zone-records.update",
      "runtime.edge.dns.zone-records.delete",
      "runtime.edge.dns.policy.get",
      "runtime.edge.dns.policy.set",
      "runtime.projects.list",
      "runtime.projects.versions.catalog",
      "runtime.projects.versions.list",
    "runtime.projects.setup.list",
    "runtime.projects.setup.reveal",
    "runtime.projects.setup.audit",
      "runtime.projects.versions.select",
      "runtime.projects.retainedData.list",
      "runtime.projects.retainedData.remove",
      "runtime.projects.create",
      "runtime.projects.get",
      "runtime.projects.update",
      "runtime.projects.start",
      "runtime.projects.stop",
      "runtime.projects.restart",
      "runtime.projects.upgrade",
      "runtime.projects.updatePolicy.read",
      "runtime.projects.updatePolicy.set",
      "runtime.projects.firecrackerMigration.get",
      "runtime.projects.firecrackerMigration.set",
      "runtime.projects.logs",
      "runtime.projects.auth.registration.settings.get",
      "runtime.projects.auth.registration.settings.set",
      "runtime.projects.auth.methods.settings.get",
      "runtime.projects.auth.methods.settings.set",
      "runtime.projects.auth.passkeys.settings.get",
      "runtime.projects.auth.passkeys.settings.set",
      "runtime.projects.auth.oauth.connections.list",
      "runtime.projects.auth.oauth.connections.configure",
      "runtime.projects.auth.oauth.connections.remove",
      "runtime.projects.auth.mfa.policy.get",
      "runtime.projects.auth.mfa.policy.set",
      "runtime.projects.auth.keys.rotate",
      "runtime.projects.email.settings.get",
      "runtime.projects.email.settings.set",
      "runtime.projects.email.test.send",
      "runtime.projects.email.deliveries.list",
      "runtime.projects.auth.invitations.list",
      "runtime.projects.auth.invitations.create",
      "runtime.projects.auth.invitations.resend",
      "runtime.projects.auth.invitations.revoke",
      "runtime.projects.auth.roles.list",
      "runtime.projects.auth.roles.create",
      "runtime.projects.auth.roles.update",
      "runtime.projects.auth.roles.delete",
      "runtime.projects.auth.accounts.access.set",
      "runtime.projects.proxy.get",
      "runtime.projects.proxy.post",
      "runtime.projects.proxy.put",
      "runtime.projects.proxy.patch",
      "runtime.projects.proxy.delete",
      "runtime.projects.data.get",
      "runtime.projects.data.post",
      "runtime.projects.data.put",
      "runtime.projects.data.patch",
      "runtime.projects.data.delete",
      "runtime.projects.app.get",
      "runtime.projects.app.post",
      "runtime.projects.app.patch",
      "runtime.projects.app.delete",
      "runtime.projects.mcp.post",
      "runtime.projects.mcp.get",
      "runtime.projects.mcp.delete",
      "runtime.projects.followers.get",
      "runtime.projects.followers.post",
      "runtime.projects.uploads.receive",
      "runtime.projects.prunePreviews",
      "runtime.projects.clone",
      "runtime.projects.remove",
      "fabric.snapshot",
      "fabric.health",
      "fabric.nodes.list",
      "fabric.nodes.get",
      "fabric.project-placements.list",
      "fabric.project-placements.get",
      "fabric.project-placements.plan",
      "fabric.migrations.list",
    ],
  );

  const fabricResponse = await runtime.plain({
    url: "/zelavis/api/v1/fabric/snapshot",
    principal: { id: "owner", type: "system", permissions: ["fabric.view"] },
  });
  assert.equal(fabricResponse.status, 200);
  assert.deepEqual(fabricResponse.body, {
    authority: {
      scope: "platform",
      scopeId: "local-platform",
      capabilities: ["hosting:projects", "hosting:fabric"],
    },
    mode: "single-node",
    status: "ready",
    localNodeId: "local",
    nodes: [
      {
        id: "local",
        status: "ready",
        roles: ["gateway", "control", "worker"],
        runtimeEngine: "node",
        runtimeDriver: "local",
      },
    ],
    projectPlacements: [],
    migrations: [],
    features: {
      projectPlacement: "available",
      multiNode: "planned",
      automaticBalancing: "planned",
      projectMigration: "planned",
      zelavisAppDataPlacement: "available",
      replication: "planned",
      infrastructureAutoscaling: "planned",
    },
  });
});

test("zelavis uses a configured Fabric placement list for point lookups", async () => {
  const placement = {
    identity: {
      scopeId: "platform-a",
      workloadId: "external-project",
      type: "project",
    },
    projectKind: "generic",
    runtimeNodeId: "local",
    generation: 4,
    state: "active",
    runtimeStatus: "running",
  };
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    subsystems: {
      fabric: {
        authority: {
          scope: "platform",
          scopeId: "platform-a",
          capabilities: ["hosting:projects", "hosting:fabric"],
        },
        inventory: {
          projectPlacements: () => [placement],
        },
      },
    },
  });

  try {
    const response = await runtime.plain({
      url: "/zelavis/api/v1/fabric/placements/projects/external-project",
      principal: { id: "owner", type: "system", permissions: ["fabric.view"] },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { placement });
  } finally {
    await runtime.close();
  }
});

test("zelavis rejects invalid persisted dashboard settings on read", async () => {
  const runtime = await zelavis({
    frontend: zelavisUiFrontend,
    // The settings store is a resource, not a frontend field: an installation
    // serving no frontend still persists its own settings.
    runtimeSettingsStore: {
      async read() {
        return { theme: "violet" };
      },
      async write(update) {
        return update;
      },
    },
  });

  const response = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/settings"),
  );

  assert.equal(response.status, 400);
  assert.match(await response.text(), /Stored dashboard theme must be one of/);
});

test("a Project without a frontend serves a placeholder rather than a 404", async () => {
  const runtime = await zelavis({
    role: "project",
    subsystems: { auth: false, database: false, site: true },
  });

  const response = await runtime.fetch(new Request("http://localhost/"));
  // 503, not 200: the Project is reachable but cannot serve content yet, and
  // the placeholder must not be indexed as if it were the site.
  assert.equal(response.status, 503);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(response.headers.get("cache-control"), "no-store");

  const body = await response.text();
  assert.match(body, /has no frontend yet/);
  assert.match(body, /noindex/);
});

test("the frontend placeholder leaves control-plane paths alone", async () => {
  const runtime = await zelavis({
    role: "project",
    subsystems: { auth: false, database: false, site: true },
  });

  // A mistyped API path must keep its own 404 rather than being answered with
  // a page, or every bad request looks like a working site.
  for (const path of ["/zelavis/api/v1/nope", "/zelavis/nope"]) {
    const response = await runtime.fetch(new Request(`http://localhost${path}`));
    assert.notEqual(
      response.headers.get("content-type"),
      "text/html; charset=utf-8",
      `${path} must not be served the placeholder`,
    );
  }
});

test("the frontend placeholder escapes its title", async () => {
  const { renderProjectFrontendPlaceholder } = await import(
    "../dist/platform/project-frontend.js"
  );
  const html = renderProjectFrontendPlaceholder({ title: 'Ann & <script>"x"' });
  assert.match(html, /Ann &amp; &lt;script&gt;&quot;x&quot;/);
  assert.ok(!html.includes("<script>"), "the title must not inject markup");
});

test("an installation running the dashboard uses it as its default frontend", async () => {
  const runtime = await zelavis({ subsystems: { auth: false, database: false } });

  // `/` must lead somewhere. The outermost installation is its own product, so
  // its default frontend is the dashboard rather than a page explaining that
  // nothing is installed.
  const response = await runtime.fetch(new Request("http://localhost/"));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "/zelavis");

  const dashboard = await runtime.fetch(new Request("http://localhost/zelavis"));
  assert.equal(dashboard.status, 200);
});

test("a Project runtime falls back to the placeholder, not the dashboard", async () => {
  // A Project exists to host something that has not been chosen yet, so `/`
  // serves its own placeholder rather than bouncing to a Platform page.
  const runtime = await zelavis({
    role: "project",
    subsystems: { auth: false, database: false },
  });

  const response = await runtime.fetch(new Request("http://localhost/"));
  assert.equal(response.status, 503);
  assert.match(await response.text(), /has no frontend yet/);
});

test("the default frontend never shadows control-plane paths", async () => {
  for (const dashboard of [true, false]) {
    const runtime = await zelavis({
    frontend: zelavisUiFrontend,
      frontend: dashboard,
    subsystems: { auth: false, database: false },
    });
    const response = await runtime.fetch(
      new Request("http://localhost/zelavis/api/v1/nope"),
    );
    assert.equal(
      response.status,
      404,
      `a mistyped API path must keep its own 404 (dashboard: ${dashboard})`,
    );
  }
});
