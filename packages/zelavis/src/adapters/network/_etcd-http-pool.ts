import { Effect } from "effect";
import { readBoundedText } from "../../core/bounded-stream.js";
import { isJsonObject, isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, IntegrationFailure, integration, present } from "../../core/runtime/effect-boundary.js";
import type { PoolQuorum } from "../../platform/http-pool-quorum.js";
import { fetchNodeSite } from "./_node-site-fetch.js";

export interface HttpPoolEtcd {
  /** A dedicated local member of the same three-voter cluster on each host. */
  readonly origin: string;
  readonly clusterId: string;
  readonly ca: string;
  readonly cert: string;
  readonly key: string;
}
const encode = (text: string) => Buffer.from(text).toString("base64");
const invalid = () => new IntegrationFailure(new Error("HTTP placement quorum unavailable or invalid."));
const revision = (v: unknown): v is string => typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v);

/** A permanent high-water record and an ephemeral marker written in one
 * transaction. Expiry deletes only the marker. Comparing both mod revisions
 * prevents a delayed renewal from resurrecting an expired lease. */
export function etcdHttpPool(projectId: string, options: HttpPoolEtcd, leaseMs: number): PoolQuorum & { checkMembership(): Promise<void> } {
  const url = new URL(options.origin);
  if (url.protocol !== "https:" || url.origin !== options.origin || !revision(options.clusterId)) throw invalid();
  const tls = { servername: "zelavis-etcd.internal", ca: options.ca, cert: options.cert, key: options.key };
  const prefix = "/zelavis/http/v1/" + projectId + "/";
  const key = encode(prefix + "deployment");
  const marker = encode(prefix + "live");
  const rpc = Effect.fn("EtcdHttpPool.rpc")(function* (path: string, body: unknown) {
    const response = yield* integration(() => fetchNodeSite(new URL("/v3/" + path, url), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(1200),
    }, tls));
    const text = yield* readBoundedText(response, 16384, "etcd placement");
    const result = yield* evaluate(() => parseJson(text, isJsonObject));
    if (response.status !== 200 || !isRecord(result.header) ||
        result.header.cluster_id !== options.clusterId || result.error) return yield* invalid();
    return result;
  });
  return {
    checkMembership: () => present(Effect.gen(function* () {
      const { members } = yield* rpc("cluster/member/list", { linearizable: true });
      if (!Array.isArray(members) || members.length !== 3) return yield* invalid();
      const ids = new Set<string>();
      for (const member of members) {
        if (!isRecord(member) || !revision(member.ID) || member.isLearner ||
            !Array.isArray(member.peerURLs) || !member.peerURLs.length ||
            !member.peerURLs.every(url => typeof url === "string" && url.startsWith("https://"))) return yield* invalid();
        ids.add(member.ID);
      }
      if (ids.size !== 3) return yield* invalid();
    })),
    read: () => present(Effect.gen(function* () {
      const result = yield* rpc("kv/range", { key: encode(prefix), range_end: encode(prefix.slice(0, -1) + "0"),
        limit: "3", serializable: false, sort_order: "ASCEND", sort_target: "KEY" });
      const entries = result.kvs ?? [];
      if (result.more || !Array.isArray(entries) || entries.length > 2) return yield* invalid();
      if (!entries.length) return { revision: "0", live: false, value: undefined };
      const [record, lease] = entries;
      if (!isRecord(record) || record.key !== key || !revision(record.mod_revision) ||
          record.lease || typeof record.value !== "string") return yield* invalid();
      if (entries.length === 2 && (!isRecord(lease) || lease.key !== marker ||
          lease.mod_revision !== record.mod_revision || lease.value !== encode("1") || !revision(lease.lease))) return yield* invalid();
      const raw = Buffer.from(record.value, "base64").toString("utf8");
      return { revision: record.mod_revision, live: entries.length === 2,
        value: yield* evaluate(() => parseJson(raw, isJsonObject)) };
    })),
    commit: (previous, value, live) => present(Effect.gen(function* () {
      const TTL = String(leaseMs / 1000);
      const grant = live ? yield* rpc("lease/grant", { TTL }) : undefined;
      const lease = grant?.ID;
      if (live && (!revision(lease) || grant?.TTL !== TTL)) return yield* invalid();
      const result = yield* rpc("kv/txn", {
        compare: [
          { key, target: "MOD", result: "EQUAL", mod_revision: previous.revision },
          { key: marker, target: "MOD", result: "EQUAL", mod_revision: previous.live ? previous.revision : "0" },
        ],
        success: [
          { request_put: { key, value: encode(JSON.stringify(value)) } },
          live ? { request_put: { key: marker, value: encode("1"), lease } } : { request_delete_range: { key: marker } },
        ],
      });
      return result.succeeded === true;
    })),
  };
}
