import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compareVersions, isExactVersion, parseUpdateRun, updateChannel } from "../dist/updates.js";
import { createNodeUpdateControl } from "../dist/adapters/_node-updates.js";
import { runUpdate } from "../dist/adapters/_update-runner.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { nodeAdapter } from "../dist/adapters/node.js";
import { Zelavis } from "../dist/index.js";

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-updates-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("versions order by semver, with numeric prerelease parts", () => {
  assert.ok(compareVersions("2.0.0-alpha.10", "2.0.0-alpha.9") > 0);
  assert.ok(compareVersions("2.0.0-alpha.9", "2.0.0-alpha.10") < 0);
  assert.ok(compareVersions("2.0.0", "2.0.0-alpha.99") > 0, "a release is newer than its prereleases");
  assert.ok(compareVersions("1.9.9", "2.0.0-alpha.1") < 0);
  assert.equal(compareVersions("2.0.0-alpha.8", "2.0.0-alpha.8"), 0);
  assert.ok(isExactVersion("2.0.0-alpha.8") && !isExactVersion("latest") && !isExactVersion("^2.0.0") && !isExactVersion("2.0"));
});

test("a version follows the channel it was published on", () => {
  assert.equal(updateChannel("2.0.0-alpha.8"), "alpha");
  assert.equal(updateChannel("2.0.0-alpha.48.1"), "alpha", "a patched alpha moves on to the next published one");
  assert.ok(compareVersions("2.0.0-alpha.48", "2.0.0-alpha.48.1") < 0 && compareVersions("2.0.0-alpha.48.1", "2.0.0-alpha.49") < 0);
  assert.equal(updateChannel("2.0.0"), "latest");
  assert.equal(updateChannel("2.0.0-beta.1"), undefined, "an unpublished channel is never moved by itself");
  assert.equal(updateChannel("not a version"), undefined);
});

test("a status file written by another process is read as data, not trusted", () => {
  const good = { id: "u1", state: "succeeded", from: "2.0.0-alpha.8", to: "2.0.0-alpha.9", startedAt: "2026-10-02T10:00:00Z", finishedAt: "2026-10-02T10:01:00Z", message: "Updated.", log: ["a", "b"] };
  assert.deepEqual(parseUpdateRun(good), good);
  for (const bad of [null, [], "x", {}, { ...good, state: "weird" }, { ...good, from: "latest" }, { ...good, startedAt: "yesterday" }, { ...good, id: "x".repeat(200) }]) {
    assert.equal(parseUpdateRun(bad), undefined, JSON.stringify(bad)?.slice(0, 50));
  }
  assert.equal(parseUpdateRun({ ...good, to: "^3" }).to, undefined, "an unusable version is dropped, not kept");
  assert.equal(parseUpdateRun({ ...good, log: Array.from({ length: 100 }, (_, i) => String(i)) }).log.length, 40);
});

function registry(tags, calls = []) {
  return async (url, init) => {
    calls.push({ url: String(url), redirect: init.redirect });
    if (tags instanceof Error) throw tags;
    return new Response(JSON.stringify(tags), { status: 200 });
  };
}

