# Route public HTTPS through redundant ingress under load

Job: Give one public hostname a redundant path to the replicated HTTP pool.

Date: 2026-12-22

Status: partly done

Verified-at: bb47a3589a

Part: 3 of 4. Read [00-overview.md](00-overview.md) first.

To start: `Execute the plan in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Start with its section 8.`

To continue: `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Start with its section 8.`

## Progress

- [x] 1. Establish the baseline (2026-12-22) — `node --test packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs` passed (7/7).
- [x] 2. Build and test the qualification path (2026-12-22) — `distribution/test/public-ingress.test.mjs` (5/5), Step 1 suite (7/7), and `--check` without inventory (exit 2) all passed.
- [!] 3. Run the live fault matrix — An authorized public test hostname, trusted certificates, redundant external routing with controllable failure, three physically independent Linux servers and external observers. The Lima and offline portions can run without those resources.
- [x] 4. Document the measured support boundary (2026-12-22) — Updated `website/pages/architecture/fabric/index.md`, `distribution/README.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md`; `pnpm run docs:check` passed.
- [x] 5. Self-audit (2026-12-22) — Audited diffs and untracked files; authorized local Lima three-guest rehearsals (`module quorum` and `docker quorum`) passed with clean teardown and restored `Stopped` state (Session 2), and `pnpm run verify`, `pnpm run distribution:test`, `pnpm run docs:check`, and `git diff --check` all exited 0. Step 3 external public HTTPS & independent-host fault matrix remains `[!]` blocked on `ZELAVIS_LAB_FILE`.

## 0. Summary and finish line

Give one public hostname a redundant path to the replicated HTTP pool. Measure outages from real external clients under continuous traffic with both Hardened Linux modules and Docker images.

- **In scope** — A deployable operator reference configuration, independent load balancer failure, public DNS and TLS, three failure domains, load and failover timing.
- **Out of scope** — Changing production DNS, buying infrastructure, automatic cloud enrollment, WebSocket migration, singleton failover and replaying unsafe requests.
- **Done means** — Public HTTPS continues through any one covered host or balancer loss, refuses unsafe responses on quorum loss and recovers after healing. Both worker modes have a reproducible timing distribution, capacity report and explicit pass or miss against the targets. Required tests and documentation pass section 7.
- **Reading of the job** — Close the hardware-qualification gaps left open after the Mac rehearsals of `1d5814727f` (external load balancer, Internet DNS, independent physical hosts, sustained traffic, replicated Platform storage, writer failover, and KVM). Separate software changes, rehearsals and live proof.
- **Sources and supplement** — Read `AGENTS.md`, the plan-writing skill, `.agents/skills/zelavis-core-platform/SKILL.md`, `docs/references/plan-writer.md` and the cited dev files. Follow the storage and isolation rules in `AGENTS.md` on `dev`. On dev the planning skill is called `zelavis-plan` and current website sources live in `website/pages/`.

## 1. Context packet

Ingress receives HTTPS and consults a witness for the active coordinator. A voter belongs to the etcd consensus group. The public front door is the redundant service clients dial.

- `docs/references/platform-and-app-service-boundary.md:456` says “Fabric alone controls placement, fencing, draining and scaling.” Keep the same placement rules for both modes.
- `website/pages/architecture/fabric/index.md:209–222,238–262` documents three mTLS voters, a permanent epoch, an expiring marker, reads before forwarding and returning a response, and `leaseMs` pinned at enrollment. Default 3000 ms. Existing grants may survive 60 seconds. Reserve spare capacity.
- `distribution/scripts/qualify-http-failover.mjs:9–25` selects module/docker and sqlite/quorum. `distribution/scripts/http-quorum-drill.mjs:60–85` binds `127.0.0.1:19445` and uses curl address overrides. Its `leaseMs: 2000` is a test setting. Those checks bypass public routing.
- `packages/zelavis/test/_http-failover-guest.mjs:64–80` uses `await witness.current()`. Mirror its semantics on a private readiness listener. `packages/zelavis/test/http-pool-witness.test.mjs:136,192` covers stale replies and allowed lease choices.

## 2. Design

