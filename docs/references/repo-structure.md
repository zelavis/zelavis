# Repo Structure

- `packages/*` contains core platform workspace packages.
- `zelavis-services/*` is a pnpm workspace of the officially maintained services
  (apps, plugins, frontends) that are published separately and are not shipped
  with the Platform.
- `packages/zelavis` is the unified framework and Platform OS package. Do not
  recreate the retired pre-consolidation server, App, core-service, or
  Marketplace package boundaries.
- `packages/zelavis/src/core` owns reusable service and endpoint contracts, Web
  routing, access enforcement, runtime lifecycle, and generic
  Fabric/workload/Agent/runtime-driver machinery. It is exported through
  focused `zelavis/*` subpaths and does not own product menus or root authority.
- Open work lives in `docs/plans/` (written with the `zelavis-plan` skill); a
  leftover from a change becomes an added item in its plan's `## Progress`, or a new
  plan. Never mark an exported contract as operational behavior before its
  implementation exists. Completed behavior belongs in tests, maintained documentation
  and Git history.
- `packages/zelavis/src/app` owns the built-in App stack exported as `zelavis/app`
  (Project-scoped workloads and email; authentication is `zelavis/auth` in
  `packages/zelavis/src/auth`, and the document-first database is `zelavis/db`). Native Zelavis Projects run the same `zelavis` engine directly in the Project role (`kind: "zelavis"`, exact `engineVersion`, no bundled recipe package). The stack consumes the same core implementation and must never grow private server
  contracts or a private dispatcher.
- `packages/zelavis/src/platform` owns trusted product-specific control-plane
  and Marketplace services.
- `packages/zelavis/services/zelavis-ui` is the Fuzor dashboard (`@zelavis/ui`) the runtime package ships.
- `packages/zelavis/src/adapters` holds the host, runtime and storage adapters
  (Node, Bun, Agent, Project runtimes), exported through `zelavis/adapters/*`
  subpaths. Group private bindings by responsibility, such as `agent/`,
  `runtime/`, `network/`, and `services/`. The Node HTTP transport lives
  under `adapters/network/`. Keep the installed engine, runner, selector,
  protocol, and updater paths at the adapter root for release handover and
  qualification across releases.
- `zelavis-services/*` contains the officially maintained optional services:
  capability and provider plugins (including Auth methods), and Project recipes
  such as WordPress. They are published to npm on their own release cycle and are
  not bundled with the Platform. They reach an installation through the
  marketplace allow-list (see "Marketplace Allow-List"); in a repository checkout
  `pnpm dev` offers them from this folder instead of npm. Do not place installable service packages inside
  `packages/zelavis`; the unified package exports contracts and the built-in App
  services, not installable package source.
- `apps/*` contains official Zelavis client apps built with Fuzor for web,
  desktop, iOS, and Android (`apps/zelavis` is `@zelavis/client`). This
  repository folder is distinct from the Platform's `/apps/<name>` URL prefix
  for extension and folder frontends.
- `examples/*` contains runnable example workspace packages.
- `website/` contains the public documentation site (`website/pages/`).
- `distribution/` owns the bootstrap installer, release staging for the deferred
  Debian package, runtime pins, host operation sources and operating-system service
  files.

All delivery formats must be assembled from the published `zelavis` package and
one common release tree. OS packages may bundle a pinned,
private Node runtime, but must not introduce a second Platform implementation or
install over the host's global Node runtime. Keep generated release trees,
download caches, and artifacts out of Git.

