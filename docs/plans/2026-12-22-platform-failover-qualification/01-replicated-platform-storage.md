# Replicate Platform state and fence the former owner

Job: Keep one writable Platform when a Linux host fails.

Date: 2026-12-22

Status: partly done

Verified-at: bb47a3589a

Part: 1 of 4. Read [00-overview.md](00-overview.md) first.

To start: `Execute the plan in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Start with its section 8.`

To continue: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Start with its section 8.`

## Progress

- [x] 1. Establish the baseline (2026-12-22) — `pnpm run build` + `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs` passed (6/6).
- [x] 2. Build and test the qualification path (2026-12-22) — `distribution/test/failover-lab.test.mjs` (3/3), `distribution/test/platform-ha.test.mjs` (5/5), Step 1 suite (6/6), and `--check` without inventory (exit 2) all passed.
- [!] 3. Run the live fault matrix (including `2 -> 3` live cutover + Pacemaker adoption) — Three disposable Linux nodes with supported block replication, dedicated test volumes, a working independent fence per host and permission for power-loss tests. Local automated cutover/rollback proof passes (`packages/zelavis/test/platform-ha-cutover.test.mjs`); real DRBD 9 block-device cutover (`zelavis ha cutover --target <drbd-mount>`), zero-restart Pacemaker adoption out of maintenance mode, and power-loss STONITH trials remain blocked on independent 3-node hardware (`ZELAVIS_LAB_FILE`). Lima can rehearse only the cases its kernel and devices support.
- [x] 4. Document the measured support boundary (2026-12-22) — Updated `distribution/README.md`, `website/pages/architecture/fabric/index.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md`; `pnpm run docs:check` passed.
- [x] 5. Self-audit (2026-12-22) — Audited diffs and untracked files; `pnpm run verify`, `pnpm run distribution:test`, `pnpm run docs:check`, and `git diff --check` all exited 0. Step 3 remains `[!]` pending independent 3-node DRBD/STONITH lab.

## 0. Summary and finish line

Keep one writable Platform when a Linux host fails. Replicate the durable installation state under the existing local database APIs and test promotion, rejoin and disaster recovery.

- **In scope** — An optional operator-managed Linux HA profile, durable identity, services, System Store and authority state, fenced service orchestration and a repeatable qualification runner.
- **Out of scope** — Moving Project disks with the Platform, shared writable SQLite, an embedded consensus implementation or a mandatory dependency on cluster software.
- **Done means** — After each allowed single failure a surviving Platform authenticates existing users, opens the same services, retains all acknowledged authority changes and accepts a fresh conditional write. Two writable owners, lost acknowledgments, stale lease resurrection or bootstrap on empty storage fail the run. With insufficient proof of safety, service stays unavailable. Required tests and documentation pass section 7.
- **Reading of the job** — Close the hardware-qualification gaps left open after the Mac rehearsals of `1d5814727f` (external load balancer, Internet DNS, independent physical hosts, sustained traffic, replicated Platform storage, writer failover, and KVM). Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `docs/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

The System Store holds Platform control records. CAS means compare-and-set. Fencing requires positive exclusion of the old writer. A quorum is the minimum group that can make progress.

- `docs/references/platform-and-app-service-boundary.md:67–89` says “System Store is Platform OS persistence.” Check identity, secrets and backups together.
- `packages/zelavis/src/adapters/node.ts:339–359,391–408` opens `createLocalSqliteSystemStore({ filename: systemStoreFilename })`, chooses the master secret provider, and opens separate services and identity databases. Use the existing backup component inventory as a starting point.
- `packages/zelavis/src/system-store.ts:26–81` defines pagination, conditional create, update and delete. `packages/zelavis/src/adapters/storage/_sqlite-system-store.ts:53` sets `PRAGMA journal_mode = WAL`. Include all associated database files and verify actual flush behavior.
- `packages/zelavis/src/platform/writer-lease-store.ts:9–30` reads `zelavis.db.writer-leases` with a version containing updatedAt and value. Losing a committed lease can reauthorize an obsolete writer. `packages/zelavis/src/cli/agent.ts:277` also opens placement storage. Trace every process with write access.
- Mirror lifecycle and permission assertions in `packages/zelavis/test/adapters-system-store-permissions.test.mjs:11–59` and inspection redaction in `packages/zelavis/test/system-store-inspection.test.mjs:27`.

## 2. Design

