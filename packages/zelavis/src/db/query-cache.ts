import { cacheCosts } from "./cache-cost.js";
import { Deferred, Effect } from "effect";
import {
  arrayOf, isFiniteNumber, isNonNegativeInteger, isString, objectFields, optional, parseJson, type JsonValidator,
} from "../core/json-validation.js";
import { documentRecord } from "./document-records.js";
import type { DocumentCursor, DocumentPage, DocumentsApi, Summary } from "./document-model.js";
import { isPlainJson, jsonSizeWithin } from "./read-json.js";
import type { ObjectStoreApi } from "./store.js";

export interface QueryCacheOptions {
  /** Serialized key and result bytes. Zero keeps only a configured shared provider. */
  readonly maxBytes?: number;
  readonly ttlMs?: number;
  /** Disable cost sampling to force eligible shared lookups during qualification. */
  readonly adaptive?: boolean;
}

export interface QueryCacheStats {
  readonly hits: number;
  readonly sharedHits: number;
  readonly misses: number;
  readonly coalesced: number;
  readonly evictions: number;
  readonly entries: number;
  readonly bytes: number;
  readonly providerErrors: number;
  readonly bypasses: number;
  readonly samples: number;
  readonly probes: number;
}

export interface SharedResults {
  /** undefined means a miss. null means no provider was available to measure or fill. */
  readonly get: (key: string) => Effect.Effect<string | undefined | null, unknown>;
  readonly put: (key: string, value: string, ttlMs: number) => Effect.Effect<void, unknown>;
}

export interface QueryCache {
  readonly stats: () => QueryCacheStats;
  /** Check only the cost group before constructing an exact cache key. */
  readonly direct?: <A, E>(group: string, load: () => Effect.Effect<A, E>, peer?: SharedResults) => Effect.Effect<A, E> | undefined;
  readonly read: <A, E>(key: string, check: JsonValidator<A>, load: Effect.Effect<A, E>, share?: boolean, peer?: SharedResults, group?: () => string) => Effect.Effect<A, E>;
}

export const MAX_RESULT_BYTES = 256 * 1024;
const MAX_INPUT_BYTES = 8192;
const MAX_ENTRIES = 4096;
const MAX_PENDING = 64;
const encoder = new TextEncoder();
const documents = arrayOf(documentRecord);
const cursor = (value: unknown): value is DocumentCursor => isString(value);
const page = objectFields<DocumentPage>({
  documents, next: optional(cursor), cursors: optional(arrayOf(cursor)),
});
const summary = objectFields<Summary>({ documents: isNonNegativeInteger, value: isFiniteNumber });

interface Entry { readonly text: string; readonly bytes: number; readonly until: number }

