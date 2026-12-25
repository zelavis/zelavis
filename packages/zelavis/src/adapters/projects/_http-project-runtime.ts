import type { ProjectPlacementAuthority, ProjectPlacementToken } from "../../platform/project-placement-authority.js";
import { FABRIC_MAX_REPLICAS } from "../../core/workload/replicas.js";
import { httpReplicaResources } from "../../project-isolation.js";
import { ZELAVIS_VERSION } from "../../version.js";
import type { Socket } from "node:net";
import { createHash } from "node:crypto";
import type { ZelavisSystemStore } from "../../system-store.js";
import { isRecord } from "../../core/json-validation.js";
import { projectDescriptorRecord } from "./_project-record-validation.js";
import { healthy, openLocalHttpPool, type LocalEndpoint, type LocalHttpPool } from "../network/_local-http-pool.js";
import { Effect } from "effect";
import { evaluate, integration, lifecycleGate, present, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisIsolationDetection } from "../../isolation/registry.js";
import { ZelavisProjectRuntimeError, type ZelavisProjectDescriptor, type ZelavisProjectRuntimeSnapshot } from "../../project.js";
import { defineEffectProjectRuntime } from "../project-runtime.js";

export const DOCKER_PROJECT_OPERATION = "zelavis.docker-project";

export const HTTP_PROJECT_OPERATION = "zelavis.http-project";
type Arguments = Readonly<Record<string, string>>;
export interface ReplicaTransport {
  run(node: string, operation: string, args: Arguments): Promise<Record<string, unknown>>;
  connect(node: string, operation: string, args: Arguments): Promise<Socket>;
}
const namespace = "isolation.http.assignments";
// Slot zero owns the real Project identity (including any persistent data).
// Separate local and worker replica names even if a Project id itself looks
// like a worker key. The wire protocol always carries the actual Project id.
const localIdentity = (id: string, slot: number) =>
  slot === 0 ? id : "local-" + createHash("sha256").update(id).digest("hex");
const maximum = (project: ZelavisProjectDescriptor) =>
  project.recipe?.install?.maxReplicas ?? project.recipe?.install?.replicas ?? 1;

const capabilities = Object.freeze({
  movable: false, liveMigration: false, persistentFilesystem: false, resourceLimits: true,
  statelessRuntimeReplicas: false, managedStorage: false, managedDatabase: false,
  databaseReplication: false, tenantPlacement: false, databaseSharding: false,
  independentRuntimeVersion: false, secureIsolation: false,
  runtimeOwnership: "zelavis-agent" as const, survivesControlPlaneRestart: true,
  description: "Isolated HTTP service with read-only root and Agent-enforced resource limits.",
});

