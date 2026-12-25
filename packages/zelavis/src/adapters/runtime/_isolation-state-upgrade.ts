import { randomUUID } from "node:crypto";
import { access, chmod, chown, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, integration, IntegrationFailure, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { isProjectIsolationMode } from "../../project-isolation.js";
import { isExactVersion } from "../../updates.js";

const ISOLATION_REGISTRY_RELPATH = join("platform", "dist", "isolation", "registry.js");
const MAX_UPGRADE_PROJECTS = 4096;
const BACKUP_SUFFIX = ".pre-isolation-upgrade";

export interface IsolationStateUpgradeResult {
  readonly applied: boolean;
  readonly upgradedProjects: number;
  readonly upgradedPolicy: boolean;
  readonly backupPath?: string;
}

interface PlannedProjectUpdate {
  readonly key: string;
  readonly valueJson: string;
}

interface PlannedPolicyInsert {
  readonly valueJson: string;
}

interface UpgradePlan {
  readonly projects: readonly PlannedProjectUpdate[];
  readonly policy?: PlannedPolicyInsert;
}

const isMissingFile = (error: unknown): boolean => {
  const cause = unwrapFailure(error) as NodeJS.ErrnoException | undefined;
  return cause?.code === "ENOENT";
};

const pathExists = (path: string): Effect.Effect<boolean, TaggedFailure> =>
  integration(() => access(path)).pipe(
    Effect.as(true),
    Effect.catchIf(isMissingFile, () => Effect.succeed(false)),
  );

function planLegacyProjectUpgrade(key: string, rawJson: string): PlannedProjectUpdate | undefined {
  const value = parseJson(rawJson, isRecord, `Stored Project "${key}"`);
  if ((value.kind === "zelavis" && value.recipe !== undefined) ||
      (isRecord(value.recipe) && value.recipe.name === "@zelavis/app")) {
    throw new Error(`Stored Project "${key}" uses the removed @zelavis/app native recipe and cannot be upgraded automatically.`);
  }
  if (value.isolationMode !== undefined) {
    if (!isProjectIsolationMode(value.isolationMode)) {
      throw new Error(`Stored Project "${key}" has an unsupported isolationMode "${String(value.isolationMode)}".`);
    }
    return undefined;
  }
  if (value.runtimeKind !== undefined && value.runtimeKind !== "native") {
    throw new Error(`Stored Project "${key}" uses unsupported legacy runtimeKind "${String(value.runtimeKind)}" and cannot be upgraded automatically to unified isolation.`);
  }
  if (value.kind === "zelavis") {
    if (typeof value.engineVersion !== "string" || !isExactVersion(value.engineVersion)) {
      throw new Error(`Stored native Project "${key}" is missing an exact engineVersion.`);
    }
  } else if (isRecord(value.recipe)) {
    if (isRecord(value.recipe.install) &&
        (value.recipe.install.httpModule !== undefined || value.recipe.install.driver === "oci")) {
      throw new Error(`Stored Project "${key}" requires an explicit isolationMode for its install contract.`);
    }
  } else {
    throw new Error(`Stored Project "${key}" is missing its recipe lock.`);
  }
  const upgraded = { ...value, runtimeKind: "native", isolationMode: "process" };
  return { key, valueJson: JSON.stringify(upgraded) };
}

function planLegacyPolicyUpgrade(db: DatabaseSync): PlannedPolicyInsert | undefined {
  const existing = db.prepare(
    "SELECT value_json FROM zelavis_system_records WHERE namespace = 'isolation' AND record_key = 'policy'",
  ).get() as { value_json?: string } | undefined;
  if (existing && typeof existing.value_json === "string") {
    const parsed = parseJson(existing.value_json, isRecord, "Stored isolation policy");
    if ((parsed.minimum !== "auto" && parsed.minimum !== "hardened-os" && parsed.minimum !== "microvm") ||
        typeof parsed.docker !== "boolean") {
      throw new Error("Stored isolation policy is invalid.");
    }
    return undefined;
  }
  const legacy = db.prepare(
    "SELECT value_json FROM zelavis_system_records WHERE namespace = 'deployment-backends' AND record_key = 'policy'",
  ).get() as { value_json?: string } | undefined;
  if (!legacy || typeof legacy.value_json !== "string") return undefined;
  const parsed = parseJson(legacy.value_json, isRecord, "Stored legacy deployment-backends policy");
  if (!Array.isArray(parsed.enabledBackends) || parsed.enabledBackends.some((entry) => typeof entry !== "string")) {
    throw new Error("Stored legacy deployment-backends policy has invalid enabledBackends.");
  }
  const enabledBackends = parsed.enabledBackends as string[];
  let nativeMode: unknown;
  if (parsed.isolationModes !== undefined) {
    if (!isRecord(parsed.isolationModes)) {
      throw new Error("Stored legacy deployment-backends policy has invalid isolationModes.");
    }
    nativeMode = parsed.isolationModes.native;
    if (nativeMode !== undefined && nativeMode !== "process" && nativeMode !== "hardened-os" && nativeMode !== "microvm") {
      throw new Error(`Stored legacy deployment-backends policy has unsupported native isolation mode "${String(nativeMode)}".`);
    }
  }
  const minimum = nativeMode === "microvm" ? "microvm" : nativeMode === "hardened-os" ? "hardened-os" : "auto";
  const docker = enabledBackends.includes("docker");
  return { valueJson: JSON.stringify({ minimum, docker }) };
}

function planStoreUpgrade(db: DatabaseSync): UpgradePlan {
  const table = db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'zelavis_system_records'",
  ).get() as { present?: number } | undefined;
  if (!table?.present) return { projects: [] };
  const rows = db.prepare(
    "SELECT record_key, value_json FROM zelavis_system_records WHERE namespace = 'projects' ORDER BY record_key LIMIT ?",
  ).all(MAX_UPGRADE_PROJECTS + 1) as Array<{ record_key: string; value_json: string }>;
  if (rows.length > MAX_UPGRADE_PROJECTS) {
    throw new Error(`Cannot automatically upgrade more than ${MAX_UPGRADE_PROJECTS} stored Projects in one pass.`);
  }
  const projects: PlannedProjectUpdate[] = [];
  for (const row of rows) {
    const update = planLegacyProjectUpgrade(row.record_key, row.value_json);
    if (update) projects.push(update);
  }
  const policy = planLegacyPolicyUpgrade(db);
  return { projects, ...(policy ? { policy } : {}) };
}

