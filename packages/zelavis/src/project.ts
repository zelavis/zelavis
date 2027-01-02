import { httpReplicaResources } from "./project-isolation.js";
import { selectRecipeMethod, selectRecipeSoftware } from "./core/recipe/index.js";
import type { TaggedFailure } from "./core/runtime/effect-boundary.js";
import { compareVersions, isExactVersion } from "./updates.js";
import { ZELAVIS_VERSION } from "./version.js";
import type { RuntimeRelease } from "./core/runtime/handover.js";
import { Cause, Deferred, Effect, Exit, Fiber, Scope, type Semaphore } from "effect";
import { IntegrationFailure, effectOperations, unwrapFailure, evaluate, integration, lifecycleGate, present, presentOperations, singleFlight, type EffectOperations } from "./core/runtime/effect-boundary.js";
import type { ZelavisSystemStoreRecord } from "./system-store.js";
import { normalizeProjectHostPackages } from "./project-host-packages.js";
import type { ZelavisProjectPreview } from "./edge/previews.js";
import { FABRIC_MAX_REPLICAS, desiredReplicaCount, planFabricProjectPlacements } from "./core/fabric/index.js";
import type {
  FabricPlacementPlan,
  FabricProjectPlacementRequest,
} from "./core/fabric/index.js";
import type {
  ZelavisProjectDriverCapabilities,
  ZelavisRuntimeService,
} from "./core/index.js";
import type {
  ZelavisProjectRuntimeKind,
  ZelavisProjectRecipeDefinition,
  ZelavisServiceRegistryEntry,
  ZelavisServiceSetupContext,
} from "./service.js";

export type { ZelavisProjectRuntimeKind } from "./service.js";
import type { ZelavisIsolationCapabilities } from "./isolation/registry.js";
import {
  lowestTrafficHour, MAX_TRAFFIC_SAMPLES, normalizeFirecrackerMigrationPolicy, trafficHour,
  type FirecrackerMigrationHost, type FirecrackerMigrationPolicy, type FirecrackerMigrationState, type MigrationTrafficSample,
} from "./isolation/firecracker/migration-policy.js";
import {
  assessProjectIsolation,
  isProjectIsolationMode,
  normalizeProjectIsolationIntent,
  type ZelavisProjectIsolationAssessment,
  type ZelavisProjectIsolationIntent,
} from "./project-isolation.js";
export * from "./project-isolation.js";
import { normalizeProjectManaged, type ZelavisProjectManagedDefinition } from "./project-managed.js";
export { normalizeProjectManaged };
export type { ZelavisProjectManagedDefinition } from "./project-managed.js";
import type {
  ZelavisSystemStore,
  ZelavisSystemStoreValue,
} from "./system-store.js";
import type {
  ProjectPlacementAuthority,
  ProjectPlacementRecord,
  ProjectPlacementToken,
} from "./platform/project-placement-authority.js";
import type { ProjectStandbyStore } from "./platform/project-standby.js";
import type { ProjectRouteClaims } from "./core/agent/project-dispatch.js";
import type { LeaseStore } from "./db/writer-lease.js";
import type { BackupRun } from "./db/node-backups.js";
import {
  normalizeProjectCloneInput,
  sanitizeWorkloadForClone,
  ZelavisCloneValidationError,
  type NormalizedCloneMaskRule,
  type ZelavisProjectCloneInput,
  type ZelavisProjectCloneMetadata,
  type ZelavisProjectCloneSummary,
  type ZelavisPrunePreviewsInput,
  type ZelavisPrunePreviewsResult,
} from "./platform/project-cloning.js";
export {
  applyMaskRulesToDocument,
  isCloneExcludedSystemNamespace,
  isCloneExcludedTenant,
  normalizeProjectCloneInput,
  sanitizeTenantBackupForClone,
  sanitizeWorkloadForClone,
  ZelavisCloneValidationError,
  type NormalizedCloneMaskRule,
  type ZelavisCloneMaskRule,
  type ZelavisCloneMaskStrategy,
  type ZelavisProjectCloneInput,
  type ZelavisProjectCloneMetadata,
  type ZelavisProjectCloneSummary,
  type ZelavisPrunePreviewsInput,
  type ZelavisPrunePreviewsResult,
} from "./platform/project-cloning.js";

export type ZelavisProjectRuntimeStatus =
  | "provisioning"
  | "starting"
  | "running"
  /** A process of the Project that follows its writer and writes nothing until it takes over; it serves no requests. */
  | "standby"
  | "stopping"
  | "stopped"
  | "failed";

export interface ZelavisProjectRuntimeState {
  readonly readyReplicas?: number;
  readonly replicaNodes?: readonly string[];
  driver: string;
  status: ZelavisProjectRuntimeStatus;
  url?: string;
  startedAt?: string;
  stoppedAt?: string;
  error?: string;
}

export interface ZelavisProjectDeletionState {
  status: "running" | "failed";
  startedAt: string;
  updatedAt: string;
  participants: readonly string[];
  completedParticipants: readonly string[];
  currentParticipant?: string;
  error?: string;
}

export type ZelavisProjectKind = string;

export interface ZelavisProjectInstallLock {
  /** The recipe's method id, for example `native` or `container`. */
  readonly method: string;
  readonly driver: "js" | "oci";
  readonly image?: string;
  readonly httpPort?: number;
  readonly persistent?: boolean;
  readonly outbound?: boolean;
  readonly replicas?: number;
  readonly maxReplicas?: number;
  readonly connectionsPerReplica?: number;
  readonly requestsPerSecondPerReplica?: number;
  readonly httpModule?: string;
  /** The requirements the method declared, kept so start can check them without the manifest. */
  readonly requires: readonly string[];
  /** The exact software version this Project installs. */
  readonly software: string;
}

/** What this host can do for a recipe's install methods. */
export interface ZelavisProjectInstallHost {
  readonly drivers: readonly ("js" | "oci")[];
  /** Requirement names the host satisfies or can provision through approved operations. */
  readonly requirements: readonly string[];
  /** The platform recipes' pinned programs are chosen by (`linux-x86_64`), when this host has one. */
  readonly platform?: string;
}

export interface ZelavisProjectRecipeLock {
  hostPackages?: readonly string[];
  name: string;
  title: string;
  /** Exact recipe/runtime version. Platform upgrades must never rewrite this lock. */
  version: string;
  specifier: string;
  /** Runtime families allowed by this exact recipe lock. */
  runtimeKinds: readonly ZelavisProjectRuntimeKind[];
  /** Isolation declared by this exact recipe version, locked with it. */
  isolation?: ZelavisProjectIsolationIntent;
  /** Set for a managed app: hosting-style controls and its own admin entry. */
  managed?: ZelavisProjectManagedDefinition;
  /**
   * The install method and software version chosen at creation. Selection happens once and is
   * never repeated at start, so a host that loses the method refuses to start the Project
   * instead of quietly using another one.
   */
  install?: ZelavisProjectInstallLock;
  /**
   * Content digest of the recipe package materialized into the Project. A
   * runtime that finds one runs that artifact, not the Platform's copy.
   */
  artifact?: { digest: string };
}

export type ZelavisProjectTarget =
  | { kind: "zelavis"; engineVersion: string; recipe?: never }
  | { kind: ZelavisProjectKind; recipe: ZelavisProjectRecipeLock; engineVersion?: never };

export function isNativeProject(
  project: Readonly<ZelavisProjectTarget>,
): project is { kind: "zelavis"; engineVersion: string; recipe?: never } {
  return project.kind === "zelavis" && project.recipe === undefined;
}

export function isRecipeProject(
  project: Readonly<ZelavisProjectTarget>,
): project is { kind: ZelavisProjectKind; recipe: ZelavisProjectRecipeLock; engineVersion?: never } {
  return project.recipe !== undefined;
}

export type ZelavisProjectDescriptor = {
  id: string;
  name: string;
  /** Explicit host runtime assignment. Never infer this from live processes. */
  runtimeKind: ZelavisProjectRuntimeKind;
  /** Immutable Project isolation mode. */
  isolationMode?: string;
  /** Once a sandbox has served, losing its volume must never initialize a blank App. */
  storageReady?: true;
  /**
   * Project that owns this one, when it is not owned by the Platform.
   *
   * A server frontend is a Project-shaped runtime — process, data directory,
   * lifecycle, logs, routed target — belonging to the Project it serves. That
   * ownership, not a display rule, is what makes it disappear from the
   * Platform's project list: an owned Project is deleted with its owner and
   * placed alongside it, because it is part of that Project rather than a peer
   * of it.
   */
  ownerProjectId?: string;
} & ZelavisProjectTarget;

/**
 * Where a Project is placed, when that is not this host.
 *
 * Kept beside `runtime` rather than inside it because the driver owns runtime
 * state and reports it fresh on every read — a note written there is erased by
 * the next status poll. This is the Platform's own record of a decision the
 * Fabric made, and it is what answers "why is this Project not running".
 */
export interface ZelavisProjectPlacementState {
  /** The node the Fabric placed it on. */
  readonly nodeId: string;
  /** When this host handed it to that node, if it could. */
  readonly dispatchedAt?: string;
  /** Why it could not be handed over. */
  readonly error?: string;
}

/**
 * How a Project's locked recipe compares with what this Platform ships.
 * Derived on every read, never stored as authority.
 */
export type ZelavisProjectRecipeStatus =
  | { readonly state: "current" }
  /** This Platform ships another version of the same recipe. */
  | { readonly state: "upgradeAvailable"; readonly version: string }
  /** This Platform ships no recipe by the locked name, so an upgrade must name one. */
  | { readonly state: "unavailable"; readonly reason: string };

/** One completed recipe upgrade, kept so a Project's history is not a mystery. */
export interface ZelavisProjectRecipeUpgrade {
  readonly from: { readonly name: string; readonly version: string };
  readonly upgradedAt: string;
}

/** Data a migration kept beside a Project's live data; it stays until its owner removes it. */
export interface ZelavisProjectRetainedData {
  /** The exact directory name; give it back to remove it. */
  readonly name: string;
  readonly kind: "replaced-by-migration" | "set-aside-by-undo";
  readonly bytes: number;
}

/** What an upgrade that brought a Project's data forward to another layout did; present on that upgrade's response only. */
export interface ZelavisProjectDataMigration {
  readonly from: number;
  readonly to: number;
  readonly tenants: number;
  readonly collections: number;
  readonly documents: number;
  /** Document events of the earlier history recreated in order, each at its original time. */
  readonly eventsCarried: number;
  /** Tenants whose earlier log had been compacted, so only their final documents were recreated. */
  readonly tenantsWithoutHistory: number;
  /** Documents of those Tenants past their first version: each keeps its version; its earlier versions' events are not carried. */
  readonly documentsWithHistoryDropped: number;
  /**
   * The directory beside the Project's data that keeps the data as it was; remove it when it is no longer needed.
   * Omitted when the migrated database had no user data and its empty copy was cleaned up after commit.
   */
  readonly retained?: string;
}

/** Progress and outcome of an in-flight or recently finished Project upgrade. Derived on read, never stored. */
export interface ZelavisProjectUpgradeStatus {
  readonly id: string;
  readonly state: "running" | "completed" | "failed";
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly phase?: string;
  readonly error?: string;
  readonly dataMigration?: ZelavisProjectDataMigration;
}

export type ZelavisProjectUpdateMode = "manual" | "auto";
export type ZelavisProjectUpdateChannel = "patch" | "minor";
export interface ZelavisProjectUpdateWindow {
  /** Inclusive UTC start hour (0..23). */
  readonly startHourUtc: number;
  /** Exclusive UTC end hour (0..23, unequal to startHourUtc; wraps past midnight when endHourUtc < startHourUtc). */
  readonly endHourUtc: number;
}
export interface ZelavisProjectUpdatePolicy {
  readonly mode: ZelavisProjectUpdateMode;
  /** Semver boundary for automatic recipe updates when `mode === "auto"`; defaults to `"patch"`. Never crosses major versions. */
  readonly channel?: ZelavisProjectUpdateChannel;
  /** Optional UTC hour window during which automatic updates may run. */
  readonly window?: ZelavisProjectUpdateWindow;
  readonly updatedAt?: string;
}

export const DEFAULT_PROJECT_UPDATE_POLICY: ZelavisProjectUpdatePolicy = Object.freeze({ mode: "manual" });

export function normalizeProjectUpdatePolicy(input: unknown, updatedAt?: string): ZelavisProjectUpdatePolicy {
  if (!isObjectRecord(input)) {
    throw new ZelavisProjectValidationError("Update policy must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (key !== "mode" && key !== "channel" && key !== "window" && key !== "updatedAt") {
      throw new ZelavisProjectValidationError(`Unknown update policy field "${key}".`);
    }
  }
  const mode = input.mode;
  if (mode !== "manual" && mode !== "auto") {
    throw new ZelavisProjectValidationError('Update policy mode must be "manual" or "auto".');
  }
  if (mode === "manual") {
    if (input.channel !== undefined || input.window !== undefined) {
      throw new ZelavisProjectValidationError("channel and window apply only when mode is \"auto\".");
    }
    return { mode: "manual", ...(updatedAt ? { updatedAt } : typeof input.updatedAt === "string" ? { updatedAt: input.updatedAt } : {}) };
  }
  const channel = input.channel === undefined ? "patch" : input.channel;
  if (channel !== "patch" && channel !== "minor") {
    throw new ZelavisProjectValidationError('Update policy channel must be "patch" or "minor".');
  }
  let window: ZelavisProjectUpdateWindow | undefined;
  if (input.window !== undefined && input.window !== null) {
    if (!isObjectRecord(input.window)) {
      throw new ZelavisProjectValidationError("Update policy window must be { startHourUtc, endHourUtc }.");
    }
    for (const key of Object.keys(input.window)) {
      if (key !== "startHourUtc" && key !== "endHourUtc") {
        throw new ZelavisProjectValidationError(`Unknown update policy window field "${key}".`);
      }
    }
    const startHourUtc = input.window.startHourUtc;
    const endHourUtc = input.window.endHourUtc;
    if (
      typeof startHourUtc !== "number" || !Number.isInteger(startHourUtc) || startHourUtc < 0 || startHourUtc > 23 ||
      typeof endHourUtc !== "number" || !Number.isInteger(endHourUtc) || endHourUtc < 0 || endHourUtc > 23 ||
      startHourUtc === endHourUtc
    ) {
      throw new ZelavisProjectValidationError("window.startHourUtc and window.endHourUtc must be distinct integers from 0 to 23.");
    }
    window = { startHourUtc, endHourUtc };
  }
  return {
    mode: "auto",
    channel,
    ...(window ? { window } : {}),
    ...(updatedAt ? { updatedAt } : typeof input.updatedAt === "string" ? { updatedAt: input.updatedAt } : {}),
  };
}

const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Whether `targetVersion` is eligible for automatic recipe upgrade from `currentVersion` under `policy` at `nowUtcHour`. */
export function isAutoUpdateEligible(
  currentVersion: string,
  targetVersion: string,
  policy: ZelavisProjectUpdatePolicy | undefined,
  nowUtcHour: number,
): boolean {
  if (!policy || policy.mode !== "auto") return false;
  if (policy.window) {
    const { startHourUtc, endHourUtc } = policy.window;
    const inWindow = startHourUtc < endHourUtc
      ? nowUtcHour >= startHourUtc && nowUtcHour < endHourUtc
      : nowUtcHour >= startHourUtc || nowUtcHour < endHourUtc;
    if (!inWindow) return false;
  }
  const currentMatch = STABLE_SEMVER.exec(currentVersion);
  const targetMatch = STABLE_SEMVER.exec(targetVersion);
  if (!currentMatch || !targetMatch) return false;
  const curMajor = Number(currentMatch[1]), curMinor = Number(currentMatch[2]), curPatch = Number(currentMatch[3]);
  const tgtMajor = Number(targetMatch[1]), tgtMinor = Number(targetMatch[2]), tgtPatch = Number(targetMatch[3]);
  if (tgtMajor !== curMajor) return false;
  if ((policy.channel ?? "patch") === "minor") {
    return tgtMinor > curMinor || (tgtMinor === curMinor && tgtPatch > curPatch);
  }
  return tgtMinor === curMinor && tgtPatch > curPatch;
}

export type ZelavisProjectRecord = {
  /** Derived Edge ingress state, never the Agent's private runtime target. */
  preview?: ZelavisProjectPreview;
  capabilities: ZelavisProjectDriverCapabilities;
  /** Opt-in automatic update policy; defaults to `{ mode: "manual" }` when unset. */
  updatePolicy?: ZelavisProjectUpdatePolicy;
  firecrackerMigration?: FirecrackerMigrationState;
  /** Present when this Project was created as a clone or preview branch of another Project. */
  clone?: ZelavisProjectCloneMetadata;
  /** Whether a newer recipe is available for this Project. Derived on every read for recipe-backed Projects. */
  recipeStatus?: ZelavisProjectRecipeStatus;
  /** Recipe upgrades this Project has been through, oldest first, most recent ten. */
  recipeHistory?: readonly ZelavisProjectRecipeUpgrade[];
  /**
   * Present on a managed app whose bound App still holds data in an earlier layout than the Platform writes.
   * Managed apps migrate this automatically in the background; `autoMigration` reports in-flight or failed state.
   * Derived on every read, never stored.
   */
  dataLayout?: {
    readonly state: "upgradeRequired";
    readonly from: number;
    readonly to: number;
    readonly autoMigration?: {
      readonly state: "running" | "failed";
      readonly error?: string;
    };
  };
  /** Where the Project's standby runs, for a lease-guarded Project that has one. Read from the standby record, never stored with the Project. */
  readonly standby?: ZelavisProjectStandby;
  /** Present only on the response of the upgrade that migrated this Project's data; never stored. */
  dataMigration?: ZelavisProjectDataMigration;
  /** Progress and outcome of an in-flight or recent asynchronous upgrade. Derived on read, never stored. */
  upgrade?: ZelavisProjectUpgradeStatus;
  /**
   * The locked isolation intent compared with the assigned driver, present
   * only when the recipe declares intent. Derived on every read, like
   * `capabilities`, because driver capability can change under a lock.
   */
  isolation?: ZelavisProjectIsolationAssessment;
  desiredState: "running" | "stopped";
  runtime: ZelavisProjectRuntimeState;
  /** Set only while the Project belongs to a node this host is not. */
  placement?: ZelavisProjectPlacementState;
  deletion?: ZelavisProjectDeletionState;
  /** Durable unfinished handover, recovered before another lifecycle action. */
  runtimeUpdate?: ZelavisProjectRuntimeUpdateIntent;
  createdAt: string;
  updatedAt: string;
} & ZelavisProjectDescriptor;

/** The longest a public request waits for a Project whose serving processes are being replaced. */
export const INGRESS_HOLD_LIMIT_MS = 15_000;
/**
 * The longest a public request waits while a Project crosses to a recipe of another layout: its old
 * processes stop, its folders move and the new recipe installs and starts. Longer than a process
 * replacement, because the new recipe's install phase runs inside it.
 */
export const CROSSING_HOLD_LIMIT_MS = 120_000;
/** How long requests already inside a Project are given to finish before a crossing stops its processes. */
const CROSSING_DRAIN_MS = 300;

export interface ZelavisProjectCleanupParticipant {
  /** Stable durable identifier. Renaming it changes persisted resume state. */
  readonly id: string;
  cleanup(project: Readonly<ZelavisProjectRecord>): Promise<void>;
}

export interface ZelavisProjectRuntimeSnapshot {
  readonly readyReplicas?: number;
  readonly replicaNodes?: readonly string[];
  status: Exclude<ZelavisProjectRuntimeStatus, "provisioning">;
  url?: string;
  startedAt?: string;
  stoppedAt?: string;
  error?: string;
}

/** Prepared immutable identities, separate from the persisted Project lock. */
export type ZelavisProjectRuntimeUpdate = {
  readonly previous: RuntimeRelease;
  readonly target: RuntimeRelease;
} & (
  | { readonly mode: "engine"; readonly recipe?: never; readonly host?: never; readonly workload?: never }
  | { readonly mode: "engine"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: never; readonly workload?: never }
  | { readonly mode: "recipe"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: true; readonly workload?: never }
  | { readonly mode: "integration"; readonly recipe: ZelavisProjectRecipeLock; readonly host?: true; readonly workload?: ZelavisProjectRuntimeUpdate }
);

export interface ZelavisProjectRuntimeUpdateIntent {
  readonly id: string;
  readonly startedAt: string;
  readonly execution: ZelavisProjectRuntimeUpdate;
  readonly previous: ZelavisProjectTarget & { readonly recipeHistory?: readonly ZelavisProjectRecipeUpgrade[] };
  readonly target: ZelavisProjectTarget & { readonly recipeHistory?: readonly ZelavisProjectRecipeUpgrade[] };
  readonly error?: string;
}

export interface ZelavisProjectLogEntry {
  timestamp: string;
  stream: "stdout" | "stderr" | "system";
  message: string;
}

/** A value for finishing an application's own setup; see `ProjectSetupValue` in `zelavis/recipe`. */
export interface ZelavisProjectSetupValue {
  readonly id: string;
  readonly label: string;
  readonly secret: boolean;
  readonly value?: string;
}

export interface ZelavisProjectVersions {
  readonly current?: string;
  /** The data layout the Project's database holds now (it can differ from what its locked engine writes after a migration). */
  readonly currentDataFormat?: number;
  /** The layout the Platform's own engine writes, for a Project whose engine follows the Platform. */
  readonly latestDataFormat?: number;
  readonly latest?: string;
  readonly selectable: boolean;
  readonly reason?: string;
  readonly versions: readonly { readonly version: string; readonly status: "available" | "unavailable"; readonly error?: string; readonly nodeVersion?: string; readonly dataFormat?: number }[];
}

/** A lease-guarded Project's standby: a process on another node that follows the writer and takes over when its lease lapses. */
export interface ZelavisProjectStandby {
  readonly nodeId: string;
  readonly status: "dispatched" | "stopped" | "promoted" | "failed";
  readonly error?: string;
}

/**
 * What the manager needs to run a Project's standby and to follow its writer: the node the standby runs on, the lease it
 * is fenced by, and the lease environment each process of the Project is started with.
 */
export interface ZelavisProjectLeaseGuard {
  /** The two nodes a lease-guarded Project is kept on: whichever is not the writer's runs the standby. */
  readonly nodeId: string;
  readonly standbyNodeId: string;
  readonly standbys: ProjectStandbyStore;
  readonly leases: LeaseStore;
  readonly environment: (projectId: string, nodeId: string, role: "writer" | "standby") => Promise<Readonly<Record<string, string>>>;
}

/**
 * How the Gateway reaches a Project the Platform has placed on another node: the node, the committed placement that fences
 * the Agent's acceptance, and a way to send one request there.
 */
export interface ZelavisProjectRemoteRoute {
  readonly nodeId: string;
  readonly placement: ProjectPlacementToken;
  readonly send: (request: {
    readonly method: string;
    readonly path: string;
    readonly gateway: ProjectRouteClaims["gateway"];
    readonly headers: ReadonlyArray<readonly [string, string]>;
    readonly body?: Uint8Array;
  }) => Promise<{ readonly status: number; readonly headers: ReadonlyArray<readonly [string, string]>; readonly body: Uint8Array }>;
}

/** What one start is given beyond the Project and its placement. */
export interface ZelavisProjectStartOptions {
  /** Replace one approved stateless instance at a time behind the live local endpoint. */
  readonly rollingRestart?: boolean;
  /** A verified stateless image transition commits its lock after the last healthy slot. */
  readonly imageUpdate?: {
    readonly previous: ZelavisProjectDescriptor;
    readonly commit: (snapshot: ZelavisProjectRuntimeSnapshot) => Promise<void>;
  };
  /** Complete slot assignment admitted by Fabric. */
  readonly replicaNodes?: readonly string[];
  /** The lease environment (`ZELAVIS_LEASE_*`) this start runs under, from the Platform that signed the dispatch; replaces the driver's own. */
  readonly leaseEnvironment?: Readonly<Record<string, string>>;
  /** The App shard channel environment (`ZELAVIS_APP_SHARDS_*`) this start runs under, from the Platform that signed the dispatch; replaces the driver's own. */
  readonly appShardEnvironment?: Readonly<Record<string, string>>;
}

export interface ZelavisProjectRuntimeDriver {
  readonly name: string;
  /** Runtime families this configured driver can currently execute. */
  readonly runtimeKinds?: readonly ZelavisProjectRuntimeKind[];
  readonly defaultRuntimeKind?: ZelavisProjectRuntimeKind;
  readonly startupConcurrency?: number;
  /** Trusted persistent host custody; never supplied by a Project or HTTP caller. */
  readonly custody?: { readonly ownerSession: string; readonly preserveOnClose: () => boolean };
  /** A qualified local handover for this exact Project, never a stop/start alias. */
  supportsLiveUpdate?(project: Readonly<ZelavisProjectDescriptor>): boolean;
  versions?(project?: Readonly<ZelavisProjectDescriptor>): Promise<ZelavisProjectVersions>;
  /** Resolves only a verified installed engine for direct native Zelavis Projects. */
  resolveVersion?(project: Readonly<ZelavisProjectDescriptor>, version?: string): Promise<{ engineVersion: string } | undefined>;
  prepareUpdate?(previous: ZelavisProjectRecord, candidate: ZelavisProjectRecord, placement?: ProjectPlacementToken): Promise<ZelavisProjectRuntimeUpdate>;
  /**
   * Brings a managed app's bound App across a data-layout change, whether or not its recipe changes: its host is stopped, its
   * data migrated and swapped in, and the host started on the Platform's engine. Undefined when nothing needed migrating.
   */
  migrateData?(project: ZelavisProjectRecord, placement?: ProjectPlacementToken): Promise<ZelavisProjectDataMigration | undefined>;
  /**
   * Does ahead of an upgrade the slow work its data migration and the start after it would otherwise do while the Project's
   * requests are held (verifying the engines they execute), so the hold lasts as long as the switch and no longer.
   * Changes nothing a Project keeps; the migration remains correct without it.
   */
  prepareData?(project: ZelavisProjectRecord): Promise<void>;
  /**
   * Acquires what a candidate recipe needs (its pinned programs) and checks this host can run it, while
   * the Project keeps serving from its current recipe. Used before a cross-layout upgrade takes the
   * Project's processes over, so the moment requests are held lasts only as long as the switch.
   */
  prefetchUpdate?(previous: ZelavisProjectRecord, candidate: ZelavisProjectRecord): Promise<void>;
  applyUpdate?(projectId: string, update: ZelavisProjectRuntimeUpdate,
    commit: (selection: "previous" | "target") => Promise<void>): Promise<ZelavisProjectRuntimeSnapshot>;
  /** `placement` is the Project's current one, for processes recovery starts again; absent when none is held. */
  recoverUpdate?(projectId: string, update: ZelavisProjectRuntimeUpdate, placement?: ProjectPlacementToken): Promise<"previous" | "target">;
  /** Makes a workload update consistent with a selection another authority (the integration host) proved. */
  settleUpdate?(projectId: string, update: ZelavisProjectRuntimeUpdate, selection: "previous" | "target", placement?: ProjectPlacementToken): Promise<void>;
  /** What a person needs to finish the application's own setup; secret values only when `reveal` is set. */
  setupValues?(projectId: string, options: { readonly reveal: boolean }): Promise<readonly ZelavisProjectSetupValue[]>;
  /** Resolves once public requests may reach the Project: while its serving processes are being replaced it waits. */
  ingressReady?(projectId: string): Promise<void>;
  quiesceIngress?(projectId: string): Promise<void>;
  resumeIngress?(projectId: string): Promise<void>;
  gatewayTarget?(project: ZelavisProjectRecord, placement?: ProjectPlacementToken): Promise<string | undefined>;
  /** Reads the address of an already serving private integration without starting it. */
  servingGatewayTarget?(project: ZelavisProjectRecord): Promise<string | undefined>;
  /** Metadata of the exact digest-verified frozen recipe, independent of catalogue summaries. */
  recipeDefinition?(project: Readonly<ZelavisProjectDescriptor>): ZelavisProjectRecipeDefinition | undefined;
  capabilities(
    project: Readonly<ZelavisProjectDescriptor>,
  ): ZelavisProjectDriverCapabilities;
  /** Read-only check before interrupting a serving Project. */
  preflight?(project: ZelavisProjectRecord): Promise<void>;
  prepare(
    project: ZelavisProjectRecord,
    recipe: ZelavisProjectRecipeLock | undefined,
  ): Promise<void>;
  start(
    project: ZelavisProjectRecord,
    placement?: ProjectPlacementToken,
    options?: ZelavisProjectStartOptions,
  ): Promise<ZelavisProjectRuntimeSnapshot>;
  /**
   * Starts the Project as its writer's standby: a process that follows the writer through the Platform and takes the
   * lease over when it lapses. Ready once the process is up (`standby`); it serves the Project only after its promotion.
   */
  startStandby?(
    project: ZelavisProjectRecord,
    placement?: ProjectPlacementToken,
    options?: ZelavisProjectStartOptions,
  ): Promise<ZelavisProjectRuntimeSnapshot>;
  stop(projectId: string): Promise<ZelavisProjectRuntimeSnapshot>;
  /** Destination proof required before taking over an expired owner. */
  fencePrevious?(placement: ProjectPlacementToken): Promise<boolean>;
  /**
   * Takes back Projects this host is still running.
   *
   * Called once by the host while it composes, before anything is reconciled.
   * A driver whose processes die with the Platform has nothing to adopt and
   * omits it; one running behind an Agent that outlived the Platform finds its
   * Projects still serving and takes them over rather than restarting them.
   *
   * Restarting is not a harmless alternative: it drops the connections the
   * Project is currently serving, and for a Project with a persisted port it
   * collides with the copy that is still listening.
   */
  adopt?(): Promise<void>;
  /** Relinquish Agent handles while independently supervised workloads keep serving. */
  detach?(): Promise<void>;
  /**
   * The upgrade this driver prepared is recorded; whatever it kept to be able to go back
   * (an earlier layout's state) can be let go. Best effort: a driver that misses it settles at
   * the next start.
   */
  commitUpgrade?(projectId: string): Promise<ZelavisProjectDataMigration | void>;
  /** Data a migration kept for this Project, and its removal by exact name. */
  retainedData?(projectId: string): Promise<readonly ZelavisProjectRetainedData[]>;
  removeRetainedData?(projectId: string, name: string): Promise<void>;
  /** Restores a managed app's backup run into its stopped Project (`app/files/<name>` and `app/recipe/`). */
  restoreBackup?(
    projectId: string,
    input: { readonly schedule: string; readonly runId: string; readonly recoveryKey?: string },
    placement?: ProjectPlacementToken,
  ): Promise<BackupRun>;
  /** Clones a Project's database, media, and non-secret config into a freshly created isolated target Project. */
  cloneData?(input: {
    readonly source: ZelavisProjectRecord;
    readonly target: ZelavisProjectRecord;
    readonly includeMedia: boolean;
    readonly pauseWorkloads: boolean;
    readonly mask: readonly NormalizedCloneMaskRule[];
  }): Promise<ZelavisProjectCloneSummary>;
  /** The upgrade was not recorded: put the Project's files back as the earlier recipe left them. */
  abandonUpgrade?(projectId: string): Promise<void>;
  status(projectId: string): Promise<ZelavisProjectRuntimeSnapshot>;
  logs(projectId: string): Promise<readonly ZelavisProjectLogEntry[]>;
  destroy(projectId: string): Promise<void>;
  close(): Promise<void>;
  /**
   * Signs a Project Gateway authority envelope for a running runtime.
   *
   * Optional: a driver that cannot authenticate the Platform to its runtime
   * simply omits this, and the Gateway then forwards no authority at all
   * rather than an unauthenticated claim. Returns `undefined` when the Project
   * is not running.
   */
  signGatewayAuthority?(
    projectId: string,
    claims: ZelavisProjectGatewayAuthorityInput,
  ): Promise<string | undefined>;
}

