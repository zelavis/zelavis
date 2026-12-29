import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import { isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, integration, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { isProjectIsolationMode } from "../../project-isolation.js";
import type { ZelavisSystemStoreRecord, ZelavisSystemStoreValue } from "../../system-store.js";
import { isExactVersion } from "../../updates.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { CURRENT_FORMAT } from "../../db/format.js";
import { isPreRoleProjectDescriptor, isPreRoleRecipe, preRoleEngineVersion, type PreRoleProjectDescriptor } from "../project-engine/v1/descriptor.js";
import { createLocalSqliteSystemStore, type LocalSqliteSystemStore } from "../storage/_sqlite-system-store.js";
import { publishedDataFormat } from "../storage/_published-data-format.js";

/**
 * Brings the Project records of every release published before the direct native Project role (up to `2.0.0-alpha.47`)
 * to the current shape, and returns them when the Platform goes back to such a release.
 *
 * It runs inside the incoming engine, after the earlier engine has released the store and while this engine alone owns
 * it. During an update the host may still go back to the earlier engine, which cannot read converted records, and that
 * engine must find its own records even if this process is killed. So until the host has committed this release, the
 * records on disk keep the earlier shape: they are converted as they are read, and written back in the shape they had.
 * Once it is committed, one transaction stores the current shape and keeps each native Project's original.
 */
const PROJECTS = "projects";
const SHARD_PLACEMENTS = "fabric.app-data-placement.v1";
/** The original record of each converted native Project. It is what lets the Platform return to the release that wrote it. */
const ORIGINALS = "project-state-upgrade";
const MAX_PROJECTS = 4096;
const COMMIT_POLL_MS = 250;
const NATIVE_RECIPE_FIELDS = ["recipe", "recipeStatus", "recipeHistory"] as const;

type StoredProject = Readonly<Record<string, ZelavisSystemStoreValue>>;
interface Conversion {
  /** The exact engine a native Project keeps. Absent for a recipe-backed Project, which only gains its isolation mode. */
  readonly engineVersion?: string;
  /** The record as an earlier release stored it. */
  readonly original: StoredProject;
}

const isStoredProject = (value: unknown): value is StoredProject => isRecord(value);

export class ProjectStateRefusal extends Error {
  constructor(summary: string, readonly problems: readonly string[]) {
    super(`${summary} ${problems.slice(0, 20).join(" ")}${problems.length > 20 ? ` (and ${problems.length - 20} more)` : ""}`);
    this.name = "ProjectStateRefusal";
  }
}

const convert = (value: ZelavisSystemStoreValue, { engineVersion }: Conversion): ZelavisSystemStoreValue => {
  if (!isStoredProject(value)) return value;
  // Every published release ran every Project as a plain process, whatever it left unsaid.
  const isolationMode = value.isolationMode ?? "process";
  if (engineVersion === undefined) return { ...value, runtimeKind: "native", isolationMode };
  const native = Object.fromEntries(Object.entries(value).filter(([field]) => !NATIVE_RECIPE_FIELDS.some(removed => removed === field)));
  return { ...native, engineVersion, runtimeKind: "native", isolationMode };
};

const restore = (value: ZelavisSystemStoreValue, { engineVersion, original }: Conversion): ZelavisSystemStoreValue => {
  if (!isStoredProject(value)) return value;
  // The earlier shape cannot hold either change, so neither is accepted before it is replaced.
  if (value.isolationMode !== "process" || engineVersion !== undefined && (value.engineVersion !== engineVersion || value.runtimeUpdate !== undefined)) {
    throw new Error("A Project's engine and isolation cannot change until the Platform's own update has finished. Try again in a moment.");
  }
  const { isolationMode: _isolationMode, ...earlier } = value;
  if (engineVersion === undefined) return earlier;
  const { engineVersion: _engineVersion, ...withoutEngine } = earlier;
  return {
    ...withoutEngine,
    ...(original.engineVersion === undefined ? {} : { engineVersion: original.engineVersion }),
    ...Object.fromEntries(NATIVE_RECIPE_FIELDS.flatMap(field => original[field] === undefined ? [] : [[field, original[field]]])),
  };
};

/** One record's conversion, `undefined` when it already has the current shape, or a refusal that names what to do. */
function planRecord(key: string, value: ZelavisSystemStoreValue, descriptor: PreRoleProjectDescriptor | undefined, engineLocks: boolean, dataFormat?: number): Conversion | undefined {
  const refuse = (reason: string): never => { throw new Error(`Project "${key}" ${reason}`); };
  if (!isStoredProject(value) || value.id !== key) return refuse("has a malformed record.");
  if (value.kind === "zelavis" && value.recipe === undefined) {
    // Not an earlier release's record. If it is damaged, the Project driver reports that Project; the Platform still starts.
    if (!isExactVersion(value.engineVersion) || !isProjectIsolationMode(value.isolationMode)) return undefined;
    return engineLocks || value.engineVersion === ZELAVIS_VERSION ? undefined : { engineVersion: ZELAVIS_VERSION, original: value };
  }
  if (value.runtimeKind !== undefined && value.runtimeKind !== "native") return refuse(`uses the unsupported runtime kind "${String(value.runtimeKind)}".`);
  if ((value.kind === "zelavis") !== isPreRoleRecipe(value.recipe)) return refuse("does not name the recipe its kind was published with.");
  if (value.kind !== "zelavis") {
    if (!isRecord(value.recipe)) return refuse("is missing its recipe lock.");
    if (value.isolationMode !== undefined) return undefined;
    const install = value.recipe.install;
    if (isRecord(install) && (install.httpModule !== undefined || install.driver === "oci")) return refuse("requires an explicit isolation mode for its install contract.");
    return { original: value };
  }
  if (value.isolationMode !== undefined && value.isolationMode !== "process") return refuse(`stores the isolation mode "${String(value.isolationMode)}", which no published native Project had.`);
  if (value.runtimeUpdate !== undefined) return refuse("has an unfinished engine update. Start or stop it on the current release so that update settles, then update again.");
  if (value.placement !== undefined) return refuse("is placed on another server, whose Agent cannot keep its engine across this update. Bring it back to this server first.");
  if (value.engineVersion !== undefined && !isExactVersion(value.engineVersion)) return refuse("names no exact engine version.");
  if (!engineLocks) {
    if (dataFormat !== undefined && dataFormat !== CURRENT_FORMAT) return refuse(`holds data in layout ${dataFormat}, and this release reads layout ${CURRENT_FORMAT}. A copy from a package manager has no earlier engine to bring it forward: start the release that ran it again, or move this data directory to a server installation, which can.`);
    return { engineVersion: ZELAVIS_VERSION, original: value };
  }
  const locked = descriptor && preRoleEngineVersion(descriptor);
  const recorded = isExactVersion(value.engineVersion) ? value.engineVersion : undefined;
  if (recorded !== undefined && locked !== undefined && recorded !== locked) return refuse(`names engine ${recorded}, but its files are locked to ${locked}. Start it on the current release so they agree, then update again.`);
  const engineVersion = recorded ?? locked;
  if (engineVersion === undefined) return refuse("records no engine version, in its record or in its files. Start it on the current release, or delete it, then update again.");
  return { engineVersion, original: value };
}

const readDescriptor = Effect.fn("ProjectStateUpgrade.readDescriptor")(function* (projectsDirectory: string, id: string) {
  const source = yield* integration(() => readFile(join(projectsDirectory, id, "project.json"), "utf8")).pipe(
    Effect.catchIf(error => { const cause = unwrapFailure(error); return isRecord(cause) && cause.code === "ENOENT"; }, () => Effect.succeed(undefined)));
  if (source === undefined) return undefined;
  const value = yield* evaluate(() => parseJson(source, isRecord, `Project "${id}" descriptor`));
  return isPreRoleProjectDescriptor(value) && value.id === id ? value : undefined;
});

const legacyIsolationPolicy = (value: ZelavisSystemStoreValue | undefined): ZelavisSystemStoreValue | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !Array.isArray(value.enabledBackends) || value.enabledBackends.some(entry => typeof entry !== "string")) {
    throw new Error("The stored deployment-backends policy is malformed.");
  }
  // No published release wrote this field. Dropping it could weaken an isolation minimum someone set.
  if (value.isolationModes !== undefined) throw new Error("The stored deployment-backends policy names isolation modes, which no published release wrote.");
  return { minimum: "auto", docker: value.enabledBackends.includes("docker") };
};

