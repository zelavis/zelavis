# Endpoint-Backed Capability Rule

Everything Zelavis can do must be reachable through a stable server capability and an endpoint.

### JS, HTTP, and CLI parity

Every official public Zelavis capability must be available through the official
JavaScript SDK, versioned HTTP API, and CLI. No official capability is complete
when it is JS-only, HTTP-only, or CLI-only. When adding or changing a core API,
inspect and update all three surfaces in the same change; existing missing
surfaces are implementation gaps, not precedent for another exception.

- Define one domain operation and shared input/output/error schemas, then adapt
  it to JS, HTTP, and CLI. Keep authorization, validation, defaults, ownership,
  lifecycle, persistence, idempotency, and effects identical for equivalent
  requests. Do not duplicate business logic in transport handlers or commands.
- Service/plugin-owned APIs use the plural `plugins` namespace everywhere:
  `zelavis.plugins.<namespace>.<resource>.<action>(...)`, HTTP
  `/zelavis/api/v1/plugins/<namespace>/<resource>`, and CLI
  `zelavis plugins <namespace> <resource> <action>`. This includes official
  services: UI owns `plugins.ui`, and third-party SEO tools might own
  `plugins.seotool`. Do not use singular `plugin`, root aliases such as
  `zelavis.seotool`, or a parallel private API for first-party services.
- Every executable plugin/service package must explicitly declare
  `zelavis.namespace` in its manifest. Creation templates must include it;
  loaders validate it before evaluating code. Use a stable lower-camel-case
  identifier (letters/digits, starting lowercase); reserved JS protocol names
  are refused. Never infer it from an npm package name. File-only frontends
  need a namespace only if they own an API.
- Namespace ownership is unique within an installation or Project runtime;
  reject collisions explicitly, including collisions with official services.
  The manifest is authoritative: an exported object cannot claim a different
  namespace. Owning an API namespace grants no extra permission or ability to
  impersonate another service. Disabling/uninstalling removes its operations
  with the service lifecycle; independent runtimes have independent registries.
- Core Platform capabilities retain their domain namespaces. SDK authoring
  helpers that declare operations or executable handlers are distinct from
  installed plugin operations; plugins call the same public APIs as other
  clients. Define operations once with a resource/action, HTTP method/path,
  schemas, access requirements and handler so JS and CLI adapt the same HTTP
  contract. Keep frontend page routes separate from plugin API routes.
- HTTP uses resource paths and appropriate methods; JS uses typed methods; CLI
  uses domain/resource subcommands and action verbs, with flags for options.
  Equivalent behavior is required, not identical punctuation. Preserve explicit
  Project/Tenant/service identity and the configured API root in every adapter.
- The SDK and CLI must provide discoverable, typed/documented operations;
  a generic HTTP request escape hatch alone does not satisfy parity. CLI
  operations need a machine-readable output mode and equivalent domain errors.
- Package-loading SDK declarations must map to an explicit capability contract
  with equivalent HTTP and CLI operations. Carry declarative data or artifact
  references, not executable JS closures, across transports. Preserve package
  ownership and cleanup semantics; a remote menu registration must not silently
  become an unrelated global menu or bypass the SDK registration contract.
- Verify equivalent successful results, validation failures, authorization,
  and lifecycle effects across adapters with focused contract tests. Document
  all three forms together, and identify unimplemented forms as gaps rather
  than describing them as shipped.

`test/capability-parity.test.mjs` enforces it: the operations are derived from a
composed Platform's OpenAPI document and the Project database and storage
services; SDK coverage is recorded by calling every client method against a
recording fetch, CLI coverage from the SDK methods the CLI calls. Anything else
must be declared there (checked against the client and the CLI usage) or
exempted with its reason (assets, passthroughs, browser redirects). A new
route without an SDK method and a CLI command fails it. Internal implementation
helpers are not separate public capabilities.

The dashboard is a client of Zelavis, not the source of truth for platform behavior. Any feature exposed in the dashboard must also be available to non-dashboard callers such as the CLI, AI agents, scripts, plugins, external admin tools, and future automation flows.

Endpoint-backed does not mean serverless-first. Zelavis should expose stateless,
HTTP-compatible capability endpoints wherever practical, because that makes the
platform scriptable, MCP-friendly, AI-agent-friendly, and easy to integrate.
Those endpoints are the access layer into Zelavis; they are not a reason to move
the core Zelavis runtime onto serverless function platforms.

Required shape for platform features:

- define the domain capability first, behind a service/runtime contract
- expose that capability through a versioned endpoint under the configured API namespace
- let the dashboard call the same endpoint or typed client surface that other tools can call
- keep dashboard routes, React state, and UI-only handlers out of the authority path
- never implement privileged behavior only as a React route action, component callback, or framework-specific server action

Examples:

- Security checklist: capability `security.runChecklist(...)`, endpoint `POST /zelavis/api/v1/security/checklists/:id/run`, dashboard button calls that endpoint.
- Resource telemetry: capability `resources.getHostMetrics(...)`, endpoint `GET /zelavis/api/v1/resources/host`, dashboard charts render that endpoint data.
- Domain management: capability `domains.addDomain(...)`, endpoint `POST /zelavis/api/v1/domains`, dashboard form calls that endpoint.

This rule keeps Zelavis automatable, scriptable, plugin-friendly, AI-agent-friendly, and independent from any single dashboard framework.

