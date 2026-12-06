import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildSoapRequestEnvelope,
  createAppCapabilitiesEndpointGroup,
  executeGraphQL,
  executeSoapRequest,
  graphqlInterfaceLens,
  parseSoapResponseEnvelope,
  projectDataFields,
  soapInterfaceLens,
} from "../dist/index.js";
import { APP_TENANT_ID } from "../dist/db/naming.js";
import { openNodeDatabase } from "../dist/db/node-host.js";
import { createMemorySystemStore, zelavis } from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

const OWNER = { id: "owner", type: "user", permissions: ["*"] };

async function openTempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "zv-lens-kernel-"));
  const db = await openNodeDatabase({ directory: join(dir, "shards"), crossTenantRefresh: false });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

async function seedSchemas(tenant) {
  await tenant.schemas.save({
    collection: "customers",
    version: 1,
    activate: true,
    description: "Customers",
    fields: [
      { name: "name", field: { _tag: "TextField", label: "Name", required: true } },
      { name: "tier", field: { _tag: "SelectField", label: "Tier", required: true, options: ["free", "pro", "enterprise"] } },
      { name: "secretBio", field: { _tag: "TextField", label: "Secret Bio", required: false } },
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
      { name: "heavyPayload", field: { _tag: "TextField", label: "Heavy Payload", required: false } },
      { name: "customer", field: { _tag: "ReferenceField", label: "Customer", required: true, collection: "customers" } },
    ],
  });
  await tenant.schemas.activate("orders", 1);
}

test("zelavis/db projects selected fields inside findMany and findById while filtering on unselected fields", async (t) => {
  const db = await openTempDb(t);
  const tenant = db.api.forTenant(APP_TENANT_ID);
  await seedSchemas(tenant);

  await tenant.documents.createCollection({ name: "customers" });
  await tenant.documents.createCollection({ name: "orders" });
  const c1 = await tenant.documents.insert({
    collection: "customers",
    id: "cust_1",
    data: { name: "Ada Lovelace", tier: "enterprise", secretBio: "VERY_LARGE_UNSELECTED_BLOB" },
  });
  await tenant.documents.insert({
    collection: "orders",
    id: "ord_1",
    data: {
      summary: "Analytical Engine",
      total: 400,
      status: "paid",
      heavyPayload: "X".repeat(2048),
      customer: { collection: "customers", id: c1.id },
    },
  });
  await tenant.documents.insert({
    collection: "orders",
    id: "ord_2",
    data: {
      summary: "Draft Order",
      total: 50,
      status: "pending",
      heavyPayload: "Y".repeat(2048),
      customer: { collection: "customers", id: c1.id },
    },
  });

  // Filter on unselected field `status`, project only `summary`
  const paid = await tenant.documents.findMany({
    collection: "orders",
    where: [{ path: "status", op: "eq", value: "paid" }],
    select: ["summary"],
  });
  assert.equal(paid.length, 1);
  assert.deepEqual(paid[0].data, { summary: "Analytical Engine" });
  assert.equal("heavyPayload" in paid[0].data, false);
  assert.equal("status" in paid[0].data, false);

  // findById also honors `select`
  const fetched = await tenant.documents.findById({
    collection: "customers",
    id: "cust_1",
    select: ["name"],
  });
  assert.deepEqual(fetched?.data, { name: "Ada Lovelace" });
  assert.equal("secretBio" in (fetched?.data ?? {}), false);

  // Nested dotted paths + prototype-key safety
  const nested = projectDataFields(
    { meta: { region: "eu", internal: "drop" }, title: "ok" },
    ["meta.region", "__proto__.polluted", "constructor.name"],
  );
  assert.deepEqual(nested, { meta: { region: "eu" } });
});

