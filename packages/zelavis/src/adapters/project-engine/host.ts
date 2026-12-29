import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { isRecord, isUnknown, optional, objectFields, parseJson } from "../../core/json-validation.js";
import { evaluate, integration } from "../../core/runtime/effect-boundary.js";
import { compareVersions, isExactVersion } from "../../updates.js";

/** The first release whose persistent host verifies a recipe's identity only, never its content. */
const IDENTITY_ONLY_HOST_SINCE = "2.0.0-alpha.36";
/** The first release whose code reads each recipe manifest contract. */
const RECIPE_CONTRACT_SINCE: Readonly<Record<number, string>> = { 1: "0.0.0", 2: "2.0.0-alpha.30" };

/**
 * Whether a running host can verify a candidate recipe. From alpha.36 a host checks only identity and digest;
 * an earlier one parses the recipe's manifest with its own code, which knows the contracts of its release.
 */
export const hostReadsRecipe = Effect.fn("ProjectEngine.hostReadsRecipe")(function* (
  runner: string, recipe: { readonly name: string; readonly version: string },
  packageDirectory?: (name: string, version?: string) => Promise<string | undefined> | string | undefined,
) {
  const version = /\/releases\/([^/]+)\/platform\/dist\/adapters\/_node-project-runner\.js$/.exec(runner)?.[1];
  // A checkout's runner is this code; an installed one names its release.
  if (!version || !isExactVersion(version) || compareVersions(version, IDENTITY_ONLY_HOST_SINCE) >= 0) return true;
  const source = yield* integration(() => packageDirectory?.(recipe.name, recipe.version));
  if (!source) return true;
  const manifest = yield* integration(() => readFile(join(source, "package.json"), "utf8"));
  const contract = yield* evaluate(() => {
    const install = parseJson(manifest, objectFields<{ zelavis?: { project?: { install?: unknown } } }>({ zelavis: optional(objectFields<{ project?: { install?: unknown } }>({ project: optional(objectFields<{ install?: unknown }>({ install: optional(isUnknown) })) })) }), "recipe package.json").zelavis?.project?.install;
    return isRecord(install) && typeof install.contract === "number" ? install.contract : 1;
  });
  const since = RECIPE_CONTRACT_SINCE[contract];
  return since !== undefined && compareVersions(version, since) >= 0;
});

export const hostKnowsProjectRole = (runner: string | undefined) => runner === undefined || existsSync(join(dirname(runner), "_node-project-role.js"));
