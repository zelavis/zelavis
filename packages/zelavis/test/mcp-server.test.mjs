import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import * as Schema from "effect/Schema";
import { runMcpCommand } from "../dist/cli/mcp.js";
import { runPluginsCommand } from "../dist/cli/plugins.js";
import {
  createZelavisMcpHttpHandler,
  defineOperation,
  deriveMcpToolsFromRoutes,
  runZelavisMcpStdio,
} from "../dist/core/index.js";
import { defineDatabaseService } from "../dist/db/index.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createMemorySystemStore, zelavis as boot } from "../dist/index.js";
import { createLocalFileStorage } from "../dist/adapters/storage/local-storage.js";
import { resolveStorageEndpointGroup } from "../dist/platform/storage.js";
import { createZelavisClient, workloadContractSource, zelavis } from "../dist/sdk/fetch.js";
import { loadPluginPackage } from "../dist/service.js";
import { platform } from "./_runtime.mjs";

const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/u;

const EXEMPT_PLATFORM_OPS = new Set([
  "GET /zelavis/api/v1/runtime/service-page.css",
  "GET /zelavis/api/v1/runtime/service-elements.js",
  "GET /zelavis/api/v1/runtime/service-ui.js",
  "GET /zelavis/api/v1/runtime/service-ui.css",
  "GET /zelavis/api/v1/runtime/service-ui/{file}",
  "GET /zelavis/api/v1/runtime/service-page-capability",
  "GET /zelavis/api/v1/runtime/page-capabilities/{token}/{bundle}/{path}",
  "GET /zelavis/api/v1/runtime/service-page-assets/{service}/{bundle}/{path}",
  "GET /zelavis/api/v1/runtime/openapi",
  "GET /zelavis/api/v1/runtime/openapi.json",
  "POST /zelavis/api/v1/runtime/mcp",
  // App operations are projected at the App MCP endpoint, not as wildcard Platform tools.
  ...["GET", "POST", "PATCH", "DELETE"].map((method) => `${method} /zelavis/api/v1/runtime/projects/{projectId}/app/{path}`),
  ...["GET", "POST", "DELETE"].map((method) => `${method} /zelavis/api/v1/runtime/projects/{projectId}/mcp`),
  "GET /zelavis/api/v1/runtime/mcp",
  "DELETE /zelavis/api/v1/runtime/mcp",
  "GET /zelavis/api/v1/auth/oauth/{provider}/callback",
  "POST /zelavis/api/v1/auth/oauth/{provider}/callback",
  "GET /{path}",
  "GET /zelavis/{path}",
  "GET /zelavis/api/v1/runtime/project-leases/{scope}",
  "PUT /zelavis/api/v1/runtime/project-leases/{scope}",
  "GET /zelavis/api/v1/runtime/project-shards/{projectId}",
  "POST /zelavis/api/v1/runtime/project-shards/{projectId}/requests",
  "POST /zelavis/api/v1/runtime/project-shards/{projectId}/{shardId}/activate",
  "POST /zelavis/api/v1/runtime/project-shards/{projectId}/{shardId}/access",
  "POST /zelavis/api/v1/runtime/project-shards/{projectId}/{shardId}/release",
  "POST /zelavis/api/v1/workloads/webhooks/{projectId}/{name}",
  ...["GET", "POST"].map((m) => `${m} /zelavis/api/v1/runtime/projects/{projectId}/followers/{path}`),
  ...["GET", "POST", "PUT", "PATCH", "DELETE"].flatMap((m) => [
    `${m} /zelavis/api/v1/runtime/projects/{projectId}/proxy/{path}`,
    `${m} /zelavis/api/v1/runtime/projects/{projectId}/data/{path}`,
    `${m} /zelavis/api/v1/workloads/http/{projectId}/{path}`,
  ]),
]);

const isExemptNonToolOperation = (method, path) => {
  if (EXEMPT_PLATFORM_OPS.has(`${method} ${path}`)) return true;
  if (
    method === "POST" &&
    /^\/zelavis\/api\/v1\/plugins\/[a-z][A-Za-z0-9]*\/webhooks\/\{[A-Za-z][A-Za-z0-9]*\}$/u.test(path)
  ) {
    return true;
  }
  return false;
};

