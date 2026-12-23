import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { createConnection, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { createHttpPoolQuorum, httpPoolLeaseMs } from "../../packages/zelavis/dist/platform/http-pool-quorum.js";
import {
  DEFAULT_INGRESS_TEMPLATE_DIR,
  PUBLIC_INGRESS_TARGETS,
  analyzeObserverTimeline,
  createPrivateReadinessHandler,
  preflightPublicIngressLab,
  runPublicIngressLiveMatrix,
  summarizeTimingDistribution,
  validateLeaseMs,
  validatePublicIngressTemplates,
} from "../scripts/qualify-public-ingress.mjs";
import { EXIT_INVALID, LabInputError, validateLabData } from "../scripts/failover/lab.mjs";

const execFileAsync = promisify(execFile);
const RUNNER_PATH = resolve(new URL("../scripts/qualify-public-ingress.mjs", import.meta.url).pathname);

async function makeTlsCert(dir, cn) {
  const keyFile = join(dir, `${cn}.key`);
  const certFile = join(dir, `${cn}.crt`);
  await execFileAsync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "1", "-subj", `/CN=${cn}`,
    "-addext", `subjectAltName=DNS:${cn},IP:127.0.0.1`,
    "-keyout", keyFile, "-out", certFile,
  ]);
  return {
    key: await readFile(keyFile, "utf8"),
    cert: await readFile(certFile, "utf8"),
  };
}

