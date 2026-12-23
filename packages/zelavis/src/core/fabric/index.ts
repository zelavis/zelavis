import { FABRIC_MAX_REPLICAS } from "../workload/replicas.js";
import { present, integration, integrationValue } from "../runtime/effect-boundary.js";
import type {
  ZelavisAccessRequirement,
  ZelavisEndpointGroup,
  ZelavisRuntimeService,
  ZelavisServerRoute,
} from "../runtime/contracts.js";
import type {
  ZelavisNodeRole,
  ZelavisProjectWorkloadCapabilities,
  ZelavisProjectWorkloadIdentity,
  ZelavisRuntimeAuthority,
  ZelavisWorkloadPlacement,
  ZelavisWorkloadPlacementState,
} from "../workload/index.js";
import { Context, Data, Effect, Layer, ManagedRuntime } from "effect";

export type FabricMode = "single-node" | "cluster";

export type FabricNodeStatus =
  | "ready"
  | "degraded"
  | "draining"
  | "unavailable";

export type FabricNodeRole = ZelavisNodeRole;

export type FabricPlacementState = ZelavisWorkloadPlacementState;

export type FabricMigrationState =
  | "planned"
  | "preparing"
  | "copying"
  | "catching-up"
  | "quiescing"
  | "committing"
  | "cleaning-up"
  | "completed"
  | "failed";

export type FabricFeatureState = "available" | "planned";

export interface FabricNodeCapacity {
  readonly cpuCores?: number;
  readonly memoryBytes?: number;
  readonly diskBytes?: number;
}

/** Normalized pressure values use the inclusive range 0..1. */
export interface FabricNodeLoad {
  readonly cpu?: number;
  readonly memory?: number;
  readonly disk?: number;
  readonly diskIo?: number;
  readonly network?: number;
  readonly activeRequests?: number;
  readonly sqliteWritePressure?: number;
  readonly jobPressure?: number;
}

