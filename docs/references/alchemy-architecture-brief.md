# Cloud capacity and Alchemy: architecture and qualification

Owner decision: 2026-10-06, revised 2026-11-13. Status audited against `dev` on 2026-12-09:
**provider, fenced state, headless bundle, Platform controller, first-boot
composition, dashboard controls, compiler-free Linux execution, and live
Hetzner Cloud create/adopt/gate/fence/release qualification are all verified**.
This reference retains the architectural decisions and measured findings from
the spike, replacing its completed build checklist. `AGENTS.md` is canonical.

## Ownership and product direction

- Cloud capacity is a Platform capability over the existing `CapacityProvider`
  contract (`packages/zelavis/src/core/provider/index.ts`). Fabric owns allocation,
  placement, draining and fencing. Alchemy supplies external machines/resources;
  its provisioning state is not Project, placement or data authority.
- Alchemy is the default engine inside the lazily loaded capacity adapter in `zelavis`,
  not a dependency installed on a self-hoster's machine. Pin it exactly and own
  its bundle patch. If its behavioral tests fail, use a narrow adapter on the
  distilled clients rather than rebuilding a general infrastructure engine.
- Existing servers are the primary path. `install.sh` on the user's machine,
  or enrolling a worker with a one-time token, needs no provider. Provider
  adoption/firewall/DNS conveniences and automatic scale-out are additive.
  Never delete adopted or user-enrolled machines.
- An operator-side deploy tool using Alchemy through `npx` remains planned.
  Recipe-declared bounded external resources are also future work, with an
  explicit deletion participant; arbitrary recipe stack files are not executed.
  Neither belongs in local native App creation or Fabric reconciliation.

## Implemented components

Paths are relative to the repository root.

| Area | Implementation |
|---|---|
| Contract and machine ownership | `packages/zelavis/src/core/provider/index.ts`; `packages/zelavis/src/adapters/capacity/capacity-provider.ts`, `capacity-naming.ts` |
| Cloud operations | Capacity adapter `src/adapters/capacity/cloud-port.ts`, `hetzner-cloud.ts`, `hetzner-capacity.ts`: Alchemy create/delete, direct API observation and orphan cleanup |
| Conditional provisioning state | Capacity adapter `src/adapters/capacity/provisioning-state.ts`: one System Store document per stack/stage, compare-and-set, owner epochs, required AES-GCM secret codec |
| Headless execution and bundle | Capacity adapter `src/adapters/capacity/alchemy-runner.ts`, `scripts/bundle-capacity.mjs`; only host-provided modules/built-ins are external |
| Platform connection, policy, authority and scaling | `packages/zelavis/src/platform/cloud-capacity.ts`, `cloud-engine.ts`, `cloud-routes.ts`; SDK `client.cloud`, CLI `zelavis cloud` |
| Enrollment and first boot | `packages/zelavis/src/platform/node-enrollment.ts`; `src/core/provider/worker-first-boot.ts`; `cloud-engine.ts` mints a token and supplies the script |
| Dashboard | `packages/zelavis/services/zelavis-ui/app/fabric-pages.ts`, `capacity.ts` |

The Node host composes cloud capacity whenever the Platform serves an enrollment endpoint
(unless the host explicitly disables it). The operator sets the machine policy through
`/runtime/cloud/policy`, the SDK, CLI or dashboard; it is one revisioned System Store record,
not a host file. The adapter bundle (`dist/adapters/capacity/bundle.js`) loads on first
Hetzner use only. `cloud-engine.ts` derives the provisioning secret key from the Platform
master secret and claims a System Store cloud-authority epoch.
A later process supersedes the old epoch. The provider checks current authority
and acquires its own conditional provisioning state; neither is permission for
an App to allocate or move itself.

Connections validate a provider token, seal it at rest and never return it.
Uses are audited before external actions; an unrecordable action does not run.
Scale-out requires separate consent, sustained shortfall, a machine cap and
cooldown. The wizard warns what the token can do and recommends a dedicated
cloud project. Price-based spend caps and provider detect/adopt conveniences
must not be inferred from these controls.

First-boot data invokes the ordinary installer with `--role worker`, then joins
as the worker account with a per-machine enrollment token and pinned Platform
fingerprint. Provider credentials do not enter `user_data`. See
[node enrollment](node-enrollment-design.md) for the implemented authority,
worker installer, trust refresh, listener and remaining limits.

The capacity provider reports `provisioning` until enrollment is recorded;
Fabric separately probes the enrolled Agent. Fake-API tests of that state
transition do not prove a real machine's boot, backend health or schedulability.
Release must follow Fabric's drain/fence authority, never a provider timeout
or an observation that a VM is running.

The runtime-neutral webhook provider (`src/platform/cloud-webhook-provider.ts`) signs
versioned HTTPS requests to operator automation. It never loads Alchemy, refuses redirects,
bounds responses to 256 KiB and calls to 30 seconds with two in flight per connection.
It records requested ids before provisioning, filters inventory to that set, removes a
crash-gap record only on a null get, and refuses release of unrecorded machines. Readiness
also requires enrollment. Local HTTPS browser qualification covers policy editing and
connection at desktop/mobile sizes; provider tests cover signatures, failures and ownership.

## Findings that must remain enforced

