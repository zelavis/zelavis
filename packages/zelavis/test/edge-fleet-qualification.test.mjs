import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Effect } from "effect";

import {
  AcmeError,
  DEFAULT_WORKER_UPDATE_POLICY,
  createAcmeChallengeService,
  createAcmeClient,
  createMemoryAcmeChallengeStore,
  createMemorySystemStore,
  createZelavisCertificateController,
  createZelavisEdgeManager,
  createZelavisEdgeRouteStore,
  fromBase64Url,
  generateP256KeyPair,
  performEdgeOnboarding,
  rollbackEdgeOnboarding,
  toPublicationSummary,
  zelavis,
} from "../dist/index.js";
import { publishAgentTrust } from "../dist/platform/node-routes.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { startAcmeFake } from "./_acme-fake.mjs";

const ALL_CAPABILITIES = [
  "http",
  "https",
  "websocket",
  "sse",
  "connection-draining",
  "certificate-hot-reload",
];

function createFleetAdapter(id, state, overrides = {}) {
  return {
    id,
    title: id,
    capabilities: ALL_CAPABILITIES,
    async detect() {
      return {
        state: "available",
        installed: true,
        healthy: true,
        checkedAt: "2026-12-09T00:00:00.000Z",
        version: "1.0.0",
      };
    },
    async stage(context) {
      state.events.push(`${id}:stage:${context.switchId}`);
      state.stagedRoutes.set(id, context.publication.routeCount);
    },
    async verify(context) {
      state.events.push(`${id}:verify:${context.switchId}`);
      return { ready: true };
    },
    async activate(context) {
      state.events.push(`${id}:activate:${context.switchId}`);
      state.activeRoutes.set(id, context.publication.routeCount);
    },
    async drain(context) {
      state.events.push(`${id}:drain:${context.switchId}`);
      if (state.activeConnections.ws > 0 || state.activeConnections.sse > 0) {
        state.drainedSnapshots.push({
          adapterId: id,
          switchId: context.switchId,
          ws: state.activeConnections.ws,
          sse: state.activeConnections.sse,
        });
        state.activeConnections.ws = 0;
        state.activeConnections.sse = 0;
      }
    },
    async rollback(context) {
      state.events.push(`${id}:rollback:${context.switchId}`);
      state.stagedRoutes.delete(id);
    },
    ...overrides,
  };
}