export interface FabricNode {
  readonly id: string;
  readonly status: FabricNodeStatus;
  readonly roles: readonly FabricNodeRole[];
  readonly runtimeEngine?: string;
  readonly runtimeDriver?: string;
  readonly capacity?: FabricNodeCapacity;
  readonly load?: FabricNodeLoad;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface FabricProjectPlacement
  extends ZelavisWorkloadPlacement<ZelavisProjectWorkloadIdentity> {
  readonly projectKind: string;
  readonly runtimeStatus?: string;
}

export type FabricReplicaMode = "single" | "fixed" | "automatic";

/**
 * Project replica intent. Automatic mode reacts only to Project-level demand;
 * Node capacity decides where a requested replica may run, not whether demand
 * exists.
 */
export interface FabricProjectReplicaPolicy {
  readonly mode: FabricReplicaMode;
  readonly replicas?: number;
  readonly minReplicas?: number;
  readonly maxReplicas?: number;
  readonly scaleOutCpuThreshold?: number;
  readonly scaleInCpuThreshold?: number;
  readonly scaleOutRequestThreshold?: number;
  readonly scaleInRequestThreshold?: number;
}

export interface FabricProjectScaleSignal {
  readonly currentReplicas: number;
  /** Normalized inclusive range 0..1. */
  readonly cpu?: number;
  /** Normalized inclusive range 0..1. */
  readonly requests?: number;
}

export interface FabricProjectReplicaResources {
  readonly cpuCores?: number;
  readonly memoryBytes?: number;
  readonly diskBytes?: number;
}

export interface FabricProjectPlacementRequest {
  readonly identity: ZelavisProjectWorkloadIdentity;
  readonly projectKind: string;
  readonly runtimeDriver?: string;
  readonly capabilities: Pick<
    ZelavisProjectWorkloadCapabilities,
    "statelessRuntimeReplicas"
  > &
    Partial<Pick<ZelavisProjectWorkloadCapabilities, "managedDatabase">>;
  /** Slot zero anchors ingress. Other workers must advertise the locked artifact. */
  readonly httpPool?: { readonly coordinator: string; readonly artifact: string };
  readonly replicaPolicy?: FabricProjectReplicaPolicy;
  readonly scaleSignal?: FabricProjectScaleSignal;
  readonly resources?: FabricProjectReplicaResources;
  readonly allowedNodeIds?: readonly string[];
  readonly requiredLabels?: Readonly<Record<string, string>>;
  /**
   * Project that owns this one, if any.
   *
   * An owned Project exists to serve its owner — a Project's own frontend, for
   * instance — so the two are one placement group: the owned Project is placed
   * only on nodes its owner occupies, and moving the owner moves it too.
   * Planning them independently would let a Project's frontend land on a
   * different node than the Project it fronts.
   *
   * This is the Project Cell placement-group rule applied one level down.
   */
  readonly ownerProjectId?: string;
}

export interface FabricPlannedProjectReplica {
  readonly identity: ZelavisProjectWorkloadIdentity;
  readonly projectKind: string;
  readonly replicaId: string;
  readonly replicaIndex: number;
  readonly runtimeNodeId: string;
}

export type FabricUnplacedReplicaReason =
  | "no-eligible-node"
  | "insufficient-capacity"
  /** Its owner could not be placed, so there is no node it may share. */
  | "owner-unplaced"
  /** Ownership formed a cycle, so no member of it has an anchor. */
  | "owner-cycle";

export interface FabricUnplacedProjectReplica {
  readonly identity: ZelavisProjectWorkloadIdentity;
  readonly projectKind: string;
  readonly replicaId: string;
  readonly replicaIndex: number;
  readonly reason: FabricUnplacedReplicaReason;
}

export interface FabricPlacementPlan {
  readonly replicas: readonly FabricPlannedProjectReplica[];
  readonly unplaced: readonly FabricUnplacedProjectReplica[];
}

export interface FabricMigration {
  readonly id: string;
  readonly scope: "project" | "tenant-data";
  readonly projectId: string;
  readonly tenantId?: string;
  readonly sourceNodeId: string;
  readonly destinationNodeId: string;
  readonly expectedGeneration: number;
  readonly state: FabricMigrationState;
}

export interface FabricFeatures {
  readonly projectPlacement: FabricFeatureState;
  readonly multiNode: FabricFeatureState;
  readonly automaticBalancing: FabricFeatureState;
  readonly projectMigration: FabricFeatureState;
  readonly zelavisAppDataPlacement: FabricFeatureState;
  readonly replication: FabricFeatureState;
  readonly infrastructureAutoscaling: FabricFeatureState;
}

export interface FabricSnapshot {
  readonly authority: ZelavisRuntimeAuthority;
  readonly mode: FabricMode;
  readonly status: "ready" | "degraded" | "unavailable";
  readonly localNodeId: string;
  readonly nodes: readonly FabricNode[];
  readonly projectPlacements: readonly FabricProjectPlacement[];
  readonly migrations: readonly FabricMigration[];
  readonly features: FabricFeatures;
}

type Awaitable<T> = T | Promise<T>;

export interface FabricInventorySource {
  readonly nodes?: () => Awaitable<readonly FabricNode[]>;
  readonly projectPlacements?: () =>
    Awaitable<readonly FabricProjectPlacement[]>;
  readonly projectPlacement?: (
    projectId: string,
  ) => Awaitable<FabricProjectPlacement | undefined>;
  readonly migrations?: () => Awaitable<readonly FabricMigration[]>;
}

export interface FabricServiceOptions {
  readonly authority?: ZelavisRuntimeAuthority;
  readonly mode?: FabricMode;
  readonly localNode?: FabricNode;
  readonly inventory?: FabricInventorySource;
  readonly features?: Partial<FabricFeatures>;
  readonly access?: {
    /** Set to false only for an intentionally public embedded inventory. */
    readonly view?: ZelavisAccessRequirement | false;
    /** Set to false only for an intentionally public embedded planner. */
    readonly manage?: ZelavisAccessRequirement | false;
  };
}

export interface FabricApi {
  readonly snapshot: () => Promise<FabricSnapshot>;
  readonly listNodes: () => Promise<readonly FabricNode[]>;
  readonly getNode: (nodeId: string) => Promise<FabricNode | undefined>;
  readonly listProjectPlacements: () =>
    Promise<readonly FabricProjectPlacement[]>;
  readonly getProjectPlacement: (
    projectId: string,
  ) => Promise<FabricProjectPlacement | undefined>;
  readonly planProjectPlacements: (
    requests: readonly FabricProjectPlacementRequest[],
  ) => Promise<FabricPlacementPlan>;
  readonly listMigrations: () => Promise<readonly FabricMigration[]>;
}

export class FabricInventoryError extends Data.TaggedError(
  "FabricInventoryError",
)<{
  readonly operation: string;
  readonly cause: unknown;
}> {}

export class Fabric extends Context.Service<
  Fabric,
  {
    readonly snapshot: Effect.Effect<FabricSnapshot, FabricInventoryError>;
  }
>()("zelavis/Fabric") {}

const defaultFeatures: FabricFeatures = {
  projectPlacement: "available",
  multiNode: "planned",
  automaticBalancing: "planned",
  projectMigration: "planned",
  zelavisAppDataPlacement: "available",
  replication: "planned",
  infrastructureAutoscaling: "planned",
};

const defaultLocalNode: FabricNode = {
  id: "local",
  status: "ready",
  roles: ["gateway", "control", "worker"],
  runtimeDriver: "local",
};

const defaultAuthority: ZelavisRuntimeAuthority = {
  scope: "platform",
  scopeId: "local-platform",
  capabilities: ["hosting:projects", "hosting:fabric"],
};

function readInventory<A>(
  operation: string,
  source: (() => Awaitable<readonly A[]>) | undefined,
  fallback: readonly A[],
): Effect.Effect<readonly A[], FabricInventoryError> {
  if (!source) {
    return Effect.succeed(fallback);
  }

  return Effect.tryPromise({
    try: () => present(integration(() => source())),
    catch: (cause) => new FabricInventoryError({ operation, cause }),
  });
}

function sortNodes(nodes: readonly FabricNode[]): readonly FabricNode[] {
  return [...nodes].sort((left, right) => left.id.localeCompare(right.id));
}

function sortPlacements(
  placements: readonly FabricProjectPlacement[],
): readonly FabricProjectPlacement[] {
  return [...placements].sort((left, right) =>
    left.identity.workloadId.localeCompare(right.identity.workloadId),
  );
}

function sortMigrations(
  migrations: readonly FabricMigration[],
): readonly FabricMigration[] {
  return [...migrations].sort((left, right) => left.id.localeCompare(right.id));
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function normalizedPressure(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.min(1, Math.max(0, value));
}

export function desiredReplicaCount(request: FabricProjectPlacementRequest): number {
  const policy = request.replicaPolicy ?? { mode: "single" };
  if (!request.capabilities.statelessRuntimeReplicas || policy.mode === "single") {
    return 1;
  }
  // A runtime that holds a database has one writer, and its singleton duties (index refresh, schedules, workflow
  // resumption, job and webhook delivery) run only where that writer is. Until those duties follow a lease that
  // moves between replicas, a second replica would either repeat them or never run them, so it is never planned.
  if (request.capabilities.managedDatabase === true) {
    return 1;
  }

  const min = positiveInteger(policy.minReplicas, 1);
  if (policy.mode === "fixed") {
    // In fixed mode `replicas` *is* the target, so it is also the default
    // ceiling. Defaulting `max` to `min` silently resolved
    // `{ mode: "fixed", replicas: 3 }` to a single replica whenever
    // `maxReplicas` was omitted.
    const fixed = Math.max(min, positiveInteger(policy.replicas, min));
    // `maxReplicas` still caps the fixed target when it is supplied; it just
    // defaults to the target instead of to `min`.
    const ceiling = positiveInteger(policy.maxReplicas, fixed);
    return Math.max(min, Math.min(fixed, ceiling));
  }

  const max = Math.max(min, positiveInteger(policy.maxReplicas, min));

  const current = Math.min(
    max,
    Math.max(min, positiveInteger(request.scaleSignal?.currentReplicas, min)),
  );
  const cpu = normalizedPressure(request.scaleSignal?.cpu);
  const requests = normalizedPressure(request.scaleSignal?.requests);
  const scaleOut =
    (cpu !== undefined &&
      cpu >= (normalizedPressure(policy.scaleOutCpuThreshold) ?? 0.75)) ||
    (requests !== undefined &&
      requests >=
        (normalizedPressure(policy.scaleOutRequestThreshold) ?? 0.75));
  if (scaleOut) {
    return Math.min(max, current + 1);
  }

  const hasSignal = cpu !== undefined || requests !== undefined;
  const scaleIn =
    hasSignal &&
    (cpu === undefined ||
      cpu <= (normalizedPressure(policy.scaleInCpuThreshold) ?? 0.25)) &&
    (requests === undefined ||
      requests <=
        (normalizedPressure(policy.scaleInRequestThreshold) ?? 0.25));
  return scaleIn ? Math.max(min, current - 1) : current;
}

interface FabricPlannedNodeUsage {
  replicas: number;
  cpuCores: number;
  memoryBytes: number;
  diskBytes: number;
  projects: Map<string, number>;
}

function eligibleNode(
  node: FabricNode,
  request: FabricProjectPlacementRequest,
): boolean {
  if (node.status !== "ready" || !node.roles.includes("worker")) {
    return false;
  }
  if (request.runtimeDriver && node.runtimeDriver !== request.runtimeDriver) {
    return false;
  }
  if (request.httpPool && node.id !== request.httpPool.coordinator &&
      node.labels?.["zelavis.http." + request.httpPool.artifact] !== "ready") return false;
  if (request.allowedNodeIds && !request.allowedNodeIds.includes(node.id)) {
    return false;
  }
  return Object.entries(request.requiredLabels ?? {}).every(
    ([name, value]) => node.labels?.[name] === value,
  );
}

// HTTP resource limits are integer millicores. Remove only floating-point
// roundoff at a millicore boundary, preserving finer non-HTTP reservations.
function addCpuCores(used: number, requested: number) {
  const total = used + Math.max(0, requested);
  const millicores = Math.round(total * 1000);
  const rounded = millicores / 1000;
  return Number.isSafeInteger(millicores) && Math.abs(total - rounded) <= Number.EPSILON * total ? rounded : total;
}

function hasCapacity(
  node: FabricNode,
  usage: FabricPlannedNodeUsage,
  resources: FabricProjectReplicaResources,
): boolean {
  const cpuCores = Math.max(0, resources.cpuCores ?? 0);
  const memoryBytes = Math.max(0, resources.memoryBytes ?? 0);
  const diskBytes = Math.max(0, resources.diskBytes ?? 0);
  return (
    (node.capacity?.cpuCores === undefined ||
      addCpuCores(usage.cpuCores, cpuCores) <= node.capacity.cpuCores) &&
    (node.capacity?.memoryBytes === undefined ||
      usage.memoryBytes + memoryBytes <= node.capacity.memoryBytes) &&
    (node.capacity?.diskBytes === undefined ||
      usage.diskBytes + diskBytes <= node.capacity.diskBytes)
  );
}

function nodeScore(
  node: FabricNode,
  usage: FabricPlannedNodeUsage,
  projectId: string,
): number {
  const sameProjectReplicas = usage.projects.get(projectId) ?? 0;
  const capacityShare = node.capacity?.cpuCores
    ? usage.cpuCores / node.capacity.cpuCores
    : usage.replicas * 0.01;
  const pressure =
    (normalizedPressure(node.load?.cpu) ?? 0) +
    (normalizedPressure(node.load?.memory) ?? 0) +
    (normalizedPressure(node.load?.activeRequests) ?? 0);
  return sameProjectReplicas * 1_000 + pressure * 100 + capacityShare * 10;
}

/**
 * Produces a deterministic desired placement plan. It does not start runtimes:
 * Fabric persists/fences decisions and Agents execute them in a later stage.
 */
export function planFabricProjectPlacements(
  nodes: readonly FabricNode[],
  requests: readonly FabricProjectPlacementRequest[],
): FabricPlacementPlan {
  const sortedNodes = [...nodes].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
  const usage = new Map<string, FabricPlannedNodeUsage>(
    sortedNodes.map((node) => [
      node.id,
      {
        replicas: 0,
        cpuCores: 0,
        memoryBytes: 0,
        diskBytes: 0,
        projects: new Map(),
      },
    ]),
  );
  const replicas: FabricPlannedProjectReplica[] = [];
  const unplaced: FabricUnplacedProjectReplica[] = [];

  // Nodes each Project ended up on, so an owned Project can be confined to its
  // owner's. Recorded as it goes, which is why owners must be planned first.
  const placedNodes = new Map<string, Set<string>>();

  const byId = new Map(
    requests.map((request) => [request.identity.workloadId, request]),
  );

  for (const request of orderRequestsByOwnership(requests)) {
    const projectId = request.identity.workloadId;

    // An owner named but not present in this plan is not an error: the caller
    // may be planning a subset. It is only unsatisfiable when the owner is
    // here and could not be placed.
    const ownerId = request.ownerProjectId;
    const ownerFailure = ownerId
      ? ownershipFailure(ownerId, byId, placedNodes)
      : undefined;

    if (ownerFailure) {
      for (let replicaIndex = 0; replicaIndex < desiredReplicaCount(request); replicaIndex += 1) {
        unplaced.push({
          identity: request.identity,
          projectKind: request.projectKind,
          replicaId: `${projectId}:runtime:${replicaIndex + 1}`,
          replicaIndex,
          reason: ownerFailure,
        });
      }
      continue;
    }

    const ownerNodes = ownerId ? placedNodes.get(ownerId) : undefined;
    const eligible = sortedNodes.filter(
      (node) =>
        eligibleNode(node, request) && (!ownerNodes || ownerNodes.has(node.id)),
    );
    const resources = request.resources ?? {};
    const count = desiredReplicaCount(request);

    for (let replicaIndex = 0; replicaIndex < count; replicaIndex += 1) {
      const replicaId = `${projectId}:runtime:${replicaIndex + 1}`;
      const candidates = eligible
        .filter((node) => (!request.httpPool || replicaIndex > 0 || node.id === request.httpPool.coordinator) &&
          hasCapacity(node, usage.get(node.id)!, resources))
        .sort((left, right) => {
          const score =
            nodeScore(left, usage.get(left.id)!, projectId) -
            nodeScore(right, usage.get(right.id)!, projectId);
          return score || left.id.localeCompare(right.id);
        });
      const selected = candidates[0];
      if (!selected) {
        unplaced.push({
          identity: request.identity,
          projectKind: request.projectKind,
          replicaId,
          replicaIndex,
          reason: eligible.length === 0 ? "no-eligible-node" : "insufficient-capacity",
        });
        continue;
      }

      const selectedUsage = usage.get(selected.id)!;
      selectedUsage.replicas += 1;
      selectedUsage.cpuCores = addCpuCores(selectedUsage.cpuCores, resources.cpuCores ?? 0);
      selectedUsage.memoryBytes += Math.max(0, resources.memoryBytes ?? 0);
      selectedUsage.diskBytes += Math.max(0, resources.diskBytes ?? 0);
      selectedUsage.projects.set(
        projectId,
        (selectedUsage.projects.get(projectId) ?? 0) + 1,
      );
      let nodes = placedNodes.get(projectId);
      if (!nodes) {
        nodes = new Set();
        placedNodes.set(projectId, nodes);
      }
      nodes.add(selected.id);

      replicas.push({
        identity: request.identity,
        projectKind: request.projectKind,
        replicaId,
        replicaIndex,
        runtimeNodeId: selected.id,
      });
    }
  }

  return { replicas, unplaced };
}

/**
 * Why an owned Project cannot be placed, or undefined when it can.
 *
 * An owner that is not part of this plan is a refusal, not a free pass. The
 * planner would have no idea which nodes the owner occupies, so placing the
 * owned Project anywhere is the guess this rule exists to prevent. A caller
 * placing incrementally should either include the owner's request or pin the
 * owned Project with `allowedNodeIds`.
 */
function ownershipFailure(
  owner: string,
  byId: ReadonlyMap<string, FabricProjectPlacementRequest>,
  placedNodes: ReadonlyMap<string, ReadonlySet<string>>,
): FabricUnplacedReplicaReason | undefined {
  if (hasOwnershipCycle(owner, byId)) return "owner-cycle";
  return placedNodes.get(owner)?.size ? undefined : "owner-unplaced";
}

/**
 * Orders requests so an owner is planned before anything it owns.
 *
 * Ownership is expected to be one level deep, but a chain costs nothing to
 * support and a cycle must not hang the planner, so this is a depth-first walk
 * with an explicit visiting set rather than a single pass. Within a level the
 * original workload-id ordering is preserved, which is what keeps planning
 * deterministic.
 */
function orderRequestsByOwnership(
  requests: readonly FabricProjectPlacementRequest[],
): readonly FabricProjectPlacementRequest[] {
  const byId = new Map(
    requests.map((request) => [request.identity.workloadId, request]),
  );
  const sorted = [...requests].sort((left, right) =>
    left.identity.workloadId.localeCompare(right.identity.workloadId),
  );

  const ordered: FabricProjectPlacementRequest[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();

  const visit = (request: FabricProjectPlacementRequest) => {
    const id = request.identity.workloadId;
    if (done.has(id) || visiting.has(id)) return;

    visiting.add(id);
    const owner = request.ownerProjectId
      ? byId.get(request.ownerProjectId)
      : undefined;
    if (owner) visit(owner);
    visiting.delete(id);

    if (!done.has(id)) {
      done.add(id);
      ordered.push(request);
    }
  };

  for (const request of sorted) visit(request);
  return ordered;
}

/** Whether following ownership from `projectId` returns to where it started. */
function hasOwnershipCycle(
  projectId: string,
  byId: ReadonlyMap<string, FabricProjectPlacementRequest>,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = projectId;

  while (current) {
    if (seen.has(current)) return true;
    seen.add(current);
    current = byId.get(current)?.ownerProjectId;
  }

  return false;
}

function fabricStatus(
  localNodeId: string,
  nodes: readonly FabricNode[],
): FabricSnapshot["status"] {
  const localNode = nodes.find((node) => node.id === localNodeId);
  if (!localNode || localNode.status === "unavailable") {
    return "unavailable";
  }

  // A draining node is not accepting work, so the fleet is not fully ready.
  // Reporting `ready` while the only local node drains overstates readiness to
  // anything that routes on this summary.
  return nodes.some(
    (node) =>
      node.status === "degraded" ||
      node.status === "unavailable" ||
      node.status === "draining",
  )
    ? "degraded"
    : "ready";
}

export function createFabricLayer(
  options: FabricServiceOptions = {},
): Layer.Layer<Fabric> {
  const localNode = options.localNode ?? defaultLocalNode;
  const features: FabricFeatures = {
    ...defaultFeatures,
    ...options.features,
  };

  return Layer.effect(
    Fabric,
    Effect.gen(function* () {
      const readSnapshot = Effect.fn("Fabric.snapshot")(function* () {
        const inventory = yield* Effect.all({
          nodes: readInventory(
            "nodes",
            options.inventory?.nodes,
            [localNode],
          ),
          projectPlacements: readInventory(
            "projectPlacements",
            options.inventory?.projectPlacements,
            [],
          ),
          migrations: readInventory(
            "migrations",
            options.inventory?.migrations,
            [],
          ),
        });
        const nodes = sortNodes(inventory.nodes);

        return {
          authority: options.authority ?? defaultAuthority,
          mode: options.mode ?? (nodes.length > 1 ? "cluster" : "single-node"),
          status: fabricStatus(localNode.id, nodes),
          localNodeId: localNode.id,
          nodes,
          projectPlacements: sortPlacements(inventory.projectPlacements),
          migrations: sortMigrations(inventory.migrations),
          features,
        } satisfies FabricSnapshot;
      });

      return Fabric.of({ snapshot: readSnapshot() });
    }),
  );
}

function createFabricApi(options: FabricServiceOptions): FabricApi {
  const runtime = ManagedRuntime.make(createFabricLayer(options));
  const snapshot = () =>
    runtime.runPromise(Fabric.use((fabric) => fabric.snapshot));

  return {
    snapshot,
    listNodes() {
    return present(Effect.gen(function* () {
      return ((yield* integrationValue(snapshot()))).nodes;
    }));
  },
    getNode(nodeId) {
    return present(Effect.gen(function* () {
      return (yield* integrationValue(((yield* integrationValue(snapshot()))).nodes.find((node) => node.id === nodeId)));
    }));
  },
    listProjectPlacements() {
    return present(Effect.gen(function* () {
      return ((yield* integrationValue(snapshot()))).projectPlacements;
    }));
  },
    getProjectPlacement(projectId) {
    return present(Effect.gen(function* () {
      if (options.inventory?.projectPlacement) {
        return (yield* integrationValue(options.inventory.projectPlacement(projectId)));
      }
      return (yield* integrationValue(((yield* integrationValue(snapshot()))).projectPlacements.find(
        (placement) => placement.identity.workloadId === projectId,
      )));
    }));
  },
    planProjectPlacements(requests) {
    return present(Effect.gen(function* () {
      return (yield* integrationValue(planFabricProjectPlacements(((yield* integrationValue(snapshot()))).nodes, requests)));
    }));
  },
    listMigrations() {
    return present(Effect.gen(function* () {
      return ((yield* integrationValue(snapshot()))).migrations;
    }));
  },
  };
}

function isOptionalNormalizedNumber(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1)
  );
}

function isOptionalNonNegativeNumber(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0)
  );
}


