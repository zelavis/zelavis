import { Effect } from "effect";
import { present, integrationValue, type IntegrationFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";

const NAMESPACE = "fabric.project-ownership.v1";
const MAX_LEASE_MS = 15 * 60_000;

export interface ProjectPlacementRecord {
  readonly schemaVersion: 1;
  readonly authority: "platform";
  readonly projectId: string;
  readonly nodeId: string;
  readonly ownerSession: string;
  /** Strictly increases on every activation, including same-Node takeover. */
  readonly epoch: number;
  readonly revision: number;
  readonly leaseExpiresAt: number;
  readonly state: "active" | "released";
}

export interface ProjectPlacementToken {
  readonly projectId: string;
  readonly nodeId: string;
  readonly ownerSession: string;
  readonly epoch: number;
}

export type ProjectPlacementResult =
  | { readonly granted: true; readonly placement: ProjectPlacementRecord }
  | {
      readonly granted: false;
      readonly reason: "invalid-request" | "policy-refused" | "owned" | "fencing-unavailable" | "stale" | "expired" | "contended";
      readonly current?: ProjectPlacementRecord;
    };

export interface ProjectPlacementAuthority {
  /** Dedicated stateless HTTP manager, with quorum-controlled expiry. */
  readonly replicatedHttpLeaseMs?: 2000 | 3000 | 5000 | 10000;
  current(projectId: string): Promise<ProjectPlacementRecord | undefined>;
  acquire(input: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly ownerSession: string;
    readonly expectedEpoch: number;
    readonly leaseMs: number;
  }): Promise<ProjectPlacementResult>;
  renew(token: ProjectPlacementToken, leaseMs: number): Promise<ProjectPlacementResult>;
  release(token: ProjectPlacementToken): Promise<ProjectPlacementResult>;
  validate(token: ProjectPlacementToken): Promise<boolean>;
}

const validId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 &&
  !/[\u0000-\u001f]/.test(value);
const validEpoch = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const validLease = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_LEASE_MS;

export function decodeProjectPlacement(value: ZelavisSystemStoreValue, projectId: string): ProjectPlacementRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Malformed Project placement authority record");
  }
  const record = value as unknown as ProjectPlacementRecord;
  if (record.schemaVersion !== 1 || record.authority !== "platform" ||
      record.projectId !== projectId || !validId(record.nodeId) ||
      !validId(record.ownerSession) || !validEpoch(record.epoch) ||
      record.epoch === 0 || !validEpoch(record.revision) || record.revision === 0 ||
      !Number.isSafeInteger(record.leaseExpiresAt) ||
      (record.state !== "active" && record.state !== "released")) {
    throw new Error("Malformed Project placement authority record");
  }
  return record;
}

const matches = (record: ProjectPlacementRecord, token: ProjectPlacementToken) =>
  record.projectId === token.projectId && record.nodeId === token.nodeId &&
  record.ownerSession === token.ownerSession && record.epoch === token.epoch;

/**
 * System Store CAS is the single writer of Project placement ownership.
 * A plan or route URL grants nothing; only an active unexpired record does.
 */
