import { createServer, ServerResponse } from "node:http";
import * as Effect from "effect/Effect";
import { integration } from "../../core/runtime/effect-boundary.js";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { ZelavisServerRuntime } from "../../core/runtime/contracts.js";
import { sendNodeLikeResponse, toNodeLikeWebRequest } from "./node-http-shared.js";
import { normalizeClientAddress, setRequestClientAddress } from "../../core/runtime/client-address.js";
import { setRequestConnectionUpgrade } from "../../core/runtime/connection-upgrade.js";
import { createNodeConnectionUpgrade, isWebSocketHandshake } from "./_node-connection-upgrade.js";

/**
 * Connection budgets for a directly exposed Node HTTP server.
 *
 * Node's defaults are generous for a trusted reverse-proxy deployment but leave
 * a directly reachable Platform open to slow-header and idle-connection abuse.
 * Hosts behind a proxy can raise these on the returned server.
 */
export const ZELAVIS_NODE_HTTP_TIMEOUTS = Object.freeze({
  /** Time allowed to receive the complete request headers. */
  headersTimeout: 20_000,
  /** Time allowed to receive the complete request. */
  requestTimeout: 60_000,
  /** Idle keep-alive time before the socket is closed. */
  keepAliveTimeout: 5_000,
  /** Maximum number of request headers. */
  maxHeadersCount: 200,
});

/**
 * Sends a last-resort response when request handling throws.
 *
 * If headers are already on the wire the response cannot be rewritten, so the
 * socket is destroyed instead — the alternative is a client that waits forever.
 */
function failClosed(response: ServerResponse, status: number): void {
  try {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.statusCode = status;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({ error: status === 400 ? "Bad request" : "Internal error" }),
    );
  } catch {
    // The socket is already gone; nothing further to do.
    try {
      response.destroy();
    } catch (cause) {
      // Preserve the original response failure; report failed socket cleanup.
      console.warn("HTTP response socket cleanup failed.", cause instanceof Error ? cause.name : "unknown error");
    }
  }
}

/** The header Zelavis's own ingress sets, from the address it computed, for the engine behind it. */
export const ZELAVIS_CLIENT_ADDRESS_HEADER = "x-zelavis-client-address";

export interface NodeHttpClientAddressOptions {
  /** Read the rightmost `x-forwarded-for` entry when the peer is loopback (the installation's Edge proxy). Default false. */
  readonly trustForwardedFor?: boolean;
  /** Read `x-zelavis-client-address` when the peer is loopback (Zelavis's own ingress). Default true. */
  readonly trustClientAddressHeader?: boolean;
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address !== undefined && (address === "::1" || address.startsWith("127."));
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.at(-1) : value;
}

/**
 * The caller's address for a request this listener accepted. Only a loopback
 * peer (Zelavis's own ingress, or the installation's proxy on the same host)
 * may name another address; any other peer is the address itself, whatever
 * headers it sent.
 */
export function nodeClientAddress(
  request: Pick<IncomingMessage, "headers" | "socket">,
  options: NodeHttpClientAddressOptions = {},
): string | undefined {
  const raw = request.socket.remoteAddress;
  const peer = raw === undefined ? undefined : normalizeClientAddress(raw);
  if (!isLoopbackAddress(peer)) return peer;
  if (options.trustClientAddressHeader !== false) {
    const named = singleHeader(request.headers[ZELAVIS_CLIENT_ADDRESS_HEADER]);
    const address = named === undefined ? undefined : normalizeClientAddress(named);
    if (address !== undefined) return address;
  }
  if (options.trustForwardedFor === true) {
    const forwarded = singleHeader(request.headers["x-forwarded-for"]);
    // The rightmost entry is the one the nearest proxy appended; the leftmost is whatever the client claimed.
    const last = forwarded?.split(",").at(-1);
    const address = last === undefined ? undefined : normalizeClientAddress(last);
    if (address !== undefined) return address;
  }
  return peer;
}

