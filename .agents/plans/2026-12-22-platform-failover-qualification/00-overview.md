# Zelavis failover and isolation qualification

Job: Close the remaining failover and isolation qualification gaps on dev.

Date: 2026-12-22

Status: planned

Verified-at: afbdb0598b

To start: `Execute the plan in .agents/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.`

To continue: `Continue the plan in .agents/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.`

## Progress

- [ ] 1. Replicate Platform state and fence the former owner
- [ ] 2. Recover the App writer across machines
- [ ] 3. Route public HTTPS through redundant ingress under load
- [!] 4. Qualify Firecracker on the Windows machine with WSL 2 — Deferred at the owner’s request until the WSL machine is available.
- [!] 5. Combined outage and self-audit — Combined trials require the authorized independent lab. Perform the audit even if that trial is blocked.

| Part | Status | Evidence still needed |
|---|---|---|
| [1. Replicate Platform state and fence the former owner](01-replicated-platform-storage.md) | planned | Exclusive ownership after power loss |
| [2. Recover the App writer across machines](02-writer-failover.md) | planned | Real Agent partitions and two promotions |
| [3. Route public HTTPS through redundant ingress under load](03-public-ingress.md) | planned | Public traffic, sustained load and independent host failures |
| [4. Qualify Firecracker on the Windows machine with WSL 2](04-wsl-kvm.md) | planned | Deferred until the WSL machine is available |

## 0. Summary and finish line

The existing three-guest drill proved replicated ownership for a stateless HTTP pool. Finish the job by proving recovery of the Platform and App data independently, moving probes outside the cluster, then testing the real Firecracker path on the other computer.