- **Use deterministic names from the capacity request id, plus ownership labels.**
  Alchemy's default physical name contains a random suffix stored only in its
  state. Losing that state produced a second server and orphaned the first in
  the fake. Explicit names let retry adopt the existing machine.
- Alchemy writes a `creating`/`deleting` intent before the cloud call. Conditional
  state and owner epochs fence superseded applies. Lost-response and
  create-before-result-save scenarios must stay idempotent. Keep state durable;
  deterministic names are recovery support, not a replacement for it.
- Alchemy's encoder serializes `Redacted` values in the clear. The state codec
  seals them with AES-256-GCM bound to the document; the codec is required at
  construction, before external effects. Values not marked `Redacted` are
  serialized as given: do not assume the codec seals every string.
- **Never compose Alchemy's own telemetry entrypoints or `Test/Core` helper.**
  The initial spike used that helper and likely sent telemetry. Shipped code
  and tests use `makeAlchemyRunner`, with telemetry excluded/opted out, an
  explicitly chosen `ALCHEMY_HOME`/working directory, and in-memory credentials
  rather than provider tokens in `process.env`. Preserve the network negative
  control proving the observer detects stray requests.
- Bundle all dependencies besides host-provided `zelavis`, `effect` and built-ins.
  The owned `import.meta.resolve` stub disables unused Alchemy local sidecars;
  re-verify that it applies and the bundle executes on every Alchemy bump.
  Never introduce a native runtime dependency or an install-script requirement.
  Retain required third-party notices when shipping the bundle.

## Measurements and qualification

The initial macOS spike on 2026-10-06 measured about **1.3 GB unbundled** versus
**824 KB** for a selected engine/Hetzner bundle (eight minified files). Adding
the headless Node layer later measured about **900 KB**. These are dated spike
measurements, not the current production bundle size or a size budget. The
initial imports loaded without native bindings or other clouds' clients.
The pinned Alchemy version is recorded in `packages/zelavis/package.json`; do not
infer provider availability from a newer upstream version.

The local suites exercise a real Alchemy engine against a fake Hetzner API:
create/rerun/destroy, lost create response, crash before result-save, lost state,
deterministic adoption, foreign-machine refusal and owned orphan/key cleanup.
State suites cover concurrent CAS writes, superseded owner reads/writes/deletes,
bounded contention, corruption and sealed secrets. Provider tests cover approved
smallest-fit sizes, node ceilings, concurrent requests and enrollment gating.

`test/capacity-bundle.test.mjs` (under `packages/zelavis`) executes
create/release through the built bundle and checks imports and the owned patch.
`test/capacity-first-boot.test.mjs` validates real installer/join flags and shell input
bounds. Root `packages/zelavis/test/cloud-engine.test.mjs` composes the bundle,
creates fake-cloud `user_data` with a real single-use Platform token and
completes that enrollment. `cloud-capacity.test.mjs`, `cloud-api.test.mjs` and
`cloud-scaling.test.mjs` cover encrypted/audited connection use, public parity,
policy, consent, sustained demand, ceilings and cooldown.

These proofs replace the original claims that enrollment, first boot, the
controller or bundle execution were not built. They do not qualify real Hetzner
rate limits, eventual consistency, failure shapes, cloud-init or machine boot.

## Real-cloud qualification results (2026-12-09)

- **Compiler-free Linux (`zelavis-one`, Ubuntu 26.04 x64, `gcc`/`cc`/`make` absent):** `capacity-bundle.test.mjs`, `cloud-capacity.test.mjs`, and `cloud-capacity-qualification.test.mjs` passed 16/16 against `dist/adapters/capacity/bundle.js` with the negative-controlled zero-telemetry network guard.
- **Live Hetzner Cloud API (`api.hetzner.cloud`, `cpx02` / `ubuntu-24.04` in `nbg1`, through `dist/adapters/capacity/bundle.js`):**
  - Foreign pre-existing server (`zelavis-one`) stayed invisible to `list()` and refused `release()` with `CapacityError("not-managed")`.
  - Created real server in 17.1 s; negative-controlled Node network observer recorded ONLY `api.hetzner.cloud` (zero requests to `otel.alchemy.run` or any other host) and `process.env.HCLOUD_TOKEN` remained unset.
  - Total state-loss retry (fresh empty System Store + fresh `workDir`) deterministically adopted the exact live server in 57 ms with 0 duplicate servers.
  - Real running VM stayed `state: "provisioning"` until enrollment flipped to `true` (`state: "ready"`).
  - Superseded authority handle (`authority: () => false`) refused both `provision()` and `release()` with `CapacityError("superseded")`.
  - Released live server in 16.3 s (`api.hetzner.cloud` only), swept orphan deploy keys (`0`), and verified `0` leftover Zelavis-labeled servers or SSH keys in Hetzner inventory.
  - Operational note: Hetzner EU locations (`nbg1`, `fsn1`, `hel1`) now use `cpx02`/`cpx12`/`cx23` (`cpx11` is available only in US locations `ash`/`hil`).

## Remaining future work

- Build the optional local deploy tool (`npx`), provider-specific firewall/DNS automation drivers behind the adopt convenience consent settings, and any additional providers separately. In the inspected pinned Alchemy package, DigitalOcean, Vultr and Linode had no provider.
- Before recipes can declare external resources, define checkpointed Project cleanup, shared-resource retention and explicit resource admission.
