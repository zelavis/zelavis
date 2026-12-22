---
layout: docs
title: "Project Isolation and Traffic"
description: "How Project workloads run, how traffic reaches them, and where Docker and Kubernetes fit."
---

# Project Isolation and Traffic

[Fabric](/architecture/fabric/) decides which Node runs each assignment.
Zelavis Isolation checks the server policy, recipe and host capabilities.
The Agent starts the assigned workload and [Edge](/architecture/edge/) routes
traffic to it. Docker supplies local execution for image recipes. Fabric
retains control of placement, scaling, fencing and draining in every mode.
Zelavis does not start Swarm services or hand scheduling to Compose.

## Admission for new Projects

| Mode | Boundary | Offered when |
|---|---|---|
| `process` | Host process execution for trusted code | Always |
| `hardened-os` | Per-Project UID/GID, namespaces, seccomp, cgroup v2 (shared kernel) | Linux with systemd 257 or newer, cgroup v2, seccomp and the root host-operation Agent |
| `microvm` | Firecracker guest under Jailer's chroot with default seccomp filters | Linux KVM, a root host-operation Agent, and an exact guest profile |
| `container` | Read-only Docker image with private ingress and optional outbound access | Opt-in OCI recipe on a qualified local Agent |

Under **Server → Isolation**, choose a minimum for new Projects.
`zelavis isolation minimum auto` prefers a qualified Firecracker guest for
compatible local bundled Apps, then Hardened Linux, then a trusted process.
A different engine release or an unsupported recipe can rule out a sandbox.
`hardened-os` excludes standard processes and `microvm` requires a guest.
A required recipe control must also be available. Zelavis refuses creation
before claiming an identifier when no eligible mode meets these conditions.
Advisory shortfalls appear on the Project. Check `zelavis isolation list`
for host availability and the Project itself for its assigned mode.

Each Project keeps its stored mode unless an operator opts it into a migration.
A microVM Project refuses to start
when its guest release or host support is unavailable; it never silently falls
back to `hardened-os` or `process`. The driver uses a dedicated
persistent disk, a private vsock Gateway connection, and local placement. The guest
has no network interface for outbound connections. Live Platform handover for
running microVM Projects is unavailable. Qualification on Apple Silicon Macs is
not possible because nested virtualization is unavailable; WSL 2 KVM
qualification is tracked separately from native Linux KVM and high-availability
evidence, and nested development tests do not establish production security claims.
### Prepare a Firecracker host

Exclusively on supported Ubuntu 24.04 `x86_64` KVM systems (default root system
installation with non-world-writable usable `/dev/kvm`, active `systemd` and
cgroup v2, non-containerized host), a release containing the guest builder
automatically prepares its matching Firecracker profile during installation and
before update handover (`--stage-only`). Non-KVM hosts, macOS, `--user`
installs, named instances, workers, and unsupported Linux distributions skip
guest assembly with zero extra downloads or package-manager calls. The
published npm alpha.47 predates this capability.

To run or retry guest preparation manually (pass `--release /opt/zelavis/releases/<version>`
for a specific staged release):

```sh
sudo bash /opt/zelavis/current/platform/dist/installation-assets/firecracker/prepare.sh
```

The builder installs missing host tools (`acl`, `debootstrap`, `e2fsprogs`),
downloads HTTPS-only SHA-256-pinned Firecracker, Jailer and kernel files, and
builds the read-only guest locally from Ubuntu packages verified against
Ubuntu's pre-installed archive keyring. Allow several minutes and at least 4 GiB
of free disk space. Choose **Check again** under **Server → Isolation** if the
dashboard already cached an earlier check. With the default `auto` policy, new
compatible local Apps select the guest automatically. Keep profiles for older
versions while Projects use them. If automatic or manual preparation fails,
correct the reported prerequisite and rerun the command. An existing verified
profile is checked and preserved, and a modified profile is refused rather than
overwritten.

The disposable WSL 2 lab on x86_64 booted a jailed guest and recovered a
document through the private Gateway after restart and forced VMM termination.
The expanded eight-attempt drill passed with zero errors, zero missing
acknowledged writes, and clean teardown. First success took 8,871 ms and the
run remained stable for 287,692 ms.
See `distribution/README.md` for the qualification procedure and limits.
Native Linux KVM qualification remains separate.

### Run a new Project in Hardened Linux

Automatic isolation selects Hardened Linux on a qualified single-node system
installation when the App cannot use Firecracker. To refuse process execution,
use `zelavis isolation minimum hardened-os`. This still allows a qualified
guest. Both sandbox modes require local App data. A missing initialized
disk or storage directory blocks restart. Cloning and in-place release
changes require a supported data transfer and are currently refused.

