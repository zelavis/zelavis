import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Effect } from "effect";
import {
  upgradeLegacyIsolationStateIfCrossing,
  upgradeLegacyIsolationStore,
} from "../dist/adapters/runtime/_isolation-state-upgrade.js";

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
    insert.run(row.namespace, row.key, JSON.stringify(row.value), row.updatedAt ?? "2026-11-22T12:00:00.000Z");
  }
  db.close();
}

function readSystemRecord(storeFile, namespace, key) {
  const db = new DatabaseSync(storeFile);
  const row = db.prepare(
    "SELECT value_json, updated_at FROM zelavis_system_records WHERE namespace = ? AND record_key = ?",
  ).get(namespace, key);
  db.close();
  return row ? { value: JSON.parse(row.value_json), updatedAt: row.updated_at } : undefined;
}

const wordpressRecord = {
  id: "blogger",
  name: "Blogger",
  kind: "wordpress",
  runtimeKind: "native",
  recipe: {
    name: "@zelavis/wordpress",
    title: "WordPress",
    version: "7.1.3-alpha.6",
    specifier: "@zelavis/wordpress@7.1.3-alpha.6",
    runtimeKinds: ["native"],
  },
  desiredState: "running",
  createdAt: "2026-11-22T12:00:00.000Z",
  updatedAt: "2026-11-22T12:00:00.000Z",
};

test("upgradeLegacyIsolationStateIfCrossing upgrades pre-1d5814727f records, keeps backup, and is idempotent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-iso-upg-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previousRelease = join(root, "releases", "2.0.0-alpha.47");
  const targetRelease = join(root, "releases", "2.0.0-alpha.48");
  const dataDir = join(root, "data");
  await mkdir(join(previousRelease, "platform", "dist"), { recursive: true });
  await mkdir(join(targetRelease, "platform", "dist", "isolation"), { recursive: true });
  await writeFile(join(targetRelease, "platform", "dist", "isolation", "registry.js"), "export {};\n");
  await mkdir(join(dataDir, "system"), { recursive: true });
  const storeFile = join(dataDir, "system", "zelavis.sqlite");

  seedSystemStore(storeFile, [
    { namespace: "projects", key: "blogger", value: wordpressRecord },
    {
      namespace: "deployment-backends",
      key: "policy",
      value: {
        defaultBackend: "native",
        enabledBackends: ["native", "docker"],
        isolationModes: { native: "hardened-os" },
      },
    },
  ]);

  const first = await Effect.runPromise(
    upgradeLegacyIsolationStateIfCrossing({ previousRelease, targetRelease, dataDirectory: dataDir }),
  );
  assert.equal(first.applied, true);
  assert.equal(first.upgradedProjects, 1);
  assert.equal(first.upgradedPolicy, true);
  assert.equal(first.backupPath, `${storeFile}.pre-isolation-upgrade`);
  await access(first.backupPath);

  const upgradedProject = readSystemRecord(storeFile, "projects", "blogger");
  assert.equal(upgradedProject.value.isolationMode, "process");
  assert.equal(upgradedProject.value.runtimeKind, "native");
  assert.equal(upgradedProject.value.recipe.name, "@zelavis/wordpress");

  const isolationPolicy = readSystemRecord(storeFile, "isolation", "policy");
  assert.deepEqual(isolationPolicy.value, { minimum: "hardened-os", docker: true });

  // Original backup preserves the pre-upgrade shape untouched; legacy policy stays intact for rollback.
  const backupProject = readSystemRecord(first.backupPath, "projects", "blogger");
  assert.equal(backupProject.value.isolationMode, undefined);
  assert.ok(readSystemRecord(storeFile, "deployment-backends", "policy"));

  // Retrying the same crossing is a safe no-op.
  const retry = await Effect.runPromise(
    upgradeLegacyIsolationStateIfCrossing({ previousRelease, targetRelease, dataDirectory: dataDir }),
  );
  assert.deepEqual(retry, { applied: false, upgradedProjects: 0, upgradedPolicy: false });
});