test("backfill parity: MCP tools/list exposes all operational Platform, Database, and Storage functions with rich schemas", async (t) => {
  const p = await platform(t);
  const spec = await p.send("GET", "/runtime/openapi.json");
  const tools = await p.client.mcp.listTools();

  const toolByName = new Map();
  for (const tool of tools) {
    assert.match(tool.name, MCP_TOOL_NAME_PATTERN, `Invalid MCP tool name: ${tool.name}`);
    assert.equal(toolByName.has(tool.name), false, `Duplicate MCP tool name: ${tool.name}`);
    assert.ok(typeof tool.description === "string" && tool.description.trim().length > 0, `Missing description on ${tool.name}`);
    assert.equal(tool.inputSchema?.type, "object", `Tool ${tool.name} inputSchema root must be type: "object"`);
    assert.ok(tool.annotations && typeof tool.annotations === "object", `Missing annotations on ${tool.name}`);
    toolByName.set(tool.name, tool);
  }

  // Every operational Platform OpenAPI operation must have a corresponding MCP tool.
  const missingPlatformOps = [];
  for (const [openApiPath, methods] of Object.entries(spec.paths ?? {})) {
    for (const [rawMethod, operation] of Object.entries(methods)) {
      const method = rawMethod.toUpperCase();
      if (isExemptNonToolOperation(method, openApiPath)) {
        continue;
      }
      const opId = operation.operationId;
      if (!opId || !toolByName.has(opId)) {
        missingPlatformOps.push(`${method} ${openApiPath} (${opId ?? "missing-operationId"})`);
      }
    }
  }
  assert.deepEqual(missingPlatformOps, []);

  // Non-tool infrastructure routes must never leak into MCP tools/list.
  assert.equal(toolByName.has("runtime.mcp"), false);
  assert.equal(toolByName.has("runtime.openapi"), false);
  assert.equal(toolByName.has("auth.oauth.callback.form"), false);

  // Every Project Database and Storage operation must also be backfilled with projectId path routing.
  const tempDir = mkdtempSync(join(tmpdir(), "zv-mcp-parity-"));
  const db = await openNodeDatabase({ directory: join(tempDir, "shards"), crossTenantRefresh: false });
  t.after(() => db.close());

  const expectedDbRoutes = defineDatabaseService(db.api).api.v1.filter(
    (route) => route.id !== "database.menu.tables",
  );
  for (const route of expectedDbRoutes) {
    const opId = route.spec?.operationId;
    assert.ok(opId && toolByName.has(opId), `Missing Project Database MCP tool: ${route.method} ${route.path} (${opId})`);
    const tool = toolByName.get(opId);
    assert.equal(
      tool.inputSchema.properties?.projectId?.type,
      "string",
      `Database tool ${opId} must require projectId path parameter`,
    );
    assert.equal(tool.inputSchema.required?.includes("projectId"), true);
  }

  const storageGroup = await resolveStorageEndpointGroup(
    { storage: createLocalFileStorage(join(tempDir, "files")) },
    { rootPath: "/zelavis", apiPrefix: "/zelavis/api", apiVersion: "v1" },
  );
  for (const route of storageGroup.api.v1) {
    const opId = route.spec?.operationId;
    assert.ok(opId && toolByName.has(opId), `Missing Project Storage MCP tool: ${route.method} ${route.path} (${opId})`);
    const tool = toolByName.get(opId);
    assert.equal(
      tool.inputSchema.properties?.projectId?.type,
      "string",
      `Storage tool ${opId} must require projectId path parameter`,
    );
  }

  // Raw-byte storage upload routes expose content/contentBase64 schema properties for AI agents.
  const writeStorageTool = toolByName.get("writeStorageFile");
  assert.ok(writeStorageTool);
  assert.equal(writeStorageTool.inputSchema.properties?.content?.type, "string");
  assert.equal(writeStorageTool.inputSchema.properties?.contentBase64?.type, "string");

  // Annotations accurately reflect HTTP semantics.
  const healthTool = toolByName.get("healthCheck");
  assert.equal(healthTool?.annotations?.readOnlyHint, true);
  assert.equal(healthTool?.annotations?.destructiveHint, false);

  const deleteStorageTool = toolByName.get("deleteStorageFile");
  assert.equal(deleteStorageTool?.annotations?.destructiveHint, true);

  assert.ok(tools.length >= 415, `Expected >= 415 backfilled MCP tools, received ${tools.length}`);
});