function createCertDistributor(events) {
  return {
    async stage(context) {
      events.push(`certs:stage:${context.switchId}:${context.publication.certificateRefs.length}`);
    },
    async activate(context) {
      events.push(`certs:activate:${context.switchId}`);
    },
    async rollback(context) {
      events.push(`certs:rollback:${context.switchId}`);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Fleet-scale Edge switching (2,000 routes), WebSocket/SSE drain & cold rebuild
// ---------------------------------------------------------------------------

test("Fleet-scale Edge switching handles 2,000 routes/certs, WS/SSE drain, and cold rebuild from System Store", async () => {
  const store = createMemorySystemStore();
  const routeStore = createZelavisEdgeRouteStore({ store });
  const nowIso = "2026-12-09T00:00:00.000Z";
  const ROUTE_COUNT = 2000;

  for (let i = 0; i < ROUTE_COUNT; i += 1) {
    const host = `site-${i}.fleet.example.com`;
    await routeStore.putHostname({
      host,
      scope: "project",
      projectId: `proj-${i}`,
      tlsMode: "managed",
      certificateRef: `certificate:${host}`,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const protocols =
      i % 3 === 0
        ? ["http", "websocket"]
        : i % 3 === 1
          ? ["http", "sse"]
          : ["http", "websocket", "sse"];
    await routeStore.putRoute({
      id: `project:proj-${i}:root`,
      scope: "project",
      projectId: `proj-${i}`,
      hostname: host,
      pathPrefix: "/",
      pathMatch: "prefix",
      targets: [{ url: `http://127.0.0.1:${10000 + (i % 5000)}`, weight: 100 }],
      protocols,
      priority: 10,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  const compiled = await routeStore.compile();
  const publication = toPublicationSummary(compiled);
  assert.equal(publication.routeCount, ROUTE_COUNT);
  assert.equal(publication.certificateRefs.length, ROUTE_COUNT);
  assert.ok(publication.requiredCapabilities.includes("http"));
  assert.ok(publication.requiredCapabilities.includes("https"));
  assert.ok(publication.requiredCapabilities.includes("websocket"));
  assert.ok(publication.requiredCapabilities.includes("sse"));

  const state = {
    events: [],
    stagedRoutes: new Map(),
    activeRoutes: new Map(),
    activeConnections: { ws: 48, sse: 19 },
    drainedSnapshots: [],
  };

  let switchSeq = 0;
  const manager = createZelavisEdgeManager({
    store,
    adapters: [
      createFleetAdapter("traefik", state),
      createFleetAdapter("caddy", state),
      createFleetAdapter("envoy", state),
    ],
    defaultAdapterId: "traefik",
    certificates: createCertDistributor(state.events),
    createSwitchId: () => `fleet-switch-${++switchSeq}`,
  });

  // Initial activation on traefik
  const initial = await manager.switchAdapter("traefik", publication);
  assert.equal(initial.phase, "complete");
  assert.equal(state.activeRoutes.get("traefik"), ROUTE_COUNT);

  // Switch traefik -> caddy while WebSocket and SSE streams are open
  state.events.length = 0;
  const switched = await manager.switchAdapter("caddy", publication);
  assert.equal(switched.phase, "complete");
  assert.equal((await manager.getPolicy()).activeAdapterId, "caddy");
  assert.equal(state.activeRoutes.get("caddy"), ROUTE_COUNT);
  assert.equal(state.activeConnections.ws, 0);
  assert.equal(state.activeConnections.sse, 0);
  assert.deepEqual(state.drainedSnapshots, [
    { adapterId: "traefik", switchId: "fleet-switch-2", ws: 48, sse: 19 },
  ]);

  // Cold rebuild onto a brand-new empty adapter from a fresh RouteStore over the same System Store
  const freshRouteStore = createZelavisEdgeRouteStore({ store });
  const rebuiltPublication = toPublicationSummary(await freshRouteStore.compile());
  assert.equal(rebuiltPublication.routeCount, ROUTE_COUNT);
  assert.equal(rebuiltPublication.certificateRefs.length, ROUTE_COUNT);

  const rebuilt = await manager.switchAdapter("envoy", rebuiltPublication);
  assert.equal(rebuilt.phase, "complete");
  assert.equal((await manager.getPolicy()).activeAdapterId, "envoy");
  assert.equal(state.activeRoutes.get("envoy"), ROUTE_COUNT);
});

// ---------------------------------------------------------------------------
// 2. Failure injection across every Edge switch transition phase
// ---------------------------------------------------------------------------

test("Edge switch failure injection rolls back pre-traffic phases and completes post-traffic phases cleanly", async () => {
  const pub = {
    id: "fleet-routes",
    revision: "rev-2",
    routeCount: 100,
    requiredCapabilities: ["http", "https", "websocket", "sse"],
    certificateRefs: ["certificate:app.fleet.example.com"],
  };

  const preTrafficPhases = [
    "preflight",
    "stage-certificates",
    "stage-routing",
    "verify",
    "activate-certificates",
  ];
  for (const phase of preTrafficPhases) {
    const store = createMemorySystemStore();
    const state = { events: [], stagedRoutes: new Map(), activeRoutes: new Map(), activeConnections: { ws: 0, sse: 0 }, drainedSnapshots: [] };
    const manager = createZelavisEdgeManager({
      store,
      adapters: [createFleetAdapter("traefik", state), createFleetAdapter("caddy", state)],
      defaultAdapterId: "traefik",
      certificates: createCertDistributor(state.events),
      createSwitchId: () => `init-${phase}`,
    });

    await manager.switchAdapter("traefik", { ...pub, revision: "rev-1" });
    state.events.length = 0;

    // Seed an interrupted switch stuck in this pre-traffic phase
    await store.set("edge", "active-switch", {
      schemaVersion: 1,
      id: `crash-${phase}`,
      previousAdapterId: "traefik",
      targetAdapterId: "caddy",
      publication: pub,
      phase,
      startedAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:01.000Z",
    });

    const outcome = await manager.reconcile();
    assert.equal(outcome.status, "rolled-back", `expected rollback for pre-traffic phase ${phase}`);
    assert.equal(outcome.phase, "failed");
    assert.equal((await manager.getPolicy()).activeAdapterId, "traefik");
    assert.ok(state.events.includes(`caddy:rollback:crash-${phase}`));
    assert.ok(state.events.includes(`certs:rollback:crash-${phase}`));
  }

  const postTrafficPhases = ["activate-routing", "drain", "commit"];
  for (const phase of postTrafficPhases) {
    const store = createMemorySystemStore();
    const state = { events: [], stagedRoutes: new Map(), activeRoutes: new Map(), activeConnections: { ws: 3, sse: 2 }, drainedSnapshots: [] };
    const manager = createZelavisEdgeManager({
      store,
      adapters: [createFleetAdapter("traefik", state), createFleetAdapter("caddy", state)],
      defaultAdapterId: "traefik",
      certificates: createCertDistributor(state.events),
      createSwitchId: () => `init-${phase}`,
    });

    await manager.switchAdapter("traefik", { ...pub, revision: "rev-1" });
    state.events.length = 0;

    await store.set("edge", "active-switch", {
      schemaVersion: 1,
      id: `crash-${phase}`,
      previousAdapterId: "traefik",
      targetAdapterId: "caddy",
      publication: pub,
      phase,
      startedAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:01.000Z",
    });

    const outcome = await manager.reconcile();
    assert.equal(outcome.status, "recovered-forward", `expected forward recovery for post-traffic phase ${phase}`);
    assert.equal(outcome.phase, "complete");
    assert.equal((await manager.getPolicy()).activeAdapterId, "caddy");
    assert.equal(state.activeConnections.ws, 0);
    assert.equal(state.activeConnections.sse, 0);
  }
});

// ---------------------------------------------------------------------------
// 3. Local RFC-8555 ACME CA qualification: HTTP-01, DNS-01, 429 Retry-After, fenced concurrent renewal
// ---------------------------------------------------------------------------

test("ACME qualification: HTTP-01 issuance, DNS-01 wildcard issuance, and fenced concurrent renewal", async (t) => {
  const { startDnsAuthority } = await import("./_dns-authority.mjs");
  const { fakeDnsProvider, FAKE_TOKEN, pluginEntry } = await import("./_dns-provider-fake.mjs");
  const { collectDnsProviders } = await import("../dist/edge/dns-provider.js");
  const { createEdgeDnsController } = await import("../dist/edge/dns-connections.js");
  const { createAuthoritativeDnsTxtResolver } = await import("../dist/adapters/network/_node-authoritative-dns.js");

  const authority = await startDnsAuthority(t, {
    zones: new Map([["fleet.example.com", { ns: ["ns1.fleet.example.com", "ns2.fleet.example.com"] }]]),
  });
  const resolver = createAuthoritativeDnsTxtResolver({
    recursiveServers: [authority.address],
    authoritativePort: authority.port,
  });
  const fakeDns = fakeDnsProvider({ zones: [{ id: "zone-fleet", apex: "fleet.example.com" }], authority });
  const challengeStore = createMemoryAcmeChallengeStore();
  const challengeService = createAcmeChallengeService(challengeStore);
  let orderDelayMs = 0;
  let caOrderCount = 0;

  const acme = await startAcmeFake(t, {
    async verify(challenge) {
      if (orderDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, orderDelayMs));
      }
      if (challenge.type === "http-01") {
        const route = challengeService.api.v1[0];
        const response = await route.handler({
          params: { token: challenge.token },
          request: new Request(`http://${challenge.identifier}/.well-known/acme-challenge/${challenge.token}`),
        });
        return response.status === 200 && response.body === challenge.keyAuthorization;
      }
      if (challenge.type === "dns-01") {
        const answers = await resolver.txtAtEveryAuthority(`_acme-challenge.${challenge.identifier}`);
        return answers.every((server) => server.some((strings) => strings.join("") === challenge.dnsValue));
      }
      return false;
    },
    issue({ identifiers }) {
      caOrderCount += 1;
      assert.ok(identifiers.length >= 1);
      return "-----BEGIN CERTIFICATE-----\nMIIBkDCB+wIJAL0000000001MAoGCCqGSM49BAMCMBMxETAPBgNVBAMMCFplbGF2\naXMwHhcNMjYwOTIwMDAwMDAwWhcNMjYxMjE5MDAwMDAwWjATMREwDwYDVQQDDAha\nZWxhdmlzMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE...\n-----END CERTIFICATE-----";
    },
  });

  const store = createMemorySystemStore();
  const masterSecret = "fleet-qualification-master-secret-32-bytes!";
  const dns = createEdgeDnsController({
    store,
    masterSecret,
    providers: collectDnsProviders([pluginEntry(fakeDns.plugin())]).providers,
  });
  await dns.connect("fakedns", { credentials: { token: FAKE_TOKEN } });
  await dns.adoptZone("apps.fleet.example.com", {
    provider: "fakedns",
    zoneId: "zone-fleet",
    hostedSubdomains: true,
    targets: { a: ["203.0.113.10"], aaaa: [] },
  });

  const controller = createZelavisCertificateController({
    store,
    masterSecret,
    defaultDirectoryUrl: acme.directoryUrl,
    challengeStore,
  });

  // 1. HTTP-01 issuance
  const httpCert = await controller.orderCertificate({
    hostname: "api.fleet.example.com",
    contactEmail: "ops@fleet.example.com",
  });
  assert.equal(httpCert.status, "valid");
  assert.equal(httpCert.version, 1);
  assert.ok(acme.notified.some((n) => n.type === "http-01" && n.identifier === "api.fleet.example.com"));

  // 2. DNS-01 wildcard issuance + automatic TXT cleanup
  assert.deepEqual(
    await controller.attachDns({ dns: dns.access, authoritativeTxt: resolver, propagationIntervalMs: 25 }),
    { removed: 0, failed: 0 },
  );

  const wildcardCert = await controller.orderCertificate({
    hostname: "*.apps.fleet.example.com",
    contactEmail: "ops@fleet.example.com",
  });
  assert.equal(wildcardCert.status, "valid");
  assert.ok(acme.notified.some((n) => n.type === "dns-01" && n.wildcard === true));
  const remainingTxt = await resolver.txtAtEveryAuthority("_acme-challenge.apps.fleet.example.com");
  assert.ok(
    remainingTxt.every((records) => records.length === 0),
    "DNS-01 TXT challenge record must be cleaned up after issuance",
  );

  // 3. Fenced concurrent renewal: two simultaneous forced renewals on the same hostname
  orderDelayMs = 80;
  const ordersBefore = caOrderCount;
  const [firstRenewal, secondRenewal] = await Promise.allSettled([
    controller.orderCertificate({ hostname: "api.fleet.example.com", forceRenew: true }),
    controller.orderCertificate({ hostname: "api.fleet.example.com", forceRenew: true }),
  ]);

  const succeeded = [firstRenewal, secondRenewal].filter((r) => r.status === "fulfilled");
  const rejected = [firstRenewal, secondRenewal].filter((r) => r.status === "rejected");
  assert.equal(succeeded.length, 1, "exactly one concurrent renewal must hold the lease");
  assert.equal(rejected.length, 1, "the second concurrent renewal must be fenced by the ACME lease");
  assert.match(String(rejected[0].reason), /in progress/i);
  assert.equal(caOrderCount, ordersBefore + 1, "CA must receive only one order under concurrent renewal");
  assert.equal(succeeded[0].value.version, 2);
});

test("ACME client handles HTTP 429 rateLimited + Retry-After (bounded auto-retry and fail-fast when too long)", async (t) => {
  let orderHits = 0;
  let retryAfterHeader = "0";
  let alwaysRateLimit = false;
  let nonce = 0;

  const server = createServer(async (req, res) => {
    const origin = `http://${req.headers.host}`;
    const url = new URL(req.url ?? "/", origin);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        "Replay-Nonce": `nonce-${++nonce}`,
        "Content-Type": "application/json",
        ...headers,
      });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    if (url.pathname === "/directory") {
      return send(200, {
        newNonce: `${origin}/new-nonce`,
        newAccount: `${origin}/new-account`,
        newOrder: `${origin}/new-order`,
      });
    }
    if (url.pathname === "/new-nonce") return send(200, "");

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const jws = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const payload = jws.payload ? JSON.parse(fromBase64Url(jws.payload).toString("utf8")) : undefined;

    if (url.pathname === "/new-account") {
      return send(201, { status: "valid" }, { Location: `${origin}/acct/1` });
    }
    if (url.pathname === "/new-order") {
      orderHits += 1;
      if (alwaysRateLimit || orderHits === 1) {
        return send(
          429,
          {
            type: "urn:ietf:params:acme:error:rateLimited",
            detail: "Too many new orders recently",
            status: 429,
          },
          { "Retry-After": retryAfterHeader },
        );
      }
      return send(
        201,
        {
          status: "pending",
          identifiers: payload.identifiers,
          authorizations: [],
          finalize: `${origin}/finalize/1`,
        },
        { Location: `${origin}/order/1` },
      );
    }
    return send(404, { type: "urn:ietf:params:acme:error:malformed" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const directoryUrl = `http://127.0.0.1:${server.address().port}/directory`;
  const client = createAcmeClient({
    directoryUrl,
    accountKey: generateP256KeyPair(),
    maxRateLimitWaitMs: 500,
  });
  await client.createOrGetAccount({ termsOfServiceAgreed: true });

  // Short Retry-After (0s) retries automatically and succeeds
  retryAfterHeader = "0";
  alwaysRateLimit = false;
  const order = await client.createOrder(["ratelimit.fleet.example.com"]);
  assert.equal(order.status, "pending");
  assert.equal(orderHits, 2);

  // Long Retry-After (3600s > maxRateLimitWaitMs) fails fast with typed AcmeError + retryAfterMs
  retryAfterHeader = "3600";
  alwaysRateLimit = true;
  await assert.rejects(
    client.createOrder(["blocked.fleet.example.com"]),
    (error) => {
      assert.ok(error instanceof AcmeError);
      assert.equal(error.status, 429);
      assert.equal(error.code, "urn:ietf:params:acme:error:rateLimited");
      assert.equal(error.retryAfterMs, 3_600_000);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// 4. Deferred Platform HTTPS onboarding: failure rollback to IP:3000 & clean retry
// ---------------------------------------------------------------------------

test("Deferred Platform HTTPS onboarding rolls back failed ACME/Edge switches and retries cleanly without reopening bootstrap", async () => {
  const store = createMemorySystemStore();
  const routeStore = createZelavisEdgeRouteStore({ store });
  const localTargetUrl = "http://127.0.0.1:3000";

  // 1. Initial deferral ("later")
  const deferred = await performEdgeOnboarding({ routeStore }, { mode: "later", localTargetUrl });
  assert.equal(deferred.status, "deferred");
  assert.equal(deferred.recoveryUrl, localTargetUrl);
  assert.equal((await routeStore.listRoutes()).length, 0);

  // 2. Managed attempt fails during ACME order -> clean rollback
  const failedAcme = await performEdgeOnboarding(
    {
      routeStore,
      certificateController: {
        async orderCertificate() {
          throw new Error("DNS propagation timeout");
        },
      },
    },
    { mode: "managed", hostname: "panel.fleet.example.com", localTargetUrl },
  );
  assert.equal(failedAcme.status, "failed");
  assert.equal(failedAcme.rolledBack, true);
  assert.equal(failedAcme.recoveryUrl, localTargetUrl);
  assert.match(failedAcme.error ?? "", /DNS propagation timeout/);
  assert.equal(await routeStore.getHostname("panel.fleet.example.com"), undefined);
  assert.equal(await routeStore.getRoute("platform:root"), undefined);

  // 3. Managed attempt fails during Edge switch -> clean rollback of both hostname and root route
  const failedSwitch = await performEdgeOnboarding(
    {
      routeStore,
      certificateController: {
        async orderCertificate() {
          return { ref: "certificate:panel.fleet.example.com", hostname: "panel.fleet.example.com", status: "valid" };
        },
      },
      edgeManager: {
        async switchAdapter() {
          throw new Error("Traefik synthetic probe failed");
        },
      },
    },
    { mode: "managed", hostname: "panel.fleet.example.com", localTargetUrl },
  );
  assert.equal(failedSwitch.status, "failed");
  assert.equal(failedSwitch.rolledBack, true);
  assert.equal(failedSwitch.recoveryUrl, localTargetUrl);
  assert.equal(await routeStore.getHostname("panel.fleet.example.com"), undefined);
  assert.equal(await routeStore.getRoute("platform:root"), undefined);

  // 4. Retry succeeds cleanly without reopening bootstrap
  const configured = await performEdgeOnboarding(
    {
      routeStore,
      certificateController: {
        async orderCertificate() {
          return { ref: "certificate:panel.fleet.example.com", hostname: "panel.fleet.example.com", status: "valid" };
        },
      },
      edgeManager: {
        async switchAdapter(adapterId, publication) {
          assert.equal(adapterId, "traefik");
          assert.equal(publication.routeCount, 1);
          return { id: "switch-ok", phase: "complete" };
        },
      },
    },
    { mode: "managed", hostname: "panel.fleet.example.com", localTargetUrl },
  );
  assert.equal(configured.status, "configured");
  assert.equal(configured.canonicalUrl, "https://panel.fleet.example.com");
  assert.ok(await routeStore.getHostname("panel.fleet.example.com"));
  assert.ok(await routeStore.getRoute("platform:root"));

  // 5. Explicit rollback returns to deferred IP:3000 recovery
  const reverted = await rollbackEdgeOnboarding({ routeStore }, { localTargetUrl });
  assert.equal(reverted.status, "deferred");
  assert.equal(reverted.rolledBack, true);
  assert.equal(reverted.recoveryUrl, localTargetUrl);
  assert.equal(await routeStore.getHostname("panel.fleet.example.com"), undefined);
  assert.equal(await routeStore.getRoute("platform:root"), undefined);
});

// ---------------------------------------------------------------------------
// 5. Worker update policy & enrollment audit HTTP/SDK parity & authority
// ---------------------------------------------------------------------------

test("Worker update policy and enrollment audit enforce server.nodes.manage and persist cleanly", async (t) => {
  const store = createMemorySystemStore();
  await Effect.runPromise(publishAgentTrust(store, {
    keys: [
      {
        keyId: "key-1",
        publicKey: "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAAAAAAAAAAAAAAAAAAAA=\n-----END PUBLIC KEY-----",
        notBefore: "2026-01-01T00:00:00.000Z",
        notAfter: "2027-01-01T00:00:00.000Z",
      },
    ],
  }));

  let currentPrincipal = null;
  const runtime = await zelavis({
    systemStore: store,
    resolvePrincipal: () => currentPrincipal,
  });
  t.after(() => runtime.close());

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init)),
  });

  // Viewer cannot read/write update policy or audit log
  currentPrincipal = { id: "viewer", type: "user", permissions: ["server.nodes.view"] };
  await assert.rejects(client.nodes.updatePolicy(), (err) => err.response?.status === 403);
  await assert.rejects(client.nodes.setUpdatePolicy({ mode: "auto" }), (err) => err.response?.status === 403);
  await assert.rejects(client.nodes.audit(), (err) => err.response?.status === 403);

  // Manager reads default worker update policy
  currentPrincipal = { id: "manager", type: "user", permissions: ["server.nodes.view", "server.nodes.manage"] };
  const initialPolicy = await client.nodes.updatePolicy();
  assert.deepEqual(initialPolicy, DEFAULT_WORKER_UPDATE_POLICY);

  // Invalid inputs are rejected with 400
  await assert.rejects(
    client.nodes.setUpdatePolicy({ maxConcurrent: 99 }),
    (err) => err.response?.status === 400,
  );
  await assert.rejects(
    client.nodes.setUpdatePolicy({ window: { startHourUtc: 25, endHourUtc: 4 } }),
    (err) => err.response?.status === 400,
  );

  // Valid update persists cleanly
  const saved = await client.nodes.setUpdatePolicy({
    mode: "auto",
    channel: "minor",
    drainBeforeUpdate: true,
    maxConcurrent: 4,
    window: { startHourUtc: 2, endHourUtc: 5 },
  });
  assert.equal(saved.mode, "auto");
  assert.equal(saved.channel, "minor");
  assert.equal(saved.drainBeforeUpdate, true);
  assert.equal(saved.maxConcurrent, 4);
  assert.deepEqual(saved.window, { startHourUtc: 2, endHourUtc: 5 });
  assert.ok(typeof saved.updatedAt === "string");

  const reloaded = await client.nodes.updatePolicy();
  assert.deepEqual(reloaded, saved);

  // Refused enrollment is recorded in audit trail without leaking secrets
  const certDir = await mkdtemp(join(tmpdir(), "zelavis-fleet-node-"));
  t.after(() => rm(certDir, { recursive: true, force: true }));
  const certFile = join(certDir, "agent.crt");
  await promisify(execFile)("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-keyout", join(certDir, "agent.key"), "-out", certFile, "-days", "1", "-subj", "/CN=worker-untrusted",
  ]);
  const validCertPem = await readFile(certFile, "utf8");

  currentPrincipal = null;
  const fakeSecretToken = "Z".repeat(43);
  await assert.rejects(
    client.nodes.enroll({
      nodeId: "worker-untrusted",
      token: fakeSecretToken,
      certPem: validCertPem,
      url: "https://10.0.0.42:8443",
      version: "0.0.1",
    }),
    (err) => err.response?.status === 403,
  );

  currentPrincipal = { id: "manager", type: "user", permissions: ["server.nodes.view", "server.nodes.manage"] };
  const auditEntries = await client.nodes.audit();
  assert.equal(auditEntries.length, 1);
  assert.equal(auditEntries[0].outcome, "refused");
  assert.equal(auditEntries[0].nodeId, "worker-untrusted");
  assert.equal(auditEntries[0].reason, "unknown-node");
  assert.ok(!JSON.stringify(auditEntries).includes(fakeSecretToken));
});
