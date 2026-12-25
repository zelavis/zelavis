import { Effect } from "effect";
import type { FabricNode, FabricNodeCapacity } from "../core/fabric/index.js";
import { IntegrationFailure } from "../core/runtime/effect-boundary.js";
import type { NodeDestination, NodeEnrollmentAuthority } from "./node-enrollment.js";
import { DEFAULT_STORAGE_ENGINE, SCALE_OUT_STORAGE_ENGINE, storageEngineLabel, type EngineName } from "../db/storage-engine.js";

/** Limit concurrent pin reads and probes across the fleet. */
const PROBE_CONCURRENCY = 8;

export interface ProjectAgentProbe {
  readonly ready: boolean;
  /** What the Agent measured of its host, when usable. */
  readonly replicaArtifacts?: readonly string[];
  readonly capacity?: Required<FabricNodeCapacity>;
  readonly storageEngines?: ReadonlyArray<EngineName>;
  readonly rocksdb?: true;
}

interface RemoteNodeSources {
  readonly destinations: Readonly<Record<string, NodeDestination>>;
  readonly resolveDestination?: (nodeId: string) => Effect.Effect<NodeDestination | undefined, IntegrationFailure>;
  readonly cacheDestinations: () => Effect.Effect<Readonly<Record<string, NodeDestination>>, IntegrationFailure>;
  readonly inventoryNodes: () => Effect.Effect<readonly FabricNode[], IntegrationFailure>;
}

/** Configured nodes win over enrolled nodes. The local node keeps its own identity. */
export const loadRemoteNodeSources = Effect.fn("RemoteNodeSources.load")(function* <StaticNode>(options: {
  readonly localNodeId: string;
  readonly staticNodes: Readonly<Record<string, StaticNode>>;
  readonly registry?: Pick<NodeEnrollmentAuthority, "destination" | "destinations">;
  readonly loadDestination: (node: StaticNode) => Effect.Effect<NodeDestination, IntegrationFailure>;
  readonly probe: (target: NodeDestination, nodeId: string) => Effect.Effect<ProjectAgentProbe, IntegrationFailure>;
  readonly workerRuntime: { readonly runtimeEngine: string; readonly runtimeDriver: string };
}) {
  const { localNodeId, staticNodes, registry } = options;
  if (!localNodeId || staticNodes[localNodeId]) {
    return yield* Effect.fail(new IntegrationFailure(new Error("Remote dispatch needs a distinct local Fabric Node id.")));
  }
  const loaded = yield* Effect.forEach(
    Object.entries(staticNodes),
    ([nodeId, node]) => options.loadDestination(node).pipe(
      Effect.map((destination) => [nodeId, destination] as const),
    ),
    { concurrency: PROBE_CONCURRENCY },
  );
  const destinations: Readonly<Record<string, NodeDestination>> = Object.fromEntries(loaded);
  const resolveDestination = registry === undefined
    ? undefined
    : (nodeId: string) =>
        nodeId === localNodeId
          ? Effect.succeed(undefined)
          : registry.destination(nodeId).pipe(Effect.mapError((error) => new IntegrationFailure(error)));

  const inventoryNodes = Effect.fn("RemoteNodeSources.inventoryNodes")(function* () {
    const registered = registry === undefined
      ? {}
      : yield* registry.destinations().pipe(Effect.mapError((error) => new IntegrationFailure(error)));
    const targets: [string, NodeDestination][] = [
      ...Object.entries(destinations),
      ...Object.entries(registered).filter(([nodeId]) => destinations[nodeId] === undefined && nodeId !== localNodeId),
    ];
    return yield* Effect.forEach(
      targets,
      ([nodeId, target]) => options.probe(target, nodeId).pipe(Effect.map((probe): FabricNode => {
        const extraEngines: EngineName[] = [
          ...(probe.storageEngines ?? []).filter((engine) => engine !== DEFAULT_STORAGE_ENGINE),
          ...(probe.rocksdb && !(probe.storageEngines ?? []).includes(SCALE_OUT_STORAGE_ENGINE) ? [SCALE_OUT_STORAGE_ENGINE] : []),
        ];
        return {
          id: nodeId,
          status: probe.ready ? "ready" : "unavailable",
          ...(probe.replicaArtifacts?.length || extraEngines.length ? { labels: {
            ...Object.fromEntries((probe.replicaArtifacts ?? []).map(digest => ["zelavis.http." + digest, "ready"])),
            ...Object.fromEntries(extraEngines.map(engine => [storageEngineLabel(engine), "ready"])),
          } } : {}),
          ...(probe.capacity ? { capacity: probe.capacity } : {}),
          roles: ["worker"],
          ...options.workerRuntime,
        };
      })),
      { concurrency: PROBE_CONCURRENCY },
    );
  });

  const cacheDestinations = Effect.fn("RemoteNodeSources.cacheDestinations")(function* () {
    const registered = registry ? yield* registry.destinations().pipe(Effect.mapError(error => new IntegrationFailure(error))) : {};
    return { ...Object.fromEntries(Object.entries(registered).filter(([id]) => id !== localNodeId)), ...destinations };
  });
  return { destinations, cacheDestinations, ...(resolveDestination ? { resolveDestination } : {}), inventoryNodes } satisfies RemoteNodeSources;
});
