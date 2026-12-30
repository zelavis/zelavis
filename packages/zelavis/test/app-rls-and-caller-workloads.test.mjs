import test from "node:test";
import assert from "node:assert/strict";
import { openTemporaryDatabase } from "./_database.mjs";
import { APP_TENANT_ID, Schema as DbSchema } from "../dist/db/index.js";
import { runtimeApiFor } from "../dist/db/runtime-api.js";
import { createAppCapabilitiesEndpointGroup } from "../dist/app/app-capabilities-service.js";
import { createMemoryWorkloadsStore } from "../dist/app/workloads/workloads-service.js";
import { createServiceRuntime } from "../dist/core/index.js";

async function setupGameBackend(t) {
  const { database: db } = await openTemporaryDatabase(t);
  const database = runtimeApiFor(db);
  const workloadsStore = createMemoryWorkloadsStore([]);
  const appGroup = createAppCapabilitiesEndpointGroup({
    projectId: "lootbattles",
    appApiPrefix: "/zelavis/api/v1/app",
    database,
    workloadsStore,
  });

  const principals = new Map([
    ["player-a", { id: "player_a", type: "user", roles: ["user"], permissions: [], grants: [] }],
    ["player-b", { id: "player_b", type: "user", roles: ["user"], permissions: [], grants: [] }],
    ["admin", { id: "svc_admin", type: "service", roles: ["service"], permissions: ["database.read", "database.write"], grants: [] }],
  ]);

  const runtime = await createServiceRuntime({
    endpointGroups: [{
      ...appGroup,
      authenticators: [{
        name: "test-tokens",
        authenticate: ({ request }) => {
          const auth = request.headers.get("authorization");
          if (!auth?.startsWith("Bearer ")) return undefined;
          return principals.get(auth.slice(7));
        },
      }],
    }],
  });

  return { database, workloadsStore, runtime };
}

test("Collection RLS (`ownerField`) isolates player documents while keeping admin access and public leaderboards", async (t) => {
  const { database, runtime } = await setupGameBackend(t);
  const tenant = database.forTenant(APP_TENANT_ID);

  // 1. Player-owned saves collection: any signed-in player can read/write ONLY their own documents.
  await tenant.schemas.save({
    collection: "player_saves",
    version: 1,
    interfaces: {
      ownerField: "userId",
      authenticatedRead: true,
      authenticatedWrite: true,
    },
    fields: [
      { name: "userId", field: { _tag: "TextField", label: "User ID", required: true } },
      { name: "avatar", field: { _tag: "TextField", label: "Avatar", required: true } },
      { name: "streak", field: { _tag: "IntegerField", label: "Streak", required: false, min: 0 } },
    ],
  });
  await tenant.schemas.activate("player_saves", 1);

  // 2. Public leaderboard: anyone can read, only admins/workloads can write.
  await tenant.schemas.save({
    collection: "leaderboards",
    version: 1,
    interfaces: { publicRead: true },
    fields: [
      { name: "playerName", field: { _tag: "TextField", label: "Player Name", required: true } },
      { name: "score", field: { _tag: "IntegerField", label: "Score", required: true } },
    ],
  });
  await tenant.schemas.activate("leaderboards", 1);

  const call = (path, init = {}) => runtime.fetch(new Request(`https://play.zelavis.com/app${path}`, init));
  const jsonHeaders = (token) => ({
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });

  // Unauthenticated caller is refused on player_saves.
  assert.equal((await call("/collections/player_saves")).status, 401);

  // Player A creates a save without supplying userId -> automatically stamped to player_a.
  const createA = await call("/collections/player_saves", {
    method: "POST",
    headers: jsonHeaders("player-a"),
    body: JSON.stringify({ data: { avatar: "knight", streak: 5 } }),
  });
  assert.equal(createA.status, 201);
  const docA = await createA.json();
  assert.equal(docA.data.userId, "player_a");

  // Player A cannot spoof another player's userId on create.
  const spoofCreate = await call("/collections/player_saves", {
    method: "POST",
    headers: jsonHeaders("player-a"),
    body: JSON.stringify({ data: { userId: "player_b", avatar: "hacker", streak: 999 } }),
  });
  assert.equal(spoofCreate.status, 403);

  // Player B creates their own save.
  const createB = await call("/collections/player_saves", {
    method: "POST",
    headers: jsonHeaders("player-b"),
    body: JSON.stringify({ data: { avatar: "wizard", streak: 2 } }),
  });
  assert.equal(createB.status, 201);
  const docB = await createB.json();
  assert.equal(docB.data.userId, "player_b");

  // Player B's list and query only return Player B's documents.
  const listB = await (await call("/collections/player_saves", { headers: jsonHeaders("player-b") })).json();
  assert.equal(listB.documents.length, 1);
  assert.equal(listB.documents[0].id, docB.id);

  // Player B cannot get, update, or delete Player A's document.
  assert.equal((await call(`/collections/player_saves/${docA.id}`, { headers: jsonHeaders("player-b") })).status, 404);
  assert.equal((await call(`/collections/player_saves/${docA.id}`, {
    method: "PATCH",
    headers: jsonHeaders("player-b"),
    body: JSON.stringify({ data: { streak: 0 } }),
  })).status, 403);
  assert.equal((await call(`/collections/player_saves/${docA.id}`, {
    method: "DELETE",
    headers: jsonHeaders("player-b"),
  })).status, 403);

  // Player A cannot transfer ownership on update.
  assert.equal((await call(`/collections/player_saves/${docA.id}`, {
    method: "PATCH",
    headers: jsonHeaders("player-a"),
    body: JSON.stringify({ data: { userId: "player_b" } }),
  })).status, 403);

  // Player A can update their own document.
  const updateA = await call(`/collections/player_saves/${docA.id}`, {
    method: "PATCH",
    headers: jsonHeaders("player-a"),
    body: JSON.stringify({ data: { streak: 6 } }),
  });
  assert.equal(updateA.status, 200);
  assert.equal((await updateA.json()).data.streak, 6);

  // Admin with database.read sees both players' documents.
  const listAdmin = await (await call("/collections/player_saves", { headers: jsonHeaders("admin") })).json();
  assert.equal(listAdmin.documents.length, 2);

  // Public leaderboard: admin writes, anonymous reads, player write refused.
  assert.equal((await call("/collections/leaderboards", {
    method: "POST",
    headers: jsonHeaders("admin"),
    body: JSON.stringify({ data: { playerName: "Alice", score: 420 } }),
  })).status, 201);
  assert.equal((await call("/collections/leaderboards", {
    method: "POST",
    headers: jsonHeaders("player-a"),
    body: JSON.stringify({ data: { playerName: "Cheater", score: 999999 } }),
  })).status, 403);
  const publicBoard = await call("/collections/leaderboards");
  assert.equal(publicBoard.status, 200);
  assert.equal((await publicBoard.json()).documents.length, 1);
});

