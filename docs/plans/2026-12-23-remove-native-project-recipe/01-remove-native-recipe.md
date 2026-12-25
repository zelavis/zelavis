# Remove the native recipe across the product
Job: write a plan to get rid of @zelavis/app entirely, native projects should just be Zelavis running in the project role with a single version. Keep recipes for third-party apps like WordPress. Don't plan to write any backwards compatibility code because nobody is using us we can afford this.
Date: 2026-12-23
Status: done
Verified-at: bb47a3589a
Part: 1 of 2. Read [00-overview.md](00-overview.md) first.

To start:    Execute the plan in docs/plans/2026-12-23-remove-native-project-recipe/01-remove-native-recipe.md. Start with its section 8.
To continue: Continue the plan in docs/plans/2026-12-23-remove-native-project-recipe/01-remove-native-recipe.md. Start with its section 8.

## Progress
- [x] 1. Record the unchanged baseline (2026-12-23) — HEAD bb47a3589ab9, all section 7 checks and app-recipe.test.mjs (4/4) exit 0.
- [x] 2. Replace the native contract and remove the package in one change (2026-12-23) — empty-catalog native create verified; pnpm run build && pnpm run typecheck exit 0.
- [x] 3. Prove Project isolation, ownership and recovery under failure (2026-12-23) — all native/recipe/isolation/failover/snapshot suites pass (including fixed `recipeMapOf` default and `upgrade` option validation without mutating `get()`).
- [x] 4. Verify creation, version controls and hosting in the dashboard (2026-12-23) — `@zelavis/ui test` (97/97), `@zelavis/hosting test` (8/8, including `zelavis: false` omission refusal and forged `kind` refusal), and `pnpm run ci:ui` exit 0.
- [x] 5. Reconcile guidance, package contents and release notes (2026-12-23) — updated `AGENTS.md`, `docs/references/*`, `.agents/skills/zelavis-release-maintainer/SKILL.md` (mirrored to `.claude/skills/`), READMEs, website docs, added `.changeset/native-project-engine.md`; `pnpm test:repo-rules` (22/22), `pnpm run docs:check`, and removal scan exit clean.
- [x] 6. Self-audit (2026-12-23) — reviewed diff and `_node-project-role.ts`, fixed 5 `check:tigerstyle` `unchecked-json-cast` findings and 3 test-fixture updates; full section 7 gates exit 0.

## 0. Summary and finish line

Remove the workspace package and every live dependency on it. Run native Projects directly through the Project role. Deliver the contract and every consumer together so no intermediate state supports two formats.

- **In scope** — Project records and intents, creation and updates, engine qualification, local and remote hosts, isolation, Gateway, SDK, HTTP, CLI, dashboard, hosting, distribution files, tests and guidance.
- **Done means** — Section 3 describes the only accepted format. A fresh Platform with zero recipes creates a usable native Project. All tests below pass including packed contents, permissions, restart, exact switching, policy divergence, deletion and third-party recipe lifecycle. No live reference or fabricated recipe remains. Part 2 independently qualifies installed artifacts and the release matrix before shipping.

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

**P3.** Paths abbreviated in this part use **Z** = `packages/zelavis`, **S** = `packages/zelavis/src`, **A** = `packages/zelavis/src/adapters`, **T** = `packages/zelavis/test`, **U** = `packages/zelavis/services/zelavis-ui`, **H** = `zelavis-services/hosting`. Braces in Files expand each listed path. The source inventory at the end of section 4 gives additional affected paths and first matching lines. Search again if HEAD changes.

- `S/project.ts:117,147–197,372–384,450–473,556–566,603–611,702–719` requires `recipe: ZelavisProjectRecipeLock`, makes `engineVersion?: string` optional and repeats the recipe in execution and intent. At 3074–3135, `const recipeName = input.recipeName?.trim() || DEFAULT_PROJECT_RECIPE_NAME;` forces every creation through acquisition before version selection. At 1723 it unconditionally reads the lock. At 3338 clones read `source.recipe.name`.
- At 1650–1665 the condition is `version && version !== recipe.version`. At 2643–2654 the policy checks `isAutoUpdateEligible(project.recipe.version, status.version, policy, currentDate.getUTCHours())`, then calls `manager.upgrade(project.id, { restart: true })`. At 3791 the driver can select a different target. In memory a parent advertising recipe 1.0.1 approved a patch from 1.0.0, then selected an engine carrying recipe 2.0.0. The stable-only check excludes current alphas. Keep that protection.
- `A/projects/_node-project-runtime.ts:673–693` currently ends with `return { engineVersion: selected.version, recipe: app.recipe };`. `A/runtime/_node-runtime-catalog.ts:104–119` obtains the latter from the release's bundled service. `A/projects/_node-project-release.ts:44–80,88–96` unconditionally copies, checks and restores that tree. `A/runtime/_node-project-host.ts:51–64` verifies the snapshot independently of the worker.
- `S/isolation/registry.ts:164–193,269–309` combines immutable assignment with recipe requirements. `S/platform/project-gateway.ts:561,659` uses managed status for traffic. `S/platform/public-domain-forwarder.ts:230` tests the package name for Auth. Preserve the distinction between ordinary native Auth, third-party site traffic and private managed integration.
- `U/app/projects-pages.ts:101–135,249–274,378–434` picks the package by name, disables submit on an empty catalogue and shows both upgrade surfaces. `H/src/provisions.ts:27–46,104–116,171–180` uses a package constant for quota checks and replay. Preserve `const provision = yield* reserve(id, { ...input, name: normalized });` followed by fulfillment. Never let an omitted recipe escape a plan limit.

**Traps.** A recipe can use the native runtime family. An owned frontend is a Project with a recipe. A managed integration runs Project-role Zelavis and still needs its recipe. A missing lock in corrupt data confers no native authority. A matching numeric version alone does not establish a trusted engine. Unrelated `@zelavis/app-auth-*` packages and the application Tenant are real features.

## 2. Design

**Authority and persistence.** The Platform alone selects an assignment and writes the `projects` System Store row, under the existing per-ID lifecycle permit. The driver owns the prepared `project.json`, verified release snapshots and handover journal. The Project owns its private runtime, Auth database partition, sharded data, services and workloads. Preserve the existing Gateway, grants, writer leases, placement generations, resource budgets and deletion participants. No new store or table.

