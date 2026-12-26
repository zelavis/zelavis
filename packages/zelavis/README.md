# zelavis

`zelavis` is the Platform OS package for the Zelavis App Platform.

It owns the long-running control plane, dashboard composition, System Store,
service lifecycle, official product services, and server/project orchestration.
Local service sources qualify as host-managed only when both their named paths
and resolved physical targets remain inside configured managed directories.
Package discovery also checks entry and manifest targets against their package
root. Internal symlinks are supported; arbitrary filesystem imports require the
explicit filesystem source policy. Managed files must remain under host control
while code is loaded; these checks do not sandbox executable plugins.
Lower-level packages such as `zelavis/core`, `zelavis/app/db`, and
`zelavis/auth` remain independently useful primitives.

`zelavis/core` owns reusable Fabric, workload, Agent, service, routing, and
access primitives. The Platform composes them into native subsystems (the
Server Control Plane, Auth, Email, Database, Fabric) with Platform authority; those
mount as endpoint groups, not services. Email (`zelavis/app/email`) is SMTP
delivery with a durable outbox in each runtime's own System Store, so the
Platform and every native App send with their own settings; see the Email
Delivery guide. The bundled `@zelavis/marketplace`,
`@zelavis/auth` and `@zelavis/ui` packages add the product Marketplace, Auth
settings and dashboard, which owns the Server navigation. This assembly, plus the built-in App stack
(`zelavis/app`), is what makes the reusable server framework the Zelavis
Platform OS.

