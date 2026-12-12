# PHP Runtime Artifact Sourcing
Job: "write me our discussion up in a markdown file so I can give it to an other agent to explore and store it in .agends somewhere"
Date: 2026-12-09
Status: complete
Verified-at: dd30bb6489

To start:    Execute the plan in /Users/ivanjeremicx/Projects/zelavis/.agents/plans/2026-12-09-php-runtime-artifact-sourcing.md. Start with its section 8.
To continue: Continue the plan in /Users/ivanjeremicx/Projects/zelavis/.agents/plans/2026-12-09-php-runtime-artifact-sourcing.md. Start with its section 8.

## Progress
- [x] 1. Map current PHP runtime artifacts and their publishing path — completed 2026-12-10
- [x] 2. Verify upstream PHP, static-binary and Docker alternatives — completed 2026-12-10
- [x] 3. Write an evidence-based recommendation and audit report — completed 2026-12-10
- [x] 4. Self-audit — completed 2026-12-10

## 0. Summary and finish line

Investigate whether the Zelavis PHP build service and its Cloudflare R2 mirror still solve a real runtime-artifact gap, or whether the recipes can use existing upstream static PHP artifacts. Compare Docker only as a distinct Project runtime choice, not as a way to make Zelavis itself run on a serverless provider or as a presumed fix for artifact hosting.

- **In scope**
  - Trace current recipe PHP CLI/FPM versions, platforms, archive origins, pinned digests, extension requirements, build process, and R2 publication path.
  - Verify current PHP upstream distribution options, third-party static-php-cli artifacts, and Docker Official PHP images against the exact recipe requirements.
  - Recommend what to retain, replace, or investigate further, with evidence and explicit limits.
- **Out of scope**
  - Editing runtime code, recipe manifests, build scripts, docs, configuration, or `.gitignore`.
  - Uploading, deleting, or probing private/live R2 objects; using Cloudflare credentials; running a PHP build or pulling container images.
  - Moving the Zelavis Platform runtime to Cloudflare, Vercel, or another serverless host. The owner has explicitly ruled that out.
- **Done means**
  - The report accounts for every recipe PHP runtime declaration and distinguishes CLI from FPM, archive source, version, architecture, digest, and extensions.
  - External-source claims are checked against current primary/upstream material; the provenance and exact capability of static-php-cli and Docker are stated accurately.
  - The report explains what R2 stores (downloadable, digest-pinned PHP archives), why the current build plugin exists, whether the custom artifact set is still needed, and the operational tradeoffs of alternatives.
  - The report includes a clear recommendation, unresolved evidence gaps, inspected paths, and checks not run. No implementation is made.
- **Reading of the job**: this is a read-only investigation handoff for another agent, not a request to change or remove the current R2 setup now. The phrase “use Docker” is a candidate to evaluate, not a predetermined design.
- **Supplement**: updated `.agents/references/plan-writer.md` against the current source, including the current `fz-island` and `data-fz-*` spellings and the live `website/pages/` docs location. Its verification commit remains `dd30bb6489`; the supplement itself has uncommitted edits.
- **Sources read**: `AGENTS.md`; `.gitignore`; `.agents/references/plan-writer.md`; `.agents/skills/zelavis-audit/SKILL.md` and `references/reporting.md`; `distribution/README.md`; `distribution/php-builds/README.md`, `build.sh`, `extensions.txt`, and `pin.mjs`; `distribution/operations/zelavis.php-build-start/v1/operation.json` and `zelavis.php-build-upload/v1/operation.json`; `zelavis-services/php-builds/README.md`, `package.json`, and `src/builds.ts`; `packages/zelavis/src/adapters/recipes/_recipe-runtimes.ts`, `_recipe-host.ts`, and `_dns-cloudflare.ts`; `zelavis-services/drupal/package.json`, `wordpress/package.json`, `joomla/package.json`, `dokuwiki/package.json`, `prestashop/package.json`, and `typo3/package.json`; `website/pages/architecture/php-builds/index.md`.

## 1. Context packet

### Glossary

