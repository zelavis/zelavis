# Plan: Open Roadmap & Pre-1.0 Backlog

- **Status:** in progress
- **Created:** 2026-11-28
- **Verified-at:** `69cf825305161eb965d8e1f624233cd87a39382e`
- **Scope:** Distilled open engineering and product themes carried over when retiring `pnotes/TODO.md`. Each item below is a self-contained workstream; before implementing any large workstream, expand it into a focused execution plan with `/zelavis-plan` if needed.

---

## Context & Hard Invariants

All items in this backlog follow `AGENTS.md`, `.agents/references/tigerstyle-typescript.md`, and `.agents/references/effect-v4-guidance.md`:

- **No runtime compatibility shims** (no aliases, legacy fallbacks, or dual-format readers; layout changes migrate via the packaged updater).
- **Single-writer ownership** with strictly increasing writer generations; replicas never imply multiple writable owners or RPO 0 unless proven.
- **Fabric is the sole placement/fencing authority**; Edge is proxy-neutral and the System Store owns routes/certificates.
- **Endpoint-backed capabilities**: define domain operations + schemas first, then adapt to JS/SDK, HTTP, and CLI together.
- **GitHub Zero-Spend Policy**: standard free Ubuntu CI only; macOS/ARM and Linux systemd/VPS qualification run locally or on disposable VPS environments.
- **Licensing**: Platform code is `AGPL-3.0-only`, SDK/contracts/official services are `MIT` (`LICENSE-MIT`), derived Auth files remain `Apache-2.0`.

---

## Phase 1 — Security & Isolation (Pre-1.0 Priority)

### 1. Master-Secret Custody (Zero-Config, Cross-OS)
- **Problem:** The Platform master secret (encrypting Edge certificate private keys, stored Assistant provider keys, and service secrets) is currently generated on first use and stored in the System Store alongside what it protects.
- **Goal:** Zero-config custody chosen automatically by the installer/host without requiring environment variables:
  - **Linux (`install.sh`):** root-only file outside the data directory (or systemd credential), created at install time and owned by the service account.
  - **macOS:** login Keychain via `security` CLI, falling back to an owner-only file under the user config directory.
  - **Windows:** DPAPI-protected file in the user profile (or Credential Manager), no admin rights required.
  - **`npx create zelavis` / dev:** keychain where available, else owner-only user config file (never inside `.zelavis/`).
  - **Optional advanced later:** environment variable, Vault/cloud KMS for fleets.
- **Rules & tests:** Never silently regenerate a missing master key (refuse to start with a plain-language message and exact fix). Offer an optional recovery-file export in setup, surface key custody status in `zelavis doctor`, support key rotation (re-encrypt stored secrets), and include separate-key backup/restore round-trip tests.

### 2. Enforcing Isolation Backends (Untrusted Multi-Tenant Hosting)
- **Problem:** Native Project processes run trusted JavaScript (`secureIsolation=false`) and are not an OS sandbox for hostile customer code.
- **Goal:** Deliver and qualify enforcing execution profiles behind the shared Agent before claiming mutually untrusted shared hosting:
  - **Hardened native:** stable per-Project UID/GID, read-only code + explicit writable paths + private `tmp`/`run`/`proc`, symlink/hardlink rejection, cgroup v2, namespaces, seccomp/MAC, disk/inode quotas.
  - **Docker/OCI:** Project-private containers/networks/volumes; reject public DB ports, host networking, privileged mode, arbitrary bind mounts, and socket exposure; digest-pinned images and encrypted backups.
  - **Firecracker / microVM (and optional Docker-in-microVM):** KVM detection, jailer-equivalent confinement, seccomp, protected API socket, TAP/netns via registered host operations.
- **Rules & tests:** Compare profiles with real security/density evidence; refuse with explanation when KVM/isolation is unavailable; prove confinement, limits, backup/restore, restart, and durable backend migration (`requested → validating → backing_up → preparing_target → restoring_target → verifying → ready_for_cutover → cutting_over → committed | rolling_back`).

