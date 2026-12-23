import assert from "node:assert/strict";
import test from "node:test";

import {
  AssistantToolArgumentError,
  createAssistantToolbox,
  createModelAssistantResponder,
  createOpenRouterModel,
  createProjectReadTools,
  createMemorySystemStore,
  createAssistantManager,
  Zelavis,
} from "../dist/index.js";

const projectsManager = {
  list: async () => [{ id: "p1" }, { id: "p2" }],
  get: async (id) => ({ id }),
  logs: async (id) => [`log for ${id}`],
};

function toolbox(audit = async () => {}, tools = createProjectReadTools(() => projectsManager)) {
  return createAssistantToolbox({ tools, audit });
}

const viewsP1 = {
  id: "u1", type: "user",
  grants: [
    { permission: "project.view", scope: { type: "project", projectId: "p1" } },
  ],
};
const admin = { id: "root", type: "user", permissions: ["*"] };

test("tools are advertised only to callers who could use them", () => {
  const box = toolbox();
  assert.deepEqual(box.advertise(viewsP1).map((t) => t.name), ["get_project"]);
  assert.deepEqual(
    box.advertise(admin).map((t) => t.name).sort(),
    ["get_project", "list_projects", "project_logs"],
  );
  assert.deepEqual(box.advertise({ id: "nobody", type: "user" }), []);
});

test("authority comes from the call's arguments, not from what was advertised", async () => {
  const box = toolbox();
  const own = await box.run(viewsP1, { name: "get_project", arguments: { projectId: "p1" } });
  assert.equal(own.ok, true);

  const other = await box.run(viewsP1, { name: "get_project", arguments: { projectId: "p2" } });
  assert.equal(other.ok, false);
  assert.equal(other.refusal.code, "forbidden");
  assert.deepEqual(other.refusal.requires.scope, { type: "project", projectId: "p2" });

  // A tool that was never advertised is still gated at execution.
  const hidden = await box.run(viewsP1, { name: "list_projects", arguments: {} });
  assert.equal(hidden.ok, false);
  assert.equal(hidden.refusal.code, "forbidden");
});

test("malformed arguments and unknown tools are structured refusals", async () => {
  const box = toolbox();
  for (const args of [undefined, null, "p1", [], {}, { projectId: 7 }, { projectId: "" }]) {
    const result = await box.run(admin, { name: "get_project", arguments: args });
    assert.equal(result.ok, false, JSON.stringify(args));
    assert.equal(result.refusal.code, "invalid_arguments");
  }
  const unknown = await box.run(admin, { name: "drop_everything", arguments: {} });
  assert.equal(unknown.refusal.code, "unknown_tool");
});

test("every call is audited with principal, arguments and decision", async () => {
  const records = [];
  const box = toolbox(async (record) => { records.push(record); });
  await box.run(viewsP1, { name: "get_project", arguments: { projectId: "p1" } });
  await box.run(viewsP1, { name: "get_project", arguments: { projectId: "p2" } });
  await box.run(viewsP1, { name: "get_project", arguments: {} });
  assert.deepEqual(
    records.map((r) => [r.principalId, r.tool, r.decision]),
    [["u1", "get_project", "allowed"], ["u1", "get_project", "denied"], ["u1", "get_project", "invalid"]],
  );
  assert.equal(JSON.parse(records[1].arguments).projectId, "p2");
});

test("a call that cannot be audited does not run", async () => {
  let ran = false;
  const box = createAssistantToolbox({
    audit: async () => { throw new Error("store down"); },
    tools: [{
      name: "touch", description: "", parameters: { type: "object" },
      advertisedPermissions: ["x"],
      access: (args) => ({ permissions: ["x"], parsed: args }),
      execute: async () => { ran = true; return {}; },
    }],
  });
  const result = await box.run({ id: "u", type: "user", permissions: ["x"] },
    { name: "touch", arguments: {} });
  assert.equal(result.ok, false);
  assert.equal(result.refusal.code, "audit_unavailable");
  assert.equal(ran, false);
});