const shardPlacementNeedsUpgrade = (value: ZelavisSystemStoreValue): boolean =>
  isRecord(value) && Array.isArray(value.placements) &&
  value.placements.some(entry => isRecord(entry) && entry.engine === undefined);

const convertShardPlacement = (value: ZelavisSystemStoreValue): ZelavisSystemStoreValue => {
  if (!isRecord(value) || !Array.isArray(value.placements)) return value;
  return {
    ...value,
    placements: value.placements.map(entry =>
      isRecord(entry) && entry.engine === undefined ? { ...entry, engine: "sqlite" } : entry),
  };
};

const restoreShardPlacement = (value: ZelavisSystemStoreValue): ZelavisSystemStoreValue => {
  if (!isRecord(value) || !Array.isArray(value.placements)) return value;
  if (value.scaledOut === true || value.placements.some(entry => isRecord(entry) && entry.engine !== undefined && entry.engine !== "sqlite")) {
    throw new Error("A Project's RocksDB shard placement cannot be written or returned to an earlier release until the Platform's update finishes.");
  }
  const { scaledOut: _scaledOut, ...earlier } = value;
  return {
    ...earlier,
    placements: value.placements.map(entry => {
      if (!isRecord(entry)) return entry;
      const { engine: _engine, ...withoutEngine } = entry;
      return withoutEngine;
    }),
  };
};

