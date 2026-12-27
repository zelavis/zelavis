#!/usr/bin/env node
// `pnpm check:quick`: the check to run while working, in five minutes at most. It runs every rule check, the build, the
// typechecks, every service's tests and every Platform test file except the few slow ones in scripts/slow-tests.json;
// of those it adds the ones that belong to what changed since origin/dev, as many as fit. It names what it left out:
// `pnpm verify` and CI run everything, and only they prove a change complete.
//
//   pnpm check:quick            what changed since origin/dev, committed or not
//   pnpm check:quick --since X  since the commit or branch X
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const platform = `${root}packages/zelavis/`;
/** Seconds of slow tests added for a change, all files together; they run side by side with the rest. */
const SLOW_BUDGET = 240;

/** The source files a test reaches directly: what it imports from dist, and its own helpers. */
export function sourcesOf(file, content) {
  const sources = new Set([`packages/zelavis/test/${file}`]);
  for (const [, path] of content.matchAll(/["'`](?:\.\.\/dist\/|\.\/)([\w./-]+\.m?js)["'`]/g)) {
    sources.add(path.endsWith(".mjs") ? `packages/zelavis/test/${path}` : `packages/zelavis/src/${path.replace(/\.js$/, ".ts")}`);
  }
  return sources;
}

/** Splits the test files: all fast ones, the slow ones a change touches while the budget lasts, and the rest by name. */
export function chooseTests({ files, slow, changed, contentOf, budget = SLOW_BUDGET }) {
  const touched = new Set(changed);
  const chosen = files.filter((file) => slow[file] === undefined);
  const related = files.filter((file) => slow[file] !== undefined && [...sourcesOf(file, contentOf(file))].some((source) => touched.has(source)))
    // A slow test that was itself edited always runs; the others from the quickest.
    .sort((left, right) => Number(touched.has(`packages/zelavis/test/${right}`)) - Number(touched.has(`packages/zelavis/test/${left}`)) || slow[left] - slow[right]);
  const added = [];
  let spent = 0;
  for (const file of related) {
    if (!touched.has(`packages/zelavis/test/${file}`) && spent + slow[file] > budget) continue;
    spent += slow[file];
    added.push(file);
  }
  return { chosen: [...added, ...chosen], added, left: files.filter((file) => slow[file] !== undefined && !added.includes(file)) };
}

function run(name, command, args, options = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(command, args, { cwd: root, ...options });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { output += text; });
    child.on("error", (error) => { output += error.message; });
    child.on("close", (code) => {
      console.log(`${code === 0 ? "PASS" : "FAIL"} ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
      resolve({ name, ok: code === 0, output });
    });
  });
}

/** What failed, without the thousands of lines that passed. */
const failureOf = (output) => {
  const at = output.lastIndexOf("✖ failing tests:");
  return at === -1 ? output.split("\n").slice(-60).join("\n") : output.slice(at, at + 12_000);
};

async function main() {
  const started = Date.now();
  const git = (...args) => { const result = spawnSync("git", args, { cwd: root, encoding: "utf8" }); if (result.status !== 0) throw new Error(result.stderr.trim()); return result.stdout.trim(); };
  const at = process.argv.indexOf("--since");
  const base = git("merge-base", "HEAD", at === -1 ? "origin/dev" : process.argv[at + 1]);
  const changed = [...new Set([git("diff", "--name-only", base), git("ls-files", "--others", "--exclude-standard")].flatMap((text) => text.split("\n").filter(Boolean)))];
  const files = readdirSync(`${platform}test`).filter((file) => file.endsWith(".test.mjs")).sort();
  const slow = JSON.parse(readFileSync(`${root}scripts/slow-tests.json`, "utf8"));
  const { chosen, added, left } = chooseTests({ files, slow, changed, contentOf: (file) => readFileSync(`${platform}test/${file}`, "utf8") });
  console.log(`${changed.length} changed files since ${base.slice(0, 10)}: ${chosen.length} of ${files.length} Platform test files, ${added.length} slow ones among them.`);

  const stop = (results) => {
    const failed = results.filter((result) => !result.ok);
    if (failed.length === 0) return;
    for (const result of failed) console.error(`\n${result.name}:\n${failureOf(result.output)}`);
    console.error(`\nFailed after ${((Date.now() - started) / 60_000).toFixed(1)} min: ${failed.map((result) => result.name).join(", ")}.`);
    process.exit(1);
  };
  // These only read the sources, so they run beside the build.
  const rules = Promise.all([
    run("Rules", "pnpm", ["run", "test:repo-rules"]),
    ...["check:effect-source", "check:effect-usage", "check:tigerstyle", "docs:check"].map((script) => run(script, "pnpm", ["run", script])),
  ]);
  stop([await run("Build", "pnpm", ["run", "build"])]);
  // Rewrites parts of dist, so nothing may run from dist beside it.
  stop([await run("Types", "pnpm", ["run", "typecheck"])]);
  const tests = await Promise.all([
    run("Platform tests", process.execPath, ["--test", `--test-concurrency=${Math.max(2, availableParallelism() - 1)}`, ...chosen.map((file) => `test/${file}`)], { cwd: platform }),
    ...existsSync(`${root}scripts/test`) ? [run("Repository scripts", process.execPath, ["--test", ...readdirSync(`${root}scripts/test`).filter((file) => file.endsWith(".test.mjs")).map((file) => `scripts/test/${file}`)])] : [],
  ]);
  // Some of these build their own project first.
  tests.push(await run("Service tests", "pnpm", ["-r", "--if-present", "--workspace-concurrency=1", "--filter", "!zelavis", "test"]));
  stop([...await rules, ...tests]);
  console.log(`\nPassed in ${((Date.now() - started) / 60_000).toFixed(1)} min. Not run: ${left.length} slow test files${left.length > 0 ? ` (${left.map((file) => file.replace(".test.mjs", "")).join(", ")})` : ""}, the dashboard in a browser, and the installations. CI runs them all.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
