import type { ZelavisSystemStore } from "../system-store.js";
import type {
  ZelavisProjectDescriptor,
  ZelavisProjectRecipeLock,
  ZelavisProjectRuntimeDriver,
} from "../project.js";
import { ZelavisProjectRuntimeError, ZelavisProjectIsolationError } from "../project.js";
import { isExactVersion } from "../updates.js";
import { assessProjectIsolation, isProjectIsolationMode } from "../project-isolation.js";
import { Effect, Semaphore } from "effect";
import { effectOperations, evaluate, presentOperations, present, integration, type TaggedFailure } from "../core/runtime/effect-boundary.js";

export type ZelavisIsolationFeatureState =
  | "available"
  | "unavailable"
  | "planned";

export interface ZelavisIsolationCapabilities {
  readonly isolationBoundary: "process" | "os-container" | "microvm";
  readonly filesystemIsolation: ZelavisIsolationFeatureState;
  readonly processIsolation: ZelavisIsolationFeatureState;
  readonly networkIsolation: ZelavisIsolationFeatureState;
  /** Per-Project ceilings this driver enforces, by resource. */
  readonly resourceControls: Readonly<{
    readonly cpu: ZelavisIsolationFeatureState;
    readonly memory: ZelavisIsolationFeatureState;
    readonly pids: ZelavisIsolationFeatureState;
    readonly disk: ZelavisIsolationFeatureState;
  }>;
  readonly exec: ZelavisIsolationFeatureState;
  readonly persistentStorage: ZelavisIsolationFeatureState;
  readonly snapshots: ZelavisIsolationFeatureState;
  readonly images: ZelavisIsolationFeatureState;
  readonly description: string;
}

export interface ZelavisIsolationOption {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly boundary: "process" | "os-container" | "microvm";
  readonly state: "ready" | "degraded" | "unavailable";
  readonly available: boolean;
  readonly executable: boolean;
  readonly capabilities: ZelavisIsolationCapabilities;
  readonly version?: string;
  readonly error?: string;
}

export interface ZelavisIsolationDetection {
  readonly state: "ready" | "degraded" | "unavailable";
  readonly installed: boolean;
  readonly healthy: boolean;
  readonly version?: string;
  readonly apiVersion?: string;
  readonly rootless?: boolean;
  readonly checkedAt: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
  readonly isolationModes?: readonly ZelavisIsolationOption[];
  readonly error?: string;
}

export class ZelavisIsolationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisIsolationValidationError";
  }
}

export class ZelavisIsolationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisIsolationConflictError";
  }
}

export type IsolationMode = "process" | "hardened-os" | "microvm" | "container";
export type IsolationDrivers = Readonly<Partial<Record<IsolationMode | "http", ZelavisProjectRuntimeDriver>>>;
export interface ZelavisIsolationHost {
  readonly drivers: IsolationDrivers;
  readonly sampleReplicaLoad?: (id: string) => number | undefined;
  readonly remoteHttpReplicas?: boolean;
  detect(): Promise<ZelavisIsolationDetection>;
  docker(): Promise<ZelavisIsolationDetection>;
  storage?(id: string, action: "snapshot" | "restore"): Promise<void>;
  supports(
    mode: IsolationMode,
    target: { readonly kind: "zelavis"; readonly recipe?: never } | { readonly kind: "recipe"; readonly recipe: ZelavisProjectRecipeLock },
    version?: string,
    owner?: string,
  ): boolean;
  capabilities(mode: IsolationMode): ZelavisIsolationCapabilities;
}
export interface ZelavisIsolationPolicy {
  readonly minimum: "auto" | "hardened-os" | "microvm";
  readonly docker: boolean;
}
export interface ZelavisIsolationSnapshot {
  readonly policy: ZelavisIsolationPolicy;
  readonly host: ZelavisIsolationDetection;
  readonly docker: ZelavisIsolationDetection & { readonly executable: boolean };
}
const defaults: ZelavisIsolationPolicy = Object.freeze({ minimum: "auto", docker: false });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