test("forward generation: defineOperation with Effect Schema + docstrings auto-registers in HTTP, OpenAPI, and MCP with input/output schemas", async (t) => {
  const ForecastQuerySchema = Schema.Struct({
    horizonDays: Schema.Number.annotate({
      description: "Forecast window in days.",
      default: 14,
      examples: [7, 14, 30],
    }),
  });

  const ForecastBodySchema = Schema.Struct({
    metric: Schema.Literals(["signups", "revenue", "retention"]).annotate({
      description: "Target business metric to forecast.",
    }),
    includeConfidenceInterval: Schema.optional(
      Schema.Boolean.annotate({
        description: "Include P10/P90 bounds in the forecast.",
        default: true,
      }),
    ),
  }).annotate({
    title: "ForecastRequest",
    description: "Parameters controlling the metric forecast run.",
  });

  const ForecastOutputSchema = Schema.Struct({
    teamId: Schema.String.annotate({ description: "Owning team identifier." }),
    metric: Schema.String,
    horizonDays: Schema.Number,
    projectedValue: Schema.Number.annotate({ description: "Predicted value at the end of the horizon." }),
    confidenceBounds: Schema.Boolean,
  }).annotate({
    title: "ForecastResult",
    description: "Computed forecast summary.",
  });

  const forecastRoute = defineOperation({
    method: "POST",
    path: "/teams/:teamId/forecasts",
    operationId: "analytics.forecasts.compute",
    tags: ["analytics"],
    docstring: `
      Compute a metric forecast for a team.

      Uses historical event streams to project future growth.
      @param teamId - Unique identifier of the team to analyze.
      @returns Structured forecast projection.
    `,
    schemas: {
      params: Schema.Struct({
        teamId: Schema.String,
      }),
      query: ForecastQuerySchema,
      body: ForecastBodySchema,
      output: ForecastOutputSchema,
    },
    handler: ({ params, query, body }) => ({
      teamId: params.teamId,
      metric: body.metric,
      horizonDays: query.horizonDays,
      projectedValue: query.horizonDays * 42,
      confidenceBounds: body.includeConfidenceInterval ?? true,
    }),
  });

  const p = await platform(t, {
    serviceRegistry: {
      catalog: [
        {
          service: {
            name: "@example/analytics",
            kind: "plugin",
            namespace: "analytics",
            basePath: "/plugins/analytics",
            api: { v1: [forecastRoute] },
          },
          status: "installed",
        },
      ],
    },
  });

  const tools = await p.client.mcp.listTools();
  const tool = tools.find((entry) => entry.name === "analytics.forecasts.compute");
  assert.ok(tool, "Expected analytics.forecasts.compute to be auto-registered in MCP tools/list");
  assert.equal(tool.title, "Compute a metric forecast for a team.");
  assert.match(tool.description, /Uses historical event streams to project future growth\./);

  // Path, query, and body schemas + JSDoc @param + Effect Schema annotations are merged into inputSchema.
  assert.equal(tool.inputSchema.properties.teamId.description, "Unique identifier of the team to analyze.");
  assert.equal(tool.inputSchema.properties.horizonDays.description, "Forecast window in days.");
  assert.equal(tool.inputSchema.properties.horizonDays.default, 14);
  assert.deepEqual(tool.inputSchema.properties.horizonDays.examples, [7, 14, 30]);
  assert.equal(tool.inputSchema.properties.metric.description, "Target business metric to forecast.");
  assert.deepEqual(tool.inputSchema.properties.metric.enum, ["signups", "revenue", "retention"]);
  assert.equal(tool.inputSchema.properties.includeConfidenceInterval.default, true);
  assert.deepEqual(
    [...tool.inputSchema.required].sort(),
    ["horizonDays", "metric", "teamId"],
  );

  // Output schema is emitted for structured MCP tool outputs.
  assert.equal(tool.outputSchema?.type, "object");
  assert.equal(tool.outputSchema?.properties?.projectedValue?.description, "Predicted value at the end of the horizon.");

  // Invoke via MCP tools/call and verify structuredContent + HTTP equivalence.
  const callResult = await p.client.mcp.callTool("analytics.forecasts.compute", {
    teamId: "growth",
    horizonDays: 10,
    metric: "revenue",
    includeConfidenceInterval: false,
  });
  assert.notEqual(callResult.isError, true);
  assert.deepEqual(callResult.structuredContent, {
    teamId: "growth",
    metric: "revenue",
    horizonDays: 10,
    projectedValue: 420,
    confidenceBounds: false,
  });

  // Invalid Effect Schema input returns structured MCP domain error (isError: true, status 400).
  const invalidCall = await p.client.mcp.callTool("analytics.forecasts.compute", {
    teamId: "growth",
    horizonDays: 10,
    metric: "not-a-valid-metric",
  });
  assert.equal(invalidCall.isError, true);
  const invalidPayload = JSON.parse(invalidCall.content[0].text);
  assert.equal(invalidPayload.status, 400);
});