export function createHttpProjectRuntime(options: {
  /** Operator ceiling across all slots. A recipe still has to request the resources. */
  readonly httpPoolBudget?: { cpuMillicores: number; memoryMiB: number; pids: number };
  /** Shared witness for independent stateless HTTP coordinators. */
  readonly placementAuthority?: Pick<ProjectPlacementAuthority, "validate">;
  readonly localNodeId?: string;
  readonly remote?: ReplicaTransport;
  readonly store: ZelavisSystemStore;
  readonly execute: (operation: string, args: Readonly<Record<string, string>>) => Promise<Record<string, unknown>>;
}) {
  const pools = new Map<string, LocalHttpPool>();
  const exclusive = lifecycleGate();
  const local = options.localNodeId ?? "local";
  const claims = new Map<string, ProjectPlacementToken>();
  const authorized = (id: string) => {
    const authority = options.placementAuthority;
    const token = claims.get(id);
    return authority && token ? authority.validate(token) : Promise.resolve(!authority);
  };
  // Each host recovers its own operations. A successor never inherits
  // a predecessor's assignment journal or its loopback sockets.
  const journalKey = (id: string) => options.placementAuthority ? JSON.stringify([local, id]) : id;
  const slots = (project: ZelavisProjectDescriptor) =>
    Array.from({ length: project.recipe?.install?.replicas ?? 1 }, () => local);
  const argumentsFor = (action: string, id: string, project?: Readonly<ZelavisProjectDescriptor>, slot = 0): Arguments => {
    const limits = project?.recipe?.isolation?.resources;
    const lock = project?.recipe?.install;
    const share = httpReplicaResources(limits, lock?.maxReplicas ?? lock?.replicas ?? 1);
    return {
      action, project: id, image: lock?.image ?? lock?.httpModule ?? "none", port: String(lock?.httpPort ?? 8080),
      ...(lock?.httpModule ? { release: ZELAVIS_VERSION } : {}),
      network: lock?.outbound ? "bridge" : "none",
      slot: String(slot), storage: lock?.persistent && action !== "stop" && action !== "destroy" ? (project?.storageReady ? "resume" : "create") : "none",
      cpu: String(share.cpuMillicores), memory: String(share.memoryMiB), pids: String(share.pids),
    };
  };
  const operationId = (project?: ZelavisProjectDescriptor) => project?.recipe?.install?.httpModule ? HTTP_PROJECT_OPERATION : DOCKER_PROJECT_OPERATION;
  const operation = (action: string, id: string, project?: ZelavisProjectDescriptor, slot = 0, node = local) => {
    const args = argumentsFor(action, node === local ? localIdentity(id, slot) : id, project, slot);
    const op = operationId(project);
    return integration(() => node === local ? options.execute(op, args) : options.remote!.run(node, op, args));
  };
  const probe = (): Promise<ZelavisIsolationDetection> => present(Effect.gen(function* () {
    const reply = yield* operation("probe", "probe").pipe(Effect.orElseSucceed((): Record<string, unknown> => ({})));
    const ready = reply.ready === true;
    return {
      state: ready ? "ready" as const : "unavailable" as const,
      installed: ready, healthy: ready, checkedAt: new Date().toISOString(),
      ...(ready ? { version: String(reply.major) } : { error: "The local Agent needs Docker Engine 28+, cgroup v2 and built-in seccomp." }),
    };
  }));
  const validate = (project: Readonly<ZelavisProjectDescriptor>) => evaluate(() => {
    const recipe = project.recipe;
    const lock = recipe?.install;
    const min = lock?.replicas ?? 1;
    const max = maximum(project);
    if (!recipe || !lock || project.runtimeKind !== "native" || project.ownerProjectId || project.engineVersion || recipe.managed ||
        (lock.httpModule ? lock.driver !== "js" || project.isolationMode !== "hardened-os" || lock.image || lock.persistent || lock.outbound :
          lock.driver !== "oci" || project.isolationMode !== "container" || !lock.image || !lock.httpPort) ||
        (lock.outbound && recipe.isolation?.network === "required") ||
        recipe.isolation?.resources?.diskMiB?.enforcement === "required" ||
        !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min || max > FABRIC_MAX_REPLICAS ||
        (lock.persistent && (max > 1 || lock.maxReplicas))) {
      throw new ZelavisProjectRuntimeError("A locked HTTP service is required. Persistent data requires one writer.");
    }
  });
  const admitBudget = (project: ZelavisProjectDescriptor) => evaluate(() => {
    const slots = maximum(project);
    const share = httpReplicaResources(project.recipe?.isolation?.resources, slots);
    const cap = options.httpPoolBudget ?? { cpuMillicores: 1000, memoryMiB: 768, pids: 96 };
    if (share.cpuMillicores < 10 || share.memoryMiB < 16 || share.pids < (project.recipe?.install?.httpModule ? 12 : 4)) {
      throw new ZelavisProjectRuntimeError("HTTP replica budget is too small. Reduce the ceiling or declare more CPU, memory and tasks.");
    }
    for (const key of ["cpuMillicores", "memoryMiB", "pids"] as const) {
      if (!Number.isSafeInteger(cap[key]) || share[key] * slots > cap[key]) {
        throw new ZelavisProjectRuntimeError("HTTP replica budget exceeds the operator limit for " + key + ".");
      }
    }
  });
  const lookup = Effect.fn("HttpProjects.lookup")(function* (id: string) {
    const value = (yield* integration(() => options.store.get("projects", id)))?.value;
    if (!projectDescriptorRecord(value) || value.id !== id) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Missing or invalid Docker Project."));
    }
    yield* validate(value);
    const runtime = "runtime" in value && isRecord(value.runtime) ? value.runtime : undefined;
    const port = runtime?.status === "running" && typeof runtime.url === "string"
      ? Number(/^http:\/\/127\.0\.0\.1:([0-9]{4,5})$/.exec(runtime.url)?.[1]) : 0;
    return { project: value, stopped: "desiredState" in value && value.desiredState === "stopped" &&
      runtime?.status === "stopped" && !("deletion" in value), port: port >= 1024 && port <= 65535 ? port : 0 };
  });
  const rolloutKey = "isolation.http.rollouts";
  // A crash before the recipe commit leaves the old lock authoritative.
  // Retire only affected instances here. Fabric decides whether to restart.
  const recover = Effect.fn("HttpProjects.recover")(function* (project: ZelavisProjectDescriptor, restore?: Map<number, LocalEndpoint>) {
    const id = project.id;
    const value = (yield* integration(() => options.store.get(rolloutKey, journalKey(id))))?.value;
    if (value === undefined) return;
    const lock = project.recipe?.install;
    if (!project.recipe || !lock?.image || lock.persistent || !isRecord(value) || typeof value.image !== "string" ||
        !Array.isArray(value.nodes) || value.nodes.length > maximum(project) ||
        !value.nodes.every((node): node is string => typeof node === "string" && (node === local || !!options.remote))) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Invalid image rollout journal."));
    }
    if (lock.image !== value.image) {
      const candidate: ZelavisProjectDescriptor = { ...project, recipe: { ...project.recipe, install: { ...lock, image: value.image } } };
      for (const [slot, node] of [...value.nodes.entries()].reverse()) {
        yield* (pools.get(id)?.drain(slot) ?? Effect.void);
        restore?.delete(slot);
        if (node !== local && (yield* operation("status", id, project, slot, node)).running === true) continue;
        yield* operation("stop", id, candidate, slot, node);
        if (restore) {
          restore.set(slot, yield* launch(project, slot, node));
          pools.get(id)?.publish(restore);
        }
      }
    }
    yield* integration(() => options.store.delete(rolloutKey, journalKey(id)));
  });
  const check = Effect.fn("HttpProjects.check")(function* (project: Readonly<ZelavisProjectDescriptor>) {
    yield* validate(project);
    yield* admitBudget(project);
    yield* recover(project);
    yield* Effect.forEach([...slots(project).keys()], slot => Effect.gen(function* () {
      if ((yield* operation("check", project.id, project, slot)).ready !== true) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError(project.recipe?.install?.httpModule ? "The locked HTTP module is unavailable." : "The locked Docker image is unavailable."));
      }
    }), { concurrency: 4, discard: true });
  });
  const endpoint = (project: ZelavisProjectDescriptor, slot: number, reply: Record<string, unknown>, node = local) => evaluate((): LocalEndpoint | undefined => {
    if (reply.running === false) return;
    if (reply.running === true) {
      if (node !== local) return { connect: () => options.remote!.connect(node, operationId(project), argumentsFor("connect", project.id, project, slot)) };
      if (!project.recipe?.install?.outbound && reply.private === true) {
        const key = createHash("sha256").update(localIdentity(project.id, slot) + ":" + slot).digest("hex").slice(0, 32);
        return { path: (project.recipe?.install?.httpModule ? "/run/zelavis-http/" : "/run/zelavis-docker/") + key + ".sock" };
      }
      const port = reply.port;
      if (project.recipe?.install?.outbound && typeof port === "number" &&
          Number.isInteger(port) && port >= 1024 && port <= 65535) return { port };
    }
    throw new ZelavisProjectRuntimeError("Invalid Docker ingress endpoint.");
  });
  function detach(id: string) {
    pools.get(id)?.close();
    pools.delete(id);
    claims.delete(id);
  }
  const publish = Effect.fn("HttpProjects.publish")(function* (id: string, targets: Map<number, LocalEndpoint>, replicaNodes: readonly string[], port = 0):
    Effect.fn.Return<ZelavisProjectRuntimeSnapshot, TaggedFailure> {
    if (!targets.size) {
      pools.get(id)?.publish(targets);
      return { status: "stopped" };
    }
    const pool = pools.get(id) ?? (yield* openLocalHttpPool(port, options.placementAuthority ? () => authorized(id) : undefined));
    pools.set(id, pool);
    pool.publish(targets);
    return { status: "running", url: pool.url, readyReplicas: targets.size, replicaNodes };
  });
  const assignments = Effect.fn("HttpProjects.assignments")(function* (project: ZelavisProjectDescriptor) {
    const value = (yield* integration(() => options.store.get(namespace, journalKey(project.id))))?.value;
    if (value === undefined) return slots(project);
    if (!Array.isArray(value) || !value.length || value.length > maximum(project) || value[0] !== local ||
        !value.every((node): node is string => typeof node === "string" && !!node && (node === local || !!options.remote))) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Invalid HTTP assignments."));
    }
    return value;
  });
  const inspect = Effect.fn("HttpProjects.inspect")(function* (project: ZelavisProjectDescriptor, nodes: readonly string[]) {
    const targets = new Map<number, LocalEndpoint>();
    yield* Effect.forEach([...nodes.entries()], ([slot, node]) => Effect.gen(function* () {
      const probe = operation("status", project.id, project, slot, node);
      const reply = yield* (node === local ? probe.pipe(
        Effect.onError(() => Effect.sync(() => pools.get(project.id)?.publish(new Map()))),
      ) : probe.pipe(Effect.orElseSucceed(() => ({ running: false }))));
      const current = yield* endpoint(project, slot, reply, node);
      if (current && (yield* healthy(current))) targets.set(slot, current);
    }), { concurrency: 4, discard: true });
    return new Map([...targets].sort(([a], [b]) => a - b));
  });
  const stop = (id: string, action = "stop") => exclusive(id, () => Effect.gen(function* () {
    const { project } = yield* lookup(id);
    const nodes = yield* assignments(project);
    detach(id);
    yield* recover(project);
    for (const [slot, node] of nodes.entries()) yield* operation(action, id, project, slot, node);
    yield* integration(() => options.store.delete(namespace, journalKey(id)));
    return { status: "stopped" as const };
  }));
  const launch = Effect.fn("HttpProjects.launch")(function* (project: ZelavisProjectDescriptor, slot: number, node: string) {
    const id = project.id;
    const current = yield* endpoint(project, slot, yield* operation("start", id, project, slot, node), node);
    for (let attempt = 0; current && attempt < 30; attempt++) {
      if (yield* healthy(current)) {
        const confirmed = yield* endpoint(project, slot, yield* operation("status", id, project, slot, node), node);
        if (confirmed && ("path" in current ? "path" in confirmed && current.path === confirmed.path :
          "connect" in current ? "connect" in confirmed : "port" in confirmed && current.port === confirmed.port)) return current;
        break;
      }
      yield* Effect.sleep("250 millis");
    }
    return yield* Effect.fail(new ZelavisProjectRuntimeError("Isolated HTTP service did not become ready."));
  });
  const driver = defineEffectProjectRuntime({
    name: "isolated-http", runtimeKinds: ["native"], startupConcurrency: 1,
    capabilities: project => ({
      ...capabilities, persistentFilesystem: project.recipe?.install?.persistent === true,
      statelessRuntimeReplicas: maximum(project) > 1 && !project.recipe?.install?.persistent,
    }),
    preflight: check, prepare: check,
    start: (project, _placement, startOptions) => exclusive(project.id, () => Effect.gen(function* () {
      yield* validate(project);
      yield* admitBudget(project);
      const id = project.id;
      if (options.placementAuthority) {
        if (!_placement || _placement.projectId !== id || _placement.nodeId !== local ||
            !(yield* integration(() => options.placementAuthority!.validate(_placement)))) {
          return yield* Effect.fail(new ZelavisProjectRuntimeError("A live coordinator placement is required."));
        }
        claims.set(id, _placement);
      }
      const nodes = startOptions?.replicaNodes ?? [local];
      if (startOptions?.leaseEnvironment || startOptions?.appShardEnvironment || nodes.length < slots(project).length ||
          nodes.length > maximum(project) || nodes[0] !== local || nodes.some(node => !node || (node !== local && !options.remote))) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("HTTP execution requires complete Fabric placement without App data."));
      }
      const update = startOptions?.imageUpdate;
      const before = update?.previous ?? project;
      yield* recover(before);
      const previous = yield* assignments(before);
      const targets = yield* inspect(before, previous);
      // A rollout with many slots can take longer than a worker grant. Refresh
      // healthy peers between steps, using the digest actually running on each.
      const journal = [...previous];
      const refreshed = new Set<number>();
      let refreshAt = Date.now() + 15000;
      const refresh = Effect.fn("HttpProjects.refresh")(function* (replaced: number) {
        if (Date.now() < refreshAt) return;
        refreshAt = Date.now() + 15000;
        if (options.placementAuthority && !(yield* integration(() => authorized(id)))) {
          detach(id);
          return yield* Effect.fail(new ZelavisProjectRuntimeError("HTTP coordinator placement expired."));
        }
        yield* Effect.forEach([...targets.keys()], slot => {
          const node = journal[slot];
          if (node === local || node !== nodes[slot]) return Effect.void;
          refreshed.add(slot);
          return operation("renew", id, slot < replaced ? project : before, slot, node);
        }, { concurrency: 4, discard: true });
      });
      const rolling = startOptions?.rollingRestart && nodes.length > 1;
      if (rolling && (targets.size !== previous.length || previous.length !== nodes.length || previous.some((n, i) => n !== nodes[i]))) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Repair unhealthy replicas before rolling restart."));
      }
      if (update) {
        if (!rolling || !project.recipe?.install?.image || project.recipe.install.persistent || before.id !== id ||
            before.recipe?.install?.image !== (yield* lookup(id)).project.recipe?.install?.image) {
          return yield* Effect.fail(new ZelavisProjectRuntimeError("Invalid image transition."));
        }
        for (const [slot, node] of nodes.entries()) {
          yield* refresh(0);
          if ((yield* operation("verify", id, project, slot, node)).ready !== true ||
              (yield* operation("verify", id, before, slot, node)).ready !== true) {
            return yield* Effect.fail(new ZelavisProjectRuntimeError("Both locked images must be installed before rollout."));
          }
        }
      }
      if (targets.size || pools.has(id)) yield* publish(id, targets, previous, (yield* lookup(id)).port);
      const created: number[] = [];
      // Persist new slots before launch. On interruption the next pass can adopt or retire them.
      const persist = () => integration(() => options.store.set(namespace, journalKey(id), [...journal]));
      return yield* Effect.gen(function* () {
        for (const [slot, node] of nodes.entries()) {
          yield* refresh(slot);
          if (targets.has(slot) && previous[slot] === node && !rolling) {
            if (node !== local && !refreshed.has(slot)) yield* operation("renew", id, project, slot, node);
            continue;
          }
          if (!update && node !== local && (yield* operation("check", id, project, slot, node)).ready !== true) {
            return yield* Effect.fail(new ZelavisProjectRuntimeError("Worker rejected the locked HTTP artifact."));
          }
          if (previous[slot] && (rolling || node !== previous[slot] || targets.has(slot))) {
            yield* (pools.get(id)?.drain(slot) ?? Effect.void);
            targets.delete(slot);
            const retire = operation("stop", id, before, slot, previous[slot]);
            // An unreachable worker loses its expiring grant. It cannot serve new streams.
            yield* (previous[slot] === local || rolling ? retire : retire.pipe(Effect.ignore));
          }
          if (update) yield* integration(() => options.store.set(rolloutKey, journalKey(id), {
            image: project.recipe!.install!.image!, nodes: nodes.slice(0, slot + 1),
          }));
          journal[slot] = node;
          yield* persist();
          created.push(slot);
          targets.set(slot, yield* launch(project, slot, node));
          if (rolling) {
            pools.get(id)!.publish(targets);
            created.pop();
          }
        }
        while (journal.length > nodes.length) {
          yield* refresh(nodes.length);
          const slot = journal.length - 1;
          yield* (pools.get(id)?.drain(slot) ?? Effect.void);
          targets.delete(slot);
          yield* operation("stop", id, project, slot, journal[slot]);
          journal.pop();
          yield* persist();
        }
        if (options.placementAuthority && !(yield* integration(() => authorized(id)))) {
          detach(id);
          return yield* Effect.fail(new ZelavisProjectRuntimeError("HTTP coordinator placement expired."));
        }
        const result = yield* publish(id, targets, nodes);
        if (update) {
          yield* integration(() => update.commit(result));
          yield* integration(() => options.store.delete(rolloutKey, journalKey(id))).pipe(Effect.ignore);
        }
        return result;
      }).pipe(Effect.onError(() => Effect.gen(function* () {
        if (update) {
          const authoritative = (yield* lookup(id)).project;
          yield* recover(authoritative, targets);
        } else {
          for (const slot of created) yield* operation("stop", id, project, slot, nodes[slot]).pipe(
            Effect.catch(error => Effect.logWarning("HTTP Project needs cleanup.", error)));
        }
      }).pipe(Effect.catch(error => Effect.logWarning("HTTP rollback needs reconciliation.", error)))));
    })),
    status: id => exclusive(id, () => Effect.gen(function* () {
      if (options.placementAuthority && !(yield* integration(() => authorized(id)))) {
        detach(id);
        return { status: "stopped" as const };
      }
      const { project, port } = yield* lookup(id);
      yield* recover(project);
      const nodes = yield* assignments(project);
      return yield* publish(id, yield* inspect(project, nodes), nodes, port);
    })),
    fencePrevious: placement => placement.nodeId === local
      ? stop(placement.projectId).pipe(Effect.as(true)) : Effect.succeed(false),
    stop: id => stop(id),
    destroy: id => stop(id, "destroy").pipe(Effect.asVoid),
    logs: () => Effect.succeed([]),
    detach: () => Effect.sync(() => { for (const id of pools.keys()) detach(id); }),
    close: () => Effect.forEach([...pools.keys()], id => stop(id), { concurrency: 1, discard: true }),
  });
  const storage = (id: string, action: "snapshot" | "restore") => present(exclusive(id, () => Effect.gen(function* () {
    const { project, stopped } = yield* lookup(id);
    if (!stopped || !project.storageReady || !project.recipe?.install?.persistent ||
        (yield* operation(action, id, project)).completed !== true) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Stopped persistent Docker Project required."));
    }
  })));
  return { driver, probe, storage, localPoolUrl: (id: string) => pools.get(id)?.url, sample: (id: string) => pools.get(id)?.sample() };
}
