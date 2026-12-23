import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { createHardenedProjectRuntime, HARDENED_PROJECT_OPERATION } from "../dist/adapters/projects/_hardened-project-runtime.js";
import { ZELAVIS_VERSION } from "../dist/version.js";

const project = {
  id: "linux-tenant", name: "Linux Tenant", kind: "zelavis", runtimeKind: "native", isolationMode: "hardened-os",
  engineVersion: ZELAVIS_VERSION,
  recipe: { name: "@zelavis/app", version: "1.0.0", isolation: { resources: { memoryMiB: { limit: 384, enforcement: "required" } } } },
};

test("Hardened Linux assigns the signed operation's resource ceilings and separates management from ingress", async t => {
  const root = await mkdtemp("/tmp/zv-hardened-");
  const directory = join(root, createHash("sha256").update(project.id).digest("hex").slice(0, 24));
  await mkdir(directory);
  let running = false;
  let missed = false;
  const control = createServer((request, response) => {
    if (request.url === "/health" && missed) { request.socket.destroy(); return; }
    let state = {};
    if (request.url === "/start") running = true;
    if (request.url === "/health") state = { running, projectId: project.id, appVersion: project.recipe.version, version: ZELAVIS_VERSION };
    if (request.url === "/sign") state = { token: "from-management" };
    request.resume();
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(state));
  });
  const ingress = createServer((request, response) => response.end(request.url));
  const stop = () => Promise.all([control, ingress].filter(server => server.listening).map(server => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  })));
  t.after(async () => { await stop(); await rm(root, { recursive: true, force: true }); });
  const actions = [];
  const options = {
    socketDirectory: root, supportsLocalProjects: true,
    async execute(operation, args) {
      assert.equal(operation, HARDENED_PROJECT_OPERATION);
      actions.push(args);
      if (args.action === "probe") return { ready: true };
      if (args.action === "start") {
        control.listen(join(directory, "control"));
        ingress.listen(join(directory, "ingress"));
        await Promise.all([once(control, "listening"), once(ingress, "listening")]);
      }
      if (args.action === "stop") await stop();
      return {};
    },
  };
  const { driver, probe } = createHardenedProjectRuntime(options);
  assert.equal((await probe()).ready, true);
  await assert.rejects(driver.prepare({ ...project, isolationMode: "process" }), /only local bundled/);
  const started = await driver.start(project);
  assert.equal(started.status, "running");
  assert.equal(await fetch(started.url + "/sign").then(response => response.text()), "/sign");
  assert.equal(await driver.signGatewayAuthority(project.id, { projectId: project.id }), "from-management");
  assert.equal(await driver.signGatewayAuthority(project.id, { projectId: "another" }), undefined);
  assert.equal(actions.find(args => args.action === "start").memory, "384");
  missed = true;
  await assert.rejects(driver.status(project.id), /temporarily unknown/);
  assert.equal(await fetch(started.url + "/still-serving").then(response => response.text()), "/still-serving");
  missed = false;
  await driver.detach();
  const retainedProxyPort = async () => Number(new URL(started.url).port);
  const { driver: successor } = createHardenedProjectRuntime({ ...options, retainedProxyPort });
  t.after(() => successor.detach());
  assert.deepEqual(await successor.status(project.id), started);
  assert.equal(await fetch(started.url + "/after-handover").then(response => response.text()), "/after-handover");
  assert.equal(actions.filter(args => args.action === "start").length, 1);
  assert.equal((await successor.stop(project.id)).status, "stopped");
  assert.equal((await successor.status(project.id)).status, "stopped");
});

test("Hardened Linux refuses remote placement configurations and required persistent disk quotas", async () => {
  const execute = () => assert.fail("An unsupported Project must not contact the host Agent.");
  const remote = createHardenedProjectRuntime({ execute, supportsLocalProjects: false });
  assert.equal((await remote.probe()).ready, false);
  await assert.rejects(remote.driver.prepare(project), /only local bundled/);
  const local = createHardenedProjectRuntime({ execute, supportsLocalProjects: true });
  const recipe = { ...project.recipe, isolation: { resources: { diskMiB: { limit: 200, enforcement: "required" } } } };
  await assert.rejects(local.driver.prepare({ ...project, recipe }), /disk quota/);
});

test("a hardened restart checks the locked storage and cannot initialize a missing disk", async () => {
  const calls = [];
  const { driver } = createHardenedProjectRuntime({ supportsLocalProjects: true, async execute(_, args) {
    calls.push(args.action);
    if (args.action === "stop") return {};
    throw new Error("Missing storage");
  } });
  const serving = { ...project, storageReady: true };
  await assert.rejects(driver.preflight(serving), /Missing storage/);
  await assert.rejects(driver.start(serving), /Missing storage/);
  assert.deepEqual(calls, ["check", "resume", "stop"]);
});
