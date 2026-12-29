# Platform And App Service Boundary

- **Zelavis Platform OS** is the `zelavis` package: the official framework and
  App Platform distribution, long-running control plane, dashboard, project
  registry, server management, System Store, service registry, and lifecycle
  orchestration.
- **Zelavis App** is the official Firebase/Supabase-style project stack made
  from app-facing database, auth, storage, and workload services. Native Zelavis
  Projects (`kind: "zelavis"`, `runtimeKind: "native"`) run the `zelavis` engine
  directly in the Project role with one exact `engineVersion` and no bundled
  recipe package or separate recipe version.
- **Project recipes** are the versioned create-project definitions and runtime
  entrypoints behind Marketplace apps and starters. They are services with
  `kind: "app"`; optional Project recipe metadata declares runtime
  compatibility.
  Every Project locks its exact recipe/runtime version (`{ name, version, specifier }`),
  so a newer parent Platform can keep running older Projects without silently
  rewriting them. Project recipes own setup/provisioning behavior, default
  files, menu metadata, and the runtime services mounted in the created
  Project.
- **Multi-Version Recipe Support**: The Platform supports multiple
  installed/available versions of third-party Project recipes (e.g. WordPress,
  Drupal, Laravel). Operators and projects install and lock alternative recipe
  versions via marketplaces. Runtime drivers execute the exact version locked in
  the Project's runtime database. Preparation keeps a verified frozen recipe, or
  takes the exact recipe from its trusted catalogue. A lock with no exact source
  fails to prepare with that reason. The way out is an explicit **recipe
  upgrade** (`POST /projects/:id/upgrade`, `client.projects.upgrade`,
  `zelavis projects upgrade`): a stopped or failed Project, or a running Project
  whose driver advertises `zeroDowntimeUpdates` or `recipeUpdateMode: "integration"`,
  is re-locked to another available Project recipe (naming it when the locked
  name is no longer shipped) and its new artifact is frozen first, swapped in
  only when complete, so a failed upgrade leaves the Project as it was. Each
  read reports `recipeStatus` (`current`, `upgradeAvailable`, `unavailable`);
  the Platform never upgrades a third-party recipe on its own. Native Zelavis
  Projects have no recipe lock or `recipeStatus`: they pin a single exact
  `engineVersion` and manage updates through the versions endpoint and opt-in
  auto-update policy.
- **Frontends (The WordPress Theme Analogy)**: Services with `kind: "frontend"`
  are the visual "face" of an installation or a Project, functioning exactly
  like themes and templates do in WordPress, but for headless, modern web apps.
  - The Platform itself uses `@zelavis/ui` (`kind: "frontend"`) as its face (the dashboard).
  - A blog project runs a native Zelavis Project for backend infrastructure + a Blog Frontend theme (`kind: "frontend"`).
  - An ecommerce project runs a native Zelavis Project + `@zelavis/ecommerce` plugin + a Storefront theme (`kind: "frontend"`).
  - Swapping a frontend (e.g. from an Astro blog to a Next.js blog) leaves all project data, auth accounts, and schemas untouched.
- **Standardized Nested Child Marketplaces**: The marketplace architecture is
  strictly hierarchical and standardized across CLI, REST API, and UI for all
  three service kinds (`app`, `plugin`, `frontend`):
  - **Root Platform Marketplace** (`/zelavis/marketplace`): Platform-level Project recipes (`kind: "app"` starters/apps), server provider plugins, and control plane themes.
  - **Project Child Marketplace** (`/zelavis/projects/:projectId/marketplace`): Project-scoped plugins (`kind: "plugin"` e.g. ecommerce, payment gateways, custom auth) and themes/storefronts (`kind: "frontend"`).
  - A uniform command structure (`zelavis marketplace search|install|list`) and uniform REST API routes operate across both scopes.
- **Plugins** use `kind: "plugin"` and extend the Platform or a Project
  runtime. Auth, Database, Workloads, Fabric, UI, and Marketplace are plugins
  the operator composed rather than a separate kind: what makes them trusted is
  `scope: "system"`, not a label. A plugin is not a Project recipe and does not
  appear in the create-project selector merely because it is built in.
- There is no `core` kind, and no `web-app`, `website`, `dashboard-extension`,
  `provider`, or `template`. Each described who shipped a service or restated a
  capability, and nothing ever branched on them. A provider is discovered by
  its capability, and that capability names the service it extends
  (`zelavis/auth:authenticator`, `@acme/shop:payments`) rather than a bare domain
  two plugins could both scan for.
- **System Services** are trusted Platform OS capabilities. Do not call every
  bundled project service a system service.
- **System Store** is Platform OS persistence. Server → Database is its read-only,
  paginated namespace/record inspection surface; require system-scoped
  `server.database.inspect` and redact secrets. It is not the Project Database API. Local adapters default to
  `.zelavis/system/zelavis.sqlite`. It must stay separate from `zelavis/db`
  project databases and must never appear in a project's Database UI.
- Fresh installations have one bootstrap state and one first-owner authority.
  The interactive `zelavis setup` CLI and the `@zelavis/ui` `/setup` route are
  presentations over the existing `/auth/bootstrap` capability; do not add a
  second setup flag, owner-creation path, or frontend-only authority. While
  bootstrap is required, the dashboard redirects every first visit to the
  setup wizard. Once the durable owner claim succeeds, setup stays closed and
  the normal authenticated dashboard/login flow owns subsequent visits.
