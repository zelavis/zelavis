import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { Effect, Exit, Scope } from "effect";
import { createNodePlatformHost } from "../dist/adapters/runtime/_node-platform-host.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { selectNodeInstallationRuntime } from "../dist/adapters/runtime/_node-runtime-selection.js";
import { requestNodeRuntimeControl } from "../dist/adapters/runtime/_node-runtime-control.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { ZELAVIS_VERSION } from "../dist/version.js";
import { buildZip } from "./fixtures/build-zip.mjs";

const old = { version: "1.0.0", digest: `sha256:${"a".repeat(64)}` };
const next = { version: "2.0.0", digest: `sha256:${"b".repeat(64)}` };
const bootstrapToken = "platform-host-ownership-first-owner-token";
const worker = fileURLToPath(new URL("../dist/adapters/_node-runtime-worker.js", import.meta.url));
const module = fileURLToPath(new URL("../dist/adapters/_node-platform-engine.js", import.meta.url));

test("ordinary Platform startup remains ready when a desired-running Project cannot be restored", { timeout: 20_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "zv-platform-failed-"));
  const scope = Scope.makeUnsafe(), logs = [];
  try {
    const store = createLocalSqliteSystemStore({ filename: join(directory, "system", "zelavis.sqlite") });
    const now = new Date().toISOString();
    await store.set("projects", "broken", { id: "broken", name: "Broken", kind: "zelavis", runtimeKind: "native",
      engineVersion: "0.0.1",
      desiredState: "running", runtime: { driver: "native", status: "running", url: "http://127.0.0.1:1" }, createdAt: now, updatedAt: now });
    await store.close();
    const host = await Effect.runPromise(createNodePlatformHost({ dataDirectory: directory, host: "127.0.0.1", initial: old,
      environment: { ZELAVIS_BOOTSTRAP_TOKEN: bootstrapToken }, startupTimeoutMs: 10_000,
      output: (stream, line) => logs.push({ stream, line }),
      resolve: (_release, configuration, environment) => Effect.succeed({ executable: process.execPath, worker, module, cwd: directory, configuration, environment }),
    }).pipe(Effect.provideService(Scope.Scope, scope)));
    const port = await Effect.runPromise(host.listen({ host: "127.0.0.1", port: 0 }));
    const anonymous = createZelavisClient({ baseUrl: `http://127.0.0.1:${port}` });
    const status = await anonymous.json("/auth/bootstrap");
    assert.equal(status.required, true, "dashboard bootstrap is available despite failed fleet restoration");
    assert.equal(host.snapshot().requiresRecovery, false);
  } catch (error) { console.error(JSON.stringify(logs)); throw error; }
  finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await rm(directory, { recursive: true, force: true }); }
});

test("Agent conversion keeps the dashboard, authentication, Project status and repair diagnostics available", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "zv-platform-conversion-"));
  const scope = Scope.makeUnsafe(), logs = [];
  try {
    const host = await Effect.runPromise(createNodePlatformHost({ dataDirectory: directory, host: "127.0.0.1", initial: old,
      environment: { ZELAVIS_BOOTSTRAP_TOKEN: bootstrapToken }, startupTimeoutMs: 10_000,
      output: (stream, line) => logs.push({ stream, line }),
      resolve: (_release, configuration, environment) => Effect.succeed({ executable: process.execPath, worker, module, cwd: directory, configuration, environment }),
    }).pipe(Effect.provideService(Scope.Scope, scope)));
    const port = await Effect.runPromise(host.listen({ host: "127.0.0.1", port: 0 }));
    const url = `http://127.0.0.1:${port}`, anonymous = createZelavisClient({ baseUrl: url });
    await anonymous.json("/auth/bootstrap", { method: "POST", body: { bootstrapToken, username: "owner", password: "correct horse battery staple" } });
    const { tokens: session } = await anonymous.auth.usernamePassword.signIn({ username: "owner", password: "correct horse battery staple" });
    const generation = host.snapshot().generation;
    const nonce = randomUUID();
    const command = action => Effect.runPromise(requestNodeRuntimeControl(join(directory, "agent-update.sock"),
      { action, nonce, release: ZELAVIS_VERSION, generation }));
    assert.equal((await command("prepare")).phase, "held");
    for (const path of ["/zelavis/", "/zelavis/api/v1/runtime/access", "/zelavis/api/v1/runtime/projects",
      "/zelavis/api/v1/runtime/logs", "/zelavis/api/v1/runtime/debug/projects/missing"]) {
      const response = await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(2000) });
      assert.notEqual(response.status, 503, `${path} must remain available during conversion`);
      await response.arrayBuffer();
    }
    const signedIn = await anonymous.auth.usernamePassword.signIn({ username: "owner", password: "correct horse battery staple" });
    assert.ok(signedIn.tokens.accessToken);
    assert.equal((await command("status")).phase, "held", "management access does not release workload admission");
  } catch (error) { console.error(JSON.stringify(logs.slice(-20))); throw error; }
  finally { await Effect.runPromise(Scope.close(scope, Exit.void)); await rm(directory, { recursive: true, force: true }); }
});

