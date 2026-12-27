# Distribution Trust Model

The owner decided (2026-10-02) that distribution stays dead simple, for the
project and for everyone installing it. There are no release signatures, signing
keys, GPG/APT keys, CI secrets or GitHub Actions/Releases in the delivery path,
and none may be reintroduced without the owner asking for them explicitly.

- A release is the published `zelavis` npm package (`pnpm release:publish:*` is
  Changesets versioning and a publish plus a check that the version is on npm).
  The wrapper packs each public package npm lacks with `pnpm pack`, which rewrites
  `workspace:` ranges, and publishes the tarballs with `npm publish` in dependency
  order, so npm runs its own browser login and 2FA in an interactive terminal;
  pnpm's publisher no longer starts that flow. Services and Platform publish in one run:
  `pnpm allowlist update` lists an unpublished service version with its local pack's digest
  (packing is deterministic), and the publisher refuses a service tarball whose digest is not
  the listed one before anything is published; `release:check` and
  `release:check:github` end by naming the commit they qualified (GitHub only tests
  it: it builds nothing that ships and holds no secret), and `ZELAVIS_RELEASE_QUALIFIED=<sha>` lets the
  publish step skip re-running it for exactly that clean commit. The step-by-step
  runbook is the release-maintainer skill. Nothing is built,
  signed, uploaded or hosted per release.
- Trust anchors for Zelavis's own release delivery are https origins and nothing
  else: **npm** (package integrity is npm's own registry digest), **nodejs.org**
  (the pinned private Node, checked against its published SHA-256) and
  **zelavis.com** (`/install.sh` and `/allowlist.json`, deployed from `website/`
  to Cloudflare Pages). `distribution/installers/install.sh` is the one authored
  bootstrap; the website and create ship it unchanged and it fetches only
  `nodejs.org` and `registry.npmjs.org`.
- The bootstrap runs `npm install` with install scripts off (it may run as root)
  (nothing needs them: the dependency tree is plain JavaScript, the Platform uses
  Node's built-in `node:sqlite`, and a native dependency must never be reintroduced
  because a server has no compiler), then hands a tree to
  `zelavis install --from-npm`. The tree is completed from the package's own
  `dist/installation-assets` (generated from `distribution/`), so templates, pins and
  operations are authored once. On Linux system installations, `zelavis install`
  also fetches the pinned Traefik Edge binary over HTTPS from upstream GitHub
  releases (`distribution/scripts/runtime-assets.mjs`) verified against its
  release SHA-256 checksums.
- **Automatic Firecracker guest preparation (owner decision, 2026-12-22):**
  Exclusively on supported KVM systems — default Linux `x86_64` root system
  installations (`prefix === "/opt/zelavis"`, default instance, systemd with
  cgroup v2, non-containerized host with a non-world-writable openable `/dev/kvm`,
  active `zelavis-host-agent.service`, and Ubuntu 24.04 `noble`) — `zelavis install`
  (fresh/upgrade installs and `--stage-only` update preparation) automatically
  prepares `/etc/zelavis/firecracker/<release>/` via the release's root-owned
  `prepare.sh`:
  - Pinned upstream Firecracker/Jailer release archive (`github.com/firecracker-microvm/firecracker`)
    and guest Linux kernel (`s3.amazonaws.com/spec.ccfc.min/firecracker-ci`) are
    fetched over HTTPS (`--proto '=https' --proto-redir '=https'`) and verified
    against exact SHA-256 digests hardcoded in Zelavis's shipped `prepare.sh`.
  - Missing host assembly tools (`acl`, `debootstrap`, `e2fsprogs`) and the
    minimal Ubuntu guest filesystem (`noble` + `noble-security` from
    `https://archive.ubuntu.com/ubuntu` and `https://security.ubuntu.com/ubuntu`)
    rely strictly on the host distribution's pre-installed archive keyring
    (`/usr/share/keyrings/ubuntu-archive-keyring.gpg`, enforced with
    `debootstrap --force-check-gpg` and `apt-get --error-on=any`). No Zelavis
    signing key, custom APT repository, or CI secret is introduced.
  - Non-KVM hosts, macOS, `--user` installs, `--dry-run`, named instances,
    worker nodes, containers, and unsupported Linux distributions skip automatic
    guest preparation completely with zero third-party downloads or package-manager
    calls. `distribution/installers/install.sh` stays strictly `nodejs.org` + `npm`
    only.
  - Preparation failure warns clearly with the manual rerun command and never
    claims microVM readiness (the root Agent's `probe` still requires a complete,
    root-owned, checksum-verified profile). Existing verified profiles are
    preserved; mismatched profiles are refused rather than overwritten.
- Host operations ship as plain manifests in a root-owned tree, and the Agent
  refuses a manifest that is not a regular, root-owned, non-group/world-writable file
  when `--require-root-owned-operations` is set. The Platform-to-Agent authority key
  (Ed25519, generated per installation) is a runtime mechanism, not a release
  secret, and stays.
- A server installation updates itself from the dashboard (see
  `website/pages/architecture/updates/index.md`). That adds no new trust: the updater
  fetches only what the installer already does (nodejs.org and npm), by the same script.
- The installer and any package (`.deb` included) install no web server, PHP or database. Those belong to the recipes: a recipe brings its own pinned PHP and web server (Caddy) (manifest `runtimes`, unpacked into `<data>/runtimes/<sha256>/`, shared read-only by digest, pruned when no Project names them) and brings its own MariaDB where the vendor builds one (Linux x86_64, from archive.mariadb.org; elsewhere a manifest `hostRequirement` falls back to the host's, installed by the fixed `mariadb-server` package set); a base Platform install stays free of them.
- APT and a published `.deb` are deferred. `pnpm distribution:deb` builds one from a
  staged tree and its `postinst` runs `zelavis install --from-release`.


System installations use a separate root `zelavis-host-agent` in operation-only
mode for signed, fixed host operations. Its group-limited endpoint is configured
through `ZELAVIS_HOST_OPERATIONS_ENDPOINT`, separate from Project supervision.
Recipes declare bounded named `hostPackages` sets; create-project package approval
requires `server.packages.install` independently of `projects.create`. Never add
APT/sudo or root escalation to a Project recipe. The package operation preserves
existing host service policy, suppresses only its APT process tree, and uninstall
restores only its recorded policy; shared dependencies remain installed.
