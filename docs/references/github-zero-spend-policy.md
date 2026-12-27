# GitHub Zero-Spend Policy

The owner requires zero paid GitHub usage (2026-10-06). Keep CI on standard
`ubuntu-latest` runners in the public repository. Do not introduce larger or
paid runners, hosted macOS/ARM build matrices, Actions artifact uploads, GitHub
release archives, or Actions dependency caches without an explicit owner request
changing this policy. Every `actions/setup-node` step must omit `cache` and set
`package-manager-cache: false`; do not replace it with `actions/cache` or another
remote cache. Fresh dependency downloads are an intentional tradeoff.

Release qualification runs on those same free runners (owner decision,
2026-12-27): `pnpm release:check:github` starts one runner for each part, only
from a tag a maintainer pushes, so the owner's Mac stays free for work.
macOS/ARM qualification and extra installer/provisioning checks belong on the
owner's Mac or in disposable environments on the existing VPS. Never direct
untrusted public pull-request code to the everyday Mac or production VPS.
Publishing stays on npm through the existing release commands; do not restore
the retired distribution archive workflow.

Billing controls live in GitHub settings, not in Git. Maintain organization-wide
$0 budgets with Stop usage enabled for Actions, Packages, Codespaces and Git LFS.
Do not add payment methods, increase cache limits above the included allowance,
or claim that a budget is configured without inspecting the live setting.
Instructions for checking budgets, deleting obsolete artifacts, and clearing
rebuildable caches are in `docs/references/github-zero-spend.md`. Keep that
reference and the repository-maintainer skill aligned with these rules.

`pnpm dev` runs best-effort Effect-based GitHub storage maintenance for an
upstream checkout and authenticated core-team members with repository Write
access. It checks on startup and hourly; cleanup is due every seven days, based
on the shared repository variable `ZELAVIS_ACTIONS_STORAGE_LAST_CLEANUP`, not a
local timestamp file. The variable records verified successful cleanup only.
`pnpm github:storage:check` is read-only; `pnpm github:storage:clean` uses the same
due check and policy. Delete only recognized pnpm dependency caches idle for
at least 24 hours and recognized archives at least 24 hours old from completed
runs of the retired Distribution artifacts workflow. Preserve security reports,
unknown items and recent data. Tolerate concurrent deletion; this timestamp is
not an atomic global lock. Missing auth or API failures never block development.
Each maintainer uses their own `gh` authentication; fine-grained tokens require
Actions write and Variables write, with no billing or Admin access. Skip automatic
maintenance in CI, forks, and when `ZELAVIS_GITHUB_MAINTENANCE=0`. Stop its fiber
and pending subprocesses when the dev server shuts down. No shared credentials,
OS timers, cleanup workflows, or reference-sync side effects.
