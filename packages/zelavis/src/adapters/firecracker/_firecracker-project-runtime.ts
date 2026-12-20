import { Effect, Exit, Semaphore } from "effect";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { evaluate, integration, present, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisMicroVmQualification } from "../../isolation/native/index.js";
import type { FirecrackerMigrationHost } from "../../isolation/firecracker/migration-policy.js";
import type { ZelavisProjectDriverCapabilities } from "../../core/workload/index.js";
import { ZelavisProjectRuntimeError, type ZelavisProjectDescriptor, type ZelavisProjectLogEntry, type ZelavisProjectRecipeLock, type ZelavisProjectRuntimeSnapshot } from "../../project.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { isExactVersion } from "../../updates.js";
import { defineEffectProjectRuntime } from "../project-runtime.js";
import { guestRequest, openGuestProxy } from "./_vsock.js";
import { capturePortableProject, checkPortableProject } from "./_project-snapshot.js";

export const FIRECRACKER_STATE_DIRECTORY = "/var/lib/zelavis-firecracker";
export const FIRECRACKER_PROJECT_OPERATION = "zelavis.firecracker-project";
const GUEST_START_TIMEOUT_MS = 90_000;
const CAPABILITIES: ZelavisProjectDriverCapabilities = Object.freeze({
  movable: false, liveMigration: false, persistentFilesystem: true, resourceLimits: false,
  statelessRuntimeReplicas: false, managedStorage: true, managedDatabase: true,
  databaseReplication: false, tenantPlacement: false, databaseSharding: true,
  independentRuntimeVersion: false, secureIsolation: true,
  runtimeOwnership: "zelavis-agent", survivesControlPlaneRestart: false,
  description: "A Firecracker guest with a dedicated data disk and private Gateway transport.",
});