/** Claims the Gateway supplies; the driver adds expiry and nonce when signing. */
export interface ZelavisProjectGatewayAuthorityInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly generation: number;
  readonly runtimeNodeId: string;
  readonly subject: string;
  readonly subjectType: string;
  /** The App Tenant the Platform resolved for this caller. */
  readonly tenantId: string;
  readonly permissions: readonly string[];
  readonly accountAccessDigest?: string;
  /** The caller's network address as the Platform saw it. */
  readonly clientAddress?: string;
}

export type ZelavisProjectCreateInput = {
  name: string;
  id?: string;
  start?: boolean;
  /**
   * Project that will own this one.
   *
   * The owner must already exist: an owned Project whose owner is missing
   * would never be cleaned up, because deletion reaches it through the owner.
   */
  ownerProjectId?: string;
} & (
  | { engineVersion?: string; recipeName?: never; method?: never; softwareVersion?: never }
  | { recipeName: string; engineVersion?: never; method?: string; softwareVersion?: string }
);

export interface ZelavisProjectUpdateInput {
  /** Human-readable label. Project identity and runtime placement do not change. */
  name: string;
}

export interface ZelavisProjectManager {
  readonly runtime: {
    driver: string;
    availableKinds: readonly ZelavisProjectRuntimeKind[];
  };
  /**
   * Projects the Platform owns.
   *
   * Project-owned runtimes — a server frontend, for example — are excluded:
   * they belong to the Project that owns them, not to the Platform, and appear
   * through that Project rather than beside it. Pass `includeOwned` to see the
   * complete set, which is what deletion and reconciliation need.
   */
  list(options?: { includeOwned?: boolean }): Promise<readonly ZelavisProjectRecord[]>;
  /** Projects owned by one Project. */
  listOwned(ownerProjectId: string): Promise<readonly ZelavisProjectRecord[]>;
  get(id: string): Promise<ZelavisProjectRecord | undefined>;
  /**
   * The Project as it is now, without waiting for a lifecycle transition and
   * without persisting what it observes. For routing a request: a live update
   * holds the lifecycle for its whole length, and traffic must keep reaching the
   * serving runtime meanwhile.
   */
  view(id: string): Promise<ZelavisProjectRecord | undefined>;
  /** Run a short trusted store mutation while the Project exists and is not deleting. */
  withLiveProject<A>(id: string, mutate: (project: ZelavisProjectRecord) => Effect.Effect<A, TaggedFailure>): Effect.Effect<A, TaggedFailure>;
  versions(id?: string): Promise<ZelavisProjectVersions>;
  /** Values for the application's own setup (a database address, a generated password). Secrets only with `reveal`. */
  setupValues(id: string, options?: { readonly reveal?: boolean }): Promise<readonly ZelavisProjectSetupValue[]>;
  create(input: ZelavisProjectCreateInput): Promise<ZelavisProjectRecord>;
  /** Clones an existing Project over verified backup/restore with explicit data masking, secret/session exclusion, paused workloads, and optional preview expiry. */
  clone(sourceId: string, input?: ZelavisProjectCloneInput): Promise<ZelavisProjectRecord>;
  /** Deletes expired preview branch Projects through the complete deletion pipeline (or reports them when `dryRun: true`). */
  pruneExpiredPreviews(input?: ZelavisPrunePreviewsInput): Promise<ZelavisPrunePreviewsResult>;
  update(id: string, input: ZelavisProjectUpdateInput): Promise<ZelavisProjectRecord>;
  start(id: string): Promise<ZelavisProjectRecord>;
  /**
   * Settles where a lease-guarded Project is placed against who its writer lease names: when a standby has taken the
   * lease over, the Project's placement moves to its node and the Project starts there under that placement. Idempotent;
   * told of a change by the lease routes and, as a backstop, by every reconciliation. The Platform never orders a promotion.
   */
  followWriterLease(id: string): Promise<void>;
  /**
   * The way to reach the Project when it is placed on another node, from the committed placement: undefined for a Project
   * placed here, or whose node this host cannot send to. The Gateway uses it in place of a runtime URL it does not have.
   */
  remoteRoute?(id: string): Promise<ZelavisProjectRemoteRoute | undefined>;
  stop(id: string): Promise<ZelavisProjectRecord>;
  restart(id: string): Promise<ZelavisProjectRecord>;
  /**
   * Selects a qualified App engine and its matching recipe, or upgrades another
   * Project recipe. Qualified running Apps hand over without changing their
   * ingress address; other Projects must be stopped or failed. Data stays in place.
   */
  /**
   * `restart`: a running Project whose upgrade cannot be done live is stopped first and started
   * again afterwards (it is started again even when the upgrade fails, as the recipe it had).
   * Without it, such an upgrade is refused until the Project is stopped.
   * `async`: validate and start the upgrade in the background, returning immediately with
   * `project.upgrade.state === "running"` so callers can poll `list()` or `get(id)` for progress.
   * `dataLayoutOnly`: for a managed app, migrate only its bound `.zelavis/integration` data layout
   * without changing its recipe.
   */
  upgrade(id: string, input?: { recipeName?: string; engineVersion?: string; restart?: boolean; async?: boolean; dataLayoutOnly?: boolean }): Promise<ZelavisProjectRecord>;
  updatePolicy(id: string): Promise<ZelavisProjectUpdatePolicy>;
  firecrackerMigration(id: string): Promise<{ available: boolean; migration?: FirecrackerMigrationState }>;
  setFirecrackerMigration(id: string, policy: FirecrackerMigrationPolicy): Promise<FirecrackerMigrationState>;
  observeProjectTraffic?(id: string): void;
  setUpdatePolicy(id: string, input: ZelavisProjectUpdatePolicy): Promise<ZelavisProjectUpdatePolicy>;
  switchVersion(id: string, version: string): Promise<ZelavisProjectRecord>;
  /** Data an upgrade's migration kept beside this Project's live data. */
  retainedData(id: string): Promise<readonly ZelavisProjectRetainedData[]>;
  /** Removes one retained directory by the exact name `retainedData` gave. Irreversible. */
  removeRetainedData(id: string, name: string): Promise<void>;
  /**
   * Restores a managed app's backup run into its Project as one operation: stops the Project if it is running,
   * puts `app/files/<name>` back while stopped, loads `app/recipe/` through the recipe's `restore` phase, and
   * starts the Project again if it was running.
   */
  restoreBackup(
    id: string,
    input: { readonly schedule: string; readonly runId: string; readonly recoveryKey?: string },
  ): Promise<BackupRun>;
  logs(id: string): Promise<readonly ZelavisProjectLogEntry[]>;
  remove(id: string): Promise<boolean>;
  /** See `ZelavisProjectRuntimeDriver.signGatewayAuthority`. */
  gatewayTarget?(projectId: string): Promise<string | undefined>;
  /** Resolves when public requests may reach the Project: it waits (at most {@link INGRESS_HOLD_LIMIT_MS}) while the Project's serving processes are replaced. */
  ingressReady?(projectId: string): Promise<void>;
  /** The installed recipes changed: the next read labels Projects from the registry as it is now. */
  recipesChanged?(): Promise<void>;
  signGatewayAuthority(
    projectId: string,
    claims: ZelavisProjectGatewayAuthorityInput,
  ): Promise<string | undefined>;
  reconcile(): Promise<void>;
  close(): Promise<void>;
}

export class ZelavisProjectValidationError extends Error {
  readonly _tag = "ZelavisProjectValidationError" as const;
  constructor(message: string) {
    super(message);
    this.name = "ZelavisProjectValidationError";
  }
}

export class ZelavisProjectConflictError extends Error {
  readonly _tag = "ZelavisProjectConflictError" as const;
  constructor(message: string) {
    super(message);
    this.name = "ZelavisProjectConflictError";
  }
}

export class ZelavisProjectNotFoundError extends Error {
  readonly _tag = "ZelavisProjectNotFoundError" as const;
  constructor(message: string) {
    super(message);
    this.name = "ZelavisProjectNotFoundError";
  }
}

/**
 * A recipe's required isolation cannot be proven by the assigned driver.
 *
 * A conflict with server policy rather than bad input: the same request can
 * succeed once an administrator makes a qualifying driver available.
 */
export class ZelavisProjectIsolationError extends ZelavisProjectConflictError {
  readonly assessment: ZelavisProjectIsolationAssessment;

  constructor(projectLabel: string, assessment: ZelavisProjectIsolationAssessment) {
    const unmet = assessment.shortfalls
      .filter((shortfall) => shortfall.enforcement === "required")
      .map((shortfall) => `${shortfall.requirement} (needs ${shortfall.expected}, driver has ${shortfall.actual})`);
    super(
      `${projectLabel} requires isolation its assigned driver does not provide: ${unmet.join(", ")}. Zelavis refuses rather than running it with weaker isolation.`,
    );
    this.name = "ZelavisProjectIsolationError";
    this.assessment = assessment;
  }
}

/** A caller-actionable failure while preparing or running a Project runtime. */
export class ZelavisProjectRuntimeError extends Error {
  readonly _tag = "ZelavisProjectRuntimeError" as const;
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ZelavisProjectRuntimeError";
  }
}

export class ZelavisProjectDeletionError extends Error {
  readonly _tag = "ZelavisProjectDeletionError" as const;
  readonly projectId: string;
  readonly participantId: string;

  constructor(input: {
    projectId: string;
    participantId: string;
    cause: unknown;
  }) {
    const causeMessage =
      input.cause instanceof Error ? input.cause.message : String(input.cause);
    super(
      `Project "${input.projectId}" deletion failed during "${input.participantId}": ${causeMessage}`,
      { cause: input.cause },
    );
    this.name = "ZelavisProjectDeletionError";
    this.projectId = input.projectId;
    this.participantId = input.participantId;
  }
}

const PROJECTS_NAMESPACE = "projects";
const DEFAULT_STARTUP_CONCURRENCY = 1;
const DEFAULT_RUNTIME_KIND: ZelavisProjectRuntimeKind = "native";
const OWNED_PROJECTS_CLEANUP_PARTICIPANT = "owned-projects";
const RUNTIME_DATA_CLEANUP_PARTICIPANT = "runtime-data";

function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_STARTUP_CONCURRENCY;
  }

  return Math.max(1, Math.floor(value));
}

function mapWithConcurrency<TValue, TResult>(values: readonly TValue[], concurrency: number, map: (value: TValue, index: number) => Effect.Effect<TResult, TaggedFailure>): Effect.Effect<TResult[], TaggedFailure> {
    return Effect.forEach(values, map, { concurrency });
}

/** Longest accepted raw Project identifier before normalization. */
const MAX_PROJECT_ID_INPUT_LENGTH = 256;

export function isCanonicalProjectId(id: string): boolean {
  return id.length <= MAX_PROJECT_ID_INPUT_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id);
}

function normalizeProjectId(value: string): string {
  if (value.length > MAX_PROJECT_ID_INPUT_LENGTH) {
    throw new ZelavisProjectValidationError(
      `Project id must not exceed ${MAX_PROJECT_ID_INPUT_LENGTH} characters.`,
    );
  }

  const slug = value
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");

  // Trim separators by scanning rather than with `/^-+|-+$/`: that alternation
  // backtracks quadratically on a long run of separators, and this value comes
  // from request input.
  let start = 0;
  let end = slug.length;
  while (start < end && slug.charCodeAt(start) === 45) start += 1;
  while (end > start && slug.charCodeAt(end - 1) === 45) end -= 1;
  const normalized = slug.slice(start, end);

  if (!normalized) {
    throw new ZelavisProjectValidationError(
      "Project id must contain at least one letter or number.",
    );
  }

  return normalized;
}

function normalizeProjectName(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new ZelavisProjectValidationError("Project name is required.");
  }
  return normalized;
}

function normalizeCleanupParticipantId(value: string): string {
  const normalized = value.trim();
  if (!/^[a-z][a-z0-9-]*$/.test(normalized)) {
    throw new ZelavisProjectValidationError(
      "Project cleanup participant IDs must use lowercase letters, numbers, and hyphens.",
    );
  }
  return normalized;
}

function readStoredDeletionState(
  rawProject: Record<string, unknown>,
): ZelavisProjectDeletionState | undefined {
  const raw = rawProject.deletion;
  if (raw === undefined) return undefined;
  if (!isObjectRecord(raw)) {
    throw new ZelavisProjectValidationError(
      "Stored project deletion state is invalid.",
    );
  }
  if (
    (raw.status !== "running" && raw.status !== "failed") ||
    typeof raw.startedAt !== "string" ||
    typeof raw.updatedAt !== "string" ||
    !Array.isArray(raw.participants) ||
    !raw.participants.every((value) => typeof value === "string") ||
    !Array.isArray(raw.completedParticipants) ||
    !raw.completedParticipants.every((value) => typeof value === "string") ||
    (raw.currentParticipant !== undefined &&
      typeof raw.currentParticipant !== "string") ||
    (raw.error !== undefined && typeof raw.error !== "string")
  ) {
    throw new ZelavisProjectValidationError(
      "Stored project deletion state is invalid.",
    );
  }
  return {
    status: raw.status,
    startedAt: raw.startedAt,
    updatedAt: raw.updatedAt,
    participants: [...raw.participants],
    completedParticipants: [...raw.completedParticipants],
    ...(raw.currentParticipant
      ? { currentParticipant: raw.currentParticipant }
      : {}),
    ...(raw.error ? { error: raw.error } : {}),
  };
}

function toStoreValue(project: ZelavisProjectRecord): ZelavisSystemStoreValue {
  return JSON.parse(JSON.stringify(project)) as ZelavisSystemStoreValue;
}

function parseStoredProject(value: ZelavisSystemStoreValue): ZelavisProjectRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ZelavisProjectValidationError("Stored project record is invalid.");
  }

  return JSON.parse(JSON.stringify(value)) as ZelavisProjectRecord;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function applySnapshot(
  project: ZelavisProjectRecord,
  snapshot: ZelavisProjectRuntimeSnapshot,
): ZelavisProjectRecord {
  return {
    ...project,
    ...(snapshot.status === "running" && (project.isolationMode === "microvm" || (project.isolationMode === "hardened-os" && !project.recipe?.install?.httpModule) || project.recipe?.install?.persistent) ? { storageReady: true as const } : {}),
    runtime: {
      driver: project.runtime.driver,
      ...snapshot,
    },
    updatedAt: new Date().toISOString(),
  };
}

function projectKindFromRecipe(recipeName: string): ZelavisProjectKind {
  const kind = recipeName
    .replace(/^@/, "")
    .replace(/^zelavis\//, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "generic";
  if (kind === "zelavis") {
    throw new ZelavisProjectValidationError(
      `Project recipe "${recipeName}" collides with the reserved native "zelavis" Project kind.`,
    );
  }
  return kind;
}

function recipeTitleFromService(
  service: Readonly<ZelavisRuntimeService<any> & { marketplace?: { title?: string } }>,
) {
  return service.marketplace?.title ?? service.menu?.title ?? service.name;
}

function recipeLockFromRegistryEntry(
  entry: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>,
): ZelavisProjectRecipeLock {
  if (!entry.service.version) {
    throw new ZelavisProjectValidationError(
      `Project recipe "${entry.service.name}" must declare an exact version.`,
    );
  }

  return {
    name: entry.service.name,
    title: recipeTitleFromService(entry.service),
    version: entry.service.version,
    specifier: entry.specifier ?? entry.service.name,
    runtimeKinds: normalizeRecipeRuntimeKinds(entry.service.project?.runtimeKinds),
    ...(entry.service.project?.hostPackages ? { hostPackages: normalizeProjectHostPackages(entry.service.project.hostPackages) } : {}),
    ...isolationIntentField(
      entry.service.project?.isolation,
      `Project recipe "${entry.service.name}"`,
    ),
    ...managedField(entry.service.project?.managed, `Project recipe "${entry.service.name}"`),
  };
}

function managedField(
  value: unknown,
  label: string,
): { managed?: ZelavisProjectManagedDefinition } {
  try {
    const managed = normalizeProjectManaged(value);
    return managed ? { managed } : {};
  } catch (error) {
    throw new ZelavisProjectValidationError(
      `${label} declares invalid managed metadata: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isolationIntentField(
  value: unknown,
  label: string,
): { isolation?: ZelavisProjectIsolationIntent } {
  try {
    const isolation = normalizeProjectIsolationIntent(value);
    return isolation ? { isolation } : {};
  } catch (error) {
    throw new ZelavisProjectValidationError(
      `${label} declares invalid isolation intent: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function normalizeRuntimeKind(value: unknown): ZelavisProjectRuntimeKind {
  if (
    typeof value === "string" &&
    value.length <= 64 &&
    /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)
  ) {
    return value;
  }
  throw new ZelavisProjectValidationError(
    "Project runtime kind must be a lowercase driver slug of at most 64 characters.",
  );
}

const FIRECRACKER_TRAFFIC_NAMESPACE = "project-firecracker-traffic";
const OBSERVATION_GAP_MS = 60_000;
const FIRECRACKER_CUTOVER_RESERVE_MS = 15 * 60_000;
function hasPendingFirecrackerMigration(value: FirecrackerMigrationState | undefined): boolean {
    return value?.status === "preparing" || value?.status === "transferring" || value?.status === "recovering";
}
function readMigrationState(input: unknown): FirecrackerMigrationState {
    if (!isObjectRecord(input) || (input.status !== "disabled" && input.status !== "watching" && input.status !== "preparing" && input.status !== "transferring" &&
        input.status !== "recovering" && input.status !== "failed" && input.status !== "migrated") ||
        typeof input.updatedAt !== "string" || !Number.isFinite(Date.parse(input.updatedAt)) ||
        typeof input.revision !== "string" || !/^[a-f0-9]{32}$/.test(input.revision) ||
        (input.attempt !== undefined && (typeof input.attempt !== "string" || !/^[a-f0-9]{32}$/.test(input.attempt))) ||
        (input.error !== undefined && typeof input.error !== "string")) {
        throw new ZelavisProjectValidationError("Malformed persisted Firecracker migration state.");
    }
    const state: FirecrackerMigrationState = { revision: input.revision, policy: normalizeFirecrackerMigrationPolicy(input.policy), status: input.status, updatedAt: input.updatedAt,
        ...(input.attempt ? { attempt: input.attempt } : {}), ...(input.error ? { error: input.error } : {}) };
    if (hasPendingFirecrackerMigration(state) && !state.attempt) throw new ZelavisProjectValidationError("Firecracker migration has no durable attempt identifier.");
    return state;
}

function normalizeRecipeRuntimeKinds(
  values: readonly ZelavisProjectRuntimeKind[] | undefined,
): readonly ZelavisProjectRuntimeKind[] {
  const normalized = [...new Set((values ?? [DEFAULT_RUNTIME_KIND]).map(normalizeRuntimeKind))];
  if (normalized.length === 0) {
    throw new ZelavisProjectValidationError(
      "A Project recipe must support at least one Project runtime kind.",
    );
  }
  return Object.freeze(normalized);
}

const INSTALL_ID = /^[a-z][a-z0-9-]{0,63}$/;
const INSTALL_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/;

function readInstallLock(value: unknown): ZelavisProjectInstallLock {
  const fail = () => new ZelavisProjectValidationError("Stored Project install lock is malformed.");
  if (!isObjectRecord(value)) throw fail();
  const { method, driver, requires, software, image, httpPort, persistent, outbound, replicas, maxReplicas, connectionsPerReplica, requestsPerSecondPerReplica, httpModule, ...extra } = value;
  if (Object.keys(extra).length > 0 || typeof method !== "string" || !INSTALL_ID.test(method) ||
      (driver !== "js" && driver !== "oci") || typeof software !== "string" || software.length > 64 || !INSTALL_VERSION.test(software) ||
      !Array.isArray(requires) || requires.length > 32 || requires.some((name) => typeof name !== "string" || !INSTALL_ID.test(name))) {
    throw fail();
  }
  const lock = { method, driver, requires: Object.freeze([...requires] as string[]), software } as const;
  if ((replicas !== undefined && (typeof replicas !== "number" || !Number.isInteger(replicas) || replicas < 1 || replicas > FABRIC_MAX_REPLICAS)) ||
      (maxReplicas !== undefined && (typeof maxReplicas !== "number" || !Number.isInteger(maxReplicas) ||
        maxReplicas < (replicas ?? 1) || maxReplicas > FABRIC_MAX_REPLICAS)) ||
      (requestsPerSecondPerReplica !== undefined && (typeof requestsPerSecondPerReplica !== "number" ||
        !Number.isInteger(requestsPerSecondPerReplica) || requestsPerSecondPerReplica < 1 ||
        requestsPerSecondPerReplica > 1000000 || !maxReplicas)) ||
      (connectionsPerReplica !== undefined && (typeof connectionsPerReplica !== "number" || !Number.isInteger(connectionsPerReplica) ||
        connectionsPerReplica < 1 || connectionsPerReplica > 4096 || !maxReplicas))) throw fail();
  const pool = { ...(replicas ? { replicas } : {}), ...(maxReplicas ? { maxReplicas } : {}),
    ...(requestsPerSecondPerReplica ? { requestsPerSecondPerReplica } : {}),
    ...(connectionsPerReplica ? { connectionsPerReplica } : {}) };
  if (driver === "oci") {
    if (httpModule !== undefined || typeof image !== "string" || image.length > 512 || !/^[a-z0-9]+(?:[a-z0-9._:/-]*[a-z0-9])?@sha256:[a-f0-9]{64}$/.test(image) ||
        typeof httpPort !== "number" || !Number.isInteger(httpPort) || httpPort < 1024 || httpPort > 65535 ||
        (persistent !== undefined && typeof persistent !== "boolean") || (outbound !== undefined && typeof outbound !== "boolean") ||
        (persistent && (maxReplicas || (replicas ?? 1) > 1))) throw fail();
    return Object.freeze({ ...lock, ...pool, image, httpPort, ...(persistent ? { persistent } : {}), ...(outbound ? { outbound } : {}) });
  }
  if (image !== undefined || httpPort !== undefined || persistent !== undefined || outbound !== undefined) throw fail();
  if (httpModule !== undefined) {
    if (typeof httpModule !== "string" || !/^[a-f0-9]{64}$/.test(httpModule)) throw fail();
    return Object.freeze({ ...lock, ...pool, httpModule });
  }
  if (replicas || maxReplicas) throw fail();
  return Object.freeze(lock);
}

function readStoredRecipeLock(rawProject: Record<string, unknown>): ZelavisProjectRecipeLock {
  const rawRecipe = rawProject.recipe;
  if (!isObjectRecord(rawRecipe)) {
    throw new ZelavisProjectValidationError(
      "Stored project record is missing its Project recipe lock.",
    );
  }

  const fields = ["name", "title", "version", "specifier"] as const;
  for (const field of fields) {
    if (typeof rawRecipe[field] !== "string" || rawRecipe[field].trim().length === 0) {
      throw new ZelavisProjectValidationError(
        `Stored Project recipe ${field} must be a non-empty string.`,
      );
    }
  }

  return {
    name: rawRecipe.name as string,
    title: rawRecipe.title as string,
    version: rawRecipe.version as string,
    specifier: rawRecipe.specifier as string,
    runtimeKinds: normalizeRecipeRuntimeKinds(
      Array.isArray(rawRecipe.runtimeKinds)
        ? rawRecipe.runtimeKinds as ZelavisProjectRuntimeKind[]
        : undefined,
    ),
    ...isolationIntentField(rawRecipe.isolation, "Stored Project recipe lock"),
    ...managedField(rawRecipe.managed, "Stored Project recipe lock"),
    ...(rawRecipe.install !== undefined ? { install: readInstallLock(rawRecipe.install) } : {}),
    ...(rawRecipe.hostPackages !== undefined ? { hostPackages: normalizeProjectHostPackages(rawRecipe.hostPackages) } : {}),
    ...(rawRecipe.artifact !== undefined ? { artifact: (() => {
      if (!isObjectRecord(rawRecipe.artifact) || typeof rawRecipe.artifact.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(rawRecipe.artifact.digest)) throw new ZelavisProjectValidationError("Stored recipe artifact requires its exact content digest.");
      return { digest: rawRecipe.artifact.digest };
    })() } : {}),
  };
}

/**
 * What reconciliation needs from Fabric to honour placement groups.
 *
 * Deliberately narrow. Reconciliation does not schedule: the local runtime
 * driver runs every Project on this host, so an assigned node is not something
 * it can act on. What it can do is refuse to start a Project whose placement
 * group cannot be satisfied, which is the part that would otherwise be silently
 * violated.
 */
export interface ZelavisProjectPlacementAuthority {
  planProjectPlacements(
    requests: readonly FabricProjectPlacementRequest[],
  ): Promise<FabricPlacementPlan>;
}

/**
 * Runs a Project on a node this host is not.
 *
 * Placement is only authoritative if a Project placed elsewhere actually goes
 * elsewhere. Without a dispatcher, a Project the planner assigned to another
 * node is left stopped and says so — which is a worse outcome than running it,
 * and the correct one: running it here would silently contradict the placement
 * the Fabric decided, and two hosts each deciding that would run it twice.
 */
export interface ZelavisProjectDispatcher {
  /** The node whose work this host executes itself. */
  readonly localNodeId: string;
  /**
   * Hands a Project's start to the node that owns it.
   *
   * Optional: an installation that knows its node id but has no way to reach
   * the others still gets the refusal above, which is the part that keeps
   * placement honest. Implementing this is the Agent execution path.
   */
  dispatchStart?(request: {
    readonly projectId: string;
    readonly nodeId: string;
  }): Promise<void>;
  /** Signs one short-lived, destination-bound start or stop attempt. */
  authorizeDispatch?(request: {
    readonly action: "start" | "stop";
    readonly placement: ProjectPlacementToken;
    /** The lease environment the started process gets; signed with the authority. */
    readonly lease?: Readonly<Record<string, string>>;
    /** The App shard channel environment the started process gets; signed with the authority. */
    readonly appShards?: Readonly<Record<string, string>>;
  }): Promise<string>;
  /**
   * Runs the Project on `nodeId` as its writer's standby: prepared there from this host's snapshot, then started as a
   * process that holds no placement (the writer lease fences it). `epoch` is the writer's placement epoch, for the record.
   */
  dispatchStandbyFenced?(request: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly ownerSession: string;
    readonly epoch: number;
    readonly lease: Readonly<Record<string, string>>;
  }): Promise<void>;
  /**
   * Sends one request to the Project the Platform has placed on `nodeId` and answers what it answered: the Agent verifies the
   * signed authority against its committed placement and forwards to the Project on its own loopback, signing the Project's
   * Gateway envelope itself from the claims.
   */
  dispatchRoute?(request: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly placement: ProjectPlacementToken;
    readonly method: string;
    readonly path: string;
    readonly gateway: ProjectRouteClaims["gateway"];
    readonly headers: ReadonlyArray<readonly [string, string]>;
    readonly body?: Uint8Array;
  }): Promise<{ readonly status: number; readonly headers: ReadonlyArray<readonly [string, string]>; readonly body: Uint8Array }>;
  dispatchStandbyStopFenced?(request: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly ownerSession: string;
    readonly epoch: number;
  }): Promise<void>;
  /** Publishes a signed committed lease to the destination Agent. */
  dispatchLeaseFenced?(placement: ProjectPlacementRecord): Promise<void>;
  /** Issues a short-lived peer directory for this Project and epoch. */
  cacheDirectory?(projectId: string, epoch: number): Promise<import("./core/agent/query-cache.js").CacheDirectory | undefined>;
  /** Delivers a signed App shard grant (state at an epoch) to the Agent that hosts the shard's storage. */
  deliverAppShardGrant?(request: {
    readonly nodeId: string;
    readonly projectId: string;
    readonly incarnation: string;
    readonly shardId: string;
    readonly epoch: number;
    readonly state: "preparing" | "committed" | "released";
    readonly durability: "crash" | "power";
    readonly engine?: import("./core/agent/app-shard-grant.js").AppShardEngine;
  }): Promise<{ readonly state: string; readonly epoch: number }>;
  /** Signs a short-lived bearer for KV calls on one remote shard at one epoch; contacts no Agent. */
  authorizeAppShardAccess?(request: {
    readonly nodeId: string;
    readonly projectId: string;
    readonly incarnation: string;
    readonly shardId: string;
    readonly epoch: number;
  }): Promise<{
    readonly token: string;
    readonly expiresAt: number;
    readonly destination: { readonly url: string; readonly caPem: string; readonly agentId: string };
  }>;
  /** Remote Agent transport that validates committed placement at execution. */
  dispatchStartFenced?(request: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly placement: ProjectPlacementToken;
    readonly authority: string;
  }): Promise<void>;
  dispatchStopFenced?(request: {
    readonly projectId: string;
    readonly nodeId: string;
    readonly placement: ProjectPlacementToken;
    readonly authority: string;
  }): Promise<void>;
}

