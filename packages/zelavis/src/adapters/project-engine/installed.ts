import { join } from "node:path";
import * as Effect from "effect/Effect";
import { isRecord } from "../../core/json-validation.js";
import { evaluate, IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { runtimeReleaseRecord, type RuntimeRelease } from "../../core/runtime/handover.js";
import { isNativeProject, type ZelavisProjectDescriptor, type ZelavisProjectRecord, type ZelavisProjectRecipeLock } from "../../project.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { createNodeRuntimeCatalog } from "../runtime/_node-runtime-catalog.js";
import { dataFormatOnDisk, settleDataSwap, undoDataSwap } from "../storage/_node-data-layout.js";
import { readDescriptor, writeDescriptor } from "./files.js";
import * as v1 from "./v1/installed.js";

type Configuration = { readonly directory: string; readonly rootOwned: boolean };
type Catalog = ReturnType<typeof createNodeRuntimeCatalog>;
type Source = { readonly version: string; readonly digest?: string };

function creationEngine(record: Record<string, unknown> | undefined): { createdWith: string; runtime?: RuntimeRelease } {
  if (!record) return { createdWith: ZELAVIS_VERSION };
  const engine = record.engine;
  if (!isRecord(engine) || typeof engine.createdWith !== "string") throw new Error("Project descriptor has no engine creation identity.");
  if (engine.runtime === undefined) return { createdWith: engine.createdWith };
  if (!runtimeReleaseRecord(engine.runtime)) throw new Error("Malformed exact Project runtime engine lock.");
  return { createdWith: engine.createdWith, runtime: engine.runtime };
}

export const readCreationEngine = Effect.fn("ProjectEngine.readCreationEngine")(function* (directory: string) {
  const record = yield* readDescriptor(join(directory, "project.json"));
  return yield* evaluate(() => creationEngine(record));
});

/** Prepare a write without activating the new lock until the driver has migrated the data. */
export const planProjectEngine = Effect.fn("ProjectEngine.plan")(function* (
  directory: string, project: Readonly<ZelavisProjectRecord>, configuration: Configuration | undefined,
  integrationOnly: boolean, runtime: { driver: string; capabilities: ZelavisProjectRecord["capabilities"] },
) {
  const path = join(directory, "project.json");
  const record = yield* readDescriptor(path);
  const engine = yield* evaluate(() => creationEngine(record));
  const native = isNativeProject(project);
  let migration: { catalog: Catalog; previous: Source; target: RuntimeRelease } | undefined;
  if (configuration) {
    const catalog = createNodeRuntimeCatalog(configuration);
    if (native && !integrationOnly) {
      const write = yield* v1.preparePinned(directory, project, record, catalog);
      if (write) return { write: () => write, migration: undefined };
    }
    const selected = native
      ? yield* createNodeRuntimeCatalog({ ...configuration, requireProjectRole: true }).select(project.engineVersion)
      : engine.runtime ? yield* catalog.select(engine.runtime.version) : yield* catalog.latest();
    if (engine.runtime && (!native || project.engineVersion === engine.runtime.version) && engine.runtime.digest !== selected.digest)
      return yield* new IntegrationFailure(new Error("The installed engine differs from this Project's exact runtime lock."));
    const retained = native ? yield* v1.retainForRollback(directory, project.id, record) : undefined;
    const previous = engine.runtime ?? retained;
    if (!integrationOnly && previous && previous.version !== selected.version) migration = { catalog, previous, target: selected };
    engine.runtime = selected;
  }
  const write = (recipe?: ZelavisProjectRecipeLock) => writeDescriptor(path, { ...project, ...(recipe ? { recipe } : {}), engine, runtime });
  return { write, migration };
});

export const nativeEngineVersions = Effect.fn("ProjectEngine.versions")(function* (
  configuration: Configuration, directory: string, project?: Readonly<ZelavisProjectDescriptor>,
) {
  const catalog = createNodeRuntimeCatalog({ ...configuration, requireProjectRole: true });
  const listed = yield* catalog.list();
  const record = project ? yield* readDescriptor(join(directory, "project.json")) : undefined;
  const created = yield* evaluate(() => creationEngine(record));
  const current = created.runtime?.version ?? project?.engineVersion;
  // Only the Project holding this exact lock may continue using an engine without the native role.
  const lock = project && v1.pinnedLock(record, project.id);
  const pinned = lock && listed.some(entry => entry.version === lock.version && entry.status !== "available")
    ? (yield* createNodeRuntimeCatalog(configuration).list()).find(entry => entry.version === lock.version && entry.status === "available" && entry.digest === lock.digest)
    : undefined;
  const versions = pinned ? listed.map(entry => entry.version === pinned.version ? pinned : entry) : listed;
  const root = join(directory, ".zelavis");
  const currentDataFormat = current
    ? yield* dataFormatOnDisk({ zelavis: root }, created.runtime ? yield* catalog.dataFormat(current) : yield* v1.unlockedDataFormat(root)).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  return { selectable: true, current, ...(currentDataFormat === undefined ? {} : { currentDataFormat }), latest: listed.find(value => value.status === "available")?.version, versions };
});

export const settleMigrationSource = Effect.fn("ProjectEngine.settleMigrationSource")(function* (root: string, catalog: Catalog, previous: Source, stamp: string) {
  const paths = { zelavis: root };
  if (previous.digest === undefined) {
    // No lock was committed, so any interrupted swap must be undone.
    yield* undoDataSwap(paths, stamp);
    return yield* v1.unlockedDataFormat(root);
  }
  const format = yield* catalog.dataFormat(previous.version);
  yield* settleDataSwap(paths, format, stamp);
  return format;
});

export const migrationExporter = (catalog: Catalog, previous: Source, format: number) =>
  previous.digest === undefined ? catalog.exporterForUnlocked(previous.version, format)
    : catalog.resolve({ version: previous.version, digest: previous.digest }, "project", {}, {}).pipe(
      Effect.map(engine => ({ executable: engine.executable, platform: join(engine.cwd, "platform") })));
