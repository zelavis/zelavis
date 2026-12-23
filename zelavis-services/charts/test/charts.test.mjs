import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Zelavis } from "zelavis";
import {
  ChartsAuthorizationError,
  ChartsValidationError,
  createChartsEngine,
  createChartsPlugin,
  exportResultFrame,
  validateChartSpecV1,
} from "../dist/index.js";

test("@zelavis/charts package manifest declares standard plugin metadata with zero runtime dependencies", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.name, "@zelavis/charts");
  assert.equal(pkg.zelavis.kind, "plugin");
  assert.equal(pkg.zelavis.namespace, "charts");
  assert.equal(pkg.dependencies, undefined);
});

test("ChartSpecV1 validation rejects invalid inputs and accepts telemetry/documents/columns/measures specs", () => {
  assert.throws(() => validateChartSpecV1({ version: 2 }), ChartsValidationError);
  assert.throws(
    () =>
      validateChartSpecV1({
        version: 1,
        id: "bad",
        title: "Bad",
        kind: "bar",
        source: { provider: "documents", tenantId: "t1", collection: "orders", aggregation: "sum" },
      }),
    ChartsValidationError,
  );

  const valid = validateChartSpecV1({
    version: 1,
    id: "cpu-trend",
    title: "Host CPU",
    kind: "line",
    source: { provider: "telemetry", scope: "host", series: "cpu" },
    limit: 60,
    cacheTtlSeconds: 15,
  });
  assert.equal(valid.id, "cpu-trend");
  assert.equal(valid.source.provider, "telemetry");
});

test("ChartsEngine enforces per-execution re-authorization and isolates cache keys by principal and scope", async () => {
  let providerCalls = 0;
  let clock = 1_700_000_000_000;

  const engine = createChartsEngine({
    now: () => clock,
    providers: {
      telemetry: () => {
        providerCalls += 1;
        return {
          columns: [
            { name: "timestamp", type: "timestamp" },
            { name: "cpuPercent", type: "number", unit: "%" },
          ],
          rows: [
            ["2026-12-09T09:00:00.000Z", 22.5],
            ["2026-12-09T09:01:00.000Z", 31.0],
          ],
        };
      },
      documents: () => {
        providerCalls += 1;
        return {
          columns: [
            { name: "status", type: "string" },
            { name: "count", type: "number" },
          ],
          rows: [
            ["paid", 18],
            ["pending", 4],
          ],
        };
      },
      columns: () => ({
        columns: [
          { name: "sku", type: "string" },
          { name: "price", type: "number" },
        ],
        rows: [["SKU-1", 49]],
      }),
      measures: () => ({
        columns: [
          { name: "region", type: "string" },
          { name: "revenue", type: "number" },
        ],
        rows: [["eu", 12000]],
      }),
    },
  });

  const hostSpec = {
    version: 1,
    id: "host-cpu",
    title: "Host CPU %",
    kind: "line",
    source: { provider: "telemetry", scope: "host", series: "cpu" },
    cacheTtlSeconds: 60,
  };

  const opsPrincipal = {
    id: "ops-1",
    type: "user",
    permissions: ["charts.view", "server.resources.view"],
  };
  const opsPrincipal2 = {
    id: "ops-2",
    type: "user",
    permissions: ["charts.view", "server.resources.view"],
  };
  const viewerOnly = {
    id: "viewer-1",
    type: "user",
    permissions: ["charts.view"],
  };

  // First execution populates scoped cache
  const first = await engine.execute(hostSpec, { principal: opsPrincipal });
  assert.equal(first.meta.cacheHit, false);
  assert.equal(first.meta.rowCount, 2);
  assert.equal(providerCalls, 1);

  // Same principal hits cache
  const second = await engine.execute(hostSpec, { principal: opsPrincipal });
  assert.equal(second.meta.cacheHit, true);
  assert.equal(providerCalls, 1);

  // Different principal does NOT share ops-1's cache entry
  const third = await engine.execute(hostSpec, { principal: opsPrincipal2 });
  assert.equal(third.meta.cacheHit, false);
  assert.equal(providerCalls, 2);

  // Principal missing server.resources.view is refused BEFORE reading cache
  await assert.rejects(
    engine.execute(hostSpec, { principal: viewerOnly }),
    ChartsAuthorizationError,
  );

  // Revoking ops-1's permission denies even when cache is still warm
  await assert.rejects(
    engine.execute(hostSpec, { principal: { id: "ops-1", type: "user", permissions: ["charts.view"] } }),
    ChartsAuthorizationError,
  );

  // Documents, columns, and measures providers require database.read
  const dbPrincipal = { id: "analyst", type: "user", permissions: ["charts.view", "database.read"] };
  const docFrame = await engine.execute(
    {
      version: 1,
      id: "orders-by-status",
      title: "Orders by status",
      kind: "bar",
      source: { provider: "documents", tenantId: "default", collection: "orders", groupBy: "status", aggregation: "count" },
    },
    { principal: dbPrincipal },
  );
  assert.equal(docFrame.meta.provider, "documents");
  assert.equal(docFrame.rows.length, 2);

  const colFrame = await engine.execute(
    {
      version: 1,
      id: "catalog-prices",
      title: "Catalog prices",
      kind: "table",
      source: { provider: "columns", tenantId: "default", collection: "products", columns: ["sku", "price"] },
    },
    { principal: dbPrincipal },
  );
  assert.equal(colFrame.meta.provider, "columns");

  const measureFrame = await engine.execute(
    {
      version: 1,
      id: "revenue-by-region",
      title: "Revenue by region",
      kind: "bar",
      source: { provider: "measures", tenantId: "default", collection: "orders", measure: "revenue", groupBy: "region" },
    },
    { principal: dbPrincipal },
  );
  assert.equal(measureFrame.meta.provider, "measures");

  // Exports: JSON, CSV, SVG
  const csv = exportResultFrame(docFrame, "csv");
  assert.equal(csv.contentType, "text/csv; charset=utf-8");
  assert.match(csv.body, /^status,count\r\npaid,18\r\npending,4$/);

  const svg = exportResultFrame(docFrame, "svg");
  assert.equal(svg.contentType, "image/svg+xml; charset=utf-8");
  assert.match(svg.body, /^<svg /);
  assert.match(svg.body, /Orders by status/);

  // Dashboards + Schedules with live re-authorization
  engine.saveChart(hostSpec);
  const dashboard = engine.saveDashboard({
    id: "ops-overview",
    title: "Operations",
    panels: [{ id: "p1", specId: "host-cpu", colSpan: 6, rowSpan: 4 }],
  });
  assert.equal(dashboard.panels.length, 1);

  engine.createSchedule({
    id: "hourly-cpu-csv",
    specId: "host-cpu",
    format: "csv",
    intervalMinutes: 60,
    ownerId: "ops-1",
  });

  // Not yet due
  const early = await engine.runDueSchedules({ resolvePrincipal: () => opsPrincipal });
  assert.equal(early.executed, 0);

  // Advance clock past interval -> executes & delivers CSV
  clock += 61 * 60_000;
  const delivered = [];
  const due = await engine.runDueSchedules({
    resolvePrincipal: (id) => (id === "ops-1" ? opsPrincipal : undefined),
    onExport: (schedule, output) => {
      delivered.push({ id: schedule.id, format: output.format, rows: output.rowCount });
    },
  });
  assert.equal(due.executed, 1);
  assert.equal(due.failed.length, 0);
  assert.deepEqual(delivered, [{ id: "hourly-cpu-csv", format: "csv", rows: 2 }]);
});

