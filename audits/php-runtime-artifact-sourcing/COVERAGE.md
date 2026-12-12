# Coverage and evidence

Audit date: 2026-12-10. Repository HEAD: `dd30bb6489157794136d4f19590ebac573baebfb`. Local changes were present before this audit; see [AUDIT.md](./AUDIT.md). The audit followed the read-only limit in section 8 of [the execution plan](../../.agents/plans/2026-12-09-php-runtime-artifact-sourcing.md): no code, manifest, product documentation, configuration, ignore rule, generated output, or external object was modified.

## Current recipe runtime inventory

The exact plan search found six maintained recipe manifests, with 48 assignments (six recipes × two executables × four platforms) and 24 unique artifact pins (three PHP versions × two executables × four platforms). Each manifest declares executable name, exact version, archive URL, SHA-256, and `maxBytes`; there is no per-recipe PHP extension list. Platform keys are `linux-aarch64`, `linux-x86_64`, `macos-aarch64`, and `macos-x86_64`.

The artifact table below has one row per distinct version/program/platform pin. Each row gives the entire URL, expected digest, manifest limit, and executable. The assignment table then gives one row per recipe/version/program/platform combination, referencing the unique artifact.

| ID | Version | Program | Platform | Current manifest archive | Pinned SHA-256 | maxBytes | Executable |
|---|---|---|---|---|---|---:|---|
| P01 | 8.1.34 | CLI | linux-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-cli-linux-aarch64.tar.gz | fcaad73ceadad5afe6820ab3510de4452dadc875b3a295bf22dc2678845922b2 | 39126040 | php |
| P02 | 8.1.34 | CLI | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-cli-linux-x86_64.tar.gz | e2932192836731163bf8d16d634f4bdda76c422ceb40c2c4d7c55ae63680f1aa | 38436918 | php |
| P03 | 8.1.34 | CLI | macos-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-cli-macos-aarch64.tar.gz | b721271659d6e3448c29c0dc5755ffc4b8a1498c4709e1aba6602cfb584a84e4 | 43678910 | php |
| P04 | 8.1.34 | CLI | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-cli-macos-x86_64.tar.gz | 5fe69256365f96a270e34208ec574be7012c8c08a23bdf52948d0d16d4d8ec6a | 44372569 | php |
| P05 | 8.1.34 | FPM | linux-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-fpm-linux-aarch64.tar.gz | a020585084d0d624e10ab795430816f160a73ad4e827130c55bc030be4f9ceb3 | 39150170 | php-fpm |
| P06 | 8.1.34 | FPM | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-fpm-linux-x86_64.tar.gz | c20b1283a4a635d4c062b473858a46d687e94bf8ef623f26e356592557065b15 | 38459987 | php-fpm |
| P07 | 8.1.34 | FPM | macos-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-fpm-macos-aarch64.tar.gz | c5faad9eac5ce9753c30a17fb2a2023dcf72e5b367e0ac76b81d006647ea0e52 | 43700585 | php-fpm |
| P08 | 8.1.34 | FPM | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.1.34-fpm-macos-x86_64.tar.gz | eab87df298d83c8182f296e3f56ac4025cdb2a74baa4b6587d27ea39ac31b5e6 | 44398195 | php-fpm |
| P09 | 8.3.32 | CLI | linux-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-cli-linux-aarch64.tar.gz | 4c29858ecfa30d93e854d17494f422b593afa6da8ec80ae979191e69604dc955 | 39316805 | php |
| P10 | 8.3.32 | CLI | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-cli-linux-x86_64.tar.gz | 7928396c17aabcd5bb074fe82e07b4cb693c6d04360a4415799a143a9f9686c6 | 38669719 | php |
| P11 | 8.3.32 | CLI | macos-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-cli-macos-aarch64.tar.gz | ac297da5c45c525c660b8d0c73f5aa478ad9005d7c85096dc841220aa9c192e4 | 43922439 | php |
| P12 | 8.3.32 | CLI | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-cli-macos-x86_64.tar.gz | 6e059d66d149f2faa1d216e494a660752ef7e5769f2d4fded9a0e089574949a2 | 44630898 | php |
| P13 | 8.3.32 | FPM | linux-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-fpm-linux-aarch64.tar.gz | f0d50fa3d8c5114a93cef02b44a1c01642018bc1dab96644d29ef2d1034eb624 | 39341876 | php-fpm |
| P14 | 8.3.32 | FPM | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-fpm-linux-x86_64.tar.gz | 02964d89c54810471c35bbd3877e1a420693305cb2e33aab18636d0db29ff7bc | 38694888 | php-fpm |
| P15 | 8.3.32 | FPM | macos-aarch64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-fpm-macos-aarch64.tar.gz | 0ceed30f5bd9e54f8a8046c3d28fad549f10220736e15dc16e15855d829fbd81 | 43943426 | php-fpm |
| P16 | 8.3.32 | FPM | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.3.32-fpm-macos-x86_64.tar.gz | aac3ec085e1d72cfecfeea75981a5301b92f8555655d0997a1875c14669b5dd5 | 44654722 | php-fpm |
| P17 | 8.4.23 | CLI | linux-aarch64 | https://mirror.zelavis.com/php/8.4.23/php-8.4.23-d2fd8460-cli-linux-aarch64.tar.gz | 3917adec0fdcaeceaf1351d0ffa226aaa78b52aee7b64f906d1e4007d9ed92c7 | 26893312 | php |
| P18 | 8.4.23 | CLI | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-cli-linux-x86_64.tar.gz | 5fa2b5f1cc9d7f79b19718926b4f4f0bb6949db52073b2fabf8ae52de3993af5 | 39412959 | php |
| P19 | 8.4.23 | CLI | macos-aarch64 | https://mirror.zelavis.com/php/8.4.23/php-8.4.23-d2fd8460-cli-macos-aarch64.tar.gz | 31aecc9a14a14e4105e4cd75b95628bcf8af15d8503305d2048b9c12c55d54f7 | 27449344 | php |
| P20 | 8.4.23 | CLI | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-cli-macos-x86_64.tar.gz | be88a71134d43e8800946f8372da931ee1796c400a1fb4cf2afd718644251ffc | 45526512 | php |
| P21 | 8.4.23 | FPM | linux-aarch64 | https://mirror.zelavis.com/php/8.4.23/php-8.4.23-d2fd8460-fpm-linux-aarch64.tar.gz | 2dbe9d8ca8ffa5688f09fc44b1600128da4ef3ae3d5113a09dd50f10c623c001 | 26923008 | php-fpm |
| P22 | 8.4.23 | FPM | linux-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-fpm-linux-x86_64.tar.gz | 40e341db82e5e90450122462aa6038fe653b63da951c1da1f10b15d0da4a26a0 | 39439713 | php-fpm |
| P23 | 8.4.23 | FPM | macos-aarch64 | https://mirror.zelavis.com/php/8.4.23/php-8.4.23-d2fd8460-fpm-macos-aarch64.tar.gz | 7d3ce0bf995159f2769e3d33b7b0d325b188ed556c12977f55ed683ec7a0cdcd | 27486208 | php-fpm |
| P24 | 8.4.23 | FPM | macos-x86_64 | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-fpm-macos-x86_64.tar.gz | 67bbb7f2b2543d45c8a4ab0e4759fbd956530e87fba47a00505c06f09c9b9950 | 45557726 | php-fpm |

