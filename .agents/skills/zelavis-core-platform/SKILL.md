---
name: zelavis-core-platform
description: Use when changing the unified Zelavis package, its core runtime/Fabric, built-in App stack, database, Auth, adapters, or trusted product services, especially for authority boundaries, public API shape, and runtime-neutral architecture decisions.
---

# Zelavis Core Platform

Use this skill for changes in:

- `packages/zelavis/src/core`, `src/app`, `src/db`, `src/auth`, `src/platform`,
  `src/isolation`, `src/adapters` and `src/sdk`
- `packages/zelavis/services/*` (the first-party product services)
- `zelavis-services/*` when an officially maintained optional service consumes the
  unified package's public contracts

`AGENTS.md` indexes the binding rules in [shared references](../../../docs/references/); this skill does not repeat it. It tells
you which sections to read for the area you touch, the lessons that are not written
there, and how to check the work. Where the two seem to differ, `AGENTS.md` wins and
this skill is the one to fix.

## Read first, by area

For any API or format change, apply the [upgrade policy](../../../AGENTS.md#upgrade-policy).
Keep the runtime current-only. Ship automatic upgrades for published breaking changes across
the current major and ten preceding published majors, plus the separate Project layout minimum.
Test the packaged upgrade against published inputs before release.

| You are changing | Read via `AGENTS.md` | And |
|---|---|---|
| Any Platform code | TigerStyle Adaptation; Effect Version & Local Reference Source; Executing Changes; Verification | [TigerStyle](../../../docs/references/tigerstyle-typescript.md), [Effect v4 guidance](../../../docs/references/effect-v4-guidance.md), `repos/effect/LLMS.md` (`pnpm refs:sync`) |
| A public capability, route, SDK method or CLI command | Endpoint-Backed Capability Rule (JS, HTTP, and CLI parity); Core Access-Control Rule | `test/capability-parity.test.mjs` |
| Service loading, manifests, plugins, frontends, recipes | Service Loading Rules; Platform And App Service Boundary; Package Design Guidance; Marketplace Allow-List | `website/pages/guides/plugin-api/index.md` |
| Projects, lifecycle, deletion, recipe upgrades, the app folder | Platform And App Service Boundary | |
| Engine updates, handover, persistent hosts, Agents | Platform And App Service Boundary (handover paragraphs); Repo Structure (installer and updater) | `website/pages/architecture/updates/index.md` |
| Fabric, placement, remote shards, failover | Platform And App Service Boundary (Fabric, placement and shard paragraphs) | [two-fabrics placement contract](../../../docs/references/two-fabrics-placement-contract.md), [node enrollment design](../../../docs/references/node-enrollment-design.md) |
| `zelavis/db` | Database Architecture Rules, in full | [storage engine policy](../../../docs/references/storage-engine-policy.md), [Effect Cluster decision](../../../docs/references/effect-cluster-decision.md), [offline replication decision](../../../docs/references/offline-replication-decision.md), `website/pages/api/database/index.md` |
| `zelavis/auth` | Zelavis Auth; Core Access-Control Rule | `src/auth/README.md`, `src/auth/upstream.json` |
| Edge, domains, registrars, previews, TLS | Platform And App Service Boundary (Edge paragraphs); Runtime Independence Rule (previews) | |
| Cloud capacity, providers | Cloud Capacity And Alchemy | [Alchemy architecture brief](../../../docs/references/alchemy-architecture-brief.md) |
| Installer, uninstall, worker role, distribution | Distribution Trust Model; Repo Structure | `distribution/README.md` |
| The Assistant | Endpoint-Backed Capability Rule (Assistant rules) | `src/assistant*.ts` |
| Host and runtime bindings | Runtime Independence Rule; Platform And App Service Boundary (adapters and isolation) | |

## Where a change belongs

1. **Core** (`src/core`): product-neutral, runtime-neutral contracts and machinery, exported
   through `zelavis/core`, `zelavis/runtime`, `zelavis/fabric`, `zelavis/workload`,
   `zelavis/artifact` and `zelavis/provider`. No product menus, no root Platform policy.
2. **Platform** (`src/platform`): trusted control-plane and product behavior.
3. **App stack** (`src/app`, `src/db`, `src/auth`): reuses the core implementation; never an
   App-private dispatcher or server contract.
4. **Zelavis Isolation** (`src/isolation`) owns admission and locked mode dispatch.
   Prefer qualified Firecracker, then Hardened Linux, then trusted process. Enforce
   the server minimum and required recipe controls. Docker images are opt-in
   through the signed local Agent operation. Keep outbound access opt-in and
   snapshots limited to stopped single writers. Explicitly interchangeable
   HTTP modules and OCI replicas share one Fabric plan and a budget divided by the
   maximum count. Reserve slot zero on the coordinator, authorize workers by locked
   digest, sign every command and stream, and retire expired worker grants. Use Project
   connection pressure and optional request rates within the Fabric count bound
   and operator budget. Coordinator takeover needs a shared authority and confirmed
   fencing. Use one SQLite witness or three pinned ingresses sharing a
   three-voter etcd cluster. Persist epochs independently of the short
   replicated HTTP lease (3 seconds by default). Compare the deployment and live marker together.
   Require a majority before forwarding and again before returning the buffered
   response. Keep private readiness probes (`204`/`503`) separate from public
   listeners and never set load-balancer retries on non-idempotent traffic.
   Qualify loss of a voter, ingress and coordinator on the three
   disposable guests, and qualify external public HTTPS routing, Platform HA
   storage/STONITH, and multi-host writer failover via the shared-contract
   runners under `distribution/scripts/qualify-*.mjs`. This route fence never
   authorizes writer promotion. Keep all data writers single.
   Check the effective empty systemd root and run the Linux qualification harness
   after changing hardened operations. Fabric alone owns scheduling.
   Keep isolation free of `node:` imports. **Adapters** (`src/adapters`): every host filesystem, process, socket, native,
   command and virtualization effect. Group private bindings by responsibility. The
   Node HTTP transport belongs in `adapters/network/`. Preserve public entry points
   and root adapter paths used across installed releases.
5. **First-party product services** (`packages/zelavis/services/*`): a face, never an
   authority. Removing `@zelavis/auth` costs the settings page, not the ability to sign in.
6. **Optional services** (`zelavis-services/*`): provider and domain capabilities, published
   on their own cycle.

## Lessons not written elsewhere

Each of these cost a real bug or a long detour.

- **The loader must carry everything a plugin declares.** It once built its service object
  field by field and dropped `setup`, so a plugin registering its API there installed with a
  menu and no endpoints, while the same object composed in code worked. The supported path
  was the broken one. Test the installed path, not only the composed one.
- **A first-party service gets no private path.** It is built like a third-party one (a
  `package.json` manifest and the official SDK) and loaded through `loadPluginPackage`. If it
  needs a private way in, the extension point is incomplete: extend the public contract.
- **Core names no capability owned by a product it does not ship.** Core once listed
  `@zelavis/ecommerce:payments` among its capability hints and imported the plugin in its own
  tests, so the Platform could not test itself without a shopping cart. Test core against a
  fixture.
- **A capability owner is recognised by containing a `/`.** `zelavis/auth:oauth` and
  `@acme/shop:payments` name an owner; a bare word stays a Platform domain namespace. Naming an
  owner asks to be considered and grants nothing: discovery stays a flat scan and the owner
  validates.
- **Do not switch features off in code.** There is no `frontend: false`: an installation with
  no frontend has none installed, and the root path says so. A flag that says what a runtime
  *is* is named for that (`role: "platform" | "project"`).
- **Do not add a service kind nothing branches on.** The kind union once drifted to five dead
  kinds while missing `frontend`. Trust is `scope`, never the kind.
- **Prefer narrow exports** over broad `export *` surfaces.
- **Project status refreshes persist under the Project lifecycle permit**, and Fabric fleet
  views stay read-only, so scheduling never re-enters its own Project permit.
- **Remote dispatch reads a request body only after its authority verifies**, and never
  snapshots a Project that already has local runtime data.
- **Root artifacts stay root-owned**: archive extraction must not keep the archive's UIDs.
- **ID-only backend lifecycle dispatch refuses a missing or malformed stored assignment**; only
  the Project manager's explicit stored-record repair may fill one in.
- **An isolation default is creation policy.** Existing Projects dispatch by the persisted mode.
  The local Firecracker driver uses a root-owned guest profile, Agent custody and private vsock;
  qualify changes to the host and guest boundary with Linux KVM before release using
  `distribution/scripts/kvm-preflight.py` (optional lab probe only, never a runtime dependency)
  and `distribution/scripts/qualify-kvm-guest.mjs`, recording WSL 2 and native Linux evidence
  under distinct labels separate from HA results.
- **Hardened Linux runs under the root host-operation Agent.** Keep the engine
  immutable, the systemd management socket private, and the Project's data
  separate from other Projects. Qualify namespace, seccomp and cgroup settings
  on a real Linux systemd host.
- **Firecracker migration commits in the Project record.** The opt-in job holds the
  lifecycle permit through source drain, guest verification, and the mode write.
  Recovery proves the provisional guest is gone before restoring the source.
  A committed guest carries the live data, and the cold source stays until deletion.
- **The services database refuses startup after an interrupted restore** until the operator
  finishes it with `zelavis services-database restore`.
- **Logical schema transfer** (`schemas.export|import|types`) uses bounded v1 bundles,
  preflights immutable version conflicts, dry-runs by default, and activates only through the
  durable activation workflow.

## Boundary tests that enforce the rules

Keep these green, and read them before changing what they guard:

- `test/capability-parity.test.mjs`: every route has an SDK method and a CLI command.
- `test/isolation-host-boundary.test.mjs`: `zelavis/isolation` imports no `node:` module (host
  probes come from `src/adapters/runtime/_node-isolation-host.ts`).
- `test/provider-adapter-boundary.test.mjs`: Alchemy is imported only from the capacity adapter.
- `test/project-host-footprint.test.mjs`: a persistent Project host loads only supervision and
  handover.
- `pnpm check:effect-usage`, `pnpm check:tigerstyle`, `pnpm test:repo-rules`: all in `pnpm verify`.

## Admin Agent (Assistant)

Code lives in `src/assistant*.ts`. Read it before adding a tool. Every tool needs an `access`
requirement, an operator `describe` label and a test, and a tool that changes anything declares
`mutation` so a model's call becomes an approval request instead of an action.

## Design checklist

1. Start from the public API and the authority boundary.
2. Decide where it belongs (above).
3. Define the domain operation and its schemas before any transport or dashboard surface; then
   adapt it to JS, HTTP and CLI together.
4. Keep defaults ergonomic and authority explicit.
5. Register a cleanup participant for any new Project-keyed Platform resource.
6. Update the nearest README and `website/pages/` when public behavior changes. Open
   follow-ups go into a plan under `docs/plans/`.
7. Add focused tests in `packages/zelavis/test`, including failure, interruption and recovery
   paths for anything stateful.

## Validation

Run the focused check first, then the gate that counts, from the repository root:

```bash
pnpm --filter zelavis test          # or node --test on the touched test files
pnpm run verify                     # builds, typechecks and tests the whole workspace
pnpm run ci:ui                      # when the dashboard or anything it calls changed
pnpm run docs:check                 # when docs changed
```

Host-operation tests need a real `TMPDIR` on macOS (for example `TMPDIR=/private/tmp/...`),
because the sandbox's `/tmp` symlink fails their path checks.
