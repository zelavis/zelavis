# Recover the App writer across machines

Job: Prove that a lease-guarded App changes writers safely when the machines lose contact.

Date: 2026-12-22

Status: planned

Verified-at: afbdb0598b

Part: 2 of 4. Read [00-overview.md](00-overview.md) first.

To start: `Execute the plan in .agents/plans/2026-12-22-platform-failover-qualification/02-writer-failover.md. Start with its section 8.`

To continue: `Continue the plan in .agents/plans/2026-12-22-platform-failover-qualification/02-writer-failover.md. Start with its section 8.`

## Progress

- [ ] 1. Establish the baseline
- [ ] 2. Build and test the qualification path
- [!] 3. Run the live fault matrix — A permissioned disposable multi-host lab with pinned Agent identities. The combined Platform outage also requires a verified part 1 profile. Run single-authority cases independently.
- [ ] 4. Document the measured support boundary
- [ ] 5. Self-audit

## 0. Summary and finish line

Prove that a lease-guarded App changes writers safely when the machines lose contact. Exercise the existing promotion path, repair any gaps and repeat with the Platform itself moving.

- **In scope** — Real Linux Agents, a real locked App, follower durability, placement reconciliation, writer restart, partitions and the interaction with part 1.
- **Out of scope** — Automatic promotion of remote shard copies, unguarded data, arbitrary Docker databases or an availability promise while the required follower is unavailable.
- **Done means** — After A → B → A, each acknowledged document is readable with its exact content, only the rightful writer can commit, epochs advance and Gateway placement converges. Demonstrate the same safety through a concurrent Platform outage. A refused write while synchronous durability is unavailable must be visible to the client. Required tests and documentation pass section 7.
- **Reading of the job** — Close the specific evidence gaps listed in `.agents/plans/2026-12-12-project-isolation.md:317–325`. Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `.agents/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

An epoch is a monotonically increasing ownership generation. The acknowledged head is the required replicated position per partition. The standby follows the log without serving as the placed Project.

- `AGENTS.md:978–1007` says “A replica cannot be promoted” for shard copies. Follow the separate lease-guarded Project path. “Never use route revocation to fence a writer or singleton.” (`AGENTS.md:814–815`)
- `packages/zelavis/src/platform/writer-lease-store.ts:9–39` supplies conditional lease records. `packages/zelavis/src/db/writer-lease.ts:157–230,272–284,345–380` renews, checks expiry and designation, compares the head and attempts one conditional replacement. Preserve `releaseOnClose: false` during standby handover.
- `packages/zelavis/test/project-failover.test.mjs:14–19,50–106,224–245` uses an actual Platform and remote Agent on one machine. Mirror `client.data("leased").documents.get("notes", id)` after each handoff. Inspect the 20 s test lease and loopback URLs before moving across hosts.
- `distribution/scripts/qualify-failover.mjs:25,206,256–268` already covers container faults and uncertain tails. Preserve `promoted.lostPositions === 0`.

## 2. Design

1. Keep one stable authenticated private Platform endpoint. Use distinct durable Agent identities and pinned TLS. Revalidate replacement grants against local high-water state. A Platform service address must never impersonate a lost Agent.
2. Allow authoritative release or expiry plus designation, all required durable positions and one winning CAS. Keep automatic data-loss overrides off. Verify the writer guard at commit, including paused work resuming after promotion. Audit clock source, skew and maximum in-flight commit duration. If fencing relies on an unbounded clock assumption, require positive host fencing before unsafe promotion and report the availability impact.
3. Require the promoted standby to retain ownership until its placed Project takes the next epoch. Fabric reconciles committed placement and rejects stale dispatch and old Gateway grants. Count time to resumed protected writes separately from election. No shortening writer TTL to match HTTP.
4. Keep a durable, independent record of attempted IDs and payload hashes, successful acknowledgments and ambiguous responses. Reconcile after restart, including during return of an old divergent tail. No blind write retries. A transient unreachable lease store must stop unsafe progress and recover without an unfenced second owner.

**Decision for the owner.** Extend the current writer protocol only where a failing test requires it. Test each supported SQLite and RocksDB configuration separately. Docker can transport the lab and host separate HTTP workers. It grants no database authority. Keep remote shards outside this claim.

**External prerequisites.** A permissioned disposable multi-host lab with pinned Agent identities. The combined Platform outage also requires a verified part 1 profile. Run single-authority cases independently.

**Removed behavior.** None planned. Keep established safe defaults. Remove any superseded internal path in place without compatibility aliases.

## 3. Contracts

Use the first three hosts as Agent A, Agent B and initial Platform C. Start with the existing local plus remote topology if required, then verify the Platform can move independently of the active Agent. Trace `ZELAVIS_PROJECT_LEASES_URL`, `NODE`, `STANDBY` and `TTL_MILLIS` under the same prefix at `packages/zelavis/test/project-failover.test.mjs:90–99`. Check remote-to-remote placement support and add the smallest internal wiring with regression tests if needed. No invented deployment flags.

Preserve `promoteFollower` inputs partition, owner, ttlMillis, followerHead, optional endpoint and successor. Omit allowDataLoss. Preserve `LeaseStillHeld`, `FollowerBehind`, `NotDesignatedStandby`, `NoWriterLease`, `StoreError` and `WriterFenced`. Verify existing API, SDK and CLI mappings including unauthorized access. Each trial records partition heads, owner and epoch before/after, lostPositions, placement epoch, Gateway recovery and first acknowledged new write. Redact data and grants.

Apply [the shared harness contract](00-overview.md#3-contracts), including bounded execution, crash recovery and cleanup. The commands in section 4 are new internal qualification tools. No new public action is planned. If an operator-facing operation becomes necessary, define permission, schema, errors, persistence, HTTP, SDK, CLI and applicable dashboard behavior together before adding it.

## 4. Execution steps

Run checks from the target repository root.

### 1. Establish the baseline

**Files** — packages/zelavis/test/project-failover.test.mjs:50–106.

The existing suite covers a narrower failure model. Capture its current behavior before extending it. Trace the responsible owner and verify the cited entry points at this revision. Preserve a redacted failing case for each defect.

**Depends on** — None.

**Check** — `pnpm run build` then `node --test packages/zelavis/test/project-failover.test.mjs packages/zelavis/test/db-writer-lease*.test.mjs`. Expect exit 0. Diagnose any existing failure before attributing it to the change.

### 2. Build and test the qualification path

**Files** — distribution/scripts/qualify-writer-hosts.mjs (NEW), distribution/test/writer-hosts.test.mjs (NEW), packages/zelavis/src/db/writer-lease.ts:198–230 and packages/zelavis/test/project-failover.test.mjs:224–245.

The current proof at `packages/zelavis/test/project-failover.test.mjs:50–106` does not establish this part’s finish line. Port the two-promotion fixture to authenticated remote Agents. Replace process discovery with run-scoped service identities. Use seeded tests for lease renewal racing expiry and a paused old write. Check every partition including ones whose first write lands during a partition. Trace follower acknowledgement through durable commit and renewal. Repair any reproducible issue at its actual authority boundary. Implement section 3 and the cases in section 5. Exercise invalid inventory and interruption without touching live targets. Import the runner from `../scripts/qualify-writer-hosts.mjs` in the test.

**Depends on** — 1.

**Check** — `node --test distribution/test/writer-hosts.test.mjs` then the step 1 suite. Expect exit 0 without a live lab. `node distribution/scripts/qualify-writer-hosts.mjs --check` without inventory must return 2 with no mutation.

### 3. Run the live fault matrix

**Files** — distribution/scripts/qualify-writer-hosts.mjs (NEW) and the private lab evidence directory.

Offline tests cannot establish actual recovery. First isolate the writer from lease authority while a client can still reach it. Then independently cut replication, stop a writer host, restore it as follower and repeat on the new writer. Inject an authority outage during promotion using part 1. Observe all renewals, CAS, placement, data, rejected old credentials and successful writes after the designated follower returns. Bound each convergence wait to 180 seconds.

**Depends on** — 2 and the prerequisites in section 2.

**Check** — With `ZELAVIS_LAB_FILE` supplied, run `node distribution/scripts/qualify-writer-hosts.mjs --check` then `node distribution/scripts/qualify-writer-hosts.mjs --run-disposable`. Expect exit 0, all section 5 live assertions, complete records and clean teardown.

### 4. Document the measured support boundary

**Files** — website/pages/architecture/fabric/index.md:207 and distribution/README.md:565.

Prior results apply only to their original environment. Add prerequisites, operational steps, rollback and a dated table of observed passes, misses and blocked cases. Never fill gaps using simulated timings.

**Depends on** — 2. Include available step 3 evidence.

**Check** — `pnpm run docs:check` exits 0. Compare every claim against the trial records.

### 5. Self-audit

**Files** — All changed and untracked files for this part.

Verify the finish line, all new test paths, cleanup and absence of secrets. Resolve defects, rerun verification and leave missing physical evidence explicitly blocked.

**Depends on** — All accessible work above.

**Check** — Section 7 passes after the final change. Record any unmet prerequisite and its impact under Execution report.

## 5. Tests

In `distribution/test/writer-hosts.test.mjs` (NEW), run `node --test distribution/test/writer-hosts.test.mjs` for deterministic cases and step 3 for live cases.

- Start a healthy designated standby, stream unique inserts, stop A, recover on B, restore A to the required heads, stop B and verify all IDs and no extra successful old-writer commits.
- Supply wrong designation, a lagging head, an expired grant, a stale epoch and a concurrent promotion. Assert the corresponding refusals and exactly one CAS winner when eligible. Freeze the old writer across lease expiry and try a fresh write upon resume.
- Keep the writer reachable but lose acknowledgement traffic. Check timeouts and unknown outcomes separately. Fail and restore the Platform during takeover, then verify the lease and placement high-water marks after restart. Run a second round without Docker on the actual Agents.
- Test access denial, waiter bounds and teardown under signal interruption. Check that logs exclude payloads and private keys.

No dashboard change is planned. If a browser workflow changes, add Playwright coverage for success and refusal at the dashboard’s existing viewport sizes and run `pnpm run ci:ui`.

## 6. Docs and project notes

Update website/pages/architecture/fabric/index.md:207 and distribution/README.md:565. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Also run `pnpm run release:qualify:failover` on an isolated Docker host (package.json:60). Existing container drills are a regression gate. Report physical-host proof separately.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report
