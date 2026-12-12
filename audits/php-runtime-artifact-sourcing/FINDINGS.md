# Findings

The findings below distinguish verified repository facts from evidence gaps. This audit makes no source or runtime changes. The complete inventory and source record are in [COVERAGE.md](./COVERAGE.md).

## PHP lifecycle and artifact source

### PHP-001 — Existing StaticPHP artifacts cover the four current mirror slots

- **Severity:** Informational
- **Confidence:** High for availability; medium for replacement suitability
- **Evidence:** Drupal, Joomla, and DokuWiki pin PHP 8.4.23 CLI/FPM to `mirror.zelavis.com` only on `linux-aarch64` and `macos-aarch64`; their x86_64 entries already use `dl.static-php.dev` ([Drupal manifest](../../zelavis-services/drupal/package.json:59), [Joomla manifest](../../zelavis-services/joomla/package.json:59), [DokuWiki manifest](../../zelavis-services/dokuwiki/package.json:45)). On 2026-12-10, HEAD requests to the corresponding four `dl.static-php.dev` URLs returned HTTP 200 after HTTPS redirects, with `application/gzip` and 31,498,384 / 31,522,690 bytes for Linux ARM CLI/FPM and 36,179,860 / 36,200,205 bytes for macOS ARM CLI/FPM.
- **Root cause / trigger:** Current recipe manifests retain the Zelavis mirror for those four platform/SAPI combinations even though StaticPHP’s public bulk site now lists the same exact version and target. A user considering mirror retirement could mistakenly conclude those architectures are unavailable externally.
- **Impact:** The four mirror entries may be replaceable, reducing dependence on a Zelavis-owned bucket and custom publishing. The current external metadata does not establish that the archives have the same extension set or that their payloads match any digest pinned in the manifests.
- **Recommendation:** Keep existing pins unchanged until candidate archives are tested. If candidates satisfy the recipe contract, compute and review each candidate’s SHA-256, update `maxBytes` from the measured artifact size with a bounded margin, and ship the new manifest pins. Do not fetch or inspect R2 objects as part of this audit.
- **Applicable requirement:** Plan steps 1–3; the plan’s invariant to separate archive availability from digest integrity.

### PHP-002 — Static artifact extension parity is not established by public metadata

