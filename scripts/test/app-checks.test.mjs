import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { compare, newest, pin, sources } from "../app-sources.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const exists = (path) => access(new URL(path, root)).then(() => true, () => false);

/** Every service whose recipe installs an application. */
const apps = [];
for (const entry of (await readdir(new URL("zelavis-services/", root))).sort()) {
  if (!await exists(`zelavis-services/${entry}/package.json`)) continue;
  if (JSON.parse(await read(`zelavis-services/${entry}/package.json`)).zelavis?.project?.install?.software) apps.push(entry);
}

test("every app has its own installation check, CI job and official source", async () => {
  assert.ok(apps.length >= 6);
  for (const app of apps) assert.ok(await exists(`zelavis-services/${app}/scripts/check-${app}-provisioning.mjs`), `${app} has a check`);
  const matrix = /app-installation:[\s\S]*?\n        app: \[([^\]]*)\]/.exec(await read(".github/workflows/ci.yml"))?.[1];
  assert.deepEqual(matrix?.split(",").map((app) => app.trim()), apps, "the CI matrix names every app");
  assert.deepEqual(Object.keys(sources).sort(), apps, "scripts/app-sources.mjs knows where each app is released");
});

test("no app's folder holds another app's check or the harness", async () => {
  for (const app of apps) for (const file of await readdir(new URL(`zelavis-services/${app}/scripts/`, root))) {
    const content = await read(`zelavis-services/${app}/scripts/${file}`);
    for (const other of apps) if (other !== app) assert.ok(!content.includes(`zelavis-services/${other}/`), `${app}/scripts/${file} reaches into ${other}`);
    assert.doesNotMatch(content, /docker run|cli\.js install/, `${app}/scripts/${file} belongs in distribution/scripts`);
  }
});

test("a new release joins the ones on offer and a line never crosses into the next", () => {
  const entry = (version, archive = version) => ({ version, archive });
  assert.deepEqual(pin([entry("7.1.2")], entry("7.2")).map((offered) => offered.version), ["7.1.2", "7.2"]);
  assert.deepEqual(pin([entry("11.4.9")], entry("11.4.15")).map((offered) => offered.version), ["11.4.9", "11.4.15"]);
  assert.deepEqual(pin([entry("2026.7.14", "c")], entry("2026.7.14", "d")), [entry("2026.7.14", "d")]);
  assert.equal(newest(["11.4.9", "11.4.15", "11.5.1", "11.40.0", "11.4.16-rc1"], "11.4"), "11.4.15");
  assert.ok(compare("7.2", "7.1.9") > 0);
});
