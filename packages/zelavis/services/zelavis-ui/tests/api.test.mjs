import test from "node:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { decode, Projects, projects, request, requestRaw, projectConfig, uploadFile } from "../app/api.ts";
const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });
const config = { api: { basePath: "/zelavis/api/v1" }, rootPath: "/zelavis" };
test("uses runtime.status and retains pending deletion when reading projects", async () => {
  globalThis.fetch = async () => Response.json({ projects: [{ id: "new", name: "New", runtime: { status: "failed", error: "Cleanup failed" }, deletion: { status: "failed" } }] });
  const list = await Effect.runPromise(projects(config));
  assert.equal(list[0].status, "failed");
  assert.equal(list[0].error, "Cleanup failed");
  assert.deepEqual(list[0].deletion, { status: "failed" });
});
test("refuses malformed project data instead of displaying invented state", async () => {
  await assert.rejects(Effect.runPromise(decode(Projects, { projects: [{ id: "x", name: "X", runtime: {} }] })), /unexpected response/);
});
test("project APIs stay under the exact encoded project proxy", async () => {
  const calls = [];
  globalThis.fetch = async url => { calls.push(url); return Response.json(config); };
  const scoped = await Effect.runPromise(projectConfig(config, "customer/a"));
  assert.equal(calls[0], "/zelavis/api/v1/runtime/projects/customer%2Fa/proxy/zelavis/api/v1/runtime/config");
  assert.equal(scoped.api.basePath, "/zelavis/api/v1/runtime/projects/customer%2Fa/proxy/zelavis/api/v1");
});
test("does not fetch outside the API mount", async () => {
  let fetched = false;
  globalThis.fetch = async () => { fetched = true; return Response.json({}); };
  await assert.rejects(Effect.runPromise(request("https://evil.test")), /outside the Zelavis API/);
  assert.equal(fetched, false);
});
test("returns permission errors with status and message", async () => {
  globalThis.fetch = async () => Response.json({ error: "Missing project grant" }, { status: 403 });
  await assert.rejects(Effect.runPromise(request("/zelavis/api/v1/runtime/access")), error => error.status === 403 && error.message === "Missing project grant");
});
test("interrupting a request aborts the fetch", async () => {
  let signal;
  globalThis.fetch = (_url, init) => { signal = init.signal; return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })); };
  const { Fiber } = await import("effect");
  const fiber = Effect.runFork(request("/zelavis/api/v1/runtime/access"));
  await Effect.runPromise(Fiber.interrupt(fiber));
  assert.equal(signal.aborted, true);
});
test("refuses an oversized response while streaming and cancels its reader", async () => {
  let canceled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); }, cancel() { canceled = true; } }));
  await assert.rejects(Effect.runPromise(request("/zelavis/api/v1/runtime/access")), /exceeded the dashboard limit/);
  assert.equal(canceled, true);
});

/** An API whose access token has expired: every call is refused until the session is refreshed, unless the session is over too. */
function expiredApi(rotates = true) {
  const calls = []; let live = false;
  const answer = (method, url) => {
    calls.push(`${method} ${url}`);
    if (url.endsWith("/auth/session/refresh")) { live = rotates; return [200, { kind: rotates ? "rotated" : "expired" }]; }
    return live ? [200, { ok: true }] : [401, { error: "Unauthorized", code: "access_token_expired" }];
  };
  globalThis.fetch = async (url, init) => { const [status, body] = answer(init.method, url); return Response.json(body, { status }); };
  return { calls, answer };
}
const renewal = ["GET /zelavis/api/v1/auth/session", "POST /zelavis/api/v1/auth/session/refresh"];
test("a raw API Explorer call renews an expired session and is sent again once", async () => {
  const { calls } = expiredApi();
  const answer = await Effect.runPromise(requestRaw("/zelavis/api/v1/soap", { method: "POST", body: "<a/>" }));
  assert.equal(answer.status, 200);
  assert.deepEqual(calls, ["POST /zelavis/api/v1/soap", ...renewal, "POST /zelavis/api/v1/soap"]);
});
test("a raw API Explorer call shows the refusal itself when the session is over", async () => {
  const { calls } = expiredApi(false);
  const answer = await Effect.runPromise(requestRaw("/zelavis/api/v1/soap"));
  assert.equal(answer.status, 401);
  assert.deepEqual(calls, ["GET /zelavis/api/v1/soap", ...renewal]);
});
test("a file upload renews an expired session and is sent again once", async t => {
  const upload = "PUT /zelavis/api/v1/storage/files/a.txt";
  const run = async rotates => {
    const { calls, answer } = expiredApi(rotates), sent = [];
    globalThis.XMLHttpRequest = class {
      upload = {}; readyState = 0;
      open(method, url) { this.method = method; this.url = url; }
      setRequestHeader() {}
      send(file) { sent.push(file); queueMicrotask(() => { const [status, body] = answer(this.method, this.url); this.readyState = 4; this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }); }
      abort() {}
    };
    const file = new File(["x"], "a.txt");
    const result = await Effect.runPromise(Effect.result(uploadFile("/zelavis/api/v1", "a.txt", file, () => {})));
    assert.ok(sent.every(value => value === file));
    return { calls, result };
  };
  t.after(() => { delete globalThis.XMLHttpRequest; });
  const renewed = await run(true);
  assert.deepEqual(renewed.result.success, { ok: true });
  assert.deepEqual(renewed.calls, [upload, ...renewal, upload]);
  const over = await run(false);
  assert.equal(over.result.failure.code, "not_signed_in");
  assert.deepEqual(over.calls, [upload, ...renewal]);
});