function isStringRecord(
  value: unknown,
): value is Readonly<Record<string, string>> {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value).every((entry) => typeof entry === "string"),
  );
}

function isPlacementRequest(
  value: unknown,
): value is FabricProjectPlacementRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const request = value as Record<string, unknown>;
  const identity = request.identity as Record<string, unknown> | undefined;
  const capabilities = request.capabilities as
    | Record<string, unknown>
    | undefined;
  if (
    !identity ||
    identity.type !== "project" ||
    !isBoundedIdentifier(identity.scopeId) ||
    !isBoundedIdentifier(identity.workloadId) ||
    !isBoundedIdentifier(request.projectKind) ||
    !capabilities ||
    typeof capabilities.statelessRuntimeReplicas !== "boolean" ||
    (capabilities.managedDatabase !== undefined && typeof capabilities.managedDatabase !== "boolean")
  ) {
    return false;
  }

  const policy = request.replicaPolicy as Record<string, unknown> | undefined;
  if (
    policy &&
    (!(["single", "fixed", "automatic"] as const).includes(
      policy.mode as FabricReplicaMode,
    ) ||
      !isBoundedReplicaCount(policy.replicas) ||
      !isBoundedReplicaCount(policy.minReplicas) ||
      !isBoundedReplicaCount(policy.maxReplicas) ||
      !isOptionalNormalizedNumber(policy.scaleOutCpuThreshold) ||
      !isOptionalNormalizedNumber(policy.scaleInCpuThreshold) ||
      !isOptionalNormalizedNumber(policy.scaleOutRequestThreshold) ||
      !isOptionalNormalizedNumber(policy.scaleInRequestThreshold))
  ) {
    return false;
  }

  const signal = request.scaleSignal as Record<string, unknown> | undefined;
  if (
    signal &&
    (!isOptionalNonNegativeNumber(signal.currentReplicas) ||
      typeof signal.currentReplicas !== "number" ||
      !Number.isInteger(signal.currentReplicas) ||
      !isOptionalNormalizedNumber(signal.cpu) ||
      !isOptionalNormalizedNumber(signal.requests))
  ) {
    return false;
  }

  const resources = request.resources as Record<string, unknown> | undefined;
  if (
    resources &&
    (!isOptionalNonNegativeNumber(resources.cpuCores) ||
      !isOptionalNonNegativeNumber(resources.memoryBytes) ||
      !isOptionalNonNegativeNumber(resources.diskBytes))
  ) {
    return false;
  }

  return (
    (request.runtimeDriver === undefined ||
      isBoundedIdentifier(request.runtimeDriver)) &&
    (request.allowedNodeIds === undefined ||
      (Array.isArray(request.allowedNodeIds) &&
        request.allowedNodeIds.length <= FABRIC_MAX_CONSTRAINT_ENTRIES &&
        request.allowedNodeIds.every(isBoundedIdentifier))) &&
    (request.requiredLabels === undefined ||
      (isStringRecord(request.requiredLabels) &&
        isBoundedLabelRecord(request.requiredLabels)))
  );
}

