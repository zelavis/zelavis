import * as Effect from "effect/Effect";
import { createHash, randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { Socket } from "node:net";
import type {
  RequestConnectionUpgrade,
  ZelavisWebSocketAcceptOptions,
  ZelavisWebSocketPeer,
} from "../../core/runtime/connection-upgrade.js";
import { IntegrationFailure, present } from "../../core/runtime/effect-boundary.js";
import { nodeSiteResponse } from "./_node-site-fetch.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_WS_CONTROL_PAYLOAD_BYTES = 125;

/** WebSockets one listener holds at a time, handshakes under way included. Each costs two sockets; past this a handshake is answered 503. */
export const ZELAVIS_NODE_MAX_UPGRADED_CONNECTIONS = 10_000;
/** An application that vanished without closing is noticed by TCP, since an open WebSocket may be silent for long. */
const KEEP_ALIVE_PROBE_MS = 30_000;
/** A WebSocket has no use for a half-closed connection: once one side ends, the other gets this long to say goodbye. */
const HALF_CLOSED_MS = 2_000;

/** The visitor's side of every WebSocket, by listener: Node stops tracking a socket once it is upgraded. */
const joined = new WeakMap<Server, Set<Duplex>>();

/** Only a WebSocket handshake. Any other `Upgrade` offer (`h2c`, for example) may be ignored, and is. */
export function isWebSocketHandshake(request: Pick<IncomingMessage, "method" | "headers">): boolean {
  return request.method === "GET" && request.headers.upgrade?.trim().toLowerCase() === "websocket";
}

/** Ends the WebSockets of a listener that is closing. They never finish by themselves. */
export function closeUpgradedConnections(server: Server): void {
  for (const client of joined.get(server) ?? []) client.destroy();
}

function prepareForLiveTraffic(socket: Duplex): void {
  if (!(socket instanceof Socket)) return;
  // Small frequent messages must leave at once: waiting to fill a packet delays each one by up to a delayed ACK.
  socket.setNoDelay(true);
  socket.setKeepAlive(true, KEEP_ALIVE_PROBE_MS);
  socket.setTimeout(0);
}

/** The visitor sees the application's own handshake answer, and none of its other headers. */
function acceptedHandshake(answer: IncomingMessage): string {
  const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
  for (let i = 0; i < answer.rawHeaders.length; i += 2) {
    const name = answer.rawHeaders[i]!;
    if (name.toLowerCase().startsWith("sec-websocket-")) lines.push(`${name}: ${answer.rawHeaders[i + 1]!}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
}

function encodeServerFrame(opcode: number, payload: Uint8Array): Buffer {
  const length = payload.byteLength;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = length;
  } else if (length < 65_536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return length === 0 ? header : Buffer.concat([header, payload]);
}

function createNodeWebSocketPeer(
  client: Duplex,
  head: Buffer,
  maxPayloadBytes: number,
): ZelavisWebSocketPeer {
  const id = randomUUID();
  let state: "open" | "closed" = "open";
  const messageListeners = new Set<(data: string | Uint8Array) => void>();
  const closeListeners = new Set<(code: number, reason: string) => void>();
  let buffered: Buffer = Buffer.alloc(0);
  let fragmentedOpcode: number | undefined;
  let fragmentedChunks: Buffer[] = [];
  let fragmentedBytes = 0;

  const notifyClose = (code: number, reason: string) => {
    if (state === "closed") return;
    state = "closed";
    for (const listener of [...closeListeners]) {
      try {
        listener(code, reason);
      } catch (cause) {
        console.warn("WebSocket close listener failed.", cause instanceof Error ? cause.name : "unknown error");
      }
    }
    messageListeners.clear();
    closeListeners.clear();
  };

  const writeFrame = (opcode: number, payload: Uint8Array) => {
    if (state === "closed" || client.destroyed || !client.writable) return;
    try {
      client.write(encodeServerFrame(opcode, payload));
    } catch (cause) {
      console.warn("WebSocket frame write failed.", cause instanceof Error ? cause.name : "unknown error");
      client.destroy();
    }
  };

  const closePeer = (code = 1000, reason = "") => {
    if (state === "closed") return;
    const reasonBytes = Buffer.from(reason, "utf8").subarray(0, MAX_WS_CONTROL_PAYLOAD_BYTES - 2);
    const payload = Buffer.allocUnsafe(2 + reasonBytes.length);
    payload.writeUInt16BE(code, 0);
    reasonBytes.copy(payload, 2);
    writeFrame(0x8, payload);
    notifyClose(code, reasonBytes.toString("utf8"));
    client.end();
  };

  const emitMessage = (opcode: number, payload: Buffer) => {
    const value: string | Uint8Array = opcode === 0x1
      ? payload.toString("utf8")
      : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    for (const listener of [...messageListeners]) {
      try {
        listener(value);
      } catch (cause) {
        console.warn("WebSocket message listener failed.", cause instanceof Error ? cause.name : "unknown error");
      }
    }
  };

  const drainFrames = () => {
    while (state === "open" && buffered.length >= 2) {
      const b0 = buffered[0]!;
      const b1 = buffered[1]!;
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        closePeer(1002, "Protocol error");
        return;
      }
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        const big = buffered.readBigUInt64BE(2);
        if (big > BigInt(maxPayloadBytes)) {
          closePeer(1009, "Message too big");
          return;
        }
        length = Number(big);
        offset = 10;
      }
      if (length > maxPayloadBytes) {
        closePeer(1009, "Message too big");
        return;
      }
      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || length > MAX_WS_CONTROL_PAYLOAD_BYTES)) {
        closePeer(1002, "Invalid control frame");
        return;
      }
      const frameEnd = offset + 4 + length;
      if (buffered.length < frameEnd) return;

      const mask0 = buffered[offset]!;
      const mask1 = buffered[offset + 1]!;
      const mask2 = buffered[offset + 2]!;
      const mask3 = buffered[offset + 3]!;
      const payload = Buffer.allocUnsafe(length);
      const dataStart = offset + 4;
      for (let i = 0; i < length; i++) {
        const m = (i & 3) === 0 ? mask0 : (i & 3) === 1 ? mask1 : (i & 3) === 2 ? mask2 : mask3;
        payload[i] = buffered[dataStart + i]! ^ m;
      }
      buffered = buffered.subarray(frameEnd);

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        closePeer(code, reason);
        return;
      }
      if (opcode === 0x9) {
        writeFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fragmentedOpcode !== undefined) {
          closePeer(1002, "Unexpected data frame during fragmentation");
          return;
        }
        if (fin) {
          emitMessage(opcode, payload);
        } else {
          fragmentedOpcode = opcode;
          fragmentedChunks = [payload];
          fragmentedBytes = payload.length;
        }
        continue;
      }
      if (opcode === 0x0) {
        if (fragmentedOpcode === undefined) {
          closePeer(1002, "Unexpected continuation frame");
          return;
        }
        fragmentedBytes += payload.length;
        if (fragmentedBytes > maxPayloadBytes) {
          closePeer(1009, "Message too big");
          return;
        }
        fragmentedChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragmentedChunks, fragmentedBytes);
          const op = fragmentedOpcode;
          fragmentedOpcode = undefined;
          fragmentedChunks = [];
          fragmentedBytes = 0;
          emitMessage(op, full);
        }
        continue;
      }
      closePeer(1002, "Unsupported opcode");
      return;
    }
  };

  client.on("data", (chunk: Buffer) => {
    if (state === "closed") return;
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
    drainFrames();
  });
  client.once("close", () => notifyClose(1006, ""));
  client.once("end", () => notifyClose(1000, ""));

  if (head.length > 0) {
    buffered = Buffer.from(head);
    queueMicrotask(() => drainFrames());
  }

  return {
    id,
    get readyState() {
      return state;
    },
    send(data) {
      if (typeof data === "string") {
        writeFrame(0x1, Buffer.from(data, "utf8"));
      } else {
        writeFrame(0x2, data);
      }
    },
    close: closePeer,
    onMessage(listener) {
      messageListeners.add(listener);
      return () => { messageListeners.delete(listener); };
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => { closeListeners.delete(listener); };
    },
  };
}

/** The upgrade one accepted handshake offers to the route that forwards or accepts it. `onJoined` runs before the first byte. */
export function createNodeConnectionUpgrade(
  server: Server,
  client: Duplex,
  head: Buffer,
  onJoined: () => void,
  limit = ZELAVIS_NODE_MAX_UPGRADED_CONNECTIONS,
  requestHeaders?: IncomingHttpHeaders,
): RequestConnectionUpgrade {
  const connections = joined.get(server) ?? new Set<Duplex>();
  joined.set(server, connections);
  let consumed = false;
  return {
    accept: (options?: ZelavisWebSocketAcceptOptions) => present(Effect.sync(() => {
      if (consumed) {
        throw new Error("WebSocket upgrade has already been consumed.");
      }
      if (client.destroyed) {
        throw new Error("The visitor left before the handshake.");
      }
      if (connections.size >= limit) {
        throw new Error("Too many open WebSocket connections.");
      }
      const rawKey = requestHeaders?.["sec-websocket-key"];
      const key = (Array.isArray(rawKey) ? rawKey[0] : rawKey)?.trim();
      if (!key) {
        throw new Error("Missing Sec-WebSocket-Key header.");
      }
      consumed = true;
      connections.add(client);
      client.once("close", () => connections.delete(client));
      const acceptKey = createHash("sha1").update(key + WS_GUID).digest("base64");
      const lines = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${acceptKey}`,
      ];
      if (options?.protocol) {
        lines.push(`Sec-WebSocket-Protocol: ${options.protocol}`);
      }
      onJoined();
      prepareForLiveTraffic(client);
      client.write(`${lines.join("\r\n")}\r\n\r\n`);
      const maxBytes = options?.maxPayloadBytes && options.maxPayloadBytes > 0
        ? options.maxPayloadBytes
        : DEFAULT_MAX_WS_PAYLOAD_BYTES;
      return createNodeWebSocketPeer(client, head, maxBytes);
    })),
    connect: (target, headers, signal) => present(Effect.callback<Response | undefined, IntegrationFailure>((resume) => {
      if (client.destroyed) {
        resume(Effect.fail(new IntegrationFailure(new Error("The visitor left before the handshake."))));
        return;
      }
      if (connections.size >= limit) {
        resume(Effect.succeed(new Response("Too many open connections.", { status: 503, headers: { "retry-after": "5" } })));
        return;
      }
      // Taken before the application is asked, so simultaneous handshakes cannot pass the limit together. A refused
      // visitor gives it back as well: its connection closes with the response.
      connections.add(client);
      client.once("close", () => connections.delete(client));
      const outbound = httpRequest(target, {
        agent: false,
        headers: { ...Object.fromEntries(headers), connection: "Upgrade", upgrade: "websocket" },
      });
      const abort = () => { outbound.destroy(signal.reason instanceof Error ? signal.reason : new Error("The handshake was abandoned.")); };
      // Not Node's own `signal` option: that would also end the joined connection when the handshake deadline passes.
      const handshakeEnded = () => signal.removeEventListener("abort", abort);
      outbound.once("error", (error) => { handshakeEnded(); resume(Effect.fail(new IntegrationFailure(error))); });
      outbound.once("response", (incoming) => { handshakeEnded(); resume(Effect.succeed(nodeSiteResponse(incoming))); });
      outbound.once("upgrade", (answer, application, applicationHead) => {
        handshakeEnded();
        application.once("error", () => client.destroy());
        if (client.destroyed || answer.headers.upgrade?.trim().toLowerCase() !== "websocket") {
          application.destroy();
          resume(Effect.fail(new IntegrationFailure(new Error("The WebSocket handshake could not be completed."))));
          return;
        }
        client.once("close", () => application.destroy());
        application.once("close", () => client.destroy());
        for (const side of [client, application]) side.once("end", () => {
          const ended = setTimeout(() => { client.destroy(); application.destroy(); }, HALF_CLOSED_MS);
          client.once("close", () => clearTimeout(ended));
        });
        onJoined();
        for (const socket of [client, application]) prepareForLiveTraffic(socket);
        client.write(acceptedHandshake(answer));
        if (applicationHead.length > 0) client.write(applicationHead);
        if (head.length > 0) application.write(head);
        client.pipe(application);
        application.pipe(client);
        resume(Effect.succeed(undefined));
      });
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });
      outbound.end();
      return Effect.sync(() => { handshakeEnded(); outbound.destroy(); });
    })),
  };
}