test("the Platform checks npm for its own channel and leaves a request for the root updater", async (t) => {
  const data = await scratch(t);
  await mkdir(join(data, "update"));
  const calls = [];
  const control = createNodeUpdateControl({ dataDirectory: data, currentVersion: "2.0.0-alpha.8", platform: "linux", schedule: false, fetch: registry({ latest: "1.0.1-alpha.2", alpha: "2.0.0-alpha.9" }, calls) });

  let status = await control.status();
  assert.deepEqual({ current: status.current, channel: status.channel, available: status.available, managed: status.managed, state: status.state }, { current: "2.0.0-alpha.8", channel: "alpha", available: false, managed: true, state: "idle" });
  assert.equal(status.latest, undefined, "nothing is known before a check, and status makes no call");
  assert.equal(calls.length, 0);

  status = await control.check();
  assert.equal(status.latest, "2.0.0-alpha.9");
  assert.equal(status.available, true);
  assert.equal(calls[0].redirect, "error", "a redirect is somewhere nobody named");
  assert.match(calls[0].url, /^https:\/\/registry\.npmjs\.org\//);

  status = await control.apply("owner@example.com");
  assert.equal(status.state, "requested");
  const request = JSON.parse(await readFile(join(data, "update", "request.json"), "utf8"));
  assert.deepEqual(Object.keys(request).sort(), ["id", "requestedAt", "requestedBy"], "the request names no version for the updater to follow");
  await assert.rejects(control.apply("again"), { code: "busy" });
});

test("an update is refused when it cannot or need not run", async (t) => {
  const data = await scratch(t);
  const options = { dataDirectory: data, platform: "linux", schedule: false };
  // No updater folder: this install was not set up to update itself.
  const unmanaged = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-alpha.8", fetch: registry({ alpha: "2.0.0-alpha.9" }) });
  assert.equal((await unmanaged.status()).managed, false);
  await assert.rejects(unmanaged.apply("x"), { code: "unmanaged" });
  assert.equal((await createNodeUpdateControl({ ...options, platform: "darwin", currentVersion: "2.0.0-alpha.8" }).status()).managed, false, "only Linux servers update themselves");

  await mkdir(join(data, "update"));
  const current = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-alpha.9", fetch: registry({ alpha: "2.0.0-alpha.9" }) });
  await assert.rejects(current.apply("x"), { code: "up-to-date" });
  const older = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-alpha.9", fetch: registry({ alpha: "2.0.0-alpha.3" }) });
  assert.equal((await older.check()).available, false, "an older version is never an update");
  await assert.rejects(older.apply("x"), { code: "up-to-date" });
  const offline = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-alpha.8", fetch: registry(new Error("offline")) });
  const status = await offline.check();
  assert.equal(status.checkError, "offline");
  await assert.rejects(offline.apply("x"), { code: "unchecked" });
  const odd = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-alpha.8", fetch: registry({ alpha: "latest" }) });
  assert.match((await odd.check()).checkError, /no version/, "a tag is never taken for a version");
  const beta = createNodeUpdateControl({ ...options, currentVersion: "2.0.0-beta.1", fetch: registry({ alpha: "2.0.0-alpha.9" }) });
  assert.equal((await beta.status()).managed, false);
});

test("progress comes from the file the root updater writes, and a silent run is not shown as running forever", async (t) => {
  const data = await scratch(t);
  await mkdir(join(data, "update"));
  let clock = Date.parse("2026-10-02T10:00:00Z");
  const control = createNodeUpdateControl({ dataDirectory: data, currentVersion: "2.0.0-alpha.8", platform: "linux", schedule: false, now: () => clock, fetch: registry({ alpha: "2.0.0-alpha.9" }) });
  const run = { id: "u1", state: "running", from: "2.0.0-alpha.8", to: "2.0.0-alpha.9", startedAt: "2026-10-02T10:00:00Z", message: "Installing 2.0.0-alpha.9." };
  await writeFile(join(data, "update", "status.json"), JSON.stringify(run));
  assert.deepEqual((await control.status()).run.message, "Installing 2.0.0-alpha.9.");
  assert.equal((await control.status()).state, "running");
  clock += 21 * 60_000;
  const stale = await control.status();
  assert.equal(stale.state, "failed");
  assert.match(stale.run.message, /stopped reporting/);
  await writeFile(join(data, "update", "status.json"), "not json");
  assert.equal((await control.status()).state, "idle", "an unreadable file is ignored");
});

test("the same status is available over HTTP and the SDK, and updating needs its own permission", async (t) => {
  const data = await scratch(t);
  const zv = new Zelavis({ adapter: nodeAdapter({ dataDirectory: data, services: false, projects: false }) });
  t.after(() => zv.close());
  const call = (path, principal, method = "GET") => zv.fetch(new Request(`http://localhost/zelavis/api/v1/runtime/updates${path}`, { method }), { principal });
  const owner = { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] };
  const viewer = { id: "v", type: "user", permissions: ["system.updates.view"] };
  const nobody = { id: "n", type: "user", permissions: [] };

  assert.equal((await call("", nobody)).status, 403);
  assert.equal((await call("/check", viewer, "POST")).status, 403, "looking is not updating");
  assert.equal((await call("/apply", viewer, "POST")).status, 403);

  const http = await (await call("", owner.principal ?? owner)).json();
  assert.equal(http.managed, false, "a development run cannot update itself");
  assert.ok(http.unmanagedReason);
  const refused = await call("/apply", owner, "POST");
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, "unmanaged");

  const client = createZelavisClient({ baseUrl: "http://localhost", rootPath: "/zelavis", fetch: (input, init) => zv.fetch(new Request(input, init), { principal: owner }) });
  assert.deepEqual(await client.updates.status(), http, "the SDK returns what the route returns");
  await assert.rejects(client.updates.apply(), { status: 409 });
});

