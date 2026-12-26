# Findings

All paths refer to revision `bb47a3589a` at the repository root.

## VER-001 — The update offered or approved can differ from the one applied

**High severity for opt-in stable automatic updates. Confirmed in memory.** The incorrect manual offer also affects prerelease version comparisons. No production upgrade was performed.

`packages/zelavis/src/project.ts:1650-1664,1769-1771` compares the locked recipe with the parent's shipped or listed recipe. Any unequal version counts as an upgrade. Automatic reconciliation checks that pair against the channel and then calls upgrade with no exact target (lines 2643-2654). The native driver independently selects the newest installed engine and its bundled recipe (`packages/zelavis/src/adapters/projects/_node-project-runtime.ts:683-692`). The manager substitutes that recipe after the policy decision (lines 3790-3801 of `project.ts`).

| In-memory case | Result |
| --- | --- |
| Parent recipe `1.0.1-alpha.46`, latest engine `2.0.0-alpha.47` carrying `1.0.1-alpha.47` | Project on latest advertised the older recipe as an upgrade. Upgrade refused because the selected version was already locked. |
| Engines `2.0.0` and `2.0.1` both carry `1.0.1` | Recipe status was current, yet default upgrade moved the engine to `2.0.1`. Recipe status alone cannot describe engine availability. |
| Project on `2.0.0` with recipe `1.0.0`, parent advertises `1.0.1`, latest engine `3.0.0` carries `2.0.0` | Under automatic patch policy, reconciliation selected `3.0.0` and recorded recipe `2.0.0`. Even the recipe crossed its permitted major boundary. |

The policy defaults to manual. It excludes prerelease recipe versions (`packages/zelavis/src/project.ts:280-289,343-368`). The third case used hypothetical stable releases. The dashboard directly presents the first case as a newer recipe (`packages/zelavis/services/zelavis-ui/app/projects-pages.ts:378-395`).

**Resolution** — Resolve one exact candidate including engine and bundled recipe. Use the same candidate for display, policy, and execution. Revalidate it under the lifecycle lock and refuse a changed selection. Enforce existing recipe limits and explicitly define native engine limits before allowing automatic engine changes. Cover all three cases and a catalogue change during an update.

**Requirements** — `packages/zelavis/src/project.ts:280-284` defines the channel guarantee. `docs/references/runtime-independence-rule.md:54-63` requires exact selections. `website/pages/architecture/updates/index.md:93-103` allows an older parent with newer installed engines.

## UI-001 — The dashboard uses package identity as a capability

**Medium severity. Confirmed in source.** Creation picks the default, requests versions and sends the selected engine by matching the literal package name. Existing Projects also need that name to show Manage version, even when the driver reports independent version support. The card displays recipe version first. See `packages/zelavis/services/zelavis-ui/app/projects-pages.ts:101-111,134,249-250,273-275,429`.

This duplicates backend policy and couples the UI to the package layout. Return default selection and supported version actions from the server, using the existing capabilities where sufficient. Keep trust and eligibility checks server-side. Cover eligible, unsupported and managed Projects. `docs/references/current-important-runtime-facts.md:10` explicitly forbids dashboard recognition by recipe name.

## DOC-001 — The architecture guide gives conflicting version advice

**Low severity. Confirmed in source.** `website/pages/architecture/platform-project-recipes/index.md:83-89,106-119` says the versions match and the local Node driver cannot run independent versions. The manifests at `packages/zelavis/package.json:2-3` and `packages/zelavis/services/zelavis-app/package.json:2-3` show `2.0.0-alpha.47` and `1.0.1-alpha.47`. `docs/references/platform-and-app-service-boundary.md:7-11,21-38` also implies identical versions and independent Marketplace choice. Installed selection reads the chosen release's package at `packages/zelavis/src/adapters/runtime/_node-runtime-catalog.ts:104-118`.

Describe a matching bundled pair, distinguish source and installed execution, and align the guide with `website/pages/architecture/updates/index.md:86-105`. Reconcile manual defaults with explicit auto policy. See `AGENTS.md` § Documentation Expectations.