const dropSelectionReply = async (endpoint, realEndpoint) => {
  await rename(endpoint, realEndpoint);
  let dropped = false;
  const relay = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const selecting = JSON.parse(body).action === "select";
    const forwarded = request({
      socketPath: realEndpoint, method: incoming.method, path: incoming.url, headers: incoming.headers, agent: false,
    }, (response) => {
      if (selecting) return response.resume();
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    forwarded.once("error", (error) => { if (!selecting) outgoing.destroy(error); });
    forwarded.end(body, () => {
      if (!selecting) return;
      dropped = true;
      outgoing.destroy();
    });
  });
  relay.listen(endpoint);
  await once(relay, "listening");
  return {
    dropped: () => dropped,
    close: async () => {
      const closed = once(relay, "close");
      relay.close();
      relay.closeAllConnections();
      await closed;
      await rename(realEndpoint, endpoint);
    },
  };
};

for (const [failedActivation, lostReply] of [[false, false], [true, false], [false, true]]) test(
  `Platform ${failedActivation ? "rollback" : lostReply ? "handover after a dropped selection reply" : "handover"} preserves the running App, Fabric custody and public preview socket`,
  { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "zv-platform-host-"));
  const scope = Scope.makeUnsafe(), logs = [];
  let relay;
  try {
    const prefix = join(directory, "installation");
    for (const release of [old, next]) await mkdir(join(prefix, "releases", release.version), { recursive: true });
    await symlink(join(prefix, "releases", old.version), join(prefix, "current"));
    await writeFile(join(prefix, "installation.json"), JSON.stringify({ schemaVersion: 3, role: "platform", port: 3000, edge: false, mode: "user", source: "release", instance: "default", installedBy: "cli", version: old.version, prefix, configDirectory: join(prefix, "config"), dataDirectory: directory, commandPath: join(prefix, "bin", "zelavis"), ownsUser: false, ownsGroup: false }));
    await writeFile(join(prefix, "runtime.json"), JSON.stringify({ schemaVersion: 1, instance: "default", prefix, dataDirectory: directory, version: old.version }));
    const host = await Effect.runPromise(createNodePlatformHost({ dataDirectory: directory, host: "127.0.0.1", initial: old,
      select: version => Effect.succeed(version === old.version ? old : next),
      environment: { ZELAVIS_BOOTSTRAP_TOKEN: bootstrapToken }, startupTimeoutMs: 15_000,
      resolve: (release, configuration, environment) => Effect.succeed({ executable: process.execPath, worker,
        module: failedActivation && release.version === next.version ? fileURLToPath(new URL("./fixtures/handover-engine.mjs", import.meta.url)) : module,
        cwd: directory, configuration: failedActivation && release.version === next.version ? { ...configuration, directory, version: release.version, activationFailure: true } : configuration, environment }),
      output: (stream, line) => logs.push({ stream, line }),
    }).pipe(Effect.provideService(Scope.Scope, scope)));
    const port = await Effect.runPromise(host.listen({ host: "127.0.0.1", port: 0 }));
    const url = `http://127.0.0.1:${port}`;
    const anonymous = createZelavisClient({ baseUrl: url });
    await anonymous.json("/auth/bootstrap", { method: "POST", body: { bootstrapToken, username: "owner", password: "correct horse battery staple" } });
    const { tokens: session } = await anonymous.auth.usernamePassword.signIn({ username: "owner", password: "correct horse battery staple" });
    const owner = createZelavisClient({ baseUrl: url, headers: { authorization: `Bearer ${session.accessToken}` } });
    await owner.projects.create({ id: "one", name: "One", start: false });
    const frontend = join(directory, "projects", "one", ".zelavis", "services", "site");
    await mkdir(join(frontend, "dist"), { recursive: true });
    await writeFile(join(frontend, "package.json"), JSON.stringify({ name: "@test/site", version: "1.0.0", zelavis: { kind: "frontend", frontend: { runtime: "static", bundle: "dist" } } }));
    await writeFile(join(frontend, "dist", "index.html"), "<h1>Persistent App site</h1>");
    const app = await owner.projects.start("one");
    assert.equal(app.runtime.status, "running", JSON.stringify(logs));
    assert.equal(app.preview?.status, "ready", JSON.stringify(app));
    const preview = `http://127.0.0.1:${app.preview.port}`;
    const first = await fetch(preview); const body = await first.text();
    assert.equal(first.status, 200, body);
    await owner.projects.setRegistrationSettings("one", { enabled: true, expectedRevision: 0 });
    const auth = `${preview}/zelavis/api/v1/auth`;
    const signup = await fetch(`${auth}/username-password/sign-up`, { method: "POST",
      headers: { origin: preview, "x-forwarded-proto": "https", "content-type": "application/json" },
      body: JSON.stringify({ username: "public-user", password: "correct horse battery staple" }),
    });
    assert.equal(signup.status, 200, await signup.clone().text());
    const appUser = (await signup.json()).userId;
    assert.match(signup.headers.get("set-cookie"), /^zelavis_app_[a-f0-9]{24}=/);
    assert.doesNotMatch(signup.headers.get("set-cookie"), /Secure/);
    const cookie = signup.headers.get("set-cookie").split(";", 1)[0];
    const records = await readdir(join(directory, "projects", ".agent-processes"));
    const pids = await Promise.all(records.map(name => readFile(join(directory, "projects", ".agent-processes", name), "utf8").then(JSON.parse)));
    const appPid = pids.find(record => record.workloadId === "one")?.pid;
    assert.ok(appPid, JSON.stringify(pids));
    const traffic = Promise.all(Array.from({ length: 40 }, async () => {
      const response = await fetch(preview).catch(error => { throw new Error("PREVIEW TRAFFIC", { cause: error }); }); assert.equal(response.status, 200); assert.equal(await response.text(), body);
    }));
    if (lostReply) relay = await dropSelectionReply(host.endpoint, join(directory, "r.sock"));
    const selection = selectNodeInstallationRuntime({ prefix, instance: "default", dataDirectory: directory, version: next.version });
    const [selected, served] = await Promise.allSettled([Effect.runPromise(selection), traffic]);
    assert.equal(served.status, "fulfilled", String(served.reason));
    if (lostReply) assert.equal(relay.dropped(), true);
    if (failedActivation) { assert.equal(selected.status, "rejected"); assert.match(String(selected.reason.message), /Runtime handover failed/); }
    else assert.equal(selected.status, "fulfilled", String(selected.reason?.message));
    assert.equal(JSON.parse(await readFile(join(prefix, "installation.json"), "utf8")).version, failedActivation ? old.version : next.version);
    assert.equal(JSON.parse(await readFile(join(prefix, "runtime.json"), "utf8")).version, failedActivation ? old.version : next.version);
    await traffic;
    const after = await owner.projects.get("one").catch(error => { throw new Error("AFTER PROJECT READ", { cause: error }); });
    assert.equal(after.runtime.status, "running", JSON.stringify(logs));
    assert.equal(after.runtime.url, app.runtime.url);
    assert.equal(after.preview.port, app.preview.port);
    const appSession = await fetch(`${auth}/session`, { headers: { cookie } });
    assert.equal(appSession.status, 200);
    assert.equal((await appSession.json()).account.id, appUser);
    assert.equal((await fetch(`${auth}/accounts`, { headers: { cookie } })).status, 404);
    assert.equal((await owner.json("/runtime/access")).mode, "owner");
    process.kill(appPid, 0);
    const remaining = await readdir(join(directory, "projects", ".agent-processes"));
    const adopted = await Promise.all(remaining.map(name => readFile(join(directory, "projects", ".agent-processes", name), "utf8").then(JSON.parse)));
    assert.equal(adopted.find(record => record.workloadId === "one")?.pid, appPid);
    assert.equal((await Effect.runPromise(requestNodeRuntimeControl(host.endpoint, { action: "status" }))).release.version, failedActivation ? old.version : next.version);
    assert.equal((await fetch(`${url}/`, { headers: { "x-zelavis-runtime-preview": "one", "x-zelavis-runtime-preview-key": "forged" }, redirect: "manual" })).status, 307);
  } catch (error) { console.error(JSON.stringify(logs.filter(entry => entry.stream === "stderr"), null, 2)); throw error; } finally {
    await relay?.close();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await rm(directory, { recursive: true, force: true });
  }
});