test("a failing tool reports a refusal instead of ending the run, and oversized results are cut", async () => {
  const box = createAssistantToolbox({
    audit: async () => {},
    tools: [
      { name: "boom", description: "", parameters: { type: "object" }, advertisedPermissions: [],
        access: () => ({ permissions: [], parsed: {} }),
        execute: async () => { throw new Error("nope"); } },
      { name: "big", description: "", parameters: { type: "object" }, advertisedPermissions: [],
        access: () => ({ permissions: [], parsed: {} }),
        execute: async () => "x".repeat(100_000) },
    ],
  });
  const boom = await box.run(admin, { name: "boom", arguments: {} });
  assert.equal(boom.refusal.code, "failed");
  const big = await box.run(admin, { name: "big", arguments: {} });
  assert.equal(big.truncated, true);
  assert.ok(big.value.length < 20_000);
  assert.throws(() => { throw new AssistantToolArgumentError("x"); }, /x/);
});

function scriptedModel(script) {
  const seen = [];
  return {
    seen,
    name: "scripted",
    async generate(input) {
      seen.push(input);
      return script[Math.min(seen.length - 1, script.length - 1)](input);
    },
  };
}

test("the model responder runs tools with the caller's authority and relays refusals", async () => {
  const model = scriptedModel([
    () => ({ content: "", toolCalls: [{ id: "c1", name: "get_project", arguments: { projectId: "p2" } }] }),
    () => ({ content: "You cannot view p2.", toolCalls: [] }),
  ]);
  const responder = createModelAssistantResponder({ model, toolbox: toolbox() });
  const thread = { id: "t", ownerId: "u1", title: "", messages: [
    { id: "m", role: "user", content: "show p2", createdAt: "" }], createdAt: "", updatedAt: "" };
  const reply = await responder.respond({ thread, prompt: "show p2", principal: viewsP1 });

  assert.equal(reply.content, "You cannot view p2.");
  assert.deepEqual(model.seen[0].tools.map((t) => t.name), ["get_project"]);
  const toolMessage = model.seen[1].messages.find((m) => m.role === "tool");
  assert.equal(JSON.parse(toolMessage.content).refusal.code, "forbidden");
});

test("a model that keeps calling tools is stopped", async () => {
  const model = scriptedModel([
    () => ({ content: "", toolCalls: [{ id: "c", name: "list_projects", arguments: {} }] }),
  ]);
  const responder = createModelAssistantResponder({ model, toolbox: toolbox(), maxSteps: 3 });
  const thread = { id: "t", ownerId: "root", title: "", messages: [], createdAt: "", updatedAt: "" };
  const reply = await responder.respond({ thread, prompt: "x", principal: admin });
  assert.equal(model.seen.length, 3);
  assert.deepEqual(model.seen[2].tools, [], "the last step offers no tools");
  assert.match(reply.content, /allowed number of steps/);
});

test("OpenRouter adapter maps messages, tools and tool calls, and never echoes the key", async () => {
  let request;
  const model = createOpenRouterModel({
    apiKey: "sk-secret", model: "vendor/model",
    fetch: async (url, init) => {
      request = { url: String(url), init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ choices: [{ message: {
        content: null,
        tool_calls: [{ id: "a", type: "function", function: { name: "get_project", arguments: '{"projectId":"p1"}' } },
          { id: "b", type: "function", function: { name: "get_project", arguments: "{not json" } }],
      } }] }), { status: 200 });
    },
  });
  const result = await model.generate({
    messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }],
    tools: [{ name: "get_project", description: "d", parameters: { type: "object" } }],
  });
  assert.equal(request.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(request.init.headers.authorization, "Bearer sk-secret");
  assert.equal(request.body.tools[0].function.name, "get_project");
  assert.deepEqual(result.toolCalls[0], { id: "a", name: "get_project", arguments: { projectId: "p1" } });
  assert.equal(result.toolCalls[1].arguments, "{not json");

  const failing = createOpenRouterModel({
    apiKey: "sk-secret", model: "m",
    fetch: async () => { throw new Error("connect failed with Bearer sk-secret"); },
  });
  await assert.rejects(failing.generate({ messages: [], tools: [] }),
    (error) => !error.message.includes("sk-secret") && error.name === "AssistantModelError");
  const refused = createOpenRouterModel({
    apiKey: "k", model: "m", fetch: async () => new Response("no", { status: 401 }),
  });
  await assert.rejects(refused.generate({ messages: [], tools: [] }), /401/);
  assert.throws(() => createOpenRouterModel({ apiKey: "k", model: "m", url: "http://example.com/x" }), /HTTPS/);
});

