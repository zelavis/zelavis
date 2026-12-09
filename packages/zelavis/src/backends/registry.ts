import type {
  ZelavisSystemStore,
  ZelavisSystemStoreValue,
} from "../system-store.js";
import type {
  ZelavisProjectDescriptor,
  ZelavisProjectRuntimeDriver,
  ZelavisProjectRuntimeKind,
} from "../project.js";
import { ZelavisProjectRuntimeError } from "../project.js";
import { Effect } from "effect";
import { effectOperations, evaluate, presentOperations, present, integration, integrationValue, unwrapFailure, type IntegrationFailure } from "../core/runtime/effect-boundary.js";

export type ZelavisDeploymentBackendFeatureState =
  | "available"
  | "unavailable"
  | "planned";

export interface ZelavisDeploymentBackendCapabilities {
  readonly isolationBoundary: "process" | "os-container" | "microvm";
  readonly filesystemIsolation: ZelavisDeploymentBackendFeatureState;
  readonly processIsolation: ZelavisDeploymentBackendFeatureState;
  readonly networkIsolation: ZelavisDeploymentBackendFeatureState;
  /** Per-Project ceilings this backend enforces, by resource. */
  readonly resourceControls: Readonly<{
    readonly cpu: ZelavisDeploymentBackendFeatureState;
    readonly memory: ZelavisDeploymentBackendFeatureState;
    readonly pids: ZelavisDeploymentBackendFeatureState;
    readonly disk: ZelavisDeploymentBackendFeatureState;
  }>;
  readonly exec: ZelavisDeploymentBackendFeatureState;
  readonly persistentStorage: ZelavisDeploymentBackendFeatureState;
  readonly snapshots: ZelavisDeploymentBackendFeatureState;
  readonly images: ZelavisDeploymentBackendFeatureState;
  readonly description: string;
}

export interface ZelavisDeploymentBackendDetection {
  readonly state: "ready" | "degraded" | "unavailable";
  readonly installed: boolean;
  readonly healthy: boolean;
  readonly version?: string;
  readonly apiVersion?: string;
  readonly rootless?: boolean;
  readonly checkedAt: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
  readonly error?: string;
}

export interface ZelavisDeploymentBackendAdapter {
  readonly id: string;
  readonly title: string;
  readonly capabilities: ZelavisDeploymentBackendCapabilities;
  /** Project execution implementation owned by this backend, when operational. */
  readonly projectRuntime?: ZelavisProjectRuntimeDriver;
  detect(): Promise<ZelavisDeploymentBackendDetection>;
}

export interface ZelavisDeploymentBackendSnapshot {
  readonly id: string;
  readonly title: string;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  /** A Project runtime driver is registered for this backend. */
  readonly executable: boolean;
  readonly capabilities: ZelavisDeploymentBackendCapabilities;
  readonly detection: ZelavisDeploymentBackendDetection;
}

export interface ZelavisDeploymentBackendPolicy {
  readonly defaultBackend: string;
  readonly enabledBackends: readonly string[];
  readonly updatedAt: string;
}

export interface ZelavisDeploymentBackendManager {
  list(options?: { refresh?: boolean }): Promise<readonly ZelavisDeploymentBackendSnapshot[]>;
  detect(id?: string): Promise<readonly ZelavisDeploymentBackendSnapshot[]>;
  getPolicy(): Promise<ZelavisDeploymentBackendPolicy>;
  enable(id: string): Promise<ZelavisDeploymentBackendPolicy>;
  disable(id: string): Promise<ZelavisDeploymentBackendPolicy>;
  setDefault(id: string): Promise<ZelavisDeploymentBackendPolicy>;
}

export class ZelavisDeploymentBackendValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisDeploymentBackendValidationError";
  }
}

export class ZelavisDeploymentBackendConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisDeploymentBackendConflictError";
  }
}

const STORE_NAMESPACE = "deployment-backends";
const POLICY_KEY = "policy";
const DETECTION_PREFIX = "detection:";
const NATIVE_BACKEND = "native";
const BACKEND_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function normalizeBackendId(value: string): string {
  const id = value.trim().toLowerCase();
  if (!BACKEND_ID_PATTERN.test(id) || id.length > 64) {
    throw new ZelavisDeploymentBackendValidationError(
      "Deployment backend id must be a lowercase slug of at most 64 characters.",
    );
  }
  return id;
}

