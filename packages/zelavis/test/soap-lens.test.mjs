import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runAppCommand } from "../dist/cli/app.js";
import {
  createInterfaceLensRegistry,
  SOAP_1_1_ENVELOPE_NS,
  SOAP_1_2_ENVELOPE_NS,
} from "../dist/core/capabilities/index.js";
import { APP_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createMemorySystemStore, zelavis } from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

const OWNER = { id: "owner", type: "user", permissions: ["*"] };

async function bootAppRuntime(t) {
  let principal = OWNER;
  const dir = mkdtempSync(join(tmpdir(), "zv-soap-"));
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
      { name: "active", field: { _tag: "BooleanField", label: "Active", required: false } },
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
    description: "Hidden from SOAP lens.",
    interfaces: { lenses: { soap: false } },
    fields: [
      { name: "note", field: { _tag: "TextField", label: "Note", required: true } },
    ],
  });
  await tenant.schemas.activate("internal_audit", 1);
}

test("SOAP lens is registered and projects a live WSDL 1.1 / XSD 1.0 contract", async (t) => {
  const { runtime, client, through } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);

  const registry = createInterfaceLensRegistry();
  assert.ok(registry.get("soap"), "soap lens should be registered by default");

  const app = client.app();
  const wsdlDoc = await app.wsdl();
  assert.ok(wsdlDoc.revision.length > 0);
  assert.match(wsdlDoc.wsdl, /<wsdl:definitions/);
  assert.match(wsdlDoc.wsdl, /<xsd:schema/);
  assert.match(wsdlDoc.wsdl, /name="CreateCustomers"/);
  assert.match(wsdlDoc.wsdl, /name="GetCustomers"/);
  assert.match(wsdlDoc.wsdl, /name="ListCustomers"/);
  assert.match(wsdlDoc.wsdl, /name="SearchCustomers"/);
  assert.match(wsdlDoc.wsdl, /name="AggregateOrders"/);
  assert.match(wsdlDoc.wsdl, /soapAction="urn:zelavis:app:soap#CreateCustomers"/);
  assert.match(wsdlDoc.wsdl, /<soap:address location="http:\/\/localhost\/zelavis\/api\/v1\/app\/soap"\/>/);
  // Opted-out collection must not appear in WSDL
  assert.doesNotMatch(wsdlDoc.wsdl, /InternalAudit/);

  // Classic `?wsdl` query on `/app/soap` also serves WSDL 1.1
  const wsdlQueryRes = await through("http://localhost/zelavis/api/v1/app/soap?wsdl");
  assert.equal(wsdlQueryRes.status, 200);
  assert.match(wsdlQueryRes.headers.get("content-type") ?? "", /application\/wsdl\+xml/);
  const wsdlQueryXml = await wsdlQueryRes.text();
  assert.match(wsdlQueryXml, /name="CreateCustomers"/);
});

test("SOAP 1.1 and SOAP 1.2 execute CRUD and Data-Lens operations with schema-aware XML coercion", async (t) => {
  const { runtime, client } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);
  const app = client.app();

  // SOAP 1.1: Create customer with boolean + XML special characters
  const created = await app.soap("CreateCustomers", {
    data: { name: "Ada & Grace <Labs>", tier: "enterprise", active: true },
  }, { version: "1.1" });
  assert.equal(created.status, 200);
  assert.equal(created.version, "1.1");
  assert.equal(created.fault, undefined);
  assert.match(created.xml, new RegExp(SOAP_1_1_ENVELOPE_NS));
  const customerId = created.result.id;
  assert.equal(created.result.data.name, "Ada & Grace <Labs>");
  assert.equal(created.result.data.tier, "enterprise");
  assert.equal(created.result.data.active, true);

  // SOAP 1.2: Get customer and update it
  const fetched = await app.soap("GetCustomers", { id: customerId }, { version: "1.2" });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.version, "1.2");
  assert.match(fetched.xml, new RegExp(SOAP_1_2_ENVELOPE_NS));
  assert.equal(fetched.result.data.name, "Ada & Grace <Labs>");

  const updated = await app.soap("UpdateCustomers", {
    id: customerId,
    data: { tier: "pro" },
  }, { version: "1.2" });
  assert.equal(updated.status, 200);
  assert.equal(updated.result.data.tier, "pro");

  // Create two orders and run Data-Lens aggregation over SOAP 1.1
  await app.soap("CreateOrders", { data: { summary: "Starter Pack", total: 120 } });
  await app.soap("CreateOrders", { data: { summary: "Enterprise Add-on", total: 380 } });

  const agg = await app.soap("AggregateOrders", { measure: "total", op: "sum" });
  assert.equal(agg.status, 200);
  assert.equal(agg.result.value, 500);

  // Delete customer over SOAP 1.1
  const deleted = await app.soap("DeleteCustomers", { id: customerId });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.result.deleted, true);
});

