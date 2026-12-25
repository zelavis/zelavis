# Runtime Independence Rule

Zelavis core must only depend on the JavaScript language and standard platform APIs.

Node.js is the current supported production host runtime. Bun has an adapter
(`zelavis/adapters/bun`) and its services model and Project database are proven
under real Bun; Project runtime processes, the Agent, the WordPress recipe and
Edge are not yet proven there. Core contracts stay runtime-neutral so Bun,
future Deno, OCI, and stronger project-runtime drivers can be added without
changing the project lifecycle model.
Serverless function platforms are not Zelavis runtime targets. They may appear as
optional plugins for deploying user websites, storage, email, images, DNS, CDN,
or other provider adapters, but must not define the core runtime
architecture.

Stateless protocols and connector standards such as MCP are welcome at the
edges of the platform. A Zelavis MCP server, deploy-provider connector, storage
connector, or AI integration may be stateless and may run on serverless or edge
infrastructure when that makes sense. The distinction is strict: connectors and
plugins may be serverless; the Zelavis platform runtime, database, auth,
dashboard, local website hosting, server management, and future replication
model must not be architected around serverless hosting constraints.

This repo must not be architected around:

- Node.js APIs
- Bun APIs
- Deno APIs
- provider-specific APIs
- framework-specific request/response models
- hosting provider SDKs or platform lock-in

Allowed foundation:

- ECMAScript / TypeScript
- standard Web platform primitives such as `Request`, `Response`, `Headers`, `URL`, streams, and `crypto` where standard

Required architecture rule:

- host/framework/provider-specific behavior must live only in `adapters/*` or equivalent adapter boundaries
- core packages must remain portable and runtime-neutral
- Zelavis must never require a specific JS runtime, hosting provider, or framework as its architectural base

Project preview ingress belongs to Zelavis Edge (`edge.previews` in the System
Store), not a Project runtime URL. The Node host binds a stable HTTP port per
local top-level Project using the Platform's listen host; a stop closes it and
Project deletion removes its intent. Site links combine that port with the
browser's dashboard hostname. Preserve visitor Host, site cookies and redirects
through native host transport, withhold Platform cookies and authority, and
require the same browser origin for cookie-authenticated changes. Ports do not
isolate cookies. Remote placements cannot publish a local preview of another
Node's loopback target.

Exact native App engine selection is available through dashboard **Zelavis
version** / **Manage version**, `client.projects.versions(id?)` /
`switchVersion(id, version)`, `/runtime/project-versions` /
`/runtime/projects/:id/versions` / POST `/runtime/projects/:id/version`, and
`zelavis projects versions` / `switch-version --engine-version`. Select only
qualified installed exact versions carrying the Project-role capability; native
Projects pin one `engineVersion` and carry no recipe lock. Parent updates
preserve App selections. Source copies and drivers without independent engines
report why selection is unavailable. Preserve Project grants, durable update
recovery, deletion precedence and data-format checks before writable ownership.
