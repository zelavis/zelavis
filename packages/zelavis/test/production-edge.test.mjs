import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { createMemorySystemStore, createZelavisCertificateController, createZelavisEdgeManager, createZelavisEdgeRouteStore, createTraefikEdgeAdapter, createTraefikCertificateDistributor, compileTraefikPublication } from "../dist/index.js";
import { ensureProductionEdge, productionCertificateCheck, startCertificateRenewal } from "../dist/edge/production.js";
import { startAcmeFake } from "./_acme-fake.mjs";
import { platform } from "./_runtime.mjs";

function fixture(certificateResolver) {
  const store = createMemorySystemStore(), routes = createZelavisEdgeRouteStore({ store });
  const events = [];
  let running = false;
  const invoker = { execute: async (id, args) => {
    events.push({ id, args });
    if (id === "zelavis.edge-unit-control") {
      if (args.action === "start") running = true;
      return { active: running, status: running ? "active" : "inactive" };
    }
    if (id === "zelavis.edge-validate") return { valid: true };
    if (id === "zelavis.edge-activate") return { status: "activated" };
    return {};
  } };
  const adapter = createTraefikEdgeAdapter({ invoker, routeStore: routes, drainDurationMs: 0 });
  const manager = createZelavisEdgeManager({ store, adapters: [adapter], certificates: createTraefikCertificateDistributor({ invoker, certificateResolver }), defaultAdapterId: "traefik" });
  return { store, routes, manager, events, stop: () => { running = false; } };
}

test("production ingress publishes an HTTP fallback, preserves domain routes and recovers without restarting Traefik", async () => {
  const f = fixture(), timestamp = new Date().toISOString();
  await f.routes.putHostname({ host: "example.com", scope: "platform", tlsMode: "external", createdAt: timestamp, updatedAt: timestamp });
  await f.routes.putRoute({ id: "platform:domain", scope: "platform", hostname: "example.com", pathPrefix: "/", pathMatch: "prefix",
    priority: 1, targets: [{ url: "http://127.0.0.1:3100", weight: 100 }], protocols: ["http"], createdAt: timestamp, updatedAt: timestamp });
  const ensure = () => Effect.runPromise(ensureProductionEdge({ ...f, port: 3200 }));
  await ensure();
  const publication = await f.routes.getCurrentPublication();
  assert.equal(publication.routes.length, 2);
  assert.equal(publication.routes.find(route => route.id === "platform:default").targets[0].url, "http://127.0.0.1:3200");
  const { configuration } = compileTraefikPublication(publication);
  const routers = Object.values(configuration.http.routers);
  const fallback = routers.find(router => router.rule === "PathPrefix(`/`)");
  assert.deepEqual(fallback.entryPoints, ["web"]);
  assert.equal(fallback.tls, undefined);
  for (const router of routers.filter(router => router.rule.includes("Host("))) assert.ok(router.priority > fallback.priority);
  const events = f.events.length;
  await ensure();
  assert.equal((await f.routes.getCurrentPublication()).revision, publication.revision);
  assert.ok(!f.events.slice(events).some(event => event.id === "zelavis.edge-stage"));
  f.stop(); await ensure();
  assert.ok(f.events.some(event => event.id === "zelavis.edge-unit-control" && event.args.action === "start"));
  assert.ok(!f.events.some(event => ["stop", "reload", "restart"].includes(event.args.action)));
});

test("hostname-independent routing is reserved for the Platform fallback and cannot target ingress itself", async () => {
  const f = fixture(), timestamp = new Date().toISOString();
  await assert.rejects(f.routes.putRoute({ id: "project:one", scope: "project", projectId: "one", hostname: "*", pathPrefix: "/", pathMatch: "prefix",
    priority: 1, targets: [{ url: "http://127.0.0.1:3200", weight: 100 }], protocols: ["http"], createdAt: timestamp, updatedAt: timestamp }), /reserved/);
  for (const port of [80, 443, NaN]) await assert.rejects(Effect.runPromise(ensureProductionEdge({ ...f, port })), /distinct from production ingress/);
  assert.equal((await f.routes.listRoutes()).length, 0);
});