test("forward generation: plugin createAPI (JSDoc + zelavis.action Effect Schema) exposes HTTP, SDK, CLI, and MCP simultaneously", async (t) => {
  const pluginEntrySource = `
    export default {
      /**
       * Triage an incoming customer support ticket.
       *
       * Classifies urgency and assigns an escalation queue.
       * @param {string} ticketId - Unique ticket reference ID.
       * @param {'low'|'normal'|'urgent'} [priority] - Escalation priority level.
       * @returns Assigned queue details.
       */
      async triageTicket(input) {
        return { ticketId: input.ticketId, queue: input.priority === "urgent" ? "pager" : "standard" };
      }
    };
  `;

  const EscalateInput = Schema.Struct({
    ticketId: Schema.String.annotate({ description: "Ticket ID to escalate." }),
    reason: Schema.String.annotate({ description: "Escalation justification for on-call." }),
    notifyCommander: Schema.optional(
      Schema.Boolean.annotate({ description: "Page incident commander immediately.", default: false }),
    ),
  }).annotate({
    description: "Escalate a ticket directly to incident response.",
  });

  const EscalateOutput = Schema.Struct({
    escalated: Schema.Boolean,
    ticketId: Schema.String,
    commanderPaged: Schema.Boolean,
  });

  const helpdeskService = await loadPluginPackage({
    manifest: {
      name: "@example/helpdesk",
      version: "1.0.0",
      type: "module",
      exports: "./index.js",
      zelavis: { kind: "plugin", namespace: "helpdesk" },
    },
    entrySource: pluginEntrySource,
    importer: async () => {
      zelavis.createAPI({
        tickets: {
          async triageTicket(input) {
            return {
              ticketId: input.ticketId,
              queue: input.priority === "urgent" ? "pager" : "standard",
            };
          },
          escalateTicket: zelavis.action(
            {
              docstring: "Escalate a ticket directly to incident response.\n@returns Incident escalation receipt.",
              input: EscalateInput,
              output: EscalateOutput,
            },
            async (input) => ({
              escalated: true,
              ticketId: input.ticketId,
              commanderPaged: Boolean(input.notifyCommander),
            }),
          ),
        },
      });
      return {};
    },
  });

  const p = await platform(t, {
    serviceRegistry: {
      catalog: [{ service: helpdeskService, status: "installed" }],
    },
  });

  // 1. HTTP layer
  const httpRes = await p.send("POST", "/plugins/helpdesk/tickets/triageTicket", {
    ticketId: "T-100",
    priority: "urgent",
  });
  assert.deepEqual(httpRes, { ticketId: "T-100", queue: "pager" });

  // 2. SDK layer
  const sdkRes = await p.client.plugins.helpdesk.tickets.triageTicket({
    ticketId: "T-101",
    priority: "low",
  });
  assert.deepEqual(sdkRes, { ticketId: "T-101", queue: "standard" });

  // 3. CLI layer
  const cliRes = await p.cli(runPluginsCommand, [
    "helpdesk",
    "tickets",
    "triageTicket",
    "--data",
    JSON.stringify({ ticketId: "T-102", priority: "urgent" }),
  ]);
  assert.deepEqual(cliRes, { ticketId: "T-102", queue: "pager" });

  // 4. MCP layer (both JSDoc-derived tool and Effect Schema zelavis.action tool!)
  const tools = await p.client.mcp.listTools();
  const triageTool = tools.find((entry) => entry.name === "helpdesk_tickets_triageTicket");
  assert.ok(triageTool, "Expected JSDoc createAPI method in MCP tools/list");
  assert.equal(triageTool.title, "Triage an incoming customer support ticket.");
  assert.match(triageTool.description, /Classifies urgency and assigns an escalation queue\./);
  assert.equal(triageTool.inputSchema.properties.ticketId.type, "string");
  assert.equal(triageTool.inputSchema.properties.ticketId.description, "Unique ticket reference ID.");
  assert.deepEqual(triageTool.inputSchema.properties.priority.enum, ["low", "normal", "urgent"]);
  assert.deepEqual(triageTool.inputSchema.required, ["ticketId"]);

  const mcpTriageRes = await p.client.mcp.callTool("helpdesk_tickets_triageTicket", {
    ticketId: "T-103",
    priority: "urgent",
  });
  assert.notEqual(mcpTriageRes.isError, true);
  assert.deepEqual(mcpTriageRes.structuredContent, { ticketId: "T-103", queue: "pager" });

  const escalateTool = tools.find((entry) => entry.name === "helpdesk_tickets_escalateTicket");
  assert.ok(escalateTool, "Expected zelavis.action Effect Schema method in MCP tools/list");
  assert.equal(escalateTool.inputSchema.properties.reason.description, "Escalation justification for on-call.");
  assert.equal(escalateTool.inputSchema.properties.notifyCommander.default, false);
  assert.equal(escalateTool.outputSchema?.type, "object");

  const mcpEscalateRes = await p.client.mcp.callTool("helpdesk_tickets_escalateTicket", {
    ticketId: "T-104",
    reason: "Database primary failover",
    notifyCommander: true,
  });
  assert.notEqual(mcpEscalateRes.isError, true);
  assert.deepEqual(mcpEscalateRes.structuredContent, {
    escalated: true,
    ticketId: "T-104",
    commanderPaged: true,
  });

  // Invalid Schema input to zelavis.action is rejected at runtime with 400 + isError: true.
  const badEscalateRes = await p.client.mcp.callTool("helpdesk_tickets_escalateTicket", {
    ticketId: "T-104",
  });
  assert.equal(badEscalateRes.isError, true);
  assert.equal(JSON.parse(badEscalateRes.content[0].text).status, 400);
});