function policyOf(value: unknown): ZelavisIsolationPolicy {
  if (!isRecord(value) || Object.keys(value).some(key => key !== "minimum" && key !== "docker") ||
      (value.minimum !== "auto" && value.minimum !== "hardened-os" && value.minimum !== "microvm") ||
      typeof value.docker !== "boolean") {
    throw new ZelavisIsolationValidationError("Expected an isolation minimum (auto, hardened-os or microvm) and a Docker boolean.");
  }
  return { minimum: value.minimum, docker: value.docker };
}
export function isolationDriver(drivers: IsolationDrivers, mode?: string) {
  return mode && Object.hasOwn(drivers, mode) ? drivers[mode as IsolationMode] : undefined;
}

export function createIsolationManager(options: {
  store: ZelavisSystemStore;
  host: ZelavisIsolationHost;
  policyMutationPermit?: Semaphore.Semaphore;
}) {
  const { host } = options;
  const store = effectOperations(options.store);
  const permit = options.policyMutationPermit ?? Semaphore.makeUnsafe(1);
  const read = Effect.gen(function* () {
    const row = yield* store.get("isolation", "policy");
    return row ? yield* evaluate(() => policyOf(row.value)) : defaults;
  });
  const snapshot = () => present(Effect.gen(function* (): Effect.fn.Return<ZelavisIsolationSnapshot, TaggedFailure> {
    const policy = yield* read;
    const [native, docker] = yield* Effect.all([integration(host.detect), integration(host.docker)], { concurrency: 2 });
    return { policy, host: native, docker: { ...docker, executable: Boolean(host.drivers.container) } };
  }));
  return {
    snapshot,
    getPolicy: () => present(read),
    storage: (input: unknown) => present(Effect.gen(function* () {
      if (!isRecord(input) || typeof input.projectId !== "string" || input.projectId.length > 256 ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.projectId) ||
          (input.action !== "snapshot" && input.action !== "restore") ||
          (input.action === "restore" && input.confirm !== input.projectId) ||
          Object.keys(input).some(key => !["projectId", "action", "confirm"].includes(key))) {
        return yield* evaluate(() => { throw new ZelavisIsolationValidationError("Specify a Project and confirm its id for restore."); });
      }
      const { projectId, action } = input;
      const storage = host.storage;
      if (!storage) return yield* evaluate(() => { throw new ZelavisIsolationConflictError("Local storage maintenance is unavailable."); });
      yield* integration(() => storage(projectId, action)).pipe(Effect.catch(() => evaluate(() => {
        throw new ZelavisIsolationConflictError("Storage operation failed. Check the stopped Project, its local storage and the Agent journal.");
      })));
      return { projectId, action, completed: true as const };
    })),

    setPolicy: (input: unknown) => present(permit.withPermit(Effect.gen(function* () {
      const current = yield* read;
      const policy = yield* evaluate(() => {
        if (!isRecord(input) || !Object.keys(input).length) throw new ZelavisIsolationValidationError("Missing isolation policy.");
        return policyOf({ ...current, ...input });
      });
      if (policy.docker && !current.docker && (!host.drivers.container || (yield* integration(host.docker)).state !== "ready")) {
        return yield* evaluate(() => { throw new ZelavisIsolationConflictError("Docker requires a qualified local Agent and Docker Engine."); });
      }
      yield* store.set("isolation", "policy", { ...policy });
      return policy;
    }))),
    projectCapabilities: (kind: string, mode?: string) => kind === "native" && (isolationDriver(host.drivers, mode) || (mode === "hardened-os" && host.drivers.http))
      ? host.capabilities(mode as IsolationMode) : undefined,
    resolveProjectIsolationMode: (
      target: { readonly kind: "zelavis"; readonly recipe?: never } | { readonly kind: "recipe"; readonly recipe: ZelavisProjectRecipeLock },
      version?: string,
      owner?: string,
    ) =>
      present(Effect.gen(function* () {
        const policy = yield* read;
        const recipe = target.kind === "recipe" ? target.recipe : undefined;
        const targetLabel = target.kind === "zelavis" ? "native Zelavis Project" : recipe!.name;
        const image = recipe?.install?.driver === "oci";
        if (!policy.docker && recipe?.install?.requires.includes("docker")) {
          return yield* evaluate(() => { throw new ZelavisIsolationConflictError("Docker is disabled by Project isolation policy."); });
        }
        const module = recipe?.install?.httpModule;
        const candidates: IsolationMode[] = module ? ["hardened-os"] : image ? ["container"] : ["microvm", "hardened-os", "process"];
        let detection: ZelavisIsolationDetection | undefined;
        let unmet: ReturnType<typeof assessProjectIsolation> | undefined;
        for (const mode of candidates) {
          if (policy.minimum === "microvm" && mode !== "microvm") continue;
          if (policy.minimum !== "auto" && mode === "process") continue;
          if (image && !policy.docker) continue;
          if (module ? (!host.drivers.http || owner || version || recipe?.managed) :
              !host.drivers[mode] || !host.supports(mode, target, version, owner)) continue;
          if (image) {
            if ((yield* integration(host.docker)).state !== "ready") continue;
          } else if (!module && mode !== "process") {
            detection ??= yield* integration(host.detect);
            if (!detection.isolationModes?.some(entry => entry.id === mode && entry.available && entry.executable && entry.state === "ready")) continue;
          }
          const assessment = recipe?.isolation && assessProjectIsolation(recipe.isolation, "native", host.capabilities(mode));
          if (!assessment || assessment.satisfied) return mode;
          unmet ??= assessment;
        }
        if (unmet) return yield* Effect.fail(new ZelavisProjectIsolationError(`Project recipe "${targetLabel}"`, unmet));
        return yield* evaluate(() => { throw new ZelavisIsolationConflictError(
          `No qualified isolation mode for ${targetLabel} with minimum ${policy.minimum}.${image && !policy.docker ? " Docker image recipes are disabled." : ""}`); });
      })),
  };
}
export type ZelavisIsolationManager = ReturnType<typeof createIsolationManager>;