- **PHP runtime artifact**: the pinned archive containing a recipe's PHP executable, either `php` (CLI) or `php-fpm`; it is acquired and unpacked for a Project.
- **R2 mirror**: the public custom domain `mirror.zelavis.com` backed by the `zelavis-mirror` Cloudflare R2 bucket. It stores downloadable archives; it does not execute PHP.
- **static-php-cli**: the third-party builder used by Zelavis to compile static PHP binaries; distinguish its source/build project from the separately hosted bulk artifacts.
- **PHP Builds service**: `@zelavis/php-builds`, an optional privileged-operation-backed tool for running builds and uploading their outputs. It is not the PHP runtime or the Platform's hosting model.
- **Docker alternative**: running a recipe's PHP/app in containers, which changes runtime execution and host requirements. A containerized build is not the same as a containerized Project runtime.

### Governing rules

- `AGENTS.md` § Distribution Trust Model, line 194: “The installer and any package (`.deb` included) install no web server, PHP or database. Those belong to the recipes: a recipe brings its own pinned PHP and web server (Caddy) (manifest `runtimes`, unpacked into `<data>/runtimes/<sha256>/`, shared read-only by digest, pruned when no Project names them) …; a base Platform install stays free of them.” The investigation must preserve recipe-owned runtime dependencies and must not propose installing PHP into the Platform base.
- `AGENTS.md` § The app folder rule, lines 612–614: “Everything Zelavis owns for running the app (web server and PHP-FPM configuration, pid files, logs, `run/`, `tmp/`, `sessions/`) lives in `<project>/.zelavis/server/` …” PHP binaries and app-owned files are distinct from Zelavis-managed runtime plumbing.
- `AGENTS.md` § Runtime Independence Rule, line 2570: “Serverless function platforms are not Zelavis runtime targets.” Lines 2578–2581 distinguish serverless-appropriate connectors from the long-running Platform runtime. Do not reopen this settled product direction while evaluating PHP archives.
- `.agents/skills/zelavis-audit/SKILL.md`, lines 10–12: “Write only audit report files in the designated output directory. Do not patch or commit code, install dependencies, change configuration …” The investigation is read-only.
- `.agents/skills/zelavis-audit/references/reporting.md`, line 3: default output is `audits/<audit-name>/`; if it is not ignored, say so in `AUDIT.md` and the reply rather than changing ignore rules. `audits/php-runtime-artifact-sourcing/` was checked and is **not ignored**.

### System today