function isBoundedLabelRecord(value: Record<string, string>): boolean {
  const entries = Object.entries(value);
  return (
    entries.length <= FABRIC_MAX_CONSTRAINT_ENTRIES &&
    entries.every(
      ([key, entry]) =>
        key.length <= FABRIC_MAX_IDENTIFIER_LENGTH &&
        entry.length <= FABRIC_MAX_IDENTIFIER_LENGTH,
    )
  );
}

function readPlacementRequests(
  body: unknown,
): readonly FabricProjectPlacementRequest[] | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return undefined;
  }
  const requests = (body as Record<string, unknown>).requests;
  if (!Array.isArray(requests)) return undefined;
  // Planning is permission-gated, but a compromised operator credential or an
  // accidental request must not be able to allocate an effectively unbounded
  // amount of work.
  if (requests.length > FABRIC_MAX_PLACEMENT_REQUESTS) return undefined;
  return requests.every(isPlacementRequest) ? requests : undefined;
}

/** Largest batch the placement planner will accept in one request. */
export const FABRIC_MAX_PLACEMENT_REQUESTS = 1_000;

/** Largest replica count any policy may ask for. */
export { FABRIC_MAX_REPLICAS };

/** Largest identifier or label string accepted in planning input. */
export const FABRIC_MAX_IDENTIFIER_LENGTH = 512;

