# @zelavis/hosting

## 1.0.0-alpha.2

### Major Changes

- b08b786: Remove the bundled `@zelavis/app` Project recipe package and run native Zelavis Projects directly in the Project role with one exact `engineVersion` pin and no `recipe`, `recipeStatus`, `recipeHistory`, or `recipeUpdateMode` fields.
  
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

### Patch Changes

- Updated dependencies [7a1199f]
- Updated dependencies [662e7c3]
- Updated dependencies [662e7c3]
- Updated dependencies [7ddf7cb]
- Updated dependencies [662e7c3]
- Updated dependencies [983d3af]
- Updated dependencies [3c89164]
- Updated dependencies [d08dd04]
- Updated dependencies [662e7c3]
- Updated dependencies [2ff5c52]
- Updated dependencies [662e7c3]
- Updated dependencies [b08b786]
- Updated dependencies [ed75d3e]
- Updated dependencies [662e7c3]
- Updated dependencies [662e7c3]
- Updated dependencies [ae17509]
- Updated dependencies [ae17509]
- Updated dependencies [662e7c3]
- Updated dependencies [eda2cfa]
- Updated dependencies [1d58147]
- Updated dependencies [ae17509]
- Updated dependencies [1d58147]
  - zelavis@2.0.0-alpha.48
  - @zelavis/ecommerce@2.0.0-alpha.5

## 1.0.0-alpha.1

### Patch Changes

- db75481: Add Hosting Provider, an optional Platform service for selling Project plans
  through Ecommerce, enforcing quotas, and suspending Projects when payment lapses.
  
  Keep local Marketplace services scoped as extensions and let sandboxed service
  pages offer hosted links in the dashboard.
- Updated dependencies [ecf2021]
- Updated dependencies [db75481]
- Updated dependencies [baf5c69]
- Updated dependencies [19b519a]
- Updated dependencies [db75481]
- Updated dependencies [baf5c69]
- Updated dependencies [9f35b3f]
- Updated dependencies [db75481]
  - zelavis@2.0.0-alpha.46
  - @zelavis/ecommerce@2.0.0-alpha.5