// --- the root updater -------------------------------------------------------

/** A prefix as the installer leaves it: versioned releases, `current`, a receipt and a data folder. */
async function installation(t, version = "2.0.0-alpha.8") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zelavis-updater-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prefix = join(root, "opt");
  const dataDirectory = join(root, "data");
  await mkdir(join(prefix, "releases", version, "platform", "dist", "installation-assets"), { recursive: true });
  await writeFile(join(prefix, "releases", version, "platform", "dist", "installation-assets", "install.sh"), "#!/bin/sh\n");
  await symlink(join(prefix, "releases", version), join(prefix, "current"));
  await writeFile(join(prefix, "installation.json"), JSON.stringify({ mode: "system", instance: "default", version, port: 3000 }));
  await mkdir(join(dataDirectory, "update"), { recursive: true });
  return { root, prefix, dataDirectory, version };
}
const request = (data, body = { id: "req-1" }) => writeFile(join(data, "update", "request.json"), JSON.stringify(body));
const status = async (data) => JSON.parse(await readFile(join(data, "update", "status.json"), "utf8"));
const exists = (path) => access(path).then(() => true, () => false);

function updater(t, state, overrides = {}) {
  const commands = [];
  const options = {
    prefix: state.prefix,
    dataDirectory: state.dataDirectory,
    socketUnitFile: join(state.root, "zelavis.socket"),
    channelVersion: async () => "2.0.0-alpha.9",
    sleep: async () => undefined,
    healthy: async () => true,
    healthTimeoutMs: 50,
    async run(command, args) {
      commands.push([command, ...args]);
      // Phase 1: the embedded installer prepares the release beside the running one.
      if (command === "sh") {
        const target = args[args.indexOf("--version") + 1];
        await mkdir(join(state.prefix, "releases", target, "platform", "dist", "installation-assets"), { recursive: true });
        return { code: 0, output: `Installing Zelavis ${target}\nFirst-run bootstrap token: SECRET\nPrepared Zelavis ${target}.\n` };
      }
      // Phase 2 (and a rollback): a release's own installer selects that release.
      if (args.includes("--from-release")) {
        await rm(join(state.prefix, "current"), { force: true });
        await symlink(args[args.indexOf("--from-release") + 1], join(state.prefix, "current"));
      }
      return { code: 0, output: "" };
    },
    ...overrides,
  };
  return { options, commands };
}