export function createNodeHttpServer<TService = unknown>(
  runtime: Pick<ZelavisServerRuntime<TService>, "fetch">,
  addressing: NodeHttpClientAddressOptions = {},
): Server {
  const handle = (request: IncomingMessage, response: ServerResponse, handshake?: { readonly client: Duplex; readonly head: Buffer }) => {
    // Let handlers observe the client going away instead of finishing work
    // for a socket that is already closed.
    //
    // The signal is driven from the *response*, not the request:
    // `IncomingMessage` emits `close` as soon as its stream is fully read and
    // destroyed, which for any request carrying a body happens the moment the
    // dispatcher parses it — long before the handler is done. Aborting there
    // cancelled every POST/PUT/PATCH handler that awaited outbound work.
    // `ServerResponse` emits `close` when the response finishes or the
    // connection drops, so a premature close is the real disconnect signal.
    const controller = new AbortController();
    const abort = () => controller.abort();
    const abortIfUnfinished = () => {
      if (!response.writableFinished) abort();
    };
    request.once("aborted", abort);
    response.once("close", abortIfUnfinished);

    Effect.runFork(Effect.gen(function* () {
      const webRequest = yield* integration(() => toNodeLikeWebRequest(request, {
        signal: controller.signal,
      })).pipe(
        Effect.map((value) => ({ value })),
        // Malformed request line, path, or headers: the request could not even
        // be represented, so this is a client error.
        Effect.catchCause(() => Effect.sync(() => { failClosed(response, 400); return undefined; })),
      );
      if (!webRequest) return;
      setRequestClientAddress(webRequest.value, nodeClientAddress(request, addressing));
      // Once joined, the connection belongs to the application: nothing here may write to it, or end the request for it.
      let joined = false;
      if (handshake) setRequestConnectionUpgrade(webRequest.value, createNodeConnectionUpgrade(server, handshake.client, handshake.head, () => {
        joined = true;
        response.off("close", abortIfUnfinished);
        response.detachSocket(request.socket);
      }, undefined, request.headers));

      yield* Effect.gen(function* () {
        const webResponse = yield* integration(() => runtime.fetch(webRequest.value, {
          platform: { node: { request, response } },
        }));
        if (joined) return;
        yield* integration(() => sendNodeLikeResponse(response, webResponse, request.method ?? "GET"));
      }).pipe(
        // Lifecycle hooks, principal resolution, and response streaming can all
        // throw outside the dispatcher's own error mapping. Without this the
        // client receives nothing and the process takes an unhandled rejection.
        Effect.catchCause(() => Effect.sync(() => { if (!joined) failClosed(response, 500); })),
        Effect.ensuring(Effect.sync(() => {
          request.off("aborted", abort);
          response.off("close", abortIfUnfinished);
        })),
      );
    }));
  };
  // Without this every `Upgrade` offer would arrive as an upgrade, including ones a server is free to ignore.
  const server = createServer({ shouldUpgradeCallback: isWebSocketHandshake }, (request, response) => handle(request, response));
  server.on("upgrade", (request, client, head) => {
    // Node leaves an upgraded socket without an error handler, and a visitor may vanish at any moment.
    client.on("error", () => client.destroy());
    // Node 24.0 to 24.8 has no `shouldUpgradeCallback`. The body of such a request can no longer be read here.
    if (!isWebSocketHandshake(request)) { client.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return; }
    // Until an application takes the connection over, the handshake is a request like any other and gets a normal response.
    const response = new ServerResponse(request);
    response.shouldKeepAlive = false;
    response.assignSocket(request.socket);
    response.once("finish", () => client.end());
    handle(request, response, { client, head });
  });

  server.headersTimeout = ZELAVIS_NODE_HTTP_TIMEOUTS.headersTimeout;
  server.requestTimeout = ZELAVIS_NODE_HTTP_TIMEOUTS.requestTimeout;
  server.keepAliveTimeout = ZELAVIS_NODE_HTTP_TIMEOUTS.keepAliveTimeout;
  server.maxHeadersCount = ZELAVIS_NODE_HTTP_TIMEOUTS.maxHeadersCount;

  return server;
}