test("Zelavis wires a model to the caller's authority and audits in its System Store", async () => {
  const model = scriptedModel([
    () => ({ content: "", toolCalls: [{ id: "c1", name: "list_projects", arguments: {} }] }),
    () => ({ content: "done", toolCalls: [] }),
  ]);
  const zv = new Zelavis({ assistant: { model } });
  const principal = { id: "chatter", type: "user", permissions: ["assistant.use"] };
  const call = (path, init) => zv.fetch(
    new Request(`http://localhost/zelavis/api/v1/runtime/assistant${path}`, init), { principal });
  const created = await (await call("/threads", { method: "POST",
    headers: { "content-type": "application/json" }, body: "{}" })).json();
  const response = await call(`/threads/${created.thread.id}/messages`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: "list them" }) });
  assert.equal(response.status, 201);
  assert.deepEqual(model.seen[0].tools, [], "chat permission alone advertises nothing");
  const toolMessage = model.seen[1].messages.find((m) => m.role === "tool");
  assert.equal(JSON.parse(toolMessage.content).refusal.code, "forbidden");
});

import { createServer } from "node:http";
import { createPlatformLog } from "../dist/core/runtime/platform-log.js";
import {
  createPlatformStatusTool,
  createProjectDatabaseTools,
  createServerReadTools,
} from "../dist/index.js";
import { createProjectForwarder } from "../dist/platform/project-gateway.js";
import { createAssistantProjectReader } from "../dist/platform/assistant-project-reader.js";

test("platform_status summarizes Projects by runtime state", async () => {
  const box = createAssistantToolbox({
    audit: async () => {},
    tools: [createPlatformStatusTool(() => ({
      runtime: "node",
      list: async () => [
        { id: "a", runtime: { status: "running" } },
        { id: "b", runtime: { status: "running" } },
        { id: "c", runtime: { status: "stopped" } },
      ],
    }))],
  });
  const result = await box.run(admin, { name: "platform_status", arguments: {} });
  assert.deepEqual(result.value.projects, { total: 3, byStatus: { running: 2, stopped: 1 } });
  assert.equal((await box.run(viewsP1, { name: "platform_status", arguments: {} })).refusal.code, "forbidden");
});

function dbBox(reader) {
  return createAssistantToolbox({ audit: async () => {}, tools: createProjectDatabaseTools(reader) });
}

test("database tools are scoped to the Project named in the call and validate every argument", async () => {
  const calls = [];
  const box = dbBox(async (input) => {
    calls.push(input);
    return { status: 200, body: { collections: [{ name: "posts" }], documents: [{ id: "1", data: { t: "x" }, version: 3 }] } };
  });
  const list = await box.run(viewsP1, { name: "list_collections", arguments: { projectId: "p1" } });
  assert.deepEqual(list.value.collections, ["posts"]);
  assert.equal(calls[0].query.get("tenantId"), "zelavis-app");

  const rows = await box.run(viewsP1, {
    name: "read_collection", arguments: { projectId: "p1", collection: "posts", limit: 5 },
  });
  assert.deepEqual(rows.value.records, [{ id: "1", data: { t: "x" } }]);
  assert.deepEqual(calls[1].body, { tenantId: "zelavis-app", limit: 5 });

  const before = calls.length;
  const other = await box.run(viewsP1, { name: "read_collection", arguments: { projectId: "p2", collection: "posts" } });
  assert.equal(other.refusal.code, "forbidden");
  for (const args of [
    { projectId: "p1", collection: "../secrets" },
    { projectId: "p1", collection: "a/b" },
    { projectId: "p1", collection: "posts", limit: 500 },
    { projectId: "p1", collection: "posts", limit: 1.5 },
    { projectId: "p1", collection: "posts", tenantId: "x y" },
    { projectId: "p1", collection: "posts", tenantId: "service:zelavis-auth" },
    { projectId: "p1", collection: "posts", extra: 1 },
    { projectId: "p1", collection: "a:b" },
    { projectId: "p1" },
  ]) {
    const result = await box.run(viewsP1, { name: "read_collection", arguments: args });
    assert.equal(result.refusal?.code, "invalid_arguments", JSON.stringify(args));
  }
  assert.equal(calls.length, before, "nothing reached the Project for refused calls");
});

