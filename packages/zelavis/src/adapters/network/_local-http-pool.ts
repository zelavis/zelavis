import { request } from "node:http";
import { createConnection, createServer, type Socket } from "node:net";
import { Effect } from "effect";
import { IntegrationFailure } from "../../core/runtime/effect-boundary.js";

/** Only endpoints verified by the local operation Agent may join the Edge target. */
export type LocalEndpoint = { readonly connect: () => Promise<Socket> } | { readonly path: string } | { readonly port: number };

export function healthy(endpoint: LocalEndpoint) {
  // The worker verifies its private endpoint before issuing a route.
  if ("connect" in endpoint) return Effect.succeed(true);
  return Effect.callback<boolean>(resume => {
    const probe = request({
      ...("path" in endpoint ? { socketPath: endpoint.path } : { host: "127.0.0.1", port: endpoint.port }),
      method: "HEAD", agent: false, signal: AbortSignal.timeout(1000),
    }, response => {
      response.resume();
      resume(Effect.succeed((response.statusCode ?? 500) < 500));
    });
    probe.once("error", () => resume(Effect.succeed(false)));
    probe.end();
    return Effect.sync(() => probe.destroy());
  });
}

export interface LocalHttpPool {
  readonly url: string;
  publish(endpoints: ReadonlyMap<number, LocalEndpoint>): void;
  drain(slot: number): Effect.Effect<void>;
  sample(): number | undefined;
  close(): void;
}

/** One loopback target for Gateway, previews and upgrades. Select once per TCP
 * connection so keep-alive and upgraded streams stay with the same replica. */
export function openLocalHttpPool(port = 0, authorized?: () => Promise<boolean>) {
  return Effect.callback<LocalHttpPool, IntegrationFailure>(resume => {
    let targets = new Map<number, LocalEndpoint>();
    let cursor = 0;
    let peak = 0;
    let sampledAt = Date.now();
    const active = new Map<Socket, number>();
    // A client may keep its connection open across a lease change. Recheck
    // existing streams as well as new arrivals, including a stalled witness.
    const pending = new Set<Socket>();
    const disconnect = () => {
      for (const socket of active.keys()) socket.destroy();
      for (const socket of pending) socket.destroy();
    };
    const check = (allow: () => void, deny: () => void) => {
      if (!authorized) return allow();
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        if (ok) allow();
        else deny();
      };
      const deadline = setTimeout(() => finish(false), 3000);
      try { void authorized().then(finish, () => finish(false)); }
      catch { finish(false); }
    };
    const monitor = authorized ? setInterval(() => {
      if (active.size) check(() => {}, disconnect);
    }, 5000) : undefined;
    monitor?.unref();
    const server = createServer({ pauseOnConnect: true }, incoming => {
      let upstream: Socket | undefined;
      incoming.once("error", () => incoming.destroy());
      incoming.once("close", () => { pending.delete(incoming); active.delete(incoming); upstream?.destroy(); });
      const tried = new Set<number>();
      const select = () => {
        if (incoming.destroyed) return;
        const eligible = [...targets].filter(([slot]) => !tried.has(slot));
        const target = eligible[cursor++ % eligible.length];
        if (!target) { incoming.destroy(); return; }
        const [slot, endpoint] = target;
        tried.add(slot);
        active.set(incoming, slot);
        peak = Math.max(peak, active.size);
        // Retry only before handing any client bytes to an upstream. Once a
        // stream is attached even a failed request may have had side effects.
        const failed = () => {
          if (targets.get(slot) === endpoint) targets.delete(slot);
          select();
        };
        const attach = (socket: Socket) => {
          upstream = socket;
          socket.once("error", () => incoming.destroy());
          socket.once("close", () => incoming.destroy());
          if (incoming.destroyed) socket.destroy();
          else incoming.pipe(socket).pipe(incoming);
        };
        if ("connect" in endpoint) void endpoint.connect().then(attach, failed);
        else {
          const socket = createConnection("path" in endpoint ? endpoint : { host: "127.0.0.1", port: endpoint.port });
          upstream = socket;
          socket.once("error", failed);
          socket.once("connect", () => { socket.off("error", failed); attach(socket); });
        }
      };
      pending.add(incoming);
      check(() => { pending.delete(incoming); select(); }, () => incoming.destroy());
    });
    const close = () => {
      targets.clear();
      if (monitor) clearInterval(monitor);
      disconnect();
      server.close();
    };
    server.once("error", error => {
      if (monitor) clearInterval(monitor);
      resume(Effect.fail(new IntegrationFailure(error)));
    });
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        close();
        resume(Effect.fail(new IntegrationFailure(new Error("Cannot bind local HTTP pool."))));
        return;
      }
      resume(Effect.succeed({
        url: `http://127.0.0.1:${address.port}`,
        sample() {
          const now = Date.now();
          if (now - sampledAt < 14_000) return undefined;
          sampledAt = now;
          const value = peak;
          peak = active.size;
          return value;
        },
        publish: endpoints => { targets = new Map(endpoints); },
        drain: slot => Effect.gen(function* () {
          targets.delete(slot);
          for (let attempt = 0; attempt < 100 && [...active.values()].includes(slot); attempt++) {
            yield* Effect.sleep("50 millis");
          }
          for (const [socket, index] of active) if (index === slot) socket.destroy();
        }),
        close,
      }));
    });
    return Effect.sync(close);
  });
}
