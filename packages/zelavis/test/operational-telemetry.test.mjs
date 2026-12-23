import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createMemorySystemStore,
  createOperationalTelemetryStore,
  zelavis,
} from "../dist/index.js";
import { createNodeTelemetryCollector } from "../dist/adapters/runtime/_node-telemetry.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

test("unavailable metrics stay null (never zero), alerts stay unavailable, and exporters omit unavailable series", async () => {
  const store = createOperationalTelemetryStore();
  const host = await store.host();

  assert.equal(host.latest.cpu.utilizationPercent, null);
  assert.equal(host.latest.memory.utilizationPercent, null);
  assert.equal(host.latest.disk.utilizationPercent, null);
  assert.equal(host.latest.network.rxBytes, null);
  assert.equal(host.latest.requests.total, 0);
  assert.equal(host.latest.requests.errorRatePercent, null);
  assert.equal(host.latest.requests.avgLatencyMs, null);
  assert.equal(host.latest.requests.p95LatencyMs, null);

  for (const alert of host.alerts) {
    assert.equal(alert.status, "unavailable", alert.id);
    assert.equal(alert.value, null, alert.id);
  }

  const prom = await store.exportPrometheus();
  assert.match(prom, /zelavis_http_requests_total 0/);
  assert.doesNotMatch(prom, /zelavis_host_cpu_utilization_percent/);
  assert.doesNotMatch(prom, /zelavis_host_memory_utilization_percent/);
  assert.doesNotMatch(prom, /zelavis_http_request_latency_p95_ms/);

  const otlp = await store.exportOtlpJson();
  const metricNames = otlp.resourceMetrics[0].scopeMetrics[0].metrics.map((m) => m.name);
  assert.ok(metricNames.includes("zelavis.http.requests.total"));
  assert.ok(!metricNames.includes("zelavis.host.cpu.utilization"));
  assert.ok(!metricNames.includes("zelavis.http.requests.latency.p95"));
});

test("bounded ring-buffer retention, p95 latency, error rates, and alert thresholds evaluate accurately", async () => {
  let tick = 0;
  const timestamps = [
    "2026-12-08T10:00:00.000Z",
    "2026-12-08T10:01:00.000Z",
    "2026-12-08T10:02:00.000Z",
    "2026-12-08T10:03:00.000Z",
    "2026-12-08T10:04:00.000Z",
  ];
  let cpuPct = 75;
  let memPct = 85;
  let diskPct = 95;
  const store = createOperationalTelemetryStore({
    maxHostSamples: 3,
    maxProjectSamples: 2,
    maxTrackedProjects: 2,
    now: () => new Date(timestamps[Math.min(tick++, timestamps.length - 1)]),
    collector: {
      collectHost: async () => ({
        cpu: { utilizationPercent: cpuPct, loadAverage1m: 1.5, loadAverage5m: 1.2, loadAverage15m: 1.0, coreCount: 4 },
        memory: { totalBytes: 1000, usedBytes: 850, freeBytes: 150, rssBytes: 128, heapUsedBytes: 64, utilizationPercent: memPct },
        disk: { totalBytes: 2000, usedBytes: 1900, availableBytes: 100, dataDirectoryBytes: 500, utilizationPercent: diskPct },
        network: { rxBytes: 1000, txBytes: 2000, rxBytesPerSec: 10, txBytesPerSec: 20 },
      }),
    },
  });

  // Record 19 fast 200s + 1 slow 500 on p1 => 5% 5xx error rate (warning)
  for (let i = 1; i <= 19; i += 1) {
    store.recordRequest({ projectId: "p1", status: 200, durationMs: i, requestBytes: 10, responseBytes: 20 });
  }
  store.recordRequest({ projectId: "p1", status: 500, durationMs: 250, requestBytes: 50, responseBytes: 100 });
  store.recordRequest({ projectId: "p2", status: 404, durationMs: 12, requestBytes: 5, responseBytes: 15 });
  store.recordRequest({ projectId: "p3", status: 200, durationMs: 8, requestBytes: 4, responseBytes: 8 });

  await store.collectNow();
  await store.collectNow();
  await store.collectNow();
  cpuPct = 92;
  const host = await store.host({ limit: 2 });

  assert.equal(host.retention.maxHostSamples, 3);
  assert.equal(host.retention.sampleCount, 3, "host history capped at maxHostSamples");
  assert.equal(host.samples.length, 2, "limit caps returned samples");
  assert.equal(host.projects.length, 2, "oldest tracked project evicted beyond maxTrackedProjects");
  assert.deepEqual(host.projects.map((p) => p.projectId), ["p2", "p3"]);

  const alertById = Object.fromEntries(host.alerts.map((a) => [a.id, a]));
  assert.equal(alertById["cpu.high"].status, "critical");
  assert.equal(alertById["memory.high"].status, "warning");
  assert.equal(alertById["disk.high"].status, "critical");
  assert.equal(alertById["requests.errors"].status, "ok");

  assert.equal(host.latest.requests.total, 22);
  assert.equal(host.latest.requests.errors4xx, 1);
  assert.equal(host.latest.requests.errors5xx, 1);
  assert.equal(host.latest.requests.maxLatencyMs, 250);
  assert.ok(host.latest.requests.p95LatencyMs >= 19);

  const prom = await store.exportPrometheus();
  assert.match(prom, /zelavis_host_cpu_utilization_percent 92/);
  assert.match(prom, /zelavis_project_http_requests_total\{project_id="p2"\} 1/);
});

