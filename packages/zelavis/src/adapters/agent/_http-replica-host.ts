import { validWorkerSlot } from "../../core/workload/replicas.js";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import type { Duplex } from "node:stream";
import { Effect } from "effect";
import { isRecord } from "../../core/json-validation.js";
import { IntegrationFailure, integration, lifecycleGate, evaluate } from "../../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore } from "../../system-store.js";
import type { ProjectDispatchClaims } from "../../core/agent/project-dispatch.js";
import { healthy, type LocalEndpoint } from "../network/_local-http-pool.js";
import { HTTP_PROJECT_OPERATION, DOCKER_PROJECT_OPERATION } from "../projects/_http-project-runtime.js";

const namespace = "agent.http.replicas";
const deny = () => new IntegrationFailure(new Error("Replica grant refused."));
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export interface HttpReplicaWorker {
  readonly artifacts: readonly string[];
  readonly execute: (operation: string, args: Readonly<Record<string, string>>) => Promise<Record<string, unknown>>;
}

export function validArtifacts(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 16 && value.every(item => typeof item === "string" && /^[a-f0-9]{64}$/.test(item));
}

/** The Agent accepts only explicitly provisioned stateless artifacts. No client
 * chooses a host path, a forwarding address or an operation outside this pair. */
export function createReplicaHost(store: ZelavisSystemStore, worker: HttpReplicaWorker) {
  if (!validArtifacts(worker.artifacts)) throw new TypeError("Invalid HTTP replica artifacts.");
  const exclusive = lifecycleGate();
  const streams = new Map<string, Set<Duplex>>();
  const endpoints = new Map<string, LocalEndpoint>();
  const detach = (key: string) => {
    endpoints.delete(key);
    for (const stream of streams.get(key) ?? []) stream.destroy();
    streams.delete(key);
  };
  const lookup = Effect.fn("ReplicaHost.lookup")(function* (key: string) {
    const row = (yield* integration(() => store.get(namespace, key)))?.value;
    if (row === undefined) return;
    if (!isRecord(row) || typeof row.issued !== "number" || typeof row.expires !== "number" ||
        typeof row.spec !== "string" || (row.op !== HTTP_PROJECT_OPERATION && row.op !== DOCKER_PROJECT_OPERATION) ||
        !isRecord(row.args) || !Object.values(row.args).every(v => typeof v === "string")) return yield* deny();
    return { issued: row.issued, expires: row.expires, op: row.op, spec: row.spec, args: row.args as Record<string, string> };
  });
  const retire = Effect.fn("ReplicaHost.retire")(function* (key: string, row: { issued: number; expires: number; op: string; spec: string; args: Record<string, string> }, issued: number) {
    detach(key);
    yield* integration(() => worker.execute(row.op, { ...row.args, action: "stop" }));
    yield* integration(() => store.set(namespace, key, { ...row, issued, expires: 0 }));
  });
  const sweep = () => Effect.gen(function* () {
    let after: string | undefined;
    do {
      const page = yield* integration(() => store.page(namespace, { limit: 128, after }));
      after = page.next;
      yield* Effect.forEach(page.records, ({ key, value }) => {
        if (isRecord(value) && typeof value.expires === "number" && value.expires > Date.now()) return Effect.void;
        return exclusive(key, () => Effect.gen(function* () {
          const row = yield* lookup(key);
          if (!row || row.expires > Date.now()) return;
          if (row.expires) yield* retire(key, row, row.issued);
          else if (Date.now() - row.issued > 65_000) yield* integration(() => store.delete(namespace, key));
        })).pipe(Effect.catch(() => Effect.logWarning("Worker replica retirement needs retry.")));
      }, { concurrency: 4, discard: true });
    } while (after);
  });
  const dispatch = Effect.fn("ReplicaHost.dispatch")(function* (claims: ProjectDispatchClaims, command: string, stream?: Duplex) {
    const payload: unknown = yield* evaluate(() => JSON.parse(command));
    if (!isRecord(payload) || !isRecord(payload.args) || !Object.values(payload.args).every(v => typeof v === "string")) return yield* deny();
    const op = payload.operation;
    const { action, ...args } = payload.args as Record<string, string>;
    if ((op !== HTTP_PROJECT_OPERATION && op !== DOCKER_PROJECT_OPERATION) ||
        args.project !== claims.projectId || !validWorkerSlot(args.slot ?? "") || args.storage !== "none" ||
        (action === "connect") !== !!stream || !args.image) return yield* deny();
    const digest = op === HTTP_PROJECT_OPERATION ? args.image : args.image.split("@sha256:")[1];
    // A worker can become coordinator after fencing. A retired worker grant
    // must never stop the successor's local service at the same slot index.
    args.project = "worker-" + hash(args.project);
    const spec = hash(JSON.stringify([op, args]));
    const key = hash(args.project + ":" + args.slot);
    return yield* exclusive(key, () => Effect.gen(function* () {
      const row = yield* lookup(key);
      const now = Date.now();
      if (claims.expiresAt <= now) return yield* deny();
      const run = (action: string) => integration(() => worker.execute(op, { ...args, action }));
      if (action === "stop" || action === "destroy") {
        if (row && (row.spec !== spec || row.issued > claims.issuedAt)) return yield* deny();
        if (row) yield* retire(key, row, claims.issuedAt);
        else yield* integration(() => store.set(namespace, key, { op, args, spec, issued: claims.issuedAt, expires: 0 }));
        return { running: false };
      }
      if (!digest || !worker.artifacts.includes(digest)) return yield* deny();
      if (action === "check" || action === "verify") return { ready: (yield* run(action)).ready === true };
      const active = row && row.expires > now && row.spec === spec;
      if (stream) {
        const endpoint = endpoints.get(key);
        if (!active || !endpoint || "connect" in endpoint || stream.destroyed) return yield* deny();
        const upstream = createConnection("path" in endpoint ? endpoint : { host: "127.0.0.1", port: endpoint.port });
        const sockets = streams.get(key) ?? new Set<Duplex>();
        sockets.add(stream);
        streams.set(key, sockets);
        stream.once("close", () => { sockets.delete(stream); upstream.destroy(); });
        upstream.once("error", () => stream.destroy());
        upstream.once("close", () => stream.destroy());
        upstream.once("connect", () => {
          stream.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: zelavis-replica\r\n\r\n");
          stream.pipe(upstream).pipe(stream);
        });
        return { running: true };
      }
      if (action === "start" || action === "renew") {
        if ((action === "renew" && !active) || (row && (row.issued >= claims.issuedAt || (row.expires && row.spec !== spec)))) return yield* deny();
        yield* integration(() => store.set(namespace, key, { spec, args, op, issued: claims.issuedAt, expires: now + 60_000 }));
        if (action === "renew") return { running: true };
        yield* run("start");
      } else if (action !== "status") return yield* deny();
      else if (!active) return { running: false };
      const reply = yield* run("status");
      const endpoint = reply.running === true && reply.private === true ?
        { path: (op === HTTP_PROJECT_OPERATION ? "/run/zelavis-http/" : "/run/zelavis-docker/") + key.slice(0, 32) + ".sock" } :
        reply.running === true && args.network === "bridge" && typeof reply.port === "number" && Number.isInteger(reply.port) &&
        reply.port >= 1024 && reply.port <= 65535 ? { port: reply.port } : undefined;
      for (let attempt = 0; endpoint && attempt < (action === "start" ? 30 : 1); attempt++) {
        if (yield* healthy(endpoint)) {
          endpoints.set(key, endpoint);
          return { running: true };
        }
        if (action === "start") yield* Effect.sleep("250 millis");
      }
      endpoints.delete(key);
      return { running: false };
    }));
  });
  return { dispatch, sweep, close: () => { for (const key of streams.keys()) detach(key); } };
}