test("upgradeLegacyIsolationStateIfCrossing does not run on current-to-current or rollback transitions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-iso-nocross-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const currentA = join(root, "releases", "2.0.0-alpha.48");
  const currentB = join(root, "releases", "2.0.0-alpha.49");
  const legacy = join(root, "releases", "2.0.0-alpha.47");
  const dataDir = join(root, "data");
  for (const dir of [currentA, currentB]) {
    await mkdir(join(dir, "platform", "dist", "isolation"), { recursive: true });
    await writeFile(join(dir, "platform", "dist", "isolation", "registry.js"), "export {};\n");
  }
  await mkdir(join(legacy, "platform", "dist"), { recursive: true });
  await mkdir(join(dataDir, "system"), { recursive: true });
  const storeFile = join(dataDir, "system", "zelavis.sqlite");
  seedSystemStore(storeFile, [{ namespace: "projects", key: "blogger", value: wordpressRecord }]);

  // Current -> current must NOT mask a corrupt record missing isolationMode.
  const currentToCurrent = await Effect.runPromise(
    upgradeLegacyIsolationStateIfCrossing({ previousRelease: currentA, targetRelease: currentB, dataDirectory: dataDir }),
  );
  assert.equal(currentToCurrent.applied, false);
  assert.equal(readSystemRecord(storeFile, "projects", "blogger").value.isolationMode, undefined);

  // Current -> legacy (rollback) must NOT run the upgrader.
  const rollback = await Effect.runPromise(
    upgradeLegacyIsolationStateIfCrossing({ previousRelease: currentA, targetRelease: legacy, dataDirectory: dataDir }),
  );
  assert.equal(rollback.applied, false);
  assert.equal(readSystemRecord(storeFile, "projects", "blogger").value.isolationMode, undefined);
});

test("upgradeLegacyIsolationStore refuses incompatible or unsupported records without modifying originals", async (t) => {
  const cases = [
    {
      name: "removed @zelavis/app native recipe",
      rows: [
        { namespace: "projects", key: "blogger", value: wordpressRecord },
        {
          namespace: "projects",
          key: "legacy-native",
          value: {
            ...wordpressRecord,
            id: "legacy-native",
            kind: "zelavis",
            recipe: { ...wordpressRecord.recipe, name: "@zelavis/app" },
          },
        },
      ],
      pattern: /removed @zelavis\/app/,
    },
    {
      name: "legacy docker runtimeKind",
      rows: [
        { namespace: "projects", key: "blogger", value: wordpressRecord },
        { namespace: "projects", key: "legacy-docker", value: { ...wordpressRecord, id: "legacy-docker", runtimeKind: "docker" } },
      ],
      pattern: /unsupported legacy runtimeKind "docker"/,
    },
    {
      name: "ambiguous OCI recipe lacking isolationMode",
      rows: [
        {
          namespace: "projects",
          key: "oci-app",
          value: {
            ...wordpressRecord,
            id: "oci-app",
            recipe: { ...wordpressRecord.recipe, install: { method: "container", driver: "oci", requires: ["docker"], software: "app" } },
          },
        },
      ],
      pattern: /requires an explicit isolationMode/,
    },
    {
      name: "invalid stored isolationMode",
      rows: [
        { namespace: "projects", key: "bad-mode", value: { ...wordpressRecord, id: "bad-mode", isolationMode: "bogus" } },
      ],
      pattern: /unsupported isolationMode/,
    },
  ];

  for (const scenario of cases) {
    const root = await mkdtemp(join(tmpdir(), "zelavis-iso-refuse-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const storeFile = join(root, "zelavis.sqlite");
    seedSystemStore(storeFile, scenario.rows);

    await assert.rejects(
      Effect.runPromise(upgradeLegacyIsolationStore({ storeFile })),
      scenario.pattern,
      scenario.name,
    );
    // Original database must remain completely unmodified and no partial upgrade applied.
    const blogger = readSystemRecord(storeFile, "projects", "blogger");
    if (blogger) assert.equal(blogger.value.isolationMode, undefined, `${scenario.name} must leave originals untouched`);
    await assert.rejects(access(`${storeFile}.pre-isolation-upgrade`), { code: "ENOENT" });
  }
});
