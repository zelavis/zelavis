# Verification and limits

[Review](AUDIT.md) · [Findings](FINDINGS.md)

## Scope

Read-only review of the clean checkout at `ed75d3eac3372dd41ed0fda60025281b04f7dbdd`. Host was Darwin with Node 26.15.0. Only these report files were intentionally added. The audit directory is visible to Git. No builds, installs, commits, external reports, real Project mutations or host operations were performed.

| Area | Work performed |
|---|---|
| Selection and dispatch | Compared registry detection, required and advisory recipe intent, explicit and automatic defaults, creation, stored assignments, alternate backends and ID-only routing. Checked local qualification in Node composition and the remote Agent's refusal of unsupported modes. |
| Lifecycle and data | Traced start, restart, non-live upgrades, clone destination, deletion participants, migration scheduling, drain, transfer, verification, commit, rollback, cold-source cleanup and control-plane handover checks. |
| Host integration | Inspected both signed-operation launch scripts, the guest and its service definitions, private control and ingress routing, storage layout, resource ceilings and snapshot handling. Checked shell syntax with `sh -n` on both scripts. |
| Operator surfaces | Compared dashboard mode selection, engine selection at creation, Project mode display, README, execution guide, installer guidance, Docker detection, exported comparison and policy validators. Reviewed the separate generic migration helper. The scheduled Firecracker job uses its own Project lifecycle implementation. |

## Results

- The first test run used the existing compiled output. It reported **28 passes, one failure and one Linux-only skip** across five suites. A negative name filter unexpectedly included temporary filesystem and socket fixtures. Those tests registered cleanup. The failed hardened handover test expected a stable proxy port. The local compiled driver ignores `retainedProxyPort` and the compiled proxy binds port zero. Current source forwards the port at `packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:69–74` and `packages/zelavis/src/adapters/firecracker/_vsock.ts:93–120`. This failure is inconclusive for the current source.
- For a second run, a process-local Node module hook loaded current TypeScript for backend modules, the Project manager and isolation types, and the hardened and Firecracker adapters using Node's type stripping. Dependencies and unrelated code used the existing build. Four filesystem, socket or Linux tests were explicitly skipped in memory. **26 passed, four skipped, zero failures**. The static import-closure test still inspects the existing build. No files were rebuilt. The two runs overlap.
- The five suites under `packages/zelavis/test/` were `backends-host-boundary.test.mjs`, `enforcing-isolation-backends.test.mjs`, `project-isolation-intent.test.mjs`, `hardened-project-runtime.test.mjs` and `firecracker-migration.test.mjs`.
- Additional in-memory checks used the actual manager, registry and hardened driver, simulated Linux probes, a recording process driver and a fake Agent. They confirmed the persisted release and rejected next start (ISO-01), source-side clone dispatch to a hardened destination (ISO-02), the failed ID claim (ISO-05) and stop before failed probe (ISO-06). The timestamped migration check (ISO-03) used a paused store read in the existing fake-clock fixture. These were ephemeral checks. No regression tests were added to the repository.
- ISO-04, ISO-07 and ISO-08 are source findings. No deletion, disk loss or actual container launch was simulated on a host.

## What remains unverified

No real systemd sandbox, KVM boot, vsock, container daemon, privileged Agent, installed-version upgrade, production data restore, remote fleet or browser session was exercised. The socket-based Firecracker suite and the full workspace gates were outside this read-only run. The review does not certify tenant isolation.

For release qualification, rebuild on the supported Node version, rerun the six focused suites including `firecracker-project-runtime.test.mjs`, and run the [installer's disposable Linux tests](../../distribution/README.md#firecracker-guest-profiles). Check actual namespace and cgroup state, management and ingress separation, stable handover, missing-volume refusal, failed upgrades, restore of a sealed test credential, migration interruption and post-deletion cleanup. Verify the destination through the App API after any data transfer. The untrusted-tenant claim needs evidence from the running deployment.