test("the root updater installs the newest version with the installer shipped in the current release", async (t) => {
  const state = await installation(t);
  await request(state.dataDirectory, { id: "req-1", version: "9.9.9-evil", requestedBy: "someone" });
  const { options, commands } = updater(t, state);
  const result = await runUpdate(options);

  assert.equal(result.state, "succeeded");
  assert.equal(result.to, "2.0.0-alpha.9", "the version comes from the registry, never from the request");
  // Prepare first, with the installer that shipped in the release that is running...
  assert.deepEqual(commands[0], ["sh", join(state.prefix, "releases", state.version, "platform", "dist", "installation-assets", "install.sh"), "--version", "2.0.0-alpha.9", "--stage-only"]);
  // ...then swap with the new release's own installer and its own Node.
  const target = join(state.prefix, "releases", "2.0.0-alpha.9");
  assert.deepEqual(commands[1], [join(target, "runtime", "node", "bin", "node"), join(target, "platform", "dist", "cli.js"), "install", "--from-release", target, "--installed-by", "script", "--live"]);
  assert.equal(await exists(join(state.dataDirectory, "update", "request.json")), false, "the request is consumed first");
  assert.deepEqual(await status(state.dataDirectory), result);
  assert.ok(!JSON.stringify(result).includes("SECRET"), "the installer's token never reaches the status file");
  assert.ok(await exists(join(state.prefix, "releases", state.version)), "the replaced release is kept for rollback");
});

test("with no request there is nothing to do, and an update to the same version is a no-op", async (t) => {
  const state = await installation(t);
  const { options, commands } = updater(t, state);
  assert.equal(await runUpdate(options), undefined);
  await request(state.dataDirectory);
  const same = await runUpdate({ ...options, channelVersion: async () => state.version });
  assert.equal(same.state, "succeeded");
  assert.match(same.message, /newest/);
  assert.equal(commands.length, 0, "nothing was installed");
  await request(state.dataDirectory);
  const older = await runUpdate({ ...options, channelVersion: async () => "2.0.0-alpha.1" });
  assert.equal(older.to, state.version, "an older version is never installed");
  assert.equal(commands.length, 0);
});

test("a failed lookup, a build off any channel and a non-system installation are refused", async (t) => {
  const state = await installation(t);
  await request(state.dataDirectory);
  const failed = await runUpdate({ ...updater(t, state).options, channelVersion: async () => { throw new Error("offline"); } });
  assert.equal(failed.state, "failed");
  assert.match(failed.message, /offline/);

  const beta = await installation(t, "2.0.0-beta.1");
  await request(beta.dataDirectory);
  assert.equal((await runUpdate(updater(t, beta).options)).state, "failed");

  const user = await installation(t);
  await writeFile(join(user.prefix, "installation.json"), JSON.stringify({ mode: "user", instance: "default", version: user.version, port: 3000 }));
  await request(user.dataDirectory);
  await assert.rejects(runUpdate(updater(t, user).options), /not a system installation/);
});

test("a release that never answers is rolled back to the previous one, which is running again", async (t) => {
  const state = await installation(t);
  await request(state.dataDirectory);
  const { options, commands } = updater(t, state, {
    // Silent while the new release is selected; answers once the old one is selected again and
    // restarted (the updater's own restart is the fallback when the installer's did not bring it back).
    healthy: async () => commands.some((command) => command.includes("--allow-downgrade")) && commands.some((command) => command[0] === "systemctl"),
  });
  const result = await runUpdate(options);

  assert.equal(result.state, "rolled-back");
  assert.match(result.message, /did not answer/);
  assert.match(result.message, /Rolled back to 2\.0\.0-alpha\.8, which is running again/);
  const back = commands.find((command) => command.includes("--allow-downgrade"));
  assert.ok(back, "the previous release is selected again");
  assert.equal(back[0], join(state.prefix, "releases", "2.0.0-alpha.9", "runtime", "node", "bin", "node"), "the candidate inventory authority restores previous host assets too");
  assert.deepEqual(back.slice(2, 5), ["install", "--from-release", join(state.prefix, "releases", state.version)]);
  assert.ok(commands.some((command) => command[0] === "systemctl" && command.includes("restart")));
  assert.equal((await status(state.dataDirectory)).state, "rolled-back");
  assert.deepEqual(await readdir(join(state.prefix, "releases")), [state.version], "the release that did not work is removed");
});

