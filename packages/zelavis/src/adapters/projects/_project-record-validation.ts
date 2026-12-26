import type { ZelavisProjectDriverCapabilities } from "../../core/workload/index.js";
import { isRecord, objectFields, optional, arrayOf, literal, isString, isFiniteNumber, isBoolean, isTimestamp } from "../../core/json-validation.js";
import type { ZelavisProjectDescriptor, ZelavisProjectInstallLock, ZelavisProjectRecipeLock, ZelavisProjectRecord } from "../../project.js";
import { isProjectIsolationMode } from "../../project-isolation.js";
import { isExactVersion } from "../../updates.js";
import { isNativeProjectDescriptor } from "../_node-project-role.js";
import type {
  ZelavisProjectIsolationIntent, ZelavisResourceLimitIntent, ZelavisProjectResourceIntent,
} from "../../project-isolation.js";

const enforcement = literal("required", "advisory");
const resource = objectFields<ZelavisResourceLimitIntent>({ limit: isFiniteNumber, enforcement });
const resources = objectFields<ZelavisProjectResourceIntent>({ cpuMillicores: optional(resource), memoryMiB: optional(resource), pids: optional(resource), diskMiB: optional(resource) });
const isolation = objectFields<ZelavisProjectIsolationIntent>({
  boundary: optional(objectFields<NonNullable<ZelavisProjectIsolationIntent["boundary"]>>({ minimum: literal("process", "os-container", "microvm"), enforcement })),
  filesystem: optional(enforcement), process: optional(enforcement), network: optional(enforcement), resources: optional(resources),
});
const recipe = objectFields<ZelavisProjectRecipeLock>({ name: isString, title: isString, version: isString,
  specifier: isString, runtimeKinds: arrayOf(isString), hostPackages: optional(arrayOf(isString)),
  isolation: optional(isolation), managed: optional(objectFields<{ adminTitle?: string; adminPath?: string }>({
    adminTitle: optional(isString), adminPath: optional(isString) })),
  install: optional(objectFields<ZelavisProjectInstallLock>({
    method: isString, driver: literal("js", "oci"), image: optional(isString), httpPort: optional(isFiniteNumber), persistent: optional(isBoolean), outbound: optional(isBoolean), replicas: optional(isFiniteNumber),
    maxReplicas: optional(isFiniteNumber), connectionsPerReplica: optional(isFiniteNumber), requestsPerSecondPerReplica: optional(isFiniteNumber), httpModule: optional(isString), requires: arrayOf(isString), software: isString })),
  artifact: optional(objectFields<{ digest: string }>({ digest: runtimeReleaseRecordDigest })),
});
function runtimeReleaseRecordDigest(value: unknown): value is string {
  return isString(value) && /^sha256:[a-f0-9]{64}$/.test(value);
}
const nativeDescriptorRecord = objectFields<{
  id: string;
  name: string;
  kind: "zelavis";
  runtimeKind: "native";
  engineVersion: string;
  ownerProjectId?: string;
  isolationMode?: string;
  storageReady?: true;
}>({
  id: isString, name: isString, kind: literal("zelavis"), runtimeKind: literal("native"),
  engineVersion: isExactVersion, ownerProjectId: optional(isString),
  isolationMode: optional(isProjectIsolationMode), storageReady: optional((value): value is true => value === true),
});
const recipeDescriptorRecord = objectFields<{
  id: string;
  name: string;
  kind: string;
  recipe: ZelavisProjectRecipeLock;
  runtimeKind: string;
  ownerProjectId?: string;
  isolationMode?: string;
  storageReady?: true;
}>({
  id: isString, name: isString, kind: isString, recipe, runtimeKind: isString,
  ownerProjectId: optional(isString), isolationMode: optional(isProjectIsolationMode), storageReady: optional((value): value is true => value === true),
});
/** Frozen host files carry a descriptor, not live registry/runtime state. */
export function projectDescriptorRecord(value: unknown): value is ZelavisProjectDescriptor {
  if (!isRecord(value)) return false;
  if (value.kind === "zelavis") {
    return isNativeProjectDescriptor(value) && nativeDescriptorRecord(value);
  }
  return value.engineVersion === undefined && recipeDescriptorRecord(value);
}

