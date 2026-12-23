# Zelavis Project isolation review

Reviewed the clean checkout at `ed75d3eac3372dd41ed0fda60025281b04f7dbdd` on 12 December 2026. This directory is visible to Git and untracked. Keep the report private pending review. This review records the baseline before implementation. The [implementation report](../../.agents/plans/2026-12-12-project-isolation.md#execution-report) describes the subsequent fixes, verification and release limits.

[Detailed findings and regression cases](FINDINGS.md) · [Coverage and verification limits](COVERAGE.md)

## Decision

**Make Project isolation the operator-facing setting. Keep execution drivers internally.** Offer Docker later as permission to run compatible image recipes. Keep the same Zelavis rules for placement, ownership, access, resource limits, ingress and lifecycle across drivers. Each driver must prove it can enforce the rules it accepts.

A Docker switch cannot put a container inside the existing systemd sandbox. The client asks a daemon to create the container, so sandboxing the client alone does not confine that container. Running a container inside a microVM would require a guest designed to run it. The current guest boots a bundled Zelavis App and has no external network interface. [Docker Engine security](https://docs.docker.com/engine/security/) and [rootless mode](https://docs.docker.com/engine/security/rootless/) describe the separate daemon and its privilege model.

### What ran at the reviewed commit

| Choice | What actually happens |
|---|---|
| Automatic | For eligible new bundled Apps, try qualified Firecracker, then qualified Hardened Linux, then trusted process execution. Required recipe controls can eliminate candidates. Explicit engine selection skips automatic sandbox selection, even for the current version. |
| Hardened Linux | A root Agent starts a per-Project systemd service with a separate identity, namespaces, seccomp, private sockets and cgroup limits. The host kernel is shared. Persistent disk quota is unavailable. |
| Firecracker | A separate guest kernel, private data disk and vsock transport replace the hardened service. KVM alone is insufficient. The Agent needs an administrator-prepared image and matching release and App versions. Running guests currently prevent live Platform handover. |
| Docker | Engine discovery and a policy validator exist. There is no Docker Project driver. Running the Platform itself in Docker is a different feature. |

The default system instance with local placement and data is the supported sandbox path. Other recipes, including managed apps, ordinarily use trusted processes under automatic policy. Existing assignments stay fixed. See [the execution guide](../../website/pages/architecture/execution-backends/index.md#native-isolation-modes), [Node composition](../../packages/zelavis/src/adapters/node.ts#L648) and [selection](../../packages/zelavis/src/backends/registry.ts#L600).

## Findings in priority order

| ID | Severity | Effect |
|---|---|---|
| [ISO-01](FINDINGS.md#iso-01) | High | A hardened upgrade commits a release the existing sandbox refuses to start. |
| [ISO-02](FINDINGS.md#iso-02) | High | A process-to-hardened clone can report success with data outside the target sandbox. |
| [ISO-03](FINDINGS.md#iso-03) | High | A queued migration can stop the source outside a newly approved time window. |
| [ISO-04](FINDINGS.md#iso-04) | High | Missing persistent storage can be recreated empty for an existing Project. |
| [ISO-05](FINDINGS.md#iso-05) | Medium | A forced mode claims a Project ID before checking recipe support. |
| [ISO-06](FINDINGS.md#iso-06) | Medium | Restart can stop a serving App before discovering it cannot relaunch. |
| [ISO-07](FINDINGS.md#iso-07) | Medium | Public profile descriptions conflict with executable capabilities. |
| [ISO-08](FINDINGS.md#iso-08) | Medium | The unused OCI validator does not establish Project ownership or loopback-only publication. |

The first six affect lifecycle behavior. ISO-07 concerns published claims. ISO-08 is a prerequisite for future Docker work. No live container exposure was demonstrated.

## Recommended product design

1. **Server → Project isolation** should show the policy for new Projects, qualification results with timestamps, and why a mode is unavailable. Keep automatic selection for development. Offer a server minimum such as “Require an OS sandbox” or “Require a separate kernel” for hosted workloads. Explicitly identify trusted process mode. A server minimum and required recipe constraints must both hold. Today the boundary enum classifies both process and hardened as `process`, so a sandbox minimum needs an explicit capability.
2. **At creation**, resolve recipe, engine, placement, required controls and available drivers together. Return the effective mode and reason before claiming an ID. Show it in the form, including when a version selection changes it. Revalidate under the policy permit. A strict requirement that cannot be met should explain the missing capability and leave no Project behind.
3. **Allow Docker image recipes** should be off until an executable driver is qualified. Once built, enabling it should admit compatible, digest-pinned images only. Keep the control socket out of Projects. Have a bounded Agent operation own the container, networks, volumes and teardown. Check effective settings before serving. Rootless Docker is worth qualifying, including resource enforcement. If a separate kernel is required, refuse host Docker. Consider a separate guest-based OCI driver only if that use case warrants the additional image, networking, update and recovery work.
4. **Preserve compatibility.** Keep `runtimeKind` and `isolationMode` as dispatch keys, keep Fabric as placement authority, and retain the backend registry behind the simpler screen. Preserve existing HTTP, SDK and CLI operations. Expose any new policy or preview through all three. Changes to a default never move existing Projects. Storage changes require an explicit, verified migration.

Fix the lifecycle issues first. The clone and upgrade defects show why a driver must understand persistent data and recovery even when the operator sees a single isolation setting.

## Other improvements

- Stop treating “strongest” as a single ordering. Firecracker advertises no recipe-configurable resource controls even though it has fixed host limits. Hardened Linux can enforce particular CPU, memory and task ceilings. A guest with fixed limits may be ineligible for a recipe that a shared-kernel sandbox can satisfy. Preserve the existing per-control checks.
- Allocate Firecracker identities by trying additional free IDs under the existing host lock and persisting the chosen one. Today one hash maps to one ID and collisions are deliberately refused even with spare capacity. Preserve old reservations. See `distribution/operations/zelavis.firecracker-project/v1/artifact:150–161` and `distribution/README.md:488–492`.
- Treat a management timeout separately from confirmed shutdown. Hardened status currently detaches its proxy on a single failed health response. Check Agent custody before deciding the unit is gone. See `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:81–89`.