const planState = Effect.fn("ProjectStateUpgrade.plan")(function* (store: LocalSqliteSystemStore, projectsDirectory: string, engineLocks: boolean) {
  const records = yield* evaluate(() => store.list(PROJECTS));
  if (records.length > MAX_PROJECTS) return yield* evaluate((): never => { throw new Error(`Cannot upgrade more than ${MAX_PROJECTS} Projects at once.`); });
  const conversions = new Map<string, Conversion>(), problems: string[] = [];
  for (const record of records) {
    const native = isRecord(record.value) && record.value.kind === "zelavis" && record.value.recipe !== undefined;
    const planned = yield* Effect.result(Effect.gen(function* () {
      const descriptor = native && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(record.key) ? yield* readDescriptor(projectsDirectory, record.key) : undefined;
      const dataFormat = descriptor && !engineLocks ? yield* publishedDataFormat(join(projectsDirectory, record.key, ".zelavis")) : undefined;
      return yield* evaluate(() => planRecord(record.key, record.value, descriptor, engineLocks, dataFormat));
    }));
    if (planned._tag === "Failure") problems.push(planned.failure.message);
    else if (planned.success) conversions.set(record.key, planned.success);
  }
  if (problems.length > 0) return yield* evaluate((): never => {
    throw new ProjectStateRefusal(`Zelavis ${ZELAVIS_VERSION} cannot take over this installation's Projects; nothing was changed.`, problems);
  });
  const shardPlacements = new Set<string>();
  for (const record of yield* evaluate(() => store.list(SHARD_PLACEMENTS))) {
    if (shardPlacementNeedsUpgrade(record.value)) shardPlacements.add(record.key);
  }
  const policy = yield* evaluate(() => store.get("isolation", "policy") ? undefined : legacyIsolationPolicy(store.get("deployment-backends", "policy")?.value));
  return { conversions, shardPlacements, policy };
});

const writeValue = "UPDATE zelavis_system_records SET value_json = ? WHERE namespace = ? AND record_key = ?";
const insertRecord = "INSERT OR REPLACE INTO zelavis_system_records (namespace, record_key, value_json, updated_at) VALUES (?, ?, ?, ?)";

/**
 * Opens the Platform's store for the current release. `selected` answers whether the host has committed this release;
 * until it has, the earlier shape stays on disk (see above).
 */