const capabilities = objectFields<ZelavisProjectDriverCapabilities>({
    unavailableReason: optional(isString), movable: isBoolean, liveMigration: isBoolean,
  persistentFilesystem: isBoolean, resourceLimits: isBoolean, statelessRuntimeReplicas: isBoolean,
  managedStorage: isBoolean, managedDatabase: isBoolean, databaseReplication: isBoolean,
  tenantPlacement: isBoolean, databaseSharding: isBoolean, independentRuntimeVersion: isBoolean,
  zeroDowntimeUpdates: optional(isBoolean), recipeUpdateMode: optional(literal("engine", "integration")),
  secureIsolation: isBoolean, runtimeOwnership: literal("platform-process", "zelavis-agent"),
  survivesControlPlaneRestart: isBoolean, description: isString });
type PreparedProject = ZelavisProjectDescriptor & Pick<ZelavisProjectRecord, "createdAt" | "updatedAt" | "desiredState"> & {
  runtime: { driver: string; capabilities: ZelavisProjectDriverCapabilities };
};
const preparedRuntimeRecord = objectFields<PreparedProject["runtime"]>({ driver: isString, capabilities });
const preparedNativeRecord = objectFields<{
  id: string;
  name: string;
  kind: "zelavis";
  runtimeKind: "native";
  engineVersion: string;
  ownerProjectId?: string;
  isolationMode?: string;
  storageReady?: true;
  createdAt: string;
  updatedAt: string;
  desiredState: "running" | "stopped";
  runtime: PreparedProject["runtime"];
}>({
  id: isString, name: isString, kind: literal("zelavis"), runtimeKind: literal("native"),
  engineVersion: isExactVersion, ownerProjectId: optional(isString), isolationMode: optional(isProjectIsolationMode), storageReady: optional((value): value is true => value === true),
  createdAt: isTimestamp, updatedAt: isTimestamp, desiredState: literal("running", "stopped"),
  runtime: preparedRuntimeRecord,
});
const preparedRecipeRecord = objectFields<{
  id: string;
  name: string;
  kind: string;
  recipe: ZelavisProjectRecipeLock;
  runtimeKind: string;
  ownerProjectId?: string;
  isolationMode?: string;
  storageReady?: true;
  createdAt: string;
  updatedAt: string;
  desiredState: "running" | "stopped";
  runtime: PreparedProject["runtime"];
}>({
  id: isString, name: isString, kind: isString, recipe, runtimeKind: isString,
  ownerProjectId: optional(isString), isolationMode: optional(isProjectIsolationMode), storageReady: optional((value): value is true => value === true),
  createdAt: isTimestamp, updatedAt: isTimestamp, desiredState: literal("running", "stopped"),
  runtime: preparedRuntimeRecord,
});
export function preparedProjectRecord(value: unknown): value is PreparedProject {
  if (!isRecord(value)) return false;
  if (value.kind === "zelavis") {
    return value.recipe === undefined && preparedNativeRecord(value);
  }
  return value.engineVersion === undefined && preparedRecipeRecord(value);
}
/** A frozen descriptor has no live process status; dispatch creates that state. */
export function projectForRemoteStart(prepared: PreparedProject): ZelavisProjectRecord {
  const shared = {
    id: prepared.id, name: prepared.name, runtimeKind: prepared.runtimeKind,
    ...(prepared.isolationMode ? { isolationMode: prepared.isolationMode } : {}),
    ...(prepared.ownerProjectId ? { ownerProjectId: prepared.ownerProjectId } : {}),
    ...(prepared.storageReady ? { storageReady: true as const } : {}),
    createdAt: prepared.createdAt, updatedAt: prepared.updatedAt, desiredState: prepared.desiredState,
    capabilities: prepared.runtime.capabilities,
    runtime: { driver: prepared.runtime.driver, status: "stopped" as const },
  };
  if (prepared.kind === "zelavis" && prepared.recipe === undefined) {
    return { ...shared, kind: "zelavis", engineVersion: prepared.engineVersion };
  }
  return { ...shared, kind: prepared.kind, recipe: prepared.recipe! };
}