/** Largest number of node ids or labels accepted on one request. */
export const FABRIC_MAX_CONSTRAINT_ENTRIES = 256;

function isBoundedIdentifier(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= FABRIC_MAX_IDENTIFIER_LENGTH
  );
}

function isBoundedReplicaCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      value > 0 &&
      value <= FABRIC_MAX_REPLICAS)
  );
}

function createFabricRoutes(
  options: FabricServiceOptions,
): readonly ZelavisServerRoute<FabricApi>[] {
  const viewAccess = options.access?.view === false
    ? undefined
    : options.access?.view ?? { permissions: ["fabric.view"] };
  const manageAccess = options.access?.manage === false
    ? undefined
    : options.access?.manage ?? { permissions: ["fabric.manage"] };
  return [
    {
      id: "fabric.snapshot",
      spec: {
        operationId: "getFabricSnapshot",
        summary: "Read the Fabric's current view of nodes and placements",
        tags: ["fabric"],
        responses: {
          200: { description: "Fabric snapshot" },
        },
      },
      method: "GET",
      path: "/snapshot",
      access: viewAccess,
      handler: ({ service }) => present(Effect.gen(function* () {
    return {
        status: 200,
        body: (yield* integrationValue(service.snapshot())),
      };
  })),
    },
    {
      id: "fabric.health",
      spec: {
        operationId: "getFabricHealth",
        summary: "Report Fabric health",
        tags: ["fabric"],
        responses: {
          200: { description: "Health" },
        },
      },
      method: "GET",
      path: "/health",
      handler: ({ service }) => present(Effect.gen(function* () {
        const snapshot = (yield* integrationValue(service.snapshot()));
        return {
          status: snapshot.status === "unavailable" ? 503 : 200,
          body: {
            status: snapshot.status,
            mode: snapshot.mode,
            localNodeId: snapshot.localNodeId,
            nodes: snapshot.nodes.length,
          },
        };
      })),
    },
    {
      id: "fabric.nodes.list",
      spec: {
        operationId: "listFabricNodes",
        summary: "List the physical nodes this Fabric owns",
        tags: ["fabric"],
        responses: {
          200: { description: "Nodes" },
        },
      },
      method: "GET",
      path: "/nodes",
      access: viewAccess,
      handler: ({ service }) => present(Effect.gen(function* () {
    return {
        status: 200,
        body: { nodes: (yield* integrationValue(service.listNodes())) },
      };
  })),
    },
    {
      id: "fabric.nodes.get",
      spec: {
        operationId: "getFabricNode",
        summary: "Read one node",
        tags: ["fabric"],
        responses: {
          200: { description: "Node" },
          404: { description: "No such node" },
        },
      },
      method: "GET",
      path: "/nodes/:nodeId",
      access: viewAccess,
      handler: ({ service, params }) => present(Effect.gen(function* () {
        const node = (yield* integrationValue(service.getNode(params.nodeId ?? "")));
        return node
          ? { status: 200, body: { node } }
          : { status: 404, body: { error: "Fabric node was not found." } };
      })),
    },
    {
      id: "fabric.project-placements.list",
      spec: {
        operationId: "listProjectPlacements",
        summary: "List where Projects are placed",
        tags: ["fabric"],
        responses: {
          200: { description: "Placements" },
        },
      },
      method: "GET",
      path: "/placements/projects",
      access: viewAccess,
      handler: ({ service }) => present(Effect.gen(function* () {
    return {
        status: 200,
        body: { placements: (yield* integrationValue(service.listProjectPlacements())) },
      };
  })),
    },
    {
      id: "fabric.project-placements.get",
      spec: {
        operationId: "getProjectPlacement",
        summary: "Read one Project's placement",
        tags: ["fabric"],
        responses: {
          200: { description: "Placement" },
          404: { description: "No placement for that Project" },
        },
      },
      method: "GET",
      path: "/placements/projects/:projectId",
      access: viewAccess,
      handler: ({ service, params }) => present(Effect.gen(function* () {
        const placement = (yield* integrationValue(service.getProjectPlacement(
          params.projectId ?? "",
        )));
        return placement
          ? { status: 200, body: { placement } }
          : {
              status: 404,
              body: { error: "Project placement was not found." },
            };
      })),
    },
    {
      id: "fabric.project-placements.plan",
      spec: {
        operationId: "planProjectPlacements",
        summary: "Compute a placement plan without applying it",
        tags: ["fabric"],
        responses: {
          200: { description: "Plan" },
          400: { description: "The plan is unsatisfiable" },
        },
      },
      method: "POST",
      path: "/placements/projects/plan",
      access: manageAccess,
      handler: ({ service, body }) => present(Effect.gen(function* () {
        const requests = readPlacementRequests(body);
        return requests
          ? {
              status: 200,
              body: { plan: (yield* integrationValue(service.planProjectPlacements(requests))) },
            }
          : {
              status: 400,
              body: {
                error: "Expected a valid Fabric Project placement request list.",
              },
            };
      })),
    },
    {
      id: "fabric.migrations.list",
      spec: {
        operationId: "listFabricMigrations",
        summary: "List in-flight placement migrations",
        tags: ["fabric"],
        responses: {
          200: { description: "Migrations" },
        },
      },
      method: "GET",
      path: "/migrations",
      access: viewAccess,
      handler: ({ service }) => present(Effect.gen(function* () {
    return {
        status: 200,
        body: { migrations: (yield* integrationValue(service.listMigrations())) },
      };
  })),
    },
  ];
}

export function createFabricService(
  options: FabricServiceOptions = {},
): ZelavisRuntimeService<FabricApi> {
  const endpointGroup = createFabricEndpointGroup(options);
  return {
    name: "zelavis/fabric",
    kind: "plugin",
    basePath: endpointGroup.basePath,
    service: endpointGroup.context,
    api: endpointGroup.api,
  };
}

export function createFabricEndpointGroup(
  options: FabricServiceOptions = {},
): ZelavisEndpointGroup<FabricApi> {
  return {
    id: "fabric",
    basePath: "/fabric",
    context: createFabricApi(options),
    origin: { type: "subsystem", subsystem: "fabric" },
    api: {
      v1: createFabricRoutes(options),
    },
  };
}

export const fabricService = createFabricService();

export default fabricService;
