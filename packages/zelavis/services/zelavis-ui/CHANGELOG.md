# @zelavis/ui

## 2.0.0-alpha.48

### Major Changes

- b08b786: Remove the bundled `@zelavis/app` Project recipe package and run native Zelavis Projects directly in the Project role with one exact `engineVersion` pin and no `recipe`, `recipeStatus`, `recipeHistory`, or `recipeUpdateMode` fields.
  
  Breaking change, with automatic upgrades from every release up to `2.0.0-alpha.47`:
  - **Update now** converts stored Projects, and each stays on its engine until you upgrade it. Projects made by releases up to `alpha.15`, which recorded no engine, start again after `zelavis projects upgrade <id>`. An interrupted or failed update returns to the previous release with its own records.
  - The Platform can go back to `alpha.26` or later while no Project was created on, upgraded to or isolated by the new release. A downgrade without `--live` is refused.
  - A copy from npm or a source checkout whose Projects hold data older than `alpha.45` wrote is refused with nothing changed. Move its data to a server installation to bring it forward.
  - An installation over a release that kept its master secret in the System Store keeps that secret.
  - A Project upgrade that stops before its earlier data was moved no longer leaves the Project unable to start.
  - `ZelavisProjectCreateInput`, `POST /runtime/projects`, `POST /runtime/projects/:id/upgrade`, and `zelavis projects create|upgrade` enforce exclusive native (`engineVersion`) vs recipe (`recipeName`, `method`, `softwareVersion`, `installHostPackages`, `dataLayoutOnly`) options. `zelavis migrate-source <directory>` rewrites code that named `@zelavis/app`.
  - `@zelavis/hosting` plan limits require explicit `zelavis: boolean` alongside optional `recipes?: string[]`, and provisions persist `kind: "zelavis" | "recipe"`. Existing plans and provisions are converted when the service starts. A plan that named no recipes now sells native Projects only. Update the service right after the Platform.
  - Native Firecracker guest profiles remove `APP_VERSION` from `SHA256SUMS`.
  - Third-party recipes (such as WordPress) retain their recipe locks, acquisition, managed integration, and upgrade lifecycle unchanged.
- ae17509: Remove the LMDB engine and limit persistent database engines and image destinations to SQLite and RocksDB. SQLite remains the default. Unsupported engine names fail explicitly. Databases, images and backups written with LMDB cannot be opened in this release, and no migration tool is provided. If you chose LMDB, stay on your current release or export the data there first. Databases on SQLite, the default, are not affected.
- 1d58147: Replace deployment backends with Zelavis Isolation. Use Server → Isolation, `client.isolation` or `zelavis isolation` to inspect automatic selection, require a minimum or enable Docker for pinned HTTP images. Images use private networking by default. Choose a single writer with local snapshots or an explicitly stateless pool. Scale Hardened Linux HTTP modules and Docker images across approved workers using fixed counts or measured connection and request load. Replace the four-slot ceiling with budget admission and support automatic HTTPS coordinator failover for embedded stateless pools through a SQLite witness or three redundant ingresses with a dedicated etcd quorum. Pin peer identities using mutual TLS. Roll pinned image updates one healthy slot at a time and export encrypted stopped-writer snapshots manually or on an opt-in SFTP timer. The old routes, SDK, CLI, permissions and package subpath are removed. **Update now** renames `server.backends.view` and `server.backends.manage` to `server.isolation.view` and `server.isolation.manage` in stored API keys, accounts, roles and pending invitations, and going back to an earlier release restores them. `zelavis migrate-source <directory>` rewrites your own code and lists what it cannot. Fabric retains placement authority. Guard sandbox storage, restart, cloning, release changes and migration policy revisions.

### Minor Changes

