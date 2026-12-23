import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runAppCommand } from "../dist/cli/app.js";
import { createInterfaceLensRegistry } from "../dist/core/capabilities/index.js";
import { APP_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createMemorySystemStore, zelavis } from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

const OWNER = { id: "owner", type: "user", permissions: ["*"] };

async function bootAppRuntime(t) {
  let principal = OWNER;
  const dir = mkdtempSync(join(tmpdir(), "zv-graphql-"));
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
      appCapabilities: { projectId: "shop" },
    },
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const through = (input, init) => runtime.fetch(new Request(input, init));
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: through,
  });

  return {
    runtime,
    through,
    client,
    as: (next) => {
      principal = next;
    },
  };
}

async function seedShopSchemas(runtime, tenantId = APP_TENANT_ID) {
  const tenant = runtime.database.forTenant(tenantId);

  await tenant.schemas.save({
    collection: "customers",
    version: 1,
    activate: true,
    description: "Storefront customer directory.",
    fields: [
      { name: "name", field: { _tag: "TextField", label: "Name", required: true } },
      { name: "tier", field: { _tag: "SelectField", label: "Tier", required: true, options: ["free", "pro", "enterprise"] } },
    ],
  });
  await tenant.schemas.activate("customers", 1);

  await tenant.schemas.save({
    collection: "orders",
    version: 1,
    activate: true,
    description: "Customer purchase orders.",
    fields: [
      { name: "summary", field: { _tag: "TextField", label: "Summary", required: true } },
      { name: "total", field: { _tag: "NumberField", label: "Total", required: true, min: 0 } },
      { name: "status", field: { _tag: "SelectField", label: "Status", required: true, options: ["pending", "paid", "shipped"] } },
      { name: "customer", field: { _tag: "ReferenceField", label: "Customer", required: true, collection: "customers" } },
    ],
  });
  await tenant.schemas.activate("orders", 1);

  await tenant.schemas.save({
    collection: "articles",
    version: 1,
    activate: true,
    description: "Public storefront announcements.",
    interfaces: { publicRead: true },
    fields: [
      { name: "title", field: { _tag: "TextField", label: "Title", required: true } },
    ],
  });
  await tenant.schemas.activate("articles", 1);

  await tenant.schemas.save({
    collection: "internal_audit",
    version: 1,
    activate: true,
    description: "Internal-only audit log hidden from GraphQL.",
    interfaces: { lenses: { graphql: false } },
    fields: [
      { name: "note", field: { _tag: "TextField", label: "Note", required: true } },
    ],
  });
  await tenant.schemas.activate("internal_audit", 1);
}