test("a Project's error becomes a refusal the model can relay", async () => {
  const box = dbBox(async () => ({ status: 403, body: { error: "Missing required permission" } }));
  const result = await box.run(viewsP1, { name: "list_collections", arguments: { projectId: "p1" } });
  assert.equal(result.refusal.code, "failed");
  assert.match(result.refusal.message, /Missing required permission/);
});

test("the Assistant reaches a real Project runtime with only the caller's database read authority", async () => {
  const seen = [];
  const child = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      seen.push({ method: request.method, url: request.url, body, authority: request.headers["x-zelavis-authority"],
        cookie: request.headers.cookie });
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.url.includes("/query")
        ? { documents: [{ id: "d1", data: { title: "hi" } }] }
        : { collections: [{ name: "posts" }] }));
    });
  });
  await new Promise((resolve) => child.listen(0, "127.0.0.1", resolve));
  const claims = [];
  try {
    const forward = createProjectForwarder({
      projects: {
        get: async (id) => ({ id, recipe: { name: "@zelavis/app", version: "1.0.0" }, runtime: { status: "running", url: `http://127.0.0.1:${child.address().port}` } }),
        view: async (id) => ({ id, recipe: { name: "@zelavis/app", version: "1.0.0" }, runtime: { status: "running", url: `http://127.0.0.1:${child.address().port}` } }),
        signGatewayAuthority: async (_id, value) => { claims.push(value); return "signed"; },
      },
      fabric: {
        getProjectPlacement: async (id) => ({
          identity: { type: "project", workloadId: id, scopeId: "s" }, state: "active", generation: 1, runtimeNodeId: "n",
        }),
        getNode: async () => ({ status: "ready" }),
      },
      unavailableProjectsResponse: () => ({ status: 503 }),
      projectErrorResponse: () => ({ status: 500 }),
    });
    const box = dbBox(createAssistantProjectReader(forward));
    const reader = {
      id: "reader", type: "user",
      permissions: ["assistant.use", "project.settings.manage"],
      grants: [{ permission: "project.view", scope: { type: "project", projectId: "p1" } }],
    };
    const result = await box.run(reader, {
      name: "read_collection", arguments: { projectId: "p1", collection: "posts", limit: 3 },
    });
    assert.deepEqual(result.value.records, [{ id: "d1", data: { title: "hi" } }]);
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/zelavis/api/v1/database/documents/posts/query");
    assert.deepEqual(JSON.parse(seen[0].body), { tenantId: "zelavis-app", limit: 3 });
    assert.equal(seen[0].authority, "signed");
    assert.equal(seen[0].cookie, undefined, "no Platform credentials are relayed");
    // Only database read authority is signed: not settings, not runtime management.
    assert.deepEqual([...claims[0].permissions].sort(), ["database.inspect", "database.read"]);
    assert.equal(claims[0].subject, "reader");
  } finally {
    child.close();
  }
});

test("database tools can only reach the app tenant, never identity records", async () => {
  const seen = [];
  const box = dbBox(async (input) => { seen.push(input); return { status: 200, body: { collections: [], documents: [] } }; });
  const asker = { id: "u", type: "user", permissions: ["*"] };
  const listing = await box.run(asker, { name: "list_collections", arguments: { projectId: "p1", tenantId: "service:zelavis-auth" } });
  assert.equal(listing.refusal.code, "invalid_arguments");
  await box.run(asker, { name: "list_collections", arguments: { projectId: "p1" } });
  await box.run(asker, { name: "read_collection", arguments: { projectId: "p1", collection: "posts" } });
  assert.equal(seen.length, 2);
  assert.equal(seen[0].query.get("tenantId"), "zelavis-app");
  assert.equal(seen[1].body.tenantId, "zelavis-app");
});

