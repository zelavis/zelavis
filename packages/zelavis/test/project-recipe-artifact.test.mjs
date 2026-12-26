import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdtemp, readFile, writeFile, rm, cp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMemorySystemStore, zelavis, Zelavis } from "../dist/index.js";
import { nodeAdapter } from "../dist/adapters/node.js";
import { createLocalProjectRuntime } from "../dist/adapters/projects/_local-project-runtime.js";
import {
  ensureRecipeArtifact,
  loadRecipeArtifact,
  materializeRecipeArtifact,
  digestArtifactDirectory,
  RecipeArtifactError,
} from "../dist/adapters/recipes/_recipe-artifact.js";

const OWNER = { principal: { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] } };

async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "zelavis-recipe-"));
  test.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fixtureRecipe(name = "@acme/widget", version = "1.2.3") {
  const directory = join(await scratch(), "fixture-recipe");
  await mkdir(join(directory, "dist"), { recursive: true });
  const manifest = {
    name,
    version,
    type: "module",
    exports: { ".": "./dist/index.js" },
    zelavis: { kind: "app", namespace: "widget", project: { runtimeKinds: ["native"] } },
  };
  await writeFile(join(directory, "package.json"), JSON.stringify(manifest));
  await writeFile(join(directory, "dist", "index.js"), "export function register() {}\n");
  return { directory, manifest };
}

test("a materialized recipe loads only when it matches its locked digest", async () => {
  const data = await scratch();
  const { directory, manifest } = await fixtureRecipe();
  const { digest } = await materializeRecipeArtifact(directory, data);
  const lock = { name: manifest.name, version: manifest.version, digest };

  const { service } = await loadRecipeArtifact(data, lock);
  assert.equal(service.name, "@acme/widget");
  assert.equal(service.version, manifest.version);

  // Modified code is refused, not run.
  const entry = join(data, "recipe", "package", "dist", "index.js");
  await writeFile(entry, `${await readFile(entry, "utf8")}\n// tampered\n`);
  await assert.rejects(() => loadRecipeArtifact(data, lock), RecipeArtifactError);
});

test("a lock for a different version than the artifact is refused", async () => {
  const data = await scratch();
  const { directory, manifest } = await fixtureRecipe();
  const { digest } = await materializeRecipeArtifact(directory, data);

  await assert.rejects(
    () => loadRecipeArtifact(data, { name: manifest.name, version: "0.0.1", digest }),
    /not the locked/,
  );
});

test("a digest depends on file contents, not directory order", async () => {
  const root = await scratch();
  const a = join(root, "a");
  const b = join(root, "b");
  for (const directory of [a, b]) await mkdir(directory, { recursive: true });
  await writeFile(join(a, "x.txt"), "1");
  await writeFile(join(a, "y.txt"), "2");
  await writeFile(join(b, "y.txt"), "2");
  await writeFile(join(b, "x.txt"), "1");
  assert.equal(await digestArtifactDirectory(a), await digestArtifactDirectory(b));
  await writeFile(join(b, "x.txt"), "changed");
  assert.notEqual(await digestArtifactDirectory(a), await digestArtifactDirectory(b));
});

test("a native Project creates no recipe directory and freezes no recipe artifact", async () => {
  const data = await scratch();
  const zv = new Zelavis({ adapter: nodeAdapter({ dataDirectory: data }) });
  test.after(() => zv.close());

  const created = await zv.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "direct", name: "Direct", start: true }),
    }),
    OWNER,
  );
  assert.equal(created.status, 201);
  const project = (await created.json()).project;
  assert.equal(project.kind, "zelavis");
  assert.equal("recipe" in project, false);
  const projectFile = join(data, "projects", "direct", "project.json");
  const record = JSON.parse(await readFile(projectFile, "utf8"));
  assert.equal(record.engine.createdWith, (await import("../dist/version.js")).ZELAVIS_VERSION);
  assert.equal("recipe" in record, false);
  await assert.rejects(() => access(join(data, "projects", "direct", ".zelavis", "recipe")), { code: "ENOENT" });
});

