import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import type { ZelavisPrincipal } from "../../core/runtime/contracts.js";
import type { ZelavisWebSocketPeer } from "../../core/runtime/connection-upgrade.js";
import { integration, integrationValue, present, unwrapFailure } from "../../core/runtime/effect-boundary.js";
import type { DatabaseRuntimeApi, TenantRuntimeApi } from "../../db/runtime-api.js";
import type { WorkloadDefinition } from "./workloads-service.js";

/**
 * In-memory Realtime Room Hub for `type: "room"` workloads.
 *
 * A room runs hot simulation state in RAM (supporting 20–60 Hz fixed-timestep loops
 * and binary or JSON WebSocket frames) with zero per-frame disk fsyncs, while still
 * giving handlers direct access to the Project's transactional database (`ctx.documents`,
 * `ctx.entities`, `ctx.database`) and authenticated Zelavis Auth principals (`peer.userId`).
 */

export const MAX_REALTIME_ROOMS = 1024;
export const MAX_PEERS_PER_ROOM = 256;
export const MAX_ROOM_TICK_HZ = 60;
const DEFAULT_IDLE_CLOSE_MS = 5_000;
const MAX_IDLE_CLOSE_MS = 300_000;

export interface RealtimeRoomPeer {
  readonly id: string;
  readonly userId: string | undefined;
  readonly principal: ZelavisPrincipal | undefined;
  /** Mutable per-connection metadata owned by the room workload. */
  readonly meta: Record<string, unknown>;
  readonly readyState: "open" | "closed";
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeRoomContext {
  readonly roomId: string;
  readonly tenantId: string;
  readonly projectId: string;
  readonly workload: WorkloadDefinition;
  /** Mutable hot in-memory state owned by this room instance. */
  readonly state: Record<string, unknown>;
  readonly peers: ReadonlyMap<string, RealtimeRoomPeer>;
  readonly tenant?: TenantRuntimeApi;
  readonly documents?: TenantRuntimeApi["documents"];
  readonly entities?: TenantRuntimeApi["entities"];
  readonly database?: DatabaseRuntimeApi;
  broadcast(data: string | Uint8Array, options?: { readonly excludePeerId?: string }): void;
  send(peerId: string, data: string | Uint8Array): boolean;
  closeAll(code?: number, reason?: string): void;
  setTickHz(hz: number): void;
}

export interface RealtimeRoomModule {
  readonly tickHz?: number;
  readonly idleCloseMs?: number;
  readonly onCreate?: (ctx: RealtimeRoomContext) => unknown;
  readonly onConnect?: (ctx: RealtimeRoomContext, peer: RealtimeRoomPeer) => unknown;
  readonly onMessage?: (ctx: RealtimeRoomContext, peer: RealtimeRoomPeer, data: string | Uint8Array) => unknown;
  readonly onTick?: (ctx: RealtimeRoomContext, dtMs: number) => unknown;
  readonly onDisconnect?: (ctx: RealtimeRoomContext, peer: RealtimeRoomPeer, code: number, reason: string) => unknown;
  readonly onDestroy?: (ctx: RealtimeRoomContext) => unknown;
}

export interface RealtimeRoomSummary {
  readonly roomId: string;
  readonly workloadName: string;
  readonly tenantId: string;
  readonly peers: number;
  readonly tickHz: number;
  readonly createdAt: string;
}

export interface RealtimeRoomSnapshot extends RealtimeRoomSummary {
  readonly active: boolean;
  readonly state: Record<string, unknown>;
}

export class RealtimeRoomError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RealtimeRoomError";
    this.status = status;
  }
}

interface LiveRoomInstance {
  readonly key: string;
  readonly roomId: string;
  readonly workloadName: string;
  readonly tenantId: string;
  readonly createdAt: string;
  readonly codeDigest: string;
  readonly module: RealtimeRoomModule;
  readonly context: RealtimeRoomContext;
  readonly peers: Map<string, RealtimeRoomPeer>;
  tickHz: number;
  tickTimer?: ReturnType<typeof setInterval>;
  lastTickAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  destroyed: boolean;
}

function clampTickHz(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_ROOM_TICK_HZ, Math.max(1, value));
}

function clampIdleCloseMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return DEFAULT_IDLE_CLOSE_MS;
  return Math.min(MAX_IDLE_CLOSE_MS, Math.max(0, Math.floor(value)));
}

function codeHash(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex").slice(0, 16);
}

function createRoomModuleDataUrl(workload: WorkloadDefinition, digest: string): string {
  const source = `${workload.code}\n// zelavis-room:${workload.id}:${digest}\n`;
  return `data:text/javascript;base64,${Buffer.from(source, "utf8").toString("base64")}`;
}

function resolveRoomModule(raw: Record<string, unknown>): RealtimeRoomModule {
  const candidate =
    raw.default && typeof raw.default === "object"
      ? (raw.default as Record<string, unknown>)
      : raw;
  const pickFn = (name: string) =>
    typeof candidate[name] === "function"
      ? (candidate[name] as (...args: unknown[]) => unknown)
      : typeof raw[name] === "function"
        ? (raw[name] as (...args: unknown[]) => unknown)
        : undefined;
  return {
    ...(typeof candidate.tickHz === "number" ? { tickHz: candidate.tickHz } : typeof raw.tickHz === "number" ? { tickHz: raw.tickHz } : {}),
    ...(typeof candidate.idleCloseMs === "number" ? { idleCloseMs: candidate.idleCloseMs } : typeof raw.idleCloseMs === "number" ? { idleCloseMs: raw.idleCloseMs } : {}),
    ...(pickFn("onCreate") ? { onCreate: pickFn("onCreate") as RealtimeRoomModule["onCreate"] } : {}),
    ...(pickFn("onConnect") ? { onConnect: pickFn("onConnect") as RealtimeRoomModule["onConnect"] } : {}),
    ...(pickFn("onMessage") ? { onMessage: pickFn("onMessage") as RealtimeRoomModule["onMessage"] } : {}),
    ...(pickFn("onTick") ? { onTick: pickFn("onTick") as RealtimeRoomModule["onTick"] } : {}),
    ...(pickFn("onDisconnect") ? { onDisconnect: pickFn("onDisconnect") as RealtimeRoomModule["onDisconnect"] } : {}),
    ...(pickFn("onDestroy") ? { onDestroy: pickFn("onDestroy") as RealtimeRoomModule["onDestroy"] } : {}),
  };
}

function runRoomHook(label: string, invoke: () => unknown): void {
  try {
    const out = invoke();
    if (out && typeof (out as { readonly catch?: unknown }).catch === "function") {
      (out as { readonly catch: (onRejected: (cause: unknown) => void) => void }).catch((cause) => {
        console.warn(`Realtime room hook "${label}" rejected.`, cause instanceof Error ? cause.message || cause.name : String(cause));
      });
    }
  } catch (cause) {
    console.warn(`Realtime room hook "${label}" threw.`, cause instanceof Error ? cause.message || cause.name : String(cause));
  }
}

export interface RealtimeRoomHub {
  connect(input: {
    readonly workload: WorkloadDefinition;
    readonly roomId: string;
    readonly tenantId: string;
    readonly tenant?: TenantRuntimeApi;
    readonly database?: DatabaseRuntimeApi;
    readonly principal?: ZelavisPrincipal;
    readonly socket: ZelavisWebSocketPeer;
  }): Promise<{ readonly roomId: string; readonly peerId: string }>;
  listRooms(workloadName: string, tenantId: string): readonly RealtimeRoomSummary[];
  getRoomState(workloadName: string, tenantId: string, roomId: string): RealtimeRoomSnapshot;
  close(): Promise<void>;
}