The Zelavis Assistant (the Admin Agent) follows the same rule. Threads,
approvals, provider settings, tools and the audit trail belong to the Platform OS
and System Store, with versioned endpoints under
`/zelavis/api/v1/runtime/assistant`. `@assistant-ui/react` is a dashboard
rendering/runtime library only; it must not own provider credentials, thread
authority, tools, approvals, or privileged actions. Never move that authority
into React or Assistant Cloud. Responders implement the
`ZelavisAssistantResponder` boundary; a model sits behind the thin
`AssistantModel` seam (OpenRouter, OpenAI, Anthropic), and without one the
deterministic local router answers. Rules that hold for every change here:

- **The agent is not a principal.** It borrows the caller's authority. A tool
  call is authorized at execution against the caller's permissions with a scope
  built from that call's own arguments, never from the thread or the prompt;
  advertising a tool is a convenience, not the gate; refusals are structured
  data; the system prompt enforces nothing.
- **Every call is audited** with principal, arguments and decision, redacted
  when written, and a call that cannot be audited does not run. The trail is
  readable at `GET …/assistant/audit` (`server.assistant.audit`) and kept 90 days.
- **Changes are requests a person approves.** Mutating tools never run from a
  model's call: they create a stored approval carrying the validated arguments,
  pinned to the exact target. Approval is a second gate that re-authorizes at
  decision time; the decision is one compare-and-set; irreversible changes need
  the typed id; the approval card focuses nothing.
- **The model and everything it reads are untrusted.** Tool results are bounded
  and redacted; the database tools read one fixed tenant and never identity
  records; the dashboard never loads an image a reply names; prompts, history,
  chats and turns per caller are capped.
- **Providers are per scope.** A Project may bring its own provider and key,
  which answers only that Project's chats and whose tools are confined to that
  Project (what a chat reads goes to the provider its Project chose). Keys are
  encrypted, bound to their scope, never returned or logged, and deleted with
  the Project. There are no custom provider endpoints on purpose.
- Threads are owned by their principal; a foreign thread is `404`, and a
  Project thread also needs the Project's own `project.view` on every touch.

Dashboard menu metadata may include dynamic sections through `dynamicItems`.
Dynamic menu sections must point at service-owned endpoints and return
`{ "items": [...] }`, where each item uses the same shape as static service menu
items. Use this for runtime-owned lists such as
Database tables and Workloads functions, jobs, schedules, and webhooks; do not
hardcode those lists inside the dashboard. Menu items may include `search`
metadata for route state such as the selected database table; dynamic endpoints
should return that state as menu metadata instead of requiring dashboard-specific
sidebar code.
Dynamic sections must also stay route-backed when empty. Use
`dynamicItems.emptyPath` and `dynamicItems.emptySearch` when the empty state
should open a specific route or route state, such as `/workloads/jobs`.
Do not rely on disabled placeholder-only rows for dynamic sections that own a
content area.
Service menu content has two supported shapes: a dashboard-local `path` that
the `@zelavis/ui` router owns, or a `page.file` HTML entry document that the
dashboard renders inside the content area through the service-frame iframe
boundary. If a service or dynamic endpoint forgets to provide a path, the
dashboard derives a stable
dashboard path from the service name and menu trail and renders a structured
placeholder instead of a dead menu item.
`menu.path` is always the dashboard URL. It changes React Router state, sidebar
state, active menu state, and reload/share behavior. `menu.page.file` is the
browser-extension-style HTML entry file for iframe-backed service UI, such as
`dashboard.html`, `settings.html`, or `options.html`. Zelavis serves that file
from the service bundle through the generated service-page-asset endpoint; iframes
must never point at raw filesystem paths. System services with content already
shipped in `@zelavis/ui` should use `menu.path` without `menu.page`, so the
local dashboard route renders directly and no iframe is mounted.
If a service page wants to be a SPA, the service author owns that SPA's internal
router, tabs, and menu inside the bundled HTML/JS. Zelavis menu metadata selects
the HTML entry file only; it must not deep-link into a plugin SPA's private
routes.

Dashboard menu metadata may declare a `surface`. `platform` is the global
`/zelavis` owner/operator shell, `root` is the first slide of a project
dashboard, `core` is the project Backend slide, `extensions` is the project
Extensions slide, and `settings` is the project Settings slide. Runtime-installed
marketplace services are still constrained to Extensions; privileged surfaces
are for bundled or statically trusted system services. The Access area is a core
`zelavis/core` menu contribution, not a hardcoded sidebar exception.
A menu's `surface` is also the contract for what crosses into a Project. Project
runtimes are headless and carry none of the Platform's packages, so the
dashboard offers each Project the Project-surface menus (`root`, `core`,
`extensions`, `settings`) of the `system`-scope packages the operator composed,
never their `platform` menus, and never anything from an extension package
(whose surface is stripped). Those packages keep their Platform API path; a
Project's own package of the same name wins. Do not add a second manifest field
for this: `selectPlatformProjectServices` in `@zelavis/ui` is the one place the
rule lives.

Dashboard menu items may include `fixed: true` and `fixedOrder` for pinned
actions such as "Add Function". A nested slide may control inherited fixed
actions with `fixedActionScope`: `local` shows only actions declared in the
opened slide, `inherit` combines parent fixed actions with local actions,
`replace` uses local actions as an explicit boundary, and `clear` hides fixed
actions until a deeper slide reintroduces them with its own local or replacement
actions.