test("graphql lens: projects SDL, ReferenceField edges, Data Lenses, and __schema/__type introspection", async (t) => {
  const registry = createInterfaceLensRegistry();
  assert.ok(registry.get("graphql"), "graphql lens must be registered in defaultInterfaceLensRegistry");

  const { runtime, client } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);

  const app = client.app();
  const { revision, sdl } = await app.graphqlSchema();
  assert.ok(typeof revision === "string" && revision.length > 0);
  assert.match(sdl, /type CustomersDocument/);
  assert.match(sdl, /type OrdersDocument/);
  assert.match(sdl, /customer: CustomersDocument/);
  assert.match(sdl, /ordersSearch\(/);
  assert.match(sdl, /ordersAggregate\(/);
  assert.match(sdl, /createOrders\(/);
  assert.match(sdl, /updateOrders\(/);
  assert.match(sdl, /deleteOrders\(/);
  // Collection opted out via `lenses: { graphql: false }` must never appear in GraphQL SDL.
  assert.equal(sdl.includes("InternalAudit"), false);
  assert.equal(sdl.includes("internalAudit"), false);

  // Standard GraphQL introspection (`__schema` and `__type`).
  const intro = await app.graphql(`
    query Introspect {
      __schema {
        queryType { name }
        mutationType { name }
      }
      orderDoc: __type(name: "OrdersDocument") {
        name
        kind
        fields {
          name
        }
      }
    }
  `);
  assert.equal(intro.errors, undefined);
  assert.equal(intro.data.__schema.queryType.name, "Query");
  assert.equal(intro.data.__schema.mutationType.name, "Mutation");
  const orderDocFieldNames = intro.data.orderDoc.fields.map((f) => f.name);
  assert.equal(orderDocFieldNames.includes("customer"), true);
  assert.equal(orderDocFieldNames.includes("data"), true);
});

test("graphql lens: executes CRUD mutations, variables, fragments, directives, Data Lenses, and batched ReferenceField relations", async (t) => {
  const { runtime, client } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);
  const app = client.app();

  // 1. Sequential mutations with variables to create a customer and two orders.
  const createdCustomer = await app.graphql(
    `
      mutation CreateCustomer($name: String!, $tier: String!) {
        c1: createCustomers(id: "cust_1", data: { name: $name, tier: $tier }) {
          __typename
          id
          data { name tier }
        }
      }
    `,
    { name: "Ada Lovelace", tier: "enterprise" },
  );
  assert.equal(createdCustomer.errors, undefined);
  assert.equal(createdCustomer.data.c1.__typename, "CustomersDocument");
  assert.equal(createdCustomer.data.c1.data.name, "Ada Lovelace");

  const createdOrders = await app.graphql(
    `
      mutation SeedOrders($ref: JSON!) {
        o1: createOrders(id: "ord_1", data: { summary: "Titanium laptop stand", total: 120, status: "paid", customer: $ref }) {
          id
          data { summary total status }
        }
        o2: createOrders(id: "ord_2", data: { summary: "Mechanical keyboard", total: 280, status: "shipped", customer: $ref }) {
          id
          data { summary total status }
        }
      }
    `,
    { ref: { collection: "customers", id: "cust_1" } },
  );
  assert.equal(createdOrders.errors, undefined);
  assert.equal(createdOrders.data.o1.id, "ord_1");
  assert.equal(createdOrders.data.o2.id, "ord_2");

  // 2. Query with named fragment, aliases, @include/@skip directives, and nested ReferenceField relation!
  const listWithRelation = await app.graphql(
    `
      fragment CustomerBrief on CustomersDocument {
        id
        data {
          name
          tier @include(if: $showTier)
        }
      }
      query ListOrders($showTier: Boolean!, $hideStatus: Boolean!) {
        ordersList(limit: 10) {
          documents {
            id
            data {
              summary
              total
              status @skip(if: $hideStatus)
            }
            customer {
              ...CustomerBrief
            }
          }
        }
      }
    `,
    { showTier: true, hideStatus: true },
    "ListOrders",
  );
  assert.equal(listWithRelation.errors, undefined);
  const docs = listWithRelation.data.ordersList.documents;
  assert.equal(docs.length, 2);
  for (const doc of docs) {
    assert.equal(doc.customer.id, "cust_1");
    assert.equal(doc.customer.data.name, "Ada Lovelace");
    assert.equal(doc.customer.data.tier, "enterprise");
    assert.equal("status" in doc.data, false);
  }

  // 3. Data Lenses via GraphQL: full-text `ordersSearch` + measure `ordersAggregate`.
  const searchRes = await app.graphql(`
    query {
      ordersSearch(search: "titanium") {
        documents {
          id
          data { summary }
          customer { data { name } }
        }
      }
      ordersAggregate(measure: "total", op: "sum")
    }
  `);
  assert.equal(searchRes.errors, undefined);
  assert.equal(searchRes.data.ordersSearch.documents.length, 1);
  assert.equal(searchRes.data.ordersSearch.documents[0].id, "ord_1");
  assert.equal(searchRes.data.ordersSearch.documents[0].customer.data.name, "Ada Lovelace");
  assert.equal(searchRes.data.ordersAggregate.value, 400);

  // 4. Update + Delete mutations.
  const updated = await app.graphql(`
    mutation {
      updateOrders(id: "ord_1", data: { status: "shipped" }) {
        id
        version
        data { status }
      }
    }
  `);
  assert.equal(updated.errors, undefined);
  assert.equal(updated.data.updateOrders.data.status, "shipped");

  const deleted = await app.graphql(`
    mutation {
      deleteOrders(id: "ord_2") {
        deleted
        id
      }
    }
  `);
  assert.equal(deleted.errors, undefined);
  assert.deepEqual(deleted.data.deleteOrders, { deleted: true, id: "ord_2" });
});

test("graphql lens: enforces publicRead, per-lens opt-out, Tenant isolation, CSRF origin guard, and query depth bounds", async (t) => {
  const { runtime, through, client, as } = await bootAppRuntime(t);
  await seedShopSchemas(runtime, APP_TENANT_ID);
  await seedShopSchemas(runtime, "tenant-a");

  // Seed one public article in default tenant and one order in tenant-a.
  await client.app().collections.articles.create({ id: "art_1", data: { title: "Launch Day" } });
  await client.app(undefined, { tenantId: "tenant-a" }).collections.customers.create({
    id: "ca_1",
    data: { name: "Tenant A User", tier: "pro" },
  });

  // Anonymous caller: sees publicRead `articlesList`, cannot see or query `ordersList`.
  as({ id: "anon", type: "anonymous", permissions: [] });
  const anonRes = await client.app().graphql(`
    query {
      articlesList { documents { id data { title } } }
      ordersList { documents { id } }
    }
  `);
  assert.equal(anonRes.data.articlesList.documents.length, 1);
  assert.equal(anonRes.data.articlesList.documents[0].data.title, "Launch Day");
  assert.equal(anonRes.data.ordersList, null);
  assert.ok(anonRes.errors?.some((e) => /Cannot query field "ordersList"/.test(e.message)));

  // Tenant-B caller without `database.inspect` cannot address `tenant-a` via `?tenantId=tenant-a`.
  as({ id: "user-b", type: "user", permissions: ["database.read"], metadata: { tenantId: "tenant-b" } });
  const crossTenantRes = await through("http://localhost/zelavis/api/v1/app/graphql?tenantId=tenant-a", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: "{ customersList { documents { id } } }" }),
  });
  assert.equal(crossTenantRes.status, 403);

  // Cross-origin browser request is refused with 403.
  as(OWNER);
  const crossOrigin = await through("http://localhost/zelavis/api/v1/app/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ query: "{ __typename }" }),
  });
  assert.equal(crossOrigin.status, 403);

  // Over-deep query (> MAX_GRAPHQL_DEPTH) is rejected cleanly without crashing.
  const deepQuery = "{ a { b { c { d { e { f { g { h { i { j { k { l { m { n } } } } } } } } } } } } } }";
  const deepRes = await client.app().graphql(deepQuery);
  assert.ok(deepRes.errors?.some((e) => /selection depth exceeds limit/i.test(e.message)));
});

