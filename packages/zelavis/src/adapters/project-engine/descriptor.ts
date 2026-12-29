import { isRecord } from "../../core/json-validation.js";
import { isNativeProjectDescriptor } from "../_node-project-role.js";
import { isPreRoleProjectDescriptor, preRoleEngineVersion } from "./v1/descriptor.js";

// Also loaded by the resident host. Keep catalog access, file preparation and migration out of this module.
function nativeEngine(record: Readonly<Record<string, unknown>>) {
  if (isNativeProjectDescriptor(record)) return { version: record.engineVersion, target: "native" as const };
  if (isPreRoleProjectDescriptor(record)) return { version: preRoleEngineVersion(record), target: "recipe" as const };
  return undefined;
}

export function isLocalNativeDescriptor(record: Readonly<Record<string, unknown>>, projectId: string) {
  return record.id === projectId && nativeEngine(record) !== undefined;
}

export function assertRemoteNativeDescriptor(record: Readonly<Record<string, unknown>>, projectId: string) {
  const engine = nativeEngine(record);
  if (!engine || record.id !== projectId) throw new Error("Native remote Project snapshot has an invalid descriptor.");
  if (engine.target !== "native") {
    throw new Error(`Project "${projectId}" runs engine ${engine.version}, which another Node cannot start. Upgrade the Project first.`);
  }
}

/** Frozen package required by the selected engine, if any. */
export function snapshotRecipe(record: Readonly<Record<string, unknown>>, version: string) {
  if (record.kind === "zelavis") {
    const engine = nativeEngine(record);
    if (!engine || engine.version !== version) {
      throw new Error("Native Project release has an invalid descriptor or mismatched engine version.");
    }
    if (engine.target === "native") return undefined;
  }
  const recipe = record.recipe;
  if (!isRecord(recipe) || typeof recipe.name !== "string" || typeof recipe.version !== "string" ||
      !isRecord(recipe.artifact) || typeof recipe.artifact.digest !== "string") {
    throw new Error("Project release has a mismatched identity or recipe lock.");
  }
  return { name: recipe.name, version: recipe.version, digest: recipe.artifact.digest };
}

export function installedEngineTarget(record: Readonly<Record<string, unknown>>, version: string, integrationOnly = false) {
  if (integrationOnly) return { target: "integration" as const, digest: undefined };
  const lock = isRecord(record.engine) ? record.engine.runtime : undefined;
  if (!isRecord(lock) || lock.version !== version || typeof lock.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(lock.digest)) {
    throw new Error("Installed Project requires its exact runtime engine lock.");
  }
  return { target: snapshotRecipe(record, version) ? "recipe" as const : "native" as const, digest: lock.digest };
}
