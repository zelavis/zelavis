---
layout: docs
title: "Execution Backends and Traffic"
description: "How Project workloads run, how traffic reaches them, and where Docker and Kubernetes fit."
---

# Execution Backends and Traffic

Three questions are easy to blur, and Zelavis keeps them apart: **what runs the
workload** (an execution backend), **who decides where it runs** (the
[Fabric](/architecture/fabric/)), and **how traffic gets to it** ([Edge](/architecture/edge/)).

## Execution backends

A Project runs through a backend that an Agent executes locally. Backends declare
what they can do and Zelavis matches that against what a recipe requires
(`zelavis.project.isolation`). A backend is never a competing scheduler.

| Backend | State |
|---|---|
| Zelavis Native | Standard `process` execution and optional Hardened Linux or Firecracker execution for the bundled Zelavis App on a qualified single-node system installation. |
| Docker | Contract and detection exist. There is no Project driver yet. |
| Podman, Incus, nspawn | Planned. Each is its own backend behind the same contract. |

All backends live behind `packages/zelavis/src/backends`, not as special cases in
the Platform or the Node adapter. Signed authority, leases, audit and reconciliation
belong to the shared Agent, never to a per-backend command runner.

### Native isolation modes

Firecracker is not a separate backend. It is the strongest of the Native
backend's isolation modes, offered only where the host supports it:

| Mode | Boundary | Offered when |
|---|---|---|
| `process` | Host process execution for trusted code | Always |
| `hardened-os` | Per-Project UID/GID, namespaces, seccomp, cgroup v2 (shared kernel) | Linux with systemd 257 or newer, cgroup v2, seccomp and the root host-operation Agent |
| `microvm` | Firecracker guest under Jailer's chroot with default seccomp filters | Linux KVM, a root host-operation Agent, and an exact guest profile |

Automatic isolation prefers `microvm` for new bundled Zelavis Apps that match
the installed guest profile. On a qualified Linux host, compatible new Apps
fall back to `hardened-os`; otherwise the default is `process`. Other recipes
and explicit engine version selections use `process` under automatic policy.
A supported mode can be
selected for new Projects through Server → Deployment backends or
`zelavis backends isolation native <mode>`. Choose `auto` to restore automatic selection.

Each Project keeps its stored mode unless an operator opts it into a migration.
A microVM Project refuses to start
when its guest release or host support is unavailable. The driver uses a dedicated
persistent disk, a private vsock Gateway connection, and local placement. The guest
has no network interface for outbound connections. Live Platform handover for
running microVM Projects is unavailable.

### Run a new Project in Hardened Linux

Automatic isolation selects Hardened Linux on a qualified single-node system
installation when the App cannot use Firecracker. To select it explicitly,
choose **Hardened Linux sandbox** under Server → Deployment backends or run
`zelavis backends isolation native hardened-os`. This selects the mode for new
Projects. It supports the bundled Zelavis App and local data.

The root Agent launches the App under systemd with a separate non-root
identity, private PID, IPC, UTS, mount and network namespaces, read-only engine
files and seccomp. The Platform uses private local sockets for management and
HTTP ingress. The App has loopback inside its sandbox and no outbound network
access. It shares the VPS kernel and requires no nested virtualization.

Each sandbox has persistent data and cgroup v2 CPU, memory and process limits.
Persistent disk quotas, remote placement, and migration from another isolation
mode are unavailable for Hardened Linux Projects.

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

## Native recipes and container recipes

The plan is two ways to build a recipe, over one contract:

- A **native recipe** ships a runtime that provisions and supervises processes
  itself (see [Recipe Runtimes](/architecture/recipe-runtimes/)). It is fast, needs no
  container daemon and works on a laptop. The cost is that someone maintains the
  provisioning code for each app. This suits a few flagship apps.
- A **container recipe** would name an image (by digest), ports, volumes and
  environment, and be run by the Docker backend. Most third-party apps already
  publish maintained images, so a recipe becomes a small manifest. The backend
  would enforce the safety rules (no privileged mode, no host networking, no
  socket mounts, pinned digests) once, for every recipe.

Both would look identical to the dashboard, the marketplace and the allow-list,
which could pin image digests the way it pins npm integrity. Container recipes are
a plan, not a shipped feature.

## Kubernetes and Swarm

Zelavis does not use either as its core. The Fabric already is the scheduler and
placement authority, and a second scheduler underneath would decide the same
question twice. Kubernetes could later be one more backend, treated as capacity
the Fabric places onto, for installations that already run a cluster. Swarm has
no role.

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