- `distribution/php-builds/README.md:4-8` describes building exact-version static CLI/FPM PHP with static-php-cli and pinning the resulting SHA-256; it says the artifacts ship through npm as recipe metadata and there is no release CI for the builds.
- `distribution/php-builds/README.md:28-45` describes the two archives per platform, the extension-set digest in the filename, exact version/extension/FPM checks, and source locking.
- `distribution/php-builds/README.md:73-85` describes the R2 bucket as untrusted storage, the digest pin as integrity authority, a manual Wrangler upload, and recipe manifest `archive`, `sha256`, `maxBytes`, and `executable` fields.
- `distribution/php-builds/build.sh:85-86,137` reads the shared `extensions.txt` set and checks that every extension is loaded before packaging.
- `distribution/php-builds/pin.mjs:5-6,93` accepts build records and a public base URL to write runtime archive metadata into recipe manifests.
- `zelavis-services/php-builds/README.md:1-30` describes the optional service, its scoped permissions, the one-at-a-time resource-limited build container, direct presigned R2 upload, operator-supplied credentials, and the manual manifest-pinning follow-up.
- `zelavis-services/php-builds/src/builds.ts:141-145,181-194` reads R2 configuration from the Platform environment and fails upload if it is absent; the upload operation signs a one-hour URL and sends it to the build host. This is artifact publication, not PHP serving or execution.
- `distribution/README.md:251-256` describes the PHP host operations as running one detached build container and transferring its archive output directly to a presigned R2 address. `distribution/operations/zelavis.php-build-start/v1/operation.json:2-27` pins the operation's source inputs and permission; `distribution/operations/zelavis.php-build-upload/v1/operation.json:2-13` bounds the uploaded file and restricts the URL shape to R2.
- `packages/zelavis/src/adapters/recipes/_recipe-runtimes.ts:48-91` selects the exact host-platform archive, tries its declared archive then mirrors, downloads it with the manifest digest/size, extracts into a digest-named directory, and checks for the executable. `packages/zelavis/src/adapters/recipes/_recipe-host.ts:288-325` enforces HTTPS, a pinned SHA-256, the size limit, bounded redirects/time, and a digest match before keeping the download.
- Cloudflare DNS is a separate Zelavis provider integration: `packages/zelavis/src/adapters/providers/_dns-cloudflare.ts:2,33-45` implements the Cloudflare DNS provider behind the Edge DNS contract. The cache ignore rule is website-scoped at `.gitignore:51` (`/website/.wrangler/`); the earlier root `.wrangler` cache cleanup is separate from this PHP artifact investigation.
- `website/pages/architecture/php-builds/index.md:7-22` describes the same custom build and mirror model. Treat its statement that php.net publishes only source for Linux/macOS as a claim to re-check against current upstream documentation, not as a complete substitute for checking third-party static binaries or distro packages.
- `zelavis-services/drupal/package.json:32-49` shows the current `container` method's pinned Docker image is for the database (`containers.database`), not PHP. Do not imply that current recipe Docker support already runs PHP in a container.
- `zelavis-services/drupal/package.json:59-113` is an example of the mixed PHP archive matrix: PHP 8.4.23 CLI and FPM use Zelavis R2 for aarch64 Linux/macOS and `dl.static-php.dev` for x86_64 Linux/macOS. Joomla and DokuWiki currently have the same split. `wordpress/package.json:59-113` and `typo3/package.json:59-113` use `dl.static-php.dev` for PHP 8.3.32 across the listed architectures; `prestashop/package.json:59-113` uses it for PHP 8.1.34 across those architectures. These are the six recipe manifests returned by the current targeted search; rerun the search and account for every result.
- `AGENTS.md:194` also says the PHP runtime is fetched and unpacked as a shared read-only digest-addressed runtime; the base Platform does not install it.

### Current end-to-end flow

The recipe manifest locks PHP CLI/FPM archive URLs, SHA-256 digests, byte bounds and executable names. The Project runtime acquires and verifies an archive, then keeps it under a directory named by its digest; the recipe uses the extracted runtime while Zelavis-owned process configuration stays under `.zelavis/server/`. Separately, an operator or the optional PHP Builds service can compile archives in a resource-bounded container, publish them directly to R2 through a presigned URL, then use `pin.mjs` to update recipe manifests. The mirror is only a transport origin; the recipe digest is the integrity check.

### Prior discussion decisions

- The root Wrangler cache was identified as accidental local state and removed earlier; only the website cache is ignored now (`.gitignore:51`). Do not reopen that separate cleanup.
- Cloudflare DNS is a capability for Zelavis users to connect/manage domains; it is not evidence that the Platform runs on Cloudflare. The adapter path above confirms that boundary.
- The unresolved PHP question is narrower: why some recipe archive variants are served from Zelavis's R2 mirror when third-party static-php-cli artifacts already serve other recipe variants.
- The user's explicit product direction is: “Zelavis (The platform itself) will never be hostable in services like Cloudflare or Vercel we will compete with them rather. Zelavis runs on long running servers only thats the new idea.”

### Pattern to mirror

Keep the existing separation between artifact production, artifact transport, and Project runtime execution:

```text
distribution/php-builds/build.sh -> builds.jsonl (SHA-256 + size)
PHP Builds service -> short-lived R2 upload URL -> mirror.zelavis.com
distribution/php-builds/pin.mjs -> recipe runtimes[].downloads
Project recipe -> verified versioned artifact
```

Evidence: `distribution/php-builds/README.md:28-45,73-85`; `zelavis-services/php-builds/src/builds.ts:181-194`; `zelavis-services/drupal/package.json:59-113`.

### Traps

