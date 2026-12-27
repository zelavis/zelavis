---
name: zelavis-release-maintainer
description: >-
  Use whenever the owner asks to release, publish or cut a version of Zelavis ("release a new alpha", "publish a new version", "cut a stable release"),
  and when preparing or reviewing a release: Changesets, versioning, publishing services and the Platform, the allow-list, release qualification and the update gate.
  Holds the full step-by-step release runbook.
---

# Zelavis Release Maintainer

Use this skill for:

- Changesets work
- versioning and release preparation
- package publish flow
- release-impacting dependency or API changes

## Release runbook

A release is a sequence with a human in it: the owner types npm's login and approves
2FA in their browser, and approves every outward step (publish, push, website deploy).
A release has three outward parts and is finished only when all three are done: npm
serves the version, `dev` is pushed, and zelavis.com serves the new allow-list (step 9).
Everything else is the agent's. Say how long a step takes before starting it, run
long steps in the background, and keep the machine awake (lid open) while they run.

1. **Start from `dev`.** It must hold every change for the release, committed; another
   agent's uncommitted files in the main checkout are never staged. Each change carries
   a changeset (`.changeset/*.md`) saying what users get, in their words.
   Run `pnpm apps:sources check` there: an app behind its official release is pinned with
   `pnpm apps:sources update`, a changeset and `distribution/scripts/qualify-apps.sh <app>`. It also
   reports the PHP, Caddy and MariaDB builds the recipes bring along; those serve running Projects too,
   so change them as work of their own.
2. **Use a temporary release worktree**, detached at `dev`, outside the Projects folder. This is
   the one sanctioned use of a worktree in this repository (otherwise all work happens in the main
   checkout on `dev`): it has no branch, lives only for this release, and its commits come back to
   `dev` by fast-forward in step 8.
   `git worktree add --detach <empty private dir>/zelavis-release dev`, and note its path. Make that directory
   with `mktemp -d ~/Library/Caches/zelavis-release.XXXXXX` on macOS and under your home elsewhere, never in a
   temporary folder: macOS deletes files older than three days from its own every night, installed packages
   included, and the host-operation tests refuse to run below the world-writable `/tmp`. It
   exists only for this release and is removed in step 8; never create a standing folder
   beside the repository. Releases never touch the main checkout. Commit the release
   commits there and note their sha: if the folder is lost before step 8, recreate it with
   `git worktree add --detach <new dir> <release commit>` and carry on.
3. **Version** in the worktree: `pnpm release:version:alpha` (or `release:version` for a
   stable release; prerelease mode must be exited first). Read the CHANGELOG it writes,
   commit `chore(release): version packages (alpha.N)`. If the build then changes
   generated files (the dashboard bundle), commit them as their own release commit.
4. **Allow-list, when a service changed:** `pnpm allowlist update` in the worktree, then
   commit the snapshot. A service version npm does not have yet is listed with the digest
   of its local pack (packing is deterministic and npm's digest is the digest of the
   uploaded tarball), so nothing is published first and nothing waits for npm.
