# Run native Projects directly on Zelavis
Job: write a plan to get rid of @zelavis/app entirely, native projects should just be Zelavis running in the project role with a single version. Keep recipes for third-party apps like WordPress. Don't plan to write any backwards compatibility code because nobody is using us we can afford this.
Date: 2026-12-23
Status: done
Verified-at: bb47a3589a

To start:    Execute the plan in docs/plans/2026-12-23-remove-native-project-recipe/00-overview.md. Start with its section 8.
To continue: Continue the plan in docs/plans/2026-12-23-remove-native-project-recipe/00-overview.md. Start with its section 8.

## Progress
- [x] 1. Remove the native recipe across the product (2026-12-23) — `01-remove-native-recipe.md` status `done`; all section 7 gates exit 0.
- [x] 2. Qualify installed engine releases and third-party recipes (2026-12-24) — `02-qualify-engine-releases.md` status `done` (`release:qualify:native`, `update`, `conversion`, `history`, `backups`, `failover`, `shards`, `domains --self-test`, live native Linux KVM Firecracker `attempts: 8, errors: 0, cleanup: "clean"`, and Debian 13 `qualify-linux-isolation.sh` 22/22 + 1/1 all exit 0).
- [x] 3. Self-audit (2026-12-24) — all section 7 gates (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 with `TMPDIR=/private/tmp` after final edits; both parts `done`.

## 0. Summary and finish line

A user creates **Zelavis** or chooses a third-party recipe. Each native Project has one exact Zelavis version. The Platform can run several such Projects at different qualified releases. A Project has its own data and permissions and cannot host further Projects.

- **In scope** — Remove `@zelavis/app` from source, builds, distribution, catalogue, storage, lifecycle, host protocols, hosting, clients, release tests and current guidance. Correct update policy and status at the same time.
- **Done means** — A packed install with no recipes can create, run, clone, restart, switch, recover, dispatch and delete native Projects. No recipe field, artifact, lookup, second version or package exists for them. Two qualified versions run independently with working Auth, database, workloads and preview. Managed WordPress still installs and upgrades through its frozen recipe. Both parts, negative tests, section 7 and required live evidence pass. Report unavailable hardware separately.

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

**Trap.** “Native” in a recipe's runtime families also describes WordPress. Never infer the Project's identity from runtime kind, missing files, untrusted metadata or missing recipe. See `packages/zelavis/src/project.ts:1042–1053,1645–1665` for current name-based inference and version comparisons.

## 2. Design

1. Preserve Project IDs, lifecycle permits, deletion priority, Fabric ownership and Agent custody. A server-validated native record uses reserved kind `zelavis`, runtime family `native` and required `engineVersion`. All recipe-backed kinds keep their lock. Neither can be converted into the other by upgrading.
2. The installed engine catalogue alone supplies eligible native versions. Checkout and fixed drivers report their actual version and reject unsupported independent selection. On update bind one exact selection to the operator or policy decision through activation. Parent changes preserve Project pins. Corruption, absence and mismatch fail closed.
3. Keep the existing recipe status, managed integration and software distinction only for recipe-backed workloads. No new service kind or replacement starter. The owner chose a clean break. Keep existing product terminology where “app” describes a user application.
4. **Decisions taken for the user** — Retain the public field `engineVersion` to distinguish the engine from a WordPress release. Omission of `recipeName` means native creation. No magic string. Keep the version selection panel as the one native update surface. Adding an artificial recipe would preserve both conflicting authorities.
5. **Needs from the user** — An authorized disposable native Linux KVM host and systemd test environment for part 2 step 4. No access is needed for the contract change. No deployments or production hosts.

## 3. Shared contracts

| Operation | Native | Recipe-backed |
| --- | --- | --- |
| Create | `{name:"Notes"}` or `{name:"Notes",engineVersion:"2.1.0"}` if installed | `{name:"Blog",recipeName:"@zelavis/wordpress"}` |
| Identity | `{kind:"zelavis",runtimeKind:"native",engineVersion:"2.1.0"}` | Existing non-reserved kind and exact recipe lock |
| Local startup | Verified engine plus descriptor, Project role | Verified recipe, own runtime or bound integration |
| Version choices | `projects.versions(id)` and `projects.switchVersion(id,version)` | Recipe and software lifecycle |
| Upgrade policy | Compare exact engine versions | Compare exact recipe versions |

Examples show changed fields only. Part 1 sections 2–3 fix the full contract and its enforcement. Part 2 section 3 fixes release evidence. No fallback to a former identity.

## 4. Execution steps

| Part | File | Status | Depends on |
| --- | --- | --- | --- |
| 1 | [Remove the native recipe across the product](01-remove-native-recipe.md) | done | Unchanged baseline |
| 2 | [Qualify installed engine releases and third-party recipes](02-qualify-engine-releases.md) | done | Part 1 green, current-format package and drivers |

1. **Remove the native recipe across the product.** Execute part 1 in full. Storage, loader, APIs, UI, guests and tests consume the same required recipe field. Land their contract change together. An intermediate format would require a bridge. Done when its audit and section 7 pass.
2. **Qualify installed engine releases and third-party recipes.** Execute part 2 against that build. Prove actual execution, parent rollback, guest checks and preserved managed-app history. Done when its evidence and section 7 pass. The cut is incomplete until release checks reflect it.
3. **Self-audit.** Review both diffs and reports against sections 0–3. Repeat section 7 and the removal scan from part 1. Match the packed build to the tested revision. Carry missing live evidence as blocked, never green. No additional product changes outside these part scopes.

## 5. Tests

Part 1 exercises manager, SDK, HTTP, CLI, dashboard, isolation, snapshots, rollback, access, hosting and package contents. Part 2 exercises multiple verified release trees, installed continuity, third-party provisioning and real guests. A passing fixture cannot establish an installed result.

## 6. Docs and project notes

Part 1 owns current architecture, contributor guidance and API docs. Part 2 owns live qualification evidence and release instructions. Preserve historical changelogs, test reports and old published artifacts. Keep this table and checklist current.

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

## 8. Instructions to the implementer

Read the governing AGENTS.md and linked sections, this overview and the assigned part's sections 0–3 before work. The overview coordinates both parts. Execute the first runnable part if assigned the overview. Run its final self-audit once both parts have been checked. Use the complete Zelavis Plan implementer protocol in `.agents/skills/zelavis-plan/SKILL.md:638–782` with these instructions.

- Compare Verified-at to HEAD with `git diff --name-only bb47a3589a..HEAD`. Inspect `git status --short`, quoted lines, prior reports and outstanding changes. Preserve other work. If asked to execute an in-progress plan, check whether another agent is actively working on those files before proceeding. Continue resumes the first runnable item including partial work.
- Set Status to in progress. Work section 4 in order. Mark each item [~] with date before edits, [x] only after observing its checks pass, and keep the overview table and Progress current. Finish routine fixes, missing tests and discrepancies immediately. Use project patterns. Sections 2–3, rules and completion conditions are fixed. Adapt local drift and record why. Resolve routine decisions yourself. Ask only for a physical prerequisite you cannot supply.
- Only a concrete unavailable prerequisite, conflict or separate design can block a step. Mark [!] with dependency and proving check, continue independent work and revisit unblocked items. Insert A-numbered lines before Self-audit only for required blocked work with no matching step. If a separate design is essential mark needs replanning and name the decision. No aliases, legacy readers, silent catches, unchecked JSON casts, Promise orchestration in Platform source, unbounded concurrency, baseline increases, ignored errors or manual generated edits. Do not edit upstream or mirror files independently. No commits, pushes, publishing, external messages, deployment or spending.
- For Self-audit read the request and all changes including new files, reconcile every Done means item and run the full gates after the last edit. Fix failures and repeat. Claim pre-existing failures only with unchanged-revision evidence. Use done only for all items [x] and full green. Use partly done if only [!] remain, otherwise stopped at step N. Keep overview in progress until all parts settle.
- Append a dated session entry under Execution report. Record status, each step, commands, results, unrun checks and why, risks, deviations, notes for later, decisions taken for the user and added item IDs. Preserve earlier entries. Report Implemented, Validation, Issues, Deviations and Status.
- Whenever execution ends with work remaining, finish the reply with **Next-session prompt** and one copy-ready fenced text block giving absolute checkout, overview and target paths, instruction to read governing rules and section 8, completed milestone, applicable report entries and contracts, next runnable step or part or overview audit, prerequisites, verification and stopping point. For blocked work give the exact unblock condition and proving check. For redesign use `/zelavis-plan refresh` and the decision. No handoff when fully done.

## Execution report

### Session 1: 2026-12-23 (part 1)
- Part 1 (`01-remove-native-recipe.md`) completed `done`; all section 7 gates exited 0. See `01-remove-native-recipe.md` Execution report for full evidence.

### Session 2: 2026-12-23 (part 2 + overview self-audit)
- **Overview Status:** `in progress` (part 1 `done`, part 2 `partly done` with steps 3 and 4 `[!]`, overview self-audit `[x]`).
- **Implemented / proved:** Clean candidate `release:qualify:native` (exit 0), `release:qualify:backups` (exit 0), `release:qualify:failover` (exit 0), `release:qualify:shards` (exit 0), `release:qualify:domains --self-test` (exit 0), `native-release.test.mjs` (5/5), updated release docs + mirrored `.claude/skills/zelavis-release-maintainer/`, and all section 7 gates (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs` 65/65, `git diff --check`) exit 0. `@zelavis/app` removal scan clean.
- **Open blockers (cannot be closed without owner action):**
  1. **Step 3 (`[!]`):** Pre-existing unpublished commit `1d5814727f` (`feat(isolation): unify project isolation runtimes`) requires stored `isolationMode` on every Project during Platform handover (`_node-platform-engine.ts:159-162`, `isolation/registry.ts:297`), blocking `release:qualify:update`, `release:qualify:conversion`, and the candidate hop of `release:qualify:history` from every published npm release (`alpha.25`–`alpha.47`) with `Project catalogue-wordpress has no driver for its locked isolation mode undefined.`. Also, `release:qualify:history` hit `401 Unauthorized` on `GET /runtime/projects/nexus/data/documents/notes/n1` on `2.0.0-alpha.46` prior to Agent conversion.
  2. **Step 4 (`[!]`):** No disposable native Linux KVM / systemd host or `ZELAVIS_LAB_FILE` on this macOS machine (`qualify-kvm-guest.mjs --check` exit 2, `kvm-preflight.py` exit 1 `EOPNOTSUPP`).
  3. Unrun optional external gates: `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 5: 2026-12-24 (Part 2 Step 4 live KVM + hardened isolation green; overview `done`)
- **Overview Status:** `done` (Part 1 `done`, Part 2 `done`, Overview Self-audit `[x]`).
- **Completed / verified:**
  - Installed packed local candidate `zelavis@2.0.0-alpha.47` onto the disposable native Linux x86_64 KVM host (Ubuntu 24.04.5 LTS, kernel 6.8, API 12); automatic Firecracker guest assembly produced `/etc/zelavis/firecracker/2.0.0-alpha.47` (no `APP_VERSION`).
  - `kvm-preflight.py` (exit 0), `qualify-kvm-guest.mjs --check` (exit 0), and `qualify-kvm-guest.mjs --run-disposable` (exit 0, `attempts: 8`, `errors: 0`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`) all passed after fixing `kvm-live.mjs` (`--kill-who=main` for systemd 255 nested cgroups + `401` session refresh for >5-minute drills).
  - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47` exited 0 on disposable Debian 13 (systemd 257, Docker 29.10.2, `mv --exchange`) with the freshly staged candidate (`docker-project-runtime.test.mjs` 22/22, `linux-project-isolation.test.mjs` 1/1) after fixing `_signed-operation.mjs` (`chmod 0o755` on copied test artifacts).
  - Final Section 7 verification suite (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 sequentially with `TMPDIR=/private/tmp` after final edits.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 4: 2026-12-23 (isolated pre-handover upgrader + step 3 green + final self-audit)
- **Overview Status:** `in progress` (part 1 `done`, part 2 `partly done` with steps 1, 2, 3, 5 `[x]` and only step 4 `[!]`, overview self-audit `[x]`).
- **Implemented / verified:**
  - Implemented owner-approved isolated pre-handover upgrader (`packages/zelavis/src/adapters/runtime/_isolation-state-upgrade.ts`) wired into `_node-runtime-selection.ts` strictly for pre-`1d5814727f` -> unified-isolation crossings, with `VACUUM INTO` recovery backup and unit tests (`packages/zelavis/test/isolation-state-upgrade.test.mjs`, 3/3).
  - Fixed a real `withDataLayout` race in `packages/zelavis/src/project.ts` (keep `autoMigration: { state: "running" }` until `migrateData` finishes finalization) with a regression test in `packages/zelavis/test/project-managed-data-layout.test.mjs`, and settled `formatFrom !== formatTo` auto-migration before the rollback drill in `distribution/scripts/qualify-installed-update.mjs`.
  - All Part 2 Step 3 gates passed with exit 0 (`release:qualify:update`, `release:qualify:conversion`, `release:qualify:history`, `release:qualify:backups`).
  - Re-ran all section 7 gates plus `release:qualify:native` and `release:qualify:backups` sequentially with `TMPDIR=/private/tmp` after final edits: `verify`, `ci:ui`, `docs:check`, `distribution:test` (87/87), `scripts/test/*.test.mjs` (65/65), `git diff --check`, `release:qualify:native`, `release:qualify:backups` — all exit 0.
- **Remaining blocker:**
  1. **Part 2 step 4 (`[!]`):** Disposable native Linux KVM / systemd host with `ZELAVIS_LAB_FILE` unavailable on this macOS machine.
  2. Unrun optional external gates: `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 5: 2026-12-24 (Part 2 Step 4 live KVM + hardened isolation green; overview `done`)
- **Overview Status:** `done` (Part 1 `done`, Part 2 `done`, Overview Self-audit `[x]`).
- **Completed / verified:**
  - Installed packed local candidate `zelavis@2.0.0-alpha.47` onto the disposable native Linux x86_64 KVM host (Ubuntu 24.04.5 LTS, kernel 6.8, API 12); automatic Firecracker guest assembly produced `/etc/zelavis/firecracker/2.0.0-alpha.47` (no `APP_VERSION`).
  - `kvm-preflight.py` (exit 0), `qualify-kvm-guest.mjs --check` (exit 0), and `qualify-kvm-guest.mjs --run-disposable` (exit 0, `attempts: 8`, `errors: 0`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`) all passed after fixing `kvm-live.mjs` (`--kill-who=main` for systemd 255 nested cgroups + `401` session refresh for >5-minute drills).
  - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47` exited 0 on disposable Debian 13 (systemd 257, Docker 29.10.2, `mv --exchange`) with the freshly staged candidate (`docker-project-runtime.test.mjs` 22/22, `linux-project-isolation.test.mjs` 1/1) after fixing `_signed-operation.mjs` (`chmod 0o755` on copied test artifacts).
  - Final Section 7 verification suite (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 sequentially with `TMPDIR=/private/tmp` after final edits.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 3: 2026-12-23 (part 2 continuation + overview self-audit)
- **Overview Status:** `in progress` (part 1 `done`, part 2 `partly done` with steps 3 and 4 `[!]`, overview self-audit `[x]`).
- **Implemented / verified:**
  - Fixed unprivileged `EACCES` on `/opt/zelavis/installation.json` in `distribution/scripts/qualify-history.mjs` (`native-remove` now reads `basename(await realpath('/opt/zelavis/current'))`) and guarded `fresh-native` `project.json` + version-refusal assertions for `hardened-os` hosts in `distribution/scripts/qualify-installed-update.mjs`.
  - Split `release:qualify:history` `native` container (`2.0.0-alpha.42` -> `2.0.0-alpha.46` layout-2-to-5 migration, restarts, retained cleanup, SDK removal, receipt) passed completely, resolving the earlier `alpha.46` `nexus` `401` failure.
  - Re-ran `release:qualify:update`, `release:qualify:conversion`, and `release:qualify:history` (`managed` container) and proved with a clean detached worktree at unchanged `bb47a3589ab9f451981efdf97416fbb988c9df96` that the remaining candidate-handover failure (`Runtime handover failed: Project <id> has no driver for its locked isolation mode undefined.`) is 100% pre-existing from unpublished commit `1d5814727f` (`feat(isolation): unify project isolation runtimes`).
  - Re-ran all section 7 gates sequentially with `TMPDIR=/private/tmp` after the final edits: `verify` (exit 0), `ci:ui` (exit 0), `docs:check` (exit 0), `distribution:test` (87/87, exit 0), `node --test scripts/test/*.test.mjs` (65/65, exit 0), `git diff --check` (exit 0), plus `native-release.test.mjs` (6/6), `capability-parity.test.mjs` (3/3), skills mirror parity, and `@zelavis/app` removal scan.
- **Open blockers (cannot be closed without owner action):**
  1. **Part 2 step 3 (`[!]`):** Pre-existing unpublished commit `1d5814727f` requires `project.isolationMode` during Platform handover (proven on unchanged `bb47a3589a`), blocking `release:qualify:update`, `release:qualify:conversion`, and `release:qualify:history` from every published npm release (`alpha.25`–`alpha.47`). Requires an explicit owner decision (upgrade path for pre-`isolationMode` records vs clean-break waiver covering `1d5814727f`).
  2. **Part 2 step 4 (`[!]`):** Disposable native Linux KVM / systemd host with `ZELAVIS_LAB_FILE` unavailable on this macOS machine.
  3. Unrun optional external gates: `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 5: 2026-12-24 (Part 2 Step 4 live KVM + hardened isolation green; overview `done`)
- **Overview Status:** `done` (Part 1 `done`, Part 2 `done`, Overview Self-audit `[x]`).
- **Completed / verified:**
  - Installed packed local candidate `zelavis@2.0.0-alpha.47` onto the disposable native Linux x86_64 KVM host (Ubuntu 24.04.5 LTS, kernel 6.8, API 12); automatic Firecracker guest assembly produced `/etc/zelavis/firecracker/2.0.0-alpha.47` (no `APP_VERSION`).
  - `kvm-preflight.py` (exit 0), `qualify-kvm-guest.mjs --check` (exit 0), and `qualify-kvm-guest.mjs --run-disposable` (exit 0, `attempts: 8`, `errors: 0`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`) all passed after fixing `kvm-live.mjs` (`--kill-who=main` for systemd 255 nested cgroups + `401` session refresh for >5-minute drills).
  - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47` exited 0 on disposable Debian 13 (systemd 257, Docker 29.10.2, `mv --exchange`) with the freshly staged candidate (`docker-project-runtime.test.mjs` 22/22, `linux-project-isolation.test.mjs` 1/1) after fixing `_signed-operation.mjs` (`chmod 0o755` on copied test artifacts).
  - Final Section 7 verification suite (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 sequentially with `TMPDIR=/private/tmp` after final edits.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 4: 2026-12-23 (isolated pre-handover upgrader + step 3 green + final self-audit)
- **Overview Status:** `in progress` (part 1 `done`, part 2 `partly done` with steps 1, 2, 3, 5 `[x]` and only step 4 `[!]`, overview self-audit `[x]`).
- **Implemented / verified:**
  - Implemented owner-approved isolated pre-handover upgrader (`packages/zelavis/src/adapters/runtime/_isolation-state-upgrade.ts`) wired into `_node-runtime-selection.ts` strictly for pre-`1d5814727f` -> unified-isolation crossings, with `VACUUM INTO` recovery backup and unit tests (`packages/zelavis/test/isolation-state-upgrade.test.mjs`, 3/3).
  - Fixed a real `withDataLayout` race in `packages/zelavis/src/project.ts` (keep `autoMigration: { state: "running" }` until `migrateData` finishes finalization) with a regression test in `packages/zelavis/test/project-managed-data-layout.test.mjs`, and settled `formatFrom !== formatTo` auto-migration before the rollback drill in `distribution/scripts/qualify-installed-update.mjs`.
  - All Part 2 Step 3 gates passed with exit 0 (`release:qualify:update`, `release:qualify:conversion`, `release:qualify:history`, `release:qualify:backups`).
  - Re-ran all section 7 gates plus `release:qualify:native` and `release:qualify:backups` sequentially with `TMPDIR=/private/tmp` after final edits: `verify`, `ci:ui`, `docs:check`, `distribution:test` (87/87), `scripts/test/*.test.mjs` (65/65), `git diff --check`, `release:qualify:native`, `release:qualify:backups` — all exit 0.
- **Remaining blocker:**
  1. **Part 2 step 4 (`[!]`):** Disposable native Linux KVM / systemd host with `ZELAVIS_LAB_FILE` unavailable on this macOS machine.
  2. Unrun optional external gates: `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session 5: 2026-12-24 (Part 2 Step 4 live KVM + hardened isolation green; overview `done`)
- **Overview Status:** `done` (Part 1 `done`, Part 2 `done`, Overview Self-audit `[x]`).
- **Completed / verified:**
  - Installed packed local candidate `zelavis@2.0.0-alpha.47` onto the disposable native Linux x86_64 KVM host (Ubuntu 24.04.5 LTS, kernel 6.8, API 12); automatic Firecracker guest assembly produced `/etc/zelavis/firecracker/2.0.0-alpha.47` (no `APP_VERSION`).
  - `kvm-preflight.py` (exit 0), `qualify-kvm-guest.mjs --check` (exit 0), and `qualify-kvm-guest.mjs --run-disposable` (exit 0, `attempts: 8`, `errors: 0`, `missingAcknowledged: 0`, `firstSuccessMs: 20230`, `stableMs: 353964`, `cleanup: "clean"`) all passed after fixing `kvm-live.mjs` (`--kill-who=main` for systemd 255 nested cgroups + `401` session refresh for >5-minute drills).
  - `bash distribution/scripts/qualify-linux-isolation.sh 2.0.0-alpha.47` exited 0 on disposable Debian 13 (systemd 257, Docker 29.10.2, `mv --exchange`) with the freshly staged candidate (`docker-project-runtime.test.mjs` 22/22, `linux-project-isolation.test.mjs` 1/1) after fixing `_signed-operation.mjs` (`chmod 0o755` on copied test artifacts).
  - Final Section 7 verification suite (`verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`) exited 0 sequentially with `TMPDIR=/private/tmp` after final edits.
- **Unrun optional external gates:** `release:qualify:hosting` (`STRIPE_TEST_SECRET_KEY` unset) and live public `release:qualify:domains` (`ZELAVIS_QUALIFY_DOMAINS_SSH` unset).
- No commits, pushes, publishes, unpublishes, or deployments performed.

### Session: 2026-12-25 (the waiver is withdrawn; published state is upgraded)
- The one-time waiver above no longer stands: `ae6ca96695` removed it from `AGENTS.md`, so the published native Project
  state needs an automatic upgrader. The upgrader in that commit, and `_isolation-state-upgrade.ts` from part 2, converted
  the store while the previous release still served it, and no pinned engine up to `2.0.0-alpha.47` could start afterwards.
  Both are replaced.
- What stands now: `packages/zelavis/src/adapters/runtime/_project-state-upgrade.ts` (Platform records, both directions),
  `packages/zelavis/src/adapters/_pre-role-engine.ts` (running a pinned earlier engine),
  `zelavis-services/hosting/src/state-upgrade.ts` (Hosting plans and provisions) and `zelavis migrate-source` (client code).
  `release:qualify:native-upgrade` proves them on published releases. "Incompatible historical native state never enters
  the candidate" in part 2 is superseded: that gate brings exactly that state to the candidate.
- Supported paths and limits: `website/pages/architecture/updates/index.md`, "Updating from a release up to 2.0.0-alpha.47".