- Do not conflate Cloudflare DNS integration or website hosting with the R2 mirror; this investigation is about PHP artifact acquisition.
- Do not call R2 a PHP host: it serves archives, while PHP runs in a Project on a long-lived Zelavis server.
- Do not infer PHP extension parity from matching version and architecture alone; compare required extension names, CLI/FPM availability, ABI/libc assumptions, and digest/version provenance.
- Do not treat Docker Official Images as portable binary archives. They require a container runtime and change Project execution; a PHP build already running in a container still needs its output distributed.
- Do not turn the exploration into an implementation, a live bucket check, a build, an image pull, or a request to host Zelavis on a serverless product.
- Do not rely only on the current architecture page's broad statement about php.net. Verify current PHP upstream sources and distinguish PHP-core releases from third-party static binaries, distro packages, and Docker images.

## 2. Design

### Authority and scope

This is an evidence-only audit. The repository and its pinned recipe manifests are the authority for current behavior; external primary sources are evidence for availability and support claims. The report author has no authority to alter code, manifests, build outputs, Cloudflare settings, or stored objects.

### Persistence

No product or runtime state changes. Write only the audit report files under `audits/php-runtime-artifact-sourcing/`: `AUDIT.md`, `FINDINGS.md`, and `COVERAGE.md`. That directory is not ignored by version control; state this in `AUDIT.md` and in the final reply. Do not modify `.gitignore`.

### Invariants

1. Zelavis itself remains a long-running server product; no part of this investigation changes that direction (`AGENTS.md:2570-2581`).
2. PHP remains a recipe-owned, exact-version runtime artifact, not a dependency installed into the Platform (`AGENTS.md:194`).
3. Keep archive integrity separate from archive availability. Verify whether each alternative has exact, inspectable digests and pinned source/version information.
4. No live R2 credentials, private dashboard, Cloudflare account, or live bucket contents are accessed.
5. No code, configuration, generated files, or repository ignore rules are changed.

### Failure model

If a source's version, architecture, extension set, CLI/FPM coverage, or provenance cannot be verified without downloading large artifacts, using credentials, or running code, record that exact evidence gap. Do not substitute an assumption or claim equivalence. There are no runtime failures or recovery transitions because this work changes no runtime.

### Concurrency, bounds, interruption

No builds, image pulls, artifact downloads, remote writes, or long-running test suites. Use bounded source inspection and current public documentation only. If interrupted before the three report files are complete, leave code untouched and record the report as incomplete rather than presenting a partial recommendation as a final audit.

### Decisions and rejected alternatives

- Evaluate the custom R2 artifacts only for the gaps they fill. If current upstream static-php artifacts satisfy exact versions, architectures, extensions, and CLI/FPM needs, recommend recipe pins to those artifacts rather than retaining a Zelavis-owned mirror for those variants.
- If an exact capability gap remains, recommend retaining custom builds only for that gap, with the current digest-pinned mirror as an artifact-distribution mechanism; do not describe the R2 bucket as PHP hosting.
- Reject Docker as a replacement solely for object storage. Consider it only as a deliberate Project runtime contract that explicitly accepts a container engine requirement, image pinning, supervision, update, and portability implications.
- Do not recommend removing the PHP Builds service until the audit establishes whether any currently supported recipe artifact still depends on it and whether the same trusted acquisition/build path remains available.

### Decisions taken for the user

- The user has decided Zelavis itself runs on long-lived servers and will not be hosted as a service on Cloudflare or Vercel. Respect this; investigate only PHP runtime distribution and optional Project container execution.
- Treat “maybe use Docker” as a comparison request. A containerized PHP runtime is not selected unless the evidence shows it solves an unmet requirement and the report clearly identifies the new host/runtime contract.

### Needs from the user

None.

## 3. Contracts

No public API, CLI, persisted-record, recipe-manifest, permission, or runtime contract is changed by this investigation. The output contract is the audit skill's three-file report:

- `AUDIT.md`: summary, scope/revision, methodology, findings overview, verification status, links to the other files.
- `FINDINGS.md`: evidence-ranked findings, with repository paths/line numbers and actionable recommendations; distinguish confirmed facts from unresolved hypotheses.
- `COVERAGE.md`: the full PHP recipe matrix, external sources checked, validation performed, gaps, and sources not examined.

