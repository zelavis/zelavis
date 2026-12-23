# Unified Project isolation
Job: Implement the owner's dockerless default, optional Docker and single Fabric authority. Fix ISO-01 through ISO-08.
Date: 2026-12-12
Status: implemented and repository checks passed
Verified-at: ed75d3eac3
Repositories: zelavis

## Progress
- [x] 1. Baseline
- [x] 2. Lifecycle and storage
- [x] 3. Single isolation policy and driver dispatch
- [x] 4. Docker image execution through the Agent
- [x] 5. Public operations, dashboard and documentation
- [x] 6. Self-audit

## 0. Scope
Updated the plan supplement for current Linux qualification requirements. Replace the deployment backend contract outright. The owner explicitly supersedes AGENTS.md lines 791–847 on backend selection. Preserve the existing safety and placement rules. Compose import and running Docker inside a specially built guest are future extensions. A guest-only minimum refuses host containers.

## 1. Context
AGENTS.md lines 690–716 say “Fabric decides globally and authenticated Zelavis Agents execute locally.” A driver runs one assignment. A Project lock is the durable recipe, version and isolation choice. The manager at packages/zelavis/src/project.ts:3252–3308 claims it under a permit. Keep this order. The real Firecracker job at project.ts:2533–2650 commits by writing one Project row. Use the existing signed host-operation pattern in adapters/node.ts:645–696. The install contract already declares driver "oci" with an image at core/recipe/manifest.ts:137–142. All source paths below are under packages/zelavis/src.

## 2. Decisions
Use one System Store policy, read under the same permit as creation. Require the strongest qualified compatible option subject to server minimum and locked required controls. Trusted processes remain available under automatic policy. No automatic changes to existing Projects. Keep the Project lifecycle, fencing, cleanup and Edge as the owners of those responsibilities. A container daemon supplies local execution only. Never infer replica safety from packaging.

## 3. Contracts
NEW subpath zelavis/isolation. NEW policy {minimum: "auto" | "hardened-os" | "microvm", docker: boolean}. NEW runtime/isolation GET, POST detect and POST policy under server.isolation.view or server.isolation.manage, client.isolation and zelavis isolation. Use one explicit mode for local OCI execution. Keep the image digest and HTTP port in the recipe lock. Reject unsupported placement, unknown controls, missing durable data and unauthorized operations.

## 4. Steps
1. Build with pnpm --filter zelavis build and run the isolation, host boundary and parity tests at HEAD. Record failures separately.
2. Use the audit cases in audits/isolation-2026-12-12/FINDINGS.md. Preflight restart, reject incompatible upgrades and clones, invalidate stale traffic decisions under the lifecycle permit, and disallow reinitializing lost storage. Run the lifecycle tests for rejection and recovery.
3. Replace backends/registry.ts with NEW isolation/registry.ts. Keep typed exhaustive driver routing, remove mutable defaults and the generic migration controller. Test strict refusal before claim, policy edits, stale probes and missing assignments. Run the isolation and platform-foundation suites.
4. Wire the OCI method through a bounded private operation with ownership checks and fixed controls. Exercise create, restart, refusal, cleanup and placement. No Swarm. Run local Docker qualification where available.
5. Replace HTTP, SDK, CLI and navigation together. Use dashboard context.run on a Fuzor screen. Update access tests, route parity, READMEs and website. Run capability parity and browser tests.
6. Review the diff against the owner decisions and findings. Run the gates below and record unmet physical prerequisites.

## 5. Done means
Creation never claims unsupported assignments. Persisted assignments cannot silently downgrade. All execution uses Fabric and the Agent. Docker is optional, explicit and constrained. No old control plane or aliases survive.

## 6. Guidance
Update AGENTS.md and .agents/skills/zelavis-core-platform/SKILL.md together. Keep the service, database and distribution trust contracts intact.

## 7. Gates
Run pnpm run verify, pnpm run ci:ui and pnpm run docs:check at the repository root. Require exit zero. Qualify systemd and KVM on disposable Linux before release.

## 8. Instructions to the implementer
Read AGENTS.md, the core and dashboard skills and the execution report. Work in order, record evidence, use Effect v4 for orchestration, preserve unrelated edits, and finish every unblocked step. Keep all existing tests for retained behavior. Never change generated output manually. Record concrete blockers and include the next-session prompt if verification remains incomplete.

## Execution report

### Implementation and focused checks