| Recipe | Version | Command | Platform | Pin |
|---|---|---|---|---|
| DokuWiki | 8.4.23 | php | linux-aarch64 | P17 |
| DokuWiki | 8.4.23 | php | linux-x86_64 | P18 |
| DokuWiki | 8.4.23 | php | macos-aarch64 | P19 |
| DokuWiki | 8.4.23 | php | macos-x86_64 | P20 |
| DokuWiki | 8.4.23 | php-fpm | linux-aarch64 | P21 |
| DokuWiki | 8.4.23 | php-fpm | linux-x86_64 | P22 |
| DokuWiki | 8.4.23 | php-fpm | macos-aarch64 | P23 |
| DokuWiki | 8.4.23 | php-fpm | macos-x86_64 | P24 |
| Drupal | 8.4.23 | php | linux-aarch64 | P17 |
| Drupal | 8.4.23 | php | linux-x86_64 | P18 |
| Drupal | 8.4.23 | php | macos-aarch64 | P19 |
| Drupal | 8.4.23 | php | macos-x86_64 | P20 |
| Drupal | 8.4.23 | php-fpm | linux-aarch64 | P21 |
| Drupal | 8.4.23 | php-fpm | linux-x86_64 | P22 |
| Drupal | 8.4.23 | php-fpm | macos-aarch64 | P23 |
| Drupal | 8.4.23 | php-fpm | macos-x86_64 | P24 |
| Joomla | 8.4.23 | php | linux-aarch64 | P17 |
| Joomla | 8.4.23 | php | linux-x86_64 | P18 |
| Joomla | 8.4.23 | php | macos-aarch64 | P19 |
| Joomla | 8.4.23 | php | macos-x86_64 | P20 |
| Joomla | 8.4.23 | php-fpm | linux-aarch64 | P21 |
| Joomla | 8.4.23 | php-fpm | linux-x86_64 | P22 |
| Joomla | 8.4.23 | php-fpm | macos-aarch64 | P23 |
| Joomla | 8.4.23 | php-fpm | macos-x86_64 | P24 |
| PrestaShop | 8.1.34 | php | linux-aarch64 | P01 |
| PrestaShop | 8.1.34 | php | linux-x86_64 | P02 |
| PrestaShop | 8.1.34 | php | macos-aarch64 | P03 |
| PrestaShop | 8.1.34 | php | macos-x86_64 | P04 |
| PrestaShop | 8.1.34 | php-fpm | linux-aarch64 | P05 |
| PrestaShop | 8.1.34 | php-fpm | linux-x86_64 | P06 |
| PrestaShop | 8.1.34 | php-fpm | macos-aarch64 | P07 |
| PrestaShop | 8.1.34 | php-fpm | macos-x86_64 | P08 |
| TYPO3 | 8.3.32 | php | linux-aarch64 | P09 |
| TYPO3 | 8.3.32 | php | linux-x86_64 | P10 |
| TYPO3 | 8.3.32 | php | macos-aarch64 | P11 |
| TYPO3 | 8.3.32 | php | macos-x86_64 | P12 |
| TYPO3 | 8.3.32 | php-fpm | linux-aarch64 | P13 |
| TYPO3 | 8.3.32 | php-fpm | linux-x86_64 | P14 |
| TYPO3 | 8.3.32 | php-fpm | macos-aarch64 | P15 |
| TYPO3 | 8.3.32 | php-fpm | macos-x86_64 | P16 |
| WordPress | 8.3.32 | php | linux-aarch64 | P09 |
| WordPress | 8.3.32 | php | linux-x86_64 | P10 |
| WordPress | 8.3.32 | php | macos-aarch64 | P11 |
| WordPress | 8.3.32 | php | macos-x86_64 | P12 |
| WordPress | 8.3.32 | php-fpm | linux-aarch64 | P13 |
| WordPress | 8.3.32 | php-fpm | linux-x86_64 | P14 |
| WordPress | 8.3.32 | php-fpm | macos-aarch64 | P15 |
| WordPress | 8.3.32 | php-fpm | macos-x86_64 | P16 |

