# Zelavis Platform HA Profile (Optional, Operator-Managed Linux)

This folder contains the **experimental, opt-in** Linux high-availability profile
for keeping a single active Zelavis Platform writable across a single host loss.
Single-node installations remain unchanged and do not install or depend on DRBD,
Pacemaker, or Corosync.

## Architecture and Safety Rules

- **Three diskful Linux nodes** running **DRBD 9** (`protocol C`,
  `allow-two-primaries no`, `quorum majority`, `on-no-quorum io-error`,
  `quorum-minimum-redundancy 2`, `disk-flushes yes`, `md-flushes yes`,
  `disk-barrier yes`, `fencing resource-and-stonith`).
- **Pacemaker + Corosync** with mandatory independent out-of-band STONITH power
  fencing per host (`stonith-enabled=true`, `no-quorum-policy=stop`,
  `resource-stickiness=1000` so returning nodes resync as standby without
  automatic failback).
- **Local auto-start disabled** (`systemctl disable zelavis.service` on all
  nodes) and `zelavis-platform-ha-guard.conf` installed so `zelavis.service`
  refuses to start before opening SQLite if the volume is unmounted, empty,
  belongs to a different installation ID, or lacks its matching master secret.
- **Fabric keeps Project authority.** Pacemaker manages only the single active
  Platform host service and its replicated metadata volume. It never schedules
  Projects or promotes ordinary shard copies.

## Writable Path Ownership Map

Every process with write access must be accounted for before enabling HA. Never
co-locate unmanaged local writers on the replicated volume.

| Path | Owning process | Placement | Notes |
|---|---|---|---|
| `<data>/system/zelavis.sqlite` (`-wal`, `-shm`) | Platform (`nodeAdapter`) | Replicated (DRBD) | System Store: auth sessions/principals, Projects, writer leases (`zelavis.db.writer-leases`), placement (`fabric.project-ownership.v1`), service secrets, master secret fingerprint. |
| `<data>/identity-database/shards/*` | Platform (`openNodeDatabase`) | Replicated (DRBD) | Platform users' private Auth database and scheduled backups host. |
| `<data>/services-database/shards/*` | Platform (`openNodeDatabase`) | Replicated (DRBD) | Platform services database; refuses startup after interrupted restore. |
| `<data>/backups/*` | Platform (`platformBackups`) | Replicated (DRBD) | Scheduled Platform backup manifests and local run history. |
| `<data>/services/*` | Platform (`servicePackages`) | Replicated (DRBD) | Content-addressed acquired service bundles. |
| `<data>/.zelavis-ha-installation-id` | Operator / HA preflight | Replicated (DRBD) | Non-empty installation marker checked before `zelavis.service` starts. |
| `<data>/.platform.lock`, `.platform-owner.json` | Platform (`acquireLocalDataOwnership`) | Replicated (DRBD) | Single-process ownership guard; kernel-released on process exit. |
| `<config>/master.key` (mode `0600`) | Operator custody (read-only by Platform) | Provisioned identically on all 3 eligible nodes | Outside `<data>`. Verified against `platform/master-secret-fingerprint` at start; never silently regenerated. |
| `/opt/zelavis/releases/<version>/` | Operator / Installer | Provisioned identically on all 3 eligible nodes | Exact pinned release tree and private Node runtime. |
| `<agent-data>/system/zelavis.sqlite` (`--placement-store`) | Node Agent (`cli/agent.ts`) | Node-local | Must point to a node-local path separate from the replicated Platform data directory. |
| `<agent-data>/agent-operations/*`, sockets, replay state, Agent TLS keys | Node Agent / Host Operation Agent | Node-local | Physical host identity, replay nonces, credentials, and UNIX sockets must never be replicated. |
| `<agent-data>/projects/*` | Node Agent / Project hosts | Node-local | Project disks and runtime locks stay with their owning Node; never moved with the Platform volume. |

## Recovery Order

Start order enforced by `pacemaker-platform.crm` (stop runs in exact reverse):

