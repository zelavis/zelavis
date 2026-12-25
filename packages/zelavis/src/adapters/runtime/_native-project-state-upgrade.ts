import { randomUUID } from "node:crypto";
import { access, chmod, chown, rename, rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, integration, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { isExactVersion } from "../../updates.js";

const MAX_UPGRADE_PROJECTS = 4096;
const BACKUP_SUFFIX = ".pre-native-project-upgrade";

export interface NativeProjectStateUpgradeResult {
  readonly applied: boolean;
  readonly upgradedProjects: number;
  readonly backupPath?: string;
}

interface PlannedProjectUpdate {
  readonly key: string;
  readonly valueJson: string;
}

interface UpgradePlan {
  readonly projects: readonly PlannedProjectUpdate[];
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

function planNativeProjectUpgrade(key: string, rawJson: string): PlannedProjectUpdate | undefined {
  const value = parseJson(rawJson, isRecord, `Stored Project "${key}"`);
  if (value.kind !== "zelavis" || value.recipe === undefined) return undefined;
  if (!isRecord(value.recipe) || value.recipe.name !== "@zelavis/app") return undefined;
  if (typeof value.engineVersion !== "string" || !isExactVersion(value.engineVersion)) {
    throw new Error(`Stored native Project "${key}" is missing an exact engineVersion for the native Project upgrade.`);
  }
  if (value.runtimeKind !== undefined && value.runtimeKind !== "native") {
    throw new Error(`Stored native Project "${key}" has unsupported runtimeKind "${String(value.runtimeKind)}".`);
  }
  if (value.runtimeUpdate !== undefined) {
    throw new Error(`Stored native Project "${key}" has an unfinished runtime update and cannot be upgraded automatically.`);
  }

  const upgraded = { ...value };
  delete upgraded.recipe;
  delete upgraded.recipeStatus;
  delete upgraded.recipeHistory;
  delete upgraded.dataLayout;
  delete upgraded.dataMigration;
  delete upgraded.upgrade;
  delete upgraded.standby;
  upgraded.kind = "zelavis";
  upgraded.runtimeKind = "native";
  return { key, valueJson: JSON.stringify(upgraded) };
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
    throw new Error(`Cannot automatically upgrade more than ${MAX_UPGRADE_PROJECTS} stored native Projects in one pass.`);
  }
  const projects: PlannedProjectUpdate[] = [];
  for (const row of rows) {
    const update = planNativeProjectUpgrade(row.record_key, row.value_json);
    if (update) projects.push(update);
  }
  return { projects };
}

const alignOwnership = (path: string, uid: number, gid: number): Effect.Effect<void, TaggedFailure> =>
  Effect.gen(function* () {
    if (process.platform === "win32") return;
    yield* integration(() => chmod(path, 0o600));
    if (process.getuid?.() === 0 && uid !== 0) {
      yield* integration(() => chown(path, uid, gid));
    }
  });

const ensurePreUpgradeBackup = Effect.fn("NativeProjectStateUpgrade.backup")(function* (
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

export const upgradeLegacyNativeProjectStore = Effect.fn("NativeProjectStateUpgrade.upgradeStore")(function* (options: {
  readonly storeFile: string;
  readonly now?: () => Date;
}): Effect.fn.Return<NativeProjectStateUpgradeResult, TaggedFailure> {
  const stats = yield* integration(() => stat(options.storeFile)).pipe(
    Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
  );
  if (!stats) return { applied: false, upgradedProjects: 0 };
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
      if (initial.projects.length === 0) return { applied: false, upgradedProjects: 0 };
      const backupPath = yield* ensurePreUpgradeBackup(db, options.storeFile, uid, gid);
      const committed = yield* evaluate(() => {
        let inTransaction = false;
        db.exec("BEGIN IMMEDIATE");
        inTransaction = true;
        try {
          const plan = planStoreUpgrade(db);
          if (plan.projects.length === 0) {
            db.exec("ROLLBACK");
            inTransaction = false;
            return { applied: false, upgradedProjects: 0 };
          }
          const timestamp = now().toISOString();
          const updateProject = db.prepare(
            "UPDATE zelavis_system_records SET value_json = ?, updated_at = ? WHERE namespace = 'projects' AND record_key = ?",
          );
          for (const entry of plan.projects) {
            const changed = updateProject.run(entry.valueJson, timestamp, entry.key);
            if (changed.changes !== 1) {
              throw new Error(`Expected to update Project "${entry.key}" once during native Project upgrade.`);
            }
          }
          db.exec("COMMIT");
          inTransaction = false;
          return { applied: true, upgradedProjects: plan.projects.length, backupPath };
        } finally {
          if (inTransaction) db.exec("ROLLBACK");
        }
      });
      return committed;
    }),
    (db) => evaluate(() => db.close()),
  );
});