const alignOwnership = (path: string, uid: number, gid: number): Effect.Effect<void, TaggedFailure> =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    const exists = yield* pathExists(path);
    if (!exists) return;
    yield* integration(() => chmod(path, 0o600));
    if (process.getuid?.() === 0 && uid !== 0) {
      yield* integration(() => chown(path, uid, gid));
    }
  });

const ensurePreUpgradeBackup = Effect.fn("IsolationStateUpgrade.backup")(function* (
  db: DatabaseSync,
  storeFile: string,
  uid: number,
  gid: number,
): Effect.fn.Return<string, TaggedFailure> {
  const backupPath = `${storeFile}${BACKUP_SUFFIX}`;
  if (yield* pathExists(backupPath)) return backupPath;
  const staged = `${backupPath}.${randomUUID()}`;
  yield* Effect.gen(function* () {
    yield* evaluate(() => {
      db.prepare("VACUUM INTO ?").run(staged);
    });
    yield* alignOwnership(staged, uid, gid);
    yield* integration(() => rename(staged, backupPath));
  }).pipe(Effect.ensuring(integration(() => rm(staged, { force: true })).pipe(Effect.orDie)));
  return backupPath;
});

/**
 * Isolated one-shot upgrader for pre-`1d5814727f` System Store state (`alpha.25`–`alpha.47`).
 *
 * Keeps runtime engines free of legacy fallbacks: stamps explicit `isolationMode: "process"`
 * onto legacy `runtimeKind: "native"` Project records and converts any legacy `deployment-backends`
 * policy into `isolation` / `policy` inside a single atomic SQLite transaction after preserving
 * a verified recovery snapshot (`zelavis.sqlite.pre-isolation-upgrade`).
 */