1. Use three **diskful** Linux nodes with [DRBD 9](https://linbit.com/drbd-user-guide/drbd-guide-9_0-en/) protocol C, single primary, majority quorum and at least two current disk copies required for writes. Verify the installed version supports the redundancy threshold and loss-of-quorum behavior. Refuse a one-copy degraded writer. Confirm flush propagation through each backing device and SQLite synchronous settings under power loss.
2. Use Pacemaker/Corosync with [independent fencing](https://clusterlabs.org/projects/pacemaker/doc/3.0/Clusters_from_Scratch/html/fencing.html). Require quorum, verified exclusive demotion or successful out-of-band power fencing on unclean loss, an up-to-date replica, then promote, mount, validate installation ID and secrets, start all Platform writers, publish one stable private service address. Stop in reverse. Block local auto-start and accidental empty mount fallback. Disable automatic failback.
3. Keep the Platform identity stable and physical Agent identities, replay state, credentials and sockets node-local. Inventory installer paths, service accounts, exact releases, Project locks and frozen files, master secret provider, enrollment, service tokens and any local Project execution. Avoid co-locating unmanaged local writers. If necessary isolate Platform metadata from local Agent state first. Record which state is replicated, securely provisioned on eligible hosts or intentionally local.
4. Never promote on a timeout alone. Fail closed on ambiguous state, competing mounts, lost quorum, wrong key or an older epoch. Drain and fence every surviving authority consumer before offline restore. Verify a restored copy in isolation and reconcile fencing high-water marks before permitting reconnects. A backup alone cannot prove freshness.

**Decision for the owner.** An opt-in infrastructure profile reuses local transactions and handles the whole installation. This adds Linux cluster operations for HA sites. No changes to the single-node installer. An etcd key per System Store record would leave other databases and filesystem state uncovered. If safe replication cannot be demonstrated, keep this profile experimental and report the failed gate.

**External prerequisites.** Three disposable Linux nodes with supported block replication, dedicated test volumes, a working independent fence per host and permission for power-loss tests. Lima can rehearse only the cases its kernel and devices support.

**Removed behavior.** None planned. Keep established safe defaults. Remove any superseded internal path in place without compatibility aliases.

## 3. Contracts

Use the shared inventory, first three hosts as data nodes in order. **NEW** `distribution/ha/platform/` contains example resource definitions, service dependencies and a runbook with operator-supplied device IDs, release paths, stable address, protected state and fence mappings. Validate templates offline. No disk initialization, credential provisioning or cluster reconfiguration by the runner. Preflight checks installed policies and fence readiness. Exercise only pre-authorized failover operations. No new application schema. Record exclusive mount and owner history, last acknowledged revisions, recovery time and read-back results in test evidence.

Apply [the shared harness contract](00-overview.md#3-contracts), including bounded execution, crash recovery and cleanup. The commands in section 4 are new internal qualification tools. No new public action is planned. If an operator-facing operation becomes necessary, define permission, schema, errors, persistence, HTTP, SDK, CLI and applicable dashboard behavior together before adding it.

## 4. Execution steps

Run checks from the target repository root.

### 1. Establish the baseline

**Files** — packages/zelavis/src/adapters/node.ts:339–408.

The existing suite covers a narrower failure model. Capture its current behavior before extending it. Trace the responsible owner and verify the cited entry points at this revision. Preserve a redacted failing case for each defect.

**Depends on** — None.

**Check** — `pnpm run build` then `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs`. Expect exit 0. Diagnose any existing failure before attributing it to the change.

### 2. Build and test the qualification path

**Files** — distribution/scripts/qualify-platform-ha.mjs (NEW), distribution/test/platform-ha.test.mjs (NEW), distribution/ha/platform/ (NEW).

The current proof at `packages/zelavis/src/adapters/node.ts:339–408` does not establish this part’s finish line. Implement and test the shared lab helpers in overview section 3 first. Map each writable path to its owner in a table. Produce the cluster templates and validation fixture. Reproduce a missing mount and wrong installation ID. Verify service startup is refused before a fresh store can be created. Preserve the existing single-host startup path. Mirror the narrow qualification boundary in `distribution/scripts/qualify-http-failover.mjs:9–15`. Implement section 3 and the cases in section 5. Exercise invalid inventory and interruption without touching live targets. Import the runner from `../scripts/qualify-platform-ha.mjs` in the test.

**Depends on** — 1.

**Check** — `node --test distribution/test/platform-ha.test.mjs` then the step 1 suite. Expect exit 0 without a live lab. `node distribution/scripts/qualify-platform-ha.mjs --check` without inventory must return 2 with no mutation.

### 3. Run the live fault matrix

**Files** — distribution/scripts/qualify-platform-ha.mjs (NEW), packages/zelavis/src/cli/ha.ts, packages/zelavis/src/adapters/runtime/_node-platform-state-cutover.ts, and the private lab evidence directory.

Offline tests cannot establish actual recovery. Before the failover matrix, start from a running standalone Platform on Node 1 under continuous HTTP traffic, mount DRBD 9 Primary in Pacemaker maintenance mode, run `zelavis ha cutover --target <drbd-mount> --dry-run` then `zelavis ha cutover --target <drbd-mount>`, install `zelavis-platform-ha-guard.conf` and `systemctl disable zelavis.service`, and exit Pacemaker maintenance mode — confirming zero dropped HTTP requests, zero `zelavis.service` restart (unchanged host PID), intact Project custody, and automatic Pacemaker adoption of the live service. Then seed credentials, sealed service data, CAS revisions, a writer lease and placement. Observe writes independently. Trigger a planned switchover, then a primary power cut under load. Partition the old primary, lose a second node, heal and resync, interrupt recovery and drill an isolated backup restore. Confirm no overlap or regression and test new writes after recovery. Time out each transition at 180 seconds and record availability separately from correctness.

**Depends on** — 2 and the prerequisites in section 2.

**Check** — With `ZELAVIS_LAB_FILE` supplied, verify live `2 -> 3` cutover + Pacemaker adoption on Node 1 with zero dropped HTTP requests and zero service restart, then run `node distribution/scripts/qualify-platform-ha.mjs --check` and `node distribution/scripts/qualify-platform-ha.mjs --run-disposable`. Expect exit 0, all section 5 live assertions, complete records and clean teardown.

### 4. Document the measured support boundary

**Files** — distribution/README.md:565 and website/pages/architecture/fabric/index.md:207.

Prior results apply only to their original environment. Add prerequisites, operational steps, rollback and a dated table of observed passes, misses and blocked cases. Never fill gaps using simulated timings.

**Depends on** — 2. Include available step 3 evidence.

**Check** — `pnpm run docs:check` exits 0. Compare every claim against the trial records.

### 5. Self-audit

**Files** — All changed and untracked files for this part.

Verify the finish line, all new test paths, cleanup and absence of secrets. Resolve defects, rerun verification and leave missing physical evidence explicitly blocked.

**Depends on** — All accessible work above.

**Check** — Section 7 passes after the final change. Record any unmet prerequisite and its impact under Execution report.

## 5. Tests

In `distribution/test/platform-ha.test.mjs` (NEW), run `node --test distribution/test/platform-ha.test.mjs` for deterministic cases and step 3 for live cases.

- Seed a nonempty installation and one stale version, race two CAS operations during handoff, assert one winner, durable version ordering and rejection of the old delete.
- Arrange missing mount, lost secret, stale disk, fewer than two current replicas or a fence timeout. Attempt startup and assert zero writable instances and no owner bootstrap.
- Hold an old connection open, isolate the primary, restart the manager mid-transition and check exclusive access, fail-closed routing, authenticated recovery and unbroken lease history. Compare each acknowledged value with independent evidence, including service and identity data. Separate requests with unknown outcomes.
- Repeat on a clean installation with the profile disabled. Confirm existing startup and backups still work.

No dashboard change is planned. If a browser workflow changes, add Playwright coverage for success and refusal at the dashboard’s existing viewport sizes and run `pnpm run ci:ui`.

## 6. Docs and project notes

Update distribution/README.md:565 and website/pages/architecture/fabric/index.md:207. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Zero missing committed writes for tested faults and no dual primary. Publish measured recovery times separately for planned and unclean handoff. No HTTP lease target applies.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report

### Session 1: 2026-12-22

- **Final status:** `partly done` (all offline software, template, guard, test, documentation, and self-audit work passed; live physical-host step 3 remains blocked on external lab prerequisites).
- **Revision:** `cb2c1ed32b` on branch `dev` (checked against `Verified-at: afbdb0598b`; unrelated pre-existing working tree edits preserved untouched).
- **Steps & results:**
  - Step 1 (`[x]`): `pnpm run build` + `node --test packages/zelavis/test/adapters-system-store-permissions.test.mjs packages/zelavis/test/system-store-inspection.test.mjs` exited 0 (6/6 passed).
  - Step 2 (`[x]`): Created shared lab helper `distribution/scripts/failover/lab.mjs` + `distribution/test/failover-lab.test.mjs` (3/3 passed), operator templates/runbook in `distribution/ha/platform/` (`drbd-platform.res`, `pacemaker-platform.crm`, `zelavis-platform-ha-guard.conf`, `zelavis-ha-preflight.sh`, `README.md`), runner `distribution/scripts/qualify-platform-ha.mjs`, and suite `distribution/test/platform-ha.test.mjs` (5/5 passed). `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-platform-ha.mjs --check` exited 2 with redacted JSON and zero mutation.
  - Step 3 (`[!]`): Blocked — `ZELAVIS_LAB_FILE` unset; no three disposable diskful Linux nodes with DRBD 9, Pacemaker/Corosync, dedicated test volumes, and working independent out-of-band power fencing were available.
  - Step 4 (`[x]`): Updated `distribution/README.md`, `website/pages/architecture/fabric/index.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md` with recovery order, writable-path ownership, rollback/DR rules, and dated support table; `pnpm run docs:check` exited 0.
  - Step 5 (`[x]`): Audited all diffs and new files (zero secrets, zero TODOs, zero debug traces, `.claude/` untouched); `pnpm run verify`, `pnpm run distribution:test` (64 pass, 0 fail, 7 skipped), `pnpm run docs:check`, and `git diff --check` all exited 0.
- **Evidence locations:** `distribution/scripts/failover/lab.mjs`, `distribution/scripts/qualify-platform-ha.mjs`, `distribution/ha/platform/*`, `distribution/test/failover-lab.test.mjs`, `distribution/test/platform-ha.test.mjs`, `distribution/README.md`, `website/pages/architecture/fabric/index.md`.
- **Cleanup:** Clean; temporary test directories removed automatically; 33 GiB disk free (`>= 15 GiB`).
- **Deviations:** None; kept Platform HA strictly opt-in/experimental and left single-node installer and startup unchanged.
- **Decisions taken:** Placed the fail-closed HA startup preflight in `distribution/ha/platform/zelavis-ha-preflight.sh` + systemd drop-in `zelavis-platform-ha-guard.conf` and mirrored its exact checks in `verifyPlatformHaStartupGuard` so SQLite is never opened on an unmounted, empty, or mismatched volume.
- **Blockers:** Step 3 requires an operator-supplied `ZELAVIS_LAB_FILE` pointing to three disposable diskful Linux hosts with DRBD 9, Pacemaker/Corosync, dedicated volumes, and verified independent STONITH fencing.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Start with its section 8.` (once `ZELAVIS_LAB_FILE` for the 3-node DRBD/STONITH lab is ready).

### Session 2: 2026-12-22

- **Final status:** `partly done` (checked local Debian 13 Lima guest compatibility and rehearsed the Linux `zelavis-ha-preflight.sh` startup guard on `zelavis-linux`; Step 3 live DRBD 9 + Pacemaker/STONITH matrix remains `[!]` blocked on independent hardware).
- **Revision:** `cb2c1ed32b` on branch `dev`.
- **Steps & results:**
  - Step 3 (`[!]`): Verified all three disposable Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`) run Debian 13 (`trixie`) `aarch64` cloud kernels (`6.12.121+deb13-cloud-arm64` / `6.12.118+deb13-cloud-arm64`) with no `drbd` kernel module (`modinfo drbd` empty), no `pacemaker`/`corosync`/`drbdadm` packages, only a single 9 GiB root disk (`vda`) + 192 KiB cidata (`vdb`), and no independent out-of-band power fencing. Live DRBD 9 + Pacemaker/STONITH block-replication and power-loss trials therefore remain `[!]` blocked.
  - Lima-compatible Linux guard rehearsal (not a substitute for Step 3): Executed `distribution/ha/platform/zelavis-ha-preflight.sh` directly on `zelavis-linux` against an ephemeral `/tmp` `tmpfs` mount (`mountpoint -q`, unmounted and removed on `EXIT` trap; zero persistent guest modifications): `sh -n` syntax check passed and all 6 cases passed (refused unmounted directory, empty mounted volume, wrong installation ID, missing `system/zelavis.sqlite`, and missing master secret; accepted complete valid mounted volume).
- **Evidence locations:** `distribution/ha/platform/zelavis-ha-preflight.sh`, `distribution/README.md`, `website/pages/architecture/fabric/index.md`.
- **Cleanup:** Ephemeral tmpfs mount unmounted and temp dir removed inside `zelavis-linux`; all three Lima guests cleanly stopped and verified `Stopped` via `limactl list`; `33 GiB` disk free (`>= 15 GiB`).
- **Deviations:** None; did not modify Lima kernels, disks, or install cluster packages into unrelated/disposable VMs.
- **Decisions taken:** Kept Step 3 explicitly `[!]` blocked and recorded the Linux `zelavis-ha-preflight.sh` check separately as a single-host Lima guard rehearsal.
- **Blockers:** Step 3 requires an operator-supplied `ZELAVIS_LAB_FILE` pointing to three physically independent disposable diskful Linux hosts with DRBD 9, Pacemaker/Corosync, dedicated test volumes, and verified independent STONITH power fencing.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Start with its section 8.` (once `ZELAVIS_LAB_FILE` for the 3-node DRBD/STONITH lab is ready).

### Session 3: 2026-12-22

- **Final status:** `partly done` (repaired a real preflight gap discovered during continuation audit and verified all Section 7 suites; Step 3 live 3-node DRBD 9 + Pacemaker/STONITH matrix remains `[!]` blocked on `ZELAVIS_LAB_FILE`).
- **Revision:** `cb2c1ed32b` on branch `dev`.
- **Steps & results:**
  - Step 2 & Step 5 defect fix (`[x]`): Continuation audit found that `distribution/ha/platform/zelavis-ha-preflight.sh` required `ZELAVIS_HA_MASTER_FINGERPRINT` to be non-empty but never verified the master key file's SHA-256 fingerprint (`zelavis.master-secret.fingerprint.v1\0<secret>`), symlink status, or owner-only permissions (`0600`/`0400`). Updated `distribution/ha/platform/zelavis-ha-preflight.sh` to enforce regular non-symlink paths, owner-only permissions, minimum trimmed secret length, and exact SHA-256 fingerprint matching (`sha256sum` / `shasum -a 256` with fail-closed refusal if unavailable); tightened `validatePlatformHaTemplates` and `preflightPlatformHaLab` (`enabled-runtime` auto-start refusal) in `distribution/scripts/qualify-platform-ha.mjs`; added deterministic `sh -n` + 8-case execution test in `distribution/test/platform-ha.test.mjs` (6/6 passed).
  - Step 3 (`[!]`): Remains blocked — `ZELAVIS_LAB_FILE` unset; no three physically independent disposable diskful Linux nodes with DRBD 9, Pacemaker/Corosync, dedicated volumes, and verified independent STONITH power fencing are available.
- **Verification commands & outcomes (all exit 0):**
  - `node --test distribution/test/platform-ha.test.mjs` (6/6 passed)
  - Touched core suites (`adapters-system-store-permissions`, `system-store-inspection`, etc.: 48/48 passed)
  - `pnpm run verify` (exit 0; `repo-rules` 22/22, `packages/zelavis` 3595 pass / 0 fail)
  - `pnpm run distribution:test` (77 pass, 0 fail, 0 skipped)
  - `pnpm run docs:check` (passed)
  - `git diff --check` (clean)
  - `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-platform-ha.mjs --check` (exited 2 with redacted JSON and `cleanup: "untouched"`)
- **Evidence locations:** `distribution/ha/platform/zelavis-ha-preflight.sh`, `distribution/scripts/qualify-platform-ha.mjs`, `distribution/test/platform-ha.test.mjs`.
- **Cleanup:** Clean; temporary test directories removed automatically; Lima guests untouched in `Stopped` state; `33 GiB` disk free (`>= 15 GiB`).
- **Deviations:** None.
- **Decisions taken:** Used POSIX `ls -ld` mode matching (`-r--------` / `-rw-------`) and `printf 'zelavis.master-secret.fingerprint.v1\000%s'` with `sha256sum`/`shasum -a 256` fallback so `zelavis-ha-preflight.sh` stays portable across Debian Linux and macOS without non-standard dependencies.
- **Blockers:** Step 3 requires an operator-supplied `ZELAVIS_LAB_FILE` pointing to three physically independent disposable diskful Linux hosts with DRBD 9, Pacemaker/Corosync, dedicated test volumes, and verified independent STONITH power fencing.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/01-replicated-platform-storage.md. Start with its section 8.` (once `ZELAVIS_LAB_FILE` for the 3-node DRBD/STONITH lab is ready).
