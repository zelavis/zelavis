# Cloud Capacity And Alchemy

Decision (2026-10-06, revised 2026-11-13). The provisioning code, fenced state store and `CapacityProvider` implementations live in `packages/zelavis/src/adapters/capacity` and are built into one bundle inside the `zelavis` package (`dist/adapters/capacity/bundle.js`) that the Platform imports by path only when a provider is first used; a Platform composes cloud capacity whenever it serves an enrollment endpoint, and the operator sets the machine policy through `/runtime/cloud/policy`. They pass against a fake Hetzner API; real-cloud behavior is not yet proven. Full reasoning,
measurements and open tests are in `docs/references/alchemy-architecture-brief.md`.

- Cloud capacity is a core capability. The capacity controller, provider
  connections, enrollment and the dashboard flow live in the Platform over the
  existing `CapacityProvider` contract (`core/provider`). Fabric alone decides
  allocation, placement, draining and fencing; a provisioning engine only
  supplies machines and external resources and never becomes a second authority.
- Alchemy (pinned to an exact version) is the default engine for provisioning
  external resources, shipped inside the `zelavis` package as a capacity adapter, never imported by core, Fabric,
  isolation, Edge, Platform or SDK modules (`test/provider-adapter-boundary.test.mjs`), and never
  something a self-hoster installs. Do not write a
  general infrastructure-as-code engine in-house. If its behavioral tests fail,
  fall back to a narrow adapter on the `@distilled.cloud/*` clients, not a rebuilt
  engine.
- It is bundled, not installed: engine plus the needed provider code, with
  `effect` host-provided. Measured at 824 KB (against 1.3 GB unbundled), no native
  binding and no other clouds' code. The bundle needs one build patch (stubbing
  module-scope `import.meta.resolve`); the repo owns that patch and re-verifies
  it on every Alchemy bump. The "no native dependency" rule is unchanged.
- Existing servers are the primary path. Server creation is optional everywhere:
  `install.sh` on the user's own machine, or enrolling an Agent with a one-time
  token, needs no cloud and no provider. Connecting a provider only adds adopt
  conveniences (firewall, DNS) and automatic scale-out. Zelavis deletes only
  machines it labeled itself, never adopted or user-enrolled ones.
- Operators whose datacenter has no API connect the `webhook` provider: Zelavis sends
  signed, versioned requests to their HTTPS endpoint and releases only machines it asked for.
- A provisioned machine is not a Node until enrollment verifies identity, version,
  isolation capabilities and health. Release only after Fabric reports the Node drained and
  fenced. Provider calls check the current epoch, and a promotion rotates the
  provider token.
- The Alchemy state store is provisioning state only, written conditionally and
  backed by Zelavis storage with its own epoch checks (Alchemy's interface has no
  lock). It never holds Project, placement or data authority.
- Alchemy telemetry is on by default: its own entrypoints export traces, metrics
  and logs to a vendor collector (`otel.alchemy.run`) with a persistent user id,
  git root-commit and hashed origin/branch, and host details, and write that id
  under the user's home directory. Never compose its telemetry layer or its
  `Test/Core` helper in shipped code or tests. Run it only through
  `makeAlchemyRunner`, which composes none of that, keeps Alchemy's files under a
  directory we choose (`ALCHEMY_HOME`), passes credentials as in-memory
  configuration instead of `process.env`, and sets the vendor's opt-out. The
  network guard test (every request goes to the cloud API host, with a
  negative control proving the observer sees stray requests) must stay green on
  every Alchemy bump.
- Provisioned machine names are deterministic from the capacity request id.
  Alchemy's default names carry a random suffix held only in its state, so
  lost state would orphan a machine nobody deletes.
- Provider tokens are stored encrypted, never returned or logged, and every use is
  audited. The wizard states plainly what a token can do and recommends a
  dedicated cloud project. Scale-out consent is separate from the firewall and DNS
  conveniences.
- Alchemy also powers a local deploy tool (`npx`) that creates a server from a
  token for users who want that. It runs on the user's machine and ships nothing
  in the Platform.
- Not in scope: Alchemy as a runtime for Projects, a replacement for Fabric
  reconciliation, or part of local native App creation. A recipe may later declare
  bounded external resources, provisioned through the same service, with a
  checkpointed deletion participant; arbitrary stack files from a recipe are
  never executed.
- DigitalOcean, Vultr and Linode have no Alchemy provider; adding one is a custom
  provider.
