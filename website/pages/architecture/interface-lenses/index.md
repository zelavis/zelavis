---
layout: docs
title: "Interface Lenses and the Unified Lens Kernel"
---

# Interface Lenses and the Unified Lens Kernel

Zelavis separates data modeling from transport protocols by projecting one canonical **Capability & Resource Graph** through pluggable **Interface Lenses**.

Every active collection schema in `zelavis/db` (along with its declared search, measure, graph, spatial, and vector data lenses) and every App workload produces a dialect-neutral capability descriptor once. Wire and client lenses then project that graph into REST, RPC, GraphQL, SOAP/WSDL, JSON-RPC 2.0/OpenRPC, OData v4, gRPC/Connect (`.proto`), OpenAPI 3.1, TypeScript `.d.ts`, and MCP — without duplicating business logic, validation, or authorization rules.

## Two-Layer Lens Architecture

Zelavis composes two complementary lens layers:

1. **Materialized Lenses (Data Lenses in `zelavis/db`)**: Stateful storage and index projections built over one Tenant-scoped event log — `document`, `search`, `measure`, `graph`, `spatial`, and `vector`.
2. **Virtual Lenses (Interface Lenses in `zelavis/core/capabilities`)**: Stateless wire, schema, and presentation projections — `rest`, `rpc`, `openapi`, `typescript`, `mcp`, `graphql`, `soap`, `jsonrpc`, `odata`, and `connect`.

Every wire lens compiles incoming requests into a canonical `ZelavisLensExecutionPlan` executed directly in-process by the **Unified Lens Execution Kernel** (`packages/zelavis/src/core/capabilities/lens-kernel.ts` and `AppCapabilitiesController.executePlan`), bypassing internal HTTP loopback.

## Unified Lens Execution Kernel

When a wire request arrives over GraphQL, SOAP, JSON-RPC, OData, Connect, REST, or RPC, the execution kernel applies four optimizations inside `zelavis/db`:

- **Field Projection Pushdown (`select`)**: GraphQL selection sets, OData `$select`, Connect `fieldMask`/`field_mask`, JSON-RPC `_projection.select`, and REST `?select=a,b` push field lists directly into `zelavis/db`'s `findById`, `findByIds`, `findMany`, and `findPage` reads so unselected payload blobs never leave the read layer.
- **Batched DataLoader Relation Resolution (`findByIds`)**: Nested GraphQL `ReferenceField` edges and OData `$expand` resolve target documents through `tenant.documents.findByIds` backed by a per-request cache (`createLensRelationBatchLoader`), eliminating N+1 queries and deduplicating repeated references across sibling rows or aliases.
- **Cursor-Based Relay Pagination**: Passing `first`/`after` or selecting GraphQL `edges` / `pageInfo` routes directly through `zelavis/db`'s ordered `findPage(..., { cursors: true, select })`, returning opaque cursors and `{ hasNextPage, startCursor, endCursor }` without offset scans.
- **Nested Relation Filter & Aggregation Pushdown**: `query` and `aggregate` capabilities accept `related` filter clauses (`{ edge, id?, equals?, where? }`) that resolve target collection IDs under caller read permissions and push indexed `in` predicates into `zelavis/db` document queries and measure-lens summaries.
- **Presentation Shapes (`document` vs `row`)**: Any collection read can return the nested document envelope (`{ id, collection, version, createdAt, updatedAt, data }`) or a flat tabular row (`{ _id, _collection, _version, _createdAt, _updatedAt, ...data }`).

## Shipped Wire Lenses

All App interface lenses are served directly on a native App origin under `/zelavis/api/v1/app` and through the Platform's Project Gateway under `/zelavis/api/v1/runtime/projects/:projectId/app`.

| Lens ID | Endpoints | Contract / Discovery | Key Capabilities |
|---|---|---|---|
| `rest` / `rpc` | `/collections/:col`, `/collections/:col/:id`, `/collections/:col/{query,search,aggregate,related,spatial,similar}`, `/workloads/*` | `/capabilities` | CRUD, Data Lenses, `?select=`, `?format=row`, `first`/`after` Relay cursors, `related` filter pushdown |
| `openapi` | `GET /openapi.json` | OpenAPI 3.1.0 | Per-collection JSON Schemas, Data Lens endpoints, workload routes |
| `typescript` | `GET /types.d.ts` | Standalone `.d.ts` | Zero-import `ZelavisAppCollections` and `ZelavisTypedAppClient` declarations |
| `mcp` | `POST /mcp` | Streamable HTTP MCP | SEP-986 tools, tool-list change subscriptions, caller-scoped execution |
| `graphql` | `POST /graphql`, `GET /graphql/schema.graphql`, `GET /graphql/subscriptions` | GraphQL SDL + `__schema`/`__type` | Queries, mutations, variables, fragments, directives, batched relations, Relay `edges`/`pageInfo`, static depth/complexity guards, real-time SSE subscriptions from `zelavis/db` events |
| `soap` | `POST /soap`, `GET /soap/wsdl`, `GET /soap` | WS-I WSDL 1.1 / XSD 1.0 | SOAP 1.1 (`text/xml`) and SOAP 1.2 (`application/soap+xml`), strict XML bounds, unconditional XXE/DTD rejection |
| `jsonrpc` | `POST /jsonrpc`, `GET /jsonrpc/openrpc.json` | OpenRPC 1.3.2 & `rpc.discover` | Single calls, bounded batches (up to 32), notifications (HTTP 204), `_projection` pushdown |
| `odata` | `GET /odata`, `GET /odata/$metadata`, `GET/POST /odata/:set`, `GET/PATCH/DELETE /odata/:set/:id` | OData v4 Service Document & CSDL XML | `$select`, `$filter` (`eq`, `ne`, `gt`, `ge`, `lt`, `le`, `and`, `contains`, `startswith`, `endswith`), `$orderby`, `$top`, `$skip`, `$count`, `$expand`, parenthesized keys |
| `connect` | `POST /connect/:service/:method`, `GET /connect/schema.proto` | Proto3 `.proto` | Connect Protocol v1 unary JSON RPC, snake_case mapping, `fieldMask` pushdown, Connect status codes |