The root Agent launches the App under systemd with a separate non-root
identity, private PID, IPC, UTS, mount and network namespaces, read-only engine
files and seccomp. The Platform uses private local sockets for management and
HTTP ingress. The App has loopback inside its sandbox and no outbound network
access. It shares the VPS kernel and requires no nested virtualization.

Each sandbox has persistent data and cgroup v2 CPU, memory and process limits.
Persistent disk quotas, remote placement, and migration from another isolation
mode are unavailable for bundled Apps running under Hardened Linux.

### Migrate a running Native Project

Migration is available for existing process-mode bundled Zelavis Apps on a
qualified single-node system installation. The running Project host must support
ingress drain. Provide a guest profile that matches the Project's locked engine
and recipe versions, with the migration-capable guest service. The job supports
local App data and an archive of up to 48 MiB and 4,096 regular files. Projects
with remote shards, writer leases, locally installed services, or other
nonportable state are ineligible.

An operator with `project.runtime.manage` opts in each Project and supplies a
daily UTC maintenance window. For example, to allow migration from 02:00 up to
05:00 UTC:

```sh
zelavis projects set-firecracker-migration my-app \
  --data '{"enabled":true,"window":{"startHourUtc":2,"endHourUtc":5}}'
zelavis projects firecracker-migration my-app --json
```

The job counts Project ingress requests after opt-in. It waits for at least one
complete observation of every approved hour, then selects the hour with the
lowest average request count in the past seven days. It handles one Project at a
time and defers cutover if fewer than 15 minutes remain in the selected hour.
Use `{"enabled":false}` to opt out before migration starts. The CLI status is
also available through `client.projects.firecrackerMigration(id)` and
`GET /runtime/projects/:projectId/firecracker-migration`.

The source serves requests while the guest boots. Cutover drains incoming
requests and stops the source, so expect a service interruption during transfer
and verification. Zelavis verifies the transferred files and sealing key after
the guest reboots, then checks that the App can answer HTTP requests before
publishing the new isolation mode. If an attempt fails before cutover, the job
confirms that the provisional guest is gone before restoring the original
runtime. A failed attempt can be retried by opting in again. The old disk is
retained until Project deletion. Automatic rollback ends at cutover because
the old disk cannot receive writes accepted by the guest.

## Docker images

Docker is off by default. To admit image recipes, install Docker Engine 28+
on the default Linux system installation with a local operation Agent, cgroup v2
CPU, memory and PID controllers and built-in seccomp. Load the image by digest
on that host. Run `zelavis isolation detect`, then `zelavis isolation docker on`.
Use `zelavis isolation docker off` to stop admitting new Docker Projects.

An OCI install method declares `driver: "oci"`, a digest-pinned `image` and
an optional `httpPort` from 1024 through 65535 (default 8080). The image must
start its own HTTP server and answer a HEAD request at the root path.
The Agent uses only local images. Each instance runs as UID/GID 65532 with a
read-only root, a small temporary directory, all capabilities dropped and no
privilege escalation. The Project budget defaults to one CPU, 768 MiB of
memory and 96 tasks. Larger pools require an explicit budget. Image volumes,
arbitrary host mounts, required disk quotas and guest-only policy exclude
this mode.

### Network access

By default the container has only loopback. The Linux Agent creates a
group-restricted Unix socket and runs systemd-socket-proxyd in the
container's network namespace. The proxy can connect to the declared
HTTP port. The container has no route to other machines. If the private
ingress cannot be established, startup fails.

An OCI method can explicitly set `outbound: true`. Each instance then uses
a dedicated bridge and publishes HTTP on host loopback only. Outbound
connections can reach destinations available through that bridge, including
internal services. A required network isolation policy rejects this setting.

## HTTP replicas

Fabric can scale explicitly interchangeable HTTP services with or without
Docker. Keep databases, scheduled work, local state and singleton tasks out
of these replicas. Ordinary Apps and arbitrary JavaScript recipes stay on
their existing execution paths.

For Docker-free execution, a JS install method can name a standalone ES
module with `httpModule`, the SHA-256 of its exact bytes. Install the file as
`/opt/zelavis/http/<sha256>.mjs` on each participating Linux host, root-owned
and readable, with no group or world write access to the file or its parent.
The Agent verifies it and starts the installed release's private Node
inside a separate Hardened Linux service. The module must accept the
inherited socket, for example with `server.listen({ fd: 3 })`. It has no
outbound network, writable Project disk or external package tree. A missing
module, incompatible host or guest-only minimum blocks admission.