test("Caller-aware Function Workloads (`authenticatedInvoke`) receive verified principal & tenant documents", async (t) => {
  const { database, workloadsStore, runtime } = await setupGameBackend(t);
  const tenant = database.forTenant(APP_TENANT_ID);
  await tenant.documents.createCollection({ name: "rewards" });

  await workloadsStore.save({
    id: "fn_claim_reward",
    projectId: "lootbattles",
    type: "function",
    name: "claim-daily-reward",
    enabled: true,
    interfaces: { authenticatedInvoke: true },
    code: `export default async function handler(ctx) {
      const body = await ctx.request.json();
      const doc = await ctx.documents.insert({
        collection: "rewards",
        idempotencyKey: "daily-" + ctx.userId + "-" + body.day,
        data: { userId: ctx.userId, day: body.day, coins: 100 },
      });
      return { ok: true, userId: ctx.userId, rewardId: doc.id, coins: doc.data.coins };
    }`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const invoke = (token, body) => runtime.fetch(new Request("https://play.zelavis.com/app/workloads/functions/claim-daily-reward", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));

  // Anonymous call rejected with 401.
  assert.equal((await invoke(null, { day: "2026-12-29" })).status, 401);

  // Authenticated player invokes workload -> gets verified ctx.userId and atomic idempotent write.
  const first = await invoke("player-a", { day: "2026-12-29" });
  const firstBody = await first.json();
  assert.equal(first.status, 200, JSON.stringify(firstBody));
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.userId, "player_a");
  assert.equal(firstBody.coins, 100);

  // Retrying with same day hits idempotencyKey -> same rewardId, no duplicate coins.
  const retry = await invoke("player-a", { day: "2026-12-29" });
  assert.equal(retry.status, 200);
  const retryBody = await retry.json();
  assert.equal(retryBody.rewardId, firstBody.rewardId);

  const stored = await tenant.documents.findMany({ collection: "rewards" });
  assert.equal(stored.length, 1);
});
