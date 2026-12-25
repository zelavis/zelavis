---
layout: docs
title: "Zero-Downtime Scaling and HA"
description: "How to start on one Zelavis server and scale seamlessly through Stage 1 (single host), Stage 2 (worker fleet), and Stage 3 (full multi-node HA) without downtime, including live Platform storage cutover."
---

# Zero-Downtime Scaling and HA

Zelavis is designed so you never have to over-provision a cluster on day one or
rebuild your deployment from scratch when traffic and uptime requirements grow.
You can move through three clear architectural stages **without dropping HTTP
requests or restarting running workloads**:

| Stage | Topology | What survives a server loss? | Upgrade transition |
|---|---|---|---|
| **Stage 1: Single Server** | 1 Linux host running Traefik + Platform + local Agents/Projects. | Single host (backups & live zero-downtime software updates supported). | Baseline installation. |
| **Stage 2: Entry + Worker Fleet** | 1 Platform/entry host + N enrolled worker Nodes. | Worker loss (Fabric replaces worker slots/workloads on healthy workers). Platform host is still a single point of failure. | **`1 -> 2` is zero-downtime:** enroll workers live and place workloads/shards. |
| **Stage 3: Full Multi-Node HA** | 3-node Platform HA (DRBD 9 + Pacemaker/STONITH) + redundant HTTPS ingresses behind L4 IP failover + optional lease-guarded App writers & worker fleet. | Any single server loss (ingress, coordinator, worker, or active Platform node). | **`2 -> 3` is zero-downtime:** add L4 entry layer + run `zelavis ha cutover` + adopt in Pacemaker. |

---

## Stage 1: Single Server

A fresh system installation puts every subsystem on one Linux server:

```text
DNS A/AAAA -> Server 1 Public IP
                └─ zelavis-traefik.service (TLS + routing)
                     └─ zelavis.service (Persistent Platform Host + Engine)
                          ├─ zelavis-agent.service (local Projects & local sharded DBs)
                          └─ zelavis-host-agent.service (Firecracker / Hardened Linux)
```

Even on one server, your native Zelavis Apps are already physically sharded
locally across multiple SQLite files, updates run live without dropping HTTP
connections through the persistent host handover, and `zelavis-agent.service`
supervises Projects independently of Platform engine replacements.

---

## Stage 2: Entry Server + Worker Fleet (`1 -> 2`, Zero Downtime)

When compute, memory, or storage outgrows Server 1, add worker servers while
Server 1 stays live and uninterrupted:

1. **Enable the enrollment listener** on Server 1 (`--enrollment-port 8444`)
   and generate a single-use enrollment token (`zelavis nodes enroll-token
   worker-1`).
2. **Join each worker** with `zelavis worker join --platform-url ... --node-id
   worker-1 --enrollment-token ... --platform-fingerprint ...`. Each worker
   establishes pinned-CA TLS identity and registers in Platform Fabric with
   zero disruption to existing traffic on Server 1.
3. **Scale workloads outward:**
   - Enable `projects.remoteDispatch` to place new or migrated Projects on
     workers.
   - Set Project shard allocations (`zelavis shard-placement set-allocation`)
     and place remote shards (`zelavis shards place`) — Tenants relocate online
     (copy → fenced catch-up → atomic route switch).
   - Attach off-node durability replicas to critical shards.
   - Spread stateless HTTP pool slots across workers while Server 1 acts as
     coordinator.

At Stage 2, Server 1's Projects and databases never restart during expansion.
However, Server 1 itself still hosts the single public entry IP and the single
local copy of the Platform System Store.

---

## Stage 3: Full Multi-Node HA (`2 -> 3`, Zero Downtime)

Moving from Stage 2 to Stage 3 removes both remaining single points of failure
without stopping the running Platform or its Projects:

1. **Public IP survival** (Layer-4 IP failover in front of Fabric ingresses).
2. **Platform state survival** (live zero-downtime storage cutover onto DRBD 9
   + zero-restart Pacemaker adoption).
3. **Workload writer & HTTP ingress survival** (lease-guarded App writers and
   3-voter mTLS etcd HTTP quorum).

