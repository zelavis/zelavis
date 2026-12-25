import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Effect } from "effect";
import { upgradeLegacyNativeProjectStore } from "../dist/adapters/runtime/_native-project-state-upgrade.js";

function seedSystemStore(storeFile, rows) {
  const db = new DatabaseSync(storeFile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS zelavis_system_records (
      namespace TEXT NOT NULL,
      record_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (namespace, record_key)
    )
  `);
  const insert = db.prepare(
    "INSERT INTO zelavis_system_records (namespace, record_key, value_json, updated_at) VALUES (?, ?, ?, ?)",
  );
  for (const row of rows) {
    insert.run(row.namespace, row.key, JSON.stringify(row.value), row.updatedAt ?? "2026-12-23T12:00:00.000Z");
  }
  db.close();
}

function readSystemRecord(storeFile, key) {
  const db = new DatabaseSync(storeFile);
  const row = db.prepare(
    "SELECT value_json FROM zelavis_system_records WHERE namespace = 'projects' AND record_key = ?",
  ).get(key);
  db.close();
  return row ? JSON.parse(row.value_json) : undefined;
}

const legacyNative = {
  id: "native-app",
  name: "Native App",
  kind: "zelavis",
  runtimeKind: "native",
  engineVersion: "2.0.0-alpha.48",
  recipe: {
    name: "@zelavis/app",
    title: "Zelavis App",
    version: "1.0.1-alpha.47",
    specifier: "@zelavis/app@1.0.1-alpha.47",
    runtimeKinds: ["native"],
  },
  recipeStatus: "current",
  recipeHistory: [],
  desiredState: "running",
  runtime: { driver: "node", status: "running" },
  createdAt: "2026-12-23T12:00:00.000Z",
  updatedAt: "2026-12-23T12:00:00.000Z",
};

test("native Project state upgrader converts old native records and is idempotent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-native-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storeFile = join(root, "zelavis.sqlite");
  seedSystemStore(storeFile, [{ namespace: "projects", key: "native-app", value: legacyNative }]);

  const first = await Effect.runPromise(
    upgradeLegacyNativeProjectStore({
      storeFile,
      now: () => new Date("2026-12-25T12:00:00.000Z"),
    }),
  );
  assert.deepEqual(first, {
    applied: true,
    upgradedProjects: 1,
    backupPath: `${storeFile}.pre-native-project-upgrade`,
  });
  await access(first.backupPath);

  const upgraded = readSystemRecord(storeFile, "native-app");
  assert.equal(upgraded.kind, "zelavis");
  assert.equal(upgraded.runtimeKind, "native");
  assert.equal(upgraded.engineVersion, "2.0.0-alpha.48");
  assert.equal(upgraded.recipe, undefined);
  assert.equal(upgraded.recipeStatus, undefined);
  assert.equal(upgraded.recipeHistory, undefined);

  const backup = readSystemRecord(`${storeFile}.pre-native-project-upgrade`, "native-app");
  assert.equal(backup.recipe.name, "@zelavis/app");

  const retry = await Effect.runPromise(upgradeLegacyNativeProjectStore({ storeFile }));
  assert.deepEqual(retry, { applied: false, upgradedProjects: 0 });
});

test("native Project state upgrader refuses ambiguous native records without modification", async (t) => {
  const cases = [
    {
      name: "missing exact engine",
      value: { ...legacyNative, engineVersion: undefined },
      pattern: /missing an exact engineVersion/,
    },
    {
      name: "unfinished update",
      value: { ...legacyNative, runtimeUpdate: { id: "update-1" } },
      pattern: /unfinished runtime update/,
    },
  ];

  for (const scenario of cases) {
    const root = await mkdtemp(join(tmpdir(), "zelavis-native-upgrade-refuse-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const storeFile = join(root, "zelavis.sqlite");
    seedSystemStore(storeFile, [{ namespace: "projects", key: "native-app", value: scenario.value }]);
    await assert.rejects(
      Effect.runPromise(upgradeLegacyNativeProjectStore({ storeFile })),
      scenario.pattern,
    );
    assert.equal(readSystemRecord(storeFile, "native-app").recipe.name, "@zelavis/app");
    await assert.rejects(access(`${storeFile}.pre-native-project-upgrade`), { code: "ENOENT" });
  }
});
