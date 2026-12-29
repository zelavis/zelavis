import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";

import { Effect } from "effect";
import { createNodeConnectionUpgrade } from "../dist/adapters/network/_node-connection-upgrade.js";
import { createNodeEdgePreviewHost } from "../dist/adapters/network/_node-edge-previews.js";
import { fetchNodeSite } from "../dist/adapters/network/_node-site-fetch.js";
import { createNodeHttpServer } from "../dist/adapters/network/node-http.js";
import { createNodeRuntimeIngress } from "../dist/adapters/runtime/_node-runtime-ingress.js";
import { requestConnectionUpgrade } from "../dist/core/runtime/connection-upgrade.js";
import { toResponse } from "../dist/core/runtime/request-dispatcher.js";
import { createInMemoryDomainBindingStore, zelavis } from "../dist/index.js";
import { forwardProjectSiteRequest } from "../dist/platform/public-domain-forwarder.js";
import { closeNodeServer } from "../dist/runtimes/node.js";
import { createMemorySystemStore } from "../dist/system-store.js";

const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};

/** One unfragmented text or close frame, as short as these tests need (under 126 bytes). */
const frame = (opcode, payload) => Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);

/** A hosted application: pages over HTTP, and a WebSocket at /party that greets, then echoes. */
async function startApplication({ onUpgrade, staysHalfOpen = false } = {}) {
  const handshakes = [], sockets = new Set();
  const server = createServer((request, response) => {
    if (request.headers.upgrade) handshakes.push(request.headers);
    response.end(`page ${request.url}`);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("error", () => {}); socket.once("close", () => sockets.delete(socket)); });
  server.on("upgrade", (request, socket, head) => {
    handshakes.push(request.headers);
    if (onUpgrade?.(request, socket)) return;
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    // The greeting travels in the same write as the handshake, so it reaches the proxy as its `head`.
    socket.write(Buffer.concat([
      Buffer.from(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: planted=1\r\nX-Internal: secret\r\n\r\n`),
      frame(1, Buffer.from("hello")),
    ]));
    const read = (data) => {
      for (let at = 0; at + 6 <= data.length;) {
        const opcode = data[at] & 0x0f, length = data[at + 1] & 0x7f, mask = data.subarray(at + 2, at + 6);
        const payload = Buffer.from(data.subarray(at + 6, at + 6 + length)).map((byte, i) => byte ^ mask[i % 4]);
        if (opcode === 8) { socket.end(frame(8, payload)); return; }
        socket.write(frame(1, payload));
        at += 6 + length;
      }
    };
    if (head.length) read(head);
    socket.on("data", read);
    // As WebSocket libraries do. An application that forgets is covered by its own test.
    if (!staysHalfOpen) socket.on("end", () => socket.end());
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`, handshakes, sockets,
    close: async () => { for (const socket of sockets) socket.destroy(); server.close(); await once(server, "close"); },
  };
}

const project = (application, overrides = {}) => ({ id: "game", kind: "app", runtime: { status: "running", url: application.url }, ...overrides });
const forwardTo = (record) => async (request) => toResponse(await forwardProjectSiteRequest(
  { projects: { listOwned: async () => [] }, project: record, fetchSite: fetchNodeSite }, request));

/** Sends one raw handshake and answers everything received until the peer closes or `until` appears. */
function rawHandshake(port, { path = "/party", host = "127.0.0.1", headers = [], until, method = "GET", upgrade = "websocket" } = {}) {
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = connect(port, "127.0.0.1", () => socket.write([
      `${method} ${path} HTTP/1.1`, `Host: ${host}`, "Connection: Upgrade", `Upgrade: ${upgrade}`,
      "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...headers, "", "",
    ].join("\r\n")));
    socket.setTimeout(5_000, () => { socket.destroy(); reject(new Error(`no complete answer: ${received}`)); });
    socket.on("data", (chunk) => { received += chunk.toString("latin1"); if (until && received.includes(until)) { socket.destroy(); resolve(received); } });
    socket.on("close", () => resolve(received));
    socket.on("error", reject);
  });
}

function openSocket(url) {
  const socket = new WebSocket(url), messages = [], waiting = [];
  socket.addEventListener("message", ({ data }) => { const next = waiting.shift(); if (next) next(data); else messages.push(data); });
  return {
    socket,
    closed: new Promise((resolve) => socket.addEventListener("close", resolve, { once: true })),
    next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise((resolve, reject) => {
      waiting.push(resolve);
      socket.addEventListener("close", () => reject(new Error("closed before a message")), { once: true });
    }),
  };
}

test("a preview carries a WebSocket both ways and still serves pages", async () => {
  const application = await startApplication();
  const listener = await createNodeEdgePreviewHost("127.0.0.1").open({ projectId: "game", port: 0, fetch: forwardTo(project(application)) });
  try {
    const client = openSocket(`ws://127.0.0.1:${listener.port}/party?room=1`);
    assert.equal(await client.next(), "hello");
    for (const text of ["one", "two"]) { client.socket.send(text); assert.equal(await client.next(), text); }
    assert.equal(await (await fetch(`http://127.0.0.1:${listener.port}/page`)).text(), "page /page");
    client.socket.close(1000);
    assert.equal((await client.closed).code, 1000);
  } finally { await listener.close(); await application.close(); }
});

test("a handshake follows the same header policy as a page", async () => {
  const application = await startApplication();
  const listener = await createNodeEdgePreviewHost("127.0.0.1").open({ projectId: "game", port: 0, fetch: forwardTo(project(application)) });
  try {
    const answer = await rawHandshake(listener.port, { until: "hello", headers: [
      "Cookie: zelavis_access=platform; mine=1", "Authorization: Bearer platform", "X-Zelavis-Authority: forged",
      "Origin: http://127.0.0.1", "Sec-WebSocket-Protocol: game.v1",
    ] });
    const [seen] = application.handshakes;
    assert.equal(seen.cookie, "mine=1");
    assert.equal(seen.authorization, undefined);
    assert.equal(seen["x-zelavis-authority"], undefined);
    assert.equal(seen.origin, "http://127.0.0.1");
    assert.equal(seen.host, "127.0.0.1");
    assert.equal(seen["sec-websocket-protocol"], "game.v1");
    assert.match(answer, /^HTTP\/1\.1 101 /);
    assert.match(answer, /sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/i);
    assert.doesNotMatch(answer, /planted|x-internal/i);
  } finally { await listener.close(); await application.close(); }
});

test("a declined, unanswered or unreachable handshake is an ordinary response", async () => {
  const declining = await startApplication({ onUpgrade: (_request, socket) => {
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno"); return true;
  } });
  const cases = [
    [project(declining), /^HTTP\/1\.1 403 [\s\S]*\r\nno\r\n/],
    [project(declining, { runtime: { status: "stopped" } }), /^HTTP\/1\.1 503 /],
    [project({ url: "http://127.0.0.1:1" }), /^HTTP\/1\.1 500 /],
  ];
  try {
    for (const [record, expected] of cases) {
      const listener = await createNodeEdgePreviewHost("127.0.0.1").open({ projectId: "game", port: 0, fetch: forwardTo(record) });
      try { assert.match(await rawHandshake(listener.port), expected); }
      finally { await listener.close(); }
    }
  } finally { await declining.close(); }
});

test("a route that serves no WebSocket answers the handshake, and other upgrades stay ordinary requests", async () => {
  const offered = [];
  const server = createNodeHttpServer({ fetch: async (request) => {
    offered.push(requestConnectionUpgrade(request) !== undefined);
    return new Response(`answer ${await request.text()}`);
  } });
  const port = await listen(server);
  try {
    assert.match(await rawHandshake(port), /^HTTP\/1\.1 200 [\s\S]*answer /);
    assert.match(await rawHandshake(port, { upgrade: "h2c", method: "POST", headers: ["Content-Length: 0"], until: "answer" }), /^HTTP\/1\.1 200 /);
    assert.deepEqual(offered, [true, false]);
  } finally { await closeNodeServer(server); }
});

test("either side leaving ends the other, and a closing listener ends both at once", async () => {
  const application = await startApplication();
  const server = createNodeHttpServer({ fetch: forwardTo(project(application)) });
  const url = `ws://127.0.0.1:${await listen(server)}/party`;
  const settled = async (count) => { for (let i = 0; i < 200 && application.sockets.size !== count; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(application.sockets.size, count); };
  try {
    const visitorPort = new URL(url).port;
    await rawHandshake(Number(visitorPort), { until: "hello" });
    await settled(0);
    const first = openSocket(url);
    await first.next();
    for (const socket of application.sockets) socket.destroy();
    assert.equal((await first.closed).code, 1006);
    const second = openSocket(url);
    await second.next();
    const started = performance.now();
    await closeNodeServer(server);
    assert.ok(performance.now() - started < 2_000, "an open WebSocket must not hold the listener for its grace period");
    assert.equal((await second.closed).code, 1006);
    await settled(0);
  } finally { await closeNodeServer(server); await application.close(); }
});

test("a visitor that ends its side is let go even when the application never ends its own", async () => {
  const application = await startApplication({ staysHalfOpen: true });
  const server = createNodeHttpServer({ fetch: forwardTo(project(application)) });
  const port = await listen(server);
  try {
    const visitor = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    visitor.write("GET /party HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
    await once(visitor, "data");
    visitor.end();
    await once(visitor, "end", { signal: AbortSignal.timeout(5_000) });
  } finally { await closeNodeServer(server); await application.close(); }
});

test("simultaneous handshakes cannot pass the connection limit, and a closed or refused one frees its place", async () => {
  let declines = false;
  const application = await startApplication({ onUpgrade: (_request, socket) => {
    if (declines) socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return declines;
  } });
  const server = createServer(), clients = new Set();
  const handshake = async (client) => {
    const key = new Headers({ "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" });
    const answer = await createNodeConnectionUpgrade(server, client, Buffer.alloc(0), () => {}, 2)
      .connect(new URL("/party", application.url), key, AbortSignal.timeout(5_000));
    if (answer) client.destroy();
    return answer?.status ?? 101;
  };
  server.on("upgrade", (_request, client) => { clients.add(client); client.on("error", () => {}); server.emit("visitor", client); });
  const port = await listen(server);
  const visit = async () => {
    const arrived = once(server, "visitor");
    const visitor = connect(port, "127.0.0.1", () => visitor.write("GET / HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
    visitor.on("error", () => {});
    return (await arrived)[0];
  };
  const leave = async (client) => { const closed = once(client, "close"); client.destroy(); await closed; };
  try {
    const [a, b, c] = [await visit(), await visit(), await visit()];
    assert.deepEqual(await Promise.all([handshake(a), handshake(b), handshake(c)]), [101, 101, 503]);
    await leave(a);
    declines = true;
    const refused = await visit();
    assert.equal(await handshake(refused), 403);
    if (!refused.closed) await once(refused, "close");
    declines = false;
    assert.equal(await handshake(await visit()), 101);
  } finally { for (const client of clients) client.destroy(); await closeNodeServer(server); await application.close(); }
});

test("the handshake deadline never ends a joined connection", async () => {
  const application = await startApplication();
  const handshake = new AbortController();
  const server = createNodeHttpServer({ fetch: async (request) => {
    const answer = await requestConnectionUpgrade(request).connect(new URL("/party", application.url), new Headers({
      "sec-websocket-key": request.headers.get("sec-websocket-key"), "sec-websocket-version": "13" }), handshake.signal);
    return answer ?? new Response(null, { status: 204 });
  } });
  const port = await listen(server);
  try {
    const client = openSocket(`ws://127.0.0.1:${port}/`);
    assert.equal(await client.next(), "hello");
    handshake.abort(new Error("deadline"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    client.socket.send("still here");
    assert.equal(await client.next(), "still here");
    const late = await rawHandshake(port);
    assert.match(late, /^HTTP\/1\.1 500 /, "a deadline that already passed refuses the handshake");
  } finally { await closeNodeServer(server); await application.close(); }
});

test("a verified domain reaches the application's WebSocket through the ingress and a composed Platform", async () => {
  const application = await startApplication();
  const domainBindings = createInMemoryDomainBindingStore();
  const runtime = await zelavis({
    subsystems: { auth: false, database: false }, domainBindings, systemStore: createMemorySystemStore(), publicSiteFetch: fetchNodeSite,
    serviceRegistry: { catalog: [{
      service: { name: "@test/game", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } },
      source: "official", status: "installed", specifier: "@test/game",
    }] },
    projectRuntime: {
      name: "test", runtimeKinds: ["native"], capabilities: () => ({ statelessRuntimeReplicas: false }),
      prepare: () => undefined, start: () => ({ status: "running", url: application.url }),
      status: () => ({ status: "running", url: application.url }), stop: () => ({ status: "stopped" }),
      destroy: () => undefined, logs: () => [], close: () => undefined,
    },
  });
  const server = createNodeHttpServer(runtime);
  let ingress;
  try {
    await runtime.endpointGroups["platform.control-plane"].context.projects.create({ id: "game", name: "Game", recipeName: "@test/game", start: true });
    const stamp = new Date().toISOString();
    await domainBindings.put({ host: "play.example.com", projectId: "game", verificationToken: "t", verifiedAt: stamp, createdAt: stamp, updatedAt: stamp });
    const engine = `http://127.0.0.1:${await listen(server)}`;
    ingress = createNodeRuntimeIngress({ target: () => engine });
    const port = await Effect.runPromise(ingress.listen({ host: "127.0.0.1", port: 0 }));
    // Traefik calls the scheme of a WebSocket "wss"; the application is told "https", as for its pages.
    const answer = await rawHandshake(port, { host: "play.example.com", headers: ["X-Forwarded-Proto: wss"], until: "hello" });
    assert.match(answer, /^HTTP\/1\.1 101 /);
    assert.equal(application.handshakes[0].host, "play.example.com");
    assert.equal(application.handshakes[0]["x-forwarded-proto"], "https");
    // A hostname nobody verified gets the Platform's own answer, never the application's.
    assert.doesNotMatch(await rawHandshake(port, { host: "other.example.com" }), /^HTTP\/1\.1 101 /);
    assert.equal(application.handshakes.length, 1);
  } finally {
    if (ingress) await Effect.runPromise(ingress.close);
    await closeNodeServer(server);
    await runtime.close();
    await application.close();
  }
});