- The Platform process does not mount an app-facing `zelavis/db` service by
  default. Services installed on the Platform share one private services database
  (`<data>/services-database`), reachable only as their `core.database`; each keeps
  to its `service:<name>` Tenant, it has no routes or dashboard, it is backed up
  with the System Store and the identity database, and it is restored host-locally
  with `zelavis services-database restore`.
  Each Zelavis App project owns its logical database below
  `.zelavis/projects/<projectId>/.zelavis/data`; the official recipe maps its
  virtual shard ranges across several physical SQLite shard files even on one
  Node. Project-private topology and runtime metadata stays separate at
  `.zelavis/projects/<projectId>/.zelavis/runtime/zelavis.sqlite`.
- A Project runtime is the same `zelavis()` composition as the Platform with
  `role: "project"`, not a different system. It composes Auth, Database and
  Workloads itself as native subsystems; only where Auth keeps its accounts
  differs (the Project's own database instead of the Platform's identity
  database). Native Zelavis Projects carry no recipe lock and mount no
  subsystem through a package `setup`. Every runtime has its own services folder: the Platform's is
  `<data>/services`, and a Project's is `services` inside its own `.zelavis`
  data root, so what a Project installs belongs to that Project only. Do not
  reintroduce a separate Project composition or a recipe-mounted backend stack.
  A Project's face is the static `kind: "frontend"` package installed in that
  folder, mounted at its root and read from where it lies (a frontend needs no
  JavaScript entry); until one is installed the "no frontend yet" placeholder
  answers. On the Platform a folder frontend is corralled under `/apps/<name>`
  like any extension's app and can never take over `/`. A Project serves exactly one installed static frontend: selecting one is
  installing it through the ordinary service registry (HTTP, SDK and CLI already
  cover it), which sets the previous one aside; there is no separate selection
  API. With several installed by discovery, declared order then name decides. Folder-discovered and
  registry-installed packages are always extension-scoped.
- Project routes and grants always require a real project ID. Never introduce
  an implicit `default` project or fall back from a project API request to the
  Platform runtime.
- `zelavis/core`, `zelavis/runtime`, `zelavis/fabric`, `zelavis/workload`,
  `zelavis/artifact`, and `zelavis/provider` are public subpaths of the one
  package. Their implementation lives under `packages/zelavis/src/core` and is
  the reusable, product-neutral foundation for both the privileged Platform and
  scoped Zelavis Apps. Hosting business logic stays in the Platform layer; App
  business logic stays inside the Project.
- Trusted product-specific control-plane services live under
  `packages/zelavis/src/platform`. First-party product surfaces are their own
  packages under `packages/zelavis/services/*`: `@zelavis/ui` owns
  dashboard delivery, `@zelavis/marketplace` owns the marketplace, and
  `@zelavis/auth` owns the auth settings dashboard page and provider catalogue.
  These internal services assemble the public core primitives into the Zelavis
  product and are not separate public framework brands.
- **Core Subsystems vs. Services**: Foundational capabilities built into the
  Platform OS — Auth & Permissions, Database engine, Fabric scheduler,
  and Server Control Plane — are **Platform Subsystems**, not "services".
  They are core platform primitives providing native runtime APIs (`runtime.auth`,
  `runtime.database`, authenticators, and core routes), not pseudo-plugins
  disguised with `kind: "plugin"` in `runtime.services`. "Services" is a concept
  strictly reserved for loadable components: first-party services in
  `packages/zelavis/services/*`, officially maintained services in `zelavis-services/*`, Project recipes,
  and external extensions.
