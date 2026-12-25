<!-- plan-writer supplement
verified-at: bb47a3589a
verified-on: 2026-12-23
sources:
  - AGENTS.md
  - docs/references/service-loading-rules.md
  - docs/references/distribution-trust-model.md
  - docs/references/github-zero-spend-policy.md
  - docs/references/cloud-capacity-and-alchemy.md
  - docs/references/marketplace-allow-list.md
  - docs/references/platform-and-app-service-boundary.md
  - docs/references/tigerstyle-adaptation.md
  - docs/references/effect-version-local-reference-source.md
  - docs/references/database-architecture-rules.md
  - docs/references/open-protocols-and-embeddable-core.md
  - docs/references/endpoint-backed-capability-rule.md
  - docs/references/core-access-control-rule.md
  - docs/references/zelavis-auth.md
  - docs/references/repo-structure.md
  - docs/references/current-important-runtime-facts.md
  - docs/references/package-design-guidance.md
  - docs/references/ui-package-rules.md
  - docs/references/runtime-independence-rule.md
  - .agents/skills/zelavis-plan/SKILL.md
  - scripts/test/claude-folder.test.mjs
  - .agents/skills/zelavis-core-platform/SKILL.md
  - .agents/skills/zelavis-dashboard-ui/SKILL.md
  - .agents/skills/zelavis-release-maintainer/SKILL.md
  - .agents/skills/zelavis-repo-maintainer/SKILL.md
  - docs/references/tigerstyle-typescript.md
  - docs/references/effect-v4-guidance.md
  - package.json
  - pnpm-workspace.yaml
  - packages/zelavis/package.json
  - packages/zelavis/services/zelavis-ui/package.json
  - packages/zelavis/services/zelavis-ui/scripts/test-route-parity.mjs
  - packages/zelavis/test/capability-parity.test.mjs
  - .github/workflows/ci.yml
  - scripts/check-effect-usage.mjs
  - scripts/effect-migration-baseline.json
  - packages/zelavis/src/auth/README.md
  - packages/zelavis/src/auth/upstream.json
  - scripts/auth-upstream.mjs
  - scripts/reference-sources.json
-->

# Zelavis Plan-Writer Supplement

The project supplement for the general `zelavis-plan` skill,
`.agents/skills/zelavis-plan/SKILL.md` (Claude Code: `/zelavis-plan <job>`). The skill is
project-neutral. This supplement takes precedence over the skill, and `AGENTS.md` wins over both. Without Claude Code, attach this file together
with the skill's `SKILL.md`.

## 1. Project in brief

A self-hostable App Platform, pre-release with no users (`AGENTS.md § Project Vision`). It is
written in TypeScript, with Effect `4.0.0` pinned for asynchronous orchestration
(`packages/zelavis/package.json`). It has its own multi-model database `zelavis/db`, uses Fabric
and Agents for placement, and has a native Fuzor dashboard (`@zelavis/ui`). Node is the
production host, and Bun has an adapter (`AGENTS.md § Runtime Independence Rule`).

## 2. Layout

Workspaces: `packages/**`, `zelavis-services/**`, `apps/*`, `examples/*` and `website`
(`pnpm-workspace.yaml`).

- `packages/zelavis`: the unified package.
  - `src/core` holds runtime-neutral contracts and Fabric.
  - `src/platform` holds the trusted control plane.
  - `src/app` is the built-in App stack (workloads, email).
  - `src/auth` is Zelavis Auth (`zelavis/auth`), the per-runtime auth engine backed by tenant
    document transactions; `upstream.json` records Apache-2.0 provenance (`AGENTS.md § Zelavis Auth`).
  - `src/adapters` holds host bindings.
  - `src/sdk` is the SDK.
  - `test/*.test.mjs` are its tests.
- `packages/zelavis/services/*`: first-party services bundled with the Platform.
  - `zelavis-ui` is the dashboard.
  - The others are `zelavis-auth` and `zelavis-marketplace`.
  - Native Zelavis Projects run Zelavis directly in the Project role with one exact `engineVersion` (no bundled recipe package).
- `packages/create-zelavis`: the create bootstrap.
- `zelavis-services/*`: optional services published to npm on their own release cycle, such as
  the recipes (wordpress, drupal, joomla and others), `ecommerce` and `auth-oidc`.
- `apps/*`: official client applications, separate from the bundled dashboard.
- `examples/*`: framework examples. `website/`: public docs. `distribution/`: installer and
  release staging.

(`AGENTS.md § Repo Structure`)

## 3. Read before planning

- `AGENTS.md` and the full linked sections for the job.
- The skills the job touches: `.agents/skills/zelavis-{core-platform,dashboard-ui,release-maintainer,repo-maintainer}/SKILL.md`
  (`.agents/skills/zelavis-plan/SKILL.md` is the general skill this supplement extends, and
  `.agents/skills/zelavis-audit/SKILL.md` its generic audit counterpart; both stay project-neutral).
  Name the canonical skill files in plans. Claude Code uses their identical project copies.
- Every `docs/references/*` file `AGENTS.md` links from the sections the job touches. For
  Platform code, always include `tigerstyle-typescript.md`.