test("graphql lens: executes App workloads and works through zelavis app graphql / graphql-schema CLI", async (t) => {
  const { runtime, client } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);

  // Register a function workload on this App project.
  await client.json("/workloads", {
    method: "POST",
    body: {
      projectId: "shop",
      type: "function",
      name: "calculate-tax",
      description: "Compute sales tax for a subtotal.",
      inputSchema: {
        type: "object",
        required: ["subtotal"],
        properties: {
          subtotal: { type: "number", description: "Pre-tax subtotal." },
        },
      },
      code: `export default async function handler(ctx) {
        const body = await ctx.request.json();
        return { subtotal: body.subtotal, tax: Math.round(body.subtotal * 0.2 * 100) / 100 };
      }`,
    },
  });

  const taxRes = await client.app().graphql(`
    mutation {
      invokeCalculateTax(subtotal: 150)
    }
  `);
  assert.equal(taxRes.errors, undefined);
  assert.deepEqual(taxRes.data.invokeCalculateTax, { subtotal: 150, tax: 30 });

  // Verify `zelavis app graphql-schema` and `zelavis app graphql` CLI commands over real HTTP.
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const port = server.address().port;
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
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}/zelavis`;

  const capture = async (args) => {
    const lines = [];
    const realLog = console.log;
    console.log = (...parts) => lines.push(parts.join(" "));
    try {
      await runAppCommand([...args, "--url", baseUrl]);
    } finally {
      console.log = realLog;
    }
    return lines.join("\n");
  };

  const schemaOut = JSON.parse(await capture(["graphql-schema", "--json"]));
  assert.match(schemaOut.sdl, /invokeCalculateTax/);

  const queryOut = JSON.parse(
    await capture(["graphql", "mutation { invokeCalculateTax(subtotal: 50) }"]),
  );
  assert.deepEqual(queryOut.data.invokeCalculateTax, { subtotal: 50, tax: 10 });
});