### Why a Layer-4 Public IP Entry Layer Complements Zelavis Fabric

A common question is: *"If Zelavis Fabric already routes traffic and manages
quorum, why do I still need a cloud Load Balancer, Floating IP, or Anycast in
front of a multi-node cluster?"*

The answer is the boundary between **Layer 7 (application routing)** and
**Layer 3/4 (IP reachability on the internet)**:

- **What Zelavis Fabric & Edge own:** TLS certificates, HTTP host/path routing,
  authority stripping, epoch-fenced placement, linearizable quorum checks, and
  private `204`/`503` readiness probes.
- **What only the network layer owns:** Advertising **one public IP address**
  and moving packets away from a dead server when that server loses power. If
  your DNS points directly at Server 1's static IP and Server 1's power supply
  dies, no software running on Server 1 can answer packets or redirect clients
  to Server 2.

Zelavis deliberately stays provider-neutral and does **not** lock you into one
vendor's load balancer. You have three standard Layer-4 options in front of
your three Zelavis HTTPS ingresses (all using **TCP passthrough** so Zelavis
keeps full TLS termination and epoch fencing):

1. **Managed L4 TCP-passthrough load balancer** (for example Hetzner, DigitalOcean,
   AWS NLB, or GCP TCP LB) health-checking each ingress's private HTTPS
   readiness probe (`204` on active quorum owner, `503` otherwise) with
   `retries 0`.
2. **Provider Floating / Reserved IP + Keepalived (VRRP)** on self-managed
   Linux nodes (reassigns the public IP to a surviving node on host loss).
3. **BGP Anycast** on bare-metal or multi-POP networks where you control routing.

**Zero-downtime transition into Layer 4:** Provision the L4 entry point
pointing at Server 1 (and your new ingress nodes), verify HTTPS end-to-end,
then update DNS `A`/`AAAA` records to the L4 IP (lowering TTL ahead of time).
Both the old direct IP and the new L4 IP reach the live cluster simultaneously
during DNS propagation, so clients experience zero dropped requests.

---

### Live Platform Storage Cutover (`zelavis ha cutover`)

Historically, converting a standalone Platform into a DRBD 9 + Pacemaker HA
Platform required stopping `zelavis.service`, copying `/var/lib/zelavis` onto
the DRBD mount offline, and starting the service back up.

Zelavis eliminates that downtime with **`zelavis ha cutover`** (a host-local
privileged CLI command with no HTTP endpoint), built directly on top of the
persistent host's single Effect v4 handover state machine:

```text
Node 1 (Running Standalone Platform on local /var/lib/zelavis)
  │
  │  Prerequisites:
  │   • 3-node DRBD 9 + Pacemaker/Corosync + STONITH cluster prepared
  │   • Pacemaker in maintenance-mode=true
  │   • DRBD 9 Primary mounted on Node 1 at /mnt/zelavis-ha-platform
  │   • Identical /opt/zelavis/releases/<ver> and /etc/zelavis/master.key on all 3 nodes
  │
  ▼
Step 1 — Dry Run & Validation (`zelavis ha cutover --target /mnt/zelavis-ha-platform --dry-run`)
  • Verifies source and target are distinct, non-nested regular directories (no symlinks)
  • Verifies target has no conflicting .zelavis-ha-installation-id
  • Confirms persistent Platform host is alive on node-local runtime-control.sock
  │
  ▼
Step 2 — Stage 1: Online Pre-Sync (Zero impact on live traffic)
  • Copies cold bulk directories (`services/`, `backups/`) to target mount
    while the active Platform engine continues serving at full speed
  │
  ▼
Step 3 — Stage 2: Paused-Admission Atomic Transfer (inside Handover `beforeActivate`)
  • Persistent host pauses HTTP admission into bounded FIFO queue (no TCP drops)
  • Drains in-flight requests cleanly and closes old engine's writable storage handles
  • Copies Platform metadata `system/zelavis.sqlite` via `VACUUM INTO` (clean checkpointed snapshot)
  • Runs `PRAGMA quick_check` and verifies exact record-count parity against source
  • Engine-agnostically syncs closed `identity-database/` and `services-database/`
    (compatible with both SQLite and RocksDB shard layouts), plus `services/`,
    `backups/`, `enrollment-tls/`, `runtime-custody.json`, and `.zelavis-ha-installation-id`
  • Strictly EXCLUDES node-local paths (`agent/`, `projects/`, `shards/`,
    `agent/storage-engines/rocksdb/`, `runtime-agent/`, `runtime-engines/`,
    `runtime-control.sock`, handover journals, lockfiles)
  • Leaves original local source directory completely untouched
  │
  ▼
Step 4 — Stage 3: Live Engine Activation & Nonce-Bound Inventory Commit
  • Activates candidate engine pointing `dataDirectory` at /mnt/zelavis-ha-platform
    while keeping `controlDirectory` at node-local /var/lib/zelavis
  • Runs readiness probe proving live Project custody & addresses
  • Host-local driver commits `installation.json`, `runtime.json`, and `zelavis.env`
    and sends the matching commit nonce over `runtime-control.sock`
  • Persistent host resumes admission and drains queued HTTP requests onto the HA mount
  │
  ▼
Step 5 — Zero-Restart Pacemaker Adoption
  • `systemctl disable zelavis.service`
  • Install `zelavis-platform-ha-guard.conf` + `systemctl daemon-reload`
  • `crm configure property maintenance-mode=false`
  • Pacemaker probes `systemd:zelavis.service`, sees `active`, and adopts the
    running service with zero restart and zero dropped connections
```