/**
 * Placement failures that reconciliation acts on.
 *
 * Only ownership. A Project reported unplaced for capacity or node eligibility
 * is a scheduling answer, and this host does not schedule — treating it as a
 * refusal would stop Projects from starting on a single-node installation that
 * models no capacity at all. An ownership failure is different: it says the
 * group is unsatisfiable no matter which node runs it.
 */
const BLOCKING_PLACEMENT_REASONS = new Set(["owner-unplaced", "owner-cycle"]);
/** How old a registry reading may be when it only labels listed Projects. */
const RECIPE_LABEL_MAX_AGE_MS = 5_000;
/** The first wait after an automatic start fails; each further failure doubles it, up to the maximum. */
const START_BACKOFF_BASE_MS = 15_000;
const START_BACKOFF_MAX_MS = 60 * 60_000;

export interface ZelavisProjectManagerOptions {
    store: ZelavisSystemStore;
    /**
     * The recipes Projects are created from. A host whose registry changes while it runs (a recipe installed
     * from the Marketplace) passes a reader, consulted when a Project is listed, read, created or upgraded.
     */
    projectRecipes:
        | readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]
        | (() => Promise<readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[]>);
    runtime: ZelavisProjectRuntimeDriver;
    /**
     * Brings an app recipe to the newest version the marketplace lists before a Project is created from it or
     * upgraded to it, acquiring it when it is only listed or installed at an older version. A recipe is never
     * run from its installed copy (each Project freezes its own), so this only decides what the Project gets.
     */
    acquireRecipe?: (name: string) => Promise<boolean>;
    /** The newest version the marketplace lists for a recipe, which is what an upgrade would bring. */
    listedRecipeVersion?: (name: string) => string | undefined;
    /**
     * What this host can do for a recipe's install methods. Absent on a host that cannot prove
     * any, where a recipe with install methods is refused rather than guessed at.
     */
    installHost?: () => Promise<ZelavisProjectInstallHost>;
    dockerEnabled?: () => Promise<boolean>;
    /**
     * Told on every reconciliation how many replicas Fabric could not place for lack of
     * capacity (zero when none). Only reported where placement is authoritative, because a
     * host that models no capacity reports shortfalls that are not real. The answer is
     * ignored: whether to add capacity is not this manager's decision.
     */
    capacityShortfall?: (unplaced: number) => Promise<unknown>;
    sampleReplicaLoad?: (id: string) => number | undefined;
    remoteHttpReplicas?: boolean;
    isolationCapabilities?: (runtimeKind: ZelavisProjectRuntimeKind, isolationMode?: string) => ZelavisIsolationCapabilities | undefined;
    resolveRuntimeIsolationMode?: (
      target: { readonly kind: "zelavis"; readonly recipe?: never } | { readonly kind: "recipe"; readonly recipe: ZelavisProjectRecipeLock },
      engineVersion?: string,
      ownerProjectId?: string,
    ) => Promise<string | undefined>;
    /** Coordinates the durable assignment claim with isolation policy changes. */
    isolationPolicyPermit?: Semaphore.Semaphore;
    firecrackerMigration?: FirecrackerMigrationHost;
    cleanupParticipants?: readonly ZelavisProjectCleanupParticipant[];
    /** Platform ingress follows durable lifecycle changes without altering recipe locks. */
    synchronizeIngress?: (project: Readonly<ZelavisProjectRecord>) => Promise<ZelavisProjectPreview | undefined>;
    /**
     * Resolved lazily because Fabric is composed after the Project manager, and
     * absent on a host with no Fabric — which reconciles exactly as it did
     * before.
     */
    placement?: () => ZelavisProjectPlacementAuthority | undefined;
    /** Durable Platform ownership. When set, plans alone never authorize start. */
    authoritativePlacement?: ProjectPlacementAuthority;
    /**
     * Which node this host is, and how to reach the others.
     *
     * Resolved lazily for the same reason as `placement`. Absent on a host that
     * models no nodes at all, which starts everything locally exactly as before.
     */
    dispatch?: () => ZelavisProjectDispatcher | undefined;
    /** Lease-guarding of the Projects this host starts (`ZELAVIS_PROJECT_LEASES_*`); absent when none is configured. */
    leaseGuard?: ZelavisProjectLeaseGuard;
    /** The App shard channel environment (`ZELAVIS_APP_SHARDS_*`) a remotely started writer is given, signed into its dispatch. */
    appShardEnvironment?: (projectId: string, nodeId: string, epoch: number) => Promise<Readonly<Record<string, string>>>;
    /**
     * Whether to reconcile as soon as the manager exists.
     *
     * A host that supplies `placement` must set this false and reconcile once
     * composition finishes. Reconciliation runs once per manager, so a startup
     * pass that fires before Fabric exists is not a late arrival — it is the only
     * pass, and it would enforce nothing.
     */
    autoReconcile?: boolean;
    /** Clock source for evaluating automatic update maintenance windows during reconciliation. */
    now?: () => Date;
}