1. **Identity at every ingress.** Reserve kind `zelavis` for direct native creation. Require the exact engine version and native runtime family. Reject ambiguous combinations at API, registry read, intent recovery, driver dispatch, snapshot installation, guest and engine open. For recipe records require a valid lock, never let a normalized recipe name collide with the reserved kind or select the frontend path. Do not repair a damaged identity into a valid one.
2. **Policy before activation.** Resolve one concrete release. For a new Project first admit a driver under existing isolation policy using the requested version, then resolve the exact engine it can actually run. Installed process defaults to the newest qualified release. Checkout and fixed drivers use `ZELAVIS_VERSION` (`S/version.ts:4`) and reject unsupported explicit selection. Do not downgrade isolation to satisfy a version request. Once prepared, restart, clone, recovery, adoption and parent upgrade preserve the pin. A checkout with a different version refuses the record.
3. **Single source for updates.** Reuse the versions endpoint for the current pin and candidates. No native recipe status or second update notice. Manual default upgrade selects the newest eligible later version. Same version returns conflict. An explicit switch may go backwards only when data format, placement and driver permit. For opt-in auto updates, select the greatest available stable version passing the existing channel and UTC window against the engine pin. Pass that exact version through policy, preflight, layout decision, preparation and commit. Recheck source pin, policy, window, deletion and placement under permit before mutation. Fail on drift and retry from a new reconciliation. Never call an unqualified latest selection after approval. Reuse an inventory per reconciliation pass, no full verification or per-Project scans of disk in list rendering. For recipe Projects retain channel checks on the final acquired recipe before replacing the lock.
4. **Failure and interruption.** Stage without opening live data. Revalidate exact release and digest, snapshot, save intent, drain, fence the former writer, probe the candidate, durably select, commit registry and descriptor, then reopen. Keep the existing supervisor's order and rollback callbacks. On a stopped switch restore the previous prepared descriptor and data on failed commit. On live interruption recover only from proved journal selection, never a version guess. If neither choice is proved, refuse admission. A deletion tombstone wins. Preserve existing layout migration, tenant data, backup retention and timeouts. Do not wait for a second acquisition of the same lifecycle permit.
5. **Bounds.** Preserve P2, Project ID limit 256, exact version length 64, at most ten recipe history entries, one nested integration workload, error tail 4000, 64 MiB/20,000 remote files, guest 64 KiB and start timeout 90 s. Existing admission limits, cleanup on abort, ownership and canonical path checks stay. Reject extra files for native snapshots. No new polling loop.

**Deleted and rejected.** Delete the whole package and the native recipe lock, name, menu registration, recipe history, artifact, lookup, clone input, upgrade and guest version. A built-in registry stub or a recipe named `zelavis` would reintroduce a second identity. Preserve actual recipe workflows including managed app continuity and install approvals.

**Decisions taken for the user.** Reserve the existing kind and keep `engineVersion` as the sole public native version. Preserve current third-party kind strings and wire names. Use one explicit native permission in Hosting limits with separate actual recipe names. Keep the existing node handover protocol for Platform and managed hosts. Require current-format engine capability for native selection only, so other roles keep their own contracts.

**Needs from the user** — None for this part. Part 2 records independent hardware evidence.

## 3. Contracts

The following are **NEW replacement shapes** in `S/project.ts` and `S/sdk/fetch.ts:1247–1259`. Existing names stay unless explicitly removed. Declarative fragments below specify the final code contract. Keep unchanged fields, comments, optionality and exports outside the stated replacements.

```ts
type ZelavisProjectTarget =
  | { kind: "zelavis"; engineVersion: string; recipe?: never }
  | { kind: ZelavisProjectKind; recipe: ZelavisProjectRecipeLock; engineVersion?: never };

type ZelavisProjectDescriptor = {
  id: string;
  name: string;
  runtimeKind: ZelavisProjectRuntimeKind;
  isolationMode?: string;
  storageReady?: true;
  ownerProjectId?: string;
} & ZelavisProjectTarget;

type ZelavisProjectCreateInput = {
  name: string;
  id?: string;
  start?: boolean;
  ownerProjectId?: string;
} & (
  | { engineVersion?: string; recipeName?: never; method?: never; softwareVersion?: never }
  | { recipeName: string; engineVersion?: never; method?: string; softwareVersion?: string }
);

type ZelavisProjectRuntimeUpdate = {
  readonly previous: RuntimeRelease;
  readonly target: RuntimeRelease;
} & (
  | { readonly mode: "engine"; readonly recipe?: never; readonly host?: never; readonly workload?: never }
  | { readonly mode: "engine"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: never; readonly workload?: never }
  | { readonly mode: "recipe"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: true; readonly workload?: never }
  | { readonly mode: "integration"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: true; readonly workload?: ZelavisProjectRuntimeUpdate }
);
```

- Preserve readonly modifiers on update fields. Use intersections for `ZelavisProjectRecord` and the prepared descriptor type where interfaces extended a union. Retain the recipe lock in `S/project.ts:147–171` without changes. Recipe-only status and history are forbidden on native records. In `ZelavisProjectRuntimeUpdateIntent` keep id, startedAt, execution and error. Replace both Picks with `ZelavisProjectTarget & { recipeHistory?: readonly ZelavisProjectRecipeUpgrade[] }`, restrict history to recipes, verify matching arms and exact previous/target selections. A third-party Project using the generic Node host can also run engine handover with a frozen recipe. Bind the second engine arm only to recipe-backed previous and target. Native must have no recipe anywhere in the intent.
- `ZelavisProjectKind` is an open string. Narrow by validated recipe presence, enforce kind exclusivity at runtime. Reject missing or mixed identities, explicit nulls, invalid IDs, unknown modes and malformed assignments before side effects. Keep `normalizeProjectId` and `normalizeProjectName` (`S/project.ts:921–962`), `isExactVersion` and `compareVersions` (`S/updates.ts:85–98`). A recipe lock requires nonempty name, specifier, title, version, supported families and the existing verified digest where required. Keep every install, managed and isolation constraint. Require `runtimeKind: "native"` for direct Zelavis. The API may never accept role, kind, isolation assignment, authority, arbitrary owner or a lock supplied by a client.
- **NEW driver signature replacements** at `S/project.ts:564–566,607–610` and wrappers. Use `resolveVersion?(project: Readonly<ZelavisProjectDescriptor>, version?: string): Promise<{engineVersion: string} | undefined>` only for native Projects. At creation supply an in-memory provisional native descriptor with the requested exact version or the local host version, and pass the actual optional request separately. Never persist provisional state. For a driver without a resolver use the local release only for implicit creation. Installed drivers must fail on unavailable selection. For a same-pin clone on fixed drivers use implicit creation with an internal equality precondition before provisioning. Replace prepare with `prepare(project: ZelavisProjectRecord, recipe: ZelavisProjectRecipeLock | undefined): Promise<void>`. Supply undefined only on validated direct Projects. Keep the lock argument on third-party calls. The isolation selection parameter formerly taking a lock becomes **NEW** `{ kind:"zelavis"; recipe?:never } | { kind:"recipe"; recipe:ZelavisProjectRecipeLock }` before final assignment. Retain separate requested version and owner arguments and existing return types.
- **NEW native qualification** — Add `projectRole: true` to the verified runtime artifact metadata at `A/runtime/_node-runtime-artifact.ts:69–73`. Derive it from a current engine build, never a request. Require it on native inventory, explicit selection and execution in the verifier after checking authenticity. Set the flag only when the verified inventory includes both the compiled validator `platform/dist/adapters/_node-project-role.js` and the existing Project engine entrypoint as regular files. Check those files and digests again at native selection. Re-sealing a release lacking the validator must never grant the capability. No import of unverified code. No second semantic version. Keep Platform and managed integration catalogue paths independent. Keep snapshot `RuntimeRelease` pairs with lowercase SHA-256 digests per `S/core/runtime/handover.ts:10–18`. Installed descriptor's private engine evidence must agree exactly with the pin. Never accept an absent digest for installed native execution.
- **NEW private selection contract** — Extend the options of `createNodeRuntimeCatalog` at `A/runtime/_node-runtime-catalog.ts:39–55` with `readonly requireProjectRole?: true`. Set it only on direct native paths, including the global native versions query. Keep the cached advertisement role-neutral, carrying the declared capability internally. Apply the filter after cache lookup. Mark missing capability unavailable with a reason before choosing latest. Recheck it against verified bytes on both fresh and remembered results in `verified`, including `resolve` with an explicit digest. Do not silently retry another release after verification failure. At `A/_node-project-runner.ts:54–69` and `A/runtime/_node-project-engine-verifier.ts:7–17` use the new strict internal argv `directory rootOwned native|recipe|integration version [digest]`. Derive the target from verified descriptor identity and the trusted integration setting. Reject unknown or contradictory choices. Require a digest for native and recipe, omit it only for integration. Digest presence alone cannot distinguish the two. No changes to the common host protocol. Test a shared catalogue cache, an unqualified newer release, an invalid requested pin, and a recipe using the same installed Node runner.
- **HTTP/SDK input** — Use the create union above with readonly fields, omit internal owner, add `installHostPackages?: boolean` only to the recipe arm. Reject present blank recipe names, simultaneous engine/recipe, method, software or host-package approval on native, and non-boolean start. On ordinary recipe creation omit engine. An unavailable recipe, including a request for the removed package, fails normal acquisition. Never reinterpret it as a native request or register an alias. On upgrade accept exactly `{engineVersion?:string; restart?:boolean; async?:boolean}` for native, `{recipeName?:string; restart?:boolean; async?:boolean; dataLayoutOnly?:boolean}` for recipes. Layout-only cannot change a lock. Reject cross-family changes and recipe options on native even if false. Keep `switchVersion` body's `{version:string}` and the full `ZelavisProjectVersions` output at `S/project.ts:489–499`. Never use two independently writable version values.

