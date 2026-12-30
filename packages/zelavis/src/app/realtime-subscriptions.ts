import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ZelavisPrincipal } from "../core/runtime/contracts.js";
import type { ZelavisWebSocketPeer } from "../core/runtime/connection-upgrade.js";
import { integration, present } from "../core/runtime/effect-boundary.js";
import { principalHasPermission } from "../core/runtime/request-dispatcher.js";
import type { StoredCollectionSchema } from "../db/schema/collection-schema.js";
import { compileCollectionSchemaCapabilities } from "../db/collection-capabilities.js";
import { isReservedCollectionName } from "../db/naming.js";
import type { EventCursor } from "../db/events.js";
import type { TenantRuntimeApi } from "../db/runtime-api.js";
import { isCapabilityVisibleInLens } from "../core/capabilities/index.js";

/**
 * Multiplexed WebSocket Live Collection Subscriptions (`GET /app/realtime/ws`).
 *
 * Brings Convex-style reactive table queries over a single persistent WebSocket:
 * clients subscribe to one or more collections, receive an initial RLS-filtered
 * snapshot, and then receive live `insert`/`update`/`delete` events as documents change.
 */

const MAX_SUBSCRIPTIONS_PER_SOCKET = 32;
const DEFAULT_POLL_MS = 100;
const DEFAULT_SNAPSHOT_LIMIT = 100;
const MAX_SNAPSHOT_LIMIT = 500;

const ClientControlMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("subscribe"),
    id: Schema.String,
    collection: Schema.String,
    documentId: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number),
    after: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("unsubscribe"),
    id: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("ping"),
  }),
]);
const decodeControlMessage = Schema.decodeUnknownOption(Schema.fromJsonString(ClientControlMessage));

interface ActiveSubscription {
  readonly id: string;
  readonly collection: string;
  readonly documentId?: string;
  readonly ownerField?: string;
  readonly enforceOwnerId?: string;
  cursor?: EventCursor;
}

function canReadWithPrincipal(
  schema: StoredCollectionSchema,
  principal: ZelavisPrincipal | undefined,
  appApiPrefix: string,
): { readonly allowed: boolean; readonly ownerField?: string; readonly enforceOwnerId?: string } {
  const compiled = compileCollectionSchemaCapabilities(schema, { appApiPrefix });
  const listCap = compiled.capabilities.find((cap) => cap.action === "list" || cap.action === "get");
  if (!listCap || !isCapabilityVisibleInLens(listCap, "rest")) {
    return { allowed: false };
  }
  const hasBroadRead =
    principal !== undefined &&
    principal.type !== "anonymous" &&
    principalHasPermission(principal, "database.read");
  if (hasBroadRead) {
    return { allowed: true };
  }
  const exposure = schema.interfaces;
  if (exposure?.publicRead === true) {
    return { allowed: true };
  }
  const isAuthenticated = principal !== undefined && principal.type !== "anonymous";
  if (!isAuthenticated) {
    return { allowed: false };
  }
  const ownerField = exposure?.ownerField?.trim();
  if (ownerField) {
    return { allowed: true, ownerField, enforceOwnerId: principal.id };
  }
  if (exposure?.authenticatedRead === true) {
    return { allowed: true };
  }
  return { allowed: false };
}

function sendJson(socket: ZelavisWebSocketPeer, payload: Record<string, unknown>): void {
  if (socket.readyState !== "open") return;
  socket.send(JSON.stringify(payload));
}

function documentMatchesOwner(
  doc: { readonly data?: Record<string, unknown> } | undefined,
  ownerField: string | undefined,
  enforceOwnerId: string | undefined,
): boolean {
  if (!ownerField || !enforceOwnerId) return true;
  if (!doc || !doc.data) return false;
  return doc.data[ownerField] === enforceOwnerId;
}

