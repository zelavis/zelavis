import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createMemorySystemStore,
  executeGraphQL,
  graphqlInterfaceLens,
  zelavis,
} from "../dist/index.js";
import { APP_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { runAppCommand } from "../dist/cli/app.js";

const OWNER = { id: "owner", type: "user", permissions: ["*"] };

async function startLensServer(t) {
  const dir = mkdtempSync(join(tmpdir(), "zv-proto-lenses-"));
  const db = await openNodeDatabase({ directory: join(dir, "shards"), crossTenantRefresh: false });
  const tenant = db.api.forTenant(APP_TENANT_ID);

  await tenant.schemas.save({
    collection: "customers",
    version: 1,
    activate: true,
    description: "Customers",
    fields: [
      { name: "name", field: { _tag: "TextField", label: "Name", required: true } },
      { name: "tier", field: { _tag: "SelectField", label: "Tier", required: true, options: ["free", "pro", "enterprise"] } },
      { name: "notes", field: { _tag: "TextField", label: "Notes", required: false } },
    ],
  });
  await tenant.schemas.activate("customers", 1);

  await tenant.schemas.save({
    collection: "orders",
    version: 1,
    activate: true,
    description: "Orders",
    fields: [
      { name: "summary", field: { _tag: "TextField", label: "Summary", required: true } },
      { name: "total", field: { _tag: "NumberField", label: "Total", required: true } },
      { name: "status", field: { _tag: "SelectField", label: "Status", required: true, options: ["pending", "paid"] } },
      { name: "customer", field: { _tag: "ReferenceField", label: "Customer", required: true, collection: "customers" } },
    ],
  });
  await tenant.schemas.activate("orders", 1);

  await tenant.schemas.save({
    collection: "secrets",
    version: 1,
    activate: true,
    description: "Locked down secrets",
    interfaces: {
      enabled: true,
      lenses: { graphql: false, jsonrpc: false, odata: false, connect: false },
    },
    fields: [
      { name: "code", field: { _tag: "TextField", label: "Code", required: true } },
    ],
  });
  await tenant.schemas.activate("secrets", 1);

  await tenant.documents.createCollection({ name: "customers" });
  await tenant.documents.createCollection({
    name: "orders",
    measures: [{ name: "total", path: "total" }],
    edges: [{ name: "customer", path: "customer.id", collection: "customers" }],
  });

  await tenant.documents.insert({
    collection: "customers",
    id: "cust_1",
    data: { name: "Ada Lovelace", tier: "enterprise", notes: "VIP" },
  });
  await tenant.documents.insert({
    collection: "customers",
    id: "cust_2",
    data: { name: "Grace Hopper", tier: "pro", notes: "COBOL" },
  });

  await tenant.documents.insert({
    collection: "orders",
    id: "ord_1",
    data: { summary: "Analytical Engine", total: 400, status: "paid", customer: { collection: "customers", id: "cust_1" } },
  });
  await tenant.documents.insert({
    collection: "orders",
    id: "ord_2",
    data: { summary: "Compiler Manual", total: 150, status: "paid", customer: { collection: "customers", id: "cust_2" } },
  });
  await tenant.documents.insert({
    collection: "orders",
    id: "ord_3",
    data: { summary: "Babbage Parts", total: 250, status: "pending", customer: { collection: "customers", id: "cust_1" } },
  });

  const instance = await zelavis({
    role: "project",
    systemStore: createMemorySystemStore(),
    subsystems: {
      database: db.api,
      workloads: true,
      appCapabilities: { projectId: "shop" },
    },
    resolvePrincipal: async (ctx) => {
      const auth = ctx.request.headers.get("authorization");
      if (auth === "Bearer owner-token") return OWNER;
      return { id: "anon", type: "anonymous", permissions: [] };
    },
  });

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const port = server.address().port;
    const webRes = await instance.fetch(
      new Request(`http://127.0.0.1:${port}${req.url}`, {
        method: req.method,
        headers: req.headers,
        ...(hasBody && chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    if (webRes.body) {
      for await (const chunk of webRes.body) {
        res.write(chunk);
      }
    }
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await instance.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const client = createZelavisClient({
    baseUrl,
    headers: { authorization: "Bearer owner-token" },
  });

  return { baseUrl, db, tenant, client, app: client.app() };
}

test("Relay cursor pagination (edges/pageInfo), findByIds batching, and nested relation filter/aggregation pushdown", async (t) => {
  const { tenant, app } = await startLensServer(t);

  // 1. Direct zelavis/db findByIds deduplicates and pushes select projection
  const batched = await tenant.documents.findByIds({
    collection: "customers",
    ids: ["cust_1", "cust_2", "cust_1", "missing"],
    select: ["name"],
  });
  assert.equal(batched.length, 2);
  assert.deepEqual(batched[0].data, { name: "Ada Lovelace" });
  assert.equal("notes" in batched[0].data, false);

  // 2. Relay cursor pagination via GraphQL (first + after + edges + pageInfo + nested batched relation)
  const page1 = await app.graphql(`
    query {
      ordersList(first: 2) {
        edges {
          cursor
          node {
            id
            data { summary }
            customer { id data { name } }
          }
        }
        pageInfo { hasNextPage startCursor endCursor }
      }
    }
  `);
  assert.equal(page1.errors, undefined);
  assert.equal(page1.data.ordersList.edges.length, 2);
  assert.equal(page1.data.ordersList.pageInfo.hasNextPage, true);
  assert.ok(page1.data.ordersList.pageInfo.endCursor);
  assert.equal(page1.data.ordersList.edges[0].node.customer.data.name, "Ada Lovelace");

  const page2 = await app.graphql(
    `query ($after: String) {
      ordersList(first: 2, after: $after) {
        edges { cursor node { id data { summary } } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    { after: page1.data.ordersList.pageInfo.endCursor },
  );
  assert.equal(page2.errors, undefined);
  assert.equal(page2.data.ordersList.edges.length, 1);
  assert.equal(page2.data.ordersList.pageInfo.hasNextPage, false);
  assert.notEqual(page2.data.ordersList.edges[0].node.id, page1.data.ordersList.edges[0].node.id);

  // 3. Nested relation filter pushdown on query
  const entOrders = await app.collections.orders.query({
    related: [{ edge: "customer", equals: { tier: "enterprise" } }],
    select: ["summary", "total"],
  });
  assert.equal(entOrders.documents.length, 2);
  assert.deepEqual(
    entOrders.documents.map((d) => d.id).sort(),
    ["ord_1", "ord_3"],
  );
  assert.equal("status" in entOrders.documents[0].data, false);

  // 4. Nested relation filter pushdown on measure aggregation
  const entSum = await app.collections.orders.aggregate({
    measure: "total",
    op: "sum",
    related: [{ edge: "customer", equals: { tier: "enterprise" } }],
  });
  assert.equal(entSum.value, 650);
  assert.equal(entSum.documents, 2);

  // Empty relation match short-circuits cleanly
  const emptySum = await app.collections.orders.aggregate({
    measure: "total",
    op: "sum",
    related: [{ edge: "customer", equals: { tier: "free" } }],
  });
  assert.equal(emptySum.value, 0);
  assert.equal(emptySum.documents, 0);
});

test("GraphQL enforces complexity cost guards, expanded depth guards, circular fragment rejection, and per-request DataLoader cache", async (t) => {
  const { app } = await startLensServer(t);
  const schema = await app.graphqlSchema();
  assert.match(schema.sdl, /type PageInfo/);
  assert.match(schema.sdl, /type OrdersEdge/);
  assert.match(schema.sdl, /type Subscription/);
  assert.match(schema.sdl, /ordersChanged\(documentId: ID, after: String\): OrdersChangeEvent!/);

  // Circular fragment spread is rejected before execution
  const cyclic = await app.graphql(`
    fragment A on OrdersDocument { ...B }
    fragment B on OrdersDocument { ...A }
    query { ordersList(limit: 1) { documents { ...A } } }
  `);
  assert.ok(cyclic.errors && cyclic.errors.length > 0);
  assert.match(cyclic.errors[0].message, /Circular fragment/i);

  // Excessive complexity (huge list fan-out with nested relation) is rejected before hitting DB
  const expensive = await app.graphql(`
    query {
      a: ordersList(limit: 100) { documents { id data { summary total status } customer { id data { name tier notes } } } }
      b: ordersList(limit: 100) { documents { id data { summary total status } customer { id data { name tier notes } } } }
    }
  `);
  assert.ok(expensive.errors && expensive.errors.length > 0);
  assert.equal(expensive.errors[0].extensions?.code, "GRAPHQL_COMPLEXITY_EXCEEDED");

  // Direct unit check: per-request DataLoader deduplicates relation batches across aliased root fields
  const mockGraph = {
    format: "zelavis.capability-graph",
    version: 1,
    plane: "project",
    revision: "rev1",
    resources: [
      { id: "c1", kind: "collection", name: "customers", plane: "project", schema: { type: "object", properties: { name: { type: "string" } } } },
      { id: "c2", kind: "collection", name: "orders", plane: "project", schema: { type: "object", properties: { summary: { type: "string" } } }, dataLenses: { hasFullTextSearch: false, measures: [], edges: [{ name: "customer", targetCollection: "customers" }] } },
    ],
    capabilities: [
      { id: "collections.orders.get", name: "collections.orders.get", plane: "project", origin: { kind: "collection", collection: "orders", schemaVersion: 1, dataLens: "document" }, resource: "orders", action: "get", description: "Get order", http: { method: "GET", path: "/orders/:id", style: "rest" }, input: { pathParams: { id: { type: "string", required: true } }, queryParams: {}, combinedJsonSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }, semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false } },
      { id: "collections.customers.get", name: "collections.customers.get", plane: "project", origin: { kind: "collection", collection: "customers", schemaVersion: 1, dataLens: "document" }, resource: "customers", action: "get", description: "Get customer", http: { method: "GET", path: "/customers/:id", style: "rest" }, input: { pathParams: { id: { type: "string", required: true } }, queryParams: {}, combinedJsonSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }, semantics: { readOnly: true, destructive: false, idempotent: true, openWorld: false } },
    ],
  };
  const proj = graphqlInterfaceLens.project(mockGraph);
  let batchCalls = 0;
  const res = await executeGraphQL({
    projection: proj,
    query: `query {
      first: ordersGet(id: "o1") { id customer { data { name } } }
      second: ordersGet(id: "o2") { id customer { data { name } } }
    }`,
    invokeCapability: async (_cap, args) => ({
      status: 200,
      body: { id: args.id, collection: "orders", version: 1, createdAt: "", updatedAt: "", data: { summary: "S", customer: { collection: "customers", id: "c1" } } },
    }),
    resolveRelatedDocuments: async (_col, ids) => {
      batchCalls += 1;
      const m = new Map();
      for (const id of ids) m.set(id, { id, collection: "customers", version: 1, createdAt: "", updatedAt: "", data: { name: "Ada" } });
      return m;
    },
  });
  assert.equal(res.errors, undefined);
  assert.equal(res.data.first.customer.data.name, "Ada");
  assert.equal(res.data.second.customer.data.name, "Ada");
  // Even with concurrent sibling branches, cache hits once populated; bounded <= 2 and never N+1
  assert.ok(batchCalls <= 2);
});

test("GraphQL real-time SSE subscriptions stream live zelavis/db domain events with field pushdown", async (t) => {
  const { app } = await startLensServer(t);

  // Non-streaming POST rejects subscription with clear guidance
  const nonStream = await app.graphql(`subscription { ordersChanged { eventId type documentId } }`);
  assert.equal(nonStream.errors?.[0]?.extensions?.code, "GRAPHQL_SUBSCRIPTION_REQUIRES_STREAM");

  // Stream replay of existing domain events + live mutation via GET /app/graphql/subscriptions
  const subPromise = app.graphqlSubscribe(
    `subscription {
      ordersChanged {
        eventId
        type
        collection
        documentId
        document { id data { summary } }
      }
    }`,
    { maxEvents: 1, pollMs: 50, windowMs: 3000 },
  );

  // Trigger a live write shortly after subscribing so the SSE stream captures it!
  setTimeout(() => {
    void app.collections.orders.create({
      id: "ord_live_1",
      data: { summary: "Live Streamed Order", total: 99, status: "paid", customer: { collection: "customers", id: "cust_1" } },
    });
  }, 120);

  const response = await subPromise;
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const sseBody = await response.text();
  assert.match(sseBody, /event: next/);
  assert.match(sseBody, /Live Streamed Order/);
  assert.match(sseBody, /ord_live_1/);
  assert.match(sseBody, /event: complete/);
});

test("JSON-RPC 2.0 + OpenRPC 1.3.2 lens executes single, batch, rpc.discover, _projection pushdown, and enforces opt-out", async (t) => {
  const { baseUrl, app } = await startLensServer(t);

  const openRpc = await app.openRpc();
  assert.equal(openRpc.openrpc, "1.3.2");
  const methodNames = openRpc.methods.map((m) => m.name);
  assert.ok(methodNames.includes("collections.orders.list"));
  assert.ok(!methodNames.includes("collections.secrets.list"), "jsonrpc:false hides secrets collection");

  // Single call with pushed-down _projection (select + flat row format)
  const single = await app.jsonRpc("collections.orders.list", {
    limit: 2,
    _projection: { select: ["summary"], format: "row" },
  });
  assert.equal(single.jsonrpc, "2.0");
  assert.equal(single.error, undefined);
  assert.equal(single.result.rows.length, 2);
  assert.equal("total" in single.result.rows[0], false);

  // Batch call including rpc.discover + get + unknown method error
  const batch = await app.jsonRpcBatch([
    { id: "d", method: "rpc.discover" },
    { id: "g", method: "collections.customers.get", params: { id: "cust_1" } },
    { id: "m", method: "collections.secrets.list" },
  ]);
  assert.equal(batch.length, 3);
  assert.equal(batch[0].result.openrpc, "1.3.2");
  assert.equal(batch[1].result.data.name, "Ada Lovelace");
  assert.equal(batch[2].error.code, -32601);

  // Notification (no id) returns HTTP 204
  const notifyRes = await fetch(`${baseUrl}/zelavis/api/v1/app/jsonrpc`, {
    method: "POST",
    headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "collections.orders.list", params: { limit: 1 } }),
  });
  assert.equal(notifyRes.status, 204);
});

test("OData v4 lens serves service document, CSDL $metadata, $select/$filter/$orderby/$top/$count/$expand, and CRUD", async (t) => {
  const { baseUrl, app } = await startLensServer(t);

  const service = await app.odataService();
  const setNames = service.value.map((v) => v.name);
  assert.ok(setNames.includes("orders"));
  assert.ok(setNames.includes("customers"));
  assert.ok(!setNames.includes("secrets"), "odata:false hides secrets collection");

  const metadata = await app.odataMetadata();
  assert.match(metadata.xml, /edmx:Edmx[^>]*Version="4\.0"/);
  assert.match(metadata.xml, /EntitySet Name="orders"/);
  assert.match(metadata.xml, /NavigationProperty Name="customer"/);

  // Query with $filter + $select + $orderby + $count + $expand
  const queried = await app.odataQuery("orders", {
    $filter: "status eq 'paid' and total gt 200",
    $select: "summary,total",
    $orderby: "total desc",
    $count: true,
    $expand: "customer",
  });
  assert.equal(queried["@odata.count"], 1);
  assert.equal(queried.value.length, 1);
  assert.equal(queried.value[0].summary, "Analytical Engine");
  assert.equal(queried.value[0].total, 400);
  assert.equal(queried.value[0].status, undefined, "$select pushed down to DB");
  assert.equal(queried.value[0].customer.name, "Ada Lovelace", "$expand resolved customer relation");

  // Paren entity lookup `/odata/customers('cust_2')` + OData-Version header
  const parenRes = await fetch(`${baseUrl}/zelavis/api/v1/app/odata/customers('cust_2')`, {
    headers: { authorization: "Bearer owner-token" },
  });
  assert.equal(parenRes.status, 200);
  assert.equal(parenRes.headers.get("odata-version"), "4.0");
  const parenJson = await parenRes.json();
  assert.equal(parenJson.name, "Grace Hopper");

  // OData POST create + PATCH update + DELETE
  const createRes = await fetch(`${baseUrl}/zelavis/api/v1/app/odata/customers`, {
    method: "POST",
    headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
    body: JSON.stringify({ _id: "cust_odata", name: "Alan Turing", tier: "enterprise" }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created._id, "cust_odata");

  const patchRes = await fetch(`${baseUrl}/zelavis/api/v1/app/odata/customers/cust_odata`, {
    method: "PATCH",
    headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
    body: JSON.stringify({ notes: "Enigma" }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.notes, "Enigma");

  const delRes = await fetch(`${baseUrl}/zelavis/api/v1/app/odata/customers/cust_odata`, {
    method: "DELETE",
    headers: { authorization: "Bearer owner-token" },
  });
  assert.equal(delRes.status, 204);
});

test("gRPC / Connect lens projects proto3 schema, executes unary RPCs with field_mask pushdown, and works through CLI", async (t) => {
  const { baseUrl, app } = await startLensServer(t);

  const protoDoc = await app.protoSchema();
  assert.match(protoDoc.proto, /syntax = "proto3";/);
  assert.match(protoDoc.proto, /service ZelavisAppService/);
  assert.match(protoDoc.proto, /rpc ListOrders\(ListOrdersRequest\) returns \(ListOrdersResponse\);/);
  assert.doesNotMatch(protoDoc.proto, /Secrets/, "connect:false hides secrets collection");

  // Connect unary RPC with snake_case field_mask pushdown
  const listRes = await app.connectCall("ListOrders", {
    limit: 2,
    field_mask: ["summary"],
  });
  assert.equal(listRes.documents.length, 2);
  assert.ok("summary" in listRes.documents[0].data);
  assert.equal("total" in listRes.documents[0].data, false);

  // Connect error code mapping on unknown method (404 unimplemented)
  const errRes = await fetch(`${baseUrl}/zelavis/api/v1/app/connect/zelavis.app.v1.ZelavisAppService/NoSuchRpc`, {
    method: "POST",
    headers: { authorization: "Bearer owner-token", "content-type": "application/json", "connect-protocol-version": "1" },
    body: JSON.stringify({}),
  });
  assert.equal(errRes.status, 404);
  const errJson = await errRes.json();
  assert.equal(errJson.code, "unimplemented");

  // CLI smoke check for jsonrpc, odata, proto, connect
  const logs = [];
  const origLog = console.log;
  const origWrite = process.stdout.write.bind(process.stdout);
  let written = "";
  console.log = (...a) => logs.push(a.join(" "));
  process.stdout.write = (chunk) => { written += String(chunk); return true; };
  try {
    await runAppCommand(["proto", "--url", `${baseUrl}/zelavis`, "--token", "owner-token"]);
    await runAppCommand(["jsonrpc", "collections.customers.get", "--data", '{"id":"cust_1"}', "--url", `${baseUrl}/zelavis`, "--token", "owner-token"]);
    await runAppCommand(["odata", "customers", "--data", '{"$top":1}', "--url", `${baseUrl}/zelavis`, "--token", "owner-token"]);
    await runAppCommand(["connect", "GetCustomers", "--data", '{"id":"cust_2"}', "--url", `${baseUrl}/zelavis`, "--token", "owner-token"]);
  } finally {
    console.log = origLog;
    process.stdout.write = origWrite;
  }
  assert.match(written, /syntax = "proto3"/);
  assert.match(logs[0], /Ada Lovelace/);
  assert.match(logs[1], /@odata\.context/);
  assert.match(logs[2], /Grace Hopper/);
});
