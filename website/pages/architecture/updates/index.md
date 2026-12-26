---
layout: docs
title: "Updating Without Downtime"
description: "One persistent runtime host and engine handover for the Zelavis Platform and its Apps."
---

# Updating Without Downtime

The Platform and Zelavis Apps use the same Zelavis engine and the same Effect v4
handover. A persistent host owns their HTTP listener while replaceable engine
processes own their stores. The Platform retains Fabric and server authority;
an App receives only its Project authority.

## Updating the Platform

Installer-managed installations check npm for newer versions on their channel:
`alpha` for an alpha release, `latest` for a stable release. Checks happen on
startup and every six hours. Use **Update now** in the dashboard, or the matching
operations:

- CLI: `zelavis update status|check|apply [--wait]`.
- SDK: `client.updates.status()`, `.check()` and `.apply()`.
- HTTP: `GET /runtime/updates`, `POST /runtime/updates/check` and
  `POST /runtime/updates/apply`.

Viewing requires `system.updates.view`; checking and applying require
`system.updates.manage`.

The unprivileged Platform writes an update request. On system installations,
the root-owned `zelavis-update.path` and `.service` consume it. User installations
start the same updater as the installation's user. The updater ignores request
contents, resolves the newest channel version itself, and uses the same npm and
nodejs.org HTTPS sources as the installer (plus, exclusively on supported Ubuntu
24.04 `x86_64` KVM system installations during `--stage-only`, SHA-256-pinned
Firecracker/kernel assets and signed Ubuntu packages to prepare the matching
guest profile before handover).

An update prepares the immutable release and its private Node while the old
engine serves. The host then pauses new admission, drains accepted requests,
qualifies running Project custody, and releases the old engine's writable state.
Only after that release may the candidate open the System Store. Its readiness
probe must also prove that running Projects were adopted at their existing
addresses. The root installer acknowledges the `current` link, private receipt
and public version descriptor before traffic resumes. System installations also
refresh the selected release's authored systemd templates and reload the unit
catalogue at that acknowledgement; they do not restart the host or Project Agent.
Rollback restores the previous release's templates. The host and its public
listeners keep running throughout. The root operation Agent also restarts after
selection: it reads its operation manifests when it starts,
so a release's new or changed host operations exist only for an Agent started after the
selection, and it holds no Project and no traffic.

When a runtime adopts OS custody for an existing master key, it keeps the
original System Store record while an installed release still needs that record
for rollback. Once those older releases are gone, startup removes the record.
Fresh installations write their key directly to OS custody.
When an older persistent Host hands over without a configuration directory, the
engine can use the service account's OS custody. On restart the installed Host
can find that key by matching it to the System Store fingerprint.

A failed preparation or drain leaves the previous engine serving. A failed
activation or inventory commit fences the candidate before restoring the old
engine at a fresh generation. A rollback which cannot prove exclusive ownership
keeps admission paused and reports that recovery is required. A stream or
WebSocket that cannot drain within the deadline aborts the update and stays
connected to the previous engine. Admission has a bounded queue; overload is
reported rather than retained indefinitely.

Progress lives in `<data>/update/status.json`. The dashboard follows it and
reloads once the new version is active. The updater retains qualified engine
releases and versions selected by other installation instances. Root updates do
not rewrite Project engine or recipe locks.

### Converting an installation without the persistent host

An installation that predates this handover protocol needs one full local
installer run. That conversion restarts its old process: an already running
older process cannot retroactively preserve accepted connections. The live
installer refuses unsupported protocols and inconsistent inventory. It does
not retain an older execution path or silently fall back to a restart.

After conversion, ordinary dashboard updates use the persistent host. A full
installer rerun remains a maintenance/repair operation and may stop the
Platform. Plain npm/source copies report that updates are manual.

### Updating from a release up to 2.0.0-alpha.47

Up to `2.0.0-alpha.47` a native Zelavis App was stored as the recipe `@zelavis/app`. Every later release
stores it as an engine version and nothing else. The Platform converts these records itself. You do not
recreate Projects, and you do not edit files.

