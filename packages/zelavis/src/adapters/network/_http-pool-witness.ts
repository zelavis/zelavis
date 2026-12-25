import { acquireLocalDataOwnership } from "../runtime/_local-ownership.js";
import { createHash, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import { createConnection } from "node:net";
import { checkServerIdentity, createServer as createTlsServer, type TLSSocket } from "node:tls";
import { Effect } from "effect";
import { readBoundedText } from "../../core/bounded-stream.js";
import { isJsonObject, isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, IntegrationFailure, integration, present } from "../../core/runtime/effect-boundary.js";
import { toResponse } from "../../core/runtime/request-dispatcher.js";
import type { DomainBindingStore } from "../../domain-binding.js";
import { createHttpPoolQuorum, httpPoolLeaseMs } from "../../platform/http-pool-quorum.js";
import { etcdHttpPool, type HttpPoolEtcd } from "./_etcd-http-pool.js";
import { createHttpPoolAuthority } from "../../platform/http-pool-authority.js";
import { decodeProjectPlacement, type ProjectPlacementAuthority, type ProjectPlacementResult, type ProjectPlacementToken } from "../../platform/project-placement-authority.js";
import { forwardProjectSiteRequest, resolveVerifiedBinding } from "../../platform/public-domain-forwarder.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../../system-store.js";
import { projectDescriptorRecord } from "../projects/_project-record-validation.js";
import { createLocalSqliteSystemStore } from "../storage/_sqlite-system-store.js";
import { fetchNodeSite } from "./_node-site-fetch.js";
import { toNodeLikeWebRequest } from "./node-http-shared.js";

type Identity = { readonly cert: string; readonly key: string };
type Destination = { readonly origin: string; readonly cert: string };
const fingerprint = (cert: string) => new X509Certificate(cert).fingerprint256;
const denied = () => new IntegrationFailure(new Error("Invalid HTTP pool peer or deployment."));
const path = "/internal/http-pool/v1";
const limit = 8192;
// A persisted recipe is normalized when the manager reads it. Field order
// can change on that round trip, while the order of array entries matters.
function deploymentLock(mode: unknown, recipe: unknown) {
  const serialized = JSON.stringify([mode, recipe], (_name, value: unknown) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash("sha256").update(serialized).digest("hex");
}
const remote = (target: Destination, identity: Identity) => {
  const url = new URL(target.origin);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new TypeError("Expected a private HTTPS origin.");
  }
  const pin = fingerprint(target.cert);
  const tls = {
    key: identity.key, cert: identity.cert, ca: target.cert, servername: "zelavis-pool.internal",
    checkServerIdentity: ((host, peer) => peer.fingerprint256 !== pin
      ? new Error("Unrecognized HTTP pool certificate.") : checkServerIdentity(host, peer)) satisfies typeof checkServerIdentity,
  };
  return { origin: url.origin, pin, tls };
};

const privateServer = (identity: Identity, ca: string[]) => ({
  key: identity.key, cert: identity.cert, ca, requestCert: true, rejectUnauthorized: true,
  minVersion: "TLSv1.3" as const, handshakeTimeout: 5000,
});

/** A dedicated, single-process authority per deployment. Mount forward only
 * behind the Platform's public HTTPS listener, never on the control listener. */
export interface HttpPoolWitnessOptions {
  /** Explicit first enrollment only. Normal startup refuses missing state. */
  readonly initialize?: boolean;
  readonly directory: string;
  readonly projectId: string;
  readonly artifact: string;
  readonly identity: Identity;
  readonly peers: Readonly<Record<string, Destination>>;
  readonly domainBindings: DomainBindingStore;
  readonly rootPath?: string;
  readonly protectedCookieNames?: readonly string[];
}

export function createHttpPoolWitness(options: HttpPoolWitnessOptions) {
  return present(Effect.gen(function* () {
    const lease = yield* integration(() => acquireLocalDataOwnership(options.directory));
    return yield* Effect.gen(function* () {
      const store = yield* evaluate(() => createLocalSqliteSystemStore({ filename: options.directory + "/http-pool.sqlite" }));
      return yield* Effect.gen(function* () {
        const scope = "fabric.http.witness.v1";
        const binding = { projectId: options.projectId, artifact: options.artifact };
        const row = options.initialize
          ? (yield* integration(() => store.setIfAbsent(scope, "deployment", binding))).record
          : yield* integration(() => store.get(scope, "deployment"));
        if (!isRecord(row?.value) || row.value.projectId !== binding.projectId || row.value.artifact !== binding.artifact) {
          return yield* denied();
        }
        const server = yield* evaluate(() => witnessServers(options, createHttpPoolAuthority({
          store, projectId: options.projectId, artifact: options.artifact, nodes: Object.keys(options.peers),
        }), 60000, () => store.close?.()));
        return { ...server, close: () => present(Effect.sync(server.close).pipe(
          Effect.ensuring(integration(() => lease.release()).pipe(Effect.orDie)))) };
      }).pipe(Effect.onError(() => Effect.sync(() => store.close?.())));
    }).pipe(Effect.onError(() => integration(() => lease.release()).pipe(Effect.orDie)));
  }));
}

type WitnessConfig = Omit<HttpPoolWitnessOptions, "directory">;
function ingressPins(certificates: readonly string[], local: string) {
  const pins = new Set(certificates.map(fingerprint));
  if (pins.size !== 3 || certificates.length !== 3 || !pins.has(fingerprint(local))) throw denied();
  return pins;
}

/** One local control listener per coordinator. All three ingress processes
 * read and write the same immutable deployment through their local voter. */
export function createReplicatedHttpPoolWitness(options: WitnessConfig & {
  readonly etcd: HttpPoolEtcd;
  readonly ingressCertificates: readonly string[];
  /** Identical across witnesses and peers. Defaults to three seconds. */
  readonly leaseMs?: ProjectPlacementAuthority["replicatedHttpLeaseMs"];
}) {
  return present(Effect.gen(function* () {
    const { projectId, artifact } = options;
    const nodes = Object.keys(options.peers).sort();
    const leaseMs = yield* evaluate(() => httpPoolLeaseMs(options.leaseMs));
    const { binding, quorum } = yield* evaluate(() => {
      const ingress = ingressPins(options.ingressCertificates, options.identity.cert);
      const identities = nodes.map(node => {
        const peer = remote(options.peers[node]!, options.identity);
        if (ingress.has(peer.pin)) throw denied();
        return [node, peer.pin, peer.origin];
      });
      if (new Set(identities.map(([, pin]) => pin)).size !== nodes.length) throw denied();
      return { binding: deploymentLock([projectId, artifact, leaseMs, [...ingress].sort()], identities),
        quorum: etcdHttpPool(projectId, options.etcd, leaseMs) };
    });
    yield* integration(() => quorum.checkMembership());
    const authority = yield* integration(() => createHttpPoolQuorum({
      quorum, projectId, artifact, binding, nodes, leaseMs, initialize: options.initialize,
    }));
    const server = yield* evaluate(() => witnessServers(options, authority, leaseMs, () => {}));
    return { ...server, close: () => present(Effect.sync(server.close)) };
  }));
}

function witnessServers(options: WitnessConfig, authority: Pick<ReturnType<typeof createHttpPoolAuthority>, "route" | "disconnect" | "current" | "setEnabled"> & {
  command: (node: string, message: unknown) => Promise<unknown>;
}, leaseMs: number, closeStore: () => void) {
  const { identity, projectId } = options;
  const peers = new Map(Object.entries(options.peers).map(([id, target]) => [id, remote(target, identity)]));
  const pins = new Map([...peers].map(([id, peer]) => [peer.pin, id]));
  if (pins.size !== peers.size || pins.has(fingerprint(identity.cert))) throw new TypeError("Dedicated peer certificates required.");
  const control = createServer(privateServer(identity, Object.values(options.peers).map(peer => peer.cert)), (req, res) => {
    const socket = req.socket as TLSSocket;
    const node = pins.get(socket.getPeerCertificate().fingerprint256);
    if (!socket.authorized || !node || req.method !== "POST" || req.url !== path) {
      res.writeHead(403, { connection: "close" }).end();
      return;
    }
    void present(Effect.gen(function* () {
      const request = yield* integration(() => toNodeLikeWebRequest(req, { url: "https://zelavis-pool.internal" + path }));
      const text = yield* readBoundedText(request, limit, "HTTP pool command");
      const message = yield* evaluate(() => parseJson(text, isJsonObject));
      if (message.leaseMs !== leaseMs) return yield* denied();
      return yield* integration(() => authority.command(node, message));
    })).then(result => {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ result: result ?? null }));
    }, () => res.writeHead(403, { connection: "close" }).end());
  });
  control.requestTimeout = 5000;
  control.headersTimeout = 5000;
  control.maxConnections = 256;

  const forward = (request: Request) => present(Effect.gen(function* () {
    const url = new URL(request.url);
    const binding = yield* integration(() => resolveVerifiedBinding(options.domainBindings, url.host));
    if (url.protocol !== "https:" || binding?.projectId !== projectId || binding.serviceName) {
      return new Response(null, { status: 404 });
    }
    return yield* integration(() => authority.route((owner, revoked) => present(Effect.gen(function* () {
      const peer = peers.get(owner.nodeId);
      if (!peer) return yield* denied();
      const response = yield* integration(() => forwardProjectSiteRequest({
        project: { id: projectId, runtime: { status: "running", url: peer.origin } },
        projects: { listOwned: () => present(Effect.succeed([])) },
        rootPath: options.rootPath ?? "/zelavis", protectedCookieNames: options.protectedCookieNames,
        fetchSite: (target, init) => {
          if (target.origin !== peer.origin || revoked.aborted) return present(Effect.fail(denied()));
          return fetchNodeSite(target, { ...init,
            signal: init.signal ? AbortSignal.any([init.signal, revoked]) : revoked }, peer.tls);
        },
      }, request));
      return toResponse(response);
    }))));
  }).pipe(Effect.catch(() => Effect.succeed(new Response(null, { status: 503, headers: { "cache-control": "no-store" } })))));
  return { control, forward, current: authority.current, setEnabled: authority.setEnabled,
    close() { authority.disconnect(); control.close(); control.closeAllConnections(); closeStore(); } };
}

