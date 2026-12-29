# Zelavis Distribution

This directory owns operating-system delivery for the Zelavis Platform OS. It
does not contain another runtime implementation. A release is the published
`zelavis` package on npm: nothing is built, signed, uploaded or hosted per
release. The installer assembles an installation from two https origins and
trusts nothing else: nodejs.org for the private Node (pinned by `release.json`,
checked against nodejs.org's published SHA-256) and npm for the exact package
(verified by npm against the registry digest).

## How a release is installed

`installers/install.sh` is the one authored bootstrap. The website serves it at
`https://zelavis.com/install.sh` byte for byte, and `create-zelavis` ships a
generated copy. It:

1. resolves an exact version from npm dist-tags (or takes `--version`),
2. downloads and verifies the pinned private Node,
3. runs that Node's own npm: `npm install zelavis@<version>` with install scripts
   off for the whole tree (it may run as root and the dependencies are not ours;
   nothing needs them, because every dependency is plain JavaScript and the
   Platform uses Node's built-in `node:sqlite`),
4. moves the package into `platform/` beside `runtime/node` and runs
   `platform/dist/cli.js install --from-npm <tree>`.

`zelavis install --from-npm` completes the tree from the package's own
installation assets (`dist/installation-assets/`, generated at package build from
this directory): the launcher, systemd unit templates, `traefik.yml`, host
operations (plain manifests with their digests computed at build time), a manifest
and, on Linux, the pinned Traefik binary downloaded and checked against Traefik's
published checksums. Then the shared plan installs it. A staged release tree (what a
`.deb` ships) is installed with `zelavis install --from-release` through the same
plan. Runtime pins live in `release.json`; the Node pin in `install.sh` is kept in
step with it by a test.

## Container distribution

The repository-root `Dockerfile` builds a Zelavis image from an exact published
npm version on Linux AMD64 or ARM64. Build from the repository root. Use the
Dockerfile from the release revision so its private Node pin matches that
release. Zelavis releases continue to go through npm.

```bash
export ZELAVIS_VERSION='<exact published version>'
docker build --build-arg ZELAVIS_VERSION -t "zelavis:$ZELAVIS_VERSION" .

export ZELAVIS_BOOTSTRAP_TOKEN="$(openssl rand -hex 32)"
docker run -d --name zelavis --stop-timeout 100 \
  --publish 127.0.0.1:3000:3000 \
  --mount type=volume,source=zelavis-data,target=/var/lib/zelavis \
  --mount type=volume,source=zelavis-config,target=/etc/zelavis \
  --env ZELAVIS_BOOTSTRAP_TOKEN "zelavis:$ZELAVIS_VERSION"
```

Open `http://127.0.0.1:3000/zelavis/` and claim the first owner with the token
generated above. The container can be recreated without that environment
variable after setup. The image runs as UID and GID `945:945`. Docker initializes
new named volumes with the directory ownership from the image. If using bind
mounts, create both directories with that ownership and mode `0700` first.

Keep both volumes when replacing a container. `/var/lib/zelavis` contains
Platform and Project data. The current runtime keeps its owner-only master key
under `/etc/zelavis/zelavis/keys/` using the Linux XDG configuration path. Keep
the configuration volume backed up separately with restricted access. Use one
running container per data volume. Check the release's migration requirements
before updating. For a release that can open the existing data layout, build the
new image, stop the old container, and recreate it with both volumes. Releases
that require an installer-managed migration need that migration before a
container can use the data.

Debian Bookworm slim supplies CA certificates, archive and download tools,
Node's runtime libraries, and Tini for signal forwarding and child reaping.
The image includes the checksum-verified private Node executable and the npm
release with its production dependencies. The build installs dependencies
with lifecycle scripts disabled. Recipes acquire their own pinned PHP, Caddy
and, where supplied for the target architecture, MariaDB. Recipes requiring
host packages need a worker that provides them.

The default Platform runs trusted native Projects with its embedded,
process-only Agent. Docker applies limits to the whole Platform container.
The image ships without a delegated cgroup subtree, systemd, or a host
operations Agent. Per-Project cgroup enforcement and Docker or microVM
isolation require a separately managed Agent or worker with the appropriate
backend and delegation. Where a deployment uses an external local process
Agent, `ZELAVIS_AGENT_ENDPOINT` names the directory containing its
`agent.sock`. That Agent needs its usual socket permissions and compatible
Project paths and networking. Keep the host Docker socket outside the Platform
container and let the appropriately configured worker own Docker access.

The image exposes the Platform HTTP listener on port 3000. Set up external
ingress for remote access and configure any direct Project preview port
publishing separately.

## Release layout

A release tree (assembled at install time, or staged by `pnpm distribution:stage`)
contains:

- the exact official Project recipe catalog and dashboard assets shipped by `zelavis`
- production package dependencies (plain JavaScript; no native modules)
- the private Node runtime pinned by `release.json`
- on Linux, a release-pinned Traefik binary plus the hardened
  `zelavis-traefik.service` Edge adapter
- the `zelavis` launcher and systemd units
- the complete-uninstall program and a release manifest

The Debian package declares only `ca-certificates`, `tar`, and `util-linux`
(installer `flock`) as dependencies. Recipes bring their own pinned application
runtimes or request approved host package sets where needed. Each Project owns
its configuration, sockets, ports, logs, site files, credentials and database data.

The private Node runtime lives under `/opt/zelavis/current/runtime/node` after
installation. It does not replace `/usr/bin/node` and cannot conflict with Node
versions used by other applications.

Traefik lives under `/opt/zelavis/current/edge/traefik`; its systemd unit can
listen on ports 80 and 443 through a narrow capability boundary. The unit is
enabled on default system installations. Zelavis Edge publishes a canonical
HTTP fallback to the persistent management listener and starts the proxy, so
`http://<server-ip>/zelavis/` works without a hostname. Ports owned by another
service are refused. Hostname-specific routes take precedence over the fallback. The static adapter file is a dpkg conffile at
`/etc/zelavis/edge/traefik/traefik.yml`; generated output lives under
`/var/lib/zelavis/edge/traefik`.

Fresh systemd installations generate a 32-byte first-owner bootstrap token in
root-readable `/etc/zelavis/zelavis.env`. The installer prints it once for the
browser or `zelavis setup` wizard. Upgrades preserve an existing environment file
and never rotate the token. The durable bootstrap claim closes after the first
owner is created; complete uninstall removes this installer-owned configuration
with the rest of `/etc/zelavis`.

## Updating a running installation

Packaged Node installations use a persistent host for the dashboard and Project
preview ports. The updater prepares the new immutable release while the selected
engine serves traffic, then uses `install --live` to drain accepted requests,
transfer exclusive store ownership and probe the candidate. Root acknowledges
the current link, private receipt and public version descriptor before admission
resumes. Failed candidates are fenced before rollback. The host remains running and installed App engine pins remain unchanged.
Linux system installations then replace the process-only Project Agent with
flushed process records, private host control and client rebind. Agents predating
that protocol convert once under held admission and restart Projects. Later
replacements preserve process identities. Agent degradation is recorded separately
from the selected engine; user-mode embedded Agents follow on host restart.

System installations have a dashboard socket unit and an enabled update path,
which starts the root update helper when the Platform writes a request. A named
instance has its own units and selection. User installations invoke the same
live handover under their own user. The request carries no version: the helper
selects a newer release on the current channel from npm. `doctor` checks the
installation inventory and update watcher.

Installations without this host/protocol need one full local installer run with
a restart. Unsupported live handovers are refused; no compatibility restart
fallback is retained. Multi-host handover remains planned. See
[the update architecture](../website/pages/architecture/updates/index.md).

## Releasing

A release is the npm package. `pnpm release:publish:alpha` (or `:latest`) runs
`pnpm release:check` (unless `ZELAVIS_RELEASE_QUALIFIED` names this exact clean commit), builds
that commit with the pinned npm Fuzor, packs every public package npm lacks with `pnpm pack`, checks each service tarball against the digest
the shipped allow-list names, and publishes services and Platform in one run with `npm publish`,
so npm's own browser login and 2FA run in the terminal. Versions already on npm are skipped; the
requested `alpha` or `latest` tag is explicit for every package. That is all: there is no
workflow, tag push, artifact, signing key or secret. Tracked version/source changes must be
committed before publishing. After publishing, run the installer against the new version on a
real host (`sudo zelavis doctor`).

The website (`website/`) is deployed separately to Cloudflare Pages and serves
`/install.sh`, the Install page and `/allowlist.json`. Publish a refreshed allow-list
with `pnpm allowlist update` (before qualifying and publishing) and `pnpm allowlist publish`
(after publishing), then deploy the website.

### Release gates in disposable guests

The native, native-upgrade, update, conversion, history, backups, failover and shards gates run in disposable Docker guests (Debian/systemd for
the installed ones) limited to 2 CPUs and 4 GiB. Run one gate at a time, never beside another gate or a build.
`ZELAVIS_HARNESS_KEEP=1` keeps a failed guest for inspection.

- **Apps (`distribution/scripts/qualify-apps.sh [app ...]`).** Installs the packed candidate and runs the check of each
  named app, or of every app (`zelavis-services/<app>/scripts/check-<app>-provisioning.mjs`). `check-installation.mjs`
  holds what every installation must prove whichever apps run on it. With WordPress, the Platform handover and rollback
  run beside it. CI runs one job per app; `release:qualify:native` runs all of them on one server.
- **Clean native release qualification (`pnpm run release:qualify:native`).** Runs on the packed candidate with no
  source npm package and refuses `ZELAVIS_PROVISIONING_FROM_NPM`, `ZELAVIS_QUALIFY_UPDATE`, `ZELAVIS_QUALIFY_APPS`,
  `ZELAVIS_QUALIFY_CANDIDATE_VERSION` and `ZELAVIS_QUALIFY_AGENT_NEXT_VERSION`. Creates two native Projects explicitly
  pinned to the candidate, seals a disposable next-major `.0.0` sibling release, verifies invalid/missing/tampered
  refusal before selection, runs independent versions simultaneously with distinct users and isolated document data,
  verifies executing worker `ZELAVIS_VERSION` through the Gateway, exercises parent rollback and child rollback, and
  removes disposable Projects and the sibling artifact only after the Platform restart check.
- **Historical separation across the native-recipe cut.** `release:qualify:update` and `release:qualify:conversion`
  classify the installed source release from its immutable `runtime-artifact.json` inventory (`metadata.projectRole` and
  `platform/dist/adapters/_node-project-role.js`), never from a package name. Known pre-cut historical sources emit
  `nativeEvidence: "separate-current-install"`, keep all managed-app/WordPress/Agent/ingress assertions, and prove fresh
  native Project creation on the candidate; `release:qualify:native-upgrade` covers those releases' own Projects. Two
  current-format releases run full cross-version native continuity and emit `nativeEvidence: "current-pair"`. In
  `release:qualify:history`, a separate installation creates the layout-2 native Project on `2.0.0-alpha.42`,
  verifies the held engine, migrates on `2.0.0-alpha.46`, checks writes across restart, cleans up retained data
  and removes the Project through that release’s SDK. Only its removal receipt passes to the managed installation.
  WordPress and DokuWiki follow the original published hops with their original Agent until the candidate update.

Run them on mains power and with memory to spare. A published release keeps the limits it shipped with:
`2.0.0-alpha.17` gives a Project 15 seconds to start, which a machine that is swapping misses. The native upgrade gate
runs one guest at once for each 4 GiB Docker has, three at most. `pnpm release:check` starts with
`scripts/release-machine.mjs`, which refuses a machine on battery or short of memory, disk or Docker.

- **Native Projects of published releases (`pnpm run release:qualify:native-upgrade`).** Installs published releases
  from npm, each in its own guest with its data on a volume, and lets each make a running and a stopped native Project
  with documents. One source per shape a release stored: `alpha.8` and `alpha.15` (no engine lock, updated by the
  installer), `alpha.17` (the lock is only in the Project's files), `alpha.18` (also in its record), `alpha.42`,
  `alpha.44` and `alpha.47` (data formats 2, 4 and 5). The release's own updater takes them to the packed candidate: with
  the candidate killed while it takes over, with the whole Platform killed, and undisturbed. Then come a restart, the
  updater's rollback (its refusal for `alpha.16` to `alpha.25`), another update, a refused offline downgrade, both
  Projects' upgrades and a refused rollback. Every document and one new write are checked after each step,
  and so is an API key that holds a permission under its earlier name. The candidate must have a version of its own; before `release:version` set `ZELAVIS_QUALIFY_CANDIDATE_VERSION`.
  `ZELAVIS_NATIVE_SOURCES` picks other releases and `ZELAVIS_NATIVE_JOBS` how many run at once.
- **The shard drill across machines.** `ZELAVIS_QUALIFY_SHARDS_AGENT_SSH=<user>@<host>` (with
  `ZELAVIS_QUALIFY_SHARDS_SSH_KEY=<key file>`) runs `pnpm release:qualify:shards` with its Agent on that machine. The packed
  candidate goes into a directory of its own under `/var/tmp` there and runs as `nobody` in a transient systemd unit capped
  at 512 MiB and half a CPU, listening on 127.0.0.1 only. This machine reaches it through an SSH tunnel: killing the
  tunnel is the closed cut, and stopping its process (`SIGSTOP`) the silent one. It needs root there and an installed Zelavis release's private Node, touches nothing else, and
  removes everything when it ends.
- **The MariaDB dump client on ARM.** On a non-x86_64 guest, the update gate installs `mariadb-client` from Debian before
  the Platform update (`qualify-installed-update.mjs`). The earlier release's package set lacks `mariadb-dump`, converting an
  earlier Agent restarts the WordPress processes, and the candidate recipe will not start them without it. An operator
  updating such a host does the same (`apt-get install mariadb-client`). x86_64 recipes bring their own MariaDB.
- **GitHub downloads.** Traefik (fetched by the installer, `scripts/runtime-assets.mjs`) and Caddy (fetched by the
  Platform service as a recipe runtime) come from GitHub release URLs and are checked against their pinned digests.
  GitHub sometimes answers 504. Neither the harness nor the product retries them: a failed download fails the gate.
  Read the log before rerunning. A failure whose cause is an HTTP 5xx or a timeout from `github.com` or
  `objects.githubusercontent.com` for one of those archives is a network failure. Rerun the gate; the failed run does
  not count, and neither does a rerun that passed only some phases. Anything else is a real failure. Do not pass a gate
  through a download shim or cache: one in the harness's own processes does not reach the systemd services that also
  download, and a mirror would stop the gate proving acquisition from the real origin.

## Build commands

```bash
pnpm distribution:stage   # a release tree in distribution/.tmp/stage, from the workspace
pnpm distribution:deb     # a .deb from that tree (Linux, needs dpkg-deb); not published
pnpm distribution:test
pnpm distribution:qualify:installer # disposable Debian 12 + Ubuntu 24.04 systemd guests
```

Staging builds the workspace and deploys its production dependencies; build on the
OS and architecture you target. Generated files stay
in `distribution/.tmp`, `distribution/.cache` and `distribution/artifacts`; none are
committed.

The installer qualification command needs Docker and built workspace packages
(`pnpm run verify`). It executes the Docker host's native architecture, acquires
the exact published Platform version in this checkout and the preceding baseline
(`ZELAVIS_QUALIFY_BASELINE`, default `2.0.0-alpha.40`), and packs the checkout's
`create-zelavis`. It builds the local Debian package with the checkout's packaging
script. The target version must already exist on npm; this is qualification of
published acquisition and local packaging, not the unpublished-candidate release gate.
The second guest reuses that same package after verifying its SHA-256, version
and architecture, so both distributions install the identical artifact.

Each guest covers fresh installs through all three entries, all nine ordered
entry transitions, Debian remove/reinstall, and complete removal. Every case
claims an owner and retains a real App's record, frozen recipe and engine
selection. Two-instance rounds exercise both installation/removal orders and
authenticated **Update now** through npm and systemd, checking continuous HTTP,
unchanged neighbouring processes, and retained App processes and data.

The prepublication update and history gates serve unpublished service tarballs from the
qualification workspace. The harness checks each local pack against its exact entry in the
candidate allow-list. The installed Platform still runs its registry, integrity and allow-list
checks. Requests for published versions go to npm.

Proof JSON and sanitized progress logs stay under
`distribution/.tmp/installer-matrix/` (override `ZELAVIS_QUALIFY_PROOF_DIR`).
Select `ZELAVIS_QUALIFY_DISTROS=debian` or `ubuntu` for one distribution;
`ZELAVIS_QUALIFY_PHASE=entries`, `instances` or `deb` runs only that phase
(the default is `all`, and proof records the selected scope).
`ZELAVIS_HARNESS_KEEP=1` retains a failing guest for inspection. Run on an x86_64
Linux Docker host to qualify native x86_64; an emulated image does not qualify it.
The same `qualify-installer-matrix.mjs` runs in disposable systemd namespace
guests. For a private-network guest, `qualification-proxy.mjs` provides a Unix
socket TLS tunnel on the host and a loopback relay in the guest, restricted to
the installer's public HTTPS download origins. Keep the guest's aggregate CPU,
memory and task limits, input mounts and temporary disk directory isolated.

## Host operations

`zelavis.host-report` v1, `zelavis.container-probe` v1 (whether a container engine exists and works; read-only, takes no arguments), the PHP build operations (`zelavis.php-build-start|status|upload|clean` v1: one detached, resource-limited, labeled container per build around `distribution/php-builds/build.sh`, which the start operation carries inside its own artifact through `operation.json`'s `embed`; nothing is installed on the host and an archive goes from the build's output straight to a presigned R2 address) and the Edge operations ship under
`operations/<id>/<version>/{artifact, manifest.json}` in every release tree. Sources
live in `distribution/operations/` (`artifact` plus `operation.json` without a
digest). `stage-operations.mjs` computes each digest and writes a plain manifest. There
is no signature and no trust store: the operations tree is root-owned, and the Agent
refuses to load a manifest that is not a regular, non-group/world-writable file
owned by root (`--require-root-owned-operations`, set in the packaged units).
Authority to request an operation is the Platform's Ed25519 envelope
(`--platform-authority`), whose key is generated per installation and is not a
release secret.

## Running Projects and host operations through the Agent

System installations enable `zelavis-agent.service` (or the named-instance
unit) as a separately supervised unprivileged Project process Agent. The
installer configures `ZELAVIS_AGENT_ENDPOINT`; this custody lets running Projects
survive a Platform engine handover. The Project unit is process-only and keeps
its children at the unit root. It omits `PrivateTmp` so replacement cannot remove
the temporary directory of a surviving database. Required cgroup v2 containment belongs to the
separate root operation Agent, which refuses unavailable containment.
The packaged Debian/systemd qualification exercises this path, including
WordPress daemon adoption, Platform handover and rollback.

The Platform creates its Agent authority key under
`/var/lib/zelavis/system/agent-authority/`; the root operation Agent reads only
its public `platform-authority.json`. Root provisioning uses that separate
operation-only Agent below.

`zelavis agent --operations-only` accepts only installed-operation catalog,
submission and status messages. It requires `--operations-root` and
`--platform-authority`, rejects Project listener/placement options, and opens
neither the Project process registry nor the Platform System Store. This is a
separately privileged provisioning endpoint. System installs and updates also enable
`zelavis-host-agent.service` (or `zelavis-host-agent@<instance>.service`), running
only installed operations as root with systemd-delegated cgroup containment.
Its root-owned `<instance-prefix>/host-agent` directory and endpoint are limited to
the Platform service group. Shared package policy/locking state lives at
`<prefix>/host-packages` (root, 0700). `ZELAVIS_HOST_OPERATIONS_ENDPOINT` selects this
broker separately from the unprivileged Project process Agent.

The fixed `zelavis.packages-install` operation provisions the fixed sets `wordpress-stack`,
`mariadb-server` and `terminal` (tmux, for the dashboard terminal) only (`wordpress-stack` is their union, kept only because the published
`@zelavis/wordpress` 7.1.3-alpha.2 names it: remove it when WordPress is next released) after explicit `server.packages.install` authorization. The base installation
adds no Nginx, PHP or MariaDB. Package-triggered starts are suppressed for the APT
process tree; existing host units and policy are preserved. The persistent
`/usr/sbin/policy-rc.d` wrapper delegates normal calls to
`policy-rc.d.zelavis-original`; `policy-rc.d.zelavis-owner` and the root package
inventory prove ownership for uninstall; owned `.new` atomic-write files are included. Cancellation leaves normal host policy
active. The last system uninstall restores only an owned wrapper, retains
operator modifications/backups, and retains shared packages.

## Debian package and APT (planned)

`pnpm distribution:deb` builds a `.deb` from a staged Linux tree. Its `postinst`
runs `zelavis install --from-release /opt/zelavis/package --installed-by deb` on the
package's private Node. No package is published and there is no APT repository.
Publishing either needs a signing story (a signed repository, or `trusted=yes`, which
is worse than not offering one) and is deliberately deferred.

## Host-local installation plan

The shell installer and create bootstrap run `zelavis install --from-npm <tree>`; a
Debian `postinst` runs `zelavis install --from-release <path>`. Both use the
release's private Node and the same runtime-neutral planner, which describes ordered
steps with their idempotence; the Node host adapter executes those same steps. Unit
files and Traefik configuration are read from `share/` in the tree, not embedded
again in TypeScript. Runtime pins remain in `release.json`; the staging script and
the installer share `distribution/scripts/runtime-assets.mjs`, shipped as a
generated Platform asset.

```bash
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --channel alpha --dry-run
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --channel alpha
```

(A dry run still downloads Node and the package into a temporary directory; it
changes nothing else.)

A default system installation serves `http://<server-ip>/zelavis/` through Traefik.
The management listener binds `127.0.0.1:3000`; `--public` explicitly exposes
that listener. User and named instances have no host Edge and remain local by
default. The first-owner token gates the claim; HTTPS needs hostname/certificate
configuration. With DNS pointing to the server and TCP 80 and 443 open, choose
managed HTTPS in terminal setup or run `zelavis edge onboard --mode managed --hostname panel.example.com`
with your own hostname from an authenticated CLI. Keep port 80 reachable for
HTTP-01. The installed Platform handles renewal without a separate timer or
service token. The Agent stages private keys as `root:zelavis` with mode
`0640` for the unprivileged Traefik service.

The Project Agent is enabled for every system installation. Releases
stay in `releases/<version>` with a `current` link. Older versions are refused
unless `--allow-downgrade` is given; previous releases are kept.

Install and complete uninstall are host-local maintenance operations and have
no HTTP/dashboard route. Named system instances use explicit `--instance` and `--port`.
The bootstrap performs only acquisition and delegates host setup to the same command.


## Named system instances

With no `--instance`, every entry installs or repairs `default`. To create a
second Linux/systemd instance, choose a name and a distinct port:

```bash
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --channel alpha --instance preview --port 3100 --dry-run
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --channel alpha --instance preview --port 3100
# Or: npm create zelavis@alpha -- --system --instance preview --port 3100 --yes
sudo zelavis doctor --instance preview --json
```

Names start with a lowercase letter and contain at most 24 lowercase letters,
digits or hyphens. Named instances require system mode; `--user` has only the
default instance. A new named instance requires an explicit port from 1024 to
65535. A port recorded by another instance is reserved even while it is stopped.
Rerunning a named install retains its port unless `--port` changes it.

| Resource | Default | Named `preview` |
|---|---|---|
| Data and System Store | `/var/lib/zelavis` | `/var/lib/zelavis-preview` |
| Config and token | `/etc/zelavis` | `/etc/zelavis-preview` |
| User/group | `zelavis` | `zelavis-preview` |
| Platform unit | `zelavis.service` | `zelavis@preview.service` |
| Project process Agent unit | `zelavis-agent.service` | `zelavis-agent@preview.service` |
| Host operation Agent | `zelavis-host-agent.service` | `zelavis-host-agent@preview.service` |
| Release selection | `/opt/zelavis/current` | `/opt/zelavis/instances/preview/current` |
| Receipt | `/opt/zelavis/installation.json` | `/opt/zelavis/instances/preview/installation.json` |

The immutable `/opt/zelavis/releases/<version>` tree and management command are
shared. Debian packages own the incoming `/opt/zelavis/package` payload;
postinst calls the same installer to copy it into the release tree. dpkg never
owns the persistent release folders or their `current` links, so package
upgrades cannot delete a version selected by another instance. Each instance
selects its own release, so upgrading `preview` leaves
default and other named instances on their selected versions. If a named
instance is installed first, `/opt/zelavis/current` selects the initial management
CLI without creating a default Platform. `zelavis serve --instance preview`
reads that instance's secret-free `runtime.json` descriptor and executes its
selected release's private Node. Systemd uses the release-shipped templates
`zelavis@.service` and `zelavis-agent@.service`. Prefer systemd for system instances.

Only `default` may own host Edge. The installer serializes its persistent
`/opt/zelavis/edge-owner.json` claim with the prefix installer lock. The default
Platform holds the kernel reservation in `/opt/zelavis/.edge-owner.lock`; a live
reservation refuses another claimant, and process death releases the lock.
The service can reserve the existing lock inode but cannot rewrite its
root-owned ownership record. The default installation enables Traefik and owns ports 80 and 443. Secondary instances run with Edge off and receive
traffic through the primary's Edge or an operator-managed external proxy.
Configure those routes explicitly; installation does not publish them.

Endpoint-backed commands select the secondary Platform with its URL, for
example `zelavis setup --url http://127.0.0.1:3100/zelavis`.
`--instance` selects host-local install, serve, doctor and complete removal;
it never selects a remote wipe target. Moving a Project between instances is
separate from installation; this change provides no Project export/import.

Inspect and remove just the selected instance:

```bash
sudo zelavis uninstall --instance preview --all --dry-run
sudo zelavis uninstall --instance preview --all --confirm DELETE-ALL-ZELAVIS-DATA
```

Removal stops only its own units and deletes its data, configuration/token,
installer-owned account, receipt, descriptor and release link. Removing default
also releases its Edge record/lock. While any other instance receipt remains,
the shared releases, incoming Debian payload, management `current`, command
links, unit templates and Debian package records are retained. Removing the last instance
removes that shared inventory too. `--all` means all data of the selected
instance, including its Projects; it does not remove every instance on the host.
The instance directories, incoming Debian payload, descriptors, template units
and Edge ownership files are covered by the destructive uninstall inventory and tests.
The data inventory includes `agent/{agent.json,handover.json,agent.lock}`, the
`projects/.agent-processes` runner lock/records/output, per-Project
`.zelavis[/integration]/host-control.json`, root `p<hash>` control endpoints,
`agent-update.sock` and `update/agent-updates.json` diagnostics. Removal performs
an owned-unit cgroup kill after normal Agent stop to fence retained children.

## Package acquisition and user mode

`npm|pnpm|bun create zelavis` is a machine installer with no folder argument.
It prints the layout and exact command before running. Linux defaults to system
mode with root/sudo; macOS and Linux without sudo default to user mode. The
privileged bootstrap is literal shell code, not a path in the user's package
cache, and fetches its own Node and package before running its private Node. It is
the same `installers/install.sh` the website serves.

User mode (`--user`) keeps releases, `data/`, `config/` and `installation.json`
under `~/.local/share/zelavis` and links `~/.local/bin/zelavis`. Configuration is
private (0700 directory, 0600 environment/receipt). The launcher reads the token
and data location and always requires the private Node; it never falls back to
host Node. Run `zelavis serve` yourself. No systemd, Agent or Edge is enabled.

## Ownership guards and doctor

Every install/removal takes the prefix's exclusive `.install.lock` (`flock` on
Linux; a SQLite kernel reservation on macOS). Linux needs `util-linux`.
Process death releases the reservation; no stale PID-based takeover is used.
The current receipt records mode, source (`release|package`), instance
(default or the selected name), port, Edge ownership, entry (`script|deb|create|cli`), version, paths and account ownership.
Old pre-release receipt shapes are refused; no layout migration is performed.

Preflight rejects another recorded system/user installation, a different service
layout, foreign PATH commands, live data owners and an occupied or reserved instance port. `--force`
only permits deliberate command replacement; it cannot bypass data or ports.
Create forwards the invoking PATH for inspection, while the privileged bootstrap
continues executing commands through a fixed trusted PATH. Named instances share the prefix and releases, with their own data/config/port.
Only default may hold the host Edge reservation; its Traefik unit owns ports 80/443.

Node and Bun Platforms reserve `<data>/.platform.lock` before opening their
System Store and record PID/start/session metadata in `.platform-owner.json`.
`Zelavis.close()` releases ownership after runtime resources close; failed initial
construction releases it too. Installer maintenance uses this same guard. For
repair/upgrade, the installer can stop a matching owned systemd Platform, reserve
data, then hand it back before service startup. Stop user-run Platforms yourself.
Full installation repair restarts the Platform. Qualified dashboard updates use
the live host handover above and do not use this maintenance path.

```bash
sudo zelavis doctor --json     # system; receipt is root-readable
zelavis doctor --user --json   # user mode
```

Doctor inspects PATH, receipt/current/private Node, data owner, services, ports
and Agent cgroup v2/delegation. It changes no files or configuration, acquires no
locks, downloads nothing and never reads the bootstrap environment. Errors
return exit status 1; warnings include unqualified Agent containment.

## Native Hardened Linux Projects

The default single-node Linux installation can launch the bundled Zelavis App
in a systemd sandbox. It needs systemd 257 or newer with seccomp support and
the cgroup v2 CPU, memory and PID controllers. The root operation Agent starts
the sandbox from the Project's immutable installed Zelavis engine. Reserve UIDs
and GIDs 47000–49999 for its Project accounts. Keep engine
releases referenced by Projects, and delete Projects through the Platform
before uninstalling so systemd sockets and Project data are removed.

Require at least OS isolation for new Projects with
`zelavis isolation minimum hardened-os`. Apps have a private network
namespace and reach the Platform Gateway through systemd-owned Unix sockets.
They use the host kernel, and their persistent disks have no per-Project quota.

## Optional Docker images

On a default system installation, provide Docker Engine 28 or
later on the local Unix socket with cgroup v2 resource controllers and built-in
seccomp. Keep socket access with the Agent. Load the exact recipe digest
locally, check `zelavis isolation detect`, then use `zelavis isolation docker on`.
Only new Projects are affected. To stop admitting images run
`zelavis isolation docker off`. Remove Projects before uninstalling.
The Agent uses systemd-socket-proxyd for private HTTP ingress. Only
`outbound: true` in the locked method enables a dedicated bridge. Fixed and load-based
stateless HTTP pools use Fabric's 1,000-slot input bound, the operator
budget and eligible worker capacity. Six instances of each kind have run
in Linux qualification. A persistent Project uses
one writer, GNU mv with directory exchange and root-managed state at
`/var/lib/zelavis-docker`. Its cold snapshots stay on that host.
The optional `scripts/docker-snapshot.sh` utility encrypts a snapshot for off-host
transfer and verifies an encrypted archive before staging it for restore.
An optional [daily backup timer](../website/pages/architecture/isolation/index.md#schedule-encrypted-backups)
sends encrypted snapshots to a pinned SSH destination.
See [HTTP workers](../website/pages/architecture/fabric/index.md#http-workers)
and [snapshot transfer](../website/pages/architecture/isolation/index.md#encrypted-snapshot-transfer).
It is independent of installing the Platform itself in a container.

## Qualify Linux Project isolation

On a disposable Linux host with the matching release staged under
`/opt/zelavis/releases`, run the following from the matching source tree.
Use a trusted checkout. This creates test accounts, transient systemd units,
local storage and disposable containers as root. The host needs systemd
257+, cgroup v2 with delegation, seccomp, private namespaces, the `zelavis`
group and the Docker prerequisites above. The suite also needs GNU mv with
`--exchange`, tar, ldd, setpriv, OpenSSL, age and the OpenSSH client and SFTP server. No KVM or image registry is required.

```sh
sudo bash distribution/scripts/qualify-linux-isolation.sh "$(node -p 'require("./packages/zelavis/package.json").version')"
```

The harness assembles a local HTTP fixture using the installed Node binary
and its system libraries. It runs the signed operation tests under systemd
with the Agent's cgroup, privilege and file ownership restrictions. It
checks both Docker network modes, encrypted snapshot recovery, load scaling,
signed worker dispatch over TLS, replica repair and image handover, then boots and restarts the bundled App and checks its
effective sandbox. The harness cleans up its own fixture on exit.

### Qualify durable placement and public ingress on three Lima guests

Use three disposable, running Lima guests with distinct machine IDs and SSH
host keys. Stage the same sealed release and prerequisites above on each.
Write its version to `~/version` on each guest. Use `--network=lima:user-v2`
with distinct, stable `192.168.104.0/24` addresses on `eth0`. Confirm that
the guests can communicate directly. Keep ports 19442 through 19445 free.
Build the matching checkout and use the Lima SSH configuration and
passwordless sudo inside each guest. The harness **force powers off all
three guests** in turn. Use only dedicated test systems.

```sh
node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness
node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness docker
```

The Mac stages the tests, switches VM power and reads results. All traffic,
lease decisions and automatic placement changes run inside Linux.
The witness holds a private SQLite directory, dedicated mutual TLS control
listener and the public site listener. The harness supplies a synthetic
verified binding for `https://pool.example.test:19445` and uses curl's
`--resolve` with a test certificate. No Internet listener or DNS change is
needed. The second run imports a temporary image from the installed Node
runtime and streams it to the other coordinator.

The test enrolls the witness once and enables a temporary systemd unit
that can only reopen its existing database. After abrupt witness VM loss,
systemd starts the service at boot and the test checks epoch continuity.
It then tests worker loss, rejoin and coordinator loss. It checks HTTP 503
during the gap and HTTP 200 on the same origin after automatic promotion.
Finally, the original coordinator rejoins as standby. The harness removes
its unit, scripts, keys, database and images on exit.
See [HTTP coordinator failover](../website/pages/architecture/fabric/index.md#http-coordinator-failover)
for the deployment boundary.

### Qualify three-voter placement and redundant HTTPS ingress

Use the same three disposable guests above. For this test only, extract
the Debian 13 packages below on **each guest**. The harness uses the
binaries from the guest user's home directory and starts temporary
systemd services. Use a clean test account. Nothing is installed in the
Platform distribution. Reserve ports 19379 and 19380 for etcd.

```sh
mkdir -p ~/ha-tools
cd ~/ha-tools
apt-get download etcd-server haproxy liblua5.4-0 libopentracing-c-wrapper0t64 libopentracing1
for package in ./*.deb; do dpkg-deb -x "$package" .; done
```

From the project checkout on the Mac, run each drill separately while
the host is idle. A competing full build can starve all three voters at
the same time. Both commands **force power off disposable guests**.

```sh
node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness module quorum
node distribution/scripts/qualify-http-failover.mjs --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness docker quorum
```

Each guest runs its own etcd voter and TLS ingress. Each test client
connects through its local HAProxy over a fixed loopback address, using
the same site name and certificate trust bundle throughout the run.
HAProxy passes site TLS through and probes a separate HTTPS readiness
path. The test stops one voter while keeping its HTTPS listener running,
powers off the preferred ingress, and then powers off the active
coordinator after the third voter returns. Each timing starts before
the forced power-off and ends with the first successful fresh HTTPS
request through another ingress. The two-second lease is specific to
these low-latency tests. The script also checks that the returning
coordinator stays on standby, old worker grants expire, a minority
refuses traffic, and a restored majority serves again.

This tests ingress selection from different clients on a private network.
An Internet deployment also needs a redundant public address or external
traffic manager. See [replicated HTTP deployment](../website/pages/architecture/fabric/index.md#configure-replicated-authority-and-redundant-ingress).

### Failover qualification runners and operator HA templates

Four internal qualification runners enforce a shared lab contract
(`distribution/scripts/failover/lab.mjs`): side-effect-free imports, `--check`
read-only preflight, `--run-disposable` for authorized disposable multi-host
labs, and an owner-only absolute JSON inventory named by `ZELAVIS_LAB_FILE`
(regular file, no symlinks, `<= 64 KiB`, no embedded secrets, unique machine
IDs, `disposable: true`). Without `ZELAVIS_LAB_FILE`, `--check` exits `2` with
one redacted JSON line and performs zero mutations.

- **Platform HA storage and fencing (experimental, opt-in):**
  `distribution/ha/platform/` provides DRBD 9 (`protocol C`,
  `allow-two-primaries no`, `quorum majority`, `on-no-quorum io-error`,
  `quorum-minimum-redundancy 2`, `disk-flushes yes`, `md-flushes yes`,
  `disk-barrier yes`, `fencing resource-and-stonith`), Pacemaker/Corosync
  templates with independent per-host STONITH fencing and `resource-stickiness`
  (no automatic failback), a systemd HA startup guard (`zelavis-ha-preflight.sh`
  refusing missing mount, empty storage bootstrap, wrong installation ID, or
  missing master secret before opening SQLite), and the writable-path ownership
  map separating replicated Platform metadata from node-local Agent state.
  Qualify with `node distribution/scripts/qualify-platform-ha.mjs --check` and
  `--run-disposable` on three disposable diskful Linux nodes with independent
  power fencing. Single-node installations remain unchanged.
- **Multi-host App writer failover:**
  `node distribution/scripts/qualify-writer-hosts.mjs --check` and
  `--run-disposable` target Agent A, Agent B, and initial Platform C in order
  over pinned TLS and `ZELAVIS_PROJECT_LEASES_*`. Existing Docker drills
  (`pnpm run release:qualify:failover`) remain a separate container regression
  gate and do not substitute for physical-host proof.
- **Public HTTPS redundant ingress:**
  `distribution/ha/ingress/` provides a TCP-passthrough HAProxy template
  (`retries 0` so non-idempotent POST requests are never transparently replayed,
  verified HTTPS readiness checks expecting `204` on a separate private port)
  and an operator reference service (`ingress-service-example.mjs`) composing
  `createReplicatedHttpPoolWitness`. Qualify with
  `node distribution/scripts/qualify-public-ingress.mjs --check` and
  `--run-disposable` using a real public HTTPS origin and external observers
  outside the serving set (`--lease-ms 3000` default; `--lease-ms 2000` only on
  separately enrolled low-latency clusters).
- **Firecracker KVM / WSL 2 guest qualification:**
  `distribution/scripts/kvm-preflight.py` (optional Linux lab probe using Python
  standard library only; production packages carry no Python dependency) opens
  `/dev/kvm` read-write with `O_CLOEXEC` on verified Linux `x86_64` hosts,
  checks `KVM_GET_API_VERSION` (`0xAE00` = `12`) and `KVM_CREATE_VM(0)`
  (`0xAE01`), and closes both descriptors on every path. Qualify a disposable
  single-host Linux or WSL 2 lab with
  `node distribution/scripts/qualify-kvm-guest.mjs --check` and
  `--run-disposable` using a single-host `ZELAVIS_LAB_FILE` matching local
  `/etc/machine-id`. Prerequisites are Linux `x86_64`, working `/dev/kvm`
  (never world-writable), active `systemd` (checked with
  `systemctl show-environment >/dev/null` without printing environment values),
  cgroup v2, root host-operation Agent, and an exact digest-verified guest
  profile under `/etc/zelavis/firecracker/<release>/`. Run the live drill as
  root with a root-owned mode 0600 inventory on an **empty, disposable**
  default instance at `127.0.0.1:3000`. Store the disposable owner's username
  and password on separate lines in `/root/.zelavis-kvm-owner` (0600).
  The runner signs in locally, creates a bundled App through the installed
  SDK, checks the jail and vsock, writes a document, verifies live UID
  reservation collision refusal, exclusive disk/jail identity refusal, and
  interrupted-startup recovery with clean deletion, restarts the guest,
  kills its VMM and checks recovery. It temporarily renames the lab profile
  to test locked refusal. After power loss inspect `/root/.zelavis-kvm-runs`,
  restore the recorded profile path before restarting, and reconcile the
  recorded Project before retrying. On failure or
  interruption, stop and delete only the throwaway Project through its normal
  lifecycle and verify zero orphan jails, systemd units, disks, sockets, or UID
  reservations; never reconfigure the Windows host or weaken `/dev/kvm`
  permissions. Native Linux KVM and nested WSL 2 evidence are recorded under
  separate labels, and nested development tests never establish production
  security claims.

#### Measured qualification status (2026-12-22)

Single-Mac three-guest Lima rehearsals (shared Apple Silicon hardware, Debian 13
`aarch64` guests, private loopback HAProxy, 2 s test lease, one observation per
cell — local rehearsals only, not independent-host proof):

| Failure (single-Mac Lima rehearsal) | Historical baseline (module / Docker) | 2026-12-22 `dev` rehearsal (module / Docker) |
|---|---:|---:|
| Preferred ingress and its voter | `1.026 s` / `1.013 s` | `0.994 s` / `1.028 s` |
| Coordinator, ingress and voter | `4.508 s` / `5.264 s` | `4.504 s` / `5.319 s` |

Current qualification status on `dev`:

| Scope | Status | Observed evidence / Blocker |
|---|---|---|
| Shared lab contract (`failover-lab.test.mjs`) | Passed (offline) | Validation, exclusive locking, reverse-order interruption teardown, crash reconciliation, redacted JSON output and exit codes verified. |
| Platform HA templates, startup guard & local handoff (`platform-ha.test.mjs` + Linux Lima guard rehearsal) | Passed (offline + single-host Linux guard) | DRBD/Pacemaker template checks, missing-mount / wrong-ID / lost-secret / stale-disk / `<2`-replica / fence-timeout refusals before SQLite creation, CAS race, exclusive ownership and standalone backup continuity verified; `zelavis-ha-preflight.sh` rehearsed on Debian 13 Linux (`mountpoint -q` + ephemeral `tmpfs`, 6/6 cases passed). |
| Platform HA live power-loss & STONITH matrix | Blocked | Requires three physically independent disposable diskful Linux hosts with DRBD 9, Pacemaker/Corosync, dedicated volumes and independent out-of-band power fencing (`ZELAVIS_LAB_FILE`); Lima Debian cloud kernels lack `drbd`, Pacemaker, secondary disks, and hardware fencing. |
| Writer failover seeded protocol, remote-to-remote Agents & Docker regression gate (`writer-hosts.test.mjs`, `pnpm run release:qualify:failover`) | Passed (single host / Docker regression gate) | Seeded renewal/expiry races, paused-writer fencing, `StoreError` refusal, independent audit ledger, and two-promotion remote Agent failover verified; isolated Docker drill (`release:qualify:failover`, `node:22-slim`, 3000 ms lease) passed `kill` (`3566 ms`), `partition` (`3197 ms`, 0 overlap), `project` (`3292 ms`, `LeaseStillHeld` refusal, epoch 3 takeover), and `unacknowledged-tail` (0 lost acked positions, 4 unacked replaced). Not independent-host proof. |
| Writer failover live multi-host partition & combined Platform outage | Blocked | Requires disposable multi-host Linux lab with pinned Agent identities and a verified Part 1 HA Platform (`ZELAVIS_LAB_FILE`). |
| Public HTTPS ingress templates, quorum fencing, timeline grading & local Lima rehearsals (`public-ingress.test.mjs`, `qualify-http-failover.mjs`) | Passed (offline + single-Mac Lima rehearsal) | Delayed old-owner reply fencing across two observers, private `204`/`503` readiness probe timeout/voter-loss handling, non-retrying TCP POST check, minority refusal, and percentile/timeout grading verified; three-guest Lima `module quorum` (`0.994 s` / `4.504 s`) and `docker quorum` (`1.028 s` / `5.319 s`) rehearsals passed with clean teardown and restored `Stopped` state. Not independent-host proof. |
| Public HTTPS external observers, sustained load (30 min, 20 trials/case) & independent hosts | Blocked | Requires authorized public HTTPS hostname, trusted TLS chain, redundant external load balancers, three physically independent Linux hosts, and external observers (`ZELAVIS_LAB_FILE`). |
| Firecracker KVM preflight, profile checks & simulated lifecycle (`kvm-guest.test.mjs`) | Passed (offline) | Mocked `/dev/kvm` descriptor lifetimes and error mapping, release/digest/control/UID/exclusive-disk refusals, zero fallback on locked `microvm`, simulated vsock durability and interruption cleanup verified; Apple M1 local probe exited `1` with `EOPNOTSUPP`. |
| Firecracker live guest on Windows WSL 2 (`wsl2`) | Passed on local candidate, 2026-12-22 | Ubuntu 24.04 x86_64 on WSL 2 kernel 5.15.167.4, systemd 255, KVM API 12. Checkout `73cfbfd748` staged as `2.0.0-alpha.47.kvm.1`, App `1.0.1-alpha.47`, private Node 24.12.0, Firecracker/Jailer 1.19.0, guest Linux 6.18.65. Automatic selection, jail root, UID/GID, seccomp, private vsock and no outbound NIC verified. One acknowledged document recovered after restart, forced crash and profile restoration. Locked start refused with the profile hidden. Expanded drill: eight attempts, zero errors, zero missing acknowledged writes, clean teardown. First success 8,871 ms, stable 287,692 ms. Earlier five-attempt timing remains historical evidence. |
| Firecracker live guest on native Linux KVM (`native-linux`) | Blocked | Requires a disposable native Linux `x86_64` KVM host with root host-operation Agent and matching guest profile (`ZELAVIS_LAB_FILE`); recorded separately from WSL 2 and HA evidence. |

## Firecracker guest profiles

The default system installation can run new bundled Zelavis Apps in Firecracker
guests on Linux with KVM and cgroup v2. This driver uses local storage and placement.
The host needs a working systemd system manager, `flock`, `mke2fs`, `fallocate`,
`setfacl` and the installer-created `zelavis` group. Reserve UIDs and GIDs 50000–61999
for the VMMs. The driver refuses a collision with an existing account or Project.

### Automatic and local assembly on Ubuntu 24.04 x86_64

Exclusively on supported KVM systems — a default Linux `x86_64` root system
installation (`prefix === /opt/zelavis`, default instance, non-containerized
host with non-world-writable openable `/dev/kvm`, active `systemd` with cgroup
v2, active `zelavis-host-agent.service`, `zelavis` group, and Ubuntu 24.04
`noble`) — `zelavis install` (both fresh/upgrade installs and `--stage-only`
update preparation) automatically invokes the release's root-owned `prepare.sh`
for that exact release (`--release /opt/zelavis/releases/<version>`). Non-KVM
hosts, macOS, `--user` installs, `--dry-run`, named instances, worker nodes,
containers, and unsupported Linux distributions skip guest preparation with
zero third-party downloads or package-manager calls, and `install.sh` remains
strictly `nodejs.org` + `registry.npmjs.org`.

An administrator can also run or rerun the builder manually for the selected
release (or a specific staged release with `--release`):

```sh
sudo bash /opt/zelavis/current/platform/dist/installation-assets/firecracker/prepare.sh
```

The builder checks KVM permissions, systemd, cgroup v2, free disk space (at
least 4 GiB under `/etc/zelavis/firecracker` when building a new profile), and
the installed Agent, installs missing host tools (`acl`, `debootstrap`,
`e2fsprogs`) with APT, downloads HTTPS-only upstream Firecracker/Jailer and
guest kernel assets verified against hardcoded SHA-256 digests, and assembles a
minimal Ubuntu guest from signed distro packages using Ubuntu's pre-installed
archive keyring (`debootstrap --force-check-gpg`). It copies the selected
engine, bundled App, private Node and guest units. No host Project data goes
into the image. Allow several minutes and several GiB of free space. It stages
the profile privately, verifies checksums, and publishes it by rename.
Repeating the command verifies an existing profile and refuses to replace it.
If automatic preparation fails during an install or update, the installer logs
a warning with the rerun command and leaves microVM unready until the profile
is verified. Keep old profiles while any Project uses them. The published npm
alpha.47 lacks this operation and builder despite sharing the original checkout
version.

### Manual assembly on other hosts

On a Linux host prepared according to the [Firecracker production guidance](https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md),
place an approved, matching `firecracker` and `jailer`, guest `vmlinux`, and the
guest `rootfs.ext4` under `/etc/zelavis/firecracker/<zelavis-version>/`. Use a KVM
guest kernel with the virtio block, MMIO, vsock and ext4 support built in. Make the
profile and its files root-owned and non-writable by other users. Write the exact
Zelavis version to `VERSION`. Record and verify the source digests as part of
preparation, then create the profile's `SHA256SUMS` with these exact entries.

```sh
sha256sum firecracker jailer vmlinux rootfs.ext4 VERSION > SHA256SUMS
```

To assemble the root image, use a minimal systemd Linux root filesystem for the
host architecture. Include `socat` with AF_VSOCK support and a `zelavis-guest`
system user and group. Install the exact Zelavis npm dependency tree with install
scripts disabled at `/opt/zelavis-guest/node_modules`, and its pinned Linux Node
at `/opt/zelavis-guest/bin/node`. Add the three unit templates from `distribution/firecracker/`
to `/etc/systemd/system` inside the image. Enable `zelavis-guest.service` for
`multi-user.target` and create `/var/lib/zelavis/guest` as its data mountpoint.
Do not reuse a pre-cut guest profile: live guest and hardened systemd qualification
(`qualify-linux-isolation.sh`, `kvm-preflight.py`, `qualify-kvm-guest.mjs --check`,
`qualify-kvm-guest.mjs --run-disposable`) require an authorized disposable native Linux
KVM host with `ZELAVIS_LAB_FILE`. The offline checks (`kvm-guest.test.mjs`) prove
validation and failure handling only, never live guest execution.
The unpartitioned ext4 root disk boots read-only. Systemd uses `/run` and `/tmp`
as tmpfs. For example, from a trusted staged tree `guest-root` with the units enabled:

```sh
truncate -s 2G rootfs.ext4
mke2fs -q -t ext4 -F -d guest-root rootfs.ext4
```

The host Agent verifies the profile before starting the jailed VMM. It creates
one 1 GiB data disk per Project under `/var/lib/zelavis-firecracker` and never
mounts it on the host. The guest mounts it with synchronous writes. In the
WSL drill, the original asynchronous mount left truncated JSON after a stop.
Synchronous writes can increase write latency. Keep each profile referenced by a Project's guest engine
lock, and back up the data disk while the Project is stopped. The guest uses
loopback and vsock for ingress and management.

Existing process-mode bundled Apps can opt into a scheduled Firecracker migration.
Use a profile containing the migration-capable guest service and an App engine
version that matches the Project's lock. Restart an older process-mode App under
the updated Project host before enrolling it so it can confirm ingress drain.
Qualify migration on disposable Linux KVM before enabling it for tenant Projects.
Exercise an opted-in Project with stored data and a sealed credential, then
repeat with a failed guest verification and confirm the source serves its data
after rollback.

Delete Firecracker Projects through their normal lifecycle before uninstalling
the Platform. That stops the VMM and removes its disk, as well as a migrated
Project's retained source directory. Back up profiles before complete uninstall,
which removes the configuration tree under `/etc/zelavis`. The separate
Firecracker storage directory is outside the installer inventory.

Use **Check again** under Server → Isolation to refresh the check. On a
disposable KVM host, qualify the profile by creating an App, writing data through
its Gateway, stopping it, starting it again, confirming the data, and deleting
the throwaway Project. Hardware detection alone does not run that lifecycle.

## Complete native uninstall

Every staged release carries a thin `share/uninstall.sh` entry, and the packaged
CLI executes the same TypeScript removal plan through the Node host adapter. Operators can inspect the owned inventory and
then remove the complete native installation:

```bash
sudo zelavis uninstall --all --dry-run
sudo zelavis uninstall --all --confirm DELETE-ALL-ZELAVIS-DATA
```

The native installer records customized data and command locations in an
owner-only installation receipt under the installation prefix, so the later
uninstall does not depend on recreating the original shell environment.

The removal inventory includes the Platform, Project process Agent, restricted root host Agent, and Zelavis-owned Traefik
units and files, Debian package
records when present, recorded command links and the default shell-installer/Debian links
when they still point into this installation, the complete release tree, Platform and
Project data, `/etc/zelavis`, and the dedicated
system account when its properties prove it is installer-owned. Removing the last instance
removes the prefix, including `.install.lock`, receipts, public runtime descriptors,
instance directories, and the Edge ownership record/kernel lock; removing data includes
`.platform.lock` and `.platform-owner.json`. These files are retained during
ordinary runs so concurrent processes cannot lock different inodes. It deliberately
retains shared host dependencies, journal history, external archives/backups,
and operator networking/TLS configuration.

User-mode removal uses the same confirmation without sudo. Its inventory is the
user prefix (all releases, data, configuration/token and receipt) and its owned
command link. It performs no systemd, package or account maintenance. Stop
the user process before removal. Isolated destructive tests cover both modes.

Any release change that adds installer-owned state must update the uninstall
inventory, its isolated destructive-path test, and the public installation
guide in the same change. A current installer receipt authorizes the shared removal
inventory, including package/create installs. Plain npm/source copies without a
receipt use their original package manager or development workflow.

Installations can provision the native WordPress dependencies
through APT or Homebrew on first use when Zelavis has package-install authority.
An unprivileged installation must have those packages installed by the host
operator before creating its first WordPress Project.

## Public delivery

The website's static `/install.sh` endpoint and create ship the one authored
`installers/install.sh`; the website is a Cloudflare Pages project and its build is
the whole publication step. Create passes its stamped exact version as the first
argument; the public entry accepts a version or channel selector. No verification
logic, unit templates or runtime pins are copied into a second authored source.

```bash
# Alpha until a stable release exists; selection flags precede installer flags.
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --channel alpha
# Repeatable exact release, or unprivileged laptop installation:
curl -fsSL https://zelavis.com/install.sh | sudo sh -s -- --version <exact-version> --instance preview --port 3100
curl -fsSL https://zelavis.com/install.sh | sh -s -- --channel alpha --user
```

The default channel is `latest`; `--channel alpha` is explicit. A channel resolves
once from npm dist-tags, then every request names that exact version. The bootstrap
never falls back to a different release. Installer flags are literal arguments;
macOS defaults to user mode. Linux system mode requires root and systemd.

Default-instance Debian/systemd installation, Agent containment, Traefik ingress,
updates, doctor and complete removal have release qualification tooling in
`scripts/qualify-update.sh` and `scripts/qualify-apps.sh`. Run
`pnpm distribution:qualify:installer` for the Debian/Ubuntu installer-entry
matrix and named-instance lifecycle, including running Apps, independent live
updates and both removal orders. An APT repository and a published `.deb` are
deferred.
