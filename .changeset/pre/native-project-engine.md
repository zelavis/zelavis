---
"zelavis": major
"@zelavis/ui": major
"@zelavis/hosting": major
---

Remove the bundled `@zelavis/app` Project recipe package and run native Zelavis Projects directly in the Project role with one exact `engineVersion` pin and no `recipe`, `recipeStatus`, `recipeHistory`, or `recipeUpdateMode` fields.

Breaking change, with automatic upgrades from every release up to `2.0.0-alpha.47`:
- **Update now** converts stored Projects, and each stays on its engine until you upgrade it. Projects made by releases up to `alpha.15`, which recorded no engine, start again after `zelavis projects upgrade <id>`. An interrupted or failed update returns to the previous release with its own records.
- The Platform can go back to `alpha.26` or later while no Project was created on, upgraded to or isolated by the new release. A downgrade without `--live` is refused.
- A copy from npm or a source checkout whose Projects hold data older than `alpha.45` wrote is refused with nothing changed. Move its data to a server installation to bring it forward.
- An installation over a release that kept its master secret in the System Store keeps that secret.
- A Project upgrade that stops before its earlier data was moved no longer leaves the Project unable to start.
- `ZelavisProjectCreateInput`, `POST /runtime/projects`, `POST /runtime/projects/:id/upgrade`, and `zelavis projects create|upgrade` enforce exclusive native (`engineVersion`) vs recipe (`recipeName`, `method`, `softwareVersion`, `installHostPackages`, `dataLayoutOnly`) options. `zelavis migrate-source <directory>` rewrites code that named `@zelavis/app`.
- `@zelavis/hosting` plan limits require explicit `zelavis: boolean` alongside optional `recipes?: string[]`, and provisions persist `kind: "zelavis" | "recipe"`. Existing plans and provisions are converted when the service starts. A plan that named no recipes now sells native Projects only. Update the service right after the Platform.
- Native Firecracker guest profiles remove `APP_VERSION` from `SHA256SUMS`.
- Third-party recipes (such as WordPress) retain their recipe locks, acquisition, managed integration, and upgrade lifecycle unchanged.
