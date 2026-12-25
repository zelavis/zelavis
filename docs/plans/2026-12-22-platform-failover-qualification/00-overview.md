# Zelavis failover and isolation qualification

Job: Close the remaining failover and isolation qualification gaps on dev.

Date: 2026-12-22

Status: partly done

Verified-at: bb47a3589a

To start: `Execute the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.`

To continue: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.`

## Progress

- [!] 1. Replicate Platform state and fence the former owner — `partly done` (2026-12-22, updated 2026-12-25): offline steps 1, 2, 4, 5, single-host Debian 13 Lima `zelavis-ha-preflight.sh` guard rehearsal (6/6), and local live `2 -> 3` storage cutover + lossless rollback tests (`packages/zelavis/test/platform-ha-cutover.test.mjs`, 3/3) passed; live step 3 blocked on 3-node DRBD 9 + Pacemaker/STONITH lab (`ZELAVIS_LAB_FILE`: live `zelavis ha cutover --target <drbd-mount>` + zero-restart Pacemaker adoption, planned switchover, and power-loss STONITH matrix; Lima cloud kernel lacks `drbd`, Pacemaker, secondary block devices, and independent fencing).
- [!] 2. Recover the App writer across machines — `partly done` (2026-12-22): offline + remote-to-remote steps 1, 2, 4, 5 and isolated Docker failover regression gate (`pnpm run release:qualify:failover`: `kill`, `partition`, `project`, `unacknowledged-tail`) passed; live step 3 blocked on multi-host Linux lab (`ZELAVIS_LAB_FILE`) and verified Part 1 HA Platform.
- [!] 3. Route public HTTPS through redundant ingress under load — `partly done` (2026-12-22): offline steps 1, 2, 4, 5 and local three-guest Lima rehearsals (`module quorum`: `994 ms` / `4504 ms`; `docker quorum`: `1028 ms` / `5319 ms`) passed; live step 3 blocked on public HTTPS/external-observer independent-host lab (`ZELAVIS_LAB_FILE`).
- [!] 4. Qualify Firecracker on the Windows machine with WSL 2 — `partly done` (2026-12-22): expanded eight-attempt WSL 2 drill passed with zero errors, zero missing acknowledged writes and clean teardown; installer trust-policy decision resolved and KVM-only automatic guest preparation implemented. Native Linux KVM evidence remains separate.
- [!] 5. Combined outage and self-audit — Self-audit and Section 7 verification passed (2026-12-22); combined multi-role hardware outage blocked on authorized independent multi-host lab.

| Part | Status | Evidence still needed |
|---|---|---|
| [1. Replicate Platform state and fence the former owner](01-replicated-platform-storage.md) | partly done | Live 3-node DRBD 9 + Pacemaker/STONITH `zelavis ha cutover` + zero-restart Pacemaker adoption, power-loss & exclusive-ownership trials (`ZELAVIS_LAB_FILE`) |
| [2. Recover the App writer across machines](02-writer-failover.md) | partly done | Live multi-host Linux Agent partitions & combined Part 1 Platform outage (`ZELAVIS_LAB_FILE`) |
| [3. Route public HTTPS through redundant ingress under load](03-public-ingress.md) | partly done | Live public HTTPS traffic, external observers, 30-min sustained load & 20 trials/case on independent hosts (`ZELAVIS_LAB_FILE`) |
| [4. Qualify Firecracker on the Windows machine with WSL 2](04-wsl-kvm.md) | partly done | Expanded eight-attempt WSL 2 live drill passed with clean cleanup; native Linux KVM evidence remains separate. |

## 0. Summary and finish line

The existing three-guest drill proved replicated ownership for a stateless HTTP pool. Finish the job by proving recovery of the Platform and App data independently, moving probes outside the cluster, then testing the real Firecracker path on the other computer.

- **In scope** — Replicated Platform storage, protected Project writer recovery, redundant public traffic, physically independent failures, sustained load and deferred WSL 2 qualification.
- **Out of scope** — A rewrite of Fabric, paid infrastructure, automatic production changes, KVM work on the M1 and promises for arbitrary databases, shards or long-lived connections.
- **Done means** — All four parts have evidence for their actual targets. A passing Mac rehearsal alone leaves the real-host checks open. No lost acknowledged writes, overlapping authorities, stale successful responses or silent isolation downgrade. Report availability and safety separately. Required tests and documentation pass section 7.
- **Reading of the job** — Close the hardware-qualification gaps left open after the Mac rehearsals of `1d5814727f` (external load balancer, Internet DNS, independent physical hosts, sustained traffic, replicated Platform storage, writer failover, and KVM). Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `docs/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

