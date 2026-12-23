import { Effect } from "effect";
import { evaluate, IntegrationFailure, integration, lifecycleGate, present } from "../core/runtime/effect-boundary.js";
import { isJsonObject, isRecord } from "../core/json-validation.js";
import { decodeProjectPlacement, type ProjectPlacementRecord } from "./project-placement-authority.js";

export function httpPoolLeaseMs(ms: unknown = 3000) {
  if (ms === 2000 || ms === 3000 || ms === 5000 || ms === 10000) return ms;
  throw new TypeError("Expected a replicated HTTP lease of 2000, 3000, 5000 or 10000 ms.");
}
export interface PoolSnapshot {
  readonly revision: string;
  readonly live: boolean;
  readonly value: unknown;
}
export interface PoolQuorum {
  /** Linearizable read of the durable record and its independently expiring marker. */
  read(): Promise<PoolSnapshot>;
  /** Compare both revisions. Replace the marker under a fresh lease, or remove it. */
  commit(previous: PoolSnapshot, value: unknown, live: boolean): Promise<boolean>;
}
const refused = () => new IntegrationFailure(new Error("No valid HTTP quorum claim."));
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

interface Deployment {
  binding: string;
  enabled: boolean;
  lock?: string;
  owner?: ProjectPlacementRecord;
}

/** One immutable deployment. The consensus store decides expiry. Wall time
 * is only a scheduling hint for the local manager, never proof of ownership. */
export function createHttpPoolQuorum(options: {
  quorum: PoolQuorum; projectId: string; artifact: string; binding: string;
  nodes: readonly string[]; initialize?: boolean; leaseMs?: number;
}) {
  const { projectId, artifact, binding, quorum } = options;
  const nodes = new Set(options.nodes);
  const leaseMs = httpPoolLeaseMs(options.leaseMs);
  const exclusive = lifecycleGate();
  const flights = new Set<AbortController>();
  const disconnect = () => { for (const controller of flights) controller.abort(); };
  const decode = (row: PoolSnapshot): Deployment => {
    const value = row.value;
    if (!isJsonObject(value) || value.binding !== binding || typeof value.enabled !== "boolean" ||
        (value.lock !== undefined && !digest(value.lock))) throw refused();
    const owner = value.owner === undefined ? undefined : decodeProjectPlacement(value.owner, projectId);
    if ((owner && (!nodes.has(owner.nodeId) || !value.lock)) ||
        (row.live && (!value.enabled || owner?.state !== "active"))) throw refused();
    return { binding, enabled: value.enabled, lock: value.lock,
      owner: owner && !row.live ? { ...owner, state: "released" } : owner };
  };
  const read = Effect.fn("HttpQuorum.read")(function* () {
    const row = yield* integration(() => quorum.read());
    return { row, value: yield* evaluate(() => decode(row)) };
  });
  const commit = (row: PoolSnapshot, value: Deployment) =>
    integration(() => quorum.commit(row, value, value.enabled && value.owner?.state === "active"));
  const current = () => present(read().pipe(Effect.map(({ value }) => value.owner)));
  const command = (nodeId: string, input: unknown) => present(exclusive(projectId, () => Effect.gen(function* () {
    if (!nodes.has(nodeId) || !isRecord(input) || input.projectId !== projectId ||
        input.artifact !== artifact || !digest(input.lock)) return yield* refused();
    const { row, value } = yield* read();
    if (!value.enabled) return yield* refused();
    if (!value.lock && input.method === "join") {
      if (!(yield* commit(row, { ...value, lock: input.lock }))) {
        const fresh = yield* read();
        if (!fresh.value.enabled || fresh.value.lock !== input.lock) return yield* refused();
      }
      return true;
    }
    if (value.lock !== input.lock) return yield* refused();
    const prior = value.owner;
    if (input.method === "join") return true;
    if (input.method === "current") return prior;
    if (typeof input.session !== "string" || !Number.isSafeInteger(input.epoch)) return yield* refused();
    const matches = prior?.nodeId === nodeId && prior.ownerSession === input.session && prior.epoch === input.epoch;
    if (input.method === "validate") return matches && row.live;
    if (input.method === "acquire") {
      if ((prior?.epoch ?? 0) !== input.epoch) return { granted: false, reason: "stale" };
      if (row.live) return { granted: false, reason: "owned" };
    } else if (input.method === "renew" || input.method === "release") {
      if (!matches || !row.live) return { granted: false, reason: "stale" };
    } else return yield* refused();
    const release = input.method === "release";
    const owner = yield* evaluate(() => decodeProjectPlacement({
      schemaVersion: 1, authority: "platform", projectId, nodeId,
      ownerSession: String(input.session), revision: (prior?.revision ?? 0) + 1,
      epoch: (prior?.epoch ?? 0) + (input.method === "acquire" ? 1 : 0),
      leaseExpiresAt: Date.now() + leaseMs, state: release ? "released" : "active",
    }, projectId));
    if (!(yield* commit(row, { ...value, owner }))) return { granted: false, reason: "contended" };
    if (release || input.method === "acquire") disconnect();
    return { granted: true, placement: owner };
  })));
  const setEnabled = (enabled: boolean) => present(exclusive(projectId, () => Effect.gen(function* () {
    const { row, value } = yield* read();
    if (value.enabled === enabled) return;
    const owner = value.owner && { ...value.owner, state: "released" as const };
    if (!(yield* commit(row, { ...value, enabled, owner }))) return yield* refused();
    disconnect();
  })));
  const route = <A>(send: (owner: ProjectPlacementRecord, signal: AbortSignal) => Promise<A>) => present(Effect.gen(function* () {
    const claim = (yield* read()).value.owner;
    if (claim?.state !== "active") return yield* refused();
    const controller = new AbortController();
    flights.add(controller);
    return yield* Effect.gen(function* () {
      const result = yield* integration(() => send(claim, controller.signal));
      // Remote ingress processes cannot share AbortControllers. Never publish
      // buffered bytes until a fresh majority read confirms the same epoch.
      const owner = (yield* read()).value.owner;
      if (controller.signal.aborted || owner?.state !== "active" || owner.epoch !== claim.epoch ||
          owner.nodeId !== claim.nodeId || owner.ownerSession !== claim.ownerSession) return yield* refused();
      return result;
    }).pipe(Effect.ensuring(Effect.sync(() => { flights.delete(controller); })));
  }));
  return present(Effect.gen(function* () {
    if (!digest(artifact) || !digest(binding) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(projectId) ||
        projectId.length > 256 || nodes.size < 2 || nodes.size !== options.nodes.length) return yield* refused();
    if (options.initialize) {
      const row = yield* integration(() => quorum.read());
      if (row.revision === "0") yield* commit(row, { binding, enabled: true });
    }
    yield* read();
    return { command, current, setEnabled, route, disconnect };
  }));
}
