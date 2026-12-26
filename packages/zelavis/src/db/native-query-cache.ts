// @effect-diagnostics unstableApiUsage:off
// Effect's `HashRing` is tagged `@stability unstable`: it can change in a minor
// release. This file is the one place it is used for consistent peer selection.
import { StoreError } from "./errors.js";
import { Effect, HashRing, PrimaryKey, Scope, Semaphore } from "effect";
import { CACHE_GRANT_MS, isCacheDirectory, type CacheDirectory, type CachePeer } from "../core/agent/query-cache.js";
import { cacheStream } from "../adapters/network/_query-cache-stream.js";
import { encryptedResults } from "./query-envelope.js";
import type { SharedResults } from "./query-cache.js";

export type DiscoverCache = Effect.Effect<CacheDirectory | undefined, unknown>;
const EXCHANGE_DEADLINE = 100;
const CONNECT_DEADLINE = 1_000;
const DISCOVER_DEADLINE = 1_000;
const MAX_CONNECTIONS = 16;
type Member = CachePeer & PrimaryKey.PrimaryKey & { readonly poolKey: string };
interface PoolEntry { readonly stream: ReturnType<typeof cacheStream>; retryAt: number }

/** Reuse pinned connections for the lifetime of a permit. An unavailable owner costs
 * one bounded attempt, then requests bypass that peer during its cooldown. */
export function makePeerPool(scope: Scope.Scope) {
  const clients = new Map<string, PoolEntry>();
  let closed = false;
  Effect.runSync(Scope.addFinalizer(scope, Effect.gen(function* () {
    closed = true;
    for (const client of clients.values()) yield* client.stream.close;
    clients.clear();
  })));
  const connect = (peer: Member) => Effect.gen(function* () {
    const key = peer.poolKey;
    const held = clients.get(key);
    if (held) {
      clients.delete(key);
      clients.set(key, held);
      return held;
    }
    if (clients.size >= MAX_CONNECTIONS) {
      const first = clients.entries().next();
      if (!first.done) {
        clients.delete(first.value[0]);
        yield* first.value[1].stream.close;
      }
    }
    const client = { stream: cacheStream(peer), retryAt: 0 };
    clients.set(key, client);
    return client;
  });

  return (directory: CacheDirectory): SharedResults => {
    const ring = HashRing.make<Member>();
    const sorted = [...directory.peers].sort((a, b) => a.nodeId < b.nodeId ? -1 : 1);
    HashRing.addMany(ring, sorted.map(peer => ({ ...peer, poolKey: JSON.stringify([peer.url, peer.caPem, peer.token]), [PrimaryKey.symbol]: () => peer.nodeId })));
    const send = (id: string, value?: Buffer, ttl?: number) => Effect.gen(function* () {
      const peer = HashRing.get(ring, id);
      if (!peer || closed || directory.expiresAt <= Date.now()) return null;
      const client = yield* connect(peer);
      if (Date.now() < client.retryAt) return null;
      const deadline = client.stream.connected() ? EXCHANGE_DEADLINE : CONNECT_DEADLINE;
      return yield* client.stream.exchange(id, value, ttl).pipe(
        Effect.timeout(deadline),
        Effect.onError(() => Effect.sync(() => { client.retryAt = Date.now() + 1000; })),
      );
    });
    return encryptedResults(directory.secret, "native", {
      get: id => send(id),
      put: (id, value, ttl) => Effect.asVoid(send(id, value, ttl)),
    });
  };
}

/** Resolve membership on a cold lookup only. Refresh it before the tickets
 * expire and close all sockets with the database's scope. */
export function discoverResults(discover: DiscoverCache, scope: Scope.Scope): SharedResults {
  const bind = makePeerPool(scope);
  const gate = Semaphore.makeUnsafe(1);
  let provider: SharedResults | undefined, refreshAt = 0;
  const resolve = gate.withPermit(Effect.gen(function* () {
    if (Date.now() < refreshAt) return provider;
    provider = undefined;
    refreshAt = Date.now() + 1000;
    const directory = yield* discover.pipe(Effect.timeout(DISCOVER_DEADLINE));
    if (directory === undefined) { refreshAt = Date.now() + 10_000; return undefined; }
    if (!isCacheDirectory(directory) || directory.expiresAt <= Date.now() || directory.expiresAt > Date.now() + CACHE_GRANT_MS + 5000) {
      return yield* Effect.fail(new StoreError({ op: "query-cache", cause: "Invalid cache directory" }));
    }
    refreshAt = Math.min(Date.now() + 30_000, directory.expiresAt - 5000);
    provider = bind(directory);
    return provider;
  }));
  return {
    get: key => Effect.suspend(() => provider && Date.now() < refreshAt ? provider.get(key)
      : Effect.flatMap(resolve, current => current ? current.get(key) : Effect.succeed(null))),
    put: (key, value, ttl) => Effect.suspend(() => provider ? provider.put(key, value, ttl) : Effect.void),
  };
}