export function createProjectPlacementAuthority(options: {
  readonly store: ZelavisSystemStore;
  readonly mayPlace: (projectId: string, nodeId: string) => Promise<boolean> | boolean;
  /** Must prove the prior owner is stopped before an expired lease is taken over. */
  readonly fencePrevious?: (placement: ProjectPlacementRecord) => Promise<boolean> | boolean;
  readonly now?: () => number;
}): ProjectPlacementAuthority {
  const now = options.now ?? Date.now;
  const read = (projectId: string) => present(Effect.gen(function* () {
    const record = (yield* integrationValue(options.store.get(NAMESPACE, projectId)));
    return record ? { stored: record, value: decodeProjectPlacement(record.value, projectId) } : undefined;
  }));
  const refuse = (
    reason: Exclude<ProjectPlacementResult, { granted: true }>["reason"],
    current?: ProjectPlacementRecord,
  ): ProjectPlacementResult => ({ granted: false, reason, ...(current ? { current } : {}) });

  return {
    current(projectId) {
    return present(Effect.gen(function* () {
      if (!validId(projectId)) return undefined;
      return ((yield* integrationValue(read(projectId))))?.value;
    }));
  },
    acquire(input) {
    return present(Effect.gen(function* () {
      const request = structuredClone(input);
      if (!validId(request.projectId) || !validId(request.nodeId) ||
          !validId(request.ownerSession) || !validEpoch(request.expectedEpoch) ||
          !validLease(request.leaseMs)) return (yield* integrationValue(refuse("invalid-request")));
      if (!((yield* integrationValue(options.mayPlace(request.projectId, request.nodeId))))) return (yield* integrationValue(refuse("policy-refused")));
      const observed = (yield* integrationValue(read(request.projectId)));
      const previous = observed?.value;
      if ((previous?.epoch ?? 0) !== request.expectedEpoch) return (yield* integrationValue(refuse("stale", previous)));
      const instant = now();
      if (previous?.state === "active" && previous.leaseExpiresAt > instant) {
        return (yield* integrationValue(refuse("owned", previous)));
      }
      if (previous?.state === "active" &&
          !((yield* integrationValue(options.fencePrevious?.(previous))))) {
        return (yield* integrationValue(refuse("fencing-unavailable", previous)));
      }
      if (!Number.isSafeInteger(instant) ||
          !Number.isSafeInteger(instant + request.leaseMs) ||
          (previous && previous.epoch >= Number.MAX_SAFE_INTEGER)) return (yield* integrationValue(refuse("invalid-request", previous)));
      const placement: ProjectPlacementRecord = {
        schemaVersion: 1,
        authority: "platform",
        projectId: request.projectId,
        nodeId: request.nodeId,
        ownerSession: request.ownerSession,
        epoch: (previous?.epoch ?? 0) + 1,
        revision: (previous?.revision ?? 0) + 1,
        leaseExpiresAt: instant + request.leaseMs,
        state: "active",
      };
      const value = placement as unknown as ZelavisSystemStoreValue;
      const written = observed
        ? (yield* integrationValue(options.store.compareAndSet(NAMESPACE, request.projectId, observed.stored.updatedAt, value, observed.stored.value)))
        : ((yield* integrationValue(options.store.setIfAbsent(NAMESPACE, request.projectId, value)))).created;
      return written ? { granted: true, placement } : refuse("contended", ((yield* integrationValue(read(request.projectId))))?.value);
    }));
  },
    renew(token, leaseMs) {
    return present(Effect.gen(function* () {
      const claim = structuredClone(token);
      if (!validId(claim.projectId) || !validId(claim.nodeId) ||
          !validId(claim.ownerSession) || !validEpoch(claim.epoch) ||
          !validLease(leaseMs)) return (yield* integrationValue(refuse("invalid-request")));
      const observed = (yield* integrationValue(read(claim.projectId)));
      const previous = observed?.value;
      if (!observed || !previous || !matches(previous, claim) || previous.state !== "active") {
        return (yield* integrationValue(refuse("stale", previous)));
      }
      const instant = now();
      if (previous.leaseExpiresAt <= instant) return (yield* integrationValue(refuse("expired", previous)));
      if (!Number.isSafeInteger(instant) || !Number.isSafeInteger(instant + leaseMs)) {
        return (yield* integrationValue(refuse("invalid-request", previous)));
      }
      const placement: ProjectPlacementRecord = {
        ...previous,
        revision: previous.revision + 1,
        leaseExpiresAt: Math.max(previous.leaseExpiresAt, instant + leaseMs),
      };
      const written = (yield* integrationValue(options.store.compareAndSet(NAMESPACE, claim.projectId,
        observed.stored.updatedAt, placement as unknown as ZelavisSystemStoreValue, observed.stored.value)));
      return written ? { granted: true, placement } : refuse("contended", ((yield* integrationValue(read(claim.projectId))))?.value);
    }));
  },
    release(token) {
    return present(Effect.gen(function* () {
      const claim = structuredClone(token);
      if (!validId(claim.projectId) || !validId(claim.nodeId) ||
          !validId(claim.ownerSession) || !validEpoch(claim.epoch)) return (yield* integrationValue(refuse("invalid-request")));
      const observed = (yield* integrationValue(read(claim.projectId)));
      const previous = observed?.value;
      if (!observed || !previous || !matches(previous, claim)) return (yield* integrationValue(refuse("stale", previous)));
      if (previous.state === "released") return { granted: true, placement: previous };
      const placement: ProjectPlacementRecord = {
        ...previous, state: "released", revision: previous.revision + 1,
      };
      const written = (yield* integrationValue(options.store.compareAndSet(NAMESPACE, claim.projectId,
        observed.stored.updatedAt, placement as unknown as ZelavisSystemStoreValue, observed.stored.value)));
      return written ? { granted: true, placement } : refuse("contended", ((yield* integrationValue(read(claim.projectId))))?.value);
    }));
  },
    validate(token) {
    return present(Effect.gen(function* () {
      if (!validId(token.projectId) || !validId(token.nodeId) ||
          !validId(token.ownerSession) || !validEpoch(token.epoch)) return false;
      const placement = ((yield* integrationValue(read(token.projectId))))?.value;
      return (yield* integrationValue(Boolean(placement && placement.state === "active" &&
        placement.leaseExpiresAt > now() && matches(placement, token))));
    }));
  },
  };
}

/** Read-only Agent adapter for a local System Store sharing the host clock. */
export function readLocalProjectPlacementLease(
  store: ZelavisSystemStore,
  projectId: string,
): Promise<(ProjectPlacementRecord & { readonly authorityNow: number }) | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<(ProjectPlacementRecord & { readonly authorityNow: number }) | undefined, IntegrationFailure> {
  if (!validId(projectId)) return undefined;
  const stored = (yield* integrationValue(store.get(NAMESPACE, projectId)));
  if (!stored) return undefined;
  return { ...decodeProjectPlacement(stored.value, projectId), authorityNow: Date.now() };
}));
  }

/** Deletion participant runs after the Project stops, before its data is removed. */
export function deleteProjectPlacementAuthority(
  store: ZelavisSystemStore,
  projectId: string,
): Promise<void> {
    return present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
  if (!validId(projectId)) throw new TypeError("Invalid Project id for placement cleanup");
  (yield* integrationValue(store.delete(NAMESPACE, projectId)));
}));
  }