- **Service Dashboard Pages**: `pageAssets` is obsolete and removed. All service
  dashboard pages and static assets stream directly from their named bundle directory below `packageDir`.
  A bundle is one safe directory name; never fall back to the package root, and resolve symlinks before
  proving a file remains inside that bundle. Inlined asset string maps are not supported.
  The installed frontend may supply a component runtime (`serviceUi`: `@zelavis/ui`
  builds `fuzor/ui` under the `zv` brand); the Platform adds its stylesheet and module to
  every HTML page it serves unless the page opts out with
  `<meta name="zelavis-service-ui" content="none">`. The entry discovers component tags and imports only their families,
  including markup added later; page code waits for `customElements.whenDefined` before using a component's methods
  or form value. `serviceUi.modules` is a map of flat content-hashed JavaScript filenames to static build source.
  `runtime/service-ui/:file` serves only exact own entries in that map, never arbitrary filesystem or service paths.
  The entry, stylesheet and build modules are public on purpose:
  an extension's page is sandboxed with an opaque origin and sends no credentials.
  For the same reason the dashboard frames an extension's page at a page capability URL
  (`runtime/page-capabilities/<token>/<bundle>/<file>`, `platform/page-capability.ts`): an HMAC token
  (key derived from the installation master secret) naming service, bundle and optional Project, expiring in hours,
  minted for an authenticated viewer by a GET that records nothing (`project.view` for a Project's page). The Platform builds every path it reads
  from the token's claims, never from the request, and a Project's files are fetched through the Gateway forwarder
  as a `service-page` principal with no permissions. Never widen it to files outside that bundle.
  Trust is the `scope` the host composed a service with: services the operator passes to `zelavis()`, the bundled
  ones (`loadSystemPackage`) and the selected frontend are `system`; anything installed or dropped into a services
  folder is forced to `extension`, and a service reported with no scope is treated as one. `runtime/config` and the
  registry listing say the same, and the dashboard puts an extension's menus only in the Extensions slide and frames
  its page without the dashboard's origin.

`zelavis/core` owns the generic service definition, loading, composition,
endpoint, and contribution transport contracts. Product services may define
namespaced extension points on top of that mechanism. Only statically trusted
product or system services may introduce a new extension-point schema or privileged
manifest capability; ordinary services and marketplace extensions may
contribute values to an allowed extension point after validation.

Do not reintroduce `childServices`, service `extends`, parent-maintained plugin
name allow-lists, or hidden child setup contexts. Auth methods, payment
providers, and similar integrations are ordinary installed plugins discovered
by a declared capability and validated against the owning domain's explicit
public registration contract. Plugins may also expose their own endpoint-backed
capabilities as normal services.

Bundled product packages, including `@zelavis/ui`, use the same manifest and
SDK registration path as installed packages. Static identity, capabilities,
Marketplace and Project recipe metadata belong only in `package.json`.
`loadPluginPackage` rejects exported metadata and raw `api` objects. Trust
(`scope`) and package location come from host loading options, never exports.
Use a package `register(configuration)` hook for per-load SDK declarations,
`zelavis.createAPI`/`zelavis.operations.create` for APIs, and `zelavis.setup`
for runtime-dependent setup. Static frontends attach runtime shell/dev behavior
through `zelavis.frontend.configure`; do not revive a parallel UI service factory.
The register hook runs for every load despite ESM caching, so do not cache a
first-party service globally to preserve module-evaluation side effects.

Dashboard menu semantics belong to `@zelavis/ui`: it defines what a menu
contribution means and renders it. `zelavis/core` may carry runtime-neutral
menu/contribution wire data so headless Project runtimes do not need to bundle
the dashboard. Services are configured through the `package.json` `zelavis`
namespace; the retired `zelavis.service.json` sidecar is no longer read. Do not
let services add arbitrary top-level keys to that namespace; use a stable
namespaced contribution map when the generic extension-point mechanism is
introduced.

The Platform OS can create multiple native Zelavis App Projects directly in
the Project role (`kind: "zelavis"`, `runtimeKind: "native"`, exact
`engineVersion`, no recipe). The default Node adapter prepares each Project
under `.zelavis/projects/<id>`, pins the exact engine version, and runs it in a
separate Node process. A parent Platform update must never rewrite that pin.
For third-party recipe Projects, preparing a Project materializes its recipe
package into `<project>/.zelavis/recipe/package` and records a content digest
in the lock (`recipe.artifact.digest`); the runner loads that artifact,
verifies the digest, name and version, and refuses modified or mismatched code.
A Platform upgrade therefore cannot change or break the recipe an existing
Project runs. Preparation runs on every start and keeps a verified artifact
rather than re-taking it from the Platform's copy. Installed native Apps pin
the complete engine artifact in their host descriptor and execute its private
Node through the verified installed release catalog; parent updates never
rewrite that selection. Verification precedes every execution, but a process
hashes an unchanged file once (stat fingerprint, ctime included) and one
operation verifies a release once; the guarantee and its limits are in
`website/pages/architecture/updates/index.md` ("Integrity and recovery"). Never
keep a release's verification beyond one operation, and never share any of it
across processes or persist it. Checkout execution supports only its current
development engine. Public controls select exact qualified installed engines
carrying the Project-role capability, including older versions. A recipe lock
with no verified frozen copy or exact trusted source is refused, never run with
the parent's recipe.
This is operational isolation for trusted Project code, not a hostile-code
security sandbox. Project lifecycle code must stay behind the runtime-driver
contract so rootless OCI containers and stronger isolation can replace it later.
Do not run app project services directly inside the Platform process; the
Platform dashboard must communicate with project runtimes through the Project
Gateway boundary. The current proxy route is the first local implementation of
that boundary.

The exact digest-verified frozen recipe manifest owns runtime classification and
Project integration metadata. Catalogue summaries only advertise acquisition;
they must preserve managed declarations, and may never override the selected
package's definition. Project driver wrappers forward the verified definition.
Opening managed Project overview pages must not probe unused native APIs.

Custom recipe runtimes execute from verified digest-specific module paths below
`<projects>/.recipe-modules` so ESM caching cannot reuse relative imports
from a previous recipe during an explicit upgrade. A driver, and the copy it runs
from, is shared by every Project frozen to the same digest, so the copy never
lives inside one Project: deleting that Project would break the others. These
are derived copies, not a second lock or authority, rebuilt from a Project's
frozen recipe when missing and pruned at adoption when no loaded driver uses them. Failed preparation restores the previous frozen
recipe and host descriptor. Record the locked driver before provisioning so
its custom cleanup can still run after failure and restart. A missing descriptor after early preparation failure
must still allow cleanup of that exact Project through its trusted driver or
Agent; malformed descriptors and genuine cleanup failures must remain visible.


**The app folder rule.** A third-party app's Project keeps the application, and only the
application, in `<project>/app/`: its code, uploads and configuration (`app/site`) and its database
(`app/db`), each a named directory of the recipe manifest. Zelavis never writes inside `app/` after the
app is installed, whatever changes around it: recipe versions, integration code, dashboard menus and
APIs, Platform updates. Everything Zelavis owns for running the app (web server and PHP-FPM
configuration, pid files, logs, `run/`, `tmp/`, `sessions/`) lives in `<project>/.zelavis/server/`, the
recipe runtime's `root`, which Zelavis may rewrite freely. Recipe manifest contract 2 is this layout;
contract 1 (application and plumbing together in `app/`) runs unchanged until its Project upgrades to a
contract 2 recipe, which moves only the plumbing out. A new recipe declares every directory of
application data as a named directory, and nothing else of the application lives under `root`. Each
named directory also says how a backup captures it (`backup`: `files` copied as it is, or `recipe`, made
consistent by the recipe's own `backup` phase, such as a database dump with `dumpMariaDb`); a managed
Project's integration runtime stages both as the `app` backup component (`stageRecipeBackup`), never
writing inside `app/`. A directory that declares neither is not captured, and the backup says so.

Managed third-party app recipe updates refresh Zelavis integration, not the app's
software. When the recipe also supervises the app's processes (a recipe runtime such as
WordPress, and any future Joomla, phpBB, PrestaShop or TYPO3 recipe), the running update is one
transaction: the recipe's plan is reconciled first (kept, reloaded or replaced processes, and
configuration rewritten by its install phase) and can be undone; the integration host's
handover is the single commit point, and a crash is settled from the host's proven selection
(`settleUpdate`). A recipe upgraded while the Project is stopped prepares the app (install
phase, recorded as `installedFor` in the recipe state) the next time it starts. This is generic:
nothing in it knows WordPress. WordPress and future Drupal/Shopware/PrestaShop/TYPO3/Joomla apps own
their software updates. The native managed-runtime path must keep the service
running, stage a verified integration recipe, persist its update intent, and
commit metadata/artifact without provisioning, rewriting runtime configuration,
or start/stop/restart. Activate SDK menus, operation discovery, REST/setup
endpoints and disk-backed dashboard pages in a separate Project-scoped Zelavis
integration runtime behind the existing Gateway. It uses the shared persistent
host/Effect handover, its private state lives below the Project's `.zelavis/integration`,
and it shares the workload's existing Agent/Fabric placement. Managed apps use
an ordinary private Zelavis App composition by default: Database, Auth, Storage
and Workloads are available through normal Project APIs and `zelavis.setup`
`core` APIs, without feature enable switches or a second visible Project record.
The bound App and all its data belong to the managed Project and share its
cleanup and authority. App software and its own database stay separate. For managed
third-party Apps, the bound Zelavis database supports additional features built
by services and extensions; it does not store, replace, or automatically mirror
the application's own tables (for example WordPress's MariaDB tables). Keep their
APIs, storage, dashboard navigation and terminology distinct. Record
successful subsystem requests and service-facing native API calls in the bound
runtime's own store. Availability remains independent of usage; the dashboard
reuses native sections only after the corresponding API has been used. Merely
opening a managed dashboard, probing configuration, or internally using the
identity database must not reveal unused sections. Keep usage and workloads
through handover/restart. Adopted bound Apps converge to the current qualified
Platform engine through the existing persistent host; preserve their recipe
lock, running third-party app, and interrupted recipe-update recovery. Native
visible Apps retain their explicitly selected engine versions.
Never mount recipe
endpoints into the Platform or forward Platform authority to third-party software.
Adopt integration hosts separately from app processes through the same Agent;
keep the app supervisor serving. Recover an interrupted live update from proved
host selection, including a missing canonical recipe; passive updates restore
previous snapshots. Never claim activation from metadata-only tests. Preserve app identity, runtime
entry, host package set and isolation intent; refuse changed deployment contracts
without disturbing the existing app. Native Zelavis App upgrades and version
switches replace the full engine through the same Effect handover as the outer
Platform; Fabric authority remains with that outer control plane.

