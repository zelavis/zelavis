// Operator reference composition for a Zelavis replicated HTTP pool ingress.
// Composes the supported `createReplicatedHttpPoolWitness` API independently
// of the test guest, keeping public HTTPS, private readiness, and private
// mTLS control on separate listeners.
//
// NOTE: The standalone Zelavis installer does not ship or enable this layout.
// Operators embed and supervise this service explicitly per host.
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { createReplicatedHttpPoolWitness } from "zelavis/adapters/node";

function createStaticVerifiedDomainBindings(publicHost, projectId) {
  const normalizedHost = publicHost.trim().toLowerCase();
  const now = new Date().toISOString();
  const binding = Object.freeze({
    host: normalizedHost,
    projectId,
    verificationToken: "operator-verified",
    verificationMethod: "manual",
    verifiedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return {
    async get(host) {
      return host.trim().toLowerCase() === normalizedHost ? binding : undefined;
    },
    async put() {
      throw new Error("Static operator domain bindings are read-only.");
    },
    async delete() {
      return false;
    },
    async list(filter = {}) {
      if (filter.projectId && filter.projectId !== projectId) return [];
      return [binding];
    },
  };
}

function toWebRequest(req, publicHost) {
  const method = (req.method ?? "GET").toUpperCase();
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  const url = new URL(req.url ?? "/", `https://${publicHost}`);
  return new Request(url, {
    method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
  });
}

async function writeWebResponse(res, response, method = "GET") {
  res.statusCode = response.status;
  const setCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [];
  for (const [key, value] of response.headers.entries()) {
    if (key.toLowerCase() === "set-cookie") continue;
    res.setHeader(key, value);
  }
  if (setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }
  if (method.toUpperCase() === "HEAD" || !response.body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body), res);
}

/**
 * Starts one replicated ingress node with three strictly separated listeners:
 * 1. Public HTTPS listener (forwards verified site traffic only; no readiness or admin paths).
 * 2. Private HTTPS readiness listener (returns 204 only on active quorum owner, else 503; no metadata).
 * 3. Private mTLS control listener (`witness.control`, bound to private network only).
 */
export async function startReplicatedIngressNode(config) {
  const {
    projectId,
    artifact,
    publicHost,
    leaseMs = 3000,
    initialize = false,
    privateBindHost,
    publicBindHost,
    publicPort = 443,
    readinessPort = 19446,
    controlPort = 19444,
    readinessTimeoutMs = 1500,
    identity,
    ingressCertificates,
    peers,
    etcd,
    siteTls,
    readinessTls = siteTls,
  } = config;

  const domainBindings = createStaticVerifiedDomainBindings(publicHost, projectId);

  const witness = await createReplicatedHttpPoolWitness({
    initialize,
    identity,
    ingressCertificates,
    projectId,
    artifact,
    peers,
    domainBindings,
    leaseMs,
    etcd,
  });

  if (initialize) {
    await witness.close();
    return { initialized: true, async close() {} };
  }

  // Public site listener: forwards site traffic only; never exposes readiness, owner metadata or control routes.
  const siteServer = createServer({ cert: siteTls.cert, key: siteTls.key, minVersion: "TLSv1.2" }, async (req, res) => {
    try {
      const request = toWebRequest(req, publicHost);
      const response = await witness.forward(request);
      await writeWebResponse(res, response, req.method);
    } catch {
      if (!res.headersSent) res.writeHead(503, { "cache-control": "no-store" });
      res.end();
    }
  });

  // Private readiness listener: returns 204 only when a bounded quorum read proves an active owner.
  const readinessServer = createServer({ cert: readinessTls.cert, key: readinessTls.key, minVersion: "TLSv1.2" }, async (req, res) => {
    if (req.method !== "GET" || req.url !== "/_qualification/ready") {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    const timer = AbortSignal.timeout(readinessTimeoutMs);
    try {
      const owner = await Promise.race([
        witness.current(),
        new Promise((_, reject) => timer.addEventListener("abort", () => reject(new Error("readiness timeout")), { once: true })),
      ]);
      res.writeHead(owner?.state === "active" ? 204 : 503, { "cache-control": "no-store" }).end();
    } catch {
      res.writeHead(503, { "cache-control": "no-store" }).end();
    }
  });

  witness.control.listen(controlPort, privateBindHost);
  readinessServer.listen(readinessPort, privateBindHost);
  siteServer.listen(publicPort, publicBindHost);
  await Promise.all([
    once(witness.control, "listening"),
    once(readinessServer, "listening"),
    once(siteServer, "listening"),
  ]);

  return {
    witness,
    siteServer,
    readinessServer,
    /** Reloads public TLS credentials without dropping active witness ownership. */
    rotateSiteTls(nextCertPem, nextKeyPem) {
      siteServer.setSecureContext({ cert: nextCertPem, key: nextKeyPem });
    },
    /** Drains readiness first so load balancers withdraw this ingress before closing sockets. */
    async drainAndClose(drainWaitMs = 1500) {
      await new Promise((resolve) => readinessServer.close(() => resolve()));
      if (drainWaitMs > 0) await new Promise((resolve) => setTimeout(resolve, drainWaitMs));
      await new Promise((resolve) => siteServer.close(() => resolve()));
      await witness.close();
    },
  };
}

export async function loadTlsPair(certPath, keyPath) {
  return {
    cert: await readFile(certPath, "utf8"),
    key: await readFile(keyPath, "utf8"),
  };
}
