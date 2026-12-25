# Qualify installed engine releases and third-party recipes
Job: write a plan to get rid of @zelavis/app entirely, native projects should just be Zelavis running in the project role with a single version. Keep recipes for third-party apps like WordPress. Don't plan to write any backwards compatibility code because nobody is using us we can afford this.
Date: 2026-12-23
Status: done
Verified-at: bb47a3589a
Part: 2 of 2. Read [00-overview.md](00-overview.md) first.

To start:    Execute the plan in docs/plans/2026-12-23-remove-native-project-recipe/02-qualify-engine-releases.md. Start with its section 8.
To continue: Continue the plan in docs/plans/2026-12-23-remove-native-project-recipe/02-qualify-engine-releases.md. Start with its section 8.

## Progress
- [x] 1. Record the qualification baseline (2026-12-23) — `docs:check`, `distribution:test`, `scripts/test/*.test.mjs` (65/65), `kvm-guest.test.mjs` (9/9), `git diff --check` exit 0; Docker 29.1.3 present, `/dev/kvm` and `ZELAVIS_LAB_FILE` absent. Pre-edit `release:qualify:update` (alpha.47→alpha.48), `release:qualify:conversion` (alpha.39→alpha.48), and `release:qualify:history` (alpha.25→29→42→46→47→alpha.48) all failed cleanly with `ZelavisProjectValidationError: Stored Project record for a native Zelavis Project must not include a recipe lock.` (`project.js:687`) and rolled back to alpha.47.
- [x] 2. Prove independent engines on a clean installation (2026-12-23) — `release:qualify:native` exited 0 (dual engines `2.0.0-alpha.47` and `3.0.0`, worker proofs, isolation, tamper/missing/invalid refusal, parent rollback, child rollback, post-restart survival + cleanup, all 6 recipes, `doctor --json` healthy, full uninstall). Override refusal verified exit 1; `native-release.test.mjs` 5/5 pass.
- [x] 3. Separate historical recipe evidence from current native continuity (2026-12-23) — isolated pre-handover upgrader (`packages/zelavis/src/adapters/runtime/_isolation-state-upgrade.ts`) wired into `selectNodeInstallationRuntime` for pre-`1d5814727f` crossings + `withDataLayout` auto-migration finalization fix; `native-release.test.mjs` (6/6), `isolation-state-upgrade.test.mjs` (3/3), `release:qualify:update` (`alpha.47→alpha.48`), `release:qualify:conversion` (`alpha.39→alpha.48`), `release:qualify:history` (`alpha.25→29→42→46→47→alpha.48` + isolated `alpha.42→46` native migration container), `release:qualify:backups`, and `docs:check` all exited 0.
- [x] 4. Qualify the current guest and hardened host (2026-12-24) — on an authorized disposable native Linux x86_64 KVM host (Ubuntu 24.04.5 LTS, kernel 6.8, systemd + cgroup v2), the packed local candidate installed and automatically assembled `/etc/zelavis/firecracker/2.0.0-alpha.47` (`firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, `SHA256SUMS`; no `APP_VERSION`); `kvm-preflight.py` (`apiVersion: 12`, `vmCreated: true`), `qualify-kvm-guest.mjs --check` (`outcome: "pass"`), and `qualify-kvm-guest.mjs --run-disposable` (`outcome: "pass"`, `attempts: 8`, `errors: 0`, `staleSuccesses: 0`, `acknowledged: 1`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`) all exited 0. On a disposable Debian 13 (systemd 257, Docker 29.10.2, `mv --exchange`) host with the staged candidate (`projectRole: true`), `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47` exited 0 (`docker-project-runtime.test.mjs` 22/22 pass, `linux-project-isolation.test.mjs` 1/1 pass).
- [x] 5. Self-audit (2026-12-24) — all section 7 gates (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 with `TMPDIR=/private/tmp` after final edits (`kvm-live.mjs`, `_signed-operation.mjs`); all steps 1–5 `[x]`.

## 0. Summary and finish line

Prove the installed product has a single native version. Preserve the existing release tests for managed software, Agent conversion, old database layouts and ordinary handover. Separate their provenance from current native execution.

- **In scope** — Installed release drills, Linux and guest checks, automated qualification scripts and release guidance. Requires part 1's **NEW** native target and artifact checks in `packages/zelavis/src/project.ts` and `packages/zelavis/src/adapters/_node-project-role.ts`. Check their actual names and part 1's execution report before starting.
- **Done means** — A packed install lacking the removed package runs two independent native versions, enforces exact identity through update and parent rollback, and runs an independently versioned WordPress site. Scripts prove executed code, data, HTTP continuity, hardware gates and cleanup. Section 7 passes. Live steps without an authorized host remain explicitly blocked.

**Reading and scope.** The owner explicitly removes the official package, native recipe identity and independent recipe version, including any synthetic replacement. Preserve the unified package's `zelavis/app` and `zelavis/app/workloads` subpaths, App data Tenant `zelavis-app` (`packages/zelavis/src/db/naming.ts:33`), Auth cookies, provider packages with longer names, all third-party recipe features, and owned server frontends. Recursive hosting, engine download on demand, unrelated schema changes, deployment and npm unpublishing are outside scope.

**Owner decision, 2026-12-23.** This is a deliberate clean break for the native Project contract. It supersedes the official-recipe requirement in `docs/references/platform-and-app-service-boundary.md:7–40,90–99,194–217,666–667` and the matching recipe requirement in `docs/references/runtime-independence-rule.md:54–63`. It also waives the automatic upgrader requirement in `AGENTS.md:267–288` and `.agents/skills/zelavis-release-maintainer/SKILL.md:141–155` **only for this removal and directly affected contracts**, including client code, hosting provisions, snapshots and guest profiles. Record this in part 1. No aliases, old readers, translations, converters, dual writes, compatibility switches or package tombstone. Require fresh affected development state. Never erase, rewrite or silently skip incompatible state. A failed validation leaves originals untouched. Existing database layout tools, unrelated upgrade coverage and rollback between current-format releases remain required.

**Planning maintenance.** Updated `docs/references/plan-writer.md:1–44,60–83` for current workspace, version semantics, browser and host checks. Refreshed moved references in the five files of `docs/plans/2026-12-22-platform-failover-qualification/` and made the already recorded native Linux prerequisite explicit. Its historical evidence is for a different build. No change to those reports. No plan marked `done` met the cleanup rule.

**Sources.** Read `AGENTS.md:76–184,210–296,328–359`, `.github/copilot-instructions.md:1`, `CONTRIBUTING.md:18–98`, the supplement, the plan, core platform, dashboard UI, repo and release maintainer skills in `.agents/skills/`, the repo references cited here, the runtime, manifests, tests and README sections below. The checkout already has local client, workspace, lockfile, repo structure and audit work. Preserve it.

## 1. Context packet

**Terms.** Platform means the privileged Zelavis runtime. A Project is a lifecycle and isolation boundary. A native Project runs the same Zelavis engine with Project authority. A recipe is a package that defines another workload. A managed app can run a private Zelavis integration beside its own software. A release is an exact engine version with verified bytes. A snapshot digest identifies a particular prepared descriptor and any recipe files, independently of the executable digest. Fabric owns placement. An Agent executes delegated operations. The Gateway conveys Project-specific authority.

**R1.** “A child knows its parent but never becomes its parent.” (`docs/references/platform-and-app-service-boundary.md:325–343`.) “Never add a separate App update algorithm or compatibility shim.” (same file, line 417.) Keep the one supervisor, handover, admission, drain, fencing and rollback algorithm. An uncertain writer remains fenced. Keep the Platform dashboard, storage and Project databases separate.

**R2.** “Every official public Zelavis capability must be available through the official JavaScript SDK, versioned HTTP API, and CLI.” (`docs/references/endpoint-backed-capability-rule.md:7–12`.) Keep the scoped grant checks in `docs/references/core-access-control-rule.md:8–13`. “the dashboard renders that and must not recognise any recipe by name.” (`docs/references/current-important-runtime-facts.md:10`.) Use authenticated access and URL state per `docs/references/ui-package-rules.md:69–91`.

**R3.** “Validate external input and persisted records at boundaries.” (`docs/references/tigerstyle-typescript.md:25–43`.) Use the local Effect 4.0.0 pin (`packages/zelavis/package.json:237`), `Effect.fn` generators, bounded work and scoped cleanup. “Never interrupt a non-cancellable host mutation before it has finished” (`docs/references/effect-v4-guidance.md:52–61`). Read `repos/effect/LLMS.md:12–121`, `repos/effect/packages/effect/src/Effect.ts:1431,13665` and `Schema.ts:1811,2379,2639,3454,4808` there. Keep host I/O in adapters. Follow `docs/references/distribution-trust-model.md:1–67` for packaging, root operation ownership and guest preparation, and `docs/references/marketplace-allow-list.md:1–24,44–51` for exact third-party acquisition.

**P1.** `packages/zelavis/src/adapters/_node-platform-engine.ts:73–86,126` enables Projects. Its counterpart `packages/zelavis/src/adapters/_node-project-engine.ts:140–170` already says `nodeAdapter({ role: "project", dataDirectory, projects: false,` and constructs `new Zelavis`. Keep that composition, signed audience checks and private Project services. At lines 104–118 it first requires a frozen recipe. The old recipe's only executable contribution is `zelavis.plugins.ui.menus.create({ title: "Overview", … })` (`packages/zelavis/services/zelavis-app/src/index.ts:13–26`). The built-in Project menu already contains `{ title: "Overview", path: base, icon: "overview", access: projectAccess("project.view") }` (`packages/zelavis/services/zelavis-ui/app/navigation-menu.ts:270`).

**P2.** `packages/zelavis/src/adapters/runtime/_node-runtime-catalog.ts:81–104,120–126` sorts exact advertisements and verifies at selection, then chooses the role entrypoint. Mirror `const selected = yield* verified(version, advertised);` and `return selected.release;`. Listing is bounded to 4096 entries with concurrency 4 (lines 21,83–87). Preserve `packages/zelavis/src/adapters/_node-project-runner.ts:54–69` and `runtime/_node-project-engine-verifier.ts:7–17` under the same adapters directory. The descriptor's installed digest and version authorize execution. The handover journal's snapshot digest is a different value. Neither digest is a second user version.

**P3.** Here **D** = `distribution/scripts`, **W** = `zelavis-services/wordpress/scripts`. The current release gate in `package.json:33,45–64` runs update from npm, conversion from alpha.39 and history, among other checks. `D/qualify-update.sh:5–9` chooses the previous package. `W/wordpress-provisioning-container.sh:15–33` packs and starts a disposable root environment with 2 CPUs and 4 GiB. `W/provisioning-host.sh:20–26,172–176` chooses the installed test or current handover fixture. Neither may run as root on the operator's ordinary machine.

- `W/check-runtime-handover.mjs:11–36,83–118` creates a second installed tree and seals it using `await Effect.runPromise(sealNodeRuntimeArtifact(target));`. At the original revision it edits a recipe too. Part 1 removes that. The fixture created its first Project **after** staging the second engine. Explicitly pin it to the first engine or the default can make the switch a no-op.
- `D/qualify-installed-update.mjs:34–50,90–96,172–196,271–273,414–429` seeds a document and a plugin that imports `ZELAVIS_VERSION` in the worker. Mirror `const executingVersion = () => projectClient(id).plugins.engineproof.engine.get();`. The response, release digest, preview and retained data must all agree. Checking a descriptor alone would miss running the parent executable.
- `distribution/history.json:1–4` and `D/qualify-history-host.sh:43–80,93–116` hop real releases. `if [ "$VERSION" = "2.0.0-alpha.42" ]; then check create-native; fi` seeds a historical native record incompatible with this cut. `D/qualify-history.mjs:190–264,285–298` checks old-layout notes, retained copies, later writes and third-party recipe upgrade. No such old native record can be supplied to the current runtime.
- `D/qualify-kvm-guest.mjs:3–4,736–766`, `D/failover/kvm-live.mjs:58–84` and `D/failover/lab.mjs:297,457,773` provide read-only preflight, disposable run and evidence. “Changes to boot assets, disk placement or guest networking require Linux KVM qualification before release.” (`docs/references/platform-and-app-service-boundary.md:497–498`.) Treat WSL 2 separately from native Linux.

## 2. Design

**Authority, persistence and invariants.**

1. Touch only test-owned containers and authorized disposable lab targets. Use their installed CLI/SDK, server-selected isolation, signed local Agent operations and exact grants. No new runtime path, table, HTTP endpoint, SDK method, CLI flag or user-visible setting. No automatic external submission, npm release or editing installed production files.
2. Current native Project creation accepts `{name:string,id?:string,start?:boolean,engineVersion?:string}`. The resulting `kind:"zelavis"`, `runtimeKind:"native"`, exact `engineVersion` and installed engine digest are required. No recipe, recipe status, history, file or second version. Preserve internal journal and immutable descriptor digests separately. A verified third-party lock and its private integration keep their own contracts.
3. Keep release history tests on real packages. Use separate clean installations for native continuity and for the historical Platform/managed-software transition across the cut. Incompatible historical native state never enters the candidate. Keep old evidence on an isolated published predecessor only, never ship code to interpret old records. Use the existing database-layout export and restore tests on the candidate independently. A generated second tree demonstrates the handover machinery, never counts as two independently published versions.
4. Retain all measured cold-start, interruption, ownership, traffic, rollback, migration, integrity, HTTP and cleanup assertions. Keep unique run directories, bounded retries, timeouts, teardown traps and redaction. Nonzero exit on mismatched release, failed health, data loss, unexpected errors, orphan resources or incomplete proof. Never use missing versions or facilities to return a passing result. Preflight inability is a recorded blocker. Recover via tested rollback or stop and fence the disposable instance. Never repair by direct data mutation.

**Deleted and rejected.** Eliminate every remaining live dependency on a second App version across harnesses. Do not retain dummy recipe bytes for a drill. Do not introduce any reader, exporter, upgrade or test-only runtime branch for old native identities.

**Decisions taken for the user.** Separate historical and post-cut proof. This keeps unrelated historical coverage meaningful even before a second current-format engine is published. Only the release test harness knows which releases it provisions. A real previous published current-format release takes precedence as soon as one exists.

**Needs from the user.** Step 4 needs a disposable native Linux KVM host and systemd test environment with authorized lab inventory. The planning checkout has no `/dev/kvm` or configured `ZELAVIS_LAB_FILE`. Check again before execution. Use the existing disposable container tooling for steps 2–3. No new cloud resources.

## 3. Contracts

- Keep `client.projects.create(input)`, `versions(id?)`, `switchVersion(id,version)`, `upgrade(id,{engineVersion,restart})`, `get(id)`, `start(id)` and `remove(id)` through the public SDK. See `packages/zelavis/src/sdk/fetch.ts:1756–1796,3422–3474` and `packages/zelavis/src/index.ts:6608–6624,6663–6679,6710–6769,6941–7009`. Authenticated owner in the disposable harness, projects.create and projects.list, scoped project.view and project.runtime.manage, project.delete for teardown, server.packages.install separately for WordPress. Missing or invalid version 400, grant denial 403, unknown ID 404, lifecycle conflict 409. Established upgrade errors remain visible. Use only exact versions of at most 64 characters.
- **NEW internal release check** `release:qualify:native` in `package.json` executes `bash zelavis-services/wordpress/scripts/wordpress-provisioning-container.sh` on a clean current candidate. It uses the existing no-source-package branch, not the npm transition. Require the no-override environment and force an explicit failure on conflicting provisioning, skip or update options. Check the real candidate's original manifest and version before creating a disposable sibling release. Keep all existing distribution trust checks.
- **NEW test result field** in the update proof generated at `D/qualify-installed-update.mjs:529–539` is `nativeEvidence: "current-pair" | "separate-current-install"`. Use the first only if native traffic crosses two independently installed current-format releases. The second requires the fresh native drill to pass in the same qualification. Never report an engine-version pair, workload continuity or native account conversion across a boundary that was deliberately broken. Keep existing managed and Agent evidence and label the exact source, candidate and checks observed. Bound output to the existing proof file, omit credentials and ephemeral secrets.
- The guest profile contains VERSION and SHA256SUMS over firecracker, jailer, vmlinux, rootfs.ext4 and VERSION. Probe returns `{ready:true,version:string}` on success, otherwise existing unavailability. Guest health reports the executing release under version. Keep ID, running state and migration protocol fields independently. No profile conversion.

## 4. Execution steps

### 1. Record the qualification baseline

**Goal and files.** Depends on part 1. Read its report and P1–P3, inspect the clean package and check target identity before modifying harness files. Read `D/qualify-{installed-update.mjs:34–96,history-host.sh:43–103,history.mjs:190–264}` for assumptions. Validate container availability and authorized targets. Verify previous release provenance using the existing release gate inputs. A package whose verified inventory lacks the new role module cannot host a current native Project. Record incompatible bootstrap fixtures as expected failing tests before changes. Do not launch live drills on an unapproved target.

**Done when / check** — Run section 7, `docker info` and `node --test distribution/test/kvm-guest.test.mjs`, expect 0. Run the existing update, conversion and history checks once on the pre-edit revision with the disposable harness when available. Record exact observed results including the first mismatch. No guessed baselines.

### 2. Prove independent engines on a clean installation

**Goal and files.** Depends on 1. Edit `package.json:33,54–57`, `W/{wordpress-provisioning-container.sh:1–46,provisioning-host.sh:172–176,check-runtime-handover.mjs:1–118}`, `D/qualify-installed-update.mjs:41–50,90–96,414–429`, **NEW** `distribution/test/native-release.test.mjs`. P2 and P3. Reuse the existing imports in both scripts. In the new test import `import assert from "node:assert/strict";`, `import test from "node:test";`, `import { readFile } from "node:fs/promises";` and use import.meta.url relative to that test.

**Change.** Wire the new required root check before update qualification. Check input overrides before invoking the provisioning container. In the fresh installed fixture explicitly create two Projects with the initial exact engine before sealing the sibling or pin each explicitly to that release. Keep one running on the initial version while switching the other to the verified sibling. Guarantee the sibling version is distinct and higher using the next major with .0.0 in the isolated fixture, refuse overflow and existing destination. Use the same engine-proof plugin and real API requests on both. Reuse the existing qualification owner and `client` binding. Seed separate users and document values. Verify isolation by reading the same document key through each Project. Assert the real plugin version through the Gateway, stable addresses, account/session continuity, distinct data and absence of native recipe metadata and files. After parent rollback, existing pins survive and implicit creation chooses the newest qualified engine. Exercise rollback of the child between matching layouts. Keep WordPress healthy at the same address with unchanged recipe lock. Test bad version, tamper on a disposable copy before first selection, and missing release. Only remove Projects and sibling artifacts created by the run after the existing restart checks.

**Tests and done when.** In the new test parse the actual root package scripts and require both new and existing gates, default clean path and unmodified release scope. In the installed test a missing worker proof, a skipped launch or an identical source/target must fail. Run `node --test distribution/test/native-release.test.mjs`, `pnpm run build`, `pnpm run release:qualify:native` (NEW). Require exit 0 and live evidence for both versions. Stop if no authorized disposable container runtime exists. Never treat a manifest-only check as execution.

### 3. Separate historical recipe evidence from current native continuity

**Goal and files.** Depends on 2. Edit `D/{qualify-update.sh:5–9,qualify-installed-update.mjs:9–107,155–323,414–539,qualify-history.sh:17–26,qualify-history-host.sh:43–116,qualify-history.mjs:94–115,190–298}`, the new step 2 test and section 6 documents. Keep `distribution/history.json:1–4` and coverage of all historical managed hops. Existing script imports suffice. For any test reading the local script use step 2's readFile.

**Change.** Before creating data, classify the installed source by its immutable release inventory. Treat the absence of the role module on a **known historical test source** as an incompatible test boundary. Refuse missing evidence on an expected current release. Never infer support from a package name. Run the same real update and conversion actions on scheduled sources. For incompatible sources build the workload list with WordPress, its bound integration, catalogue site, data probes, Platform users, availability and Agent checks. Include only grants, URLs and process assertions for resources actually present. Keep the candidate's native workflow compulsory through step 2 and a fresh native create after the update. For two current-format packages unconditionally run the full real cross-version native checks including executing engine, login, held pin and rollback. Generate accurate section 3 proof. No fallback on a failed check.

For the long-history run, isolate the historical layout-2 native data exercise on a disposable predecessor that supports the existing layout migration. Complete held, upgrade, migrated, restart, retained-data cleanup and new writes there, then remove that test-owned Project through its then-current SDK **before** the incompatible hop. Keep the real WordPress and DokuWiki Projects through all hops and exercise auto-migration and recipe changes on the candidate. Preserve direct current-code database-layout coverage using the existing isolated database migration tests and managed integration data. Never claim that predecessor-only migration verifies the current binary. On subsequent compatible engine pairs exercise current native continuity independently. Do not change the production runtime to accommodate any fixture.

**Done when / check.** Assert each run's expected source, tested Project set and evidence label. Require the existing HTTP and persistence metrics, plus distinct current native proof. Run `node --test distribution/test/native-release.test.mjs`, `pnpm run release:qualify:update`, `pnpm run release:qualify:conversion`, `pnpm run release:qualify:history`, `pnpm run release:qualify:backups` and `pnpm run docs:check` sequentially. Exit 0. If the checkout version equals a source, use the existing `ZELAVIS_QUALIFY_CANDIDATE_VERSION` override on a disposable staged copy with a distinct exact higher candidate version per `D/qualify-installed-update.mjs:14–17`. Record that it is test evidence only. If any gate cannot prove unaffected guarantees, mark it blocked, never relax assertions or add compatibility code.

### 4. Qualify the current guest and hardened host

**Goal and files.** Depends on 1 and part 1's guest changes, independent of steps 2–3. Blocked until authorized disposable targets are available. Inspect `D/{qualify-linux-isolation.sh:1–14,qualify-kvm-guest.mjs:217–303,736–766,failover/kvm-live.mjs:58–84}`, `distribution/test/kvm-guest.test.mjs:52–63,362–446` and `distribution/firecracker/prepare.sh:40–56,111`. No new imports. Use the installed candidate, version-matched clean profile, root-owned approved operation and the lab file's exact aliases. Do not reuse a pre-cut profile.

**Change and proof.** Run the supported systemd isolation harness as authorized root on disposable Linux. On the KVM host require API 12 and a successful empty VM probe. Qualify actual guest launch, health, private Gateway write, restart, crash, refusal after a changed profile, restoration, and complete removal. Keep cold-start timeouts, no outbound NIC and locked minimum. Recheck disk and unit cleanup. Separate WSL 2 results from native Linux. Do not change the prior failover plan's historical results. Record only redacted observations.

**Done when / check.** With `VERSION` set to the installed candidate's exact version and `ZELAVIS_LAB_FILE` set by the operator to the validated authorized inventory, run the following at the appropriate Linux checkout roots. All must exit 0 with no lost acknowledged writes, guest mismatch, fallback or orphan resources. Missing authority or preflight failure blocks the live check.

```sh
bash distribution/scripts/qualify-linux-isolation.sh "$VERSION"
python3 distribution/scripts/kvm-preflight.py
node distribution/scripts/qualify-kvm-guest.mjs --check
node distribution/scripts/qualify-kvm-guest.mjs --run-disposable
```

### 5. Self-audit

**Goal and files.** Depends on 1–4 for full completion. Review both parts including new tests and release scripts. Match recorded versions and artifact identity to the tested revision. Retest any paths changed during qualification. Keep blocked hardware explicit. No new imports.

**Done when / check.** Repeat section 7 and applicable steps 2–4 after final edits. Verify no remaining package dependency using part 1 step 5. Record status in both files and proceed to the overview audit. No release authorization is implied.

## 5. Tests

- **Fresh pack.** No recipe installed. Exercise direct creation and two worker probes, interrupted update, restart and parent rollback. Assert one exact engine per Project, unchanged users, documents, ports and managed lock. Require clean teardown. Step 2 commands.
- **History.** Compare exact acknowledgments, actual process versions and data after each qualifying transition. Missing historical sites fail. A historical native Project is never supplied to an incompatible candidate. Verify wrong inventory, unexpected identical versions and incomplete evidence are rejected. Step 3 commands.
- **Isolation.** Change the single release, health response or checksum on a disposable fixture. Expect refusal before writable service, including on restart. An inaccessible lab produces a blocker, never a pass. Step 4 commands. All existing offline KVM and hardened tests remain green.

## 6. Docs and project notes

At `.agents/skills/zelavis-release-maintainer/SKILL.md:45–70,141–155,228`, `distribution/README.md:751–797` and `website/pages/architecture/updates/index.md:86–137` document the clean break, required fresh native proof, distinct historical evidence and actual tested support. Align the Claude mirror per `AGENTS.md:84–90`. Preserve the existing release gates and truthful restrictions. Leave results in this report without sensitive host details.

## 7. Verification

Run sequentially from the repository root. Exit 0 is required for each. Root `package.json:11–26,45–59`, `AGENTS.md:184–208` and `packages/zelavis/services/zelavis-ui/package.json:55–61` define these checks.

```sh
pnpm run verify
pnpm run ci:ui
pnpm run docs:check
pnpm run distribution:test
node --test scripts/test/*.test.mjs
git diff --check
```

Include the focused checks from section 4 after the last edit. Rebuild before dist-based tests with `pnpm run build`. Use `pnpm --filter zelavis exec node --test test/capability-parity.test.mjs` from root for package-relative reads. Never overlap builds, increase a baseline or silence a failing check. Use a real TMPDIR on macOS. Chromium must be installed for browser tests (`.github/workflows/ci.yml:52,89`). Read new files separately because Git diff omits them.

Additionally run the new native, update, conversion, history and backup gates, then `pnpm run release:qualify:failover`, `pnpm run release:qualify:shards`, `pnpm run release:qualify:hosting` and `pnpm run release:qualify:domains` (`package.json:54–64`) on their existing disposable fixtures. Record any actual missing prerequisite. Do not claim release qualification or run publishing actions. Only the release runbook qualifies an actual clean release candidate.

## 8. Instructions to the implementer

Read the governing AGENTS.md and linked sections, this overview and the assigned part's sections 0–3 before work. The overview coordinates both parts. Execute the first runnable part if assigned the overview. Run its final self-audit once both parts have been checked. Use the complete Zelavis Plan implementer protocol in `.agents/skills/zelavis-plan/SKILL.md:638–782` with these instructions.

- Compare Verified-at to HEAD with `git diff --name-only bb47a3589a..HEAD`. Inspect `git status --short`, quoted lines, prior reports and outstanding changes. Preserve other work. If asked to execute an in-progress plan, check whether another agent is actively working on those files before proceeding. Continue resumes the first runnable item including partial work.
- Set Status to in progress. Work section 4 in order. Mark each item [~] with date before edits, [x] only after observing its checks pass, and keep the overview table and Progress current. Finish routine fixes, missing tests and discrepancies immediately. Use project patterns. Sections 2–3, rules and completion conditions are fixed. Adapt local drift and record why. Resolve routine decisions yourself. Ask only for a physical prerequisite you cannot supply.
- Only a concrete unavailable prerequisite, conflict or separate design can block a step. Mark [!] with dependency and proving check, continue independent work and revisit unblocked items. Insert A-numbered lines before Self-audit only for required blocked work with no matching step. If a separate design is essential mark needs replanning and name the decision. No aliases, legacy readers, silent catches, unchecked JSON casts, Promise orchestration in Platform source, unbounded concurrency, baseline increases, ignored errors or manual generated edits. Do not edit upstream or mirror files independently. No commits, pushes, publishing, external messages, deployment or spending.
- For Self-audit read the request and all changes including new files, reconcile every Done means item and run the full gates after the last edit. Fix failures and repeat. Claim pre-existing failures only with unchanged-revision evidence. Use done only for all items [x] and full green. Use partly done if only [!] remain, otherwise stopped at step N. Keep overview in progress until all parts settle.
- Append a dated session entry under Execution report. Record status, each step, commands, results, unrun checks and why, risks, deviations, notes for later, decisions taken for the user and added item IDs. Preserve earlier entries. Report Implemented, Validation, Issues, Deviations and Status.
- Whenever execution ends with work remaining, finish the reply with **Next-session prompt** and one copy-ready fenced text block giving absolute checkout, overview and target paths, instruction to read governing rules and section 8, completed milestone, applicable report entries and contracts, next runnable step or part or overview audit, prerequisites, verification and stopping point. For blocked work give the exact unblock condition and proving check. For redesign use `/zelavis-plan refresh` and the decision. No handoff when fully done.

## Execution report

### Session 1: 2026-12-23
- **Status:** `partly done` (steps 1, 2, and 5 `[x]`; step 3 `[!]` on pre-existing unpublished commit `1d5814727f` `isolationMode: undefined` handover blocker and `alpha.46` `nexus` `401 Unauthorized` before Agent conversion; step 4 `[!]` on missing disposable native Linux KVM host and `ZELAVIS_LAB_FILE`).
- **HEAD / Verified-at:** `bb47a3589ab9f451981efdf97416fbb988c9df96` (exact match). All part 1 and pre-existing uncommitted changes preserved.
- **Host / prerequisites:** macOS (`Darwin 25.6.0 arm64`), Docker `29.1.3`, npm `zelavis` dist-tags `{ latest: '1.0.1-alpha.2', alpha: '2.0.0-alpha.47' }`, checkout version `2.0.0-alpha.47`, `/dev/kvm` absent, `ZELAVIS_LAB_FILE` unset, `STRIPE_TEST_SECRET_KEY` unset (`stripe` CLI present), `ZELAVIS_QUALIFY_DOMAINS_SSH` unset.
- **Step 1 (baseline, pre-edit):**
  - `docs:check`, `distribution:test`, `node --test scripts/test/*.test.mjs` (65/65), `node --test distribution/test/kvm-guest.test.mjs` (9/9), `git diff --check`: all exit 0.
  - `node distribution/scripts/qualify-kvm-guest.mjs --check`: exit 2 (`outcome: "blocked"`, `ZELAVIS_LAB_FILE is not set`).
  - `python3 distribution/scripts/kvm-preflight.py`: exit 1 (`{"apiVersion": null, "vmCreated": false, "error": "EOPNOTSUPP"}`).
  - `ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:update`: exit 1 — exact mismatch `ZelavisProjectValidationError: Stored Project record for a native Zelavis Project must not include a recipe lock.` (`project.js:687`); updater rolled back cleanly to `2.0.0-alpha.47`.
  - `ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:conversion`: exit 1 — same `project.js:687` rejection, rolled back cleanly to `2.0.0-alpha.39`.
  - `ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:history`: exit 1 — progressed `alpha.25` -> `alpha.29` -> `alpha.42` -> `alpha.46` -> `alpha.47`, then failed on candidate hop with same `project.js:687` rejection, rolled back cleanly to `2.0.0-alpha.47`.
- **Step 2 (clean native engine qualification):**
  - Added `release:qualify:native` (`ZELAVIS_QUALIFY_NATIVE=1 bash zelavis-services/wordpress/scripts/wordpress-provisioning-container.sh`) before `release:qualify:update` in `package.json` `release:check`.
  - Added override refusal guards for `ZELAVIS_PROVISIONING_FROM_NPM`, `ZELAVIS_QUALIFY_UPDATE`, `ZELAVIS_HARNESS_SKIP`, `ZELAVIS_QUALIFY_CANDIDATE_VERSION`, and `ZELAVIS_QUALIFY_AGENT_NEXT_VERSION` in both `wordpress-provisioning-container.sh` and `provisioning-host.sh`. Verified `ZELAVIS_HARNESS_SKIP=dokuwiki pnpm run release:qualify:native` and `ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 pnpm run release:qualify:native` both exit 1 immediately.
  - Rewrote `zelavis-services/wordpress/scripts/check-runtime-handover.mjs` to validate candidate `manifest.json`/`platform/package.json`/`installation.json`/`runtime-artifact.json` (`metadata.projectRole: true`, `_node-project-role.js`), compute next-major `.0.0` sibling with overflow and existing-destination guards, create two pinned native Projects (`handover-app`, `handover-pinned`) on the initial engine BEFORE sealing the sibling, install static frontends + `engine-proof` (`ZELAVIS_VERSION`) plugins on both, seed distinct users + same document key `shared-key` with distinct values, refuse invalid versions (`400`), missing release (`ENOENT`), and tampered disposable sibling copy before selection, switch parent forward and back preserving PIDs/OOM scores/drop-in/WordPress/pins/traffic, run both engines (`2.0.0-alpha.47` and `3.0.0`) simultaneously with isolated data and users, verify implicit latest creation picks `3.0.0`, roll back `handover-app` to `2.0.0-alpha.47`, verify post-restart survival of all Projects/WordPress/data/users, and remove disposable Projects and sibling artifact only in `cleanup` (placed right after Platform restart and before `verify-preview`, which deletes `qualification-wordpress`).
  - Added `distribution/test/native-release.test.mjs` (5/5 pass).
  - Run 1 caught overly narrow `missingVersion` regex (real error is `ENOENT: no such file or directory, realpath '/opt/zelavis/releases/4.0.0'`); Run 2 passed all handover assertions and caught `cleanup` ordered after `verify-preview`; Run 3 (`pnpm run release:qualify:native`): **exit 0** (all 6 recipes DokuWiki ×3, WordPress, Joomla, TYPO3, PrestaShop, Drupal passed; dual engines, isolation, tamper refusal, parent/child rollback, post-restart survival + cleanup passed; `doctor --json` healthy on all 18 checks; full uninstall passed).
- **Step 3 (historical separation and docs):**
  - Updated `distribution/scripts/qualify-installed-update.mjs` to classify source releases from immutable `runtime-artifact.json` (`metadata.projectRole === true`, `_node-project-role.js`, `_node-project-engine.js`), distinguish `knownHistoricalPreCutSources` from broken current releases, emit `nativeEvidence: "current-pair" | "separate-current-install"`, skip cross-boundary pre-cut native creation when `sourceSupportsNative === false`, and create/verify/remove a fresh `fresh-native` Project on the candidate.
  - Updated `distribution/scripts/qualify-history-host.sh` and `distribution/scripts/qualify-history.mjs` to complete `native-held` -> restart -> `native-held` -> `native-upgrade` -> `native-migrated` -> restart -> `native-migrated` -> `native-retained-cleanup` -> `native-remove` on `2.0.0-alpha.46` before crossing onto the candidate, assert `nativeCompletedOnPredecessor === true` and `state.native === undefined` in `candidate`, and verify candidate `projectRole`.
  - Updated `.agents/skills/zelavis-release-maintainer/SKILL.md` (physically mirrored to `.claude/skills/zelavis-release-maintainer/`), `distribution/README.md`, and `website/pages/architecture/updates/index.md`.
  - **Live results (blockers `[!]`):**
    - `release:qualify:update` (`alpha.47→alpha.48`): printed `INVENTORY: source=2.0.0-alpha.47 projectRole=false nativeEvidence=separate-current-install`, passed the native-recipe boundary cleanly, then failed handover with **pre-existing** error from unpublished commit `1d5814727f` (`feat(isolation): unify project isolation runtimes`): `Runtime handover failed: Project catalogue-wordpress has no driver for its locked isolation mode undefined.` (`_node-platform-engine.ts:159-162`, unchanged since `bb47a3589a`). Rolled back cleanly to `2.0.0-alpha.47`.
    - `release:qualify:conversion` (`alpha.39→alpha.48`): identical `1d5814727f` blocker (`Project catalogue-wordpress has no driver for its locked isolation mode undefined.`), rolled back cleanly to `2.0.0-alpha.39`.
    - `release:qualify:history` (`alpha.25→29→42→46→47→alpha.48`): reached `2.0.0-alpha.46` cleanly and hit `ZelavisClientHttpError: Unauthorized` on `GET /runtime/projects/nexus/data/documents/notes/n1` during `check native-held` (before Agent conversion restart; candidate hop is likewise blocked by `1d5814727f`).
  - **No runtime compatibility shim added:** Under `AGENTS.md` ("Never decide a conflict away", one-time waiver covers only `@zelavis/app` removal) and step 3 ("mark it blocked, never relax assertions or add compatibility code"), `_node-platform-engine.ts` and `isolation/registry.ts` were left untouched.
- **Step 4 (guest and hardened host):** `[!]` — blocked on macOS host (no `/dev/kvm`, `ZELAVIS_LAB_FILE` unset, no authorized disposable Linux systemd/KVM host). Offline `kvm-guest.test.mjs` 9/9 passed.
- **Additional qualification gates run:**
  - `pnpm run release:qualify:backups`: **exit 0** (WordPress backed up while serving, 110640711 bytes / 111 requests; primary restore `1881 ms`; fresh separate machine drill RTO `1914 ms`, RPO `68 s`).
  - `pnpm run release:qualify:failover`: **exit 0** (`kill`, `partition`, `project`, `unacknowledged-tail` — `Failover qualified.`).
  - `pnpm run release:qualify:shards`: **exit 0** (`remote shard qualification passed.`).
  - `pnpm run release:qualify:domains --self-test`: **exit 0** (`SELF-TEST PASSED bb47a3589ab9f451981efdf97416fbb988c9df96`). Live public DNS/ACME run skipped (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
  - `pnpm run release:qualify:hosting`: not run (`STRIPE_TEST_SECRET_KEY` unset; `stripe` CLI present).
- **Final Section 7 verification (all exit 0 after final edits):**
  - `pnpm run verify`: exit 0 (`check:effect-source`, `check:effect-usage`, `check:tigerstyle`, `test:repo-rules` 22/22, workspace `build`, `typecheck`, `test`).
  - `pnpm run ci:ui`: exit 0 (full desktop + mobile Playwright browser suites).
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (includes `native-release.test.mjs` 5/5 and `kvm-guest.test.mjs` 9/9).
  - `node --test scripts/test/*.test.mjs`: exit 0 (65/65 pass).
  - `git diff --check`: exit 0.
- **Removal scan:** `git grep` confirmed zero live code, manifest, lockfile, UI, Hosting, distribution, or website dependency on `@zelavis/app` (only the permitted `zelavis-app` data Tenant, the 4 owner-waiver notes, historical changelogs/`.changeset/pre/`, negative absence assertions, and test/example names).
- **Risks / conflict for owner decision:** Unpublished commit `1d5814727f` (`feat(isolation): unify project isolation runtimes`, on `origin/main` since Dec 20) requires `project.isolationMode` on every stored Project during Platform handover (`_node-platform-engine.ts:159-162`, `isolation/registry.ts:297`), blocking upgrades from every currently published npm release (`alpha.25`–`alpha.47`). That is outside the `@zelavis/app` clean-break waiver and needs an explicit owner decision (upgrade path for `isolationMode` vs clean-break waiver covering `1d5814727f`).
- **Deviations / decisions:**
  - Placed `check-runtime-handover.mjs cleanup` after Platform restart and before `verify-preview` because `verify-preview` deletes `qualification-wordpress`.
  - No commits, pushes, publishes, unpublishes, or deployments performed.
- **Added item IDs:** None.

### Session 4: 2026-12-24 (Step 4 live native Linux KVM + hardened isolation qualification; plan `done`)
- **Status:** `done` (all steps 1–5 `[x]`, all section 7 verification gates exit 0 after final edits).
- **Step 4 live qualification:**
  - **Native Linux KVM host (disposable Ubuntu 24.04.5 LTS x86_64, kernel 6.8, systemd 255 + cgroup v2, `/dev/kvm` `0660 root:kvm`):**
    - Packed local candidate `zelavis@2.0.0-alpha.47` (`pnpm --filter zelavis pack`) and installed via `install --from-npm /opt/prepared`. Automatic Firecracker profile assembly prepared `/etc/zelavis/firecracker/2.0.0-alpha.47` with `firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, and `SHA256SUMS` (no `APP_VERSION`).
    - Fixed two real harness findings in `distribution/scripts/failover/kvm-live.mjs`:
      1. Pass `--kill-who=main` to `systemctl kill --signal=KILL` so Ubuntu 24.04 systemd 255 kills Firecracker cleanly without returning `EINVAL` on auxiliary processes in `jailer`'s nested cgroup.
      2. Re-authenticate the disposable owner session automatically on `401` so drills exceeding the 5-minute access token TTL on single-vCPU VMs complete cleanly.
    - `python3 distribution/scripts/kvm-preflight.py`: exit 0 (`{"apiVersion": 12, "vmCreated": true, "error": null}`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --check`: exit 0 (`scenario: "kvm-guest-preflight-native-linux"`, `outcome: "pass"`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --run-disposable`: exit 0 (`scenario: "kvm-guest-native-linux"`, `runtime: "microvm"`, `outcome: "pass"`, `attempts: 8`, `errors: 0`, `staleSuccesses: 0`, `acknowledged: 1`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`). Zero leftover Firecracker units or jails.
  - **Hardened Linux & Docker isolation host (disposable Debian 13 trixie, systemd 257, Docker 29.10.2, coreutils with `mv --exchange`):**
    - Note: `zelavis.http-project` requires `systemd >= 257` and `zelavis.docker-project` persistent storage requires `mv --exchange` (not present on Ubuntu 24.04), so `qualify-linux-isolation.sh` ran against the freshly staged local candidate (`projectRole: true`) on Debian 13.
    - Fixed `packages/zelavis/test/_signed-operation.mjs` to `chmod 0o755` on copied `v1/artifact` files so `qualify-linux-isolation.sh` works against npm-installed release trees (where `npm install` strips execute bits from non-`bin` tarball entries).
    - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47`: exit 0 (`docker-project-runtime.test.mjs` 22/22 pass, `linux-project-isolation.test.mjs` 1/1 pass). Cleanly stopped the disposable Debian 13 VM afterward.
- **Step 5 (Final Self-audit, all run sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0.
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (includes `kvm-guest.test.mjs` 9/9 and `native-release.test.mjs` 6/6).
  - `node --test scripts/test/*.test.mjs`: exit 0.
  - `git diff --check`: exit 0.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset; `--self-test` passed in Session 1).
- **Deviations:** Two small harness fixes (`kvm-live.mjs` `--kill-who=main` + `401` session refresh; `_signed-operation.mjs` `chmod 0o755` on copied test operation artifact). Tested the local packed candidate directly rather than publishing before qualification.
- **Notes for later:** Ubuntu 24.04 is the supported automatic Firecracker profile host (`prepare.sh`), while `zelavis.http-project` and persistent `zelavis.docker-project` require `systemd >= 257` and `mv --exchange` (Debian 13 / Ubuntu 25.04+).
- **Decisions taken for the user:** Tested the packed local candidate on the disposable droplet before any commit or release, and left Zelavis installed and running cleanly on the droplet as requested.
- **Added item IDs:** None.

### Session 3: 2026-12-23 (owner-approved isolated pre-handover upgrader; step 3 closed)
- **Status:** `partly done` (steps 1, 2, 3, and 5 `[x]`; only step 4 `[!]` remains — missing disposable native Linux KVM host and `ZELAVIS_LAB_FILE`).
- **Owner decision implemented:** Shipped an isolated, one-shot pre-handover upgrader (`packages/zelavis/src/adapters/runtime/_isolation-state-upgrade.ts`) wired into `selectNodeInstallationRuntime` (`packages/zelavis/src/adapters/runtime/_node-runtime-selection.ts`) strictly when crossing from a pre-`1d5814727f` release (no `platform/dist/isolation/registry.js`) to a unified-isolation release. Preserves a `VACUUM INTO` recovery backup (`zelavis.sqlite.pre-isolation-upgrade`), keeps runtime engines free of legacy fallbacks, refuses removed `@zelavis/app` records, legacy `docker` records, and ambiguous/malformed state atomically without partial writes, and stamps `isolationMode: "process"` onto legacy `runtimeKind: "native"` recipe Projects plus migrates `deployment-backends/policy` to `isolation/policy`.
- **Additional bugs resolved while proving step 3:**
  - Fixed a real race in `packages/zelavis/src/project.ts` (`withDataLayout`) where `dataLayout` cleared to `undefined` as soon as `data-layout.json` flipped to format 5, before `migrateData` finished `commitDataSwap` and `finalizeMigration` (removing the empty `data.format-2-*` backup). Added a regression test in `packages/zelavis/test/project-managed-data-layout.test.mjs`.
  - Updated `distribution/scripts/qualify-installed-update.mjs` so `alpha.39` conversion verifies `afterIsolation === (beforeIsolation ?? 'process')` and settles `formatFrom !== formatTo` background auto-migration on managed WordPress Projects before running the Platform rollback/reselection drill.
- **Step 3 live qualification results (all exit 0 with `TMPDIR=/private/tmp`, `ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48`):**
  - `ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 pnpm run release:qualify:update`: **exit 0** (`nativeEvidence=separate-current-install`, rollback/reselection, fresh native Project, WordPress recipe upgrade, restart, full uninstall).
  - `pnpm run release:qualify:conversion`: **exit 0** (`2.0.0-alpha.39 -> 2.0.0-alpha.48`, Agent conversion, format `2 -> 5` auto-migration, rollback/reselection, fresh native Project, WordPress recipe upgrade, restart, full uninstall).
  - `pnpm run release:qualify:history`: **exit 0** (isolated `alpha.42 -> alpha.46` layout-2-to-5 native migration + SDK removal container; managed `alpha.25 -> alpha.29 -> alpha.42 -> alpha.46 -> alpha.47 -> alpha.48` container with zero failed requests across `blogger` 496/0 and `wiki` 362/0 recipe upgrades).
  - `pnpm run release:qualify:backups`: **exit 0** (RTO `2181 ms`, RPO `76 s`).
- **Final Section 7 + Step 2 verification (all exit 0 sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0 (includes `isolation-state-upgrade.test.mjs` 3/3 and `project-managed-data-layout.test.mjs`).
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (87/87 pass, including `native-release.test.mjs` 6/6 and `kvm-guest.test.mjs` 9/9).
  - `node --test scripts/test/*.test.mjs`: exit 0 (65/65 pass).
  - `git diff --check`: exit 0.
  - `pnpm run release:qualify:native`: exit 0 (`doctor --json` healthy, full uninstall).
- **Unrun checks (why):** Step 4 Linux systemd/KVM checks (macOS host, no `/dev/kvm` or `ZELAVIS_LAB_FILE`), `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset), live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset). `release:qualify:failover`, `release:qualify:shards`, and `release:qualify:domains --self-test` exited 0 in Session 1.
- **Deviations:** Implemented owner-approved isolated pre-handover upgrader for pre-`1d5814727f` records (`_isolation-state-upgrade.ts`) and fixed the `withDataLayout` finalization race surfaced by `release:qualify:history`.
- **Notes for later:** Only Step 4 (disposable native Linux KVM + systemd host with `ZELAVIS_LAB_FILE`) remains before the plan is `done`.
- **Decisions taken for the user:** Preserved legacy `deployment-backends/policy` rows alongside newly inserted `isolation/policy` rows so rollbacks to pre-`1d5814727f` releases keep their original policy intact.
- **Added item IDs:** None.

### Session 4: 2026-12-24 (Step 4 live native Linux KVM + hardened isolation qualification; plan `done`)
- **Status:** `done` (all steps 1–5 `[x]`, all section 7 verification gates exit 0 after final edits).
- **Step 4 live qualification:**
  - **Native Linux KVM host (disposable Ubuntu 24.04.5 LTS x86_64, kernel 6.8, systemd 255 + cgroup v2, `/dev/kvm` `0660 root:kvm`):**
    - Packed local candidate `zelavis@2.0.0-alpha.47` (`pnpm --filter zelavis pack`) and installed via `install --from-npm /opt/prepared`. Automatic Firecracker profile assembly prepared `/etc/zelavis/firecracker/2.0.0-alpha.47` with `firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, and `SHA256SUMS` (no `APP_VERSION`).
    - Fixed two real harness findings in `distribution/scripts/failover/kvm-live.mjs`:
      1. Pass `--kill-who=main` to `systemctl kill --signal=KILL` so Ubuntu 24.04 systemd 255 kills Firecracker cleanly without returning `EINVAL` on auxiliary processes in `jailer`'s nested cgroup.
      2. Re-authenticate the disposable owner session automatically on `401` so drills exceeding the 5-minute access token TTL on single-vCPU VMs complete cleanly.
    - `python3 distribution/scripts/kvm-preflight.py`: exit 0 (`{"apiVersion": 12, "vmCreated": true, "error": null}`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --check`: exit 0 (`scenario: "kvm-guest-preflight-native-linux"`, `outcome: "pass"`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --run-disposable`: exit 0 (`scenario: "kvm-guest-native-linux"`, `runtime: "microvm"`, `outcome: "pass"`, `attempts: 8`, `errors: 0`, `staleSuccesses: 0`, `acknowledged: 1`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`). Zero leftover Firecracker units or jails.
  - **Hardened Linux & Docker isolation host (disposable Debian 13 trixie, systemd 257, Docker 29.10.2, coreutils with `mv --exchange`):**
    - Note: `zelavis.http-project` requires `systemd >= 257` and `zelavis.docker-project` persistent storage requires `mv --exchange` (not present on Ubuntu 24.04), so `qualify-linux-isolation.sh` ran against the freshly staged local candidate (`projectRole: true`) on Debian 13.
    - Fixed `packages/zelavis/test/_signed-operation.mjs` to `chmod 0o755` on copied `v1/artifact` files so `qualify-linux-isolation.sh` works against npm-installed release trees (where `npm install` strips execute bits from non-`bin` tarball entries).
    - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47`: exit 0 (`docker-project-runtime.test.mjs` 22/22 pass, `linux-project-isolation.test.mjs` 1/1 pass). Cleanly stopped the disposable Debian 13 VM afterward.
- **Step 5 (Final Self-audit, all run sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0.
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (includes `kvm-guest.test.mjs` 9/9 and `native-release.test.mjs` 6/6).
  - `node --test scripts/test/*.test.mjs`: exit 0.
  - `git diff --check`: exit 0.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset; `--self-test` passed in Session 1).
- **Deviations:** Two small harness fixes (`kvm-live.mjs` `--kill-who=main` + `401` session refresh; `_signed-operation.mjs` `chmod 0o755` on copied test operation artifact). Tested the local packed candidate directly rather than publishing before qualification.
- **Notes for later:** Ubuntu 24.04 is the supported automatic Firecracker profile host (`prepare.sh`), while `zelavis.http-project` and persistent `zelavis.docker-project` require `systemd >= 257` and `mv --exchange` (Debian 13 / Ubuntu 25.04+).
- **Decisions taken for the user:** Tested the packed local candidate on the disposable droplet before any commit or release, and left Zelavis installed and running cleanly on the droplet as requested.
- **Added item IDs:** None.

### Session 2: 2026-12-23
- **Status:** `partly done` (steps 1, 2, and 5 `[x]`; step 3 `[!]` on pre-existing unpublished commit `1d5814727f` `isolationMode: undefined` handover blocker, now proven on unchanged baseline `bb47a3589a`; step 4 `[!]` on missing disposable native Linux KVM host and `ZELAVIS_LAB_FILE`).
- **HEAD / Verified-at:** `bb47a3589ab9f451981efdf97416fbb988c9df96` (exact match). Preserved all prior work, including the shared inventory helper `distribution/scripts/lib/native-release.mjs` and the split `native`/`managed` container architecture in `qualify-history.sh` / `qualify-history-host.sh` / `qualify-history.mjs`.
- **Step 3 (revisited historical native migration and managed handover boundary):**
  - Fixed `distribution/scripts/qualify-history.mjs` `native-remove` phase to read the active release version from `basename(await realpath('/opt/zelavis/current'))` (asserted `2.0.0-alpha.46`) instead of root-only `/opt/zelavis/installation.json` (which failed with `EACCES` under unprivileged `runuser -u zelavis`), and aligned the final PASS line in `distribution/scripts/qualify-history-host.sh` to note the separate installation.
  - Fixed `distribution/scripts/qualify-installed-update.mjs` `else` (`!sourceSupportsNative`) branch so `fresh-native` guards `project.json` descriptor inspection behind `if (compatibleMode === 'process')` (matching `explicit-latest`, since `hardened-os` does not write `project.json`) and asserts bad-version refusal on `client.projects.create` (`400` for `'latest'`, `'^2.0.0'`, `'99.0.0'`) plus `switchVersion` (`400` for `'latest'`/`'^2.0.0'`, `400` on `process` / `409` on isolated modes for `'99.0.0'`).
  - Live `TMPDIR=/private/tmp ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:history`:
    - Container 1 (`native`): **all steps passed** (`2.0.0-alpha.42` create 3 notes -> live update to `2.0.0-alpha.46` -> held before/after restart -> layout 2->5 upgrade -> migrated before/after restart -> retained-data cleanup + wrong-name refusal -> SDK removal on `2.0.0-alpha.46` -> wrote `/input/native-completed.json` receipt). Eliminated the earlier `alpha.46` `nexus` `401 Unauthorized` failure.
    - Container 2 (`managed`): progressed cleanly through `2.0.0-alpha.25` (WordPress) -> `2.0.0-alpha.29` (DokuWiki) -> `2.0.0-alpha.42` -> `2.0.0-alpha.46` -> `2.0.0-alpha.47`, then failed candidate handover to `2.0.0-alpha.48` with `Runtime handover failed: Project blogger has no driver for its locked isolation mode undefined.` and rolled back cleanly to `2.0.0-alpha.47` (exit 1).
  - Live `TMPDIR=/private/tmp ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:update`: printed `INVENTORY: source=2.0.0-alpha.47 projectRole=false nativeEvidence=separate-current-install`, skipped pre-cut native creation, failed candidate handover with `Runtime handover failed: Project catalogue-wordpress has no driver for its locked isolation mode undefined.`, rolled back cleanly to `2.0.0-alpha.47` (exit 1).
  - Live `TMPDIR=/private/tmp ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:conversion`: printed `INVENTORY: source=2.0.0-alpha.39 projectRole=false nativeEvidence=separate-current-install`, skipped pre-cut native creation, failed candidate handover with `Runtime handover failed: Project catalogue-wordpress has no driver for its locked isolation mode undefined.`, rolled back cleanly to `2.0.0-alpha.39` (exit 1).
  - **Unchanged-revision evidence for `1d5814727f` blocker:** In a clean detached worktree at unchanged `bb47a3589ab9f451981efdf97416fbb988c9df96` (`/private/tmp/zv-bb47`, removed after run), `pnpm run build` + `TMPDIR=/private/tmp ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48 pnpm run release:qualify:update` reproduced the exact same failure (`Runtime handover failed: Project catalogue-wordpress has no driver for its locked isolation mode undefined.`, rolled back cleanly to `2.0.0-alpha.47`, exit 1).
- **Step 4 (guest and hardened host):** Still `[!]` — macOS host without `/dev/kvm`, `ZELAVIS_LAB_FILE`, or disposable native Linux KVM/systemd target.
- **Step 5 (Self-audit, all run sequentially with `TMPDIR=/private/tmp` after final code edits):**
  - `pnpm run verify`: exit 0.
  - `pnpm run ci:ui`: exit 0 (full desktop + mobile Playwright browser suites).
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (87/87 pass, including `native-release.test.mjs` 6/6 and `kvm-guest.test.mjs` 9/9).
  - `node --test scripts/test/*.test.mjs`: exit 0 (65/65 pass).
  - `git diff --check`: exit 0.
  - Focused: `node --test distribution/test/native-release.test.mjs` (6/6 pass), `pnpm --filter zelavis exec node --test test/capability-parity.test.mjs` (3/3 pass), `diff -ru .agents/skills/zelavis-release-maintainer .claude/skills/zelavis-release-maintainer` (identical).
  - Removal scan (`git grep -E '@zelavis/app([^a-z0-9-]|$)'`) and forbidden-pattern scan across part 2 diffs: clean.
- **Unrun checks (why):** Live `release:qualify:native`, `backups`, `failover`, `shards`, and `domains --self-test` were not re-run in Session 2 because none of their scripts or product runtime files changed since Session 1's exit-0 runs; `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset) remain unrun.
- **Deviations:** None beyond the two targeted harness fixes above. No runtime compatibility shim added for `1d5814727f`.
- **Notes for later:** On macOS, always pass `TMPDIR=/private/tmp` when running `pnpm run verify` so local Agent Unix domain socket paths stay under the 104-byte `sockaddr_un.sun_path` limit (default `/var/folders/...` triggers `EINVAL` on shard/agent socket tests).
- **Decisions taken for the user:** Kept `_node-platform-engine.ts` and `isolation/registry.ts` untouched rather than adding an unauthorized compatibility shim for pre-`isolationMode` records from `1d5814727f`, and verified the blocker on unchanged `bb47a3589a`.
- **Added item IDs:** None.

### Session 4: 2026-12-24 (Step 4 live native Linux KVM + hardened isolation qualification; plan `done`)
- **Status:** `done` (all steps 1–5 `[x]`, all section 7 verification gates exit 0 after final edits).
- **Step 4 live qualification:**
  - **Native Linux KVM host (disposable Ubuntu 24.04.5 LTS x86_64, kernel 6.8, systemd 255 + cgroup v2, `/dev/kvm` `0660 root:kvm`):**
    - Packed local candidate `zelavis@2.0.0-alpha.47` (`pnpm --filter zelavis pack`) and installed via `install --from-npm /opt/prepared`. Automatic Firecracker profile assembly prepared `/etc/zelavis/firecracker/2.0.0-alpha.47` with `firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, and `SHA256SUMS` (no `APP_VERSION`).
    - Fixed two real harness findings in `distribution/scripts/failover/kvm-live.mjs`:
      1. Pass `--kill-who=main` to `systemctl kill --signal=KILL` so Ubuntu 24.04 systemd 255 kills Firecracker cleanly without returning `EINVAL` on auxiliary processes in `jailer`'s nested cgroup.
      2. Re-authenticate the disposable owner session automatically on `401` so drills exceeding the 5-minute access token TTL on single-vCPU VMs complete cleanly.
    - `python3 distribution/scripts/kvm-preflight.py`: exit 0 (`{"apiVersion": 12, "vmCreated": true, "error": null}`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --check`: exit 0 (`scenario: "kvm-guest-preflight-native-linux"`, `outcome: "pass"`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --run-disposable`: exit 0 (`scenario: "kvm-guest-native-linux"`, `runtime: "microvm"`, `outcome: "pass"`, `attempts: 8`, `errors: 0`, `staleSuccesses: 0`, `acknowledged: 1`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`). Zero leftover Firecracker units or jails.
  - **Hardened Linux & Docker isolation host (disposable Debian 13 trixie, systemd 257, Docker 29.10.2, coreutils with `mv --exchange`):**
    - Note: `zelavis.http-project` requires `systemd >= 257` and `zelavis.docker-project` persistent storage requires `mv --exchange` (not present on Ubuntu 24.04), so `qualify-linux-isolation.sh` ran against the freshly staged local candidate (`projectRole: true`) on Debian 13.
    - Fixed `packages/zelavis/test/_signed-operation.mjs` to `chmod 0o755` on copied `v1/artifact` files so `qualify-linux-isolation.sh` works against npm-installed release trees (where `npm install` strips execute bits from non-`bin` tarball entries).
    - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47`: exit 0 (`docker-project-runtime.test.mjs` 22/22 pass, `linux-project-isolation.test.mjs` 1/1 pass). Cleanly stopped the disposable Debian 13 VM afterward.
- **Step 5 (Final Self-audit, all run sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0.
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (includes `kvm-guest.test.mjs` 9/9 and `native-release.test.mjs` 6/6).
  - `node --test scripts/test/*.test.mjs`: exit 0.
  - `git diff --check`: exit 0.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset; `--self-test` passed in Session 1).
- **Deviations:** Two small harness fixes (`kvm-live.mjs` `--kill-who=main` + `401` session refresh; `_signed-operation.mjs` `chmod 0o755` on copied test operation artifact). Tested the local packed candidate directly rather than publishing before qualification.
- **Notes for later:** Ubuntu 24.04 is the supported automatic Firecracker profile host (`prepare.sh`), while `zelavis.http-project` and persistent `zelavis.docker-project` require `systemd >= 257` and `mv --exchange` (Debian 13 / Ubuntu 25.04+).
- **Decisions taken for the user:** Tested the packed local candidate on the disposable droplet before any commit or release, and left Zelavis installed and running cleanly on the droplet as requested.
- **Added item IDs:** None.

### Session 3: 2026-12-23 (owner-approved isolated pre-handover upgrader; step 3 closed)
- **Status:** `partly done` (steps 1, 2, 3, and 5 `[x]`; only step 4 `[!]` remains — missing disposable native Linux KVM host and `ZELAVIS_LAB_FILE`).
- **Owner decision implemented:** Shipped an isolated, one-shot pre-handover upgrader (`packages/zelavis/src/adapters/runtime/_isolation-state-upgrade.ts`) wired into `selectNodeInstallationRuntime` (`packages/zelavis/src/adapters/runtime/_node-runtime-selection.ts`) strictly when crossing from a pre-`1d5814727f` release (no `platform/dist/isolation/registry.js`) to a unified-isolation release. Preserves a `VACUUM INTO` recovery backup (`zelavis.sqlite.pre-isolation-upgrade`), keeps runtime engines free of legacy fallbacks, refuses removed `@zelavis/app` records, legacy `docker` records, and ambiguous/malformed state atomically without partial writes, and stamps `isolationMode: "process"` onto legacy `runtimeKind: "native"` recipe Projects plus migrates `deployment-backends/policy` to `isolation/policy`.
- **Additional bugs resolved while proving step 3:**
  - Fixed a real race in `packages/zelavis/src/project.ts` (`withDataLayout`) where `dataLayout` cleared to `undefined` as soon as `data-layout.json` flipped to format 5, before `migrateData` finished `commitDataSwap` and `finalizeMigration` (removing the empty `data.format-2-*` backup). Added a regression test in `packages/zelavis/test/project-managed-data-layout.test.mjs`.
  - Updated `distribution/scripts/qualify-installed-update.mjs` so `alpha.39` conversion verifies `afterIsolation === (beforeIsolation ?? 'process')` and settles `formatFrom !== formatTo` background auto-migration on managed WordPress Projects before running the Platform rollback/reselection drill.
- **Step 3 live qualification results (all exit 0 with `TMPDIR=/private/tmp`, `ZELAVIS_QUALIFY_CANDIDATE_VERSION=2.0.0-alpha.48`):**
  - `ZELAVIS_PROVISIONING_FROM_NPM=2.0.0-alpha.47 pnpm run release:qualify:update`: **exit 0** (`nativeEvidence=separate-current-install`, rollback/reselection, fresh native Project, WordPress recipe upgrade, restart, full uninstall).
  - `pnpm run release:qualify:conversion`: **exit 0** (`2.0.0-alpha.39 -> 2.0.0-alpha.48`, Agent conversion, format `2 -> 5` auto-migration, rollback/reselection, fresh native Project, WordPress recipe upgrade, restart, full uninstall).
  - `pnpm run release:qualify:history`: **exit 0** (isolated `alpha.42 -> alpha.46` layout-2-to-5 native migration + SDK removal container; managed `alpha.25 -> alpha.29 -> alpha.42 -> alpha.46 -> alpha.47 -> alpha.48` container with zero failed requests across `blogger` 496/0 and `wiki` 362/0 recipe upgrades).
  - `pnpm run release:qualify:backups`: **exit 0** (RTO `2181 ms`, RPO `76 s`).
- **Final Section 7 + Step 2 verification (all exit 0 sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0 (includes `isolation-state-upgrade.test.mjs` 3/3 and `project-managed-data-layout.test.mjs`).
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (87/87 pass, including `native-release.test.mjs` 6/6 and `kvm-guest.test.mjs` 9/9).
  - `node --test scripts/test/*.test.mjs`: exit 0 (65/65 pass).
  - `git diff --check`: exit 0.
  - `pnpm run release:qualify:native`: exit 0 (`doctor --json` healthy, full uninstall).
- **Unrun checks (why):** Step 4 Linux systemd/KVM checks (macOS host, no `/dev/kvm` or `ZELAVIS_LAB_FILE`), `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset), live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset). `release:qualify:failover`, `release:qualify:shards`, and `release:qualify:domains --self-test` exited 0 in Session 1.
- **Deviations:** Implemented owner-approved isolated pre-handover upgrader for pre-`1d5814727f` records (`_isolation-state-upgrade.ts`) and fixed the `withDataLayout` finalization race surfaced by `release:qualify:history`.
- **Notes for later:** Only Step 4 (disposable native Linux KVM + systemd host with `ZELAVIS_LAB_FILE`) remains before the plan is `done`.
- **Decisions taken for the user:** Preserved legacy `deployment-backends/policy` rows alongside newly inserted `isolation/policy` rows so rollbacks to pre-`1d5814727f` releases keep their original policy intact.
- **Added item IDs:** None.

### Session 4: 2026-12-24 (Step 4 live native Linux KVM + hardened isolation qualification; plan `done`)
- **Status:** `done` (all steps 1–5 `[x]`, all section 7 verification gates exit 0 after final edits).
- **Step 4 live qualification:**
  - **Native Linux KVM host (disposable Ubuntu 24.04.5 LTS x86_64, kernel 6.8, systemd 255 + cgroup v2, `/dev/kvm` `0660 root:kvm`):**
    - Packed local candidate `zelavis@2.0.0-alpha.47` (`pnpm --filter zelavis pack`) and installed via `install --from-npm /opt/prepared`. Automatic Firecracker profile assembly prepared `/etc/zelavis/firecracker/2.0.0-alpha.47` with `firecracker`, `jailer`, `vmlinux`, `rootfs.ext4`, `VERSION`, and `SHA256SUMS` (no `APP_VERSION`).
    - Fixed two real harness findings in `distribution/scripts/failover/kvm-live.mjs`:
      1. Pass `--kill-who=main` to `systemctl kill --signal=KILL` so Ubuntu 24.04 systemd 255 kills Firecracker cleanly without returning `EINVAL` on auxiliary processes in `jailer`'s nested cgroup.
      2. Re-authenticate the disposable owner session automatically on `401` so drills exceeding the 5-minute access token TTL on single-vCPU VMs complete cleanly.
    - `python3 distribution/scripts/kvm-preflight.py`: exit 0 (`{"apiVersion": 12, "vmCreated": true, "error": null}`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --check`: exit 0 (`scenario: "kvm-guest-preflight-native-linux"`, `outcome: "pass"`).
    - `node distribution/scripts/qualify-kvm-guest.mjs --run-disposable`: exit 0 (`scenario: "kvm-guest-native-linux"`, `runtime: "microvm"`, `outcome: "pass"`, `attempts: 8`, `errors: 0`, `staleSuccesses: 0`, `acknowledged: 1`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`). Zero leftover Firecracker units or jails.
  - **Hardened Linux & Docker isolation host (disposable Debian 13 trixie, systemd 257, Docker 29.10.2, coreutils with `mv --exchange`):**
    - Note: `zelavis.http-project` requires `systemd >= 257` and `zelavis.docker-project` persistent storage requires `mv --exchange` (not present on Ubuntu 24.04), so `qualify-linux-isolation.sh` ran against the freshly staged local candidate (`projectRole: true`) on Debian 13.
    - Fixed `packages/zelavis/test/_signed-operation.mjs` to `chmod 0o755` on copied `v1/artifact` files so `qualify-linux-isolation.sh` works against npm-installed release trees (where `npm install` strips execute bits from non-`bin` tarball entries).
    - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47`: exit 0 (`docker-project-runtime.test.mjs` 22/22 pass, `linux-project-isolation.test.mjs` 1/1 pass). Cleanly stopped the disposable Debian 13 VM afterward.
- **Step 5 (Final Self-audit, all run sequentially with `TMPDIR=/private/tmp` after final edits):**
  - `pnpm run verify`: exit 0.
  - `pnpm run ci:ui`: exit 0.
  - `pnpm run docs:check`: exit 0.
  - `pnpm run distribution:test`: exit 0 (includes `kvm-guest.test.mjs` 9/9 and `native-release.test.mjs` 6/6).
  - `node --test scripts/test/*.test.mjs`: exit 0.
  - `git diff --check`: exit 0.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset; `--self-test` passed in Session 1).
- **Deviations:** Two small harness fixes (`kvm-live.mjs` `--kill-who=main` + `401` session refresh; `_signed-operation.mjs` `chmod 0o755` on copied test operation artifact). Tested the local packed candidate directly rather than publishing before qualification.
- **Notes for later:** Ubuntu 24.04 is the supported automatic Firecracker profile host (`prepare.sh`), while `zelavis.http-project` and persistent `zelavis.docker-project` require `systemd >= 257` and `mv --exchange` (Debian 13 / Ubuntu 25.04+).
- **Decisions taken for the user:** Tested the packed local candidate on the disposable droplet before any commit or release, and left Zelavis installed and running cleanly on the droplet as requested.
- **Added item IDs:** None.