Cloud capacity ships in this package behind the capacity adapter boundary. Platforms with
an enrollment endpoint expose a revisioned machine policy (`/runtime/cloud/policy`,
`client.cloud.policy` / `setPolicy`, `zelavis cloud policy` / `set-policy`) and the dashboard's
Providers page. Hetzner uses the Alchemy bundle only on first use; the signed HTTPS webhook
provider connects operator automation without loading it. Existing servers need no provider.
Real Hetzner boot/provisioning remains unqualified; local fake-provider and browser tests cover
the implemented flow. See the [node enrollment and capacity guide](https://zelavis.com/architecture/node-enrollment/).

The Platform OS creates projects from services with `kind: "app"`. With the
Node adapter, every project receives its own data directory and long-running
Node process. The driver provides operational isolation for trusted projects
and can later be replaced by an OCI or stronger isolation driver without
changing the project API.

Platform records use a separate System Store. Node and Bun local adapters
default to `.zelavis/system/zelavis.sqlite`; project data remains in the project
database and is never exposed through that store.

**Server → Database** inspects that Platform backend in read-only logical tables,
with secrets redacted. HTTP (`/runtime/system-store/namespaces` and
`/runtime/system-store/namespaces/:namespace/records`), SDK
(`client.runtime.systemStore.namespaces()` / `.records(namespace, { limit, after })`)
and CLI (`zelavis system-store namespaces|records`) share the system-scoped
`server.database.inspect` permission. Custom System Store adapters implement
`namespaces()` for counts and `page(namespace, { limit, after })` for bounded,
key-ordered reads. Project databases remain separate.

The Platform does not mount `zelavis/app/db` as a global application database by
default. Node process projects live under `.zelavis/projects/<projectId>`; each
has one logical App database routed across physical SQLite shards below
`.zelavis/data/primary/shards` and private topology/runtime metadata at
`.zelavis/runtime/zelavis.sqlite` relative to its project directory. The
official local topology starts with 1024 virtual ranges grouped into four
physical shards on one Node. There is no implicit `default` project.

Project lifecycle endpoints are available under
`/zelavis/api/v1/runtime/projects`. The dashboard uses these same endpoints to
create, list, start, and stop projects, and project dashboard API traffic is
proxied to the selected project's runtime.

The local Project Gateway also supplies the scoped Platform principal used by
trusted dashboard administration routes. Direct calls to a child runtime do
not inherit Platform authority, and Auth account, credential, and session
administration requires the `project.users.manage` permission.

Fresh Platform installations require an explicit one-time bootstrap token
before the first owner can be created. Configure it with
`ZELAVIS_BOOTSTRAP_TOKEN` or `new Zelavis({ bootstrap: { token } })`, and install
an auth plugin that supports credential enrollment. The dashboard then uses
the normal `/zelavis/api/v1/auth/*` endpoints for bootstrap, login, session
rotation, and logout; `/runtime/access` never fabricates a demo owner.
The first browser visit opens the `@zelavis/ui` setup wizard; operators can run
the same guided flow with `zelavis setup`, while automation uses
`zelavis bootstrap --password-stdin`. All three claim the same durable
first-owner bootstrap operation.

Public registration starts closed in the Platform and in each App. The
Platform also requires completed first-owner bootstrap. A saved policy takes
precedence over the embedded `subsystems.auth.registration` initial setting.
Use `zelavis auth registration-settings` and `set-registration-settings` for
the Platform, or `zelavis projects registration-settings PROJECT` and
`set-registration-settings PROJECT` for a running App. Pass the current
`revision` as `expectedRevision` to the write. Equivalent operations are
available through the SDK and the versioned Auth API.

The setting controls password signup and first-time OAuth enrollment. Existing
users can still sign in. New Platform accounts have the `customer` role and
new App accounts have the `user` role, with no implicit grants.

An administrator can replace another human account's access with
`client.auth.admin.setAccess(accountId, input)` or
`zelavis auth admin set-access ACCOUNT --data JSON --json`.
The input carries `expectedRevision`, one `role`, `permissions`, explicit
`grants` and `roleAssignments` (custom roles, each optionally for named
Projects; `client.auth.admin.roles()` and `zelavis auth roles` list them). Read `accessRevision` through `auth.admin.accounts(accountId)`.
Platform role labels are `customer`, `operator` and `reseller`. An App uses
`user`. The administrator must hold every existing and requested capability.
Changed access atomically invalidates earlier sessions. A matching no-op keeps
them valid, and a stale revision returns HTTP 409.

Platform owners can grant customers access to manage exact Project hostnames.
Project Domains verifies a DNS TXT challenge before routing a hostname to the
Project. The dashboard, JavaScript SDK and `zelavis projects` commands share
the same domain operations.

The Platform's **Server → Domains** registrar section uses the operator's own
account to register, transfer in and explicitly renew domains. Namecheap is
built into the Node adapter; plugins extend `zelavis/edge:registrar`. System-scoped
`server.domains.view` reads inventory/orders, and `server.domains.purchase` owns
connections, contacts and spending. `client.registrar`, `/runtime/registrar/*`
and `zelavis registrar` share fresh price confirmation and durable idempotency;
uncertain submissions are reconciled without resubmission. Credentials and
contacts are encrypted, and transfer codes are never stored. Availability/pricing,
registration, renewal and inventory passed Namecheap sandbox qualification on
November 17, 2026; production registrar purchases remain unqualified. See the Domain
Registration guide for recovery limits and the qualification command.

Project account edits use `client.projects.setAccountAccess(projectId, accountId, input)`
or `zelavis projects set-account-access PROJECT ACCOUNT --data JSON --json`.
They require `project.users.manage` for that exact App and accept only grants
for it. Signed-in Platform customers receive an empty Projects inventory until
granted `project.view` for an existing Project. That permission includes backend
inspection and database/storage reads.

Access grants with a Project or service scope match only routes declaring the
same explicit identity. Unscoped and system grants match runtime-wide routes;
top-level principal permissions express authority spanning scopes. Project Auth
instances created with `projectId` use that scope on administrative routes.
The Gateway translates verified, audience-bound authority into concrete local
permissions in the isolated child; a Project grant cannot delegate Platform
host-code installation authority.

Public runtime configuration, service/extension listings, and recipe catalogues
share service identity fields and omit acquisition specifiers. Private registry
state retains those references for activation; public discovery does not expose
local package filenames or source URL credentials.
Administrators with `system.services.manage` can inspect those references using
`client.runtime.serviceSources()`, `GET /zelavis/api/v1/runtime/services/sources`,
or `zelavis services sources --url http://localhost:3000/zelavis --token <session-token>`.
The CLI emits JSON and the HTTP response uses `Cache-Control: no-store`.

The System Store atomically claims first-owner bootstrap, so competing Platform
writers cannot create two owners. Authentication failures use bounded durable
attempt state and privacy-safe security events; administrators can inspect the
audit stream and revoke individual or all account sessions without exposing
stored token hashes.

The built-in password provider sends single-use verification and recovery
links through the runtime's own SMTP outbox. Verification is optional by
default. The `emailVerification` registration setting can require it before
issuing a session. Successful recovery changes the password and revokes
the account's existing sessions.

SQLite-compatible App drivers serialize top-level write transactions and
enforce unique event-stream revisions. Raw `sql.execute()` accepts one
statement and refuses direct or trigger-mediated mutation of registered
collection tables, including mutations hidden behind comments or CTEs. Shared bundle storage
validates every scope component before composing its key so a service bundle
cannot traverse into another Project's namespace.

The Platform OS also owns Assistant threads. `createAssistantManager(...)`
stores project-scoped conversations in the System Store and delegates replies
to a `ZelavisAssistantResponder`. The default `zelavis-local-router` provides a
small deterministic development responder. It is not an LLM and does not run
tools. Applications can replace it through
`new Zelavis({ assistant: responder })`, while clients use stable endpoints under
`/zelavis/api/v1/runtime/assistant`.

Only the Platform OS mounts `@zelavis/ui`. A Zelavis App project process is headless:
it serves its application APIs plus `zelavis/core` runtime metadata, but no
dashboard shell or dashboard assets. The Platform dashboard uses the project
proxy to read that metadata and render the Zelavis App services' own menu declarations.

Project recipes are services with `kind: "app"`; their optional Project
metadata declares runtime compatibility. The selected recipe is locked into the Project record and
owns its setup behavior, menu metadata, and app-facing runtime services through
the shared service contract. A `kind: "plugin"` service extends the Platform
without being something a Project can be created from.

The `@zelavis/wordpress` recipe (an officially maintained service in
`zelavis-services/wordpress`, installed from the marketplace, not bundled)
provisions a native, Dockerless WordPress Project. It downloads the exact WordPress release locked in the
Project, generates private database credentials and `wp-config.php` salts, and
runs dedicated Nginx, PHP-FPM, and MariaDB instances with Project-owned
configuration, sockets, ports, logs, site files, and database data. A base Zelavis
installation includes no Nginx, PHP or MariaDB. The current recipe
provisions them through APT or Homebrew on first use when the
Zelavis process has host-package authority; otherwise preparation fails with an
actionable dependency error instead of silently falling back to SQLite or a
shared database.

`zelavis/recipe` exposes the initial Effect v4 authoring contract for the next
recipe driver: `parseRecipeManifest`, `defineRecipe`, `RecipeHost`, and
`parseProcessPlan`. It validates contract 1 metadata, independent software
versions, digest-pinned OCI declarations and supervised process plans.
`selectRecipeMethod` selects an available named method at creation and refuses
an unavailable explicit choice. Projects lock the method and software version.
An OCI method also locks its image digest and HTTP port.
WordPress remains a managed app with hosting-style controls; it does not mount
Zelavis App database/auth/content services. Maintainers compare every app recipe
with its official source, and pin newer releases, with:

```bash
pnpm apps:sources check
pnpm apps:sources update
```

### Zelavis Isolation

Open **Server → Isolation**, run `zelavis isolation list` or read
`GET /zelavis/api/v1/runtime/isolation`. New bundled Apps prefer a qualified
Firecracker guest, then Hardened Linux, then a trusted process. The minimum
can exclude processes or require a guest. Each Project keeps its assigned
mode until an explicit, verified migration. Isolated storage cannot be cloned
or upgraded in place through a process driver.

Docker defaults off. With a qualified local Agent, `zelavis isolation docker on`
admits stateless HTTP recipes with a locally available digest-pinned OCI image.
The Agent runs one read-only, resource-limited container on a dedicated bridge.
Its port is published on loopback. Outbound traffic is unrestricted.
Fabric controls placement. See [Project isolation](https://zelavis.com/architecture/isolation/).

A Project recipe may declare isolation intent under
`zelavis.project.isolation`: a minimum `boundary` (`process`, `os-container`,
or `microvm`), `filesystem`, `process` and `network` requirements, and
`resources` ceilings (`cpuMillicores`, `memoryMiB`, `pids`, `diskMiB`, each
`{ limit, enforcement }`), each `required` or `advisory`. Drivers advertise
per-resource `resourceControls`. The intent is validated when the
package loads (unknown keys are refused) and locked with the exact recipe
version. Only a driver capability reported as `available` satisfies a
dimension; `planned` does not. A `required` shortfall refuses creation before
the Project ID is claimed (HTTP 409, `ZelavisProjectIsolationError`) and
refuses start and restart. Advisory shortfalls appear in the Project's
`isolation` assessment. Required shortfalls return the same assessment with
`code: "project.isolation.unsatisfied"`.

Process-mode Zelavis Apps upgrade their complete engine through the same live handover
as the Platform. Managed app recipe updates refresh the Zelavis integration while
the app keeps serving and owns its software updates. They stage and commit the
verified recipe without provisioning, rewriting runtime configuration, or
starting/stopping the app. SDK menus, REST/setup endpoints and dashboard assets
activate immediately in a separate Project-scoped integration runtime behind the
Project Gateway, using the shared Effect handover. Live recovery follows the
proved host selection; a rejected activation restores the previous integration.
Custom runtimes load selected code from verified digest-specific directories.
Unsupported runtime upgrades require a stopped or failed Project; failed
preparation restores the previous recipe and host descriptor. Projects pending deletion
show **Retry deletion** instead of offering an upgrade, because cleanup may
already have removed resources.

Projects are reachable through all three surfaces with the same routes:
`GET|POST /zelavis/api/v1/runtime/projects`, `GET|DELETE .../projects/:id`,
`POST .../projects/:id/start|stop|restart|upgrade`, `GET .../projects/:id/logs` and
`GET .../runtime/project-recipes`; `createZelavisClient().projects.*` from
`zelavis/sdk`; and `zelavis projects <list|recipes|get|create|start|stop|restart|upgrade|logs|remove> [--json]`.

Plugin operation discovery is `GET /zelavis/api/v1/runtime/plugin-operations`,
revisioned by an ETag with `cache-control: no-cache`. The SDK revalidates on
every plugin call (revocation stays immediate) and receives a bodyless 304
while the catalogue is unchanged; the catalogue is about 165 bytes per
operation. Package loading under the Node and Bun adapters uses
`AsyncLocalStorage` context: up to eight packages load concurrently, each with
a 30-second admission deadline (`admissionTimeoutMs`), and a package that
misses it is refused and sealed so later registrations throw. Without async
context propagation, loads stay serialized with no deadline. Service setup
hooks each have a 60-second deadline (`setupTimeoutMs`); a timeout fails
composition naming the service and refuses its later `addEndpointGroup` calls.

The runtime-neutral `zelavis/isolation` subpath uses injected
`ZelavisIsolationHostProbes`. Lifecycle calls dispatch by the stored mode
and refuse a missing or malformed assignment. The
`zelavis/agent` surface provides stable Agent identity, operation-bound signed
authority, and a durable lease-based operation journal. Agent records can be
read through `/zelavis/api/v1/runtime/agent`. There is no general
command-submission endpoint: only installed operations can be
requested, under the policy their manifest declares (see below). Host-operation validation returns an
immutable request/argument snapshot retained by the journal and executor.
Arguments require own manifest declarations, at most 64 entries, names up to
64 characters, values up to 16,384 characters without NUL bytes, and a JSON
UTF-8 envelope up to 65,536 bytes. These are protocol ceilings; manifest limits
can be tighter. The executor rechecks the deadline after authorization and
artifact reading, immediately before spawning. At execution it re-proves that
the operation root, every parent and the artifact are still the registered
inodes with the same owner and safe modes, reads the bytes through a no-follow
handle, and spawns a private 0500 copy of those verified bytes from a 0700
staging directory (`stagingDirectory`, default the OS temp directory) rather
than the registered path. Operations are installed as a plain manifest
(`<root>/<id>/<version>/manifest.json` beside `artifact`,
`loadInstalledHostOperations`) in a tree only root can change: there is no
signature, so the manifest file is held to the artifact's standard (a regular
file, not group- or world-writable, root-owned when `requireRootOwned` is set).
Scripts must name their interpreter in the manifest; a shebang without
one is refused, and the interpreter and its directories are identity-proven
like the artifact. Each operation runs in its own process group, which
is killed at the deadline (`timedOut: true`) and when the operation's leader
exits; output is abandoned 250 ms after the leader is gone, so a descendant
holding the pipes cannot extend an operation. A descendant that starts a new
session escapes the group and keeps running (verified). On Linux,
`supervision: { kind: "cgroup-v2", root, limits }` runs each operation in its
own cgroup below a delegated subtree: a join shell enters the cgroup before
`exec`, `cgroup.kill` reaches every descendant, optional `memory.max`/`pids.max`
apply, and leftover operation cgroups from a crashed Agent are killed and
removed at startup. It refuses to start rather than fall back when the host is
not Linux, the hierarchy is not cgroup v2, `cgroup.kill` is missing, or the
subtree is not delegated. Shared libraries of an interpreter are not pinned,
and destination ownership is not enforced.

`zelavis agent --operations-root <dir> --platform-authority <file>`
assembles them in the separately supervised Agent: installed operations,
the executor and a durable SQLite journal under `<data>/agent-operations`. The
Agent socket accepts `operation.catalog`, `operation.submit` and
`operation.get`. Each request carries a short-lived envelope signed with the
Platform's Ed25519 authority key and bound to the Agent, operation, version,
artifact digest, Project, actor and an `argumentsDigest`
(`hostOperationArgumentsDigest`), so it authorizes exactly one argument set.
The Agent verifies it against `--platform-authority`, a public trust file it
re-reads for every request (a missing file refuses everything; a rotated key
needs no restart). The Platform keeps the private key in
`<data>/system/agent-authority/signing-keys.json` (0600) and publishes
`platform-authority.json` beside it; keys are valid 365 days and rotate 30 days
before expiry with overlap.

The packaged Agent also reads committed Project placement from
`<data>/system/zelavis.sqlite` (or `--placement-store <file>` when the shared
local System Store is elsewhere). Project process starts must carry the current
`{projectId, nodeId, ownerSession, epoch}` claim. The Agent checks the record
before launch and stops the process when the claim is missing, foreign, or
expired. It derives its process deadline from a monotonic clock. This local
store path does not reach another Node; remote workers still need an authenticated
authority read and a way to materialize the locked Project runtime.

A manifest's signed `authorization: { permission, scope: "project" | "system" }`
decides who may request it; an operation without one cannot be requested.
With an Agent configured, the Platform exposes that as
`GET /zelavis/api/v1/runtime/host-operations` (what the caller may request),
`POST .../host-operations` (`{ operation, version?, projectId?, arguments,
deadlineMs? }`, 202) and `GET .../host-operations/:operationId`, and the same
through `client.hostOperations.catalog|submit|get` and
`zelavis host-operations catalog|submit|get [--json]`. The broker checks the
caller's permission for the manifest's scope with the core grant rules, applies
the Agent's argument validation before signing, and records an audit entry
(actor, operation, Project, argument names and digest, never values) before the
Agent sees the request. Status is readable by the requester or anyone who could
request the operation for that scope; others get 404. Without an Agent the
routes return 503.

A manifest may declare `result: { format: "json", maxBytes }` (≤ 65,536). Then,
and only then, stdout must be one JSON object within that size; it is kept in
the journal and returned as `agent.result`, and anything else fails the
operation with `resultError`. Undeclared output is never stored. Submissions
are limited per actor (default 30 per minute, burst 10; `rateLimit` on
`createHostOperationBroker`) after authorization, answering 429 with
`Retry-After`. `GET .../host-operations/audit?projectId=&limit=`
(`client.hostOperations.audit`, `zelavis host-operations audit`) lists issuance
records newest first and needs `server.host-operations.audit`, or
`project.host-operations.audit` for a Project; it reads the whole audit
namespace, so pagination is a known gap. Custom route `authorize` hooks do not
apply to host operations: their policy is the installed manifest plus core grants.

The release ships one operation, `zelavis.host-report` v1: a read-only `/bin/sh`
report (OS, kernel, architecture, CPUs, memory, root filesystem free space,
cgroup mode, `cgroup.kill`, KVM device and access, WSL) with no arguments,
requiring `server.host.report` at system scope. It is included only in builds
signed with a release key listed in `release.json`.
`--operation-cgroup delegated` moves the Agent into an `agent/` leaf of its
systemd-delegated cgroup and contains operations under `operations/`, with
`--operation-pids-max` and `--operation-memory-max`; `--require-root-owned-operations`
enforces root ownership of the trust store, tree and interpreters. `zelavis
serve` uses an Agent when `ZELAVIS_AGENT_ENDPOINT` is set. The packaged
`zelavis-agent.service` is installed but not enabled, and no operations or
release keys ship yet.

The dashboard opens to Projects. Project-local Zelavis surfaces live under
`/zelavis/projects/:projectId/*`, global app/server discovery lives under
`/zelavis/marketplace`, global management routes live outside projects, and
server-owned operation routes live under `/zelavis/server/*`. Server scaling
and placement operations live under `/zelavis/server/fabric/*`, backed by
versioned endpoints under `/zelavis/api/v1/fabric/*`.

The dashboard is a client of the runtime, not the source of truth. Any operation
available in the dashboard should also be exposed through a stable runtime
capability and versioned endpoint so CLI tools, AI agents, scripts, plugins, and
external admin clients can perform the same work.

## Install and run

Install Zelavis on this machine with a private Node runtime:

```bash
npm create zelavis@latest -- --yes
# For user mode: npm create zelavis@latest -- --user --yes
# Then run: zelavis serve
```

Production archives and operating-system packages carry a private pinned Node
runtime, so they do not require or modify the server's global Node installation.
The public command is the same in every delivery format. By default it listens
on `127.0.0.1:3000` and serves the dashboard at `/zelavis`. System data lives
in `/var/lib/zelavis`; user data lives in `~/.local/share/zelavis/data`.

```bash
zelavis serve --host 0.0.0.0 --port 3000 --data-dir /var/lib/zelavis
zelavis services list
```

See the public installation guide for APT, direct `.deb`, archive, and quick
installer workflows.

Native release installers and Debian postinst run the same host-local command:

```bash
sudo zelavis install --from-release /absolute/path/to/extracted-release --dry-run
sudo zelavis install --from-release /absolute/path/to/extracted-release
```

`--dry-run` prints the ordered TypeScript plan and each step's idempotence without changes.
Units and configuration come from the release tree; the service uses its private
Node and binds the management listener to `127.0.0.1:3000`. Default system
installations expose `http://<server-ip>/zelavis/` through bundled Traefik.
`--public` explicitly exposes the management listener; named and user installations
use direct listener access or an operator-managed proxy. Existing bootstrap tokens
and trust configuration are preserved. The bootstrap acquires npm with scripts disabled and invokes `zelavis install
--from-npm <prepared-tree>` using the same plan. Create takes no
folder argument. User mode installs no systemd, Agent or Edge. Install/removal
use an exclusive installer lock and share the runtime data ownership guard.
Foreign installations, live data owners and instance port conflicts are refused;
`--force` permits command replacement only. Stop user processes before maintenance;
a matching owned systemd Platform can be stopped for repair/upgrade. Named Linux/systemd instances use `--instance <name> --port <port>` for a new
installation. Each has its own data/config/account/token/System Store and
`instances/<name>/current`, over shared immutable releases. The default instance
alone may own host Edge, enforced by a persistent record and kernel lock;
secondary instances run with Edge off. Zero-downtime upgrades remain planned.

`sudo zelavis doctor --json` (or `zelavis doctor --user --json`) inspects receipt,
PATH, release/private Node, data owner, units, ports and Agent cgroup/delegation.
It changes no configuration and takes no locks; errors return exit status 1.
Node/Bun Platforms hold `<data>/.platform.lock` before opening their System Store,
with `.platform-owner.json` metadata, until `Zelavis.close()` or process death.

Native packaged installations, including create installs, expose a host-local complete-removal flow:

For user mode, omit sudo: removal deletes the user prefix, private environment,
data and its ownership lock/record, installer lock/receipt and owned command
link, and retains system state.

```bash
sudo zelavis uninstall --all --dry-run
sudo zelavis uninstall --all --confirm DELETE-ALL-ZELAVIS-DATA
```

The runtime-neutral `ZelavisInstallationUninstaller` contract is exported from
`zelavis/runtime`; Node hosts use `createNodeInstallationUninstaller` from
`zelavis/adapters/node`. This capability intentionally has no Platform HTTP
route: it deletes the Platform, Agent, authority material, all Projects and all
Zelavis-owned host state. Install and complete removal have no HTTP/dashboard
route. A current installer receipt covers package/create installs. Plain npm
and source copies without one use their package manager or development lifecycle.
Complete removal includes the prefix's `.install.lock` and the data directory's
`.platform.lock`/`.platform-owner.json`, the public `runtime.json` descriptor and
instance inventory. `uninstall --instance <name> --all` removes only that
instance. Other receipts retain shared releases/current/commands, the incoming
Debian payload, templates and package/APT state; the last instance removes them. Removing default also removes
its `edge-owner.json` and `.edge-owner.lock`.

Local Project recovery is data-safe across the pre-release App Data Fabric
rewrite. When a Project still has the retired single-file App database, Zelavis
replays its event source of truth through the persisted Tenant shard topology,
records durable migration completion, and leaves the original SQLite file in
place as a recovery artifact. Startup stops instead of guessing if both the old
and new layouts already contain unrelated data.

## Entry point preference

Use the package in this order:

1. `new Zelavis(...)` for application/runtime code
2. scoped packages like `zelavis/core` when you are building primitives, tests, or custom infrastructure

The class is the safe batteries-included API. The lower-level `zelavis(...)` function exists for internal runtime composition and is not the public application convention.

## Import split

Use `Zelavis` for application and runtime code:

```ts
import { Zelavis } from "zelavis";
import { nodeAdapter } from "zelavis/adapters/node";
import { createNodeServer } from "zelavis/runtimes/node";
import { effectKeyValueStoreLayer } from "zelavis/db";

const zv = new Zelavis({ adapter: nodeAdapter() });
const server = await createNodeServer(zv);
```

Examples use `zv` as the short local name for a `Zelavis` runtime instance.

Or embed the runtime directly in a Web/fetch environment:

```ts
import { Zelavis } from "zelavis";

const zv = new Zelavis({});

export function GET(request: Request) {
  return zv.fetch(request);
}
```

Use scoped packages when building lower-level primitives, adapters, services, or tests that need direct package APIs:

```ts
import { zelavis } from "zelavis/sdk";
import { defineOAuthProviders } from "zelavis/auth";
```

Plugins are standard npm packages configured via `package.json` manifests (`"type": "module"`, `"exports"`, and `"zelavis": { "kind": "plugin" }`).
Plugin code uses the official Zelavis SDK:

```ts
import { zelavis } from "zelavis/sdk";

zelavis.plugins.ui.menus.create({
  title: "Ecommerce",
  path: "/commerce",
});

zelavis.routes.create({
  id: "commerce.products.list",
  method: "GET",
  path: "/products",
  handler: async () => ({ status: 200, body: [] }),
});
```

Service loading stays pure ESM. Zelavis exposes helpers such as
`loadPluginPackage(...)`, `loadService(...)`, `loadServiceRegistry(...)`, `resolveServiceModule(...)`,
and `removeServiceFromRegistry(...)` so install/load/remove flows stay inside
standard JavaScript module semantics instead of Node-specific loaders.

For runtime composition, Zelavis supports a service registry option with real
install state and activation order:

```ts
import { createServiceRegistry, Zelavis } from "zelavis";

const ecommerce = {
  name: "@zelavis/ecommerce",
  kind: "plugin",
  capabilities: ["api:routes", "dashboard:menu"],
  menu: {
    title: "Ecommerce",
    path: "/commerce",
  },
};

const zv = new Zelavis({
  services: {
    entries: createServiceRegistry([
      {
        service: ecommerce,
        status: "installed",
        source: "official",
        order: 0,
      },
    ]),
  },
});
```

Service setup receives standard JavaScript data only:

- mounted `rootPath`
- API path information
- platform summary (`presets`, resource availability, metadata)
- already collected endpoint groups plus `addEndpointGroup(...)`

That keeps service setup runtime-neutral while still giving services enough
context to mount extra runtime routes. A service never creates other services.

The lower-level `zelavis(...)` function owns internal runtime controls such as
path/mount overrides. Public application examples
should use `new Zelavis(...)`.

## Usage

```ts
import { Zelavis } from "zelavis";
import { nodeAdapter } from "zelavis/adapters/node";
import { createNodeServer } from "zelavis/runtimes/node";

const zv = new Zelavis({ adapter: nodeAdapter() });
const server = await createNodeServer(zv);

server.listen(3000);
```

When you do not need the standalone Node HTTP server, use the Web-style runtime
handler directly:

```ts
const zv = new Zelavis({});

const response = await zv.fetch(
  new Request("http://localhost/zelavis/api/v1/runtime/config"),
);
```

`new Zelavis(...)` is the guarded high-level entrypoint. It accepts app-facing options such as adapters, root path, service registry state, and error handling. Internal runtime knobs like path overrides stay on the lower-level `zelavis(...)` function.

That split is intentional:

- the class is for real application code
- the function is for internal/runtime-facing work

Application code can use the subsystems through the runtime instance:

```ts
const tenantDb = zv.db.forTenant("tenant_acme");

await tenantDb.documents.createCollection({ name: "posts" });

const doc = await tenantDb.documents.insert({
  collection: "posts",
  data: { title: "Hello", published: false },
});

await tenantDb.documents.update({
  collection: "posts",
  id: doc.id,
  data: { published: true },
  mode: "merge",
});

// Key/value is another lens over those same collection records: namespace is
// the collection, key is the document id, and value is the document payload.
const posts = tenantDb.kv.namespace("posts");
await posts.set("welcome", { title: "Welcome", published: true });
const welcome = await posts.get("welcome");

// Effect applications can provide the standard persistence service over the
// same tenant-scoped data without making Effect's unstable API Zelavis's API.
const cacheLayer = effectKeyValueStoreLayer(tenantDb.kv.namespace("cache"));
```

KV writes share document events, optimistic versions, atomic batches and every
declared search, column, measure, graph, spatial and vector projection. They do
not create a second KV database beside the multimodel store. Create the backing
collection with `documents.createCollection` before using the namespace.
Scans are lexicographic and support prefix, lower/upper bounds, direction and
opaque continuation. Sets may carry `ttlMs` or `expiresAt`; observing an expired
entry performs a version-checked document delete, so every projection and the
change feed see the same removal. `namespace.changes()` reads that event-backed
feed, and `namespace.schema(codec)` adds Effect Schema types without changing
the stored JSON object contract. Effect byte values remain visible to document
readers as an explicit base64 envelope.

`documents.modalities({ collection })` makes the multimodal contract
inspectable. Document, KV, events and scalar columns are always ready. Search,
measures, graph, spatial and vector report `requires-declaration` until the
collection defines the semantics needed to interpret its fields; Zelavis does
not pretend an arbitrary string is searchable text or an arbitrary numeric
array is an embedding. Activating a schema version declares what its field
types state (prose → search, numbers → measures, a single reference → an
edge, `GeometryField` → spatial, `VectorField` → embedding) and re-derives the
stored documents' postings before publishing the version; a version whose
declarations stored documents break is refused, and an activation cut off by a
crash finishes when the database opens (`src/db/schema-activation.ts`).

Database administration stays logical too. `zv.db.systemViews` exposes
collections, events, schemas, projections, and time-series definitions without
revealing physical shard drivers or internal `zv_*` tables. `zv.db.backups`
exports a Tenant's records plus the events logged while the export ran, which
a restore applies by version, so an export taken during writes restores to one
moment. A restore's `into` is `empty` (the default, refusing a Tenant that holds
data), `purge` or `merge`, and any other value is refused with
`InvalidRestoreMode`. The matching maintenance endpoints require
`database.inspect`, `database.backup`, or `database.restore` permissions; from
outside a Project they are `client.projects.exportTenant|restoreTenant` and
`zelavis projects export-tenant|restore-tenant`, through the Project proxy.

