import type {
  ZelavisSystemStore,
  ZelavisSystemStoreValue,
} from "../system-store.js";
import type {
  ZelavisProjectDescriptor,
  ZelavisProjectRecipeLock,
  ZelavisProjectRuntimeDriver,
  ZelavisProjectRuntimeKind,
} from "../project.js";
import { ZelavisProjectRuntimeError } from "../project.js";
import { assessProjectIsolation, isProjectIsolationMode } from "../project-isolation.js";
import { Effect, Semaphore } from "effect";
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

export interface ZelavisBackendIsolationOption {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly boundary: "process" | "os-container" | "microvm";
  readonly state: "ready" | "degraded" | "unavailable";
  readonly available: boolean;
  readonly executable: boolean;
  readonly capabilities: ZelavisDeploymentBackendCapabilities;
  readonly version?: string;
  readonly error?: string;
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
  readonly isolationModes?: readonly ZelavisBackendIsolationOption[];
  readonly error?: string;
}

export interface ZelavisDeploymentBackendAdapter {
  readonly id: string;
  readonly title: string;
  readonly capabilities: ZelavisDeploymentBackendCapabilities;
  /** Default isolation mode when this backend supports multiple host-dependent isolation tiers. */
  readonly defaultIsolationMode?: string;
  /** Strongest first. Applied only to new Projects with a compatible recipe and host. */
  readonly automaticIsolation?: readonly {
    readonly mode: string;
    supports(recipe: Readonly<ZelavisProjectRecipeLock>, ownerProjectId?: string): boolean;
  }[];
  /** Optional capabilities lookup for backends whose boundary changes with the active isolation mode. */
  readonly capabilitiesForIsolationMode?: (
    mode: string,
  ) => ZelavisDeploymentBackendCapabilities | undefined;
  /** Project execution implementation owned by this backend, when operational. */
  readonly projectRuntime?: ZelavisProjectRuntimeDriver;
  /** Optional isolation-mode-specific Project execution implementations (for example, Native microVM). */
  readonly isolationProjectRuntimes?: Readonly<
    Record<string, ZelavisProjectRuntimeDriver | undefined>
  >;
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
  readonly isolationMode?: string;
  readonly automaticIsolation?: boolean;
  readonly isolationModes?: readonly ZelavisBackendIsolationOption[];
  readonly detection: ZelavisDeploymentBackendDetection;
}

export interface ZelavisDeploymentBackendPolicy {
  readonly defaultBackend: string;
  readonly enabledBackends: readonly string[];
  readonly isolationModes?: Readonly<Record<string, string>>;
  readonly updatedAt: string;
}