## GraphQL Subscriptions and Security Guards

### Depth and Complexity Cost Guards

Before invoking any capability or database read, the GraphQL executor runs a static operation analyzer (`analyzeGraphQLOperation`) that:

- Expands named and inline fragments and rejects circular fragment spreads.
- Bounds expanded selection depth (default `maxDepth: 12`, error code `GRAPHQL_DEPTH_EXCEEDED`).
- Scores weighted query cost using requested `limit`/`first` list multipliers and relation edge multipliers (`5x` per hop), rejecting over-budget queries (default `maxComplexity: 1000`, error code `GRAPHQL_COMPLEXITY_EXCEEDED`).
- Enforces payload size (`64 KiB`), token count (`4096`), selection count (`256`), alias count (`64`), and same-origin CSRF checks.

### Real-Time SSE Subscriptions

Every caller-visible collection projects a `<collection>Changed(documentId: ID, after: String): <Collection>ChangeEvent!` field onto the GraphQL `Subscription` root type. Clients subscribe over standard GraphQL-over-SSE (`text/event-stream`):

- `GET /app/graphql/subscriptions?query=subscription+{+ordersChanged+{+eventId+type+document+{+id+data+{+summary+}+}+}+}`
- Or `POST /app/graphql` with header `Accept: text/event-stream` and a `subscription` document.

Subscriptions stream directly from `zelavis/db`'s ordered Tenant domain event log, honor `after` / `Last-Event-ID` cursor resumption, enforce caller read permissions on the `graphql` lens, push `document` field selections down to `findById`, and cap concurrent active streams per instance.

## Per-Collection Access & Dashboard API Explorer

Each collection schema carries an `interfaces` policy (`enabled`, `publicRead`, `permissions`, and per-lens boolean flags under `interfaces.lenses`) configurable in the dashboard under **Collection schema → API & Access** or Content Studio **Fields → Type Settings**. Disabling a lens hides that collection from its schema/discovery output and refuses direct execution on that lens.

Operators can inspect every live generated contract and execute test queries, SOAP envelopes, JSON-RPC calls, OData filters, or Connect RPCs directly from **Database → API Explorer** (`/projects/:projectId/database/api`).

## SDK and CLI Examples

```ts
const app = client.app("my-project");

// Relay cursor pagination + batched relation over GraphQL
const page = await app.graphql(`
  query {
    ordersList(first: 10) {
      edges { cursor node { id data { summary } customer { data { name } } } }
      pageInfo { hasNextPage endCursor }
    }
  }
`);

// Nested relation filter pushed into measure aggregation
const sum = await app.collections.orders.aggregate({
  measure: "total",
  op: "sum",
  related: [{ edge: "customer", equals: { tier: "enterprise" } }],
});

// JSON-RPC 2.0 with flat row projection
const rpc = await app.jsonRpc("collections.orders.list", {
  limit: 10,
  _projection: { select: ["summary", "total"], format: "row" },
});

// OData v4 query with $filter, $select, and $expand
const odata = await app.odataQuery("orders", {
  $filter: "status eq 'paid' and total gt 100",
  $select: "summary,total",
  $expand: "customer",
  $count: true,
});

// gRPC / Connect unary call with field_mask pushdown
const connect = await app.connectCall("ListOrders", {
  limit: 10,
  field_mask: ["summary"],
});
```

```sh
zelavis app graphql-schema --project my-project
zelavis app graphql 'query { ordersList(first: 5) { pageInfo { hasNextPage } } }' --project my-project
zelavis app wsdl --project my-project
zelavis app soap ListOrders --data '{"limit":5}' --project my-project
zelavis app openrpc --project my-project
zelavis app jsonrpc collections.orders.list --data '{"limit":5}' --project my-project
zelavis app odata-metadata --project my-project
zelavis app odata orders --data '{"$top":5,"$count":true}' --project my-project
zelavis app proto --project my-project
zelavis app connect ListOrders --data '{"limit":5,"field_mask":["summary"]}' --project my-project
```
