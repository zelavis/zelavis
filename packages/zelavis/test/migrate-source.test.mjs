import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { migrateIsolationSource, migrateNativeProjectSource } from "../dist/cli/migrate-source.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const run = (...args) => new Promise(resolve => execFile(process.execPath, ["--disable-warning=ExperimentalWarning", cli, "migrate-source", ...args],
  (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

test("each published way to name a native Project becomes the current one", () => {
  for (const [before, after] of [
    ['client.projects.create({ name: "Shop", recipeName: "@zelavis/app" })', 'client.projects.create({ name: "Shop" })'],
    ["client.projects.create({ recipeName: '@zelavis/app', name, start: false })", "client.projects.create({ name, start: false })"],
    ['create({ recipeName: "@zelavis/app" })', "create({  })"],
    ['create({\n  recipeName: "@zelavis/app",\n  name: "Shop",\n})', 'create({\n  name: "Shop",\n})'],
    ['{ "name": "Shop", "recipeName": "@zelavis/app" }', '{ "name": "Shop" }'],
    ["zelavis projects create Shop --recipe @zelavis/app --no-start", "zelavis projects create Shop --no-start"],
    ["zelavis projects create Shop --recipe='@zelavis/app'", "zelavis projects create Shop"],
    ['if (project.recipe.name === "@zelavis/app") {}', 'if (project.kind === "zelavis") {}'],
    ["list.filter(p => p?.recipe?.name !== '@zelavis/app')", "list.filter(p => p?.kind !== 'zelavis')"],
    ['limits: { projects: 2, recipes: ["@zelavis/app"] }', "limits: { projects: 2, zelavis: true }"],
    ['"recipes": ["@zelavis/wordpress", "@zelavis/app"]', '"zelavis": true, "recipes": ["@zelavis/wordpress"]'],
  ]) {
    assert.equal(migrateNativeProjectSource(before), after);
    assert.equal(migrateNativeProjectSource(after), after, "running it again changes nothing");
  }
  for (const other of ['recipeName: "@zelavis/wordpress"', 'recipes: ["@zelavis/wordpress"]', 'import "@zelavis/app-auth-oidc";', "--recipe @zelavis/app-auth-oidc"]) {
    assert.equal(migrateNativeProjectSource(other), other);
  }
});

test("each published way to name deployment backends becomes its isolation form", () => {
  for (const [before, after] of [
    ['permissions: ["server.backends.view", "server.backends.manage"]', 'permissions: ["server.isolation.view", "server.isolation.manage"]'],
    ["  - server.backends.view", "  - server.isolation.view"],
    ['await client.deploymentBackends.enable("docker")', "await client.isolation.setPolicy({ docker: true })"],
    ["client?.deploymentBackends.disable('docker');", "client?.isolation.setPolicy({ docker: false });"],
    ["zelavis backends enable docker --url $URL", "zelavis isolation docker on --url $URL"],
    ["zelavis backends disable docker", "zelavis isolation docker off"],
    ["zelavis backends detect", "zelavis isolation detect"],
  ]) {
    assert.equal(migrateIsolationSource(before), after);
    assert.equal(migrateIsolationSource(after), after, "running it again changes nothing");
  }
  for (const other of ["my.server.backends.view", '"server.backends.viewer"', "client.deploymentBackends.list()", 'client.deploymentBackends.setDefault("docker")',
    "client.deploymentBackends.enable(id)", "zelavis backends list --json", "zelavis backends default docker"]) {
    assert.equal(migrateIsolationSource(other), other);
  }
});

test("uses of deployment backends whose answer changed are listed for the owner", async t => {
  const tree = await mkdtemp(join(tmpdir(), "zelavis-migrate-source-"));
  t.after(() => rm(tree, { recursive: true, force: true }));
  await writeFile(join(tree, "a.ts"), [
    'import { createBuiltinDeploymentBackends } from "zelavis/backends";', "const { backends } = await client.deploymentBackends.list();",
    'await fetch(`${base}/runtime/deployment-backends/docker/enable`, { method: "POST" });', 'const key = { permissions: ["server.backends.view"] };', "",
  ].join("\n"));
  const { code, stdout } = await run(tree, "--write", "--json");
  assert.equal(code, 1);
  const { changed, remaining } = JSON.parse(stdout);
  assert.deepEqual(changed, ["a.ts"]);
  assert.deepEqual(remaining.map(entry => entry.split(":")[1]), ["1", "2", "3"]);
  assert.match(await readFile(join(tree, "a.ts"), "utf8"), /server\.isolation\.view/);
});

test("the command previews, rewrites only when asked, and lists what it leaves to the owner", async t => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-migrate-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outside = join(root, "outside.ts"), tree = join(root, "tree"), source = 'create({ name, recipeName: "@zelavis/app" });\n';
  await mkdir(join(tree, "node_modules"), { recursive: true });
  for (const path of [outside, join(tree, "a.ts"), join(tree, "node_modules", "b.ts")]) await writeFile(path, source);
  await writeFile(join(tree, "notes.md"), source);
  await symlink(outside, join(tree, "linked.ts"));

  const preview = await run(tree);
  assert.equal(preview.code, 0, preview.stderr);
  assert.match(preview.stdout, /Would rewrite a\.ts/);
  assert.equal(await readFile(join(tree, "a.ts"), "utf8"), source);

  await writeFile(join(tree, "computed.ts"), 'const recipe = "@zelavis/app";\n');
  const written = await run(tree, "--write", "--json");
  assert.equal(written.code, 1, "something is left to change by hand");
  assert.deepEqual(JSON.parse(written.stdout), { written: true, changed: ["a.ts"], remaining: ['computed.ts:1: const recipe = "@zelavis/app";'] });
  assert.equal(await readFile(join(tree, "a.ts"), "utf8"), "create({ name });\n");
  for (const path of [outside, join(tree, "node_modules", "b.ts"), join(tree, "notes.md")]) assert.equal(await readFile(path, "utf8"), source);
  assert.notEqual((await run()).code, 0);
  assert.notEqual((await run(join(tree, "a.ts"))).code, 0);
});
