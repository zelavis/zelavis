# Project isolation findings

[Summary](AUDIT.md) · [Verification](COVERAGE.md). Paths are relative to the repository at `ed75d3eac3`. The relevant project rules below are in the “Platform And App Service Boundary” section of `AGENTS.md`.

<a id="iso-01"></a>
## ISO-01 · Hardened upgrades can strand a Project on an unusable release

**High · Confirmed in routing and host code.** A previously started hardened App has an identity file locked to release A. After the Platform moves to B, upgrading a stopped App selects B. Preparation only probes the installed engine. The manager commits B, but the next start requires the identity file still naming A to match B. The stop-upgrade-start path can leave a previously serving App down. The old data remains on disk.

An in-memory Project with an older release committed the current release after a generic probe alone. A fake Agent enforcing the shell's release check then rejected start, leaving the new lock persisted. Firecracker already has a Project-specific check before committing an upgrade.

**Fix and regression** — Refuse a release change before stopping or writing until a transactional data and identity upgrade exists. Add a read-only, Project-specific check to the signed operation. Cover a stopped App, a running App with restart requested and the same release. On refusal, verify the old lock and serving state.

**Evidence** — `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:49–54,99–116`, `packages/zelavis/src/project.ts:3465–3480,3571–3588,3617–3623`, `distribution/operations/zelavis.hardened-project/v1/artifact:44–47,83–85,120`. Compare `packages/zelavis/src/adapters/firecracker/_firecracker-project-runtime.ts:140–145`. Rule in `AGENTS.md:396–404` requires a failed upgrade to preserve the Project.

<a id="iso-02"></a>
## ISO-02 · A clone can copy into storage the destination never reads

**High · Confirmed dispatch, storage impact established by source.** Create a process App, change the creation policy to Hardened Linux, then clone a compatible current-version App. The new Project uses the new policy. The wrapper blocks cross-driver Firecracker clones but otherwise calls the source driver. The process driver writes to the ordinary Project directory. The hardened App reads from its own Agent-managed data mount. Its own refusal to clone never runs. The result can say the backup was verified while the new App sees none of the copied data. The ordinary copy can remain outside the hardened deletion path.

The in-memory reproduction returned a hardened destination and a successful summary from a recording process driver. No user database was copied.

**Fix and regression** — Reject unsupported source and destination pairs before creating a target. Require explicit agreement on both storage layouts for any supported transfer. Test changing the default in both directions. If cloning succeeds, verify data through the destination and verify deletion removes all staged copies.

**Evidence** — `packages/zelavis/src/project.ts:3054–3072,3100–3124`, `packages/zelavis/src/backends/registry.ts:798–817`, `packages/zelavis/src/adapters/projects/_local-project-runtime.ts:646–660`, `packages/zelavis/src/adapters/projects/_node-project-runtime.ts:386,929–938`, `packages/zelavis/src/adapters/projects/_node-project-clone.ts:84–94,119–128,160–169`, `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:136–140,154`, `distribution/operations/zelavis.hardened-project/v1/artifact:54–58,109–117,147–150`. Rules in `AGENTS.md:669–681,811–816` cover cleanup and storage separation.

<a id="iso-03"></a>
## ISO-03 · A changed migration window can be ignored

**High · Confirmed with a controlled scheduler interleaving.** Scheduling reads Projects and traffic before acquiring the lifecycle permit. It passes only an ID and hour to the job. The job rereads the Project and checks that migration is enabled and watching, but never checks whether the selected hour belongs to the current policy or whether those observations are still valid.

With the repository's in-memory migration fixture, I paused a traffic read for a 02:00–05:00 UTC policy, saved a new 09:00–10:00 policy, then released the read. The job drained, stopped and transferred at 03:00:01 UTC. The final record contained the new window and `migrated`. Turning migration off entirely has a separate guard.

**Fix and regression** — Give each opt-in or edit a new revision. Bind observations and the queued decision to that revision. Under the lifecycle permit, reject stale work before preparing and check the approved hour before draining. Keep interrupted-attempt recovery independent of the window. Repeat the interleaving for a changed window, disable and re-enable, and a window crossing midnight.

**Evidence** — `packages/zelavis/src/project.ts:2505–2531,2533–2542,2577–2591,2623–2649,3182–3196`, `packages/zelavis/src/backends/firecracker/migration-policy.ts:47–69`. Contract in `website/pages/architecture/execution-backends/index.md:83–99` and `AGENTS.md:832–839`.

<a id="iso-04"></a>
## ISO-04 · Restart can initialize empty storage after loss of an established volume

**High · High confidence from static inspection.** If the host identity remains but a previously initialized data directory or guest disk is missing after a partial restore, both launchers take their fresh provisioning path. Hardened Linux creates a directory and Firecracker formats a new file. The guest accepts a missing inner identity and writes one. The App may then serve an empty store under an established Project ID. This is a risk of masking existing storage loss and accepting divergent writes. The code examined does not format an existing intact disk.