The baseline build passed 38 tests, with the Linux host check skipped on macOS.
The lifecycle suites passed 33 tests. The integrated isolation, Project, Agent
and parity suites passed 107 tests, with the Linux host check skipped.
The first full run exposed an inventory read that required an executable
driver before the Platform could boot. The fix reports an unavailable
assignment without claiming capabilities, scheduling it or dispatching it
to a process. Both the Platform boot and locked-assignment regression tests
passed after the fix.

The built package includes the three private host operations. With Docker
Engine 29, a temporary local Node HTTP image and an operation-only Agent,
the signed OCI test created, served, restarted, stopped and removed the Project.
The Docker and manifest group passed 20 tests with one Linux-only skip.
Inspection confirmed UID/GID 65532, all capabilities dropped, read-only root,
loopback publication, 500 millicores, 128 MiB memory and 48 PIDs in a separate
resource check. A foreign network with a similar owner label survived a
refused removal. The throwaway image, containers and networks were removed.

An internal Docker bridge failed to publish HTTP in the initial trial.
The follow-up below replaces the outbound-only, single-instance limitation.

The dashboard browser suite passed desktop and mobile routes, including
Server and Project isolation. The website documentation check passed.
All three operation scripts passed shell syntax checks. On a disposable
Debian systemd 257 container without namespace authority or KVM the Linux
probes reported unavailable and recovery without storage was refused.
The Debian VM follow-up covers the positive Hardened Linux lifecycle.
Firecracker guest lifecycle qualification still needs a disposable Linux KVM
host with a matching guest profile.

### Initial verification

The second full `pnpm run verify` exited 0. Across the Node test summaries
3,826 passed, 34 skipped and zero failed. The main Zelavis suite included
the boot regression, admission and storage checks and Fabric failover.
`pnpm run ci:ui`, `pnpm run docs:check` and `git diff --check` passed.
The real signed Docker test also passed with the final network and process
control checks. No release, live migration or server changes were performed.

### Debian 13 ARM64 follow-up, 2026-12-13

Ran a staged, sealed release on a disposable Lima VZ machine with systemd
257, unified cgroups, seccomp and no host directory mounts. The qualification
harness uses root-owned signed operations, systemd delegation and the private
Node release. The transient App service ran at a dedicated UID with no
effective capabilities, no new privileges, a seccomp filter and distinct
mount, PID, network, UTS and IPC namespaces. The kernel reported the expected
CPU, memory and task ceilings. Public HTTP worked, the signing endpoint was
inaccessible through ingress, and restart reopened the same data directory.
The original shutdown killed the namespace leader. Draining over the private
control socket before stopping the unit gave clean exits on both runs.

The Docker harness creates a temporary local image without pulling anything.
It exercises explicit outbound access and private loopback-only networking,
checks actual Docker settings, verifies a stopped writer can recover a missing
data directory from a snapshot, and sends requests while two interchangeable
instances restart behind the same URL. Fabric refuses partial capacity and
reconciles a missing instance. A local snapshot belongs to that Project and
host. The later HTTP pool work below adds a separate encrypted transfer utility,
image handover, automatic sizing and worker dispatch. Docker inside a guest
remains outside the qualified modes.

The automated Linux harness is `distribution/scripts/qualify-linux-isolation.sh`.
Re-run on a matching staged release with the instructions in
`distribution/README.md`. This exercise did not qualify KVM.

### Follow-up verification

The final Linux run passed nine tests, including effective resource and
mount checks. Changing a live replica's task limit caused the signed operation
to refuse it and the proxy to stop admitting new connections. Restoring the
approved limit restored service. Cleanup left no test units, accounts,
containers, images or volumes. The VM also passed after a full reboot.

The final `pnpm run verify` exited 0 with 3,831 passes, 34 skips and no
failures across the Node summaries. The full `pnpm run ci:ui` passed,
including both isolation routes at desktop and mobile widths.
`pnpm run docs:check`, shell syntax checks and `git diff --check` passed.
Run verification and browser checks sequentially because both rebuild the
dashboard assets. The Linux tests are separate from the Mac suite.

### HTTP pools and recovery, 2026-12-13

Fabric now plans explicitly stateless socket-activated Hardened Linux modules
and opt-in OCI images together. One to four slots share one resource ceiling.
A recipe chooses fixed demand or automatic sizing from the Project's peak
concurrent ingress connections. Existing App and single-writer responsibilities
remain excluded. The coordinator keeps slot zero. Ready workers advertise
approved digests, verify each signed command and stream, and retire expired
grants. A separate worker-local signer invokes the restricted operation Agent.
Image handover journals changed slots and commits a new compatible recipe lock
after the last healthy replacement. The backup utility encrypts a stopped
writer's snapshot and imports to staging ahead of a confirmed restore.