test("named and bulk renewal refresh only the active Edge publication", async t => {
  const f = fixture(), timestamp = new Date().toISOString();
  const certificateRef = "certificate:example.com";
  const sanHostnames = ["www.example.com"];
  let bulkRenewed = [];
  const runtime = await platform(t, {
    systemStore: f.store,
    edge: f.manager,
    edgeRoutes: f.routes,
    edgeCertificates: {
      getCertificate: async ref => {
        assert.equal(ref, certificateRef);
        return { sanHostnames };
      },
      orderCertificate: async input => {
        assert.deepEqual(input.sanHostnames, sanHostnames);
        assert.equal(input.forceRenew, true);
        return { ref: certificateRef };
      },
      checkRenewals: async () => ({ checked: 1, renewed: bulkRenewed, failed: [] }),
    },
  });
  await f.routes.putHostname({ host: "example.com", scope: "platform", tlsMode: "managed", certificateRef,
    createdAt: timestamp, updatedAt: timestamp });
  await Effect.runPromise(ensureProductionEdge({ ...f, port: 3200 }));
  const active = await f.routes.getCurrentPublication();
  const afterInitial = f.events.length;
  const renew = input => runtime.send("POST", "/runtime/edge/certificates/renew", input);
  await renew({});
  bulkRenewed = ["certificate:unpublished.example.com"];
  await renew({});
  assert.equal(f.events.length, afterInitial);

  await f.routes.putRoute({ id: "platform:pending", scope: "platform", hostname: "pending.example.com", pathPrefix: "/", pathMatch: "prefix",
    priority: 1, targets: [{ url: "http://127.0.0.1:3100", weight: 100 }], protocols: ["http"], createdAt: timestamp, updatedAt: timestamp });
  assert.deepEqual((await renew({ hostname: "example.com" })).renewed, [certificateRef]);
  const stage = f.events.slice(afterInitial).find(event => event.id === "zelavis.edge-stage");
  assert.ok(stage);
  assert.equal(stage.args.generation, String(active.revision));
  assert.ok(!stage.args["config-json"].includes("pending.example.com"));

  const beforeBulk = f.events.length;
  bulkRenewed = [certificateRef];
  assert.deepEqual((await renew({})).renewed, [certificateRef]);
  assert.ok(f.events.slice(beforeBulk).some(event => event.id === "zelavis.edge-activate"));

  await f.routes.compile();
  const beforeConflict = f.events.length;
  await assert.rejects(renew({}), { status: 409, message: /newer Edge publication is pending/ });
  assert.equal(f.events.length, beforeConflict);
  assert.equal((await f.manager.getPolicy()).activePublication.revision, String(active.revision));
});