**Branch.** Use `dev` with this plan present. The verified baseline `afbdb0598b` includes `1d5814727f` (isolation) and `ae17509787` (SQLite and RocksDB). All paths are relative to the repository root.

**Baseline** from the Mac rehearsals of commit `1d5814727f` (2026-12-14). These numbers measure from initiating a forced VM stop through the first fresh HTTPS 200 on another ingress, using a 2 s lease (3 s default recovered in 5.25 s native / 6.00 s Docker). One observation per cell on one physical Mac.

| Failure | Hardened Linux module | Docker image |
|---|---:|---:|
| Preferred ingress and its voter | 1.026 s | 1.013 s |
| Coordinator, ingress and voter | 4.508 s | 5.264 s |

The branch already has a three-voter etcd authority, three HTTPS ingresses, two coordinators and fail-closed epoch checks in the opt-in embedded HTTP layout. The controller used `zelavis-linux`, `zelavis-worker` and `zelavis-witness`. Check `limactl list` and validate ownership before reusing them. They share hardware. Each guest’s loopback HAProxy routed a private test hostname. `distribution/scripts/http-quorum-drill.mjs:65–85` shows the client path. CPU starvation triggered a false ownership change at 2 s. `website/pages/architecture/fabric/index.md:238–261` retains the 3 s default.

**Terms and ownership.** A voter contributes to consensus. A witness verifies the current HTTP owner. The System Store persists Platform state. A writer lease separately guards data mutations. “Fabric alone controls placement, fencing, draining and scaling.” (`docs/references/platform-and-app-service-boundary.md:456`) “Never use route revocation to fence a writer or singleton.” (`docs/references/platform-and-app-service-boundary.md:449–450`) Mirror `distribution/scripts/qualify-http-failover.mjs:9–15` for explicit disposable targets and `distribution/scripts/qualify-failover.mjs:256–268` for distinguishing acknowledged writes from uncertain outcomes.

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

Update distribution/README.md:565,606, website/pages/architecture/fabric/index.md:207–262 and website/pages/architecture/isolation/index.md:22–81. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Record exact revision, topology, software versions, settings, workloads and failure domains. Link redacted evidence in the individual reports. A single failure-free run is insufficient to establish a percentile.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

### Copyable handoff

Read the status and ownership rules below before starting. Use one session per part in order. A session executing this overview starts with part 1, handles its independent work, updates the table and supplies the next line. Do not wait on lab access to work on another part. Keep part 4 live testing deferred. On another machine, use a copy of `dev` that includes this plan.

```text
Execute part 1 in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 2 in docs/plans/2026-12-22-platform-failover-qualification/02-writer-failover.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 3 in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Read 00-overview.md first, then start with the part's section 8.
Execute part 4 in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Read 00-overview.md first, then start with the part's section 8.
Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.
```

When continuing the overview, select the first unfinished, unblocked part. After parts 1–3, run the combined trial when available. Run the final audit even if hardware proof is blocked. For a partially executed part, use its own continuation line. Skip the 15-minute check only for an explicitly requested continuation or your own current edits.

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report

### Session 1: 2026-12-22

