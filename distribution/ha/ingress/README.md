# Redundant Public HTTPS Ingress for Replicated HTTP Pools

This directory provides the operator reference configuration and runbook for
routing one public HTTPS hostname to a three-host replicated HTTP pool.

> **Scope note:** The single-node Zelavis installer does not provision etcd,
> load balancers, or replicated ingresses. Operators compose the ingress from
> `createReplicatedHttpPoolWitness` (see `ingress-service-example.mjs`) and
> supervise it alongside the three-voter etcd cluster.

## Topology and Prerequisites

- **Three independent Linux hosts** across distinct failure domains, each
  running one mTLS etcd voter and one Zelavis HTTPS ingress.
- **At least two coordinators** with spare capacity to host replacement worker
  slots while unexpired worker grants (up to 60 s) drain.
- **Redundant front door**: a fault-tolerant layer-4 load balancer or two
  independent HAProxy frontends (`haproxy-public.cfg`) behind a tested failover
  IP. DNS pointing to a single machine is insufficient.
- **Public TLS and private control separation**: serve the same valid public
  hostname and TLS chain on all three ingresses; bind mTLS control (`19444`)
  and private readiness (`19446`) strictly to private interfaces.
- **Lease setting**: keep the **3000 ms** default (`leaseMs: 3000`). Use
  `2000 ms` only on separately enrolled, qualified low-latency deployments.

## Health Check Policy

- Probe `GET /_qualification/ready` over verified HTTPS on the private
  readiness port (`19446`), checking SNI and CA.
- Return **204** only when a bounded `await witness.current()` quorum read
  proves an active owner; return **503** on timeout, minority, absent owner, or
  error.
- Expose neither owner metadata nor administrative endpoints on public or
  readiness listeners.
- Keep `retries 0` on TCP frontends so non-idempotent POST requests are never
  transparently replayed. Health checks never replace per-response epoch
  fencing inside `createHttpPoolQuorum`.

## Operations: Start, Drain, Rotate TLS, and Rollback

1. **First enrollment (once on one host):** start the three-voter mTLS etcd
   cluster, record its decimal `clusterId`, and run `startReplicatedIngressNode`
   with `initialize: true` once.
2. **Start:** start all three ingresses (`initialize: false`), confirm private
   `/_qualification/ready` returns `204` after a coordinator acquires epoch 1,
   then enable backend health checks on both public frontends.
3. **Drain and restart:** stop the private readiness listener first (or mark
   the server MAINT in HAProxy), wait at least `fall * inter` + in-flight drain,
   then stop the public listener and witness (`drainAndClose`).
4. **Certificate rotation:** replace the site certificate and key on each
   ingress one host at a time via `rotateSiteTls(cert, key)` (or drained
   restart), verifying public TLS chain continuity after each host.
5. **Rollback:** disable one ingress or drain traffic back to the standalone
   origin before stopping coordinators. Never replace a live etcd cluster with
   a copy of its data or roll back to an older ownership epoch.