1. Three independent Linux hosts each run one voter and one HTTPS ingress. At least two host coordinators with capacity for overlap. Preserve each identity and cluster lock. Use operator-managed redundancy in front, either a fault-tolerant layer 4 service or two load balancers with a tested failover IP. Test loss of the active frontend itself. DNS pointing to one machine is insufficient.
2. Keep the public TLS origin identical, private probes authenticated, SNI and CA checks enforced and control endpoints inaccessible publicly. A health check requires a bounded successful current-owner read and a serviceable listener. Probe failure, absent owner or changed epoch must withdraw that path. Health checks never replace per-response fencing. No transparent non-idempotent replay.
3. Exercise the real service composition independent of the test guest. Provide explicit start, readiness, drain, restart, certificate rotation and rollback steps. Check whether a shipped service entry exists. If embedding is still required, provide a runnable operator example composed from the supported runtime and document that scope. Do not silently advertise installer support.
4. Use a single monotonic observer timeline per client. Record last good, fault requested, confirmed fault, first verified replacement, ten consecutive successes and full redundancy restored. Include probe cadence, DNS answers, TLS timing, status distribution, owner changes, CPU, memory, disk latency, voter latency and worker startup. Avoid hiding retries or failed trials.

**Decision for the owner.** Retain 3 s default. Test 2 s only on separately enrolled, low-latency deployments. Prior false elections under CPU pressure disqualify an unconditional change. Optimize detection, readiness and spare capacity before reducing safety margins.

**External prerequisites.** An authorized public test hostname, trusted certificates, redundant external routing with controllable failure, three physically independent Linux servers and external observers. The Lima and offline portions can run without those resources.

**Removed behavior.** None planned. Keep established safe defaults. Remove any superseded internal path in place without compatibility aliases.

## 3. Contracts

Use the shared inventory. First three hosts serve the pool. For self-managed balancers use the next two as frontends, then two external observers on distinct networks. Require an operator-controlled test origin with validated HTTPS and real public DNS. No client-local proxy, hosts file override, `--resolve` or disabled TLS verification. **NEW** `distribution/ha/ingress/` includes a TCP forwarding template, private health policy and operator runbook. Return 204 only for a healthy private readiness probe and 503 for uncertainty. Expose neither owner metadata nor administrative endpoints publicly.

Matrix per worker mode and lease choice: zero-fault control, preferred ingress loss, coordinator plus voter loss, frontend loss, isolated live listener, two voters down, restored majority, healed old owner. Use separate runs per fault. Keep stable deployment identities within a trial. Attribute epoch and worker evidence via private logs correlated with request IDs. For two-voter loss assert zero stale successes and measure recovery only after majority is restored.