export interface ZelavisDeploymentBackendManager {
  list(options?: { refresh?: boolean }): Promise<readonly ZelavisDeploymentBackendSnapshot[]>;
  detect(id?: string): Promise<readonly ZelavisDeploymentBackendSnapshot[]>;
  getPolicy(): Promise<ZelavisDeploymentBackendPolicy>;
  /** Locks Projects created under a legacy, installation-wide mode before serving. */
  initializeProjectAssignments(): Promise<void>;
  enable(id: string): Promise<ZelavisDeploymentBackendPolicy>;
  disable(id: string): Promise<ZelavisDeploymentBackendPolicy>;
  setDefault(id: string): Promise<ZelavisDeploymentBackendPolicy>;
  setIsolation(id: string, mode: string): Promise<ZelavisDeploymentBackendPolicy>;
  /** Resolves a creation default from the qualified host, operator policy and recipe. */
  resolveProjectIsolationMode(id: string, recipe: Readonly<ZelavisProjectRecipeLock>, engineVersion?: string, ownerProjectId?: string): Promise<string | undefined>;
  /** Capabilities of the exact mode on a Project, with legacy records using the base mode. */
  projectCapabilities(id: string, mode?: string): ZelavisDeploymentBackendCapabilities | undefined;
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

function normalizeIsolationMode(value: string): string {
  const mode = value.trim().toLowerCase();
  if (!BACKEND_ID_PATTERN.test(mode) || mode.length > 64) {
    throw new ZelavisDeploymentBackendValidationError(
      "Isolation mode must be a lowercase slug of at most 64 characters.",
    );
  }
  return mode;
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

/** Resolves the selected mode exactly. Only the declared default may use the base driver. */
export function projectRuntimeForBackend(
  backend: ZelavisDeploymentBackendAdapter,
  mode = backend.defaultIsolationMode,
): ZelavisProjectRuntimeDriver | undefined {
  const runtimes = backend.isolationProjectRuntimes;
  if (mode && runtimes && Object.hasOwn(runtimes, mode)) return runtimes[mode];
  if (mode === backend.defaultIsolationMode) return backend.projectRuntime;
  return undefined;
}

export function createDeploymentBackendManager(options: {
  store: ZelavisSystemStore;
  backends: readonly ZelavisDeploymentBackendAdapter[];
  assignedProjectCount?: (backendId: string) => Promise<number>;
  /** Shared with the Project manager between its final policy check and assignment write. */
  policyMutationPermit?: Semaphore.Semaphore;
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
  const policyMutationPermit = options.policyMutationPermit ?? Semaphore.makeUnsafe(1);

  function serializePolicyMutation<T, E>(operation: Effect.Effect<T, E>): Promise<T> {
    return present(policyMutationPermit.withPermit(operation));
  }

  function resolveIsolationModesMap(
    value: unknown,
  ): Readonly<Record<string, string>> | undefined {
    if (value === undefined) return undefined;
    if (!isRecord(value)) {
      throw new ZelavisDeploymentBackendValidationError(
        "Stored deployment backend policy has invalid isolationModes.",
      );
    }
    const result: Record<string, string> = Object.create(null);
    for (const [rawBackendId, rawMode] of Object.entries(value)) {
      const backendId = normalizeBackendId(rawBackendId);
      if (!definitions.has(backendId) || typeof rawMode !== "string") {
        throw new ZelavisDeploymentBackendValidationError(
          "Stored deployment backend policy has invalid isolationModes.",
        );
      }
      result[backendId] = normalizeIsolationMode(rawMode);
    }
    return Object.keys(result).length > 0 ? Object.freeze(result) : undefined;
  }

  function readPolicy(): Promise<ZelavisDeploymentBackendPolicy> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendPolicy, IntegrationFailure> {
    let stored = yield* integration(() => options.store.get(STORE_NAMESPACE, POLICY_KEY));
    if (!stored) {
      const defaults: ZelavisDeploymentBackendPolicy = {
        defaultBackend: NATIVE_BACKEND,
        enabledBackends: [NATIVE_BACKEND],
        updatedAt: new Date().toISOString(),
      };
      const initial = yield* integration(() => options.store.setIfAbsent(STORE_NAMESPACE, POLICY_KEY, toStoreValue({ ...defaults, pinnedProjectIsolation: true })));
      stored = initial.record;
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
    const isolationModes = resolveIsolationModesMap(stored.value.isolationModes);
    const policy: ZelavisDeploymentBackendPolicy = {
      defaultBackend,
      enabledBackends,
      ...(isolationModes ? { isolationModes } : {}),
      updatedAt:
        typeof stored.value.updatedAt === "string"
          ? stored.value.updatedAt
          : stored.updatedAt,
    };
    return policy;
  }));
  }

  function writePolicy(input: {
    defaultBackend: string;
    enabledBackends: readonly string[];
    isolationModes?: Readonly<Record<string, string>>;
  }): Promise<ZelavisDeploymentBackendPolicy> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendPolicy, IntegrationFailure> {
    const isolationModes = resolveIsolationModesMap(input.isolationModes);
    const policy: ZelavisDeploymentBackendPolicy = {
      defaultBackend: normalizeBackendId(input.defaultBackend),
      enabledBackends: Object.freeze([
        ...new Set(input.enabledBackends.map(normalizeBackendId)),
      ]),
      ...(isolationModes ? { isolationModes } : {}),
      updatedAt: new Date().toISOString(),
    };
    (yield* integrationValue(options.store.set(STORE_NAMESPACE, POLICY_KEY, toStoreValue({ ...policy, pinnedProjectIsolation: true }))));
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
    const cached = readDetection(detectionRecord?.value);
    const automatic = definition.automaticIsolation ?? [];
    const cachedModes = cached?.isolationModes;
    const detection = cached && (!definition.defaultIsolationMode || (cachedModes && automatic.every(({ mode }) =>
      cachedModes.find(option => option.id === mode)?.executable === Boolean(projectRuntimeForBackend(definition, mode)))))
      ? cached
      : yield* integrationValue(detectDefinition(definition));
    const isolationMode = storedIsolationMode(policy, definition.id) ??
      automatic.find(({ mode }) => isReadyMode(detection, definition, mode))?.mode ?? definition.defaultIsolationMode;
    const capabilities =
      (isolationMode ? definition.capabilitiesForIsolationMode?.(isolationMode) : undefined) ??
      definition.capabilities;
    return {
      id: definition.id,
      title: definition.title,
      enabled: policy.enabledBackends.includes(definition.id),
      isDefault: policy.defaultBackend === definition.id,
      executable: Boolean(projectRuntimeForBackend(definition, isolationMode)),
      capabilities,
      ...(isolationMode ? { isolationMode } : {}),
      ...(automatic.length ? { automaticIsolation: true } : {}),
      ...(detection.isolationModes ? { isolationModes: detection.isolationModes.map((mode) => ({
        ...mode,
        executable: Boolean(projectRuntimeForBackend(definition, mode.id)),
      })) } : {}),
      detection,
    };
  }));
  }

  function requireReadyExecutable(id: string, policy: ZelavisDeploymentBackendPolicy) {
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
    const mode = storedIsolationMode(policy, definition.id);
    if (!projectRuntimeForBackend(definition, mode)) {
      throw new ZelavisDeploymentBackendConflictError(
        `Deployment backend "${definition.id}" has no registered Project runtime driver.`,
      );
    }
    const selected = detection.isolationModes?.find((option) => option.id === mode);
    if (mode && selected?.available !== true) {
      throw new ZelavisDeploymentBackendConflictError(
        selected?.error ?? `Isolation mode "${mode}" for deployment backend "${definition.id}" is unavailable.`,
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
    initializeProjectAssignments() {
      return serializePolicyMutation(Effect.gen(function* () {
        const policy = yield* integration(() => readPolicy());
        const record = yield* integration(() => options.store.get(STORE_NAMESPACE, POLICY_KEY));
        if (isRecord(record?.value) && record.value.pinnedProjectIsolation === true) return;
        const selections = Object.entries(policy.isolationModes ?? {}).filter(([id, mode]) => mode !== definitions.get(id)?.defaultIsolationMode);
        if (selections.length) {
          const legacy = new Map(selections);
          const projects = yield* integration(() => options.store.list("projects"));
          for (const project of projects) {
            if (!isRecord(project.value) || project.value.isolationMode !== undefined) continue;
            const backend = project.value.runtimeKind ?? NATIVE_BACKEND;
            const mode = typeof backend === "string" ? legacy.get(backend) : undefined;
            if (!mode) continue;
            const updated = yield* integration(() => options.store.compareAndSet("projects", project.key, project.updatedAt,
              toStoreValue({ ...project.value as object, isolationMode: mode }), project.value));
            if (!updated) throw new ZelavisDeploymentBackendConflictError(`Project "${project.key}" changed while locking its previous isolation mode.`);
          }
        }
        yield* integration(() => writePolicy(policy));
      }));
    },
    enable(id) {
      return serializePolicyMutation(Effect.gen(function* () {
        const policy = (yield* integrationValue(readPolicy()));
        const definition = yield* integrationValue(requireReadyExecutable(id, policy));
        return (yield* integrationValue(writePolicy({
          defaultBackend: policy.defaultBackend,
          enabledBackends: [...policy.enabledBackends, definition.id],
          isolationModes: policy.isolationModes,
        })));
      }));
    },
    disable(id) {
      return serializePolicyMutation(Effect.gen(function* () {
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
          isolationModes: policy.isolationModes,
        })));
      }));
    },
    setDefault(id) {
      return serializePolicyMutation(Effect.gen(function* () {
        const policy = (yield* integrationValue(readPolicy()));
        const definition = yield* integrationValue(requireReadyExecutable(id, policy));
        if (!policy.enabledBackends.includes(definition.id)) {
          throw new ZelavisDeploymentBackendConflictError(
            `Deployment backend "${definition.id}" must be enabled before it can become the default.`,
          );
        }
        return (yield* integrationValue(writePolicy({
          defaultBackend: definition.id,
          enabledBackends: policy.enabledBackends,
          isolationModes: policy.isolationModes,
        })));
      }));
    },
    setIsolation(id, mode) {
      return serializePolicyMutation(Effect.gen(function* () {
        const backendId = normalizeBackendId(id);
        const isolationMode = normalizeIsolationMode(mode);
        const definition = definitions.get(backendId);
        if (!definition) {
          throw new ZelavisDeploymentBackendValidationError(
            `Deployment backend "${id}" is not registered.`,
          );
        }
        const policy = yield* integrationValue(readPolicy());
        if (isolationMode === "auto" && definition.automaticIsolation?.length) {
          const isolationModes = { ...policy.isolationModes };
          if (!Object.hasOwn(isolationModes, definition.id)) return policy;
          delete isolationModes[definition.id];
          return yield* integrationValue(writePolicy({ ...policy, isolationModes }));
        }
        const detection = yield* integrationValue(detectDefinition(definition));
        const modes = detection.isolationModes;
        if (!modes || modes.length === 0) {
          throw new ZelavisDeploymentBackendConflictError(
            `Deployment backend "${definition.id}" does not expose configurable isolation modes.`,
          );
        }
        const selected = modes.find((option) => option.id === isolationMode);
        if (!selected) {
          throw new ZelavisDeploymentBackendValidationError(
            `Isolation mode "${mode}" is not supported by deployment backend "${definition.id}".`,
          );
        }
        if (selected.state !== "ready" || !selected.available) {
          throw new ZelavisDeploymentBackendConflictError(
            selected.error ??
              `Isolation mode "${selected.id}" for deployment backend "${definition.id}" is not available on this host.`,
          );
        }
        if (!projectRuntimeForBackend(definition, selected.id)) {
          throw new ZelavisDeploymentBackendConflictError(
            `Isolation mode "${selected.id}" for deployment backend "${definition.id}" has no registered Project runtime driver.`,
          );
        }
        const currentMode = storedIsolationMode(policy, definition.id);
        if (currentMode === selected.id) return policy;
        return yield* integrationValue(writePolicy({
          defaultBackend: policy.defaultBackend,
          enabledBackends: policy.enabledBackends,
          isolationModes: {
            ...policy.isolationModes,
            [definition.id]: selected.id,
          },
        }));
      }));
    },
    resolveProjectIsolationMode(id, recipe, engineVersion, ownerProjectId) {
      return present(Effect.gen(function* () {
        const definition = definitions.get(normalizeBackendId(id));
        if (!definition) return undefined;
        const policy = yield* integration(() => readPolicy());
        const explicit = storedIsolationMode(policy, definition.id);
        if (explicit) return explicit;
        const candidates = engineVersion === undefined ? definition.automaticIsolation?.filter(({ mode, supports }) =>
          supports(recipe, ownerProjectId) && (!recipe.isolation || assessProjectIsolation(recipe.isolation, definition.id,
            definition.capabilitiesForIsolationMode?.(mode) ?? definition.capabilities).satisfied)) : undefined;
        if (candidates?.length) {
          const detection = yield* integration(() => detectDefinition(definition));
          const selected = candidates.find(({ mode }) => isReadyMode(detection, definition, mode));
          if (selected) return selected.mode;
        }
        return definition.defaultIsolationMode;
      }));
    },
    projectCapabilities(id, mode) {
      let backendId: string;
      try {
        backendId = normalizeBackendId(id);
      } catch {
        return undefined;
      }
      const definition = definitions.get(backendId);
      if (!definition) return undefined;
      if (!projectRuntimeForBackend(definition, mode)) return undefined;
      const selected = mode ?? definition.defaultIsolationMode;
      return (selected ? definition.capabilitiesForIsolationMode?.(selected) : undefined) ?? definition.capabilities;
    },
  };
}