- 662e7c3: Describe and call an App through more interfaces. An App derives its operations from its collections and workloads and serves them as OpenAPI, TypeScript types, GraphQL, SOAP, JSON-RPC, OData and Connect, and as MCP tools limited to what the caller may do. Use `zelavis app`, `zelavis types`, `zelavis mcp`, the SDK or the new API Explorer in the dashboard.
- 662e7c3: Give the Platform and every App the same dashboard. Each runtime describes its own menu at `GET /runtime/menu`, so an App shows the pages its version has. Auth, Server, Extensions and Settings look and work the same in both. The Database page adds saved views, pinned columns and a preview of what a schema change does to existing data. The sidebar keeps its place while the page refreshes in the background.
- 662e7c3: Look after Projects with less work:
  
  - Clone a Project for testing, with chosen fields masked, secrets and sessions left out, workloads paused and an optional expiry date.
  - Let a Project install recipe updates by itself. This is off until you turn it on for that Project.
  - Restore a managed app from a backup in one step.
  - Upgrading a managed app Project also brings its private Zelavis data to the current layout.
- 662e7c3: See and control more of the servers. `zelavis metrics` and the Resources page show live use of the host and each Project, with alerts and export to Prometheus or OpenTelemetry. A failed switch to HTTPS can be rolled back or tried again, and certificate requests respect the waiting time the authority asks for. Set when workers may update. Cloud servers that were emptied are removed automatically.

### Patch Changes

- 7ddf7cb: Keep dashboard work going when the short-lived access token expires. File uploads, Assistant messages, service pages and API Explorer calls now renew the session and send the request again, and the Database page no longer asks a signed-in person to sign in.
- 2ff5c52: Answer requests with very long runs of `/` or `.` in the path or Host header at once. Trimming them took quadratic time, so a single 15 KB request, sent without signing in, held the whole process for a third of a second.
- ed75d3e: New bundled Zelavis Apps now prefer Firecracker on a qualified host, then Hardened Linux, then standard process execution. Existing Projects keep their stored isolation mode through a Platform update. Compatible process-mode Apps can opt into a scheduled Firecracker migration with verification before cutover.
- Updated dependencies [7a1199f]
- Updated dependencies [662e7c3]
- Updated dependencies [662e7c3]
- Updated dependencies [7ddf7cb]
- Updated dependencies [662e7c3]
- Updated dependencies [983d3af]
- Updated dependencies [3c89164]
- Updated dependencies [d08dd04]
- Updated dependencies [662e7c3]
- Updated dependencies [2ff5c52]
- Updated dependencies [662e7c3]
- Updated dependencies [b08b786]
- Updated dependencies [ed75d3e]
- Updated dependencies [662e7c3]
- Updated dependencies [662e7c3]
- Updated dependencies [ae17509]
- Updated dependencies [ae17509]
- Updated dependencies [662e7c3]
- Updated dependencies [eda2cfa]
- Updated dependencies [1d58147]
- Updated dependencies [ae17509]
- Updated dependencies [1d58147]
  - zelavis@2.0.0-alpha.48

## 1.1.0-alpha.47

### Patch Changes

- b460688: Run Project engine and recipe upgrades asynchronously with live progress tracking (`POST /zelavis/api/v1/runtime/projects/:id/upgrade` with `async: true` returning `202 Accepted`, SDK `async` option, CLI `zelavis projects upgrade --async`, and dashboard polling), avoiding 30-second request timeouts on slow upgrades.
  
  Automatically remove empty pre-upgrade backups after a committed data-layout migration, keep non-empty backups safely retained, and move pre-upgrade backup management from the Projects overview cards into **Project → Settings**.
- b460688: Build the Zelavis dashboard with Fuzor 0.7.0 (`<script type="text/typescript">` HTML component scripts) and typecheck HTML component scripts with `fuzor-tsc`.
- Updated dependencies [b460688]
  - zelavis@2.0.0-alpha.47

## 1.1.0-alpha.46

### Minor Changes

- db75481: Add operator-approved service principals, sealed in-process Platform access, lifecycle revocation and Marketplace permission consent.

### Patch Changes

