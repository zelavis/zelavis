import test from "node:test";
import assert from "node:assert/strict";
import { Effect, Deferred } from "effect";
import { installServiceBroker } from "../app/service-pages.ts";
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
function fixture(reply) {
  const messages = new Map(), frameEvents = new Map();
  const source = { postMessage: reply };
  const owner = { addEventListener: (name, callback) => messages.set(name, callback), removeEventListener: name => messages.delete(name) };
  const frame = { isConnected: true, contentWindow: source, ownerDocument: { defaultView: owner }, addEventListener: (name, callback) => frameEvents.set(name, callback), removeEventListener: name => frameEvents.delete(name), insertAdjacentElement() {} };
  return { frame, source, messages, frameEvents, send: (data, from = source) => messages.get("message")?.({ source: from, origin: "null", data: { zelavis: "service-page-request", ...data } }) };
}
const grant = { serviceName: "fixture", apiPath: "/zelavis/api/v1/plugins/fixture" };
test("the source window is authenticated before performing any namespace request", async () => {
  const paths = [];
  globalThis.fetch = async path => { paths.push(path); return Response.json({ safe: true }); };
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const response = yield* Deferred.make();
    const host = fixture(value => { if (value.id === "valid") Effect.runSync(Deferred.succeed(response, value)); });
    yield* installServiceBroker(host.frame, grant);
    host.send({ id: "spoof", path: "/read" }, {});
    assert.deepEqual(paths, []);
    host.send({ id: "unsupported", path: "/read", method: 42 });
    assert.deepEqual(paths, []);
    host.send({ id: "valid", path: "/read" });
    const value = yield* Deferred.await(response).pipe(Effect.timeout("1 second"));
    assert.equal(value.ok, true); assert.deepEqual(value.body, { safe: true });
    assert.deepEqual(paths, [grant.apiPath + "/read"]);
  })));
});
test("closing a page scope aborts pending work and removes its broker listener", async () => {
  let signal, host;
  globalThis.fetch = (_path, options) => { signal = options.signal; return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })); };
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    host = fixture(() => {});
    yield* installServiceBroker(host.frame, grant);
    host.send({ id: "pending", path: "/slow" });
    assert.ok(signal);
  })));
  assert.equal(signal.aborted, true); assert.equal(host.messages.size, 0); assert.equal(host.frameEvents.size, 0);
});

test("the broker offers only safe URLs returned by opted-in successful POSTs to the owning service", async () => {
  const offered = [], calls = [];
  let cleared = 0;
  globalThis.fetch = async path => {
    calls.push(path);
    if (path.endsWith("/unsafe")) return Response.json({ url: "javascript:alert(1)" });
    if (path.endsWith("/failed")) return Response.json({ url: "https://billing.example/path" }, { status: 400 });
    return Response.json({ url: "https://billing.example/path" });
  };
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    let answer;
    const host = fixture(value => Effect.runSync(Deferred.succeed(answer, value)));
    yield* installServiceBroker(host.frame, grant, {
      offer: url => offered.push(url.href), clear: () => { cleared++; },
    });
    host.send({ id: "spoof", path: "checkout", method: "POST", offerExternalLink: true }, {});
    assert.deepEqual(calls, []);
    for (const [path, method, offerExternalLink] of [
      ["unsafe", "POST", true], ["failed", "POST", true], ["direct", "GET", true],
      ["not-requested", "POST", false], ["checkout", "POST", true],
    ]) {
      answer = yield* Deferred.make();
      host.send({ id: path, path, method, offerExternalLink });
      yield* Deferred.await(answer).pipe(Effect.timeout("1 second"));
    }
    assert.deepEqual(offered, ["https://billing.example/path"]);
  })));
  assert.equal(cleared, 1);
});

test("a service page's call renews an expired session, and gets the refusal itself when the session is over", async () => {
  for (const rotates of [true, false]) {
    const calls = []; let live = false;
    globalThis.fetch = async (path, init) => {
      calls.push(`${init.method} ${path}`);
      if (path.endsWith("/auth/session/refresh")) { live = rotates; return Response.json({ kind: rotates ? "rotated" : "expired" }); }
      return live ? Response.json({ saved: true }) : Response.json({ error: "Unauthorized", code: "access_token_expired" }, { status: 401 });
    };
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const response = yield* Deferred.make();
      const host = fixture(value => Effect.runSync(Deferred.succeed(response, value)));
      yield* installServiceBroker(host.frame, grant);
      host.send({ id: "save", path: "/save", method: "POST", body: {} });
      const value = yield* Deferred.await(response).pipe(Effect.timeout("1 second"));
      assert.equal(value.status, rotates ? 200 : 401);
      const save = `POST ${grant.apiPath}/save`;
      assert.deepEqual(calls, [save, "GET /zelavis/api/v1/auth/session", "POST /zelavis/api/v1/auth/session/refresh", ...(rotates ? [save] : [])]);
    })));
  }
});
