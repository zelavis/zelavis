import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import diagnosticsChannel from "node:diagnostics_channel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import {
  CLOUD_AUDIT_NAMESPACE,
  CLOUD_CONNECTION_NAMESPACE,
  SCALE_OUT_SUSTAIN_MS,
  createCloudCapacityController,
} from "../dist/platform/cloud-capacity.js";
import { createMemorySystemStore } from "../dist/system-store.js";
import { startFakeHetzner } from "./_fake-hetzner.mjs";

const POLICY = {
  location: "nbg1",
  image: "ubuntu-24.04",
  maxNodes: 2,
  machineClasses: [
    { name: "cpx11", cpuCores: 2, memoryBytes: 2 * 1024 ** 3, diskBytes: 40 * 1024 ** 3 },
  ],
};
const TOKEN_A = "hcloud_token_aaaa0123456789abcd";
const TOKEN_B = "hcloud_token_bbbb9876543210wxyz";

const run = (effect) => Effect.runPromise(effect);
const codeOf = async (effect) => {
  try {
    await run(effect);
  } catch (error) {
    return error?.code ?? error?.error?.code ?? String(error);
  }
  return "no-error";
};

function setup(overrides = {}) {
  let clock = 10_000_000;
  let bootCounter = 0;
  const state = {
    nodes: new Map(),
    provisioned: [],
    released: [],
    scripts: [],
    tokensSeen: [],
    acceptedTokens: new Set([TOKEN_A, TOKEN_B]),
    failProvision: false,
  };
  const store = overrides.store ?? createMemorySystemStore();
  store.set("fabric.cloud-policy.v1", "default", {
    schemaVersion: 1,
    policy: overrides.policy ?? POLICY,
    updatedAt: 1,
    updatedBy: "owner",
  });
  const controller = createCloudCapacityController({
    store,
    masterSecret: "master-secret-for-qualification",
    platformId: "platform-qual-1",
    now: () => clock,
    buildProvider: (config, firstBoot) => {
      state.tokensSeen.push(config.token);
      return {
        list: async () => {
          if (!state.acceptedTokens.has(config.token)) throw new Error("401 unauthorized");
          return [...state.nodes.values()];
        },
        get: async (id) => state.nodes.get(id),
        provision: async (input) => {
          if (state.failProvision) throw new Error("503 cloud unavailable");
          const node = {
            id: `node-${input.requestId}`,
            provider: "hetzner",
            state: "provisioning",
            labels: {},
          };
          state.nodes.set(node.id, node);
          state.provisioned.push(input);
          state.scripts.push(await firstBoot(node.id));
          return node;
        },
        release: async (id) => {
          state.released.push(id);
          state.nodes.delete(id);
        },
      };
    },
    firstBootFor: async (nodeId) => `#!/bin/sh\n# boot-${++bootCounter}\nenroll ${nodeId}\n`,
  });
  return {
    state,
    store,
    controller,
    advance(ms) {
      clock += ms;
    },
  };
}

