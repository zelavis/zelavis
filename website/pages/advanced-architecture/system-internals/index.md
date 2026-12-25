---
layout: docs
title: "Process Model and Live Handover"
description: "How Zelavis separates persistent hosts, replaceable engines, systemd privilege boundaries, secret custody, and the Effect v4 handover state machine."
---

# Process Model and Live Handover

Zelavis avoids the traditional choice between "restart the whole server on
every update" and "keep fragile hot-reloaded state in one long-lived process."
Instead, it splits **long-lived socket and custody ownership** from
**replaceable engine execution**, and enforces strict Linux privilege
boundaries between the Platform, Project supervision, host-level operations,
and edge traffic.

## Linux Systemd Process Topology

On a default Linux system installation, Zelavis separates concerns into five
independent systemd units so that no single unit holds both public traffic and
unrestricted root privileges:

| Unit | Privilege | Responsibility | Survives Platform engine handover? |
|---|---|---|---|
| `zelavis.service` | Unprivileged service user | Persistent Platform Host (listeners, admission queue, handover coordinator) + child Replaceable Platform Engine. | Host process stays alive; only its child engine swaps. |
| `zelavis-agent.service` | Unprivileged service user (`KillMode=process`, no `PrivateTmp`) | Supervises running Project processes, enforces committed placement leases, and adopts live processes across Agent replacement. | Yes — Projects keep running untouched. |
| `zelavis-host-agent.service` | `root` (`Delegate=yes`, cgroup v2) | Executes only root-owned, manifest-declared host operations (isolation sandboxes, packages, firewall/cgroup operations) authorized by Ed25519 request-bound signatures from the Platform. | Yes — restarts independently after update selection only to load updated manifests; holds no traffic or Projects. |
| `zelavis-traefik.service` | Dedicated proxy unit | Zelavis Edge HTTP/HTTPS listener; watches materialized dynamic provider files and forwards verified host/path routes. | Yes — never restarted during engine handover. |
| `zelavis-update.path` / `.service` | `root` (triggered on demand) | Reads update intent, fetches and verifies exact npm + private Node artifacts over HTTPS, stages Firecracker guest profiles on supported KVM hosts, and commits root-owned inventory. | Runs only during updates. |

### Why Root Authority Is Split Out

The Platform process handles public HTTP requests, dashboard sessions, and
Project APIs. Because it runs unprivileged, it cannot modify `/opt/zelavis`,
cannot rewrite systemd units, cannot mutate root-owned operation manifests, and
cannot spawn arbitrary privileged commands.

When the Platform needs a host-level action (for example creating a Hardened
Linux systemd unit or starting a jailed Firecracker microVM), it signs a
single-use, request-bound Ed25519 command over a group-restricted local UNIX
socket to `zelavis-host-agent.service`. The root Agent verifies the signature,
checks replay protection and rate limits, validates arguments against the
root-owned manifest, and runs the operation inside a delegated cgroup v2 slice.

## Persistent Host vs Replaceable Engine

Both the Platform and every native Zelavis App use the same two-tier runtime
pattern:

1. **Persistent Host** (long-lived):
   - Binds and holds the HTTP/management listeners and Project preview
     listeners.
   - Owns the bounded HTTP admission gate and request queue.
   - Holds the kernel journal lock (`runtime-handover.json`) and serves the
     root/owner-only local control socket (`runtime-control.sock`).
   - Never opens the System Store directly for ordinary mutations; delegates
     all application logic to the active engine.
2. **Replaceable Engine** (ephemeral per release/generation):
   - Runs the exact pinned release code under its exact pinned private Node
     binary (`/opt/zelavis/releases/<version>/`).
   - Acquires the exclusive kernel ownership lock (`.platform.lock`) on the
     active data directory before opening SQLite or RocksDB stores.
   - Publishes its readiness and adopted Project handles back to the persistent
     host.

### Separation of `controlDirectory` and `dataDirectory`

A critical invariant for high availability is that **control custody is
node-local while data custody can move**:

- **`controlDirectory`** (always on local disk, e.g. `/var/lib/zelavis`):
  Holds `runtime-control.sock`, `runtime-handover.json`, local update
  triggers, and node-local Agent/Project state. It is never replicated to
  another machine.
- **`dataDirectory`** (local disk in Stages 1–2; mounted DRBD 9 volume in Stage 3):
  Holds `system/zelavis.sqlite`, `identity-database/`, `services-database/`,
  `services/`, `backups/`, `enrollment-tls/`, `runtime-custody.json`, and
  `.zelavis-ha-installation-id`.