| Installed release | How to update | What native Projects do |
| --- | --- | --- |
| `alpha.16` to `alpha.47` | **Update now**, or `zelavis update apply` | They stay on the engine they had, keep running and keep their address. |
| up to `alpha.15` | Run the installer once (see above). The Platform restarts. | They wait, stopped, until you upgrade each one. |
| npm or source copy, data from `alpha.45` on | As before, with the package manager | They run on the Platform's own engine, as before. |
| npm or source copy, older data | Move it to a server installation (below) | They wait, stopped, until you upgrade each one there. |

A Project keeps its old engine until you upgrade it with **Manage version** or
`zelavis projects upgrade <id>`. That upgrade also brings its data to the current layout and keeps the
earlier data beside it. Releases up to `alpha.15` stored no engine a Project could stay on, so its first
start on a newer Platform asks for that upgrade. Do it before the next Platform update, which removes the
old release that reads the data. If that release is gone, stage one that reads the same data and retry:

```bash
sudo sh /opt/zelavis/current/platform/dist/installation-assets/install.sh --version 2.0.0-alpha.42 --stage-only
```

A copy from npm, or a source checkout, has only its own engine, so nothing there can read data in an older
layout. It stops at startup, names the Projects, and changes nothing: the release that ran the copy starts
again. To bring such data forward, stop the copy and give its data directory to a server that never ran a
Platform:

```bash
sudo cp -R <data directory>/. /var/lib/zelavis/
```

Then [install Zelavis](/getting-started/installation/) there, stage the release the copy ran with the command
above, and upgrade each Project.

The conversion runs while no older engine has the System Store open:

- Until the new release has started and the update is committed, the records on disk keep the form the old
  release reads. An update that fails, or a server that loses power, returns to the old release with its
  own records.
- Right before the records are converted, the whole store is copied to
  `<data>/system/zelavis.sqlite.before-project-upgrade`.
- A record the new release cannot place is never guessed. The update stops, names every Project it is
  about, and the old release keeps serving. This happens for an unfinished engine update, for a Project
  whose record and files name different engines, and for a native Project placed on another server.
- A Platform backup made by one of these releases is converted by the first start after
  `zelavis system-store import`.
- API keys, accounts, roles and pending invitations that hold `server.backends.view` or
  `server.backends.manage` get the current names, `server.isolation.view` and `server.isolation.manage`,
  once the update is committed. Going back restores the old names.

#### Going back

The Platform can return to `alpha.26` or later. It writes the Projects back in the form that release
stores, with everything that changed in the meantime:

```bash
sudo /opt/zelavis/current/runtime/node/bin/node /opt/zelavis/current/platform/dist/cli.js install --from-release /opt/zelavis/releases/<version> --allow-downgrade --live
```

It refuses, changes nothing and keeps serving in these cases:

- A native Project was created on, or upgraded to, an engine the old release cannot run. Remove that
  Project, or stay on the new release.
- A Project was given an isolation mode other than a plain process.
- The old release is `alpha.16` to `alpha.25`. Their own installer cannot read the installation receipt
  that every release since `alpha.26` writes.
- The command lacks `--live`. The old release would then start on records it cannot read.

Never run an old release's own installer over a newer Platform. It knows nothing of these checks. If it
happened, install the newer release again.

#### Your own code

Client code no longer names a recipe for a native Project. The CLI rewrites your source tree:

```bash
zelavis migrate-source ./my-app
```

It lists what it would change; `--write` applies it. It rewrites literal uses of `@zelavis/app` in
`recipeName`, `--recipe`, `recipe.name` comparisons and Hosting plan limits. It also renames the
`server.backends.*` permissions, `deploymentBackends.enable("docker")` and `disable("docker")`, and the
`zelavis backends` commands to their [isolation](/architecture/isolation/) form. Anything computed, and any use
whose answer now has another shape, is listed with its line, and the command then exits with status 1.

#### Hosting Provider

