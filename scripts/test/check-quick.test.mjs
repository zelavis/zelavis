import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { chooseTests, sourcesOf } from "../check-quick.mjs";

const root = new URL("../../", import.meta.url);

test("the slow list names existing test files, so a renamed one is not forgotten", () => {
  const slow = JSON.parse(readFileSync(new URL("scripts/slow-tests.json", root), "utf8"));
  for (const [file, seconds] of Object.entries(slow)) {
    assert.ok(existsSync(new URL(`packages/zelavis/test/${file}`, root)), `${file} exists`);
    assert.ok(seconds >= 10, `${file} is slow`);
  }
});

test("a test reaches what it imports from dist and its own helpers", () => {
  assert.deepEqual([...sourcesOf("a.test.mjs", `import { x } from "../dist/db/index.js"; await import('./_runtime.mjs');`)],
    ["packages/zelavis/test/a.test.mjs", "packages/zelavis/src/db/index.ts", "packages/zelavis/test/_runtime.mjs"]);
});

test("every fast file always runs; a slow one runs when it was edited or its source changed, within the budget", () => {
  const contents = { "a.test.mjs": "", "b.test.mjs": `"../dist/b.js"`, "c.test.mjs": `"../dist/b.js"`, "d.test.mjs": `"../dist/d.js"` };
  const choose = (changed, budget) => chooseTests({ files: Object.keys(contents), slow: { "b.test.mjs": 30, "c.test.mjs": 50, "d.test.mjs": 90 }, changed, contentOf: (file) => contents[file], budget });
  assert.deepEqual(choose([], 100), { chosen: ["a.test.mjs"], added: [], left: ["b.test.mjs", "c.test.mjs", "d.test.mjs"] });
  assert.deepEqual(choose(["packages/zelavis/src/b.ts"], 100).added, ["b.test.mjs", "c.test.mjs"]);
  assert.deepEqual(choose(["packages/zelavis/src/b.ts"], 60), { chosen: ["b.test.mjs", "a.test.mjs"], added: ["b.test.mjs"], left: ["c.test.mjs", "d.test.mjs"] });
  assert.deepEqual(choose(["packages/zelavis/test/d.test.mjs"], 10).added, ["d.test.mjs"]);
});