function isReadyMode(detection: ZelavisDeploymentBackendDetection, backend: ZelavisDeploymentBackendAdapter, mode: string): boolean {
  const option = detection.isolationModes?.find((candidate) => candidate.id === mode);
  return option?.state === "ready" && option.available && Boolean(projectRuntimeForBackend(backend, mode));
}

function storedIsolationMode(policy: ZelavisDeploymentBackendPolicy | undefined, id: string): string | undefined {
  const modes = policy?.isolationModes;
  return modes && Object.hasOwn(modes, id) ? modes[id] : undefined;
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
  const registered = new Map<ZelavisProjectRuntimeKind, ZelavisDeploymentBackendAdapter>();
  const allDrivers: ZelavisProjectRuntimeDriver[] = [];
  const admit = (id: string, driver: ZelavisProjectRuntimeDriver) => {
    if (driver.runtimeKinds && !driver.runtimeKinds.includes(id)) {
      throw new ZelavisDeploymentBackendValidationError(
        `Project driver "${driver.name}" does not advertise backend "${id}".`,
      );
    }
    allDrivers.push(driver);
  };
  for (const backend of options.backends) {
    const id = normalizeBackendId(backend.id);
    const modes = backend.isolationProjectRuntimes;
    const modeList = modes ? Object.values(modes).filter((driver): driver is ZelavisProjectRuntimeDriver => Boolean(driver)) : [];
    if (!backend.projectRuntime && modeList.length === 0) continue;
    if (registered.has(id)) {
      throw new ZelavisDeploymentBackendValidationError(
        `Duplicate Project runtime for deployment backend "${id}".`,
      );
    }
    registered.set(id, backend);
    if (backend.projectRuntime) admit(id, backend.projectRuntime);
    for (const driver of modeList) admit(id, driver);
  }
  if (registered.size === 0) return undefined;

  const runtimeFor = (backendId: string, mode?: string): ZelavisProjectRuntimeDriver | undefined => {
    const backend = registered.get(backendId);
    return backend && projectRuntimeForBackend(backend, mode);
  };
  const runtimes = { get: runtimeFor, has: (id: string) => registered.has(id), keys: () => registered.keys() };

  const forDescriptor = (project: Readonly<ZelavisProjectDescriptor>) => {
    const runtime = runtimes.get(normalizeBackendId(project.runtimeKind), project.isolationMode);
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
    const mode = value.isolationMode;
    if (mode !== undefined && !isProjectIsolationMode(mode)) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(`Project "${projectId}" has an invalid stored isolation mode.`));
    }
    const runtime = runtimes.get(backendId, mode);
    if (!runtime) {
      return yield* Effect.fail(new ZelavisProjectRuntimeError(
        `No Project driver is registered for deployment backend "${runtimeKind}".`,
      ));
    }
    return runtime;
  });
  const uniqueRuntimes = [...new Set(allDrivers)];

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
      const source = yield* evaluate(() => forDescriptor(input.source));
      const target = yield* evaluate(() => forDescriptor(input.target));
      if (source !== target && (input.source.isolationMode === "microvm" || input.target.isolationMode === "microvm")) {
        return yield* Effect.fail(new ZelavisProjectRuntimeError("Cloning across Firecracker isolation requires an explicit data transfer."));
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
    quiesceIngress: Effect.fn("BackendProjects.quiesceIngress")(function* (id: string) {
      const quiesce = effectOperations(yield* forProjectId(id)).quiesceIngress;
      if (!quiesce) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Project backend cannot drain ingress."));
      yield* quiesce(id);
    }),
    resumeIngress: Effect.fn("BackendProjects.resumeIngress")(function* (id: string) {
      yield* (effectOperations(yield* forProjectId(id)).resumeIngress?.(id) ?? Effect.void);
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
    servingGatewayTarget: Effect.fn("BackendProjects.servingGatewayTarget")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["servingGatewayTarget"]>>[0]) {
      const readTarget = effectOperations(yield* evaluate(() => forDescriptor(project))).servingGatewayTarget;
      return readTarget ? yield* readTarget(project) : undefined;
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
    restoreBackup: Effect.fn("BackendProjects.restoreBackup")(function* (...[id, input, placement]: Parameters<NonNullable<ZelavisProjectRuntimeDriver["restoreBackup"]>>) {
      const restore = effectOperations(yield* forProjectId(id)).restoreBackup;
      if (!restore) return yield* Effect.fail(new ZelavisProjectRuntimeError("This backend cannot restore a managed app's backup."));
      return yield* restore(id, input, placement);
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