function toStoreValue(value: unknown): ZelavisSystemStoreValue {
  return JSON.parse(JSON.stringify(value)) as ZelavisSystemStoreValue;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function readDetection(
  value: ZelavisSystemStoreValue | undefined,
): ZelavisDeploymentBackendDetection | undefined {
  if (!isRecord(value)) return undefined;
  if (
    (value.state !== "ready" &&
      value.state !== "degraded" &&
      value.state !== "unavailable") ||
    typeof value.installed !== "boolean" ||
    typeof value.healthy !== "boolean" ||
    typeof value.checkedAt !== "string"
  ) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(value)) as ZelavisDeploymentBackendDetection;
}

function normalizeDetection(
  detection: ZelavisDeploymentBackendDetection,
): ZelavisDeploymentBackendDetection {
  const checkedAt = new Date(detection.checkedAt);
  if (Number.isNaN(checkedAt.getTime())) {
    throw new ZelavisDeploymentBackendValidationError(
      "Deployment backend detection returned an invalid checkedAt timestamp.",
    );
  }
  if (detection.state === "ready" && (!detection.installed || !detection.healthy)) {
    throw new ZelavisDeploymentBackendValidationError(
      "A ready deployment backend detection must be installed and healthy.",
    );
  }
  return JSON.parse(JSON.stringify(detection)) as ZelavisDeploymentBackendDetection;
}