Project deletion is a durable Platform lifecycle operation, not a direct
filesystem shortcut. Persist a deletion tombstone before cleanup, stop the
runtime, run stable idempotent cleanup participants, remove runtime/project data
last, and delete the Project registry record only after every participant has
completed. Failed deletion remains visible and retryable, and reconciliation
must resume it after restart without rerunning durably completed participants.
Dashboard cards refresh persisted lifecycle state after failed mutations; a
deletion tombstone disables start/restart/upgrade and offers explicit Retry
deletion with its cleanup error. Never clear a tombstone to resurrect a Project.
Any new Platform resource keyed by Project identity must register a cleanup
participant; deleting a Project must not leave Assistant threads and their
approval requests, its own Assistant provider key, domain bindings, bundle
assets, project-private databases, logs, locks, or runtime metadata behind.

The canonical hierarchy is: Platform scales Projects, Projects scale Tenants,
and exceptional Tenants scale Shards by being divided into parts, each of which
routes and stores as a Tenant of its own. Dividing is declared and carries no
data, so it is refused for a Tenant that already holds records; re-keying an
occupied Tenant into parts is a separate migration. Project is the universal
first-level workload and hard isolation boundary for Zelavis Apps, WordPress,
static sites, generic applications, and future managed kinds. Tenant is an
App-owned logical data/workload boundary. Principal/User is an authenticated
identity and is not interchangeable with either Project or Tenant.

Treat the Platform OS as the control plane and project runtimes as the data
plane. A unified product does not require both planes to share one failure
domain. The Platform Fabric is the one privileged hosting authority: it owns
physical nodes, Project allocation, placement, routing, generation/fencing,
and fleet policy. A Zelavis App may reuse workload primitives only within its
Project authority and granted resource envelope. A child knows its parent but
never becomes its parent.

A future Project may be promoted into a **delegated Project Platform**, also
called a Project Cell. It may use the same Zelavis engine to manage multiple
nested Apps or Projects within its allocation, but it remains scoped by the
parent. The parent Fabric places and moves the whole cell, including its nested
workloads, as one isolation and placement group. Promotion must not implicitly
grant root provider credentials, physical Node authority, or an unconstrained
resource envelope. This is a prepared architecture direction, not current
operational nested scheduling.

