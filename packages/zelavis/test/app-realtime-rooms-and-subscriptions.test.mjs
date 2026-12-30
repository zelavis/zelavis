import test from "node:test";
import assert from "node:assert/strict";
import { openTemporaryDatabase } from "./_database.mjs";
import { APP_TENANT_ID } from "../dist/db/index.js";
import { runtimeApiFor } from "../dist/db/runtime-api.js";
import { createAppCapabilitiesEndpointGroup } from "../dist/app/app-capabilities-service.js";
import { createMemoryWorkloadsStore } from "../dist/app/workloads/workloads-service.js";
import { createServiceRuntime } from "../dist/core/index.js";
import { createNodeHttpServer } from "../dist/adapters/network/node-http.js";
import { closeUpgradedConnections } from "../dist/adapters/network/_node-connection-upgrade.js";

async function startRealtimeServer(t) {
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
    ["admin", { id: "svc_admin", type: "service", roles: ["service"], permissions: ["database.read", "database.write", "workloads.manage"], grants: [] }],
  ]);

  const runtime = await createServiceRuntime({
    endpointGroups: [{
      ...appGroup,
      authenticators: [{
        name: "test-tokens",
        authenticate: ({ request }) => {
          const auth = request.headers.get("authorization");
          if (auth?.startsWith("Bearer ")) return principals.get(auth.slice(7));
          const token = new URL(request.url).searchParams.get("token");
          if (token) return principals.get(token);
          return undefined;
        },
      }],
    }],
  });

  const server = createNodeHttpServer(runtime);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(async () => {
    closeUpgradedConnections(server);
    await appGroup.context.close();
    await new Promise((resolve) => server.close(resolve));
  });

  return { database, workloadsStore, port, httpBase: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}` };
}

function nextMessage(ws, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMsg);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);
    const onMsg = (event) => {
      if (predicate(event.data)) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMsg);
        resolve(event.data);
      }
    };
    ws.addEventListener("message", onMsg);
  });
}

function openWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", (err) => reject(err), { once: true });
  });
}

test("Realtime Room workload runs authenticated binary WebSockets, tick loop, introspection, and DB writes", async (t) => {
  const { database, workloadsStore, httpBase, wsBase } = await startRealtimeServer(t);
  const tenant = database.forTenant(APP_TENANT_ID);
  await tenant.documents.createCollection({ name: "match_results" });

  await workloadsStore.save({
    id: "room_match",
    projectId: "lootbattles",
    type: "room",
    name: "match",
    enabled: true,
    interfaces: { publicRead: true, authenticatedInvoke: true },
    code: `
      export const tickHz = 50;
      export const idleCloseMs = 50;

      export function onCreate(ctx) {
        ctx.state.ticks = 0;
        ctx.state.joined = [];
      }

      export function onConnect(ctx, peer) {
        ctx.state.joined.push(peer.userId);
        peer.send(JSON.stringify({ type: "welcome", roomId: ctx.roomId, userId: peer.userId }));
      }

      export async function onMessage(ctx, peer, data) {
        if (data instanceof Uint8Array) {
          ctx.broadcast(data, { excludePeerId: peer.id });
          return;
        }
        const msg = JSON.parse(data);
        if (msg.type === "finish") {
          await ctx.documents.insert({
            collection: "match_results",
            data: { roomId: ctx.roomId, winner: peer.userId, ticks: ctx.state.ticks },
          });
          ctx.broadcast(JSON.stringify({ type: "finished", winner: peer.userId, ticks: ctx.state.ticks }));
        }
      }

      export function onTick(ctx) {
        ctx.state.ticks += 1;
      }
    `,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Unauthenticated HTTP upgrade request is refused with 401.
  const anonRes = await fetch(`${httpBase}/app/workloads/rooms/match/arena-1/ws`);
  assert.equal(anonRes.status, 401);

  // Two authenticated players connect to arena-1.
  const wsA = await openWs(`${wsBase}/app/workloads/rooms/match/arena-1/ws?token=player-a`);
  const welcomeA = JSON.parse(await nextMessage(wsA, (d) => typeof d === "string"));
  assert.deepEqual(welcomeA, { type: "welcome", roomId: "arena-1", userId: "player_a" });

  const wsB = await openWs(`${wsBase}/app/workloads/rooms/match/arena-1/ws?token=player-b`);
  const welcomeB = JSON.parse(await nextMessage(wsB, (d) => typeof d === "string"));
  assert.deepEqual(welcomeB, { type: "welcome", roomId: "arena-1", userId: "player_b" });

  // Binary 60 Hz-style frame from Player A arrives bit-for-bit intact on Player B.
  const binaryReceive = nextMessage(wsB, (d) => d instanceof ArrayBuffer);
  const packet = new Uint8Array([0x01, 0x42, 0xff, 0x00, 0x7f, 0x10]);
  wsA.send(packet);
  const gotBytes = new Uint8Array(await binaryReceive);
  assert.deepEqual([...gotBytes], [...packet]);

  // Wait briefly for the 50 Hz tick loop to advance in memory.
  await new Promise((resolve) => setTimeout(resolve, 90));

  // Public room listing & live room state introspection work via HTTP.
  const listRes = await fetch(`${httpBase}/app/workloads/rooms/match`);
  assert.equal(listRes.status, 200);
  const listed = await listRes.json();
  assert.equal(listed.rooms.length, 1);
  assert.equal(listed.rooms[0].roomId, "arena-1");
  assert.equal(listed.rooms[0].peers, 2);
  assert.equal(listed.rooms[0].tickHz, 50);

  const stateRes = await fetch(`${httpBase}/app/workloads/rooms/match/arena-1/state`);
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();
  assert.equal(state.active, true);
  assert.ok(state.state.ticks >= 2, `expected ticks >= 2, got ${state.state.ticks}`);

  // Room persists match result to Zelavis DB via ctx.documents.
  const finishedPromise = nextMessage(wsB, (d) => typeof d === "string" && d.includes('"finished"'));
  wsA.send(JSON.stringify({ type: "finish" }));
  const finished = JSON.parse(await finishedPromise);
  assert.equal(finished.winner, "player_a");

  const persisted = await tenant.documents.findMany({ collection: "match_results" });
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].data.winner, "player_a");

  wsA.close();
  wsB.close();
});

test("Multiplexed WebSocket live subscriptions enforce RLS ownerField and push live changes", async (t) => {
  const { database, wsBase } = await startRealtimeServer(t);
  const tenant = database.forTenant(APP_TENANT_ID);

  await tenant.documents.createCollection({ name: "player_saves" });
  await tenant.schemas.save({
    collection: "player_saves",
    version: 1,
    interfaces: { ownerField: "userId", authenticatedRead: true, authenticatedWrite: true },
    fields: [
      { name: "userId", field: { _tag: "TextField", label: "User ID", required: true } },
      { name: "coins", field: { _tag: "IntegerField", label: "Coins", required: true } },
    ],
  });
  await tenant.schemas.activate("player_saves", 1);

  await tenant.documents.insert({ collection: "player_saves", data: { userId: "player_a", coins: 50 } });
  await tenant.documents.insert({ collection: "player_saves", data: { userId: "player_b", coins: 999 } });

  const wsA = await openWs(`${wsBase}/app/realtime/ws?token=player-a&pollMs=30`);
  const ready = JSON.parse(await nextMessage(wsA));
  assert.equal(ready.type, "ready");
  assert.equal(ready.userId, "player_a");

  const snapshotPromise = nextMessage(wsA, (d) => typeof d === "string" && d.includes('"snapshot"'));
  wsA.send(JSON.stringify({ type: "subscribe", id: "my-saves", collection: "player_saves" }));
  const snapshot = JSON.parse(await snapshotPromise);
  assert.equal(snapshot.id, "my-saves");
  assert.equal(snapshot.documents.length, 1);
  assert.equal(snapshot.documents[0].data.userId, "player_a");
  assert.equal(snapshot.documents[0].data.coins, 50);

  // Live write for Player B must NOT be delivered to Player A; write for Player A MUST arrive.
  const changePromise = nextMessage(wsA, (d) => typeof d === "string" && d.includes('"change"'));
  await tenant.documents.insert({ collection: "player_saves", data: { userId: "player_b", coins: 1234 } });
  await tenant.documents.insert({ collection: "player_saves", data: { userId: "player_a", coins: 150 } });

  const change = JSON.parse(await changePromise);
  assert.equal(change.id, "my-saves");
  assert.equal(change.document.data.userId, "player_a");
  assert.equal(change.document.data.coins, 150);

  wsA.close();
});