export function attachRealtimeSubscriptionsSocket(options: {
  readonly socket: ZelavisWebSocketPeer;
  readonly tenant: TenantRuntimeApi;
  readonly principal?: ZelavisPrincipal;
  readonly appApiPrefix: string;
  readonly pollMs?: number;
}): void {
  const { socket, tenant, principal, appApiPrefix } = options;
  const pollMs = Math.max(25, Math.min(2000, options.pollMs ?? DEFAULT_POLL_MS));
  const subscriptions = new Map<string, ActiveSubscription>();
  let polling = false;
  let closed = false;

  const pollOnce = () => {
    if (closed || polling || subscriptions.size === 0) return;
    polling = true;
    void present(
      Effect.gen(function* () {
        for (const sub of [...subscriptions.values()]) {
          if (closed || !subscriptions.has(sub.id)) break;
          const page = yield* integration(() =>
            tenant.events.read({
              collection: sub.collection,
              ...(sub.documentId ? { documentId: sub.documentId } : {}),
              ...(sub.cursor ? { after: sub.cursor } : {}),
              limit: 100,
            }),
          );
          if (page.cursor) sub.cursor = page.cursor;
          for (const event of page.events) {
            if (closed || !subscriptions.has(sub.id)) break;
            if (!event.documentId) continue;
            if (event.type === "document.deleted") {
              sendJson(socket, {
                type: "change",
                id: sub.id,
                collection: sub.collection,
                kind: event.type,
                documentId: event.documentId,
                cursor: event.cursor,
                at: event.timestamp,
              });
              continue;
            }
            const doc = yield* integration(() =>
              tenant.documents.findById({ collection: sub.collection, id: event.documentId! }),
            );
            if (!doc) continue;
            if (!documentMatchesOwner(doc, sub.ownerField, sub.enforceOwnerId)) continue;
            sendJson(socket, {
              type: "change",
              id: sub.id,
              collection: sub.collection,
              kind: event.type,
              documentId: event.documentId,
              document: doc,
              cursor: event.cursor,
              at: event.timestamp,
            });
          }
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            if (!closed) {
              console.warn("Realtime subscription poll failed.", String(cause));
            }
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            polling = false;
          }),
        ),
      ),
    );
  };

  const timer = setInterval(pollOnce, pollMs);
  timer.unref?.();

  const handleSubscribe = (msg: {
    readonly id: string;
    readonly collection: string;
    readonly documentId?: string;
    readonly limit?: number;
    readonly after?: string;
  }) => {
    void present(
      Effect.gen(function* () {
        if (!msg.id.trim()) {
          sendJson(socket, { type: "error", id: msg.id, code: "invalid_subscription", error: "Subscription id is required." });
          return;
        }
        if (subscriptions.size >= MAX_SUBSCRIPTIONS_PER_SOCKET && !subscriptions.has(msg.id)) {
          sendJson(socket, { type: "error", id: msg.id, code: "too_many_subscriptions", error: "Subscription limit reached." });
          return;
        }
        if (!msg.collection || isReservedCollectionName(msg.collection)) {
          sendJson(socket, { type: "error", id: msg.id, code: "not_found", error: `Collection "${msg.collection}" not found.` });
          return;
        }
        const activeSchema = yield* integration(() => tenant.schemas.getActive(msg.collection));
        if (!activeSchema) {
          sendJson(socket, { type: "error", id: msg.id, code: "not_found", error: `Collection "${msg.collection}" has no active schema.` });
          return;
        }
        const access = canReadWithPrincipal(activeSchema, principal, appApiPrefix);
        if (!access.allowed) {
          const anonymous = !principal || principal.type === "anonymous";
          sendJson(socket, {
            type: "error",
            id: msg.id,
            code: anonymous ? "unauthorized" : "forbidden",
            error: anonymous ? "Authentication is required." : "Missing required permission.",
          });
          return;
        }

        const limit = typeof msg.limit === "number" && Number.isFinite(msg.limit) && msg.limit > 0
          ? Math.min(MAX_SNAPSHOT_LIMIT, Math.floor(msg.limit))
          : DEFAULT_SNAPSHOT_LIMIT;

        // Read head cursor BEFORE snapshot so no writes between snapshot and first poll are missed.
        let cursor = msg.after as EventCursor | undefined;
        if (!cursor) {
          const head = yield* integration(() =>
            tenant.events.read({
              collection: msg.collection,
              ...(msg.documentId ? { documentId: msg.documentId } : {}),
              limit: 1000,
            }),
          );
          cursor = head.cursor;
        }

        let documents: ReadonlyArray<unknown>;
        if (msg.documentId) {
          const single = yield* integration(() =>
            tenant.documents.findById({ collection: msg.collection, id: msg.documentId! }),
          );
          documents = single && documentMatchesOwner(single, access.ownerField, access.enforceOwnerId) ? [single] : [];
        } else {
          const found = yield* integration(() =>
            tenant.documents.findMany({
              collection: msg.collection,
              ...(access.ownerField && access.enforceOwnerId
                ? { where: [{ path: access.ownerField, op: "eq" as const, value: access.enforceOwnerId }] }
                : {}),
              limit,
            }),
          );
          documents = found;
        }

        subscriptions.set(msg.id, {
          id: msg.id,
          collection: msg.collection,
          ...(msg.documentId ? { documentId: msg.documentId } : {}),
          ...(access.ownerField ? { ownerField: access.ownerField } : {}),
          ...(access.enforceOwnerId ? { enforceOwnerId: access.enforceOwnerId } : {}),
          ...(cursor ? { cursor } : {}),
        });

        sendJson(socket, {
          type: "snapshot",
          id: msg.id,
          collection: msg.collection,
          documents,
          ...(cursor ? { cursor } : {}),
        });
      }).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            sendJson(socket, { type: "error", id: msg.id, code: "subscribe_failed", error: "Failed to subscribe to collection." });
          }),
        ),
      ),
    );
  };

  socket.onMessage((raw) => {
    if (closed) return;
    if (typeof raw !== "string") {
      sendJson(socket, { type: "error", code: "invalid_frame", error: "Realtime subscriptions expect JSON text frames." });
      return;
    }
    const decoded = decodeControlMessage(raw);
    if (decoded._tag === "None") {
      sendJson(socket, { type: "error", code: "invalid_message", error: "Malformed subscription control message." });
      return;
    }
    const msg = decoded.value;
    if (msg.type === "ping") {
      sendJson(socket, { type: "pong", at: Date.now() });
      return;
    }
    if (msg.type === "unsubscribe") {
      subscriptions.delete(msg.id);
      sendJson(socket, { type: "unsubscribed", id: msg.id });
      return;
    }
    handleSubscribe(msg);
  });

  socket.onClose(() => {
    closed = true;
    clearInterval(timer);
    subscriptions.clear();
  });

  sendJson(socket, {
    type: "ready",
    userId: principal && principal.type !== "anonymous" ? principal.id : null,
  });
}
