# Does Zelavis need `@zelavis/app`?

**Recommendation** — Give native Projects a single operator-facing version, the Zelavis engine they run. Keep the bundled recipe as an implementation detail for now. It buys a common creation, verification and recovery path. Its independent version is a poor way to describe a native Project.

## What runs

Both entrypoints construct `new Zelavis`. The Platform supplies Project management and placement. Its hosted Project uses `role: "project"`, `projects: false`, its own data directory and Project-scoped Gateway authority. An installer-managed Platform can host several Projects on different qualified installed releases where the driver supports selection. Checkout execution uses its development engine. Delegating management of further Projects to a hosted runtime remains future work.

See `packages/zelavis/src/adapters/_node-platform-engine.ts:73-86,126-129`, `packages/zelavis/src/adapters/_node-project-engine.ts:138-170`, `packages/zelavis/src/index.ts:7619-7689,7776-7798,8064-8072` and `docs/references/platform-and-app-service-boundary.md:325-343`.

## What the package buys

The engine already supplies Auth, database and workloads. Commit `5473dd7c3f` removed the recipe's backend setup. Today its executable contribution is the Overview menu. Its manifest also supplies a default catalogue entry, identity and native runtime declaration. The separate `zelavis/app` public subpath exports code from the unified package. It is independent of this naming decision.

The installed driver chooses an engine and derives its exact bundled recipe. The Project freezes that package and checks its digest, name and version on load. The current engine refuses a missing or mismatched recipe. Deleting the folder would break startup. The distribution already includes its files and uses the workspace package as a development dependency.

See `packages/zelavis/services/zelavis-app/{package.json:1-35,src/index.ts:1-26}`, `packages/zelavis/package.json:67-70,207-212,241-247`, `packages/zelavis/src/adapters/services/local-services.ts:541-548`, `packages/zelavis/src/adapters/runtime/_node-runtime-catalog.ts:99-126` and `packages/zelavis/src/adapters/recipes/_recipe-artifact.ts:109-158`.

## Decision

- Present **Zelavis** as the default Project choice. Show the selected Zelavis version and one update action. Derive native updates from the installed engine catalogue. Retain the recipe digest for verification.
- Keep the recipe abstraction for software with its own installation and lifecycle, such as WordPress. A managed application can also have a private Zelavis integration runtime.
- Keep the existing shared lifecycle. Centralize recognition of the verified built-in recipe at the trusted boundary. Let the dashboard consume the server's default and supported actions. A generic native runtime or self-declared capability alone cannot establish official identity.
- Reconsider separate publication only after checking consumers and historical engines. Removing the official recipe contract would change the architecture decision in `docs/references/platform-and-app-service-boundary.md:7-40,90-99,194-217`. Published breaking changes require automatic upgrades under `AGENTS.md` § Upgrade Policy. Preserve old engine selections, independent of parent updates.

## Investigation

Read-only review of `dev` at `bb47a3589ab9f451981efdf97416fbb988c9df96` plus local working-tree context. Traced startup, version selection, upgrade policy, clients and release packaging. Ran 13 focused tests against existing build output and three in-memory experiments. No installed system or browser was exercised.

[Findings](FINDINGS.md) cover one update-target defect with two observed effects, a dashboard boundary violation and a documentation conflict. [Coverage](COVERAGE.md) details the checks and limits. Git does not ignore this report directory. Only the three untracked audit files were added.