export const openCurrentProjectState = Effect.fn("ProjectStateUpgrade.open")(function* (options: {
  readonly store: LocalSqliteSystemStore;
  readonly projectsDirectory: string;
  /**
   * Whether this installation keeps each release it installed, so that a Project stays on its own engine. Without that
   * (a package-manager install, a checkout) there is one engine, the Platform's, and every native Project runs on it.
   */
  readonly engineLocks: boolean;
  /** Where the whole store is copied, afresh, right before it is converted. */
  readonly backupFile: string;
  readonly selected: Effect.Effect<boolean, TaggedFailure>;
}): Effect.fn.Return<LocalSqliteSystemStore, TaggedFailure> {
  const { store } = options;
  const { conversions, shardPlacements, policy } = yield* planState(store, options.projectsDirectory, options.engineLocks);
  if (conversions.size === 0 && shardPlacements.size === 0 && policy === undefined) return store;
  let pending = true;
  const persist = evaluate(() => {
    store.exportSnapshot(options.backupFile);
    store.transaction(database => {
      const at = new Date().toISOString();
      for (const [key, conversion] of conversions) {
        const record = store.get(PROJECTS, key);
        if (!record) continue;
        // The record's own time is kept: a writer that read it before this moment still compares equal.
        database.prepare(writeValue).run(JSON.stringify(convert(record.value, conversion)), PROJECTS, key);
        if (conversion.engineVersion !== undefined && conversion.original.recipe !== undefined) {
          database.prepare(insertRecord).run(ORIGINALS, key, JSON.stringify({ engineVersion: conversion.engineVersion, original: conversion.original }), at);
        }
      }
      for (const key of shardPlacements) {
        const record = store.get(SHARD_PLACEMENTS, key);
        if (!record) continue;
        database.prepare(writeValue).run(JSON.stringify(convertShardPlacement(record.value)), SHARD_PLACEMENTS, key);
      }
      if (policy !== undefined && !store.get("isolation", "policy")) database.prepare(insertRecord).run("isolation", "policy", JSON.stringify(policy), at);
    });
    pending = false;
  });
  if (yield* options.selected) {
    yield* persist;
    yield* Effect.logInfo(`Upgraded ${conversions.size} stored Project(s) to the Zelavis ${ZELAVIS_VERSION} format.`);
    return store;
  }
  const settle = Effect.gen(function* () {
    while (pending) {
      yield* Effect.sleep(COMMIT_POLL_MS);
      yield* Effect.gen(function* () {
        if ((yield* options.selected) && pending) yield* persist;
      }).pipe(Effect.catch(error => Effect.logWarning(`The Project state upgrade is not stored yet and will be retried: ${error.message}`).pipe(
        Effect.andThen(Effect.sleep(5_000)))));
    }
  });
  const settling = Effect.runFork(settle);
  const staged = (namespace: string, key: string) => pending && namespace === PROJECTS ? conversions.get(key) : undefined;
  const stagedPlacement = (namespace: string, key: string) => pending && namespace === SHARD_PLACEMENTS && shardPlacements.has(key);
  const read = (record: ZelavisSystemStoreRecord): ZelavisSystemStoreRecord => {
    const conversion = staged(record.namespace, record.key);
    if (conversion) return { ...record, value: convert(record.value, conversion) };
    if (stagedPlacement(record.namespace, record.key)) return { ...record, value: convertShardPlacement(record.value) };
    return record;
  };
  /** The stored value `expected` stands for, or `undefined` when the record no longer reads as it. */
  const storedAs = (namespace: string, key: string, expected: ZelavisSystemStoreValue) => {
    const record = store.get(namespace, key);
    return record && JSON.stringify(read(record).value) === JSON.stringify(expected) ? record.value : undefined;
  };
  return {
    ...store,
    page: (namespace, input) => { const page = store.page(namespace, input); return { ...page, records: page.records.map(read) }; },
    list: namespace => store.list(namespace).map(read),
    get: (namespace, key) => {
      const record = store.get(namespace, key);
      if (record) return read(record);
      return pending && policy !== undefined && namespace === "isolation" && key === "policy" ? { namespace, key, value: policy, updatedAt: new Date(0).toISOString() } : undefined;
    },
    set: (namespace, key, value) => {
      const conversion = staged(namespace, key);
      if (conversion) return { ...store.set(namespace, key, restore(value, conversion)), value };
      if (stagedPlacement(namespace, key)) return { ...store.set(namespace, key, restoreShardPlacement(value)), value };
      return store.set(namespace, key, value);
    },
    setIfAbsent: (namespace, key, value) => {
      const result = store.setIfAbsent(namespace, key, value);
      return result.created ? result : { ...result, record: read(result.record) };
    },
    compareAndSet: (namespace, key, expectedUpdatedAt, value, expectedValue) => {
      const conversion = staged(namespace, key);
      const placement = stagedPlacement(namespace, key);
      if (!conversion && !placement) return store.compareAndSet(namespace, key, expectedUpdatedAt, value, expectedValue);
      const stored = expectedValue === undefined ? undefined : storedAs(namespace, key, expectedValue);
      if (expectedValue !== undefined && stored === undefined) return undefined;
      const written = store.compareAndSet(namespace, key, expectedUpdatedAt,
        conversion ? restore(value, conversion) : restoreShardPlacement(value), stored);
      return written && { ...written, value };
    },
    // A Project deleted before the commit and created again is a new one: its record has the current shape from the start.
    delete: (namespace, key) => {
      if (staged(namespace, key)) conversions.delete(key);
      if (stagedPlacement(namespace, key)) shardPlacements.delete(key);
      return store.delete(namespace, key);
    },
    compareAndDelete: (namespace, key, expectedUpdatedAt, expectedValue) => {
      const isStaged = staged(namespace, key) !== undefined || stagedPlacement(namespace, key);
      const stored = isStaged && expectedValue !== undefined ? storedAs(namespace, key, expectedValue) : expectedValue;
      if (expectedValue !== undefined && stored === undefined) return false;
      const deleted = store.compareAndDelete(namespace, key, expectedUpdatedAt, stored);
      if (deleted) {
        if (staged(namespace, key)) conversions.delete(key);
        if (stagedPlacement(namespace, key)) shardPlacements.delete(key);
      }
      return deleted;
    },
    close: () => {
      pending = false;
      Effect.runFork(Fiber.interrupt(settling));
      store.close();
    },
  };
});

