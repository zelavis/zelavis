import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { trimEnds, trimTrailing } from "../dist/core/trim.js";
import { normalizeMcpToolName } from "../dist/core/mcp/route-policy.js";
import { resolveVerifiedBinding } from "../dist/platform/public-domain-forwarder.js";
import { trimTrailing as trimInDashboard } from "../services/zelavis-ui/src/trim.ts";
import { isPublicAuthPath } from "../services/zelavis-ui/src/auth-routes.ts";
import { unmounted } from "../services/zelavis-ui/app/mount.ts";

test("trimming gives what the regular expressions gave", () => {
  const alphabet = ["/", ".", "a", "-", "_"];
  const values = [""];
  for (let length = 1, from = 0; length <= 5; length++) {
    const upTo = values.length;
    for (; from < upTo; from++) for (const letter of alphabet) values.push(values[from] + letter);
  }
  for (const value of values) {
    assert.equal(trimTrailing(value, "/"), value.replace(/\/+$/, ""));
    assert.equal(trimTrailing(value, "."), value.replace(/\.+$/, ""));
    assert.equal(trimInDashboard(value, "/"), value.replace(/\/+$/, ""));
    assert.equal(trimEnds(value, "/"), value.replace(/^\/+|\/+$/g, ""));
    assert.equal(trimEnds(value, "._-"), value.replace(/^[._-]+|[._-]+$/g, ""));
  }
});

// A quadratic scan of these takes many minutes, so the bound holds on any machine.
test("a long run of separators costs no more than its length", { timeout: 60_000 }, async () => {
  const run = 1_000_000, started = performance.now();
  const slashes = "/".repeat(run), dots = ".".repeat(run);
  assert.equal(trimEnds(`${slashes}a${slashes}b${slashes}`, "/").length, run + 2);
  assert.equal(unmounted(`/zelavis${slashes}a`).length, run + 1);
  assert.equal(isPublicAuthPath(`/login${slashes}a`), false);
  assert.equal(normalizeMcpToolName(`a${dots}a`).length, 128);
  const asked = [];
  await resolveVerifiedBinding({ get: async host => { asked.push(host.length); return undefined; } }, `a${dots}com`);
  assert.deepEqual(asked, [run + 4]);
  assert.ok(performance.now() - started < 10_000, "linear, not quadratic");
});

test("no source trims separators with a backtracking expression", async () => {
  const found = [];
  const walk = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.[jt]sx?$/.test(entry.name)) (await readFile(path, "utf8")).split("\n").forEach((line, index) => {
        if (/^\s*(?:\*|\/\/)/.test(line)) return;
        if (/(?:\\\/|\\\.|\[\._-\])\+\$\/|\\\{\(\[\^\}\]\+\)\\\}/.test(line)) found.push(`${path}:${index + 1}`);
      });
    }
  };
  const root = new URL("..", import.meta.url).pathname;
  await Promise.all(["src", "services/zelavis-ui/src", "services/zelavis-ui/app"].map(directory => walk(join(root, directory))));
  assert.deepEqual(found, [], "use trimTrailing or trimEnds from src/core/trim.ts");
});