test("surfaces unfixable capacity shortfalls distinctly from fixable scale-out waits", async () => {
  const { controller, state, advance } = setup();

  // 1. No provider connected -> unfixable no-provider
  assert.equal(await run(controller.observeShortfall(1)), "no-provider");
  let status = await run(controller.scaling());
  assert.equal(status.shortfall?.fixable, false);
  assert.equal(status.shortfall?.reason, "no-provider");

  // 2. Provider connected without scale-out consent -> unfixable no-consent
  await run(controller.connect({ provider: "hetzner", token: TOKEN_A, principalId: "owner" }));
  assert.equal(await run(controller.observeShortfall(2)), "no-consent");
  status = await run(controller.scaling());
  assert.equal(status.shortfall?.fixable, false);
  assert.equal(status.shortfall?.reason, "no-consent");

  // 3. Consent enabled, but demand exceeds every approved machine class -> unfixable no-matching-class
  await run(controller.setScaling({ consent: true, maxMachines: 2, cooldownMinutes: 5, principalId: "owner" }));
  assert.equal(
    await run(controller.observeShortfall(1, { cpuCores: 64, memoryBytes: 256 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 })),
    "no-matching-class",
  );
  status = await run(controller.scaling());
  assert.equal(status.shortfall?.fixable, false);
  assert.equal(status.shortfall?.reason, "no-matching-class");

  // 4. Demand fits policy, wait window -> fixable
  assert.equal(
    await run(controller.observeShortfall(1, { cpuCores: 1, memoryBytes: 512 * 1024 ** 2, diskBytes: 10 * 1024 ** 3 })),
    "waiting",
  );
  status = await run(controller.scaling());
  assert.equal(status.shortfall?.fixable, true);

  // 5. Ceiling reached -> unfixable at-policy-ceiling
  state.nodes.set("node-1", { id: "node-1", provider: "hetzner", state: "ready", labels: {} });
  state.nodes.set("node-2", { id: "node-2", provider: "hetzner", state: "ready", labels: {} });
  advance(SCALE_OUT_SUSTAIN_MS + 1_000);
  assert.equal(await run(controller.observeShortfall(1)), "at-limit");
  status = await run(controller.scaling());
  assert.equal(status.shortfall?.fixable, false);
  assert.equal(status.shortfall?.reason, "at-policy-ceiling");

  // 6. Demand resolved -> shortfall cleared
  assert.equal(await run(controller.observeShortfall(0)), "idle");
  status = await run(controller.scaling());
  assert.equal(status.shortfall, undefined);
});

test("firewall and DNS adopt conveniences stay separate from paid scale-out consent and clear on disconnect", async () => {
  const { controller, store } = setup();
  await run(controller.connect({ provider: "hetzner", token: TOKEN_A, principalId: "owner" }));

  const updated = await run(controller.setAdoptConveniences({ firewall: true, dns: true, principalId: "owner" }));
  assert.equal(updated.firewall, true);
  assert.equal(updated.dns, true);

  // Automatic scale-out consent remains disabled even with firewall/DNS conveniences enabled
  const scaling = await run(controller.scaling());
  assert.equal(scaling.settings.consent, false);
  assert.equal(await run(controller.observeShortfall(1)), "no-consent");

  const audit = (await store.page(CLOUD_AUDIT_NAMESPACE, { limit: 50 })).records.map((r) => r.value);
  assert.ok(audit.some((entry) => entry.action === "adopt-conveniences.set" && entry.firewall === "true" && entry.dns === "true"));

  await run(controller.disconnect("owner"));
  const afterDisconnect = await run(controller.adoptConveniences());
  assert.equal(afterDisconnect.firewall, false);
  assert.equal(afterDisconnect.dns, false);
});

test("standby control-plane promotion rotates and fences the provider token without leaking either secret", async () => {
  const { controller, store, state } = setup();
  await run(controller.connect({ provider: "hetzner", token: TOKEN_A, principalId: "owner" }));

  // Rejects an invalid token before overwriting
  assert.equal(
    await codeOf(controller.rotateTokenOnPromotion({ newToken: "hcloud_token_rejected_9999999999", promotionEpoch: 1, principalId: "standby-1" })),
    "provider-failed",
  );
  assert.equal((await run(controller.connection()))?.tokenHint, TOKEN_A.slice(-4));

  // Valid promotion rotates token, updates hint, and advances epoch
  const rotated = await run(controller.rotateTokenOnPromotion({ newToken: TOKEN_B, promotionEpoch: 1, principalId: "standby-1" }));
  assert.equal(rotated.promotionEpoch, 1);
  assert.equal(rotated.summary.tokenHint, TOKEN_B.slice(-4));

  // Stale/duplicate promotion epoch is fenced
  assert.equal(
    await codeOf(controller.rotateTokenOnPromotion({ newToken: TOKEN_A, promotionEpoch: 1, principalId: "stale-primary" })),
    "stale-epoch",
  );

  // Subsequent provider calls use the rotated token, and neither token appears in store/audit
  state.tokensSeen.length = 0;
  await run(controller.nodes("standby-1"));
  assert.deepEqual(state.tokensSeen, [TOKEN_B]);

  const rawConnection = JSON.stringify((await store.get(CLOUD_CONNECTION_NAMESPACE, "default"))?.value);
  const rawAudit = JSON.stringify((await store.page(CLOUD_AUDIT_NAMESPACE, { limit: 50 })).records);
  assert.ok(!rawConnection.includes(TOKEN_A) && !rawConnection.includes(TOKEN_B));
  assert.ok(!rawAudit.includes(TOKEN_A) && !rawAudit.includes(TOKEN_B));
  assert.ok(rawAudit.includes("rotate-on-promotion"));
});