#### Exact Commands on Node 1

```bash
# 1. Dry-run verification (no writes)
sudo zelavis ha cutover --target /mnt/zelavis-ha-platform --dry-run

# 2. Execute live cutover (use --installation-id <id> to pin a specific HA ID)
sudo zelavis ha cutover --target /mnt/zelavis-ha-platform

# 3. Hand lifecycle supervision to Pacemaker without restarting zelavis.service
sudo systemctl disable zelavis.service
sudo install -D -m 0644 distribution/ha/platform/zelavis-platform-ha-guard.conf \
  /etc/systemd/system/zelavis.service.d/ha-guard.conf
sudo systemctl daemon-reload

# 4. Exit Pacemaker maintenance mode to adopt the live service
sudo crm configure property maintenance-mode=false
```

#### Automatic Lossless Rollback

If **any** step fails — mount error, `VACUUM INTO` or `PRAGMA quick_check`
failure, record-count mismatch, candidate readiness failure, or rejected
inventory commit — the persistent host:

1. Fences and stops the candidate engine.
2. Clears the pending cutover target in `onRollback`.
3. Restores the previous engine at a fresh monotonic generation against the
   **untouched** local source directory.
4. Resumes the queued HTTP requests with zero dropped connections.

Because the original local source directory is never deleted or mutated during
cutover, Node 1 retains a complete pre-cutover fallback copy until you
explicitly clean it up after verifying HA failover.

---

### Writable Path Ownership Map (Stage 3 HA)

Never co-locate unmanaged local writers on the replicated DRBD 9 volume. Every
writable path has one explicit home:

| Path | Owning Process | Placement | Notes |
|---|---|---|---|
| `<ha-data>/system/zelavis.sqlite` (`-wal`, `-shm`) | Platform Engine | **Replicated (DRBD 9)** | System Store: Auth, Projects, writer leases, placement records, secrets, master key fingerprint. |
| `<ha-data>/identity-database/shards/*` | Platform Engine | **Replicated (DRBD 9)** | Platform users' private Auth database. |
| `<ha-data>/services-database/shards/*` | Platform Engine | **Replicated (DRBD 9)** | Platform services private database. |
| `<ha-data>/services/*`, `<ha-data>/backups/*`, `<ha-data>/enrollment-tls/*` | Platform Engine | **Replicated (DRBD 9)** | Acquired service bundles, Platform backup manifests, enrollment TLS material. |
| `<ha-data>/runtime-custody.json`, `.zelavis-ha-installation-id`, `.platform.lock` | Platform / HA Preflight | **Replicated (DRBD 9)** | Custody metadata, HA installation guard marker, single-writer lock. |
| `<config>/master.key` (mode `0600`) | Operator custody (read-only) | **Provisioned identically on all 3 nodes** | Outside `<ha-data>`. Verified against fingerprint at startup. |
| `/opt/zelavis/releases/<version>/` | Operator / Installer | **Provisioned identically on all 3 nodes** | Exact pinned release tree and private Node binary. |
| `<local-control>/runtime-control.sock`, `runtime-handover.json` | Persistent Platform Host | **Node-local** | Must stay off DRBD; bound via `controlDirectory`. |
| `<agent-data>/system/zelavis.sqlite`, `agent-operations/*`, Agent TLS keys, replay state | Node Agent / Host Operation Agent | **Node-local** | Physical host identity and replay protection must never be replicated. |
| `<agent-data>/projects/*`, `<agent-data>/shards/*`, `<agent-data>/agent/storage-engines/rocksdb/*` | Node Agent / Project Hosts | **Node-local** | Project disks (SQLite or RocksDB), remote shard files, on-demand RocksDB prebuilds, and runtime locks stay with their owning Node. |

---

### Completing HA for Workloads (Data Writers & Stateless HTTP)

Once the Platform control plane is running on Stage 3 HA:

- **Stateful native Apps:** Enable lease-guarded writer failover
  (`ZELAVIS_PROJECT_LEASES_*`) with a designated standby Node so App writer
  loss promotes automatically at `acknowledgedHead` with `lostPositions === 0`.
- **Stateless HTTP Projects:** Deploy the 3-voter mTLS etcd quorum ingress
  (`createReplicatedHttpPoolWitness`) across the three ingress nodes behind the
  Layer-4 TCP-passthrough entry layer.

---

## Verification and Qualification Boundary

Zelavis distinguishes clearly between what is proven in automated local/CI
suites today and what requires independent multi-host Linux hardware labs:

- **Proven in automated tests today:**
  - `packages/zelavis/test/platform-ha-cutover.test.mjs`: Proves live
    zero-downtime Platform storage cutover under continuous HTTP traffic
    (zero dropped requests, post-cutover writes land exclusively on the target
    mount while the source stays frozen, node-local directories excluded,
    owner authentication preserved), proves automatic lossless rollback on a
    rejected inventory commit with zero dropped HTTP requests, and proves target
    safety validation (refuses nested, identical, symlink, and foreign-ID
    targets).
  - `pnpm run release:qualify:failover`: Proves lease-guarded writer failover
    across `kill`, `partition`, `project` (`TENANTS=100`), and
    `unacknowledged-tail` scenarios (`0` lost acknowledged writes, `0` writer
    overlap).
  - `distribution/test/*.test.mjs` and Linux preflight rehearsals: Prove HA
    systemd/Pacemaker templates, `zelavis-ha-preflight.sh` mount/ID/store/key
    guards, CAS races, delayed old-owner reply fencing, private `204`/`503`
    readiness probes, and minority quorum refusal.
- **Requires independent multi-host Linux hardware lab (`ZELAVIS_LAB_FILE`):**
  - Live three-node DRBD 9 + Pacemaker/STONITH power-loss failover matrix
    (`distribution/scripts/qualify-platform-ha.mjs --run-disposable`).
  - Live multi-host Agent network partitions and combined Platform outage
    (`distribution/scripts/qualify-writer-hosts.mjs --run-disposable`).
  - Public HTTPS external-observer sustained-load trials across independent
    failure domains (`distribution/scripts/qualify-public-ingress.mjs
    --run-disposable`).

Until those independent multi-host hardware drills are executed and recorded
for a target release, the DRBD 9 + Pacemaker Platform HA profile remains
marked **experimental, opt-in** in `distribution/ha/platform/README.md`.

## Related

- [Process Model and Live Handover](/advanced-architecture/system-internals/)
- [Multi-Model Sharded Database](/advanced-architecture/data-and-storage/)
- [Fabric, Isolation, and Traffic](/advanced-architecture/isolation-and-fabric/)
- [CLI Reference (`zelavis ha cutover`)](/cli/)