The persistent host passes both paths explicitly when activating an engine.
The engine binds its Agent-engine control channel to `controlDirectory` and
validates its custody endpoint against `controlDirectory`, while opening all
authoritative Platform stores under `dataDirectory`. This separation is what
allows [live Platform storage cutover](/advanced-architecture/scaling-and-ha-progression/#live-platform-storage-cutover-zelavis-ha-cutover)
to relocate `dataDirectory` onto a replicated HA mount without breaking active
control sockets or moving node-local Agent files onto shared storage.

## The Single Effect v4 Handover State Machine

Every zero-downtime transition — Platform software updates, native App engine
version switches, managed-app integration refreshes, and live HA storage
cutovers — executes the exact same Effect v4 state machine in
`packages/zelavis/src/core/runtime/handover.ts`:

```text
  [serving: generation G]
            │
            ▼
  1. prepare(candidate)      Verify release digest/deps & warm candidate while G serves
            │
            ▼
  2. pause admission         New HTTP requests queue in bounded FIFO (no TCP drops)
            │
            ▼
  3. drain accepted          Wait for in-flight requests to complete within drain deadline
            │                (undrainable WebSockets/streams abort cleanly; G stays live)
            ▼
  4. qualify custody         Verify running Projects can be adopted at existing addresses
            │
            ▼
  5. deactivate(previous)    Close all writable SQLite/storage handles & release .platform.lock
            │
            ▼
  6. beforeActivate (opt.)   Optional atomic work while zero engines hold writable storage
            │                (used by `zelavis ha cutover` for VACUUM INTO + verification)
            ▼
  7. activate(G + 1)         Start candidate engine at generation G + 1; open target stores
            │
            ▼
  8. readiness probe         Prove engine health + adopted Project continuity
            │
            ▼
  9. commit (nonce-bound)    Host-local privileged committer updates inventory / symlinks
            │                and sends matching commit nonce over runtime-control.sock
            ▼
 10. resume admission        Drain queued requests into new engine; emit ready(G + 1)
```

### Fencing, Rollback, and Failure Semantics

- **Before step 5 (`deactivate`):** Any failure during preparation, drain
  timeout, or custody qualification simply resumes admission on the untouched
  previous engine. Zero state changed.
- **Between step 5 and step 9 (`activate`, `probe`, `beforeActivate`, or
  `commit`):** The supervisor fences and terminates the candidate, invokes
  `onRollback` (for example clearing a pending storage cutover target so the
  host points back to the original local `dataDirectory`), and restores the
  previous engine at a **fresh monotonic generation** (`G + 2`). The journal
  authorizes both forward switches and same-release rollbacks strictly by
  monotonic generation, never reusing an aborted generation number.
- **Unprovable exclusive ownership:** If rollback itself cannot confirm that
  the failed candidate released its lock, admission stays paused and the host
  reports `requiresRecovery: true` rather than risking two concurrent writers
  against mutable storage (SQLite or RocksDB).
- **Bounded admission queue:** While paused, incoming HTTP requests wait in a
  bounded queue rather than being rejected immediately. If the queue reaches
  capacity during an extreme spike, excess requests receive explicit overload
  rejection instead of causing unbounded memory growth.

## Master Secret Custody

Zelavis seals OAuth client secrets, service secrets, and Auth signing material
using a Platform master key:

- On packaged system installations, the master key lives at
  `<config>/master.key` (typically `/etc/zelavis/master.key`, mode `0600`) or
  OS key custody — **outside** `dataDirectory`.
- The System Store records only the cryptographic fingerprint
  (`platform/master-secret-fingerprint`), never the raw key.
- At every startup and handover, the engine verifies that its local master key
  matches the System Store fingerprint. If the key is missing or mismatched,
  startup fails closed instead of silently regenerating a new key and
  corrupting encrypted records.
- In a three-node HA cluster, the identical `<config>/master.key` is
  provisioned on all three eligible Platform hosts so any promoted standby can
  decrypt the replicated System Store immediately after failover.

## Release Integrity and Verification

Before executing any installed release (Platform or native App engine):

1. The host verifies the exact semantic version (never ranges or mutable tags)
   against its immutable `runtime-artifact.json` manifest.
2. Every file in the release tree and its contained dependency-link graph is
   checked against its SHA-256 digest in the manifest.
3. Hashing runs on a dedicated worker thread of the Platform process so busy
   request handling is not stalled. Once verified, a file is re-hashed only if
   its kernel stat metadata changes (device, inode, size, mtime, ctime, mode,
   owner, or link count). A restarted Platform hashes every file fresh.
4. On system installations, `/opt/zelavis/releases/<version>/` is root-owned
   and read-only to the unprivileged Platform and Project users.

## Related

- [Updating Without Downtime](/architecture/updates/)
- [Multi-Model Sharded Database](/advanced-architecture/data-and-storage/)
- [Zero-Downtime Scaling and HA](/advanced-architecture/scaling-and-ha-progression/)