Fabric decides globally and authenticated Zelavis Agents execute locally.
Runtime drivers such as Node process, Bun, OCI, VM, or dedicated host are Agent
execution implementations, not competing schedulers. The built-in Node process
driver is the development and small single-host mode: the Platform process owns
its children, reconciles desired state with bounded concurrency, and stops them
when `Zelavis.close()` runs. Production worker Agents must be supervised
separately so customer runtimes survive control-plane restarts while remaining
subject to the one logical Platform authority.

Linux Node system Project Agents use an opt-in survivable runner: flush validated
UUID/boot/start-tick records before exec activation, keep append-file output,
recover under kernel locks, and revalidate placement leases before exposing
handles. Native and managed integration hosts use authenticated private socket
control with command deduplication; never persist Gateway keys in process records
or logs. The Project Agent unit is process-only (`KillMode=process`, no delegated
operation controllers); the separate root operation Agent retains its containment.
Project units omit `PrivateTmp` so surviving databases do not depend on an
Agent-owned temporary namespace. Qualify writes after the full update sequence.
A reconnecting client keeps handles through bounded transport loss, rebinds by
identity, and never replays ambiguous starts or operation submissions. Explicit
stops consume only a valid generation/boot/expiry marker; markerless shutdown
stops workloads. Uninstall also kills the owned unit cgroup. Agent update failure
reports degradation without rolling back the selected Platform engine.
Pre-protocol Agents convert once through Update now with held Project admission and a
Project restart. This conversion hold must never gate the dashboard, authentication,
Project status, logs, diagnostics or repair controls. Release public traffic when
its workloads recover, independently of private integration warmup; failed recovery
reports degradation and releases the coordination hold, while ordinary per-Project
readiness and ownership fencing remain in force. Qualify failed and slow recovery,
not only successful conversion. User-mode embedded Agents follow when their host next starts;
remote-worker/Bun replacement and multi-host partition recovery remain unqualified.
Conversion restores only previously used private integrations; an unused hosting
Project must not acquire a backend merely because the Platform updates. Include
private integration startup failures in that Project's ordinary logs and diagnostics.
Private restoration runs after public recovery, with its own bounded concurrency
and per-Project deadlines; it must not extend or fail a completed Agent conversion.
The updater's reporting window must exceed the engine's public recovery window.
Primitive proofs alone do not qualify a release: the installed update and conversion gates do.

Platform and Zelavis App engine updates use one shared handover design:
`core/runtime/admission.ts` and `handover.ts`, with concrete Node execution under
`adapters/_node-runtime-*`. Prepare code without opening live stores, drain
accepted traffic, prove the previous writable owner released its resources,
then activate and probe the candidate. A drain timeout resumes the previous
owner without disconnecting streams. Failed activation fences the candidate
before rollback; unproven rollback requires explicit recovery. The internal Node
supervisor journal holds a kernel lock, flushes selection/checkpoints atomically,
and grants a recovered generation only after prior engines are fenced. Candidate
generations are never reused after failed preparation or drain. Immutable recipe
snapshots preserve both candidates and rollback artifacts. A stable Gateway
broker consumes parent envelopes before queuing and signs private worker
envelopes after admission; worker replacement must not reset external replay
protection or expire an already accepted caller's authority. The normal Node
entrypoints share the engine factories. The App entrypoint is a persistent host:
qualified running App recipe upgrades persist an update intent, freeze a candidate
without changing canonical files, and commit both the host journal and Project
lock before resuming admission. Reconciliation settles unfinished updates from
the host's proved selection; a deletion tombstone takes precedence over recovery.
An explicit stop may fence a failed handover, but never clears its intent without
ownership proof. Gateway re-keying uses only the authenticated Agent pipe.
Installed Apps execute their locked artifact with its private Node; the updater
retains all qualified engines. The main Platform uses that same persistent host.
Root inventory selection acknowledges its current link, private receipt and public
version descriptor before admission resumes. Preview listeners share admission
and remain bound through handover and rollback. Separately supervised Agents keep
running Projects under a persisted Fabric custody session; adoption must prove
stable addresses before releasing the old engine. New Apps and explicit App recipe
upgrades select the latest qualified installed engine by default. Explicit
independent-version controls can select another qualified installed engine. Unsupported running drivers refuse a handover before
writer transfer. Installations without the protocol need one full local installer
conversion, which restarts their old process; there is no restart fallback in live
updates.
Never add a separate App update algorithm or compatibility shim.

Never restore all desired-running projects with an unbounded `Promise.all` or
make control-plane readiness wait for an entire fleet to start. Reconciliation
must be bounded, asynchronous, idempotent, and safe to retry. Distributed
drivers will also need leases or fencing, durable work queues, health-based
placement, and paginated project discovery; do not stretch the in-process Node
child map into the Zelavis Cloud scheduler.

