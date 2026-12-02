---
layout: docs
title: "Generated App capabilities and MCP"
---

# Generated App capabilities and MCP

Zelavis uses the mounted route contract to describe Platform and plugin operations in OpenAPI and MCP. A route defined with Effect Schema can share its input, output, and descriptions with both interfaces. MCP tool calls dispatch through the same route that serves HTTP and retain the caller's authorization.

For Apps, active collection schemas and workload definitions produce a Tenant-scoped capability graph. The App projects that graph into its capability manifest, OpenAPI, MCP, and TypeScript declarations. It generates collection CRUD and query operations and adds search, aggregation, graph, spatial, and vector operations when the active schema supports them. Workload discovery reads JSDoc, persisted JSON Schemas, and the module’s declarative contract export. Discovery does not evaluate workload modules.

## Dashboard API & Access

Open **Collection schema → API & Access** from a table in Project Database. In Content Studio, open the content type’s **Fields → Type Settings**. The section shows the active schema’s generated App interfaces and collection-wide access. Changes take effect when the dashboard saves and activates a new schema version.

The interface controls apply to generated App capabilities. Generic Database access keeps its own permissions. Public read access in the App’s default Tenant exposes the entire collection through its enabled App read operations.

## Project Gateway

Use the Platform's API base path, normally `/zelavis/api/v1`, with the following routes.

| Route | What it serves |
|---|---|
| `GET /runtime/projects/:projectId/app/capabilities` | The caller's live collection and workload manifest |
| `GET /runtime/projects/:projectId/app/openapi.json` | App OpenAPI 3.1 |
| `GET /runtime/projects/:projectId/app/types.d.ts` | App-specific TypeScript declarations |
| `POST /runtime/projects/:projectId/mcp` | App MCP tools and resources |
| `POST /runtime/mcp` | Platform MCP tools and resources |

Native App origins serve the App routes directly under `/zelavis/api/v1/app`, including `POST /zelavis/api/v1/app/mcp`. Use App credentials on the App origin and Platform credentials at the Project Gateway. Discovery and calls use the caller's Tenant and permissions. A caller with database inspection authority may explicitly select a different Tenant. Collection access and workload invocation remain subject to their own permissions.

For functions, the App surface can run a request immediately. Jobs and entity messages enter the durable mailbox. A manual schedule trigger enters its configured Tenant's mailbox. Provider webhooks retain their signature-verified ingress.

## SDK and CLI

```ts
const app = client.app("my-project");
const capabilities = await app.capabilities();
const posts = await app.collections.posts.list({ limit: 10 });
const tools = await app.mcp.listTools();
```

Use `client.app()` when the client already points to an App origin. For compile-time types, generate a declaration file and use its `ZelavisTypedAppClient` as the type argument to `client.app<ZelavisTypedAppClient>("my-project")`.

```sh
zelavis app capabilities --project my-project --session-file ./session.json
zelavis app collection posts --help --project my-project --session-file ./session.json
zelavis app collection posts list --project my-project --session-file ./session.json
zelavis types --project my-project --session-file ./session.json --out ./zelavis-app.d.ts
zelavis mcp stdio --project my-project --session-file ./session.json
```

Use `zelavis mcp stdio` for the Platform and `zelavis mcp stdio --app --url https://app.example/zelavis` for an App origin. Remote MCP clients can use the corresponding Streamable HTTP endpoint. Clients using MCP `2026-07-28` can request `subscriptions/listen` with `notifications.toolsListChanged` set to `true` on an App endpoint. The subscription reports changes to the caller’s visible tools. It completes after 25 seconds. Reopen it and fetch the current tool list to keep watching. Clients using a handshake-based revision can reconnect after a catalogue revision changes.


## Workload contracts and entity tags

When creating or updating a workload through `client.workloads(projectId)`, pass the source as `code` and an Effect contract as `contract`. The SDK writes a JSON export into the source before upload. Raw HTTP and CLI uploads can put the same declaration on the first line of the module as `export const workloadContract = { ... };`, with a JSON object as the value. Explicit workload settings take precedence over exported metadata.

```ts
import * as Schema from "effect/Schema";

await client.workloads(projectId).create({
  name: "counter",
  type: "entity",
  code: "export default async function handle(message) { return { state: message.payload }; }",
  contract: {
    messages: {
      increment: { input: Schema.Struct({ amount: Schema.Number }) },
    },
  },
});

const counter = client.app(projectId).workloads.entities.counter("first");
await counter.messages.increment({ payload: { amount: 2 } });
```

Each declared tag generates a typed tool and a route at `POST /app/workloads/entities/:name/:entityId/send/:tag` within the App API. The tagged route validates the payload before placing it in the Tenant’s durable mailbox. The same validation applies when the App’s generic send route names a declared tag.

```sh
zelavis app entity counter first message increment --project my-project --data '{"payload":{"amount":2}}'
```
