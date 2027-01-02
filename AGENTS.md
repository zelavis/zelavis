# AGENTS.md

## Project Vision

Zelavis is a unified, self-hostable App Platform. It replaces — and combines — several categories of tools that teams currently stitch together separately:

| Inspiration | What Zelavis covers |
|---|---|
| Firebase / Supabase | Backend-as-a-service: auth, database, real-time, self-hostable |
| Vitess (for MySQL) | SQL-database-agnostic query routing, replication, and sharding — not tied to one engine |
| WordPress | Content management: content types, entries, schemas, media |
| cPanel / Plesk / Coolify / Dokploy / deploy providers | Server, app, local website hosting, and optional external deploy management |
| phpMyAdmin | Database administration UI (collections, tables, queries, events) |
| Workers / Functions platforms | Project-scoped workloads: functions, jobs, schedules, and webhooks hosted by the long-running Zelavis runtime |
| Claude / Codex chat | AI chat area built into the dashboard for interacting with Zelavis and building via AI |
| Linear / Jira *(roadmap)* | Project planning: issues, tickets, roadmaps, and cycles scoped to a Zelavis Project |
| Notion / Figma multiplayer *(roadmap)* | Real-time collaboration: presence, shared editing, and comments across dashboard and Project surfaces |

Rows marked *(roadmap)* are committed product direction, not shipped behavior. Planning and
real-time collaboration complete the lifecycle the product positioning claims — plan, build, and
manage in one self-hosted platform — and self-hosting a team's tickets, roadmap, and discussion is
a stronger ownership claim than self-hosting a database alone. No implementation exists yet. Do not
describe either as available in docs, README, dashboard, or marketing copy until it ships.

The difference from Firebase/Supabase is depth and ownership: Zelavis is fully self-hostable, runtime-neutral, and built to scale beyond a single database engine. The database layer is the deepest differentiator — `zelavis/db` is a multi-model object store (event-sourced, tenant-aware, one payload projected through document, column, measure, and graph lenses) on a swappable storage engine. SQLite and RocksDB share the same store logic through an ordered key-value interface. Official Zelavis Apps are locally physically sharded from creation: one logical App database routes stable virtual shard ranges across several SQLite files even when every placement is on one Node. Tenant placement, replication, failover, shard movement, and exceptional Tenant subdivision build on that same topology instead of introducing a second distributed architecture later. The event log is the natural replication stream and `tenant_id` is the normal first partition key. That is the same role Vitess plays for MySQL, but Zelavis is not coupled to any single SQL engine. Replicas do not imply multiple writable owners; multi-writer consistency requires a separate explicit data specification.

Zelavis should be able to host websites itself on user-controlled infrastructure. Managed deployment providers may be optional targets through plugins, but they are not the default hosting model and must not replace native Zelavis website hosting.

## Product Positioning

Supported storage engines follow [the owner decision](docs/references/storage-engine-policy.md):
SQLite by default and RocksDB for scale-out. Both libSQL targets are retired;
do not restore aliases or silently replace them with Turso Database.

The canonical public tagline is:

> **Zelavis — The App Platform.**
> Plan, build, and manage apps together, from first ticket to production.

The headline claims the whole application lifecycle, which is what earns the definite article;
the subline names the span of that lifecycle, which is the claim no single competing tool covers.
Keep these surfaces consistent with it and with each other when any one of them changes:

- `README.md` headline.
- `website/document.html` description and `website/layouts/marketing.html`.
- `website/pages/index.html` intro line.

The tagline stays deployment-neutral on purpose. Managed Zelavis on zelavis.com is a first-class
offering alongside self-hosting, so headline and tagline copy must not lead with self-hosting,
ownership, or "your own infrastructure": that framing reads as DIY-only and quietly excludes the
managed product. Self-hostability remains a core architectural constraint and a capability worth
stating plainly in body copy, feature sections, and installation docs. It is simply not the
headline claim, and it should not be reintroduced into one.

The tagline is deliberately ahead of shipped features, so body copy carries the accuracy load:
headlines may claim the direction, but feature lists, docs, and dashboard copy must still mark
planning and collaboration as roadmap.

Dashboard/product structure:

- `/zelavis` is the Projects overview, not a single project dashboard.
- Zelavis-native project pages live under `/zelavis/projects/:projectId/*`.
- Managed app projects such as WordPress/static/generic projects may use hosting-style controls instead of Zelavis-native Auth/Database/Content navigation.
- `/zelavis/marketplace` is global for Project recipes (presented as apps and
  starters), templates, and server provider plugins.