- For Effect work: `repos/effect/LLMS.md`, `effect-v4-guidance.md`, and the Effect source and
  tests for each API used. Run `pnpm refs:sync` if the checkout is missing.

## 4. Rules every decision is held to

- **No runtime compatibility shims.** For a published API or format break, plan the packaged
  automatic upgrader and release tests for the current major and ten preceding published majors
  under the [upgrade policy](../../AGENTS.md#upgrade-policy) (except the one-time 2026-12-23
  clean-break waiver for removing `@zelavis/app`). Include the separate ten-layout
  minimum for Project data. Preserve Project locks until explicit Project upgrade.
- **No workarounds** around `check:tigerstyle`, `check:effect-usage`, repo rules or the parity
  test. Migrate touched legacy code and add its file to `migratedFiles` (`AGENTS.md § Effect Version`).
- **Authority comes first**: principal, permission or grant, scope (system, Project, service,
  Tenant), invariants, bounds, and crash behavior for every state change
  (`AGENTS.md § TigerStyle Adaptation`, `§ Core Access-Control Rule`).
- **Boundaries** (`AGENTS.md § Platform And App Service Boundary`):
  - Platform vs Project runtime;
  - System Store vs Project database;
  - control plane vs data plane;
  - runtime-neutral core (no `node:` imports) vs `adapters`;
  - Fabric is the one placement authority. Project defaults apply at creation. Qualify Linux sandbox changes on systemd and guest changes on KVM. Record WSL 2 and native Linux separately. See the [trust rules](distribution-trust-model.md) for automatic guest preparation;
  - the dashboard is a client.
- **JS, HTTP and CLI parity**: one domain operation exposed through the SDK, `/zelavis/api/v1/`
  and the CLI together. Plugin APIs use `plugins.<namespace>`
  (`AGENTS.md § Endpoint-Backed Capability Rule`).
- **Scalability is rule one** for database and Fabric work. Cost follows the number of changes,
  never the number of Tenants. Use bounded concurrency (`AGENTS.md § Database Architecture Rules`).
- **Database rules** (`AGENTS.md § Database Architecture Rules`):
  - writes go through the documents API;
  - checks run inside the transaction;
  - the log is appended before lenses are projected;
  - a transaction covers one partition;
  - cross-partition work is a workflow.
- **Effect v4** for asynchronous orchestration (`Effect.fn`/`Effect.gen`, typed failures, scoped
  finalizers). Synchronous code stays plain TypeScript (`AGENTS.md § Effect Version`).
- **Cleanup**: anything keyed by Project identity registers a Project deletion participant
  (`AGENTS.md § Platform And App Service Boundary`).

## 5. Contracts in Zelavis terms

- Effect `Schema` definitions for inputs, outputs, persisted records and errors (error tags).
- Operation definition: resource and action, HTTP method and path, access requirement, handler.
  The SDK lives in `packages/zelavis/src/sdk`.
- CLI command and flags, `--json` output, and how each failure tag maps to HTTP status, SDK error
  and CLI exit code.
- Dashboard: a Fuzor screen or `fz-island` in `packages/zelavis/services/zelavis-ui/app`. No
  React except the Glide grid. State goes in the URL (`?sidebar=` and query keys), menus declare
  a `surface`, and pages call public endpoints (`AGENTS.md § UI Package Rules`).
- Dashboard caller authority comes from authenticated `runtime/access`; public `runtime/config`
  carries only runtime configuration (`AGENTS.md § UI Package Rules`).
- Dashboard shell and views: `document.html` owns the frame and startup never replaces it.
  Locally rendered URL-backed views use Fuzor's `data-fz-view-query` / `data-fz-view-value`
  / `data-fz-view-values`, recognized by `router.isViewNavigation`, with no per-page query
  exceptions (`AGENTS.md § UI Package Rules`).

## 6. Tests

- `packages/zelavis/test/*.test.mjs` run with `node --test` (`packages/zelavis/package.json`),
  using helpers such as `_platform.mjs`, `_database.mjs` and `_runtime.mjs`.
- Auth tests are `test/auth-*.test.mjs` over the `test/_auth.mjs` harness (an Auth instance on an
  in-memory database with a controllable clock); a ported upstream case keeps its name and
  assertions (`AGENTS.md § Zelavis Auth`).
- Tests import the built output (`../dist/...`), so build first with `pnpm --filter zelavis run build`
  from the repository root. Run focused tests from the root with
  `pnpm --filter zelavis exec node --test test/<file>.test.mjs`. Some suites inspect package-relative
  source paths, so a direct root-level `node --test packages/zelavis/test/...` fails for capability
  parity (`packages/zelavis/test/capability-parity.test.mjs` → `collect`).
- Recipe runtime failures are tested by wrapping the real local Agent runner:
  `test/recipe-project-runtime.test.mjs` → `setup(t, { agent })` and
  `test/recipe-contract2.test.mjs` → `setup(t, first, { strict })`. The plan controller is tested
  directly in `test/recipe-plan-controller.test.mjs` → `setup`, `makeHost` and `failureOf`.