/**
 * How the isolation runtime treats each member of the Project driver
 * contract it stands in front of:
 *
 * - `wrapper`: describes the wrapper itself (its name, what it can run).
 * - `descriptor`: routed by the Project's own `isolationMode`.
 * - `project-id`: routed by the stored assignment for that Project id.
 * - `placement`: routed by the placement's Project id; offered only if a driver has it.
 * - `every-driver`: applied to each driver; offered only if a driver has it.
 *
 * Typed against the contract, so a member added to `ZelavisProjectRuntimeDriver`
 * does not compile until it is listed here. That is the point: a hand-picked
 * forward list silently dropped the placement token, fencing and adoption, and
 * a Platform that had not shut down cleanly could then never take its Projects back.
 */
export const PROJECT_DRIVER_MEMBER_ROUTING = {
  name: "wrapper",
  runtimeKinds: "wrapper",
  defaultRuntimeKind: "wrapper",
  startupConcurrency: "wrapper",
  custody: "wrapper",
  capabilities: "descriptor",
  recipeDefinition: "descriptor",
  supportsLiveUpdate: "descriptor",
  prepareUpdate: "descriptor",
  prefetchUpdate: "descriptor",
  gatewayTarget: "descriptor",
  servingGatewayTarget: "descriptor",
  versions: "wrapper",
  resolveVersion: "descriptor",
  applyUpdate: "project-id",
  recoverUpdate: "project-id",
  settleUpdate: "project-id",
  ingressReady: "project-id",
  quiesceIngress: "project-id",
  resumeIngress: "project-id",
  setupValues: "project-id",
  preflight: "descriptor",
  prepare: "descriptor",
  start: "descriptor",
  startStandby: "descriptor",
  stop: "project-id",
  status: "project-id",
  logs: "project-id",
  destroy: "project-id",
  signGatewayAuthority: "project-id",
  commitUpgrade: "project-id",
  abandonUpgrade: "project-id",
  migrateData: "descriptor",
  prepareData: "descriptor",
  retainedData: "project-id",
  removeRetainedData: "project-id",
  restoreBackup: "project-id",
  fencePrevious: "placement",
  adopt: "every-driver",
  detach: "every-driver",
  close: "every-driver",
  cloneData: "descriptor",
} as const satisfies Record<
  keyof ZelavisProjectRuntimeDriver,
  "wrapper" | "descriptor" | "project-id" | "placement" | "every-driver"