- `/zelavis/projects/:projectId/marketplace` is project-local for Zelavis plugins and services.
- `/zelavis/server/*` owns server-level concerns such as domains, backups, and logs.

Core platform work centers on the unified `zelavis` package and its public
subpaths: `zelavis/core`, `zelavis/runtime`, `zelavis/fabric`, `zelavis/app`,
`zelavis/db`, `zelavis/auth`, and `zelavis/app/workloads`. The dashboard
remains the focused `@zelavis/ui` package bundled by `zelavis`.

The repo still contains domain packages such as `@zelavis/ecommerce`, but they are optional layers on top of the platform primitives, not the main product definition.

## Agent Instruction Source Of Truth

Codex, Antigravity and Claude Code share this file. Keep project rules here.
Claude Code reads AGENTS.md when its own instruction file is absent (2.1.277+,
or 2.1.281+ with telemetry disabled or on Bedrock). Avoid provider rule wrappers.

Read the linked sections for every area a task touches before changing it.
They are binding parts of these rules. Section names in plans and skills refer
to the headings below, including their linked material. Inline paths are
repository-relative unless a package or runtime context is specified.

- Keep [shared skills](.agents/skills/) and [shared references](docs/references/)
  current when changing durable guidance. Keep open work in [plans](docs/plans/).
- Edit skills only at the source. Copy entire skill folders into the tracked
  [Claude mirror](.claude/skills/) as physical files. Reconcile any unique
  changes before replacing or removing stale files. Run `pnpm test:repo-rules`.
- Keep [contributor onboarding](CONTRIBUTING.md) concise. Reviewer ownership
  belongs in [.github/CODEOWNERS](.github/CODEOWNERS). Avoid duplicating it
  in a separate maintainers file.

## Service Loading Rules

[Read Service Loading Rules](docs/references/service-loading-rules.md).

## Distribution Trust Model

[Read Distribution Trust Model](docs/references/distribution-trust-model.md).

## GitHub Zero-Spend Policy

[Read GitHub Zero-Spend Policy](docs/references/github-zero-spend-policy.md).

## Cloud Capacity And Alchemy

[Read Cloud Capacity And Alchemy](docs/references/cloud-capacity-and-alchemy.md).

## Marketplace Allow-List

[Read Marketplace Allow-List](docs/references/marketplace-allow-list.md).

## Platform And App Service Boundary

[Read Platform And App Service Boundary](docs/references/platform-and-app-service-boundary.md).

## TigerStyle Adaptation

[Read TigerStyle Adaptation](docs/references/tigerstyle-adaptation.md).

## Effect Version & Local Reference Source (@repos/effect)

[Read Effect Version & Local Reference Source (@repos/effect)](docs/references/effect-version-local-reference-source.md).

## High-Level Principles

- Prefer extensible architecture, service contracts, and provider boundaries over framework-specific shortcuts.
- Keep the core self-hostable and replaceable.
- Favor explicit contracts over hidden magic.
- Keep core platform concerns split cleanly across auth, data, transport, and UI.
- Headless / CLI-first: everything in Zelavis must work completely without the UI via the HTTP API, JS SDK, and CLI. Put all validation, normalization/rewriting, defaults, and business logic in core runtime APIs — never only in `@zelavis/ui`.
- Avoid app-specific assumptions in shared packages.
- Favor composition and adapters over inheritance.
- Do not introduce heavy dependencies without a clear reason.
- Keep future replication and explicit consistency models possible: prefer deterministic event application, explicit idempotency, stable node identity, tenant-aware boundaries, ownership generations, and adapter-neutral replication contracts over hidden single-node assumptions. Do not imply multi-writer behavior merely because replicas exist.

## Database Architecture Rules

[Read Database Architecture Rules](docs/references/database-architecture-rules.md).

## Open Protocols And Embeddable Core

[Read Open Protocols And Embeddable Core](docs/references/open-protocols-and-embeddable-core.md).

## Endpoint-Backed Capability Rule

[Read Endpoint-Backed Capability Rule](docs/references/endpoint-backed-capability-rule.md).

## Core Access-Control Rule

[Read Core Access-Control Rule](docs/references/core-access-control-rule.md).

## Zelavis Auth

[Read Zelavis Auth](docs/references/zelavis-auth.md).

## Repo Structure

[Read Repo Structure](docs/references/repo-structure.md).

## Current Important Runtime Facts

