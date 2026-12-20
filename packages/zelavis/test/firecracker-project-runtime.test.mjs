import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import test from "node:test";
import { createFirecrackerProjectRuntime } from "../dist/adapters/firecracker/_firecracker-project-runtime.js";
import { ZELAVIS_VERSION } from "../dist/version.js";

const project = {
  id: "tenant-app", name: "Tenant App", kind: "zelavis", runtimeKind: "native", isolationMode: "microvm",
  engineVersion: ZELAVIS_VERSION,
  recipe: { name: "@zelavis/app", title: "Zelavis App", specifier: "@zelavis/app", version: "1.0.0", runtimeKinds: ["native"] },
};

async function fixture(t) {
  const stateDirectory = await mkdtemp("/tmp/zv-fc-");
  const jail = `p-${createHash("sha256").update(project.id).digest("hex").slice(0, 24)}`;
  const path = join(stateDirectory, "jails", "firecracker", jail, "root", "sock", "guest.sock");
  await mkdir(dirname(path), { recursive: true });
  const calls = [];
  let version = ZELAVIS_VERSION;
  let running = false;
  let checksum;
  const control = httpServer(async (req, res) => {
    let response = {};
    if (req.url === "/health") response = { projectId: project.id, running, version, appVersion: project.recipe.version, migrationVersion: 1 };
    else {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      calls.push([req.url, body]);
      if (req.url === "/start") running = true;
      if (req.url === "/stop") running = false;
      if (req.url === "/sign") response = { token: "only-from-control-port" };
      if (req.url === "/migration/import") { checksum = body.checksum; response = { checksum }; }
      if (req.url === "/migration/verify") response = { checksum };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(response));
  });
  const ingress = httpServer((req, res) => {
    if (req.url === "/zelavis/api/v1/runtime/config") {
      res.setHeader("content-type", "application/json");
      return res.end("{}");
    }
    return res.end(`guest app ${req.url}`);
  });
  const sockets = new Set();
  const listener = createServer(socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let pending = "";
    const handshake = chunk => {
      pending += chunk;
      if (!pending.includes("\n")) return;
      socket.off("data", handshake);
      const service = pending === "CONNECT 1024\n" ? control : pending === "CONNECT 1025\n" ? ingress : undefined;
      if (!service) { socket.destroy(); return; }
      socket.write("OK ");
      setImmediate(() => {
        socket.write("1073741824\n");
        service.emit("connection", socket);
      });
    };
    socket.on("data", handshake);
  });
  async function stop() {
    for (const socket of sockets) socket.destroy();
    if (listener.listening) await new Promise(resolve => listener.close(resolve));
    running = false;
  }
  t.after(async () => { await stop(); await rm(stateDirectory, { recursive: true, force: true }); });
  const projectsDirectory = join(stateDirectory, "projects");
  const { driver, qualification, migration } = createFirecrackerProjectRuntime({ stateDirectory, projectsDirectory, bundledAppVersion: project.recipe.version, async execute(operation, args) {
    assert.equal(operation, "zelavis.firecracker-project");
    calls.push([args.action, args]);
    if (args.action === "probe") return { ready: true, version: args.release, appVersion: project.recipe.version };
    if (args.action === "start" && !listener.listening) { listener.listen(path); await once(listener, "listening"); }
    if (args.action === "stop" || args.action === "discard") await stop();
    return {};
  } });
  return { driver, qualification, migration, projectsDirectory, calls, setVersion: value => { version = value; } };
}

test("Firecracker boots the locked guest and proxies Project ingress separately from management", async t => {
  const { driver, qualification, calls } = await fixture(t);
  assert.equal(qualification.supports(project.recipe), true);
  assert.equal(qualification.supports({ ...project.recipe, name: "acme/other" }), false);
  await driver.prepare(project, project.recipe);
  const first = await driver.start(project);
  assert.equal(first.status, "running");
  assert.equal((await driver.status(project.id)).url, first.url);
  assert.equal(await fetch(`${first.url}/sign`).then(response => response.text()), "guest app /sign");
  assert.equal(await driver.signGatewayAuthority(project.id, { projectId: project.id }), "only-from-control-port");
  assert.equal(calls.find(([event]) => event === "/start")[1].isolationMode, "microvm");
  await driver.destroy(project.id);
  assert.equal((await driver.status(project.id)).status, "stopped");
  assert.deepEqual(calls.map(([event]) => event), ["probe", "check", "start", "/start", "/sign", "/stop", "stop", "destroy"]);
});

test("Firecracker transfers data into a reserved guest and verifies it after reboot before starting the App", async t => {
  const { migration, projectsDirectory, calls } = await fixture(t);
  const runtime = join(projectsDirectory, project.id, ".zelavis", "runtime");
  await mkdir(runtime, { recursive: true });
  await writeFile(join(runtime, "zelavis.sqlite"), "snapshot data");
  const candidate = await migration.candidate({ ...project, isolationMode: "process" });
  const attempt = "a".repeat(32);
  await migration.prepare(candidate, attempt);
  assert.deepEqual(calls.map(([event]) => event), ["probe", "start"]);
  const ready = await migration.transfer(candidate, attempt);
  assert.equal(ready.status, "running");
  await migration.discard(candidate, attempt);
  assert.deepEqual(calls.map(([event]) => event), ["probe", "start", "/migration/import", "stop", "start", "/migration/verify", "/start", "discard"]);
  assert.deepEqual(calls.filter(([event]) => ["start", "/migration/import", "/migration/verify", "discard"].includes(event))
    .map(([, args]) => args.attempt), Array(5).fill(attempt));
});

test("Firecracker refuses the wrong guest release and stops the incomplete VM", async t => {
  const { driver, setVersion, calls } = await fixture(t);
  setVersion("0.0.0");
  await assert.rejects(driver.start(project), /differs from the Project's lock/);
  assert.deepEqual(calls.map(([event]) => event), ["probe", "start", "/stop", "stop"]);
  const unavailable = createFirecrackerProjectRuntime({}).driver;
  await assert.rejects(unavailable.start(project), /qualification is unavailable/);
});

test("Firecracker admission refreshes the Agent profile and preflight distinguishes first use from recovery", async () => {
  let available = true;
  const calls = [];
  const { qualification, driver } = createFirecrackerProjectRuntime({
    bundledAppVersion: project.recipe.version,
    async execute(_, args) {
      calls.push(args.action);
      if (args.action === "probe") return { ready: available, version: args.release, appVersion: project.recipe.version };
      if (args.action === "verify" || args.action === "resume") throw new Error("Missing guest disk");
      return {};
    },
  });
  assert.equal((await qualification.probe()).ready, true);
  available = false;
  assert.equal((await qualification.probe()).ready, false);
  available = true;
  await qualification.probe();
  await driver.preflight(project);
  const established = { ...project, storageReady: true };
  await assert.rejects(driver.preflight(established), /Missing guest disk/);
  await assert.rejects(driver.start(established), /Missing guest disk/);
  assert.deepEqual(calls, ["probe", "probe", "probe", "probe", "check", "probe", "verify", "resume", "stop"]);
});