Zelavis Isolation owns one server policy and one immutable execution mode per Project.
Keep policy, capability declarations, detection and dispatch in
`packages/zelavis/src/isolation`. The System Store holds `{ minimum, docker }`.
Automatic admission prefers a qualified, compatible Firecracker guest, then
Hardened Linux and finally a trusted process. A stricter minimum is a floor.
Docker defaults off. Only a locked OCI install method selects `container`.
Run digest-pinned HTTP images through the private signed Agent operation.
Never grant the Platform a Docker socket, allow implicit pulls, or send
arbitrary Docker arguments. Private ingress uses a systemd socket in the
container network namespace. Only `outbound: true` selects a bridge and
required network isolation refuses it. A persistent method has one writer
at /data. Only a stopped writer can take or restore a local snapshot.
Explicitly interchangeable HTTP modules and images share Fabric placement
and one budget divided by the ceiling. Keep slot zero on the coordinator.
Use Fabric's shared count bound, enforce the operator budget and scale from
measured connections and optional request rates. Require a shared placement
authority and confirmed fencing before coordinator takeover. For embedded
stateless HTTP, route only through the dedicated verified ingress set.
Use one SQLite witness or three pinned ingresses sharing the same three-voter
etcd cluster. Keep the high-water epoch durable, compare both deployment and
live-marker revisions, and require majority reads before forwarding and before
returning a buffered response. Only the replicated stateless HTTP manager
uses short leases (2, 3, 5 or 10 seconds, default 3). Bind peer identities to pinned mutual TLS and
reject the prior epoch's late responses. Never use route revocation to fence
a writer or singleton. Place
additional slots only on ready workers advertising the pinned digest. Require
a single-use signed command per stream, expiring grants, worker-local root
operations and a fresh readiness check before switching traffic. Keep storage
out of replica operations. Use a separate empty systemd root per hardened
instance and test the effective filesystem from inside the sandbox.
Fabric alone controls placement, fencing, draining and scaling. Docker is local
execution only. Keep signed authority, leases, audit and privileged execution
in the shared Agent subsystem. Never infer replica safety from image packaging.

Keep concrete host filesystem, process, socket, native-library, command and
virtualization implementations behind runtime/Agent bindings in
`packages/zelavis/src/adapters`. Share implementations across Node, Bun and other
runtimes only where APIs are supported, or inject explicit host operations.
`adapters/storage/local-storage.ts` uses Node filesystem APIs for local file storage.
Runtime-neutral policy and domain logic remain in isolation/core/App/Platform;
browser SDK imports must never reach host implementations.

Native Hardened Linux runs the local bundled App in a root Agent-managed
systemd sandbox. Use the Project's immutable engine, a reserved per-Project
identity, private namespaces and seccomp. The root Agent owns both Unix
sockets and keeps the lifecycle socket off the Project Gateway. Only
creation policy or an explicit migration may change a Project's isolation
mode. Keep the disk resource capability unavailable until a quota is enforced.

Firecracker microVM (`isolationMode: "microvm"`) requires a qualified Linux host.
Trusted process development works on Windows and macOS. On Linux
hosts, Zelavis detects the host prerequisites and checks the root-owned guest
profile through the dedicated host-operation Agent. The default system instance
can run its bundled Zelavis App in a guest with Jailer, a Project-private ext4
disk and private vsock transport. Exclusively on supported Ubuntu 24.04
`x86_64` KVM systems (default root system installation, non-containerized),
`zelavis install` (including `--stage-only` update preparation) automatically
assembles `/etc/zelavis/firecracker/<release>/` via the release's root-owned
`prepare.sh` under [Distribution Trust Model](distribution-trust-model.md);
non-KVM and other Linux hosts skip automatic guest preparation and use manual
administrator assembly.
Automatic policy chooses microVM first for new supported Projects, then
Hardened Linux on a qualified host, and otherwise uses standard process mode.
Existing Projects dispatch by their own locked isolation mode and an unavailable
mode refuses execution. The only supported placement for this driver is local.
The opt-in Firecracker migration job handles one compatible local bundled App at
a time. It holds the Project lifecycle permit, drains and stops the source, and
verifies a private guest from the stopped source's data. The Project record's
mode update commits the migration. Before commit, recovery must confirm the
provisional guest is gone before restoring the source. After commit, the source
is stale and may only be removed through Project deletion.
Changes to boot assets, disk placement or guest networking require Linux KVM
qualification before release. Qualify disposable Linux `x86_64` or WSL 2 KVM
hosts with `distribution/scripts/kvm-preflight.py` (optional lab probe only;
production packages gain no Python dependency) and
`distribution/scripts/qualify-kvm-guest.mjs`, keeping WSL 2 and native Linux
evidence labeled separately from each other and from HA failover results.

Recipe isolation intent (`zelavis.project.isolation`) is locked with the recipe
version. Check required controls before claiming an identifier and before
start and restart. Report advisory shortfalls without changing placement.
Reject unknown intent keys and missing assignments. Check storage before
stopping a running sandbox and never initialize a replacement for lost data.
`zelavis/isolation` must not import `node:` modules. Inject host probes.

Keep traffic balancing, placement, replication, and infrastructure
provisioning as separate capabilities. A placement is authoritative; a runtime
URL is only an Agent-reported route target. Replicas do not imply multiple
writable owners. Provider adapters supply capacity but never define Zelavis.

**Zelavis Edge** is the proxy-neutral Platform ingress control plane, not a
serverless runtime and not another scheduler. Domains, canonical HTTP/TCP/UDP
route intent, endpoint generations, certificate identity/material, rollout
state, and audit history are Platform authority persisted through the System
Store; they never belong to a Project database or to a reverse proxy's private
configuration. Traefik, Caddy, Nginx and external/cloud load balancers are
replaceable execution adapters. Their configuration is compiled output, never
the source of truth, and they must not independently reinterpret Fabric
placement.
DNS providers and registrars follow the same rule: core owns the contract,
first-party drivers (Cloudflare, Namecheap) live behind the adapter boundary in
`packages/zelavis/src/adapters` and are injected by the host adapter, and a
plugin adds another through `zelavis/edge:dns` or `zelavis/edge:registrar`.