An install method like this one keeps one instance warm and can grow to four.
The digest is illustrative.

```json
{
  "id": "web",
  "driver": "js",
  "entry": "./server.mjs",
  "requires": [],
  "httpModule": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "replicas": 1,
  "maxReplicas": 4,
  "connectionsPerReplica": 16,
  "requestsPerSecondPerReplica": 100
}
```

Both HTTP methods accept the same scaling fields. Use `replicas` alone
for a fixed count. With `maxReplicas`, the count moves between `replicas`
(default 1) and the ceiling. Fabric accepts counts from 1 through 1,000.
This is a planning limit. Admission also checks the resource budget and
placement requires enough eligible capacity.

The default total budget is 1,000 millicores, 768 MiB and 96 tasks. Each
instance gets an integer share based on the ceiling, even when fewer
instances run. For example, six slots get 166 millicores, 128 MiB and
16 tasks each. Each needs at least 10 millicores, 16 MiB and 12 tasks for a
module or 4 tasks for an image. The defaults therefore admit at most eight
module slots or 24 image slots. Actual software may need more resources to
start and serve traffic. The per-instance maxima are one CPU, 768 MiB and
96 tasks.

For a larger pool, set `projects.httpPoolBudget` on the Node adapter and
request resources in the recipe's `isolation.resources`. For example, for
ten instances with 200 millicores, 128 MiB and 24 tasks each, set the
operator ceiling to `{ cpuMillicores: 2000, memoryMiB: 1280, pids: 240 }`.
Give each corresponding recipe resource a `limit` equal to that **total**
and `enforcement: "required"`. A recipe alone cannot raise the operator
ceiling. Validate the workload on the target machines. The Linux tests
exercise six simultaneous instances of each kind. A separate planner test
assigns 1,000 slots across ten simulated Nodes and reports 100 missing
slots when one goes offline.

Every 15 seconds Fabric considers the peak simultaneous TCP connections
at the Project ingress. `connectionsPerReplica` accepts 1 through 4,096
and defaults to 16. A keep-alive connection counts once. To include
requests that reuse connections, set `requestsPerSecondPerReplica`
(1 through 1,000,000). This uses the average request rate measured at the
Gateway, preview and public Project routes. Direct calls to the loopback
pool bypass this counter.

Fabric divides each observed value by the current pool's target. It adds
one slot when either reaches 75% and removes one when all measured values
are at or below 25%. A missing sample preserves the count. The HTTP driver
does not measure CPU demand. Spare capacity alone never starts a replica.

