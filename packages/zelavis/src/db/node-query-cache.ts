import { StoreError } from "./errors.js";
import { discoverResults, type DiscoverCache } from "./native-query-cache.js";
import { encryptedResults, MAX_ENVELOPE } from "./query-envelope.js";
import { Effect, Scope, Semaphore } from "effect";
import { isRecord } from "../core/json-validation.js";
import { makeQueryCache, type QueryCacheOptions, type SharedResults } from "./query-cache.js";

export interface SharedCacheOptions {
  readonly provider: "redis" | "valkey";
  /** A redis:// or rediss:// URL, including credentials when required. */
  readonly url: string;
  /** A stable, deployment-specific database name. */
  readonly namespace: string;
  /** A random 32-byte key in base64url, shared only by trusted readers of this database. */
  readonly secret: string;
  readonly timeoutMs?: number;
}
export interface NodeQueryCacheOptions extends QueryCacheOptions {
  readonly shared?: false | SharedCacheOptions;
}

// Both servers speak RESP2. Load the optional JS client only on the first shared lookup.
interface Client {
  readonly isOpen: boolean;
  readonly isReady: boolean;
  on(event: "error", listener: (error: Error) => void): void;
  connect(): Promise<unknown>;
  sendCommand(args: (string | Buffer)[]): Promise<unknown>;
  withTypeMapping(mapping: Record<number, typeof Buffer>): Client;
  destroy(): void;
}
const loadClient = Effect.tryPromise(() => {
  const specifier = "@redis/client";
  return import(specifier) as Promise<{ RESP_TYPES: { BLOB_STRING: number }; createClient(options: Record<string, unknown>): Client }>;
});


/** Validate the Agent JSON and the programmatic options without echoing any credentials. */
export function readNodeQueryCache(value: unknown): NodeQueryCacheOptions | false {
  if (value === false) return false;
  if (!isRecord(value) || Object.keys(value).some(key => !["maxBytes", "ttlMs", "shared", "adaptive"].includes(key))) {
    throw new TypeError("Expected cache to be false or an object with maxBytes, ttlMs, adaptive and shared options.");
  }
  const { maxBytes, ttlMs, shared, adaptive } = value;
  if (adaptive !== undefined && typeof adaptive !== "boolean") throw new TypeError("Expected cache adaptive to be boolean.");
  if ((maxBytes !== undefined && (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 0)) ||
      (ttlMs !== undefined && (typeof ttlMs !== "number" || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 86_400_000))) {
    throw new TypeError("Invalid cache maxBytes or ttlMs.");
  }
  const local = { ...(adaptive === undefined ? {} : { adaptive }), ...(maxBytes === undefined ? {} : { maxBytes }), ...(ttlMs === undefined ? {} : { ttlMs }) };
  if (shared === undefined) return local;
  if (shared === false) return { ...local, shared: false };
  if (!isRecord(shared) || Object.keys(shared).some(key => !["provider", "url", "namespace", "secret", "timeoutMs"].includes(key))) {
    throw new TypeError("Invalid shared database cache options.");
  }
  const { url, namespace, secret, provider, timeoutMs = 100 } = shared;
  if ((provider !== "redis" && provider !== "valkey") || typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000 ||
      typeof namespace !== "string" || !namespace.trim() || namespace.length > 256 ||
      typeof url !== "string" || !URL.canParse(url) || !/^rediss?:\/\//.test(url) || !new URL(url).hostname ||
      typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) || Buffer.from(secret, "base64url").toString("base64url") !== secret) {
    throw new TypeError("Invalid shared database cache configuration. Check provider, URL, namespace, 32-byte base64url secret and timeout.");
  }
  return { ...local, shared: { provider, url, namespace, secret, timeoutMs } };
}

function sharedResults(options: SharedCacheOptions, scope: Scope.Scope): SharedResults {
  const { url, namespace, secret, timeoutMs = 100 } = options;
  let client: Client | undefined, retryAt = 0, closed = false;
  const disconnect = () => {
    const current = client;
    client = undefined;
    if (current?.isOpen) current.destroy();
  };
  Effect.runSync(Scope.addFinalizer(scope, Effect.sync(() => { closed = true; disconnect(); })));
  const gate = Semaphore.makeUnsafe(1);
  const connect = gate.withPermit(Effect.gen(function* () {
    if (closed || Date.now() < retryAt) return undefined;
    if (client?.isReady) return client;
    const mod = yield* loadClient;
    if (closed) return undefined;
    const next = yield* Effect.try(() => mod.createClient({
      url, RESP: 2, disableClientInfo: true, disableOfflineQueue: true, commandsQueueMaxLength: 64,
      socket: { connectTimeout: timeoutMs, reconnectStrategy: false },
    }).withTypeMapping({ [mod.RESP_TYPES.BLOB_STRING]: Buffer }));
    client = next;
    // The error event carries endpoint details. Report failures through aggregate counters only.
    next.on("error", () => { if (client === next) retryAt = Date.now() + 1000; });
    yield* Effect.tryPromise(() => next.connect());
    return next;
  }));
  const command = (args: (string | Buffer)[]) => Effect.gen(function* () {
    if (closed || Date.now() < retryAt) return undefined;
    const current = client?.isReady ? client : yield* connect;
    if (!current) return undefined;
    return yield* Effect.tryPromise(() => current.sendCommand(args));
  }).pipe(
    Effect.timeout(timeoutMs),
    Effect.onError(() => Effect.sync(() => { retryAt = Date.now() + 1000; disconnect(); })),
  );

  // GETRANGE includes its end offset. One extra byte detects oversized values.
  return encryptedResults(secret, namespace, {
    get: id => Effect.gen(function* () {
      const reply = yield* command(["GETRANGE", id, "0", String(MAX_ENVELOPE)]);
      if (reply === undefined) return null;
      if (Buffer.isBuffer(reply) && reply.length <= MAX_ENVELOPE) return reply.length ? reply : undefined;
      return yield* Effect.fail(new StoreError({ op: "query-cache", cause: "Invalid cache reply" }));
    }),
    put: (id, value, ttl) => Effect.asVoid(command(["SET", id, value, "PX", String(ttl)])),
  });
}

export function nodeQueryCache(config: NodeQueryCacheOptions | false | undefined, scope: Scope.Scope, discover?: DiscoverCache) {
  const options = readNodeQueryCache(config ?? {});
  if (options === false) return false;
  const shared = options.shared ? sharedResults(options.shared, scope)
    : options.shared === undefined && discover ? discoverResults(discover, scope) : undefined;
  return makeQueryCache(options, shared);
}