test("SOAP enforces XXE/DTD protection, nesting bounds, publicRead, lens opt-out, Tenant isolation, and CSRF", async (t) => {
  const { runtime, client, through, as } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);
  const app = client.app();

  // Seed a public article as owner
  const art = await app.soap("CreateArticles", { data: { title: "SOAP Release Notes" } });
  assert.equal(art.status, 200);

  // 1. XXE / DTD attack is unconditionally rejected
  const xxeRes = await app.soapRaw(
    `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<soap:Envelope xmlns:soap="${SOAP_1_1_ENVELOPE_NS}">
  <soap:Body><ListArticles/></soap:Body>
</soap:Envelope>`,
  );
  assert.equal(xxeRes.status, 400);
  assert.match(xxeRes.xml, /DTD and ENTITY declarations are forbidden/);

  // 2. Excessive XML nesting depth is rejected
  const openTags = "<a>".repeat(30);
  const closeTags = "</a>".repeat(30);
  const deepRes = await app.soapRaw(
    `<soap:Envelope xmlns:soap="${SOAP_1_2_ENVELOPE_NS}"><soap:Body>${openTags}x${closeTags}</soap:Body></soap:Envelope>`,
    { version: "1.2" },
  );
  assert.equal(deepRes.status, 400);
  assert.match(deepRes.xml, /soap:Sender/);
  assert.match(deepRes.xml, /nesting depth exceeds/);

  // 3. Unknown operation returns 404 SOAP Fault
  const unknownRes = await app.soap("NonExistentOperation", {}, { version: "1.2" });
  assert.equal(unknownRes.status, 404);
  assert.equal(unknownRes.fault?.code, "soap:Sender");
  assert.match(unknownRes.fault?.message ?? "", /Unknown SOAP operation/);

  // 4. Opted-out collection (`lenses: { soap: false }`) is refused
  const hiddenRes = await app.soap("ListInternalAudit");
  assert.equal(hiddenRes.status, 404);

  // 5. Cross-origin CSRF request is blocked with 403 SOAP Fault
  const csrfRes = await through("http://localhost/zelavis/api/v1/app/soap", {
    method: "POST",
    headers: {
      "content-type": "text/xml; charset=utf-8",
      origin: "https://evil.example",
    },
    body: `<soap:Envelope xmlns:soap="${SOAP_1_1_ENVELOPE_NS}"><soap:Body><ListArticles/></soap:Body></soap:Envelope>`,
  });
  assert.equal(csrfRes.status, 403);
  assert.match(await csrfRes.text(), /Cross-origin SOAP request refused/);

  // 6. Anonymous caller can read `publicRead` collection via SOAP, cannot write or read private collections
  as(undefined);
  const anonWsdl = await app.wsdl();
  assert.match(anonWsdl.wsdl, /name="ListArticles"/);
  assert.doesNotMatch(anonWsdl.wsdl, /name="CreateArticles"/);
  assert.doesNotMatch(anonWsdl.wsdl, /name="ListCustomers"/);

  const anonRead = await app.soap("ListArticles");
  assert.equal(anonRead.status, 200);
  assert.equal(anonRead.result.documents.length, 1);
  assert.equal(anonRead.result.documents[0].data.title, "SOAP Release Notes");

  const anonWrite = await app.soap("CreateArticles", { data: { title: "Unauthorized" } });
  assert.equal(anonWrite.status, 404);

  // 7. Cross-tenant access without `database.inspect` is rejected
  as({ id: "user-1", type: "user", permissions: ["database.read"] });
  const tenantBlocked = await client.app(undefined, { tenantId: "other-tenant" }).soap("ListArticles");
  assert.equal(tenantBlocked.status, 403);
});

test("SOAP executes App workloads and works via `zelavis app wsdl` and `zelavis app soap` CLI", async (t) => {
  const { runtime, client } = await bootAppRuntime(t);
  await seedShopSchemas(runtime);

  await client.json("/workloads", {
    method: "POST",
    body: {
      projectId: "shop",
      type: "function",
      name: "calculate-tax",
      description: "Calculates sales tax for a subtotal.",
      inputSchema: {
        type: "object",
        required: ["subtotal"],
        properties: { subtotal: { type: "number" } },
      },
      code: `export default async function handler(ctx) {
        const body = await ctx.request.json();
        return { subtotal: body.subtotal, tax: Math.round(body.subtotal * 0.2 * 100) / 100, total: Math.round(body.subtotal * 1.2 * 100) / 100 };
      }`,
    },
  });

  // Invoke workload over SOAP via SDK
  const app = client.app();
  const wsdlDoc = await app.wsdl();
  assert.match(wsdlDoc.wsdl, /name="InvokeCalculateTax"/);

  const fnRes = await app.soap("InvokeCalculateTax", { subtotal: 50 });
  assert.equal(fnRes.status, 200);
  assert.equal(fnRes.result.tax, 10);
  assert.equal(fnRes.result.total, 60);

  // Spin up a real HTTP server to verify CLI `zelavis app wsdl` & `zelavis app soap`
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const response = await runtime.fetch(
      new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: req.headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/zelavis`;

  const logs = [];
  const stdoutChunks = [];
  const origLog = console.log;
  const origWrite = process.stdout.write.bind(process.stdout);
  console.log = (...args) => logs.push(args.join(" "));
  process.stdout.write = (chunk, ...rest) => {
    stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    return true;
  };
  try {
    await runAppCommand(["wsdl", "--url", baseUrl]);
    assert.match(stdoutChunks.join(""), /<wsdl:definitions/);
    assert.match(stdoutChunks.join(""), /InvokeCalculateTax/);

    await runAppCommand([
      "soap",
      "InvokeCalculateTax",
      "--data",
      JSON.stringify({ subtotal: 200 }),
      "--url",
      baseUrl,
    ]);
    const parsed = JSON.parse(logs.at(-1));
    assert.equal(parsed.status, 200);
    assert.equal(parsed.result.tax, 40);
    assert.equal(parsed.result.total, 240);
  } finally {
    console.log = origLog;
    process.stdout.write = origWrite;
  }
});