### HTTP, SDK and CLI parity

Paths below follow the configured API base plus `/runtime`. Keep operation IDs, envelope errors, auth and pagination. All SDK calls are on `client.projects` and return Promises. CLI prefix is `zelavis projects`, with `--json` returning the corresponding wire envelope. Keep current asynchronous progress semantics.

| Method and path | Access | SDK / CLI | Result |
| --- | --- | --- | --- |
| GET /project-recipes | authenticated | `recipes()` / `recipes` | 200 `{projectRecipes}`, only real app recipes, possibly empty |
| POST /projects | projects.create, separately server.packages.install for approved host packages | `create(input)` / `create NAME [--id ID] [--no-start]`, native `[--engine-version EXACT]` or `--recipe NAME [--method ID] [--software-version V] [--install-host-packages]` | 201 `{project}` |
| GET /project-versions | projects.list | `versions()` / `versions` | 200 version inventory |
| GET /projects/:projectId/versions | project.view | `versions(id)` / `versions ID` | 200 version inventory or selectable false with reason |
| POST /projects/:projectId/version | project.runtime.manage | `switchVersion(id,version)` / `switch-version ID --engine-version EXACT` | 200 `{project}` |
| POST /projects/:projectId/upgrade | project.runtime.manage | `upgrade(id,input?)` / `upgrade ID [--engine-version EXACT or --recipe NAME] [--restart] [--async]` | 200 or 202 `{project}` |
| GET / PUT /projects/:projectId/update-policy | project.view / project.runtime.manage | `updatePolicy(id)` / `setUpdatePolicy(id,policy)`, `update-policy ID` / `set-update-policy ID --data JSON` | 200 policy envelope, manual default, patch or minor, optional UTC window |

Sources: `S/index.ts:5731–5758,6579–6624,6663–6679,6710–6769,6941–7079`, `S/sdk/fetch.ts:1756–1796,3422–3474`, `S/cli/projects.ts:14,110–135,185,221–225,415–464,493–515`. Keep project.view and project.runtime.manage scoped to the path ID. Preserve list filtering. Update specs, API explorer descriptions and Assistant operation descriptions. CLI errors still exit nonzero, SDK rejects with HTTP status. Follow `projectErrorResponse` at `S/index.ts:2029–2053` for `ZelavisProjectValidationError` 400, unauthenticated 401, forbidden 403, `ZelavisProjectNotFoundError` 404, `ZelavisProjectConflictError` and unsatisfied isolation 409, `ZelavisProjectRuntimeError` 503, unexpected failures 500. Validate before scheduling or approving packages. An accepted async job reports subsequent failure through existing progress.

**Hosting** — In `H/src/plans.ts:9–20,30–47` use **NEW** `limits: {projects:number; zelavis:boolean; recipes?:readonly string[]}`. Require 1–20 Projects, one or more enabled choices, 1–20 unique valid names when supplied. Explicit `zelavis` controls native permission. Absent recipes means none. In `H/src/provisions.ts:8–21` keep strict input `{name:string;recipeName?:string}`, provision and list item recipeName optional only when native. Persist **NEW** `kind:"zelavis"|"recipe"` on the provision with recipeName required solely for the latter. Never accept kind in customer input. Keep existing reservation states, transaction, grants, expiry and quota. Omission on a recipe-only plan returns 409 `recipe_not_in_plan`. Do not change global plan provisioning authority.

**Dashboard** — Mounted Projects route, query `new=1`, no recipe parameter selects Zelavis. An explicit unknown recipe blocks submission, never silently falls back. Clear incompatible query keys on a choice change. Use `versionProject` and `engineVersion` for existing native Projects. Show one current version and Manage version when authorized and selectable. Keep layout warning, recovery, failed async upgrade and retry rendering without a recipe. Managed Updates/Settings retain recipe version and integration status. No raw driver target or extra dashboard.

## 4. Execution steps

### 1. Record the unchanged baseline

**Goal and files.** Record revision, working changes, package tree and behavior before edits. Depends on no prior work. Read P1–P3, `T/project-engine-versions.test.mjs:7–66`, `T/project-update-policy.test.mjs:26–51,89–144` and `U/package.json:55–61`. Preserve the owner's changes. Do not delete existing development Projects. Run section 7 and all existing focused commands below on the unchanged tree. Record actual failing commands and evidence. No hardware needed. Confirm the current tests couple the two versions by `recipe: recipe(version)`. Add the first failing assertions from step 2 to its test file only when starting step 2.

**Done when / check** — `git status --short`, `git rev-parse HEAD`, section 7 and `node --test packages/zelavis/services/zelavis-app/test/app-recipe.test.mjs` have recorded results. Expect 0. The deleted package's own suite is baseline only. Transfer relevant assertions to the permanent tests before removal.

### 2. Replace the native contract and remove the package in one change

**Goal.** Implement sections 2–3 as one dependency-closed edit. Depends on 1. Files are listed below and in the inventory. These work items form one build boundary because a required Project field is consumed by all drivers and clients. Write negative and positive tests alongside each item. Run the new native-create assertion before production edits and confirm it fails on the required recipe, then exercise the entire change.