Use the audit report format in `.agents/skills/zelavis-audit/references/reporting.md:1-20`.

## 4. Execution steps

### 1. Map current PHP runtime artifacts and their publishing path

1. **Goal**: Produce a complete inventory of all recipe PHP runtime requirements and the code path that builds, publishes, pins, fetches, verifies, and executes them.
2. **Files**: Read `AGENTS.md`, `distribution/README.md`, `distribution/php-builds/README.md`, `build.sh`, `extensions.txt`, `sources.lock`, `spc.pins`, `pin.mjs`, `distribution/operations/zelavis.php-build-start/v1/operation.json`, `distribution/operations/zelavis.php-build-upload/v1/operation.json`, every `zelavis-services/*/package.json` declaring PHP, `zelavis-services/php-builds/README.md`, `zelavis-services/php-builds/src/builds.ts`, `packages/zelavis/src/adapters/recipes/_recipe-runtimes.ts`, `packages/zelavis/src/adapters/recipes/_recipe-host.ts`, and `website/pages/architecture/php-builds/index.md`. Write only the final audit files in step 3.
3. **Context**: Use the System today and Pattern to mirror in section 1. Search every recipe, not only Drupal and WordPress; include exact PHP versions, CLI/FPM, platform keys, URLs, digests, maxBytes, executable, extension needs, and container/runtime method constraints. Trace whether R2 is used only for ARM64 or also elsewhere.
4. **Change**: Record a table in `COVERAGE.md` with one row per distinct recipe/version/program/platform combination and the source artifact. Trace publication from build result through upload and manifest pinning. Note any mismatch between docs and implementation.
5. **Depends on**: None.
6. **Keep unchanged**: All source files, recipe manifests, build outputs, live storage, and ignore rules.
7. **Done when**: Every recipe declaring `php` or `php-fpm` is included, and the report clearly separates PHP artifact generation from runtime execution and artifact delivery.
8. **Check** (run at repository root): `rg -n '"command": "(php|php-fpm)"|mirror\\.zelavis\\.com/php|dl\\.static-php\\.dev' zelavis-services --glob 'package.json'`. Success means the complete hit list is reconciled with the coverage table; any unaccounted recipe or platform is investigated before moving on.
9. **Stop if**: None. If any relevant manifest or acquisition path cannot be read, record its exact path and continue with independent evidence.

### 2. Verify upstream PHP, static-binary and Docker alternatives

1. **Goal**: Establish which current alternatives meet the exact recipe needs without conflating PHP upstream releases, third-party static artifacts, OS packages, and container images.
2. **Files**: Read-only review of the public primary sources at `https://www.php.net/downloads.php`, `https://www.php.net/manual/en/install.php`, `https://github.com/crazywhalecc/static-php-cli`, the static-php-cli artifact documentation/site, and `https://hub.docker.com/_/php`; compare them to the requirements inventoried in step 1.
3. **Context**: The repository already uses `dl.static-php.dev` for some exact artifacts. Verify current artifact existence and metadata for each needed version, platform, CLI/FPM program, extension, and system ABI requirement. Verify Docker image architecture and PHP version/tag availability, but state that the Docker image requires a container engine and is not equivalent to a tarball. Do not download binaries/images or rely on marketing claims alone.
4. **Change**: Add dated source links and a requirement-by-requirement comparison to `COVERAGE.md`. State source ownership/provenance, support status, architecture and extension evidence, digest availability, and any item that cannot be confirmed from public metadata alone.
5. **Depends on**: Step 1 inventory.
6. **Keep unchanged**: No network writes, authenticated access, container pulls, builds, or code edits.
7. **Done when**: Each candidate is either evidenced as meeting a specific requirement, evidenced as not meeting it, or clearly marked unverified with the exact missing proof.
8. **Check**: Re-read every linked source and confirm that each claim in `COVERAGE.md` has a cited source and access date. This is a manual evidence check; no exit-code-only substitute is sufficient.
9. **Stop if**: None. A source requiring credentials or an artifact download to prove a claim is recorded as unverified, not accessed.