Apply [the shared harness contract](00-overview.md#3-contracts), including bounded execution, crash recovery and cleanup. The commands in section 4 are new internal qualification tools. No new public action is planned. If an operator-facing operation becomes necessary, define permission, schema, errors, persistence, HTTP, SDK, CLI and applicable dashboard behavior together before adding it.

## 4. Execution steps

Run checks from the target repository root.

### 1. Establish the baseline

**Files** — distribution/scripts/http-quorum-drill.mjs:60–85.

The existing suite covers a narrower failure model. Capture its current behavior before extending it. Trace the responsible owner and verify the cited entry points at this revision. Preserve a redacted failing case for each defect.

**Depends on** — None.

**Check** — `pnpm run build` then `node --test packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs`. Expect exit 0. Diagnose any existing failure before attributing it to the change.

### 2. Build and test the qualification path

**Files** — distribution/scripts/qualify-public-ingress.mjs (NEW), distribution/test/public-ingress.test.mjs (NEW), distribution/ha/ingress/ (NEW) and packages/zelavis/test/_http-failover-guest.mjs:64–80.

The current proof at `distribution/scripts/http-quorum-drill.mjs:60–85` does not establish this part’s finish line. Add external observer support with a separate healthy control and an independent fault trigger. Mirror the TLS health check from `distribution/scripts/http-quorum-drill.mjs:68–71` on a private port. Parameterize new runs at 3000 and 2000 ms. Keep the original three-guest harness reproducible and add explicit lease selection with tests if needed. Validate timing logic offline with out-of-order events and failed probes. Implement section 3 and the cases in section 5. Exercise invalid inventory and interruption without touching live targets. Import the runner from `../scripts/qualify-public-ingress.mjs` in the test.

**Depends on** — 1.

**Check** — `node --test distribution/test/public-ingress.test.mjs` then the step 1 suite. Expect exit 0 without a live lab. `node distribution/scripts/qualify-public-ingress.mjs --check` without inventory must return 2 with no mutation.

### 3. Run the live fault matrix

**Files** — distribution/scripts/qualify-public-ingress.mjs (NEW) and the private lab evidence directory.

Offline tests cannot establish actual recovery. First rehearse using only the three named Lima guests after checking their contents are disposable. Use the separate module and Docker commands from `distribution/README.md:580–587` only with confirmable permission to force those guests off. Check cleanup and restore each initial power state. Then exercise the full external matrix on independent machines. Send capped 10 Hz probes, both fresh and reused connections. Measure sustainable throughput, run 30 minutes at 60% of measured capacity with bursts to 85%, and at least 20 independent trials per single-failure case and mode at the default. Repeat for 2 s before recommending it. Record p50, p95, max, sample count and timeout count. Stop on any stale success or unplanned promotion. Cap individual recovery windows at 120 s. Confirm eventual cleanup of old grants.

**Depends on** — 2 and the prerequisites in section 2.

**Check** — With `ZELAVIS_LAB_FILE` supplied, run `node distribution/scripts/qualify-public-ingress.mjs --check` then `node distribution/scripts/qualify-public-ingress.mjs --run-disposable`. Expect exit 0, all section 5 live assertions, complete records and clean teardown.

### 4. Document the measured support boundary

**Files** — website/pages/architecture/fabric/index.md:209–262 and distribution/README.md:565.

Prior results apply only to their original environment. Add prerequisites, operational steps, rollback and a dated table of observed passes, misses and blocked cases. Never fill gaps using simulated timings.

**Depends on** — 2. Include available step 3 evidence.

**Check** — `pnpm run docs:check` exits 0. Compare every claim against the trial records.

### 5. Self-audit

**Files** — All changed and untracked files for this part.

Verify the finish line, all new test paths, cleanup and absence of secrets. Resolve defects, rerun verification and leave missing physical evidence explicitly blocked.

**Depends on** — All accessible work above.

**Check** — Section 7 passes after the final change. Record any unmet prerequisite and its impact under Execution report.

## 5. Tests

In `distribution/test/public-ingress.test.mjs` (NEW), run `node --test distribution/test/public-ingress.test.mjs` for deterministic cases and step 3 for live cases.

- Hold a delayed old-owner reply, switch epochs and assert the stale success never reaches either observer. Leave HTTPS open but remove local voter access. Confirm the unhealthy path is removed. Delay one health probe and verify timeout handling.
- Stop one ingress, one frontend and one coordinator in separate rounds. Confirm the public hostname and TLS chain remain valid. Include connection reset and silent drop. Send a uniquely tagged POST across a fault and prove the load balancer did not duplicate it.
- Partition two voters and observe refusal. Restore majority, rejoin the prior owner, wait beyond outstanding grants and verify no stale routing, leaked units or double authority. Run an overload control with no injected failures to detect false elections.
- Reject a mismatched lease, wrong cluster or CA, duplicate target or local-only observer. Test a stalled observer, resource ceiling and cleanup after interruption.

No dashboard change is planned. If a browser workflow changes, add Playwright coverage for success and refusal at the dashboard’s existing viewport sizes and run `pnpm run ci:ui`.

## 6. Docs and project notes

Update website/pages/architecture/fabric/index.md:209–262 and distribution/README.md:565. Document recovery order, exclusions and evidence needed to reproduce results. Keep `AGENTS.md` and `.agents/skills/zelavis-core-platform/SKILL.md` aligned for durable guidance. Preserve historical drill results and keep sensitive lab details out of Git. No other repository changes.

## 7. Verification

Proposed p95 targets at 3 s under the defined load are ≤2 s for ingress or frontend loss and ≤6 s for coordinator loss, measured from fault request through first verified replacement response. Also publish stable recovery and each probe failure. Count timeouts as misses. Any stale success, false election or missed target needs diagnosis and retest. These are engineering targets only.

Rerun all touched suites, then `pnpm run verify`, `pnpm run distribution:test` and `pnpm run docs:check` sequentially (`package.json:16,45,26`). If applicable run `pnpm run ci:ui` (`package.json:21`). Expect exit 0 for each. Run `git diff --check` and inspect new files. Keep builds separate from timed fault trials.

## 8. Instructions to the implementer

**Read Status and Progress before changing files.** Read section 1 and the [overview](00-overview.md), including its shared contracts and earlier reports. Compare `git rev-parse HEAD`, `git status --short` and `git diff --name-only afbdb0598b..HEAD`. Recheck changed citations and record adaptations. Work on `dev` and preserve unrelated edits. Never switch a dirty checkout or interfere with another agent. Follow current AGENTS.md. If the design no longer applies, record `needs replanning` with the concrete reason.

For `planned` set `in progress`. For `in progress` when asked to execute, first check modification times on the plan and step files. If changed in the last 15 minutes by another active session, report it and stop. For a continuation read all earlier entries, rerun the last completed check, reopen any failed step and inspect partial diffs before resuming. Keep verified work intact.

Work in order. Mark [~] and date before editing, then [x] with date and observed evidence immediately after a passing check. Reproduce defects first. Run new tests in their step. Fix routine failures and rerun. Use [!] only for an actual missing dependency, name it and continue all independent work. Add A1, A2, … only for newly discovered blocked work outside an existing step. No suppressions, test weakening, baseline growth, compatibility shims, generated edits, .claude changes, commits, pushes or releases. No external actions beyond the authorized disposable lab.

Self-audit all changes with `git diff`, `git diff --cached` and `git status --short` including reading untracked files. Match sections 1–5, inspect for secrets, debug traces, TODOs, unsafe cleanup and unrelated edits. Run section 7 again after the last edit. Leave no unaccounted [ ] or [~] before closing. A physical proof remains [!] until observed. Set status to `done` only if all pass, `partly done` for completed and blocked steps only, or `stopped at step <n>` if interrupted. Sync the overview table and status.

Append `### Session <n>: <date>` below without rewriting prior reports. Include final status, each step and result, commands with outcomes, evidence locations, cleanup, deviations and reasons, decisions taken for the user, blockers and added item numbers. Report actual limits to the user and supply the next continuation line.

## Execution report

### Session 1: 2026-12-22

- **Final status:** `partly done` (baseline, ingress templates, reference service, private readiness port & lease parameterization, runner, deterministic tests, docs, and self-audit passed; live Lima forced-power-off rehearsal and external public HTTPS fault matrix remain blocked).
- **Revision:** `cb2c1ed32b` on branch `dev`.
- **Steps & results:**
  - Step 1 (`[x]`): `node --test packages/zelavis/test/http-pool-witness.test.mjs packages/zelavis/test/http-replica-grants.test.mjs` exited 0 (7/7 passed).
  - Step 2 (`[x]`): Created `distribution/ha/ingress/` (`haproxy-public.cfg`, `ingress-service-example.mjs`, `README.md`), added optional private `readinessPort` support to `packages/zelavis/test/_http-failover-guest.mjs` and optional `leaseMs`/`readinessPort` parameterization to `distribution/scripts/http-quorum-drill.mjs` while keeping the original three-guest drill reproducible, and created `distribution/scripts/qualify-public-ingress.mjs` + `distribution/test/public-ingress.test.mjs` (5/5 passed). `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-public-ingress.mjs --check` exited 2 with redacted JSON and zero mutation.
  - Step 3 (`[!]`): Blocked — `ZELAVIS_LAB_FILE` unset; no authorized public test hostname, trusted TLS chain, redundant external load balancers, three physically independent Linux hosts, or external observers available. Local Lima guests (`zelavis-linux`, `zelavis-worker`, `zelavis-witness`) were Stopped and untouched (no explicit confirmation to force power off guests, and Docker daemon is not running).
  - Step 4 (`[x]`): Updated `website/pages/architecture/fabric/index.md`, `distribution/README.md`, `AGENTS.md`, and `.agents/skills/zelavis-core-platform/SKILL.md` preserving the historical single-Mac Lima numbers without simulating missing timings; `pnpm run docs:check` exited 0.
  - Step 5 (`[x]`): Full `pnpm run verify`, `pnpm run distribution:test` (64 pass, 0 fail, 7 skipped), `pnpm run docs:check`, and `git diff --check` all exited 0.
- **Evidence locations:** `distribution/ha/ingress/*`, `distribution/scripts/qualify-public-ingress.mjs`, `distribution/scripts/http-quorum-drill.mjs`, `packages/zelavis/test/_http-failover-guest.mjs`, `distribution/test/public-ingress.test.mjs`, `website/pages/architecture/fabric/index.md`, `distribution/README.md`.
- **Cleanup:** Clean; temporary TLS cert directories removed automatically; Lima guests left untouched in Stopped state; 33 GiB disk free.
- **Deviations:** None; retained the 3000 ms default lease and kept 2000 ms strictly opt-in for separately enrolled low-latency clusters.
- **Decisions taken:** Separated the private readiness listener (`readinessPort`) from the public HTTPS listener in both `ingress-service-example.mjs` and `_http-failover-guest.mjs` (opt-in) while enforcing `retries 0` in `haproxy-public.cfg` and `validatePublicIngressTemplates`.
- **Blockers:** Step 3 requires an operator-provided `ZELAVIS_LAB_FILE` with an authorized public HTTPS origin, external observers outside the serving set, redundant frontends, and three physically independent Linux hosts (and explicit owner confirmation before running forced-power-off Lima rehearsals).
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Start with its section 8.` (once the public HTTPS lab or Lima power-off permission is supplied).

### Session 2: 2026-12-22

- **Final status:** `partly done` (local three-guest Lima rehearsals for both `module quorum` and `docker quorum` passed sequentially while the Mac was idle, with clean teardown and guests restored to `Stopped`; Step 3 live public HTTPS external-observer sustained-load matrix on independent hosts remains `[!]` blocked on `ZELAVIS_LAB_FILE`).
- **Revision & environment:** `cb2c1ed32b` on branch `dev`. Single Apple Silicon Mac hosting three disposable Debian 13 (`trixie`) `aarch64` Lima guests (`zelavis-linux` `192.168.104.3`, `zelavis-worker` `192.168.104.4`, `zelavis-witness` `192.168.104.1`, distinct `/etc/machine-id`s, installed release `2.0.0-alpha.47`, Docker `29.10.2`, private loopback HAProxy, 2 s test lease, one observation per cell). Explicitly shared hardware — not independent-host proof.
- **Steps & results:**
  - Disposable verification: Started all three Lima guests and inspected home directories, `/opt/zelavis/releases`, `/var/lib`, active `zelavis*` units (none), machine IDs, and IPs to confirm disposable test contents before any forced power-off.
  - Lima rehearsal 1 (`node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness module quorum`): Exited `0` in `1m23s`.
    - `PASS unhealthy ingress skipped with its HTTPS listener still open`
    - Preferred ingress + voter loss (`witness -> primary`): **`994 ms`** (`0.994 s`, `200 primary`)
    - Coordinator + ingress + voter loss (`primary -> secondary`): **`4504 ms`** (`4.504 s`, `200 secondary`)
    - `PASS rejoined ingress serves successor at epoch 2`, `PASS retired the former remote slot without losing the two local slots`, `PASS minority refuses traffic`, `PASS traffic resumed after quorum recovery { node: 'secondary', epoch: 2, state: 'active' }`, `PASS both peers released their runtimes before Agent shutdown`.
  - Lima rehearsal 2 (`node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness docker quorum`): Exited `0` in `1m41s`.
    - `PASS unhealthy ingress skipped with its HTTPS listener still open`
    - Preferred ingress + voter loss (`witness -> primary`): **`1028 ms`** (`1.028 s`, `200 primary`)
    - Coordinator + ingress + voter loss (`primary -> secondary`): **`5319 ms`** (`5.319 s`, `200 secondary`)
    - `PASS rejoined ingress serves successor at epoch 2`, `PASS retired the former remote slot without losing the two local slots`, `PASS minority refuses traffic`, `PASS traffic resumed after quorum recovery { node: 'secondary', epoch: 2, state: 'active' }`, `PASS both peers released their runtimes before Agent shutdown`.
  - Step 3 external matrix (`[!]`): Remains blocked — `ZELAVIS_LAB_FILE` unset; no authorized public HTTPS hostname, trusted TLS chain, redundant external load balancers, three physically independent Linux hosts, or external observers available for 30-min sustained load and 20 trials/case.
  - Step 4 & Step 5 (`[x]`): Preserved historical baseline numbers and added the 2026-12-22 Lima rehearsal measurements to `distribution/README.md` and `website/pages/architecture/fabric/index.md`; reran Section 7 verification.
- **Evidence locations:** `distribution/scripts/qualify-http-failover.mjs`, `distribution/scripts/http-quorum-drill.mjs`, `distribution/README.md`, `website/pages/architecture/fabric/index.md`.
- **Cleanup:** Verified zero leftover `/var/lib/outage-*` dirs, `zelavis-outage*` systemd units, `/opt/zelavis/http/*.mjs` modules, or `outage` Docker containers/images across all three guests; cleanly stopped all three Lima guests (`limactl list` confirmed all three `Stopped`); host disk `33 GiB` free (`>= 15 GiB`) and `docker system df` unchanged.
- **Deviations:** None; kept builds strictly separate from timed fault trials and retained the 3000 ms default lease recommendation.
- **Decisions taken:** None.
- **Blockers:** Step 3 live public HTTPS external-observer fault matrix, 30-min sustained load, and 20 trials/case require an operator-supplied `ZELAVIS_LAB_FILE` with an authorized public HTTPS origin, trusted certificates, redundant external balancers, three physically independent Linux hosts, and external observers outside the serving set.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Start with its section 8.` (once the public HTTPS external-observer lab `ZELAVIS_LAB_FILE` is ready).

### Session 3: 2026-12-22

- **Final status:** `partly done` (repaired broken unexported package imports in `distribution/ha/ingress/ingress-service-example.mjs` discovered during continuation audit and verified all Section 7 suites; Step 3 live external public HTTPS & independent-host fault matrix remains `[!]` blocked on `ZELAVIS_LAB_FILE`).
- **Revision:** `cb2c1ed32b` on branch `dev`.
- **Steps & results:**
  - Step 2 & Step 5 defect fix (`[x]`): Continuation audit reproduced `ERR_PACKAGE_PATH_NOT_EXPORTED` when importing `distribution/ha/ingress/ingress-service-example.mjs` (it imported unexported `zelavis/adapters/network/node-http-shared` and unexported `createInMemoryDomainBindingStore` from `zelavis`). Replaced both with Node built-in stream/Web Fetch conversion helpers and a read-only `DomainBindingStore` implementation so the operator reference service imports only the public `zelavis/adapters/node` subpath (`createReplicatedHttpPoolWitness`); added a template guard in `distribution/scripts/qualify-public-ingress.mjs` rejecting internal `zelavis/adapters/network/` imports and added a dynamic-import regression assertion in `distribution/test/public-ingress.test.mjs` (5/5 passed).
  - Step 3 (`[!]`): Remains blocked — `ZELAVIS_LAB_FILE` unset; no authorized public HTTPS hostname, trusted TLS chain, redundant external load balancers, three physically independent Linux hosts, or external observers are available.
- **Verification commands & outcomes (all exit 0):**
  - `node --test distribution/test/public-ingress.test.mjs` (5/5 passed)
  - Touched core suites (`http-pool-witness`, `http-replica-grants`, etc.: 48/48 passed)
  - `pnpm run verify` (exit 0)
  - `pnpm run distribution:test` (77 pass, 0 fail, 0 skipped)
  - `pnpm run docs:check` (passed)
  - `git diff --check` (clean)
  - `ZELAVIS_LAB_FILE= node distribution/scripts/qualify-public-ingress.mjs --check` (exited 2 with redacted JSON and `cleanup: "untouched"`)
- **Evidence locations:** `distribution/ha/ingress/ingress-service-example.mjs`, `distribution/scripts/qualify-public-ingress.mjs`, `distribution/test/public-ingress.test.mjs`.
- **Cleanup:** Clean; temporary TLS directories removed automatically; Lima guests untouched in `Stopped` state; `33 GiB` disk free (`>= 15 GiB`).
- **Deviations:** None.
- **Decisions taken:** Kept `packages/zelavis/package.json` public export surface unchanged and made `ingress-service-example.mjs` self-contained over Node built-ins + `zelavis/adapters/node`.
- **Blockers:** Step 3 requires an operator-supplied `ZELAVIS_LAB_FILE` with an authorized public HTTPS origin, trusted certificates, redundant external balancers, three physically independent Linux hosts, and external observers outside the serving set.
- **Added items:** None.
- **Next continuation line:** `Continue the plan in docs/plans/2026-12-22-platform-failover-qualification/03-public-ingress.md. Start with its section 8.` (once the public HTTPS external-observer lab `ZELAVIS_LAB_FILE` is ready).