1. **Types and persistence.** Apply P3 replacements to `S/project.ts:117–197,372–384,450–473,556–610,702–719,789,1409,1479–1511,1683–1799`. Change `normalizeStoredProject`, `readStoredExecution` and `readStoredRuntimeUpdate` to validate identity first. Preserve `readStoredRecipeLock` and verified definition overrides for recipe records only. Update `A/projects/_project-record-validation.ts:18–61` for both `projectDescriptorRecord` and `preparedProjectRecord`, including `projectForRemoteStart`. Share a small pure validation predicate with **NEW** `A/_node-project-role.ts` from section 3. It must do real work, validating a native descriptor's id, kind, runtime family, assignment, exact version and absence of recipe fields before worker open. Keep it independent of the database and full runtime. Reuse existing validation helpers rather than unchecked casts.
2. **Provisioning.** Delete `DEFAULT_PROJECT_RECIPE_NAME` and the package branch at `S/project.ts:902,1042–1053`. Branch on explicit valid recipe request before acquisition in `Projects.create` at 3074–3146. Keep the third-party acquisition and host-approval path intact. Check owner, existence, normalization, replica and storage checks on both paths. At 1033,1479–1552,2152,2223,2700 and 3320–3343 guard recipe-only fields. Native clones preserve the exact pin. Keep system use of owned frontends, refuse nested ownership. Pass explicit intent to `S/isolation/{index.ts:1,native/index.ts:19,registry.ts:85,164–193,269–309}`, `A/node.ts:691–704,842–864` and the recorded assignment wrappers. Never infer native eligibility because install metadata is missing.
3. **Engine and snapshots.** Delete `catalog.app` and imports at `A/runtime/_node-runtime-catalog.ts:9–11,104–119`. Implement P2 and section 3 metadata and checks at `A/runtime/{_node-runtime-artifact.ts:59–73,_node-runtime-hash-worker.ts:21–27,119,_node-project-engine-verifier.ts:7–17,_node-project-host.ts:51–64}` and `A/_node-project-runner.ts:54–69`. Preserve digest checks even on the fast path receiving an explicit digest. `A/projects/_node-project-runtime.ts:289–296,482–486,537–545,661–746,781–845` must resolve and return only the selected version for native Projects, prepare and stage only the pinned release, and avoid recipe work for them. Preserve the bound engine path. At lines 262–265,660,744,840 move `recipeUpdateMode: "engine"` out of the shared capabilities and return it only for recipe-backed Node workloads. Use `independentRuntimeVersion` and `zeroDowntimeUpdates` on native Projects. Retain the integration override at `A/projects/_local-project-runtime.ts:405` per `S/core/workload/index.ts:45–50`. `A/projects/_node-project-release.ts:25–112` must read and validate the descriptor before choosing the snapshot file set. Freeze, verify and restore native descriptor-only snapshots with the existing flush, digest, rename and recovery discipline. Refuse extra files, mismatch or symlinks. Recipe snapshots still require their exact tree. Keep the small host import footprint.
4. **Worker and router.** In `A/_node-project-engine.ts:98–170` validate the native descriptor against the executing version and skip `loadRecipeArtifact` and `lockedRecipe` insertion entirely for native. Keep the bundled identity frontend, bound integration backup path, Gateway proof and app shards. A recipe-backed Node service still loads its verified package. In `A/projects/_local-project-runtime.ts:289–354,407–462,528–557,647` select Node directly for a validated Zelavis Project. Check both ID-only adoption and descriptor dispatch. Never infer it from a missing manifest. Preserve frontend and custom runtime resolution and exact rollback. Narrow all recipe-only code in `A/recipes/` and the HTTP and container drivers before use. Preserve existing third-party runtime argument order. Guard managed traffic in `A/agent/_agent-engine-control.ts:95`, `S/platform/project-gateway.ts:561,659`. Use the validated native identity in `S/platform/public-domain-forwarder.ts:230`.
5. **Updates.** At `S/project.ts:1455–1469,1650–1665,2643–2659,3316–3318,3611–3859`, branch before recipe acquisition and before the recipe-dependent early return. Use the same selection for layout planning and apply. Match interrupted native work by exact previous/target pin and immutable release proof. Preserve live handover, intentional stopped transitions and needs-restart handling. Reuse `isAutoUpdateEligible` at 346–369 with exact versions and current policy. Compare valid recipe versions directionally, preserve unavailable and explicit third-party replacement behavior. Preserve manual default and never autoupdate unqualified, remote, deleting, owned, or unresolved Projects. Do not dispatch a queued upgrade with an unresolved latest target.
6. **Remote and guests.** `A/agent/_remote-project-snapshot.ts:13–22,43,104–118,133–151,182–200` currently assumes at least two files and a frozen tree. Require exactly one descriptor on native and no recipe or data files. Preserve the existing separate allow-list handling. Match Project ID and engine to advertised and receiving versions, reject different bytes on retry, create marker directory even without recipe files. Keep third-party minimum and verify package digest, name, version and safe paths. No transfer of live data, private authority or master secrets. For `A/firecracker/{_guest.ts:28–39,67–100,_firecracker-project-runtime.ts:28–53,86–91,116–162,196–208}` and `A/projects/_hardened-project-runtime.ts:32,59–63,110–114,138–144` remove second version, bundled package lookup and recipe argument data. Never clear engineVersion in the guest. Keep the exact release, resource policy, migration flags, disk ownership, profile validation and private health checks. Remove APP_VERSION, appVersion, expectedAppVersion and bundledAppVersion throughout `distribution/firecracker/prepare.sh:40–56,111`, `distribution/operations/zelavis.firecracker-project/v1/artifact:20,54–55,177`, `distribution/scripts/{qualify-kvm-guest.mjs:49,233,286–303,failover/kvm-live.mjs:64–76}`. Profile checksum inventory becomes exactly firecracker, jailer, vmlinux, rootfs.ext4 and VERSION. Preserve SHA256SUMS verification, root ownership and locked refusal on mismatch. Regenerate operation checksums via the existing build.
7. **Endpoints and consumers.** Implement section 3 at its cited handler, SDK and CLI paths. Replace unconditional `project.recipe.name` in text output with the native engine identity or real recipe identity. Update `S/assistant-tools.ts:1184` without changing approval behavior. Implement Hosting schemas, plan forms and quota enforcement in `H/src/{plans.ts:9–47,provisions.ts:8–46,104–116,171–180,dashboard.ts:113–154,251–263}` and `H/dashboard/{plans.html:32,customer.html:25}`. Handle retried reservations by comparing both target identity and name. Match real assigned IDs. Never grant a Project on mismatch. Apply dashboard state now at P3 paths, `U/app/{api.ts:8,project-upgrade-model.ts:4–25,44–55,project-pages.ts:32,299–344,navigation-menu.ts:270}` and related navigation consumers. Ensure the API decoder retains the exact version, verifies shape and preserves unrelated fields. Distinguish no selection from stale recipe URL. Show one Overview. No separate version action based on a package name.
8. **Packaging.** Remove all five tracked files of `Z/services/zelavis-app`, its workspace dependency, build/typecheck invocations and files entries (`Z/package.json:178–185,207–212,247`), its registration (`A/services/local-services.ts:293–300,541–548`) and deleted directory from `scripts/check-effect-usage.mjs:239`. Keep coverage of every surviving service. Replace release fixture with a surviving bundled package in `scripts/test/release-publish.test.mjs:15,145,185`. Remove obsolete frontmatter target in `.changeset/pre/eliminate-manifest-ts.md:3` retaining the other package and historical prose. Regenerate the workspace lock with `pnpm install --lockfile-only`, preserve client changes, then `pnpm install --frozen-lockfile`. No hand edits of build outputs or lockfiles. Adapt all current callers in the inventory including distribution, hosting and e-commerce fixtures. Remove dual-version setup and assertions in `zelavis-services/wordpress/scripts/check-runtime-handover.mjs:23–26,91–94` and `distribution/scripts/qualify-installed-update.mjs:425–429`. Assert actual engine, retained data and no recipe. Part 2 handles the cross-release test topology. No release until that passes.