**Fix and regression** — Persist provisioning completion separately from the data. Once a Project has initialized storage, require the expected volume identity on every launch. Refuse a missing or mismatched volume with restore guidance. Support explicit recovery and safe retry of an interrupted first start. Test each state on a disposable host, including a committed Firecracker migration with a stale source.

**Evidence** — `distribution/operations/zelavis.hardened-project/v1/artifact:70–85,120–126`, `distribution/operations/zelavis.firecracker-project/v1/artifact:129–141,176–189`, `packages/zelavis/src/adapters/firecracker/_guest.ts:74–90`. Storage contract in `distribution/README.md:522–540` and `AGENTS.md:832–839`.

<a id="iso-05"></a>
## ISO-05 · Explicit modes claim incompatible Projects

**Medium · Confirmed in memory.** Forcing Hardened Linux then creating a different native recipe without isolation requirements left a failed Project occupying the requested ID. Explicit selection returns before compatibility filtering. The manager claims the ID before the driver rejects the recipe in preparation. This can also affect a forced microVM. Refusal itself is correct.

**Fix and regression** — Validate the effective recipe, owner, engine, local placement and required controls against the selected driver before claiming the ID. Keep the explicit selection strict. Assert that an incompatible recipe receives a clear error and no Project row, then reuse the ID for a compatible App.

**Evidence** — `packages/zelavis/src/backends/registry.ts:600–615`, `packages/zelavis/src/project.ts:3253–3277,3291–3320`, `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:56–65,99–108`, `packages/zelavis/src/adapters/firecracker/_firecracker-project-runtime.ts:62–68,134–145`. Eligibility in `AGENTS.md:811–831` and pre-claim intent in `packages/zelavis/src/project.ts:3272–3273`.

<a id="iso-06"></a>
## ISO-06 · Restart discovers lost host support after stopping the App

**Medium · Confirmed call order in memory.** A running App can still serve after an installed release or another launch prerequisite becomes unavailable. Restart checks declared capabilities and install requirements first. The driver checks real host readiness only after stop. With a rejecting hardened probe the recorded Agent calls were `stop`, then `probe`. The Project was left failed. Firecracker also performs profile checks in preparation after stop.

**Fix and regression** — Add a non-mutating readiness check for the exact locked release and App before an intentional restart. Refresh cached qualification for this decision and retain launch-time checks. Test losing the required profile while serving. Refusal should make no stop call and preserve ingress.

**Evidence** — `packages/zelavis/src/project.ts:1429–1432,3375–3411`, `packages/zelavis/src/backends/registry.ts:618–629`, `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:105–109`, `packages/zelavis/src/adapters/firecracker/_firecracker-project-runtime.ts:53–60,140–145`. The intended ordering is stated in `packages/zelavis/src/project.ts:3380–3381` and locked-mode behavior in `AGENTS.md:829–846`.

<a id="iso-07"></a>
## ISO-07 · Profile descriptions overstate what can run

**Medium · Confirmed by source comparison.** The exported comparison describes Docker as enforcing and suitable for untrusted tenants, suggests Docker inside Firecracker and describes TAP networking and a private API socket. The current Docker adapter only detects an Engine. The actual Firecracker command disables its API and uses vsock with no NIC. The README still calls microVM support future work. The real Project capability lookup correctly excludes a missing driver.

**Fix and regression** — Distinguish design profiles, detected host software, executable drivers and qualified deployments. Derive operator descriptions from the registered implementation and report any untested guarantees. Check profile claims against the actual Agent operation and the installed driver set.

**Evidence** — `packages/zelavis/src/backends/index.ts:1–7`, `packages/zelavis/src/backends/isolation.ts:488–564`, `packages/zelavis/src/backends/docker/index.ts:91–118`, `packages/zelavis/src/backends/registry.ts:618–629`, `distribution/operations/zelavis.firecracker-project/v1/artifact:197–219`, `README.md:45–49`, `website/pages/architecture/execution-backends/index.md:19–23,48–53`. Capability evidence rule in `AGENTS.md:841–846`.

<a id="iso-08"></a>
## ISO-08 · OCI validation does not establish ownership or loopback-only publication

**Medium · Confirmed validator behavior by inspection.** Network and volume names are checked for a Project ID substring. This cannot prove ownership when IDs overlap. The host address check rejects wildcard forms while the stated policy requires loopback only. A specific non-loopback interface is outside that policy. No shipping Docker Project execution path was found.

**Fix and regression** — Have the Agent allocate and verify exact resource identities using authoritative Project records. Reject any binding outside the explicit supported loopback set, or use private ingress without publishing host ports. Verify effective daemon state before routing. Cover overlapping IDs, stale resource ownership and address families in conformance tests. See [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

**Evidence** — `packages/zelavis/src/backends/isolation.ts:326,356–378,403–410,437–445`, `packages/zelavis/test/enforcing-isolation-backends.test.mjs:128–196`, `packages/zelavis/src/backends/docker/index.ts:91–118`. Policy in `website/pages/architecture/execution-backends/index.md:111–127` under “Native recipes and container recipes” and `AGENTS.md:841–846`.