Indexed numeric document fields must be finite. Inserts, updates, and atomic
batches reject `NaN`, `Infinity`, and `-Infinity` with `InvalidDocumentValue`,
including the collection and field path, before recording an idempotency
receipt. HTTP writes return `400`. SDK and CLI JSON requests reject non-finite
numbers before serialization can silently turn them into `null`.

Reopening a database also opens shards needed by unfinished Tenant moves,
including source shards no longer present in the current partition map.
`db.movement.resume` finishes pending work: an interrupted copy carries on from
the target's head unless its seed was cut off, and a move whose routing already
changed cleans up its source without copying the target again. A move copies the
Tenant's partition as it is — identifiers and log positions included — so
edges, event cursors and projection checkpoints carry on after it. A Tenant
handle is never bound to a shard: each operation runs against the placement
routing names as it starts, under an in-process lease, so a handle taken before
a move works after it. Once routing moves, the move waits for operations that
reached the old shard to finish (up to `drainTimeout`, else `PlacementInUse`
and a resume later) and then removes the Tenant from it entirely, fence
included; until then a write that reached the old shard is refused there
(`TenantMoving`, a 409 over HTTP). The old shard keeps only the partition-map
version that moved the Tenant, so a call routed there by an older map is refused
with `TenantRelocated` (refresh routing and retry) instead of finding the Tenant
empty. A shard's Tenants are the partitions holding
anything, so a Tenant holding only messages, time series or history moves too.
Reopening also finishes any lens rebuild or reindex a crash cut off; until then
that partition answers `LensesRebuilding`.

