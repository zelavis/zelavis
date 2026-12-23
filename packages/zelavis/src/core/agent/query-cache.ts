import { isRecord } from "../json-validation.js";

export interface CachePeer {
  readonly nodeId: string;
  readonly url: string;
  readonly caPem: string;
  readonly token: string;
}

/** Delivered only on the private Project channel or with a signed Agent grant. */
export interface CacheDirectory {
  readonly secret: string;
  readonly expiresAt: number;
  readonly peers: readonly CachePeer[];
}

export const MAX_CACHE_PEERS = 16;
export const CACHE_GRANT_MS = 120_000;
export const isCacheId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{43}$/.test(id);

export function isCacheDirectory(input: unknown): input is CacheDirectory {
  if (!isRecord(input) || !isCacheId(input.secret) ||
      typeof input.expiresAt !== "number" || !Number.isSafeInteger(input.expiresAt) ||
      !Array.isArray(input.peers) || input.peers.length < 1 || input.peers.length > MAX_CACHE_PEERS) return false;
  const seen = new Set<string>();
  for (const peer of input.peers) {
    if (!isRecord(peer) || typeof peer.nodeId !== "string" || !peer.nodeId || peer.nodeId.length > 256 || seen.has(peer.nodeId) ||
        typeof peer.url !== "string" || peer.url.length > 2048 || !URL.canParse(peer.url) ||
        typeof peer.caPem !== "string" || !peer.caPem || peer.caPem.length > 16_384 ||
        typeof peer.token !== "string" || !peer.token || peer.token.length > 4096) return false;
    const url = new URL(peer.url);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.hash || url.search) return false;
    seen.add(peer.nodeId);
  }
  return true;
}