Native release installation is host-local too: the shell installer and create
bootstrap call `zelavis install --from-npm`, and a Debian `postinst` calls
`zelavis install --from-release`, using the release's private Node. Keep the ordered plan in core runtime and concrete host operations in
adapters; unit/configuration templates come from the release tree, and runtime
pins/checksums remain in distribution staging. Native Platform management listeners bind to `127.0.0.1` by default; `--public` explicitly exposes that listener. A default system installation enables Traefik on ports 80 and 443, publishes a canonical HTTP fallback to the persistent management listener, and prints `http://<server-ip>/zelavis/`. A hostname is optional for HTTP; HTTPS requires hostname/certificate configuration. Refuse foreign owners of public ports. Live updates honor persisted listener configuration and retain the host/proxy processes. Do not add compatibility aliases or version branches.
npm/pnpm/Bun create use the same bootstrap and plan. Create takes no folder
argument. Its sudo bootstrap fetches its own Node and package into a private
root-owned temporary directory; never execute a file from a user package cache as
root. User mode keeps data/config/releases under
`~/.local/share/zelavis` and owns only that prefix and its command link. Runtime
pins/checksum helpers have one source in distribution; package assets are generated
at build time. Install/removal take an exclusive prefix lock and share the Node/Bun Platform
data ownership guard; `--force` cannot bypass live data or port conflicts. Current
receipts carry source, entry, version, mode, selected instance, port and Edge ownership. Doctor is
read-only and host-local. Named Linux/systemd instances share immutable releases
but own separate current links, receipts, runtime descriptors, data/config, accounts,
ports and units. Only default owns host Edge, with a persistent record and kernel
reservation; secondary instances must run with Edge off. Instance removal retains
shared releases/commands/templates/package state while other receipts remain.
Debian packages own only the incoming `/opt/zelavis/package` payload; persistent
release trees and current links belong to the installer, so a package manager cannot
remove an older release selected by another instance.
Never add an installation or removal HTTP/dashboard route. Updating is the one narrow
exception, and it is a request, not an installer: `GET|POST /runtime/updates*`
(`system.updates.view|manage`, SDK `client.updates`, CLI `zelavis update`) lets the
unprivileged Platform check npm and drop `<data>/update/request.json`, and a root-owned
`zelavis-update.path`/`.service` pair runs `zelavis update --run` (host-local, root only).
The updater never trusts the request's contents: it resolves the newest version on the
running version's channel from npm itself, refuses anything not newer, runs the installer
embedded in the installed release, health-checks the new release and rolls back to the
previous one on failure. Keep it that way: no version, path or command may come from the
request file, and anything the updater owns must be in the uninstall inventory.
An update has two phases: prepare (`install.sh --stage-only` acquires an immutable
engine beside the running one) and handover (the new release's installer with
`--live` invokes the persistent host and acknowledges root-owned inventory).
Admission drains accepted requests before exclusive store ownership moves, and
queued requests resume only after readiness, Project adoption and inventory commit.
The Platform host, separately supervised Project Agent and preview listeners stay
running. systemd also holds the dashboard socket across host crashes. Named
instances own their update units, runtime hosts, custody and inventory. User-mode
installs run the same updater as the same user and use the same handover.
A full installer run is maintenance and may restart the Platform. An installation
without the handover protocol requires that one-time conversion; live updates
refuse unsupported protocols instead of retaining a compatibility execution path.
Product requirement: every future release, including major runtime, protocol or
installation-layout changes, must be installable through the dashboard's
**Update now** action. Requiring terminal commands or an installer rerun for a
normal update is an update UX defect, not an acceptable release procedure. Plan
the installed updater's evolution before shipping architectural changes, perform
required host changes through its existing trusted authority, and qualify the
complete update from the previously installed release through the ordinary
update action. Preserve data, Project locks, access URLs and rollback guarantees.
The current pre-handover manual conversion is a known gap to eliminate; do not
use it as precedent for future releases or add permanent legacy runtime paths.
`distribution/scripts/qualify-apps.sh [app ...]` installs the packed candidate and runs each app's own check
(`zelavis-services/<app>/scripts`). What the apps share (installing, claiming, the disposable server, the Platform
handover) lives in `distribution/scripts`; an app's folder holds only what is about that app.
The release gate `pnpm release:qualify:update` starts from the actual previous npm
release in disposable Linux/systemd and qualifies the packed candidate with
continuous dashboard/App/WordPress traffic. `pnpm release:qualify:conversion` also
starts directly from alpha.39, the last pre-survival Agent, until that conversion
is retired. Both run with 2 CPUs and 4 GiB rather than the Mac's full resources.
`pnpm release:qualify:history` qualifies a
server with a history: apps made by old releases (`distribution/history.json`: a
hand-written WordPress from alpha.25, a contract-1 DokuWiki from alpha.29, a native App from alpha.42,
the last release writing data layout 2), opened so
their integration hosts start, carried by live updates (never the installer) through the
previous release onto the candidate, a recipe left only listed, then every recipe
upgrade under traffic with zero failed requests, and exactly one of each process after a
Platform restart. Each release keeps the allow-list it shipped with there. When a release
changes host, runtime or recipe-layout behaviour, add it to `via`. Before publication only acquisition
is substituted; after publication qualify the ordinary authenticated update API
with real npm acquisition. Candidate Node pins are read from JSON before its code
runs. Live root commit refreshes the selected release's authored unit templates
and daemon-reloads without restarting the host or Project Agent; rollback
restores the previous templates.
`pnpm release:qualify:backups` makes a WordPress Project on the packed candidate with
this checkout's recipes, backs it up through its own schedule while it serves (zero
failed requests), drills and restores it, then drills the same run on a second, fresh
disposable machine from the shared target and the recovery key alone.
`pnpm release:qualify:failover` runs follower failover in separate Docker containers on private
networks: a lease authority (the Platform's writer-lease routes), a writer and a follower, each with
its own database. It `SIGKILL`s the writer, partitions it from the network while it keeps running,
and cuts the follower off from a writer holding unacknowledged writes; each time the follower must
be promoted only after the lease lapses, the old writer must be refused before that, every
acknowledged write must survive, and the returned writer must converge on the new one.

New system installations always enable their separate Project Agent. No optional
Agent flag remains. Never prune qualified engines needed for Project selection,
Agent execution or another instance.

Complete native installation removal is a host-local lifecycle capability, not
a Platform HTTP/dashboard operation. Its runtime-neutral contract belongs in
core runtime, concrete filesystem/process/package behavior belongs in the host
adapter and distribution, and the packaged CLI is the operator surface. Require
an inspectable dry run plus the exact destructive acknowledgement before
removing anything. Remove only state whose installer ownership can be proved:
Platform/Agent units, package records, command links, release trees, Zelavis
data/config/trust, repository configuration, and a safely identified dedicated
account. Retain shared host packages, journal history, external archives and
backups, and operator-managed proxy/firewall/DNS/TLS state. Never add a remote
complete-wipe route: the operation destroys the authority and server that would
authorize it. Plain npm/source copies without a current installer receipt use their originating
lifecycle. Receipted package/create installs use the shared removal inventory,
including prefix `.install.lock`, public runtime descriptors, named instance
directories/templates, incoming Debian payload, host `edge-owner.json`/`.edge-owner.lock`, and data
`.platform.lock`/`.platform-owner.json`, `runtime-control.sock`, `runtime-custody.json`,
`runtime-handover.json` and its kernel guard, `.runtime-owner.sqlite`, runtime engine
and development Agent state, and Linux Project `runtime-sockets`. Whenever
an installer starts owning another resource, update the complete-uninstall
inventory, staged program, isolated destructive-path tests, and public docs in
the same change.

The worker role (`zelavis install --role worker`, Linux/systemd/root only) is a
second, deliberately smaller installation role: the release tree, a dedicated
`zelavis-worker` account, `zelavis-worker.service` and `zelavis-worker.path`, and data
in `<data>-worker`. It shares the installation receipt (`<prefix>/installation.json`,
`schemaVersion: 3`) with the Platform role, told apart by `role`: a machine is a
Platform or a worker by construction, every reader chooses by role first
(`readInstallationRoleProgram`), and each role's reader refuses the other's receipt. One
role-aware uninstaller (`adapters/installation/_node-installation-uninstaller.ts`) plans each role's
own inventory. The worker plan carries no enrollment credential; `zelavis worker join`
runs as the worker account. Its inventory is in
`core/runtime/worker-installation-plan.ts` and is qualified by
`distribution/scripts/qualify-worker.sh` (Docker, Debian/systemd); update that inventory,
the staged release assets and the docs together whenever the worker installer owns
another resource.

Each package should remain independently useful and focused.