Registrar operations are Platform-only under system-scoped `server.domains.view`
and `server.domains.purchase`, with SDK/HTTP/CLI parity. Purchase intents keep
immutable idempotency keys and a durable pre-submission state; never retry an
ambiguous external purchase. Reconcile using the original registrar connection,
keep credentials and contacts encrypted, and never persist a transfer auth code.
An outcome still unconfirmed after 24 hours remains unknown; there is no manual
resolution endpoint yet. Registrar tests use local fixtures; live qualification
uses the Namecheap sandbox only, never its production endpoint.


Switching an Edge adapter is a durable, reversible migration. Preflight every
active route against the destination's declared capabilities, refuse required
semantic loss, render and validate shadow configuration, stage certificates and
targets, health-check the candidate, shift traffic, drain the former adapter,
and retain rollback state until the cutover is committed. Apps, domains, route
identity, and certificates survive the switch. Proxy-specific extensions must
be explicitly namespaced and marked non-portable; an incompatible extension
blocks automatic migration rather than being ignored. Certificate private keys
are protected Platform secrets, never proxy-owned authority or audit/log data.
Do not describe safe Edge switching or distributed certificate automation as
operational until those reconciliation and failure-path tests pass.

First-run onboarding includes an optional **Platform hostname** step for the
dashboard/API address. Use hostname terminology: `s1.host.com`,
`panel.example.com`, and the apex `example.com` are all valid fully qualified
hostnames; “full domain” is not a separate mode. Hosting/provider automation may
preseed a per-instance hostname, while independent operators may enter either
an apex or subdomain. Never infer authority from reverse DNS. Offer
Zelavis-managed HTTPS (recommended), externally terminated TLS, or configure
later. The managed action is “Verify DNS & enable HTTPS,” not “secure the
server”: it verifies routing/reachability before ACME and secures the public
Platform ingress, not the whole host.

Hostname/TLS setup is a resumable authenticated Edge operation after the
durable first-owner claim, not extra authority hidden in `/auth/bootstrap` and
not one transaction with account creation. A DNS/ACME failure leaves the owner
claim complete and the installation reachable through its local recovery path;
the dashboard shows the incomplete production-readiness action until retry.
CLI, HTTP/SDK and dashboard onboarding use the same Edge operations, and both
wizards already offer the hostname step over them; never let a wizard hold
hostname or TLS authority of its own. Child-app domains
remain separate Edge resources, and provider fleets should prefer distinct
per-instance certificates rather than distributing one wildcard private key to
every server.

An object store that carries a lease, a fence, or an authoritative publication
must pass `probeFileStorageGuarantees` first, and every such write must be
conditional (`ifAbsent` or `ifMatch`). An "S3-compatible" label proves nothing:
some stores accept the conditional headers and ignore them. A backend that
cannot enforce a condition refuses the write; it never performs it
unconditionally.

Authoritative file-backed registry access must pass the scope-aware storage
guarantee gate. Local file replacement is process-local; a sequential probe
does not qualify it for shared-process or distributed authority. Registry
mutations carry the observed revision (including absence), re-read and reapply
intent on bounded conflicts, and never retry a stale whole snapshot. System
Store adapters must atomically enforce `expectedValue` when supplied to CAS.

Every native Zelavis Project uses the App Data Fabric topology from
creation. A single-node App still routes Tenant data through a versioned
partition map containing many virtual shard ranges and several physical SQLite
shards; the placements merely happen to share one Node. `zelavis/db` may
support a one-shard topology as an embeddable low-level instance, but the
official App recipe must not bypass the topology router or expose a physical
driver as its application API. Scaling out changes shard placement, replicas,
or range grouping rather than introducing sharding for the first time.

The App Data Fabric owns Tenant partitioning and logical data semantics inside
the Project envelope. The root Platform Fabric remains the only physical Node
and placement authority. Ordinary Tenant operations are shard-local and may be
atomic there; cross-shard operations require an explicit distributed workflow,
projection, scatter/gather contract, or compensation. Event cursors and
projection checkpoints must be shard-aware and must not treat one physical
SQLite autoincrement sequence as a logical global order. Only the current
writer generation may accept a write, including when stale and current
placements are colocated on one Node.

Remote App shard placement is implemented and proven on one machine (a real Platform, a real remote Agent behind a
cuttable TCP proxy and a real native Zelavis Project: `test/app-shard-remote.test.mjs`); the contract is in
`docs/references/two-fabrics-placement-contract.md`. A shard's bytes never move between Nodes in place: the Agent
hosts a granted shard as a SQLite key-value engine, the Project's writer process runs the unchanged store over a remote
`KvEngine`, and Tenants move into the new shard with `db.movement`. The Platform's ledger (reserved, preparing,
committed, releasing, released; epochs only rise) and an operator allocation decide where a shard may go; the Agent
fences by epoch and the store by writer generation. `client.shards`, `zelavis shards`, `client.shardPlacement` and
`zelavis shard-placement` carry it, and the Project's Database → Shards page is a client of the same routes. A remote
shard whose Agent is not answering at open does not stop the Project (its Tenants are refused, whole-database questions
refuse, a background loop reopens it). `pnpm release:qualify:shards` runs the Agent in a separate container on the same host; with
`ZELAVIS_QUALIFY_SHARDS_AGENT_SSH` the Agent runs on another machine (passed once, 2026-11-09; not a release gate). Limits:
eligible Tenant reads in `src/db/tenant-reads.ts` run on the shard's Node, each under a work budget (stored bytes, entries
and posting identifiers, checked before data is copied) whose exhaustion refuses the whole read as `ReadBudgetExceeded`
(HTTP 422 `read-budget-exceeded`), never a partial answer and never a retry on the writer; similarity/hybrid queries, writes,
KV and time series stay in the writer. A shard may have one replica, a durability copy on another Node kept level
from the writer's log (`src/db/shard-replicas.ts`). Tenant operations use the primary. A replica cannot be promoted or
used for recovery, and primary writes do not wait for it. The Shards page and shard list report its status and lag.
Lease-guarded Projects refuse remote primaries and replicas. The Platform stays the single point of failure for
shard grants (a remote shard refuses I/O once its 120-second access token expires).