### Shared extension set and exactness

- The custom Zelavis build uses `distribution/php-builds/extensions.txt`, a shared build target, not a list declared independently by each recipe. It includes `pdo_sqlite`. `build.sh` builds both `cli,fpm`, checks the exact PHP version, checks each named extension via `php -m` (with a special function check for `mbregex`), and runs `php-fpm -v` before creating archives ([build.sh](../../distribution/php-builds/build.sh:92), [build.sh](../../distribution/php-builds/build.sh:136), [build.sh](../../distribution/php-builds/build.sh:146)).
- StaticPHP’s public bulk metadata is a shared build declaration. Its `build-extensions.json` and `README.txt` were retrieved on 2026-12-10. They name CLI, micro, and FPM builds and a set that includes most custom-build modules, but the explicit set does not include `pdo_sqlite`. General StaticPHP docs say `pdo_sqlite` is supported on Linux/macOS; this does not prove that the bulk artifacts have it.
- The package manifests have no `extensions`, `modules`, or equivalent field for per-recipe PHP requirements. Therefore this audit reports the known build-set difference, not a claim that any specific upstream archive fails an application.

## Artifact build, pin, publication, and runtime path

1. `distribution/php-builds/build.sh` fetches the exact static-php-cli builder version pinned in `spc.pins` and checks its SHA-256; it targets the current host platform, asks for the requested exact PHP version with `cli,fpm`, and feeds the shared extensions file.
2. Before compilation, `sources-lock.sh` compares downloaded sources to `sources.lock`. The checked-in source lock currently contains PHP 8.4.23 sections for Linux aarch64 and macOS aarch64, not lock sections for every recipe PHP version/platform. The build records archive filename, digest, byte count, builder, and extension-file digest; the custom archive filename includes the extension-set digest.
3. `pin.mjs` maps each build record to a recipe's same command and PHP major/minor series and writes URL, SHA-256, size bound, and executable. The check does not fetch files.
4. The PHP Builds service invokes fixed host operations. `zelavis.php-build-start` runs the embedded build in a digest-pinned Debian container with host-derived CPU/memory/disk bounds. `zelavis.php-build-upload` copies a completed archive from its labeled container volume and sends it directly to the presigned R2 URL. R2 credentials remain in the Platform environment; the build host receives only the short-lived URL. The service and operation implementations describe artifact creation and upload; they do not run PHP for Projects.
5. Recipe `runtimes[].downloads` is the current PHP artifact authority. Runtime acquisition selects the manifest platform, fetches the declared URL and mirrors, checks the SHA-256 and maxBytes, extracts by digest to a shared read-only runtime folder, and verifies that the named executable exists ([runtime selection](../../packages/zelavis/src/adapters/recipes/_recipe-runtimes.ts:62), [digest verification](../../packages/zelavis/src/adapters/recipes/_recipe-host.ts:326)).
6. Recipe manifests are published as npm service packages. The R2 domain stores downloadable archives; it does not execute PHP. The base Platform does not install PHP, and the PHP runtime belongs to each Project recipe.