test("credential-shaped values are removed from what a tool returns", async () => {
  const box = createAssistantToolbox({
    audit: async () => {},
    tools: [{
      name: "leaky", description: "", parameters: { type: "object" }, advertisedPermissions: [],
      access: () => ({ permissions: [], parsed: {} }),
      execute: async () => ({
        line: "connecting with Authorization: Bearer abcdef1234567890 and ZELAVIS_BOOTSTRAP_TOKEN=0123456789abcdef0123",
        key: "sk-or-v1-abcdefghijklmnop1234",
        session: "zvs_abcdef123456",
        jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
        pem: "-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----",
        nested: { password: "hunter2hunter2", apiKey: "k", note: "fine", list: ["cookie: zelavis_session=abc"] },
      }),
    }],
  });
  const result = await box.run(admin, { name: "leaky", arguments: {} });
  const text = JSON.stringify(result.value);
  for (const secret of ["abcdef1234567890", "0123456789abcdef0123", "abcdefghijklmnop1234",
    "zvs_abcdef123456", "eyJhbGciOiJIUzI1NiJ9", "MIIB", "hunter2hunter2", "zelavis_session=abc"]) {
    assert.ok(!text.includes(secret), `${secret} leaked: ${text}`);
  }
  assert.equal(result.value.nested.note, "fine");
});

test("a chat about one Project cannot reach another, or the whole installation", async () => {
  const seen = [];
  const box = createAssistantToolbox({
    audit: async (record) => { seen.push(record); },
    tools: [
      ...createProjectReadTools(() => projectsManager),
      createPlatformStatusTool(() => ({ runtime: "node", list: async () => [] })),
    ],
  });
  const everywhere = { id: "u", type: "user", permissions: ["*"] };
  const chat = { threadId: "t", projectId: "p1" };

  assert.deepEqual(box.advertise(everywhere, chat).map((t) => t.name).sort(), ["get_project", "project_logs"],
    "system-wide tools are not offered in a Project chat");
  assert.ok(box.advertise(everywhere).some((t) => t.name === "list_projects"), "but they are outside one");

  const own = await box.run(everywhere, { name: "get_project", arguments: { projectId: "p1" } }, chat);
  assert.equal(own.ok, true);
  const other = await box.run(everywhere, { name: "get_project", arguments: { projectId: "p2" } }, chat);
  assert.equal(other.refusal.code, "forbidden");
  assert.match(other.refusal.message, /only work on that Project/);
  const wide = await box.run(everywhere, { name: "list_projects", arguments: {} }, chat);
  assert.equal(wide.refusal.code, "forbidden");
  const status = await box.run(everywhere, { name: "platform_status", arguments: {} }, chat);
  assert.equal(status.refusal.code, "forbidden");
  assert.deepEqual(seen.filter((r) => r.decision === "denied").map((r) => r.reason),
    Array(3).fill("outside the chat's Project"));

  // Outside a Project chat the caller's own authority is all that limits it.
  assert.equal((await box.run(everywhere, { name: "get_project", arguments: { projectId: "p2" } }, { threadId: "t" })).ok, true);
});

test("collection_schema, search_collection, list_time_series and read_time_series enforce arguments and tenant scope", async () => {
  const calls = [];
  const box = dbBox(async (input) => {
    calls.push(input);
    return {
      status: 200,
      body: {
        schemas: [{ version: 1, active: true, fields: [{ name: "title", type: "string" }] }],
        documents: [{ id: "d1", data: { title: "hello" } }],
        series: ["cpu.load"],
        points: [{ timestamp: 1000, value: 42 }],
      },
    };
  });

  const schema = await box.run(viewsP1, { name: "collection_schema", arguments: { projectId: "p1", collection: "posts" } });
  assert.equal(schema.ok, true);
  assert.equal(schema.value.collection, "posts");
  assert.equal(schema.value.schemas.length, 1);
  assert.equal(calls[0].path, "zelavis/api/v1/database/schemas/posts");
  assert.equal(calls[0].query.get("tenantId"), "zelavis-app");

  const searched = await box.run(viewsP1, {
    name: "search_collection",
    arguments: { projectId: "p1", collection: "posts", search: "hello", limit: 3 },
  });
  assert.equal(searched.ok, true);
  assert.deepEqual(searched.value.records, [{ id: "d1", data: { title: "hello" } }]);
  assert.deepEqual(calls[1].body, { tenantId: "zelavis-app", search: "hello", limit: 3 });

  const seriesList = await box.run(viewsP1, { name: "list_time_series", arguments: { projectId: "p1" } });
  assert.equal(seriesList.ok, true);
  assert.deepEqual(seriesList.value.series, ["cpu.load"]);
  assert.equal(calls[2].path, "zelavis/api/v1/database/timeseries/series");

  const seriesPoints = await box.run(viewsP1, {
    name: "read_time_series",
    arguments: { projectId: "p1", series: "cpu.load", start: 500, end: 1500, limit: 5 },
  });
  assert.equal(seriesPoints.ok, true);
  assert.deepEqual(seriesPoints.value.points, [{ timestamp: 1000, value: 42 }]);
  assert.deepEqual(calls[3].body, { tenantId: "zelavis-app", start: 500, end: 1500, limit: 5, order: "desc" });

  assert.equal((await box.run(viewsP1, { name: "search_collection", arguments: { projectId: "p1", collection: "posts", search: "   " } })).refusal.code, "invalid_arguments");
  assert.equal((await box.run(viewsP1, { name: "read_time_series", arguments: { projectId: "p1", series: "../bad" } })).refusal.code, "invalid_arguments");
  assert.equal((await box.run(viewsP1, { name: "collection_schema", arguments: { projectId: "p2", collection: "posts" } })).refusal.code, "forbidden");
});