[Read Current Important Runtime Facts](docs/references/current-important-runtime-facts.md).

## Package Design Guidance

[Read Package Design Guidance](docs/references/package-design-guidance.md).

## UI Package Rules

[Read UI Package Rules](docs/references/ui-package-rules.md).

## Generated and Sensitive Files

Treat these carefully:

- `packages/*/dist/*` is build output.
- Treat generated website build output the same way.

Do not manually edit generated files unless the user explicitly asks for it and the generating source cannot reasonably be changed instead.

## Verification

- **Verify from the repository root, never from a package.** `pnpm run verify`
  is the command: it builds every shippable workspace project, typechecks all of
  them, and runs the tests. A package-scoped `pnpm run build` proves only that
  the package still compiles against itself — it says nothing about the plugins,
  services, and examples that consume it, which is exactly where a change to a
  shared API breaks something. Root verification takes seconds; there is no
  version of "too slow to bother" that justifies skipping it.
- **While working, run `pnpm run check:quick`.** It takes about four minutes: every
  rule check, the build, the typechecks, every service test and every Platform
  test file but the slow ones in `scripts/slow-tests.json`, of which it adds those
  that belong to the change. It names what it left out, and it never replaces
  `verify` before a change is called done. A test file that grows past ten seconds
  joins that list.
- **Build and typecheck are not the same check.** Some packages build through a
  bundler that never runs `tsc`, so a type error can survive a green build and
  be caught only by `pnpm run typecheck`. Run both, which is what `verify` does.
- **Select workspace projects by exclusion, not inclusion.** Scripts that name
  the projects they cover go stale the moment someone adds one, and the gap is
  invisible — the command still succeeds, having quietly checked less. Prefer
  `pnpm -r --if-present <script>` with `--filter '!<name>'` for the few
  deliberate exceptions, so a new package is covered by default.
- Dashboard behavior is proven in a real browser: `pnpm run ci:ui` (also `ci:ui:local`) builds the dashboard bundle
  first (the embedded and parity suites test that built bundle, never the dev server) and then runs the Fuzor
  dashboard's browser suites against throwaway Platforms, including the embedded production bundle at its
  mount on desktop and mobile sizes. The suites pick free ports and stop only the processes they started;
  never make an e2e script claim a fixed port or kill by port or command line, because that can take down
  a running dev server. Run `pnpm run docs:check` after docs changes.
- Check `pnpm-workspace.yaml` when adding a project. A directory that is not a
  workspace package is invisible to every root command, whatever its scripts say.

## Executing Changes

These rules hold for every change an agent makes here, with or without a plan. A plan
written with `zelavis-plan` (`docs/plans/`) adds the task-specific part (its steps,
checks, Done means and its implementer block, section 8), which applies these rules and
wins where it is more specific. A small task needs no plan and nothing beyond these rules.

- **Carry the work through.** Settle routine questions from the code, these rules and the
  task, and make localized implementation choices yourself. Record a choice the owner might
  have wanted to make, with its reason, in the final report. Ask only for what you cannot
  supply (a credential, access, a payment, a physical action), and keep working on
  everything that does not need it.
- **Never decide a conflict away.** When the task, a plan or the code you find contradicts a
  rule in this file, an owner decision recorded in `docs/references/`, or an explicit
  requirement of the task, or would need a redesign of an established architecture, do not
  pick silently: stop that piece, carry on with the independent work, and report the
  conflict with your recommendation. A local mismatch (a moved file, a renamed symbol, a
  stale line number or excerpt) is corrected in place and noted.
- **Stay in scope.** Change what the task and its checks need, in the repository's existing
  patterns. Leave unrelated code alone, and keep other people's uncommitted changes intact:
  `git status` before you start shows what was already there.
- **Validate as you go.** After each meaningful milestone, run the focused check for what
  changed (the touched test files, the package typecheck). Before calling the work done, run
  the gates in Verification from the root: `pnpm run verify`, plus `pnpm run ci:ui` and
  `pnpm run docs:check` when those areas changed. Fix a failure before moving on. A failure
  is pre-existing only with evidence (it fails the same way on the unchanged commit), and
  the report says so with that evidence. Never suppress, skip, baseline or weaken a check or
  a test's expectation to get green.
