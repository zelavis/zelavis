import { Effect } from "effect";
import { array, label, object, request, requestRaw, type Config } from "./api.ts";
import { button, link, message, node } from "./dom.ts";
import { dropdown, type DropdownElement } from "./dropdown.ts";
import { card, columns, dataRow, page, rowsCard, statCard } from "./page-kit.ts";
import type { ScreenContext } from "./screens.ts";

/**
 * Interactive API Explorer & Live Schema Viewer for a native Zelavis App Project.
 *
 * Inspects live auto-generated contracts across every wire lens (GraphQL SDL,
 * OpenAPI 3.1, WSDL 1.1, OpenRPC 1.3, OData v4 $metadata, Protobuf .proto,
 * TypeScript .d.ts, and Capability Manifest) and executes live requests directly
 * through the Project's App gateway with real caller authority.
 */

type SchemaTabId = "graphql" | "openapi" | "wsdl" | "openrpc" | "odata" | "proto" | "typescript" | "capabilities";
type PlaygroundProtocol = "graphql" | "soap" | "jsonrpc" | "odata" | "connect" | "rest";

interface SchemaTabSpec {
  readonly id: SchemaTabId;
  readonly label: string;
  readonly path: string;
  readonly prettyJson?: boolean;
}

const SCHEMA_TABS: readonly SchemaTabSpec[] = [
  { id: "graphql", label: "GraphQL SDL", path: "/graphql/schema.graphql" },
  { id: "openapi", label: "OpenAPI 3.1", path: "/openapi.json", prettyJson: true },
  { id: "wsdl", label: "WSDL 1.1", path: "/soap/wsdl" },
  { id: "openrpc", label: "OpenRPC 1.3", path: "/jsonrpc/openrpc.json", prettyJson: true },
  { id: "odata", label: "OData $metadata", path: "/odata/$metadata" },
  { id: "proto", label: "Protobuf (.proto)", path: "/connect/schema.proto" },
  { id: "typescript", label: "TypeScript (.d.ts)", path: "/types.d.ts" },
  { id: "capabilities", label: "Capabilities JSON", path: "/capabilities", prettyJson: true },
];

function toPascal(raw: string): string {
  const parts = raw.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return parts.length ? parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("") : "Items";
}

function toCamel(raw: string): string {
  const pascal = toPascal(raw);
  return pascal[0]!.toLowerCase() + pascal.slice(1);
}

function formatPretty(text: string, contentType: string): string {
  if (contentType.includes("json")) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }
  return text;
}

function copyText(text: string, feedback: HTMLElement) {
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    void navigator.clipboard.writeText(text).then(
      () => feedback.replaceChildren(message("Copied to clipboard.")),
      () => feedback.replaceChildren(message("Clipboard copy was blocked by the browser.", true)),
    );
  }
}