test("expiry-before-first-boot replacement releases un-enrolled machines, mints a fresh boot script, and refuses ready nodes", async () => {
  const { controller, state } = setup();
  await run(controller.connect({ provider: "hetzner", token: TOKEN_A, principalId: "owner" }));

  const first = await run(controller.request({ requestId: "req-boot-1", principalId: "owner" }));
  assert.equal(first.state, "provisioning");

  // Un-enrolled expired machine is released and replaced under a fresh requestId
  const replaced = await run(controller.replaceExpiredEnrollment({
    expiredNodeId: first.id,
    replacementRequestId: "req-boot-2",
    principalId: "owner",
  }));
  assert.equal(replaced.id, "node-req-boot-2");
  assert.deepEqual(state.released, [first.id]);
  assert.equal(state.nodes.has(first.id), false);
  assert.equal(state.scripts.length, 2);
  assert.notEqual(state.scripts[0], state.scripts[1]);

  // Enrolled ready node is refused
  state.nodes.set(replaced.id, { ...replaced, state: "ready" });
  assert.equal(
    await codeOf(controller.replaceExpiredEnrollment({
      expiredNodeId: replaced.id,
      replacementRequestId: "req-boot-3",
      principalId: "owner",
    })),
    "invalid-request",
  );
});

test("shipped Alchemy capacity bundle provisions and releases with zero outbound telemetry (negative-controlled network guard)", async (t) => {
  const origins = new Set();
  const onUndici = ({ request }) => origins.add(new URL(request.origin).host);
  const onHttp = ({ request }) => origins.add(request.getHeader("host"));
  diagnosticsChannel.subscribe("undici:request:create", onUndici);
  diagnosticsChannel.subscribe("http.client.request.start", onHttp);
  t.after(() => {
    diagnosticsChannel.unsubscribe("undici:request:create", onUndici);
    diagnosticsChannel.unsubscribe("http.client.request.start", onHttp);
  });

  const fake = await startFakeHetzner();
  t.after(() => fake.close());
  const expectedHost = new URL(fake.url).host;

  // Negative control: confirm the observer catches an unexpected host before running the bundle.
  const probe = await startFakeHetzner();
  t.after(() => probe.close());
  const probeHost = new URL(probe.url).host;
  await fetch(`${probe.url}/v1/servers`, { headers: { authorization: `Bearer ${probe.token}` } });
  assert.ok(origins.has(probeHost), "network observer must record outbound HTTP hosts");
  origins.clear();

  const workDir = mkdtempSync(join(tmpdir(), "zelavis-bundle-qual-"));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const bundlePath = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "adapters", "capacity", "bundle.js");
  const { createHetznerCapacityProvider } = await import(bundlePath);
  const GB = 1024 ** 3;
  const provider = createHetznerCapacityProvider({
    token: fake.token,
    endpoint: fake.url,
    platformId: "platform-qual-bundle",
    workerId: "worker-qual-1",
    workDir,
    store: createMemorySystemStore(),
    secretKey: randomBytes(32),
    defaults: {
      location: "nbg1",
      image: "ubuntu-24.04",
      maxNodes: 2,
      machineClasses: [{ name: "cpx11", cpuCores: 2, memoryBytes: 2 * GB, diskBytes: 40 * GB }],
    },
    enrollment: { isEnrolled: () => false },
    userData: ({ nodeId }) => `#!/bin/sh\necho ${nodeId}\n`,
  });

  const node = await provider.provision({ requestId: "req-qual-1", platformId: "platform-qual-bundle" });
  assert.equal(node.state, "provisioning");
  await provider.release(node.id);
  assert.equal(fake.servers.size, 0);
  assert.deepEqual([...origins], [expectedHost], "bundled Alchemy adapter must only contact the configured cloud API host");
});