1. Verify quorum and exclusive demotion (planned switchover) or confirmed
   independent STONITH fence (unclean failure).
2. Promote an UpToDate DRBD 9 replica (`ms-drbd-platform:promote`) with at least
   two current disk copies.
3. Mount the replicated filesystem (`p-fs-platform:start`) with barriers enabled.
4. Run `zelavis-ha-preflight.sh` (verify mountpoint, non-empty store,
   installation ID, and master secret custody) and start `zelavis.service`
   (`p-zelavis-platform:start`).
5. Publish the stable private Platform service address (`p-vip-platform:start`).

## Zero-Downtime Live Cutover from Standalone / Worker Fleet (`2 -> 3`)

An existing running standalone or worker-fleet Platform can move onto a mounted
DRBD 9 Primary volume without restarting `zelavis.service`, dropping HTTP
requests, or stopping running Projects.

Prerequisites on Node 1 (the current standalone Platform host):

1. Provision the three-node DRBD 9 + Pacemaker/Corosync cluster with STONITH
   and put Pacemaker in maintenance mode (`crm configure property maintenance-mode=true`).
2. Promote DRBD 9 to Primary on Node 1 and mount the replicated filesystem at
   your target directory (for example `/mnt/zelavis-ha-platform`). Ensure the
   same pinned release under `/opt/zelavis/releases/<version>/` and identical
   `<config>/master.key` (mode `0600`) are provisioned on all three eligible
   nodes.
3. Keep node-local Agent data (`<agent-data>/`), Project disks, UNIX sockets,
   and `runtime-control.sock` on local disk — never on the DRBD mount.

Cutover sequence on Node 1 (host-local root command; no HTTP endpoint exists):

```bash
# 1. Validate target mount, installation ID, and running persistent host
sudo zelavis ha cutover --target /mnt/zelavis-ha-platform --dry-run

# 2. Execute live cutover (online pre-sync -> paused-admission atomic SQLite
#    VACUUM INTO + verification -> live engine activation -> nonce-bound
#    inventory commit of installation.json, runtime.json, and zelavis.env)
sudo zelavis ha cutover --target /mnt/zelavis-ha-platform

# 3. Hand lifecycle control to Pacemaker without restarting zelavis.service
sudo systemctl disable zelavis.service
sudo install -D -m 0644 distribution/ha/platform/zelavis-platform-ha-guard.conf \
  /etc/systemd/system/zelavis.service.d/ha-guard.conf
sudo systemctl daemon-reload

# 4. Exit Pacemaker maintenance mode: Pacemaker probes systemd:zelavis.service,
#    sees it active, and adopts the running Platform without restarting it
sudo crm configure property maintenance-mode=false
```

Safety guarantees of `zelavis ha cutover`:

- **Preserves original local state untouched:** Source data on Node 1 is never
  deleted or modified during cutover.
- **Automatic lossless rollback:** If validation, `VACUUM INTO`, integrity
  verification (`PRAGMA quick_check` and record-count parity), readiness
  probing, or the nonce-bound inventory commit fails, the persistent host
  fences the candidate and restores the previous engine on the untouched local
  directory before resuming queued HTTP requests.
- **Strict node-local exclusion:** `agent/`, `projects/`, `runtime-agent/`,
  `runtime-engines/`, `runtime-control.sock`, handover journals, and lockfiles
  remain on local storage.

## Rollback and Offline Disaster Recovery

- **Disable HA profile / rollback to standalone:** Put the cluster in
  maintenance mode or stop Pacemaker resources cleanly (`p-vip-platform` →
  `p-zelavis-platform` → `p-fs-platform` → demote DRBD), verify only one node
  holds the volume mounted, remove `ha-guard.conf`, and re-enable
  `zelavis.service` on the single retained host only.
- **Offline backup restore:** A backup alone cannot prove freshness. Before
  restoring, drain and fence every surviving authority consumer (Agents,
  ingresses, standbys), restore and verify the backup in isolation, reconcile
  writer-lease and placement fencing high-water marks so no obsolete epoch can
  be reauthorized, and only then permit nodes to reconnect.
