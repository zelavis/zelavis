---
"zelavis": major
"@zelavis/ui": major
"@zelavis/hosting": major
---

Remove the bundled `@zelavis/app` Project recipe package and run native Zelavis Projects directly in the Project role with one exact `engineVersion` pin and no `recipe`, `recipeStatus`, `recipeHistory`, or `recipeUpdateMode` fields.

Breaking change (deliberate clean break under the 2026-12-23 owner waiver):
- Existing native Project records and prepared descriptors from the recipe-backed shape are incompatible and must be recreated from fresh state. No compatibility aliases, legacy readers, or converters are shipped.
- `ZelavisProjectCreateInput`, `POST /runtime/projects`, `POST /runtime/projects/:id/upgrade`, and `zelavis projects create|upgrade` enforce exclusive native (`engineVersion`) vs recipe (`recipeName`, `method`, `softwareVersion`, `installHostPackages`, `dataLayoutOnly`) options.
- `@zelavis/hosting` plan limits require explicit `zelavis: boolean` alongside optional `recipes?: string[]`, and provisions persist `kind: "zelavis" | "recipe"`. Existing Hosting plans and provisions from the previous shape are incompatible.
- Native Firecracker guest profiles remove `APP_VERSION` from `SHA256SUMS`.
- Third-party recipes (such as WordPress) retain their recipe locks, acquisition, managed integration, and upgrade lifecycle unchanged.