A Linux test found that configuring temporary mounts alone left host paths
visible to a dynamic user. Both hardened operations now set an explicit empty
systemd root. Checks cover an executing module and the bundled App's effective
root, along with resource ceilings and namespaces.

The full repository verification exited zero with 3,834 passing and 36 skipped
across the Node summaries. The additional worker grant test exercises expiry
after restart, replay ordering, cross-Project refusal and cleanup. The focused
Mac suite passed nine with two Linux-only skips. Effect usage, TigerStyle,
repository rules, docs, shell syntax and whitespace checks passed.

All 17 tests passed in the final Linux harness, including the actual Fabric
inventory, planner, coordinator placement authority, separate worker signer
and operation Agents on one Debian 13 ARM64 Lima guest. Cleanup left no
guest images, containers, volumes or test units. The VM was trimmed and stopped. Separate host-to-guest testing sent signed
commands and authenticated HTTP streams from the Mac through SSH port
forwarding to Linux workers for both execution modes. Both returned HTTP 200.
An unrenewed grant refused service after expiry. An encrypted test archive
made the reverse trip to the Mac and back over SSH with identical restored
bytes and Project ownership. KVM, a physical multi-host outage, production
traffic and coordinator failover were not qualified.

### Replica budgets and two-guest failure tests, 2026-12-13

The earlier four-slot limit came from the HTTP recipe, lock, runtime and
operation argument checks. The shared Fabric input bound is 1,000. Validate
the pool against the declared aggregate resources, operator ceiling and
per-instance floors. Use identical integer shares for planning and execution.
The original default budget admits up to eight module slots or 24 image
slots by arithmetic. Actual workload requirements and available capacity
may be tighter. The admission test uses a ceiling of 100. The guest tests
ran six simultaneous healthy instances per mode. Neither result qualifies a
1,000-instance deployment.

The request counter covers public, preview and Gateway traffic. An optional
rate target accounts for requests on reused connections. The stronger of
that signal and TCP pressure drives each scaling decision. Tests cover
growth, scale-in, absent samples, invalid limits and the operator budget.

Two Debian 13 ARM64 Lima guests with independent machine identities and
host keys ran the same outage scenario with a module and a Docker image.
The primary placed slot one on the secondary, served both slots locally
when the secondary was powered off and spread them again after rejoin.
Following primary power-off, premature takeover was refused. The standby
acquired epoch 2 after lease expiry and positive confirmation of the old
owner's power state. It served HTTP on both slots. Validation of the old
claim failed. Worker recovery used an explicit reconciliation pass.
Promotion used the automatic reconciler. The Mac hosted the shared Project
record and placement authority in memory over SSH. This tests the embedded
stateless coordinator, with a working external witness. Public ingress
takeover, physical host failure, independent durable authority, replicated
Platform storage and KVM remain unqualified.

The optional systemd backup job takes a stopped writer snapshot, encrypts
it, attempts to resume a writer paused with explicit consent and uploads
the archive through SFTP. A Linux test ran the packaged CLI with the real
manager, signed storage operation, age, OpenSSH local SFTP transport and
restore checks. A separate SSH transfer using the packaged uploader sent
test ciphertext between the two guests through a pinned, temporary SSH
endpoint. The remote digest matched. systemd-analyze verified both unit
templates with the staged release path. No timer was enabled.

Final checks passed with the local and worker replica identities separated.
The Linux suite passed 22 tests and both two-guest outage runs passed. An
overlapping local compiler run interrupted one Platform backup test in the
first repository verification. All seven tests in the affected file passed
on their own. A fresh uninterrupted `pnpm run verify` exited zero with 3,839
passing, 36 skipped and no failures across Node summaries. The 17 distribution
checks, 22 repository rules, docs, script syntax and whitespace checks passed.
Both guests were trimmed and stopped with zero Docker images, containers,
volumes or build cache. The Mac retained about 23 GiB free.

### Durable placement and HTTPS failover, 2026-12-13

Three Debian 13 ARM64 Lima guests communicate directly on a private
user-v2 network. The Mac drives power and collects observations. A third
guest, zelavis-witness, hosts the SQLite authority and the exclusive
verified-site HTTPS listener. Each peer has a dedicated pinned identity.
Only a prepared stateless HTTP deployment can follow the shared lease.
The witness binds the artifact and recipe, persists maintenance state,
cancels outstanding requests for a revoked epoch and checks the owner
again before returning a buffered response. It never retries a request
on the new owner.

