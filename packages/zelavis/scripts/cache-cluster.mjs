import { fork, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createHttpsProjectDispatcher } from "../dist/adapters/agent/_project-dispatch-https.js";
import { openNodeDatabase } from "../dist/db/node-host.js";

function worker() {
  const child = fork(new URL("./cache-node.mjs", import.meta.url), [], { execArgv: [] });
  const call = async message => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
    try {
      const result = once(child, "message", { signal });
      const exit = once(child, "exit", { signal }).then(() => { throw new Error("Cache worker exited during a call"); });
      child.send(message);
      const [answer] = await Promise.race([result, exit]);
      if (answer.error) throw new Error(answer.error);
      return answer.value;
    } finally { controller.abort(); }
  };
  return {
    call, pid: child.pid,
    stop: async (crash = false) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, "exit");
      try { if (!crash) await call({ action: "close" }); }
      finally {
        if (crash) child.kill("SIGKILL");
        else if (child.connected) child.disconnect();
        await exit;
      }
    },
  };
}

/** Two real Agents with separate leaf certificates and data roots, one Platform signer. */
export async function cacheCluster() {
  const root = await mkdtemp(join(tmpdir(), "zv-cache-cluster-"));
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const keyId = "test-platform";
  const trust = { keys: [{ keyId, publicKey: Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64"),
    notBefore: new Date(Date.now() - 60_000).toISOString(), notAfter: new Date(Date.now() + 3600_000).toISOString() }] };
  const agents = new Map(), destinations = {}, readers = [];
  const close = async () => {
    await Promise.all([...readers, ...agents.values()].map(item => item.stop()));
    await rm(root, { recursive: true, force: true });
  };
  const start = async nodeId => {
    const key = join(root, nodeId + ".key"), cert = join(root, nodeId + ".crt");
    const prior = destinations[nodeId];
    if (!prior) await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
      "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"]);
    const certPem = await readFile(cert, "utf8"), keyPem = await readFile(key, "utf8");
    const agentId = "agent-" + nodeId;
    const process = worker();
    agents.set(nodeId, process);
    const url = await process.call({ action: "agent", options: {
      agentId, nodeId, keyPem, certPem, host: "localhost", dataDirectory: join(root, nodeId),
      port: prior ? Number(new URL(prior.url).port) : 0, trust,
    } });
    destinations[nodeId] = { url, agentId, caPem: certPem };
  };
  try {
    for (const id of ["peer-1", "peer-2"]) await start(id);
    const dispatcher = createHttpsProjectDispatcher({
      localNodeId: "platform", projectsDirectory: root, keyId, privateKey, destinations,
    });
    // Copy only a closed fixture. Both readers start from exactly the same committed revisions.
    const seed = join(root, "seed");
    const db = await openNodeDatabase({ directory: seed, backups: false, crossTenantRefresh: false });
    try {
      const api = db.api.forTenant("tenant").documents;
      await api.createCollection({ name: "posts", columns: ["title", "category"] });
      for (let n = 0; n < 512; n += 64) {
        await api.write({ operations: Array.from({ length: 64 }, (_, i) => ({
          _tag: "Insert", collection: "posts", id: String(i + n),
          data: { category: i % 16, title: "seed", body: randomBytes(3072).toString("base64") },
        })) });
      }
    } finally { await db.close(); }
    for (const id of ["reader-a", "reader-b"]) {
      const directory = join(root, id);
      await cp(seed, directory, { recursive: true });
      const process = worker();
      readers.push({
        ...process,
        open: (cache, peers, ca) => process.call({ action: "open", peers, ca, options: { nodeId: id, directory, cache } }),
        read: (start, count = 1, extra = {}) => process.call({ action: "read", start, count, ...extra }),
      });
    }
    return { close, agents, readers, dispatcher, destinations, start, trust, privateKey, keyId };
  } catch (error) { await close(); throw error; }
}