5. **Qualify on GitHub:** `pnpm release:check:github` in the worktree, once the owner agrees to push. It
   pushes a `qualify/<commit>` tag, which runs every part of `release:check` on its own free GitHub runner
   (`.github/workflows/release-qualification.yml`), reports each part, removes the tag and prints
   `Qualified <sha>`. The commit is public from then on; nothing is published. The owner's machine does
   nothing meanwhile. Without GitHub, `ZELAVIS_FUZOR=npm pnpm release:check` runs the same parts one after
   another on this machine, with no other build running in that checkout; allow over an hour, on mains power.
   A new part joins both (`scripts/test/release-qualification.test.mjs`). The parts are the workspace checks,
   then Docker qualification: the fresh native Project engine handover gate
   (`release:qualify:native`: two pinned native Projects, a verified sibling release,
   dual worker proofs, isolation, tamper/missing refusal, parent rollback, child rollback,
   and third-party recipe provisioning with no override flags), the published native Project
   gate (`release:qualify:native-upgrade`: seven published releases, each installed from npm with
   its own native Projects, updated, interrupted, rolled back and upgraded), the update gate from the
   actual previous npm release (classifying the source by immutable `runtime-artifact.json`
   inventory and reporting `nativeEvidence: "current-pair"` or `"separate-current-install"`),
   the direct alpha.39 Agent conversion gate (`release:qualify:conversion`, retained
   until that conversion is retired), both on 2 CPUs / 4 GiB, the
   Agent survival gate (`release:qualify:agent`: Linux recovery and systemd restart/cgroup proofs), the
   long-history gate (`release:qualify:history`: apps made by old releases, carried by live
   updates onto the candidate, every recipe upgrade with zero failed requests). The history
   gate first runs the layout-2 native migration from `2.0.0-alpha.42` to `2.0.0-alpha.46`
   in a separate container. Only the removal receipt passes to the managed history.
   Next run the backup
   gate (`release:qualify:backups`: a serving WordPress Project backed up, drilled and restored,
   then the same run drilled on a second fresh machine from the target and recovery key), the
   failover gate (`release:qualify:failover`: a writer and a follower in separate containers with a
   lease authority; a `SIGKILL`, a network partition and an unacknowledged tail), the remote
   shard gate (`release:qualify:shards`: a shard on an Agent in another container, cut off,
   silenced and released with no acknowledged write lost), then the worker installation
   (`distribution:qualify:worker`); `node scripts/release-qualified.mjs` prints the result).
   `release:qualify:registrar`, `:domains` and `:hosting` are not in it: run them when a
   release changes registrars, domain automation or the hosting service (each script's header
   names what it needs). Nothing else may build in the
   worktree meanwhile: two builds there delete each other's `dist`. It must end green and print
   `Qualified <sha>`. Check [API and format upgrades](#api-and-format-upgrades) for the candidate.
   A change to `CURRENT_FORMAT` also requires the
   [storage layout checks](#storage-layout-releases) on that candidate before publishing.
   Read a red part with the `gh run view` command it prints. A red run is fixed on `dev` (commit, push when the owner agrees),
   the worktree is re-versioned from `dev`, and qualification starts again. Never publish
   on red, and never count a lucky rerun as qualification: find why it failed.
6. **Publish (owner).** Hand the owner, in a terminal tab:
   `npm login --auth-type=web`, then
   `ZELAVIS_RELEASE_QUALIFIED=<sha> pnpm release:publish:alpha` in the worktree. One run
   publishes services and Platform together: it builds the commit there with the npm Fuzor (a few
   minutes, because GitHub qualification leaves no build on this machine), packs each pending package with `pnpm pack`
   (rewriting `workspace:` ranges), refuses before publishing anything if a service tarball's
   digest is not the one the allow-list names, and publishes with `npm publish`, `zelavis`
   first; npm prints "Authenticate your account at …" for each, which the owner approves. It
   does not wait for npm to list what it published. A 404 from npm means "not logged in" or "this
   token may not publish": log in again with `--auth-type=web`. `pnpm publish` must not be
   used: it answers that 404 without starting npm's login.
7. **Confirm** `npm view zelavis dist-tags` names the new version (npm lists it within
   minutes) and that its `dist.integrity` matches the packed tarball the script reported.
8. **Merge back:** in the main checkout, `git merge --ff-only <release commit>` (the worktree
   is `dev` plus the release commits), then push `dev` when the owner agrees. `dev` must
   hold exactly what was published. Then remove the worktree: `git worktree remove --force
   <path>` (it holds only build output and `node_modules`; the release commits are on `dev`).
9. **Website allow-list, every release, never skipped.** Every release publishes the
   allow-list to zelavis.com, whether or not a service changed: installed servers learn new
   versions, minimum Platform versions and a renewed expiry only from it, and a missed one
   went unnoticed for three releases (alpha.37 to .39 shipped sequence 15 while zelavis.com
   still served 12). In the main checkout after the merge-back, `pnpm allowlist publish`
   writes `website/public/allowlist.json` from the shipped snapshot; commit it. Then ask the
   owner to approve the deploy, in the same message that reports the publish, and after the
   approval build the site (`pnpm --filter @zelavis/website build`) and deploy it from `website/` with
   `wrangler pages deploy dist --project-name zelavis-website --branch main`. The release is
   not finished until `curl -fsS https://zelavis.com/allowlist.json` answers with the
   snapshot's `sequence`; until then say so plainly in every status update.
10. **Record follow-ups:** put any open follow-up in a plan under `docs/plans/`.
    Do not record a release history or validation log anywhere; completed behavior belongs
    in tests, maintained documentation and Git history.
11. **After publishing:** installed servers offer the version in **Update now**. Optionally
    qualify the published path with real npm acquisition (`ZELAVIS_QUALIFY_UPDATE=npm`,
    below). Tell the owner what to do on their server, if anything. A release that changes the
    data layout gets an owner checklist in `website/pages/architecture/updates/index.md` ("Data layout
    changes"); alpha.45's (layouts 2 and 4 to 5, "Checklist for moving Projects to layout 5") is there. The owner's VPS counts as unqualified for a
    release until the owner has run that checklist on it; never update or test it yourself.

## Release rules

- Confirm which packages are actually affected; keep release changes separate from
  unrelated refactors; prefer explicit release notes over vague changelog language.
- Make sure package README usage still matches the shipped API, and call out breaking
  changes clearly and early.
- When the distribution footprint changes, verify the staged `share/uninstall.sh`
  inventory, isolated destructive-path test, and public complete-uninstall documentation
  cover every newly owned host resource.
- `pnpm allowlist check` (part of `release:check`) refuses defaults that differ from the
  qualified checkout versions. A fresh runtime composes its catalogue from the shipped
  snapshot; a website refresh applies on its next start and cannot repair the initial
  catalogue of a release that shipped an outdated default.
- A release is `npm publish` and nothing else: no signing keys, secrets, GitHub
  Actions/Releases, archives or APT repository (AGENTS.md "Distribution Trust Model").
  Do not add them without the owner asking.
- Installed servers update themselves from the dashboard (`zelavis update`), picking the
  newest version on their channel from npm, so a published version is what they will
  install. A release that cannot start is rolled back by the updater, but never publish
  one on purpose; the first release that carries the updater still has to be installed
  by running the installer, because older versions have no updater.
- Every future release must be installable through dashboard **Update now**, including
  major runtime, protocol and installation-layout changes. Requiring terminal commands or
  an installer rerun for a normal update is a product defect. Qualify the ordinary update
  action from the previously installed release before publishing; fresh-install and
  synthetic-version checks alone do not prove this. The current pre-handover manual
  conversion is a known gap to eliminate, not a precedent. Preserve data, Project locks,
  access URLs and rollback guarantees through the existing trusted updater authority,
  without permanent legacy paths.

## API and format upgrades

Follow the [upgrade policy](../../../AGENTS.md#upgrade-policy). Inventory published contracts
and formats affected by the candidate, including prereleases. Cover earlier releases of the
target major plus the last ten preceding published Zelavis majors (all if fewer). Retain
converters while their sources remain covered. Never carry old shapes into normal runtime paths.
A clean break exception is valid only if `AGENTS.md` names that exact break and no broader waiver
is inferred. Existing database layout checks and rollback between current-format releases remain required.

For each distinct affected source shape, record its published versions and a representative
fixture from a published package. Check that the packed candidate contains the executable
upgrader. Exercise it through the ordinary update, explicit Project upgrade, import or restore
as appropriate. A service that stores its own records (such as `@zelavis/hosting`) needs its own
upgrader. For external clients run the shipped source migration (`zelavis migrate-source`) on a disposable caller
and test the result against the current API. Check validation, rejection of ambiguous inputs,
interruption, retry and recovery of originals. Record the results against the candidate commit.
Missing coverage, a missing program or a manual rewrite step blocks publication.

## Storage layout releases

When `CURRENT_FORMAT` changes, identify the ten most recent distinct layouts written
by published Zelavis App engines. Cover every prior layout if fewer than ten have
shipped. Also include every layout within the [major-version window](#api-and-format-upgrades),
even if more than ten layouts qualify. Use each release artifact's `metadata.dataFormat` and the runtime catalog's
documented format for artifacts predating that field. Multiple releases writing the
same layout count once.

Ship the executable auto-migrator in the candidate package. Reuse the existing
Project upgrade path in the dashboard and CLI, including the packaged export worker
and migration code. One explicit Project upgrade must migrate directly from any
covered source to the target layout. The Platform update preserves the existing
Project's engine lock and data until the operator upgrades that Project.

Before publishing, run the
[migration harness](../../../distribution/scripts/format-migration/harness.mjs) on
data written by a published engine for each covered layout. Exercise the packaged
Project upgrade for each source in a disposable installation. Check the migration
report, verify the recreated data, and prove that failure leaves the source data
and engine available for recovery. Record each source layout, the exact engine
tested, and the result with the candidate commit. Document the covered layouts,
operator steps, downtime, and data that must be rebuilt in the
[owner checklist](../../../website/pages/architecture/updates/index.md#data-layout-changes).

## Useful commands

```bash
pnpm changeset
pnpm release:status
pnpm release:version
pnpm release:version:alpha
pnpm release:check:github
pnpm release:check
pnpm release:publish:alpha
pnpm release:publish:latest
pnpm allowlist update
pnpm allowlist publish
```

For an already-published release, `pnpm distribution:qualify:installer` runs the
broader Debian/Ubuntu installer-entry and instance lifecycle matrix. Run it on
each native architecture; an emulated image does not prove native coverage.
The [distribution guide](../../../distribution/README.md) defines its scope,
focused phases and proof output. The unpublished-candidate release gates below
remain part of `release:check`.

Run the Docker gates one at a time, never beside another gate or a build. Two harness facts
are in `distribution/README.md` ("Release gates in disposable guests"): the update gate installs
`mariadb-client` from Debian in a non-x86_64 guest before the Platform update, and a GitHub 504
on the Traefik or Caddy download fails the gate with no retry. Read the log: such a failure is a
network failure to rerun, and only a complete pass counts.

`pnpm release:check` includes `release:qualify:native` (clean candidate, no source
package or overrides, two pinned native Projects across a disposable sibling release)
and `release:qualify:update` against the actual previous npm release in disposable
Linux/systemd. Docker is required for these release gates,
not for ordinary workspace verification. Before publication, the disposable
update and history guests use the packed Platform candidate. They serve each
unpublished service from its exact local pack after checking its digest against
the shipped allow-list. Published versions still come from npm, and the normal
package acquisition and allow-list checks run for both. After publication qualify
the ordinary authenticated API/systemd action with real npm acquisition using
`ZELAVIS_QUALIFY_UPDATE=npm`
and `ZELAVIS_PROVISIONING_FROM_NPM=<previous exact version>`. The update harness
classifies the installed source from its immutable `runtime-artifact.json` inventory
(`metadata.projectRole` and `platform/dist/adapters/_node-project-role.js`) and emits
`nativeEvidence: "current-pair"` for two current-format releases or
`"separate-current-install"` for a source up to `2.0.0-alpha.47`, whose own native Projects
`release:qualify:native-upgrade` carries instead. Keep one source per shape a published release
stored in that gate (`distribution/README.md` lists them), and add the previous release whenever a
change touches Project records, descriptors or engine selection.
Preserve continuous HTTP traffic, Project process custody, preview URLs, locks and data;
when both releases support the direct native Project role, prove native engine selection
in both directions across real distinct published engine versions.
A plugin inside each running engine must report its executing Zelavis version;
descriptor fields alone do not qualify a version switch.

Qualify managed app integration recipe updates under continuous traffic. Preserve
process identities, preview ports, app files, database and runtime configuration;
prove actual SDK menu, REST/setup endpoint, discovery and disk-page activation,
removal, permissions, commit rollback/recovery and Agent adoption without app
provisioning or lifecycle commands. A menu metadata change alone is insufficient.
Compatible native Project upgrades/version switches must retain the full
Platform/Project engine handover.

For bound managed Apps, open the previous release's private runtime before the
parent update. Prove adoption and engine convergence under traffic with unchanged
app and host process identities, recipe lock, files and ownership. Exercise native
Auth/Database/Storage/Workloads APIs, usage-based native navigation, private state
retention across integration handover/restart, and Project cleanup. Opening the
bound runtime only after the parent update does not qualify existing instances.

Production ingress changes must qualify domain-free HTTP and dashboard assets through real Traefik, a private fresh-install management listener, conflict refusal, and continuous public HTTP during Platform engine rollback/reselection. Update now must activate and enable the proxy through existing root update authority without restarting it or Project processes.
