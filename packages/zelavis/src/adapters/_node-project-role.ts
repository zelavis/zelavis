import { isRecord } from "../core/json-validation.js";
import { isProjectIsolationMode } from "../project-isolation.js";
import { isExactVersion } from "../updates.js";

const PROJECT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_PROJECT_ID_LENGTH = 256;

/**
 * Pure, host-light validator for direct native Zelavis Project descriptors.
 * Verifies identity, runtime family, optional isolation assignment, exact
 * engine version, and absence of recipe fields before any worker opens.
 */
export function isNativeProjectDescriptor(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0 || value.id.length > MAX_PROJECT_ID_LENGTH || !PROJECT_ID_PATTERN.test(value.id)) {
    return false;
  }
  if (typeof value.name !== "string" || !value.name.trim()) return false;
  if (value.kind !== "zelavis") return false;
  if (value.runtimeKind !== "native") return false;
  if (!isExactVersion(value.engineVersion)) return false;
  if (value.isolationMode !== undefined && !isProjectIsolationMode(value.isolationMode)) return false;
  if (value.storageReady !== undefined && value.storageReady !== true) return false;
  if (value.ownerProjectId !== undefined && (typeof value.ownerProjectId !== "string" || value.ownerProjectId.length === 0 || value.ownerProjectId.length > MAX_PROJECT_ID_LENGTH || !PROJECT_ID_PATTERN.test(value.ownerProjectId))) {
    return false;
  }
  if ("recipe" in value && value.recipe !== undefined) return false;
  if ("recipeStatus" in value && value.recipeStatus !== undefined) return false;
  if ("recipeHistory" in value && value.recipeHistory !== undefined) return false;
  return true;
}