function sendHttps({ port, path = "/", method = "GET", headers = {}, body, ca, servername, timeoutMs = 2000 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpsRequest({
      host: "127.0.0.1",
      port,
      path,
      method,
      headers,
      ca,
      servername,
      rejectUnauthorized: true,
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolvePromise({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("timeout", () => {
      req.destroy(new Error("request timeout"));
    });
    req.on("error", rejectPromise);
    if (body) req.write(body);
    req.end();
  });
}

test("public ingress templates pass offline validation, ingress example imports cleanly, and unsafe tampering is rejected", async (t) => {
  const valid = await validatePublicIngressTemplates(DEFAULT_INGRESS_TEMPLATE_DIR);
  assert.equal(valid.valid, true, valid.findings.join("\n"));

  // Verify the operator reference service resolves only public zelavis exports and imports cleanly.
  const ingressExample = await import("../ha/ingress/ingress-service-example.mjs");
  assert.equal(typeof ingressExample.startReplicatedIngressNode, "function");
  assert.equal(typeof ingressExample.loadTlsPair, "function");

  const scratch = await mkdtemp(join(tmpdir(), "zv-ingress-tpl-"));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await cp(DEFAULT_INGRESS_TEMPLATE_DIR, scratch, { recursive: true });
  const cfgPath = join(scratch, "haproxy-public.cfg");
  const badCfg = (await readFile(cfgPath, "utf8"))
    .replaceAll("retries 0", "retries 2")
    .replaceAll("verify required", "verify none");
  await writeFile(cfgPath, badCfg);

  const invalid = await validatePublicIngressTemplates(scratch);
  assert.equal(invalid.valid, false);
  assert.ok(invalid.findings.some((f) => /retries 0/i.test(f)));
  assert.ok(invalid.findings.some((f) => /verified TLS/i.test(f)));
});

test("delayed old-owner reply across epoch switch never reaches either observer, minority fails closed, and restored majority recovers cleanly", async () => {
  const projectId = "web-pool";
  const artifact = "a".repeat(64);
  const binding = "b".repeat(64);
  const lock = "c".repeat(64);

  let state = { revision: "0", live: false };
  let majorityAvailable = true;
  let forceExpiry = false;

  const quorum = {
    async read() {
      if (!majorityAvailable) throw new Error("etcd quorum lost");
      return structuredClone(state);
    },
    async commit(previous, value, live) {
      if (forceExpiry) {
        state.live = false;
        return false;
      }
      if (!majorityAvailable || previous.revision !== state.revision || previous.live !== state.live) return false;
      state = { revision: String(Number(state.revision) + 1), value: JSON.parse(JSON.stringify(value)), live };
      return true;
    },
  };

  const ingressA = await createHttpPoolQuorum({ projectId, artifact, binding, nodes: ["coord-a", "coord-b"], quorum, initialize: true, leaseMs: 3000 });
  const ingressB = await createHttpPoolQuorum({ projectId, artifact, binding, nodes: ["coord-a", "coord-b"], quorum, leaseMs: 3000 });
  const ingressC = await createHttpPoolQuorum({ projectId, artifact, binding, nodes: ["coord-a", "coord-b"], quorum, leaseMs: 3000 });

  const cmd = (ingress, node, method, epoch) => ingress.command(node, {
    method, projectId, artifact, lock, session: `${node}-sess`, epoch,
  });

  await cmd(ingressA, "coord-a", "join", 0);
  await cmd(ingressB, "coord-b", "join", 0);
  const first = await cmd(ingressA, "coord-a", "acquire", 0);
  assert.equal(first.granted, true);
  assert.equal(first.placement.epoch, 1);

  // Two independent observers start requests against epoch 1 while old owner holds replies
  const started1 = Promise.withResolvers();
  const started2 = Promise.withResolvers();
  const delayedReply1 = Promise.withResolvers();
  const delayedReply2 = Promise.withResolvers();

  const obs1 = ingressB.route(async (owner) => {
    started1.resolve(owner.epoch);
    return delayedReply1.promise;
  });
  const obs2 = ingressC.route(async (owner) => {
    started2.resolve(owner.epoch);
    return delayedReply2.promise;
  });
  assert.deepEqual(await Promise.all([started1.promise, started2.promise]), [1, 1]);

  // Lease expires and coord-b acquires epoch 2
  forceExpiry = true;
  assert.equal((await cmd(ingressA, "coord-a", "renew", 1)).granted, false);
  forceExpiry = false;
  const second = await cmd(ingressB, "coord-b", "acquire", 1);
  assert.equal(second.granted, true);
  assert.equal(second.placement.epoch, 2);

  // Delayed old-owner replies finish after epoch switch -> BOTH observers MUST reject them (zero stale successes)
  delayedReply1.resolve("stale-body-1");
  delayedReply2.resolve("stale-body-2");
  await assert.rejects(obs1);
  await assert.rejects(obs2);

  // Fresh requests serve epoch 2 on coord-b
  assert.equal(await ingressC.route(async (owner) => `${owner.nodeId}:${owner.epoch}`), "coord-b:2");

  // Partition two voters (minority) -> fail closed
  majorityAvailable = false;
  await assert.rejects(ingressA.route(async () => "should-not-pass"));
  await assert.rejects(ingressB.route(async () => "should-not-pass"));

  // Restore majority -> traffic resumes at epoch 2, returning coord-a stays standby
  majorityAvailable = true;
  assert.equal((await cmd(ingressA, "coord-a", "renew", 1)).granted, false);
  assert.equal(await ingressA.route(async (owner) => `${owner.nodeId}:${owner.epoch}`), "coord-b:2");
});

test("private readiness probe returns 204 when active, 503 on voter loss or probe timeout, and hides metadata; TCP passthrough never duplicates POST", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "zv-ingress-live-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tls = await makeTlsCert(dir, "public.zelavis.invalid");

  let voterHealthy = true;
  let probeDelayMs = 0;
  let postReceipts = 0;

  const mockWitness = {
    async current() {
      if (probeDelayMs > 0) await new Promise((r) => setTimeout(r, probeDelayMs));
      if (!voterHealthy) throw new Error("local voter unreachable");
      return { nodeId: "coord-a", epoch: 1, state: "active" };
    },
  };

  // Private readiness HTTPS listener
  const readinessServer = createHttpsServer(
    { cert: tls.cert, key: tls.key },
    createPrivateReadinessHandler(mockWitness, { timeoutMs: 250 }),
  ).listen(0, "127.0.0.1");
  await once(readinessServer, "listening");
  t.after(() => readinessServer.close());

  const readyPort = readinessServer.address().port;

  // Healthy -> 204 with empty body and zero owner metadata
  const ok = await sendHttps({ port: readyPort, path: "/_qualification/ready", ca: tls.cert, servername: "public.zelavis.invalid" });
  assert.equal(ok.status, 204);
  assert.equal(ok.body, "");
  assert.equal(ok.headers["x-owner"], undefined);

  // Admin path on readiness listener -> 404
  const admin = await sendHttps({ port: readyPort, path: "/zelavis/api/v1/runtime/config", ca: tls.cert, servername: "public.zelavis.invalid" });
  assert.equal(admin.status, 404);

  // Local voter down while HTTPS listener stays open -> 503
  voterHealthy = false;
  const unhealthy = await sendHttps({ port: readyPort, path: "/_qualification/ready", ca: tls.cert, servername: "public.zelavis.invalid" });
  assert.equal(unhealthy.status, 503);

  // Delayed health probe exceeding timeout -> 503
  voterHealthy = true;
  probeDelayMs = 600;
  const timedOut = await sendHttps({ port: readyPort, path: "/_qualification/ready", ca: tls.cert, servername: "public.zelavis.invalid" });
  assert.equal(timedOut.status, 503);
  probeDelayMs = 0;

  // Simulate two backend HTTPS ingresses behind a non-retrying TCP passthrough balancer (retries 0)
  let dropFirstPostConnection = true;
  const backendA = createHttpsServer({ cert: tls.cert, key: tls.key }, (req, res) => {
    if (req.method === "POST") {
      postReceipts += 1;
      if (dropFirstPostConnection) {
        dropFirstPostConnection = false;
        req.socket.destroy(); // Abrupt connection reset mid-POST
        return;
      }
      res.writeHead(200).end("post-ok");
      return;
    }
    res.writeHead(200).end("ingress-a");
  }).listen(0, "127.0.0.1");
  const backendB = createHttpsServer({ cert: tls.cert, key: tls.key }, (_req, res) => {
    res.writeHead(200).end("ingress-b");
  }).listen(0, "127.0.0.1");
  await Promise.all([once(backendA, "listening"), once(backendB, "listening")]);
  t.after(() => { backendA.close(); backendB.close(); });

  let activeBackendPort = backendA.address().port;
  const frontendProxy = createTcpServer((clientSocket) => {
    // Non-retrying TCP passthrough (matches haproxy retries 0)
    const upstream = createConnection({ host: "127.0.0.1", port: activeBackendPort });
    clientSocket.pipe(upstream);
    upstream.pipe(clientSocket);
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  }).listen(0, "127.0.0.1");
  await once(frontendProxy, "listening");
  t.after(() => frontendProxy.close());

  const frontPort = frontendProxy.address().port;

  // Uniquely tagged POST across connection reset MUST fail to caller and NEVER be duplicated (postReceipts === 1)
  await assert.rejects(() => sendHttps({
    port: frontPort,
    method: "POST",
    path: "/submit",
    headers: { "x-idempotency-tag": "post-unique-001" },
    body: "payload",
    ca: tls.cert,
    servername: "public.zelavis.invalid",
  }));
  assert.equal(postReceipts, 1, "non-retrying TCP balancer must not duplicate non-idempotent POST");

  // Switch active backend after ingress A fails -> public hostname & TLS chain remain valid on ingress B
  activeBackendPort = backendB.address().port;
  const failoverReply = await sendHttps({ port: frontPort, path: "/", ca: tls.cert, servername: "public.zelavis.invalid" });
  assert.equal(failoverReply.status, 200);
  assert.equal(failoverReply.body, "ingress-b");
});

test("observer timeline handles out-of-order events, detects stale successes & false elections, and grades percentiles with timeouts as misses", () => {
  // Out-of-order events across a coordinator failover from epoch 1 -> epoch 2
  const timeline = analyzeObserverTimeline([
    { atMs: 1600, status: 200, epoch: 2 },
    { atMs: 100, status: 200, epoch: 1 },
    { atMs: 1200, status: 503 },
    { atMs: 1100, timedOut: true },
    { atMs: 1500, status: 200, epoch: 2 },
    { atMs: 1700, status: 200, epoch: 2, fullRedundancy: true },
    { atMs: 900, status: 200, epoch: 1 },
  ], {
    faultRequestedMs: 1000,
    faultConfirmedMs: 1050,
    oldEpoch: 1,
    expectedEpochAfter: 2,
    consecutiveRequired: 3,
  });

  assert.equal(timeline.lastGoodMs, 900);
  assert.equal(timeline.firstSuccessMs, 500);
  assert.equal(timeline.stableMs, 700);
  assert.equal(timeline.fullRedundancyRestoredMs, 700);
  assert.equal(timeline.staleSuccesses, 0);
  assert.equal(timeline.timeouts, 1);
  assert.equal(timeline.safe, true);

  // Stale success from old epoch after fault MUST flag safe: false
  const stale = analyzeObserverTimeline([
    { atMs: 1100, status: 200, epoch: 1 },
    { atMs: 1500, status: 200, epoch: 2 },
  ], { faultRequestedMs: 1000, oldEpoch: 1, expectedEpochAfter: 2 });
  assert.equal(stale.staleSuccesses, 1);
  assert.equal(stale.safe, false);

  // Zero-fault overload control detecting an unplanned promotion (false election)
  const overload = analyzeObserverTimeline([
    { atMs: 100, status: 200, epoch: 1 },
    { atMs: 200, status: 200, epoch: 2 },
  ], { oldEpoch: 1 });
  assert.equal(overload.unplannedPromotions, 1);
  assert.equal(overload.safe, false);

  // Percentile grading across 20 trials: passes target when all <= p95, misses when a timeout occurs
  const goodTrials = Array.from({ length: 20 }, (_, i) => ({ firstSuccessMs: 400 + i * 50, staleSuccesses: 0 }));
  const goodDist = summarizeTimingDistribution(goodTrials, PUBLIC_INGRESS_TARGETS.p95IngressOrFrontendLossMs);
  assert.equal(goodDist.sampleCount, 20);
  assert.equal(goodDist.meetsMinSamples, true);
  assert.equal(goodDist.timeoutCount, 0);
  assert.equal(goodDist.passedTarget, true);

  const missedDist = summarizeTimingDistribution([...goodTrials.slice(0, 19), { firstSuccessMs: null, staleSuccesses: 0 }], 2000);
  assert.equal(missedDist.timeoutCount, 1);
  assert.equal(missedDist.passedTarget, false, "timeouts must count as misses");
});

test("rejects mismatched lease, duplicate target, local-only origin/observer; CLI --check exits 2 without inventory and cleans up on interruption", async (t) => {
  // Lease validation matches httpPoolLeaseMs
  assert.equal(validateLeaseMs(3000), httpPoolLeaseMs(3000));
  assert.equal(validateLeaseMs(2000), httpPoolLeaseMs(2000));
  for (const bad of [0, 1500, 2500, 60000, "invalid"]) {
    assert.throws(() => validateLeaseMs(bad), LabInputError);
  }

  // Local-only origin and observer inside serving set rejected
  const baseLab = {
    runId: randomUUID(),
    disposable: true,
    hosts: [
      { id: "pool-a", ssh: "ssh-a", machineId: "m-a", failureDomain: "az-1" },
      { id: "pool-b", ssh: "ssh-b", machineId: "m-b", failureDomain: "az-2" },
      { id: "pool-c", ssh: "ssh-c", machineId: "m-c", failureDomain: "az-3" },
      { id: "obs-1", ssh: "ssh-obs", machineId: "m-obs", failureDomain: "ext-1" },
    ],
    origin: "https://qualify.zelavis.invalid",
    observers: ["obs-1"],
  };
  assert.throws(
    () => validateLabData({ ...baseLab, origin: "https://127.0.0.1:19445" }, { requireOrigin: true, requirePublicOrigin: true }),
    LabInputError,
  );
  assert.throws(
    () => validateLabData({ ...baseLab, observers: ["pool-a"] }, { requireObservers: true, servingCount: 3 }),
    LabInputError,
  );

  // CLI --check without ZELAVIS_LAB_FILE exits 2 with redacted JSON and zero mutation
  const env = { ...process.env };
  delete env.ZELAVIS_LAB_FILE;
  let exitCode = 0;
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(process.execPath, [RUNNER_PATH, "--check"], { env, encoding: "utf8" }));
  } catch (error) {
    exitCode = error.code;
    stdout = error.stdout ?? "";
  }
  assert.equal(exitCode, EXIT_INVALID);
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.outcome, "blocked");
  assert.equal(parsed.cleanup, "untouched");

  // Mocked live matrix interruption restores injected faults and cleans up in reverse order
  const stateDir = await mkdtemp(join(tmpdir(), "zv-ingress-run-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const validatedLab = validateLabData(baseLab, {
    minHosts: 4,
    requireOrigin: true,
    requirePublicOrigin: true,
    requireObservers: true,
    servingCount: 3,
  });
  const mockSsh = async (alias) => ({ "ssh-a": "m-a", "ssh-b": "m-b", "ssh-c": "m-c", "ssh-obs": "m-obs" }[alias]);

  const preflight = await preflightPublicIngressLab(validatedLab, { sshRunner: mockSsh, leaseMs: 3000 });
  assert.equal(preflight.ok, true);

  const trace = [];
  const interrupted = await runPublicIngressLiveMatrix(validatedLab, {
    stateDir,
    sshRunner: mockSsh,
    leaseMs: 3000,
    runtime: "module",
    installSignalHandlers: false,
    faultDriver: async (_lab, ctx) => {
      ctx.stopLoad(() => trace.push("stop-probes"));
      await ctx.recordFault("drop-ingress", "pool-a", () => trace.push("restore-ingress"));
      ctx.recheckAuthority(() => { trace.push("recheck-etcd-quorum"); return true; });
      await ctx.registerResource("observer-stream", () => trace.push("close-observer"));
      ctx.abort("stalled observer timeout");
      throw new Error("stalled observer");
    },
  });
  assert.equal(interrupted.outcome, "fail");
  assert.equal(interrupted.cleanup, "clean");
  assert.deepEqual(trace, ["stop-probes", "restore-ingress", "recheck-etcd-quorum", "close-observer"]);
});