test("@zelavis/charts plugin mounts routes under /plugins/charts and enforces permissions", async (t) => {
  const plugin = createChartsPlugin({
    providers: {
      telemetry: () => ({
        columns: [
          { name: "timestamp", type: "timestamp" },
          { name: "requests", type: "number" },
        ],
        rows: [["2026-12-09T09:00:00.000Z", 142]],
      }),
    },
  });

  const runtime = new Zelavis({
    adapter: {
      name: "charts-test-adapter",
      resolve() {
        return {
          resolvePrincipal: () => ({
            id: "owner",
            type: "user",
            permissions: ["charts.view", "charts.manage", "server.resources.view"],
          }),
          serviceRegistry: {
            catalog: [{
              service: {
                name: "@zelavis/charts",
                version: "1.0.0-alpha.1",
                kind: "plugin",
                namespace: "charts",
                capabilities: ["api:routes", "dashboard:menu"],
                ...plugin,
              },
              status: "installed",
              source: "official",
              order: 0,
            }],
            store: {
              read: () => [{ name: "@zelavis/charts", status: "installed", order: 0 }],
              write: (entries) => entries,
            },
          },
        };
      },
    },
  });
  t.after(() => runtime.close());

  const queryRes = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/plugins/charts/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        id: "req-rate",
        title: "Requests",
        kind: "stat",
        source: { provider: "telemetry", scope: "host", series: "requests" },
      }),
    }),
  );
  assert.equal(queryRes.status, 200);
  const queryJson = await queryRes.json();
  assert.equal(queryJson.frame.rows[0][1], 142);

  const exportRes = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/plugins/charts/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        format: "svg",
        spec: {
          version: 1,
          id: "req-rate",
          title: "Requests",
          kind: "bar",
          source: { provider: "telemetry", scope: "host", series: "requests" },
        },
      }),
    }),
  );
  assert.equal(exportRes.status, 200);
  assert.match(exportRes.headers.get("content-type") ?? "", /image\/svg\+xml/);
  assert.match(await exportRes.text(), /^<svg /);
});
