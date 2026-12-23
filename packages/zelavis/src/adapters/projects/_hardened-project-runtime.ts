import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Semaphore } from "effect";
import { evaluate, integration, present, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import {
  ZelavisProjectRuntimeError, type ZelavisProjectDescriptor, type ZelavisProjectLogEntry,
  type ZelavisProjectRuntimeSnapshot,
} from "../../project.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { isExactVersion } from "../../updates.js";
import { guestRequest, openGuestProxy } from "../firecracker/_vsock.js";
import { defineEffectProjectRuntime } from "../project-runtime.js";

export const HARDENED_PROJECT_OPERATION = "zelavis.hardened-project";
const CAPABILITIES = Object.freeze({
  movable: false, liveMigration: false, persistentFilesystem: true, resourceLimits: true,
  statelessRuntimeReplicas: false, managedStorage: true, managedDatabase: true,
  databaseReplication: false, tenantPlacement: false, databaseSharding: true,
  independentRuntimeVersion: false, secureIsolation: true,
  runtimeOwnership: "zelavis-agent" as const, survivesControlPlaneRestart: true,
  description: "A private systemd sandbox with a dedicated identity, shared Linux kernel and cgroup v2 ceilings.",
});

export function createHardenedProjectRuntime(options: {
  readonly execute: (operation: string, args: Readonly<Record<string, string>>) => Promise<Record<string, unknown>>;
  readonly socketDirectory?: string;
  readonly supportsLocalProjects: boolean;
  readonly retainedProxyPort?: (id: string) => Promise<number | undefined>;
}) {
  const operation = (action: string, project = "probe", release = ZELAVIS_VERSION, descriptor?: ZelavisProjectDescriptor) => {
    const limits = descriptor?.recipe.isolation?.resources;
    return integration(() => options.execute(HARDENED_PROJECT_OPERATION, {
      action, project, release,
      cpu: String(Math.min(1000, limits?.cpuMillicores?.limit ?? 1000)),
      memory: String(Math.min(768, limits?.memoryMiB?.limit ?? 768)),
      pids: String(Math.min(96, limits?.pids?.limit ?? 96)),
    }));
  };
  const sockets = (id: string) => {
    if (id.length > 256 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new ZelavisProjectRuntimeError("Invalid Hardened Linux Project identity.");
    const directory = join(options.socketDirectory ?? "/run/zelavis-hardened", createHash("sha256").update(id).digest("hex").slice(0, 24));
    return { control: join(directory, "control"), ingress: join(directory, "ingress") };
  };
  const request = (id: string, route: string, body?: unknown, timeout?: number) => guestRequest(sockets(id).control, route, body, timeout, true);
  const processAvailable = (id: string) => integration(() => lstat(sockets(id).control)).pipe(
    Effect.map(stat => stat.isSocket()), Effect.orElseSucceed(() => false),
  );
  const probe = Effect.fn("HardenedProjects.probe")(function* (release = ZELAVIS_VERSION) {
    if (!options.supportsLocalProjects) return { ready: false, error: "Hardened Linux Projects require local placement and local App data." };
    const result = yield* operation("probe", "probe", release).pipe(Effect.orElseSucceed((): Record<string, unknown> => ({})));
    return result.ready === true ? { ready: true } : {
      ready: false, error: "Hardened Linux needs the root operation Agent, systemd 257 or newer, seccomp and cgroup v2.",
    };
  });
  const assertProject = (project: Readonly<ZelavisProjectDescriptor>) => evaluate(() => {
    sockets(project.id);
    if (!options.supportsLocalProjects || project.runtimeKind !== "native" || project.isolationMode !== "hardened-os" ||
        !isExactVersion(project.engineVersion) || project.recipe.name !== "@zelavis/app" ||
        project.recipe.managed || project.recipe.install || project.ownerProjectId) {
      throw new ZelavisProjectRuntimeError("Hardened Linux supports only local bundled Zelavis Apps with an exact engine release.");
    }
    const limits = project.recipe.isolation?.resources;
    if (limits?.diskMiB?.enforcement === "required") throw new ZelavisProjectRuntimeError("Hardened Linux does not enforce a persistent disk quota.");
    return project.engineVersion;
  });
  const proxies = new Map<string, { url: string; close(): void }>();
  const attachPermit = Semaphore.makeUnsafe(1);
  const attach = Effect.fn("HardenedProjects.attach")(function* (id: string) {
    const existing = proxies.get(id);
    if (existing) return existing;
    const port = yield* integration(() => options.retainedProxyPort?.(id));
    const proxy = yield* openGuestProxy(sockets(id).ingress, true, port);
    proxies.set(id, proxy);
    return proxy;
  }, attachPermit.withPermit);
  function detach(id: string) {
    proxies.get(id)?.close();
    proxies.delete(id);
  }
  const health = (id: string) => request(id, "/health", undefined, 1_000).pipe(
    Effect.map(value => value && typeof value === "object" ? value as Record<string, unknown> : undefined),
    Effect.orElseSucceed(() => undefined),
  );
  const status = Effect.fn("HardenedProjects.status")(function* (id: string): Effect.fn.Return<ZelavisProjectRuntimeSnapshot, TaggedFailure> {
    if (!(yield* processAvailable(id))) { detach(id); return { status: "stopped" }; }
    const state = yield* health(id);
    if (!state) {
      // A missed control reply does not prove that the App or its listener died.
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Hardened Linux health is temporarily unknown."));
    }
    if (state.projectId !== id || state.running !== true) { detach(id); return { status: "stopped" }; }
    return { status: "running", url: (yield* attach(id)).url };
  });
  const drain = Effect.fn("HardenedProjects.drain")(function* (id: string) {
    detach(id);
    if (yield* processAvailable(id)) {
      yield* request(id, "/shutdown", {}, 15_000).pipe(Effect.catch(() =>
        Effect.logWarning("Hardened App did not drain before host cleanup.", id)));
    }
  });
  const stop = Effect.fn("HardenedProjects.stop")(function* (id: string) {
    yield* drain(id);
    yield* operation("stop", id);
    return { status: "stopped" as const };
  });
  const driver = defineEffectProjectRuntime({
    name: "hardened-linux-project", runtimeKinds: ["native"], startupConcurrency: 1,
    capabilities: () => CAPABILITIES,
    resolveVersion: Effect.fn("HardenedProjects.resolveVersion")(function* (project, version) {
      if (version !== undefined && version !== ZELAVIS_VERSION) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("New Hardened Linux Projects use this Platform's exact App release."));
      }
      return { engineVersion: ZELAVIS_VERSION, recipe: project.recipe };
    }),
    preflight: Effect.fn("HardenedProjects.preflight")(function* (project) {
      const release = yield* assertProject(project);
      if (project.storageReady) yield* operation("check", project.id, release, project);
      else if (!(yield* probe(release)).ready) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Hardened Linux execution is unavailable."));
      }
    }),
    prepare: Effect.fn("HardenedProjects.prepare")(function* (project) {
      const release = yield* assertProject(project);
      const result = yield* probe(release);
      if (!result.ready) return yield* Effect.fail(new ZelavisProjectRuntimeError(result.error ?? "Hardened Linux execution is unavailable."));
    }),
    start: Effect.fn("HardenedProjects.start")(function* (project, _placement, startOptions) {
      const release = yield* assertProject(project);
      if (startOptions?.leaseEnvironment || startOptions?.appShardEnvironment) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Hardened Linux Projects require local App data and placement."));
      }
      return yield* Effect.gen(function* () {
        yield* operation(project.storageReady ? "resume" : "start", project.id, release, project);
        for (let attempt = 0; attempt < 40; attempt++) {
          const state = yield* health(project.id);
          if (!state) { yield* Effect.sleep("500 millis"); continue; }
          if (state.version !== release || state.appVersion !== project.recipe.version) {
            return yield* Effect.fail(new ZelavisProjectRuntimeError("Hardened Linux service versions differ from the Project's locks."));
          }
          if (state.projectId !== project.id || state.running !== true) {
            yield* request(project.id, "/start", {
              id: project.id, name: project.name, kind: project.kind, runtimeKind: project.runtimeKind,
              isolationMode: project.isolationMode, engineVersion: release, recipe: project.recipe,
            }, 90_000);
          }
          const snapshot = yield* status(project.id);
          if (snapshot.status === "running") return snapshot;
          break;
        }
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Hardened Linux App did not become ready."));
      }).pipe(Effect.onError(() => stop(project.id).pipe(Effect.asVoid, Effect.catch(error =>
        Effect.logWarning("Hardened Linux service still needs cleanup.", error)))));
    }),
    status, stop,
    destroy: Effect.fn("HardenedProjects.destroy")(function* (id) {
      yield* drain(id);
      yield* operation("destroy", id);
    }),
    logs: Effect.fn("HardenedProjects.logs")(function* (id) {
      if (!(yield* processAvailable(id))) return [];
      const value = yield* request(id, "/logs");
      return Array.isArray(value) ? value.filter((entry): entry is ZelavisProjectLogEntry =>
        entry && typeof entry.message === "string" && typeof entry.timestamp === "string" &&
        ["stdout", "stderr", "system"].includes(entry.stream)).slice(-100) : [];
    }),
    signGatewayAuthority: Effect.fn("HardenedProjects.signGatewayAuthority")(function* (id, claims) {
      if (claims.projectId !== id) return undefined;
      const response = yield* request(id, "/sign", claims);
      return response && typeof response === "object" && "token" in response && typeof response.token === "string" ? response.token : undefined;
    }),
    cloneData: () => Effect.fail(new ZelavisProjectRuntimeError("Cloning Hardened Linux Project data is unavailable.")),
    close: () => Effect.forEach([...proxies.keys()], stop, { concurrency: 1, discard: true }),
    detach: () => Effect.sync(() => { for (const id of proxies.keys()) detach(id); }),
  });
  return { driver, probe: () => present(probe()) };
}