### 3. Write an evidence-based recommendation and audit report

1. **Goal**: Turn the inventory and source comparison into a concise, evidence-ranked decision about the R2 artifacts, PHP Builds service, and Docker's actual role.
2. **Files**: Create only `audits/php-runtime-artifact-sourcing/AUDIT.md`, `FINDINGS.md`, and `COVERAGE.md`. Check first for an existing report directory; preserve it and use a distinct suffixed directory if it exists.
3. **Context**: Follow the audit skill's read-only boundary and reporting format. The report directory is not ignored (`git check-ignore` returned exit 1); say so in `AUDIT.md` and the final reply. Do not edit `.gitignore`.
4. **Change**: Recommend one outcome per current artifact gap: pin an existing verified upstream artifact, keep a custom Zelavis build/mirror only where necessary, or mark the requirement unverified and name the proof needed. Explain why Docker is or is not relevant to each outcome. Distinguish findings from optional improvements and state that no code change has been made.
5. **Depends on**: Steps 1–2 and NEW inventory/source evidence in `COVERAGE.md`.
6. **Keep unchanged**: No source or configuration files; do not claim a current R2 object was checked unless it was accessed (it must not be accessed in this plan).
7. **Done when**: The report answers “what is hosted?”, “why does R2 exist?”, “is it still needed?”, “what can PHP upstream/static binaries provide?”, and “would Docker solve this or introduce a different runtime?” with evidence and explicit uncertainty.
8. **Check** (run at repository root): `git status --short; git diff --check`. Success means only the three report files are newly created/changed (plus pre-existing worktree edits), no source/configuration paths changed, and `git diff --check` exits 0. Also verify the three report files exist and link to one another.
9. **Stop if**: None. If the evidence does not justify a definitive replace/remove recommendation, give a conditional recommendation and preserve the exact unresolved requirement instead of guessing.

### 4. Self-audit

1. **Goal**: Verify the audit follows its scope, accurately separates PHP runtime from artifact hosting, and leaves no accidental repository changes.
2. **Files**: Read the three report files, `git status --short`, and the complete diff/new report contents.
3. **Context**: Apply the invariants and traps in sections 1–2 and the audit skill's reporting guidance.
4. **Change**: Correct unsupported claims, missing recipe rows, stale line references, report links, or scope violations in the report only. Ensure the final report names all checks not run and why.
5. **Depends on**: Step 3.
6. **Keep unchanged**: No code, manifests, build outputs, R2 state, or `.gitignore`.
7. **Done when**: The report is internally consistent, evidence-linked, appropriately qualified, and the worktree contains no changes from this audit outside the designated report directory.
8. **Check** (run at repository root): `git diff --check; git status --short`. Success means exit 0 and no audit-created changes outside `audits/php-runtime-artifact-sourcing/`; report the existing `.gitignore` and plan-supplement edits as pre-existing to this audit.
9. **Stop if**: None.

## 5. Tests

No code behavior changes, so no tests or builds are required. Do not run builds, PHP build scripts, container pulls, or tests that may create artifacts, start services, change databases, or access external infrastructure. The exact static searches and report review in section 4 are the validation for this read-only investigation; list skipped runtime tests/builds in `COVERAGE.md` with this reason.

## 6. Docs and project notes

Do not edit product documentation or project rules in this investigation. The audit report may identify stale or misleading PHP build documentation as a finding and recommend a follow-up, but must not silently revise it. Current public architecture documentation lives under `website/pages/architecture/php-builds/`, not the older `website/src/content/docs/` path mentioned elsewhere in some repository guidance.

## 7. Verification

Run from the repository root:

1. `rg -n '"command": "(php|php-fpm)"|mirror\\.zelavis\\.com/php|dl\\.static-php\\.dev' zelavis-services --glob 'package.json'` — reconcile every result with the artifact matrix.
2. `git check-ignore -v audits/php-runtime-artifact-sourcing/AUDIT.md; printf 'check-ignore exit: %s\\n' "$?"` — an exit code of 1 means the audit path is not ignored; report that, and do not edit ignore rules.
3. `git diff --check` — exit 0.
4. `git status --short` — confirm the audit created no source/configuration changes.

