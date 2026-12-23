import { createRemoteProjectAgent } from "../dist/adapters/agent/_remote-project-agent.js";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectDispatchHttpsServer, createReplicaTransport, probeProjectAgent } from "../dist/adapters/agent/_project-dispatch-https.js";
import { withSignedOperation } from "./_signed-operation.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { Effect } from "effect";
import { loadRemoteNodeSources } from "../dist/platform/remote-node-sources.js";
import { createProjectPlacementAuthority } from "../dist/platform/project-placement-authority.js";
import { createFabricService, planFabricProjectPlacements } from "../dist/core/fabric/index.js";
import { createHttpProjectRuntime, HTTP_PROJECT_OPERATION, DOCKER_PROJECT_OPERATION } from "../dist/adapters/projects/_http-project-runtime.js";
import { createMemorySystemStore, createProjectManager } from "../dist/index.js";
import { createIsolationHost, createIsolationManager, createIsolationRuntime } from "zelavis/isolation";
import { parseRecipeManifest } from "zelavis/recipe";

const image = process.env.ZELAVIS_TEST_HTTP_IMAGE ?? `registry.example/test@sha256:${"a".repeat(64)}`;

async function scenario(execute, method = {}, network = "advisory", fabric = {}) {
  const store = fabric.store ?? createMemorySystemStore();
  const docker = createHttpProjectRuntime({ execute, store, httpPoolBudget: fabric.httpPoolBudget, placementAuthority: fabric.witness, localNodeId: fabric.dispatch?.()?.localNodeId, remote: fabric.remote });
  const host = createIsolationHost({ host: { platform: "linux" }, httpRuntime: docker.driver, dockerRuntime: docker.driver, dockerProbe: docker.probe, storage: docker.storage });
  const policy = createIsolationManager({ store, host });
  const runtime = createIsolationRuntime({ store, drivers: host.drivers });
  const install = parseRecipeManifest({
    contract: 1, methods: [method.httpModule ? { id: "module", driver: "js", entry: "./server.mjs", requires: [], ...method } : { id: "image", driver: "oci", image, httpPort: 8080, outbound: network === "advisory", ...method, requires: ["docker"] }],
    software: [{ version: "1.0", sha256: "a".repeat(64), archive: "https://example.com/image", maxBytes: 100 }],
    ports: [{ name: "web", protocol: "http" }],
  });
  const projectRecipes = [{
    specifier: "acme/http", status: "available", source: "official",
    service: { name: "acme/http", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"], isolation: { network, ...(fabric.resources ? { resources: fabric.resources } : {}) }, install } },
  }];
  const manager = await createProjectManager({
    store, projectRecipes: async () => projectRecipes, runtime, autoReconcile: false, sampleReplicaLoad: docker.sample, ...fabric,
    resolveRuntimeIsolationMode: policy.resolveProjectIsolationMode,
    isolationCapabilities: policy.projectCapabilities,
    installHost: async () => ({ drivers: ["js", "oci"], requirements: ["docker"] }),
  });
  return { manager, policy, store, runtime, sample: docker.sample, upgradeImage(next) {
    const service = projectRecipes[0].service;
    service.version = "1.1.0";
    service.project.install = parseRecipeManifest({ ...install, methods: [{ ...install.methods[0], image: next }] });
  } };
}

test("Docker is opt-in, respects the minimum and refuses missing images before claiming the id", async () => {
  let available = false;
  const calls = [];
  const { manager, policy, store, runtime } = await scenario(async (operation, args) => {
    assert.equal(operation, DOCKER_PROJECT_OPERATION);
    calls.push(args.action);
    if (args.action === "probe") return { ready: true, major: 29 };
    if (args.action === "check") {
      assert.equal(args.image, image);
      assert.equal(args.port, "8080");
      return { ready: available };
    }
    return { running: false };
  });
  const input = { name: "demo", recipeName: "acme/http", start: false };
  await assert.rejects(manager.create(input), /disabled/);
  await policy.setPolicy({ docker: true, minimum: "microvm" });
  await assert.rejects(manager.create(input), /No qualified/);
  await policy.setPolicy({ minimum: "hardened-os" });
  await assert.rejects(manager.create(input), /image is unavailable/);
  assert.equal(await store.get("projects", "demo"), undefined);
  available = true;
  const project = await manager.create(input);
  assert.equal(project.isolationMode, "container");
  assert.equal((await manager.get("demo")).recipe.install.image, image);
  await assert.rejects(manager.clone("demo", { id: "copy", name: "Copy" }), /explicit data transfer/);
  assert.equal(await store.get("projects", "copy"), undefined);
  await assert.rejects(manager.upgrade("demo", { restart: true }), /verified storage migration/);
  await policy.setPolicy({ docker: false });
  available = false;
  await assert.rejects(manager.restart("demo"), /image is unavailable/);
  assert.equal(calls.includes("stop"), false);
  await runtime.stop("demo");
  assert.equal(calls.at(-1), "stop");
  await manager.close();
});

// A locally loaded digest with an HTTP listener on 8080 is enough. Never pull an image in a test.
if (process.env.ZELAVIS_TEST_HTTP_IMAGE) test("signed operation-only Agent runs and cleans up a real Docker HTTP Project", async () => {
  await withSignedOperation(DOCKER_PROJECT_OPERATION, async execute => {
    const { policy, manager, runtime } = await scenario(execute);
    const id = "smoke-" + randomUUID();
    await policy.setPolicy({ docker: true });
    try {
      const project = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
      assert.equal(project.runtime.status, "running", project.runtime.error);
      assert.match(project.runtime.url, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
      assert.equal((await manager.restart(id)).runtime.status, "running");
      assert.equal((await manager.stop(id)).runtime.status, "stopped");
    } finally {
      if (await manager.get(id)) await runtime.destroy(id);
      await manager.close();
    }
  });
});

test("HTTP recipes reject multiple writers, inconsistent ranges and unbounded load settings", async () => {
  for (const method of [{ replicas: 2, persistent: true }, { replicas: 0 }, { replicas: 1001 }, { replicas: 1.5 },
    { maxReplicas: 2, persistent: true }, { replicas: 3, maxReplicas: 2 }, { maxReplicas: 1001 }, { maxReplicas: 2, requestsPerSecondPerReplica: 0 },
    { connectionsPerReplica: 1 }, { maxReplicas: 2, connectionsPerReplica: 4097 },
    { httpModule: "a".repeat(64), replicas: 3, maxReplicas: 2 }, { httpModule: "bad" }]) {
    await assert.rejects(scenario(assert.fail, method));
  }
});

// The disposable Linux fixture serves hostname:interfaces:boot-count, storing the
// count only if /data exists. Force a new connection to observe each pool slot.
if (process.env.ZELAVIS_QUALIFY_LINUX === "1" && process.env.ZELAVIS_TEST_HTTP_IMAGE) {
  const keyOf = (id, slot) => {
    const local = slot ? "local-" + createHash("sha256").update(id).digest("hex") : id;
    return createHash("sha256").update(local + ":" + slot).digest("hex").slice(0, 32);
  };
  const assertControls = (id, slot, replicas, persistent) => {
    const key = keyOf(id, slot);
    const [container] = JSON.parse(execFileSync("docker", ["container", "inspect", "zelavis-http-" + key], { encoding: "utf8" }));
    const config = container.HostConfig;
    assert.equal(config.NetworkMode, "none");
    assert.deepEqual(Object.keys(config.PortBindings ?? {}), []);
    assert.equal(config.ReadonlyRootfs, true);
    assert.equal(config.Privileged, false);
    assert.deepEqual(config.CapDrop, ["ALL"]);
    assert.deepEqual(config.SecurityOpt, ["no-new-privileges=true"]);
    assert.equal(container.Config.User, "65532:65532");
    assert.equal(config.Memory, 768 * 1048576 / replicas);
    assert.equal(config.MemorySwap, config.Memory);
    assert.equal(config.PidsLimit, 96 / replicas);
    assert.equal(config.CpuQuota / config.CpuPeriod, 1 / replicas);
    const mounts = container.Mounts.filter(mount => mount.Type !== "tmpfs");
    assert.deepEqual(mounts.map(mount => [mount.Type, mount.Source, mount.Destination]), persistent
      ? [["bind", "/var/lib/zelavis-docker/" + key + "/data", "/data"]] : []);
  };
  const identity = async url => {
    const response = await fetch(url, { headers: { connection: "close" }, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    const [instance, interfaces, count] = (await response.text()).split(":");
    assert.equal(interfaces, "lo");
    return { instance, count };
  };
  test("private Docker storage restores a stopped writer and refuses a live restore", async () => {
    await withSignedOperation(DOCKER_PROJECT_OPERATION, async execute => {
      const { policy, manager, runtime } = await scenario(execute, { persistent: true }, "required");
      const id = "storage-" + randomUUID();
      await policy.setPolicy({ docker: true });
      const restore = { projectId: id, action: "restore", confirm: id };
      try {
        const first = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
        assert.equal(first.runtime.status, "running", first.runtime.error);
        assert.equal(first.storageReady, true);
        assertControls(id, 0, 1, true);
        assert.equal((await identity(first.runtime.url)).count, "1");
        await assert.rejects(policy.storage(restore), /stopped Project/);
        await manager.stop(id);
        await assert.rejects(policy.storage({ ...restore, confirm: "another" }), /confirm/);
        await assert.rejects(policy.storage(restore), /stopped Project/);
        await policy.storage({ projectId: id, action: "snapshot" });
        const script = new URL("../dist/installation-assets/docker-snapshot.sh", import.meta.url).pathname;
        const archive = await mkdtemp(join(tmpdir(), "zv-archive-"));
        try {
          const key = join(archive, "key");
          execFileSync("age-keygen", ["-o", key], { stdio: "ignore" });
          const recipient = execFileSync("age-keygen", ["-y", key], { encoding: "utf8" }).trim();
          const input = await scheduledArchive(manager, policy, archive, id, recipient);
          const digest = createHash("sha256").update(input).digest("hex");
          assert.throws(() => execFileSync("bash", [script, "import", id, key, digest], { input: input.subarray(0, -1), stdio: "pipe" }));
          await rm("/var/lib/zelavis-docker/" + keyOf(id, 0) + "/snapshot", { recursive: true });
          execFileSync("bash", [script, "import", id, key, digest], { input });
        } finally {
          await rm(archive, { recursive: true, force: true });
        }
        assert.equal((await identity((await manager.start(id)).runtime.url)).count, "2");
        await manager.stop(id);
        // Simulate storage loss only inside this random fixture's root.
        const data = "/var/lib/zelavis-docker/" + keyOf(id, 0) + "/data";
        await rename(data, data + ".lost");
        await assert.rejects(manager.restart(id));
        await policy.storage(restore);
        await rm(data + ".lost", { recursive: true });
        assert.equal((await identity((await manager.start(id)).runtime.url)).count, "2");
      } finally {
        if (await manager.get(id)) await runtime.destroy(id);
        await manager.close();
      }
    });
  });
  test("isolated stateless replicas share a stable endpoint during rolling restart", async () => {
    await withSignedOperation(DOCKER_PROJECT_OPERATION, async execute => {
      const { policy, manager, runtime } = await scenario(execute, { replicas: 2 }, "required");
      const id = "pool-" + randomUUID();
      await policy.setPolicy({ docker: true });
      try {
        const project = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
        assert.equal(project.runtime.status, "running", project.runtime.error);
        const { url } = project.runtime;
        const pair = async () => new Set([(await identity(url)).instance, (await identity(url)).instance]);
        assertControls(id, 0, 2, false);
        assertControls(id, 1, 2, false);
        const before = await pair();
        assert.equal(before.size, 2);
        // Tighten one limit outside the Agent. A matching label alone must
        // never be enough for a subsequent inspection to admit this instance.
        const changeLimit = value => execFileSync("docker", [
          "container", "update", "--pids-limit", value, "zelavis-http-" + keyOf(id, 0),
        ]);
        changeLimit("47");
        try {
          await assert.rejects(runtime.status(id));
          await assert.rejects(identity(url));
        } finally {
          changeLimit("48");
        }
        assert.equal((await runtime.status(id)).readyReplicas, 2);
        await runtime.detach();
        assert.equal((await runtime.status(id)).url, url);
        const pending = manager.restart(id);
        const [, restarted] = await Promise.all([(async () => {
          for (let index = 0; index < 30; index++) {
            await identity(url);
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        })(), pending]);
        assert.equal(restarted.runtime.url, url);
        const after = await pair();
        assert.equal(after.size, 2);
        assert.equal([...after].some(key => before.has(key)), false);
      } finally {
        if (await manager.get(id)) await runtime.destroy(id);
        await manager.close();
      }
    });
  });
}

test("Fabric refuses partial capacity, repairs a lost peer and keeps the healthy replica serving", async t => {
  const started = [];
  const ports = new Map();
  const running = new Set();
  for (const slot of ["0", "1"]) {
    const server = createServer((_request, response) => response.end(slot));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    ports.set(slot, server.address().port);
    t.after(() => { server.closeAllConnections(); server.close(); });
  }
  let capacity = 0.5;
  let request;
  const { manager, policy, runtime } = await scenario(async (_, args) => {
    if (args.action === "probe" || args.action === "check") return { ready: true };
    if (args.action === "start") {
      assert.deepEqual([args.cpu, args.memory, args.pids], ["500", "384", "48"]);
      running.add(args.slot);
      started.push(args.slot);
    }
    if (args.action === "stop" || args.action === "destroy") running.delete(args.slot);
    return { running: running.has(args.slot), port: ports.get(args.slot) };
  }, { replicas: 2 }, "advisory", {
    dispatch: () => ({ localNodeId: "home" }),
    placement: () => ({ planProjectPlacements: async requests => {
      request = requests[0];
      return planFabricProjectPlacements([
        { id: "home", status: "ready", roles: ["worker"], capacity: { cpuCores: capacity } },
        { id: "remote", status: "ready", roles: ["worker"] },
      ], requests);
    } }),
  });
  t.after(() => manager.close());
  await policy.setPolicy({ docker: true });
  const { id } = await manager.create({ name: "pool", recipeName: "acme/http", start: false });
  await assert.rejects(manager.start(id), /Fabric placement/);
  assert.deepEqual(started, []);
  assert.equal(request.replicaPolicy.replicas, 2);
  assert.deepEqual(request.allowedNodeIds, ["home"]);
  capacity = 1;
  const { runtime: state } = await manager.start(id);
  assert.equal(state.readyReplicas, 2);
  running.delete("0");
  assert.equal((await runtime.status(id)).readyReplicas, 1);
  assert.equal(await fetch(state.url).then(response => response.text()), "1");
  await manager.reconcile();
  assert.equal((await runtime.status(id)).readyReplicas, 2);
  assert.deepEqual(started, ["0", "1", "0"]);
  await manager.stop(id);
  assert.equal(running.size, 0);
});

test("network confinement blocks explicit outbound access before reserving the Project", async () => {
  const { policy, manager, store } = await scenario(async (_, { action }) => {
    assert.equal(action, "probe");
    return { ready: true, major: 29 };
  }, { outbound: true }, "required");
  try {
    await policy.setPolicy({ docker: true });
    await assert.rejects(manager.create({ name: "conflict", recipeName: "acme/http", start: false }), /network/i);
    assert.equal(await store.get("projects", "conflict"), undefined);
  } finally {
    await manager.close();
  }
});

test("advisory isolation cannot grant outbound access and missing persistent storage cannot be recreated", async () => {
  const calls = [];
  const { policy, manager, store } = await scenario(async (_, args) => {
    calls.push(args);
    assert.equal(args.network, "none");
    if (args.action === "probe" || args.action === "check") return { ready: args.storage !== "resume" };
    return { running: false };
  }, { persistent: true, outbound: false });
  try {
    await policy.setPolicy({ docker: true });
    const project = await manager.create({ name: "offline", recipeName: "acme/http", start: false });
    assert.equal(calls.find(args => args.action === "check").storage, "create");
    const { value } = await store.get("projects", project.id);
    await store.set("projects", project.id, { ...value, storageReady: true });
    calls.length = 0;
    await assert.rejects(manager.restart(project.id), /image is unavailable/);
    assert.equal(calls.find(args => args.action === "check").storage, "resume");
    assert.equal(calls.some(args => args.action === "start" || args.action === "stop"), false);
  } finally {
    await manager.close();
  }
});

for (const [kind, operation] of [["module", HTTP_PROJECT_OPERATION], ["image", DOCKER_PROJECT_OPERATION]]) {
  test("Fabric adjusts " + kind + " replicas and respects the Project budget", { skip: !process.env.ZELAVIS_QUALIFY_LINUX }, async () => {
    await withSignedOperation(operation, async execute => {
      let demand = 0;
      const { manager, policy, runtime } = await scenario(execute, {
        ...(kind === "module" ? { httpModule: process.env.ZELAVIS_TEST_HTTP_MODULE } : {}),
        replicas: 1, maxReplicas: 2, connectionsPerReplica: 4,
      }, "required", { sampleReplicaLoad: () => demand });
      const id = "adaptive-" + randomUUID();
      if (kind === "image") await policy.setPolicy({ docker: true });
      try {
        const project = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
        assert.equal(project.isolationMode, kind === "module" ? "hardened-os" : "container");
        assert.equal(project.runtime.readyReplicas, 1, project.runtime.error);
        demand = 4;
        await manager.reconcile();
        assert.equal((await runtime.status(id)).readyReplicas, 2);
        if (kind === "module") {
          const text = await fetch(project.runtime.url).then(response => response.text());
          assert.match(text, /^private:[1-9][0-9]*$/);
        }
        demand = 0;
        await manager.reconcile();
        assert.equal((await runtime.status(id)).readyReplicas, 1);
      } finally {
        await manager.remove(id).catch(() => {});
        await manager.close();
      }
    });
  });
}

async function replicaAgent(t, artifact, execute, worker) {
  const directory = await mkdtemp(join(tmpdir(), "zv-replica-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keyFile = join(directory, "tls.key");
  const certFile = join(directory, "tls.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile,
    "-out", certFile, "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  const keyPem = await readFile(keyFile, "utf8");
  const certPem = await readFile(certFile, "utf8");
  const { privateKey, publicKey } = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const trust = { keys: [{ keyId: "platform-a", publicKey: Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64"),
    notBefore: new Date(Date.now() - 60000).toISOString(), notAfter: new Date(Date.now() + 180000).toISOString() }] };
  const nonceStore = createMemorySystemStore();
  const tls = { host: "localhost", port: 0, keyPem, certPem, agentId: "agent-b", nodeId: "worker", trust: () => trust };
  const agent = worker ? await createRemoteProjectAgent({
    ...tls, dataDirectory: worker.dataDirectory, httpReplicas: { artifacts: [artifact], endpoint: worker.endpoint },
  }) : await createProjectDispatchHttpsServer({
    ...tls, nonceStore, httpReplicas: { artifacts: [artifact], execute },
  });
  if (worker) worker.close = () => agent.close();
  else t.after(() => agent.close());
  const destination = { agentId: "agent-b", url: agent.address, caPem: certPem };
  const health = await probeProjectAgent(destination, "worker");
  assert.deepEqual(health.replicaArtifacts, [artifact]);
  const remote = createReplicaTransport({ localNodeId: "home", destinations: { worker: destination }, keyId: "platform-a", privateKey });
  const args = { action: "start", project: "demo", image, storage: "resume", slot: "1" };
  await assert.rejects(remote.run("worker", DOCKER_PROJECT_OPERATION, args));
  await assert.rejects(remote.run("worker", DOCKER_PROJECT_OPERATION, { ...args, storage: "none", image: "bad" }));
  await assert.rejects(remote.connect("worker", DOCKER_PROJECT_OPERATION, { ...args, storage: "none", action: "connect" }));
  return { remote, destination };
}

async function crossNode(t, execute, method, network, worker) {
  const artifact = method.httpModule ?? image.split("@sha256:")[1];
  let online = true;
  let demand = 0;
  let streams = 0;
  const { remote: agent, destination } = await replicaAgent(t, artifact, execute, worker);
  const sources = await Effect.runPromise(loadRemoteNodeSources({
    localNodeId: "home", staticNodes: { worker: destination }, loadDestination: node => Effect.succeed(node),
    probe: (target, id) => online ? Effect.promise(() => probeProjectAgent(target, id)) : Effect.succeed({ ready: false }),
    workerRuntime: { runtimeEngine: "node", runtimeDriver: "local-project" },
  }));
  const localNode = { id: "home", status: "ready", roles: ["worker"] };
  const planner = createFabricService({ localNode, inventory: { nodes: async () => [
    localNode, { id: "wrong-artifact", status: "ready", roles: ["worker"] },
    ...await Effect.runPromise(sources.inventoryNodes()),
  ] } }).service;
  const authority = createProjectPlacementAuthority({
    store: createMemorySystemStore(), mayPlace: (_, node) => node === "home",
  });
  const remote = { run: agent.run, connect: (...args) => { streams++; return agent.connect(...args); } };
  const { manager, policy, runtime } = await scenario(execute, { ...method, maxReplicas: 2, connectionsPerReplica: 2 }, network, {
    remote, remoteHttpReplicas: true, sampleReplicaLoad: () => demand, dispatch: () => ({ localNodeId: "home" }),
    placement: () => planner, authoritativePlacement: authority, witness: authority,
  });
  if (!method.httpModule) await policy.setPolicy({ docker: true });
  const id = "cross-" + randomUUID();
  try {
    const { runtime: state } = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
    assert.equal(state.readyReplicas, 1);
    demand = 2;
    await manager.reconcile();
    const scaled = await runtime.status(id);
    assert.deepEqual(scaled.replicaNodes, ["home", "worker"]);
    assert.equal((await authority.current(id)).nodeId, "home");
    assert.equal(scaled.readyReplicas, 2);
    for (let i = 0; i < 2; i++) {
      const response = await fetch(state.url, { headers: { connection: "close" }, signal: AbortSignal.timeout(6000) });
      assert.equal(response.status, 200);
      assert.ok(await response.text());
    }
    assert.equal(streams, 1);
    await manager.reconcile();
    online = false;
    await manager.reconcile();
    assert.deepEqual((await runtime.status(id)).replicaNodes, ["home", "home"]);
    demand = 0;
    await manager.reconcile();
    assert.deepEqual((await runtime.status(id)).replicaNodes, ["home"]);
    await manager.stop(id);
  } finally {
    await manager.remove(id).catch(() => {});
    await manager.close();
  }
}

test("active traffic reaches a signed worker and Fabric replaces a draining worker", async t => {
  const server = createServer((req, res) => res.end("healthy")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const running = new Set();
  await crossNode(t, async (_, args) => {
    if (args.action === "probe" || args.action === "check") return { ready: true };
    if (args.action === "start") running.add(args.slot);
    if (["stop", "destroy"].includes(args.action)) running.delete(args.slot);
    return { running: running.has(args.slot), port: server.address().port };
  }, {}, "advisory");
  assert.equal(running.size, 0);
});

if (process.env.ZELAVIS_QUALIFY_LINUX) {
  for (const op of [HTTP_PROJECT_OPERATION, DOCKER_PROJECT_OPERATION]) {
    test("signed Linux worker executes " + op + " over TLS", t => withSignedOperation(op, execute =>
      withSignedOperation(op, async (_, worker) => {
        try {
          await crossNode(t, execute, op === HTTP_PROJECT_OPERATION ? { httpModule: process.env.ZELAVIS_TEST_HTTP_MODULE } : {}, "required", worker);
        } finally {
          await worker.close?.();
        }
      })));
  }
}

test("an image rollout rolls back the first slot when the second fails and commits a healthy retry", async t => {
  const server = createServer((req, res) => res.end("ready")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const next = "registry.example/test@sha256:" + "c".repeat(64);
  const deployed = new Map();
  let reject = true;
  const { manager, policy, runtime, upgradeImage } = await scenario(async (_, args) => {
    if (["check", "probe", "verify"].includes(args.action)) return { ready: true };
    if (args.action === "start") {
      if (reject && args.image === next && args.slot === "1") throw Error("new image refused");
      deployed.set(args.slot, args.image);
    }
    if (["stop", "destroy"].includes(args.action)) deployed.delete(args.slot);
    return { running: deployed.has(args.slot), port: server.address().port };
  }, { replicas: 2 });
  t.after(() => manager.close());
  await policy.setPolicy({ docker: true });
  const { id, runtime: original } = await manager.create({ name: "rolling", recipeName: "acme/http", start: true });
  upgradeImage(next);
  await assert.rejects(manager.upgrade(id), /new image refused/);
  assert.deepEqual([...deployed.values()], [image, image]);
  assert.equal((await manager.get(id)).recipe.install.image, image);
  reject = false;
  const upgraded = await manager.upgrade(id);
  assert.deepEqual([...deployed.values()], [next, next]);
  assert.equal(upgraded.recipe.install.image, next);
  assert.equal((await runtime.status(id)).url, original.url);
  await manager.stop(id);
});

if (process.env.ZELAVIS_TEST_HTTP_NEXT) test("the Agent rolls between two real locked Docker images", () =>
  withSignedOperation(DOCKER_PROJECT_OPERATION, async execute => {
    const { manager, policy, runtime, upgradeImage } = await scenario(execute, { replicas: 2 }, "required");
    const id = "upgrade-" + randomUUID();
    await policy.setPolicy({ docker: true });
    try {
      const first = await manager.create({ id, name: id, recipeName: "acme/http", start: true });
      upgradeImage(process.env.ZELAVIS_TEST_HTTP_NEXT);
      const updated = await manager.upgrade(id);
      assert.equal(updated.recipe.install.image, process.env.ZELAVIS_TEST_HTTP_NEXT);
      const state = await runtime.status(id);
      assert.equal(state.readyReplicas, 2);
      assert.equal(state.url, first.runtime.url);
    } finally {
      await manager.remove(id).catch(() => {});
      await manager.close();
    }
  }));

test("live TCP pressure grows a pool, idle intervals shrink it and rapid reconciliation is inert", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const server = createServer((req, res) => res.end("live")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const running = new Set();
  const { manager, policy, runtime } = await scenario(async (_, args) => {
    if (args.action === "probe" || args.action === "check") return { ready: true };
    if (args.action === "start") running.add(args.slot);
    if (args.action === "stop") running.delete(args.slot);
    return { running: running.has(args.slot), port: server.address().port };
  }, { maxReplicas: 2, connectionsPerReplica: 1 });
  t.after(() => manager.close());
  await policy.setPolicy({ docker: true });
  const { id, runtime: first } = await manager.create({ name: "live", recipeName: "acme/http", start: true });
  const response = await fetch(first.url, { headers: { connection: "close" } });
  assert.equal(await response.text(), "live");
  await manager.reconcile();
  assert.equal(running.size, 1);
  t.mock.timers.tick(15000);
  await manager.reconcile();
  assert.equal((await runtime.status(id)).readyReplicas, 2);
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(15000);
    await manager.reconcile();
  }
  assert.equal((await runtime.status(id)).readyReplicas, 1);
  await manager.stop(id);
});

test("pool ceiling uses the same integer shares for Fabric and signed operations", async () => {
  const calls = [];
  const execute = async (_, args) => { calls.push(args); return { ready: true, running: false }; };
  const method = { replicas: 2, maxReplicas: 100 };
  const budget = { cpuMillicores: 10000, memoryMiB: 12800, pids: 2400 };
  const resources = Object.fromEntries(Object.entries(budget).map(([key, limit]) => [key, { limit, enforcement: "required" }]));
  for (const config of [{}, { resources }, { resources, httpPoolBudget: budget }]) {
    const { policy, manager } = await scenario(execute, method, "required", config);
    try {
      await policy.setPolicy({ docker: true });
      const create = manager.create({ name: "large", recipeName: "acme/http", start: false });
      if (!config.httpPoolBudget) await assert.rejects(create, /replica budget/);
      else {
        const project = await create;
        const checks = calls.filter(call => call.action === "check");
        assert.equal(checks.find(call => call.slot === "0").project, project.id);
        assert.match(checks.find(call => call.slot === "1").project, /^local-[a-f0-9]{64}$/);
        const { cpu, memory, pids } = calls.findLast(call => call.action === "check");
        assert.deepEqual([cpu, memory, pids], ["100", "128", "24"]);
      }
    } finally { await manager.close(); }
  }
});

test("Gateway demand can grow a pool on a reused connection", async t => {
  let now = Date.now();
  const server = createServer((_, res) => res.end("ready")).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const slots = new Set();
  const { manager, policy } = await scenario(async (_, args) => {
    if (args.action === "start") slots.add(args.slot);
    if (args.action === "stop") slots.delete(args.slot);
    return { ready: true, running: slots.has(args.slot), port: server.address().port };
  }, { maxReplicas: 6, requestsPerSecondPerReplica: 10 }, "advisory", { now: () => new Date(now), sampleReplicaLoad: () => 1 });
  t.after(() => manager.close());
  await policy.setPolicy({ docker: true });
  const { id } = await manager.create({ name: "rates", recipeName: "acme/http", start: true });
  for (let n = 0; n < 150; n++) manager.observeProjectTraffic(id);
  now += 15000;
  await manager.reconcile();
  assert.equal(slots.size, 2);
  now += 15000;
  await manager.reconcile();
  assert.equal(slots.size, 1);
  await manager.stop(id);
});

if (process.env.ZELAVIS_QUALIFY_LINUX) for (const op of [HTTP_PROJECT_OPERATION, DOCKER_PROJECT_OPERATION]) {
  test("six healthy Linux replicas with " + op, () => withSignedOperation(op, async execute => {
    const { manager, policy, runtime } = await scenario(execute, { replicas: 6,
      ...(op === HTTP_PROJECT_OPERATION ? { httpModule: process.env.ZELAVIS_TEST_HTTP_MODULE } : {}) }, "required");
    const id = "six-" + randomUUID();
    try {
      if (op === DOCKER_PROJECT_OPERATION) await policy.setPolicy({ docker: true });
      await manager.create({ id, name: id, recipeName: "acme/http", start: true });
      assert.equal((await runtime.status(id)).readyReplicas, 6);
    } finally {
      await manager.remove(id).catch(() => {});
      await manager.close();
    }
  }));
}

test("scheduled backups preserve stopped writers and recover on archive failures only with pause consent", async () => {
  const { backupWriter } = await import("../dist/installation-assets/docker-backup.mjs");
  const calls = [];
  let desiredState = "running";
  const client = {
    projects: {
      get: async id => ({ id, isolationMode: "container", recipe: { install: { persistent: true } }, storageReady: true,
        desiredState, runtime: { status: desiredState } }),
      stop: async () => { calls.push("stop"); return { runtime: { status: "stopped" } }; },
      start: async () => { calls.push("start"); return { runtime: { status: "running" } }; },
    },
    isolation: { snapshot: async projectId => { calls.push("snapshot"); return { completed: true, action: "snapshot", projectId }; } },
  };
  await assert.rejects(backupWriter(client, "shop", false, assert.fail), /consent/);
  assert.deepEqual(calls, []);
  await assert.rejects(backupWriter(client, "shop", true, () => { throw Error("Disk full"); }), /Disk full/);
  assert.deepEqual(calls.splice(0), ["stop", "snapshot", "start"]);
  desiredState = "stopped";
  await backupWriter(client, "shop", true, () => calls.push("export"));
  assert.deepEqual(calls, ["snapshot", "export"]);
});

// Run the packaged CLI against the real Project manager and storage operation.
// Use OpenSSH's local SFTP transport so the fixture needs no credentials or network host.
async function scheduledArchive(manager, policy, dir, id, recipient) {
  const token = randomUUID();
  await writeFile(join(dir, "platform-token"), token);
  await mkdir(join(dir, "remote"));
  await writeFile(join(dir, "sftp"), "#!/bin/sh\nexec /usr/bin/sftp -D /usr/lib/openssh/sftp-server \"$@\"\n", { mode: 0o700 });
  const state = "/var/lib/zelavis-docker-backups";
  const created = await mkdir(state, { recursive: true, mode: 0o700 });
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, "Bearer " + token);
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url.endsWith("/runtime/projects/" + id)) {
        res.end(JSON.stringify({ project: await manager.get(id) }));
        return;
      }
      assert.equal(req.method, "POST");
      assert.ok(req.url.endsWith("/runtime/isolation/storage"));
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      assert.deepEqual(request, { projectId: id, action: "snapshot" });
      await policy.storage(request);
      res.end(JSON.stringify({ ...request, completed: true }));
    } catch (error) { res.writeHead(500).end(); assert.fail(error); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await promisify(execFile)(process.execPath, [new URL("../dist/installation-assets/docker-backup.mjs", import.meta.url).pathname, id], {
      cwd: dir, env: { ...process.env, PATH: dir + ":" + process.env.PATH, CREDENTIALS_DIRECTORY: dir,
        ZELAVIS_BACKUP_URL: "http://127.0.0.1:" + server.address().port + "/zelavis", ZELAVIS_BACKUP_HOST: "fixture",
        ZELAVIS_BACKUP_DIRECTORY: "remote", ZELAVIS_BACKUP_RECIPIENT: recipient },
    });
    const files = await readdir(join(dir, "remote"));
    assert.equal(files.length, 1);
    assert.ok(files[0].startsWith(id + "-") && files[0].endsWith(".age"));
    const bytes = await readFile(join(dir, "remote", files[0]));
    assert.equal(await readFile(join(state, files[0] + ".sha256"), "utf8"),
      createHash("sha256").update(bytes).digest("hex") + "  " + files[0] + "\n");
    return bytes;
  } finally {
    server.close();
    for (const file of await readdir(state)) if (file.startsWith(id + "-")) await rm(join(state, file));
    if (created) await (await import("node:fs/promises")).rmdir(state);
  }
}

if (process.env.ZELAVIS_QUALIFY_LINUX === "1") test("a root-only HTTP module fails admission before the first launch", async () => {
  const { writeFile, unlink } = await import("node:fs/promises");
  const bytes = "// " + randomUUID();
  const httpModule = createHash("sha256").update(bytes).digest("hex");
  const file = "/opt/zelavis/http/" + httpModule + ".mjs";
  await writeFile(file, bytes, { mode: 0o600, flag: "wx" });
  try {
    await withSignedOperation(HTTP_PROJECT_OPERATION, async execute => {
      const { manager, store } = await scenario(execute, { httpModule }, "required");
      try {
        await assert.rejects(manager.create({ id: "unreadable", name: "unreadable", recipeName: "acme/http", start: false }));
        assert.equal(await store.get("projects", "unreadable"), undefined);
      } finally { await manager.close(); }
    });
  } finally { await unlink(file); }
});
