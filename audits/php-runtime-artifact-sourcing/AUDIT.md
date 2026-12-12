# PHP Runtime Artifact Sourcing Audit

**Date:** 2026-12-10

**Repository revision:** `dd30bb6489157794136d4f19590ebac573baebfb`

**Scope:** Current recipe PHP artifacts and publishing flow; public PHP, StaticPHP, and Docker alternatives. Read-only evidence audit.

## Executive summary

The six PHP recipes use three exact PHP versions (8.1.34, 8.3.32, 8.4.23), each with CLI and FPM builds across Linux/macOS x86_64 and aarch64: 48 recipe/runtime/platform assignments and 24 distinct pinned artifacts. Twenty artifacts currently use `dl.static-php.dev`; four (8.4.23 CLI/FPM on Linux/macOS aarch64) use `mirror.zelavis.com`.

On 2026-12-10, HEAD requests confirmed that public StaticPHP bulk artifacts exist for every current version, SAPI, and platform, including the four exact 8.4.23 ARM64 candidates now mirrored by Zelavis. They report the expected gzip content type and were last modified on 2026-12-03. This removes a version/platform/SAPI availability gap, but does **not** prove binary contents, module parity, or a third-party SHA-256 for each file. The published bulk build metadata lists a broad extension set but omits `pdo_sqlite`, while Zelavis’s custom build explicitly includes and checks it. Recipe manifests do not encode per-app extension requirements. Thus the public artifacts are credible replacement candidates, not yet verified drop-ins.

**Recommendation:** Keep current recipe pins and the R2 build/publish path for now; do not access the private bucket or change code as part of this audit. In a separate qualification, verify the external archives’ exact PHP version, CLI/FPM executable, actual loaded modules (especially `pdo_sqlite`), and required runtime behavior, then repin the four ARM64 slots with newly computed SHA-256 values and appropriate byte bounds if they pass. Retire the Zelavis mirror/build service only after all current uses and any required custom extension gap are resolved. Docker is not a storage replacement: its official exact-version CLI/FPM images are available, but using them would require an explicit containerized Project runtime contract. The existing recipe `container` methods use Docker for databases, not PHP execution.

PHP 8.1 is no longer in PHP’s currently supported version branches, while PrestaShop pins 8.1.34; this is a separate recipe/runtime maintenance risk. The PHP build documentation also makes an overbroad statement about php.net publishing only source for Linux/macOS; current PHP documentation directs users to distribution packages as well as source compilation.

## Findings

See [FINDINGS.md](./FINDINGS.md) for evidence, confidence, risks, and recommendations.

## Coverage and validation

See [COVERAGE.md](./COVERAGE.md) for the complete 48-row recipe matrix, pinned artifact metadata, external source review, checks, and evidence limits.

The report directory `audits/php-runtime-artifact-sourcing/` is **not ignored by Git** (`git check-ignore` returned 1). No source, recipe manifest, product documentation, configuration, `.gitignore`, or generated output was changed. The only task changes are this report, its two linked report files, and the plan’s progress/execution report.

The initial worktree was already dirty, including edits to `.agents/references/plan-writer.md`, `.gitignore`, `AGENTS.md`, backend/runtime files, UI files, tests, and `website/pages/architecture/execution-backends/index.md`, plus the untracked `.agents/plans/` directory. Those changes were preserved.

**Verification:** The plan’s exact static inventory search was run and reconciled; public static artifact checks used HEAD only; Docker Hub and official PHP/StaticPHP pages were read as public metadata. No binaries/images were downloaded, no R2 account or objects were accessed, and no builds or tests were run. `git diff --check` and final worktree checks are recorded in [COVERAGE.md](./COVERAGE.md).
