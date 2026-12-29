import * as Effect from "effect/Effect";
import { request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { Socket } from "node:net";
import type { RequestConnectionUpgrade } from "../../core/runtime/connection-upgrade.js";
import { IntegrationFailure, present } from "../../core/runtime/effect-boundary.js";
import { nodeSiteResponse } from "./_node-site-fetch.js";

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

/** The upgrade one accepted handshake offers to the route that forwards it. `onJoined` runs before the first byte. */
export function createNodeConnectionUpgrade(
  server: Server, client: Duplex, head: Buffer, onJoined: () => void, limit = ZELAVIS_NODE_MAX_UPGRADED_CONNECTIONS,
): RequestConnectionUpgrade {
  const connections = joined.get(server) ?? new Set<Duplex>();
  joined.set(server, connections);
  return {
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