- **Review before you finish.** Re-read the request (and the plan's Done means), then your
  whole diff: every requirement met, no bug, security hole or regression you can see,
  nothing unintended, the architecture in this file respected. Fix what you find and rerun
  the affected checks.
- **Report only what you saw.** A check passed only if you ran it and saw it pass after
  your last edit. End with a report proportional to the task:
  - **Implemented**: what changed.
  - **Validation**: the checks run and their results; checks not run, and why.
  - **Issues**: remaining failures, limits and risks.
  - **Deviations**: material departures from the request or plan, and decisions taken for
    the owner.
  - **Status**: complete (every requirement met and the required checks passed), partly
    done (what is missing or unverified, and why), or blocked (on what).

  For a one-line fix, a sentence or two covering the same ground is enough.

### Next-session prompt for plan execution

When handing back execution of a plan with work remaining, including after a finished step
or part, append **Next-session prompt** to the final reply with one copy-ready fenced `text` block.
Use the updated `## Progress`, execution report, and overview to identify the next runnable
step, ready part, or final audit. Give the absolute checkout and plan paths, the milestone
completed, and the next scope, prerequisites, and checks. Tell the next agent to read the
governing instructions and section 8. When work is blocked, name what must change before
resuming and how to verify it. The prompt is required even when the user does not ask for
one. Keep working through the scope assigned to the current session, then hand it back.
See [the Zelavis Plan implementer block](.agents/skills/zelavis-plan/SKILL.md#8-instructions-to-the-implementer)
for the full format.

## Upgrade Policy

- **No runtime backward compatibility.** Serve only the current API and read and write only the
  current format. Remove retired aliases, fallback parsers, dual reads or writes and legacy
  branches. Keep knowledge of past shapes in isolated upgrade programs and their tests.
  Replace unreleased shapes outright and recreate development Projects from unreleased layouts.
- **Published one-time exceptions require an owner decision.** A clean break may waive a converter
  only when the owner records the exception in this file. The waiver is not a reusable rule and
  must name the exact API, format, source shapes, and affected contracts. Never reinterpret a
  waiver as permission to add runtime compatibility aliases or legacy readers. Existing database
  layout tools, unrelated upgrade coverage and rollback between current-format releases remain required.
  - Accepted by the owner on 2026-12-26 for `2.0.0-alpha.48`: the LMDB engine is removed without a converter. This covers
    the `zelavis/db/lmdb` export and the engine name `lmdb` in database options, images and backups, as published in
    `2.0.0-alpha.4` through `2.0.0-alpha.47`, with the databases, images and backups written in it. They are refused by
    name and never opened as another engine. SQLite and RocksDB data keep their full upgrade coverage.
- **Every release that breaks a published API or format must ship an executable automatic
  upgrader.** Cover all earlier published revisions in the target major and the ten most recent
  preceding published Zelavis major versions, or all if fewer. Include prereleases and every
  distinct affected shape in that window. Retain the upgrade paths in later releases while
  their sources are covered. Project database layouts also have the independent ten-layout minimum
  in [Database Architecture Rules](#database-architecture-rules).
- Apply this to public JS, SDK, HTTP and CLI contracts, service manifests, configuration,
  protocols, persisted data, exports and backups. Upgrade managed state through the normal
  update action. Preserve Project engine locks until the explicit Project upgrade. Convert
  imported files and backups on verified staged copies during import or restore. For client
  code outside Zelavis control, ship a runnable source migration tool the owner invokes on a
  chosen tree. Manual rewrite instructions alone do not qualify.
- Validate the result before activation, keep originals for recovery, make retries safe and
  refuse ambiguous or unsupported sources without partial activation. Block publication until
  the [release checks](.agents/skills/zelavis-release-maintainer/SKILL.md#api-and-format-upgrades)
  prove the packaged upgrade for every covered shape.
- **Prove an upgrade on real releases before committing it.** Install the published source release, make
  Projects with data on it, and update it with its own updater to the packed build. Every Project must start on
  the engine it is pinned to, with its data readable and writable. Then kill the update midway, roll it back and
  run it again. Hand-written fixtures only add to this proof. `pnpm run release:qualify:native-upgrade` does it
  for native Projects; extend it when a release stores a new shape.
- **Keep the previous release able to take over.** Never convert state while that release still uses it, or
  before the new one has started and the update is committed. Before removing a package, field or file, check
  what pinned engines, the updater and the rollback still read from it.
- **Decide the way back before changing it.** A change to anything an earlier installer, updater or host reads
  (receipt, journal, System Store) can end the rollback to that release. Test which releases the Platform can
  still return to, document them, and ask the owner before dropping one. Accepted by the owner on 2026-12-25:
  no manual return to `2.0.0-alpha.16` through `2.0.0-alpha.25`, whose installers cannot read the current receipt.

## Code Change Expectations

- Make the smallest coherent change that moves the repo forward.
- Follow the [upgrade policy](#upgrade-policy) for every API or format change.
- Update docs when public API or architecture changes.
- Add or update tests when a test setup exists.
- If there is no test coverage yet, keep code easy to validate and call out the gap.

## Git and PR Workflow

- The `main` branch is protected and does not allow direct pushes.
- Changes must be pushed to a branch and merged through a pull request.
- `dev` is the long-lived branch for everyday work; it is merged into `main` from
  time to time through a pull request, and CI must be green first.
  **Merge `dev` into `main` with a merge commit (`gh pr merge --merge`), never a
  squash or a rebase.** Pull requests are otherwise squash-merged, and a squashed
  `dev` leaves `main` holding one new commit that `dev` does not contain, so the
  two diverge and the next pull request carries the old commits again. A merge commit
  keeps `dev` an ancestor of `main`, so afterwards `git merge origin/main` on `dev`
  is a fast-forward. When something lands on `main` any other way, run
  `git merge origin/main` on `dev` before continuing.
- Create a feature branch only when the owner asks for one. It goes off `dev` or `main` and is squash-merged.
- Do not assume GitHub app or automation credentials can open PRs automatically; if that fails, leave the branch pushed and provide the PR URL to the user.

## Releasing

When the owner asks for a release ("release", "release a new alpha", "publish a new version",
"cut a stable release"), follow the runbook in
`.agents/skills/zelavis-release-maintainer/SKILL.md` step by step, from step 1. It names every
command, what only the owner does (npm login and 2FA, approving pushes and deploys), and what
must be green before anything is published. Do not ask the owner to explain the procedure.

Publishing the allow-list to zelavis.com is part of every release, never optional and never
only "when services changed": after the npm publish, run `pnpm allowlist publish`, ask the owner
to approve the website deploy, and deploy it. A release is not finished until
`https://zelavis.com/allowlist.json` serves the shipped snapshot's `sequence`; report it as
unfinished until then.

## Documentation Expectations

- Each package should have a focused README with purpose, scope, and basic usage.
- Public docs in `website/pages/` should describe Zelavis as an in-progress self-hostable App Platform, not as a generic utilities repo.
- Document extension points and adapter boundaries.
- Be explicit about what is implemented today versus roadmap direction.
- Avoid vague marketing language.

## Guidance for Coding Agents

When acting as an agent in this repo:

- Be concise.
- Prefer implementing changes over only suggesting them.
- Explain tradeoffs when they materially affect architecture or maintenance.
- Prefer repo-consistent patterns over inventing new abstractions.
- Do not add compatibility aliases, legacy shims or stale fallback behavior.
- Work in the main checkout on `dev`. Create no worktrees or branches, for yourself or for subagents, unless the owner
  asks. The one exception is the temporary worktree in the release runbook.
- No workarounds: never wrap, shadow or build a parallel module around legacy code or a failing gate. Rewrite it.
- Fix gaps and bugs in Fuzor in its own repository, `zelavis/fuzor`, instead of working around them here.
- Never chase pull requests or issues on other projects, and do not offer to. Report their state, then wait.
- Before work with several parts, say what is in and out of scope, then finish all of it. Answer "done?" with yes or no.
- For UI tasks, remember that the runtime and UI may run separately in dev and together in production.
- If something looks generated, verify before editing.
- When asked to write an implementation plan for another model to execute, apply
  [the Zelavis Plan supplement](docs/references/plan-writer.md) on top of the
  general [`zelavis-plan` skill](.agents/skills/zelavis-plan/SKILL.md) (`/zelavis-plan` in Claude
  Code): plan only, verify every referenced symbol, and carry enough
  quoted context that the implementer needs no knowledge of Zelavis beyond the plan.
- When asked to audit code, compare audit reports, prepare a fix handoff, or verify fixes,
  use [`zelavis-audit`](.agents/skills/zelavis-audit/SKILL.md). Keep the audit read-only
  except for report files in the designated output directory.
- When asked to execute or continue a plan in `docs/plans/`, start with its section 8: it
  applies [Executing Changes](#executing-changes) to that plan and keeps its `## Progress`
  and `## Execution report` current.

## Runtime Independence Rule

[Read Runtime Independence Rule](docs/references/runtime-independence-rule.md).