export function createFirecrackerProjectRuntime(options: {
  readonly execute?: (operation: string, args: Readonly<Record<string, string>>) => Promise<Record<string, unknown>>;
  readonly bundledAppVersion?: string;
  readonly stateDirectory?: string;
  readonly projectsDirectory?: string;
}) {
  function supports(recipe: Readonly<ZelavisProjectRecipeLock>): boolean {
    return recipe.name === "@zelavis/app" && isExactVersion(recipe.version) && !recipe.managed && !recipe.install;
  }
  const command = (action: string, project = "probe", release = ZELAVIS_VERSION, attempt?: string) => options.execute
    ? integration(() => options.execute!(FIRECRACKER_PROJECT_OPERATION, { action, project, release, ...(attempt ? { attempt } : {}) }))
    : Effect.fail(new ZelavisProjectRuntimeError("Firecracker requires the system host-operation Agent."));
  function socketPath(id: string): string {
    if (id.length > 256 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new ZelavisProjectRuntimeError("Invalid Firecracker Project identifier.");
    const jail = `p-${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;
    return join(options.stateDirectory ?? FIRECRACKER_STATE_DIRECTORY, "jails", "firecracker", jail, "root", "sock", "guest.sock");
  }
  const probe = Effect.fn("Firecracker.probe")(function* (release: string) {
    const response = yield* command("probe", "probe", release);
    if (response.ready !== true || response.version !== release) {
      return { ready: false, error: "The root-owned Firecracker profile needs usable KVM and a guest image for this Zelavis version." };
    }
    return { ready: true, appVersion: typeof response.appVersion === "string" && isExactVersion(response.appVersion) ? response.appVersion : undefined };
  });
  const qualificationPermit = Semaphore.makeUnsafe(1);
  let qualification: { release: string; expiresAt: number; ready: boolean; appVersion?: string; error?: string } | undefined;
  const qualify = Effect.fn("Firecracker.qualify")(function* (release: string, refresh = false) {
    const cached = qualification;
    if (!refresh && cached && cached.release === release && Date.now() < cached.expiresAt) return cached;
    const result = yield* probe(release).pipe(Effect.orElseSucceed(() => ({ ready: false, error: "Firecracker host qualification is unavailable." })));
    const checked: NonNullable<typeof qualification> = { ...result, release, expiresAt: Date.now() + 30_000 };
    qualification = checked;
    return checked;
  }, qualificationPermit.withPermit);
  const assertProject = (project: Readonly<ZelavisProjectDescriptor>) => evaluate(() => {
    socketPath(project.id);
    if (project.runtimeKind !== "native" || project.isolationMode !== "microvm" || !isExactVersion(project.engineVersion) || !supports(project.recipe)) {
      throw new ZelavisProjectRuntimeError("The Firecracker guest image can run only the bundled Zelavis App of its exact version.");
    }
    return project.engineVersion;
  });
  const proxies = new Map<string, { readonly url: string; close(): void }>();
  const proxyPermit = Semaphore.makeUnsafe(1);
  const attach = Effect.fn("Firecracker.attach")(function* (id: string) {
    const existing = proxies.get(id);
    if (existing) return existing;
    const proxy = yield* openGuestProxy(socketPath(id));
    proxies.set(id, proxy);
    return proxy;
  }, proxyPermit.withPermit);
  function detach(id: string) {
    proxies.get(id)?.close();
    proxies.delete(id);
  }
  const socketExists = (id: string) => integration(() => lstat(socketPath(id))).pipe(
    Effect.map((stats) => stats.isSocket()),
    Effect.orElseSucceed(() => false),
  );
  const waitForGuest = Effect.fn("Firecracker.waitForGuest")(function* (id: string, release: string, appVersion: string) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const health = yield* Effect.result(guestRequest(socketPath(id), "/health", undefined, 1_000));
      if (health._tag === "Success") {
        const value = health.success as { version?: unknown; appVersion?: unknown; running?: unknown; migrationVersion?: unknown } | null;
        if (value?.version !== release || value.appVersion !== appVersion) return yield* Effect.fail(new ZelavisProjectRuntimeError("Firecracker guest engine or App version differs from the Project's lock."));
        return { running: value.running === true, supportsMigration: value.migrationVersion === 1 };
      }
      yield* Effect.sleep("500 millis");
    }
    return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker guest did not become ready."));
  });
  const status = Effect.fn("Firecracker.status")(function* (id: string, release?: string): Effect.fn.Return<ZelavisProjectRuntimeSnapshot, TaggedFailure> {
    if (!(yield* socketExists(id))) { detach(id); return { status: "stopped" }; }
    const answer = yield* Effect.exit(guestRequest(socketPath(id), "/health"));
    if (!Exit.isSuccess(answer) || !answer.value || typeof answer.value !== "object") {
      return { status: "failed", error: "The Firecracker guest is unreachable." };
    }
    const state = answer.value as Record<string, unknown>;
    if (state.projectId !== id || state.running !== true || typeof state.version !== "string" || !isExactVersion(state.version)) {
      return { status: "stopped" };
    }
    if (release !== undefined && state.version !== release) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError("Firecracker guest engine version differs from the Project's recipe lock."));
    }
    const proxy = yield* attach(id);
    return { status: "running", url: proxy.url };
  });
  const configureGuest = Effect.fn("Firecracker.configureGuest")(function* (project: Readonly<ZelavisProjectDescriptor>, release: string) {
    yield* guestRequest(socketPath(project.id), "/start", {
      id: project.id, name: project.name, kind: project.kind, recipe: project.recipe,
      runtimeKind: project.runtimeKind, isolationMode: project.isolationMode, engineVersion: release,
    }, GUEST_START_TIMEOUT_MS);
    const ready = yield* status(project.id, release);
    if (ready.status === "running") return ready;
    return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker guest did not become ready."));
  });
  const stop = Effect.fn("Firecracker.stop")(function* (id: string) {
    detach(id);
    if (yield* socketExists(id)) {
      yield* guestRequest(socketPath(id), "/stop", {}, 15_000).pipe(Effect.catch(() => Effect.logWarning(`Graceful shutdown of Firecracker Project ${id} could not be confirmed.`)));
    }
    yield* command("stop", id);
    return { status: "stopped" as const };
  });
  const driver = defineEffectProjectRuntime({
    name: "firecracker-project", runtimeKinds: ["native"], startupConcurrency: 1,
    capabilities: () => CAPABILITIES,
    resolveVersion: Effect.fn("Firecracker.resolveVersion")(function* (project, version) {
      if (version !== undefined && version !== ZELAVIS_VERSION) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker driver can only assign the current guest engine to a new Project."));
      }
      return { engineVersion: ZELAVIS_VERSION, recipe: project.recipe };
    }),
    preflight: Effect.fn("Firecracker.preflight")(function* (project) {
      const release = yield* assertProject(project);
      const profile = yield* probe(release);
      if (!profile.ready || profile.appVersion !== project.recipe.version) return yield* Effect.fail(new ZelavisProjectRuntimeError("The locked Firecracker guest profile is unavailable."));
      yield* command(project.storageReady ? "verify" : "check", project.id, release);
    }),
    prepare: Effect.fn("Firecracker.prepare")(function* (project) {
      const release = yield* assertProject(project);
      const available = yield* qualify(release);
      if (!available.ready) return yield* Effect.fail(new ZelavisProjectRuntimeError(available.error ?? "Firecracker is unavailable."));
      if (available.appVersion !== project.recipe.version) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker profile does not contain the Project's locked App recipe."));
      yield* command("check", project.id, release);
    }),
    start: Effect.fn("Firecracker.start")(function* (project, _placement, startOptions) {
      const release = yield* assertProject(project);
      if (startOptions?.leaseEnvironment || startOptions?.appShardEnvironment) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Firecracker Projects require local App storage and placement."));
      }
      const before = yield* status(project.id, release);
      if (before.status === "running") return before;
      const available = yield* qualify(release);
      if (!available.ready) return yield* Effect.fail(new ZelavisProjectRuntimeError(available.error ?? "Firecracker is unavailable."));
      if (available.appVersion !== project.recipe.version) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker profile does not contain the Project's locked App recipe."));
      return yield* Effect.gen(function* () {
        yield* command(project.storageReady ? "resume" : "start", project.id, release);
        yield* waitForGuest(project.id, release, project.recipe.version);
        return yield* configureGuest(project, release);
      }).pipe(Effect.onExit((exit) => Exit.isSuccess(exit) ? Effect.void : stop(project.id).pipe(
        Effect.asVoid, Effect.catch(() => Effect.logWarning(`Firecracker Project ${project.id} needs host cleanup before retry.`)),
      )));
    }),
    status, stop,
    cloneData: () => Effect.fail(new ZelavisProjectRuntimeError("Cloning Firecracker Project disks is unavailable.")),
    logs: Effect.fn("Firecracker.logs")(function* (id) {
      if (!(yield* socketExists(id))) return [];
      const entries = yield* guestRequest(socketPath(id), "/logs");
      return Array.isArray(entries) ? entries.filter((entry): entry is ZelavisProjectLogEntry =>
        entry && typeof entry.message === "string" && typeof entry.timestamp === "string" &&
        ["stdout", "stderr", "system"].includes(entry.stream)).slice(-100) : [];
    }),
    signGatewayAuthority: Effect.fn("Firecracker.signGatewayAuthority")(function* (id, claims) {
      if (claims.projectId !== id) return undefined;
      const response = yield* guestRequest(socketPath(id), "/sign", claims);
      const token = (response as { token?: unknown } | null)?.token;
      return typeof token === "string" ? token : undefined;
    }),
    destroy: Effect.fn("Firecracker.destroy")(function* (id) {
      yield* stop(id);
      yield* command("destroy", id);
    }),
    close: () => Effect.forEach([...proxies.keys()], stop, { concurrency: 1, discard: true }),
    detach: () => Effect.sync(() => { for (const id of proxies.keys()) detach(id); }),
  });
  const qualificationApi: ZelavisMicroVmQualification = {
    supports: (recipe) => supports(recipe) && recipe.version === options.bundledAppVersion,
    probe: () => present(qualify(ZELAVIS_VERSION, true).pipe(Effect.map((result) =>
      result.ready && (!options.bundledAppVersion || result.appVersion !== options.bundledAppVersion)
        ? { ready: false, error: "The Firecracker profile does not contain the Platform's bundled App version." }
        : result))),
  };
  const projectsDirectory = options.projectsDirectory;
  const migration: FirecrackerMigrationHost | undefined = options.execute && projectsDirectory ? {
    candidate: (project) => present(Effect.gen(function* () {
      const release = project.engineVersion;
      if (project.runtimeKind !== "native" || project.isolationMode !== "process" || !isExactVersion(release) || !supports(project.recipe)) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Firecracker migration requires a process-mode bundled App with an exact engine lock."));
      }
      const profile = yield* qualify(release);
      if (!profile.ready || profile.appVersion !== project.recipe.version) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Project's exact Firecracker guest profile is unavailable."));
      const selected = { ...project, isolationMode: "microvm" };
      return { ...selected, capabilities: driver.capabilities(selected) };
    })),
    prepare: (project, attempt) => present(Effect.gen(function* () {
      const release = yield* assertProject(project);
      yield* checkPortableProject(join(projectsDirectory, project.id, ".zelavis"));
      yield* command("start", project.id, release, attempt);
      const guest = yield* waitForGuest(project.id, release, project.recipe.version);
      if (guest.running || !guest.supportsMigration) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Migration requires an empty guest with the current migration protocol."));
      }
    })),
    transfer: (project, attempt) => present(Effect.gen(function* () {
      const release = yield* assertProject(project);
      const snapshot = yield* capturePortableProject(join(projectsDirectory, project.id, ".zelavis"), project.id, attempt);
      const restored = yield* guestRequest(socketPath(project.id), "/migration/import", snapshot, 120_000);
      if (!restored || typeof restored !== "object" || !("checksum" in restored) || restored.checksum !== snapshot.checksum) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("The guest did not verify the transferred Project checksum."));
      }
      yield* command("stop", project.id, release);
      yield* command("start", project.id, release, attempt);
      yield* waitForGuest(project.id, release, project.recipe.version);
      const verified = yield* guestRequest(socketPath(project.id), "/migration/verify", { projectId: project.id, attempt }, 60_000);
      if (!verified || typeof verified !== "object" || !("checksum" in verified) || verified.checksum !== snapshot.checksum) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("The guest's restored data did not match after reboot."));
      }
      const ready = yield* configureGuest(project, release);
      if (!ready.url) return yield* Effect.fail(new ZelavisProjectRuntimeError("The restored guest did not start after reboot."));
      const response = yield* integration(() => fetch(new URL("/zelavis/api/v1/runtime/config", ready.url), {
        redirect: "error", signal: AbortSignal.timeout(5_000),
      }));
      yield* integration(() => response.body?.cancel());
      if (response.status !== 200 || !response.headers.get("content-type")?.includes("application/json")) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("The restored App did not pass its HTTP readiness check."));
      }
      return ready;
    })),
    discard: (project, attempt) => present(Effect.gen(function* () {
      detach(project.id);
      yield* command("discard", project.id, project.engineVersion, attempt);
    })),
  } : undefined;
  return { driver, qualification: qualificationApi, migration };
}