- db75481: Add Hosting Provider, an optional Platform service for selling Project plans
  through Ecommerce, enforcing quotas, and suspending Projects when payment lapses.
  
  Keep local Marketplace services scoped as extensions and let sandboxed service
  pages offer hosted links in the dashboard.
- 9f35b3f: Rename the exported `ZelavisStorageCoreServiceOptions` type to `ZelavisStorageSubsystemOptions`, and call the Platform's auth, database, storage, Fabric and workloads "subsystems" throughout messages and docs.
- Updated dependencies [ecf2021]
- Updated dependencies [db75481]
- Updated dependencies [baf5c69]
- Updated dependencies [19b519a]
- Updated dependencies [db75481]
- Updated dependencies [baf5c69]
- Updated dependencies [9f35b3f]
- Updated dependencies [db75481]
  - zelavis@2.0.0-alpha.46

## 1.1.0-alpha.45

### Minor Changes

- 7fe8fb5: Add live Platform and Project registration controls, public Platform signup, and conditional human account access drawers. Render customer Projects, menus and actions from authenticated scoped grants, with default-closed signup and session invalidation after access changes.
- 7fe8fb5: Add password login and owner-enabled signup on native App site origins and Edge previews. Scope browser cookies and bearer routing to each Project and expose only the public Auth pages and self-session operations at site ingress.
- 7fe8fb5: Connect exact Project hostnames using DNS TXT proof. Platform owners can grant customers Project-scoped domain access. The dashboard, SDK and CLI share the same verification, activation and withdrawal operations.

### Patch Changes

- 7987555: A data-layout migration now replays document puts and deletions for live collections with uncompacted logs. It keeps their order, revisions, and times so time series can rebuild the same points. A compacted partition carries its final document state. The export is checked against the earlier engine's own reads, so a shard whose log reached that engine's export limit is refused instead of migrated with missing writes. A change-feed cursor issued before the migration is still refused; its consumer reads the feed from the start. Activating a schema now writes a collection's documents back only when the schema changes what they index, so an activation that changes no lens adds no change events.
- 5744998: A data-layout migration now keeps each document's version, creation and update times and expiry. Before, versions restarted at one, so a client holding a version read before the migration could later have a stale `expectedVersion` write accepted, once the document had been written that many times again, and overwrite newer data. Only the change history still restarts: a change-feed cursor issued before the migration is refused, and its consumer reads the feed again.
- Updated dependencies [7fe8fb5]
- Updated dependencies [7fe8fb5]
- Updated dependencies [9a5b41e]
- Updated dependencies [d4ff459]
- Updated dependencies [7987555]
- Updated dependencies [5744998]
- Updated dependencies [7fe8fb5]
- Updated dependencies [7fe8fb5]
- Updated dependencies [7fe8fb5]
- Updated dependencies [9a5b41e]
- Updated dependencies [7fe8fb5]
  - zelavis@2.0.0-alpha.45

## 1.1.0-alpha.44

### Patch Changes

- Updated dependencies [8a1210d]
  - zelavis@2.0.0-alpha.44

## 1.1.0-alpha.43

### Minor Changes

- 0f0457f: Persist cross-Tenant index refresh timestamps and failures across restarts. Add a native dashboard page for defining, listing, refreshing, querying, paging and dropping indexes through the shared Project API.
- 0f0457f: Activating a schema version now declares what it implies, safely: prose fields become searchable, numeric fields measures, a single reference an edge, and the new `GeometryField` (`coordinates: "wgs84"`, `resolution`) and `VectorField` (`model`, `modelVersion`, `dimension`, `metric`) the spatial index and the embedding. Nothing is inferred from a field that does not state it, hand-made declarations are kept, and the next activation replaces only what the previous one derived. Activation is a durable workflow: intent, apply and re-derive postings, publish in one transaction; one whose declarations stored documents break is refused (`SchemaActivationRefused`, 400) and leaves the collection as it was, and one cut off by a crash finishes when the database opens. The answer carries `activation: { applied, skipped, documents }`. Pending activations are listed and resumed through `tenant.schemas.pendingActivations`/`resumeActivations`, `GET|POST data/schemas/collections/activations[/resume]`, `client.data(p).schemas.activations()`/`resumeActivations()` and `zelavis data schema-activations`/`resume-schema-activations`. The dashboard's content-type builder and schema editor offer Geometry and Vector fields and report what an activation declared.