### 3. Plugin & Extension Isolation
- **Problem:** One hanging synchronous import can block the process-wide plugin evaluation queue, and third-party extension HTML needs an execution boundary before rendering inside the dashboard document.
- **Goal:**
  - Isolate synchronous runaway package code in bounded workers (worker isolate stage 1, then process/OCI/microVM stages) with grant intersection, revocation, result validation, overload handling, and worker recovery.
  - Direct-navigation isolation for extension HTML: sandbox CSP or separate origin, broker contracts, and browser tests.
  - Bound SDK plugin discovery (revisioned operation-scoped catalogue instead of re-downloading `/runtime/config` on every `client.plugins.*` call, without caching revoked authority).
  - Shared bounded streaming reads across proxies and package/archive acquisition (abort on overflow, validate redirect hops, reject duplicate canonicalized archive paths).

### 4. Local Owner Recovery CLI
- **Problem:** A self-hoster without working email delivery has no local recovery path if locked out of the owner account.
- **Goal:** Add a local operator CLI command over the canonical identity services with masked/stdin secret input, scoped session revocation, and redacted audit logging. Preserve the owner identity and closed bootstrap state, and verify a fresh normal sign-in after recovery.

---

## Phase 2 — Fabric, Data & Operations

### 5. Real-Cloud Alchemy Qualification & Scale-In
- **Problem:** Cloud capacity (`packages/zelavis/src/adapters/capacity`) is only proven against a fake Hetzner API, and autoscaling currently scales out only.
- **Goal:**
  - Run a real-cloud Hetzner qualification (disposable project + token: rate limits, eventual consistency, 409s, real machine classes/images, real first-boot node enrollment) and Linux without a compiler.
  - Implement automatic scale-in gated on Fabric's drained-and-fenced signal, surface unfixable capacity shortfalls, verify firewall/DNS adopt conveniences, and cover control-plane standby token rotation on promotion.
  - Keep the Alchemy network guard test green on every version bump; fallback remains a narrow `@distilled.cloud/hetzner` adapter if Alchemy fails behavioral tests.

### 6. Follower Failover, Remote Shard Movement & Partition Drills
- **Goal:**
  - Implement fenced `{owner, epoch}` promotion for remote followers (`.agents/references/effect-cluster-decision.md`, decision 5) and remote shard movement behind the placement contract.
  - Add explicit durability/acknowledgement policies (local fsync/WAL, follower fsync receipts bound to shard/generation/cursor) and deterministic crash/network-partition drills.
  - Add movement interruption tests across every durable phase, checksum verification, recovery-artifact retention, and stale writer fencing.

### 7. Workloads Phase 2
- **Goal:** Build on durable entities (`.agents/references/effect-cluster-decision.md`):
  - Jobs as entity messages, schedules as durable wakes running where the writer lives.
  - Inbound webhooks keyed by the provider's event ID (persisted before answering) and outbound webhooks through the outbox with an `Idempotency-Key` header.
  - Replace per-second full-partition sweeps with an in-memory due index (`partition → earliest due time`), built once at start and kept current from sends/retries/cancels, with full scan kept only as a rare safety net.

### 8. One-Step Managed App Backup Restore
- **Goal:** Restore a managed app's backup into its Project as one atomic operator operation (restore `app/files/<name>` with the Project stopped, then load `app/recipe/` through the recipe, e.g. importing the SQL dump into its MariaDB) across HTTP, SDK, CLI, and dashboard.

### 9. Linux Cgroup & Systemd Qualification
- **Goal:** Run and pass the five Linux-gated cgroup tests (`linux-cgroup-supervision.test.mjs`, `ZELAVIS_TEST_CGROUP_ROOT`), the optional `ZELAVIS_TEST_DELEGATED_AGENT=1` end-to-end path, and `zelavis-agent.service` on a real systemd host. Re-measure hardened-unit/OCI/Firecracker baselines on native Linux (not WSL).

### 10. Operational Metrics & Alerting
- **Goal:** Collect real host and per-Project CPU, memory, disk, network, and request latency/error history with bounded retention, scoped access, and optional exporters. Distinguish unavailable samples from zero, and feed dashboard Resources and Charts from this shared telemetry capability.