- **In scope** — Replicated Platform storage, protected Project writer recovery, redundant public traffic, physically independent failures, sustained load and deferred WSL 2 qualification.
- **Out of scope** — A rewrite of Fabric, paid infrastructure, automatic production changes, KVM work on the M1 and promises for arbitrary databases, shards or long-lived connections.
- **Done means** — All four parts have evidence for their actual targets. A passing Mac rehearsal alone leaves the real-host checks open. No lost acknowledged writes, overlapping authorities, stale successful responses or silent isolation downgrade. Report availability and safety separately. Required tests and documentation pass section 7.
- **Reading of the job** — Close the specific evidence gaps listed in `.agents/plans/2026-12-12-project-isolation.md:317–325`. Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `.agents/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

**Branch.** Use `dev` with this plan present. The verified baseline `afbdb0598b` includes `1d5814727f` (isolation) and `ae17509787` (SQLite and RocksDB). All paths are relative to the repository root.

**Baseline** from `.agents/plans/2026-12-12-project-isolation.md:283–325`. These numbers measure from initiating a forced VM stop through the first fresh HTTPS 200 on another ingress, using a 2 s lease. One observation per cell on one physical Mac.

| Failure | Hardened Linux module | Docker image |
|---|---:|---:|
| Preferred ingress and its voter | 1.026 s | 1.013 s |
| Coordinator, ingress and voter | 4.508 s | 5.264 s |

The branch already has a three-voter etcd authority, three HTTPS ingresses, two coordinators and fail-closed epoch checks in the opt-in embedded HTTP layout. The controller used `zelavis-linux`, `zelavis-worker` and `zelavis-witness`. Check `limactl list` and validate ownership before reusing them. They share hardware. Each guest’s loopback HAProxy routed a private test hostname. `distribution/scripts/http-quorum-drill.mjs:65–85` shows the client path. CPU starvation triggered a false ownership change at 2 s. `website/pages/architecture/fabric/index.md:238–261` retains the 3 s default.

**Terms and ownership.** A voter contributes to consensus. A witness verifies the current HTTP owner. The System Store persists Platform state. A writer lease separately guards data mutations. “Fabric alone controls placement, fencing, draining and scaling.” (`AGENTS.md:821`) “Never use route revocation to fence a writer or singleton.” (`AGENTS.md:814–815`) Mirror `distribution/scripts/qualify-http-failover.mjs:9–15` for explicit disposable targets and `distribution/scripts/qualify-failover.mjs:256–268` for distinguishing acknowledged writes from uncertain outcomes.

## 2. Design

1. Part 1 keeps a single active Platform on synchronously replicated storage. The cluster manager protects that host service only. Fabric retains Project authority.
2. Part 2 exercises the existing lease and standby path first against a stable Platform, then across part 1 handoff. Preserve distinct node identities. Platform recovery, writer promotion and client-visible success get separate measurements.
3. Part 3 can proceed independently. Qualify external routing to stateless pools under both runtimes. After parts 1–3 pass separately, remove one physical machine carrying combined roles. Expect the same safety guarantees and report which services remain available. Do not infer writer eligibility from ingress readiness.
4. Part 4 is independent and deferred. This M1 returned false for [Apple’s nested virtualization capability](https://developer.apple.com/documentation/virtualization/vzgenericplatformconfiguration/isnestedvirtualizationsupported). [Docker Desktop](https://docs.docker.com/desktop/features/vmm/) uses a Linux VM on the Mac. Test actual KVM access inside [WSL 2](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) before planning a guest boot.

**Decisions for the owner.** The active/passive storage profile, redundant operator-managed front door and p95 targets are design proposals. This keeps standalone installations simple. Neither a second scheduler nor promotion of ordinary shard copies is part of this design. Preserve default leases, explicit safety fences, SQLite by default and RocksDB for scale-out. No backward-compatibility layer.

**External prerequisites.** Part 1 needs a disposable storage and fencing lab. Parts 2–3 need independent Linux machines. Part 3 also needs an authorized public test endpoint and observers. Part 4 needs the later WSL computer. Each part identifies the specific blocked step. All offline development and isolated rehearsals can proceed independently.

**Removed behavior.** None planned. Keep established safe defaults. Remove any superseded internal path in place without compatibility aliases.

## 3. Contracts

### Shared limits and evidence

Use an isolated, named lab. No production changes, paid resources, publishing, domain changes, credentials in the plan or unrestricted remote commands. Only an authorized operator can supply the test network and fence targets. Reject duplicate identities, non-lab targets, unknown host keys and untrusted certificates before mutation. Keep the controlling observer outside the injected failure. Never interpret a lost SSH connection as a successful fence.

**NEW internal harness convention** for parts 1–4. Each script has a side-effect-free import, a `--check` mode for read-only preflight and a `--run-disposable` mode requiring a dedicated operator-provided lab. No default mutation. A local operator sets `ZELAVIS_LAB_FILE` to an absolute, owner-only regular JSON file. Reject symlinks, unknown fields, control characters, aliases containing shell syntax, paths outside the lab and input over 64 KiB. No tokens, scripts or private keys in the file. Use already provisioned SSH aliases with strict host key checks and existing, scoped agents.

```ts
type Lab = {
  runId: string                  // UUID, unique per run
  disposable: true
  hosts: { id: string, ssh: string, machineId: string, failureDomain: string }[]
  origin?: string                // HTTPS origin only, required for public tests
  observers?: string[]           // distinct inventory IDs outside the serving set
}
type Result = {
  runId: string, revision: string, scenario: string,
  runtime: "module" | "docker" | "app" | "platform" | "microvm",
  outcome: "pass" | "fail" | "blocked", reason: string,
  attempts: number, errors: number, staleSuccesses: number,
  acknowledged: number, missingAcknowledged: number,
  firstSuccessMs: number | null, stableMs: number | null,
  cleanup: "clean" | "manual" | "untouched"
}
```

1–12 hosts, lowercase ASCII labels of 1–63 characters with internal hyphens, unique machine IDs matched to the actual targets. Record shared physical domains honestly. Use the ordered roles in each part. Keep provider credentials in operator-managed tooling. Require independent inventory confirmation of physical separation. Script output is one redacted JSON line per trial. Durations are nonnegative monotonic milliseconds, null if no recovery. Counts are nonnegative safe integers. Cap diagnostics at 512 characters. Return 0 only for passed checks, 1 for a violated invariant or cleanup failure, 2 for invalid input or missing prerequisites. A skipped experiment cannot pass.

Implement shared validation and result handling once in `distribution/scripts/failover/lab.mjs` (NEW, part 1 step 2), with `distribution/test/failover-lab.test.mjs` (NEW). Export `readLab`, `withLabRun` and `writeResult`. Test with `node --test distribution/test/failover-lab.test.mjs` immediately. Later parts import those helpers from `./failover/lab.mjs`. If starting out of order, complete that independent helper first.

Use one exclusive run per inventory with a durable run ID and a private, bounded journal of resource names, initial state and completed actions. Time out probes, subprocesses and fault windows. On interruption stop load, restore only known injected faults, recheck authority and clean up this run in reverse order. After a crash reconcile that journal before retrying. An ambiguous fence or stale disk stays isolated for operator recovery. No blind reactivation. Check `df -h .` and `docker system df` when applicable before and after each run. Keep at least 15 GiB free on the Mac and budget for projected growth. Reuse trusted images, remove only run-owned resources and unreferenced test images by recorded ID. Never prune globally or remove an unrelated VM.

Use the existing Node test and distribution conventions in `distribution/scripts/qualify-http-failover.mjs:3–25`. For new .mjs tests import `test` from `node:test` and `assert` from `node:assert/strict`. For harnesses use only the needed Node built-ins, e.g. `{ execFile }` from `node:child_process`, `{ readFile, open }` from `node:fs/promises`, `{ performance }` from `node:perf_hooks` and `{ setTimeout as wait }` from `node:timers/promises`. Use fixed command argument lists and a validated allowlist. No installation dependencies or host imports in core. If product fixes are needed use the existing typed Effect v4 paths.

No new public action is planned. If an operator-facing operation becomes necessary, define permission, schema, errors, persistence, HTTP, SDK, CLI and applicable dashboard behavior together before adding it.

## 4. Execution steps

Run checks from the target repository root.

### 1. Replicate Platform state and fence the former owner

**Files** — [01-replicated-platform-storage.md](01-replicated-platform-storage.md) and its section 4 files.

Keep one writable Platform when a Linux host fails. Replicate the durable installation state under the existing local database APIs and test promotion, rejoin and disaster recovery. Follow that part’s section 8 first and implement its steps in order.

**Depends on** — None.

**Check** — Run `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs` after building, then the part’s sections 4 and 7. After each allowed single failure a surviving Platform authenticates existing users, opens the same services, retains all acknowledged authority changes and accepts a fresh conditional write. Two writable owners, lost acknowledgments, stale lease resurrection or bootstrap on empty storage fail the run. With insufficient proof of safety, service stays unavailable.

### 2. Recover the App writer across machines

**Files** — [02-writer-failover.md](02-writer-failover.md) and its section 4 files.

Prove that a lease-guarded App changes writers safely when the machines lose contact. Exercise the existing promotion path, repair any gaps and repeat with the Platform itself moving. Follow that part’s section 8 first and implement its steps in order.

**Depends on** — Part 1 only for the combined outage.

**Check** — Run `node --test packages/zelavis/test/project-failover.test.mjs packages/zelavis/test/db-writer-lease*.test.mjs` after building, then the part’s sections 4 and 7. After A → B → A, each acknowledged document is readable with its exact content, only the rightful writer can commit, epochs advance and Gateway placement converges. Demonstrate the same safety through a concurrent Platform outage. A refused write while synchronous durability is unavailable must be visible to the client.

### 3. Route public HTTPS through redundant ingress under load

**Files** — [03-public-ingress.md](03-public-ingress.md) and its section 4 files.

Give one public hostname a redundant path to the replicated HTTP pool. Measure outages from real external clients under continuous traffic with both Hardened Linux modules and Docker images. Follow that part’s section 8 first and implement its steps in order.

**Depends on** — Independent of parts 1 and 2 except for the combined trial.

**Check** — Run `node --test packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs` after building, then the part’s sections 4 and 7. Public HTTPS continues through any one covered host or balancer loss, refuses unsafe responses on quorum loss and recovers after healing. Both worker modes have a reproducible timing distribution, capacity report and explicit pass or miss against the targets.

### 4. Qualify Firecracker on the Windows machine with WSL 2

**Files** — [04-wsl-kvm.md](04-wsl-kvm.md) and its section 4 files.

Defer live microVM testing until the other computer is available. Establish whether its WSL 2 Linux guest can run KVM, then qualify a real jailed Firecracker Project end to end. Follow that part’s section 8 first and implement its steps in order.

**Depends on** — Independent, defer until the WSL machine is available.

**Check** — Run `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs` after building, then the part’s sections 4 and 7. The actual host passes the KVM ioctls and the production Agent launches a real, jailed, version-matched Firecracker guest. A request completes via vsock, data survives a restart and an unavailable locked guest refuses to run. Otherwise record exactly where qualification stopped.

### 5. Combined outage and self-audit

**Files** — The four reports and all files changed by the implementation.

Perform the section 5 combined outage. Review all diffs and remaining limits. Update the support matrix with the measured results and evidence per failure domain.

**Depends on** — Parts 1–3 for the combined trial. Audit independently of part 4.

**Check** — All applicable section 7 commands exit 0. No unsupported qualification claim remains.

## 5. Tests

- Run each part’s deterministic suite first. Verify negative cases, teardown on interruption and the unchanged single-host defaults.
- On independent hosts, seed Platform and Project data and sustain HTTP traffic. Remove one host serving multiple roles. Check that the isolated owner cannot act, acknowledged data survives, healthy routes recover and only the appropriate owner accepts new work. Repeat with both HTTP execution modes. Measure recovery of each component separately.
- Restore the old host and verify resynchronization without epoch regression. Lose quorum and confirm refusal. Repeat under contention. Report incomplete requests, stale results and failed trials, including any data safety failure regardless of timing.
- A successful WSL preflight is insufficient without the end-to-end KVM drill. Keep that evidence separate from all HA results.

No dashboard change is planned. If a browser workflow changes, add Playwright coverage for success and refusal at the dashboard’s existing viewport sizes and run `pnpm run ci:ui`.

## 6. Docs and project notes

Update distribution/README.md:565,606, website/pages/architecture/fabric/index.md:207–262 and website/pages/architecture/isolation/index.md:22–40. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Record exact revision, topology, software versions, settings, workloads and failure domains. Link redacted evidence in the individual reports. A single failure-free run is insufficient to establish a percentile.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

### Copyable handoff

Read the status and ownership rules below before starting. Use one session per part in order. A session executing this overview starts with part 1, handles its independent work, updates the table and supplies the next line. Do not wait on lab access to work on another part. Keep part 4 live testing deferred. On another machine, use a copy of `dev` that includes this plan.

```text
Execute part 1 in .agents/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 2 in .agents/plans/2026-12-22-platform-failover-qualification/02-writer-failover.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 3 in .agents/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 4 in .agents/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Read 00-overview.md first, then start with the part's section 8.
Continue the plan in .agents/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.
```

When continuing the overview, select the first unfinished, unblocked part. After parts 1–3, run the combined trial when available. Run the final audit even if hardware proof is blocked. For a partially executed part, use its own continuation line. Skip the 15-minute check only for an explicitly requested continuation or your own current edits.

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report