**Imports.** In `S/project.ts` add `import { ZELAVIS_VERSION } from "./version.js";`. For **NEW** `A/_node-project-role.ts` use `import { isExactVersion } from "../updates.js";`, `import { isProjectIsolationMode } from "../project-isolation.js";`, `import { isRecord } from "../core/json-validation.js";`. Export **NEW** `isNativeProjectDescriptor(value: unknown): boolean`. In `A/_node-project-runner.ts` import `isNativeProjectDescriptor` from `"./_node-project-role.js"`. In `A/_node-project-engine.ts` add `import { isNativeProjectDescriptor } from "./_node-project-role.js";` and `import { ZELAVIS_VERSION } from "../version.js";`. In `A/projects/{_node-project-release.ts,_project-record-validation.ts}`, `A/agent/_remote-project-snapshot.ts` and `A/firecracker/_guest.ts` add `import { isNativeProjectDescriptor } from "../_node-project-role.js";`. Ensure this helper remains host-light. Keep isolation contracts inline at existing parameter sites. Remove now-unused recipe imports including `validatePluginPackageManifest`, `ZelavisProjectRecipeLock` and `normalizeProjectIsolationIntent` in the catalogue. Remaining edits and tests reuse existing module bindings, including Schema, Effect, assertions, local driver factories and fixtures. Follow test-specific imports in section 5.

**Done when / check** — New native tests failed first and then pass. All current imports, fixtures and package consumers typecheck. No dummy manifest. Run `pnpm run build`, `pnpm run typecheck`, the section 5 test commands and `pnpm run ci:ui` from root, exit 0. Stop the affected path if a proposed change needs to weaken a trust check or read old native state.

### 3. Prove Project isolation, ownership and recovery under failure

**Goal and files.** Depends on 2 and its new target, native validator and driver signature. Extend `T/{project-engine-versions,project-update-policy,project-data-layout-upgrade,project-cloning,runtime-project-host,runtime-recovery,project-recipe-artifact,project-recipe-runtime,remote-project-agent,firecracker-project-runtime,hardened-project-runtime}.test.mjs`, `distribution/test/kvm-guest.test.mjs:52–63,362–446`. Repair only the failed step 2 paths. P1–P3 govern the comparisons.

**Change.** Use `T/project-engine-versions.test.mjs:10–49`'s in-memory `platform(t, failCommit = false)`, recording the exact candidate seen by prepare and commit. Change the catalogue between the policy check and prepare. Inject cancellation at staging, journal selection and registry commit separately. Exercise a real throwaway Project with a frontend, a managed app and an owned server frontend. Check the same pin in the registry, descriptor and executing process before and after restart, including parent rollback. Preserve tests of every retired recipe-specific verification using a real fixture recipe. Include all failure cases in section 5. Existing imports suffice, add `import { access } from "node:fs/promises";` to `T/project-recipe-artifact.test.mjs` to assert ENOENT on the native recipe directory.

**Done when / check** — Matrix below passes, no second writer, cross-Project permission or recipe-only work on native startup. Run section 5 commands with exit 0. Stop on unproved ownership, preserve evidence and restore no live data by hand.

### 4. Verify creation, version controls and hosting in the dashboard

**Goal and files.** Depends on 2. Exercise R2 and P3 in `U/scripts/{test-route-parity.mjs:94–95,test-embedded-server-views.mjs:1041–1042,test-server-views.mjs:20}`, `U/tests/{project-cards,navigation}.test.mjs`, `H/test/{billing-fixture.mjs:160,hosting.test.mjs:127,hosting-pages.test.mjs:1}`. Use their existing browser, fixtures and imports. Repair steps 2–3 callers when required.

**Change.** Use real embedded Project creation for the empty catalogue case and server-view fixtures for multiple installed versions and failure. Assert the exact submitted body, single engine label and action, single accessible Overview, URL restoration, current pin after failure, managed recipe fields and blocked stale selection. Verify Hosting reservation and plan forms in section 5. Keep desktop/mobile geometry and non-default mount support. Use the existing screen loader and wait for server-confirmed completion. Only stop servers started by this test.

**Done when / check** — `pnpm --filter @zelavis/ui test`, `pnpm --filter @zelavis/hosting test`, `pnpm run ci:ui` all exit 0. No fixed ports or tests based only on screenshots.

### 5. Reconcile guidance, package contents and release notes

**Goal and files.** Depends on 2–4. Apply the owner exception and durable changes in section 6. Check `T/{published-package.test.mjs:149,bundled-core-services.test.mjs:21–68,exports.test.mjs:1}`, `scripts/test/release-publish.test.mjs:15,145,185`. No new imports. The package check currently expects `["zelavis-app", "zelavis-auth", "zelavis-marketplace", "zelavis-ui"]`. Expect exactly the remaining three bundled packages and validate their manifests and loaded services. Confirm a fresh consumer imports supported subpaths, creates a Project without a recipe and receives no recipe entry from its service catalogue. Use the fixture's isolated installed tree, never ambient workspace packages.

**Done when / check** — Section 6 is consistent, tests pass after rebuild, `pnpm test:repo-rules` and `pnpm run docs:check` exit 0. Run the following removal scan at root. Expect no live hits (rg exit 1), no tracked package files and no errors. Scan generated artifacts separately via the packed-package test. Preserve immutable historical evidence. Do not mask a stale hit by broadening exclusions.

```sh
git ls-files -- packages/zelavis/services/zelavis-app
rg --hidden --pcre2 -n '@zelavis/app(?![\w-])|services/zelavis-app\b|\b(APP_VERSION|expectedAppVersion|bundledAppVersion|appVersion)\b' packages zelavis-services distribution website examples scripts docs/references .agents .claude README.md pnpm-lock.yaml .changeset -g '!**/CHANGELOG.md' -g '!.changeset/pre/**' -g '!**/node_modules/**' -g '!**/dist/**'
```

For changes still unstaged use `git ls-files --deleted -- packages/zelavis/services/zelavis-app` to reconcile the index. All tracked entries must be deleted on disk. Check active changeset frontmatter and all manifest, build and test paths independently.

### 6. Self-audit

**Goal and files.** Depends on 1–5. Review the entire diff, new and deleted files and packed artifact against sections 0–5. Correct discrepancies in their original scope. Recheck every path where a null or missing recipe used to imply native authority, the clean-install boundary, and preservation of third-party hooks. No new imports. **Done when / check** — Repeat section 7, step 5 scan and section 5 commands after the final change. Record part 2 prerequisites and exact results in the report.

### Affected caller and fixture inventory

First relevant source lines at the verified revision. Includes secondary consumers. Narrow by the validated target wherever shared logic dereferences a recipe. Change a fixture according to what it proves. An unrelated Tenant string stays untouched.