### Patch Changes

- 0f0457f: Spread cross-Tenant indexes across bounded immutable shard placements, with
  ordered page merging and query-bound continuations. Add geometry, vectors and
  non-unique composite declarations through HTTP, SDK, CLI and dashboard forms.
  Persist re-derivation markers and refuse queries after an interrupted rebuild
  until refresh completes, instead of returning stale or incomplete entries.
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [4f6719c]
- Updated dependencies [0f0457f]
- Updated dependencies [d57e446]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [4f99eca]
- Updated dependencies [0f0457f]
- Updated dependencies [4f6719c]
- Updated dependencies [0f0457f]
- Updated dependencies [4326e6b]
- Updated dependencies [f88cb26]
- Updated dependencies [bf41f4b]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [ac78c91]
- Updated dependencies [b2e08f1]
- Updated dependencies [0f0457f]
- Updated dependencies [4f6719c]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [ec60fac]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [b7e5333]
- Updated dependencies [362ae43]
- Updated dependencies [0f0457f]
- Updated dependencies [0f0457f]
- Updated dependencies [4f6719c]
  - zelavis@2.0.0-alpha.43

## 1.1.0-alpha.42

### Patch Changes

- Updated dependencies [65e65af]
  - zelavis@2.0.0-alpha.42

## 1.1.0-alpha.41

### Patch Changes

- Updated dependencies [e3cd867]
  - zelavis@2.0.0-alpha.41

## 1.1.0-alpha.40

### Patch Changes

- Updated dependencies [d07cc80]
  - zelavis@2.0.0-alpha.40

## 1.1.0-alpha.39

### Patch Changes

- c038a76: The terminal fills its window: it was fitted to nine columns because the island holding it was an inline element, which also made typed text hard to follow. API keys are now a section of Server → Access with presets (Debug read-only, Operator, Project client), one-time display, rotation and revocation. A new read-only diagnostic, `zelavis debug processes` (`client.debug.processes`, `GET /runtime/debug/processes`, permission `server.debug.read`), lists the Platform account's Zelavis processes with secrets removed and flags a command running more than once side by side.
- Updated dependencies [c038a76]
- Updated dependencies [84b8e68]
- Updated dependencies [5745c67]
  - zelavis@2.0.0-alpha.39

## 1.1.0-alpha.38

### Patch Changes

- Updated dependencies [acf44d8]
- Updated dependencies [c8c7ff0]
  - zelavis@2.0.0-alpha.38

## 1.1.0-alpha.37

### Minor Changes

- 659cb13: The dashboard is now built with Fuzor. It is the same dashboard to use: every page is there and every page is now native: the Database workspace uses three grid libraries with draft recovery, Content Studio, Workloads, Storage and Media, the Marketplaces, Server and Fabric, the Assistant, Settings and the first-run setup were rebuilt, and **Update now** is in the shell on every page. Uploads from the dashboard keep their label, alt text and purpose (the Gateway removed them before). One build now mounts at any root path (`/zelavis`, `/admin`, `/`), the dashboard calls the Platform it runs in directly rather than over a guessed address, and the package ships only built output that needs nothing installed beside it. The previous React dashboard stays in the repository as `@zelavis/ui-legacy`, private and no longer shipped. Development uses the Fuzor checkout next to the repository when there is one, and the pinned npm release otherwise.

### Patch Changes

- Updated dependencies [3548515]
- Updated dependencies [659cb13]
- Updated dependencies [16739cd]
  - zelavis@2.0.0-alpha.37