`@zelavis/hosting` `1.0.0-alpha.1` creates and lists native Projects through the old contract, so update
it in the Marketplace right after the Platform. Until then customers cannot create or list Projects;
existing Projects keep running. Its next start converts the stored plans and the record of each Project
customers created. A plan that named no recipes now sells native Projects only, as its customers' page already
showed. Add any recipes it should also allow. Zelavis logs the names of such plans.

## Updating a Zelavis App

**Manage version** updates a running native App when its reported
`zeroDowntimeUpdates` capability is true. The same operation is
`client.projects.upgrade(id, { engineVersion?, restart? })`,
`POST /runtime/projects/:id/upgrade`, or
`zelavis projects upgrade <id> [--engine-version EXACT]`.

Installed native Apps pin one exact Zelavis engine artifact (including its
private Node) with no recipe lock. An explicit upgrade selects the latest
qualified installed engine (or the exact requested version). New Apps use that
same engine default, even if their parent runs an older version. Parent updates
and rollbacks preserve existing App engine pins.

The create form offers **Zelavis version**, defaulting to the latest available
engine. An existing native App offers **Manage version** on its Project card.
These controls select exact, already installed and qualified engine versions
carrying the Project-role capability; they do not download arbitrary npm
versions. Opt-in automatic engine updates select the greatest eligible stable
version within the configured channel and UTC window. Source installations and
unsupported drivers explain why independent version selection is unavailable.

The same controls are available through:

- SDK: `client.projects.versions(id?)`, `.switchVersion(id, version)` and
  `.create({ name, engineVersion })`.
- HTTP: `GET /runtime/project-versions`,
  `GET /runtime/projects/:id/versions`, and
  `POST /runtime/projects/:id/version` with `{ "version": "2.0.0-alpha.17" }`.
- CLI: `zelavis projects versions [id]`,
  `zelavis projects switch-version <id> --engine-version <exact-version>`, and
  `zelavis projects create <name> --engine-version <exact-version>`.

Reading Project choices requires `project.view`; switching requires
`project.runtime.manage` for that Project. Listing choices for creation requires
`projects.list`. Engine selection remains an explicit lifecycle operation:
parent updates do not change it, deletion blocks it, and interrupted switches
retain their durable recovery state. Qualification of an engine artifact proves
its integrity and protocol. It does not promise that arbitrarily old software
can read data written by every future release; incompatible data formats must
be refused before writable ownership is granted.

The candidate is frozen separately while the previous engine serves. The host
journal and the Platform's durable Project update must agree before queued
requests resume. Reconciliation settles interrupted updates from proved host
selection. A deletion tombstone takes precedence; an explicit stop can fence a
failed update but cannot erase its intent without ownership proof.

The App host keeps Gateway replay history across engine replacement. It accepts
parent authority before queuing and creates fresh private worker authority after
admission. Re-keying a surviving App host uses the authenticated private Agent-to-host control
channel, not a public control endpoint.

## Updating a managed app recipe

WordPress and future managed apps such as Drupal, Shopware, PrestaShop, TYPO3
and Joomla own their software updates. Updating their **Project recipe** refreshes
the Zelavis integration, including its locked metadata and dashboard entry. It
never provisions the app again, downloads replacement application software,
rewrites its runtime configuration, or stops/restarts its service.

Managed app cards offer **Update recipe** through the same
`client.projects.upgrade`, HTTP upgrade endpoint and CLI command. The local
managed-runtime adapter stages and verifies a new immutable recipe, persists the
update intent, and replaces a Project-scoped Zelavis integration worker through
the same persistent host and Effect handover as native Apps. Recipe SDK menus,
REST endpoints, setup-mounted endpoint groups, operation discovery and disk-backed
page assets become active immediately through the existing Project Gateway.
The dashboard reloads Project configuration and versions its page URLs so changed
assets are displayed. WordPress visitors still reach the original web server;
Gateway authority is sent only to the Project integration runtime.