>;

/** Every lifecycle call dispatches by the Project's immutable isolation mode. */
export function createIsolationRuntime(options: {
  store: ZelavisSystemStore;
  drivers: IsolationDrivers;
}): ZelavisProjectRuntimeDriver | undefined {
  const uniqueRuntimes = [...new Set(Object.values(options.drivers).filter((driver): driver is ZelavisProjectRuntimeDriver => Boolean(driver)))];
  if (!uniqueRuntimes.length) return undefined;
  type Assignment = Pick<ZelavisProjectDescriptor, "runtimeKind" | "isolationMode"> & { recipe?: { install?: { httpModule?: string } } };
  const assigned = (project: Assignment) => project.runtimeKind === "native"
    ? project.recipe?.install?.httpModule
      ? project.isolationMode === "hardened-os" ? options.drivers.http : undefined
      : isolationDriver(options.drivers, project.isolationMode) : undefined;
  const unavailable = (project: Assignment) => project.isolationMode
    ? `No Project driver is registered for isolation assignment "${project.isolationMode}".`
    : "This Project has no stored isolation assignment.";
  const forDescriptor = (project: Assignment) => {
    const driver = assigned(project);
    if (!driver) throw new ZelavisProjectRuntimeError(unavailable(project));
    return driver;
  };
  const forProjectId = Effect.fn("Isolation.forProjectId")(function* (id: string) {
    const record = yield* effectOperations(options.store).get("projects", id);
    const value = record?.value;
    if (!isRecord(value) || value.runtimeKind !== "native" || !isProjectIsolationMode(value.isolationMode)) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(`Project "${id}" has an invalid isolation assignment.`));
    }
    const isolationMode = value.isolationMode;
    const isNative = value.kind === "zelavis";
    if (isNative && (value.recipe !== undefined || !isExactVersion(value.engineVersion))) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(`Project "${id}" has an invalid native Zelavis assignment.`));
    }
    if (!isNative && !isRecord(value.recipe)) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(`Project "${id}" is missing its recipe lock.`));
    }
    const httpModule = !isNative && isRecord(value.recipe) && isRecord(value.recipe.install) && value.recipe.install.httpModule;
    return yield* evaluate(() => forDescriptor({ runtimeKind: "native", isolationMode,
      ...(typeof httpModule === "string" ? { recipe: { install: { httpModule } } } : {}) }));
  });
  const programs = {
    versions: Effect.fn("Isolation.versions")(function* (project?: Readonly<ZelavisProjectDescriptor>) {
      const runtime = project ? yield* evaluate(() => forDescriptor(project)) : options.drivers.process;
      return yield* (runtime ? effectOperations(runtime).versions?.(project) ?? Effect.succeed({ selectable: false, versions: [] })
        : Effect.succeed({ selectable: false, reason: "No native runtime catalog is configured.", versions: [] }));
    }),
    resolveVersion: Effect.fn("Isolation.resolveVersion")(function* (project: Readonly<ZelavisProjectDescriptor>, version?: string) {
      const resolve = effectOperations(yield* evaluate(() => forDescriptor(project))).resolveVersion;
      return yield* (resolve?.(project, version) ?? Effect.succeed(undefined));
    }),
    preflight: Effect.fn("Isolation.preflight")(function* (project: Parameters<ZelavisProjectRuntimeDriver["prepare"]>[0]) {
      const check = effectOperations(yield* evaluate(() => forDescriptor(project))).preflight;
      if (check) yield* check(project);
    }),
    prepare: Effect.fn("Isolation.prepare")(function* (project: Parameters<ZelavisProjectRuntimeDriver["prepare"]>[0], recipe: Parameters<ZelavisProjectRuntimeDriver["prepare"]>[1]) {
      return yield* effectOperations(yield* evaluate(() => forDescriptor(project))).prepare(project, recipe);
    }),
    cloneData: Effect.fn("Isolation.cloneData")(function* (input: Parameters<NonNullable<ZelavisProjectRuntimeDriver["cloneData"]>>[0]) {
      const source = yield* evaluate(() => forDescriptor(input.source));
      const target = yield* evaluate(() => forDescriptor(input.target));
      if (source !== target) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Cloning across isolation drivers requires an explicit data transfer."));
      }
      const clone = effectOperations(source).cloneData;
      if (!clone) {
        return {
          verifiedBackup: true,
          tenantsCopied: 0,
          documentsCopied: 0,
          documentsMasked: 0,
          mediaFilesCopied: 0,
          workloadsPaused: 0,
          secretsExcluded: true,
          sessionsExcluded: true,
        };
      }
      return yield* clone(input);
    }),
    startStandby: Effect.fn("Isolation.startStandby")(function* (project: Parameters<ZelavisProjectRuntimeDriver["start"]>[0], placement: Parameters<ZelavisProjectRuntimeDriver["start"]>[1], startOptions: Parameters<ZelavisProjectRuntimeDriver["start"]>[2]) {
      const driver = yield* evaluate(() => forDescriptor(project));
      if (driver.startStandby === undefined) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError(`The "${driver.name}" Project driver cannot run a Project as its writer's standby.`));
      }
      return yield* effectOperations(driver).startStandby!(project, placement, startOptions);
    }),
    start: Effect.fn("Isolation.start")(function* (project: Parameters<ZelavisProjectRuntimeDriver["start"]>[0], placement: Parameters<ZelavisProjectRuntimeDriver["start"]>[1], startOptions: Parameters<ZelavisProjectRuntimeDriver["start"]>[2]) {
      return yield* effectOperations(yield* evaluate(() => forDescriptor(project))).start(project, placement, startOptions);
    }),
    prepareUpdate: Effect.fn("Isolation.prepareUpdate")(function* (previous: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[0], candidate: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[1], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[2]) {
      const prepare = effectOperations(yield* evaluate(() => forDescriptor(previous))).prepareUpdate;
      if (!prepare) return yield* Effect.fail(new ZelavisProjectRuntimeError("This driver does not support live Project updates."));
      return yield* prepare(previous, candidate, placement);
    }),
    prefetchUpdate: Effect.fn("Isolation.prefetchUpdate")(function* (previous: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prefetchUpdate"]>>[0], candidate: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prefetchUpdate"]>>[1]) {
      const prefetch = effectOperations(yield* evaluate(() => forDescriptor(previous))).prefetchUpdate;
      if (prefetch) yield* prefetch(previous, candidate);
    }),
    applyUpdate: Effect.fn("Isolation.applyUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["applyUpdate"]>>[1], commit: Parameters<NonNullable<ZelavisProjectRuntimeDriver["applyUpdate"]>>[2]) {
      const apply = effectOperations(yield* forProjectId(id)).applyUpdate;
      if (!apply) return yield* Effect.fail(new ZelavisProjectRuntimeError("This driver does not support live Project updates."));
      return yield* apply(id, update, commit);
    }),
    recoverUpdate: Effect.fn("Isolation.recoverUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["recoverUpdate"]>>[1], placement?: Parameters<NonNullable<ZelavisProjectRuntimeDriver["recoverUpdate"]>>[2]) {
      const recover = effectOperations(yield* forProjectId(id)).recoverUpdate;
      if (!recover) return yield* Effect.fail(new ZelavisProjectRuntimeError("This driver cannot recover a Project update."));
      return yield* recover(id, update, placement);
    }),
    setupValues: Effect.fn("Isolation.setupValues")(function* (id: string, options: { readonly reveal: boolean }) {
      const values = effectOperations(yield* forProjectId(id)).setupValues;
      return values ? yield* values(id, options) : [];
    }),
    ingressReady: Effect.fn("Isolation.ingressReady")(function* (id: string) {
      const ready = effectOperations(yield* forProjectId(id)).ingressReady;
      if (ready) yield* ready(id);
    }),
    quiesceIngress: Effect.fn("Isolation.quiesceIngress")(function* (id: string) {
      const quiesce = effectOperations(yield* forProjectId(id)).quiesceIngress;
      if (!quiesce) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Project driver cannot drain ingress."));
      yield* quiesce(id);
    }),
    resumeIngress: Effect.fn("Isolation.resumeIngress")(function* (id: string) {
      yield* (effectOperations(yield* forProjectId(id)).resumeIngress?.(id) ?? Effect.void);
    }),
    settleUpdate: Effect.fn("Isolation.settleUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["settleUpdate"]>>[1], selection: "previous" | "target", placement?: Parameters<NonNullable<ZelavisProjectRuntimeDriver["settleUpdate"]>>[3]) {
      const settle = effectOperations(yield* forProjectId(id)).settleUpdate;
      if (!settle) return yield* Effect.fail(new ZelavisProjectRuntimeError("This driver cannot settle a Project update."));
      return yield* settle(id, update, selection, placement);
    }),
    ...(uniqueRuntimes.some(runtime => runtime.fencePrevious) ? {
      fencePrevious: Effect.fn("Isolation.fencePrevious")(function* (placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["fencePrevious"]>>[0]) {
        return yield* Effect.gen(function* () {
          const driver = effectOperations(yield* forProjectId(placement.projectId));
          return yield* (driver.fencePrevious?.(placement) ?? Effect.succeed(false));
        }).pipe(Effect.orElseSucceed(() => false));
      }),
    } : {}),
    ...(uniqueRuntimes.some(runtime => runtime.adopt) ? {
      adopt: Effect.fn("Isolation.adopt")(function* () {
        yield* Effect.forEach(uniqueRuntimes, runtime => effectOperations(runtime).adopt?.() ?? Effect.void, { concurrency: 1, discard: true });
      }),
    } : {}),
    stop: Effect.fn("Isolation.stop")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).stop(id); }),
    status: Effect.fn("Isolation.status")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).status(id); }),
    logs: Effect.fn("Isolation.logs")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).logs(id); }),
    destroy: Effect.fn("Isolation.destroy")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).destroy(id); }),
    close: Effect.fn("Isolation.close")(function* () {
      yield* Effect.forEach(uniqueRuntimes, runtime => effectOperations(runtime).close(), { concurrency: 4, discard: true });
    }),
    detach: Effect.fn("Isolation.detach")(function* () {
      yield* Effect.forEach(uniqueRuntimes, runtime => {
        const detach = effectOperations(runtime).detach;
        return detach ? detach() : Effect.fail(new ZelavisProjectRuntimeError("Driver has no qualified custody transfer."));
      }, { concurrency: 1, discard: true });
    }),
    gatewayTarget: Effect.fn("Isolation.gatewayTarget")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["gatewayTarget"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["gatewayTarget"]>>[1]) {
      const runtime = effectOperations(yield* evaluate(() => forDescriptor(project)));
      return runtime.gatewayTarget ? yield* runtime.gatewayTarget(project, placement) : project.runtime.url;
    }),
    servingGatewayTarget: Effect.fn("Isolation.servingGatewayTarget")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["servingGatewayTarget"]>>[0]) {
      const readTarget = effectOperations(yield* evaluate(() => forDescriptor(project))).servingGatewayTarget;
      return readTarget ? yield* readTarget(project) : undefined;
    }),
    migrateData: Effect.fn("Isolation.migrateData")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["migrateData"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["migrateData"]>>[1]) {
      const migrate = effectOperations(yield* evaluate(() => forDescriptor(project))).migrateData;
      return migrate ? yield* migrate(project, placement) : undefined;
    }),
    prepareData: Effect.fn("Isolation.prepareData")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareData"]>>[0]) {
      const prepare = effectOperations(yield* evaluate(() => forDescriptor(project))).prepareData;
      if (prepare) yield* prepare(project);
    }),
    retainedData: Effect.fn("Isolation.retainedData")(function* (id: string) {
      const list = effectOperations(yield* forProjectId(id)).retainedData;
      return list ? yield* list(id) : [];
    }),
    removeRetainedData: Effect.fn("Isolation.removeRetainedData")(function* (id: string, name: string) {
      const remove = effectOperations(yield* forProjectId(id)).removeRetainedData;
      if (remove) yield* remove(id, name);
    }),
    restoreBackup: Effect.fn("Isolation.restoreBackup")(function* (...[id, input, placement]: Parameters<NonNullable<ZelavisProjectRuntimeDriver["restoreBackup"]>>) {
      const restore = effectOperations(yield* forProjectId(id)).restoreBackup;
      if (!restore) return yield* Effect.fail(new ZelavisProjectRuntimeError("This driver cannot restore a managed app's backup."));
      return yield* restore(id, input, placement);
    }),
    commitUpgrade: Effect.fn("Isolation.commitUpgrade")(function* (id: string) {
      const commit = effectOperations(yield* forProjectId(id)).commitUpgrade;
      return commit ? yield* commit(id) : undefined;
    }),
    abandonUpgrade: Effect.fn("Isolation.abandonUpgrade")(function* (id: string) {
      const abandon = effectOperations(yield* forProjectId(id)).abandonUpgrade;
      if (abandon) yield* abandon(id);
    }),
    signGatewayAuthority: Effect.fn("Isolation.signGatewayAuthority")(function* (id: string, claims: Parameters<NonNullable<ZelavisProjectRuntimeDriver["signGatewayAuthority"]>>[1]) {
      const sign = effectOperations(yield* forProjectId(id)).signGatewayAuthority;
      if (!sign) return undefined;
      return yield* sign(id, claims);
    }),
  };
  return Object.assign(presentOperations(programs), {
    name: "zelavis-isolation",
    runtimeKinds: Object.freeze(["native"]),
    defaultRuntimeKind: "native",
    startupConcurrency: Math.min(
      ...uniqueRuntimes.map((runtime) => runtime.startupConcurrency ?? 4),
    ),
    recipeDefinition: (project: Readonly<ZelavisProjectDescriptor>) => assigned(project)?.recipeDefinition?.(project),
    // Fleet inventory must remain readable when a host loses one of its drivers.
    // Every execution path still uses forDescriptor or forProjectId and refuses.
    capabilities: (project) => assigned(project)?.capabilities(project) ?? {
      unavailableReason: unavailable(project), description: unavailable(project),
      movable: false, liveMigration: false, persistentFilesystem: false, resourceLimits: false,
      statelessRuntimeReplicas: false, managedStorage: false, managedDatabase: false,
      databaseReplication: false, tenantPlacement: false, databaseSharding: false,
      independentRuntimeVersion: false, secureIsolation: false,
      runtimeOwnership: "zelavis-agent", survivesControlPlaneRestart: false,
    },
    supportsLiveUpdate: (project: Readonly<ZelavisProjectDescriptor>) => assigned(project)?.supportsLiveUpdate?.(project) === true,
    ...(uniqueRuntimes[0]?.custody && uniqueRuntimes.every(runtime => runtime.custody === uniqueRuntimes[0]!.custody)
      ? { custody: uniqueRuntimes[0].custody } : {}),
  } satisfies Pick<ZelavisProjectRuntimeDriver, "name" | "runtimeKinds" | "defaultRuntimeKind" | "startupConcurrency" | "capabilities" | "supportsLiveUpdate" | "recipeDefinition">);
}
