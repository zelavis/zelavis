import assert from "node:assert/strict";
import test from "node:test";
import {
  createCollaborationController,
  createMemorySystemStore,
  evaluateSloCompliance,
  redactDiagnosticsPayload,
  zelavis,
} from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

// ---------------------------------------------------------------------------
// 1. Usage Metering, Quotas, Budget Alerts, SLO, DR Drills & Diagnostics Bundle
// ---------------------------------------------------------------------------

test("Usage metering deduplicates records, attributes per tenant, triggers budget alerts, and exports redacted diagnostics bundle", async (t) => {
  const store = createMemorySystemStore();
  let principal = {
    id: "owner",
    type: "user",
    permissions: ["system.settings.manage", "server.resources.view", "server.debug.read", "project.view"],
  };

  const runtime = await zelavis({
    systemStore: store,
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init)),
  });

  // Set quota policy for proj-alpha
  const quotaRes = await client.usage.setQuota("proj-alpha", {
    alertThresholdPercent: 80,
    limits: { requests: 100, storage_bytes: 1_000_000 },
  });
  assert.equal(quotaRes.quota.alertThresholdPercent, 80);

  // Record attributable usage with idempotency key; duplicate push is deduplicated
  const first = await client.usage.record({
    idempotencyKey: "req-batch-1",
    projectId: "proj-alpha",
    tenantId: "tenant-a",
    metric: "requests",
    quantity: 85,
    recordedAt: "2026-12-09T10:00:00.000Z",
  });
  assert.equal(first.deduplicated, false);

  const duplicate = await client.usage.record({
    idempotencyKey: "req-batch-1",
    projectId: "proj-alpha",
    tenantId: "tenant-a",
    metric: "requests",
    quantity: 85,
    recordedAt: "2026-12-09T10:00:00.000Z",
  });
  assert.equal(duplicate.deduplicated, true);

  // Warning alert triggered at 85%
  const warnSummary = await client.usage.projectSummary("proj-alpha", "2026-12");
  assert.equal(warnSummary.recordCount, 1);
  assert.equal(warnSummary.totals.requests, 85);
  assert.equal(warnSummary.byTenant["tenant-a"]?.requests, 85);
  assert.equal(warnSummary.alerts.length, 1);
  assert.equal(warnSummary.alerts[0].severity, "warning");

  // Push tenant-b usage to exceed quota (>100%)
  await client.usage.record({
    idempotencyKey: "req-batch-2",
    projectId: "proj-alpha",
    tenantId: "tenant-b",
    metric: "requests",
    quantity: 30,
    recordedAt: "2026-12-09T10:05:00.000Z",
  });
  const exceededSummary = await client.usage.projectSummary("proj-alpha", "2026-12");
  assert.equal(exceededSummary.totals.requests, 115);
  assert.equal(exceededSummary.byTenant["tenant-b"]?.requests, 30);
  assert.equal(exceededSummary.alerts[0].severity, "exceeded");

  // Record DR drill receipt
  const drillRes = await client.usage.recordDrDrill({
    scenario: "primary-node-failover",
    measuredRpoSeconds: 12,
    measuredRtoSeconds: 45,
    targetRpoSeconds: 60,
    targetRtoSeconds: 120,
    notes: "Verified WAL restore and route cutover",
  });
  assert.equal(drillRes.drill.passed, true);
  assert.equal((await client.usage.drDrills()).drills.length, 1);

  // Export redacted diagnostics bundle
  const bundle = await client.debug.bundle();
  assert.equal(bundle.schemaVersion, 1);
  assert.ok(typeof bundle.platformVersion === "string");
  assert.ok(bundle.slo && typeof bundle.slo === "object");
  assert.equal(Array.isArray(bundle.drDrills), true);

  // Redaction helper strips sensitive keys deeply
  const redacted = redactDiagnosticsPayload({
    ok: true,
    apiKey: "sk-live-secret",
    nested: { masterSecret: "top-secret", password: "pw", safe: "visible" },
  });
  assert.equal(redacted.apiKey, "[redacted]");
  assert.equal(redacted.nested.masterSecret, "[redacted]");
  assert.equal(redacted.nested.password, "[redacted]");
  assert.equal(redacted.nested.safe, "visible");

  // SLO compliance evaluation detects breaches
  const sloBreach = evaluateSloCompliance(
    {
      latest: {
        requests: {
          total: 100,
          errors4xx: 0,
          errors5xx: 5,
          errorRatePercent: 5,
          avgLatencyMs: 120,
          p95LatencyMs: 850,
          maxLatencyMs: 1200,
        },
      },
    },
    { maxErrorRatePercent: 1, maxP95LatencyMs: 500 },
  );
  assert.equal(sloBreach.compliant, false);
  assert.equal(sloBreach.breaches.length, 2);

  // Viewer without server.debug.read cannot export bundle
  principal = { id: "viewer", type: "user", permissions: ["project.view"] };
  await assert.rejects(client.debug.bundle(), (err) => err.response?.status === 403);
});

