import { join } from "node:path";
import * as Effect from "effect/Effect";
import { IntegrationFailure } from "../../../core/runtime/effect-boundary.js";
import { ZelavisProjectValidationError, type ZelavisProjectRecord } from "../../../project.js";
import { type createNodeRuntimeCatalog, FORMAT_OF_UNLOCKED_PROJECTS } from "../../runtime/_node-runtime-catalog.js";
import { publishedDataFormat } from "../../storage/_published-data-format.js";
import { readDescriptor, writeDescriptor } from "../files.js";
import { isPreRoleProjectDescriptor, preRoleEngineVersion, supportsEngine } from "./descriptor.js";

// Keep the published path so a failed Project upgrade can return to the exact previous descriptor.
const KEPT_DESCRIPTOR = join(".zelavis", "pre-role-project.json");

function pinnedDescriptor(value: unknown, projectId: string) {
  return isPreRoleProjectDescriptor(value) && value.id === projectId ? value : undefined;
}

export const pinnedLock = (record: unknown, projectId: string) => pinnedDescriptor(record, projectId)?.engine.runtime;

export const preparePinned = Effect.fn("ProjectEngine.v1.preparePinned")(function* (
  directory: string, project: Readonly<ZelavisProjectRecord>, current: unknown,
  catalog: ReturnType<typeof createNodeRuntimeCatalog>,
) {
  if (!supportsEngine(project.engineVersion)) return undefined;
  const live = pinnedDescriptor(current, project.id);
  const descriptor = live && preRoleEngineVersion(live) === project.engineVersion
    ? live : pinnedDescriptor(yield* readDescriptor(join(directory, KEPT_DESCRIPTOR)), project.id);
  if (!descriptor || preRoleEngineVersion(descriptor) !== project.engineVersion) return undefined;
  const locked = descriptor.engine.runtime;
  if (locked) {
    const selected = yield* catalog.select(locked.version);
    if (selected.digest !== locked.digest) return yield* new IntegrationFailure(new Error("The installed engine differs from this Project's exact runtime lock."));
  }
  // Restore the original even when an engine was never recorded. Such a Project must be upgraded explicitly.
  return Effect.gen(function* () {
    yield* writeDescriptor(join(directory, "project.json"), { ...descriptor, name: project.name, desiredState: project.desiredState, updatedAt: project.updatedAt });
    if (!locked) return yield* Effect.fail(new ZelavisProjectValidationError(
      `Project "${project.id}" was created by Zelavis ${descriptor.engine.createdWith}, which recorded no engine of its own. Upgrade the Project to start it; its data is brought forward.`));
  });
});

export const retainForRollback = Effect.fn("ProjectEngine.v1.retainForRollback")(function* (directory: string, projectId: string, current: unknown) {
  const descriptor = pinnedDescriptor(current, projectId);
  if (!descriptor) return undefined;
  yield* writeDescriptor(join(directory, KEPT_DESCRIPTOR), descriptor);
  return descriptor.engine.runtime ?? { version: descriptor.engine.createdWith };
});

export const unlockedDataFormat = (zelavis: string) => publishedDataFormat(zelavis).pipe(Effect.map(format => format ?? FORMAT_OF_UNLOCKED_PROJECTS));