- Dashboard tests are `packages/zelavis/services/zelavis-ui/tests/*.test.mjs`. Browser tests use
  Playwright (`@playwright/test`'s `chromium`, driven by plain scripts rather than the Playwright
  test runner): `packages/zelavis/services/zelavis-ui/scripts/test-{service-ui,server-views,route-parity,embedded-server-views}.mjs`,
  run by its `test:browser` script (which also reruns the embedded suite with `--nested-auth`) and
  from the root by `pnpm run ci:ui`. A browser step that changes data waits for the page's own
  sign that the server answered before reading anything back. A new page adds its
  pattern to `app/dashboard-routes.ts` so the route parity suite visits it at desktop and
  mobile sizes; a new flow extends the suite that covers its area
  (`packages/zelavis/services/zelavis-ui/package.json`, `AGENTS.md § UI Package Rules`).
- A real Platform with a real remote Agent on one machine: `test/project-failover.test.mjs` (Platform behind a plain
  HTTP server, `createRemoteProjectAgent` with an `openssl` certificate, trust read from the System Store) and
  `test/remote-project-agent.test.mjs` (a test-made Ed25519 trust key with `createHttpsProjectDispatcher`).
- Failure paths and crash/recovery cases are required. New state machines get seeded model tests
  with reproducible seeds (`AGENTS.md § TigerStyle Adaptation`).
- `packages/zelavis/test/capability-parity.test.mjs` must cover a new operation. A new dashboard
  page adds its pattern to `packages/zelavis/services/zelavis-ui/app/dashboard-routes.ts`.

## 7. Gates and verification

Run everything from the repository root, never from a package (`AGENTS.md § Verification`).

- `pnpm run verify` always runs, and covers:
  - `check:effect-source`, `check:effect-usage`, `check:tigerstyle` and `test:repo-rules`;
  - build, typecheck and test (`package.json`).
- `pnpm run ci:ui` when the dashboard or its called APIs changed. Install Chromium before browser-dependent runtime and UI suites (CI, `.github/workflows/ci.yml`).
- `pnpm run docs:check` when docs changed.
- How an executor works and reports is `AGENTS.md § Executing Changes` (validate at milestones,
  stop only the piece a conflict touches, pre-existing failures only with evidence, the
  Implemented / Validation / Issues / Deviations / Status report). Section 8 applies that
  protocol and the automatic copy-ready handoff in `AGENTS.md § Next-session prompt for plan
  execution`. When work remains, the executor's final reply includes the prompt even if the
  session ends between parts or at a blocker.

## 8. Docs and notes

- Public docs currently live under `website/pages/`; update them and package READMEs when public
  API or architecture changes.
- Update `AGENTS.md`, `docs/references/` and `.agents/skills/` together when durable guidance changes.
- Open follow-ups and limits become added items in the plan's `## Progress`
  (`AGENTS.md § Repo Structure`).

## 9. Traps

- Express or Hono-style handlers → define one operation and let the transports adapt it.
- Promise chains or `async` orchestration → Effect. This includes code copied from another project: `check:effect-usage` reports every `async` function and `await` under `packages/zelavis/src` and its baseline is empty (`scripts/check-effect-usage.mjs` → `inventory`, `scripts/effect-migration-baseline.json`), so ported code is translated line for line to `Effect.fn` generators, never pasted.
- Auth module changes → use Effect generators over `tx.db` (never `async`/`await`), keep any derived file's Apache-2.0 provenance header and `src/auth/upstream.json` entry (`pnpm auth:upstream` checks upstream diffs). Putting an Auth module's tables in a Tenant of its own breaks atomic sign-up: they live in the runtime's one Auth partition (`AGENTS.md § Zelavis Auth`).
- `try/catch` with logging → a typed failure.
- A React route → a Fuzor screen.
- Reading before the transaction → check inside it.
- A per-Tenant loop → a change-driven design.
- A shim to keep old data working → delete it; recreate development Projects, and move published
  Project layouts only through the explicit Project upgrade.
- A static import of Auth, the database or the `effect` barrel into a file the Project's
  persistent host loads → `effect/<Module>` imports and a lazy `import()`
  (`test/project-host-footprint.test.mjs`, `AGENTS.md § Effect Version`).
- Edit canonical skills in `.agents/skills/` and refresh the physical mirror in `.claude/skills/`. Keep plans and shared references under `docs/`.
- A new Platform record keyed by Project identity without a deletion participant → register one
  beside `project-placement-authority` and `app-data-placement` in `src/index.ts`
  (`AGENTS.md § Platform And App Service Boundary`).
- Reading an earlier Zelavis release → find its version commit with
  `git log -S'"version": "2.0.0-alpha.<n>"' -- packages/zelavis/package.json` and read its source with `git show <commit>:<path>`.

## 10. Forbidden patterns

Never in the implementer block or the plan:
- compatibility aliases or legacy fallbacks;
- silent catches or `Effect.ignore`;
- unbounded concurrency;
- unchecked `JSON.parse` casts;
- Promise orchestration in Platform code;
- edits to generated output (`dist/`, `website/dist/`, `website/.astro/`) or `repos/effect/`;
- independent edits to the Claude skill mirror.