```text
distribution/README.md:756
distribution/firecracker/prepare.sh:40
distribution/operations/zelavis.firecracker-project/v1/artifact:20
distribution/scripts/docker-backup.mjs:12
distribution/scripts/failover/kvm-live.mjs:64
distribution/scripts/qualify-backups.mjs:48
distribution/scripts/qualify-domains.mjs:696
distribution/scripts/qualify-history.mjs:110
distribution/scripts/qualify-hosting.mjs:237
distribution/scripts/qualify-installed-update.mjs:107
distribution/scripts/qualify-kvm-guest.mjs:49
distribution/scripts/qualify-shards.mjs:2
distribution/scripts/shards/platform.mjs:1
distribution/test/kvm-guest.test.mjs:52
distribution/test/writer-hosts.test.mjs:395
packages/zelavis/package.json:178
packages/zelavis/services/zelavis-ui/app/navigation-menu.ts:293
packages/zelavis/services/zelavis-ui/app/navigation-model.ts:23
packages/zelavis/services/zelavis-ui/app/project-pages.ts:32
packages/zelavis/services/zelavis-ui/app/project-upgrade-model.ts:5
packages/zelavis/services/zelavis-ui/app/projects-pages.ts:101
packages/zelavis/services/zelavis-ui/app/sidebar.ts:96
packages/zelavis/services/zelavis-ui/scripts/test-embedded-server-views.mjs:1041
packages/zelavis/services/zelavis-ui/scripts/test-route-parity.mjs:94
packages/zelavis/services/zelavis-ui/scripts/test-server-views.mjs:20
packages/zelavis/services/zelavis-ui/tests/navigation.test.mjs:338
packages/zelavis/services/zelavis-ui/tests/project-cards.test.mjs:51
packages/zelavis/src/adapters/_node-project-engine.ts:106
packages/zelavis/src/adapters/agent/_agent-engine-control.ts:95
packages/zelavis/src/adapters/agent/_remote-project-snapshot.ts:184
packages/zelavis/src/adapters/firecracker/_firecracker-project-runtime.ts:9
packages/zelavis/src/adapters/firecracker/_guest.ts:36
packages/zelavis/src/adapters/network/_http-pool-witness.ts:233
packages/zelavis/src/adapters/node.ts:691
packages/zelavis/src/adapters/project-runtime.ts:18
packages/zelavis/src/adapters/projects/_hardened-project-runtime.ts:32
packages/zelavis/src/adapters/projects/_http-project-runtime.ts:32
packages/zelavis/src/adapters/projects/_local-project-runtime.ts:14
packages/zelavis/src/adapters/projects/_node-project-release.ts:80
packages/zelavis/src/adapters/projects/_node-project-runtime.ts:38
packages/zelavis/src/adapters/projects/_project-record-validation.ts:5
packages/zelavis/src/adapters/projects/_server-frontend-project-runtime.ts:23
packages/zelavis/src/adapters/recipes/_managed-recipe-update.ts:26
packages/zelavis/src/adapters/recipes/_recipe-artifact.ts:185
packages/zelavis/src/adapters/recipes/_recipe-project-runtime.ts:20
packages/zelavis/src/adapters/recipes/_recipe-upgrade.ts:7
packages/zelavis/src/adapters/runtime/_node-runtime-catalog.ts:10
packages/zelavis/src/adapters/services/local-services.ts:293
packages/zelavis/src/cli/projects.ts:221
packages/zelavis/src/index.ts:6733
packages/zelavis/src/isolation/native/index.ts:10
packages/zelavis/src/isolation/registry.ts:4
packages/zelavis/src/platform/project-gateway.ts:561
packages/zelavis/src/platform/public-domain-forwarder.ts:230
packages/zelavis/src/project.ts:147
packages/zelavis/test/agent-adoption.test.mjs:42
packages/zelavis/test/agent-survivable-runner.test.mjs:132
packages/zelavis/test/app-shard-operator.test.mjs:36
packages/zelavis/test/app-shard-project-routes.test.mjs:72
packages/zelavis/test/app-shard-remote.test.mjs:2
packages/zelavis/test/assistant-approvals.test.mjs:191
packages/zelavis/test/assistant-provider.test.mjs:181
packages/zelavis/test/assistant-tools.test.mjs:310
packages/zelavis/test/auth-invitations.test.mjs:225
packages/zelavis/test/auth-registration-runtime.test.mjs:38
packages/zelavis/test/auth-roles.test.mjs:248
packages/zelavis/test/bun-adapter-services.test.mjs:30
packages/zelavis/test/bundled-core-services.test.mjs:21
packages/zelavis/test/catalogue-recipe-install.test.mjs:106
packages/zelavis/test/customer-project-access.test.mjs:38
packages/zelavis/test/diagnostics.test.mjs:138
packages/zelavis/test/docker-project-runtime.test.mjs:78
packages/zelavis/test/effect-lifecycle.test.mjs:34
packages/zelavis/test/email-service.test.mjs:368
packages/zelavis/test/firecracker-migration.test.mjs:58
packages/zelavis/test/firecracker-project-runtime.test.mjs:15
packages/zelavis/test/fixtures/managed-live-crash.mjs:20
packages/zelavis/test/fixtures/server-frontend-scenario.mjs:83
packages/zelavis/test/hardened-project-runtime.test.mjs:14
packages/zelavis/test/linux-project-isolation.test.mjs:12
packages/zelavis/test/local-project-placement-forwarding.test.mjs:14
packages/zelavis/test/mcp-server.test.mjs:506
packages/zelavis/test/platform-authoritative-project-dispatch.test.mjs:13
packages/zelavis/test/platform-foundation.test.mjs:161
packages/zelavis/test/platform-frontend-projects.test.mjs:109
packages/zelavis/test/platform-frontend-routing.test.mjs:91
packages/zelavis/test/platform-gateway-authority.test.mjs:208
packages/zelavis/test/platform-project-dispatch.test.mjs:10
packages/zelavis/test/platform-project-gateway.test.mjs:215
packages/zelavis/test/platform-project-lifecycle.test.mjs:73
packages/zelavis/test/platform-project-ownership.test.mjs:10
packages/zelavis/test/platform-project-placement.test.mjs:10
packages/zelavis/test/platform-public-domain-forwarding.test.mjs:374
packages/zelavis/test/project-cloning.test.mjs:264
packages/zelavis/test/project-crossing.test.mjs:33
packages/zelavis/test/project-data-layout-upgrade.test.mjs:12
packages/zelavis/test/project-dispatch-https.test.mjs:56
packages/zelavis/test/project-engine-versions.test.mjs:9
packages/zelavis/test/project-failover.test.mjs:107
packages/zelavis/test/project-host-loss.test.mjs:52
packages/zelavis/test/project-install-selection.test.mjs:44
packages/zelavis/test/project-lease-capability.test.mjs:119
packages/zelavis/test/project-lease-platform.test.mjs:61
packages/zelavis/test/project-managed-data-layout.test.mjs:182
packages/zelavis/test/project-recipe-artifact.test.mjs:27
packages/zelavis/test/project-recipe-runtime.test.mjs:217
packages/zelavis/test/project-recipe-upgrade.test.mjs:35
packages/zelavis/test/project-standby.test.mjs:75
packages/zelavis/test/project-update-policy.test.mjs:43
packages/zelavis/test/projects-sdk-cli-parity.test.mjs:359
packages/zelavis/test/published-package.test.mjs:149
packages/zelavis/test/recipe-backup.test.mjs:105
packages/zelavis/test/recipe-contract2.test.mjs:93
packages/zelavis/test/recipe-live-upgrade-platform.test.mjs:115
packages/zelavis/test/recipe-live-upgrade.test.mjs:80
packages/zelavis/test/recipe-managed-live-upgrade.test.mjs:33
packages/zelavis/test/recipe-project-runtime-wordpress.test.mjs:75
packages/zelavis/test/recipe-project-runtime.test.mjs:90
packages/zelavis/test/recipe-runtime-upgrade.test.mjs:124
packages/zelavis/test/remote-project-agent.test.mjs:51
packages/zelavis/test/runtime-catalog.test.mjs:19
packages/zelavis/test/runtime-engine-handover.test.mjs:20
packages/zelavis/test/runtime-platform-host.test.mjs:31
packages/zelavis/test/runtime-project-host.test.mjs:32
packages/zelavis/test/runtime-recovery.test.mjs:136
packages/zelavis/test/service-listed-update.test.mjs:123
packages/zelavis/test/service-principals.test.mjs:175
packages/zelavis/test/services-runtime.test.mjs:264
scripts/check-effect-usage.mjs:239
scripts/test/release-publish.test.mjs:15
website/AGENTIC_PLATFORM.md:57
website/components/agentic-section.html:84
website/pages/architecture/platform-project-recipes/index.md:83
website/pages/architecture/recipe-runtimes/index.md:10
website/src/data/landing.ts:128
zelavis-services/dokuwiki/scripts/check-dokuwiki-provisioning.mjs:102
zelavis-services/dokuwiki/test/real-stack.test.mjs:28
zelavis-services/drupal/scripts/check-drupal-provisioning.mjs:159
zelavis-services/drupal/test/real-stack.test.mjs:29
zelavis-services/ecommerce/test/webhooks.test.mjs:54
zelavis-services/hosting/src/dashboard.ts:252
zelavis-services/hosting/src/provisions.ts:27
zelavis-services/hosting/test/billing-fixture.mjs:160
zelavis-services/joomla/scripts/check-joomla-provisioning.mjs:140
zelavis-services/prestashop/scripts/check-prestashop-provisioning.mjs:144
zelavis-services/typo3/scripts/check-typo3-provisioning.mjs:151
zelavis-services/wordpress/scripts/check-runtime-handover.mjs:23
zelavis-services/wordpress/scripts/check-wordpress-provisioning.mjs:69
```