Project runtime placement is a Platform System Store `{owner, epoch}` CAS
record with a local Agent lease supervisor. The Project manager requires a
committed placement for start, and the Gateway reads its epoch and active state.
Remote Project start is implemented end to end: the Platform signs
destination-bound, single-use authority and a short-lived placement grant; a
pinned-CA HTTPS worker Agent (`src/adapters/agent/_project-dispatch-https.ts`,
`_remote-project-agent.ts`) verifies them against its own durable placement
high-water and replay store, fences a previous owner before accepting a newer
one, and installs the frozen recipe and descriptor from a digest-verified,
install-once snapshot before starting the Project. A test runs a real locked
App Project through it. Not yet proven: multi-host network-partition drills and
Bun as the Agent runtime. This is Project placement, not a remote App shard
grant; remote shard placement is the separate capability above.
A lease-guarded Project (`ZELAVIS_PROJECT_LEASES_*`) also runs a placement-free standby process on its standby node
(`<id>#standby` on the Agent) and fails over to it: the Platform learns of a promotion from the writer lease, moves the
placement `{owner, epoch}` to that node and starts the Project there under it. The promoted standby process keeps the
lease as it is replaced (`releaseOnClose: false`): the node's Project takes it at the next epoch, and a release in
between would let the standby it named (the node the writer left, started again) promote first. When `ZELAVIS_PROJECT_LEASES_NODE`
and `ZELAVIS_PROJECT_LEASES_STANDBY` name two remote Agents distinct from `remoteDispatch.localNodeId`, the Platform host
runs in `["gateway", "control"]` roles (not `"worker"`) and placement reconciliation honors the live writer lease owner
within `{node, standby}` across Platform restarts once the prior placement lease expires. A writer this Platform
process started that dies is recovered by its standby: reconciliation does not restart it in place while its lease is live
and a standby stands by (`standbyRecovers`), only once the lease lapses without a promotion; a writer an earlier process
started, and an explicit Start, restart in place at once. Never let the reconciliation timer decide between the two. Proven with a real Platform and real
remote Agents on one machine (both local+remote and remote-to-remote with an independent Platform host), through two failovers; the Platform's Gateway reaches a remotely placed Project through its
Agent (a Platform-signed route request, fenced by the committed placement). Optional Linux Platform HA templates
(`distribution/ha/platform/`) and public HTTPS ingress templates (`distribution/ha/ingress/`) plus shared-contract
qualification runners (`distribution/scripts/failover/lab.mjs`, `qualify-platform-ha.mjs`, `qualify-writer-hosts.mjs`,
`qualify-public-ingress.mjs`) are verified offline; live multi-host hardware partition, power-loss STONITH, and external
public HTTPS sustained-load drills remain blocked until run against an authorized disposable multi-host lab (`ZELAVIS_LAB_FILE`).

Releases up to `2.0.0-alpha.47` stored a native Project with a lock on the recipe `@zelavis/app`. Three places
handle that published format.

- `packages/zelavis/src/adapters/runtime/_project-state-upgrade.ts` converts the System Store's Project records when the
  Platform opens it, and returns them when it hands over to such a release. Until the host commits the release the old
  shape stays on disk, because the host may go back to the old engine at any moment. All records are planned first; one
  that cannot be placed refuses the whole update.
- `packages/zelavis/src/adapters/project-engine/v1/` owns the published descriptor, exact engine lock and retained
  copy for rollback. The Project driver and persistent host call the version-independent functions in
  `project-engine/`. Only the descriptor checks load in the host. A pinned Project keeps its engine and frozen
  recipe until its explicit upgrade. New selections and remote placement require the direct native role.
  `project-engine/handover.ts` checks the target before shutdown and calls the return programs after the owner closes.
- `zelavis-services/hosting/src/state-upgrade.ts` converts Hosting's plans and provisions.

`zelavis migrate-source` rewrites client code. `zelavis/app` remains only the public subpath of the built-in App stack.

The public logical database boundary is `db.forTenant(tenantId)`. Documents,
events, and time-series reads live on that Tenant handle; schema, projection,
and time-series definitions remain logical database concerns. Do not restore
implicit Tenant fields, `DatabaseApi.driver`, or logical `db.sql` aliases.
Event continuation uses opaque `DatabaseEvent.cursor` values and
`events.read({ after })`; physical positions stay inside drivers and topology
routing.

Fabric replica policy must remain topology-independent. Plan the same Project
replicas whether one or many worker Nodes are available: colocate eligible
replicas on one Node when necessary and spread them when capacity appears,
without switching runtime-driver modes. Spare Node capacity does not create
demand by itself. Scale only from explicit fixed intent or Project-level load,
within declared capability and resource limits. Projects whose runtime driver
does not advertise stateless runtime replicas remain single-replica.

There is exactly one Zelavis dashboard application: `@zelavis/ui`, mounted by
the Platform OS. Isolated Zelavis App project runtimes must not mount or serve
another dashboard bundle. They expose capabilities, runtime metadata, and service menus
through `zelavis/core`; the Platform dashboard proxies those endpoints and
renders the selected project's navigation under `/zelavis/projects/:projectId`.
