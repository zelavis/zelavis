---
layout: docs
title: "Advanced Architecture"
description: "Deep technical guide to Zelavis internals: process boundaries, live engine handover, multi-model sharded storage, isolation backends, Fabric authority, and zero-downtime scaling to multi-node HA."
---

# Advanced Architecture

This category documents how Zelavis works underneath the API and dashboard:
every process boundary, lock, handover state transition, storage engine
invariant, isolation driver, Fabric authority record, and the complete
zero-downtime path from a single server to a multi-node high-availability
deployment.

Whereas [Architecture](/architecture/) introduces individual platform concepts,
**Advanced Architecture** explains how the subsystems interlock at runtime,
where authority begins and ends, what fails closed, and what is proven today
versus pending hardware qualification or on the roadmap.

## System Topology at a Glance

```text
Internet / Clients
  │
  ▼
[Optional L4 Public IP Failover: Cloud L4 LB / Floating IP + Keepalived / Anycast]
  │   (Required only in Stage 3 multi-node HA to keep one public IP reachable across host loss)
  ▼
[Zelavis Edge — zelavis-traefik.service (independently supervised)]
  │   Watches materialized dynamic provider files; terminates TLS; forwards to Platform / Project gateways
  ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Persistent Platform Host (zelavis.service — unprivileged)                    │
│  • Owns public/management HTTP listeners, preview listeners, admission queue │
│  • Runs the single Effect v4 Handover State Machine (updates & live HA move) │
│  • Speaks over node-local runtime-control.sock (root/owner-only)             │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ Replaceable Platform Engine (exact pinned release + private Node)      │  │
│  │  • Platform Fabric (Nodes, placement { owner, epoch }, routing, policy)│  │
│  │  • Zelavis Auth & Access Control (principals, grants, sealed secrets)  │  │
│  │  • System Store (system/zelavis.sqlite), identity-database, services   │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└───────────────┬─────────────────────────────────────────┬────────────────────┘
                │ Signed, single-use Ed25519 commands     │ Pinned-CA HTTPS (worker fleet)
                ▼                                         ▼
┌──────────────────────────────────────┐  ┌────────────────────────────────────┐
│ Local Agents (separately supervised) │  │ Remote Worker Nodes                │
│  • zelavis-agent.service (Projects)  │  │  • zelavis-agent.service           │
│  • zelavis-host-agent.service (root) │  │  • Optional root operation Agent   │
│    cgroup v2 Delegate=yes, manifests │  │  • Durable high-water mark/replay  │
└───────────────┬──────────────────────┘  └───────────────┬────────────────────┘
                │                                         │
                ▼                                         ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Isolated Project Workloads                                                   │
│  • microvm (Firecracker + Jailer + vsock, no outbound NIC)                   │
│  • hardened-os (systemd 257+ namespaces, seccomp, cgroup v2)                 │
│  • container (opt-in digest-pinned Docker Engine 28+, read-only root)        │
│  • process (trusted operational isolation)                                   │
│                                                                              │
│  Native Zelavis Apps run their own Persistent Project Host + App Data Fabric │
│  (event-sourced multi-model store on SQLite or RocksDB, physically sharded   │
│  from creation, with optional remote shards, replicas, or standby leases)    │
└──────────────────────────────────────────────────────────────────────────────┘
```

## Deep-Dive Guides

1. **[Process Model and Live Handover](/advanced-architecture/system-internals/)** —
   Linux systemd unit boundaries, root-versus-unprivileged separation, the
   persistent-host / replaceable-engine split, the complete Effect v4 handover
   state machine, nonce-bound inventory commits, master-secret custody, and
   release integrity verification.
2. **[Multi-Model Sharded Database](/advanced-architecture/data-and-storage/)** —
   How `zelavis/db` projects one append-only event log into document, column,
   measure, and graph lenses across SQLite and RocksDB, local physical sharding
   from creation, Tenant subdivision, remote shards and read budgets,
   lease-guarded writer failover, and exact-layout migrations.
3. **[Storage Engine Abstraction](/advanced-architecture/storage-abstraction/)** —
   The `KvEngine` / `KvReader` ordered binary KV contract, durability and
   read-budget invariants, `exclusiveKvEngine` group commit, `ZelavisSystemStore`,
   and the exact architectural audit for adding future storage engines cleanly.