const makeProjectManager = Effect.fn("Projects.make")(function* (options: ZelavisProjectManagerOptions): Effect.fn.Return<ZelavisProjectManager, TaggedFailure> {
    let closing = false;
    const lifecycleScope = Scope.makeUnsafe("parallel");
    const { projectRecipes, runtime } = options;
    const store = effectOperations(options.store);
    const runtimeEffects = effectOperations(runtime, ["capabilities", "supportsLiveUpdate"]);
    /**
     * Whether upgrading to `engineVersion` (the newest installed engine when omitted) changes the data layout the Project's
     * database holds. Such an upgrade is never live: the Project is stopped, its data is migrated while nothing writes it, and
     * the driver swaps the migrated data in.
     */
    const changesDataLayout = Effect.fn("Projects.changesDataLayout")(function* (project: ZelavisProjectRecord, engineVersion?: string) {
        const listVersions = runtimeEffects.versions;
        const versions = listVersions === undefined ? undefined : yield* Effect.orElseSucceed(listVersions(project), () => undefined);
        if (!versions?.selectable || versions.currentDataFormat === undefined) return false;
        const target = versions.versions.find((entry) => entry.version === (engineVersion ?? versions.latest));
        return target?.dataFormat !== undefined && target.dataFormat !== versions.currentDataFormat;
    });
    const availableRuntimeKinds = normalizeRecipeRuntimeKinds(runtime.runtimeKinds);
    const defaultRuntimeKind = yield* evaluate(() => normalizeRuntimeKind(runtime.defaultRuntimeKind ?? availableRuntimeKinds[0] ?? DEFAULT_RUNTIME_KIND));
    if (!availableRuntimeKinds.includes(defaultRuntimeKind)) {
        return yield* Effect.fail(new ZelavisProjectValidationError(`Default Project runtime kind "${defaultRuntimeKind}" is not available from driver "${runtime.name}".`));
    }
    const startupConcurrency = normalizeConcurrency(runtime.startupConcurrency);
    const placementSession = runtime.custody?.ownerSession ?? crypto.randomUUID();
    const httpLeaseMs = options.authoritativePlacement?.replicatedHttpLeaseMs;
    const replicatedHttp = httpLeaseMs !== undefined;
    const placementLeaseMs = httpLeaseMs ?? 60000;
    const localPlacementNodeId = options.dispatch?.()?.localNodeId ?? "local";
    const ownedPlacements = new Map<string, ProjectPlacementToken>();
    function assessIsolation(descriptor: Readonly<ZelavisProjectDescriptor>): ZelavisProjectIsolationAssessment | undefined {
        if (!descriptor.recipe) return undefined;
        const intent = descriptor.recipe.isolation;
        if (!intent) return undefined;
        const capabilities = options.isolationCapabilities?.(descriptor.runtimeKind, descriptor.isolationMode);
        return assessProjectIsolation(intent, descriptor.runtimeKind, capabilities && descriptor.recipe.install?.outbound
            ? { ...capabilities, networkIsolation: "unavailable" } : capabilities);
    }
    const selectRuntimeAssignment = Effect.fn("Projects.selectRuntimeAssignment")(function* (
        target: { readonly kind: "zelavis"; readonly recipe?: never } | { readonly kind: "recipe"; readonly recipe: ZelavisProjectRecipeLock },
        defaultKind: ZelavisProjectRuntimeKind,
        engineVersion?: string,
        ownerProjectId?: string,
    ) {
        const recipe = target.kind === "recipe" ? target.recipe : undefined;
        if (recipe && !recipe.runtimeKinds.includes(defaultKind)) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${recipe.name}" does not support the "${defaultKind}" runtime. Supported runtimes: ${recipe.runtimeKinds.join(", ")}.`));
        }
        if (!availableRuntimeKinds.includes(defaultKind)) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Project runtime "${defaultKind}" is not available on this Zelavis server. Available runtimes: ${availableRuntimeKinds.join(", ")}.`));
        }
        if (recipe?.install?.driver === "oci" && !options.resolveRuntimeIsolationMode) {
            return yield* Effect.fail(new ZelavisProjectConflictError("Docker image execution is unavailable."));
        }
        const mode = options.resolveRuntimeIsolationMode
            ? yield* integration(() => options.resolveRuntimeIsolationMode!(target, engineVersion, ownerProjectId)).pipe(
                Effect.mapError(failure => {
                    const error = unwrapFailure(failure);
                    return error instanceof ZelavisProjectConflictError ? error : new ZelavisProjectConflictError(error instanceof Error ? error.message : "Project isolation is unavailable.");
                }))
            : "process";
        if (!isProjectIsolationMode(mode) || (recipe?.install?.httpModule && mode !== "hardened-os") || (mode === "container") !== (recipe?.install?.driver === "oci")) {
            return yield* Effect.fail(new ZelavisProjectConflictError("Missing or incompatible isolation assignment."));
        }
        const assignment = { runtimeKind: defaultKind, isolationMode: mode };
        const capabilities = options.isolationCapabilities?.(defaultKind, mode);
        const assessment = recipe?.isolation && assessProjectIsolation(recipe.isolation, defaultKind, capabilities && recipe.install?.outbound
            ? { ...capabilities, networkIsolation: "unavailable" } : capabilities);
        if (assessment && !assessment.satisfied) return yield* Effect.fail(new ZelavisProjectIsolationError(`Project recipe "${recipe.name}"`, assessment));
        return assignment;
    });
    /**
     * The install method and software version a new Project locks. Chosen once, from what this
     * host can do, and never again: a later start checks the lock and refuses, it does not pick.
     */
    const selectInstall = Effect.fn("Projects.selectInstall")(function* (
        entry: Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>,
        requested: { method?: string | undefined; softwareVersion?: string | undefined },
    ) {
        const manifest = entry.service.project?.install;
        if (!manifest) {
            if (requested.method !== undefined || requested.softwareVersion !== undefined) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${entry.service.name}" has no install method or software version to choose.`));
            }
            return undefined;
        }
        if (!options.installHost) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${entry.service.name}" installs through methods this host cannot prove it supports.`));
        }
        const host = yield* integration(() => options.installHost!());
        const docker = !options.dockerEnabled || (yield* integration(options.dockerEnabled));
        return yield* evaluate((): ZelavisProjectInstallLock => {
            try {
                const method = selectRecipeMethod(manifest, {
                    drivers: docker ? host.drivers : host.drivers.filter(item => item !== "oci"),
                    requirements: docker ? host.requirements : host.requirements.filter(item => item !== "docker"),
                    ...(requested.method === undefined ? {} : { method: requested.method }),
                });
                const software = selectRecipeSoftware(manifest, requested.softwareVersion);
                return readInstallLock({ method: method.id, driver: method.driver, requires: [...method.requires], software: software.version,
                    replicas: method.replicas, maxReplicas: method.maxReplicas, connectionsPerReplica: method.connectionsPerReplica,
                    requestsPerSecondPerReplica: method.requestsPerSecondPerReplica,
                    ...(method.driver === "oci" ? { image: method.image, httpPort: method.httpPort ?? 8080,
                      persistent: method.persistent, outbound: method.outbound } : { httpModule: method.httpModule }) });
            } catch (error) {
                throw new ZelavisProjectValidationError(error instanceof Error ? error.message : String(error));
            }
        });
    });
    /** The refusal for a Project whose locked install method this host can no longer run. */
    const installRefusal = Effect.fn("Projects.installRefusal")(function* (project: Readonly<ZelavisProjectDescriptor>) {
        if (!project.recipe) return undefined;
        const install = project.recipe.install;
        if (!install) return undefined;
        const host = options.installHost ? yield* integration(() => options.installHost!()) : undefined;
        const missing = host === undefined
            ? ["a host that can prove its capabilities"]
            : [
                ...(host.drivers.includes(install.driver) ? [] : [`the ${install.driver} driver`]),
                ...install.requires.filter((name) => !host.requirements.includes(name)),
            ];
        return missing.length === 0 ? undefined : new ZelavisProjectValidationError(
            `Project "${project.id}" was created with the "${install.method}" install method, which needs ${missing.join(", ")}; this host does not provide it. Zelavis will not switch methods on its own.`);
    });
    /** The refusal for a Project whose required isolation is not proven. */
    function isolationRefusal(project: Readonly<ZelavisProjectDescriptor>): ZelavisProjectIsolationError | undefined {
        const assessment = assessIsolation(project);
        return assessment && !assessment.satisfied
            ? new ZelavisProjectIsolationError(`Project "${project.id}"`, assessment)
            : undefined;
    }
    const reconciliationRuns = new Map<string, Deferred.Deferred<void, TaggedFailure>>();
    const autoMigrationRuns = new Map<string, Deferred.Deferred<void, TaggedFailure>>();
    const autoMigrationBackoff = new Map<string, { readonly failures: number; readonly nextAttemptAt: number }>();
    const autoMigrationFailures = new Map<string, string>();
    const AUTO_MIGRATION_BACKOFF_BASE_MS = 15_000;
    const AUTO_MIGRATION_BACKOFF_MAX_MS = 300_000;
    const closeRuns = new Map<string, Deferred.Deferred<void, TaggedFailure>>();
    const deletionRuns = new Map<string, Deferred.Deferred<boolean, TaggedFailure>>();
    const cleanupParticipants = [
        // Owned Projects go before the host-supplied participants: a Project's own
        // runtime data must outlive the things that depend on it until they are
        // gone, and an owned runtime is only removable while its owner still
        // exists to describe it.
        {
            id: OWNED_PROJECTS_CLEANUP_PARTICIPANT,
            cleanup: Effect.fn("Projects.transition")(function* (project: Readonly<ZelavisProjectRecord>) {
                // The owner's lifecycle permit is already held. Inspect the
                // child identities without refreshing (and relocking) the owner.
                const records = yield* store.list(PROJECTS_NAMESPACE);
                const owned = yield* evaluate(() => records.map(record => normalizeStoredProject(record.value).project)
                    .filter(child => child.ownerProjectId === project.id));
                // Sequential, not concurrent: each removal is itself a durable,
                // resumable lifecycle, and a partial failure must leave a state the
                // next reconciliation can continue from.
                for (const child of owned) {
                    yield* manager.remove(child.id);
                }
            }),
        },
        ...(options.cleanupParticipants ?? []).map(participant => ({ ...participant, cleanup: effectOperations(participant).cleanup })),
        {
            id: RUNTIME_DATA_CLEANUP_PARTICIPANT,
            cleanup: (project: Readonly<ZelavisProjectRecord>) => runtimeEffects.destroy(project.id),
        },
    ].map((participant) => ({
        ...participant,
        id: normalizeCleanupParticipantId(participant.id),
    }));
    const cleanupParticipantIds = new Set<string>();
    for (const participant of cleanupParticipants) {
        if (cleanupParticipantIds.has(participant.id)) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Duplicate Project cleanup participant "${participant.id}".`));
        }
        cleanupParticipantIds.add(participant.id);
    }
    // Frontends are recipes too. A frontend is a Project like any other — it
    // gets a directory, a lifecycle, logs, and a routed target — and differs only
    // in what it runs and in being owned by the Project it fronts. Excluding it
    // here is what made an installed frontend package unselectable.
    const recipeMapOf = (entries: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[] = []) => new Map(entries
        .filter((entry) => entry.service.kind === "app" || entry.service.kind === "frontend")
        .flatMap((entry) => [
        [entry.service.name, entry] as const,
        ...(entry.specifier ? [[entry.specifier, entry] as const] : []),
    ]));
    // Replaced whole, never edited, so a reader sees one registry or the next.
    let projectRecipeMap = recipeMapOf(typeof projectRecipes === "function" ? yield* integration(() => projectRecipes()) : projectRecipes);
    let recipesReadAt = Date.now();
    // Creating and upgrading choose a recipe, so they read the registry as it is. Listing and reading only
    // label Projects with it, and run on every dashboard poll, so a reading a few seconds old serves them.
    const refreshRecipes = (maximumAgeMs = 0) => typeof projectRecipes === "function" && Date.now() - recipesReadAt >= maximumAgeMs
        ? integration(() => projectRecipes()).pipe(Effect.tap((entries) => Effect.sync(() => {
            projectRecipeMap = recipeMapOf(entries);
            recipesReadAt = Date.now();
        })), Effect.asVoid)
        : Effect.void;
    /**
     * The Project kind a recipe produces.
     *
     * A frontend recipe always produces a `frontend` Project, whatever the
     * package is called: the runtime driver routes on that kind to decide whether
     * to run a frontend process, so deriving it from the package name would send
     * `@acme/theme` to the Zelavis runner.
     */
    function projectKindForRecipe(recipeName: string): ZelavisProjectKind {
        return projectRecipeMap.get(recipeName)?.service.kind === "frontend"
            ? "frontend"
            : projectKindFromRecipe(recipeName);
    }
    function recipeStatusOf(recipe: ZelavisProjectRecipeLock): ZelavisProjectRecipeStatus {
        const shipped = projectRecipeMap.get(recipe.name);
        if (!shipped) {
            return {
                state: "unavailable",
                reason: `This Platform ships no recipe named "${recipe.name}".`,
            };
        }
        // What an upgrade would bring: the newest listed version once it is acquired, or what is installed.
        const listed = options.listedRecipeVersion?.(recipe.name);
        const version = listed && shipped.service.version && isExactVersion(listed) && isExactVersion(shipped.service.version) &&
            compareVersions(listed, shipped.service.version) > 0 ? listed : shipped.service.version;
        return version && version !== recipe.version
            ? { state: "upgradeAvailable", version }
            : { state: "current" };
    }
    function readStoredRecipeHistory(raw: Record<string, unknown>): ZelavisProjectRecipeUpgrade[] {
        if (!Array.isArray(raw.recipeHistory))
            return [];
        return raw.recipeHistory.flatMap((entry): ZelavisProjectRecipeUpgrade[] => {
            const item = entry as {
                from?: {
                    name?: unknown;
                    version?: unknown;
                };
                upgradedAt?: unknown;
            };
            return typeof item?.from?.name === "string" && typeof item.from.version === "string" &&
                typeof item.upgradedAt === "string"
                ? [{ from: { name: item.from.name, version: item.from.version }, upgradedAt: item.upgradedAt }]
                : [];
        }).slice(-10);
    }
    function readStoredTarget(value: Record<string, unknown>, label: string): ZelavisProjectTarget {
        if (typeof value.kind !== "string" || value.kind.trim().length === 0) {
            throw new ZelavisProjectValidationError(`${label} requires an explicit Project kind.`);
        }
        if (value.kind === "zelavis") {
            if (value.recipe !== undefined) {
                throw new ZelavisProjectValidationError(`${label} for a native Zelavis Project must not include a recipe lock.`);
            }
            if (!isExactVersion(value.engineVersion)) {
                throw new ZelavisProjectValidationError(`${label} for a native Zelavis Project requires an exact engineVersion.`);
            }
            return { kind: "zelavis", engineVersion: value.engineVersion };
        }
        if (value.engineVersion !== undefined) {
            throw new ZelavisProjectValidationError(`${label} for a recipe-backed Project must not include engineVersion.`);
        }
        return { kind: value.kind, recipe: readStoredRecipeLock(value) };
    }
    function readStoredExecution(value: unknown, depth: number): ZelavisProjectRuntimeUpdate {
        if (!isObjectRecord(value)) throw new ZelavisProjectValidationError("Malformed persisted Project handover.");
        const identity = (release: unknown): RuntimeRelease => {
            if (!isObjectRecord(release) || typeof release.version !== "string" || !/^sha256:[a-f0-9]{64}$/.test(String(release.digest))) throw new ZelavisProjectValidationError("Project handover requires immutable execution identities.");
            return { version: release.version, digest: String(release.digest) };
        };
        if (value.mode !== "engine" && value.mode !== "integration" && value.mode !== "recipe") throw new ZelavisProjectValidationError("Project update requires an explicit execution mode.");
        if (value.workload !== undefined && (depth > 0 || value.mode !== "integration")) throw new ZelavisProjectValidationError("Only an integration update carries one workload update.");
        const previous = identity(value.previous);
        const target = identity(value.target);
        if (value.mode === "engine" && value.recipe === undefined) {
            if (value.host !== undefined || value.workload !== undefined) {
                throw new ZelavisProjectValidationError("Native engine handover cannot include host or workload updates.");
            }
            return { mode: "engine", previous, target };
        }
        const recipe = readStoredRecipeLock({ recipe: value.recipe });
        if (value.mode === "engine") {
            if (value.host !== undefined || value.workload !== undefined) {
                throw new ZelavisProjectValidationError("Engine handover cannot include host or workload updates.");
            }
            return { mode: "engine", previous, target, recipe };
        }
        if (value.mode === "recipe") {
            if (value.workload !== undefined || (value.host !== undefined && value.host !== true)) {
                throw new ZelavisProjectValidationError("Recipe handover has an invalid host or workload field.");
            }
            return { mode: "recipe", ...(value.host === true ? { host: true as const } : {}), previous, target, recipe };
        }
        if (value.host !== undefined && value.host !== true) {
            throw new ZelavisProjectValidationError("Integration handover has an invalid host field.");
        }
        return {
            mode: "integration",
            ...(value.host === true ? { host: true as const } : {}),
            previous,
            target,
            recipe,
            ...(value.workload !== undefined ? { workload: readStoredExecution(value.workload, depth + 1) } : {}),
        };
    }
    function readStoredRuntimeUpdate(raw: Record<string, unknown>): ZelavisProjectRuntimeUpdateIntent | undefined {
        if (raw.runtimeUpdate === undefined) return undefined;
        const update = raw.runtimeUpdate;
        if (!isObjectRecord(update) || typeof update.id !== "string" || update.id.length > 128 || typeof update.startedAt !== "string" ||
            !isObjectRecord(update.execution) || !isObjectRecord(update.previous) || !isObjectRecord(update.target)) throw new ZelavisProjectValidationError("Malformed persisted Project handover.");
        const state = (value: Record<string, unknown>) => {
            const targetIdentity = readStoredTarget(value, "Project handover");
            if (targetIdentity.kind === "zelavis") {
                if (value.recipeHistory !== undefined) {
                    throw new ZelavisProjectValidationError("Native Zelavis Project handover must not include recipeHistory.");
                }
                return targetIdentity;
            }
            const recipeHistory = readStoredRecipeHistory(value);
            return { ...targetIdentity, ...(recipeHistory.length ? { recipeHistory } : {}) };
        };
        const previous = state(update.previous), target = state(update.target);
        const execution = readStoredExecution(update.execution, 0);
        if (previous.kind === "zelavis" || target.kind === "zelavis") {
            if (previous.kind !== "zelavis" || target.kind !== "zelavis") {
                throw new ZelavisProjectValidationError("Project handover cannot cross between native and recipe identities.");
            }
            if (execution.mode !== "engine" || execution.recipe !== undefined) {
                throw new ZelavisProjectValidationError("Native Project handover requires a recipe-free engine execution.");
            }
            if (execution.previous.version !== previous.engineVersion || execution.target.version !== target.engineVersion) {
                throw new ZelavisProjectValidationError("Native Project handover versions differ from their persisted target locks.");
            }
        } else {
            if (execution.recipe === undefined || target.recipe === undefined) {
                throw new ZelavisProjectValidationError("Recipe Project handover requires a recipe lock on target and execution.");
            }
            const recipe = execution.recipe;
            if (recipe.name !== target.recipe.name || recipe.version !== target.recipe.version || recipe.artifact?.digest !== target.recipe.artifact?.digest) {
                throw new ZelavisProjectValidationError("Project handover target differs from its persisted recipe lock.");
            }
        }
        return { id: update.id, startedAt: update.startedAt, previous, target,
            execution,
            ...(typeof update.error === "string" ? { error: update.error.slice(0, 4000) } : {}) };
    }
    function normalizeStoredProject(value: ZelavisSystemStoreValue): {
        project: ZelavisProjectRecord;
        repaired: boolean;
    } {
        const rawProject = parseStoredProject(value);
        const rawRecord = rawProject as unknown as Record<string, unknown>;
        const target = readStoredTarget(rawRecord, "Stored Project record");
        const deletion = readStoredDeletionState(rawRecord);
        if (rawRecord.storageReady !== undefined && rawRecord.storageReady !== true) throw new ZelavisProjectValidationError("Malformed storage state.");
        const isolationMode = rawRecord.isolationMode;
        if (isolationMode !== undefined && !isProjectIsolationMode(isolationMode)) {
            throw new ZelavisProjectValidationError("Malformed persisted Project isolation mode.");
        }
        const runtimeKind = rawRecord.runtimeKind === undefined
            ? DEFAULT_RUNTIME_KIND
            : normalizeRuntimeKind(rawRecord.runtimeKind);
        if (target.kind === "zelavis" && runtimeKind !== "native") {
            throw new ZelavisProjectValidationError("Native Zelavis Projects require runtimeKind \"native\".");
        }
        if (target.kind === "zelavis" && (rawRecord.recipeStatus !== undefined || rawRecord.recipeHistory !== undefined)) {
            throw new ZelavisProjectValidationError("Native Zelavis Projects must not store recipeStatus or recipeHistory.");
        }
        const storedOwner = typeof (rawProject as {
            ownerProjectId?: unknown;
        }).ownerProjectId === "string"
            ? ((rawProject as {
                ownerProjectId: string;
            }).ownerProjectId)
            : undefined;
        let descriptor: ZelavisProjectDescriptor;
        let recipeStatus: ZelavisProjectRecipeStatus | undefined;
        let history: ZelavisProjectRecipeUpgrade[] = [];
        let recipeChanged = false;
        if (target.kind === "zelavis" && target.recipe === undefined) {
            descriptor = {
                id: rawProject.id,
                name: rawProject.name,
                kind: "zelavis",
                engineVersion: target.engineVersion,
                ...(storedOwner ? { ownerProjectId: storedOwner } : {}),
                runtimeKind: "native",
                ...(rawRecord.storageReady === true ? { storageReady: true } : {}),
                ...(isolationMode ? { isolationMode } : {}),
            };
        } else {
            const storedRecipe = target.recipe!;
            const definition = runtime.recipeDefinition?.({ id: rawProject.id, name: rawProject.name,
                kind: target.kind, recipe: storedRecipe, runtimeKind, isolationMode });
            // The selected frozen package owns its definition. Catalogue metadata is
            // only a pre-acquisition preview, never authority over running routing.
            const recipe: ZelavisProjectRecipeLock = definition ? { ...storedRecipe, runtimeKinds: normalizeRecipeRuntimeKinds(definition.runtimeKinds),
                managed: definition.managed, hostPackages: definition.hostPackages, isolation: definition.isolation } : storedRecipe;
            recipeChanged = JSON.stringify(rawRecord.recipe) !== JSON.stringify(recipe);
            descriptor = {
                id: rawProject.id,
                name: rawProject.name,
                kind: target.kind,
                recipe,
                ...(storedOwner ? { ownerProjectId: storedOwner } : {}),
                runtimeKind,
                ...(rawRecord.storageReady === true ? { storageReady: true } : {}),
                ...(isolationMode ? { isolationMode } : {}),
            };
            recipeStatus = recipeStatusOf(recipe);
            history = readStoredRecipeHistory(rawRecord);
        }
        const capabilities = runtime.capabilities(descriptor);
        const isolation = assessIsolation(descriptor);
        const updatePolicy = rawRecord.updatePolicy !== undefined
            ? normalizeProjectUpdatePolicy(rawRecord.updatePolicy)
            : undefined;
        const firecrackerMigration = rawRecord.firecrackerMigration === undefined ? undefined : readMigrationState(rawRecord.firecrackerMigration);
        const clone = isObjectRecord(rawRecord.clone) && typeof rawRecord.clone.sourceProjectId === "string" && typeof rawRecord.clone.clonedAt === "string" && isObjectRecord(rawRecord.clone.summary)
            ? (rawRecord.clone as unknown as ZelavisProjectCloneMetadata)
            : undefined;
        const runtimeUpdate = rawRecord.runtimeUpdate !== undefined ? readStoredRuntimeUpdate(rawRecord) : undefined;
        if (runtimeUpdate) {
            if ((descriptor.kind === "zelavis") !== (runtimeUpdate.target.kind === "zelavis")) {
                throw new ZelavisProjectValidationError("Stored Project runtimeUpdate does not match the Project identity.");
            }
        }
        const project: ZelavisProjectRecord = {
            ...descriptor,
            ...(recipeStatus ? { recipeStatus } : {}),
            ...(updatePolicy ? { updatePolicy } : {}),
            ...(firecrackerMigration ? { firecrackerMigration } : {}),
            ...(clone ? { clone } : {}),
            ...(history.length ? { recipeHistory: history } : {}),
            capabilities,
            ...(isolation ? { isolation } : {}),
            desiredState: rawProject.desiredState,
            runtime: capabilities.unavailableReason
                ? { driver: runtime.name, status: "failed", error: capabilities.unavailableReason }
                : rawProject.runtime?.driver && rawProject.runtime.status
                ? rawProject.runtime
                : {
                    driver: runtime.name,
                    status: "stopped",
                },
            ...(deletion ? { deletion } : {}),
            ...(runtimeUpdate ? { runtimeUpdate } : {}),
            ...(rawProject.placement ? { placement: rawProject.placement } : {}),
            createdAt: rawProject.createdAt,
            updatedAt: rawProject.updatedAt,
        };
        return {
            project,
            repaired: recipeChanged ||
                rawRecord.app !== undefined ||
                rawRecord.runtimeKind !== project.runtimeKind ||
                rawProject.kind !== project.kind ||
                JSON.stringify(rawRecord.capabilities) !==
                    JSON.stringify(capabilities) ||
                JSON.stringify(rawRecord.isolation) !== JSON.stringify(isolation) ||
                rawProject.runtime !== project.runtime,
        };
    }
    const read = Effect.fn("Projects.read")(function* (id: string): Effect.fn.Return<ZelavisProjectRecord | undefined, TaggedFailure> {
        const record = yield* store.get(PROJECTS_NAMESPACE, (yield* evaluate(() => normalizeProjectId(id))));
        if (!record) {
            return undefined;
        }
        const { project } = yield* evaluate(() => normalizeStoredProject(record.value));
        return project;
    });
    /**
     * Serializes lifecycle transitions per Project.
     *
     * Start, stop, restart, and delete each read the record, mutate the child
     * process, and write the result back. Interleaving two of them lets a stale
     * write land after a newer one — starting a process during cleanup, or
     * leaving the System Store disagreeing with the actual child.
     *
     * This orders operations within one Platform process. Coordinating multiple
     * Platform writers additionally needs System Store compare-and-set on a
     * transition generation, which is tracked in `TODO.md`.
     */
    const withProjectLifecycle = lifecycleGate();
    /**
     * Automatic starts that keep failing, and when the next may run. A Project that cannot start (a recipe
     * it can no longer run, a host requirement that is missing) would otherwise be prepared, failed and
     * written back on every reconciliation, forever. A successful start or any operator action on the
     * Project clears it; a Project held by placement records nothing, since it never tried to start.
     */
    const startBackoff = new Map<string, { failures: number; nextAttemptAt: number }>();
    const autoUpdateBackoff = new Map<string, { failures: number; nextAttemptAt: number }>();
    /**
     * Lease-guarded Projects whose writer this Platform session started (here, on another node, or by following a
     * promotion). When such a writer dies, recovering it is its standby's: see `standbyRecovers`. A writer an earlier
     * session started is restarted in place at once, so a Platform restart never turns into a failover. Only a choice
     * of who recovers: the lease epoch and the placement fence the writer whichever way it goes.
     */
    const writersStartedHere = new Set<string>();
    /** Projects whose public requests wait while they cross to a recipe of another layout; see `crossLive`. */
    const holds = new Map<string, Deferred.Deferred<void>>();
    const observedMigrationTraffic = new Map<string, { revision: string; startedAt: number; tickAt: number; hour: number; requests: Map<number, number> }>();
    let activeFirecrackerJob = false;
    const migrationTime = () => (options.now?.() ?? new Date()).getTime();
    const hasCutoverTime = (hour: number | undefined) => {
        const now = migrationTime();
        return hour !== undefined && trafficHour(now) === hour && trafficHour(now + FIRECRACKER_CUTOVER_RESERVE_MS) === hour;
    };
    const requestWindows = new Map<string, { started: number; count: number }>();
    const observeProjectTraffic = (id: string) => {
        const window = requestWindows.get(id);
        if (window) window.count = Math.min(Number.MAX_SAFE_INTEGER, window.count + 1);
        const observed = observedMigrationTraffic.get(id);
        if (!observed) return;
        const hour = trafficHour(migrationTime());
        if (hour < observed.hour || hour > observed.hour + 1) return;
        observed.requests.set(hour, Math.min(Number.MAX_SAFE_INTEGER, (observed.requests.get(hour) ?? 0) + 1));
    };
    const clearStartBackoff = (id: string) => Effect.sync(() => { startBackoff.delete(id); });
    const write = Effect.fn("Projects.write")(function* (project: ZelavisProjectRecord): Effect.fn.Return<ZelavisProjectRecord, TaggedFailure> {
        const { preview: _preview, ...record } = project;
        if (project.desiredState !== "running" || project.deletion) requestWindows.delete(project.id);
        else if (project.recipe?.install?.requestsPerSecondPerReplica && !requestWindows.has(project.id)) {
            requestWindows.set(project.id, { started: migrationTime(), count: 0 });
        }
        yield* store.set(PROJECTS_NAMESPACE, project.id, toStoreValue(record));
        return yield* ingressView(record);
    });
    const ingressView = Effect.fn("Projects.ingressView")(function* (project: ZelavisProjectRecord): Effect.fn.Return<ZelavisProjectRecord, TaggedFailure> {
        return yield* Effect.catch(Effect.gen(function* () {
            const preview = (yield* integration(() => options.synchronizeIngress?.(project)));
            return preview ? { ...project, preview } : project;
        }), Effect.fn("Projects.recover")(function* (_error) {
            // Ingress failure is independent of the runtime's durable lifecycle.
            return { ...project, preview: { status: "unavailable" as const, error: "Site preview ingress is unavailable." } };
        }));
    });
    const requireProject = Effect.fn("Projects.requireProject")(function* (id: string): Effect.fn.Return<ZelavisProjectRecord, TaggedFailure> {
        const project = yield* read(id);
        if (!project) {
            return yield* Effect.fail(new ZelavisProjectNotFoundError(`Project "${id}" was not found.`));
        }
        return project;
    });
    const recoverProjectUpdate = Effect.fn("Projects.recoverUpdate")(function* (project: ZelavisProjectRecord) {
        const intent = project.runtimeUpdate;
        if (!intent) return project;
        if (!runtimeEffects.recoverUpdate) return yield* new IntegrationFailure(new Error("Project driver cannot recover its persisted runtime update."));
        // Recovery may start the previous plan's processes again, and an Agent starts a Project's process only
        // under its current placement. Without one held (none committed yet), recovery runs without it.
        const placement = options.authoritativePlacement
            ? yield* Effect.gen(function* () {
                yield* ensureCommittedPlacement(project.id, localPlacementNodeId);
                return yield* localPlacementToken(project.id);
            }).pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
        const choice = yield* runtimeEffects.recoverUpdate(project.id, intent.execution, placement);
        const { runtimeUpdate: _intent, ...settled } = project;
        const chosen = intent[choice];
        const selected: ZelavisProjectRecord = chosen.kind === "zelavis" && chosen.recipe === undefined
            ? {
                ...settled,
                kind: "zelavis",
                engineVersion: chosen.engineVersion,
                recipe: undefined,
                recipeStatus: undefined,
                recipeHistory: undefined,
            }
            : {
                ...settled,
                kind: chosen.kind,
                recipe: chosen.recipe!,
                engineVersion: undefined,
                ...(chosen.recipeHistory ? { recipeHistory: chosen.recipeHistory } : {}),
            };
        return yield* write({ ...selected, capabilities: runtime.capabilities(selected), updatedAt: new Date().toISOString() });
    });
    function assertProjectIsOperable(project: ZelavisProjectRecord, operation: string): void {
        if (project.capabilities.unavailableReason) throw new ZelavisProjectConflictError(project.capabilities.unavailableReason);
        if (hasPendingFirecrackerMigration(project.firecrackerMigration)) {
            throw new ZelavisProjectConflictError(`Project "${project.id}" cannot be ${operation} during Firecracker migration recovery.`);
        }
        if (project.deletion) {
            throw new ZelavisProjectConflictError(`Project "${project.id}" is pending deletion and cannot be ${operation}. Retry deletion instead.`);
        }
        if (project.runtimeUpdate) throw new ZelavisProjectConflictError(`Project "${project.id}" has an unfinished runtime update. Reconciliation must recover it before it can be ${operation}.`);
    }
    // Persisted refreshes hold the lifecycle permit. Fleet reads are a pure
    // view: Fabric may read them while a Project transition holds its permit.
    const refreshRecord = Effect.fn("Projects.refreshRecord")(function* (id: string, persist: boolean): Effect.fn.Return<ZelavisProjectRecord | undefined, TaggedFailure> {
        const record = yield* store.get(PROJECTS_NAMESPACE, id);
        if (!record) return undefined;
        const { project, repaired } = yield* evaluate(() => normalizeStoredProject(record.value));
        if (project.capabilities.unavailableReason) return project;
        if (repaired && persist) yield* write(project);
        if (project.runtime.status === "provisioning" || project.deletion || project.runtimeUpdate) {
            return project;
        }
        // Crossing to a recipe of another layout, the old processes are gone before the new ones answer and the
        // driver says "stopped". The Project is not: its requests wait at the hold. Reporting the in-between
        // status would make Edge close the preview listener, and visitors would be refused instead of held.
        if (holds.has(project.id)) return yield* ingressView(project);
        const snapshot = yield* runtimeEffects.status(project.id);
        // A start that failed before any process existed (a recipe that cannot be
        // prepared, a refused placement) leaves the driver with nothing to report.
        // "Nothing running" must not erase the reason: the failure stays until the
        // next lifecycle action replaces it.
        if (project.runtime.status === "failed" &&
            project.runtime.error &&
            snapshot.status === "stopped" &&
            !snapshot.error) {
            return project;
        }
        const unchanged = snapshot.status === project.runtime.status &&
            snapshot.url === project.runtime.url &&
            snapshot.readyReplicas === project.runtime.readyReplicas &&
            JSON.stringify(snapshot.replicaNodes) === JSON.stringify(project.runtime.replicaNodes) &&
            snapshot.error === project.runtime.error;
        const current = unchanged ? project : applySnapshot(project, snapshot);
        return yield* (unchanged || !persist ? ingressView(current) : write(current));
    });
    const UPGRADE_STATUS_TTL_MS = 10 * 60_000;
    const upgradeStates = new Map<string, { readonly status: ZelavisProjectUpgradeStatus; readonly expiresAt?: number }>();
    const activeUpgradeStatus = (projectId: string): ZelavisProjectUpgradeStatus | undefined => {
        const entry = upgradeStates.get(projectId);
        if (!entry) return undefined;
        if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
            upgradeStates.delete(projectId);
            return undefined;
        }
        return entry.status;
    };
    const isUpgradeRunning = (projectId: string): boolean => activeUpgradeStatus(projectId)?.state === "running";
    const setUpgradePhase = (projectId: string, opId: string, phase: string): void => {
        const entry = upgradeStates.get(projectId);
        if (entry?.status.id === opId && entry.status.state === "running") {
            upgradeStates.set(projectId, { status: { ...entry.status, phase } });
        }
    };
    const withUpgradeStatus = (project: ZelavisProjectRecord | undefined): ZelavisProjectRecord | undefined => {
        if (!project || project.deletion) return project;
        const status = activeUpgradeStatus(project.id);
        return status ? { ...project, upgrade: status } : project;
    };
    /** A managed app whose bound integration data layout differs from the Platform's reports it along with automatic migration status. */
    const withDataLayout = Effect.fn("Projects.withDataLayout")(function* (project: ZelavisProjectRecord | undefined): Effect.fn.Return<ZelavisProjectRecord | undefined, TaggedFailure> {
        const listVersions = runtimeEffects.versions;
        if (!project || !project.recipe?.managed || project.deletion || project.runtimeUpdate || isUpgradeRunning(project.id) || listVersions === undefined) return project;
        const versions = yield* Effect.orElseSucceed(listVersions(project), () => undefined);
        const running = autoMigrationRuns.has(project.id);
        if (!running && (versions?.currentDataFormat === undefined || versions.latestDataFormat === undefined || versions.currentDataFormat === versions.latestDataFormat)) {
            if (versions?.currentDataFormat !== undefined && versions.currentDataFormat === versions.latestDataFormat) {
                autoMigrationFailures.delete(project.id);
                autoMigrationBackoff.delete(project.id);
            }
            return project;
        }
        const autoMigration = running
            ? { state: "running" as const }
            : autoMigrationFailures.has(project.id)
                ? { state: "failed" as const, error: autoMigrationFailures.get(project.id)! }
                : undefined;
        return {
            ...project,
            dataLayout: {
                state: "upgradeRequired" as const,
                from: versions?.currentDataFormat ?? 0,
                to: versions?.latestDataFormat ?? 0,
                ...(autoMigration ? { autoMigration } : {}),
            },
        };
    });
    /** The standby record, when the Project has one, shown on the Project's read. */
    const withStandby = Effect.fn("Projects.withStandby")(function* (project: ZelavisProjectRecord | undefined): Effect.fn.Return<ZelavisProjectRecord | undefined, TaggedFailure> {
        if (!project || !guard || project.deletion) return project;
        const record = yield* Effect.orElseSucceed(integration(() => guard.standbys.read(project.id)), () => undefined);
        if (!record) return project;
        return { ...project, standby: { nodeId: record.nodeId, status: record.state, ...(record.error === undefined ? {} : { error: record.error }) } };
    });
    const refresh = (id: string, persist: boolean) => Effect.map(Effect.flatMap(Effect.flatMap(refreshRecord(id, persist), withDataLayout), withStandby), withUpgradeStatus);
    const deleteProject = Effect.fn("Projects.deleteProject")(function* (id: string): Effect.fn.Return<boolean, TaggedFailure> {
        const existingProject = yield* read(id);
        if (!existingProject) {
            return false;
        }
        let project: ZelavisProjectRecord = existingProject;
        const startedAt = project.deletion?.startedAt ?? new Date().toISOString();
        const completedParticipants = new Set(project.deletion?.completedParticipants ?? []);
        const plannedParticipants = [
            ...new Set([
                ...(project.deletion?.participants ?? []).filter((id) => id !== RUNTIME_DATA_CLEANUP_PARTICIPANT),
                ...cleanupParticipants
                    .map((participant) => participant.id)
                    .filter((id) => id !== RUNTIME_DATA_CLEANUP_PARTICIPANT),
            ]),
            RUNTIME_DATA_CLEANUP_PARTICIPANT,
        ];
        let participantId = "runtime-stop";
        project = (yield* write({
            ...project,
            desiredState: "stopped",
            runtime: {
                driver: runtime.name,
                status: "stopping",
            },
            deletion: {
                status: "running",
                startedAt,
                updatedAt: new Date().toISOString(),
                participants: plannedParticipants,
                completedParticipants: [...completedParticipants],
                currentParticipant: participantId,
            },
            updatedAt: new Date().toISOString(),
        }));
        return yield* Effect.catch(Effect.gen(function* () {
            const stopped = (yield* stopPlacedRuntime(project.id));
            project = (yield* write({
                ...applySnapshot(project, stopped),
                deletion: {
                    status: "running",
                    startedAt,
                    updatedAt: new Date().toISOString(),
                    participants: plannedParticipants,
                    completedParticipants: [...completedParticipants],
                },
            }));
            for (const plannedId of plannedParticipants) {
                if (!completedParticipants.has(plannedId) &&
                    !cleanupParticipantIds.has(plannedId)) {
                    participantId = plannedId;
                    return (yield* new IntegrationFailure(new Error(`Required Project cleanup participant "${plannedId}" is unavailable.`)));
                }
            }
            for (const participant of cleanupParticipants) {
                if (completedParticipants.has(participant.id)) {
                    continue;
                }
                participantId = participant.id;
                project = (yield* write({
                    ...project,
                    deletion: {
                        status: "running",
                        startedAt,
                        updatedAt: new Date().toISOString(),
                        participants: plannedParticipants,
                        completedParticipants: [...completedParticipants],
                        currentParticipant: participant.id,
                    },
                    updatedAt: new Date().toISOString(),
                }));
                yield* participant.cleanup(project);
                completedParticipants.add(participant.id);
                project = (yield* write({
                    ...project,
                    deletion: {
                        status: "running",
                        startedAt,
                        updatedAt: new Date().toISOString(),
                        participants: plannedParticipants,
                        completedParticipants: [...completedParticipants],
                    },
                    updatedAt: new Date().toISOString(),
                }));
            }
            if (project.firecrackerMigration) {
                participantId = "firecracker-migration-traffic";
                yield* store.delete(FIRECRACKER_TRAFFIC_NAMESPACE, project.id);
                observedMigrationTraffic.delete(project.id);
            }
            participantId = "project-record";
            const deleted = (yield* store.delete(PROJECTS_NAMESPACE, project.id));
            if (!deleted && ((yield* read(project.id)))) {
                return (yield* new IntegrationFailure(new Error("The Platform System Store did not delete the Project record.")));
            }
            return true;
        }), Effect.fn("Projects.recover")(function* (error) {
            const failedAt = new Date().toISOString();
            const failureSnapshot = (yield* Effect.catch(runtimeEffects.status(project.id), Effect.fn("Projects.recover")(function* () { return ({
                status: project.runtime.status === "stopping"
                    ? ("failed" as const)
                    : project.runtime.status,
                ...(project.runtime.url ? { url: project.runtime.url } : {}),
                ...(project.runtime.startedAt
                    ? { startedAt: project.runtime.startedAt }
                    : {}),
                ...(project.runtime.stoppedAt
                    ? { stoppedAt: project.runtime.stoppedAt }
                    : {}),
            }); })));
            const failedProject: ZelavisProjectRecord = {
                ...project,
                desiredState: "stopped",
                runtime: {
                    driver: runtime.name,
                    ...failureSnapshot,
                },
                deletion: {
                    status: "failed",
                    startedAt,
                    updatedAt: failedAt,
                    participants: plannedParticipants,
                    completedParticipants: [...completedParticipants],
                    currentParticipant: participantId,
                    error: error instanceof Error ? error.message : String(error),
                },
                updatedAt: failedAt,
            };
            (yield* Effect.catch(write(failedProject), Effect.fn("Projects.recover")(function* () { return undefined; })));
            return (yield* Effect.fail(new ZelavisProjectDeletionError({
                projectId: project.id,
                participantId,
                cause: unwrapFailure(error),
            })));
        })).pipe(Effect.onErrorIf(Cause.hasInterrupts, () => write({
            ...project,
            desiredState: "stopped",
            deletion: { status: "failed", startedAt, updatedAt: new Date().toISOString(),
                participants: plannedParticipants, completedParticipants: [...completedParticipants],
                currentParticipant: participantId, error: "Deletion was interrupted. Retry deletion to continue cleanup." },
            updatedAt: new Date().toISOString(),
        }).pipe(Effect.asVoid, Effect.orDie)));
    });
    const projectReplicaRequest = (project: ZelavisProjectRecord, sample = false) => {
        const lock = project.recipe?.install;
        const replicas = lock?.replicas ?? 1;
        const ceiling = lock?.maxReplicas ?? replicas;
        const eligible = ceiling > 1 && project.capabilities.statelessRuntimeReplicas &&
            !project.capabilities.managedDatabase && !lock?.persistent && !project.ownerProjectId;
        const share = httpReplicaResources(project.recipe?.isolation?.resources, ceiling);
        const currentReplicas = project.runtime.replicaNodes?.length || replicas;
        const peak = eligible && sample && lock?.maxReplicas ? options.sampleReplicaLoad?.(project.id) : undefined;
        let pressure = peak === undefined ? undefined : peak / (currentReplicas * (lock?.connectionsPerReplica ?? 16));
        if (sample && eligible && lock?.requestsPerSecondPerReplica) {
            const now = migrationTime();
            const window = requestWindows.get(project.id);
            if (!window || now < window.started || now - window.started >= 14000) {
                if (window && now > window.started) {
                    const rate = window.count * 1000 / (now - window.started);
                    pressure = Math.max(pressure ?? 0, rate / (currentReplicas * lock.requestsPerSecondPerReplica));
                }
                requestWindows.set(project.id, { started: now, count: 0 });
            }
        }
        const artifact = lock?.httpModule ?? lock?.image?.split("@sha256:")[1];
        return {
            capabilities: { statelessRuntimeReplicas: eligible },
            ...(!eligible && (lock?.httpModule || lock?.driver === "oci") ? { allowedNodeIds: [localPlacementNodeId] } : {}),
            ...(eligible ? {
                ...(lock?.maxReplicas ? {
                    replicaPolicy: { mode: "automatic" as const, minReplicas: replicas, maxReplicas: ceiling },
                    scaleSignal: { currentReplicas, ...(pressure === undefined ? {} : { requests: Math.min(1, pressure) }) },
                } : { replicaPolicy: { mode: "fixed" as const, replicas } }),
                ...(options.remoteHttpReplicas && artifact ? { httpPool: { coordinator: localPlacementNodeId, artifact } }
                    : { allowedNodeIds: [localPlacementNodeId] }),
                resources: {
                    cpuCores: share.cpuMillicores / 1000,
                    memoryBytes: share.memoryMiB * 1048576,
                },
            } : {}),
        };
    };
    const resolvePlacementDecisions = Effect.fn("Projects.resolvePlacementDecisions")(function* (records: readonly {
        value: ZelavisSystemStoreValue;
    }[], planOptions: {
        readonly alsoPlan?: string;
        readonly mustBeLocal?: string;
    } = {}): Effect.fn.Return<{
        /** Left stopped: no node may run it, whatever this host does. */
        readonly targets: ReadonlyMap<string, readonly string[]>;
        readonly blocked: ReadonlySet<string>;
        /** Placed on another node, mapped to the node that owns it. */
        readonly elsewhere: ReadonlyMap<string, string>;
    }, TaggedFailure> {
        const targets = new Map<string, string[]>();
        const empty = { targets, blocked: new Set<string>(), elsewhere: new Map<string, string>() };
        const authority = options.placement?.();
        if (!authority) {
            if (options.authoritativePlacement) {
                return yield* Effect.fail(new ZelavisProjectValidationError("Platform Fabric planning is unavailable."));
            }
            if (!records.some(({ value }) => isObjectRecord(value) && isObjectRecord(value.recipe) &&
                isObjectRecord(value.recipe.install) && Number(value.recipe.install.maxReplicas ?? value.recipe.install.replicas) > 1)) return empty;
        }
        const requests: FabricProjectPlacementRequest[] = [];
        for (const record of records) {
            const { project } = yield* evaluate(() => normalizeStoredProject(record.value));
            if (project.deletion || project.capabilities.unavailableReason)
                continue;
            if (project.desiredState !== "running" &&
                project.id !== planOptions.alsoPlan) {
                continue;
            }
            requests.push({
                identity: {
                    scopeId: "platform",
                    workloadId: project.id,
                    type: "project",
                },
                projectKind: project.kind,
                ...projectReplicaRequest(project, !planOptions.alsoPlan),
                ...(project.ownerProjectId
                    ? { ownerProjectId: project.ownerProjectId }
                    : {}),
            });
        }
        const pools = requests.filter(request => request.replicaPolicy);
        const localNodeId = options.authoritativePlacement || pools.length
            ? localPlacementNodeId
            : options.dispatch?.()?.localNodeId;
        // Nothing owns anything and this host does not know which node it is, so
        // there is no group to violate and no assignment to compare against.
        if (!localNodeId && !requests.some((request) => request.ownerProjectId) &&
            !options.authoritativePlacement) {
            return empty;
        }
        const plan = authority ? yield* Effect.catch(integration(() => authority
            .planProjectPlacements(requests)), Effect.fn("Projects.recover")(function* () { return undefined; }))
            : options.placement ? undefined : planFabricProjectPlacements(
                [{ id: localPlacementNodeId, roles: ["worker"], status: "ready" }], pools);
        if (!plan) {
            const refused = options.authoritativePlacement ? requests : pools;
            return { targets, blocked: new Set(refused.map(request => request.identity.workloadId)), elsewhere: new Map() };
        }
        if (options.authoritativePlacement && options.capacityShortfall) {
            const shortfall = plan.unplaced.filter((replica) => replica.reason === "insufficient-capacity").length;
            yield* Effect.catch(integration(() => options.capacityShortfall!(shortfall)), Effect.fn("Projects.shortfallObserver")(function* () { return undefined; }));
        }
        const blocked = new Set<string>();
        // Admit complete plans only. A pool has one coordinator lease and no data writers.
        const pending = new Map(pools.map(request => [request.identity.workloadId,
            new Set(Array.from({ length: desiredReplicaCount(request) }, (_, index) => index))]));
        for (const replica of plan.replicas) {
            const id = replica.identity.workloadId;
            const slots = pending.get(id);
            if (!slots) continue;
            const node = replica.runtimeNodeId;
            if (!node || (node !== localPlacementNodeId && (!options.remoteHttpReplicas || !replica.replicaIndex)) ||
                !slots.delete(replica.replicaIndex)) blocked.add(id);
            else {
                const nodes = targets.get(id) ?? [];
                nodes[replica.replicaIndex] = node;
                targets.set(id, nodes);
            }
        }
        // An optional scale-out can exceed capacity. Preserve the complete
        // existing allocation, including its worker renewals, while capacity catches up.
        const optionalGrowth = new Map(pools.flatMap(request => {
            const current = request.scaleSignal?.currentReplicas;
            return current && desiredReplicaCount(request) === current + 1
                ? [[request.identity.workloadId, current] as const] : [];
        }));
        for (const replica of plan.unplaced) {
            const id = replica.identity.workloadId;
            if (replica.reason === "insufficient-capacity" && optionalGrowth.get(id) === replica.replicaIndex &&
                pending.get(id)?.delete(replica.replicaIndex)) continue;
            if (pending.has(replica.identity.workloadId) || options.authoritativePlacement || BLOCKING_PLACEMENT_REASONS.has(replica.reason)) {
                blocked.add(replica.identity.workloadId);
            }
        }
        for (const [id, slots] of pending) if (slots.size) blocked.add(id);
        const elsewhere = new Map<string, string>();
        for (const replica of plan.replicas) {
            const projectId = replica.identity.workloadId;
            if (pending.has(projectId) && (blocked.has(projectId) || replica.replicaIndex !== 0)) continue;
            let nodeId = replica.runtimeNodeId;
            if (guard && options.authoritativePlacement && options.dispatch?.()?.dispatchStartFenced) {
                const leased = yield* Effect.orElseSucceed(
                    Effect.mapError(guard.leases.read(projectId), (cause) => new IntegrationFailure(cause)),
                    () => undefined,
                );
                if (leased &&
                    (leased.lease.owner === guard.nodeId || leased.lease.owner === guard.standbyNodeId)) {
                    nodeId = leased.lease.owner;
                }
            }
            if (planOptions.mustBeLocal === projectId && localNodeId && nodeId !== localNodeId) {
                elsewhere.set(projectId, nodeId);
                continue;
            }
            if (options.authoritativePlacement) {
                const committed = yield* ensureCommittedPlacement(projectId, nodeId);
                if (!committed) {
                    blocked.add(projectId);
                    continue;
                }
                nodeId = committed.nodeId;
            }
            if (localNodeId && nodeId !== localNodeId) {
                if (pending.has(projectId)) {
                    blocked.add(projectId);
                    continue;
                }
                elsewhere.set(projectId, nodeId);
            }
        }
        return { targets, blocked, elsewhere };
    });
    /**
     * One claim per Project at a time. Startup reconciliation and a person's click
     * can both ask for the same Project's placement at once; each would read the
     * same epoch and both would try to take it, and the one that lost was reported
     * as having no placement at all, though the winner was this very session.
     * Asking again while a claim is in flight joins it.
     */
    const placementClaims = new Map<string, Deferred.Deferred<ProjectPlacementRecord | undefined, TaggedFailure>>();
    function ensureCommittedPlacement(projectId: string, plannedNodeId: string) {
        return singleFlight(placementClaims, `${projectId}\u0000${plannedNodeId}`, () => commitPlacement(projectId, plannedNodeId));
    }
    const commitPlacement = Effect.fn("Projects.commitPlacement")(function* (projectId: string, plannedNodeId: string): Effect.fn.Return<ProjectPlacementRecord | undefined, TaggedFailure> {
        const authority = options.authoritativePlacement;
        if (!authority)
            return undefined;
        const current = yield* integration(() => authority.current(projectId));
        if (current?.state === "active" && (replicatedHttp || current.leaseExpiresAt > Date.now())) {
            // An older Platform session still owns it. Wait for its expiry or an
            // explicit stop; never start or redispatch a second copy.
            if (current.ownerSession !== placementSession)
                return undefined;
            const claim = {
                projectId, nodeId: current.nodeId,
                ownerSession: placementSession, epoch: current.epoch,
            };
            const renewed = yield* integration(() => authority.renew(claim, placementLeaseMs));
            if (!renewed.granted)
                return undefined;
            ownedPlacements.set(projectId, claim);
            return renewed.placement;
        }
        if (current?.state === "active" && current.ownerSession === placementSession &&
            current.nodeId === localPlacementNodeId) {
            yield* runtimeEffects.stop(projectId);
        }
        const activated = yield* integration(() => authority.acquire({
            projectId, nodeId: plannedNodeId, ownerSession: placementSession,
            expectedEpoch: current?.epoch ?? 0, leaseMs: placementLeaseMs,
        }));
        if (!activated.granted)
            return undefined;
        ownedPlacements.set(projectId, {
            projectId, nodeId: activated.placement.nodeId,
            ownerSession: placementSession, epoch: activated.placement.epoch,
        });
        return activated.placement;
    });
    /** Whether this session has placed the Project on another node than the one a reconciliation pass planned it for. */
    const movedFrom = (projectId: string, plannedNodeId: string) => (ownedPlacements.get(projectId)?.nodeId ?? plannedNodeId) !== plannedNodeId;
    const localPlacementToken = Effect.fn("Projects.localPlacementToken")(function* (projectId: string): Effect.fn.Return<ProjectPlacementToken | undefined, TaggedFailure> {
        const authority = options.authoritativePlacement;
        if (!authority)
            return undefined;
        const token = ownedPlacements.get(projectId);
        if (!token || token.nodeId !== localPlacementNodeId ||
            !((yield* integration(() => authority.validate(token))))) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" has no current local Fabric placement.`));
        }
        return token;
    });
    const guard = options.leaseGuard;
    const failWith = (message: string) => new IntegrationFailure(new Error(message));
    /**
     * After a lease-guarded Project's writer is up, runs its standby on the standby node. The standby is a courtesy to the
     * Project's availability, not a condition of its start: when it cannot be started the reason is recorded on the standby
     * record (the Project read shows it) and the writer keeps serving.
     */
    const startStandbyFor = Effect.fn("Projects.startStandbyFor")(function* (projectId: string, writerNodeId: string, writerEpoch: number): Effect.fn.Return<void, TaggedFailure> {
        if (!guard) return;
        // The other of the two nodes: after a failover that is the one the writer left, and it is told to follow the new one.
        const nodeId = writerNodeId === guard.standbyNodeId ? guard.nodeId : writerNodeId === guard.nodeId ? guard.standbyNodeId : undefined;
        if (nodeId === undefined) return;
        const dispatcher = options.dispatch?.();
        const outcome = yield* Effect.result(Effect.gen(function* () {
            const lease = yield* integration(() => guard.environment(projectId, nodeId, "standby"));
            if (nodeId === localPlacementNodeId) {
                // On this host's own node there is no Agent to dispatch to: its driver runs the standby.
                if (!runtimeEffects.startStandby) return yield* failWith("This host's Project runtime cannot run a standby.");
                yield* runtimeEffects.startStandby(yield* requireProject(projectId), undefined, { leaseEnvironment: lease });
                return;
            }
            if (!dispatcher?.dispatchStandbyFenced) return yield* failWith(`This host cannot start a standby on node "${nodeId}".`);
            yield* integration(() => dispatcher.dispatchStandbyFenced!({ projectId, nodeId, ownerSession: placementSession, epoch: writerEpoch, lease }));
        }));
        const error = outcome._tag === "Failure" ? String(unwrapFailure(outcome.failure) instanceof Error ? (unwrapFailure(outcome.failure) as Error).message : unwrapFailure(outcome.failure)).slice(0, 2000) : undefined;
        if (error !== undefined) yield* Effect.logWarning(`Project "${projectId}" could not start its standby on node "${nodeId}": ${error}`);
        yield* Effect.result(integration(() => guard.standbys.write({ projectId, nodeId, writerEpoch, state: error === undefined ? "dispatched" : "failed", ...(error === undefined ? {} : { error }) })));
    });
    /** Stops the standby before the writer, so that releasing the writer's lease cannot promote it. A stop never promotes. */
    const stopStandbyFor = Effect.fn("Projects.stopStandbyFor")(function* (projectId: string): Effect.fn.Return<void, TaggedFailure> {
        if (!guard) return;
        const record = yield* integration(() => guard.standbys.read(projectId));
        // A promoted standby is the writer now, and a failed or stopped one runs nothing.
        if (!record || record.state !== "dispatched") return;
        const dispatcher = options.dispatch?.();
        if (record.nodeId === localPlacementNodeId) {
            yield* runtimeEffects.stop(projectId);
            yield* integration(() => guard.standbys.write({ projectId, nodeId: record.nodeId, writerEpoch: record.writerEpoch, state: "stopped" }));
            return;
        }
        if (!dispatcher?.dispatchStandbyStopFenced) return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" has a standby on node "${record.nodeId}" and this host cannot stop it.`));
        yield* integration(() => dispatcher.dispatchStandbyStopFenced!({ projectId, nodeId: record.nodeId, ownerSession: placementSession, epoch: record.writerEpoch }));
        yield* integration(() => guard.standbys.write({ projectId, nodeId: record.nodeId, writerEpoch: record.writerEpoch, state: "stopped" }));
    });
    const stopPlacedRuntime = Effect.fn("Projects.stopPlacedRuntime")(function* (projectId: string): Effect.fn.Return<ZelavisProjectRuntimeSnapshot, TaggedFailure> {
        writersStartedHere.delete(projectId);
        yield* stopStandbyFor(projectId);
        const token = ownedPlacements.get(projectId);
        if (options.authoritativePlacement && !token) {
            const current = yield* integration(() => options.authoritativePlacement!.current(projectId));
            if (current?.state === "active" && (replicatedHttp || current.leaseExpiresAt > Date.now()) &&
                current.nodeId !== localPlacementNodeId) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is remotely owned; this host cannot confirm its stop.`));
            }
        }
        if (options.authoritativePlacement && token && token.nodeId !== localPlacementNodeId) {
            if (!options.dispatch?.()?.dispatchStopFenced ||
                !options.dispatch?.()?.authorizeDispatch) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" has no fenced remote stop path.`));
            }
            const authority = yield* integration(() => options.dispatch!()!.authorizeDispatch!({ action: "stop", placement: token }));
            yield* integration(() => options.dispatch!()!.dispatchStopFenced!({
                projectId, nodeId: token.nodeId, placement: token, authority,
            }));
            const released = yield* integration(() => options.authoritativePlacement!.release(token));
            if (!released.granted)
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" lost placement authority during stop.`));
            ownedPlacements.delete(projectId);
            return { status: "stopped" };
        }
        const stopped = yield* runtimeEffects.stop(projectId);
        if (token && options.authoritativePlacement) {
            const released = yield* integration(() => options.authoritativePlacement!.release(token));
            if (!released.granted)
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" lost placement authority during stop.`));
            ownedPlacements.delete(projectId);
        }
        return stopped;
    });
    const startLocally = Effect.fn("Projects.startLocally")(function* (id: string, replicaNodes?: readonly string[]): Effect.fn.Return<ZelavisProjectRecord, TaggedFailure> {
        let project = yield* requireProject(id);
        // Starting it here settles the question the note recorded, so the note
        // goes rather than lingering as a stale explanation of a state that has
        // changed.
        const { placement: _placedElsewhere, ...withoutPlacement } = project;
        project = (yield* write({
            ...withoutPlacement,
            desiredState: "running",
            runtime: { driver: runtime.name, status: "starting" },
            updatedAt: new Date().toISOString(),
        }));
        return yield* Effect.catch(Effect.gen(function* () {
            // Refused inside the try so it is recorded as a failure with its reason,
            // and before `prepare`, so the driver never runs for it.
            const refusal = isolationRefusal(project) ?? (yield* installRefusal(project));
            if (refusal)
                return (yield* Effect.fail(refusal));
            const placement = (yield* localPlacementToken(project.id));
            (yield* runtimeEffects.prepare(project, project.recipe));
            const started = (yield* write(applySnapshot(project, (yield* runtimeEffects.start(project, placement,
                replicaNodes ? { replicaNodes } : undefined)))));
            if (placement && guard) writersStartedHere.add(project.id);
            if (placement) yield* startStandbyFor(project.id, placement.nodeId, placement.epoch);
            return started;
        }), Effect.fn("Projects.recover")(function* (error) {
            const failed = {
                ...project,
                runtime: {
                    driver: runtime.name,
                    status: "failed" as const,
                    error: error instanceof Error ? error.message : String(error),
                },
                updatedAt: new Date().toISOString(),
            };
            (yield* write(failed));
            return (yield* Effect.fail(error));
        }));
    });
    const resolveAssignedNodeElsewhere = Effect.fn("Projects.resolveAssignedNodeElsewhere")(function* (projectId: string) {
        if (!options.dispatch?.()?.localNodeId && !projectReplicaRequest(yield* requireProject(projectId)).capabilities.statelessRuntimeReplicas)
            return { assignedNodeId: undefined, replicaNodes: undefined };
        const records = yield* store.list(PROJECTS_NAMESPACE);
        // Planned as though it were already desired-running: it is about to be,
        // and a Project that is currently stopped contributes no request, so
        // without this the answer would always be "placed here".
        const placement = yield* resolvePlacementDecisions(records, {
            alsoPlan: projectId,
        });
        if (placement.blocked.has(projectId)) {
            return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" has no committed Fabric placement.`));
        }
        return { assignedNodeId: placement.elsewhere.get(projectId), replicaNodes: placement.targets.get(projectId) };
    });
    const dispatchElsewhere = Effect.fn("Projects.dispatchElsewhere")(function* (project: ZelavisProjectRecord, nodeId: string): Effect.fn.Return<void, TaggedFailure> {
        const dispatcher = options.dispatch?.();
        const now = new Date().toISOString();
        if (project.desiredState !== "running") {
            project = (yield* write({ ...project, desiredState: "running", updatedAt: now }));
        }
        const placement = ownedPlacements.get(project.id);
        const fencedDispatch = options.authoritativePlacement !== undefined;
        if (dispatcher && (fencedDispatch
            ? dispatcher.dispatchStartFenced && dispatcher.dispatchStopFenced &&
                dispatcher.dispatchLeaseFenced &&
                dispatcher.authorizeDispatch && placement
            : dispatcher.dispatchStart)) {
            return yield* Effect.catch(Effect.gen(function* () {
                if (fencedDispatch) {
                    if (!placement || placement.nodeId !== nodeId ||
                        !((yield* integration(() => options.authoritativePlacement!.validate(placement))))) {
                        return (yield* new IntegrationFailure(new Error("The remote Project placement is no longer current.")));
                    }
                    const committed = (yield* integration(() => options.authoritativePlacement!.current(project.id)));
                    if (!committed || committed.epoch !== placement.epoch ||
                        committed.ownerSession !== placement.ownerSession) {
                        return (yield* new IntegrationFailure(new Error("The remote Project lease is no longer committed.")));
                    }
                    (yield* integration(() => dispatcher.dispatchLeaseFenced!(committed)));
                    const lease = guard ? yield* integration(() => guard.environment(project.id, nodeId, "writer")) : undefined;
                    const appShards = options.appShardEnvironment ? yield* integration(() => options.appShardEnvironment!(project.id, nodeId, placement.epoch)) : undefined;
                    const authority = (yield* integration(() => dispatcher.authorizeDispatch!({ action: "start", placement, ...(lease ? { lease } : {}), ...(appShards ? { appShards } : {}) })));
                    (yield* integration(() => dispatcher.dispatchStartFenced!({ projectId: project.id, nodeId, placement, authority })));
                    if (guard) writersStartedHere.add(project.id);
                    yield* startStandbyFor(project.id, nodeId, placement.epoch);
                }
                else {
                    (yield* integration(() => dispatcher.dispatchStart!({ projectId: project.id, nodeId })));
                }
                (yield* Effect.catch(write({
                    ...project,
                    placement: { nodeId, dispatchedAt: now },
                    updatedAt: now,
                }), Effect.fn("Projects.recover")(function* () { return undefined; })));
                return;
            }), Effect.fn("Projects.recover")(function* (error) {
                (yield* Effect.catch(write({
                    ...project,
                    placement: {
                        nodeId,
                        error: error instanceof Error ? error.message : String(error),
                    },
                    updatedAt: now,
                }), Effect.fn("Projects.recover")(function* () { return undefined; })));
                return;
            }));
        }
        // `desiredState` stays "running": the Project is not stopped by intent,
        // it is unstarted by this host, and a later reconcile with a dispatcher
        // configured — or a placement that names this node — starts it.
        yield* Effect.catch(write({
            ...project,
            placement: {
                nodeId,
                error: `This host cannot start Projects on node "${nodeId}".`,
            },
            updatedAt: now,
        }), Effect.fn("Projects.recover")(function* () { return undefined; }));
        const snapshot = yield* runtimeEffects.status(project.id);
        if (snapshot.status === "running" || snapshot.status === "starting") {
            // It is running here and no longer placed here. Stopping it is this
            // host's half of the move; the node that now owns it starts it. The
            // driver is asked directly rather than through `stop`, which would clear
            // `desiredState` and make the move look like an operator stopping it.
            yield* Effect.catch(runtimeEffects.stop(project.id), Effect.fn("Projects.recover")(function* () { return undefined; }));
        }
    });
    const autoMigrateManagedLayout = Effect.fn("Projects.autoMigrateManagedLayout")(function* (projectId: string) {
        yield* Effect.gen(function* () {
            const ahead = yield* read(projectId);
            if (closing || !ahead || !ahead.recipe?.managed || ahead.deletion || ahead.runtimeUpdate || ahead.placement || isUpgradeRunning(projectId)) return;
            if (!runtimeEffects.migrateData || !runtimeEffects.versions) return;
            if (runtimeEffects.prepareData) {
                yield* runtimeEffects.prepareData(ahead);
            }
            yield* withProjectLifecycle(projectId, Effect.fn("Projects.autoMigrate")(function* () {
                const latest = yield* read(projectId);
                if (closing || !latest || !latest.recipe?.managed || latest.deletion || latest.runtimeUpdate || latest.placement || isUpgradeRunning(projectId)) return;
                const versions = yield* Effect.orElseSucceed(runtimeEffects.versions!(latest), () => undefined);
                if (versions?.currentDataFormat === undefined || versions.latestDataFormat === undefined || versions.currentDataFormat >= versions.latestDataFormat) {
                    autoMigrationBackoff.delete(projectId);
                    autoMigrationFailures.delete(projectId);
                    return;
                }
                const report = yield* runtimeEffects.migrateData!(
                    latest,
                    latest.runtime.status === "running" ? yield* localPlacementToken(latest.id) : undefined,
                );
                autoMigrationBackoff.delete(projectId);
                autoMigrationFailures.delete(projectId);
                if (report) {
                    yield* Effect.logInfo(`Migrated bound integration data for managed Project "${projectId}" from format ${report.from} to format ${report.to}.`);
                }
            }));
        }).pipe(Effect.catch((error) => {
            if (closing) return Effect.void;
            const failure = unwrapFailure(error);
            const message = (failure instanceof Error ? failure.message : String(failure)).slice(0, 4000);
            autoMigrationFailures.set(projectId, message);
            const failures = (autoMigrationBackoff.get(projectId)?.failures ?? 0) + 1;
            const wait = Math.min(AUTO_MIGRATION_BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 10), AUTO_MIGRATION_BACKOFF_MAX_MS);
            autoMigrationBackoff.set(projectId, { failures, nextAttemptAt: Date.now() + wait });
            return Effect.logWarning(`Automatic integration data migration for managed Project "${projectId}" failed; it stays on its previous engine until retried`, failure);
        }));
    });
    const scheduleAutoMigration = Effect.fn("Projects.scheduleAutoMigration")(function* (project: ZelavisProjectRecord) {
        if (closing || !project.recipe?.managed || project.deletion || project.runtimeUpdate || project.placement) return;
        if (!runtimeEffects.migrateData || !runtimeEffects.versions) return;
        if (isUpgradeRunning(project.id) || autoMigrationRuns.has(project.id)) return;
        const backoff = autoMigrationBackoff.get(project.id);
        if (backoff && Date.now() < backoff.nextAttemptAt) return;
        const versions = yield* Effect.orElseSucceed(runtimeEffects.versions(project), () => undefined);
        if (versions?.currentDataFormat === undefined || versions.latestDataFormat === undefined || versions.currentDataFormat >= versions.latestDataFormat) return;
        const done = yield* Deferred.make<void, TaggedFailure>();
        autoMigrationRuns.set(project.id, done);
        yield* Effect.forkIn(
            autoMigrateManagedLayout(project.id).pipe(
                Effect.ensuring(Effect.sync(() => {
                    if (autoMigrationRuns.get(project.id) === done) autoMigrationRuns.delete(project.id);
                }).pipe(Effect.andThen(Deferred.succeed(done, undefined)), Effect.asVoid)),
            ),
            lifecycleScope,
        );
    });
    const maybeAutoUpdateProject = Effect.fn("Projects.maybeAutoUpdateProject")(function* (
        project: ZelavisProjectRecord,
        inventory?: ZelavisProjectVersions,
    ) {
        if (closing || project.ownerProjectId || project.deletion || project.runtimeUpdate || project.placement || isUpgradeRunning(project.id)) return;
        const policy = project.updatePolicy;
        if (!policy || policy.mode !== "auto") return;
        const currentDate = options.now?.() ?? new Date();
        const backoff = autoUpdateBackoff.get(project.id);
        if (backoff && currentDate.getTime() < backoff.nextAttemptAt) return;
        let upgradeInput: Parameters<ZelavisProjectManager["upgrade"]>[1];
        if (isNativeProject(project)) {
            if (!runtimeEffects.versions || (project.isolationMode && project.isolationMode !== "process")) return;
            const versions = inventory ?? (yield* Effect.orElseSucceed(runtimeEffects.versions(), () => undefined));
            if (!versions?.selectable) return;
            const eligible = versions.versions
                .filter((entry) => entry.status === "available" && isExactVersion(entry.version) &&
                    compareVersions(entry.version, project.engineVersion) > 0 &&
                    isAutoUpdateEligible(project.engineVersion, entry.version, policy, currentDate.getUTCHours()))
                .sort((left, right) => compareVersions(right.version, left.version));
            const target = eligible[0];
            if (!target) return;
            upgradeInput = { engineVersion: target.version, restart: true };
        } else {
            const status = project.recipeStatus;
            if (status?.state !== "upgradeAvailable") return;
            if (!isAutoUpdateEligible(project.recipe.version, status.version, policy, currentDate.getUTCHours())) return;
            upgradeInput = { restart: true };
        }
        const outcome = yield* Effect.result(manager.upgrade(project.id, upgradeInput));
        if (outcome._tag === "Success") {
            autoUpdateBackoff.delete(project.id);
        } else {
            const failures = (autoUpdateBackoff.get(project.id)?.failures ?? 0) + 1;
            const wait = Math.min(START_BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 10), START_BACKOFF_MAX_MS);
            autoUpdateBackoff.set(project.id, { failures, nextAttemptAt: currentDate.getTime() + wait });
        }
    });
    const collectMigrationTraffic = Effect.fn("Projects.collectMigrationTraffic")(function* (project: ZelavisProjectRecord) {
        const now = migrationTime();
        const hour = trafficHour(now);
        const revision = project.firecrackerMigration!.revision;
        let observed = observedMigrationTraffic.get(project.id);
        if (!observed || observed.revision !== revision || now < observed.tickAt || now - observed.tickAt > OBSERVATION_GAP_MS) {
            observed = { revision, startedAt: now, tickAt: now, hour, requests: new Map() };
            observedMigrationTraffic.set(project.id, observed);
        }
        const stored = yield* store.get(FIRECRACKER_TRAFFIC_NAMESPACE, project.id);
        const samples: MigrationTrafficSample[] = [];
        if (isObjectRecord(stored?.value) && stored.value.revision === revision && Array.isArray(stored.value.samples) && stored.value.samples.length <= MAX_TRAFFIC_SAMPLES) {
            for (const sample of stored.value.samples) if (isObjectRecord(sample) && typeof sample.hour === "number" && Number.isSafeInteger(sample.hour) &&
                typeof sample.requests === "number" && Number.isSafeInteger(sample.requests) && sample.requests >= 0) {
                samples.push({ hour: sample.hour, requests: sample.requests });
            }
        }
        if (observed.hour + 1 === hour) {
            if (trafficHour(observed.startedAt - 1) < observed.hour && !samples.some((sample) => sample.hour === observed.hour)) {
                samples.push({ hour: observed.hour, requests: observed.requests.get(observed.hour) ?? 0 });
                yield* store.set(FIRECRACKER_TRAFFIC_NAMESPACE, project.id, { revision, samples: samples.slice(-MAX_TRAFFIC_SAMPLES).map(({ hour, requests }) => ({ hour, requests })) });
            }
            observed.startedAt = hour * 3_600_000;
            observed.requests.delete(observed.hour);
            observed.hour = hour;
        }
        observed.tickAt = now;
        return lowestTrafficHour(project.firecrackerMigration!.policy, samples, now);
    });
    const migrateFirecrackerProject = Effect.fn("Projects.migrateFirecracker")(function* (id: string, revision?: string, scheduledHour?: number) {
        const host = options.firecrackerMigration!;
        yield* withProjectLifecycle(id, () => Effect.gen(function* () {
            const project = yield* requireProject(id);
            const existing = project.firecrackerMigration;
            if (!existing || project.deletion || project.isolationMode === "microvm") return;
            const continuing = hasPendingFirecrackerMigration(existing);
            if (!continuing && (revision !== existing.revision || closing || existing.status !== "watching" || !existing.policy.enabled || project.ownerProjectId ||
                project.runtimeUpdate || project.placement || project.desiredState !== "running" || isUpgradeRunning(id))) return;
            const attempt = existing.attempt ?? crypto.randomUUID().replaceAll("-", "");
            const at = () => new Date(migrationTime()).toISOString();
            const update = (status: FirecrackerMigrationState["status"], error?: string): FirecrackerMigrationState => ({
                revision: existing.revision, policy: existing.policy, status, attempt, updatedAt: at(), ...(error ? { error } : {}),
            });
            const message = (error: unknown) => {
                const cause = unwrapFailure(error);
                return (cause instanceof Error ? cause.message : "Firecracker migration failed.").slice(0, 1_000);
            };
            const hold = Deferred.makeUnsafe<void>();
            const recover = Effect.fn("Projects.recoverFirecracker")(function* (reason: string) {
                const latest = yield* requireProject(id);
                if (latest.isolationMode === "microvm") return;
                if (latest.firecrackerMigration?.attempt !== attempt) return;
                yield* write({ ...latest, firecrackerMigration: update("recovering", reason), updatedAt: at() });
                yield* integration(() => host.discard(latest, attempt));
                let snapshot = yield* runtimeEffects.status(id);
                if (snapshot.status === "running" && latest.firecrackerMigration?.status !== "preparing" && runtimeEffects.resumeIngress) {
                    yield* runtimeEffects.resumeIngress(id);
                }
                if (latest.desiredState === "running" && snapshot.status !== "running") {
                    if (options.authoritativePlacement && !(yield* ensureCommittedPlacement(id, localPlacementNodeId))) {
                        return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker rollback could not acquire the original local placement."));
                    }
                    const placement = yield* localPlacementToken(id);
                    snapshot = yield* runtimeEffects.start(latest, placement);
                    if (snapshot.status !== "running") return yield* Effect.fail(new ZelavisProjectRuntimeError("Firecracker rollback could not restart the source Project."));
                }
                yield* write(applySnapshot({ ...latest, firecrackerMigration: update("failed", reason) }, snapshot));
            });
            const run = Effect.gen(function* () {
                if (continuing) {
                    holds.set(id, hold);
                    return yield* recover(existing.error ?? "Recovered an interrupted Firecracker migration.");
                }
                if (!hasCutoverTime(scheduledHour) || (yield* runtimeEffects.status(id)).status !== "running") return;
                const candidate = yield* integration(() => host.candidate(project));
                yield* write({ ...project, firecrackerMigration: update("preparing"), updatedAt: at() });
                yield* integration(() => host.prepare(candidate, attempt));
                if (!hasCutoverTime(scheduledHour)) {
                    yield* integration(() => host.discard(candidate, attempt));
                    yield* write({ ...project, firecrackerMigration: { revision: existing.revision, policy: existing.policy, status: "watching", updatedAt: at() } });
                    return;
                }
                holds.set(id, hold);
                yield* write({ ...project, firecrackerMigration: update("transferring"), updatedAt: at() });
                if (!runtimeEffects.quiesceIngress) return yield* Effect.fail(new ZelavisProjectRuntimeError("The source Project runtime cannot drain its ingress."));
                yield* runtimeEffects.quiesceIngress(id);
                const stopped = yield* stopPlacedRuntime(id);
                if (stopped.status !== "stopped") return yield* Effect.fail(new ZelavisProjectRuntimeError("The source Project did not confirm shutdown."));
                if (options.authoritativePlacement && !(yield* ensureCommittedPlacement(id, localPlacementNodeId))) {
                    return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker migration could not acquire local placement."));
                }
                const ready = yield* integration(() => host.transfer(candidate, attempt));
                if (ready.status !== "running" || !ready.url) return yield* Effect.fail(new ZelavisProjectRuntimeError("The Firecracker guest did not pass verification."));
                if (options.authoritativePlacement && !(yield* localPlacementToken(id))) {
                    return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker migration lost its local placement before cutover."));
                }
                if (trafficHour(migrationTime()) !== scheduledHour) {
                    return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker verification finished after the scheduled hour."));
                }
                // This one Project-row write publishes the new writer and completes
                // the attempt. Recovery checks that commit before touching either disk.
                yield* write(applySnapshot({ ...candidate, firecrackerMigration: update("migrated") }, ready));
                observedMigrationTraffic.delete(id);
            });
            yield* run.pipe(Effect.catch((failure) => Effect.gen(function* () {
                if (continuing) return yield* Effect.logWarning(`Firecracker migration recovery remains pending for Project "${id}".`, failure);
                const latest = yield* requireProject(id);
                if (latest.isolationMode === "microvm") return;
                if (latest.firecrackerMigration?.attempt !== attempt) {
                    yield* write({ ...latest, firecrackerMigration: update("failed", message(failure)), updatedAt: at() });
                    return;
                }
                yield* recover(message(failure)).pipe(Effect.catch((error) => Effect.logWarning(`Firecracker migration recovery remains pending for Project "${id}".`, error)));
            })), Effect.ensuring(Effect.sync(() => {
                holds.delete(id);
                Deferred.doneUnsafe(hold, Effect.void);
            })));
        }));
    });
    const scheduleFirecrackerMigration = Effect.fn("Projects.scheduleFirecrackerMigration")(function* (existing: readonly ZelavisSystemStoreRecord[]) {
        if (!options.firecrackerMigration || closing) return;
        const projects: ZelavisProjectRecord[] = [];
        for (const record of existing) {
            if (!isObjectRecord(record.value) || !record.value.firecrackerMigration) continue;
            const result = yield* Effect.result(evaluate(() => normalizeStoredProject(record.value).project));
            if (result._tag === "Success") projects.push(result.success);
        }
        const recovery = projects.find(project => hasPendingFirecrackerMigration(project.firecrackerMigration));
        let selected = recovery?.id;
        let scheduledHour: number | undefined;
        let revision: string | undefined;
        for (const project of projects) {
            if (project.firecrackerMigration!.status !== "watching" || !project.firecrackerMigration!.policy.enabled || project.deletion || project.placement ||
                project.runtime.status !== "running" || project.desiredState !== "running") {
                observedMigrationTraffic.delete(project.id);
                continue;
            }
            const quiet = yield* collectMigrationTraffic(project);
            const hour = trafficHour(migrationTime());
            if (!selected && quiet !== undefined && quiet === hour % 24 && hasCutoverTime(hour)) { selected = project.id; scheduledHour = hour; revision = project.firecrackerMigration!.revision; }
        }
        if (!selected || activeFirecrackerJob) return;
        activeFirecrackerJob = true;
        yield* Effect.forkIn(migrateFirecrackerProject(selected, revision, scheduledHour).pipe(
            Effect.catch((error) => Effect.logWarning("Firecracker migration could not complete its lifecycle transition.", error)),
            Effect.ensuring(Effect.sync(() => { activeFirecrackerJob = false; })),
        ), lifecycleScope);
    });
    const reconcileFleet = Effect.fn("Projects.reconcileFleet")(function* () {
                yield* refreshRecipes();
                const existing = (yield* store.list(PROJECTS_NAMESPACE));
                const nativeInventory = runtimeEffects.versions && existing.some(record =>
                    isObjectRecord(record.value) && record.value.kind === "zelavis" &&
                    isObjectRecord(record.value.updatePolicy) && record.value.updatePolicy.mode === "auto")
                    ? yield* Effect.orElseSucceed(runtimeEffects.versions(), () => undefined)
                    : undefined;
                yield* scheduleFirecrackerMigration(existing).pipe(
                    Effect.catch((error) => Effect.logWarning("Firecracker migration scheduling will retry on the next reconciliation.", error)),
                );
                const placement = (yield* resolvePlacementDecisions(existing));
                (yield* mapWithConcurrency(existing, startupConcurrency, Effect.fn("Projects.transition")(function* (record: ZelavisSystemStoreRecord) {
                    if (closing) {
                        return;
                    }
                    const normalized = (yield* evaluate(() => normalizeStoredProject(record.value)));
                    let project = normalized.project;
                    if (project.capabilities.unavailableReason) return;
                    if (hasPendingFirecrackerMigration(project.firecrackerMigration)) return;
                    const repaired = normalized.repaired;
                    if (repaired) {
                        const latest = yield* withProjectLifecycle(project.id, () => Effect.gen(function* () {
                            const current = yield* read(project.id);
                            return current ? yield* write(current) : undefined;
                        }));
                        if (!latest) return;
                        project = latest;
                    }
                    if (project.deletion) {
                        (yield* Effect.catch(manager.remove(project.id), Effect.fn("Projects.recover")(function* () { return undefined; })));
                        return;
                    }
                    if (project.runtimeUpdate) {
                        const recovery = yield* Effect.result(withProjectLifecycle(project.id, Effect.fn("Projects.reconcileUpdate")(function* () {
                            const latest = yield* requireProject(project.id);
                            if (latest.deletion) return latest;
                            return yield* recoverProjectUpdate(latest);
                        })));
                        if (recovery._tag === "Failure") {
                            yield* Effect.logWarning(`The unfinished update of Project "${project.id}" could not be settled yet; the next reconciliation tries again`, recovery.failure);
                            return;
                        }
                        project = recovery.success;
                    }
                    if (project.desiredState !== "running") {
                        // Adoption can hand back a Project the operator has since
                        // stopped: it kept running because nothing was there to stop it,
                        // and the Platform now has the handle it was missing. Leaving it
                        // running would make "stopped" mean "stopped, unless it happened
                        // to survive a crash".
                        const running = (yield* runtimeEffects.status(project.id));
                        if (running.status === "running" || running.status === "starting") {
                            // `stop` takes the lifecycle lock itself. Wrapping it here
                            // deadlocks: the queue is per Project, and the outer entry
                            // would wait for an inner one that cannot start until it
                            // returns.
                            (yield* Effect.catch(manager.stop(project.id), Effect.fn("Projects.recover")(function* () { return undefined; })));
                        }
                        if (!placement.blocked.has(project.id) && !placement.elsewhere.has(project.id)) {
                            yield* maybeAutoUpdateProject(project, nativeInventory);
                            yield* scheduleAutoMigration(project);
                        }
                        return;
                    }
                    // The backstop for a change of writer the lease routes' hook missed (a restart, a lost call).
                    if (guard) yield* Effect.catch(followWriter(project.id), (error) => Effect.logWarning(`Following the writer lease of Project "${project.id}" failed; the next reconciliation tries again`, error));
                    if (yield* standbyRecovers(project.id).pipe(Effect.catch((error) => Effect.as(Effect.logWarning(`Reading the writer lease of Project "${project.id}" failed; this reconciliation restarts its writer where it is placed`, error), false)))) return;
                    if (placement.blocked.has(project.id)) {
                        // Left stopped rather than started somewhere its placement group
                        // does not permit. `desiredState` stays "running", so the next
                        // reconcile starts it as soon as its owner can be placed.
                        return;
                    }
                    const assignedNodeId = placement.elsewhere.get(project.id);
                    if (assignedNodeId !== undefined) {
                        // Under the lifecycle lock and from the record as it is now, like every other transition: a
                        // read refreshing the record would otherwise save the old one over the new placement, and a
                        // Project stopped since the pass planned would be started again.
                        yield* withProjectLifecycle(project.id, Effect.fn("Projects.reconcileDispatch")(function* () {
                            const current = yield* read(project.id);
                            if (closing || !current || current.deletion || current.runtimeUpdate || current.desiredState !== "running" ||
                                hasPendingFirecrackerMigration(current.firecrackerMigration) || movedFrom(current.id, assignedNodeId)) return;
                            yield* dispatchElsewhere(current, assignedNodeId);
                        }));
                        return;
                    }
                    const backoff = startBackoff.get(project.id);
                    if (backoff && Date.now() < backoff.nextAttemptAt) return;
                    const snapshot = (yield* runtimeEffects.status(project.id));
                    const replicaNodes = placement.targets.get(project.id);
                    const settled = (state: ZelavisProjectRuntimeSnapshot) => state.status === "running" &&
                        (!replicaNodes || (!replicaNodes.some(node => node !== localPlacementNodeId) && state.readyReplicas === replicaNodes.length &&
                            replicaNodes.every((node, slot) => state.replicaNodes?.[slot] === node)));
                    if (!closing && !settled(snapshot) &&
                        snapshot.status !== "starting") {
                        // Placement was decided once for the whole fleet above, so this
                        // starts locally rather than re-planning per Project — but it
                        // still takes the Project's lifecycle lock. Reconciliation runs
                        // concurrently with whatever an operator is doing, and a start
                        // interleaved with another start or a stop leaves the System
                        // Store describing a process that is not what is running.
                        const attempt = yield* Effect.result(withProjectLifecycle(project.id, Effect.fn("Projects.reconcileStart")(function* () {
                            // Creation or an operator transition may finish while this pass waits for its permit.
                            const current = yield* read(project.id);
                            if (closing || !current || current.deletion || current.desiredState !== "running" || hasPendingFirecrackerMigration(current.firecrackerMigration) ||
                                movedFrom(current.id, localPlacementNodeId)) return;
                            const latest = yield* runtimeEffects.status(project.id);
                            if (latest.status === "starting" || settled(latest)) return;
                            if (latest.status === "running" && projectReplicaRequest(current).capabilities.statelessRuntimeReplicas) {
                                // Keep the healthy instances routable if repairing a peer fails.
                                const placement = yield* localPlacementToken(current.id);
                                const repaired = yield* runtimeEffects.start(current, placement, { replicaNodes });
                                yield* write(applySnapshot(current, repaired));
                                return;
                            }
                            yield* startLocally(project.id, replicaNodes);
                        })));
                        if (attempt._tag === "Success") {
                            startBackoff.delete(project.id);
                        } else {
                            // The failure and its reason are already on the Project record.
                            const failures = (startBackoff.get(project.id)?.failures ?? 0) + 1;
                            const wait = Math.min(START_BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 20), START_BACKOFF_MAX_MS);
                            startBackoff.set(project.id, { failures, nextAttemptAt: Date.now() + wait });
                            return;
                        }
                    }
                    yield* maybeAutoUpdateProject(project, nativeInventory);
                    yield* scheduleAutoMigration(project);
                })));
            });
    const startPlaced = Effect.fn("Projects.startPlaced")(function* (id: string) {
                const placed = (yield* requireProject(id));
                (yield* evaluate(() => assertProjectIsOperable(placed, "started")));
                // An explicit start is still subject to placement. Told to run a Project
                // this host is not placed to run, saying so is the only answer that does
                // not quietly contradict the Fabric.
                const { assignedNodeId, replicaNodes } = yield* resolveAssignedNodeElsewhere(placed.id);
                if (assignedNodeId !== undefined) {
                    (yield* dispatchElsewhere(placed, assignedNodeId));
                    const dispatched = options.authoritativePlacement
                        ? options.dispatch?.()?.dispatchStartFenced !== undefined &&
                            options.dispatch?.()?.dispatchStopFenced !== undefined &&
                            options.dispatch?.()?.dispatchLeaseFenced !== undefined &&
                            options.dispatch?.()?.authorizeDispatch !== undefined
                        : options.dispatch?.()?.dispatchStart !== undefined;
                    if (!dispatched) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`Project "${placed.id}" is placed on node "${assignedNodeId}", which this host cannot start Projects on.`)));
                    }
                    const dispatchedProject = (yield* requireProject(id));
                    if (dispatchedProject.placement?.error) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(dispatchedProject.placement.error)));
                    }
                    return dispatchedProject;
                }
                return (yield* startLocally(id, replicaNodes));
    });
    /**
     * A running Project crosses to a recipe of another layout that takes it over (an app made by an earlier,
     * hand-written runtime). Everything that can be done while it serves is done first: the new recipe's
     * programs are fetched and the host is checked. Then its public requests are held, its processes are
     * stopped, the new recipe takes its folders over (journaled renames, nothing read or rewritten) and
     * starts, and the requests go on to it. Visitors wait for that moment; none is refused. If anything
     * fails the folders go back, the earlier recipe is prepared and started again, and the error is reported.
     * The record says "running" throughout, so the Project's preview address never closes.
     */
    const crossLive = Effect.fn("Projects.crossLive")(function* (project: ZelavisProjectRecord, candidate: ZelavisProjectRecord, upgraded: ZelavisProjectRecord) {
        if (runtimeEffects.prefetchUpdate) yield* runtimeEffects.prefetchUpdate(project, candidate);
        const placement = yield* localPlacementToken(project.id);
        const hold = Deferred.makeUnsafe<void>();
        holds.set(project.id, hold);
        return yield* Effect.gen(function* () {
            // Requests already inside the Project finish before its processes stop; new ones wait at the hold.
            yield* Effect.sleep(CROSSING_DRAIN_MS);
            yield* runtimeEffects.stop(project.id);
            const crossed = yield* Effect.exit(Effect.gen(function* () {
                yield* runtimeEffects.prepare(candidate, candidate.recipe);
                return yield* runtimeEffects.start(candidate, placement);
            }));
            if (Exit.isSuccess(crossed)) {
                const written = yield* write(applySnapshot(upgraded, crossed.value));
                yield* (runtimeEffects.commitUpgrade?.(project.id) ?? Effect.void).pipe(Effect.orElseSucceed(() => undefined));
                return written;
            }
            // The folders go back first, then the earlier recipe is prepared and run again where it was.
            yield* (runtimeEffects.abandonUpgrade?.(project.id) ?? Effect.void).pipe(Effect.orElseSucceed(() => undefined));
            const restored = yield* Effect.exit(Effect.gen(function* () {
                yield* runtimeEffects.prepare(project, project.recipe);
                return yield* runtimeEffects.start(project, placement);
            }));
            yield* write(Exit.isSuccess(restored)
                ? applySnapshot(project, restored.value)
                : { ...project, runtime: { driver: runtime.name, status: "failed", error: String(Cause.squash(restored.cause)).slice(0, 4000) }, updatedAt: new Date().toISOString() });
            return yield* Effect.failCause(crossed.cause);
        }).pipe(Effect.ensuring(Effect.sync(() => {
            if (holds.get(project.id) === hold) holds.delete(project.id);
            Deferred.doneUnsafe(hold, Effect.void);
        })));
    });
    /**
     * Decision 9: the Platform never orders a promotion. It learns of one from the lease record, and moves the Project's
     * placement to the node the lease names, where the Project starts under that placement. The previous writer is fenced
     * twice over: its writes by the lease epoch (it stops when superseded), its placement by the epoch it no longer holds.
     */
    const followWriter = Effect.fn("Projects.followWriterLease")(function* (id: string): Effect.fn.Return<void, TaggedFailure> {
        const authority = options.authoritativePlacement;
        if (!guard || !authority || closing) return;
        const leaseOf = Effect.fn("Projects.leaseOf")(function* () {
            const read = yield* Effect.mapError(guard.leases.read(id), (cause) => new IntegrationFailure(cause));
            return read !== undefined && read.lease.expiresAt > Date.now() ? read.lease : undefined;
        });
        // Cheap and lock-free first: the start of a Project holds its lifecycle while it waits for this very lease.
        const wanted = yield* leaseOf();
        const placed = wanted === undefined ? undefined : yield* integration(() => authority.current(id));
        if (!wanted || !placed || placed.state !== "active" || placed.nodeId === wanted.owner) return;
        const standby = yield* integration(() => guard.standbys.read(id));
        if (!standby || standby.nodeId !== wanted.owner) {
            yield* Effect.logWarning(`Project "${id}" is placed on node "${placed.nodeId}" but its writer lease names node "${wanted.owner}", which is not its standby; the placement is left where it is.`);
            return;
        }
        yield* withProjectLifecycle(id, () => Effect.gen(function* () {
            const lease = yield* leaseOf();
            const current = yield* integration(() => authority.current(id));
            const token = ownedPlacements.get(id);
            if (!lease || !current || current.state !== "active" || current.nodeId === lease.owner || !token || token.nodeId !== current.nodeId) return;
            const dispatcher = options.dispatch?.();
            const toLocal = lease.owner === localPlacementNodeId;
            if (!toLocal && (!dispatcher?.dispatchStartFenced || !dispatcher.dispatchLeaseFenced || !dispatcher.authorizeDispatch)) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${id}" cannot be started on node "${lease.owner}" from this host.`));
            }
            const released = yield* integration(() => authority.release(token));
            if (!released.granted) return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${id}" lost placement authority while following its writer.`));
            ownedPlacements.delete(id);
            const acquired = yield* integration(() => authority.acquire({ projectId: id, nodeId: lease.owner, ownerSession: placementSession, expectedEpoch: released.placement.epoch, leaseMs: placementLeaseMs }));
            if (!acquired.granted) return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${id}" could not be placed on node "${lease.owner}" (${acquired.reason}).`));
            const moved = { projectId: id, nodeId: acquired.placement.nodeId, ownerSession: placementSession, epoch: acquired.placement.epoch };
            ownedPlacements.set(id, moved);
            if (toLocal) {
                // Back on this host's own node: its driver replaces the standby it ran with the writer, under the placement just committed,
                // and starting it runs a new standby on the node the writer left.
                yield* startLocally(id);
            } else {
                yield* integration(() => dispatcher!.dispatchLeaseFenced!(acquired.placement));
                const env = yield* integration(() => guard.environment(id, lease.owner, "writer"));
                const authorization = yield* integration(() => dispatcher!.authorizeDispatch!({ action: "start", placement: moved, lease: env }));
                yield* integration(() => dispatcher!.dispatchStartFenced!({ projectId: id, nodeId: lease.owner, placement: moved, authority: authorization }));
                yield* integration(() => guard.standbys.write({ projectId: id, nodeId: lease.owner, writerEpoch: moved.epoch, state: "promoted" }));
                // The node the writer left follows the new one: the Project keeps a standby after a failover.
                yield* startStandbyFor(id, lease.owner, moved.epoch);
            }
            writersStartedHere.add(id);
            const project = yield* read(id);
            if (project && !toLocal) yield* write({ ...project, placement: { nodeId: lease.owner, dispatchedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() });
        }));
    });
    /** Runs work the Platform started itself. Closing cancels it and waits until its call in progress has ended. */
    const untilClose = (work: Effect.Effect<void, TaggedFailure>): Effect.Effect<void, TaggedFailure> => Effect.acquireUseRelease(
        Effect.forkIn(work, lifecycleScope),
        fiber => Fiber.join(fiber).pipe(Effect.catchCause(cause =>
            // A non-cancellable preparation may fail as shutdown interrupts its owner, producing a combined failure
            // cause. The work is cancelled; resource cleanup still runs separately and retains its own failures.
            closing ? Effect.void : Effect.failCause(cause))),
        Fiber.interrupt,
    );
    /**
     * Whether a reconciliation leaves this Project's writer alone because recovering it is its standby's. True while a
     * writer this session started still has a live lease and a standby stands by: either the writer is running (nothing
     * to do) or it has died and its lease is running out, and then the standby promotes and `followWriter` moves the
     * placement. Restarting it in place as well would race the standby, and which of the two won would depend on where
     * the reconciliation timer happened to be. Once the lease has lapsed without a promotion (the standby was not level,
     * or is gone too), the next reconciliation restarts the writer where it was placed.
     */
    const standbyRecovers = Effect.fn("Projects.standbyRecovers")(function* (id: string): Effect.fn.Return<boolean, TaggedFailure> {
        if (!guard || !writersStartedHere.has(id)) return false;
        const standby = yield* integration(() => guard.standbys.read(id));
        if (!standby || standby.state !== "dispatched") return false;
        const read = yield* Effect.mapError(guard.leases.read(id), (cause) => new IntegrationFailure(cause));
        return read !== undefined && read.lease.expiresAt > Date.now() && read.lease.owner !== standby.nodeId;
    });
    const withLiveProject: ZelavisProjectManager["withLiveProject"] = (id, mutate) => Effect.gen(function* () {
        const projectId = yield* evaluate(() => normalizeProjectId(id));
        return yield* withProjectLifecycle(projectId, () => Effect.gen(function* () {
            const project = yield* requireProject(projectId);
            if (project.deletion) {
                return yield* Effect.fail(new ZelavisProjectConflictError("The Project is being deleted."));
            }
            return yield* mutate(project);
        }));
    });
    const create = Effect.fn("Projects.create")(function* (input: Parameters<ZelavisProjectManager["create"]>[0], cloneSource?: ZelavisProjectRecord) {
            const name = yield* evaluate(() => normalizeProjectName(input.name));
            const id = yield* evaluate(() => normalizeProjectId(input.id ?? name));
            const rawInput = input as unknown as Record<string, unknown>;
            if (rawInput.start !== undefined && typeof rawInput.start !== "boolean") {
                return yield* Effect.fail(new ZelavisProjectValidationError("Project start must be a boolean."));
            }
            const hasRecipeName = rawInput.recipeName !== undefined;
            if (hasRecipeName) {
                if (typeof rawInput.recipeName !== "string" || !rawInput.recipeName.trim()) {
                    return yield* Effect.fail(new ZelavisProjectValidationError("Project recipeName must be a non-empty string."));
                }
                if (rawInput.engineVersion !== undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError("engineVersion cannot be combined with recipeName."));
                }
            } else {
                if (rawInput.method !== undefined || rawInput.softwareVersion !== undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError("Install method and softwareVersion require a recipeName."));
                }
                if (rawInput.engineVersion !== undefined && !isExactVersion(rawInput.engineVersion)) {
                    return yield* Effect.fail(new ZelavisProjectValidationError("Engine selection requires an exact version."));
                }
            }
            const requestedRecipeName = hasRecipeName ? (rawInput.recipeName as string).trim() : undefined;
            const requestedEngineVersion = !hasRecipeName ? (rawInput.engineVersion as string | undefined) : undefined;
            let recipe: ZelavisProjectRecipeLock | undefined;
            if (requestedRecipeName !== undefined) {
                if (options.acquireRecipe) yield* integration(() => options.acquireRecipe!(requestedRecipeName));
                yield* refreshRecipes();
                const projectRecipe = projectRecipeMap.get(requestedRecipeName);
                if (!projectRecipe) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${requestedRecipeName}" was not found.`));
                }
                // A catalogue entry only advertises that a package can be acquired; its install methods live in the package
                // itself, so a Project locked from it would have none and could never start.
                if (projectRecipe.status === "available" && projectRecipe.specifier?.startsWith("npm:") && projectRecipe.service.project?.install === undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${requestedRecipeName}" is not installed yet; install it from the Marketplace, then create the Project.`));
                }
                recipe = yield* evaluate(() => recipeLockFromRegistryEntry(projectRecipe));
                const install = yield* selectInstall(projectRecipe, { method: input.method, softwareVersion: input.softwareVersion });
                if (install) recipe = { ...recipe, install };
            }
            const ownerProjectId = input.ownerProjectId
                ? (yield* evaluate(() => normalizeProjectId(input.ownerProjectId!)))
                : undefined;
            if (ownerProjectId) {
                if (ownerProjectId === id) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${id}" cannot own itself.`));
                }
                const owner = yield* read(ownerProjectId);
                if (!owner) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Owner Project "${ownerProjectId}" was not found.`));
                }
                if (owner.ownerProjectId) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${ownerProjectId}" is itself owned, and nested ownership is not supported yet.`));
                }
                if (owner.deletion) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Owner Project "${ownerProjectId}" is being deleted.`));
                }
            }
            return yield* withProjectLifecycle(id, Effect.fn("Projects.provision")(function* () {
                const assign = Effect.gen(function* () {
                    let descriptor: ZelavisProjectDescriptor;
                    if (recipe === undefined) {
                        const assignment = yield* selectRuntimeAssignment({ kind: "zelavis" }, defaultRuntimeKind, requestedEngineVersion, ownerProjectId);
                        if (assignment.runtimeKind !== "native") {
                            return yield* Effect.fail(new ZelavisProjectValidationError(`Native Zelavis Projects require runtimeKind "native".`));
                        }
                        const provisional: ZelavisProjectDescriptor = {
                            id,
                            ...(ownerProjectId ? { ownerProjectId } : {}),
                            name,
                            kind: "zelavis",
                            engineVersion: requestedEngineVersion ?? ZELAVIS_VERSION,
                            ...assignment,
                        };
                        if (requestedEngineVersion !== undefined && !runtimeEffects.resolveVersion) {
                            if (requestedEngineVersion !== ZELAVIS_VERSION) {
                                return yield* Effect.fail(new ZelavisProjectValidationError("This runtime cannot select an independent engine version."));
                            }
                        }
                        const selection = runtimeEffects.resolveVersion
                            ? yield* runtimeEffects.resolveVersion(provisional, requestedEngineVersion)
                            : undefined;
                        if (requestedEngineVersion !== undefined && runtimeEffects.resolveVersion && !selection) {
                            return yield* Effect.fail(new ZelavisProjectValidationError("Engine version selection requires an installed native Zelavis runtime."));
                        }
                        const engineVersion = selection?.engineVersion ?? requestedEngineVersion ?? ZELAVIS_VERSION;
                        if (!isExactVersion(engineVersion)) {
                            return yield* Effect.fail(new ZelavisProjectValidationError("Engine selection requires an exact version."));
                        }
                        if (cloneSource && isNativeProject(cloneSource) && cloneSource.engineVersion !== engineVersion) {
                            return yield* Effect.fail(new ZelavisProjectConflictError(`Cloning Project "${cloneSource.id}" requires engine version ${cloneSource.engineVersion}, not ${engineVersion}.`));
                        }
                        descriptor = {
                            id,
                            ...(ownerProjectId ? { ownerProjectId } : {}),
                            name,
                            kind: "zelavis",
                            engineVersion,
                            ...assignment,
                        };
                    } else {
                        const assignment = yield* selectRuntimeAssignment({ kind: "recipe", recipe }, defaultRuntimeKind, undefined, ownerProjectId);
                        descriptor = {
                            id,
                            ...(ownerProjectId ? { ownerProjectId } : {}),
                            name,
                            kind: projectKindForRecipe(recipe.name),
                            recipe,
                            ...assignment,
                        };
                    }
                    if (cloneSource && (cloneSource.runtimeKind !== descriptor.runtimeKind ||
                        (cloneSource.isolationMode ?? "process") !== "process" || (descriptor.isolationMode ?? "process") !== "process")) {
                        return yield* Effect.fail(new ZelavisProjectConflictError("Cloning isolated Project storage requires an explicit data transfer."));
                    }
                    // Refused before the identifier is claimed: nothing is provisioned for a
                    // Project this server cannot run with the isolation its recipe requires.
                    const isolation = assessIsolation(descriptor);
                    if (isolation && !isolation.satisfied) {
                        return yield* Effect.fail(new ZelavisProjectIsolationError(`Project recipe "${descriptor.recipe!.name}"`, isolation));
                    }
                    const now = new Date().toISOString();
                    const project: ZelavisProjectRecord = {
                        ...descriptor,
                        capabilities: runtime.capabilities(descriptor),
                        ...(isolation ? { isolation } : {}),
                        desiredState: input.start === false ? "stopped" : "running",
                        runtime: {
                            driver: runtime.name,
                            status: "provisioning",
                        },
                        createdAt: now,
                        updatedAt: now,
                    };
                    if ((project.isolationMode === "container" || project.recipe?.install?.httpModule) && runtimeEffects.preflight) yield* runtimeEffects.preflight(project);
                    // Claim the identifier atomically after checking the effective isolation policy.
                    const claim = yield* store.setIfAbsent(PROJECTS_NAMESPACE, id, toStoreValue(project));
                    if (!claim.created) {
                        return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${id}" already exists.`));
                    }
                    return project;
                });
                const permit = options.isolationPolicyPermit;
                let project = yield* (permit ? permit.withPermit(assign) : assign);
                return yield* Effect.catch(Effect.gen(function* () {
                    (yield* runtimeEffects.prepare(project, project.recipe));
                    project = (yield* write({
                        ...project,
                        runtime: { driver: runtime.name, status: "stopped" },
                        updatedAt: new Date().toISOString(),
                    }));
                    if (input.start === false) return project;
                    return yield* startPlaced(id);
                }), Effect.fn("Projects.recover")(function* (error) {
                    project = (yield* write({
                        ...project,
                        desiredState: "stopped",
                        runtime: {
                            driver: runtime.name,
                            status: "failed",
                            error: error instanceof Error ? error.message : String(error),
                        },
                        updatedAt: new Date().toISOString(),
                    }));
                    return (yield* Effect.fail(error));
                }));
            }));
        });
    const manager: EffectOperations<Omit<ZelavisProjectManager, "withLiveProject" | "observeProjectTraffic">> = {
        runtime: {
            driver: runtime.name,
            availableKinds: availableRuntimeKinds,
        },
        list: Effect.fn("Projects.list")(function* (options?: Parameters<ZelavisProjectManager["list"]>[0]) {
            yield* refreshRecipes(RECIPE_LABEL_MAX_AGE_MS);
            const records = yield* store.list(PROJECTS_NAMESPACE);
            const projects = yield* mapWithConcurrency(records, startupConcurrency, Effect.fn("Projects.transition")(function* (record: ZelavisSystemStoreRecord) {
                const { project } = yield* evaluate(() => normalizeStoredProject(record.value));
                return yield* refresh(project.id, false);
            }));
            const presentProjects = projects.filter((project): project is ZelavisProjectRecord => project !== undefined);
            const visible = options?.includeOwned
                ? presentProjects
                : presentProjects.filter((project) => project.ownerProjectId === undefined);
            return visible.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
        }),
        listOwned: Effect.fn("Projects.listOwned")(function* (ownerProjectId: Parameters<ZelavisProjectManager["listOwned"]>[0]) {
            const owner = yield* evaluate(() => normalizeProjectId(ownerProjectId));
            const all = yield* manager.list({ includeOwned: true });
            return all.filter((project) => project.ownerProjectId === owner);
        }),
        get: Effect.fn("Projects.get")(function* (id: Parameters<ZelavisProjectManager["get"]>[0]) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            yield* refreshRecipes(RECIPE_LABEL_MAX_AGE_MS);
            if (isUpgradeRunning(projectId) || autoMigrationRuns.has(projectId)) return yield* refresh(projectId, false);
            return yield* withProjectLifecycle(projectId, () => refresh(projectId, true));
        }),
        view: Effect.fn("Projects.view")(function* (id: Parameters<ZelavisProjectManager["view"]>[0]) {
            return yield* refresh(yield* evaluate(() => normalizeProjectId(id)), false);
        }),
        versions: Effect.fn("Projects.versions")(function* (id?: string) {
            const unavailable = { selectable: false, reason: "This runtime cannot select independent engine versions.", versions: [] };
            if (id === undefined) return yield* (runtimeEffects.versions?.() ?? Effect.succeed(unavailable));
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            return yield* withProjectLifecycle(projectId, () => Effect.gen(function* () {
                const project = yield* requireProject(projectId);
                if (project.placement) return { selectable: false, reason: "Version selection requires the Project's local runtime catalog.", versions: [] };
                return yield* (runtimeEffects.versions?.(project) ?? Effect.succeed(unavailable));
            }));
        }),
        setupValues: Effect.fn("Projects.setupValues")(function* (id: string, options?: { readonly reveal?: boolean }) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            const project = yield* requireProject(projectId);
            yield* evaluate(() => assertProjectIsOperable(project, "read"));
            if (!runtimeEffects.setupValues) return [];
            return yield* runtimeEffects.setupValues(projectId, { reveal: options?.reveal === true });
        }),
        retainedData: Effect.fn("Projects.retainedData")(function* (id: string) {
            const project = yield* requireProject(yield* evaluate(() => normalizeProjectId(id)));
            const list = runtimeEffects.retainedData;
            return list === undefined ? [] : yield* list(project.id);
        }),
        removeRetainedData: Effect.fn("Projects.removeRetainedData")(function* (id: string, name: string) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            yield* withProjectLifecycle(projectId, Effect.fn("Projects.transition")(function* () {
                const project = yield* requireProject(projectId);
                yield* evaluate(() => assertProjectIsOperable(project, "changed"));
                if (project.runtimeUpdate) return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${projectId}" has an unfinished update; retained data is kept until it is settled.`));
                const remove = runtimeEffects.removeRetainedData;
                if (remove === undefined) return yield* Effect.fail(new ZelavisProjectValidationError("This Project's runtime keeps no retained data."));
                yield* remove(projectId, name).pipe(Effect.mapError((error) => error instanceof Error && error._tag === "DataSwapFailure" ? new ZelavisProjectValidationError(error.message) : error));
            }));
        }),
        restoreBackup: Effect.fn("Projects.restoreBackup")(function* (
            id: Parameters<ZelavisProjectManager["restoreBackup"]>[0],
            input: Parameters<ZelavisProjectManager["restoreBackup"]>[1],
        ) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            yield* clearStartBackoff(projectId);
            return yield* withProjectLifecycle(projectId, Effect.fn("Projects.restoreBackupTransition")(function* () {
                const project = yield* requireProject(projectId);
                yield* evaluate(() => assertProjectIsOperable(project, "restored"));
                if (project.runtimeUpdate) {
                    return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${projectId}" has an unfinished update; settle it before restoring a backup.`));
                }
                if (!project.recipe?.managed || !runtimeEffects.restoreBackup) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is not a managed app.`));
                }
                if (project.placement) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is placed on node "${project.placement.nodeId}" and cannot be restored from this host.`));
                }
                const wasRunning = project.runtime.status === "running";
                if (!wasRunning) {
                    if (options.authoritativePlacement) {
                        const planned = yield* resolvePlacementDecisions(yield* store.list(PROJECTS_NAMESPACE), {
                            alsoPlan: projectId, mustBeLocal: projectId,
                        });
                        if (planned.blocked.has(projectId) || planned.elsewhere.has(projectId)) {
                            return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" has no local Fabric placement for restore.`));
                        }
                    }
                    const placement = yield* localPlacementToken(projectId);
                    return yield* Effect.gen(function* () {
                        yield* runtimeEffects.stop(projectId);
                        return yield* runtimeEffects.restoreBackup!(projectId, input, placement);
                    }).pipe(Effect.ensuring(placement ? stopPlacedRuntime(projectId).pipe(
                        Effect.asVoid,
                        Effect.catch(error => Effect.logWarning(`Could not release the restore placement for Project "${projectId}".`, error)),
                    ) : Effect.void));
                }
                const placement = yield* localPlacementToken(projectId);
                const hold = Deferred.makeUnsafe<void>();
                holds.set(projectId, hold);
                return yield* Effect.gen(function* () {
                    yield* Effect.sleep(CROSSING_DRAIN_MS);
                    yield* runtimeEffects.stop(projectId);
                    const restored = yield* Effect.exit(runtimeEffects.restoreBackup!(projectId, input, placement));
                    const started = yield* Effect.exit(Effect.gen(function* () {
                        yield* runtimeEffects.prepare(project, project.recipe);
                        return yield* runtimeEffects.start(project, placement);
                    }));
                    if (Exit.isSuccess(started)) {
                        yield* write(applySnapshot(project, started.value));
                    } else {
                        yield* write({
                            ...project,
                            runtime: { driver: runtime.name, status: "failed", error: String(Cause.squash(started.cause)).slice(0, 4000) },
                            updatedAt: new Date().toISOString(),
                        });
                    }
                    if (Exit.isFailure(restored)) return yield* Effect.failCause(restored.cause);
                    if (Exit.isFailure(started)) return yield* Effect.failCause(started.cause);
                    return restored.value;
                }).pipe(Effect.ensuring(Effect.sync(() => {
                    if (holds.get(projectId) === hold) holds.delete(projectId);
                    Deferred.doneUnsafe(hold, Effect.void);
                })));
            }));
        }),
        switchVersion: Effect.fn("Projects.switchVersion")(function* (id: string, version: string) {
            yield* evaluate(() => { if (!isExactVersion(version)) throw new ZelavisProjectValidationError("Engine selection requires an exact version."); });
            const project = yield* requireProject(yield* evaluate(() => normalizeProjectId(id)));
            if (!isNativeProject(project)) {
                return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${project.id}" is recipe-backed and cannot switch its Zelavis engine version directly.`));
            }
            return yield* manager.upgrade(id, { engineVersion: version });
        }),
        clone: Effect.fn("Projects.clone")(function* (sourceId: string, rawInput?: ZelavisProjectCloneInput) {
            const normalizedSourceId = yield* evaluate(() => normalizeProjectId(sourceId));
            const source = yield* requireProject(normalizedSourceId);
            yield* evaluate(() => assertProjectIsOperable(source, "cloned"));
            const now = options.now?.() ?? new Date();
            const cloneInput = yield* evaluate(() => {
                try {
                    return normalizeProjectCloneInput(source, rawInput, now);
                } catch (error) {
                    if (error instanceof ZelavisCloneValidationError) {
                        throw new ZelavisProjectValidationError(error.message);
                    }
                    throw error;
                }
            });
            const createInput: ZelavisProjectCreateInput = isNativeProject(source)
                ? {
                    ...(cloneInput.id !== undefined ? { id: cloneInput.id } : {}),
                    name: cloneInput.name,
                    engineVersion: source.engineVersion,
                    start: false,
                }
                : {
                    ...(cloneInput.id !== undefined ? { id: cloneInput.id } : {}),
                    name: cloneInput.name,
                    recipeName: source.recipe.name,
                    ...(source.recipe.install
                        ? { method: source.recipe.install.method, softwareVersion: source.recipe.install.software }
                        : {}),
                    start: false,
                };
            const created = yield* create(createInput, source);
            const transfer = yield* Effect.exit(Effect.gen(function* () {
                const baseSummary: ZelavisProjectCloneSummary = runtimeEffects.cloneData
                    ? yield* runtimeEffects.cloneData({
                        source,
                        target: created,
                        includeMedia: cloneInput.includeMedia,
                        pauseWorkloads: cloneInput.pauseWorkloads,
                        mask: cloneInput.mask,
                    })
                    : {
                        verifiedBackup: true,
                        tenantsCopied: 0,
                        documentsCopied: 0,
                        documentsMasked: 0,
                        mediaFilesCopied: 0,
                        workloadsPaused: 0,
                        secretsExcluded: true,
                        sessionsExcluded: true,
                    };
                let platformWorkloadsPaused = 0;
                const workloadRecords = yield* store.list("zelavis.workloads.definitions").pipe(
                    Effect.orElseSucceed(() => [] as readonly { readonly key: string; readonly value: unknown }[]),
                );
                for (const record of workloadRecords) {
                    if (!record.value || typeof record.value !== "object" || Array.isArray(record.value)) continue;
                    const definition = record.value as Record<string, unknown>;
                    if (definition.projectId !== source.id) continue;
                    const sanitized = sanitizeWorkloadForClone(definition, created.id, cloneInput.pauseWorkloads);
                    const cloneKey = `${created.id}:${record.key}`;
                    if (typeof sanitized.id === "string") {
                        sanitized.id = cloneKey;
                    }
                    yield* store.set("zelavis.workloads.definitions", cloneKey, sanitized as Parameters<typeof store.set>[2]);
                    if (cloneInput.pauseWorkloads) platformWorkloadsPaused += 1;
                }
                const summary: ZelavisProjectCloneSummary = {
                    ...baseSummary,
                    workloadsPaused: baseSummary.workloadsPaused + platformWorkloadsPaused,
                };
                const cloneMetadata: ZelavisProjectCloneMetadata = {
                    sourceProjectId: source.id,
                    clonedAt: now.toISOString(),
                    ...(cloneInput.branch !== undefined ? { branch: cloneInput.branch } : {}),
                    ...(cloneInput.expiresAt !== undefined ? { expiresAt: cloneInput.expiresAt } : {}),
                    summary,
                };
                const latestTarget = (yield* read(created.id)) ?? created;
                const saved = yield* write({
                    ...latestTarget,
                    clone: cloneMetadata,
                    updatedAt: (options.now?.() ?? new Date()).toISOString(),
                });
                if (!cloneInput.start) {
                    return (yield* manager.get(saved.id)) ?? saved;
                }
                return yield* manager.start(saved.id);
            }));
            if (Exit.isFailure(transfer)) {
                yield* manager.remove(created.id).pipe(Effect.ignoreCause);
                return yield* Effect.failCause(transfer.cause);
            }
            return transfer.value;
        }),
        pruneExpiredPreviews: Effect.fn("Projects.pruneExpiredPreviews")(function* (input?: ZelavisPrunePreviewsInput) {
            const checkedDate = input?.now !== undefined ? new Date(input.now) : (options.now?.() ?? new Date());
            const checkedMs = checkedDate.getTime();
            if (!Number.isFinite(checkedMs)) {
                return yield* Effect.fail(new ZelavisProjectValidationError("now must be a valid ISO-8601 timestamp."));
            }
            const dryRun = input?.dryRun === true;
            const projects = yield* manager.list();
            const expired: Array<{ readonly id: string; readonly sourceProjectId: string; readonly branch?: string; readonly expiresAt: string }> = [];
            for (const project of projects) {
                const expiresAt = project.clone?.expiresAt;
                if (!expiresAt) continue;
                const expMs = Date.parse(expiresAt);
                if (!Number.isFinite(expMs) || expMs > checkedMs) continue;
                expired.push({
                    id: project.id,
                    sourceProjectId: project.clone!.sourceProjectId,
                    ...(project.clone?.branch !== undefined ? { branch: project.clone.branch } : {}),
                    expiresAt,
                });
            }
            const removed: string[] = [];
            const failed: Array<{ readonly id: string; readonly error: string }> = [];
            if (!dryRun) {
                for (const item of expired) {
                    const outcome = yield* Effect.exit(manager.remove(item.id));
                    if (Exit.isSuccess(outcome)) {
                        if (outcome.value) removed.push(item.id);
                    } else {
                        const err = unwrapFailure(Cause.squash(outcome.cause));
                        failed.push({ id: item.id, error: err instanceof Error ? err.message : String(err) });
                    }
                }
            }
            return {
                dryRun,
                checkedAt: checkedDate.toISOString(),
                expired,
                removed,
                failed,
            };
        }),
        updatePolicy: Effect.fn("Projects.updatePolicy")(function* (id: string) {
            const project = yield* requireProject(id);
            return project.updatePolicy ?? DEFAULT_PROJECT_UPDATE_POLICY;
        }),
        firecrackerMigration: Effect.fn("Projects.firecrackerMigration")(function* (id: string) {
            const project = yield* requireProject(id);
            return { available: Boolean(options.firecrackerMigration), ...(project.firecrackerMigration ? { migration: project.firecrackerMigration } : {}) };
        }),
        setFirecrackerMigration: Effect.fn("Projects.setFirecrackerMigration")(function* (id: string, input: FirecrackerMigrationPolicy) {
            const policy = yield* evaluate(() => {
                try { return normalizeFirecrackerMigrationPolicy(input); }
                catch (error) { throw new ZelavisProjectValidationError((error as Error).message); }
            });
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            return yield* withProjectLifecycle(projectId, () => Effect.gen(function* () {
                const project = yield* requireProject(projectId);
                yield* evaluate(() => assertProjectIsOperable(project, "configured"));
                if (project.isolationMode === "microvm") return yield* Effect.fail(new ZelavisProjectConflictError("This Project already uses Firecracker."));
                if (policy.enabled) {
                    const host = options.firecrackerMigration;
                    if (!host || project.ownerProjectId || project.placement) return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker migration is unavailable for this Project."));
                    yield* integration(() => host.candidate(project));
                }
                const state: FirecrackerMigrationState = { revision: crypto.randomUUID().replaceAll("-", ""), policy, status: policy.enabled ? "watching" : "disabled", updatedAt: new Date(migrationTime()).toISOString() };
                yield* store.delete(FIRECRACKER_TRAFFIC_NAMESPACE, projectId);
                observedMigrationTraffic.delete(projectId);
                yield* write({ ...project, firecrackerMigration: state, updatedAt: state.updatedAt });
                return state;
            }));
        }),
        setUpdatePolicy: Effect.fn("Projects.setUpdatePolicy")(function* (id: string, input: ZelavisProjectUpdatePolicy) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            const updatedAt = (options.now?.() ?? new Date()).toISOString();
            const policy = yield* evaluate(() => normalizeProjectUpdatePolicy(input, updatedAt));
            return yield* withProjectLifecycle(projectId, () => Effect.gen(function* () {
                const project = yield* requireProject(projectId);
                yield* evaluate(() => assertProjectIsOperable(project, "configured"));
                const { updatePolicy: _previous, ...rest } = project;
                const saved = yield* write({
                    ...rest,
                    ...(policy.mode === "manual" ? {} : { updatePolicy: policy }),
                    updatedAt,
                });
                autoUpdateBackoff.delete(projectId);
                return saved.updatePolicy ?? ({ mode: "manual" as const, updatedAt });
            }));
        }),
        create: input => create(input),
        update: Effect.fn("Projects.update")(function* (id: Parameters<ZelavisProjectManager["update"]>[0], input: Parameters<ZelavisProjectManager["update"]>[1]) {
            yield* clearStartBackoff(yield* evaluate(() => normalizeProjectId(id)));
            return yield* withProjectLifecycle((yield* evaluate(() => normalizeProjectId(id))), Effect.fn("Projects.transition")(function* () {
                const project = (yield* requireProject(id));
                (yield* evaluate(() => assertProjectIsOperable(project, "updated")));
                return (yield* write({
                    ...project,
                    name: (yield* evaluate(() => normalizeProjectName(input.name))),
                    updatedAt: new Date().toISOString(),
                }));
            }));
        }),
        start: Effect.fn("Projects.start")(function* (id: Parameters<ZelavisProjectManager["start"]>[0]) {
            yield* clearStartBackoff(yield* evaluate(() => normalizeProjectId(id)));
            return yield* withProjectLifecycle((yield* evaluate(() => normalizeProjectId(id))), () => startPlaced(id));
        }),
        remoteRoute: Effect.fn("Projects.remoteRoute")(function* (id: string): Effect.fn.Return<ZelavisProjectRemoteRoute | undefined, TaggedFailure> {
            const authority = options.authoritativePlacement;
            const dispatcher = options.dispatch?.();
            if (!authority || !dispatcher?.dispatchRoute) return undefined;
            const current = yield* integration(() => authority.current(id));
            if (!current || current.state !== "active" || (!replicatedHttp && current.leaseExpiresAt <= Date.now()) || current.nodeId === localPlacementNodeId) return undefined;
            const placement = { projectId: id, nodeId: current.nodeId, ownerSession: current.ownerSession, epoch: current.epoch };
            return { nodeId: current.nodeId, placement, send: (request) => dispatcher.dispatchRoute!({ projectId: id, nodeId: current.nodeId, placement, ...request }) };
        }),
        followWriterLease: Effect.fn("Projects.followWriterLease.public")(function* (id: string) {
            yield* untilClose(followWriter(id));
        }),
        stop: Effect.fn("Projects.stop")(function* (id: Parameters<ZelavisProjectManager["stop"]>[0]) {
            yield* clearStartBackoff(yield* evaluate(() => normalizeProjectId(id)));
            return yield* withProjectLifecycle((yield* evaluate(() => normalizeProjectId(id))), Effect.fn("Projects.transition")(function* () {
                let project = (yield* requireProject(id));
                // Stopping a Project that is already being deleted would restart the
                // cleanup lifecycle's work behind it.
                if (project.deletion) yield* evaluate(() => assertProjectIsOperable(project, "stopped"));
                if (project.runtimeUpdate) {
                    project = yield* write({ ...project, desiredState: "stopped", updatedAt: new Date().toISOString() });
                    const stopped = yield* stopPlacedRuntime(project.id);
                    project = yield* recoverProjectUpdate(project);
                    return yield* write(applySnapshot(project, stopped));
                }
                (yield* evaluate(() => assertProjectIsOperable(project, "stopped")));
                project = (yield* write({
                    ...project,
                    desiredState: "stopped",
                    runtime: { driver: runtime.name, status: "stopping" },
                    updatedAt: new Date().toISOString(),
                }));
                return (yield* write(applySnapshot(project, (yield* stopPlacedRuntime(project.id)))));
            }));
        }),
        restart: Effect.fn("Projects.restart")(function* (id: Parameters<ZelavisProjectManager["restart"]>[0]) {
            yield* clearStartBackoff(yield* evaluate(() => normalizeProjectId(id)));
            return yield* withProjectLifecycle((yield* evaluate(() => normalizeProjectId(id))), Effect.fn("Projects.transition")(function* () {
                let project = (yield* requireProject(id));
                (yield* evaluate(() => assertProjectIsOperable(project, "restarted")));
                // Refused before stopping: a running Project is not taken down only to
                // discover it may not be started again.
                const refusal = isolationRefusal(project) ?? (yield* installRefusal(project));
                if (refusal)
                    return (yield* Effect.fail(refusal));
                if (runtimeEffects.preflight) yield* runtimeEffects.preflight(project);
                let replicaNodes: readonly string[] | undefined;
                if (options.authoritativePlacement || projectReplicaRequest(project).capabilities.statelessRuntimeReplicas) {
                    const { assignedNodeId: assigned, replicaNodes: nodes } = yield* resolveAssignedNodeElsewhere(project.id);
                    replicaNodes = nodes;
                    if (assigned) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`Project "${project.id}" is placed on node "${assigned}" and cannot restart here.`)));
                    }
                }
                if (project.runtime.status === "running" && projectReplicaRequest(project).capabilities.statelessRuntimeReplicas) {
                    const placement = yield* localPlacementToken(project.id);
                    const snapshot = yield* runtimeEffects.start(project, placement, { rollingRestart: true, replicaNodes });
                    return yield* write(applySnapshot(project, snapshot));
                }
                project = (yield* write({
                    ...project,
                    desiredState: "running",
                    runtime: { driver: runtime.name, status: "stopping" },
                    updatedAt: new Date().toISOString(),
                }));
                (yield* stopPlacedRuntime(project.id));
                if (options.authoritativePlacement &&
                    !((yield* ensureCommittedPlacement(project.id, localPlacementNodeId)))) {
                    return (yield* Effect.fail(new ZelavisProjectValidationError(`Project "${project.id}" could not reacquire its local Fabric placement.`)));
                }
                project = (yield* write({
                    ...project,
                    runtime: { driver: runtime.name, status: "starting" },
                    updatedAt: new Date().toISOString(),
                }));
                return (yield* Effect.catch(Effect.gen(function* () {
                    const placement = (yield* localPlacementToken(project.id));
                    (yield* runtimeEffects.prepare(project, project.recipe));
                    return (yield* write(applySnapshot(project, (yield* runtimeEffects.start(project, placement,
                        replicaNodes ? { replicaNodes } : undefined)))));
                }), Effect.fn("Projects.recover")(function* (error) {
                    const failed = {
                        ...project,
                        runtime: {
                            driver: runtime.name,
                            status: "failed" as const,
                            error: error instanceof Error ? error.message : String(error),
                        },
                        updatedAt: new Date().toISOString(),
                    };
                    (yield* write(failed));
                    return (yield* Effect.fail(error));
                })));
            }));
        }),
        upgrade: Effect.fn("Projects.upgrade")(function* (id: Parameters<ZelavisProjectManager["upgrade"]>[0], input: Parameters<ZelavisProjectManager["upgrade"]>[1]) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            if (input?.dataLayoutOnly === true && (input.recipeName !== undefined || input.engineVersion !== undefined)) {
                return yield* Effect.fail(new ZelavisProjectValidationError("dataLayoutOnly cannot be combined with recipeName or engineVersion."));
            }
            if (input?.recipeName !== undefined && input?.engineVersion !== undefined) {
                return yield* Effect.fail(new ZelavisProjectValidationError("engineVersion cannot be combined with recipeName."));
            }
            if (input?.engineVersion !== undefined && !isExactVersion(input.engineVersion)) {
                return yield* Effect.fail(new ZelavisProjectValidationError("Engine selection requires an exact version."));
            }
            if (input?.recipeName !== undefined && (typeof input.recipeName !== "string" || !input.recipeName.trim())) {
                return yield* Effect.fail(new ZelavisProjectValidationError("Project recipeName must be a non-empty string."));
            }
            const initial = yield* requireProject(projectId);
            if (isNativeProject(initial)) {
                if (input?.dataLayoutOnly !== undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is a native Zelavis Project and has no separate integration data migration.`));
                }
                if (input?.recipeName !== undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is a native Zelavis Project and cannot switch to a recipe.`));
                }
            } else {
                if (input?.engineVersion !== undefined) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is recipe-backed and cannot select a Zelavis engine version directly.`));
                }
                if (input?.dataLayoutOnly === true && !initial.recipe.managed) {
                    return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${projectId}" is not a managed app and has no separate integration data migration.`));
                }
            }
            if (isUpgradeRunning(projectId)) {
                return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${projectId}" already has an upgrade in progress.`));
            }
            const executeNativeUpgrade = (
                targetId: string,
                upgradeInput: Parameters<ZelavisProjectManager["upgrade"]>[1],
                opId: string,
            ): Effect.Effect<ZelavisProjectRecord, TaggedFailure> => Effect.gen(function* () {
                yield* clearStartBackoff(targetId);
                let requestedVersion = upgradeInput?.engineVersion;
                if (requestedVersion === undefined) {
                    const current = yield* requireProject(targetId);
                    if (!isNativeProject(current)) {
                        return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${targetId}" is not a native Zelavis Project.`));
                    }
                    const listVersions = runtimeEffects.versions;
                    const inventory = listVersions ? yield* listVersions(current) : undefined;
                    if (!inventory?.selectable) {
                        return yield* Effect.fail(new ZelavisProjectConflictError(inventory?.reason ?? "Engine version selection is unavailable for this Project."));
                    }
                    const newer = inventory.versions
                        .filter((entry) => entry.status === "available" && isExactVersion(entry.version) && compareVersions(entry.version, current.engineVersion) > 0)
                        .sort((left, right) => compareVersions(right.version, left.version))[0];
                    if (!newer) {
                        return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${targetId}" already runs the latest available Zelavis version (${current.engineVersion}).`));
                    }
                    requestedVersion = newer.version;
                }
                if (upgradeInput?.restart === true) {
                    const current = yield* requireProject(targetId);
                    const liveCapable = runtime.supportsLiveUpdate?.(current) === true &&
                        !(yield* changesDataLayout(current, requestedVersion)) &&
                        runtimeEffects.prepareUpdate && runtimeEffects.applyUpdate && runtimeEffects.recoverUpdate;
                    if (current.runtime.status === "running" && !liveCapable) {
                        setUpgradePhase(targetId, opId, "Stopping project");
                        yield* manager.stop(current.id);
                        const upgrade = yield* Effect.exit(executeNativeUpgrade(current.id, { ...upgradeInput, engineVersion: requestedVersion, restart: false }, opId));
                        setUpgradePhase(targetId, opId, "Starting project");
                        const started = yield* Effect.exit(manager.start(current.id));
                        if (Exit.isFailure(upgrade)) return yield* Effect.failCause(upgrade.cause);
                        if (Exit.isFailure(started)) return yield* Effect.failCause(started.cause);
                        return upgrade.value.dataMigration ? { ...started.value, dataMigration: upgrade.value.dataMigration } : started.value;
                    }
                }
                return yield* withProjectLifecycle(targetId, Effect.fn("Projects.nativeTransition")(function* () {
                    let project = yield* requireProject(targetId);
                    if (project.deletion) yield* evaluate(() => assertProjectIsOperable(project, "upgraded"));
                    const interrupted = project.runtimeUpdate;
                    project = yield* recoverProjectUpdate(project);
                    yield* evaluate(() => assertProjectIsOperable(project, "upgraded"));
                    if (!isNativeProject(project)) {
                        return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${targetId}" is not a native Zelavis Project.`));
                    }
                    if (interrupted && interrupted.target.kind === "zelavis" && project.engineVersion === interrupted.target.engineVersion &&
                        project.engineVersion === requestedVersion) {
                        return project;
                    }
                    if (project.placement) {
                        return yield* Effect.fail(new ZelavisProjectConflictError("Version selection requires the Project's local runtime catalog."));
                    }
                    if (project.isolationMode && project.isolationMode !== "process") {
                        return yield* Effect.fail(new ZelavisProjectConflictError("An isolated Project requires a verified storage migration before changing releases."));
                    }
                    if (project.engineVersion === requestedVersion) {
                        return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${project.id}" already runs Zelavis ${requestedVersion}.`));
                    }
                    const willMigrateLayout = yield* changesDataLayout(project, requestedVersion);
                    const live = project.runtime.status === "running" && runtime.supportsLiveUpdate?.(project) === true && !willMigrateLayout &&
                        runtimeEffects.prepareUpdate && runtimeEffects.applyUpdate && runtimeEffects.recoverUpdate;
                    if (!live && !["stopped", "failed"].includes(project.runtime.status)) {
                        return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${project.id}" is ${project.runtime.status}. Stop it before switching its Zelavis version.`));
                    }
                    if (!runtimeEffects.resolveVersion) {
                        return yield* Effect.fail(new ZelavisProjectValidationError("This runtime cannot select an independent engine version."));
                    }
                    const selection = yield* runtimeEffects.resolveVersion(project, requestedVersion);
                    if (!selection || selection.engineVersion !== requestedVersion) {
                        return yield* Effect.fail(new ZelavisProjectValidationError(`Selected engine version "${requestedVersion}" is unavailable or did not match.`));
                    }
                    const now = new Date().toISOString();
                    const candidate: ZelavisProjectRecord = {
                        ...project,
                        kind: "zelavis",
                        engineVersion: selection.engineVersion,
                    };
                    const upgraded: ZelavisProjectRecord = {
                        ...candidate,
                        capabilities: runtime.capabilities(candidate),
                        runtime: { driver: runtime.name, status: "stopped" },
                        updatedAt: now,
                    };
                    setUpgradePhase(targetId, opId, willMigrateLayout ? "Migrating data" : "Switching Zelavis version");
                    if (!live) {
                        yield* runtimeEffects.prepare(candidate, undefined);
                        return yield* write({ ...upgraded, capabilities: runtime.capabilities(candidate) }).pipe(
                            Effect.flatMap((written) => (runtimeEffects.commitUpgrade?.(project.id) ?? Effect.succeed(undefined)).pipe(
                                Effect.orElseSucceed(() => undefined),
                                Effect.map((migrated) => migrated ? { ...written, dataMigration: migrated } : written))),
                            Effect.onError(() => Effect.gen(function* () {
                                yield* (runtimeEffects.abandonUpgrade?.(project.id) ?? Effect.void).pipe(Effect.orElseSucceed(() => undefined));
                                yield* runtimeEffects.prepare(project, undefined).pipe(Effect.orElseSucceed(() => undefined));
                            })));
                    }
                    const execution = yield* runtimeEffects.prepareUpdate!(project, candidate, yield* localPlacementToken(project.id));
                    if (execution.mode !== "engine" || execution.recipe !== undefined ||
                        execution.previous.version !== project.engineVersion || execution.target.version !== selection.engineVersion) {
                        return yield* Effect.fail(new ZelavisProjectConflictError("Driver returned a mismatched engine handover execution."));
                    }
                    upgraded.capabilities = runtime.capabilities(upgraded);
                    upgraded.runtime = project.runtime;
                    const intent: ZelavisProjectRuntimeUpdateIntent = {
                        id: crypto.randomUUID(),
                        startedAt: now,
                        execution,
                        previous: { kind: "zelavis", engineVersion: project.engineVersion },
                        target: { kind: "zelavis", engineVersion: upgraded.engineVersion },
                    };
                    yield* write({ ...project, runtimeUpdate: intent });
                    return yield* Effect.gen(function* () {
                        const snapshot = yield* runtimeEffects.applyUpdate!(project.id, execution, choice => present(write({
                            ...(choice === "target" ? upgraded : project), runtimeUpdate: intent,
                        }).pipe(Effect.asVoid)));
                        upgraded.capabilities = runtime.capabilities(upgraded);
                        return yield* write(applySnapshot(upgraded, snapshot));
                    }).pipe(Effect.onError(cause => Effect.gen(function* () {
                        const latest = yield* requireProject(project.id);
                        const recovery = yield* Effect.result(recoverProjectUpdate(latest));
                        if (recovery._tag === "Failure") yield* write({ ...latest, runtimeUpdate: { ...intent, error: String(Cause.squash(cause)).slice(0, 4000) } });
                    }).pipe(Effect.orDie)));
                }));
            });
            const executeUpgrade = (
                targetId: string,
                upgradeInput: Parameters<ZelavisProjectManager["upgrade"]>[1],
                opId: string,
            ): Effect.Effect<ZelavisProjectRecord, TaggedFailure> => Effect.gen(function* () {
                const startCheck = yield* requireProject(targetId);
                if (isNativeProject(startCheck)) {
                    return yield* executeNativeUpgrade(targetId, upgradeInput, opId);
                }
                yield* clearStartBackoff(targetId);
                autoMigrationBackoff.delete(targetId);
                const inFlightAuto = autoMigrationRuns.get(targetId);
                if (inFlightAuto) {
                    setUpgradePhase(targetId, opId, "Waiting for background data migration");
                    yield* Deferred.await(inFlightAuto).pipe(Effect.ignoreCause);
                }
                if (!upgradeInput?.dataLayoutOnly && options.acquireRecipe) {
                    setUpgradePhase(targetId, opId, "Checking recipe updates");
                    const target = upgradeInput?.recipeName?.trim() || (yield* requireProject(targetId)).recipe!.name;
                    yield* integration(() => options.acquireRecipe!(target));
                }
                yield* refreshRecipes();
                {
                    const ahead = yield* requireProject(targetId);
                    if (ahead.recipe?.managed && runtimeEffects.prepareData && !ahead.placement && !ahead.deletion) {
                        setUpgradePhase(targetId, opId, "Preparing data migration");
                        yield* runtimeEffects.prepareData(ahead);
                    }
                }
                if (!upgradeInput?.dataLayoutOnly) {
                    const locked = yield* requireProject(targetId);
                    if (isRecipeProject(locked) && locked.isolationMode === "container" && projectReplicaRequest(locked).capabilities.statelessRuntimeReplicas) {
                        return yield* withProjectLifecycle(targetId, Effect.fn("Projects.rollImage")(function* () {
                            const project = yield* requireProject(targetId);
                            if (!isRecipeProject(project)) return yield* Effect.fail(new ZelavisProjectConflictError("Rolling images apply only to recipe-backed Projects."));
                            yield* evaluate(() => assertProjectIsOperable(project, "upgraded"));
                            const old = project.recipe.install;
                            const entry = projectRecipeMap.get(project.recipe.name);
                            const refused = () => new ZelavisProjectConflictError("Rolling images require a running stateless pool, the same recipe and unchanged isolation, resources and install settings.");
                            if (project.runtime.status !== "running" || project.desiredState !== "running" || project.isolationMode !== "container" ||
                                !old?.image || old.persistent || !entry ||
                                (upgradeInput?.recipeName && upgradeInput.recipeName.trim() !== project.recipe.name) ||
                                !entry.service.project?.install || entry.service.kind !== "app") return yield* Effect.fail(refused());
                            const recipe = yield* evaluate(() => recipeLockFromRegistryEntry(entry));
                            const install = yield* selectInstall(entry, { method: old.method, softwareVersion: old.software });
                            if (!install?.image || install.image === old.image || recipe.version === project.recipe.version ||
                                recipe.managed || recipe.hostPackages?.length || !recipe.runtimeKinds.includes(project.runtimeKind) ||
                                JSON.stringify(recipe.isolation) !== JSON.stringify(project.recipe.isolation) ||
                                JSON.stringify({ ...install, image: old.image }) !== JSON.stringify(readInstallLock(old))) return yield* Effect.fail(refused());
                            const candidate = { ...project, recipe: { ...recipe, install } };
                            const refusal = isolationRefusal(candidate) ?? (yield* installRefusal(candidate));
                            if (refusal) return yield* Effect.fail(refusal);
                            const { replicaNodes } = yield* resolveAssignedNodeElsewhere(project.id);
                            if (!replicaNodes || replicaNodes.length < 2) return yield* Effect.fail(refused());
                            const placement = yield* localPlacementToken(project.id);
                            setUpgradePhase(targetId, opId, "Replacing HTTP replicas");
                            yield* runtimeEffects.start(candidate, placement, { rollingRestart: true, replicaNodes,
                                imageUpdate: { previous: project, commit: snapshot =>
                                    present(write(applySnapshot(candidate, snapshot)).pipe(Effect.asVoid)) } });
                            return yield* requireProject(project.id);
                        }));
                    }
                    if (locked.isolationMode === "hardened-os" || locked.isolationMode === "microvm" || locked.isolationMode === "container") {
                        return yield* Effect.fail(new ZelavisProjectConflictError("An isolated Project requires a verified storage migration before changing its release."));
                    }
                }
                if (upgradeInput?.restart === true && !upgradeInput.dataLayoutOnly) {
                    const current = yield* requireProject(targetId);
                    const liveCapable = runtime.supportsLiveUpdate?.(current) === true &&
                        runtimeEffects.prepareUpdate && runtimeEffects.applyUpdate && runtimeEffects.recoverUpdate;
                    const managedIntegration = runtime.capabilities(current).recipeUpdateMode === "integration";
                    // Only a running Project that cannot be upgraded where it stands is taken down for it.
                    if (current.runtime.status === "running" && !liveCapable && !managedIntegration) {
                        setUpgradePhase(targetId, opId, "Stopping project");
                        yield* manager.stop(current.id);
                        const upgrade = yield* Effect.exit(executeUpgrade(current.id, { ...upgradeInput, restart: false }, opId));
                        // It was running, so it runs again: the upgraded Project, or the one it was if the upgrade failed.
                        setUpgradePhase(targetId, opId, "Starting project");
                        const started = yield* Effect.exit(manager.start(current.id));
                        if (Exit.isFailure(upgrade)) return yield* Effect.failCause(upgrade.cause);
                        if (Exit.isFailure(started)) return yield* Effect.failCause(started.cause);
                        return upgrade.value.dataMigration ? { ...started.value, dataMigration: upgrade.value.dataMigration } : started.value;
                    }
                }
                let performed: ZelavisProjectDataMigration | undefined;
                let interrupted: ZelavisProjectRuntimeUpdateIntent | undefined;
                // The data migration is a step of its own: requests to the Project wait only while its bound host is down for it, and the
                // recipe update after it holds them again for its own, shorter time, so neither hold is the sum of both. It is still one
                // request, and a Project left between the two is a migrated App on its earlier recipe, which a retry finishes.
                const migrated = yield* withProjectLifecycle(targetId, Effect.fn("Projects.migration")(function* () {
                    let project = yield* requireProject(targetId);
                    // A deletion tombstone always wins over recovery of an update.
                    if (project.deletion) yield* evaluate(() => assertProjectIsOperable(project, "upgraded"));
                    interrupted = project.runtimeUpdate;
                    project = yield* recoverProjectUpdate(project);
                    (yield* evaluate(() => assertProjectIsOperable(project, "upgraded")));
                    // A managed app's bound App may hold data in an earlier layout than the Platform writes. Its upgrade brings that forward
                    // first, whether or not the recipe changes; with a current recipe (or dataLayoutOnly) that is the whole upgrade.
                    if (project.recipe?.managed && runtimeEffects.migrateData && !project.placement) {
                        setUpgradePhase(targetId, opId, "Migrating data");
                        const report = yield* runtimeEffects.migrateData(project, project.runtime.status === "running" ? yield* localPlacementToken(project.id) : undefined);
                        performed = report;
                        autoMigrationFailures.delete(project.id);
                        autoMigrationBackoff.delete(project.id);
                        if (upgradeInput?.dataLayoutOnly === true) {
                            return { ...(yield* refresh(project.id, false))!, ...(report ? { dataMigration: report } : {}) };
                        }
                        if (report && recipeStatusOf(project.recipe).state === "current") return { ...(yield* refresh(project.id, false))!, dataMigration: report };
                    }
                    if (upgradeInput?.dataLayoutOnly === true) {
                        return (yield* refresh(project.id, false))!;
                    }
                    return undefined;
                }));
                if (migrated) return migrated;
                const upgraded = yield* withProjectLifecycle(targetId, Effect.fn("Projects.transition")(function* () {
                    const project = yield* requireProject(targetId);
                    if (project.deletion) yield* evaluate(() => assertProjectIsOperable(project, "upgraded"));
                    (yield* evaluate(() => assertProjectIsOperable(project, "upgraded")));
                    if (!isRecipeProject(project)) {
                        return yield* Effect.fail(new ZelavisProjectValidationError(`Project "${targetId}" is not recipe-backed.`));
                    }
                    if (interrupted && interrupted.target.recipe && project.recipe.name === interrupted.target.recipe.name && project.recipe.version === interrupted.target.recipe.version) return project;
                    if (project.isolationMode && project.isolationMode !== "process") return yield* Effect.fail(new ZelavisProjectConflictError("An isolated Project requires a verified storage migration before changing releases."));
                    const live = project.runtime.status === "running" && runtime.supportsLiveUpdate?.(project) === true &&
                        runtimeEffects.prepareUpdate && runtimeEffects.applyUpdate && runtimeEffects.recoverUpdate;
                    const integrationUpdate = runtime.capabilities(project).recipeUpdateMode === "integration" &&
                        runtimeEffects.prepareUpdate && runtimeEffects.applyUpdate && runtimeEffects.recoverUpdate;
                    if (!live && !["stopped", "failed"].includes(project.runtime.status)) {
                        return (yield* Effect.fail(new ZelavisProjectConflictError(`Project "${project.id}" is ${project.runtime.status}. Stop it before upgrading its recipe.`)));
                    }
                    const targetName = upgradeInput?.recipeName?.trim() || project.recipe.name;
                    const entry = projectRecipeMap.get(targetName);
                    if (!entry) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${targetName}" is not shipped with this Platform.` +
                            (upgradeInput?.recipeName ? "" : " Name the recipe to move this Project to."))));
                    }
                    // A listing only advertises a package the Marketplace would acquire: it carries no install
                    // methods and no code, so it is installed first, as it is before a Project is created from it.
                    if (entry.status === "available" && entry.specifier?.startsWith("npm:")) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`${entry.service.marketplace?.title ?? targetName}${entry.service.version ? ` ${entry.service.version}` : ""} is listed in the Marketplace but not installed yet. Install it, then upgrade "${project.id}".`)));
                    }
                    // A frontend stays a frontend and an app stays an app; a Project's kind
                    // label follows its recipe's name, so it is re-derived below.
                    if ((entry.service.kind === "frontend") !== (project.kind === "frontend")) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${targetName}" makes a different kind of Project than "${project.id}" (${project.kind}).`)));
                    }
                    let next = (yield* evaluate(() => recipeLockFromRegistryEntry(entry)));
                    // Whether the Project crosses from a layout its new recipe takes over (an earlier, hand-written
                    // runtime of the same app): its processes are swapped rather than updated in place.
                    let adopting = false;
                    // The install method and software version are the Project's own choice, made at creation.
                    // A newer recipe keeps them when it still offers them; otherwise the upgrade is refused.
                    const manifest = entry.service.project?.install;
                    if (project.recipe.install) {
                        const kept = project.recipe.install;
                        const offered = manifest?.methods.some((method) => method.id === kept.method && method.driver === kept.driver) &&
                            manifest.software.some((software) => software.version === kept.software);
                        if (!offered) {
                            return (yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${next.name}@${next.version}" no longer offers the "${kept.method}" method with software ${kept.software} this Project uses. Create a new Project to use it.`)));
                        }
                        next = { ...next, install: kept };
                    } else if (manifest) {
                        // An older layout of the same recipe can be adopted: its folders are moved, not converted.
                        adopting = true;
                        if (!manifest.adopt?.length) {
                            return (yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${next.name}@${next.version}" installs through methods this Project was not created with, and does not describe how to take over its files. Create a new Project to use it.`)));
                        }
                        const install = yield* selectInstall(entry, {});
                        if (install) next = { ...next, install };
                    }
                    if (!next.runtimeKinds.includes(project.runtimeKind)) {
                        return (yield* Effect.fail(new ZelavisProjectValidationError(`Project recipe "${next.name}" does not support the "${project.runtimeKind}" runtime this Project uses.`)));
                    }
                    if (next.name === project.recipe.name &&
                        next.version === project.recipe.version &&
                        project.recipe.artifact) {
                        return (yield* Effect.fail(new ZelavisProjectConflictError(`Project "${project.id}" already runs ${next.name}@${next.version}.`)));
                    }
                    const candidate: ZelavisProjectRecord = {
                        ...project,
                        kind: projectKindForRecipe(next.name),
                        recipe: next,
                    };
                    // Refused before anything changes: an upgrade that would leave the
                    // Project unable to start under its isolation intent is not an upgrade.
                    const refusal = isolationRefusal(candidate);
                    if (refusal)
                        return (yield* Effect.fail(refusal));
                    // Freeze the new recipe first. The driver replaces the old artifact only
                    // once the new one is complete, so a failure here leaves the Project
                    // exactly as it was.
                    const now = new Date().toISOString();
                    const isolation = assessIsolation(candidate);
                    const upgraded: ZelavisProjectRecord = {
                        ...candidate,
                        capabilities: runtime.capabilities(candidate),
                        ...(isolation ? { isolation } : {}),
                        recipeStatus: recipeStatusOf(next),
                        recipeHistory: [
                            ...(project.recipeHistory ?? []),
                            {
                                from: { name: project.recipe.name, version: project.recipe.version },
                                upgradedAt: now,
                            },
                        ].slice(-10),
                        // The reason it could not start belonged to the old lock.
                        runtime: { driver: runtime.name, status: "stopped" },
                        updatedAt: now,
                    };
                    setUpgradePhase(targetId, opId, "Applying recipe update");
                    if (adopting && project.runtime.status === "running") return yield* crossLive(project, candidate, upgraded);
                    if ((!live && !integrationUpdate) || adopting) {
                        yield* runtimeEffects.prepare(candidate, next);
                        return yield* write({ ...upgraded, capabilities: runtime.capabilities(candidate) }).pipe(
                            Effect.flatMap((written) => (runtimeEffects.commitUpgrade?.(project.id) ?? Effect.succeed(undefined)).pipe(
                                Effect.orElseSucceed(() => undefined),
                                Effect.map((migrated) => migrated ? { ...written, dataMigration: migrated } : written))),
                            Effect.onError(() => Effect.gen(function* () {
                                // Whatever the driver moved to prepare the new recipe goes back before anything else.
                                yield* (runtimeEffects.abandonUpgrade?.(project.id) ?? Effect.void).pipe(Effect.orElseSucceed(() => undefined));
                                // And the earlier recipe is prepared again, which restores the frozen copy and descriptor the
                                // failed upgrade replaced; the original failure is the one reported.
                                yield* runtimeEffects.prepare(project, project.recipe)
                                    .pipe(Effect.orElseSucceed(() => undefined));
                            })));
                    }
                    const execution = yield* runtimeEffects.prepareUpdate!(project, candidate, live ? (yield* localPlacementToken(project.id)) : undefined);
                    if (!execution.recipe) {
                        return yield* Effect.fail(new ZelavisProjectConflictError("Driver returned an engine handover without a recipe lock for a recipe-backed Project."));
                    }
                    upgraded.recipe = execution.recipe;
                    upgraded.capabilities = runtime.capabilities(upgraded);
                    upgraded.runtime = project.runtime;
                    const intent: ZelavisProjectRuntimeUpdateIntent = { id: crypto.randomUUID(), startedAt: now, execution,
                        previous: { kind: project.kind, recipe: project.recipe, ...(project.recipeHistory ? { recipeHistory: project.recipeHistory } : {}) },
                        target: { kind: upgraded.kind, recipe: upgraded.recipe, ...(upgraded.recipeHistory ? { recipeHistory: upgraded.recipeHistory } : {}) } };
                    yield* write({ ...project, runtimeUpdate: intent });
                    return yield* Effect.gen(function* () {
                        const snapshot = yield* runtimeEffects.applyUpdate!(project.id, execution, choice => present(write({
                            ...(choice === "target" ? upgraded : project), runtimeUpdate: intent,
                        }).pipe(Effect.asVoid)));
                        upgraded.capabilities = runtime.capabilities(upgraded);
                        if (execution.mode === "integration") return yield* write({ ...upgraded, runtime: { ...project.runtime, ...snapshot } });
                        return yield* write(applySnapshot(upgraded, snapshot));
                    }).pipe(Effect.onError(cause => Effect.gen(function* () {
                        const latest = yield* requireProject(project.id);
                        const recovery = yield* Effect.result(recoverProjectUpdate(latest));
                        if (recovery._tag === "Failure") yield* write({ ...latest, runtimeUpdate: { ...intent, error: String(Cause.squash(cause)).slice(0, 4000) } });
                    }).pipe(Effect.orDie)));
                }));
                // The migration this upgrade performed, so whoever asked can tell the owner what changed.
                return performed && !upgraded.dataMigration ? { ...upgraded, dataMigration: performed } : upgraded;
            });
            const opId = crypto.randomUUID();
            const startedAt = new Date().toISOString();
            if (input?.async === true) {
                const current = yield* requireProject(projectId);
                yield* evaluate(() => assertProjectIsOperable(current, "upgraded"));
                upgradeStates.set(projectId, { status: { id: opId, state: "running", startedAt, phase: "Starting upgrade" } });
                yield* Effect.forkIn(Effect.gen(function* () {
                    const exit = yield* Effect.exit(executeUpgrade(projectId, { ...input, async: false }, opId));
                    const active = upgradeStates.get(projectId);
                    if (active?.status.id !== opId) return;
                    const completedAt = new Date().toISOString();
                    if (Exit.isSuccess(exit)) {
                        upgradeStates.set(projectId, {
                            status: {
                                id: opId,
                                state: "completed",
                                startedAt,
                                completedAt,
                                ...(exit.value.dataMigration ? { dataMigration: exit.value.dataMigration } : {}),
                            },
                            expiresAt: Date.now() + UPGRADE_STATUS_TTL_MS,
                        });
                        return;
                    }
                    if (closing) {
                        upgradeStates.delete(projectId);
                        return;
                    }
                    const failure = unwrapFailure(Cause.squash(exit.cause));
                    const message = failure instanceof Error ? failure.message : String(failure);
                    upgradeStates.set(projectId, {
                        status: {
                            id: opId,
                            state: "failed",
                            startedAt,
                            completedAt,
                            error: message.slice(0, 4000),
                        },
                        expiresAt: Date.now() + UPGRADE_STATUS_TTL_MS,
                    });
                }), lifecycleScope);
                return (yield* refresh(projectId, false)) ?? withUpgradeStatus(current)!;
            }
            upgradeStates.set(projectId, { status: { id: opId, state: "running", startedAt, phase: "Starting upgrade" } });
            return yield* executeUpgrade(projectId, input, opId).pipe(Effect.ensuring(Effect.sync(() => {
                if (upgradeStates.get(projectId)?.status.id === opId) upgradeStates.delete(projectId);
            })));
        }),
        logs: Effect.fn("Projects.logs")(function* (id: Parameters<ZelavisProjectManager["logs"]>[0]) {
            yield* requireProject(id);
            return yield* runtimeEffects.logs((yield* evaluate(() => normalizeProjectId(id))));
        }),
        recipesChanged: Effect.fn("Projects.recipesChanged")(function* () {
            recipesReadAt = 0;
        }),
        ingressReady: Effect.fn("Projects.ingressReady")(function* (id: string) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            // A crossing holds the Project's requests for as long as its processes are swapped; bounded, never shut.
            const hold = holds.get(projectId);
            if (hold) yield* Deferred.await(hold).pipe(Effect.timeoutOrElse({ duration: CROSSING_HOLD_LIMIT_MS, orElse: () => Effect.void }));
            if (!runtimeEffects.ingressReady) return;
            // Advisory: a gate that cannot be consulted, or is held past the limit, never keeps a request out.
            yield* runtimeEffects.ingressReady(projectId).pipe(
                Effect.timeoutOrElse({ duration: INGRESS_HOLD_LIMIT_MS, orElse: () => Effect.void }),
                Effect.orElseSucceed(() => undefined));
        }),
        gatewayTarget: Effect.fn("Projects.gatewayTarget")(function* (id: string) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            const current = yield* requireProject(projectId);
            // A managed app's integration runtime may be started here, which is a lifecycle change.
            if (current.recipe?.managed) {
                if (!current.deletion && !holds.has(projectId) && current.runtime.status === "running" &&
                    isUpgradeRunning(projectId) && runtimeEffects.servingGatewayTarget) {
                    // The running integration's persistent host controls request admission during its handover.
                    // Preparation and unrelated recipe work can take place while that host still serves.
                    yield* localPlacementToken(projectId);
                    const serving = yield* runtimeEffects.servingGatewayTarget(current);
                    if (serving) return serving;
                }
                return yield* withProjectLifecycle(projectId, () => Effect.gen(function* () {
                    const project = yield* requireProject(projectId);
                    yield* evaluate(() => assertProjectIsOperable(project, "accessed"));
                    if (project.runtime.status !== "running") return undefined;
                    return runtimeEffects.gatewayTarget
                        ? yield* runtimeEffects.gatewayTarget(project, yield* localPlacementToken(projectId))
                        : project.runtime.url;
                }));
            }
            // Anything else is a read of the serving runtime's stable address, which must not wait out a live
            // update holding the lifecycle: the runtime's own handover is where requests wait, briefly.
            if (current.deletion) {
                return yield* Effect.fail(new ZelavisProjectConflictError(`Project "${projectId}" is pending deletion and cannot be accessed. Retry deletion instead.`));
            }
            if (current.firecrackerMigration?.status === "transferring" || current.firecrackerMigration?.status === "recovering") return undefined;
            if (current.runtime.status !== "running") return undefined;
            return runtimeEffects.gatewayTarget
                ? yield* runtimeEffects.gatewayTarget(current, yield* localPlacementToken(projectId))
                : current.runtime.url;
        }),
        signGatewayAuthority: Effect.fn("Projects.signGatewayAuthority")(function* (projectId: Parameters<ZelavisProjectManager["signGatewayAuthority"]>[0], claims: Parameters<ZelavisProjectManager["signGatewayAuthority"]>[1]) {
            if (!runtimeEffects.signGatewayAuthority) return undefined;
            return yield* runtimeEffects.signGatewayAuthority((yield* evaluate(() => normalizeProjectId(projectId))), claims);
        }),
        remove: Effect.fn("Projects.remove")(function* (id: Parameters<ZelavisProjectManager["remove"]>[0]) {
            const projectId = yield* evaluate(() => normalizeProjectId(id));
            yield* clearStartBackoff(projectId);
            autoMigrationBackoff.delete(projectId);
            autoMigrationFailures.delete(projectId);
            const removed = yield* singleFlight(deletionRuns, projectId, () => withProjectLifecycle(projectId, () => Effect.gen(function* () {
                const project = yield* read(projectId);
                if (hasPendingFirecrackerMigration(project?.firecrackerMigration)) return yield* Effect.fail(new ZelavisProjectConflictError("Firecracker migration recovery must finish before deleting this Project."));
                return yield* deleteProject(projectId);
            })));
            upgradeStates.delete(projectId);
            return removed;
        }),
        reconcile: Effect.fn("Projects.reconcile")(function* () {
            if (closing) return;
            return yield* singleFlight(reconciliationRuns, "fleet", () => untilClose(reconcileFleet()));
        }),
        close: Effect.fn("Projects.close")(function* () {
            return yield* singleFlight(closeRuns, "close", Effect.fn("Projects.transition")(function* () {
                closing = true;
                if (reconciliationTimer)
                    clearInterval(reconciliationTimer);
                if (placementRenewal)
                    clearInterval(placementRenewal);
                yield* Scope.close(lifecycleScope, Exit.void);
                const active = reconciliationRuns.get("fleet");
                if (active)
                    (yield* Deferred.await(active).pipe(Effect.ignoreCause));
                for (const migration of [...autoMigrationRuns.values()]) {
                    yield* Deferred.await(migration).pipe(Effect.ignoreCause);
                }
                (yield* runtimeEffects.close());
                for (const token of runtime.custody?.preserveOnClose() ? [] : ownedPlacements.values()) {
                    if (token.nodeId === localPlacementNodeId) {
                        (yield* Effect.catch(integration(() => options.authoritativePlacement?.release(token)), Effect.fn("Projects.recover")(function* () { return undefined; })));
                    }
                }
            }), true);
        }),
    };
    const placementRenewal = options.authoritativePlacement
        ? setInterval(() => {
            void present(mapWithConcurrency([...ownedPlacements.values()], startupConcurrency, Effect.fn("Projects.transition")(function* (token: ProjectPlacementToken) {
                const renewed = yield* integration(() => options.authoritativePlacement!.renew(token, placementLeaseMs));
                // Reconciliation can refresh or replace a claim while a heartbeat is in flight.
                // A stale reply must never tear down its successor.
                if (ownedPlacements.get(token.projectId) !== token) return;
                if (!renewed.granted) {
                    if (renewed.reason === "contended" &&
                        (yield* integration(() => options.authoritativePlacement!.validate(token)))) return;
                    if (ownedPlacements.get(token.projectId) !== token) return;
                    ownedPlacements.delete(token.projectId);
                    if (token.nodeId === localPlacementNodeId) {
                        yield* Effect.catch(runtimeEffects.stop(token.projectId), Effect.fn("Projects.recover")(function* () { return undefined; }));
                    }
                }
                else if (token.nodeId !== localPlacementNodeId) {
                    yield* integration(() => options.dispatch?.()?.dispatchLeaseFenced?.(renewed.placement));
                }
            })).pipe(Effect.ignore, Effect.forkIn(lifecycleScope)));
        }, placementLeaseMs / 3)
        : undefined;
    placementRenewal?.unref?.();
    // An old owner may expire after a control-plane restart. Retry boundedly so
    // a blocked Project becomes runnable without an operator pressing Start.
    // A quorum peer manages one stateless pool. Poll only an unowned pool
    // quickly. Keep the owner's load sampling and normal reconciliation cadence.
    let nextFleetPass = Date.now() + 15000;
    const reconciliationTimer = options.authoritativePlacement || options.firecrackerMigration || options.sampleReplicaLoad
        ? setInterval(() => {
            if (replicatedHttp && ownedPlacements.size && Date.now() < nextFleetPass) return;
            nextFleetPass = Date.now() + 15000;
            void present(manager.reconcile()).catch(() => undefined);
        }, replicatedHttp ? 350 : 15000)
        : undefined;
    reconciliationTimer?.unref?.();
    if (options.autoReconcile !== false) {
        void present(manager.reconcile()).catch(() => undefined);
    }
    const { runtime: description, ...operations } = manager;
    return Object.assign(presentOperations(operations), { runtime: description, withLiveProject, observeProjectTraffic });
});
export function createProjectManager(options: ZelavisProjectManagerOptions): Promise<ZelavisProjectManager> {
  return present(makeProjectManager(options));
}
