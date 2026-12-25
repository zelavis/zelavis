# Coverage and verification

Reviewed the unified package, bundled recipe and history, Platform and Project entrypoints, Gateway scope, Node catalogue, preparation and handover, registry, isolation checks, dashboard version controls, hosting defaults and update documentation. Read the installed-release checks in `distribution/scripts/qualify-installed-update.mjs:414-449,472-499`. The review concerns native Project identity and version selection.

## Executed from the repository root

Node v26.15.1 with existing build output. All 13 tests passed.

- `node --test packages/zelavis/services/zelavis-app/test/app-recipe.test.mjs packages/zelavis/test/project-engine-versions.test.mjs` passed 10 tests. Includes expected injected commit failures and rollback checks.
- `node --test packages/zelavis/test/project-update-policy.test.mjs` passed 3 tests.

The engine fixture uses the same version for both identities (`packages/zelavis/test/project-engine-versions.test.mjs:9-23,45-65`). The policy fixture uses a generic recipe with no installed engine selector (`packages/zelavis/test/project-update-policy.test.mjs:25-51,89-144`). Neither exercises the divergence in [VER-001](FINDINGS.md#ver-001--the-update-offered-or-approved-can-differ-from-the-one-applied).

## Additional probes

Ran three cases in a single Node process using a script supplied on standard input. For each row in VER-001, created a fresh `createProjectManager` using `createMemorySystemStore`, `autoReconcile: false`, an official `@zelavis/app` registry entry at the parent version and a simulated native driver. Its version resolver returned the exact requested engine or the newest installed one and that engine's recipe. The driver reported stopped and prepared no files. Created a stopped Project and inspected `get` before and after the operation. Used `upgrade(id, {restart:true})` for the first two cases. For the third, added the intermediate installed pair `2.0.1` and `1.0.1`, set auto patch policy and called `reconcile()` once. Closed each manager.

## Limits

The experiments establish manager decisions and persisted in-memory selections. Real release qualification, disk layout migration, browser behavior and OS isolation were not exercised. No package rebuild, full verification, UI build or docs build was run because those write artifacts and the audit was read-only outside this directory. The working tree already had edits to `docs/references/repo-structure.md`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` and untracked `apps/`. These were left alone.