test("Unified Lens Kernel pushes GraphQL AST field selection & nested relation select down into zelavis/db with zero HTTP loopback", async (t) => {
  const db = await openTempDb(t);
  const rawTenant = db.api.forTenant(APP_TENANT_ID);
  await seedSchemas(rawTenant);

  await rawTenant.documents.createCollection({ name: "customers" });
  await rawTenant.documents.createCollection({ name: "orders" });
  await rawTenant.documents.insert({
    collection: "customers",
    id: "cust_1",
    data: { name: "Grace Hopper", tier: "enterprise", secretBio: "DO_NOT_MATERIALIZE" },
  });
  await rawTenant.documents.insert({
    collection: "orders",
    id: "ord_1",
    data: {
      summary: "COBOL Compiler",
      total: 999,
      status: "paid",
      heavyPayload: "HUGE_BLOB",
      customer: { collection: "customers", id: "cust_1" },
    },
  });

  // Spy on findMany and findById to prove pushed-down `select` arrives at zelavis/db!
  const observedFindMany = [];
  const observedFindById = [];
  const spiedDb = {
    ...db.api,
    forTenant: (tenantId) => {
      const inner = db.api.forTenant(tenantId);
      return {
        ...inner,
        documents: {
          ...inner.documents,
          findMany: (input) => {
            observedFindMany.push(input);
            return inner.documents.findMany(input);
          },
          findById: (input) => {
            observedFindById.push(input);
            return inner.documents.findById(input);
          },
        },
      };
    },
  };

  let httpFallbackCalled = 0;
  const endpointGroup = createAppCapabilitiesEndpointGroup({
    projectId: "shop",
    database: spiedDb,
    getRuntimeDispatch: () => () => {
      httpFallbackCalled += 1;
      throw new Error("HTTP loopback must not be used for direct DB capabilities!");
    },
  });
  t.after(() => endpointGroup.context.close());

  const graph = await endpointGroup.context.graphForTenant(APP_TENANT_ID);
  const gqlProjection = graphqlInterfaceLens.project(graph);

  // Execute GraphQL query directly through controller.executePlan (exact path POST /app/graphql uses)
  const gqlRes = await executeGraphQL({
    projection: gqlProjection,
    query: `
      query {
        ordersList {
          documents {
            id
            data { summary }
            customer {
              id
              data { name }
            }
          }
        }
      }
    `,
    invokeCapability: (cap, args, pushedProjection) =>
      endpointGroup.context.executePlan(
        {
          capability: cap,
          lens: "graphql",
          tenantId: APP_TENANT_ID,
          args,
          ...(pushedProjection ? { projection: pushedProjection } : {}),
        },
        { principal: OWNER },
      ),
    resolveRelatedDocuments: async (targetCollection, ids, targetSelect) => {
      const out = new Map();
      const tenant = spiedDb.forTenant(APP_TENANT_ID);
      for (const id of ids) {
        const doc = await tenant.documents.findById({
          collection: targetCollection,
          id,
          ...(targetSelect ? { select: targetSelect } : {}),
        });
        if (doc) out.set(id, doc);
      }
      return out;
    },
  });

  assert.equal(httpFallbackCalled, 0, "GraphQL DB execution must bypass internal HTTP dispatch");
  assert.equal(gqlRes.errors, undefined);
  assert.deepEqual(gqlRes.data, {
    ordersList: {
      documents: [
        {
          id: "ord_1",
          data: { summary: "COBOL Compiler" },
          customer: {
            id: "cust_1",
            data: { name: "Grace Hopper" },
          },
        },
      ],
    },
  });

  // Assert exact pushdown arrived inside zelavis/db for both root AND nested relation!
  assert.equal(observedFindMany.length, 1);
  assert.deepEqual(observedFindMany[0].select, ["summary", "customer"]);
  assert.equal(observedFindById.length, 1);
  assert.equal(observedFindById[0].collection, "customers");
  assert.deepEqual(observedFindById[0].select, ["name"]);

  // Also verify SOAP executes directly through executePlan with zero HTTP loopback!
  const soapProjection = soapInterfaceLens.project(graph);
  const soapXml = buildSoapRequestEnvelope("GetOrders", { id: "ord_1" });
  const soapRes = await executeSoapRequest({
    projection: soapProjection,
    xmlBody: soapXml,
    invokeCapability: (cap, args) =>
      endpointGroup.context.executePlan(
        { capability: cap, lens: "soap", tenantId: APP_TENANT_ID, args },
        { principal: OWNER },
      ),
  });
  assert.equal(httpFallbackCalled, 0, "SOAP DB execution must bypass internal HTTP dispatch");
  assert.equal(soapRes.status, 200);
  const decodedSoap = parseSoapResponseEnvelope(soapRes.xml);
  assert.equal(decodedSoap.result.id, "ord_1");
  assert.equal(decodedSoap.result.data.summary, "COBOL Compiler");

  // Verify programmatic executePlan metadata & Row Lens output directly
  const listOrdersCap = graph.capabilities.find((c) => c.id === "collections.orders.list");
  assert.ok(listOrdersCap);
  const rowPlanRes = await endpointGroup.context.executePlan(
    {
      capability: listOrdersCap,
      lens: "rest",
      tenantId: APP_TENANT_ID,
      args: {},
      projection: { fields: ["summary", "total"], format: "row" },
    },
    { principal: OWNER },
  );
  assert.equal(rowPlanRes.status, 200);
  assert.equal(rowPlanRes.meta.path, "direct-db");
  assert.equal(rowPlanRes.meta.pushedProjection, true);
  assert.deepEqual(rowPlanRes.meta.pushedFields, ["summary", "total"]);
  assert.equal(rowPlanRes.meta.format, "row");
  assert.equal(rowPlanRes.body.rows.length, 1);
  assert.equal(rowPlanRes.body.rows[0]._id, "ord_1");
  assert.equal(rowPlanRes.body.rows[0].summary, "COBOL Compiler");
  assert.equal(rowPlanRes.body.rows[0].total, 999);
  assert.equal("heavyPayload" in rowPlanRes.body.rows[0], false);
});