/** One LRU for the whole database. TTL bounds retention. Only a snapshot revision authorizes reuse. */
export function makeQueryCache(options: QueryCacheOptions = {}, shared?: SharedResults): QueryCache {
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const ttl = options.ttlMs ?? 30_000;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86_400_000) {
    throw new RangeError("Query cache maxBytes must be nonnegative and ttlMs must be between 1 and 86400000.");
  }
  const entries = new Map<string, Entry>();
  const pending = new Map<string, { done: Deferred.Deferred<string | undefined>; joined: boolean }>();
  let bytes = 0, hits = 0, sharedHits = 0, misses = 0, evictions = 0, coalesced = 0, providerErrors = 0;
  const costs = options.adaptive === false ? undefined : cacheCosts();
  let bypasses = 0, samples = 0, probes = 0;
  const stats = () => ({ bypasses, samples, probes, hits, sharedHits, misses, evictions, coalesced, providerErrors, entries: entries.size, bytes });
  // With local storage disabled we can avoid the revision read, key and
  // Deferred entirely. The enclosing authorized snapshot still executes the
  // same database operation. Keep the normal path when a caller could join.
  const direct: QueryCache["direct"] = maxBytes || !costs ? undefined : (group, load, peer) => {
    if (pending.size || !(shared ?? peer)) return undefined;
    const window = costs(group);
    const start = performance.now();
    if (!window?.bypass(start)) return undefined;
    bypasses++;
    misses++;
    if (!window.measureDirect()) return load();
    return Effect.map(load(), value => {
      window.database(performance.now() - start);
      return value;
    });
  };
  const put = (key: string, text: string) => {
    if (maxBytes === 0) return;
    const size = encoder.encode(key).byteLength + encoder.encode(text).byteLength;
    if (size > maxBytes) return;
    while (entries.size >= MAX_ENTRIES || bytes + size > maxBytes) {
      const first = entries.entries().next();
      if (first.done) break;
      entries.delete(first.value[0]);
      bytes -= first.value[1].bytes;
      evictions++;
    }
    entries.set(key, { text, bytes: size, until: Date.now() + ttl });
    bytes += size;
  };
  const read = <A, E>(key: string, check: JsonValidator<A>, load: Effect.Effect<A, E>, share = true, peer?: SharedResults, group?: () => string) => Effect.suspend(() => {
    const held = entries.get(key);
    if (held !== undefined) {
      entries.delete(key);
      if (held.until > Date.now()) {
        entries.set(key, held);
        hits++;
        return Effect.succeed(parseJson(held.text, check));
      }
      bytes -= held.bytes;
    }
    const waiting = pending.get(key);
    if (waiting !== undefined) {
      coalesced++;
      waiting.joined = true;
      return Effect.flatMap(Deferred.await(waiting.done), text => text === undefined ? load : Effect.succeed(parseJson(text, check)));
    }
    if (pending.size >= MAX_PENDING) return load;
    const done = Deferred.makeUnsafe<string | undefined>();
    const flight = { done, joined: false };
    pending.set(key, flight);
    let answer: string | undefined;
    let finishProbe: (() => void) | undefined, probeMs: number | undefined;
    return Effect.gen(function* () {
      const available = share ? shared ?? peer : undefined;
      const window = available && costs ? costs(group ? group() : key) : undefined;
      const start = window ? performance.now() : 0;
      const choice = window?.choose(start) ?? "share";
      if (choice === "bypass") bypasses++;
      if (choice === "sample") samples++;
      if (choice === "probe" && window) {
        probes++;
        finishProbe = () => window.finishProbe(performance.now(), probeMs);
      }
      let provider = choice === "share" || choice === "probe" ? available : undefined;
      let error = false;
      const failed = () => { error = true; providerErrors++; return undefined; };
      if (provider !== undefined) {
        const text = yield* provider.get(key).pipe(Effect.orElseSucceed(failed));
        if (text === null) provider = undefined;
        else if (text !== undefined) {
          const decoded = yield* Effect.try(() => parseJson(text, check)).pipe(Effect.orElseSucceed(failed));
          if (decoded !== undefined) {
            if (choice === "probe") probeMs = performance.now() - start;
            else if (window) window.hit(performance.now() - start);
            sharedHits++;
            put(key, text);
            answer = text;
            return decoded;
          }
        }
      }
      misses++;
      const observe = window && (provider !== undefined || choice === "sample" || choice === "bypass") && !error;
      const before = observe ? performance.now() : 0;
      const value = yield* (choice === "sample" && window
        ? load.pipe(Effect.ensuring(Effect.sync(() => window.releaseSample())))
        : load);
      const direct = observe ? performance.now() - before : 0;
      if (choice === "sample" || choice === "bypass") window?.database(direct);
      if (!provider && !maxBytes && !flight.joined) return value;
      if (!isPlainJson(value).ok || jsonSizeWithin(value, MAX_RESULT_BYTES) === undefined || !check(value)) {
        if (window && provider && !error) window.database(direct, before - start);
        return value;
      }
      answer = JSON.stringify(value);
      put(key, answer);
      if (provider !== undefined) {
        const publish = observe ? performance.now() : 0;
        yield* provider.put(key, answer, ttl).pipe(Effect.orElseSucceed(failed));
        if (window && !error) window.database(direct, before - start + (performance.now() - publish));
      }
      return value;
    }).pipe(Effect.ensuring(Effect.sync(() => {
      finishProbe?.();
      pending.delete(key);
      Deferred.doneUnsafe(done, Effect.succeed(answer));
    })));
  });
  return { stats, read, direct };
}

type Reads = Pick<DocumentsApi, "findMany" | "findPage" | "summarize">;

// Only query structure belongs in the timing history. Filter values, search
// strings, cursors and revisions remain exclusively in the exact result key.
function costGroup(partition: string, operation: string, input: object) {
  const query = input as Record<string, unknown>;
  const fields = Array.isArray(query.where) ? query.where.slice(0, 8).map(item =>
    typeof item?.path === "string" ? [item.path, item.op] : null) : [];
  const limit = typeof query.limit === "number" ? Math.ceil(Math.log2(Math.max(1, query.limit))) : null;
  return JSON.stringify([partition, operation, query.collection, Object.keys(query).sort(), fields,
    limit, query.select, query.orderBy, query.measure, query.op]);
}

/** Cache only deterministic, single-partition document reads. All authorization and routing
 * precede this point. Use the same immutable input for lookup and execution across yields. */
export const cachedReads = <T extends Reads>(store: ObjectStoreApi, cache: QueryCache, operations: T): T => {
  const revision = store.cacheRevision;
  if (revision === undefined) return operations;
  const wrap = <I extends object, A, E>(op: keyof Reads, run: (input: I) => Effect.Effect<A, E>, check: JsonValidator<A>) =>
    (input: I) => Effect.suspend(() => {
      if (!input || typeof input !== "object" || "similar" in input || "hybrid" in input ||
          !isPlainJson(input).ok || jsonSizeWithin(input, MAX_INPUT_BYTES) === undefined) return run(input);
      // A tiny simple page usually costs less to read than a network trip.
      const share = !("limit" in input && typeof input.limit === "number" && input.limit <= 16 &&
        !("search" in input || "related" in input || "orderBy" in input || "geometry" in input));
      // Like a cache-disabled read, a direct request never publishes a result
      // or uses an exact key. Only the cache path needs an immutable copy.
      if (share && cache.direct) {
        const direct = cache.direct(costGroup(store.partition, op, input), () => run(input));
        if (direct) return direct;
      }
      let frozen: I;
      try { frozen = structuredClone(input); } catch { return run(input); }
      const group = () => costGroup(store.partition, op, frozen);
      const query = JSON.stringify(frozen);
      return Effect.flatMap(revision, version => version === undefined
        ? run(frozen)
        : cache.read(JSON.stringify([1, store.partition, version, op, query]), check, run(frozen), share, undefined, group));
    });
  return {
    ...operations,
    findMany: wrap("findMany", operations.findMany, documents),
    findPage: wrap("findPage", operations.findPage, page),
    summarize: wrap("summarize", operations.summarize, summary),
  };
};
