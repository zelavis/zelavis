import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { installAsyncPluginContextStorage } from "../dist/adapters/services/_async-plugin-context.js";
import {
  createNodePluginWorkerIsolate,
  installNodePluginWorkerIsolate,
} from "../dist/adapters/services/_plugin-worker-isolate.js";
import {
  getPluginIsolateEvaluator,
  intersectPluginGrants,
  PluginIsolateOverloadError,
  PluginIsolateRevokedError,
  PluginIsolateTimeoutError,
  PluginIsolateValidationError,
  setPluginIsolateEvaluator,
} from "../dist/core/service/isolate.js";
import { loadPluginPackage, ZelavisPluginAdmissionError } from "../dist/service.js";

installAsyncPluginContextStorage();

function writePluginModule(dir, fileName, source) {
  const filePath = join(dir, fileName);
  writeFileSync(filePath, source, "utf8");
  return filePath;
}

const makeManifest = (namespace, permissions = []) => ({
  name: `@isolate/${namespace}`,
  version: "1.0.0",
  type: "module",
  exports: "./index.js",
  zelavis: {
    kind: "plugin",
    namespace,
    ...(permissions.length > 0 ? { principal: { permissions } } : {}),
  },
});

test("synchronous infinite loop is terminated in a worker without blocking the host event loop, and worker pool recovers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zelavis-worker-isolate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const isolate = createNodePluginWorkerIsolate({ maxWorkers: 1, maxQueueSize: 4 });
  t.after(() => isolate.close());

  const hangFile = writePluginModule(dir, "hang.mjs", "while (true) {} export default {};");
  const healthyFile = writePluginModule(
    dir,
    "healthy.mjs",
    "export function compute(payload, ctx) { return { sum: payload.a + payload.b, grants: ctx.grants }; }",
  );

  // Confirm host event loop timers keep ticking while the worker spins synchronously.
  let hostTicks = 0;
  const ticker = setInterval(() => {
    hostTicks += 1;
  }, 15);
  try {
    await assert.rejects(
      isolate.preflight({
        manifest: makeManifest("hang"),
        entrypoint: hangFile,
        timeoutMs: 120,
      }),
      (error) => error instanceof PluginIsolateTimeoutError && error.packageName === "@isolate/hang",
    );
  } finally {
    clearInterval(ticker);
  }
  assert.ok(hostTicks >= 2, `host event loop should stay responsive during worker spin (ticks=${hostTicks})`);

  // Immediately after termination, the pool spawns a fresh healthy worker and succeeds.
  const result = await isolate.invoke({
    packageName: "@isolate/healthy",
    entrypoint: healthyFile,
    exportName: "compute",
    payload: { a: 20, b: 22 },
    requestedGrants: ["database.read", "database.write", "*"],
    allowedGrants: ["database.read", "storage.read"],
    requiredGrants: ["database.read"],
  });
  assert.deepEqual(result, { sum: 42, grants: ["database.read"] });
  assert.deepEqual(
    intersectPluginGrants(["b", "a", "*", "a"], ["a", "*"]),
    ["a"],
  );

  const stats = isolate.stats();
  assert.equal(stats.terminated, 1);
  assert.equal(stats.recovered, 1);
  assert.equal(stats.active, 0);
});