test("REST, RPC, and SDK support pushed-down `select` and flat `row` vs nested `document` Lens output", async (t) => {
  const db = await openTempDb(t);
  const runtime = await zelavis({
    role: "project",
    systemStore: createMemorySystemStore(),
    subsystems: {
      database: db.api,
      workloads: true,
      appCapabilities: { projectId: "shop" },
    },
    resolvePrincipal: () => OWNER,
  });
  t.after(() => runtime.close());

  await seedSchemas(runtime.database.forTenant(APP_TENANT_ID));
  const through = (input, init) => runtime.fetch(new Request(input, init));
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: through,
  });
  const app = client.app();

  const cust = await app.collections.customers.create({
    data: { name: "Alan Turing", tier: "pro", secretBio: "CONFIDENTIAL" },
  });
  const ord = await app.collections.orders.create({
    data: {
      summary: "Bombe Parts",
      total: 750,
      status: "paid",
      heavyPayload: "MASSIVE_PAYLOAD",
      customer: { collection: "customers", id: cust.id },
    },
  });

  // 1. REST list with `select` + `format: "row"` via SDK
  const listRows = await app.collections.orders.list({
    select: ["summary", "total"],
    format: "row",
  });
  assert.equal(listRows.rows?.length, 1);
  assert.equal(listRows.rows[0]._id, ord.id);
  assert.equal(listRows.rows[0].summary, "Bombe Parts");
  assert.equal(listRows.rows[0].total, 750);
  assert.equal("heavyPayload" in listRows.rows[0], false);
  assert.equal("documents" in listRows, false);

  // 2. REST get with `select` + `format: "row"` via SDK
  const singleRow = await app.collections.customers.get({
    id: cust.id,
    select: ["name"],
    format: "row",
  });
  assert.equal(singleRow._id, cust.id);
  assert.equal(singleRow.name, "Alan Turing");
  assert.equal("secretBio" in singleRow, false);

  // 3. RPC query with `select` + `format: "document"` via SDK
  const queryDocs = await app.collections.orders.query({
    equals: { status: "paid" },
    select: ["summary"],
    format: "document",
  });
  assert.equal(queryDocs.documents?.length, 1);
  assert.deepEqual(queryDocs.documents[0].data, { summary: "Bombe Parts" });
  assert.equal("heavyPayload" in queryDocs.documents[0].data, false);
});