test("a release that cannot be prepared changes nothing: the running one is never touched", async (t) => {
  const state = await installation(t);
  await request(state.dataDirectory);
  const { options, commands } = updater(t, state, { async run(command) { commands.push([command]); return { code: 1, output: "npm error 404\n" }; } });
  const result = await runUpdate(options);
  assert.equal(result.state, "failed");
  assert.match(result.message, /Could not prepare 2\.0\.0-alpha\.9, so nothing was changed/);
  assert.match(result.log.join("\n"), /npm error/);
  assert.equal(commands.length, 1, "no swap and no restart were attempted");
  assert.equal((await readlink(join(state.prefix, "current"))), join(state.prefix, "releases", state.version));
});

test("a swap that fails is rolled back, and a rollback that does not recover says so", async (t) => {
  const state = await installation(t);
  await request(state.dataDirectory);
  const failing = updater(t, state, {
    async run(command, args) {
      if (command === "sh") { await mkdir(join(state.prefix, "releases", "2.0.0-alpha.9"), { recursive: true }); return { code: 0, output: "" }; }
      return args.includes("--allow-downgrade") ? { code: 0, output: "" } : { code: 1, output: "install error\n" };
    },
  });
  const result = await runUpdate(failing.options);
  assert.equal(result.state, "rolled-back");
  assert.match(result.message, /stopped with an error/);
  assert.match(result.log.join("\n"), /install error/);

  const hopeless = await installation(t);
  await request(hopeless.dataDirectory);
  const stuck = await runUpdate(updater(t, hopeless, { healthy: async () => false, async run(command) { return command === "sh" ? { code: 0, output: "" } : { code: 1, output: "" }; } }).options);
  assert.equal(stuck.state, "rolled-back");
  assert.match(stuck.message, /did not bring it back/);
});

test("updates always use the persistent host without restarting a healthy Platform", async (t) => {
  const first = await installation(t);
  await request(first.dataDirectory);
  const before = updater(t, first);
  await runUpdate(before.options);
  assert.ok(before.commands[1].includes("--live"), "the persistent host owns the listener even without systemd socket activation");

  const held = await installation(t);
  await writeFile(join(held.root, "zelavis.socket"), "[Socket]\n");
  await request(held.dataDirectory);
  const after = updater(t, held);
  const done = await runUpdate(after.options);
  assert.equal(done.state, "succeeded");
  assert.ok(after.commands[1].includes("--live"), "with the socket held the swap needs no stop");
  assert.ok(!after.commands.some((command) => command[0] === "systemctl"), "the updater does not restart a healthy Platform itself");

  // A swap that failed before it began leaves the old release answering, so nothing is restarted.
  const calm = await installation(t);
  await writeFile(join(calm.root, "zelavis.socket"), "[Socket]\n");
  await request(calm.dataDirectory);
  const early = updater(t, calm, { async run(command) { return command === "sh" ? { code: 0, output: "" } : { code: 1, output: "preflight refused\n" }; } });
  const refused = await runUpdate(early.options);
  assert.equal(refused.state, "rolled-back");
  assert.match(refused.message, /Rolled back to 2\.0\.0-alpha\.8, which is running again/);
});

test("after a good update only the new release, the one just replaced and instance selections are kept", async (t) => {
  const state = await installation(t);
  for (const old of ["1.0.0", "2.0.0-alpha.1"]) await mkdir(join(state.prefix, "releases", old), { recursive: true });
  await mkdir(join(state.prefix, "releases", "2.0.0-alpha.5"), { recursive: true });
  await mkdir(join(state.prefix, "instances", "preview"), { recursive: true });
  await symlink(join(state.prefix, "releases", "2.0.0-alpha.5"), join(state.prefix, "instances", "preview", "current"));
  await request(state.dataDirectory);
  assert.equal((await runUpdate(updater(t, state).options)).state, "succeeded");
  assert.deepEqual((await readdir(join(state.prefix, "releases"))).sort(), ["2.0.0-alpha.5", "2.0.0-alpha.8", "2.0.0-alpha.9"]);
});