The Gateway and Project dashboard use the exact verified frozen recipe's managed
app definition. npm catalogue summaries advertise installation and cannot change
that running definition. Opening the overview does not probe unused native APIs,
change the selected recipe version, or restart the app.

The app supervisor and its processes keep serving throughout. Integration
workers share the Project's Agent/Fabric placement, have no parent Fabric authority,
and keep their private Zelavis state below `.zelavis/integration`. A rejected
activation restores the previous integration before admission resumes. Recovery
of an interrupted commit follows the host's proved immutable selection, including
repair of interrupted canonical file swaps. Stopped managed apps can refresh
their recipe without starting or provisioning the app; their integration runtime
opens when the running Project is accessed.

The bound runtime is an ordinary private Zelavis App with Auth, Database, Storage
and Workloads available by default. It belongs to the same managed Project and
has no separate Project card or public app address. Services use the normal
Project APIs or setup `core` APIs; no feature enable flags are required. Successful
native API requests and service API calls record usage in this private runtime.
The existing native dashboard sections appear only for APIs that have been used,
and that usage survives updates and restarts. Internal identity database access
and opening the dashboard do not activate unused sections. The app's own database
and files remain separate from the bound Zelavis data.

An adopted bound App follows the current qualified Platform engine through the
same handover, without changing its recipe lock or restarting the third-party
app. Visible native Apps keep their explicitly selected engine versions. Native
workload definitions and run logs use the runtime's private durable store so an
integration handover does not discard them.

An integration update must preserve the app identity and deployment contract:
runtime entry, host package set and isolation intent. A changed deployment
contract is refused while the existing app remains available. Changing an app's
software/deployment is a separate app-owned or explicit hosting operation.
This implemented path covers the native managed-runtime contract used by
WordPress; the other named apps are future recipes, not shipped recipes.

Native Zelavis Apps update the complete engine through the same handover used
by the Platform. Their shared composition has scoped Project authority; the
outer Platform's Fabric remains the privileged hosting control plane.

## Upgrading from Identity to Zelavis Auth

Releases up to `2.0.0-alpha.45` kept accounts in Identity, the earlier account engine.
When a release switches from Identity to [Zelavis Auth](/architecture/auth/), the Platform imports its accounts
during **Update now**. Each existing App imports its own accounts when you explicitly
upgrade it to that engine. The importer preserves account IDs, passwords, roles, scoped
grants, registration settings, usable service account tokens, and OAuth links whose
provider identity can be verified from the stored record. It seals imported OAuth client
secrets in the new Auth store.

People sign in again after the upgrade. Previous human sessions and outstanding sign-in,
verification, and recovery links expire. An unverified email used as a password login
continues to work for sign-in. Sign in and verify that address before using it for recovery.

An OpenID Connect connection name may have served more than one issuer. A link carries
forward only for the issuer recorded when it was established. The import records an account
security event for each user who needs to link their provider again. Users with another
sign-in method can use it to sign in and reconnect their provider. If an OAuth-only account has
no usable sign-in path, resolve that account's access in Identity before upgrading.

The importer checkpoints each batch and leaves Identity's records intact. An interrupted
candidate can resume against the same source data. Account or credential changes made
in the new engine are written to its Auth store. Selecting an earlier engine
restores access using the credentials and grants held by the earlier engine,
including passwords or grants changed after the cutover. Treat a rollback as
an account-data recovery operation. Keep the candidate Auth backup if it accepted
changes. If the prior engine writes to Identity, the next cutover rebuilds Auth
from that source and replaces changes from the previous activation. The new
engine records the rebuild in its security events.

The Platform supplies the same Project-specific Auth sealing key to the writer
and standby of a lease-guarded App. The Project host receives this key at
launch. A guarded Project host that was launched before the cutover needs to
restart before it can select the Auth engine.

## Data layout changes

