import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function entries(directory) {
  assert.ok(lstatSync(directory).isDirectory(), `Expected a physical directory at ${directory}`);
  return readdirSync(directory).filter(name => name !== ".DS_Store").sort();
}

function compareSkills(source, mirror) {
  const names = entries(source);
  assert.deepEqual(entries(mirror), names, `Skill entries differ in ${mirror}`);
  for (const name of names) {
    const original = join(source, name);
    const copy = join(mirror, name);
    const stat = lstatSync(original);
    if (stat.isDirectory()) {
      compareSkills(original, copy);
      continue;
    }
    assert.ok(stat.isFile() && lstatSync(copy).isFile(), `Expected regular files for ${original} and ${copy}`);
    assert.ok(readFileSync(original).equals(readFileSync(copy)), `Skill content differs at ${copy}`);
  }
}

test("Claude project skills are physical copies of the shared skills", () => {
  compareSkills(join(root, ".agents/skills"), join(root, ".claude/skills"));
});