export const apiExplorerScreen = Effect.fn("ui.apiExplorer")(function*(
  context: ScreenContext,
  scoped?: Config,
  projectId?: string,
) {
  if (!projectId || !scoped) {
    const apiBase = context.config.api.basePath;
    const feedback = node("div", { "aria-live": "polite" });
    const [openApiResult, namespacesResult] = yield* Effect.all([
      request(`${apiBase}/runtime/openapi.json`).pipe(Effect.catch(() => Effect.succeed({}))),
      request(`${apiBase}/runtime/system-store/namespaces`).pipe(Effect.catch(() => Effect.succeed({}))),
    ], { concurrency: 2 });
    const openApi = object(openApiResult);
    const paths = object(openApi.paths);
    const pathCount = Object.keys(paths).length;
    const servicesCount = array(context.config.services).length;
    const namespaceCount = array(object(namespacesResult).namespaces).length;
    const origin = typeof window !== "undefined" ? window.location.origin : "";

    const platformTabs: readonly SchemaTabSpec[] = [
      { id: "openapi", label: "OpenAPI 3.1", path: "/runtime/openapi.json", prettyJson: true },
      { id: "capabilities", label: "Runtime Menu", path: "/runtime/menu", prettyJson: true },
      { id: "graphql", label: "Runtime Config", path: "/runtime/config", prettyJson: true },
    ];
    const schemaTabBar = node("div", { class: "actions" });
    const schemaMeta = node("p", { class: "muted" }, "Select a contract tab to inspect the live Platform API.");
    const schemaFilter = node("input", { type: "search", placeholder: "Filter lines in contract...", "aria-label": "Filter schema lines" }) as HTMLInputElement;
    const schemaPre = node("pre", { class: "zv-code-preview", "aria-label": "Generated contract preview" }, "Loading OpenAPI 3.1…");
    let activeText = "";
    const tabButtons = new Map<string, HTMLButtonElement>();
    const renderFiltered = () => {
      const q = schemaFilter.value.trim().toLowerCase();
      if (!q) { schemaPre.textContent = activeText || "(empty contract)"; return; }
      const matching = activeText.split("\n").filter((line) => line.toLowerCase().includes(q));
      schemaPre.textContent = matching.length > 0 ? matching.join("\n") : `No lines matching "${schemaFilter.value}".`;
    };
    schemaFilter.addEventListener("input", renderFiltered);
    const loadTab = (spec: SchemaTabSpec) => {
      for (const [id, btn] of tabButtons) {
        btn.setAttribute("aria-pressed", String(id === spec.id));
        btn.className = id === spec.id ? "primary" : "";
      }
      schemaPre.textContent = `Loading ${spec.label}…`;
      Effect.runFork(
        requestRaw(`${apiBase}${spec.path}`).pipe(
          Effect.tap((res) => Effect.sync(() => {
            activeText = spec.prettyJson ? formatPretty(res.text, "application/json") : res.text;
            schemaMeta.textContent = `${spec.label} · HTTP ${res.status} · ${res.durationMs} ms · ${res.contentType}`;
            renderFiltered();
          })),
          Effect.catch((err) => Effect.sync(() => {
            activeText = "";
            schemaPre.textContent = `Error: ${err.message}`;
            schemaMeta.textContent = `${spec.label} failed to load.`;
          })),
        ),
      );
    };
    for (const spec of platformTabs) {
      const btn = button(spec.label, () => loadTab(spec));
      tabButtons.set(spec.id, btn);
      schemaTabBar.append(btn);
    }
    loadTab(platformTabs[0]!);

    const protocolSelect = dropdown({ label: "Protocol", value: "rest" }, [
      { value: "rest", label: "REST (Platform API)" },
      { value: "mcp", label: "MCP (JSON-RPC 2.0)" },
    ]);
    const pathInput = node("input", { type: "text", value: "/runtime/system-store/namespaces", "aria-label": "Platform API endpoint path" }) as HTMLInputElement;
    const payloadArea = node("textarea", { rows: "6", class: "zv-code-input", "aria-label": "Request payload" }) as HTMLTextAreaElement;
    const sampleBar = node("div", { class: "actions" });
    const responseMeta = node("p", { class: "muted" }, "Run a request to inspect the live Platform response.");
    const responsePre = node("pre", { class: "zv-code-preview", "aria-label": "Live API response" }, "");
    const applyPlatformProto = (proto: "rest" | "mcp") => {
      if (proto === "mcp") {
        pathInput.value = "/runtime/mcp";
        payloadArea.disabled = false;
        payloadArea.value = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, null, 2);
        sampleBar.replaceChildren(
          button("MCP tools/list", () => { payloadArea.value = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, null, 2); }),
          button("MCP ping", () => { payloadArea.value = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping", params: {} }, null, 2); }),
        );
      } else {
        pathInput.value = "/runtime/system-store/namespaces";
        payloadArea.disabled = true;
        payloadArea.value = "";
        sampleBar.replaceChildren(
          button("System Store tables", () => { pathInput.value = "/runtime/system-store/namespaces"; }),
          button("Runtime Menu", () => { pathInput.value = "/runtime/menu"; }),
          button("Projects", () => { pathInput.value = "/runtime/projects"; }),
          button("Runtime Config", () => { pathInput.value = "/runtime/config"; }),
        );
      }
    };
    protocolSelect.addEventListener("change", () => applyPlatformProto((protocolSelect as DropdownElement).value as "rest" | "mcp"));
    applyPlatformProto("rest");

    const runBtn = button("Execute request", () => {
      const proto = (protocolSelect as DropdownElement).value as "rest" | "mcp";
      const sub = pathInput.value.startsWith("/") ? pathInput.value : `/${pathInput.value}`;
      const method = proto === "mcp" ? "POST" : "GET";
      const headers: Record<string, string> = proto === "mcp"
        ? { "content-type": "application/json", accept: "application/json, text/event-stream" }
        : { accept: "application/json" };
      runBtn.disabled = true;
      responseMeta.textContent = `Executing ${method} ${sub}…`;
      Effect.runFork(
        requestRaw(`${apiBase}${sub}`, { method, headers, ...(proto === "mcp" ? { body: payloadArea.value } : {}) }).pipe(
          Effect.tap((res) => Effect.sync(() => {
            responseMeta.textContent = `HTTP ${res.status} · ${res.durationMs} ms · ${res.contentType}`;
            responsePre.textContent = formatPretty(res.text, res.contentType) || "(empty response body)";
          })),
          Effect.catch((err) => Effect.sync(() => {
            responseMeta.textContent = `Request failed: ${err.message}`;
            responsePre.textContent = err.message;
          })),
          Effect.ensuring(Effect.sync(() => { runBtn.disabled = false; })),
        ),
      );
    }, { class: "primary" });

    const endpoints = [
      ["OpenAPI 3.1", "GET", `${apiBase}/runtime/openapi.json`, "Auto-generated Platform control-plane OpenAPI 3.1 specification"],
      ["MCP (Streamable HTTP)", "POST", `${apiBase}/runtime/mcp`, "Platform Model Context Protocol endpoint"],
      ["Runtime Menu", "GET", `${apiBase}/runtime/menu`, "Versioned, caller-filtered navigation tree"],
      ["System Store", "GET", `${apiBase}/runtime/system-store/namespaces`, "Read-only System Store namespaces and records"],
    ] as const;

    return page(
      feedback,
      node("div", { class: "actions" }, link("Back to Database", "/server/database")),
      columns(3,
        statCard("OpenAPI Paths", String(pathCount), "Platform control-plane routes"),
        statCard("System Tables", String(namespaceCount), "System Store namespaces"),
        statCard("Mounted Services", String(servicesCount), "OpenAPI 3.1, REST, MCP"),
      ),
      card(
        "Interactive Platform API Playground",
        node("p", { class: "muted" }, "Execute live Platform REST or MCP requests using your current session. Project data lenses (GraphQL, SOAP, OData, JSON-RPC, Connect) live inside each Project's Database → API Explorer."),
        node("div", { class: "form" },
          node("label", {}, node("span", {}, "Protocol"), protocolSelect),
          sampleBar,
          node("label", {}, node("span", {}, "Endpoint path"), pathInput),
          node("label", {}, node("span", {}, "Request body"), payloadArea),
          node("div", { class: "actions" }, runBtn),
        ),
        responseMeta,
        responsePre,
      ),
      card(
        "Live Generated Contracts",
        schemaTabBar,
        node("div", { class: "actions" }, schemaFilter, button("Copy contract", () => copyText(activeText, feedback))),
        schemaMeta,
        schemaPre,
      ),
      rowsCard(
        "Live Platform Endpoints",
        ...endpoints.map(([name, method, path, detail]) =>
          dataRow(`${name} (${method})`, `${path} — ${detail}`, button("Copy URL", () => copyText(`${origin}${path}`, feedback))),
        ),
      ),
    );
  }

  const base = `/projects/${encodeURIComponent(projectId)}`;
  const appBase = `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(projectId)}/app`;
  const tenantId = context.url.searchParams.get("tenantId") || "zelavis-app";
  const withTenant = (subpath: string) => {
    const sep = subpath.includes("?") ? "&" : "?";
    return `${appBase}${subpath}${sep}tenantId=${encodeURIComponent(tenantId)}`;
  };

  const [manifestResult, tenantsResult] = yield* Effect.all([
    request(withTenant("/capabilities")).pipe(Effect.catch(() => Effect.succeed({}))),
    request(`${scoped.api.basePath}/database/tenants/overview`).pipe(Effect.catch(() => Effect.succeed({}))),
  ], { concurrency: 2 });

  const manifest = object(manifestResult);
  const resources = array(manifest.resources).map(object);
  const capabilities = array(manifest.capabilities).map(object);
  const collections = resources.filter((r) => r.kind === "collection").map((r) => label(r.name, "")).filter(Boolean);
  const firstCol = collections[0] ?? "items";
  const firstCamel = toCamel(firstCol);
  const firstPascal = toPascal(firstCol);
  const revision = label(manifest.revision, "—");

  const tenantNames = [
    ...new Set([
      "zelavis-app",
      tenantId,
      ...array(object(tenantsResult).tenants).map((t) => label(object(t).tenant, "")).filter(Boolean),
    ]),
  ];

  const feedback = node("div", { "aria-live": "polite" });

  // Tenant picker
  const tenantSelect = dropdown(
    { label: "Tenant", value: tenantId },
    tenantNames.map((name) => ({ value: name, label: name })),
  );
  tenantSelect.addEventListener("change", () => {
    context.setSearch({ tenantId: (tenantSelect as DropdownElement).value });
  });

  // 1. Live Endpoints Card
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const endpointRows = [
    ["GraphQL", "POST", `${appBase}/graphql`, "Queries, mutations, batched relations, Relay pagination, depth/complexity guards"],
    ["GraphQL Subscriptions (SSE)", "GET", `${appBase}/graphql/subscriptions`, "Real-time zelavis/db event-log streaming over text/event-stream"],
    ["SOAP 1.1 / 1.2 & WSDL", "POST", `${appBase}/soap`, "XXE-safe XML envelopes and WS-I WSDL 1.1 contract at /soap/wsdl"],
    ["JSON-RPC 2.0 & OpenRPC", "POST", `${appBase}/jsonrpc`, "Single & batch RPC, rpc.discover, and OpenRPC 1.3 at /jsonrpc/openrpc.json"],
    ["OData v4", "GET", `${appBase}/odata`, "Service document, CSDL $metadata, $select, $filter, $orderby, $top, $count, $expand"],
    ["gRPC / Connect (.proto)", "POST", `${appBase}/connect/zelavis.app.v1.ZelavisAppService/<Method>`, "Proto3 contract at /connect/schema.proto with fieldMask pushdown"],
    ["REST & OpenAPI 3.1", "GET", `${appBase}/openapi.json`, "Typed collection CRUD, Data Lenses, and workload endpoints"],
    ["MCP (Streamable HTTP)", "POST", `${appBase}/mcp`, "Model Context Protocol tools projected from the same Capability Graph"],
  ] as const;

  const endpointsCard = rowsCard(
    "Live Wire Lens Endpoints",
    ...endpointRows.map(([name, method, path, detail]) => {
      const fullUrl = `${origin}${path}`;
      return dataRow(
        `${name} (${method})`,
        `${path} — ${detail}`,
        button("Copy URL", () => copyText(fullUrl, feedback)),
      );
    }),
  );

  // 2. Live Schema & Contract Viewer Card
  const schemaTabBar = node("div", { class: "actions" });
  const schemaMeta = node("p", { class: "muted" }, "Select a contract tab to inspect the live generated schema.");
  const schemaFilter = node("input", {
    type: "search",
    placeholder: "Filter lines in schema...",
    "aria-label": "Filter schema lines",
  }) as HTMLInputElement;
  const schemaPre = node("pre", { class: "zv-code-preview", "aria-label": "Generated contract preview" }, "Loading GraphQL SDL…");
  let activeSchemaText = "";
  let activeTabId: SchemaTabId = "graphql";
  const schemaButtons = new Map<SchemaTabId, HTMLButtonElement>();

  const renderSchemaText = () => {
    const q = schemaFilter.value.trim().toLowerCase();
    if (!q) {
      schemaPre.textContent = activeSchemaText || "(empty contract)";
      return;
    }
    const matching = activeSchemaText.split("\n").filter((line) => line.toLowerCase().includes(q));
    schemaPre.textContent = matching.length > 0 ? matching.join("\n") : `No lines matching "${schemaFilter.value}".`;
  };
  schemaFilter.addEventListener("input", renderSchemaText);

  const loadSchemaTab = (spec: SchemaTabSpec) => {
    activeTabId = spec.id;
    for (const [id, btn] of schemaButtons) {
      btn.setAttribute("aria-pressed", String(id === activeTabId));
      btn.className = id === activeTabId ? "primary" : "";
    }
    schemaPre.textContent = `Loading ${spec.label}…`;
    schemaMeta.textContent = `Fetching ${spec.path} for tenant ${tenantId}…`;
    Effect.runFork(
      requestRaw(withTenant(spec.path)).pipe(
        Effect.tap((res) =>
          Effect.sync(() => {
            activeSchemaText = spec.prettyJson ? formatPretty(res.text, "application/json") : res.text;
            schemaMeta.textContent = `${spec.label} · HTTP ${res.status} · ${res.durationMs} ms · ${res.contentType}`;
            renderSchemaText();
          }),
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            activeSchemaText = "";
            schemaPre.textContent = `Error: ${err.message}`;
            schemaMeta.textContent = `${spec.label} failed to load.`;
          }),
        ),
      ),
    );
  };

  for (const spec of SCHEMA_TABS) {
    const btn = button(spec.label, () => loadSchemaTab(spec));
    schemaButtons.set(spec.id, btn);
    schemaTabBar.append(btn);
  }
  const copySchemaBtn = button("Copy contract", () => copyText(activeSchemaText, feedback));
  const schemaCard = card(
    "Live Generated Contracts & Schemas",
    schemaTabBar,
    node("div", { class: "actions" }, schemaFilter, copySchemaBtn),
    schemaMeta,
    schemaPre,
  );
  // Load GraphQL SDL immediately on mount
  loadSchemaTab(SCHEMA_TABS[0]!);

  // 3. Interactive Protocol Playground Card
  const protocolSelect = dropdown(
    { label: "Protocol", value: "graphql" },
    [
      { value: "graphql", label: "GraphQL" },
      { value: "soap", label: "SOAP 1.1" },
      { value: "jsonrpc", label: "JSON-RPC 2.0" },
      { value: "odata", label: "OData v4" },
      { value: "connect", label: "gRPC / Connect" },
      { value: "rest", label: "REST / RPC" },
    ],
  );
  const pathInput = node("input", {
    type: "text",
    value: "/graphql",
    "aria-label": "Endpoint path or operation",
  }) as HTMLInputElement;
  const pathLabel = node("span", {}, "Endpoint path");
  const payloadArea = node("textarea", {
    rows: "10",
    class: "zv-code-input",
    "aria-label": "Request payload",
  }) as HTMLTextAreaElement;
  const varsArea = node("textarea", {
    rows: "3",
    class: "zv-code-input",
    "aria-label": "GraphQL variables JSON",
    placeholder: '{"limit": 10}',
  }) as HTMLTextAreaElement;
  const varsField = node("label", {}, node("span", {}, "Variables (JSON, optional)"), varsArea);
  const sampleBar = node("div", { class: "actions" });
  const responseMeta = node("p", { class: "muted" }, "Run a query to inspect the live response.");
  const responsePre = node("pre", { class: "zv-code-preview", "aria-label": "Live API response" }, "");

  const defaultsByProtocol: Record<PlaygroundProtocol, { readonly label: string; readonly path: string; readonly payload: string; readonly showVars: boolean }> = {
    graphql: {
      label: "GraphQL Endpoint",
      path: "/graphql",
      payload: collections.length > 0
        ? `query {\n  ${firstCamel}List(first: 5) {\n    edges { cursor node { id version data { __typename } } }\n    pageInfo { hasNextPage endCursor }\n  }\n}`
        : `query {\n  __schema {\n    queryType { name }\n    mutationType { name }\n    subscriptionType { name }\n  }\n}`,
      showVars: true,
    },
    soap: {
      label: "SOAP Action (optional)",
      path: `urn:zelavis:app:soap#List${firstPascal}`,
      payload: `<?xml version="1.0" encoding="UTF-8"?>\n<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="urn:zelavis:app:soap">\n  <soap:Body>\n    <tns:List${firstPascal}>\n      <tns:limit>5</tns:limit>\n    </tns:List${firstPascal}>\n  </soap:Body>\n</soap:Envelope>`,
      showVars: false,
    },
    jsonrpc: {
      label: "JSON-RPC Endpoint",
      path: "/jsonrpc",
      payload: JSON.stringify(
        collections.length > 0
          ? { jsonrpc: "2.0", id: 1, method: `collections.${firstCol}.list`, params: { limit: 5, _projection: { format: "row" } } }
          : { jsonrpc: "2.0", id: 1, method: "rpc.discover" },
        null,
        2,
      ),
      showVars: false,
    },
    odata: {
      label: "OData v4 Path & Query",
      path: collections.length > 0 ? `/odata/${encodeURIComponent(firstCol)}?$top=5&$count=true` : "/odata",
      payload: "",
      showVars: false,
    },
    connect: {
      label: "Connect RPC Path (/connect/<service>/<method>)",
      path: `/connect/zelavis.app.v1.ZelavisAppService/List${firstPascal}`,
      payload: JSON.stringify({ limit: 5 }, null, 2),
      showVars: false,
    },
    rest: {
      label: "REST / RPC GET Path",
      path: collections.length > 0 ? `/collections/${encodeURIComponent(firstCol)}?limit=5&format=row` : "/capabilities",
      payload: "",
      showVars: false,
    },
  };

  const applyProtocol = (proto: PlaygroundProtocol) => {
    const spec = defaultsByProtocol[proto];
    pathLabel.textContent = spec.label;
    pathInput.value = spec.path;
    payloadArea.value = spec.payload;
    payloadArea.disabled = proto === "odata" || proto === "rest";
    varsField.hidden = !spec.showVars;
    sampleBar.replaceChildren();
    if (proto === "graphql") {
      sampleBar.append(
        button("Introspect __schema", () => {
          payloadArea.value = `query {\n  __schema {\n    queryType { name }\n    mutationType { name }\n    subscriptionType { name }\n    types { kind name }\n  }\n}`;
        }),
        ...(collections.slice(0, 3).map((col) =>
          button(`List ${col}`, () => {
            payloadArea.value = `query {\n  ${toCamel(col)}List(first: 5) {\n    edges { cursor node { id version createdAt } }\n    pageInfo { hasNextPage endCursor }\n  }\n}`;
          }),
        )),
      );
    } else if (proto === "jsonrpc") {
      sampleBar.append(
        button("rpc.discover", () => {
          payloadArea.value = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "rpc.discover" }, null, 2);
        }),
        ...(collections.slice(0, 3).map((col) =>
          button(`List ${col} (row)`, () => {
            payloadArea.value = JSON.stringify({ jsonrpc: "2.0", id: 1, method: `collections.${col}.list`, params: { limit: 5, _projection: { format: "row" } } }, null, 2);
          }),
        )),
      );
    } else if (proto === "odata") {
      sampleBar.append(
        button("Service Document", () => { pathInput.value = "/odata"; }),
        ...(collections.slice(0, 3).map((col) =>
          button(`Query ${col}`, () => { pathInput.value = `/odata/${encodeURIComponent(col)}?$top=5&$count=true`; }),
        )),
      );
    } else if (proto === "connect") {
      sampleBar.append(
        ...(collections.slice(0, 3).map((col) =>
          button(`List${toPascal(col)}`, () => {
            pathInput.value = `/connect/zelavis.app.v1.ZelavisAppService/List${toPascal(col)}`;
            payloadArea.value = JSON.stringify({ limit: 5 }, null, 2);
          }),
        )),
      );
    }
  };
  protocolSelect.addEventListener("change", () => applyProtocol((protocolSelect as DropdownElement).value as PlaygroundProtocol));
  applyProtocol("graphql");

  const runBtn = button("Execute request", () => {
    const proto = (protocolSelect as DropdownElement).value as PlaygroundProtocol;
    let url = withTenant(pathInput.value.startsWith("/") ? pathInput.value : `/${pathInput.value}`);
    let method = "POST";
    let headers: Record<string, string> = { accept: "application/json" };
    let body: string | undefined = payloadArea.value;

    if (proto === "graphql") {
      let variables: unknown = undefined;
      if (varsArea.value.trim()) {
        try {
          variables = JSON.parse(varsArea.value);
        } catch {
          responseMeta.textContent = "Invalid JSON in Variables.";
          return;
        }
      }
      url = withTenant("/graphql");
      headers = { "content-type": "application/json", accept: "application/json" };
      body = JSON.stringify({ query: payloadArea.value, ...(variables !== undefined ? { variables } : {}) });
    } else if (proto === "soap") {
      url = withTenant("/soap");
      headers = {
        "content-type": "text/xml; charset=utf-8",
        accept: "text/xml",
        ...(pathInput.value.trim() ? { soapaction: `"${pathInput.value.trim()}"` } : {}),
      };
    } else if (proto === "jsonrpc") {
      url = withTenant("/jsonrpc");
      headers = { "content-type": "application/json", accept: "application/json" };
    } else if (proto === "odata" || proto === "rest") {
      method = "GET";
      body = undefined;
      headers = { accept: "application/json" };
    } else if (proto === "connect") {
      headers = {
        "content-type": "application/json",
        accept: "application/json",
        "connect-protocol-version": "1",
      };
    }

    runBtn.disabled = true;
    responseMeta.textContent = `Executing ${method} ${proto.toUpperCase()}…`;
    Effect.runFork(
      requestRaw(url, { method, headers, ...(body !== undefined ? { body } : {}) }).pipe(
        Effect.tap((res) =>
          Effect.sync(() => {
            responseMeta.textContent = `HTTP ${res.status} · ${res.durationMs} ms · ${res.contentType}`;
            responsePre.textContent = formatPretty(res.text, res.contentType) || "(empty response body)";
          }),
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            responseMeta.textContent = `Request failed: ${err.message}`;
            responsePre.textContent = err.message;
          }),
        ),
        Effect.ensuring(Effect.sync(() => { runBtn.disabled = false; })),
      ),
    );
  }, { class: "primary" });

  const playgroundCard = card(
    "Interactive Protocol Playground",
    node("p", { class: "muted" }, "Execute live queries, mutations, RPC calls, SOAP envelopes, or OData queries against this Project's App gateway using your current session."),
    node("div", { class: "form" },
      node("label", {}, node("span", {}, "Protocol"), protocolSelect),
      sampleBar,
      node("label", {}, pathLabel, pathInput),
      node("label", {}, node("span", {}, "Request body / query"), payloadArea),
      varsField,
      node("div", { class: "actions" }, runBtn),
    ),
    responseMeta,
    responsePre,
  );

  return page(
    feedback,
    node("div", { class: "actions" },
      link("Back to Database", `${base}/database`),
      node("label", {}, node("span", { class: "muted" }, "Tenant "), tenantSelect),
    ),
    columns(3,
      statCard("Collections", String(collections.length), collections.length ? collections.join(", ") : "Activate a collection schema to project APIs"),
      statCard("Capabilities", String(capabilities.length), `Graph revision ${revision}`),
      statCard("Wire Lenses", "10", "REST, RPC, GraphQL, SOAP, JSON-RPC, OData, Connect, MCP, OpenAPI, TS"),
    ),
    playgroundCard,
    schemaCard,
    endpointsCard,
  );
});