// ---------------------------------------------------------------------------
// 2. Project Planning: Issues, Cycles, Roadmap Milestones & Scoped Access
// ---------------------------------------------------------------------------

test("Project Planning supports issues, cycles, roadmap progress rollups, and project-scoped authority", async (t) => {
  const store = createMemorySystemStore();
  let principal = {
    id: "pm-1",
    type: "user",
    grants: [
      { permission: "project.view", scope: { type: "project", projectId: "proj-plan" } },
      { permission: "project.settings.manage", scope: { type: "project", projectId: "proj-plan" } },
    ],
  };

  const runtime = await zelavis({
    systemStore: store,
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init)),
  });

  const plan = client.planning("proj-plan");

  // Create cycle & roadmap milestone
  const { cycle } = await plan.createCycle({
    name: "Cycle 1",
    goal: "Ship core onboarding",
    startsAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2026-12-15T00:00:00.000Z",
    status: "active",
  });
  const { milestone } = await plan.createMilestone({
    title: "v1.0 Launch",
    targetDate: "2027-01-15T00:00:00.000Z",
    status: "in_progress",
  });

  // Create two issues linked to cycle & milestone
  const { issue: firstIssue } = await plan.createIssue({
    title: "Add passkey enrollment",
    priority: "high",
    status: "done",
    labels: ["auth", "security"],
    cycleId: cycle.id,
    milestoneId: milestone.id,
  });
  assert.equal(firstIssue.key, "ISS-1");
  assert.equal(firstIssue.reporterId, "pm-1");

  const { issue: secondIssue } = await plan.createIssue({
    title: "Build dashboard activity feed",
    priority: "medium",
    status: "in_progress",
    labels: ["ui"],
    cycleId: cycle.id,
    milestoneId: milestone.id,
  });
  assert.equal(secondIssue.key, "ISS-2");

  // Filtering
  const highIssues = await plan.listIssues({ priority: "high", label: "auth" });
  assert.equal(highIssues.issues.length, 1);
  assert.equal(highIssues.issues[0].id, firstIssue.id);

  // Cycle & Roadmap progress rollups (1 of 2 done = 50%)
  const { cycles } = await plan.listCycles();
  assert.equal(cycles[0].totalIssues, 2);
  assert.equal(cycles[0].completedIssues, 1);
  assert.equal(cycles[0].completionPercent, 50);

  const { milestones } = await plan.roadmap();
  assert.equal(milestones[0].totalIssues, 2);
  assert.equal(milestones[0].completedIssues, 1);
  assert.equal(milestones[0].completionPercent, 50);

  // Update second issue to done -> 100%
  await plan.updateIssue(secondIssue.id, { status: "done" });
  assert.equal((await plan.listCycles()).cycles[0].completionPercent, 100);

  // Delete issue
  const del = await plan.deleteIssue(secondIssue.id);
  assert.equal(del.deleted, true);

  // Cross-project access is denied
  await assert.rejects(client.planning("other-project").listIssues(), (err) => err.response?.status === 403);

  // Viewer without project.settings.manage can read but cannot mutate
  principal = {
    id: "viewer-1",
    type: "user",
    grants: [{ permission: "project.view", scope: { type: "project", projectId: "proj-plan" } }],
  };
  assert.equal((await plan.listIssues()).issues.length, 1);
  await assert.rejects(plan.createIssue({ title: "Blocked" }), (err) => err.response?.status === 403);
});