- **Severity:** Medium
- **Confidence:** High that the published build metadata differs; unverified whether a particular binary lacks `pdo_sqlite`
- **Evidence:** Zelavis’s [`extensions.txt`](../../distribution/php-builds/extensions.txt:1) is the compile target for its custom builds and explicitly includes `pdo_sqlite` (line 28). `build.sh` checks that each configured extension is loaded before packaging (lines 137–148). StaticPHP’s public [`build-extensions.json`](https://dl.static-php.dev/static-php-cli/bulk/build-extensions.json) and [`README.txt`](https://dl.static-php.dev/static-php-cli/bulk/README.txt), accessed 2026-12-10, describe the current published bulk build set; neither names `pdo_sqlite`. StaticPHP’s general [supported-extension table](https://static-php.dev/en/guide/extensions.html) lists `pdo_sqlite` as supported on Linux and macOS, but that is a capability statement, not an attestation for these exact bulk archives. No PHP package manifest in the six recipes declares its required extension set.
- **Root cause / trigger:** Current recipe runtime manifests pin only version, URL, SHA-256, byte bound, and executable; they do not carry a module list or a per-artifact module attestation. The public bulk listing exposes a shared build list, not the output of `php -m` for every individual archive.
- **Impact:** A successful HEAD check proves availability and size metadata only. It cannot prove the interpreter version, executable content, extension inventory, or whether the application's operation works. Switching to an artifact without that evidence risks runtime failures. Conversely, `pdo_sqlite` may be included through a build dependency even though it is not explicitly listed, so absence must not be asserted without inspecting or testing the binary.
- **Recommendation:** Before repinning, require either a versioned per-artifact build attestation or a controlled test of each candidate archive using the normal SHA-256 verification path, checking `php -v`, `php -m`, `php-fpm -v`, and the modules actually required by each recipe. At minimum resolve the `pdo_sqlite` discrepancy; preserve the custom build only for demonstrable module or provenance gaps.
- **Applicable requirement:** Plan sections 1–3 and the repository’s digest-pinned recipe runtime contract in `AGENTS.md`, “Distribution Trust Model”.

### PHP-003 — PrestaShop’s PHP 8.1 runtime is outside PHP’s supported branches

- **Severity:** Medium
- **Confidence:** High
- **Evidence:** [PrestaShop’s recipe manifest](../../zelavis-services/prestashop/package.json:59) pins PHP CLI and FPM 8.1.34. PHP’s [Supported Versions](https://www.php.net/supported-versions.php) page, accessed 2026-12-10, lists 8.2 through 8.6 as supported branches and no longer lists 8.1. The source archive may remain available, but that does not mean the branch still receives fixes.
- **Root cause / trigger:** The recipe’s pinned PHP line has aged out of upstream support.
- **Impact:** A project using this PHP version may not receive upstream PHP security fixes. This is independent of whether the runtime is obtained from StaticPHP, Zelavis R2, or Docker.
- **Recommendation:** Review the pinned PrestaShop release’s supported PHP range and move to a supported PHP branch when that app version permits; otherwise state and track the compatibility/security constraint explicitly. Do not silently change the runtime during this artifact-sourcing audit.
- **Applicable requirement:** Plan step 1 (current exact recipe requirements) and the project’s release/security maintenance expectations.

### PHP-004 — Current PHP build documentation overstates php.net’s package model

- **Severity:** Low
- **Confidence:** High
- **Evidence:** [`distribution/php-builds/README.md`](../../distribution/php-builds/README.md:3) and the [PHP Builds architecture page](../../website/pages/architecture/php-builds/index.md:9) say php.net publishes only source for Linux/macOS. Current [PHP downloads](https://www.php.net/downloads.php) and [installation documentation](https://www.php.net/manual/en/install.php), accessed 2026-12-10, present distribution-provided binary packages (for example Debian packages), source compilation, and third-party macOS packages. PHP’s [release index](https://www.php.net/releases/index.php?json) publishes source archives and SHA-256 metadata, not a universal static CLI/FPM archive matrix matching Zelavis’s project runtime contract.
- **Root cause / trigger:** The documentation compresses “PHP does not publish a universal portable static binary for this contract” into “php.net publishes only source”.
- **Impact:** Readers can incorrectly infer that there are no Linux binary packages at all, or that OS packages are equivalent to recipe-owned, digest-pinned, cross-platform runtime archives.
- **Recommendation:** If the docs are updated in a separate change, say precisely that PHP’s project publishes source releases and directs users to OS/vendor packages, but does not publish the same universal, static, per-project CLI/FPM artifact matrix Zelavis consumes. This report does not edit the docs.
- **Applicable requirement:** Plan sections 1–3 and repository rule to distinguish implemented behavior from claims in public docs.

## Docker assessment

### PHP-005 — Docker Official Images exist at the exact PHP tags but are not an artifact-store substitute

- **Severity:** Informational
- **Confidence:** High
- **Evidence:** On 2026-12-10, Docker Hub’s public tag API reported active `cli-bookworm` and `fpm-bookworm` tags for 8.1.34, 8.3.32, and 8.4.23, with multi-platform Linux manifests (including amd64 and arm64) and a manifest digest for every tag. Docker’s [official PHP image documentation](https://hub.docker.com/_/php), accessed the same day, distinguishes the CLI and FPM variants and explains that images require a container engine. The five recipes that expose a `container` install method declare a Docker requirement for the database container; their PHP runtime still comes from `runtimes[].downloads` ([WordPress manifest](../../zelavis-services/wordpress/package.json:35), [Drupal manifest](../../zelavis-services/drupal/package.json:35)); DokuWiki only declares the native method ([DokuWiki manifest](../../zelavis-services/dokuwiki/package.json:29)).
- **Root cause / trigger:** “Docker” can refer either to a build environment, a database container, or a PHP Project runtime; those are different capabilities.
- **Impact:** Replacing R2 with a PHP image would add an OCI runtime and change how recipe commands, configuration, lifecycle, logs, network access, and updates are executed. It does not merely change where a tarball is stored. The images are Linux containers, not host-native macOS binaries.
- **Recommendation:** Do not adopt Docker to solve the artifact-distribution question. Evaluate it only through a deliberate, separately designed Project runtime contract. If a containerized PHP runtime is later selected, pin image digests, prove required extensions, and qualify the runtime lifecycle.
- **Applicable requirement:** Plan sections 1–3 and `AGENTS.md`, “Runtime Independence Rule” and “Platform And App Service Boundary”.