function placementResult(value: ZelavisSystemStoreValue, projectId: string, nodeId: string): ProjectPlacementResult {
  if (isRecord(value) && value.granted === true && value.placement) {
    const placement = decodeProjectPlacement(value.placement, projectId);
    if (placement.nodeId === nodeId) return { granted: true, placement };
  }
  if (isRecord(value) && value.granted === false) {
    switch (value.reason) {
      case "invalid-request": case "policy-refused": case "owned": case "fencing-unavailable":
      case "stale": case "expired": case "contended":
        return { granted: false, reason: value.reason,
          ...(value.current ? { current: decodeProjectPlacement(value.current, projectId) } : {}) };
    }
  }
  throw new Error("Malformed placement response.");
}

/** Bind a locally prepared, immutable HTTP recipe to the witness. The witness
 * cannot upload a recipe, select a loopback port or read a peer's System Store. */
export function createHttpPoolPeer(options: {
  readonly identity: Identity;
  readonly witness: Destination;
  /** In quorum mode pin the three ingress identities including the local witness. */
  readonly ingressCertificates?: readonly string[];
  readonly leaseMs?: ProjectPlacementAuthority["replicatedHttpLeaseMs"];
  readonly nodeId: string;
  readonly projectId: string;
  readonly store: ZelavisSystemStore;
  readonly localPoolUrl: (id: string) => string | undefined;
  readonly observeTraffic: (id: string) => void;
}) {
  const { identity, projectId, nodeId, store } = options;
  const witness = remote(options.witness, identity);
  const ingressCerts = options.ingressCertificates;
  const pins = ingressCerts ? ingressPins(ingressCerts, options.witness.cert) : new Set([witness.pin]);
  if (pins.has(fingerprint(identity.cert))) throw denied();
  if (!ingressCerts && options.leaseMs !== undefined) throw denied();
  const httpLease = ingressCerts ? httpPoolLeaseMs(options.leaseMs) : undefined;
  const leaseMs = httpLease ?? 60000;
  let deployment: { artifact: string; lock: string } | undefined;
  const call = Effect.fn("HttpPoolPeer.command")(function* (method: string, id: string, token?: ProjectPlacementToken) {
    if (!deployment || id !== projectId || (token && token.nodeId !== nodeId)) return yield* denied();
    if (method === "validate" || method === "acquire" || method === "renew") {
      const current = (yield* integration(() => store.get("projects", projectId)))?.value;
      if (!isRecord(current) || !projectDescriptorRecord(current) || current.id !== projectId || current.deletion ||
          current.desiredState !== "running" || current.storageReady || current.ownerProjectId ||
          deploymentLock(current.isolationMode, current.recipe) !== deployment.lock) {
        return yield* denied();
      }
    }
    const body = JSON.stringify({ ...deployment, method, leaseMs, projectId, session: token?.ownerSession, epoch: token?.epoch });
    const response = yield* integration(() => fetchNodeSite(new URL(path, witness.origin), {
      method: "POST", body, signal: AbortSignal.timeout(3000), headers: { "content-type": "application/json" },
    }, witness.tls));
    const text = yield* readBoundedText(response, limit, "HTTP pool response");
    if (response.status !== 200) return yield* denied();
    const packet = yield* evaluate(() => parseJson(text, isJsonObject));
    if (!Object.hasOwn(packet, "result")) return yield* denied();
    return packet.result;
  });
  const change = (method: string, token: ProjectPlacementToken, duration: number = leaseMs) => present(Effect.gen(function* () {
    if (duration !== leaseMs) return yield* denied();
    const reply = yield* call(method, token.projectId, token);
    return yield* evaluate(() => placementResult(reply, projectId, nodeId));
  }));
  const authority: ProjectPlacementAuthority = {
    ...(httpLease ? { replicatedHttpLeaseMs: httpLease } : {}),
    current: id => present(Effect.gen(function* () {
      const reply = yield* call("current", id);
      return reply === null ? undefined : yield* evaluate(() => decodeProjectPlacement(reply, id));
    })),
    validate: token => present(call("validate", token.projectId, token).pipe(Effect.map(value => value === true))),
    acquire: input => change("acquire", { ...input, epoch: input.expectedEpoch }, input.leaseMs),
    renew: (token, duration) => change("renew", token, duration),
    release: token => change("release", token),
  };
  const follow = () => present(Effect.gen(function* () {
    const row = yield* integration(() => store.get("projects", projectId));
    const value = row?.value;
    if (!row || !isRecord(value) || !projectDescriptorRecord(value) || value.id !== projectId ||
        value.runtimeKind !== "native" || !value.recipe || value.recipe.managed || value.ownerProjectId || value.storageReady ||
        value.deletion || !isRecord(value.runtime) || value.runtime.status !== "stopped" ||
        !isRecord(value.capabilities) || value.capabilities.statelessRuntimeReplicas !== true ||
        value.capabilities.managedDatabase !== false || value.capabilities.persistentFilesystem !== false) {
      return yield* denied();
    }
    const install = value.recipe.install;
    const artifact = value.isolationMode === "container" && install?.driver === "oci" ? install.image?.split("@sha256:")[1]
      : value.isolationMode === "hardened-os" && install?.driver === "js" ? install.httpModule : undefined;
    if (!artifact || install?.persistent || install?.outbound || !/^[a-f0-9]{64}$/.test(artifact)) return yield* denied();
    const lock = deploymentLock(value.isolationMode, value.recipe);
    deployment = { artifact, lock };
    if ((yield* call("join", projectId)) !== true) return yield* denied();
    const running = { ...row.value as Record<string, ZelavisSystemStoreValue>, desiredState: "running" };
    const accepted = yield* integration(() => store.compareAndSet("projects", projectId, row.updatedAt, running, row.value));
    if (!accepted) return yield* denied();
  }).pipe(Effect.onError(() => Effect.sync(() => { deployment = undefined; }))));
  const ingress = createTlsServer(privateServer(identity, ingressCerts ? [...ingressCerts] : [options.witness.cert]), socket => {
    const target = options.localPoolUrl(projectId);
    const port = target && /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(target)?.[1];
    if (!socket.authorized || !pins.has(socket.getPeerCertificate().fingerprint256) || !deployment || !port) {
      socket.destroy();
      return;
    }
    options.observeTraffic(projectId);
    const local = createConnection({ host: "127.0.0.1", port: Number(port) });
    const close = () => { local.destroy(); socket.destroy(); };
    socket.once("error", close).once("close", close);
    local.once("error", close).once("close", close);
    socket.pipe(local).pipe(socket);
  });
  return { authority, follow, ingress };
}
