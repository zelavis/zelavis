---
layout: docs
title: "Fabric and Placement"
description: "How Zelavis decides where a Project runs, and what is and is not operational today."
---

# Fabric and Placement

Zelavis separates deciding from doing. The **Fabric** decides where work runs.
**Agents** carry it out on a machine. Neither is the other's job, and a proxy or a
process supervisor is neither.

## Two fabrics, one authority

- The **Platform Fabric** is the one privileged hosting authority. It owns
  physical Nodes, which Project runs where, routing, the generation (epoch) that
  fences an old owner, and fleet policy.
- The **App Data Fabric** lives inside a Zelavis App Project. It owns how a
  Tenant's data is partitioned across virtual shard ranges and physical SQLite
  files. It may ask the Platform for capacity. It never picks a Node itself.

The hierarchy is: the Platform scales Projects, Projects scale Tenants, and an
exceptional Tenant scales by being divided into parts that each route and store
as a Tenant of their own. A child knows its parent and never becomes it.

## Placement is a record, not a guess

A Project's placement is a compare-and-set record in the System Store:
`{ owner, epoch }`. Starting a Project requires a committed placement, and only
the current epoch may act.

- A **lease supervisor** on the local Agent verifies the committed placement
  before starting a Project process, and stops it when the placement expires or
  changes.
- A plan from the scheduler alone never starts anything. Authority comes from the
  committed record.
- A runtime URL reported by an Agent is a route target. It is never evidence of
  who owns the Project.

## Remote start

Starting a Project on another machine is implemented end to end. The Platform
signs authority that is bound to the destination and usable once, plus a
short-lived placement grant. A worker Agent on a pinned-CA HTTPS endpoint checks
both against its own durable high-water mark and replay store, fences the previous
owner before accepting a newer one, and installs the frozen recipe and descriptor
from a digest-verified snapshot before starting the Project. A test runs a real,
locked App Project through this path.

Not yet proven: network-partition drills across several real hosts, and Bun as
the Agent runtime.

## Bounded, retryable reconciliation

Reconciliation is bounded, asynchronous, idempotent and safe to retry. It never
restores every desired-running Project at once, and control-plane readiness never
waits for a whole fleet to start. The built-in Node process driver is the
development and small single-host mode: the Platform owns its children and stops
them when it closes. Production worker Agents are supervised separately, so
customer runtimes survive a control-plane restart while staying under one logical
Platform authority.

## Replicas and scale

Replica policy does not depend on topology. The same plan holds whether one Node
or many are available: replicas share a Node when they must and spread when
capacity appears. Spare capacity never creates demand. Scaling follows explicit
fixed intent or Project-level load, within declared limits. A runtime driver that
does not advertise stateless replicas stays single-replica. Replicas never imply
more than one writer.

### HTTP workers

