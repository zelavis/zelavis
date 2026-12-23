import type { RecipeManifest, RecipeMethod } from "./manifest.js";

export interface RecipeRuntimeRequirement {
  readonly methods?: readonly string[];
  readonly downloads: Readonly<Record<string, unknown>>;
  readonly hostRequirement?: string;
}

/** Availability depends on the selected install method and the host's reported platform. */
export function recipeRuntimeAvailability<T extends RecipeRuntimeRequirement>(
  runtimes: readonly T[] | undefined,
  methodId: string | undefined,
  platform: string | undefined,
) {
  return (runtimes ?? [])
    .filter((runtime) => methodId === undefined || runtime.methods === undefined || runtime.methods.includes(methodId))
    .map((runtime) => ({ runtime, hasBuild: platform !== undefined && runtime.downloads[platform] !== undefined }));
}

type RecipeRuntime = NonNullable<RecipeManifest["runtimes"]>[number];

export function planRecipeRuntimeCommands(
  method: Pick<RecipeMethod, "id" | "requires">,
  runtimes: RecipeManifest["runtimes"],
  platform: string | undefined,
) {
  const hostRequirements = new Set(method.requires);
  const pinnedRuntimes: RecipeRuntime[] = [];
  for (const { runtime, hasBuild } of recipeRuntimeAvailability(runtimes, method.id, platform)) {
    if (!hasBuild && runtime.hostRequirement !== undefined) {
      hostRequirements.add(runtime.hostRequirement);
    } else {
      pinnedRuntimes.push(runtime);
    }
  }
  return { hostRequirements: [...hostRequirements], pinnedRuntimes };
}