An engine opens exactly the data layout it writes and refuses any other. Each engine release declares its layout in its
runtime artifact (`metadata.dataFormat`; a release that declares none wrote layout 2, as every release up to alpha.42 did).
A Platform update therefore never moves a Project across a layout change: native Apps keep their locked engine, and a
managed app's bound App stays on the engine that wrote its data, at a live restart and at a cold start alike. The
managed Project then reports `dataLayout: { "state": "upgradeRequired", "from": 2, "to": 5 }` and its card offers the upgrade even when its
recipe is current.

The upgrade (`client.projects.upgrade(id, { restart: true })`, `POST /runtime/projects/:id/upgrade`,
`zelavis projects upgrade <id>`, the card's **Update recipe**) is the migration. It is never a live handover:

1. The Project (a managed app's bound App) is stopped. A managed app's own processes keep serving.
2. The engine that wrote the data exports the Tenant and App-wide partitions under its own Node. Layout 4 supplies each
   partition's full log when available and the definitions of its cross-Tenant indexes.
3. The current engine recreates collections, then replays each Tenant's document history in order through the documents
   API (every put and deletion at its original time, with the document's version and times), checks the final state
   against the collections' constraints, and checks that the counts and every document match. Schemas are recreated last.
   Nothing is written to the original data.
4. The new database is swapped in. The original is kept beside it as `data.format-<n>-<time>` until you remove it, and a
   journal lets a crash be settled from the files alone.
5. The Project starts on the new engine. If it cannot start, or the upgrade cannot be recorded, the original data and its engine
   return and the migrated data is set aside as `data.discarded-<time>`.

The response carries a `dataMigration` report: the layouts, how many Tenants, collections and documents were recreated,
`eventsCarried` (document events of the earlier history recreated in order, each at its original time),
`tenantsWithoutHistory` (Tenants whose earlier log had been compacted, so only their final documents were recreated),
`documentsWithHistoryDropped` (documents of those Tenants past their first version), and the directory that keeps the
original.

The migration keeps collection definitions, including declared columns. Documents keep their IDs, data, versions,
creation and update times, and expiry. A stale `expectedVersion` stays stale. For a collection that still exists, the
migration replays document puts and deletions from an uncompacted log in their original order, with the original times,
revisions, and data. A time series registered again from that history can rebuild the same points.

The replay applies changes the earlier engine already accepted. A cascade or cleared reference is replayed as the
document events that the earlier engine recorded. The current engine checks the final document state against the
collection constraints and verifies its contents. Saved schema versions and the active version are recreated.

For layout 4, the migration also carries pending outbox messages, durable entity messages and state for jobs, schedules
and webhooks, workflow executions and their recorded steps, idempotency receipts, and any saved schema activation
intents. It keeps aggregate definitions and their last published results and refresh times. A later refresh produces a
checkpoint in the new log. App-wide collections keep their placement declarations. Cross-Tenant index definitions are
recreated and their entries rebuilt from the migrated Tenants before the database is swapped in.

The following state starts fresh or is omitted:

- A layout-2 or layout-4 event cursor is refused as `ForeignCursor` by layout 5. A layout-5 cursor from another Tenant
  life is refused as `CursorFromAnotherLife` (HTTP 409). Read from the beginning of the new log. Log positions, event
  IDs, and the recorded writer of a replayed event belong to the new database.
- Collections are created once in their final definition. Earlier collection-definition events and document events
  from dropped or earlier incarnations of collections are omitted. Schema history is also omitted. Activating a
  saved schema that adds a lens can rewrite the collection's documents and add events at migration time.
- A compacted partition is restored from its final state. The earlier events and the time-series points that depend
  on them cannot be recreated. Projection checkpoints, materialized time-series state, aggregate checkpoint cursors,
  and cross-Tenant index entries and cursors are omitted. The app registers time-series definitions again at runtime.
  Final-state imports preserve document references and graph links regardless of where their targets appear in the export.
- Layout-2 idempotency receipts are omitted. Layout-4 receipts keep durable retries from applying a write again.

The migration reads layouts 2 (up to alpha.42) and 4 (alpha.43 and alpha.44). Alpha.45 writes layout 5, which binds
event cursors to the Tenant life that issued them. Apps on either source layout cross it through an explicit Project
upgrade. See [Events and cursors](/api/database/#events-and-cursors).

The upgrade is refused if the source has divided Tenants, shards or replicas on other Nodes, or layout-4 Tenant
branches or unfinished copies. Recreating a branch without its lineage would prevent it from merging back into its
source. Unsupported layouts, unknown live record kinds, or index placements unavailable in the migrated database also
cause a refusal. The Project keeps its old engine and data if any check fails.

The earlier engine's export is checked before recreation. Releases up to alpha.42 stop after reading 1,000,000 log
entries per shard for a backup export. The migration refuses an export at that limit or one that differs from the
engine's own document reads. Compacting on the earlier engine allows a final-state migration when the compacted
export fits. The migration also requires free space of about 3.5 times the size of the source.

Non-empty pre-upgrade backups are never removed automatically (an empty migrated database cleans up its empty backup
once the swap commits). List retained backups with `client.projects.retainedData(id)`,
`GET /runtime/projects/:id/retained-data` or `zelavis projects retained-data <id>`, and remove one directory by its exact name with
`client.projects.removeRetainedData(id, name)`, `DELETE /runtime/projects/:id/retained-data/:name` or
`zelavis projects remove-retained-data <id> <name> --confirm <name>`. Listing needs `project.view`, removal needs
`project.runtime.manage`. Removal cannot be undone. It is refused while a migration is unsettled or the Project has an unfinished update,
and never touches the live data. In the dashboard, non-empty backups appear under **Project → Settings → Pre-upgrade backups** where you can delete them after verifying your app works normally.

### Checklist for moving Projects to layout 5

Zelavis 2.0.0-alpha.45 writes layout 5. Projects on layout 2 or 4 can migrate directly to layout 5.

1. Verify a backup for each Project you plan to migrate. Check that the free space beside its data is at least
   3.5 times the source size and review the source-layout restrictions above.
2. Update the Platform through **Update now** or `zelavis update apply --wait`. Native Apps keep their selected
   engines. A managed app's private Zelavis runtime stays on the engine that can read its current layout.
3. To migrate a native App, open **Manage version**, select 2.0.0-alpha.45, and choose **Stop, migrate and switch**.
   The App is unavailable during migration. The same operation is
   `client.projects.upgrade(id, { engineVersion: "2.0.0-alpha.45", restart: true })` or
   `zelavis projects upgrade <id> --engine-version 2.0.0-alpha.45 --restart`.
4. For a managed app, use **Update recipe** on its card or `client.projects.upgrade(id, { restart: true })`.
   The private Zelavis runtime migrates while the managed site's own software and database keep serving.
5. Check the `dataMigration` report and verify the Project's data and workloads. Restart change-feed consumers
   from the beginning of the new feed and rebuild derived state as described above. Keep the retained
   `data.format-2-*` or `data.format-4-*` directory until you have verified the migration and its backup.

A Debian ARM server whose earlier package set lacks `mariadb-dump` needs `apt-get install mariadb-client` before the
update: converting an earlier Agent restarts the WordPress processes, and the alpha.43 recipe will not start them without
it. Recipes on x86_64 bring their own MariaDB.

## Project and visitor continuity

System installations run the Project Agent in its own systemd unit. A Platform
engine transfers its Agent handles without stopping supervised Projects or
releasing their placement custody. Local development keeps equivalent custody
in the persistent host. Running native Apps and the qualified WordPress recipe
can be adopted; a driver that cannot prove continuity refuses the handover
before releasing the old engine.

Linux system installations also replace the separately supervised Project Agent
when Update now selects a new Platform release. The process-only Agent unit uses
`KillMode=process`; privileged host operations remain in their separate root
Agent and retain their cgroup controllers. The Project unit omits `PrivateTmp`
so temporary storage is independent of the Agent's mount namespace.
Project children use private append
logs and flushed records containing UUIDs, kernel start ticks and boot identity.
Kernel locks exclude concurrent owners before recovery or endpoint changes.
The replacement Agent adopts live processes and rebuilds placement lease
supervision before offering handles. An expired placement fences its processes.

The Platform reconnects and rebinds existing handles without reporting a process
exit. Native App and managed integration hosts accept authenticated commands over
private Unix sockets, so losing the Agent does not close an App's control pipe.
Command IDs deduplicate retries; ambiguous starts and host-operation submissions
are never replayed. A native start whose reply was lost first looks for its
surviving exact host. Fabric custody and each App's selected worker engine remain
independent of the Agent release.

An Agent from before this protocol needs one conversion during Update now:
Project and preview admission pause, the old Agent and its children stop,
and desired-running Projects restart under the new Agent, including managed Apps'
private Zelavis runtimes. The request hold is prepared before root inventory is
acknowledged; replacement/recovery then runs outside the older host's commit
deadline. The dashboard, authentication, Project status, logs, diagnostics and
repair controls remain available. Recovered public workloads resume before
private Project runtimes finish warming. A failed or expired conversion releases
its coordination hold and reports degradation; individual Project readiness and
ownership checks still apply. Update status and history name that one restart.
Conversion completes when its public workloads recover. Private Project runtimes
that had already been used restore asynchronously, with bounded concurrency and
a separate timeout per Project. Their startup failures do not fail the Agent
update. A hosting-only
Project keeps its backend unstarted until its Project APIs need it. Private
integration startup failures appear in the Project's logs with a
`[Zelavis integration]` label and in its diagnostics.
Subsequent supported replacements preserve Project
processes. Explicit stops without a valid, generation-bound handover marker stop
workloads; uninstall also kills remaining processes in the owned unit cgroup.

Agent replacement failure does not roll back an already committed Platform
engine. Update status/history report the Agent as degraded, and doctor reports
its release and PID separately. The selected unit retries startup under systemd;
surviving processes retain their records. The client bounds recovery at 90 seconds
and then reports Agent unreachability rather than claiming a proved workload exit.
Log retention is bounded by polling (8 MiB per stream while supervised); output
can grow while the Agent is absent, and lines around truncation may be lost.
Adopted processes report unknown exit code/signal when their original parent is gone.
Interactive stdin sessions are disposable and stop during handover.
A rollback engine can adopt existing hosts through the additive Agent protocol.
A pre-protocol Platform engine cannot start a new stdin-controlled persistent host
on a survivable Agent; that launch is refused. Use the current Platform to start
Apps on their exact older worker engine instead.

Project hosts have a bounded 90-second outer startup window, allowing the
persistent host's 30-second preparation and activation stages on a cold server.
An exhausted startup still stops its acquired process and reports failure.

This path targets Node on Linux with procfs and `execve`. User-mode and local
embedded Agents receive their new code when the persistent host next starts;
first conversion there requires that host restart. Remote worker Agent replacement,
Bun Agent replacement and multi-host partition recovery are not qualified by this
system-installation path. Local tests cover real App crash/rebind and repeated
Agent handover; installed update and long-history qualification remain required
before shipping a release.

Project preview listeners belong to the persistent host and share its admission
queue. Their ports, visitor Host headers, redirects and site cookies survive
Platform handover. Linux WordPress Unix sockets live in shared installation data,
so the Platform and Agent can use them despite their separate private `/tmp`
mounts. Traefik remains independently supervised.

Default system installations serve production HTTP through Traefik at
`http://<server-ip>/zelavis/`, using a canonical hostname-independent route to the
persistent Platform listener. Fresh management listeners stay on loopback;
`--public` explicitly exposes them, and live updates retain stored listener
configuration. Update now prepares proxy directory permissions, materializes the
selected Edge publication in the watched provider format, and enables ingress
through the same root inventory transaction. Platform engine replacement keeps
Traefik running. Public-port conflicts are refused; hostname/TLS configuration
is separate from domain-free HTTP ingress.

## Integrity and recovery

An installed engine must match its exact version, complete file digest and
contained dependency-link graph. Tags, ranges, redirected release directories,
unqualified protocols and altered artifacts are refused. This is integrity
within the existing HTTPS distribution trust model, not a release signature.

What is checked, and when:

- Before an engine runs, its whole file inventory and dependency links are compared with its manifest, and each
  file's SHA-256 with the manifest's.
- A Platform process reads each file's bytes once. Afterwards it re-reads a file only when the file's status has changed
  since it was hashed: device, inode, size, modification and change times, mode, owner or link count. Any write,
  rename, `chmod` or replacement changes at least one of these, and a program cannot set the change time back. A
  restarted Platform hashes every file again. The hashing runs on a worker thread of the Platform process, which keeps
  that memory, so a busy Platform's request handling neither slows it down nor is slowed by it.
- One operation that names the same release twice (a start, or a data migration and the start after it) verifies it
  once. A data migration verifies both engines before requests are held. That result is used only by the same
  Project's next start, and only within five minutes.
- Not caught until the Platform restarts: a change below the filesystem that leaves the file's status alone, such as
  a raw write to the block device or media corruption. On system installations the releases are root-owned and the
  Platform runs unprivileged, so it cannot change them itself.

Each host holds a kernel journal lock and each writable engine holds an exclusive
kernel ownership lock. Journals and inventory writes flush files and directories.
Recovery proves previous engines are fenced before granting a new generation;
an aborted attempt never reuses its generation. An unexpected selected-engine
exit pauses admission and wakes its supervising host for restart.

`zelavis doctor` checks installation inventory, paths, processes, ports and units
without opening Project databases. Complete uninstall removes the persistent
host state along with the selected installation's Projects and data.

Multi-host availability and stronger isolation backends remain separate planned
work. Native process execution is
operational isolation for trusted code, not a hostile-code sandbox.

## Release requirement: Update now always works

Every future architectural change must remain installable through **Update now**.
A terminal command or installer rerun for a normal release is a product defect.
The bootstrap first acquires the npm package with scripts disabled, then reads
its installation assets as JSON. If the candidate changes the pinned private
Node, it fetches that pin from nodejs.org and checks its published SHA-256 before
executing candidate code. Installed unit changes use the existing root commit
authority. No new Zelavis release-delivery trust source or signing key is
introduced (see the KVM-only Firecracker guest preparation scope in
`docs/references/distribution-trust-model.md`).

`pnpm release:check` includes `release:qualify:native` (a clean candidate install with
no source package and no overrides, proving two independent native engines across a
disposable sibling release with executing-worker probes, isolation, tamper refusal,
parent rollback, and child rollback) and `release:qualify:update`: a disposable
Linux/systemd installation starts with the actual previous npm release, runs the
installed updater against the packed candidate, and classifies the installed source
from its immutable `runtime-artifact.json` inventory (`metadata.projectRole` and
`_node-project-role.js`). Two current-format releases prove continuous dashboard,
native Project and WordPress traffic, data, addresses, process custody and native
engine selection in both directions (`nativeEvidence: "current-pair"`). For a source up
to `2.0.0-alpha.47` that gate proves fresh native creation on the candidate and emits
`nativeEvidence: "separate-current-install"`; `release:qualify:native-upgrade` carries
those releases' own native Projects onto the candidate. It installs one published release
per stored shape from npm, lets it make Projects and data, kills the candidate and then
the whole Platform during an update, updates, goes back, updates again and upgrades the
Projects, checking every document after each step.
In `release:qualify:history`, a separate installation tests native layout migration
from `2.0.0-alpha.42` to `2.0.0-alpha.46`, and the managed installation with WordPress
and DokuWiki goes on to the candidate.
Before publication only candidate acquisition is substituted;
this is distinct from claiming an npm end-to-end check. After publication, run
the same qualification with `ZELAVIS_QUALIFY_UPDATE=npm` and
`ZELAVIS_PROVISIONING_FROM_NPM` set to that previous exact release. This uses the
authenticated update API and the installed systemd watcher, exactly as the
dashboard does. Fresh-install and synthetic-version tests alone are insufficient.