test("authority, security hardening, raw file upload, and MCP resources over Streamable HTTP", async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), "zv-mcp-storage-"));
  const p = await platform(t, {
    subsystems: {
      storage: { storage: createLocalFileStorage(tempDir) },
    },
  });

  // Cross-origin browser request is blocked (403); same-origin request succeeds.
  const crossOriginRes = await p.through("http://localhost/zelavis/api/v1/runtime/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      origin: "https://attacker.example",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(crossOriginRes.status, 403);

  // GET and DELETE return 405 Method Not Allowed with Allow: POST per MCP Streamable HTTP spec.
  for (const method of ["GET", "DELETE"]) {
    const res = await p.through("http://localhost/zelavis/api/v1/runtime/mcp", { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
  }

  // Raw binary/text storage upload & readback through MCP tools/call using contentBase64.
  const payloadText = "Hello from MCP agent binary upload!";
  const writeRes = await p.client.mcp.callTool("writeStorageFile", {
    path: "docs/greeting.txt",
    contentBase64: Buffer.from(payloadText, "utf8").toString("base64"),
    contentType: "text/plain",
  });
  assert.notEqual(writeRes.isError, true);

  const readRes = await p.client.mcp.callTool("readStorageFile", {
    path: "docs/greeting.txt",
  });
  assert.notEqual(readRes.isError, true);
  assert.equal(readRes.content[0].text, payloadText);

  // Path traversal in path parameters is rejected with structured MCP tool error (isError: true).
  const traversalRes = await p.client.mcp.callTool("getProject", {
    projectId: "../admin",
  });
  assert.equal(traversalRes.isError, true);
  assert.match(traversalRes.content[0].text, /Path traversal|Invalid path parameter/i);

  // Unauthenticated/unauthorized caller gets CallToolResult with isError: true on protected routes,
  // and forged internal headers cannot escalate authority.
  p.as({ id: "anon", type: "anonymous", permissions: [] });
  const unauthRes = await p.through("http://localhost/zelavis/api/v1/runtime/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "createProject",
      "x-zelavis-principal": JSON.stringify({ id: "forged-owner", type: "user", permissions: ["*"] }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: {
        name: "createProject",
        arguments: { id: "forged-app", name: "Forged", recipeName: "@zelavis/app" },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const unauthRpc = await unauthRes.json();
  assert.equal(unauthRpc.result.isError, true);
  assert.equal(JSON.parse(unauthRpc.result.content[0].text).status, 401);

  p.as({ id: "viewer", type: "user", permissions: ["projects.list"] });
  const forbiddenToolRes = await p.client.mcp.callTool("createProject", {
    id: "forged-app",
    name: "Forged",
    recipeName: "@zelavis/app",
  });
  assert.equal(forbiddenToolRes.isError, true);
  assert.equal(JSON.parse(forbiddenToolRes.content[0].text).status, 403);

  // Restore owner and verify MCP resources/list and resources/read (zelavis://mcp/tools.json & zelavis://openapi.json).
  p.as({ id: "owner", type: "user", permissions: ["*"] });
  const resourcesList = await p.client.mcp.rpc("resources/list");
  const uris = resourcesList.resources.map((r) => r.uri);
  assert.equal(uris.includes("zelavis://mcp/tools.json"), true);
  assert.equal(uris.includes("zelavis://openapi.json"), true);

  const manifestRead = await p.client.mcp.rpc("resources/read", {
    uri: "zelavis://mcp/tools.json",
  });
  const parsedManifest = JSON.parse(manifestRead.contents[0].text);
  assert.ok(parsedManifest.count >= 415);

  // Verify stateless MCP 2026-07-28 revision directly over single POST without Mcp-Session-Id.
  const statelessInit = await p.through("http://localhost/zelavis/api/v1/runtime/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "getRuntimeAccess",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "getRuntimeAccess",
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(statelessInit.status, 200);
  const statelessBody = await statelessInit.json();
  assert.equal(statelessBody.result?.isError ?? false, false);
  assert.equal(statelessBody.result?.structuredContent?.principal?.id, "owner");
});

test("stdio transport & CLI: runZelavisMcpStdio and zelavis mcp [stdio|tools|call|ping] work end-to-end", async (t) => {
  const runtime = await boot({
    systemStore: createMemorySystemStore(),
    resolvePrincipal: () => ({ id: "owner", type: "user", permissions: ["*"] }),
  });
  t.after(() => runtime.close());

  const httpServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const port = httpServer.address().port;
    const webRes = await runtime.fetch(
      new Request(`http://127.0.0.1:${port}${req.url}`, {
        method: req.method,
        headers: req.headers,
        ...(hasBody && chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => httpServer.close(() => resolve())));
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}/zelavis`;

  // 1. CLI subcommands: ping, tools, call
  const captureCli = async (args) => {
    const lines = [];
    const realLog = console.log;
    console.log = (...parts) => lines.push(parts.join(" "));
    try {
      await runMcpCommand([...args, "--url", baseUrl]);
    } finally {
      console.log = realLog;
    }
    return lines.join("\n");
  };

  const pingOut = JSON.parse(await captureCli(["ping", "--json"]));
  assert.equal(pingOut.ok, true);

  const toolsOut = JSON.parse(await captureCli(["tools", "--json"]));
  assert.ok(Array.isArray(toolsOut.tools) && toolsOut.tools.length >= 415);

  const callOut = JSON.parse(
    await captureCli(["call", "getRuntimeAccess", "--data", "{}", "--json"]),
  );
  assert.equal(callOut.structuredContent?.principal?.id, "owner");

  // 2. End-to-end Stdio JSON-RPC session via `zelavis mcp stdio --url ...` over PassThrough streams
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  let stdoutBuffer = "";
  const pendingWaiters = [];
  const messages = [];

  stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    let newlineIndex = stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = stdoutBuffer.slice(0, newlineIndex).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        const parsed = JSON.parse(line);
        messages.push(parsed);
        while (pendingWaiters.length > 0) {
          const waiter = pendingWaiters.shift();
          waiter();
        }
      }
      newlineIndex = stdoutBuffer.indexOf("\n");
    }
  });

  const nextResponse = async (id) => {
    while (true) {
      const found = messages.find((msg) => msg.id === id);
      if (found) return found;
      await new Promise((resolve) => pendingWaiters.push(resolve));
    }
  };

  const stdioSessionPromise = runMcpCommand(["stdio", "--url", baseUrl], {
    stdin,
    stdout,
    stderr,
  });

  const sendRpc = (payload) => {
    stdin.write(`${JSON.stringify(payload)}\n`);
  };

  sendRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "zelavis-test-stdio-client", version: "1.0.0" },
    },
  });

  const initResp = await nextResponse(1);
  assert.equal(initResp.result.protocolVersion, "2025-06-18");
  assert.equal(initResp.result.serverInfo.name, "zelavis");

  sendRpc({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });

  sendRpc({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });
  const listResp = await nextResponse(2);
  assert.ok(Array.isArray(listResp.result.tools));
  assert.ok(listResp.result.tools.length >= 415);

  sendRpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "getRuntimeAccess",
      arguments: {},
    },
  });
  const callResp = await nextResponse(3);
  assert.equal(callResp.result.isError ?? false, false);
  assert.equal(callResp.result.structuredContent.principal.id, "owner");

  // Closing stdin terminates the Stdio MCP server cleanly with no hanging handles.
  stdin.end();
  await stdioSessionPromise;

  // Also verify direct in-process `runZelavisMcpStdio` + `createZelavisMcpHttpHandler` exports.
  assert.equal(typeof createZelavisMcpHttpHandler, "function");
  assert.equal(typeof runZelavisMcpStdio, "function");
  assert.equal(typeof deriveMcpToolsFromRoutes, "function");
  assert.equal(typeof createZelavisClient({ baseUrl }).mcp.listTools, "function");
});

test("App capability projections share live schemas, isolate callers, and do not run workload code during discovery", async (t) => {
  const { openTemporaryDatabase } = await import("./_database.mjs");
  const { createMemoryWorkloadsStore } = await import("../dist/app/workloads/index.js");
  const { runCli } = await import("../dist/cli/commands.js");
  const { api } = await openTemporaryDatabase(t, { crossTenantRefresh: false });
  const acme = api.forTenant("acme");
  const fields = [{ name: "title", field: { _tag: "TextField", label: "Title", required: true } }];
  await acme.schemas.save({ collection: "posts", version: 1, fields });
  await api.forTenant("other").schemas.save({ collection: "secret", version: 1, fields });
  const workload = {
    id: "workload1",
    projectId: "test-app",
    name: "echo",
    type: "function",
    enabled: true,
    code: workloadContractSource({ input: Schema.Struct({ title: Schema.String }), output: Schema.Struct({ title: Schema.String }) }) +
      `globalThis.zelavisTestWorkloadImported = true;
      /** Echo the supplied title. */
      export default async function handle({ request }) { return request.json(); }`,
    createdAt: "2026-11-30",
    updatedAt: "2026-11-30",
  };
  const counter = {
    ...workload, id: "entity1", name: "counter", type: "entity",
    code: workloadContractSource({ messages: {
      increment: { input: Schema.Struct({ amount: Schema.Number }), description: "Increase the counter." },
      reset: { input: Schema.Struct({ reason: Schema.String }) },
    } }) + "export default async function handle(message) { return { state: message.payload }; }",
  };
  t.after(() => { delete globalThis.zelavisTestWorkloadImported; });
  const p = await platform(t, {
    subsystems: {
      auth: false,
      database: api,
      workloads: { store: createMemoryWorkloadsStore([workload, counter]) },
      appCapabilities: { projectId: "test-app" },
    },
  });
  const writer = { id: "writer", type: "user", permissions: ["database.read", "database.write"], metadata: { tenantId: "acme" } };
  p.as({ ...writer, permissions: [...writer.permissions, "workloads.manage"] });
  const author = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (url, init) => p.through(
      String(url).replace("/runtime/projects/test-app/proxy/zelavis/api/v1/workloads", "/workloads"),
      init,
    ),
  });
  const createdWorkload = await author.workloads("test-app").create({
    type: "function", name: "authored",
    code: "export default ({request}) => request.json();",
    contract: { input: Schema.Struct({ value: Schema.Number }), description: "Locally authored contract." },
  });
  assert.match(createdWorkload.code, /^export const workloadContract = /);
  p.as(writer);
  const app = p.client.app();
  const manifest = await app.capabilities();
  const authored = manifest.capabilities.find((entry) => entry.name === "workloads.functions.authored");
  assert.equal(authored.description, "Locally authored contract.");
  assert.equal(authored.inputSchema.properties.value.type, "number");
  const post = manifest.resources.find((resource) => resource.name === "posts");
  assert.equal(post.schema.properties.title.description, "Title");
  assert.equal((await app.types()).source.includes("readonly title: string"), true);
  assert.ok((await app.openApi()).paths["/zelavis/api/v1/app/collections/posts"]);
  const tools = await app.mcp.listTools();
  assert.ok(tools.some((tool) => tool.name === "collections.posts.create"));
  const echo = tools.find((tool) => tool.name === "workloads.functions.echo");
  assert.equal(echo.inputSchema.properties.title.type, "string");
  assert.equal(echo.outputSchema.properties.title.type, "string");
  const increment = tools.find((tool) => tool.name === "workloads.entities.counter.send.increment");
  assert.equal(increment.description, "Increase the counter.");
  assert.equal(increment.inputSchema.properties.payload.properties.amount.type, "number");
  assert.ok(increment.inputSchema.required.includes("payload"));
  assert.ok((await app.openApi()).paths["/zelavis/api/v1/app/workloads/entities/counter/{entityId}/send/increment"]);
  assert.match((await app.types()).source, /increment\(input:.*amount: number/);
  assert.equal(globalThis.zelavisTestWorkloadImported, undefined);
  assert.deepEqual(await app.workloads.functions.echo({ title: "hello" }), { title: "hello" });
  const entity = app.workloads.entities.counter("first");
  const invalid = await app.mcp.callTool(increment.name, { entityId: "first", payload: { amount: "wrong" } });
  assert.equal(invalid.isError, true);
  await assert.rejects(entity.send({ tag: "increment", payload: { amount: "wrong" } }), (error) => error.status === 400);
  const sent = await app.mcp.callTool(increment.name, { entityId: "first", payload: { amount: 2 } });
  assert.equal(sent.structuredContent.message.tag, "increment");
  assert.equal((await entity.messages.reset({ payload: { reason: "SDK" } })).message.tag, "reset");
  const cliMessage = await p.cli(runCli, ["app", "entity", "counter", "first", "message", "reset", "--data", '{"payload":{"reason":"CLI"}}']);
  assert.equal(cliMessage.message.tag, "reset");

  const created = await app.collections.posts.create({ data: { title: "SDK" }, id: "sdk-post" });
  assert.equal(created.data.title, "SDK");
  const toolResult = await app.mcp.callTool("collections.posts.get", { id: "sdk-post" });
  assert.equal(toolResult.structuredContent?.data?.title, "SDK");

  p.as({ ...writer, metadata: { ...writer.metadata, authenticationTransport: "cookie" } });
  await assert.rejects(app.mcp.listTools(), /403/);
  const sameOriginApp = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    headers: { origin: "http://localhost" },
    fetch: p.through,
  }).app();
  assert.ok((await sameOriginApp.mcp.listTools()).some((tool) => tool.name === "collections.posts.get"));
  const cookieTool = await sameOriginApp.mcp.callTool("collections.posts.create", { data: { title: "Cookie" } });
  assert.equal(cookieTool.structuredContent?.data?.title, "Cookie");
  p.as(writer);
  const cliList = await p.cli(runCli, ["app", "collection", "posts", "list"]);
  assert.ok(cliList.documents.some((doc) => doc.id === "sdk-post"));

  const help = await p.cli(runCli, ["app", "collection", "posts", "--help"]);
  assert.ok(help.capabilities.some((capability) => capability.name === "collections.posts.create"));

  // Exercise the Gateway's real route and forwarder with a remote Project transport.
  const { createProjectGatewayRoutes } = await import("../dist/platform/project-gateway.js");
  const { toResponse } = await import("../dist/core/runtime/request-dispatcher.js");
  const gateway = createProjectGatewayRoutes({
    projects: {
      view: async () => ({ id: "test-app" }),
      remoteRoute: async () => ({
        nodeId: "app-node",
        placement: { epoch: 1 },
        send: async (message) => {
          assert.equal(new Headers(message.headers).get("authorization"), null);
          assert.deepEqual(message.gateway.permissions, ["database.read", "database.write"]);
          const response = await p.runtime.fetch(new Request(`http://project.test${message.path}`, {
            method: message.method,
            headers: message.headers,
            body: message.body,
          }), {
            principal: { ...writer, permissions: message.gateway.permissions, metadata: { tenantId: message.gateway.tenantId } },
          });
          return { status: response.status, headers: [...response.headers], body: new Uint8Array(await response.arrayBuffer()) };
        },
      }),
    },
    unavailableProjectsResponse: () => ({ status: 503 }),
    projectErrorResponse: (error) => { throw error; },
  });
  const gatewayApp = createZelavisClient({
    baseUrl: "https://platform.test",
    rootPath: "/ops",
    headers: { authorization: "Bearer platform-credential" },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      const target = new URL(url);
      const path = target.pathname.split("/test-app/")[1];
      const appPath = path.startsWith("app/");
      const id = `runtime.projects.${appPath ? "app" : "mcp"}.${request.method.toLowerCase()}`;
      const route = gateway.find((entry) => entry.id === id);
      return toResponse(await route.handler({
        request,
        query: target.searchParams,
        params: { projectId: "test-app", ...(appPath ? { path: path.slice(4) } : {}) },
        principal: {
          id: writer.id,
          type: writer.type,
          metadata: writer.metadata,
          grants: [
            { permission: "project.data.write", scope: { type: "project", projectId: "test-app" } },
            { permission: "*", scope: { type: "project", projectId: "other-app" } },
          ],
        },
      }));
    },
  }).app("test-app");
  assert.ok((await gatewayApp.openApi()).paths["/ops/api/v1/runtime/projects/test-app/app/collections/posts"]);
  assert.ok((await gatewayApp.capabilities()).capabilities.some((cap) =>
    cap.path === "/ops/api/v1/runtime/projects/test-app/app/collections/posts"));
  const gatewayTool = await gatewayApp.mcp.callTool("collections.posts.get", { id: "sdk-post" });
  assert.equal(gatewayTool.structuredContent?.data?.title, "SDK");

  const discover = await app.mcp.rpc("server/discover");
  assert.equal(discover.capabilities.tools.listChanged, true);
  const listen = async (mcp) => {
    const method = "subscriptions/listen";
    const protocol = "2026-07-28";
    const response = await mcp.request({
      jsonrpc: "2.0", id: "watch", method,
      params: { notifications: { toolsListChanged: true }, _meta: {
        "io.modelcontextprotocol/protocolVersion": protocol, "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }, { "mcp-method": method, "mcp-protocol-version": protocol });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    t.after(() => reader.cancel().catch(() => undefined));
    let buffer = "";
    const next = async () => {
      for (;;) {
        const index = buffer.indexOf("\n\n");
        if (index >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          if (frame.startsWith("data: ")) return JSON.parse(frame.slice(6));
          continue;
        }
        const result = await reader.read();
        assert.equal(result.done, false, "Subscription ended before the expected notification");
        buffer += result.value;
      }
    };
    assert.equal((await next()).method, "notifications/subscriptions/acknowledged");
    return next;
  };
  const directEvent = await listen(app.mcp);
  const gatewayEvent = await listen(gatewayApp.mcp);
  await acme.schemas.save({ collection: "updates", version: 1, fields });
  for (const next of [directEvent, gatewayEvent]) {
    const change = await next();
    assert.equal(change.method, "notifications/tools/list_changed");
    assert.equal(change.params._meta["io.modelcontextprotocol/subscriptionId"], "watch");
  }
  assert.ok((await gatewayApp.mcp.listTools()).some((tool) => tool.name === "collections.updates.list"));

  const { createInterface } = await import("node:readline");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const frames = createInterface({ input: stdout })[Symbol.asyncIterator]();
  const write = (method, id, params = {}) => stdin.write(JSON.stringify({
    jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method,
    params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    } },
  }) + "\n");
  const previousFetch = globalThis.fetch;
  globalThis.fetch = p.through;
  const relay = runMcpCommand(["stdio", "--app", "--url", "http://localhost/zelavis"], { stdin, stdout });
  try {
    write("subscriptions/listen", "stdio-watch", { notifications: { toolsListChanged: true } });
    assert.equal(JSON.parse((await frames.next()).value).method, "notifications/subscriptions/acknowledged");
    write("tools/list", "list-while-watching");
    assert.equal(JSON.parse((await frames.next()).value).id, "list-while-watching");
    write("notifications/cancelled", undefined, { requestId: "stdio-watch" });
    stdin.end();
    await relay;
  } finally {
    globalThis.fetch = previousFetch;
    stdin.destroy();
    stdout.destroy();
  }

  p.as({ ...writer, permissions: ["database.read"] });
  const readOnlyTools = await app.mcp.listTools();
  assert.ok(readOnlyTools.some((tool) => tool.name === "collections.posts.get"));
  assert.ok(readOnlyTools.every((tool) => tool.name !== "collections.posts.create"));
  await assert.rejects(app.collections.posts.create({ title: "Denied" }), (error) => error.status === 403);
  await assert.rejects(p.client.app(undefined, { tenantId: "other" }).capabilities(), (error) => error.status === 403);

  p.as(undefined);
  assert.deepEqual(await app.mcp.listTools(), []);
  assert.deepEqual((await app.capabilities()).resources, []);
  assert.deepEqual((await app.openApi()).paths, {});

  await acme.schemas.save({ collection: "posts", version: 2, fields, interfaces: { lenses: { mcp: false, openapi: false } } });
  await acme.schemas.activate("posts", 2);
  p.as(writer);
  assert.ok((await app.mcp.listTools()).every((tool) => !tool.name.startsWith("collections.posts.")));
  const openApi = await app.openApi();
  assert.equal(openApi.paths["/zelavis/api/v1/app/collections/posts"], undefined);
  assert.equal(openApi.components.schemas?.posts, undefined);
  assert.equal((await app.collections.posts.get("sdk-post")).data.title, "SDK");
});
