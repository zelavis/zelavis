// Independent, disposable systemd services. Guest private keys stay on their hosts.
import { createServer } from "node:https";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { createInMemoryDomainBindingStore } from "../dist/domain-binding.js";
import { toNodeLikeWebRequest, sendNodeLikeResponse } from "../dist/adapters/network/node-http-shared.js";
import { createReplicatedHttpPoolWitness, createHttpPoolWitness, createHttpPoolPeer } from "../dist/adapters/node.js";
import { chmod, readFile, writeFile, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { withSignedOperation } from "./_signed-operation.mjs";
import { createProjectManager, createMemorySystemStore } from "../dist/index.js";
import { createFabricService } from "../dist/core/fabric/index.js";
import { createRemoteProjectAgent, createReplicaTransport, createHttpProjectRuntime } from "../dist/adapters/node.js";
import { probeProjectAgent } from "../dist/adapters/agent/_project-dispatch-https.js";
import { readOrCreatePlatformAuthorityKey } from "../dist/adapters/agent/_platform-authority-key.js";
import { createIsolationHost, createIsolationManager, createIsolationRuntime } from "../dist/isolation/index.js";
import { parseRecipeManifest } from "../dist/core/recipe/index.js";

const node = process.argv[2];
const primary = node === "primary";
const fileText = name => readFile(name, "utf8");
const config = JSON.parse(await fileText("config.json"));
const { id, addresses, certificates } = config;
const host = config.voter ?? node;
const ingressCertificates = config.ingress && Object.values(config.ingress);
const identity = node === "witness" && config.ingress
  ? { cert: config.ingress[host], key: await fileText("ingress.key") }
  : { cert: certificates[node], key: await fileText("private.key") };
const listen = async (server, port) => {
  server.listen(port, addresses[host]);
  await once(server, "listening");
};
// The embedded operation Agent listens for SIGTERM too. Keep it alive until
// the coordinator has stopped its replicas through signed operations.
const finished = once(process, node === "witness" ? "SIGTERM" : "SIGUSR2");
const ready = () => writeFile("ready", String(process.pid));
const digest = createHash("sha256").update(config.module).digest("hex");
const { image } = config;
const artifact = image ? image.split("@sha256:")[1] : digest;

if (node === "witness") {
  const domainBindings = createInMemoryDomainBindingStore([{ host: "pool.example.test", projectId: id,
    verifiedAt: new Date().toISOString(), verificationToken: "fixture" }]);
  const peers = Object.fromEntries(["primary", "secondary"].map(name =>
    [name, { origin: "https://" + addresses[name] + ":19443", cert: certificates[name] }]));
  const initialize = process.argv[3] === "initialize";
  const options = { initialize, identity, projectId: id, artifact, peers, domainBindings };
  const witness = config.ingress ? await createReplicatedHttpPoolWitness({
    ...options, ingressCertificates, leaseMs: config.leaseMs, etcd: { origin: "https://127.0.0.1:19379",
      clusterId: config.clusterId, ca: await fileText("server.pem"),
      cert: await fileText("client.pem"), key: await fileText("client.key") },
  }) : await createHttpPoolWitness({ ...options, directory: "./state" });
  if (initialize) await witness.close();
  else await serveWitness(witness);
} else {
  await runPeer();
  await writeFile("closed", "yes");
}

async function serveWitness(witness) {
  const siteTls = { cert: await fileText("site.pem"), key: await fileText("site.key") };
  const privateReadiness = config.ingress && Number.isSafeInteger(config.readinessPort) && config.readinessPort > 0;
  const readiness = privateReadiness
    ? createServer(siteTls, async (req, res) => {
        try {
          if (req.method !== "GET" || req.url !== "/_qualification/ready") {
            res.writeHead(404, { "cache-control": "no-store" }).end();
            return;
          }
          const owner = await witness.current().catch(() => undefined);
          res.writeHead(owner?.state === "active" ? 204 : 503, { "cache-control": "no-store" }).end();
        } catch { res.destroy(); }
      })
    : undefined;
  const site = createServer(siteTls, async (req, res) => {
    try {
      if (config.ingress && !privateReadiness && req.url === "/_qualification/ready") {
        const owner = await witness.current().catch(() => undefined);
        res.writeHead(owner?.state === "active" ? 204 : 503).end();
        return;
      }
      const request = await toNodeLikeWebRequest(req, { baseUrl: "https://" + req.headers.host });
      const response = await witness.forward(request);
      if (config.ingress) response.headers.set("x-test-ingress", host);
      await sendNodeLikeResponse(res, response, req.method);
    } catch { res.destroy(); }
  });
  await listen(witness.control, 19444);
  if (readiness) await listen(readiness, config.readinessPort);
  await listen(site, 19445);
  if (config.ingress) await writeFile("ingress-ready", "ok");
  else await ready();
  let last;
  const timer = setInterval(async () => {
    const owner = await witness.current().catch(() => undefined);
    const state = JSON.stringify({ node: owner?.nodeId, epoch: owner?.epoch, state: owner?.state });
    if (state !== last) { await writeFile("owner", state); last = state; }
  }, 250);
  await finished;
  clearInterval(timer);
  readiness?.close();
  site.close();
  await witness.close();
}

async function runPeer() {
  const store = createMemorySystemStore();
  const issued = await readOrCreatePlatformAuthorityKey("./signer");
  let manager, remote, destination, driver;
  const peer = createHttpPoolPeer({ store, projectId: id, identity, nodeId: node,
    ingressCertificates, leaseMs: config.leaseMs,
    witness: config.ingress ? { origin: "https://" + addresses[node] + ":19444", cert: config.ingress[node] }
      : { origin: "https://" + addresses.witness + ":19444", cert: certificates.witness },
    localPoolUrl: id => driver?.localPoolUrl(id), observeTraffic: id => manager?.observeProjectTraffic(id) });
  const { authority } = peer;
  const file = "/opt/zelavis/http/" + digest + ".mjs";
  if (!image) await writeFile(file, config.module, { flag: "wx", mode: 0o644 }).catch(async error => {
    if (error.code !== "EEXIST" || await readFile(file, "utf8") !== config.module) throw error;
  });
  if (!image) await chmod(file, 0o644);
  try {
    await withSignedOperation(image ? "zelavis.docker-project" : "zelavis.http-project", async (execute, worker) => {
      if (!primary) {
        remote = await createRemoteProjectAgent({ dataDirectory: worker.dataDirectory, host: addresses.secondary, port: 19442,
          agentId: "test-worker", nodeId: node, trust: () => config.trust, keyPem: await fileText("worker.key"),
          certPem: certificates.worker, httpReplicas: { artifacts: [artifact], endpoint: worker.endpoint } });
      } else {
        destination = { agentId: "test-worker", caPem: certificates.worker, url: "https://" + addresses.secondary + ":19442" };
      }
      driver = createHttpProjectRuntime({ store, execute, localNodeId: node, placementAuthority: authority,
        remote: primary ? createReplicaTransport({ localNodeId: node, destinations: { secondary: destination },
          keyId: issued.signer.keyId, privateKey: issued.signer.privateKey }) : undefined });
      const host = createIsolationHost({ host: { platform: "linux" }, httpRuntime: driver.driver, dockerRuntime: driver.driver, dockerProbe: driver.probe });
      const policy = createIsolationManager({ store, host });
      if (image) await policy.setPolicy({ docker: true });
      const runtime = createIsolationRuntime({ store, drivers: host.drivers });
      const install = parseRecipeManifest({ contract: 1, methods: [image ? { id: "web", driver: "oci", image, replicas: 2, requires: ["docker"] } : { id: "web", driver: "js", entry: "./server.mjs",
        httpModule: digest, replicas: 2, requires: [] }], ports: [{ name: "web", protocol: "http" }],
        software: [{ version: "1.0", sha256: digest, archive: "https://example.com/fixture", maxBytes: 10000 }] });
      const localNode = { id: node, roles: ["worker"], status: "ready" };
      const fabric = createFabricService({ localNode, inventory: { nodes: async () => {
        if (!primary) return [localNode];
        const health = await probeProjectAgent(destination, "secondary");
        return [localNode, { id: "secondary", roles: ["worker"], status: health.ready ? "ready" : "unavailable",
          labels: Object.fromEntries((health.replicaArtifacts ?? []).map(hash => ["zelavis.http." + hash, "ready"])) }];
      } } }).service;
      manager = await createProjectManager({ store, runtime, autoReconcile: false, authoritativePlacement: authority,
        dispatch: () => ({ localNodeId: node }), remoteHttpReplicas: primary, placement: () => fabric,
        isolationCapabilities: policy.projectCapabilities, resolveRuntimeIsolationMode: policy.resolveProjectIsolationMode,
        installHost: async () => ({ drivers: ["js", "oci"], requirements: ["docker"] }),
        projectRecipes: [{ specifier: "test/http", status: "available", source: "official", service: {
          name: "test/http", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"], install } } }] });
      try {
        await manager.create({ id, name: id, recipeName: "test/http", start: false });
        // The fixture reconstructs local state from scratch on each boot.
        // Docker retains exited containers after power loss. Retire this
        // coordinator's two local slots before it can join as a standby.
        // Worker grants have separate identities and expire independently.
        if (image) await runtime.stop(id);
        await listen(peer.ingress, 19443);
        if (!primary) {
          await writeFile("worker-ready", "ok");
          while (!(await fileText("join").catch(() => ""))) await wait(100);
        }
        await peer.follow();
        await manager.reconcile();
        const report = async () => {
          const record = (await store.get("projects", id))?.value;
          if (record?.runtime.error) console.error(record.runtime.error);
          await writeFile("slots", JSON.stringify(record?.runtime.replicaNodes ?? []));
        };
        await report();
        const timer = setInterval(report, 500);
        await ready();
        await finished;
        clearInterval(timer);
      } finally {
        peer.ingress.close();
        if ((await authority.current(id))?.nodeId === node) await manager.stop(id);
        await manager.close();
        await remote?.close();
      }
    });
  } finally {
    if (!image) await unlink(file);
  }
}