The first live runs found two defects. A root-only module could pass
preflight and then fail under the sandbox UID. The signed artifact check
now requires a readable module. TCP retries to a powered-off machine
could hold up repair. Peer connection and worker probe deadlines bound
that wait. A separate planner test found 990 assignments for 1,000
ten-millicore requests across ten one-core nodes. Rounding at integer
millicore boundaries restores all 1,000 and reports 100 unplaced when
one node is lost. This is a planner test. The Linux suite exercises six
live replicas of each kind.

Both module and Docker runs recovered epoch 1 after witness power loss,
replaced a powered-off worker locally and returned a slot to the worker
when it rejoined. Powering off the active coordinator produced HTTP 503,
then two HTTP 200 responses from the standby at epoch 2 through the same
verified test origin. In the first complete runs this took 71.8 seconds
and 63.9 seconds respectively, including the forced stop and probes.
These observations are not a recovery guarantee.

The private test domain uses a fixture binding and certificate. No public
DNS, external traffic or physical server failover was exercised. The
witness remains a single availability dependency. Its disk must survive.
This opt-in Node composition does not replicate the Platform System Store,
fence a database writer, or qualify KVM.

### Reboot, rejoin and shutdown checks, 2026-12-14

The extended drill enrolls the witness once. A temporary systemd unit
reopens the database on boot without permission to initialize a new
deployment. The original coordinator boots again after takeover. It
joins as standby with no running slots while the successor continues
serving at epoch 2.

Cleanup inspection found two leftover transient socket proxies on the
worker. The fixture's embedded Agent handled SIGTERM before the manager
could issue its final signed operations. The test service now signals
the coordinator separately and checks that shutdown completed. The
additional assertion found exited containers on the powered-off former
owner. On a fresh boot the fixture retires its two fixed local Docker
slots through the isolation runtime before following the witness. The
test checks both hosts before its fallback image cleanup runs.

Repository verification passed with 3,842 tests passing, 36 skipped
and zero failures. All 54 distribution checks and all 23 Linux checks
passed. Subsequent edits were confined to the outage harness, its test
guest and documentation.

Both final power-off sequences passed, including systemd witness boot,
worker repair, automatic HTTPS takeover, former coordinator rejoin and
the explicit shutdown assertions. Recovery measured 68.3 seconds for
Docker and 68.1 seconds for the native module. No test services, images,
containers, volumes or Docker build cache remained in any guest. All
three were trimmed and stopped. The Mac retained about 24 GiB free.

### Replicated placement and redundant ingress, 2026-12-14

The optional replicated layout runs three pinned HTTPS ingress processes
and three etcd voters on the same three guests. The permanent deployment
record retains the epoch. An expiring key with the same modification
revision proves that a lease is live. A transaction compares both
revisions, including absence of the marker after expiry. Each request
requires majority reads before dispatch and after buffering. The test
clients use independent local HAProxy instances with HTTPS readiness
checks. All voting, traffic and eligibility decisions run in Linux.

A first three-second run recovered the native site in 5.25 seconds and
the Docker site in 6.00 seconds. The faster two-second lease left too
little margin during a concurrent full repository build. The authority
issued a new epoch during CPU starvation while both machines were up.
Lease choices are bound to the deployment. Three seconds is the default.
Qualify two seconds under expected load, or choose five or ten seconds
for a larger margin. No database or singleton lease has been shortened.

The outage harness originally counted Docker units for a native run.
It now tracks the exact remote grant and both replacement service names.
This matters because coordinator takeover finishes before the failed
coordinator's last worker grant expires. The old service is inaccessible
through the new ingress and the Agent later retires it independently.

The final runs with the two-second setting measured the following time
from initiating a forced VM stop through the first fresh HTTPS 200 on
a different ingress. These are individual observations on the Mac.

| Failure | Hardened Linux module | Docker image |
|---|---:|---:|
| Preferred ingress and its voter | 1.026 s | 1.013 s |
| Active coordinator, its ingress and its voter | 4.508 s | 5.264 s |

Both runs also passed loss of a local voter with its HTTPS listener
still open, former coordinator rejoin at epoch 2, worker grant retirement,
refusal with two voters down, restored majority and orderly shutdown.
The private test hostname and local client ingress routing do not qualify
an external load balancer, Internet DNS, independent physical hosts,
sustained traffic, replicated Platform storage, writer failover or KVM.
The optional etcd and HAProxy binaries remain staged in the test guests.
All temporary units, keys, images, containers, volumes and build caches
were removed. All three guests were trimmed and stopped.

The initial full run used an earlier build for a newly added lease test.
A clean `pnpm run verify` passed with 3,844 passing tests, 36 skipped
and zero failures. All 54 distribution checks, script syntax checks,
documentation and whitespace checks passed. The Mac retained about
23 GiB free.