export function createRealtimeRoomHub(): RealtimeRoomHub {
  const rooms = new Map<string, LiveRoomInstance>();
  const moduleCache = new Map<string, RealtimeRoomModule>();

  const roomKey = (tenantId: string, workloadName: string, roomId: string) =>
    `${tenantId}\u0000${workloadName}\u0000${roomId}`;

  const stopTickLoop = (instance: LiveRoomInstance) => {
    if (instance.tickTimer !== undefined) {
      clearInterval(instance.tickTimer);
      instance.tickTimer = undefined;
    }
  };

  const startTickLoop = (instance: LiveRoomInstance, hz: number) => {
    stopTickLoop(instance);
    const clamped = clampTickHz(hz);
    instance.tickHz = clamped;
    if (clamped <= 0 || !instance.module.onTick || instance.destroyed) return;
    const intervalMs = Math.max(1, Math.round(1000 / clamped));
    instance.lastTickAt = Date.now();
    instance.tickTimer = setInterval(() => {
      if (instance.destroyed || instance.peers.size === 0) return;
      const nowMs = Date.now();
      const dtMs = Math.max(0, nowMs - instance.lastTickAt);
      instance.lastTickAt = nowMs;
      // Direct synchronous invocation on the hot tick loop (zero Effect overhead at 60 Hz).
      runRoomHook(`${instance.workloadName}.onTick`, () => instance.module.onTick!(instance.context, dtMs));
    }, intervalMs);
    instance.tickTimer.unref?.();
  };

  const destroyRoom = (instance: LiveRoomInstance) => {
    if (instance.destroyed) return;
    instance.destroyed = true;
    stopTickLoop(instance);
    if (instance.idleTimer !== undefined) {
      clearTimeout(instance.idleTimer);
      instance.idleTimer = undefined;
    }
    rooms.delete(instance.key);
    for (const peer of [...instance.peers.values()]) {
      peer.close(1001, "Room closed");
    }
    instance.peers.clear();
    if (instance.module.onDestroy) {
      runRoomHook(`${instance.workloadName}.onDestroy`, () => instance.module.onDestroy!(instance.context));
    }
  };

  const scheduleIdleClose = (instance: LiveRoomInstance) => {
    if (instance.idleTimer !== undefined) clearTimeout(instance.idleTimer);
    const delayMs = clampIdleCloseMs(instance.module.idleCloseMs);
    if (delayMs === 0) {
      destroyRoom(instance);
      return;
    }
    instance.idleTimer = setTimeout(() => {
      instance.idleTimer = undefined;
      if (instance.peers.size === 0) destroyRoom(instance);
    }, delayMs);
    instance.idleTimer.unref?.();
  };

  const loadModule = (workload: WorkloadDefinition) =>
    Effect.gen(function* () {
      const digest = codeHash(workload.code);
      const cacheKey = `${workload.id}:${digest}`;
      const cached = moduleCache.get(cacheKey);
      if (cached) return { digest, mod: cached };
      const imported = yield* integration(() => import(createRoomModuleDataUrl(workload, digest)));
      const mod = resolveRoomModule(imported as Record<string, unknown>);
      moduleCache.set(cacheKey, mod);
      return { digest, mod };
    });

  return {
    connect(input) {
      return present(
        Effect.gen(function* () {
          const { workload, roomId, tenantId, tenant, database, principal, socket } = input;
          if (workload.type !== "room") {
            throw new RealtimeRoomError(400, `Workload "${workload.name}" is not a realtime room.`);
          }
          if (!workload.enabled) {
            throw new RealtimeRoomError(404, `Room workload "${workload.name}" is disabled.`);
          }
          const key = roomKey(tenantId, workload.name, roomId);
          let instance = rooms.get(key);
          if (!instance) {
            if (rooms.size >= MAX_REALTIME_ROOMS) {
              throw new RealtimeRoomError(503, "Active realtime room capacity reached.");
            }
            const { digest, mod } = yield* loadModule(workload);
            const peers = new Map<string, RealtimeRoomPeer>();
            const state: Record<string, unknown> = {};
            const created: LiveRoomInstance = {
              key,
              roomId,
              workloadName: workload.name,
              tenantId,
              createdAt: new Date().toISOString(),
              codeDigest: digest,
              module: mod,
              peers,
              tickHz: 0,
              lastTickAt: Date.now(),
              destroyed: false,
              context: {
                roomId,
                tenantId,
                projectId: workload.projectId,
                workload,
                state,
                peers,
                tenant,
                documents: tenant?.documents,
                entities: tenant?.entities,
                database,
                broadcast(data, options) {
                  const exclude = options?.excludePeerId;
                  for (const peer of peers.values()) {
                    if (exclude !== undefined && peer.id === exclude) continue;
                    peer.send(data);
                  }
                },
                send(peerId, data) {
                  const target = peers.get(peerId);
                  if (!target) return false;
                  target.send(data);
                  return true;
                },
                closeAll(code = 1000, reason = "Room closed") {
                  for (const peer of [...peers.values()]) peer.close(code, reason);
                },
                setTickHz(hz) {
                  startTickLoop(created, hz);
                },
              },
            };
            rooms.set(key, created);
            if (mod.onCreate) {
              yield* integrationValue(mod.onCreate(created.context)).pipe(
                Effect.catch((failure) => {
                  destroyRoom(created);
                  return Effect.fail(new RealtimeRoomError(500, `Room onCreate failed: ${String(unwrapFailure(failure))}`));
                }),
              );
            }
            if (mod.tickHz && mod.tickHz > 0) {
              startTickLoop(created, mod.tickHz);
            }
            instance = created;
          }

          if (instance.peers.size >= MAX_PEERS_PER_ROOM) {
            socket.close(1013, "Room is full");
            throw new RealtimeRoomError(503, "Room peer capacity reached.");
          }
          if (instance.idleTimer !== undefined) {
            clearTimeout(instance.idleTimer);
            instance.idleTimer = undefined;
          }

          const userId = principal && principal.type !== "anonymous" ? principal.id : undefined;
          const roomPeer: RealtimeRoomPeer = {
            id: socket.id,
            userId,
            principal,
            meta: {},
            get readyState() {
              return socket.readyState;
            },
            send: (data) => socket.send(data),
            close: (code, reason) => socket.close(code, reason),
          };

          const activeRoom = instance;
          activeRoom.peers.set(roomPeer.id, roomPeer);

          socket.onMessage((data) => {
            if (activeRoom.destroyed) return;
            if (activeRoom.module.onMessage) {
              runRoomHook(`${activeRoom.workloadName}.onMessage`, () =>
                activeRoom.module.onMessage!(activeRoom.context, roomPeer, data),
              );
            }
          });

          socket.onClose((code, reason) => {
            if (!activeRoom.peers.delete(roomPeer.id)) return;
            if (activeRoom.module.onDisconnect) {
              runRoomHook(`${activeRoom.workloadName}.onDisconnect`, () =>
                activeRoom.module.onDisconnect!(activeRoom.context, roomPeer, code, reason),
              );
            }
            if (activeRoom.peers.size === 0 && !activeRoom.destroyed) {
              scheduleIdleClose(activeRoom);
            }
          });

          if (activeRoom.module.onConnect) {
            runRoomHook(`${activeRoom.workloadName}.onConnect`, () =>
              activeRoom.module.onConnect!(activeRoom.context, roomPeer),
            );
          }

          return { roomId, peerId: roomPeer.id };
        }),
      );
    },

    listRooms(workloadName, tenantId) {
      const out: RealtimeRoomSummary[] = [];
      for (const room of rooms.values()) {
        if (room.destroyed || room.workloadName !== workloadName || room.tenantId !== tenantId) continue;
        out.push({
          roomId: room.roomId,
          workloadName: room.workloadName,
          tenantId: room.tenantId,
          peers: room.peers.size,
          tickHz: room.tickHz,
          createdAt: room.createdAt,
        });
      }
      out.sort((left, right) => left.roomId.localeCompare(right.roomId));
      return out;
    },

    getRoomState(workloadName, tenantId, roomId) {
      const instance = rooms.get(roomKey(tenantId, workloadName, roomId));
      if (!instance || instance.destroyed) {
        return {
          roomId,
          workloadName,
          tenantId,
          active: false,
          peers: 0,
          tickHz: 0,
          createdAt: "",
          state: {},
        };
      }
      let cloned: Record<string, unknown> = {};
      try {
        cloned = structuredClone(instance.context.state);
      } catch (cause) {
        console.warn("Realtime room state could not be structured-cloned.", cause instanceof Error ? cause.name : "unknown error");
      }
      return {
        roomId: instance.roomId,
        workloadName: instance.workloadName,
        tenantId: instance.tenantId,
        active: true,
        peers: instance.peers.size,
        tickHz: instance.tickHz,
        createdAt: instance.createdAt,
        state: cloned,
      };
    },

    close() {
      return present(
        Effect.sync(() => {
          for (const room of [...rooms.values()]) {
            destroyRoom(room);
          }
          rooms.clear();
          moduleCache.clear();
        }),
      );
    },
  };
}
