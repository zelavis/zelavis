import { request } from "node:http";
import { createConnection, createServer, type Socket } from "node:net";
import { Effect } from "effect";
import { IntegrationFailure } from "../../core/runtime/effect-boundary.js";

export const GUEST_CONTROL_PORT = 1024;
export const GUEST_HTTP_PORT = 1025;
const MAX_REPLY_BYTES = 512 * 1024;
const CONNECT_TIMEOUT_MS = 2_000;

/** Firecracker's host-initiated vsock stream. The UDS is provisioned by the host Agent. */
function dial(path: string, port: number, done: (error: Error | null, socket?: Socket) => void): Socket {
  const socket = createConnection({ path });
  let header = Buffer.alloc(0);
  const timer = setTimeout(() => failed(new Error("Firecracker vsock connection timed out.")), CONNECT_TIMEOUT_MS);
  const cleanup = () => {
    clearTimeout(timer);
    socket.off("error", failed);
    socket.off("end", ended);
    socket.off("data", readHeader);
  };
  const failed = (error: Error) => { cleanup(); socket.destroy(); done(error); };
  const ended = () => failed(new Error("Firecracker closed the vsock handshake."));
  const readHeader = (chunk: Buffer) => {
    header = Buffer.concat([header, chunk]);
    const newline = header.indexOf(10);
    if (newline < 0 && header.length <= 64) return;
    if (newline < 0 || newline > 64 || !/^OK [0-9]+$/.test(header.subarray(0, newline).toString("ascii"))) {
      failed(new Error("Firecracker refused the guest vsock port."));
      return;
    }
    socket.pause();
    cleanup();
    if (header.length > newline + 1) socket.unshift(header.subarray(newline + 1));
    done(null, socket);
    socket.resume();
  };
  socket.once("error", failed).once("end", ended).on("data", readHeader);
  socket.once("connect", () => { socket.write(`CONNECT ${port}\n`); });
  return socket;
}

function connect(path: string, port: number, unix: boolean, done: (error: Error | null, socket?: Socket) => void) {
  if (!unix) return dial(path, port, done);
  const socket = createConnection({ path });
  const failed = (error: Error) => done(error);
  socket.once("error", failed);
  socket.once("connect", () => { socket.off("error", failed); done(null, socket); });
  return socket;
}

export function guestRequest(path: string, route: string, body?: unknown, timeoutMs = 5_000, unix = false) {
  const peer = unix ? "Hardened Linux service" : "Firecracker guest";
  return Effect.callback<unknown, IntegrationFailure>((resume) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    let upstream: Socket | undefined;
    const reject = (error: unknown) => resume(Effect.fail(new IntegrationFailure(error)));
    const req = request({
      method: payload === undefined ? "GET" : "POST", path: route, host: "localhost",
      ...(payload === undefined ? {} : { headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }),
      createConnection: (_options, callback) => {
        upstream = connect(path, GUEST_CONTROL_PORT, unix, (error, socket) => {
          if (!socket) { req.destroy(error ?? new Error("Firecracker guest socket is unavailable.")); return; }
          callback(null, socket);
        });
        return undefined;
      },
    }, (response) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_REPLY_BYTES) response.destroy(new Error("Firecracker guest sent an oversized reply."));
        else chunks.push(chunk);
      });
      response.once("error", reject);
      response.once("end", () => {
        try {
          if (response.statusCode !== 200) throw new Error(`${peer} refused ${route} (${response.statusCode}).`);
          resume(Effect.succeed(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
        } catch (error) { reject(error); }
      });
    });
    req.once("error", reject);
    req.once("close", () => upstream?.destroy());
    req.end(payload);
    return Effect.sync(() => { req.destroy(); upstream?.destroy(); });
  }).pipe(Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.fail(new IntegrationFailure(new Error(`${peer} ${route} timed out.`))) }));
}

/** Only the Project's HTTP port is proxied. The management port stays on the protected UDS. */
export function openGuestProxy(path: string, unix = false, port = 0) {
  return Effect.callback<{ readonly url: string; close(): void }, IntegrationFailure>((resume) => {
    const connections = new Set<Socket>();
    const server = createServer({ pauseOnConnect: true }, (incoming) => {
      connections.add(incoming);
      const upstream = connect(path, GUEST_HTTP_PORT, unix, (error, socket) => {
        if (error || !socket || incoming.destroyed) { incoming.destroy(); socket?.destroy(); return; }
        socket.on("error", () => incoming.destroy());
        socket.once("close", () => incoming.destroy());
        incoming.pipe(socket).pipe(incoming);
        incoming.resume();
      });
      incoming.on("error", () => upstream.destroy());
      incoming.once("close", () => { connections.delete(incoming); upstream.destroy(); });
    });
    const close = () => { for (const socket of connections) socket.destroy(); server.close(); };
    server.once("error", (error) => resume(Effect.fail(new IntegrationFailure(error))));
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        close();
        resume(Effect.fail(new IntegrationFailure(new Error("Firecracker proxy could not bind a loopback port."))));
        return;
      }
      resume(Effect.succeed({ url: `http://127.0.0.1:${address.port}`, close }));
    });
    return Effect.sync(close);
  });
}