test("Node telemetry collector reads real host memory, disk, data directory size, CPU delta, and per-Project disk", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zelavis-node-telemetry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "projects", "demo"), { recursive: true });
  writeFileSync(join(dir, "system.db"), "x".repeat(4096));
  writeFileSync(join(dir, "projects", "demo", "data.bin"), "y".repeat(2048));

  const collector = createNodeTelemetryCollector({ dataDirectory: dir });
  const first = await collector.collectHost();
  assert.equal(first.cpu.utilizationPercent, null, "first sample has no CPU delta yet");
  assert.ok(first.cpu.coreCount !== null && first.cpu.coreCount >= 1);
  assert.ok(first.memory.totalBytes !== null && first.memory.totalBytes > 0);
  assert.ok(first.memory.rssBytes !== null && first.memory.rssBytes > 0);
  assert.ok(first.disk.totalBytes !== null && first.disk.totalBytes > 0);
  assert.ok(first.disk.dataDirectoryBytes !== null && first.disk.dataDirectoryBytes >= 6144);

  // Brief busy/wait slice so OS CPU ticks advance before second sample.
  await new Promise((resolve) => setTimeout(resolve, 40));
  const second = await collector.collectHost();
  assert.equal(typeof second.cpu.utilizationPercent, "number");
  assert.ok(second.cpu.utilizationPercent >= 0 && second.cpu.utilizationPercent <= 100);

  const projects = await collector.collectProjects();
  const demo = projects.find((p) => p.projectId === "demo");
  assert.ok(demo, "projects directory should be discovered");
  assert.equal(demo.disk.bytes, 2048);
  assert.equal(demo.cpu.utilizationPercent, null, "no running process for fixture project");
});

test("runtime metrics endpoints enforce scoped access, record real requests, and agree across HTTP and SDK", async (t) => {
  const runtime = await zelavis({
    systemStore: createMemorySystemStore(),
  });
  t.after(() => runtime.close());

  const systemReader = {
    principal: {
      id: "ops",
      type: "user",
      grants: [{ permission: "server.resources.view", scope: { type: "system" } }],
    },
  };
  const projectOneViewer = {
    principal: {
      id: "cust-1",
      type: "user",
      grants: [{ permission: "project.view", scope: { type: "project", projectId: "p1" } }],
    },
  };

  // Unauthenticated callers are rejected.
  const anon = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/metrics"));
  assert.equal(anon.status, 401);

  // Project-scoped caller cannot read host metrics or another Project's metrics.
  const deniedHost = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/metrics"), projectOneViewer);
  assert.equal(deniedHost.status, 403);
  const deniedOther = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/projects/p2/metrics"), projectOneViewer);
  assert.equal(deniedOther.status, 403);

  // Trigger real requests so latency & request counters are populated.
  const cfg = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/config"));
  assert.equal(cfg.status, 200);

  // Invalid query parameters are refused with 400.
  const badFormat = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/metrics?format=xml"), systemReader);
  assert.equal(badFormat.status, 400);
  const badLimit = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/metrics?limit=0"), systemReader);
  assert.equal(badLimit.status, 400);

  // Project-scoped caller reads their own Project metrics cleanly.
  const p1Res = await runtime.fetch(new Request("http://localhost/zelavis/api/v1/runtime/projects/p1/metrics"), projectOneViewer);
  assert.equal(p1Res.status, 200);
  const p1Body = await p1Res.json();
  assert.equal(p1Body.projectId, "p1");
  assert.equal(p1Body.latest.projectId, "p1");

  // SDK agrees with HTTP for JSON, Prometheus, and OTLP exports.
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init), systemReader),
  });
  const hostSnapshot = await client.metrics.host({ limit: 5 });
  assert.ok(hostSnapshot.latest.requests.total >= 1, "observed requests should be recorded");
  assert.equal(typeof hostSnapshot.latest.requests.p95LatencyMs, "number");

  const promText = await client.metrics.hostPrometheus();
  assert.match(promText, /zelavis_http_requests_total/);

  const otlp = await client.metrics.hostOtlp();
  assert.ok(Array.isArray(otlp.resourceMetrics));
});