Edge and the Gateway use one stable loopback target. New TCP connections
rotate across healthy instances. Keep-alive requests and upgraded streams
stay together. Removing or replacing a slot allows five seconds for its
connections to drain. Fabric keeps slot zero on the coordinator and can
place additional slots on [configured workers](/architecture/fabric/#http-workers).
Ingress follows the coordinator. See [coordinator failover](/architecture/fabric/#http-coordinator-failover) for the requirements to change owners.

### Rolling image updates

Use the existing recipe upgrade operation for a healthy stateless pool
with at least two active slots. Install both pinned digests on every assigned
host first and approve both on participating workers. The newer release of
the same recipe must retain the install method, software selection, resource
limits, isolation settings and replica policy. Fabric must still approve the
same placements. Zelavis replaces one slot at a time, verifies HTTP readiness
and commits the new recipe lock after the final slot. A failed rollout
attempts rollback. An interrupted rollout uses the committed lock for
recovery. Keep the old image available until recovery has finished.
A normal restart retains the existing digest.

### Local data and recovery

Set `persistent: true` on an OCI method to give one instance a writable
`/data`. The Agent owns the parent directory under
`/var/lib/zelavis-docker`. This requires Linux and GNU mv with atomic
directory exchange support. A restart refuses missing initialized data.

Stop the Project before using **Project → Isolation** to save or restore a
local snapshot. The same operations are available through the CLI.

```sh
zelavis isolation snapshot shop
zelavis isolation restore shop --confirm shop
```

The SDK calls are `client.isolation.snapshot("shop")` and
`client.isolation.restore("shop", "shop")`. Both use
`POST /runtime/isolation/storage` and require `server.isolation.manage` and
`project.runtime.manage` for the target Project. Restore replaces current
data. Saving a new snapshot replaces the previous one after staging succeeds.
Allow enough free space for the staged copy. The copy stays on the same host
without separate encryption and is removed with the Project. Keep independent
encrypted backups for host loss.

### Encrypted snapshot transfer

The operator utility `distribution/scripts/docker-snapshot.sh` also ships
as `platform/dist/installation-assets/docker-snapshot.sh` inside the release.
It requires Linux, GNU tar, `setpriv` and `age`. Keep the recovery identity
offline. Run the utility as root on the Docker host. It checks the Project
identity and shares the storage operation lock. Both directions require a
stopped writer. The following example runs from a separate backup machine
after taking the local snapshot. Set `TOOL` to the absolute script path on
the host and `RECIPIENT` to the public age recipient.

```sh
umask 077
ssh -T host sudo bash "$TOOL" export shop "$RECIPIENT" > shop.age &&
  sha256sum shop.age
```

Save the checksum independently of the archive. To recover, restore the
Platform record and root-managed Project storage identity first. Supply the
trusted checksum and the path to the recovery key on the recovery host.
Allow space for the encrypted file and staged data. Remove the key from
that host after recovery.

```sh
ssh -T host sudo bash "$TOOL" import shop /root/recovery.key "$SHA256" < shop.age
```

Import checks the checksum, decrypts and extracts with the Project's
unprivileged identity before replacing the local snapshot. The live data
directory stays untouched until `zelavis isolation restore shop --confirm shop`.
This utility transfers Docker data only. Back up the System Store, keys and
installation separately.

### Schedule encrypted backups

For a default system installation, the optional timer runs at 03:00 UTC
and skips missed runs. It requires the tools above and OpenSSH SFTP.
Configure a root SSH alias with a pinned host key and a dedicated batch
credential. Provision a destination directory relative to the SFTP account's
home. Use a separate machine and keep recovery keys elsewhere.

As root, create `/etc/zelavis/docker-backup` with mode 0700. Store a
Platform bearer token in `shop.token` and the following settings in
`shop.env`, both root-owned with mode 0600. The token must be able to
view the Project, manage its runtime and manage server isolation. Point
the SDK at the local Platform root over HTTPS or loopback HTTP.

```ini
ZELAVIS_BACKUP_URL=http://127.0.0.1:3000/zelavis
ZELAVIS_BACKUP_HOST=backup-server
ZELAVIS_BACKUP_DIRECTORY=backups/shop
ZELAVIS_BACKUP_RECIPIENT=age1replacewithyourpublicrecipient
ZELAVIS_BACKUP_PAUSE=0
```

By default the writer must already be stopped. Setting
`ZELAVIS_BACKUP_PAUSE=1` permits downtime for snapshot and encryption.
The job attempts to restart a writer it stopped before transfer, including
after an export error. It leaves an already stopped writer stopped. Avoid
other lifecycle changes during the job. A host crash, forced termination or
failed restart may leave the Project stopped. Monitor the unit and the
writer, and reserve space for a snapshot and encrypted archive.

```sh
assets=/opt/zelavis/current/platform/dist/installation-assets
install -m 0644 "$assets"/zelavis-docker-backup@.* /etc/systemd/system/
systemctl daemon-reload
systemctl start zelavis-docker-backup@shop.service
systemctl enable --now zelavis-docker-backup@shop.timer
```

The transfer uploads ciphertext with a temporary suffix and renames it
after success. Copy the trusted SHA-256 from `/var/lib/zelavis-docker-backups`
to independent storage. A checksum alone does not confirm delivery. Check
the unit result, set retention on the destination, clean failed partial
uploads and periodically test a confirmed restore.

Enabling Docker leaves ordinary Apps on their automatic isolation path.
The [recipe contract](/architecture/recipe-runtimes/) also supports JavaScript
recipes with a separate containerized dependency. That dependency does not
turn the whole Project into an OCI image.

## Traffic: Edge and its proxies

Ingress is the [Edge](/architecture/edge/) control plane. The reverse proxy is a replaceable
adapter that receives compiled output, never the source of truth.

- **Traefik** is the shipped adapter. Placement changes routes constantly, and
  Traefik reloads dynamic configuration without dropping traffic and has health
  checks, weighted balancing, TCP/UDP entrypoints and metrics. Zelavis compiles
  its canonical routes to Traefik's dynamic configuration.
- **Caddy** is a good candidate for a lighter adapter on small installs. It exists
  today only as a conformance fixture proving the Edge contract fits a second
  proxy. Certificates are managed by Zelavis's own controller, so Caddy's
  built-in automatic TLS is not needed.
- **Inside a Project**, the WordPress recipe runs its own nginx and PHP-FPM on a
  private port. That is the application's web server. It is a different job from
  Edge and is not exposed publicly.
- **In development** (`pnpm dev`) there is no proxy: the runtime serves the
  dashboard and API directly.