### 11. Fleet-Scale Edge Switching, ACME & Update Ergonomics
- **Goal:**
  - Prove safe Edge adapter switching at fleet scale (thousands of routes/certs, cold rebuild from System Store, WebSocket/SSE draining, failure at every transition) and Pebble ACME qualification (HTTP-01, DNS-01, rate limits, fenced order state); replace `createManualTlsProvider` stopgap once proven.
  - Optional opt-in per-Project auto-update policy (manual default, or auto with channel + maintenance window, using existing zero-downtime recipe upgrades with rollback).
  - Optional deferred Platform HTTPS from the setup wizard (real-host qualification, ACME-failure retry without reopening bootstrap, rollback to IP:3000 recovery).
  - Node enrollment follow-ups: dashboard view of enrollment audit, doctor expiry warnings for worker trust keys, worker updates policy.

### 12. Official Container Distribution
- **Goal:** Publish an official Dockerfile/container distribution for Zelavis (`VOLUME /var/lib/zelavis`, stable UID/GID) with explicit documented decisions on Agent cgroup delegation without systemd, Docker-backend access without exposing raw `docker.sock`, and base image contents.

---

## Phase 3 — Product & Commercial Roadmap

### 13. Project Cloning & Preview Branches
- **Goal:** Clone a Project over verified backup/restore (copying recipe/engine pins, config, schema, data, and media into a new isolated Project with fresh identities/credentials). Exclude production secrets and sessions by default; pause copied jobs, webhooks, and external side effects; support explicit data masking, preview URLs, expiry, and complete cleanup through shared APIs.

### 14. Admin Agent, Charts Plugin & Media Processing
- **Admin Agent / Assistant:** Expand read-only tools (server logs/resources, schemas, time series, search) and approval-gated mutating tools (settings, domains, Edge, `upgrade_project`); add CLI/SDK parity for provider settings (`zelavis assistant provider`), per-owner thread index, thread cleanup on account deletion, partial-reply persistence on cancel, and spend limits.
- **Charts (`@zelavis/charts`):** Package as a standard plugin (`charts` namespace) with v1 query IR (`ChartSpecV1`, `ResultFrame`), telemetry + document/column/measure providers, per-execution re-authorization, scoped cache keys, dashboard builder, and export/schedules.
- **Media:** Bounded thumbnail/resizing and video-preview jobs with cleanup, opt-in compression, and CDN/malware-scan provider contracts.
- **Database Workspace:** Saved grid views, column pinning, and data-aware schema diff/migration previews.

### 15. Zelavis Cloud Commercial Layer & Roadmap Pillars
- **Commercial / Cloud operations (kept private to Zelavis Cloud where SaaS-specific):** Attributable per-Project/Tenant usage metering, durable deduplicated usage records, quotas/budget alerts, operator billing, redacted diagnostics bundle export, and measured SLO/SLA & DR drills.
- **Roadmap product pillars (tracked in `AGENTS.md`):** Project planning (issues, tickets, roadmaps, cycles) and real-time collaboration (presence, shared editing, comments).

---

## Progress

- [x] 1. Master-secret custody (zero-config OS custody, no silent regeneration, recovery file, rotation)
- [ ] 2. Enforcing isolation backends (hardened native, Docker/OCI, Firecracker/microVM)
- [ ] 3. Plugin & extension isolation (worker isolates, sandboxed HTML, bounded streaming reads)
- [x] 4. Local owner recovery CLI
- [ ] 5. Real-cloud Alchemy qualification (Hetzner) (automatic drained-and-fenced scale-in shipped; real Hetzner VM qualification open)
- [x] 6. Follower failover, remote shard movement & partition drills (`db-writer-lease`, `project-failover`, `db-shard-placement`, `db-shard-replicas`, `app-shard-remote`)
- [x] 7. Workloads phase 2 (jobs, durable schedules, idempotent webhooks, due index)
- [x] 8. One-step managed app backup restore
- [ ] 9. Linux cgroup & systemd qualification
- [ ] 10. Operational metrics & alerting
- [ ] 11. Fleet-scale Edge switching & Pebble ACME qualification (per-Project auto-update policy and worker doctor trust-key expiry check shipped)
- [x] 12. Official container distribution (`Dockerfile`, `.dockerignore`, two-volume data/key persistence, contract tests; live npm image qualification follows next npm release)
- [ ] 13. Project cloning & preview branches
- [ ] 14. `@zelavis/charts` plugin, media processing & database workspace polish (Admin Agent tools, owner thread index, and partial-reply persistence shipped)
- [ ] 15. Zelavis Cloud commercial layer & roadmap pillars (planning, real-time collaboration)