test("Platform updates retain every qualified engine offered for independent Project selection", async t => {
  const state = await installation(t);
  const qualified = "1.0.0";
  await mkdir(join(state.prefix, "releases", qualified), { recursive: true });
  await writeFile(join(state.prefix, "releases", qualified, "runtime-artifact.json"), JSON.stringify({ version: qualified, metadata: { protocol: "zelavis-runtime/1" } }));
  await mkdir(join(state.prefix, "releases", "2.0.0-alpha.1"), { recursive: true });
  await request(state.dataDirectory);
  assert.equal((await runUpdate(updater(t, state).options)).state, "succeeded");
  assert.equal(await exists(join(state.prefix, "releases", qualified)), true);
  assert.equal(await exists(join(state.prefix, "releases", "2.0.0-alpha.1")), false);
});

test("a named instance updates its own release, keeps the default's, and is installed under its own name", async (t) => {
  const state = await installation(t);
  const version = "2.0.0-alpha.8";
  const home = join(state.prefix, "instances", "preview");
  await mkdir(home, { recursive: true });
  await symlink(join(state.prefix, "releases", version), join(home, "current"));
  await writeFile(join(home, "installation.json"), JSON.stringify({ mode: "system", instance: "preview", version, port: 3100 }));
  await request(state.dataDirectory);
  let swapped;
  const { options, commands } = updater(t, state, {
    instance: "preview",
    async run(command, args) {
      commands.push([command, ...args]);
      if (command === "sh") {
        await mkdir(join(state.prefix, "releases", "2.0.0-alpha.9", "platform", "dist", "installation-assets"), { recursive: true });
        return { code: 0, output: "" };
      }
      if (args.includes("--from-release")) {
        swapped = args;
        await rm(join(home, "current"), { force: true });
        await symlink(args[args.indexOf("--from-release") + 1], join(home, "current"));
      }
      return { code: 0, output: "" };
    },
  });
  const result = await runUpdate(options);
  assert.equal(result.state, "succeeded");
  assert.deepEqual(swapped.slice(swapped.indexOf("--instance"), swapped.indexOf("--instance") + 2), ["--instance", "preview"]);
  assert.equal(await realpath(join(state.prefix, "current")), join(state.prefix, "releases", version), "the default instance stays where it was");
  assert.ok(await exists(join(state.prefix, "releases", version)), "the default instance's release is kept");
  assert.equal(await realpath(join(home, "current")), join(state.prefix, "releases", "2.0.0-alpha.9"));
});

test("a user installation hands over its engine as the same user", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zelavis-user-update-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "data");
  await mkdir(join(root, "releases", "2.0.0-alpha.8"), { recursive: true });
  await symlink(join(root, "releases", "2.0.0-alpha.8"), join(root, "current"));
  await mkdir(data);
  await writeFile(join(root, "installation.json"), JSON.stringify({ mode: "user", instance: "default", version: "2.0.0-alpha.8", port: 3000, dataDirectory: data }));
  const started = [];
  const control = createNodeUpdateControl({ dataDirectory: data, currentVersion: "2.0.0-alpha.8", platform: "darwin", schedule: false, fetch: registry({ alpha: "2.0.0-alpha.9" }), startUserUpdater: (input) => started.push(input) });
  assert.equal((await control.status()).managed, true, "no update folder or systemd is needed");
  await control.check();
  const requested = await control.apply("owner@example.com");
  assert.equal(requested.state, "requested");
  assert.deepEqual(started, [{ prefix: root, runningRelease: join(root, "releases", "2.0.0-alpha.8") }]);

  const commands = [];
  const result = await runUpdate({
    prefix: root, dataDirectory: data, mode: "user", keepRelease: join(root, "releases", "2.0.0-alpha.8"), socketUnitFile: join(root, "none.socket"),
    channelVersion: async () => "2.0.0-alpha.9", healthy: async () => true, sleep: async () => undefined,
    async run(command, args) {
      commands.push([command, ...args]);
      if (command === "sh") { await mkdir(join(root, "releases", "2.0.0-alpha.9", "platform", "dist", "installation-assets"), { recursive: true }); return { code: 0, output: "" }; }
      await rm(join(root, "current"), { force: true });
      await symlink(args[args.indexOf("--from-release") + 1], join(root, "current"));
      return { code: 0, output: "" };
    },
  });
  assert.equal(result.state, "succeeded");
  assert.match(result.message, /Updated from/);
  assert.ok(commands[0].includes("--user") && commands[0].includes("--stage-only"));
  const swap = commands.find((c) => c.includes("--from-release"));
  assert.ok(swap.includes("--user") && swap.includes("--live"));
  assert.ok(!commands.some((c) => c[0] === "systemctl"));
  assert.ok(await exists(join(root, "releases", "2.0.0-alpha.8")), "the release the running process started from is kept");
  const after = await control.status();
  assert.equal("restartRequired" in after, false);
  const active = createNodeUpdateControl({ dataDirectory: data, currentVersion: "2.0.0-alpha.9", platform: "darwin", schedule: false, fetch: registry({ alpha: "2.0.0-alpha.9" }) });
  assert.equal((await active.check()).available, false, "the active engine does not offer its version again");
});