[Stateless HTTP pools](/architecture/isolation/#http-replicas) use the
same planner for Hardened Linux modules and optional Docker images.
The coordinator runs slot zero and owns ingress. Other slots can move
between it and ready workers advertising the locked artifact. A fixed
pool requires every slot. If an extra slot cannot fit, an automatic pool
can retain its current count while Fabric reports the shortfall.

1. Enable `projects.remoteDispatch` and [enroll a worker](/architecture/node-enrollment/).
   Use a dedicated Linux worker with the matching installed release. This
   HTTP runtime requires the default system installation on the coordinator
   and is unavailable with App writer leases or App shard channels enabled.
2. Install the module or load the exact image on the worker. Run a separate
   root operation-only Agent with the root-owned `zelavis.http-project`
   and/or `zelavis.docker-project` manifests, group-restricted socket and
   delegation configured as for the local host Agent. Set its
   `--platform-authority` to the worker's
   `<data-dir>/replica-authority/platform-authority.json`. The unprivileged
   worker creates that key pair on startup. Keep its private key local.
3. Add the following field to the existing remote Project Agent JSON and
   restart that Agent. Use the directory containing the operation Agent's
   socket and up to 16 bare SHA-256 digests. Omit the field to opt out.

```json
{
  "httpReplicas": {
    "endpoint": "/run/zelavis-replica-agent/agent",
    "artifacts": ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]
  }
}
```

The Platform sends signed, single-use commands and opens authenticated TLS
streams through that worker's Project Agent. The worker resolves ingress
from its own operation result. No Project filesystem or Docker socket is
transferred. A worker grant expires after 60 seconds without renewal.
The running Agent checks for expired slots every five seconds and retries
cleanup after restart. A stopped Agent cannot reap a running process.
After a node leaves the ready set, Fabric can replace its slots on
remaining eligible capacity.

### HTTP coordinator failover

A normal installation has one coordinator. Adding a worker adds capacity.
An embedded Node deployment can prepare a second coordinator and choose
one of two ways to keep the site's HTTPS address stable during takeover.

| Placement authority | Entry points | Failure behavior |
|---|---|---|
| Dedicated SQLite witness | One HTTPS listener on a third host | A coordinator can fail. Losing the witness interrupts service until its disk and listener return. |
| Three-member etcd cluster | Three HTTPS listeners behind health-checked routing | Any one host can fail. Two voters must agree to issue a claim or return a response. |

Both layouts support interchangeable stateless HTTP modules or private
Docker images. Each coordinator must be able to run the entire minimum
pool. Both must prepare the same locked recipe and artifact. Persistent
volumes, outbound Docker bridges, bundled App writers, singleton tasks and
owned Projects are excluded. Dedicated private identities are required.

| Participant | Responsibility |
|---|---|
| Witness | Persist the deployment and its ownership epochs. Forward verified public requests to the current owner. |
| Active coordinator | Hold the lease, run slot zero, assign additional slots through Fabric and renew worker grants. |
| Standby | Keep the local recipe ready and reconcile against the same authority. Take over after fencing and lease expiry. |

The SQLite layout uses a 60-second lease and renews it every 20 seconds.
When a coordinator vanishes, requests may receive HTTP 503 until the lease
expires, reconciliation grants the next epoch and the replacement pool
becomes ready. A worker can also fail independently. Fabric then replaces
its slots on eligible capacity. Existing connections may break. The
witness never replays requests on a second coordinator.

The witness pins each coordinator's certificate and connects only to its
configured private HTTPS origin. It checks the current placement before
forwarding and checks the epoch again before returning the buffered response. The coordinator's
pool validates new connections and periodically rechecks open streams.
Routing revocation stops traffic through this ingress. It cannot prove a
process has stopped or undo side effects. Keep every other path to the
coordinators private. Database writers require their own fencing protocol.

#### Configure a single witness

Use `createHttpPoolWitness`, `createHttpPoolPeer` and
`createHttpProjectRuntime` from `zelavis/adapters/node`. The following
sequence describes one immutable deployment. The three-guest harness in `distribution/scripts/qualify-http-failover.mjs`
exercises this setup.

1. Prepare a dedicated, persistent local directory on the witness. Provide
   a separate `{ key, cert }` PEM identity per host with the private DNS SAN
   `zelavis-pool.internal`. Pin the exact peer certificates, using an
   isolated network for control and private ingress. Keep the public site's
   TLS certificate separate.
2. On the witness, await `createHttpPoolWitness` with `directory`, `identity`,
   `projectId`, `artifact` (the bare SHA-256), `domainBindings` from the
   Platform and `peers` keyed by Fabric Node ID. Each entry supplies its
   private `origin` and pinned `cert`. Set `initialize: true` for first
   enrollment only. Normal startup refuses missing or mismatched state.
   One process holds the directory's ownership lock. A second opener fails.
3. Listen on `witness.control` privately. Route the site's public HTTPS
   requests to `witness.forward(request)`, building the Request from the
   actual TLS connection and Host. Only a verified Project binding is served.
   Preserve the Platform root path and protected cookie names. The existing
   public site forwarder strips Platform authority and reserves control paths.
4. On each coordinator, create a peer with its `identity`, `projectId`,
   `nodeId`, local `store` and the witness's pinned `{ origin, cert }`.
   Connect `localPoolUrl` to the HTTP runtime's method and `observeTraffic`
   to the manager's `observeProjectTraffic`. Listen on `peer.ingress` at the
   private address configured on the witness. Use `peer.authority` for
   both the runtime's `placementAuthority` and the Project manager's
   `authoritativePlacement`. Use the same Node ID in Fabric and the runtime.
5. Prepare a stopped Project through normal admission on each host. Await
   `peer.follow()` and `manager.reconcile()` on the initial owner, then on
   the standby. The first accepted recipe binds the deployment. A different
   lock cannot join. The local managers retain separate runtime snapshots.
   Keep the reconciliation loops running. A local stop may transfer ownership.
6. For deployment-wide maintenance, await `witness.setEnabled(false)`
   before stopping both managers. This revokes ingress and persists the
   disabled state. Re-enable with `witness.setEnabled(true)`. Shut down the
   public listener before awaiting `witness.close()`.

After a coordinator power loss, bring it back as a standby. Keep the new
owner in place while you prepare the returning peer. Docker may retain
exited containers across a reboot. The three-guest example rebuilds a
fresh local store for a fixed two-slot pool and calls `runtime.stop(id)`
on the local isolation runtime before joining. Its signed operations
retire only those local slots. A deployment with a persistent assignment
journal must preserve that journal for recovery. Keep the operation Agent
running until the manager and runtime have finished shutting down.

The SQLite witness is a single point of availability. Its failure stops
public service and new grants until it returns. Keep its database on
persistent local storage. Never duplicate a live witness or reset it to an
older epoch. Protect and back up the deployment directory separately.
A witness restart with its intact database preserves the placement epoch.
This is a dedicated HTTP authority. It does not replicate the Platform
System Store, move a data writer, provide WebSocket failover or automate DNS.

#### Configure replicated authority and redundant ingress

Use three independent Linux hosts on a low-latency network. Run one
etcd voter and one Zelavis HTTPS ingress on each. Two hosts also run
coordinators. A coordinator can host worker slots for its peer. Allow
enough capacity to run the replacement pool alongside unexpired worker
grants. A grant can live for 60 seconds after its issuer fails.

1. Provision a dedicated persistent three-voter etcd cluster. Enable mutual
   TLS on peer and client connections and the v3 JSON gateway. Use a
   dedicated client trust root, keep the gateway private and restrict access
   to trusted ingress processes. Provision each gateway certificate with
   the DNS SAN `zelavis-etcd.internal`. Supply the decimal cluster ID as a
   string from a trusted enrollment record. Keep the cluster identity and
   quorum intact during recovery. Never replace a live cluster with a copy
   of its data or bootstrap from an older ownership epoch.
2. On each host call `createReplicatedHttpPoolWitness` from
   `zelavis/adapters/node` with the single-witness options above, omitting
   `directory`. Supply `etcd: { origin, clusterId, ca, cert, key }` for that
   host's HTTPS gateway and `ingressCertificates` with all three dedicated
   private ingress certificates. The origin has no trailing slash. Each
   witness uses its own private `identity`. Keep coordinator credentials
   distinct. Use `initialize: true` only for first enrollment on one host.
   Startup checks cluster identity and membership, peer origins and pins,
   deployment identity and artifact. Use the same verified site bindings
   and protected cookies on every ingress.
3. Follow steps 3–6 above. On each coordinator pass its local witness as
   `witness` and the same three `ingressCertificates` to
   `createHttpPoolPeer`. Use a dedicated manager per deployment. Set
   the same `leaseMs` on all replicated witnesses and peers before
   enrollment. The default is 3000 ms. Choose 2000 ms on a qualified
   low-latency cluster or 5000 or 10000 ms for more scheduling margin.
   The deployment lock includes this value. Mismatched peers cannot join.
4. Serve the same hostname and valid public TLS credentials at all three
   ingresses. Route the hostname through redundant load balancers or an
   equivalent health-checked network service. Probe each listener over
   HTTPS. Have its private readiness check return success only when
   `await witness.current()` yields an active owner. A failed quorum read
   must make the listener unhealthy. A TCP check alone misses a live
   listener whose local voter has failed. Keep the private control
   endpoint off the public network. Zelavis does not allocate a public IP
   or configure external DNS or load balancers.

The replicated layout keeps the highest ownership epoch in a permanent
record and a separate live marker on an etcd lease. The manager requests
renewal every third of the lease duration. The standby checks every 350 ms.
The two-second setting leaves little room for CPU or disk stalls. A busy
machine that misses renewal can lose ownership while it is still running.
Each change compares both revisions in one transaction. If the marker
expires, a delayed renewal cannot recreate it. The next coordinator must
acquire a higher epoch. Every ingress performs a linearizable read
before forwarding and again before returning the buffered response.
A failed read, missing marker or changed epoch blocks the response.
These reads add latency and load to etcd. Size and test the cluster
under the traffic and disk latency of the intended deployment.

Recovery includes detection, consensus, startup and readiness checks.
A leader election can extend the wait. Existing connections can break.
This mode covers stateless site requests only. Platform data, database
writers and singleton jobs retain their existing placement and lease rules.

#### Failover recovery order, exclusions, and qualification boundary

Three separate availability layers exist and are qualified independently:

1. **Optional Platform HA profile (experimental, operator-managed Linux):**
   Three diskful Linux nodes run DRBD 9 (`protocol C`, single primary,
   `quorum majority`, `on-no-quorum io-error`, `quorum-minimum-redundancy 2`,
   flushes and barriers enabled, `fencing resource-and-stonith`) under
   Pacemaker/Corosync with mandatory independent STONITH power fencing,
   `no-quorum-policy=stop`, disabled automatic failback, and disabled local
   `zelavis.service` auto-start (`distribution/ha/platform/`). Recovery runs in
   strict order: verify quorum and exclusive demotion or power fence -> promote
   an UpToDate DRBD replica -> mount filesystem -> run `zelavis-ha-preflight.sh`
   (mount check, installation ID, existing System Store, master secret custody)
   -> start Platform writers -> publish stable private service address; stop
   runs in exact reverse. Node-local Agent identities, replay state, sockets,
   and Project disks stay off the replicated volume. Offline backup restore
   requires draining and fencing surviving authority consumers and reconciling
   fencing high-water marks before reconnects.
2. **Lease-guarded App writer failover:**
   Protected App Projects configured with `ZELAVIS_PROJECT_LEASES_*` run a
   designated standby that follows the writer log and promotes via a single
   System Store CAS after release or lease expiry only when its log head reaches
   `acknowledgedHead` (`lostPositions === 0`; `allowDataLoss` omitted). Fabric
   reconciles committed placement to the winning writer epoch and rejects stale
   dispatch and old Gateway grants. When the Platform runs on a third control
   host (`localNodeId` outside `{node, standby}`), Fabric keeps that host in
   `["gateway", "control"]` roles and preserves placement on the active lease
   owner across Platform restarts after the prior placement lease expires.
   Ordinary remote shard replicas remain non-promotable.
3. **Redundant public HTTPS ingress for replicated HTTP pools:**
   Three independent Linux hosts each run one mTLS etcd voter and one HTTPS
   ingress (`distribution/ha/ingress/ingress-service-example.mjs`), fronted by
   redundant TCP-passthrough load balancers (`retries 0`, verified HTTPS
   readiness probes on a separate private port returning `204` only on an active
   quorum owner and `503` on uncertainty). Retain the **3000 ms** default lease;
   `2000 ms` is only for separately enrolled, qualified low-latency deployments.
   Proposed engineering targets at 3000 ms under sustained load (30 min at 60%
   capacity with 85% bursts, 10 Hz capped probes, >=20 independent trials per
   single-failure case) are p95 <= 2 s for ingress/frontend loss and p95 <= 6 s
   for coordinator loss, counting timeouts as misses and failing immediately on
   any stale success or unplanned promotion.

**Exclusions:** No shared writable SQLite, no automatic promotion of remote
shard replicas, no embedded cluster manager inside the single-node installer,
no WebSocket migration, no singleton failover, and no transparent replay of
non-idempotent requests.

**Support boundary and measured evidence (2026-12-22):**

- **Single-Mac three-guest Lima rehearsals** (shared Apple Silicon hardware,
  private loopback HAProxy, 2 s test lease, one observation per cell — local
  rehearsals only, not independent-host proof):
  - Historical baseline: preferred ingress + voter loss `1.026 s` (Hardened
    Linux module) / `1.013 s` (Docker); coordinator + ingress + voter loss
    `4.508 s` (module) / `5.264 s` (Docker).
  - 2026-12-22 `dev` rehearsal (`qualify-http-failover.mjs` `module quorum` /
    `docker quorum`, release `2.0.0-alpha.47`, Docker `29.10.2`): preferred
    ingress + voter loss `0.994 s` (module) / `1.028 s` (Docker); coordinator +
    ingress + voter loss `4.504 s` (module) / `5.319 s` (Docker), with
    unhealthy-ingress skip while HTTPS stays open, epoch-2 rejoin, expired
    remote grant retirement, minority `503` refusal, quorum recovery, and clean
    runtime teardown verified.
- **Container writer-failover regression gate (`pnpm run release:qualify:failover`):**
  Passed on 2026-12-22 (`node:22-slim`, 3000 ms lease, single-host Docker
  Desktop): `kill` (promoted `3566 ms`, epoch 2, 26 acked, 0 lost), `partition`
  (old writer refused `3217 ms`, promoted `3197 ms`, last commit `1456 ms`
  before CAS, 0 overlap, returned writer converged in `134 ms`), `project`
  (`MODE=database`, `TENANTS=100`, `LeaseStillHeld` early-start refusal, epoch 3
  takeover holding all 13 B-acked writes), and `unacknowledged-tail` (0 lost
  acked positions, 4 unacked writes replaced). Container regression evidence is
  separate from independent-host proof.
- **Verified offline and single-host suites (`distribution/test/` + Linux guard rehearsal):**
  `failover-lab.test.mjs`, `platform-ha.test.mjs`, `writer-hosts.test.mjs`, and
  `public-ingress.test.mjs` verify inventory validation, exclusive run
  journaling, reverse-order teardown on interruption, HA template and preflight
  startup guards, CAS races, exclusive ownership, standalone backup continuity,
  seeded writer-lease races and paused-writer fencing, remote-to-remote Agent
  two-promotion failover across an independent Platform restart, delayed
  old-owner reply fencing across two observers, private `204`/`503` readiness
  probes, non-retrying POST handling, minority refusal, and percentile/timeout
  grading. `distribution/ha/platform/zelavis-ha-preflight.sh` also passed all 6
  mount/ID/System-Store/master-secret guard cases on Debian 13 Linux
  (`mountpoint -q` with an ephemeral `tmpfs` mount).
- **Blocked pending independent hardware labs (`ZELAVIS_LAB_FILE`):**
  Live three-node DRBD 9 + Pacemaker/STONITH power-loss matrix
  (`qualify-platform-ha.mjs --run-disposable`), live multi-host Agent network
  partitions and combined Platform outage (`qualify-writer-hosts.mjs --run-disposable`),
  public HTTPS external-observer sustained-load trials across independent
  failure domains (`qualify-public-ingress.mjs --run-disposable`), and combined
  multi-role hardware outage. Reproducing live proof requires recording the
  exact Git revision, topology, software versions, lease settings, workloads,
  failure domains, and redacted per-trial JSON output lines.

## What is not operational

- **Qualified multi-host Platform HA.** An opt-in DRBD 9 + Pacemaker profile and
  qualification runner exist (`distribution/ha/platform/`), but live three-node
  power-loss and STONITH proof remains experimental until qualified on
  independent Linux hardware. Shard grants still depend on the Platform.
  Lease-guarded Projects also require a separate design for remote shards.
- **Project Cells.** A Project that manages nested Apps inside its own allocation
  is a design direction. The parent would place the whole cell as one group and
  keep provider and Node authority.
- **Distributed drivers.** Leases and fencing, durable work queues,
  health-based placement and paginated Project discovery are needed before a
  multi-host scheduler. The in-process child map must not be stretched into one.

## Shards on other Nodes

An official App Project can place some of its virtual ranges on a shard whose storage another Node hosts, and give it
back. The App asks, the Platform decides the Node and commits a grant at an epoch that only rises, the Agent on that
Node hosts the shard as a SQLite file under its data directory, and the App moves Tenants into it with the relocation
it already uses (copy, fenced catch-up, routing moved last). A shard's bytes never move between Nodes in place; moving
a shard from one Node to another is a new shard there and a release of the old one.

To enable it:

1. Give the Platform remote Nodes (`projects.remoteDispatch`) and set `ZELAVIS_APP_SHARDS_URL` to the Platform's API
   root as a Project process sees it (for example `http://127.0.0.1:3000/zelavis/api/v1`).
2. Set the Project's allocation (below).
3. Place and release through the Project's Database → Shards page, `client.shards(projectId)`, `zelavis shards` or
   `POST database/shards/place` and `POST database/shards/:shardId/release` ([database API](/api/database/#shards-on-other-nodes)).

Two fences keep one writer: the Agent refuses every call whose signed 120-second access token is not at its durable
epoch for a committed shard, and the store still checks its writer generation in every write. A restart of the Project
raises the epoch, so a previous process cannot use the shard. Deleting a Project revokes its shards at their Agents
before its data goes, and retries while an Agent is unreachable.

**Replicas.** A local or remote shard can have one durability copy on a different Node. Use Database → Shards or the
[shard API](/api/database/#shards-on-other-nodes) to add or remove one. Its disk reservation counts against the
Project allocation. The Project writer keeps the copy current from the primary's partition logs and reports its
status and lag. The copy stays outside Tenant routing, scatter, upkeep and backups. Primary writes complete independently
of the replica. Recovery from a replica, promotion and serving reads from it require separate support. Remove the
replica before releasing a remote primary. Project deletion removes both placements.

Limits:

- The Platform is a single point of failure for shard grants: without it a remote shard refuses reads and writes once
  its 120-second token expires. A replicated System Store is a separate, later project.
- A lease-guarded Project (one with a standby) refuses remote shards.
- A Project whose remote shard's Agent is unreachable still starts. Tenants on its other shards are served, a Tenant on the
  missing shard is refused with the reason, and anything that spans every shard (Tenant listings, upkeep, images, scatter)
  refuses rather than answer for part of the data. The Project retries the shard every few seconds and reports it as
  not answering until it opens.
- Eligible Tenant reads, including ordinary queries and scatter legs, run on the shard's Node. Similarity and hybrid queries,
  writes, KV and time series remain on the Project's writer. The Agent permits four reads per shard and sixteen per Agent;
  each read has a 10-second deadline and a 32 MiB answer limit, and spends from a work budget: 32 MiB of stored data,
  262,144 entries and 4,194,304 posting identifiers by default (the `shards.readLimits` object of the Agent's config file, `remote-project.json`, changes them; `shards` also takes
  `readsPerShard`, `readsPerAgent`, `readPermitWaitMillis`, `readDeadlineMillis` and `maxReadAnswerBytes`), checked before the
  data is copied. A read that passes its budget is refused whole with HTTP 422 `read-budget-exceeded` (never a partial
  answer, never an unavailable shard and never retried on the writer): narrow it with a filter or a smaller page. A
  collection's unsealed postings each cost an entry, so a very large one is read through its sealed segments once
  maintenance has sealed them. Only SQLite (the Agent's own engine) hosts remote reads. A read's resident memory is a small
  multiple of its byte budget (about 3.6 times in the measurement), so an Agent's worst case is its sixteen concurrent
  reads at that size, which lower `readLimits` and `readsPerAgent` hold down.
- A database image or backup holds every shard's keys and opens as an all-local database.
- A shard that holds a cross-Tenant index's entries cannot be released until the index is dropped or defined on other shards.
- The proof runs a Platform and Project in one container and the Agent in another with the Agent's network cut
  (`pnpm release:qualify:shards`), and in-process through a proxy, both on one machine. The drill cuts the Agent off two
  ways: by closing its connections, and by making it silent with every connection left open, as dropped packets would. A
  silent Agent's writes are refused after the shard engine's 15 s deadline. The same drill has also passed once with the
  Agent on a separate machine over the internet, reached through an SSH tunnel. That is not a release gate, and a
  partition between several hosts is not qualified.

### App shard allocation

An operator decides which Nodes a Project's shards may use and the CPU, memory
and disk they share: the Project's *allocation*. Without one, remote shards are
off for the Project. Read the allocation and the ledger with
`GET /zelavis/api/v1/runtime/shard-placement/:projectId` (`fabric.view`) and set
the allocation with `PUT .../shard-placement/:projectId/allocation`
(`fabric.manage`, carrying the generation you observed, `0` for none). A change is
refused with `allocation-in-use` while live shards sit on a Node it removes or
exceed the new budget. The same operations are `client.shardPlacement.get` and
`setAllocation` in the SDK and `zelavis shard-placement get|set-allocation`. This
only records what is allowed; it places nothing by itself.

## Related

- [Project Model](/architecture/project-model/) and [Platform OS and Project Recipes](/architecture/platform-project-recipes/)
- [Project Isolation and Traffic](/architecture/isolation/) for how workloads run and how traffic reaches them
- [Zelavis Edge](/architecture/edge/) for ingress
