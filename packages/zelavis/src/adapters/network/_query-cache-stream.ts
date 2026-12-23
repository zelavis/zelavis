import { request } from "node:https";
import type { Socket } from "node:net";
import { Effect, Semaphore } from "effect";
import type { CachePeer } from "../../core/agent/query-cache.js";
import { StoreError } from "../../db/errors.js";
import { MAX_ENVELOPE } from "../../db/query-envelope.js";
import type { createCacheStorage } from "../agent/_query-cache.js";

export const CACHE_UPGRADE = "zelavis-query-cache-v1";
const EMPTY_REPLY = Buffer.alloc(4);
const NAME_BYTES = 50; // zv:q:1: followed by a base64url SHA-256 digest
const REQUEST_HEADER = 8 + NAME_BYTES;
const failed = (cause: string) => new StoreError({ op: "query-cache.stream", cause });

/** A single request in flight per socket. Both directions start with a
 * four-byte envelope length. Reject it before requesting any payload bytes. */
export function frameReader(headerBytes: number, receive: (header: Buffer, value: Buffer | undefined) => void, invalid: () => void) {
  const header = Buffer.allocUnsafe(headerBytes);
  let at = 0, offset = 0, value: Buffer | undefined;
  return (chunk: Buffer) => {
    let used = 0;
    if (at < headerBytes) {
      used = chunk.copy(header, at, 0, Math.min(chunk.length, headerBytes - at));
      at += used;
      if (at < headerBytes) return;
      const length = header.readUInt32BE();
      if (length > MAX_ENVELOPE || (length !== 0 && length < 29)) return invalid();
      // A complete frame can be consumed directly from the incoming slice.
      if (length && chunk.length - used === length) {
        at = 0;
        return receive(header, chunk.subarray(used));
      }
      value = length ? Buffer.allocUnsafe(length) : undefined;
    }
    if (chunk.length - used > (value?.length ?? 0) - offset) return invalid();
    if (value) {
      offset += chunk.copy(value, offset, used);
      if (offset < value.length) return;
    }
    at = offset = 0;
    receive(header, value);
    value = undefined;
  };
}

function send(socket: Socket, header: Buffer, value?: Buffer) {
  header.writeUInt32BE(value?.length ?? 0);
  if (!value) return socket.write(header);
  if (value.length < 16384) return socket.write(Buffer.concat([header, value]));
  socket.cork();
  socket.write(header);
  const ready = socket.write(value);
  socket.uncork();
  return ready;
}

export function serveCacheStream(socket: Socket, token: string, storage: ReturnType<typeof createCacheStorage>, ready: () => boolean) {
  return Effect.gen(function* () {
    const handle = yield* storage.authorize(token);
    if (!handle || !ready() || socket.destroyed) return;
    socket.setNoDelay(true);
    socket.setTimeout(30_000, () => socket.destroy());
    yield* Effect.callback<void>(resume => {
      const close = () => { socket.destroy(); };
      const receive = frameReader(REQUEST_HEADER, (header, value) => {
        const ttl = header.readUInt32BE(4);
        if (!ready() || (ttl === 0) !== (value === undefined)) return close();
        const result = handle({ op: value ? "put" : "get", id: header.toString("latin1", 8), ttl, value });
        if (result.status !== 200 || socket.destroyed) return close();
        if (!socket.write(result.frame ?? EMPTY_REPLY)) {
          socket.pause();
          socket.once("drain", () => socket.resume());
        }
      }, close);
      socket.once("close", () => resume(Effect.void));
      socket.on("data", (chunk: Buffer) => {
        // A failing trust or readiness callback must only close this session.
        try { receive(chunk); } catch { close(); }
      });
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: " + CACHE_UPGRADE + "\r\n\r\n");
      return Effect.sync(close);
    });
  }).pipe(Effect.ensuring(Effect.sync(() => { socket.destroy(); })));
}

function transact(socket: Socket, id: string, value: Buffer | undefined, ttl: number) {
  return Effect.callback<Buffer | undefined, StoreError>(resume => {
    const header = Buffer.allocUnsafe(REQUEST_HEADER);
    header.writeUInt32BE(ttl, 4);
    if (id.length !== NAME_BYTES || header.write(id, 8, "latin1") !== NAME_BYTES || socket.destroyed || !socket.writable) {
      return resume(Effect.fail(failed("Invalid request or closed stream")));
    }
    const cleanup = () => { socket.off("data", receive); socket.off("close", closed); socket.off("end", closed); };
    const closed = () => { cleanup(); resume(Effect.fail(failed("Invalid or incomplete response"))); };
    const receive = frameReader(4, (_, reply) => {
      if (value && reply) return closed();
      cleanup();
      resume(Effect.succeed(reply));
    }, closed);
    socket.on("data", receive).once("close", closed).once("end", closed);
    send(socket, header, value);
    return Effect.sync(cleanup);
  });
}

function connect(peer: CachePeer) {
  return Effect.callback<Socket, StoreError>(resume => {
    const url = new URL(peer.url);
    const req = request({
      hostname: url.hostname, port: url.port, path: "/v1/query-cache", method: "GET",
      ca: peer.caPem, rejectUnauthorized: true, agent: false,
      headers: { authorization: "Bearer " + peer.token, connection: "Upgrade", upgrade: CACHE_UPGRADE },
    });
    let cancelled = false;
    req.once("error", () => resume(Effect.fail(failed("Peer unavailable"))));
    req.once("response", response => { response.destroy(); resume(Effect.fail(failed("Upgrade refused"))); });
    req.once("upgrade", (response, socket, head) => {
      socket.once("error", () => socket.destroy());
      if (cancelled || head.length || response.statusCode !== 101 || response.headers.upgrade !== CACHE_UPGRADE) {
        socket.destroy();
        return resume(Effect.fail(failed("Invalid upgrade")));
      }
      socket.setNoDelay(true);
      resume(Effect.succeed(socket));
    });
    req.end();
    return Effect.sync(() => { cancelled = true; req.destroy(); });
  });
}

/** Timeout includes waiting for the socket. Discard a partially used stream on
 * interruption so its late reply can never satisfy a subsequent request. */
export function cacheStream(peer: CachePeer) {
  const gate = Semaphore.makeUnsafe(1);
  let current: Socket | undefined, closed = false;
  const connected = () => Boolean(current && !current.destroyed && !current.readableEnded);
  const disconnect = Effect.sync(() => { current?.destroy(); current = undefined; });
  const exchange = (id: string, value?: Buffer, ttl = 0) => gate.withPermit(Effect.gen(function* () {
    if (closed) return yield* failed("Peer evicted");
    if (!connected()) current = yield* connect(peer);
    if (closed) return yield* failed("Peer evicted during handshake");
    return yield* transact(current!, id, value, ttl);
  }).pipe(Effect.onError(() => disconnect)));
  return { connected, exchange, close: Effect.andThen(Effect.sync(() => { closed = true; }), disconnect) };
}