## 5. Tests

Run from the root, using existing node:test, assert and imports in the named files. The engine fixture imports `createMemorySystemStore, zelavis`, `createZelavisClient` and `runCli` at `T/project-engine-versions.test.mjs:1–5`. For catalogue tests reuse `sealNodeRuntimeArtifact` and `verifyNodeRuntimeArtifact` at `T/runtime-catalog.test.mjs:10–11`. Use the same comparisons in fixture and live tests. Investigate disagreement immediately.

- **Identity and access.** Empty registry, owner, denied caller and another Project's viewer. Create implicitly and by exact installed version. Assert 201, one engine pin, no recipe fields (including nested recipeUpdateMode) on create/get/list/clone/diagnostics or disk, one Project menu, independent Auth, database, shards, workloads and preview. Assert 401/403 and no writes on missing or insufficient authority. Explicit non-existent recipe, forged kind, empty name, invalid combinations, 257-character ID, 65-character version, stale or mixed record fail before prepare. Valid boundary sizes pass. Reuse approval and CLI parity harnesses.
- **Updates.** Installed 2.0.0, 2.0.1, 2.1.0, 3.0.0 and prerelease. Manual keeps 2.0.0. Patch chooses 2.0.1 inside its window only. Minor chooses 2.1.0. New major, prerelease and changed inventory cannot hijack approval. Two engines without recipes have distinct available choices. After parent rollback the newer child gets no spurious offer. Rejected switch, failed stopped commit, failed live commit and interrupted intent leave one proved version or fenced recovery. Re-run reconciliation twice. Exercise deleted, remote, unsupported and incompatible layout cases including explicit restart, retained pre-upgrade data and ownership.
- **Transport.** Missing engine proof, changed file, corrupt digest, wrong release, excessive files, invalid guest ID, forged native kind on managed lock, missing disk or changed minimum must fail before executable activation. Retry verified snapshots idempotently and refuse conflicting content. Verify stale leases, private headers, Auth path, tenant binding, adopted runtime, tombstones and no implicit root access. Existing Agent and failover suites remain.
- **Recipe regression.** Use the test-local package creation pattern in `T/project-recipe-runtime.test.mjs:1–70` for artifact tests. Keep frozen recipe tamper refusal, exact acquisition and alternative versions, custom driver, install method, managed backup/restore, live integration rollback and owned frontend cleanup. WordPress keeps native runtime family without native Project authority. No recipe may opt in by name.
- **Dashboard and Hosting.** At both existing desktop and mobile sizes, with zero recipes, create Zelavis, open Overview and reload version selection. Change to WordPress, assert engine fields clear and no native upgrade button, then back and assert no install options sent. Test stale URL and failed apply. Customer on a restricted plan cannot escape via omission, disabled native option or forged recipe. Test simultaneous final-slot reservations, crash between create and grant, replay with wrong kind, suspended plans and exact grants.

```sh
pnpm run build
pnpm --filter zelavis exec node --test test/project-engine-versions.test.mjs test/project-update-policy.test.mjs test/project-data-layout-upgrade.test.mjs test/project-cloning.test.mjs test/project-host-footprint.test.mjs test/runtime-catalog.test.mjs test/runtime-project-host.test.mjs test/runtime-recovery.test.mjs
pnpm --filter zelavis exec node --test test/remote-project-agent.test.mjs test/project-failover.test.mjs test/firecracker-project-runtime.test.mjs test/firecracker-migration.test.mjs test/hardened-project-runtime.test.mjs test/platform-project-gateway.test.mjs test/platform-public-domain-forwarding.test.mjs test/project-isolation-intent.test.mjs
pnpm --filter zelavis exec node --test test/project-recipe-runtime.test.mjs test/project-recipe-artifact.test.mjs test/project-recipe-upgrade.test.mjs test/recipe-project-runtime-wordpress.test.mjs test/platform-frontend-projects.test.mjs test/bundled-core-services.test.mjs test/published-package.test.mjs test/exports.test.mjs test/capability-parity.test.mjs
node --test distribution/test/kvm-guest.test.mjs distribution/test/writer-hosts.test.mjs scripts/test/release-publish.test.mjs
pnpm --filter @zelavis/hosting test
pnpm --filter @zelavis/ui test
```

## 6. Docs and project notes

- Record section 0's one-time exception and fresh-state requirement in `AGENTS.md:267–288`, `docs/references/plan-writer.md:77,98–105`, `.agents/skills/zelavis-release-maintainer/SKILL.md:141–155`. Keep unrelated upgrade rules and historical database layout checks. At `docs/references/platform-and-app-service-boundary.md:7–46,90–99,194–217,384–417,468–505,589–609,636,659–667` replace the bundled recipe rule and blanket assertions about prerelease migrations. Update `docs/references/{runtime-independence-rule.md:54–63,service-loading-rules.md:7–25,repo-structure.md:19–24,current-important-runtime-facts.md:6–10,two-fabrics-placement-contract.md:53}`. Distinguish shared runtime, separate privileges, one pin, installed selection and real recipe features.
- Update `.agents/skills/zelavis-{core-platform,dashboard-ui}/SKILL.md` where native recipe references remain. Reconcile changes and copy entire changed skill directories physically to `.claude/skills/` per `AGENTS.md:84–90`. Keep qualification evidence separate. No edits to prior execution reports.
- Review `README.md:437`, `Z/README.md:24–42,181–193`, `U/README.md:47`, `H/README.md:1`, `distribution/README.md:751–797`, `website/pages/architecture/{platform-project-recipes/index.md:83–121,203–219,updates/index.md:86–137,recipe-runtimes/index.md:10,isolation/index.md:22–81}`, and `website/src/data/landing.ts:128–143`. Replace active product examples and menu/CLI screenshots or copy that show the old package. Explain opting into automatic engine updates, selection limits, current-format rollback and deliberate fresh development setup. Do not imply support for nested hosting. Keep canonical tagline and roadmap qualifications.
- Add **NEW** `.changeset/native-project-engine.md` naming surviving changed packages `zelavis`, `@zelavis/ui` and `@zelavis/hosting` with breaking-change release intent under the active prerelease workflow. Explicitly disclose incompatible native Projects and affected Hosting records. Do not version, publish, unpublish or deploy.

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