test("Platform HTTP-01 reaches the public root before and after onboarding and renewal reloads the issued key", async t => {
  const hostname = "panel.example.com", ref = "certificate:" + hostname;
  let runtime, certificates, now = Date.now();
  const f = fixture(key => certificates.resolveCertificate(key));
  const attempts = [];
  const ca = await startAcmeFake(t, { verify: async ({ identifier, token, keyAuthorization }) => {
    const path = "/.well-known/acme-challenge/" + token;
    const url = "http://" + identifier + path;
    const wrong = await runtime.fetch(new Request("http://other.example.com" + path));
    const alias = await runtime.fetch(new Request(url), { platform: { node: { request: { url: "/other/.." + path } } } });
    const answer = await runtime.fetch(new Request(url));
    attempts.push({ url, wrong: wrong.status, alias: alias.status, status: answer.status });
    return answer.status === 200 && await answer.text() === keyAuthorization;
  } });
  certificates = createZelavisCertificateController({ store: f.store, masterSecret: "test-secret", now: () => new Date(now), defaultDirectoryUrl: ca.directoryUrl });
  const api = await platform(t, { systemStore: f.store, edge: f.manager, edgeRoutes: f.routes, edgeCertificates: certificates });
  runtime = api.runtime;
  await Effect.runPromise(ensureProductionEdge({ ...f, port: 3200 }));
  const outcome = await api.client.edge.onboardHostname({ mode: "managed", hostname });
  assert.equal(outcome.status, "configured");
  assert.equal((await f.routes.getRoute("platform:root")).targets[0].url, "http://127.0.0.1:3200");
  assert.equal((await runtime.fetch(new Request(attempts[0].url))).status, 404, "challenge removed");
  const { configuration } = compileTraefikPublication(await f.routes.getCurrentPublication());
  const routers = configuration.http.routers;
  assert.ok(routers.router_platform_platform_root_acme.priority > routers.router_platform_platform_root_redirect.priority);
  const check = productionCertificateCheck({ ...f, certificates });
  const run = () => Effect.runPromise(check(new AbortController().signal));
  const stagedKey = () => f.events.findLast(e => e.args["cert-name"])?.args["key-pem"];
  const firstKey = stagedKey();
  assert.ok(firstKey);
  await run();
  assert.equal(attempts.length, 1, "cold start reuses a fresh certificate");
  now += 65 * 86_400_000;
  await run();
  assert.equal(attempts.length, 2);
  for (const attempt of attempts) {
    assert.equal(attempt.wrong, 404);
    assert.equal(attempt.alias, 404);
    assert.equal(attempt.status, 200);
  }
  assert.equal((await certificates.getCertificate(ref)).version, 2);
  assert.notEqual(stagedKey(), firstKey);
  assert.equal(stagedKey(), (await certificates.resolveCertificate(ref)).keyPem);
});

function renewalFixture() {
  const ref = "certificate:panel.example.com";
  const publication = { revision: 1, certificateRefs: [ref], routes: [{ hostname: "panel.example.com" }],
    hostnames: [{ host: "panel.example.com", tlsMode: "managed", certificateRef: ref },
      { host: "old.example.com", tlsMode: "managed", certificateRef: "certificate:old.example.com" }] };
  const routes = { getPublication: async () => publication, getCurrentPublication: async () => publication };
  const manager = { getPolicy: async () => ({ activeAdapterId: "traefik", activePublication: { id: "zelavis-edge-routes", revision: "1" } }),
    switchAdapter: async () => {} };
  return { ref, manager, routes };
}

test("automatic renewal retries failed publication without another order and never activates pending routes", async () => {
  const f = renewalFixture();
  let orders = 0, stages = 0;
  const certificates = { checkRenewals: async ({ certificateRefs }) => {
    assert.deepEqual(certificateRefs, [f.ref]);
    return { renewed: ++orders === 2 ? [f.ref] : [], failed: [] };
  } };
  f.manager.switchAdapter = async () => { if (++stages === 2) throw new Error("proxy down"); };
  const check = productionCertificateCheck({ ...f, certificates });
  const run = () => Effect.runPromise(check(new AbortController().signal));
  await run();
  await assert.rejects(run(), /proxy down/);
  const current = f.routes.getCurrentPublication;
  f.routes.getCurrentPublication = async () => ({ revision: 2 });
  await assert.rejects(run(), /pending/);
  assert.equal(stages, 2);
  f.routes.getCurrentPublication = current;
  await run();
  await run();
  assert.equal(stages, 3);
});

test("production renewal survives a failed check, runs serially and stops before the store closes", { timeout: 5000 }, () =>
  Effect.runPromise(Effect.gen(function* () {
    const scope = yield* Scope.make();
    let calls = 0, stopped = false;
    const certificates = { checkRenewals: async ({ signal }) => {
      if (++calls === 1) throw new Error("temporary failure");
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      stopped = true;
      return { renewed: [], failed: [] };
    } };
    yield* startCertificateRenewal({ ...renewalFixture(), certificates }, scope);
    yield* TestClock.adjust("59 seconds");
    assert.equal(calls, 0);
    yield* TestClock.adjust("1 second");
    assert.equal(calls, 1);
    yield* TestClock.adjust("24 hours");
    assert.equal(calls, 2);
    yield* Scope.close(scope, Exit.void);
    assert.ok(stopped);
    yield* TestClock.adjust("24 hours");
    assert.equal(calls, 2);
  }).pipe(Effect.provide(TestClock.layer()))));
