---
layout: docs
title: "Fabric, Isolation, and Traffic"
description: "How Platform Fabric, App Data Fabric, worker Node enrollment, Firecracker/Hardened Linux/Docker isolation, Zelavis Edge, and stateless HTTP quorum work together."
---

# Fabric, Isolation, and Traffic

Zelavis separates **placement authority**, **host execution**, **workload
isolation**, and **network ingress** into distinct layers with explicit
cryptographic and epoch boundaries between them.

## Two Fabrics, One Authority Hierarchy

```text
Platform Fabric (privileged control plane)
  • Owns physical Nodes, capacity inventory, fleet policy, and Project placement { owner, epoch }
  • Dispatches signed, single-use commands to local and remote Node Agents
  • Never lets a Node Agent or proxy invent placement
        │
        ▼ (allocates Node capacity & issues epoch-fenced grants)
App Data Fabric (scoped inside each native Zelavis App)
  • Maps Tenant IDs -> virtual shard ranges -> local or Platform-granted remote shards
  • Handles Tenant relocation and subdivision
  • Cannot pick physical Nodes or inspect other Projects
```

A placement decision is authoritative only once committed via compare-and-set
in the System Store as `{ owner, epoch }`. Every local or remote Node Agent
runs a **lease supervisor** that verifies the committed placement before
launching a workload and stops the workload when its lease expires or its epoch
is superseded.

## Worker Node Enrollment and Remote Dispatch

Adding remote machines to a Platform follows a zero-trust, pinned-CA enrollment
model:

1. The Platform opens a narrow HTTPS enrollment listener (`--enrollment-port`,
   self-signed certificate pinned by SHA-256 fingerprint) and issues a
   single-use enrollment token (`zelavis nodes enroll-token <node-id>`).
2. On the joining server, `zelavis worker join` generates the worker Agent's
   own keypair and TLS certificate locally, verifies the Platform's pinned
   fingerprint or CA, enrolls over HTTPS, and writes the worker's trust bundle.
3. Running worker Agents automatically refresh the Platform's public trust keys
   daily over the same pinned connection.
4. When Platform Fabric starts a Project on a remote worker, it signs
   destination-bound, single-use authority plus a short-lived placement grant.
   The worker Agent checks both against its **durable high-water mark and
   replay store**, fences any earlier owner before accepting a newer epoch,
   downloads and digest-verifies the frozen snapshot/recipe, and starts the
   Project locally.

## Workload Isolation Backends

Zelavis Isolation evaluates server policy (`zelavis isolation minimum
auto|hardened-os|microvm`), Project recipe requirements, and live host
capabilities before admitting a Project. If no mode satisfies policy, admission
fails closed before reserving an identifier.

| Mode | Security Boundary | Host Prerequisites | Networking & Storage |
|---|---|---|---|
| **`microvm`** | Firecracker microVM inside Jailer `chroot` with default seccomp filters (separate guest kernel). | Linux KVM (`/dev/kvm`), root `zelavis-host-agent.service`, exact verified guest profile (auto-prepared on Ubuntu 24.04 `x86_64` KVM during install/update). | Dedicated persistent disk; private `vsock` Gateway connection; **no network interface** for outbound traffic. Never falls back silently to weaker modes. |
| **`hardened-os`** | Per-Project non-root UID/GID, private PID/IPC/UTS/mount/network namespaces, read-only engine files, seccomp, cgroup v2 CPU/memory/PID limits (shared host kernel). | Linux with systemd 257+, cgroup v2, seccomp, root `zelavis-host-agent.service`. | Private local sockets for management and HTTP ingress; loopback only inside sandbox; no outbound network access. |
| **`container`** | Opt-in Docker OCI runtime, digest-pinned local image, UID/GID 65532, read-only root, all capabilities dropped, no privilege escalation, bounded CPU/memory/tasks. | Docker Engine 28+ + cgroup v2 + seccomp + explicit `zelavis isolation docker on`. | Loopback default; optional controlled outbound bridge. Fabric retains placement and lifecycle control (no Swarm/Compose scheduling). |
| **`process`** | Standard host OS process supervised by `zelavis-agent.service`. | Any supported Node host. | Operational isolation for trusted code; not a hostile-code sandbox. |

Existing process-mode native Apps on qualified Linux KVM hosts can opt into
scheduled maintenance-window migration to `microvm` (`zelavis projects
set-firecracker-migration`), which observes hourly traffic patterns, picks the
quietest approved UTC hour, transfers and verifies the data disk and sealing
key, and cuts over atomically.

## Traffic Routing: Edge and Project Gateway

Every HTTP request passes through explicit authority boundaries so customer
code can never inherit Platform privileges:

```text
Client HTTPS
  │
  ▼
Zelavis Edge (zelavis-traefik.service)
  • Matches verified domain bindings and canonical /zelavis/* control routes
  • Never holds System Store credentials or Project secrets
  ▼
Persistent Platform Host / Project Gateway
  • Strips all Platform authority headers and protected cookies before forwarding to customer runtimes
  • Reserves Platform control paths
  • Preserves visitor Host headers, redirects, and site cookies across live engine handovers
  • Keeps Gateway replay history across App engine replacements
  ▼
Isolated Project Workload (local socket / vsock / private pinned HTTPS on worker)
```

For managed third-party apps (such as WordPress), visitor traffic flows
directly to the app's own web server while Gateway authority is sent only to
the Project's private Zelavis integration worker. Upgrading a managed app's
recipe replaces only that integration worker through the persistent host
handover without restarting the third-party app or interrupting visitors.

## Stateless HTTP Pools and Quorum Failover

Stateless HTTP modules (`hardened-os`) and digest-pinned Docker images
(`container`) can run multi-slot pools across the coordinator and enrolled
workers, and can optionally add a **second coordinator** for automated HTTP
failover:

| Authority Mode | Topology | Quorum & Failure Behavior |
|---|---|---|
| **Single SQLite witness** (`createHttpPoolWitness`) | 2 coordinators + 1 dedicated witness host (60 s lease, 20 s renewal). | Survives coordinator or worker loss. Witness is a single point of availability until its disk returns. |
| **Replicated 3-voter etcd quorum** (`createReplicatedHttpPoolWitness`) | 3 independent Linux hosts, each running 1 mTLS etcd voter + 1 HTTPS ingress; 2 hosts also run coordinators (3000 ms default lease). | Survives loss of **any single host** (coordinator, voter, or ingress). Requires 2 of 3 voters to grant ownership or return a response. |

### Epoch Fencing on Every Request

In replicated quorum mode, **every ingress performs two linearizable etcd
reads per request**:

1. **Before forwarding** to the active coordinator: confirms a live lease
   marker exists and records the active ownership epoch.
2. **Before returning the buffered response** to the client: re-verifies that
   the epoch has not changed and the lease marker is still live.

If quorum is lost or the epoch advanced mid-request, the ingress refuses the
response rather than risking stale output from a deposed coordinator. Each
ingress exposes a separate private HTTPS readiness probe that returns HTTP
`204` only when `witness.current()` confirms an active quorum owner and `503`
on any uncertainty — allowing an upstream Layer-4 load balancer to route around
failed or partitioned ingresses without relying on misleading TCP-only checks.

## Related

- [Fabric and Placement](/architecture/fabric/)
- [Project Isolation and Traffic](/architecture/isolation/)
- [Zelavis Edge](/architecture/edge/)
- [Node Enrollment](/architecture/node-enrollment/)
- [Zero-Downtime Scaling and HA](/advanced-architecture/scaling-and-ha-progression/)