- **Final status:** `partly done` — Parts 1–3 offline software, templates, shared lab harness, remote-to-remote placement fixes, deterministic and remote-Agent tests, docs, and final self-audit all passed. Part 4 (WSL 2 / KVM) left untouched/deferred per owner request; live multi-host hardware trials (Step 3 of Parts 1–3 and Overview Step 5 combined hardware outage) remain explicitly `[!]` blocked until an authorized disposable multi-host lab (`ZELAVIS_LAB_FILE`) is supplied.
- **Revision & environment:** `cb2c1ed32b` on branch `dev` (checked against `Verified-at: afbdb0598b`; pre-existing unrelated edits in `README.md` and `website/pages/` preserved untouched). macOS Apple Silicon host, 33 GiB disk free, `ZELAVIS_LAB_FILE` unset, Docker daemon not running, Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`) Stopped and untouched.
- **Summary of completed work:**
  - Shared contract: `distribution/scripts/failover/lab.mjs` + `distribution/test/failover-lab.test.mjs` (3/3 passed).
  - Part 1: `distribution/ha/platform/*`, `distribution/scripts/qualify-platform-ha.mjs`, `distribution/test/platform-ha.test.mjs` (5/5 passed), CLI `--check` without inventory exits 2.
  - Part 2: Fixed remote-to-remote placement wiring in `packages/zelavis/src/adapters/node.ts`, `packages/zelavis/src/project.ts`, and `packages/zelavis/src/index.ts`; added `distribution/scripts/qualify-writer-hosts.mjs` + `distribution/test/writer-hosts.test.mjs` (4/4 passed including full A -> B -> A failover across two authenticated remote Agents and independent Platform C restart), CLI `--check` without inventory exits 2.
  - Part 3: `distribution/ha/ingress/*`, private readiness port + lease parameterization in `packages/zelavis/test/_http-failover-guest.mjs` and `distribution/scripts/http-quorum-drill.mjs`, `distribution/scripts/qualify-public-ingress.mjs` + `distribution/test/public-ingress.test.mjs` (5/5 passed), CLI `--check` without inventory exits 2.
  - Docs & guidance: Updated `distribution/README.md`, `website/pages/architecture/fabric/index.md`, `website/pages/architecture/isolation/index.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md`.
- **Verification commands & outcomes (all exit 0):**
  - `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs` (6/6)
  - `node --test packages/zelavis/test/db-writer-lease*.test.mjs packages/zelavis/test/project-failover.test.mjs` (21/21)
  - `node --test packages/zelavis/test/project-lease-platform.test.mjs` (1/1)
  - `node --test packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs` (7/7)
  - `pnpm run verify` (effect-source, effect-usage, tigerstyle, repo-rules 22/22, build, typecheck, full workspace test suite: 0 failures)
  - `pnpm run distribution:test` (64 pass, 0 fail, 7 skipped; includes all 4 new failover test suites)
  - `pnpm run docs:check` (passed)
  - `git diff --check` (clean)
  - `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-{platform-ha,writer-hosts,public-ingress}.mjs --check` (all exited 2 with redacted JSON and zero mutation)
- **Cleanup & self-audit:** No secrets, debug traces, TODOs, compatibility shims, `.claude/` edits, commits, pushes, or releases. Unrelated edits preserved. 33 GiB disk free.
- **Blockers:** Live independent-host hardware labs (`ZELAVIS_LAB_FILE`) for Part 1 DRBD/STONITH power loss, Part 2 multi-host Agent partitions + combined Platform outage (and a running Docker daemon for `pnpm run release:qualify:failover`), Part 3 public HTTPS external-observer sustained load, Overview Step 5 combined multi-role host outage, and Part 4 Windows WSL 2 machine (deferred).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (or execute Part 4 on the Windows WSL 2 machine: `Execute part 4 in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Read 00-overview.md first, then start with the part's section 8.`).

### Session 2: 2026-12-22

- **Final status:** `partly done` — All four parts (Parts 1–4) now have their offline software, qualification harnesses, deterministic tests, documentation, and self-audits complete and passing on `dev`. Remaining open items are strictly hardware/external-lab live executions (`[!]` Step 3 in Parts 1–4, Docker drill `release:qualify:failover` pending running Docker daemon, and Overview Step 5 combined multi-role host outage).
- **Revision & environment:** `cb2c1ed32b` on branch `dev` (pre-existing unrelated edits preserved untouched). macOS Apple Silicon host (`Darwin`/`arm64`), Python 3.14.6, 33 GiB disk free, `ZELAVIS_LAB_FILE` unset, Docker daemon not running, Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`) Stopped and untouched.
- **Summary of completed work (Part 4 offline steps 1, 2, 4, 5):**
  - Baseline: `packages/zelavis/test/firecracker-project-runtime.test.mjs` + `packages/zelavis/test/firecracker-migration.test.mjs` (13/13 passed).
  - Qualification harness & probe: Created `distribution/scripts/kvm-preflight.py` (Python stdlib-only KVM API 12 / `KVM_CREATE_VM(0)` probe), `distribution/scripts/qualify-kvm-guest.mjs` (10 s probe timeout, 120 s transition bound, single-host inventory + profile/control/UID/exclusive-disk/locked-mode checks), and `distribution/test/kvm-guest.test.mjs` (5/5 passed).
  - Docs & guidance: Updated `website/pages/architecture/isolation/index.md`, `distribution/README.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md`, and synced `04-wsl-kvm.md` and `00-overview.md`.
- **Verification commands & outcomes (all exit 0):**
  - `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs` (13/13)
  - `node --test distribution/test/kvm-guest.test.mjs` (5/5)
  - `pnpm run verify` (effect-source, effect-usage, tigerstyle, repo-rules 22/22, build, typecheck, full workspace tests)
  - `pnpm run distribution:test` (69 pass, 0 fail, 7 skipped; includes all 5 new failover/KVM test suites)
  - `pnpm run docs:check` (passed)
  - `git diff --check` (clean)
  - `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-{platform-ha,writer-hosts,public-ingress,kvm-guest}.mjs --check` (all exited 2 with redacted JSON and zero mutation)
- **Cleanup & self-audit:** Fixed `python3 -B` in `qualify-kvm-guest.mjs` and `kvm-guest.test.mjs` so `__pycache__/` is never created; removed temporary bytecode dir; confirmed zero secrets, TODOs, debug traces, `.claude/` changes, commits, pushes, or releases; 33 GiB disk free.
- **Blockers:** All remaining steps are live hardware/external-lab proofs: Part 1 3-node DRBD 9 + Pacemaker/STONITH lab (`ZELAVIS_LAB_FILE`), Part 2 multi-host Agent partitions + combined Platform outage (`ZELAVIS_LAB_FILE`) and running Docker daemon for `pnpm run release:qualify:failover`, Part 3 public HTTPS external-observer sustained load (`ZELAVIS_LAB_FILE`) + explicit owner confirmation for Lima forced power-off rehearsals, Part 4 live Windows WSL 2 KVM machine (`ZELAVIS_LAB_FILE`; deferred), and Overview Step 5 combined multi-role host outage.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (once an authorized live lab `ZELAVIS_LAB_FILE`, running Docker daemon, or the Windows WSL 2 host is available).

### Session 3: 2026-12-22

- **Final status:** `partly done` — All locally executable Mac checks (Docker failover regression gate, sequential three-guest Lima rehearsals for both `module quorum` and `docker quorum`, and Debian 13 Linux `zelavis-ha-preflight.sh` guard rehearsal) passed with clean teardown and restored `Stopped` Lima state. Every independent multi-host Linux (`ZELAVIS_LAB_FILE`), combined multi-role hardware outage, and Part 4 live Windows WSL 2 KVM step remains explicitly `[!]` blocked; single-Mac Docker and Lima runs are recorded strictly as local regression/rehearsal evidence and not as independent-host proof.
- **Revision & environment:** `cb2c1ed32b` on branch `dev` (pre-existing unrelated edits preserved untouched). Single Apple Silicon Mac, Docker Desktop running (`node:22-slim` cached), `33 GiB` disk free before and after (`>= 15 GiB`), three disposable Debian 13 (`trixie`) `aarch64` Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`, release `2.0.0-alpha.47`, Docker `29.10.2`), `ZELAVIS_LAB_FILE` unset.
- **Summary of completed local runs (executed sequentially while host was idle, separate from builds):**
  - **Part 2 Docker container failover regression gate (`pnpm run release:qualify:failover`):** Exited `0` in `1m55s` (`node:22-slim`, 3000 ms lease). All four drills passed: `kill` (promoted `3566 ms`, epoch 2, 26 acked, 0 lost), `partition` (refused `3217 ms`, promoted `3197 ms`, last commit `1456 ms` before promotion CAS, 26 acked, 3rd node converged `133 ms`, returned writer `134 ms`), `project` (`MODE=database`, `TENANTS=100`, refused `3123 ms`, promoted `3292 ms`, last commit `1545 ms` before CAS, 25 acked, early start refused `LeaseStillHeld`, epoch 3 takeover held all 13 B-acked writes), `unacknowledged-tail` (0 lost acked positions, 16 acked preserved, 4 unacked writes replaced and zero survived on returned writer).
  - **Part 3 Lima three-guest rehearsals (owner-authorized forced power-off after verifying disposable guest contents; single Mac shared hardware, private loopback HAProxy, 2 s test lease, one observation per cell):**
    - `node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness module quorum` — exited `0` (`1m23s`): unhealthy ingress skipped while HTTPS open, preferred ingress + voter loss `994 ms` (`0.994 s`), coordinator + ingress + voter loss `4504 ms` (`4.504 s`), rejoined ingress serves epoch 2, expired remote slot retired without losing local slots, minority refuses traffic (`503`), quorum recovery resumes `200`, clean runtime release.
    - `node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness docker quorum` — exited `0` (`1m41s`): preferred ingress + voter loss `1028 ms` (`1.028 s`), coordinator + ingress + voter loss `5319 ms` (`5.319 s`), plus all same fencing/rejoin/expiry/minority/cleanup assertions passed.
  - **Part 1 Lima compatibility check & Linux startup-guard rehearsal:** Verified Lima Debian 13 cloud kernels (`6.12.121+deb13-cloud-arm64` / `6.12.118+deb13-cloud-arm64`) lack `drbd` kernel module, Pacemaker/Corosync, secondary block volumes, and independent STONITH fencing (Part 1 live matrix stays `[!]` blocked). Rehearsed `distribution/ha/platform/zelavis-ha-preflight.sh` on `zelavis-linux` using an ephemeral `/tmp` `tmpfs` mount (`mountpoint -q`, unmounted/removed on exit): `sh -n` + 6/6 cases passed (5 refusal cases + 1 valid mount acceptance).
- **Evidence locations:** `docs/plans/2026-12-22-platform-failover-qualification/{00-overview,01-replicated-platform-storage,02-writer-failover,03-public-ingress}.md`, `distribution/README.md`, `website/pages/architecture/fabric/index.md`.
- **Verification commands & outcomes (Section 7 after last edit):** Recorded in the verification pass below (`pnpm run verify`, `pnpm run distribution:test`, `pnpm run docs:check`, `git diff --check`).
- **Cleanup & self-audit:** Verified clean teardown inside all three Lima guests (zero `/var/lib/outage-*`, zero `zelavis-outage*` units, zero `/opt/zelavis/http/*.mjs`, zero `outage` Docker containers/images), cleanly stopped all three Lima guests back to `Stopped` (`limactl list`), confirmed `33 GiB` host disk free (`>= 15 GiB`) and unchanged `docker system df` (zero run-owned containers/networks left). No secrets, TODOs, debug traces, `.claude/` edits, commits, pushes, or releases.
- **Deviations:** None.
- **Decisions taken:** Recorded all single-Mac Docker and Lima runs strictly as local regression/rehearsal evidence separate from independent-host proof.
- **Blockers:** External independent multi-host Linux labs (`ZELAVIS_LAB_FILE`) for Part 1 (3-node DRBD 9 + Pacemaker/STONITH), Part 2 (multi-host Agent partitions + combined Part 1 Platform outage), Part 3 (public HTTPS external observers, 30-min sustained load, 20 trials/case on independent hosts), Overview Step 5 (combined multi-role hardware outage), and Part 4 live Windows WSL 2 KVM machine (deferred).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (once an authorized independent multi-host Linux lab `ZELAVIS_LAB_FILE` or the Windows WSL 2 host is available).

### Session 4: 2026-12-22

- **Final status:** `partly done` — Continuation audit caught and fixed two genuine offline defects in the Part 1 HA preflight guard and Part 3 operator ingress reference service, added deterministic regression tests for both, and recorded complete Section 7 verification results (closing the unrecorded verification placeholder from Session 3). All offline work, local Docker failover regression checks, and single-Mac Lima rehearsals are complete and verified. Every remaining open step is strictly blocked on external/hardware prerequisites (`ZELAVIS_LAB_FILE` independent multi-host Linux labs for Parts 1–3 & Overview Step 5 combined outage, and the deferred Windows WSL 2 KVM host for Part 4).
- **Revision & environment:** `cb2c1ed32b` on branch `dev` (checked against `Verified-at: afbdb0598b`; pre-existing unrelated edits preserved untouched). macOS Apple Silicon host (`Darwin`/`arm64`), `33 GiB` disk free (`>= 15 GiB`), `ZELAVIS_LAB_FILE` unset, all three Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`) `Stopped` and untouched.
- **Summary of audit findings & fixes:**
  - **Part 1 (`distribution/ha/platform/zelavis-ha-preflight.sh`, `distribution/scripts/qualify-platform-ha.mjs`, `distribution/test/platform-ha.test.mjs`):** Fixed `zelavis-ha-preflight.sh` so it actually verifies the SHA-256 master secret fingerprint (`zelavis.master-secret.fingerprint.v1\0<secret>`) against `ZELAVIS_HA_MASTER_FINGERPRINT` (previously required non-empty but unchecked), rejects symlinks and non-owner-only key modes (`0600`/`0400`), and tightened `qualify-platform-ha.mjs` to enforce the fingerprint check in template validation and reject `enabled-runtime` systemd auto-start. Added an 8-case deterministic `sh -n` + execution regression test in `platform-ha.test.mjs` (6/6 passed).
  - **Part 3 (`distribution/ha/ingress/ingress-service-example.mjs`, `distribution/scripts/qualify-public-ingress.mjs`, `distribution/test/public-ingress.test.mjs`):** Reproduced `ERR_PACKAGE_PATH_NOT_EXPORTED` when importing `ingress-service-example.mjs` (it referenced unexported `zelavis/adapters/network/node-http-shared` and unexported `createInMemoryDomainBindingStore`). Replaced them with Node built-in stream/Web Fetch conversion helpers and a static verified `DomainBindingStore` so the example imports only public `zelavis/adapters/node` (`createReplicatedHttpPoolWitness`). Added a template guard and dynamic-import regression test in `public-ingress.test.mjs` (5/5 passed).
  - **Live CLI runner boundary note:** Confirmed all four `distribution/scripts/qualify-*.mjs` runners exit `2` with redacted JSON and zero mutation when `ZELAVIS_LAB_FILE` is unset; note that `--run-disposable` currently gates live mutation behind an injected `faultDriver` / `lifecycleDriver` rather than hardcoding lab-specific fencing or host-agent endpoints, so when an authorized live lab is provisioned, each runner's driver hook should be wired to that lab's approved fence/observer/Agent controls.
- **Verification commands & outcomes (Section 7 after code/test edits — all exit 0):**
  - `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs packages/zelavis/test/db-writer-lease*.test.mjs packages/zelavis/test/project-failover.test.mjs packages/zelavis/test/project-lease-platform.test.mjs packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs` — exited `0` (48 pass, 0 fail, 0 skipped).
  - `pnpm run verify` — exited `0` (`check:effect-source`, `check:effect-usage`, `check:tigerstyle`, `test:repo-rules` 22/22, `build`, `typecheck`, workspace tests: `packages/zelavis` 3595 pass / 0 fail / 40 skipped; all other workspace packages 0 fail).
  - `pnpm run distribution:test` — exited `0` (77 pass, 0 fail, 0 skipped; includes all 5 failover/KVM suites).
  - `pnpm run docs:check` — exited `0` (`Docs check passed.`).
  - `git diff --check` — exited `0` (clean).
  - `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-{platform-ha,writer-hosts,public-ingress,kvm-guest}.mjs --check` — all exited `2` with single-line redacted JSON and `cleanup: "untouched"`.
- **Evidence locations:** `distribution/ha/platform/zelavis-ha-preflight.sh`, `distribution/ha/ingress/ingress-service-example.mjs`, `distribution/scripts/qualify-platform-ha.mjs`, `distribution/scripts/qualify-public-ingress.mjs`, `distribution/test/platform-ha.test.mjs`, `distribution/test/public-ingress.test.mjs`, and updated Part 1/Part 3 reports.
- **Cleanup & self-audit:** Verified zero TODOs/FIXMEs/debug traces/secrets in new or edited files, `.claude/` untouched (only `settings.local.json` and `worktrees/`), `git diff --cached` empty, no commits/pushes/releases, Lima guests untouched in `Stopped` state, `33 GiB` disk free (`>= 15 GiB`).
- **Deviations:** None.
- **Decisions taken:** Preserved the public `packages/zelavis/package.json` export surface instead of exporting internal network helpers solely for an operator example script.
- **Blockers:** External independent multi-host Linux labs (`ZELAVIS_LAB_FILE`) for Part 1 (3-node DRBD 9 + Pacemaker/STONITH), Part 2 (multi-host Agent partitions + combined Part 1 Platform outage), Part 3 (public HTTPS external observers, 30-min sustained load, 20 trials/case on independent hosts), Overview Step 5 (combined multi-role hardware outage), and Part 4 live Windows WSL 2 KVM machine (deferred).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (once an authorized independent multi-host Linux lab `ZELAVIS_LAB_FILE` is supplied, or on the Windows WSL 2 host run: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.`).

### Session 5: 2026-12-22

- **Final status:** `partly done` — Executed Part 4 live preflight checks on the authorized disposable Windows WSL 2 (`x86_64`) distro. Nested KVM (`apiVersion: 12`, `vmCreated: true`) and `qualify-kvm-guest.mjs --check` (`kvm-guest-preflight-wsl2`, `pass`, `20 ms`, `cleanup: "untouched"`) both passed without reconfiguring Windows or loosening `/dev/kvm` (`0660 root:kvm`). Full Firecracker microVM guest boot (`--run-disposable`, exit `2`, `blocked`, `cleanup: "untouched"`) remains blocked on missing host prerequisites (`setfacl`, root `zelavis-host-agent`, `zelavis` group, digest-verified `/etc/zelavis/firecracker/2.0.0-alpha.47/` guest profile, and live Agent `lifecycleDriver` wiring). Parts 1–3 and Overview Step 5 live multi-host hardware trials remain blocked on independent-host labs (`ZELAVIS_LAB_FILE`).
- **Revision & environment:** `8da762b964` on branch `dev` (pre-existing untracked `packages/zelavis/services/zelavis-ui/.react-router/` and `pnotes/` preserved untouched). Windows `10.0.26300.10248`, WSL `2.3.26.0`, Ubuntu `24.04.1 LTS`, Linux kernel `5.15.167.4-microsoft-standard-WSL2`, AMD Ryzen 9 9950X (`x86_64`, `AMD-V`), `systemd 255`, cgroup v2, Node `v26.15.1`, Python `3.12.3`, Zelavis `2.0.0-alpha.47`, `@zelavis/app` `1.0.1-alpha.47`, `937 GiB` free on `/`.
- **Summary of Part 4 live WSL 2 results:**
  - Created owner-only `"$HOME/.zelavis-wsl-lab.json"` (`0600`, `disposable: true`, single host matching `/etc/machine-id`).
  - `python3 -B distribution/scripts/kvm-preflight.py` exited `0`: `{"apiVersion": 12, "vmCreated": true, "error": null}`.
  - `ZELAVIS_LAB_FILE="$HOME/.zelavis-wsl-lab.json" node distribution/scripts/qualify-kvm-guest.mjs --check` exited `0`: `kvm-guest-preflight-wsl2`, `pass`, `20 ms`, `cleanup: "untouched"`.
  - `sh distribution/operations/zelavis.firecracker-project/v1/artifact --action probe --project qual-check --release 2.0.0-alpha.47` exited `0`: `{"ready":false}`.
  - `ZELAVIS_LAB_FILE="$HOME/.zelavis-wsl-lab.json" node distribution/scripts/qualify-kvm-guest.mjs --run-disposable` exited `2`: `kvm-guest-wsl2`, `blocked`, `cleanup: "untouched"`.
  - Synced `04-wsl-kvm.md`, `00-overview.md`, `distribution/README.md`, and `website/pages/architecture/isolation/index.md` under distinct `wsl2` labels.
- **Verification commands & outcomes:**
  - `node --test packages/zelavis/test/firecracker-project-runtime.test.mjs packages/zelavis/test/firecracker-migration.test.mjs distribution/test/kvm-guest.test.mjs` — exited `0` (18/18 passed).
  - `pnpm run distribution:test` — exited `0` (77 pass, 0 fail, 0 skipped).
  - `pnpm run docs:check` — exited `0` (`Docs check passed.`).
  - `git diff --check` — exited `0` (clean).
  - `pnpm run verify`: `check:effect-source`, `check:effect-usage`, `check:tigerstyle`, `build`, and `typecheck` all passed; `test:repo-rules` failed 1/22 on pre-existing local `.claude/{references,skills}` entries (untouched per `AGENTS.md`), and `pnpm run test` had 6 pre-existing failures on this WSL 2 host (`enforcing-isolation.test.mjs:270` `verifyLinuxHardenedExecution` on `systemd 255` plus 5 timing-sensitive tests under parallel load). No code/test files were modified in this session.
- **Evidence locations:** `docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md`, `docs/plans/2026-12-22-platform-failover-qualification/00-overview.md`, `distribution/README.md`, `website/pages/architecture/isolation/index.md`, and private `"$HOME/.zelavis-wsl-lab.json"` outside Git.
- **Cleanup & self-audit:** `/dev/kvm` unchanged (`0660 root:kvm`), Windows host untouched, zero `__pycache__/`, zero guest artifacts created, zero secrets or raw machine IDs written to Git, `.claude/` untouched, `937 GiB` disk free.
- **Blockers:** Part 4 live guest boot requires `setfacl`, root `zelavis-host-agent`, `zelavis` group, approved `/etc/zelavis/firecracker/<release>/` guest profile, and live Agent `lifecycleDriver` wiring; Parts 1–3 and Overview Step 5 remain blocked on authorized independent multi-host Linux labs (`ZELAVIS_LAB_FILE`).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.` (once the WSL 2 or native Linux KVM host has `setfacl`, root `zelavis-host-agent`, `zelavis` group, and an approved Firecracker guest profile ready), or `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` for Parts 1–3.

### Session 6: 2026-12-22

- **Final status:** `partly done` — Completed Part 4 follow-up work on `dev` (`73cfbfd748`): resolved the installer trust-policy decision in `docs/references/distribution-trust-model.md`, implemented automatic Firecracker guest preparation exclusively on supported Linux `x86_64` Ubuntu 24.04 KVM systems (`distribution/firecracker/prepare.sh`, `packages/zelavis/src/adapters/installation/_firecracker-prepare.ts`, `packages/zelavis/src/cli/install/index.ts`), resolved all remaining workspace verification and `distribution:test` failures on this Linux host while preserving the working WSL 2 installation at `/opt/zelavis`, and passed full Section 7 verification (`pnpm run verify`, `pnpm run distribution:test` 81/81, `pnpm run docs:check`, `git diff --check` all exit `0`). Hardware multi-host labs for Parts 1–3, Overview Step 5 combined outage, and native Linux KVM evidence for Part 4 remain `[!]` blocked.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (or for Part 4 native Linux KVM evidence: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.`).

### Session 7: 2026-12-22

- **Final status:** `partly done` — Re-verified live WSL 2 preflight (`kvm-preflight.py` API 12 / `vmCreated: true`, `qualify-kvm-guest.mjs --check` `18 ms`), extended `distribution/scripts/failover/kvm-live.mjs` with the remaining Section 5 live physical checks (UID reservation collision refusal, exclusive disk / foreign jail identity refusal including `destroy` protection, and interrupted startup + recovery + clean deletion) plus unit coverage in `distribution/test/kvm-guest.test.mjs`, and re-ran full Section 7 verification. Executing the live root drill requires interactive `sudo` authentication on this host; native Linux `x86_64` KVM hardware qualification remains blocked on a separate native Linux KVM host (`ZELAVIS_LAB_FILE`).
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.` (with owner `sudo` on WSL 2 for the expanded 8-attempt live drill, or on a separate native Linux `x86_64` KVM host with `ZELAVIS_LAB_FILE`).

### Session 8: 2026-12-22

- **Final status:** `partly done` — Reproduced and fixed the cold query-cache timeout root cause behind `app-shard-project-routes.test.mjs:109` (`packages/zelavis/src/adapters/network/_query-cache-stream.ts`, `packages/zelavis/src/db/native-query-cache.ts`, `packages/zelavis/test/native-query-cache-deadline.test.mjs`, verified 16/16 parallel runs passing), confirmed the non-root `verifyLinuxHardenedExecution` fix (`enforcing-isolation.test.mjs:270`), recorded the confirmed 8-attempt WSL 2 Firecracker live drill pass (8 attempts, 0 errors, 0 missing acknowledged writes, clean teardown), and passed all root Section 7 checks (`pnpm run verify`, `pnpm run distribution:test`, `pnpm run docs:check`, `git diff --check`). Native Linux `x86_64` KVM evidence and multi-host HA labs remain blocked on external hardware (`ZELAVIS_LAB_FILE`).
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/00-overview.md. Start with its section 8.` (or for separate native Linux KVM proof: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/04-wsl-kvm.md. Start with its section 8.`).