test("server_logs and server_processes enforce system-wide permissions and filter logs", async () => {
  const log = createPlatformLog();
  log.record({ level: "info", source: "http", message: "started" });
  log.record({ level: "error", source: "request", message: "boom", correlationId: "deadbeef01" });
  const box = createAssistantToolbox({
    audit: async () => {},
    tools: createServerReadTools({
      platformLog: () => log,
      diagnostics: () => ({
        processes: async () => ({ generatedAt: "2026-11-29T00:00:00.000Z", processes: [{ pid: 100, command: "zelavis serve" }], duplicates: [] }),
      }),
    }),
  });

  const logsReader = { id: "ops", type: "user", permissions: ["server.logs.read"] };
  const debugReader = { id: "dbg", type: "user", permissions: ["server.debug.read"] };
  assert.deepEqual(box.advertise(logsReader).map((t) => t.name), ["server_logs"]);
  assert.deepEqual(box.advertise(debugReader).map((t) => t.name), ["server_processes"]);
  assert.deepEqual(box.advertise(admin, { projectId: "p1" }), [], "server tools are never offered inside a Project chat");

  const filtered = await box.run(logsReader, {
    name: "server_logs",
    arguments: { level: "error", correlationId: "deadbeef01", limit: 5 },
  });
  assert.equal(filtered.ok, true);
  assert.equal(filtered.value.entries.length, 1);
  assert.equal(filtered.value.entries[0].message, "boom");
  assert.equal((await box.run(logsReader, { name: "server_processes", arguments: {} })).refusal.code, "forbidden");

  const procs = await box.run(debugReader, { name: "server_processes", arguments: {} });
  assert.equal(procs.ok, true);
  assert.equal(procs.value.processes[0].pid, 100);
});

test("per-owner thread index avoids full-store thread scans and cleans up on deleteOwnerThreads", async () => {
  const base = createMemorySystemStore();
  let threadListScans = 0;
  const store = {
    ...base,
    list: async (namespace) => {
      if (namespace === "assistant-threads") threadListScans += 1;
      return base.list(namespace);
    },
  };
  const manager = createAssistantManager({ store });
  const alice1 = await manager.create("alice", { title: "Alice 1" });
  const alice2 = await manager.create("alice", { title: "Alice 2", projectId: "p1" });
  const bob1 = await manager.create("bob", { title: "Bob 1" });
  const scansAfterBootstrap = threadListScans;

  // Subsequent list/create calls for indexed owners use the owner index, not a full namespace scan.
  const listedAlice = await manager.list("alice");
  assert.equal(listedAlice.length, 2);
  assert.deepEqual(listedAlice.map((t) => t.id).sort(), [alice1.id, alice2.id].sort());
  const alice3 = await manager.create("alice", { title: "Alice 3" });
  assert.equal(threadListScans, scansAfterBootstrap, "indexed owner operations do not scan all threads");

  await manager.delete(alice3.id, "alice");
  assert.equal((await manager.list("alice")).length, 2);

  const deletedIds = [];
  const removed = await manager.deleteOwnerThreads("alice", async (threadId) => { deletedIds.push(threadId); });
  assert.equal(removed, 2);
  assert.deepEqual(deletedIds.sort(), [alice1.id, alice2.id].sort());
  assert.deepEqual(await manager.list("alice"), []);
  assert.equal((await manager.list("bob")).length, 1);
  assert.equal((await manager.list("bob"))[0].id, bob1.id);
});