External documentation review is required evidence, not a build/test. Do not claim tests passed.

## 8. Instructions to the implementer

**Decide, don't ask.** Use current source and the evidence rules in this plan to reach the best supported recommendation. Do not ask the user to choose between static binaries and Docker; report a clear recommendation and why. Ask only for access that is physically unavailable, but this plan explicitly forbids live Cloudflare/R2 access, so mark such evidence unverified rather than requesting credentials.

**Before changing anything, read `Status` and `## Progress`.** This is a first execution (`planned`): set the status to `in progress` and mark each step `[~]` with the date before creating its report files. Keep the checklist current; mark a step `[x]` only after its stated check passes. The plan supplement has uncommitted maintenance edits, and `.gitignore` has an earlier Wrangler-scope change; preserve both.

Read section 1 first and return to it whenever unsure. Follow section 4 in order. The only permitted writes are the three audit report files in a unique `audits/` directory. Do not edit source, manifests, docs, configuration, `.gitignore`, or plan content beyond progress and the execution report.

When evidence disagrees with repository docs, inspect the current implementation and state the discrepancy; do not silently assume either side is correct. If external metadata does not prove exact version, architecture, CLI/FPM, extension, or ABI coverage, label that gap instead of claiming compatibility. Keep the user's long-running-server decision fixed: Docker can only be evaluated as an optional Project runtime, never as the Zelavis Platform hosting model.

Never access private accounts, R2 credentials, or live bucket contents; do not upload, delete, build, download large artifacts, pull images, install dependencies, or run checks with unbounded side effects. Do not treat approval to inspect the repository as permission for external mutations. Do not edit generated output or commit, push, publish, or deploy.

**Self-audit before reporting done.** Re-read the complete report against sections 1–5. Confirm every PHP recipe is inventoried, every external claim is sourced and dated, all uncertainty is explicit, and the recommendation does not confuse artifact storage with PHP execution or Docker builds with Docker runtime. Run the exact validation in section 7. Report that the audit directory is not ignored and do not change ignore rules.

When finished, append an entry below under `## Execution report`, update the plan `Status`, and report the plan's status. If execution ends with work remaining, include a copy-ready **Next-session prompt** with the absolute repository and plan paths, completed milestone, next step, governing rules/section 8, and the exact checks still needed.

Never introduce compatibility shims, weaken tests, change recipe/runtime contracts, or make implementation changes as part of this read-only audit.

## Execution report

### 2026-12-10 — Completed

- Produced the read-only audit in [audits/php-runtime-artifact-sourcing/](../../audits/php-runtime-artifact-sourcing/), including the executive recommendation, five findings, the complete 24-pin/48-assignment inventory, primary-source evidence, and explicit verification limits.
- Recommendation: retain current recipe pins and the Zelavis R2 build/publish path until exact external artifact contents, module parity (especially `pdo_sqlite`), and required runtime behavior are qualified. The four 8.4.23 ARM64 StaticPHP URLs are available as HEAD-verified candidates, not proven drop-ins. Docker images are a distinct Project runtime choice, not an archive-storage replacement. Review the PrestaShop PHP 8.1 support risk and correct the broad php.net documentation claim separately.
- Validation: the exact recipe inventory search returned 60 matches in six manifests; a read-only matrix cross-check confirmed all 24 unique artifact pins and all 48 recipe assignments against the source manifests. `git check-ignore -v audits/php-runtime-artifact-sourcing/AUDIT.md` returned 1 (not ignored). `git diff --check` passed. Report whitespace, internal path/line references, and matrix counts passed. Final `git status --short` confirmed the audit and plan outputs alongside pre-existing unrelated changes.
- No tests or builds were run and no artifacts were downloaded; the plan prohibits side-effecting qualification, and the task changes no implementation.
- No source, recipe, product documentation, configuration, `.gitignore`, or generated files were changed. No R2 account or object was accessed.