test("a hosted frontend carries WebSockets on its preview and keeps its process through a Platform handover", { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "zv-platform-frontend-"));
  const scope = Scope.makeUnsafe(), logs = [];
  try {
    const prefix = join(directory, "installation");
    for (const release of [old, next]) await mkdir(join(prefix, "releases", release.version), { recursive: true });
    await symlink(join(prefix, "releases", old.version), join(prefix, "current"));
    await writeFile(join(prefix, "installation.json"), JSON.stringify({ schemaVersion: 3, role: "platform", port: 3000, edge: false, mode: "user", source: "release", instance: "default", installedBy: "cli", version: old.version, prefix, configDirectory: join(prefix, "config"), dataDirectory: directory, commandPath: join(prefix, "bin", "zelavis"), ownsUser: false, ownsGroup: false }));
    await writeFile(join(prefix, "runtime.json"), JSON.stringify({ schemaVersion: 1, instance: "default", prefix, dataDirectory: directory, version: old.version }));
    const manifest = JSON.stringify({ name: "@test/live-site", version: "1.0.0", type: "module", exports: "./server.js",
      zelavis: { kind: "frontend", frontend: { runtime: "server", start: ["node", "server.js"] } } });
    // Pages answer the process id; a WebSocket handshake gets it in one text frame.
    const server = `import { createHash } from "node:crypto";
import { createServer } from "node:http";
const pid = Buffer.from(String(process.pid));
createServer((_, response) => response.end(pid)).on("upgrade", (request, socket) => {
  const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  // The visitor only ever sends its close frame; an unanswered one would hold the handover until its drain deadline.
  socket.on("error", () => {}).on("data", () => socket.end(Buffer.from([0x88, 0])));
  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n");
  socket.write(Buffer.concat([Buffer.from([0x81, pid.length]), pid]));
}).listen(Number(process.env.PORT), "127.0.0.1");
`;
    const host = await Effect.runPromise(createNodePlatformHost({ dataDirectory: directory, host: "127.0.0.1", initial: old,
      select: version => Effect.succeed(version === old.version ? old : next),
      environment: { ZELAVIS_BOOTSTRAP_TOKEN: bootstrapToken }, startupTimeoutMs: 15_000,
      resolve: (_release, configuration, environment) => Effect.succeed({ executable: process.execPath, worker, module, cwd: directory, configuration, environment }),
      output: (stream, line) => logs.push({ stream, line }),
    }).pipe(Effect.provideService(Scope.Scope, scope)));
    const port = await Effect.runPromise(host.listen({ host: "127.0.0.1", port: 0 }));
    const url = `http://127.0.0.1:${port}`, anonymous = createZelavisClient({ baseUrl: url });
    await anonymous.json("/auth/bootstrap", { method: "POST", body: { bootstrapToken, username: "owner", password: "correct horse battery staple" } });
    const { tokens: session } = await anonymous.auth.usernamePassword.signIn({ username: "owner", password: "correct horse battery staple" });
    const authorization = `Bearer ${session.accessToken}`;
    const owner = createZelavisClient({ baseUrl: url, headers: { authorization } });
    const upload = (name, bytes) => {
      const body = new FormData();
      body.set("file", new Blob([bytes]), name);
      body.set("status", "installed");
      return fetch(`${url}/zelavis/api/v1/runtime/services`, { method: "POST", body, headers: { authorization } });
    };
    const refused = await upload("site.tgz", Buffer.from("not a zip"));
    assert.deepEqual([refused.status, await refused.json()], [400, { error: "Service package uploads must be ZIP archives." }]);
    const uploaded = await upload("site.zip", await buildZip({ "package.json": manifest, "server.js": server }));
    assert.equal(uploaded.status, 201, await uploaded.text());
    const project = await owner.projects.create({ id: "live", name: "Live", recipeName: "@test/live-site", start: true });
    const served = await owner.projects.get("live");
    assert.equal(served.preview?.status, "ready", JSON.stringify(project));
    const address = `127.0.0.1:${served.preview.port}`;
    const greeting = () => new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${address}/party`);
      socket.addEventListener("message", ({ data }) => { resolve(String(data)); socket.close(); });
      socket.addEventListener("error", () => reject(new Error("the preview refused the WebSocket")));
    });
    const pid = await (await fetch(`http://${address}/`)).text();
    assert.equal(await greeting(), pid);

    await Effect.runPromise(selectNodeInstallationRuntime({ prefix, instance: "default", dataDirectory: directory, version: next.version }));
    const after = await owner.projects.get("live");
    assert.equal(after.runtime.status, "running", JSON.stringify(after.runtime));
    assert.equal(after.runtime.url, served.runtime.url);
    assert.equal(await (await fetch(`http://${address}/`)).text(), pid, "the same process still serves");
    assert.equal(await greeting(), pid);
  } catch (error) { console.error(JSON.stringify(logs.filter(entry => entry.stream === "stderr").slice(-20), null, 2)); throw error; } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await rm(directory, { recursive: true, force: true });
  }
});
