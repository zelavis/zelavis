import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { qualificationOf, verdict } from "../release-github.mjs";

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = await read(".github/workflows/release-qualification.yml");
const { scripts } = JSON.parse(await read("package.json"));
const parts = (script) => script.split(" && ").map((part) => part.replace(/^pnpm run /, "pnpm "));
const runs = workflow.replaceAll("pnpm run ", "pnpm ");
/** Whole commands, so that `release:qualify:native-upgrade` never stands in for `release:qualify:native`. */
const commands = new Set(runs.split("\n").map((line) => line.replace(/^.*\brun: /, "").replace(/^ZELAVIS_NATIVE_SOURCES=\S+ /, "").trim()));

test("GitHub runs every part of release:check", async () => {
  // The first checks this machine and the last names the commit; the workflow's own command does both.
  const [machine, ...rest] = parts(scripts["release:check"]);
  assert.equal(machine, "node scripts/release-machine.mjs");
  assert.equal(rest.pop(), "node scripts/release-qualified.mjs");
  for (const part of rest.flatMap((part) => part === "pnpm verify" ? parts(scripts.verify) : [part])) {
    if (part === "pnpm test") continue;
    assert.ok(commands.has(part), `the workflow runs \`${part}\``);
  }
});

test("GitHub runs every test: the Platform's in shards, every other project's in one part", async () => {
  assert.match(scripts.test, /^pnpm -r --if-present --workspace-concurrency=1 test$/);
  assert.ok(runs.includes("pnpm -r --if-present --workspace-concurrency=1 --filter '!zelavis' test"));
  assert.ok(JSON.parse(await read("packages/zelavis/package.json")).scripts.test.endsWith("&& node --test test/*.test.mjs"));
  const shards = [...workflow.matchAll(/cd packages\/zelavis && node --test --test-shard=(\d+)\/(\d+) test\/\*\.test\.mjs/g)].map(([, shard, of]) => [Number(shard), Number(of)]);
  assert.deepEqual(shards, shards.map((_, index) => [index + 1, shards.length]));
  assert.ok(shards.length > 1);
});

test("GitHub qualifies native Projects of every release the gate names", async () => {
  const sources = /ZELAVIS_NATIVE_SOURCES:-([^}]+)\}/.exec(await read("distribution/scripts/qualify-native-upgrade.sh"))[1].split(" ");
  const named = [...workflow.matchAll(/ZELAVIS_NATIVE_SOURCES=(\S+) /g)].map(([, source]) => source);
  assert.ok(sources.length >= 7);
  assert.deepEqual(named.sort(), sources.sort());
});

test("the workflow costs nothing, holds no secret and never runs for a pull request", () => {
  assert.deepEqual([...workflow.matchAll(/runs-on: (.+)/g)].map(([, runner]) => runner), ["ubuntu-latest"]);
  assert.match(workflow, /\non:\n  push:\n    tags:\n      - "qualify\/\*\*"\n\npermissions:\n  contents: read\n/);
  assert.match(workflow, /package-manager-cache: false/);
  assert.doesNotMatch(workflow, /secrets\.|pull_request:|continue-on-error|upload-artifact|actions\/cache|npm publish\n/);
});

test("only a complete, successful run of this commit qualifies it", () => {
  const run = { path: ".github/workflows/release-qualification.yml", head_sha: "a", event: "push", run_number: 1, status: "completed", conclusion: "success", total_jobs: 2 };
  assert.equal(qualificationOf("a", [{ ...run, head_sha: "b" }, { ...run, path: ".github/workflows/ci.yml" }]), undefined);
  assert.equal(qualificationOf("a", [run, { ...run, run_number: 2 }]).run_number, 2);
  const passed = [{ name: "x", conclusion: "success" }, { name: "y", conclusion: "success" }];
  assert.equal(verdict(run, passed).qualified, true);
  assert.equal(verdict(run, passed.slice(1)).qualified, false);
  assert.equal(verdict(run, []).qualified, false);
  assert.equal(verdict({ ...run, status: "in_progress" }, passed).qualified, false);
  assert.deepEqual(verdict(run, [passed[0], { name: "y", conclusion: "skipped" }]), { qualified: false, unproven: ["y (skipped)"] });
});