export function createDeploymentBackendManager(options: {
  store: ZelavisSystemStore;
  backends: readonly ZelavisDeploymentBackendAdapter[];
  assignedProjectCount?: (backendId: string) => Promise<number>;
}): ZelavisDeploymentBackendManager {
  const definitions = new Map<string, ZelavisDeploymentBackendAdapter>();
  for (const definition of options.backends) {
    const id = normalizeBackendId(definition.id);
    if (definitions.has(id)) {
      throw new ZelavisDeploymentBackendValidationError(
        `Duplicate deployment backend definition "${id}".`,
      );
    }
    definitions.set(id, Object.freeze({ ...definition, id }));
  }
  if (!definitions.has(NATIVE_BACKEND)) {
    throw new ZelavisDeploymentBackendValidationError(
      'A deployment backend definition for "native" is required.',
    );
  }
  let policyMutationQueue: Promise<void> = Promise.resolve();

  function serializePolicyMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = policyMutationQueue.then(operation, operation);
    policyMutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function readPolicy(): Promise<ZelavisDeploymentBackendPolicy> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendPolicy, IntegrationFailure> {
    const stored = (yield* integrationValue(options.store.get(STORE_NAMESPACE, POLICY_KEY)));
    if (!stored) {
      const policy: ZelavisDeploymentBackendPolicy = {
        defaultBackend: NATIVE_BACKEND,
        enabledBackends: [NATIVE_BACKEND],
        updatedAt: new Date().toISOString(),
      };
      (yield* integrationValue(options.store.set(STORE_NAMESPACE, POLICY_KEY, toStoreValue(policy))));
      return policy;
    }
    if (!isRecord(stored.value)) {
      throw new ZelavisDeploymentBackendValidationError(
        "Stored deployment backend policy is invalid.",
      );
    }
    const defaultBackend = typeof stored.value.defaultBackend === "string"
      ? normalizeBackendId(stored.value.defaultBackend)
      : "";
    const enabledBackends = Array.isArray(stored.value.enabledBackends)
      ? [...new Set(stored.value.enabledBackends.map((value) =>
          typeof value === "string" ? normalizeBackendId(value) : "",
        ))]
      : [];
    if (
      !defaultBackend ||
      !definitions.has(defaultBackend) ||
      !enabledBackends.includes(NATIVE_BACKEND) ||
      !enabledBackends.includes(defaultBackend) ||
      enabledBackends.some((id) => !definitions.has(id))
    ) {
      throw new ZelavisDeploymentBackendValidationError(
        "Stored deployment backend policy is invalid.",
      );
    }
    return {
      defaultBackend,
      enabledBackends,
      updatedAt:
        typeof stored.value.updatedAt === "string"
          ? stored.value.updatedAt
          : stored.updatedAt,
    };
  }));
  }

  function writePolicy(input: {
    defaultBackend: string;
    enabledBackends: readonly string[];
  }): Promise<ZelavisDeploymentBackendPolicy> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendPolicy, IntegrationFailure> {
    const policy: ZelavisDeploymentBackendPolicy = {
      defaultBackend: normalizeBackendId(input.defaultBackend),
      enabledBackends: Object.freeze([
        ...new Set(input.enabledBackends.map(normalizeBackendId)),
      ]),
      updatedAt: new Date().toISOString(),
    };
    (yield* integrationValue(options.store.set(STORE_NAMESPACE, POLICY_KEY, toStoreValue(policy))));
    return policy;
  }));
  }

  function detectDefinition(
    definition: ZelavisDeploymentBackendAdapter,
  ): Promise<ZelavisDeploymentBackendDetection> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendDetection, IntegrationFailure> {
      const detection = yield* integration(() => definition.detect()).pipe(
        Effect.flatMap((detected) => evaluate(() => normalizeDetection(detected))),
        Effect.catch((failure): Effect.Effect<ZelavisDeploymentBackendDetection> => {
          const error = unwrapFailure(failure);
          return Effect.succeed({
            state: "unavailable",
            installed: false,
            healthy: false,
            checkedAt: new Date().toISOString(),
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
      yield* integrationValue(options.store.set(
        STORE_NAMESPACE,
        `${DETECTION_PREFIX}${definition.id}`,
        toStoreValue(detection),
      ));
      return detection;
    }));
  }

  function snapshot(
    definition: ZelavisDeploymentBackendAdapter,
    policy: ZelavisDeploymentBackendPolicy,
    refresh: boolean,
  ): Promise<ZelavisDeploymentBackendSnapshot> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendSnapshot, IntegrationFailure> {
    const detectionRecord = refresh
      ? undefined
      : (yield* integrationValue(options.store.get(
          STORE_NAMESPACE,
          `${DETECTION_PREFIX}${definition.id}`,
        )));
    const detection = readDetection(detectionRecord?.value) ??
      (yield* integrationValue(detectDefinition(definition)));
    return {
      id: definition.id,
      title: definition.title,
      enabled: policy.enabledBackends.includes(definition.id),
      isDefault: policy.defaultBackend === definition.id,
      executable: Boolean(definition.projectRuntime),
      capabilities: definition.capabilities,
      detection,
    };
  }));
  }

  function requireReadyExecutable(id: string) {
    return present(Effect.gen(function* () {
    const definition = definitions.get(normalizeBackendId(id));
    if (!definition) {
      throw new ZelavisDeploymentBackendValidationError(
        `Deployment backend "${id}" is not registered.`,
      );
    }
    const detection = (yield* integrationValue(detectDefinition(definition)));
    if (detection.state !== "ready") {
      throw new ZelavisDeploymentBackendConflictError(
        `Deployment backend "${definition.id}" is not healthy on this server.`,
      );
    }
    if (!definition.projectRuntime) {
      throw new ZelavisDeploymentBackendConflictError(
        `Deployment backend "${definition.id}" has no registered Project runtime driver.`,
      );
    }
    return definition;
  }));
  }

  return {
    list(listOptions = {}) {
      return present(Effect.gen(function* () {
        const policy = yield* integrationValue(readPolicy());
        return yield* Effect.forEach(
          [...definitions.values()],
          (definition) => integrationValue(snapshot(definition, policy, listOptions.refresh === true)),
          { concurrency: Math.max(1, definitions.size) },
        );
      }));
    },
    detect(id) {
      return present(Effect.gen(function* () {
      const policy = yield* integrationValue(readPolicy());
      const selected = id
        ? [definitions.get(normalizeBackendId(id))].filter(
            (definition): definition is ZelavisDeploymentBackendAdapter =>
              Boolean(definition),
          )
        : [...definitions.values()];
      if (selected.length === 0) {
        throw new ZelavisDeploymentBackendValidationError(
          `Deployment backend "${id}" is not registered.`,
        );
      }
      return yield* Effect.forEach(
        selected,
        (definition) => integrationValue(snapshot(definition, policy, true)),
        { concurrency: Math.max(1, selected.length) },
      );
      }));
    },
    getPolicy: readPolicy,
    enable(id) {
      return serializePolicyMutation(() => present(Effect.gen(function* () {
        const definition = (yield* integrationValue(requireReadyExecutable(id)));
        const policy = (yield* integrationValue(readPolicy()));
        return (yield* integrationValue(writePolicy({
          defaultBackend: policy.defaultBackend,
          enabledBackends: [...policy.enabledBackends, definition.id],
        })));
      })));
    },
    disable(id) {
      return serializePolicyMutation(() => present(Effect.gen(function* () {
        const backendId = normalizeBackendId(id);
        if (backendId === NATIVE_BACKEND) {
          throw new ZelavisDeploymentBackendConflictError(
            "The native deployment backend cannot be disabled.",
          );
        }
        const policy = (yield* integrationValue(readPolicy()));
        if (policy.defaultBackend === backendId) {
          throw new ZelavisDeploymentBackendConflictError(
            `Deployment backend "${backendId}" is the server default and cannot be disabled.`,
          );
        }
        const assigned = (yield* integrationValue(options.assignedProjectCount?.(backendId))) ?? 0;
        if (assigned > 0) {
          throw new ZelavisDeploymentBackendConflictError(
            `Deployment backend "${backendId}" still owns ${assigned} Project${assigned === 1 ? "" : "s"}.`,
          );
        }
        return (yield* integrationValue(writePolicy({
          defaultBackend: policy.defaultBackend,
          enabledBackends: policy.enabledBackends.filter((value) => value !== backendId),
        })));
      })));
    },
    setDefault(id) {
      return serializePolicyMutation(() => present(Effect.gen(function* () {
        const definition = (yield* integrationValue(requireReadyExecutable(id)));
        const policy = (yield* integrationValue(readPolicy()));
        if (!policy.enabledBackends.includes(definition.id)) {
          throw new ZelavisDeploymentBackendConflictError(
            `Deployment backend "${definition.id}" must be enabled before it can become the default.`,
          );
        }
        return (yield* integrationValue(writePolicy({
          defaultBackend: definition.id,
          enabledBackends: policy.enabledBackends,
        })));
      })));
    },
  };
}

