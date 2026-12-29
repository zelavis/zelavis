import { isRecord } from "../../../core/json-validation.js";
import { compareVersions, isExactVersion } from "../../../updates.js";

/**
 * What an engine published before the direct native Project role (up to `2.0.0-alpha.47`) needs to run a Project.
 *
 * Such an engine starts only from a descriptor that locks the `@zelavis/app` recipe and from that recipe's frozen
 * package. A Platform update never changes a Project's engine, so these files stay as they are until the Project's own
 * upgrade moves it to an engine with the role. The Platform's own records use the current format throughout.
 */
const PRE_ROLE_RECIPE = "@zelavis/app";
const digest = (value: unknown) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
export const supportsEngine = (version: unknown): version is string =>
  isExactVersion(version) && compareVersions(version, "2.0.0-alpha.47") <= 0;
const PROJECT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export interface PreRoleProjectDescriptor extends Readonly<Record<string, unknown>> {
  readonly id: string;
  readonly kind: "zelavis";
  readonly recipe: { readonly name: string; readonly version: string; readonly artifact: { readonly digest: string } };
  readonly engine: {
    readonly createdWith: string;
    /** The exact engine the Project is locked to. Releases up to `2.0.0-alpha.15` recorded none: the Project ran the Platform's own. */
    readonly runtime?: { readonly version: string; readonly digest: string };
  };
}

export const isPreRoleRecipe = (recipe: unknown): boolean => isRecord(recipe) && recipe.name === PRE_ROLE_RECIPE;

export function isPreRoleProjectDescriptor(value: unknown): value is PreRoleProjectDescriptor {
  if (!isRecord(value) || value.kind !== "zelavis" || value.runtimeKind !== "native") return false;
  if (typeof value.id !== "string" || value.id.length > 256 || !PROJECT_ID.test(value.id)) return false;
  const { recipe, engine } = value;
  if (!isRecord(recipe) || !isPreRoleRecipe(recipe) || !isExactVersion(recipe.version) ||
      !isRecord(recipe.artifact) || !digest(recipe.artifact.digest)) return false;
  if (!isRecord(engine) || !supportsEngine(engine.createdWith)) return false;
  if (engine.runtime === undefined) return value.engineVersion === undefined;
  return isRecord(engine.runtime) && supportsEngine(engine.runtime.version) && digest(engine.runtime.digest) &&
    // A descriptor naming two engines is an interrupted change, not a lock.
    (value.engineVersion === undefined || value.engineVersion === engine.runtime.version);
}

/** The engine that wrote the Project's data: its lock, or the release that created it where none was recorded. */
export const preRoleEngineVersion = (descriptor: PreRoleProjectDescriptor): string =>
  descriptor.engine.runtime?.version ?? descriptor.engine.createdWith;