test("concurrent checks share a registry lookup and concurrent apply requests publish one request", async t => {
  const data = await scratch(t);
  await mkdir(join(data, "update"));
  let lookups = 0, release;
  const pending = new Promise(resolve => { release = resolve; });
  const control = createNodeUpdateControl({ dataDirectory: data, currentVersion: "2.0.0-alpha.8", platform: "linux", schedule: false,
    fetch: async () => { lookups++; await pending; return new Response(JSON.stringify({ alpha: "2.0.0-alpha.9" })); },
  });
  const checks = [control.check(), control.check()];
  release();
  await Promise.all(checks);
  assert.equal(lookups, 1);
  const results = await Promise.allSettled([control.apply("first"), control.apply("second")]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.find(result => result.status === "rejected").reason.code, "busy");
  const files = await readdir(join(data, "update"));
  assert.deepEqual(files, ["request.json"]);
});

test("each finished update is kept, with the installer's output, after the next attempt overwrites the status", async (t) => {
  const state = await installation(t);
  const history = async () => JSON.parse(await readFile(join(state.dataDirectory, "update", "history.json"), "utf8"));

  await request(state.dataDirectory, { id: "first" });
  const failing = updater(t, state, {
    async run(command, args) {
      if (command === "sh") return { code: 0, output: "Prepared.\n" };
      if (args.includes("--allow-downgrade")) return { code: 0, output: "back\n" };
      return { code: 1, output: "Command failed: select\nProject locus was not adopted at its stable address: stopped.\n" };
    },
    healthy: async () => true,
  });
  const failed = await runUpdate(failing.options);
  assert.equal(failed.state, "rolled-back");

  await request(state.dataDirectory, { id: "second" });
  const succeeded = await runUpdate(updater(t, state).options);
  assert.equal(succeeded.state, "succeeded");

  assert.equal((await status(state.dataDirectory)).id, "second", "the status shows only the latest run");
  const kept = await history();
  assert.deepEqual(kept.map((run) => [run.id, run.state]), [["first", "rolled-back"], ["second", "succeeded"]]);
  assert.ok(kept[0].log.some((line) => line.includes("Project locus was not adopted")), "why the first one failed is still there");
  assert.ok(!JSON.stringify(kept).includes("SECRET"));
});

test("only the last ten finished updates are kept", async (t) => {
  const state = await installation(t);
  for (let index = 0; index < 12; index += 1) {
    await request(state.dataDirectory, { id: `run-${index}` });
    await runUpdate({ ...updater(t, state).options, channelVersion: async () => state.version });
  }
  const kept = JSON.parse(await readFile(join(state.dataDirectory, "update", "history.json"), "utf8"));
  assert.deepEqual(kept.map((run) => run.id), Array.from({ length: 10 }, (_, index) => `run-${index + 2}`));
});