/**
 * How the deployment-backend runtime treats each member of the Project driver
 * contract it stands in front of:
 *
 * - `wrapper`: describes the wrapper itself (its name, what it can run).
 * - `descriptor`: routed by the Project's own `runtimeKind`.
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
  versions: "wrapper",
  resolveVersion: "descriptor",
  applyUpdate: "project-id",
  recoverUpdate: "project-id",
  settleUpdate: "project-id",
  ingressReady: "project-id",
  setupValues: "project-id",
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

/**
 * Composes backend-owned Project drivers behind the existing lifecycle contract.
 * Stored Project assignment remains the only dispatch authority.
 */
export function createDeploymentBackendProjectRuntime(options: {
  store: ZelavisSystemStore;
  backends: readonly ZelavisDeploymentBackendAdapter[];
}): ZelavisProjectRuntimeDriver | undefined {
  const runtimes = new Map<ZelavisProjectRuntimeKind, ZelavisProjectRuntimeDriver>();
  for (const backend of options.backends) {
    const id = normalizeBackendId(backend.id);
    if (!backend.projectRuntime) continue;
    if (runtimes.has(id)) {
      throw new ZelavisDeploymentBackendValidationError(
        `Duplicate Project runtime for deployment backend "${id}".`,
      );
    }
    if (
      backend.projectRuntime.runtimeKinds &&
      !backend.projectRuntime.runtimeKinds.includes(id)
    ) {
      throw new ZelavisDeploymentBackendValidationError(
        `Project driver "${backend.projectRuntime.name}" does not advertise backend "${id}".`,
      );
    }
    runtimes.set(id, backend.projectRuntime);
  }
  if (runtimes.size === 0) return undefined;

  const forDescriptor = (project: Readonly<ZelavisProjectDescriptor>) => {
    const runtime = runtimes.get(normalizeBackendId(project.runtimeKind));
    if (!runtime) {
      throw new ZelavisProjectRuntimeError(
        `No Project driver is registered for deployment backend "${project.runtimeKind}".`,
      );
    }
    return runtime;
  };
  // ID-only calls route by the stored assignment and nothing else. A missing
  // or malformed record is refused rather than sent to native: the Project
  // manager repairs stored records explicitly and writes them before it calls
  // any lifecycle method, so an unreadable assignment here is an error, never
  // an implicit backend choice.
  const forProjectId = Effect.fn("BackendProjects.forProjectId")(function* (projectId: string) {
    const record = yield* effectOperations(options.store).get("projects", projectId);
    const value = record?.value;
    if (!isRecord(value) || typeof value.runtimeKind !== "string") {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(
        `Project "${projectId}" has no stored deployment backend assignment.`,
      ));
    }
    const runtimeKind = value.runtimeKind;
    const backendId = yield* evaluate(() => normalizeBackendId(runtimeKind)).pipe(Effect.mapError(() =>
      new ZelavisProjectRuntimeError(`Project "${projectId}" has an invalid stored deployment backend assignment.`)));
    const runtime = runtimes.get(backendId);
    if (!runtime) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(
        `No Project driver is registered for deployment backend "${runtimeKind}".`,
      ));
    }
    return runtime;
  });
  const uniqueRuntimes = [...new Set(runtimes.values())];

  const programs = {
    versions: Effect.fn("BackendProjects.versions")(function* (project?: Readonly<ZelavisProjectDescriptor>) {
      const runtime = project ? yield* evaluate(() => forDescriptor(project)) : runtimes.get(NATIVE_BACKEND);
      return yield* (runtime ? effectOperations(runtime).versions?.(project) ?? Effect.succeed({ selectable: false, versions: [] })
        : Effect.succeed({ selectable: false, reason: "No native runtime catalog is configured.", versions: [] }));
    }),
    resolveVersion: Effect.fn("BackendProjects.resolveVersion")(function* (project: Readonly<ZelavisProjectDescriptor>, version?: string) {
      const resolve = effectOperations(yield* evaluate(() => forDescriptor(project))).resolveVersion;
      return yield* (resolve?.(project, version) ?? Effect.succeed(undefined));
    }),
    prepare: Effect.fn("BackendProjects.prepare")(function* (project: Parameters<ZelavisProjectRuntimeDriver["prepare"]>[0], recipe: Parameters<ZelavisProjectRuntimeDriver["prepare"]>[1]) {
      return yield* effectOperations(yield* evaluate(() => forDescriptor(project))).prepare(project, recipe);
    }),
    cloneData: Effect.fn("BackendProjects.cloneData")(function* (input: Parameters<NonNullable<ZelavisProjectRuntimeDriver["cloneData"]>>[0]) {
      const clone = effectOperations(yield* evaluate(() => forDescriptor(input.source))).cloneData;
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
    startStandby: Effect.fn("BackendProjects.startStandby")(function* (project: Parameters<ZelavisProjectRuntimeDriver["start"]>[0], placement: Parameters<ZelavisProjectRuntimeDriver["start"]>[1], startOptions: Parameters<ZelavisProjectRuntimeDriver["start"]>[2]) {
      const driver = yield* evaluate(() => forDescriptor(project));
      if (driver.startStandby === undefined) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError(`The "${driver.name}" Project driver cannot run a Project as its writer's standby.`));
      }
      return yield* effectOperations(driver).startStandby!(project, placement, startOptions);
    }),
    start: Effect.fn("BackendProjects.start")(function* (project: Parameters<ZelavisProjectRuntimeDriver["start"]>[0], placement: Parameters<ZelavisProjectRuntimeDriver["start"]>[1], startOptions: Parameters<ZelavisProjectRuntimeDriver["start"]>[2]) {
      return yield* effectOperations(yield* evaluate(() => forDescriptor(project))).start(project, placement, startOptions);
    }),
    prepareUpdate: Effect.fn("BackendProjects.prepareUpdate")(function* (previous: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[0], candidate: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[1], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareUpdate"]>>[2]) {
      const prepare = effectOperations(yield* evaluate(() => forDescriptor(previous))).prepareUpdate;
      if (!prepare) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend does not support live Project updates."));
      return yield* prepare(previous, candidate, placement);
    }),
    prefetchUpdate: Effect.fn("BackendProjects.prefetchUpdate")(function* (previous: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prefetchUpdate"]>>[0], candidate: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prefetchUpdate"]>>[1]) {
      const prefetch = effectOperations(yield* evaluate(() => forDescriptor(previous))).prefetchUpdate;
      if (prefetch) yield* prefetch(previous, candidate);
    }),
    applyUpdate: Effect.fn("BackendProjects.applyUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["applyUpdate"]>>[1], commit: Parameters<NonNullable<ZelavisProjectRuntimeDriver["applyUpdate"]>>[2]) {
      const apply = effectOperations(yield* forProjectId(id)).applyUpdate;
      if (!apply) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend does not support live Project updates."));
      return yield* apply(id, update, commit);
    }),
    recoverUpdate: Effect.fn("BackendProjects.recoverUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["recoverUpdate"]>>[1], placement?: Parameters<NonNullable<ZelavisProjectRuntimeDriver["recoverUpdate"]>>[2]) {
      const recover = effectOperations(yield* forProjectId(id)).recoverUpdate;
      if (!recover) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend cannot recover a Project update."));
      return yield* recover(id, update, placement);
    }),
    setupValues: Effect.fn("BackendProjects.setupValues")(function* (id: string, options: { readonly reveal: boolean }) {
      const values = effectOperations(yield* forProjectId(id)).setupValues;
      return values ? yield* values(id, options) : [];
    }),
    ingressReady: Effect.fn("BackendProjects.ingressReady")(function* (id: string) {
      const ready = effectOperations(yield* forProjectId(id)).ingressReady;
      if (ready) yield* ready(id);
    }),
    settleUpdate: Effect.fn("BackendProjects.settleUpdate")(function* (id: string, update: Parameters<NonNullable<ZelavisProjectRuntimeDriver["settleUpdate"]>>[1], selection: "previous" | "target", placement?: Parameters<NonNullable<ZelavisProjectRuntimeDriver["settleUpdate"]>>[3]) {
      const settle = effectOperations(yield* forProjectId(id)).settleUpdate;
      if (!settle) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend cannot settle a Project update."));
      return yield* settle(id, update, selection, placement);
    }),
    ...(uniqueRuntimes.some(runtime => runtime.fencePrevious) ? {
      fencePrevious: Effect.fn("BackendProjects.fencePrevious")(function* (placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["fencePrevious"]>>[0]) {
        return yield* Effect.gen(function* () {
          const driver = effectOperations(yield* forProjectId(placement.projectId));
          return yield* (driver.fencePrevious?.(placement) ?? Effect.succeed(false));
        }).pipe(Effect.orElseSucceed(() => false));
      }),
    } : {}),
    ...(uniqueRuntimes.some(runtime => runtime.adopt) ? {
      adopt: Effect.fn("BackendProjects.adopt")(function* () {
        yield* Effect.forEach(uniqueRuntimes, runtime => effectOperations(runtime).adopt?.() ?? Effect.void, { concurrency: 1, discard: true });
      }),
    } : {}),
    stop: Effect.fn("BackendProjects.stop")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).stop(id); }),
    status: Effect.fn("BackendProjects.status")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).status(id); }),
    logs: Effect.fn("BackendProjects.logs")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).logs(id); }),
    destroy: Effect.fn("BackendProjects.destroy")(function* (id: string) { return yield* effectOperations(yield* forProjectId(id)).destroy(id); }),
    close: Effect.fn("BackendProjects.close")(function* () {
      yield* Effect.forEach(uniqueRuntimes, runtime => effectOperations(runtime).close(), { concurrency: 4, discard: true });
    }),
    detach: Effect.fn("BackendProjects.detach")(function* () {
      yield* Effect.forEach(uniqueRuntimes, runtime => {
        const detach = effectOperations(runtime).detach;
        return detach ? detach() : Effect.fail(new ZelavisProjectRuntimeError("Backend has no qualified custody transfer."));
      }, { concurrency: 1, discard: true });
    }),
    gatewayTarget: Effect.fn("BackendProjects.gatewayTarget")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["gatewayTarget"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["gatewayTarget"]>>[1]) {
      const runtime = effectOperations(yield* evaluate(() => forDescriptor(project)));
      return runtime.gatewayTarget ? yield* runtime.gatewayTarget(project, placement) : project.runtime.url;
    }),
    migrateData: Effect.fn("BackendProjects.migrateData")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["migrateData"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["migrateData"]>>[1]) {
      const migrate = effectOperations(yield* evaluate(() => forDescriptor(project))).migrateData;
      return migrate ? yield* migrate(project, placement) : undefined;
    }),
    prepareData: Effect.fn("BackendProjects.prepareData")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepareData"]>>[0]) {
      const prepare = effectOperations(yield* evaluate(() => forDescriptor(project))).prepareData;
      if (prepare) yield* prepare(project);
    }),
    retainedData: Effect.fn("BackendProjects.retainedData")(function* (id: string) {
      const list = effectOperations(yield* forProjectId(id)).retainedData;
      return list ? yield* list(id) : [];
    }),
    removeRetainedData: Effect.fn("BackendProjects.removeRetainedData")(function* (id: string, name: string) {
      const remove = effectOperations(yield* forProjectId(id)).removeRetainedData;
      if (remove) yield* remove(id, name);
    }),
    restoreBackup: Effect.fn("BackendProjects.restoreBackup")(function* (id: string, input: Parameters<NonNullable<ZelavisProjectRuntimeDriver["restoreBackup"]>>[1]) {
      const restore = effectOperations(yield* forProjectId(id)).restoreBackup;
      if (!restore) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend cannot restore a managed app's backup."));
      return yield* restore(id, input);
    }),
    commitUpgrade: Effect.fn("BackendProjects.commitUpgrade")(function* (id: string) {
      const commit = effectOperations(yield* forProjectId(id)).commitUpgrade;
      return commit ? yield* commit(id) : undefined;
    }),
    abandonUpgrade: Effect.fn("BackendProjects.abandonUpgrade")(function* (id: string) {
      const abandon = effectOperations(yield* forProjectId(id)).abandonUpgrade;
      if (abandon) yield* abandon(id);
    }),
    signGatewayAuthority: Effect.fn("BackendProjects.signGatewayAuthority")(function* (id: string, claims: Parameters<NonNullable<ZelavisProjectRuntimeDriver["signGatewayAuthority"]>>[1]) {
      const sign = effectOperations(yield* forProjectId(id)).signGatewayAuthority;
      if (!sign) return undefined;
      return yield* sign(id, claims);
    }),
  };
  return Object.assign(presentOperations(programs), {
    name: "deployment-backends",
    runtimeKinds: Object.freeze([...runtimes.keys()]),
    defaultRuntimeKind: runtimes.has(NATIVE_BACKEND)
      ? NATIVE_BACKEND
      : [...runtimes.keys()][0],
    startupConcurrency: Math.min(
      ...uniqueRuntimes.map((runtime) => runtime.startupConcurrency ?? 4),
    ),
    recipeDefinition: (project: Readonly<ZelavisProjectDescriptor>) => forDescriptor(project).recipeDefinition?.(project),
    capabilities: (project) => forDescriptor(project).capabilities(project),
    supportsLiveUpdate: (project: Readonly<ZelavisProjectDescriptor>) => forDescriptor(project).supportsLiveUpdate?.(project) === true,
    ...(uniqueRuntimes[0]?.custody && uniqueRuntimes.every(runtime => runtime.custody === uniqueRuntimes[0]!.custody)
      ? { custody: uniqueRuntimes[0].custody } : {}),
  } satisfies Pick<ZelavisProjectRuntimeDriver, "name" | "runtimeKinds" | "defaultRuntimeKind" | "startupConcurrency" | "capabilities" | "supportsLiveUpdate" | "recipeDefinition">);
}