test("a new recipe Project freezes its recipe and keeps running it when the Platform's copy differs", async () => {
  const data = await scratch();
  const { directory: recipeDir } = await fixtureRecipe("@acme/frozen", "1.0.0");
  const systemStore = createMemorySystemStore();
  const driver = createLocalProjectRuntime({
    directory: join(data, "projects"),
    recipeRuntimes: { trusted: () => true },
    recipePackageDirectory: (name) => name === "@acme/frozen" ? recipeDir : undefined,
  });
  const zv = await zelavis({
    systemStore,
    projectRuntime: driver,
    serviceRegistry: { catalog: [{ service: { name: "@acme/frozen", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } }, specifier: "@acme/frozen", status: "available", source: "community" }] },
  });
  test.after(() => zv.close());

  const created = await zv.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "frozen", name: "Frozen", recipeName: "@acme/frozen", start: true }),
    }),
    OWNER,
  );
  assert.equal(created.status, 201, await created.clone().text());

  const projectFile = join(data, "projects", "frozen", "project.json");
  const record = JSON.parse(await readFile(projectFile, "utf8"));
  assert.equal(record.engine.createdWith, (await import("../dist/version.js")).ZELAVIS_VERSION);
  assert.match(record.recipe.artifact.digest, /^sha256:[0-9a-f]{64}$/);
  const packaged = JSON.parse(
    await readFile(join(data, "projects", "frozen", ".zelavis", "recipe", "package", "package.json"), "utf8"),
  );
  assert.equal(packaged.version, record.recipe.version);

  const stopped = await zv.fetch(new Request("http://localhost/zelavis/api/v1/runtime/projects/frozen/stop", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }), OWNER);
  assert.equal(stopped.status, 200);

  const artifactRoot = join(data, "projects", "frozen", ".zelavis");
  const older = { ...packaged, version: "0.9.0" };
  await writeFile(join(artifactRoot, "recipe", "package", "package.json"), JSON.stringify(older));
  const digest = await digestArtifactDirectory(join(artifactRoot, "recipe", "package"));
  record.recipe.version = "0.9.0";
  record.recipe.artifact = { digest };
  record.engine = { createdWith: "0.0.9-engine" };
  await writeFile(projectFile, JSON.stringify(record, null, 2));
  const stored = await systemStore.get("projects", "frozen");
  await systemStore.set("projects", "frozen", {
    ...stored.value,
    recipe: { ...stored.value.recipe, version: "0.9.0" },
  });

  const restarted = await zv.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/projects/frozen/restart", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
    OWNER,
  );
  assert.equal(restarted.status, 200, await restarted.clone().text());
  const config = await zv.fetch(
    new Request("http://localhost/zelavis/api/v1/runtime/projects/frozen/proxy/zelavis/api/v1/runtime/config"),
    OWNER,
  );
  const registry = (await config.json()).serviceRegistry;
  const found = registry.find((service) => service.name === "@acme/frozen");
  assert.equal(found?.version, "0.9.0");
  const after = JSON.parse(await readFile(projectFile, "utf8"));
  assert.equal(after.engine.createdWith, "0.0.9-engine");
});