`db.crossTenantIndexes` keeps one collection's documents from every Tenant in a
partition of its own on the global shard, so a live query across Tenants reads
one partition instead of fanning out (`scatter` remains the operator's tool).
Each Tenant partition is followed from its own cursor, committed with the
entries it produced; a Tenant compacted past its cursor, or removed and written
again (told apart by its partition's `incarnation`), is derived again from its
records. Plugins' `service:` Tenants are never read. It is eventually
consistent: refreshed shortly after each write and swept every minute while the
database is open (`crossTenantRefresh`), and a query reports `refreshedAt`. The
same operations are HTTP routes under `database/cross-tenant-indexes`,
`client.crossTenantIndexes(projectId)` and `zelavis cross-tenant-indexes`.

`db.branchTenant(tenant, into, { outbox })` makes `into` a new Tenant holding
a copy of `tenant` as of one position of its log: records, history,
collections, schemas, projection and time-series state and idempotency
receipts. The source's undelivered outbox messages stay with it (`outbox:
"leave"`, the default) unless `outbox` is `"copy"`. The source keeps taking
writes, and can be moved, while it is copied; the branch is the source at the
branch point and goes its own way from there (there is no merging back). It
keeps the source's identifiers, versions and log positions and records its
lineage, so a cursor or checkpoint from the source up to the branch point
carries on in it. A divided Tenant branches into one divided the same way, part
by part, each part as of its own position: consistent within a part, not across
parts. `db.tenants` lists Tenants (a divided one once, `db.partitions` lists the
partition keys), and the Tenants overview shows a divided Tenant as one entry
with its `parts`. Until a copy is whole its target answers `TenantBranching`; running
the same branch again, or opening the database again, finishes one that was cut
off. The same operation is `POST database/tenants/:tenantId/branch`,
`client.projects.branchTenant`, `zelavis projects branch-tenant` and the
dashboard's **Branch** action on Database → Tenants.

A Tenant can be read out as a stream, a page at a time: `db.exportPage(tenant, { cursor, limit })` (also `POST
database/tenants/:tenantId/export`, `client.projects.exportTenantPage` and `zelavis projects export-stream`) gives its
records and then every change since. Apply the entries by version; once a page says `consistent` they are the Tenant as of
one log position, and the same cursor keeps delivering changes. Nothing is pinned between calls but the Tenant's log, which
the export holds (`store.holdLog`, compaction goes only as far as the lowest live hold) until it is consistent. A divided
Tenant is one export whose entries name their part, consistent once every part is, each as of its own position. The backup
(`backups.exportTenant`) is built on it. `db.maintenance.image(destination)` (also `POST database/maintenance/images`,
`client.projects.createDatabaseImage` and `zelavis projects create-image`) is a physical backup of the whole database
through the ordered key-value interface alone, so any engine images into any other and the copy opens as an ordinary
database; restoring one is the operator's, with the Project stopped. `examples/analytics-feed` is a dependency-free
consumer that keeps an analytics copy of a Tenant current from the stream.

A read of several steps answers from one snapshot of its shard, so a query sees
one moment however many writes land while it runs; writes still see the shard
as it is. `documents.write({ emit })` records messages in the Tenant's outbox in
the same transaction as its changes, and `outbox.read` returns them in commit
order from a cursor, at least once: consumers deduplicate by message id and
`outbox.remove` what they have handled.

Node hosts can persist content-addressed runtime objects with
`createNodeFileArtifactStore({ directory })` from `zelavis/adapters/node`.
Writes verify their SHA-256 key, existing objects remain immutable, and reads
fail on on-disk corruption.

By default, Zelavis owns one safe namespace:

```txt
/zelavis
/zelavis/marketplace
/zelavis/projects/:projectId
/zelavis/projects/:projectId/marketplace
/zelavis/projects/:projectId/settings
/zelavis/server
/zelavis/server/domains
/zelavis/server/backups
/zelavis/server/logs
/zelavis/projects/:projectId/workloads
/zelavis/api/v1/runtime/config
/zelavis/api/v1/runtime/settings
/zelavis/api/v1/runtime/assistant/threads
/zelavis/api/v1/runtime/assistant/threads/:threadId/messages
/zelavis/api/v1/auth
/zelavis/api/v1/database
/zelavis/api/v1/storage/files/*
/zelavis/api/v1/website/pages
/zelavis/api/v1/workloads/*
```

Customize that namespace with `rootPath`:

```ts
const zv = new Zelavis({
  rootPath: "/admin",
});
```

That moves the dashboard and APIs together:

```txt
/admin
/admin/marketplace
/admin/projects/:projectId
/admin/projects/:projectId/marketplace
/admin/projects/:projectId/settings
/admin/server
/admin/server/domains
/admin/server/backups
/admin/server/logs
/admin/projects/:projectId/workloads
/admin/api/v1/runtime/config
/admin/api/v1/runtime/settings
/admin/api/v1/auth
/admin/api/v1/database
/admin/api/v1/storage/files/*
/admin/api/v1/website/pages
/admin/api/v1/workloads/*
```

The dashboard itself is supplied by the `@zelavis/ui` service. The `zelavis`
runtime only wires the service into the service graph and exposes the runtime API
state it needs.

Services can also ship full web apps through the `app` field:

```ts
export default {
  name: "@acme/storefront",
  kind: "plugin",
  capabilities: ["web:app", "api:routes"],
  app: {
    mount: "/",
    mode: "spa",
    bundle: "dist",
    domainPolicy: "optional",
  },
});
```

Apps declare their serving shape and domain policy, not concrete hostnames.
Verified domain bindings live in runtime state. Workspace apps with
`domainPolicy: "optional"` fall back to `/apps/<service-name>` when no verified
domain exists; apps with `domainPolicy: "required"` are not served until a
verified binding exists.

This is also the boundary for optional external deployment providers. Zelavis
can host websites itself from the local runtime; provider adapters such as
external static hosts, DNS, CDN, object storage, image storage, or email belong
in plugins and should not redefine where the Zelavis runtime itself lives.

The main package keeps one adapter layer: **runtime adapters**
(`zelavis/adapters/*`). These describe the self-hosted JavaScript runtime
Zelavis runs on and supply System Store, database, file storage, service package,
and project-runtime defaults.

Framework-specific mounting helpers are not part of the main Platform OS
surface. Long-running hosts should use `zelavis/runtimes/node` for the bundled
Node HTTP server or call `zv.fetch(request)` from fetch-native code.

Available runtime adapters:

```txt
zelavis/adapters/node
zelavis/adapters/bun
```

Node.js is the current supported production host. Bun remains an adapter target
while its full platform and project-runtime suite is completed; Deno is a
planned adapter target.

Available host utilities:

```txt
zelavis/runtimes/node          createNodeServer(zv)
zelavis/runtimes/bun           bun marker
zelavis/runtimes/deno          deno marker
```

Runtime host utilities are separate subpath exports. Import only the runtime
subpath you need so bundlers can drop code for the other host runtimes.

## Database writer commits

Ordered KV engines expose `conditionalWrite(writes, conditions)` alongside their
raw atomic batch. Each condition binds a binary key to its observed bytes, or
explicit absence. The engine checks every condition and commits the batch in one
destination operation; rejection returns `false` and changes nothing. Engines
without conditional commits and a declared coordination scope refuse writable
store activation. `claimGeneration(engine)` returns `{ generation, session }`;
`shardOverKv(shard, engine, claim)` requires that complete claim, while
`openShardOverKv(shard, engine)` performs activation and format preparation.
A shard hands out one store per partition (`shard.partition(name)`): each owns
the key range under its name, with its own identifiers, log and revision.

Shard activation claims a fresh writer session and increments the persisted
generation atomically. Every partition batch checks the shard's generation and
session and the partition's revision read before building the operation, then
advances that revision in the same commit. This covers events, lenses, document receipts, identifier allocation,
replication application, format upgrades, and maintenance. A superseded session
fails with `WriterFenced`; competing changes under the same claim fail with
`StoreError` (`op: "store.conflict"`). Retry the complete operation after a clean
conflict, never its previously built batch. Document checks and their Pending
overlay remain within that operation; transactions remain shard-local.

| Engine | Conditional commit and coordination |
| --- | --- |
| Memory | Synchronous checks and batch within the same engine instance. |
| Node SQLite | Checks and writes inside `BEGIN IMMEDIATE`; independent local connections and SQLite processes are tested on macOS. |
| RocksDB bindings | Native exclusive process/file ownership plus a scoped permit around checks and batches. The evaluated binding shares permits across local handles for the same resolved directory. Concurrent process owners, shared filesystems, and remote takeover are unsupported. |

SQLite ships with Node and is the default for local databases. To select
RocksDB directly, install the optional `@harperfast/rocksdb-js` peer. When
an App reserves its first new primary on another Node, that primary and
later new primaries use RocksDB. The Agent installs the pinned binding on
first use. Existing shards keep their engine and replicas inherit the
engine of their primary.

Workspace tests require both engines, including ordered scans over long
keys and backup drills on a second host. A RocksDB scan can visit extra
entries when long keys share the first 4 KiB. For large text you never filter or order by, declare the
collection's indexed columns explicitly to avoid storing that text in keys.

After building, run `pnpm --filter zelavis bench:fields` to measure selective
reads, full reads, batched writes and encoded sizes on SQLite and RocksDB.
The benchmark compares the current JSON payload with a field offset table
and a layout that puts one large field last. Both alternatives live only in
the benchmark. They speed up skipping a large field at a cost on small records.

Tenant document queries use bounded local memory and share encrypted results
through Fabric Agents by default in clusters. After a local miss, Zelavis learns
which query shapes cost less to read directly and temporarily skips shared
lookups and fills for those queries. It periodically checks one request, backs
off while sharing stays slow and resumes sharing on a faster hit. Use `cache: { adaptive: false }` to keep
sharing every eligible local miss. Pass `cache: { shared: false }`
to `openNodeDatabase` for local caching alone, or `cache: false` to disable it.
Redis and Valkey are optional shared providers through the `@redis/client` peer. See the
[database guide](https://zelavis.com/api/database/#query-caching) for configuration.

After building, run `pnpm --filter zelavis bench:cache` with `redis-server` and
`valkey-server` on PATH. Set `ZELAVIS_TEST_REDIS_SERVER` and
`ZELAVIS_TEST_VALKEY_SERVER` to executable paths to override discovery and
include live provider tests in `pnpm run verify`. The benchmark starts isolated
loopback servers and compares warm hits, cold misses and a 95% read workload
across both engines with caching off, native, shared only and combined.
`bench:api` disables the query cache for engine comparisons.

For sustained document traffic, build first and run each engine separately on
a disposable Linux volume with at least 12 GiB free. Each invocation creates a
fresh database under the working directory and removes it when finished.
The default document bodies total 1.75 GiB. To exceed available memory, use
a 1.25 GiB VM with no swap or increase `ROWS_PER_TENANT` and the disk budget.

```sh
ENGINE=sqlite pnpm --filter zelavis bench:sustained
ENGINE=rocksdb ROCKSDB_BUFFER_MIB=128 pnpm --filter zelavis bench:sustained
PROFILE=paced ENGINE=rocksdb ROCKSDB_BUFFER_MIB=128 pnpm --filter zelavis bench:sustained
PROFILE=paced ENGINE=sqlite pnpm --filter zelavis bench:sustained
```

The examples give RocksDB a shared 128 MiB write-buffer budget in the
benchmark process. This does not cap total memory. Omit `ROCKSDB_BUFFER_MIB`
to test the shipped defaults. On a 1.25 GiB guest without swap the Linux OOM
killer terminated the default RocksDB run during loading. Only use a
disposable VM for memory pressure tests.

For a comparison at the shipped defaults with 3 GiB of document bodies,
use a 2.5 GiB VM without swap and at least 14 GiB of free disk space.

```sh
ENGINE=rocksdb ROWS_PER_TENANT=12288 SECONDS_PER_PHASE=60 pnpm --filter zelavis bench:sustained
ENGINE=sqlite ROWS_PER_TENANT=12288 SECONDS_PER_PHASE=60 pnpm --filter zelavis bench:sustained
```

Sixteen clients share four shards. Each Tenant defaults to 7,168 documents with
16 KiB bodies. The capacity run disables query caching and measures 20% and
50% updates under `crash`, then 20% under `power`. Ordered ten-document pages
make up 5% of requests and the rest are point reads. The paced run uses local
caching, `crash` durability, 20% updates and 300 scheduled requests per second.
It directs 80% of point reads and updates to a hot 10% of each Tenant's data.
Capacity latency measures time inside the API call. Paced latency starts at
the scheduled arrival and includes queuing. Each phase has a ten-second warmup
and 90 measured seconds by default. Override `SECONDS_PER_PHASE` to change the
measurement length. The JSON lines include per-operation latency percentiles,
ten-second throughput samples, Linux process I/O counters and disk usage
after close. A reopen checks the last acknowledged update per Tenant.

Run `pnpm --filter zelavis bench:cache:cluster` for two reader processes and two
TLS Agent processes. The readers start from separate copies of a closed SQLite
fixture at the same revision. The benchmark checks the serving tier for every
mode and times first fills, reuse by the other reader and warm local hits. All
processes run on one host. The Agent path uses pinned HTTPS, the disposable
Redis and Valkey servers use authenticated loopback TCP. Run
`pnpm --filter zelavis bench:cache:cluster --tls` with OpenSSL and TLS-enabled
server binaries to compare all three over TLS. The provider tables disable
automatic selection to isolate each path. The remaining tables compare automatic
selection with forced sharing while the receiving reader's local storage is off,
including a simulated 2 ms request delay through a local TCP proxy. The final
table times 4,096 reads after learning, including every probe. It compares
them with 2,048 direct reads before and 2,048 after the trial. The benchmark
removes the delay on the active connection and verifies that sharing resumes.

Generations are eight bytes and remain safe integers; activation refuses
exhaustion at `Number.MAX_SAFE_INTEGER` or malformed state. The engine refuses
other layouts. Use the explicit Project upgrade to migrate published layouts
or recreate development stores from unreleased layouts. Recovery must retain the
current generation/session metadata; restoring an old authority snapshot is not
a supported takeover procedure.

Opening an engine does not acquire a store writer claim. Writable store activation
is a trusted low-level operation that supersedes prior store sessions; it does not
implement App-shard Fabric placement, distributed failover, backup rollback
protection, or stronger acknowledgement durability. Project runtime placement
has a separate Platform-owned CAS lease and self-fencing in the separately
supervised local Agent; it does not
authorize a remote App-shard writer.
Direct raw-engine access remains trusted and must not bypass the store in App code.

## Project runtime lifecycle

The built-in Node project runtime is the dependable single-host mode used by
local development and smaller self-hosted installations. Each running project
is a separate Node process, but the Platform process owns those children. On
startup, desired-running projects are reconciled in the background one at a
time by default, so Platform readiness does not trigger an unbounded process
storm or wait for the whole project fleet. Operators can raise the bounded
limit when the host has enough capacity:

```ts
const zv = new Zelavis({
  adapter: nodeAdapter({
    projects: {
      startupConcurrency: 4,
      shutdownConcurrency: 8,
    },
  }),
});
```

Call `await zv.close()` during host shutdown. It stops startup reconciliation,
waits for in-flight lifecycle work, asks owned project processes to terminate,
and escalates an individual child to `SIGKILL` when it does not exit after its
grace period. The bundled `zelavis serve` command and Node development example
already combine this with graceful HTTP server shutdown. `close()` is
idempotent.

This process-owned driver deliberately reports
`runtimeOwnership: "platform-process"` and
`survivesControlPlaneRestart: false`. That is
not the intended Zelavis Cloud failure model. At production fleet scale,
project runtimes should be owned by separately supervised Zelavis Agents. The
Platform Fabric remains the global decision maker; each Agent executes
authenticated placement and lifecycle commands through a runtime driver such
as Node process or future rootless OCI. Such a driver reports
`runtimeOwnership: "zelavis-agent"` and
`survivesControlPlaneRestart: true`; stopping or restarting the control plane
does not stop customer apps. Zelavis stays unified at the API, desired-state,
access, and dashboard layers without making every app share the control
plane's process lifetime.

The current local System Store lists projects as a single collection. A cloud
driver with thousands or millions of projects must add paginated discovery,
durable reconciliation queues, leases or fencing, placement, and per-node rate
limits rather than using the local in-memory child-process map as a scheduler.

Deleting a Project is also reconciled lifecycle work. Zelavis first persists a
deletion tombstone, stops the runtime, removes Project-owned Assistant threads,
domain bindings and bundle assets, then destroys the runtime directory and
finally removes the Project record. A failed step leaves the Project visible as
pending deletion; retrying deletion or restarting the Platform resumes from the
last durably completed cleanup participant.

## SDK bundle surfaces

The official SDK is a bundle surface of Zelavis itself, not a separate client
architecture. SDK entry points reuse the portable app contracts and database
core, but intentionally exclude:

- the dashboard UI service
- long-running host runtime utilities
- Node, Bun, and future Deno adapters
- server/project process orchestration

Available SDK entry points:

```txt
zelavis/sdk                  fetch-native SDK core
zelavis/sdk/browser          browser SDK surface
zelavis/sdk/node             Node SDK surface using native fetch
```

Use the browser SDK when code should talk to a running Zelavis Platform OS
without importing host runtime code:

```ts
import {
  createBrowserZelavisClient,
  createDatabase,
} from "zelavis/sdk/browser";

const client = createBrowserZelavisClient({
  baseUrl: "https://example.com",
});

const config = await client.runtime.config();
```

Use the browser SDK's `client.auth` and `client.data(projectId)` for HTTP access to a runtime.
Future browser storage adapters such as IndexedDB and SQLite WASM should attach
to the same database driver boundary instead of creating a separate browser DB
model.

SDK builds can be checked without building the dashboard or host runtimes:

```sh
pnpm --filter zelavis build:sdk
pnpm --filter zelavis build:sdk:browser
pnpm --filter zelavis build:sdk:node
```

At the workspace root, the same commands are available as:

```sh
pnpm build:sdk
pnpm build:sdk:browser
pnpm build:sdk:node
```

These scripts compile only the selected SDK source entry and its imports. They
are the current enforcement point for keeping browser and native-fetch SDK
surfaces separate from UI, host runtimes, and local server adapters.

Runtime resources also feed subsystem persistence in the high-level `Zelavis` class:

- dashboard settings persist through the Platform System Store, or through a configured KV resource in runtimes without a System Store
- the storage subsystem can expose local file storage through the Zelavis API
- website pages can persist through local files when no database subsystem is configured

The dashboard settings endpoint exposes runtime-editable dashboard preferences:

```txt
GET /zelavis/api/v1/runtime/settings
PATCH /zelavis/api/v1/runtime/settings
```

The dashboard service registry also has runtime endpoints:

```txt
GET /zelavis/api/v1/runtime/services
POST /zelavis/api/v1/runtime/services
PATCH /zelavis/api/v1/runtime/services/:name
GET /zelavis/api/v1/runtime/service-page-assets/:service/:bundle/*
```

When a service registry store is configured, these endpoints read and update
real install state instead of a hardcoded list. Dashboard metadata updates
immediately, while service activation is runtime-controlled: an installed
Platform hands traffic to a fresh engine of the same release (requests wait,
none are refused), a host without that ability recomposes in process or asks for
a restart, and a Project recipe is simply used by the next Project created. Runtime config exposes the current adapter's
service activation capabilities so the dashboard can show whether uploaded
specifiers, runtime installs, and isolated execution are actually supported.

Registry stores implement `read()`, `readSnapshot()` and
`compareAndSet(revision, entries)`. A snapshot carries an opaque revision;
`null` means absence. Mutations retry at most eight clean conflicts, reading
again and reapplying the requested change each time. Exhaustion returns HTTP
409 through the existing service endpoints and CLI; the fetch SDK reaches the
same endpoints through `client.json`. Storage errors and unknown write outcomes
are not automatically retried. Startup rejects unreadable or malformed registry
state. Existing `{ services: [...] }` documents remain readable; successful
updates retain source references and unknown fields and add a fresh revision
nonce. No database or file migration is required.

File-backed registries call `requireFileStorageGuarantees` before authoritative
access. The gate requires declared conditional-create and conditional-replace
scope, then probes actual behavior. Successful checks belong to one adapter
configuration/session; errors invalidate the registry's cached check. Create a
new adapter (or replace its capability descriptor) when configuration changes.
S3 adapter options are captured at construction. Writes always use `ifAbsent`
or the observed `ifMatch` etag, including after conflicts.

| Adapter | Registry guarantee and verified scope |
| --- | --- |
| In-memory registry/System Store | Conditional mutations within one process; no persistence. |
| Node SQLite System Store | Atomic conditional mutations across local connections/processes and reopen, tested on macOS. |
| Bun SQLite System Store | Conditional mutations across independent local connections, tested with Bun 1.3.4 on macOS. |
| Local files | Conditional creation across processes; replacement only within one process using the same resolved paths. Registry use requires explicit `{ scope: "process" }` as the third factory argument; host/distributed authority is refused. |
| S3-compatible files | Distributed condition protocol implemented and tested against a simulated endpoint; each configured session must pass the live gate. No production provider qualification is implied. |
| Plain key-value resource | Existing registry data is readable; mutations refuse because the contract has no atomic compare-and-set. Use a System Store or qualified file storage for writes. |

System Store `compareAndSet` accepts an optional fifth `expectedValue` argument;
adapters must compare it atomically with the timestamp when supplied. Registry
writes use both guards to reject timestamp reuse after recreation. These checks
do not establish ownership generations, power-loss durability, hostile-writer
containment, backup rollback safety, or distributed live service activation.

`POST /runtime/services` registers a non-marketplace ESM source with
`{ name, specifier }`. The best portable input is a module specifier or hosted
ESM entry point that the active host knows how to resolve.

Installed services can also attach iframe-backed dashboard documents to their
menu items with `menu.page`. The dashboard receives a safe `src` URL from
runtime config and mounts it through the `zelavis-service-frame` web component,
so service UI can be a full HTML document instead of a React component tied to
Zelavis dashboard internals.

`menu.path` and `menu.page.file` intentionally mean different things:

- `menu.path` is the dashboard URL. System services whose screens already ship
  with `@zelavis/ui` should use this without `menu.page`; the dashboard renders
  the local React Router route directly and no iframe is mounted.
- `menu.page.file` is a browser-extension-style HTML entry file inside the
  service bundle. Zelavis serves it through the generated service-page asset URL
  and the dashboard iframe loads that URL. The iframe never points at a raw
  filesystem path. Relative assets such as `<script src="./settings.js">` work
  when they are shipped beside the HTML file in the same bundle.
- If the HTML file boots a SPA, that SPA owns its internal router, tabs, and
  menu. Zelavis sidebar items select concrete HTML entry files; they do not
  deep-link into plugin-private SPA routes.

That lets a custom service ship simple static dashboard pages:

```ts
import { zelavis } from "zelavis/sdk";

zelavis.plugins.ui.menus.create({
  title: "Reports",
  path: "/reports",
  page: {
    id: "dashboard",
    file: "dashboard.html",
  },
    items: [
      {
        title: "Settings",
        path: "/reports/settings",
        page: {
          id: "settings",
          file: "settings.html",
        },
      },
    ],
  },
});
```

`dashboard.html` can be plain HTML or boot a client app with normal relative
assets from the same bundle:

```html
<main id="app"></main>
<script type="module" src="./dashboard.js"></script>
```

Dynamic menu sections use the same item schema as static service menus. A
service-owned endpoint returns a JSON menu fragment:

```json
{
  "items": [
    {
      "title": "Reports",
      "path": "/reports/monthly",
      "page": {
        "id": "monthly",
        "file": "monthly.html"
      }
    }
  ]
}
```

When a file storage resource exists, Zelavis can also expose the built-in storage subsystem:

```txt
GET /zelavis/api/v1/storage/files
GET /zelavis/api/v1/storage/files/*
GET /zelavis/api/v1/storage/files/*?format=metadata
PUT /zelavis/api/v1/storage/files/*
DELETE /zelavis/api/v1/storage/files/*
```

Writes return file metadata plus a first-class Zelavis file reference, and reads expose the SHA-256 checksum through metadata responses and the `x-zelavis-checksum-sha256` response header when available.

For generic object storage that is not really a hosting platform decision, Zelavis also exposes a first-party S3-compatible helper:

```ts
import { createS3CompatibleFileStorage } from "zelavis/storage/s3";
```

Use it when you want the normal Zelavis storage contract, metadata, and file-reference flow on top of an S3-compatible bucket.

Root path changes are saved as pending settings and report `restartRequired`
because mounted routes cannot move safely while the runtime is already running.
Runtime resources such as KV or file storage are used as settings defaults when
they are available.

For local Zelavis development, use the `pnpm dev` workflow. It starts the
runtime and UI dev server together and wires dashboard requests to the live UI
build.

`pnpm dev` builds the unified package and product services under
`packages/zelavis/services`. The built-in App stack lives in this package under
`src/app` and is exported as `zelavis/app`. Native Projects run Zelavis directly
in the Project role with one exact `engineVersion` and no recipe lock; parent
Platform upgrades do not silently upgrade child Apps.

Packaged Node installations run both Platform and App engines behind persistent
hosts. Qualified updates keep ingress and preview ports bound, drain requests,
transfer exclusive database ownership, and resume traffic after readiness and
durable selection acknowledgement. A failed candidate is fenced before rollback.
System installations use a separately supervised Project Agent so running Apps
and qualified recipe processes survive a Platform engine handover.
Project Agent conversion never holds the dashboard, authentication or repair
APIs. Recovered public workloads resume independently of private integration
warmup; failed conversion reports degradation and releases its coordination
hold while Project ownership checks remain enforced.

New Apps and explicit native App engine upgrades use the latest qualified
installed engine. Parent updates and rollbacks preserve existing App engine pins.
The dashboard offers **Zelavis version** at creation and **Manage version** on
native App cards. SDK `client.projects.versions(id?)` and
`client.projects.switchVersion(id, exactVersion)` match
`zelavis projects versions [id]` and
`zelavis projects switch-version <id> --engine-version <exact-version>`.
Choices are qualified installed engines carrying the Project-role capability.
The default for new Apps is the latest available engine. An installation without
the persistent host needs one full installer run with a restart before it can use
live updates. See the [update architecture](../../website/pages/architecture/updates/index.md).

The dashboard, project registry, Platform settings, and service registry state
persist through the separate System Store. Zelavis App capabilities run inside
created Project runtimes.

## Plugin API authoring

Use `zelavis.createAPI({ resource: { async list(input) { /* ... */ } } })`
from `zelavis/sdk` while a package is loaded. The manifest namespace owns its
generated routes, and the existing SDK and CLI discover those operations.
Use `{ routes: false }` for local authoring helpers and `operations.create`
for explicit schemas, response codes, and route contracts. See the
[plugin API guide](../../website/pages/guides/plugin-api/index.md).

Running local Projects receive a separate HTTP preview port from Zelavis Edge.
The dashboard's Site and managed Admin links use its browser hostname and that
port, so an installed VPS shows a reachable server address rather than the
Project's private loopback target. The port survives Project and Platform
restarts, closes while stopped, and is removed on deletion. Previews follow the
Platform's listen host; remote Node previews are unavailable. Preview HTTP is
separate from hostname and HTTPS configuration.

## License

The Zelavis Platform is licensed under the GNU Affero General Public License v3.0
only (`LICENSE`, `AGPL-3.0-only`). The client SDK (`zelavis/sdk*`), authoring
contracts (`zelavis/service`, `zelavis/recipe`), and their runtime helpers are
licensed under the MIT License (`LICENSE-MIT`), which also includes an AGPLv3
Section 7 plugin exception for independent services and plugins. Third-party
derived authentication source files remain under the Apache License, Version 2.0
(`LICENSE-APACHE`): each carries its provenance header, `src/auth/upstream.json`
records them, and `NOTICE` carries the attribution. The package's SPDX expression
is therefore `AGPL-3.0-only AND MIT AND Apache-2.0`. Commercial licenses without
AGPL obligations are available via `licensing@zelavis.com`.
