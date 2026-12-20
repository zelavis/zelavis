import { createHash, createHmac, randomBytes } from "node:crypto";
import { Effect } from "effect";
import { signCachePermit, verifyCachePermit } from "../../core/agent/app-shard-grant.js";
import { CACHE_GRANT_MS, MAX_CACHE_PEERS, isCacheDirectory, type CacheDirectory } from "../../core/agent/query-cache.js";
import type { ZelavisHostOperationTrustStore } from "../../core/deployment/index.js";
import { isRecord } from "../../core/json-validation.js";
import { integration, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { MAX_ENVELOPE } from "../../db/query-envelope.js";
import type { NodeDestination } from "../../platform/node-enrollment.js";

interface Signer { readonly keyId: string; readonly privateKey: CryptoKey }
interface Audience { readonly nodeId: string; readonly agentId: string }
export const directoryDigest = (grant: string, directory: CacheDirectory) =>
  createHash("sha256").update(JSON.stringify([grant, directory])).digest("base64url");

/** A new dispatcher starts a cold cache generation. No secret goes to a storage peer. */
export function createCacheIssuer(options: Signer & {
  readonly destinations: Readonly<Record<string, NodeDestination>>;
  readonly cacheDestinations?: () => Effect.Effect<Readonly<Record<string, NodeDestination>>, IntegrationFailure>;
}) {
  const seed = randomBytes(32);
  const issue = Effect.fn("QueryCache.issue")(function* (scope: string, exclude?: string) {
    const targets = options.cacheDestinations ? yield* options.cacheDestinations() : options.destinations;
    const ids = Object.keys(targets).filter(id => id !== exclude).sort().slice(0, MAX_CACHE_PEERS);
    if (!ids.length) return undefined;
    const issuedAt = Date.now(), expiresAt = issuedAt + CACHE_GRANT_MS;
    const derive = (use: string) => createHmac("sha256", seed).update(JSON.stringify([use, scope])).digest("base64url");
    const digest = derive("namespace");
    const peers = yield* Effect.forEach(ids, nodeId => Effect.gen(function* () {
      const { agentId, url, caPem } = targets[nodeId]!;
      const token = yield* integration(() => signCachePermit(options.privateKey, "entries", {
        keyId: options.keyId, agentId, nodeId, digest, issuedAt, expiresAt,
      }));
      return { nodeId, url, caPem, token };
    }), { concurrency: 4 });
    const directory = { secret: derive("encryption"), expiresAt, peers };
    return isCacheDirectory(directory) ? directory : undefined;
  });
  const forShard = (scope: string, grant: string, target: Audience) => Effect.gen(function* () {
    const directory = yield* issue(scope, target.nodeId);
    if (!directory) return undefined;
    const proof = yield* integration(() => signCachePermit(options.privateKey, "directory", {
      keyId: options.keyId, ...target, digest: directoryDigest(grant, directory),
      issuedAt: Date.now(), expiresAt: directory.expiresAt,
    }));
    return { directory, proof };
  }).pipe(Effect.timeout(100), Effect.catch(() => Effect.as(
    Effect.logWarning("Cache discovery unavailable. Issuing the shard grant without peers."), undefined)));
  return { issue, forShard };
}

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 4096;
interface Entry { readonly frame: Buffer; readonly until: number; readonly size: number }

/** Disposable, bounded storage. This endpoint never calls the database or another peer. */
export function createCacheStorage(options: Audience & { readonly trust: () => ZelavisHostOperationTrustStore }) {
  const entries = new Map<string, Entry>();
  // A session keeps the verified permit, never an exemption from revocation.
  const snapshot = (trust: ZelavisHostOperationTrustStore) => JSON.stringify([trust.keys, trust.revokedKeyIds]);
  const authorize = (token: string) => Effect.gen(function* () {
    const trust = options.trust();
    const identity = snapshot(trust);
    const grant = yield* verifyCachePermit(trust, "entries", token, options.agentId, options.nodeId, Date.now());
    if (!grant) return undefined;
    const key = trust.keys.find(entry => entry.keyId === grant.keyId);
    if (!key) return undefined;
    const expiresAt = Math.min(grant.expiresAt, Date.parse(key.notAfter));
    return (input: unknown) => {
      if (!(Date.now() < expiresAt) || snapshot(options.trust()) !== identity) return { status: 401 };
      return handle(grant.digest, input);
    };
  });
  let bytes = 0, hits = 0, puts = 0;
  const remove = (name: string, entry: Entry) => { entries.delete(name); bytes -= entry.size; };
  const handle = (digest: string, input: unknown): { status: number; frame?: Buffer } => {
    if (!isRecord(input) || typeof input.id !== "string" || !/^zv:q:1:[A-Za-z0-9_-]{43}$/.test(input.id)) return { status: 400 };
    const name = digest + input.id;
    const existing = entries.get(name);
    if (input.op === "get") {
      if (!existing) return { status: 200 };
      if (existing.until <= Date.now()) { remove(name, existing); return { status: 200 }; }
      entries.delete(name);
      entries.set(name, existing);
      hits++;
      return { status: 200, frame: existing.frame };
    }
    const { value, ttl } = input;
    if (input.op !== "put" || typeof ttl !== "number" || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86_400_000 ||
        !Buffer.isBuffer(value) || value.length < 29 || value.length > MAX_ENVELOPE) return { status: 400 };
    if (existing) remove(name, existing);
    // Store the immutable response frame once. Every subsequent hit is a
    // single TLS write without copying or reassembling the ciphertext.
    const frame = Buffer.allocUnsafeSlow(4 + value.length);
    frame.writeUInt32BE(value.length);
    value.copy(frame, 4);
    const size = name.length + frame.length;
    while (entries.size >= MAX_ENTRIES || bytes + size > MAX_BYTES) {
      const first = entries.entries().next();
      if (first.done) break;
      remove(...first.value);
    }
    entries.set(name, { frame, size, until: Date.now() + ttl });
    bytes += size;
    puts++;
    return { status: 200 };
  };
  return {
    authorize,
    stats: () => ({ bytes, entries: entries.size, hits, puts }),
  };
}