// ---------------------------------------------------------------------------
// 3. Real-Time Collaboration: Presence, Shared Editing CAS, Comments & SSE
// ---------------------------------------------------------------------------

test("Real-Time Collaboration handles presence TTL, CAS shared editing conflicts, threaded comments, and SSE streaming", async (t) => {
  const store = createMemorySystemStore();
  let principal = {
    id: "alice",
    type: "user",
    grants: [{ permission: "project.view", scope: { type: "project", projectId: "proj-collab" } }],
  };

  const runtime = await zelavis({
    systemStore: store,
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init)),
  });

  const collab = client.collaboration("proj-collab");

  // 1. Presence heartbeats from two peers
  await collab.heartbeat({ surfaceId: "doc:spec", status: "active", cursor: { x: 10, y: 20 } });
  principal = {
    id: "bob",
    type: "user",
    grants: [{ permission: "project.view", scope: { type: "project", projectId: "proj-collab" } }],
  };
  const bobBeat = await collab.heartbeat({ surfaceId: "doc:spec", status: "active", cursor: { path: "title" } });
  assert.equal(bobBeat.peers.length, 2);

  const livePeers = await collab.presence("doc:spec");
  assert.equal(livePeers.peers.length, 2);

  // 2. Shared editing with optimistic CAS and 409 conflict detection
  const initialDoc = await collab.getDocument("doc:spec");
  assert.equal(initialDoc.document.revision, 0);

  const rev1 = await collab.updateDocument({
    surfaceId: "doc:spec",
    expectedRevision: 0,
    content: "# Architecture Spec\n",
  });
  assert.equal(rev1.document.revision, 1);
  assert.equal(rev1.document.updatedBy, "bob");

  // Stale expectedRevision=0 fails with 409 revision_conflict
  await assert.rejects(
    collab.updateDocument({
      surfaceId: "doc:spec",
      expectedRevision: 0,
      content: "stale overwrite",
    }),
    (err) => err.response?.status === 409 && err.code === "revision_conflict",
  );

  // 3. Threaded comments: root + reply + resolve + delete
  const { comment: rootComment } = await collab.addComment({
    surfaceId: "doc:spec",
    body: "Should we shard by tenant_id?",
  });
  const { comment: reply } = await collab.addComment({
    surfaceId: "doc:spec",
    parentId: rootComment.id,
    body: "Yes, tenant_id is the default first partition key.",
  });
  assert.equal(reply.parentId, rootComment.id);

  const { comment: resolved } = await collab.updateComment(rootComment.id, { resolved: true });
  assert.equal(resolved.resolved, true);

  assert.equal((await collab.listComments("doc:spec")).comments.length, 2);
  assert.equal((await collab.deleteComment(reply.id)).deleted, true);
  assert.equal((await collab.listComments("doc:spec")).comments.length, 1);

  // 4. SSE live stream delivers ready event
  const snap = await collab.streamSnapshot();
  assert.match(snap.contentType, /text\/event-stream/);
  assert.match(snap.initialEvent, /event: ready/);
  assert.match(snap.initialEvent, /proj-collab/);

  // 5. Presence TTL expiry (direct controller clock check)
  let clock = 1_700_000_000_000;
  const direct = createCollaborationController({ store, presenceTtlMs: 10_000, now: () => clock });
  direct.heartbeat("proj-ttl", { id: "u1" }, { surfaceId: "s1" });
  assert.equal(direct.listPresence("proj-ttl", "s1").length, 1);
  clock += 15_000;
  assert.equal(direct.listPresence("proj-ttl", "s1").length, 0);
});