## Public alternatives checked (accessed 2026-12-10)

### PHP project

- [PHP downloads](https://www.php.net/downloads.php), [installation guide](https://www.php.net/manual/en/install.php), [Unix/macOS source build guide](https://www.php.net/manual/en/install.unix.source.php), [FPM build guide](https://www.php.net/manual/en/install.fpm.install.php), [supported versions](https://www.php.net/supported-versions.php), and [release index JSON](https://www.php.net/releases/index.php?json).
- PHP's release index publishes source archives and SHA-256 checksums. The source build guide documents compiling Unix/macOS builds; FPM requires enabling `--enable-fpm`. The downloads/manual pages also direct Linux users to distribution packages and macOS users to third-party packages. No PHP-project-maintained universal static CLI/FPM artifact matrix equivalent to Zelavis's four platform keys was found.
- PHP lists currently supported branches 8.2–8.6; 8.1 is absent. This supports PHP-003 for the PrestaShop 8.1.34 pin.

### StaticPHP artifacts

- [StaticPHP upstream repository](https://github.com/crazywhalecc/static-php-cli), [installation docs](https://static-php.dev/en/guide/installation.html), [extension support list](https://static-php.dev/en/guide/extensions.html), [bulk README](https://dl.static-php.dev/static-php-cli/bulk/README.txt), [bulk extension metadata](https://dl.static-php.dev/static-php-cli/bulk/build-extensions.json), and [bulk library metadata](https://dl.static-php.dev/static-php-cli/bulk/build-libraries.json).
- The upstream project documents portable builds for Linux and macOS, CLI/FPM support, and its general extension capability matrix. The bulk README declares a concrete CLI/micro/FPM extension build set. GitHub’s current repository page identifies v3 as its current line; the Zelavis build script pins static-php-cli 2.8.5 with platform-specific hashes in `spc.pins`. The public bulk listing does not expose a per-file SHA-256 or exact builder commit/provenance record in the metadata inspected.
- On 2026-12-10, 24 **HEAD-only** requests were made: 20 current `dl.static-php.dev` manifest URLs and four 8.4.23 ARM64 candidate URLs. All returned HTTP 200 after HTTPS redirects, `application/gzip`, and a `Last-Modified` date of 2026-12-03. There was no artifact GET. Current configured artifact lengths were below their manifest `maxBytes`; the four ARM candidate sizes (31,498,384; 31,522,690; 36,179,860; 36,200,205 bytes) exceed the old Zelavis mirror limits, so replacement pins need adjusted bounds. HTTP ETags were not treated as SHA-256 values.
- The four candidate URLs and HEAD `Content-Length` values were:

  | Candidate | Content-Length |
  |---|---:|
  | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-cli-linux-aarch64.tar.gz | 31498384 |
  | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-fpm-linux-aarch64.tar.gz | 31522690 |
  | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-cli-macos-aarch64.tar.gz | 36179860 |
  | https://dl.static-php.dev/static-php-cli/bulk/php-8.4.23-fpm-macos-aarch64.tar.gz | 36200205 |
- HEAD proves the URL is currently served and reveals headers only. It does not verify the archive digest, PHP version embedded in the binary, executable names, actual module list, libc/ABI behavior, or reproducibility.

### Docker Official PHP images

Docker Hub's public tag API was queried on 2026-12-10 (metadata only; no image pull):

| Tag | Status | Multi-platform manifest digest |
|---|---|---|
| [`php:8.1.34-cli-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.1.34-cli-bookworm) | active | `sha256:482717722f08d9a6c2b4f98c40bfee6d7935bd1a17fef928881ecd5884dfd76e` |
| [`php:8.1.34-fpm-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.1.34-fpm-bookworm) | active | `sha256:e3893eeb8f6fb719b6efa7e011e76a65cb1322054226250cedac1138b406aba4` |
| [`php:8.3.32-cli-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.3.32-cli-bookworm) | active | `sha256:a4fcf31ffb94b8d19b84514926b5a2cddf22a38b1e29922f8d3e8a933091f806` |
| [`php:8.3.32-fpm-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.3.32-fpm-bookworm) | active | `sha256:2a397791f5ee422190bb673d79332be53ff545205f6df19e2664bd664ebbd739` |
| [`php:8.4.23-cli-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.4.23-cli-bookworm) | active | `sha256:138a210978c7767ef2a26f499c413fe6de1c13233c9a5068139565c81191b1ac` |
| [`php:8.4.23-fpm-bookworm`](https://hub.docker.com/v2/repositories/library/php/tags/8.4.23-fpm-bookworm) | active | `sha256:66a10c4b32b2f5886c32a4fb23c6cc3e727661e6a929c241befb335aaee0290e` |

All six API responses included Linux amd64 and arm64/v8 image records (as well as other Linux architectures). Docker’s PHP image docs describe `cli` and `fpm` variants; image tags are container images, not host archive downloads, and require a compatible container runtime. They do not provide macOS-native PHP executables. Exact extension sets were not validated, as this would require an image run/pull.

## Repository paths inspected

- Rules and context: `AGENTS.md` (“Distribution Trust Model”, “Platform And App Service Boundary”, “Runtime Independence Rule”); this plan’s sections 1–8; `.agents/skills/zelavis-audit/SKILL.md` and `references/reporting.md`.
- Recipe manifests: `zelavis-services/{dokuwiki,drupal,joomla,prestashop,typo3,wordpress}/package.json`.
- Build and pin source: `distribution/php-builds/{README.md,build.sh,extensions.txt,sources.lock,spc.pins,sources-lock.sh,pin.mjs}`.
- Publication service/operations: `zelavis-services/php-builds/{README.md,src/builds.ts}`; `distribution/operations/zelavis.php-build-{start,upload}/v1/{operation.json,artifact}`; `distribution/README.md`.
- Runtime consumption: `packages/zelavis/src/adapters/recipes/_recipe-runtimes.ts`, `_recipe-host.ts`.
- Product documentation: `website/pages/architecture/php-builds/index.md`.
- The existing docs’ broad php.net claim was compared against current official installation/download pages; no docs change was made.

## Plan checks and results

1. **Inventory search — passed.** Ran exactly:
   `rg -n '"command": "(php|php-fpm)"|mirror\.zelavis\.com/php|dl\.static-php\.dev' zelavis-services --glob 'package.json'`
   It returned 60 matches in six manifests; every hit is accounted for in the 48 recipe assignments and 24 unique pins above.
2. **Audit ignore status — not ignored.** `git check-ignore -v audits/php-runtime-artifact-sourcing/AUDIT.md` returned exit 1, as required by the plan. No ignore rule was changed.
3. **Diff whitespace check — run after report creation.** Result is recorded below after the final audit pass.
4. **Worktree status — checked after report creation.** No task-created source/configuration paths are expected; pre-existing edits are recorded in [AUDIT.md](./AUDIT.md).

No test or build was run. The plan explicitly classifies this as a read-only audit and prohibits builds, artifact downloads, image pulls, and tests with side effects. No public binary archive or Docker image was downloaded/pulled. No R2 credentials, private accounts, or live bucket contents were accessed.

## Unverified items

- The contents/digests of the private R2 objects were not checked and must not be checked under this plan.
- External static artifacts were checked with HEAD only. Their exact file SHA-256, embedded PHP version, CLI/FPM executable, extension list, and ABI were not inspected.
- StaticPHP public metadata does not provide a per-archive digest or exact builder provenance for each bulk file. The exact relationship between every bulk artifact and the upstream StaticPHP release/commit remains unverified.
- No recipe-specific PHP extension requirements are declared in the inspected manifests. The static bulk build list omits the explicit `pdo_sqlite` name that the custom Zelavis build enables and tests, although StaticPHP’s extension guide generally lists support for it.
- Docker images’ exact extensions and live execution behavior were not checked. Image pulls and runtime tests were prohibited.
- No build, product test suite, or documentation check was run because this task changes no implementation or product documentation.

## Final report verification

Re-read [AUDIT.md](./AUDIT.md), [FINDINGS.md](./FINDINGS.md), and this coverage report against sections 1–5 of the plan. A read-only matrix cross-check compared every artifact row field-by-field against all 48 PHP CLI/FPM source slots in the six recipe manifests; all 48 assignment rows resolve to the matching artifact. The report checker found no whitespace issues or broken local path/line references. `git diff --check` passed after the final edits; `git check-ignore -v audits/php-runtime-artifact-sourcing/AUDIT.md` returned 1, confirming the audit output is not ignored. `git status --short` showed the report directory and the plan's pre-existing untracked directory, alongside the unrelated worktree edits present at audit start; no source, recipe, product-doc, configuration, ignore-rule, or generated-output changes were made by the audit.

No build, test, archive download, image pull, or private R2 access was performed, as required by the read-only scope.