/** Each Project's record as the earlier release wrote it, or a refusal naming the Projects that release cannot run. */
function planReturn(store: LocalSqliteSystemStore, version: string): {
  readonly projects: ReadonlyMap<string, ZelavisSystemStoreValue>;
  readonly placements: ReadonlyMap<string, ZelavisSystemStoreValue>;
} {
  const returned = new Map<string, ZelavisSystemStoreValue>(), placements = new Map<string, ZelavisSystemStoreValue>(), problems: string[] = [];
  for (const { key, value } of store.list(PROJECTS)) {
    if (!isStoredProject(value)) { problems.push(`Project "${key}" has a malformed record.`); continue; }
    // Not converted yet: it still is what that release stored.
    if (value.isolationMode === undefined && (value.kind !== "zelavis" || value.recipe !== undefined)) continue;
    if (value.isolationMode !== "process") {
      problems.push(`Project "${key}" has the isolation mode "${String(value.isolationMode)}", which that release would not enforce.`);
      continue;
    }
    if (value.kind !== "zelavis") { returned.set(key, restore(value, { original: value })); continue; }
    const kept = store.get(ORIGINALS, key)?.value;
    if (!isRecord(kept) || !isStoredProject(kept.original) || typeof kept.engineVersion !== "string") {
      problems.push(`Project "${key}" was created on engine ${String(value.engineVersion)}, which that release cannot run.`);
    } else if (kept.engineVersion !== value.engineVersion) {
      problems.push(`Project "${key}" was upgraded from engine ${kept.engineVersion} to ${String(value.engineVersion)}, which that release cannot run.`);
    } else if (value.runtimeUpdate !== undefined) {
      problems.push(`Project "${key}" has an unfinished engine update.`);
    } else returned.set(key, restore(value, { engineVersion: kept.engineVersion, original: kept.original }));
  }
  for (const { key, value } of store.list(SHARD_PLACEMENTS)) {
    if (!isRecord(value) || !Array.isArray(value.placements)) continue;
    if (value.scaledOut === true || value.placements.some(entry => isRecord(entry) && entry.engine !== undefined && entry.engine !== "sqlite")) {
      problems.push(`Project "${key}" has RocksDB shard placements, which that release cannot run.`);
      continue;
    }
    if (value.placements.some(entry => isRecord(entry) && entry.engine !== undefined)) {
      placements.set(key, restoreShardPlacement(value));
    }
  }
  if (problems.length > 0) throw new ProjectStateRefusal(`The Platform cannot return to Zelavis ${version}; it stays on ${ZELAVIS_VERSION} and nothing was changed.`, problems);
  return { projects: returned, placements };
}

const withStoreFile = <A>(storeFile: string, use: (store: LocalSqliteSystemStore) => A) => Effect.acquireUseRelease(
  evaluate(() => createLocalSqliteSystemStore({ filename: storeFile })),
  store => evaluate(() => use(store)), store => Effect.sync(() => { store.close(); }));

/** Whether `version`, a release without the direct Project role, can take every Project back. Changes nothing. */
export const assertProjectStateCanReturn = Effect.fn("ProjectStateUpgrade.assertReturn")(function* (storeFile: string, version: string) {
  yield* withStoreFile(storeFile, store => { planReturn(store, version); });
});

/** Gives the records back in the shape `version` reads. The caller owns the store and has stopped everything writing it. */
export const returnProjectState = Effect.fn("ProjectStateUpgrade.return")(function* (options: {
  readonly storeFile: string; readonly backupFile: string; readonly version: string;
}) {
  yield* withStoreFile(options.storeFile, store => {
    const returned = planReturn(store, options.version);
    store.exportSnapshot(options.backupFile);
    store.transaction(database => {
      for (const [key, value] of returned.projects) database.prepare(writeValue).run(JSON.stringify(value), PROJECTS, key);
      for (const [key, value] of returned.placements) database.prepare(writeValue).run(JSON.stringify(value), SHARD_PLACEMENTS, key);
      database.prepare("DELETE FROM zelavis_system_records WHERE namespace = ?").run(ORIGINALS);
    });
  });
});