4. **[Fabric, Isolation, and Traffic](/advanced-architecture/isolation-and-fabric/)** —
   Platform Fabric vs App Data Fabric authority, pinned-CA worker enrollment,
   Firecracker / Hardened Linux / Docker / process isolation mechanics, Edge
   and Project Gateway request handling, and stateless HTTP pool quorum
   failover.
5. **[Zero-Downtime Scaling and HA](/advanced-architecture/scaling-and-ha-progression/)** —
   The full `1 -> 2 -> 3` progression from a single server to a worker fleet to
   full multi-node high availability, including why Layer-4 IP failover complements
   Fabric and how `zelavis ha cutover` moves a live Platform onto DRBD 9 without
   dropping HTTP requests or restarting Projects.

## Architectural Design Invariants

Every subsystem in Zelavis follows five non-negotiable rules:

- **One authority per boundary.** Platform Fabric owns physical Nodes and
  Project placement (`{ owner, epoch }`). App Data Fabric owns Tenant shard
  routing inside a Project and asks the Platform for capacity. Proxies and
  supervisors carry out committed decisions; they never invent placement.
- **One handover algorithm.** Platform updates, native App engine upgrades,
  managed-app integration updates, and live Platform HA storage cutovers all
  run through the same Effect v4 handover state machine (`pause -> drain ->
  qualify -> deactivate -> optional pre-activation work -> activate -> probe ->
  commit -> ready`).
- **Explicit fencing over optimism.** Every placement, writer lease, remote
  shard token, HTTP coordinator epoch, and handover generation is strictly
  monotonic. Stale owners are fenced before new writers open mutable storage.
- **No runtime backward compatibility.** Running engines read and write only
  the current format; past formats live exclusively in isolated, verified
  upgrade paths and layout migrations.
- **No hidden single-node assumptions.** Official Apps are locally physically
  sharded from creation, event logs carry deterministic commit order and
  idempotency receipts, and node-local custody (sockets, Agent identities,
  Project disks) is strictly separated from replicable Platform state.

## Implementation Status vs Roadmap

Zelavis keeps a strict line between shipped capabilities, hardware-lab
qualification items, and roadmap direction:

| Area | Current status |
|---|---|
| Persistent host + live zero-downtime Platform & native App engine handover | Shipped and verified in root tests and Linux systemd qualification suites. |
| Live zero-downtime `2 -> 3` Platform HA storage cutover (`zelavis ha cutover`) | Shipped and verified under continuous HTTP traffic with automatic lossless rollback (`packages/zelavis/test/platform-ha-cutover.test.mjs`). |
| Multi-model sharded database (`zelavis/db`, SQLite & RocksDB, remote shards, durability replicas, Tenant division, layout migrations) | Shipped and verified across unit, layout-migration, and container shard-partition suites. |
| Lease-guarded App writer failover & stateless HTTP pool quorum (SQLite witness and 3-voter mTLS etcd) | Shipped and verified in container regression gates and multi-VM rehearsals; independent multi-host Linux hardware-lab drills remain pending (`ZELAVIS_LAB_FILE`). |
| Firecracker `microvm`, Hardened Linux `hardened-os`, and opt-in Docker `container` isolation | Shipped and qualified on native Linux KVM (`microvm`) and Debian Linux (`hardened-os`, `container`). |
| 3-node DRBD 9 + Pacemaker/STONITH power-loss matrix & external-observer public HTTPS sustained-load drills | Templates, preflight guards, and live cutover shipped; independent 3-host Linux hardware-lab qualification remains experimental/pending (`distribution/ha/platform/`). |
| Project planning (issues, tickets, roadmaps, cycles) & real-time multiplayer collaboration (presence, shared editing, comments) | **Roadmap only** — committed product direction, not yet implemented. |

## Related

- [Architecture Overview](/architecture/)
- [Updating Without Downtime](/architecture/updates/)
- [Fabric and Placement](/architecture/fabric/)
- [Project Isolation and Traffic](/architecture/isolation/)