### Session 1: 2026-12-23
- **Status:** `done` (part 1 complete; part 2 `02-qualify-engine-releases.md` remains planned).
- **HEAD / Verified-at:** `bb47a3589ab9f451981efdf97416fbb988c9df96` (exact match). Pre-existing uncommitted changes preserved (`docs/plans/2026-12-22-platform-failover-qualification/`, `docs/references/plan-writer.md`, `docs/references/repo-structure.md`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `apps/`, `audits/native-project-bb47a3589a/`, `docs/plans/2026-12-23-remove-native-project-recipe/`).
- **Steps completed:**
  1. Recorded unchanged baseline (`pnpm run verify`, `ci:ui`, `docs:check`, `distribution:test`, `scripts/test/*.test.mjs`, `git diff --check`, `app-recipe.test.mjs` 4/4 all exit 0; confirmed empty-catalog native create failed with `400 Project recipe "@zelavis/app" was not found.`).
  2. Replaced the native Project contract across `packages/zelavis/src/`, added host-light `packages/zelavis/src/adapters/_node-project-role.ts`, removed `packages/zelavis/services/zelavis-app/` (all 5 tracked files deleted), regenerated lockfile, updated `zelavis-services/hosting/`, `packages/zelavis/services/zelavis-ui/app/`, `distribution/`, and callers.
  3. Updated remaining `packages/zelavis/test/*.test.mjs` fixtures to direct native Projects (`kind: "zelavis"`, `engineVersion`, no `recipe`). Fixed two real defects caught by tests:
     - `packages/zelavis/src/index.ts` `POST /projects/:projectId/upgrade` called `projects.get(...)` before `projects.upgrade(...)`, mutating persisted `running` status to `stopped` before conflict checks; moved `dataLayoutOnly !== undefined` rejection into `packages/zelavis/src/project.ts` and removed the extra `projects.get(...)`.
     - `packages/zelavis/src/project.ts` `recipeMapOf` now defaults `entries = []` when `projectRecipes` is omitted.
     - Rewrote `@acme/frozen` and `@acme/legacy` recipe tests in `project-recipe-artifact.test.mjs` and `project-recipe-upgrade.test.mjs` to pass `serviceRegistry` via `zelavis(...)` + `createLocalProjectRuntime` and respect the `version` parameter.
  4. Updated UI test scripts (`test-embedded-server-views.mjs`, `test-route-parity.mjs`, `test-server-views.mjs`) and unit tests (`navigation.test.mjs`, `project-cards.test.mjs`); added Hosting `zelavis: false` / recipe-only omission (`409 recipe_not_in_plan`) and forged `kind` (`400`) checks in `zelavis-services/hosting/test/hosting.test.mjs`.
  5. Recorded the 2026-12-23 one-time clean-break waiver in `AGENTS.md`, `docs/references/plan-writer.md`, `docs/references/platform-and-app-service-boundary.md`, and `.agents/skills/zelavis-release-maintainer/SKILL.md` (physically copied to `.claude/skills/zelavis-release-maintainer/`); updated `docs/references/{runtime-independence-rule,repo-structure,two-fabrics-placement-contract}.md`, `README.md`, `packages/zelavis/README.md`, `zelavis-services/hosting/README.md`, `distribution/README.md`, `website/pages/architecture/{platform-project-recipes,updates,recipe-runtimes}/index.md`, `website/src/data/landing.ts`, `website/AGENTIC_PLATFORM.md`, and `website/components/agentic-section.html`; created `.changeset/native-project-engine.md` (`zelavis`, `@zelavis/ui`, `@zelavis/hosting` major).
  6. Self-audit fixed 5 `check:tigerstyle` `unchecked-json-cast` violations (`_node-project-engine.ts`, `_node-project-release.ts`, `_node-project-runtime.ts`) using `parseJson(..., isRecord)`, plus 3 test-fixture updates (`enforcing-isolation.test.mjs` and `project-install-selection.test.mjs` isolation target union; `plugin-manifest-consistency.test.mjs` `>= 3` manifests).
- **Validation (all exit 0 after final edits):**
  - `pnpm run verify` (exit 0 — includes `check:effect-source`, `check:effect-usage`, `check:tigerstyle`, `test:repo-rules`, full workspace `build`, `typecheck`, and `test`).
  - `pnpm run ci:ui` (exit 0 — full Playwright desktop + mobile browser suites).
  - `pnpm run docs:check` (exit 0).
  - `pnpm run distribution:test` (exit 0).
  - `node --test scripts/test/*.test.mjs` (65/65 pass, exit 0).
  - `git diff --check` (exit 0).
  - Focused: `pnpm --filter @zelavis/ui test` (97/97), `pnpm --filter @zelavis/hosting test` (8/8), `pnpm test:repo-rules` (22/22), `distribution/test/{kvm-guest,writer-hosts}.test.mjs` + `scripts/test/release-publish.test.mjs` (26/26).
  - Removal scan: `git ls-files --deleted -- packages/zelavis/services/zelavis-app` lists all 5 deleted files; `git grep` shows zero live code/manifest/build/lockfile/UI/Hosting/distribution/website hits (only the 4 owner-waiver notes and 6 negative test assertions verifying `@zelavis/app` is absent/rejected).
- **Unrun / environment-skipped:** Hardware-dependent Linux-only/KVM/real-stack tests (`ZELAVIS_QUALIFY_LINUX=1`, `ZELAVIS_REAL_STACK=1`, native Linux isolation) are auto-skipped on macOS.
- **Notes for part 2:** `02-qualify-engine-releases.md` runs against this completed part 1 build. `distribution/scripts/qualify-installed-update.mjs`, `zelavis-services/wordpress/scripts/check-runtime-handover.mjs`, and `distribution/operations/zelavis.firecracker-project/v1/artifact` already reflect the single-version native contract. Live Linux KVM / systemd qualification requires an authorized disposable host.
- **Deviations / decisions:**
  - `rg` is not installed on this host, so the removal scan used `git grep -nE` with equivalent path exclusions.
  - Kept `packages/zelavis/test/bundled-core-services.test.mjs`, `platform-foundation.test.mjs`, `project-engine-versions.test.mjs`, and `runtime-project-host.test.mjs` negative assertions referencing `@zelavis/app` to continuously prove the removed package is rejected and absent.
  - No commits, pushes, publishes, unpublishes, or deployments were performed.
- **Added item IDs:** None.