test("worker isolate enforces overload limits, grant validation, mid-flight revocation, and strict result validation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zelavis-worker-controls-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const isolate = createNodePluginWorkerIsolate({
    maxWorkers: 1,
    maxQueueSize: 1,
    revocationPollMs: 15,
    maxResultBytes: 512,
  });
  t.after(() => isolate.close());

  const slowFile = writePluginModule(
    dir,
    "slow.mjs",
    "export function wait(payload) { return new Promise((resolve) => setTimeout(() => resolve({ ok: payload.tag }), payload.ms)); }",
  );
  const bigFile = writePluginModule(
    dir,
    "big.mjs",
    "export function huge() { return { blob: 'x'.repeat(2048) }; }",
  );
  const protoFile = writePluginModule(
    dir,
    "proto.mjs",
    "export function bad() { const o = {}; Object.defineProperty(o, '__proto__', { value: { admin: true }, enumerable: true }); return o; }",
  );

  // Overload handling: 1 active + 1 queued succeed; 3rd concurrent request fails fast.
  const first = isolate.invoke({
    packageName: "@isolate/slow",
    entrypoint: slowFile,
    exportName: "wait",
    payload: { tag: "first", ms: 120 },
  });
  const second = isolate.invoke({
    packageName: "@isolate/slow",
    entrypoint: slowFile,
    exportName: "wait",
    payload: { tag: "second", ms: 20 },
  });
  await assert.rejects(
    isolate.invoke({
      packageName: "@isolate/slow",
      entrypoint: slowFile,
      exportName: "wait",
      payload: { tag: "third", ms: 20 },
    }),
    (error) => error instanceof PluginIsolateOverloadError,
  );
  assert.deepEqual(await first, { ok: "first" });
  assert.deepEqual(await second, { ok: "second" });
  assert.equal(isolate.stats().rejectedOverload, 1);

  // Grant intersection failure when a required grant is not allowed.
  await assert.rejects(
    isolate.invoke({
      packageName: "@isolate/slow",
      entrypoint: slowFile,
      exportName: "wait",
      payload: { tag: "denied", ms: 5 },
      requestedGrants: ["database.read", "database.write"],
      allowedGrants: ["database.read"],
      requiredGrants: ["database.write"],
    }),
    (error) => error instanceof PluginIsolateValidationError && /unapproved grants: database\.write/.test(error.message),
  );

  // Mid-flight revocation terminates the running worker and rejects the call.
  let revoked = false;
  const revoking = isolate.invoke({
    packageName: "@isolate/slow",
    entrypoint: slowFile,
    exportName: "wait",
    payload: { tag: "revoked", ms: 400 },
    isRevoked: () => revoked,
  });
  setTimeout(() => {
    revoked = true;
  }, 40);
  await assert.rejects(
    revoking,
    (error) => error instanceof PluginIsolateRevokedError,
  );

  // Oversized result validation.
  await assert.rejects(
    isolate.invoke({
      packageName: "@isolate/big",
      entrypoint: bigFile,
      exportName: "huge",
      payload: {},
    }),
    (error) => error instanceof PluginIsolateValidationError && /exceeds the 512 byte limit/.test(error.message),
  );

  // Prototype-polluting key validation.
  await assert.rejects(
    isolate.invoke({
      packageName: "@isolate/proto",
      entrypoint: protoFile,
      exportName: "bad",
      payload: {},
    }),
    (error) => error instanceof PluginIsolateValidationError && /forbidden key "__proto__"/.test(error.message),
  );
});

test("loadPluginPackage preflights untrusted extension packages in the worker isolate and rejects synchronous hangs", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zelavis-load-isolate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = getPluginIsolateEvaluator();
  const isolate = installNodePluginWorkerIsolate({ maxWorkers: 1, maxQueueSize: 4 });
  t.after(async () => {
    setPluginIsolateEvaluator(previous);
    await isolate.close();
  });

  const hangDir = join(dir, "hang");
  const okDir = join(dir, "ok");
  rmSync(hangDir, { recursive: true, force: true });
  rmSync(okDir, { recursive: true, force: true });
  const { mkdirSync } = await import("node:fs");
  mkdirSync(hangDir, { recursive: true });
  mkdirSync(okDir, { recursive: true });
  writePluginModule(hangDir, "index.js", "while (true) {} export default {};");
  writePluginModule(okDir, "index.js", "export default { setup() {} };");

  await assert.rejects(
    loadPluginPackage({
      manifest: makeManifest("runaway"),
      packageDir: hangDir,
      scope: "extension",
      admissionTimeoutMs: 120,
    }),
    (error) =>
      error instanceof ZelavisPluginAdmissionError &&
      /exceeded the 120 ms deadline/.test(error.message),
  );

  // Subsequent healthy extension loads cleanly after worker recovery.
  const loaded = await loadPluginPackage({
    manifest: makeManifest("good"),
    packageDir: okDir,
    scope: "extension",
    admissionTimeoutMs: 2_000,
  });
  assert.equal(loaded.name, "@isolate/good");
  assert.equal(loaded.scope, "extension");
});