export const upgradeLegacyIsolationStore = Effect.fn("IsolationStateUpgrade.upgradeStore")(function* (options: {
  readonly storeFile: string;
  readonly now?: () => Date;
}): Effect.fn.Return<IsolationStateUpgradeResult, TaggedFailure> {
  const stats = yield* integration(() => stat(options.storeFile)).pipe(
    Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
  );
  if (!stats) return { applied: false, upgradedProjects: 0, upgradedPolicy: false };
  const { uid, gid } = stats;
  const now = options.now ?? (() => new Date());
  return yield* Effect.acquireUseRelease(
    evaluate(() => {
      const db = new DatabaseSync(options.storeFile);
      db.exec("PRAGMA busy_timeout = 5000");
      return db;
    }),
    (db) => Effect.gen(function* () {
      const initial = yield* evaluate(() => planStoreUpgrade(db));
      if (initial.projects.length === 0 && !initial.policy) {
        return { applied: false, upgradedProjects: 0, upgradedPolicy: false };
      }
      const backupPath = yield* ensurePreUpgradeBackup(db, options.storeFile, uid, gid);
      const committed = yield* evaluate(() => {
        let inTransaction = false;
        db.exec("BEGIN IMMEDIATE");
        inTransaction = true;
        try {
          const plan = planStoreUpgrade(db);
          if (plan.projects.length === 0 && !plan.policy) {
            db.exec("ROLLBACK");
            inTransaction = false;
            return { applied: false, upgradedProjects: 0, upgradedPolicy: false };
          }
          const timestamp = now().toISOString();
          const updateProject = db.prepare(
            "UPDATE zelavis_system_records SET value_json = ?, updated_at = ? WHERE namespace = 'projects' AND record_key = ?",
          );
          for (const entry of plan.projects) {
            const changed = updateProject.run(entry.valueJson, timestamp, entry.key);
            if (changed.changes !== 1) {
              throw new Error(`Expected to update Project "${entry.key}" once during isolation upgrade.`);
            }
          }
          let upgradedPolicy = false;
          if (plan.policy) {
            const inserted = db.prepare(
              "INSERT OR IGNORE INTO zelavis_system_records (namespace, record_key, value_json, updated_at) VALUES ('isolation', 'policy', ?, ?)",
            ).run(plan.policy.valueJson, timestamp);
            upgradedPolicy = inserted.changes === 1;
          }
          const verified = planStoreUpgrade(db);
          if (verified.projects.length !== 0 || verified.policy !== undefined) {
            throw new Error("Post-upgrade verification found unupgraded legacy isolation records.");
          }
          db.exec("COMMIT");
          inTransaction = false;
          return { applied: true, upgradedProjects: plan.projects.length, upgradedPolicy };
        } catch (error) {
          if (inTransaction) db.exec("ROLLBACK");
          throw error;
        }
      });
      return { ...committed, backupPath };
    }),
    (db) => Effect.gen(function* () {
      yield* Effect.sync(() => { db.close(); });
      yield* alignOwnership(`${options.storeFile}-wal`, uid, gid).pipe(Effect.ignore);
      yield* alignOwnership(`${options.storeFile}-shm`, uid, gid).pipe(Effect.ignore);
    }).pipe(Effect.orDie),
  );
});

/**
 * Runs the legacy isolation state upgrader strictly when crossing from a pre-`1d5814727f`
 * release (no `platform/dist/isolation/registry.js`) to a unified-isolation release.
 * Current-to-current transitions never invoke this upgrader so missing `isolationMode` fails closed.
 */
export const upgradeLegacyIsolationStateIfCrossing = Effect.fn("IsolationStateUpgrade.ifCrossing")(function* (options: {
  readonly previousRelease: string;
  readonly targetRelease: string;
  readonly dataDirectory: string;
  readonly now?: () => Date;
}): Effect.fn.Return<IsolationStateUpgradeResult, TaggedFailure> {
  if (!options.previousRelease || !options.targetRelease) {
    return yield* new IntegrationFailure(new Error("Isolation state upgrade requires both previous and target release paths."));
  }
  const previousHasIsolation = yield* pathExists(join(options.previousRelease, ISOLATION_REGISTRY_RELPATH));
  const targetHasIsolation = yield* pathExists(join(options.targetRelease, ISOLATION_REGISTRY_RELPATH));
  if (previousHasIsolation || !targetHasIsolation) {
    return { applied: false, upgradedProjects: 0, upgradedPolicy: false };
  }
  return yield* upgradeLegacyIsolationStore({
    storeFile: join(options.dataDirectory, "system", "zelavis.sqlite"),
    ...(options.now ? { now: options.now } : {}),
  });
});