test("a Project locked to a version this Platform no longer ships, with no frozen copy, fails to prepare and says why", async () => {
  const data = await scratch();
  const { directory: recipeDir } = await fixtureRecipe("@acme/legacy", "1.0.0");
  const systemStore = createMemorySystemStore();
  const driver = createLocalProjectRuntime({
    directory: join(data, "projects"),
    recipeRuntimes: { trusted: () => true },
    recipePackageDirectory: (name, version) => name === "@acme/legacy" && (!version || version === "1.0.0") ? recipeDir : undefined,
  });
  const zv = await zelavis({
    systemStore,
    projectRuntime: driver,
    serviceRegistry: { catalog: [{ service: { name: "@acme/legacy", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } }, specifier: "@acme/legacy", status: "available", source: "community" }] },
  });
  test.after(() => zv.close());
  const call = (path, init) => zv.fetch(
    new Request(`http://localhost/zelavis/api/v1/runtime/projects${path}`, init), OWNER);
  const created = await call("", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "legacy", name: "Legacy", recipeName: "@acme/legacy", start: true }),
  });
  assert.equal(created.status, 201, await created.clone().text());

  const stopped = await call("/legacy/stop", { method: "POST" });
  assert.equal(stopped.status, 200, await stopped.clone().text());

  const directory = join(data, "projects", "legacy");
  const projectFile = join(directory, "project.json");
  const record = JSON.parse(await readFile(projectFile, "utf8"));
  delete record.recipe.artifact;
  record.recipe.version = "0.0.1-old";
  await writeFile(projectFile, JSON.stringify(record, null, 2));
  await rm(join(directory, ".zelavis", "recipe"), { recursive: true, force: true });
  const stored = await systemStore.get("projects", "legacy");
  const lock = { ...stored.value.recipe, version: "0.0.1-old" };
  delete lock.artifact;
  await systemStore.set("projects", "legacy", { ...stored.value, recipe: lock });

  const restarted = await call("/legacy/restart", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.notEqual(restarted.status, 200);
  const project = (await (await call("/legacy")).json()).project;
  assert.equal(project.runtime.status, "failed");
  assert.match(project.runtime.error, /cannot be prepared: this Platform ships/);
  assert.match(project.runtime.error, /delete and recreate the Project/);
  assert.doesNotMatch(project.runtime.error, /prepare the Project again/);
});

test("a recipe the marketplace offered but this install never installed is fetched at its exact locked version", async () => {
  const root = await scratch();
  const { directory, manifest } = await fixtureRecipe();
  const asked = [];
  // Nothing local has it: the first (name-only) question finds nothing, the second names the version.
  const supply = async (name, version) => { asked.push([name, version]); return version ? directory : undefined; };
  const project = join(root, "p"); const data = join(project, ".zelavis");
  await mkdir(data, { recursive: true });
  // A name nothing bundles, so only a download can provide it.
  const { digest } = await ensureRecipeArtifact({ name: "@acme/offered", version: manifest.version }, project, data, supply);
  assert.match(digest, /^sha256:/);
  assert.deepEqual(asked, [["@acme/offered", undefined], ["@acme/offered", manifest.version]], "local sources are asked first; the exact version is only asked for after");

  // A supplier that hands back another version is refused rather than frozen.
  const other = join(root, "q"); const otherData = join(other, ".zelavis");
  await mkdir(otherData, { recursive: true });
  await assert.rejects(() => ensureRecipeArtifact({ name: "@acme/offered", version: "9.9.9" }, other, otherData, supply), /cannot be prepared/);
});

test("a host verifies a recipe's identity only, so a manifest newer than its code still verifies; loading judges it", async (t) => {
  const { verifyRecipeArtifact, loadRecipeArtifact } = await import("../dist/adapters/recipes/_recipe-artifact.js");
  const root = await mkdtemp(join(tmpdir(), "zelavis-identity-only-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  await mkdir(source, { recursive: true });
  // A contract this code does not know, as a recipe from a later release would declare.
  await mkdir(join(source, "dist"), { recursive: true });
  await writeFile(join(source, "package.json"), JSON.stringify({ name: "@acme/later", version: "9.0.0", type: "module", exports: { ".": "./dist/index.js" },
    zelavis: { kind: "app", namespace: "later", project: { runtimeKinds: ["native"], install: { contract: 99 } } } }));
  await writeFile(join(source, "dist", "index.js"), "export function register() {}\n");
  const data = join(root, "data");
  await mkdir(data, { recursive: true });
  const { digest } = await materializeRecipeArtifact(source, data);
  const lock = { name: "@acme/later", version: "9.0.0", digest };
  await verifyRecipeArtifact(data, lock);
  await assert.rejects(verifyRecipeArtifact(data, { ...lock, version: "9.0.1" }), /not the locked/);
  await assert.rejects(loadRecipeArtifact(data, lock), /zelavis.project.install/);
});
