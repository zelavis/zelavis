import { Effect } from "effect";
import { IntegrationFailure, integration, lifecycleGate, present } from "../core/runtime/effect-boundary.js";
import { isRecord } from "../core/json-validation.js";
import type { ZelavisSystemStore } from "../system-store.js";
import { createProjectPlacementAuthority, type ProjectPlacementRecord, type ProjectPlacementToken } from "./project-placement-authority.js";

const deploymentNamespace = "fabric.http.deployments.v1";
const refuse = () => new IntegrationFailure(new Error("HTTP pool authority refused the operation."));

/**
 * One exclusive ingress per immutable stateless deployment. Fencing revokes the
 * prior epoch at that ingress. This cannot fence a database or any other writer.
 * The authority, the deployment lock and the ingress live on the same host.
 */
export function createHttpPoolAuthority(options: {
  store: ZelavisSystemStore;
  projectId: string;
  artifact: string;
  nodes: readonly string[];
  now?: () => number;
}) {
  const { projectId, artifact, store } = options;
  const nodes = new Set(options.nodes);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(projectId) || projectId.length > 256 ||
      !/^[a-f0-9]{64}$/.test(artifact) || nodes.size < 2 || nodes.size !== options.nodes.length) {
    throw new TypeError("Invalid stateless HTTP deployment.");
  }
  const exclusive = lifecycleGate();
  const flights = new Map<number, Set<AbortController>>();
  const revoke = (epoch: number) => {
    const active = flights.get(epoch);
    flights.delete(epoch);
    for (const controller of active ?? []) controller.abort();
  };
  const authority = createProjectPlacementAuthority({
    store, now: options.now,
    mayPlace: (id, node) => id === projectId && nodes.has(node),
    fencePrevious: prior => {
      if (prior.projectId !== projectId) return false;
      revoke(prior.epoch);
      return true;
    },
  });
  const deployment = () => integration(() => store.get(deploymentNamespace, projectId));
  const enabled = (record: unknown, lock?: string) =>
    isRecord(record) && record.artifact === artifact && record.enabled === true &&
    typeof record.lock === "string" && (lock === undefined || record.lock === lock);

  // The authenticated peer never chooses a storage namespace, a destination,
  // the length of the lease, or the identity of another peer.
  const command = (nodeId: string, input: unknown) => present(exclusive(projectId, () => Effect.gen(function* () {
    if (!nodes.has(nodeId) || !isRecord(input) || input.projectId !== projectId || input.artifact !== artifact ||
        typeof input.lock !== "string" || !/^[a-f0-9]{64}$/.test(input.lock)) return yield* refuse();
    const lock = input.lock;
    if (input.method === "join") {
      const row = yield* integration(() => store.setIfAbsent(deploymentNamespace, projectId, { artifact, lock, enabled: true }));
      if (!enabled(row.record.value, lock)) return yield* refuse();
      return true;
    }
    const row = yield* deployment();
    if (!enabled(row?.value, lock)) return yield* refuse();
    if (input.method === "current") return yield* integration(() => authority.current(projectId));
    if (typeof input.session !== "string" || !Number.isSafeInteger(input.epoch)) return yield* refuse();
    const token: ProjectPlacementToken = { projectId, nodeId, ownerSession: input.session, epoch: Number(input.epoch) };
    switch (input.method) {
      case "acquire": return yield* integration(() => authority.acquire({ ...token, expectedEpoch: token.epoch, leaseMs: 60000 }));
      case "validate": return yield* integration(() => authority.validate(token));
      case "renew": return yield* integration(() => authority.renew(token, 60000));
      case "release": {
        const released = yield* integration(() => authority.release(token));
        if (released.granted) revoke(token.epoch);
        return released;
      }
      default: return yield* refuse();
    }
  })));

  const route = <A>(send: (owner: ProjectPlacementRecord, signal: AbortSignal) => Promise<A>) => present(Effect.gen(function* () {
    const controller = new AbortController();
    const owner = yield* exclusive(projectId, () => Effect.gen(function* () {
      const claim = yield* integration(() => authority.current(projectId));
      if (!claim || !nodes.has(claim.nodeId) || !enabled((yield* deployment())?.value) ||
          !(yield* integration(() => authority.validate(claim)))) return yield* refuse();
      const set = flights.get(claim.epoch) ?? new Set<AbortController>();
      set.add(controller);
      flights.set(claim.epoch, set);
      return claim;
    }));
    return yield* Effect.gen(function* () {
      const result = yield* integration(() => send(owner, controller.signal));
      if (controller.signal.aborted || !(yield* integration(() => authority.validate(owner)))) return yield* refuse();
      return result;
    }).pipe(Effect.ensuring(Effect.sync(() => {
      const set = flights.get(owner.epoch);
      set?.delete(controller);
      if (!set?.size) flights.delete(owner.epoch);
    })));
  }));

  const disconnect = () => { for (const epoch of flights.keys()) revoke(epoch); };
  const setEnabled = (active: boolean) => present(exclusive(projectId, () => Effect.gen(function* () {
    const row = yield* deployment();
    if (!row || !isRecord(row.value) || row.value.artifact !== artifact || typeof row.value.lock !== "string") {
      return yield* refuse();
    }
    const value = { artifact, lock: row.value.lock, enabled: active };
    const written = yield* integration(() => store.compareAndSet(deploymentNamespace, projectId, row.updatedAt, value, row.value));
    if (!written) return yield* refuse();
    if (!active) {
      disconnect();
      const claim = yield* integration(() => authority.current(projectId));
      if (claim?.state === "active") yield* integration(() => authority.release(claim));
    }
  })));
  return { command, route, setEnabled, disconnect, current: () => authority.current(projectId) };
}
