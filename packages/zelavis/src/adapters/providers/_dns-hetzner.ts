/**
 * First-party Hetzner Cloud DNS driver behind the `zelavis/edge:dns` contract.
 *
 * Uses the unified Hetzner Cloud API (`https://api.hetzner.cloud/v1/zones` and `/rrsets`)
 * with `Authorization: Bearer <apiToken>` authentication (Hetzner shut down the legacy
 * `dns.hetzner.com` console and API in May 2026 in favor of Hetzner Console + Cloud API).
 *
 * Because Hetzner Cloud API models records as RRSets grouped by `(rr_name, rr_type)`,
 * each individual record receives a stable URL-safe composite id derived from
 * `(rr_name, rr_type, value)` and mutations use RRSet creation / `add_records` / `remove_records` /
 * `set_records` / `DELETE` cleanly.
 */
import { Effect, Schema } from "effect";
import { trimTrailing } from "../../core/trim.js";
import { present } from "../../core/runtime/effect-boundary.js";
import {
  DNS_RECORD_TYPES,
  type DnsProviderClient,
  type DnsProviderDefinition,
  type DnsProviderRecord,
  type DnsProviderRecordType,
} from "../../edge/dns-provider.js";
import {
  fqdnToRelative,
  normalizeFqdn,
  ProviderMalformedError,
  ProviderRefusedError,
  providerJsonRequest,
  redactProviderSecrets,
  relativeToFqdn,
} from "./_provider-http.js";

const RecordType = Schema.Literals(DNS_RECORD_TYPES);
const isRecordType = Schema.is(RecordType);
const ZONE_ID_OR_NAME = /^[A-Za-z0-9._-]{1,253}$/u;

const HetznerZone = Schema.Struct({
  id: Schema.Union([Schema.Number, Schema.String]),
  name: Schema.String,
  ttl: Schema.optional(Schema.NullOr(Schema.Number)),
});
const HetznerMeta = Schema.optional(Schema.Struct({
  pagination: Schema.optional(Schema.Struct({
    page: Schema.optional(Schema.Number),
    last_page: Schema.optional(Schema.NullOr(Schema.Number)),
    next_page: Schema.optional(Schema.NullOr(Schema.Number)),
  })),
}));
const HetznerZonesBody = Schema.Struct({ zones: Schema.Array(HetznerZone), meta: HetznerMeta });
const HetznerZoneDetailBody = Schema.Struct({ zone: HetznerZone });
const HetznerRrRecord = Schema.Struct({
  value: Schema.String,
  comment: Schema.optional(Schema.NullOr(Schema.String)),
});
const HetznerRrset = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  type: Schema.String,
  ttl: Schema.optional(Schema.NullOr(Schema.Number)),
  records: Schema.Array(HetznerRrRecord),
});
const HetznerRrsetsBody = Schema.Struct({ rrsets: Schema.Array(HetznerRrset), meta: HetznerMeta });
const HetznerSingleRrsetBody = Schema.Struct({ rrset: HetznerRrset });

const decodeZones = Schema.decodeUnknownEffect(HetznerZonesBody);
const decodeZoneDetail = Schema.decodeUnknownEffect(HetznerZoneDetailBody);
const decodeRrsets = Schema.decodeUnknownEffect(HetznerRrsetsBody);
const decodeSingleRrset = Schema.decodeUnknownEffect(HetznerSingleRrsetBody);

function encodeHetznerRecordId(relName: string, type: DnsProviderRecordType, rawValue: string): string {
  return Buffer.from(JSON.stringify([relName, type, rawValue]), "utf8").toString("base64url");
}

function decodeHetznerRecordId(id: string): { readonly name: string; readonly type: DnsProviderRecordType; readonly value: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 3) return undefined;
    const [name, type, value] = parsed;
    if (typeof name !== "string" || typeof type !== "string" || !isRecordType(type) || typeof value !== "string") return undefined;
    return { name, type, value };
  } catch {
    return undefined;
  }
}

/** Hetzner Cloud DNS requires TXT record values to be enclosed in double quotes. */
function formatHetznerValue(record: Omit<DnsProviderRecord, "id">): string {
  const trimmed = record.content.trim();
  if (record.type === "MX" && record.priority !== undefined && !/^\d+\s+/u.test(trimmed)) {
    return `${record.priority} ${trimmed}`;
  }
  if (record.type === "TXT" && !(trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return `"${trimmed.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
  }
  return trimmed;
}

function unquoteTxt(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/gu, '"').replace(/\\\\/gu, "\\");
  }
  return trimmed;
}

export function createHetznerDnsProvider(options: { readonly apiBase?: string } = {}): DnsProviderDefinition {
  const apiBase = trimTrailing(options.apiBase ?? "https://api.hetzner.cloud/v1", "/");
  return {
    name: "hetzner",
    title: "Hetzner Cloud DNS",
    credentials: [{ name: "apiToken", label: "API token", secret: true }],
    tokenGuidance: "Create a Read & Write project API token in Hetzner Console (Security → API Tokens) for the project holding your DNS zones.",
    setupGuide: {
      portalUrl: "https://console.hetzner.com",
      portalLabel: "Open Hetzner Console",
      steps: [
        "Sign in to Hetzner Console and open the Project that contains your DNS zones.",
        "In the left sidebar, open Security → API Tokens.",
        "Click Generate API Token, give it a description (e.g. Zelavis DNS), and select Read & Write permissions.",
        "Copy the generated token immediately (it is only shown once) and paste it below.",
      ],
      note: "Hetzner shut down the legacy dns.hetzner.com console and API in May 2026. Use a Hetzner Cloud Console project API token (api.hetzner.cloud/v1).",
    },
    createClient(credentials, context): DnsProviderClient {
      const token = credentials.apiToken ?? "";
      const secrets = [token];
      const zoneApexCache = new Map<string, string>();

      const checkZone = (value: string) => ZONE_ID_OR_NAME.test(value)
        ? Effect.succeed(value)
        : Effect.fail(new ProviderRefusedError({ provider: "Hetzner Cloud DNS", message: "The Hetzner zone id or name is invalid." }));

      const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, retryable = false, allow404 = false) =>
        Effect.gen(function* () {
          if (!/^[\x21-\x7e]{1,512}$/u.test(token)) {
            return yield* new ProviderRefusedError({ provider: "Hetzner Cloud DNS", message: "The Hetzner Cloud API token is missing or malformed." });
          }
          const res = yield* providerJsonRequest({
            provider: "Hetzner Cloud DNS",
            url: `${apiBase}${path}`,
            method,
            headers: { authorization: `Bearer ${token}` },
            body,
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
            passThroughHttpStatus: allow404,
          });
          if (allow404 && res.status === 404) return res;
          if (res.status >= 400 && !(method === "DELETE" && res.status === 404)) {
            const errObj = typeof res.body === "object" && res.body !== null && "error" in res.body
              ? (res.body as { error?: { message?: unknown } }).error
              : undefined;
            const detail = typeof errObj?.message === "string"
              ? errObj.message
              : typeof res.body === "object" && res.body !== null && "message" in res.body && typeof (res.body as { message?: unknown }).message === "string"
                ? (res.body as { message: string }).message
                : `HTTP ${res.status}`;
            return yield* new ProviderRefusedError({
              provider: "Hetzner Cloud DNS",
              message: `Hetzner Cloud DNS refused the request: ${redactProviderSecrets(detail, secrets)}`,
              status: res.status,
            });
          }
          return res;
        });

      const resolveApex = Effect.fn("Hetzner.resolveApex")(function* (zoneId: string) {
        const cached = zoneApexCache.get(zoneId);
        if (cached) return cached;
        const { status, body } = yield* call("GET", `/zones/${encodeURIComponent(zoneId)}`, undefined, true);
        const decoded = yield* decodeZoneDetail(body).pipe(
          Effect.mapError(() => new ProviderMalformedError({ provider: "Hetzner Cloud DNS", message: "Hetzner Cloud DNS returned an unexpected zone response.", status })),
        );
        const apex = normalizeFqdn(decoded.zone.name);
        zoneApexCache.set(zoneId, apex);
        return apex;
      });

      const expandRrset = (rrset: typeof HetznerRrset.Type, apex: string): DnsProviderRecord[] => {
        const upper = rrset.type.toUpperCase();
        if (!isRecordType(upper)) return [];
        const rel = rrset.name.trim() || "@";
        const fqdn = relativeToFqdn(rel, apex);
        const ttl = typeof rrset.ttl === "number" && rrset.ttl > 0 ? rrset.ttl : 300;
        return rrset.records.map((entry) => {
          let content = upper === "TXT" ? unquoteTxt(entry.value) : entry.value;
          let priority: number | undefined;
          if (upper === "MX") {
            const m = /^(\d+)\s+(.+)$/u.exec(content.trim());
            if (m) {
              priority = Number(m[1]);
              content = m[2]!.trim();
            }
          }
          return {
            id: encodeHetznerRecordId(rel, upper, entry.value),
            name: fqdn,
            type: upper,
            content,
            ttl,
            ...(priority !== undefined ? { priority } : {}),
            ...(typeof entry.comment === "string" && entry.comment.length > 0 ? { comment: entry.comment } : {}),
          };
        });
      };

      const fetchRrset = (zone: string, relName: string, type: DnsProviderRecordType) =>
        Effect.gen(function* () {
          const res = yield* call(
            "GET",
            `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(relName)}/${encodeURIComponent(type)}`,
            undefined,
            true,
            true,
          );
          if (res.status === 404) return undefined;
          const decoded = yield* decodeSingleRrset(res.body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "Hetzner Cloud DNS", message: "Hetzner Cloud DNS returned an unexpected RRSet.", status: res.status })),
          );
          return decoded.rrset;
        });

      const listPage = (zoneId: string, query: { readonly name?: string; readonly type?: DnsProviderRecordType; readonly cursor?: string } = {}) =>
        Effect.gen(function* () {
          const zone = yield* checkZone(zoneId);
          const apex = yield* resolveApex(zone);
          const page = query.cursor === undefined ? 1 : Number(query.cursor);
          if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
            return yield* new ProviderRefusedError({ provider: "Hetzner Cloud DNS", message: "The record page cursor is invalid." });
          }
          const search = new URLSearchParams({ page: String(page), per_page: "50" });
          if (query.name) search.set("name", fqdnToRelative(query.name, apex));
          if (query.type) search.set("type", query.type);
          const { status, body } = yield* call("GET", `/zones/${encodeURIComponent(zone)}/rrsets?${search}`, undefined, true);
          const decoded = yield* decodeRrsets(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "Hetzner Cloud DNS", message: "Hetzner Cloud DNS returned an unexpected RRSet list.", status })),
          );
          const targetName = query.name ? normalizeFqdn(query.name) : undefined;
          const records = decoded.rrsets
            .flatMap((rrset) => expandRrset(rrset, apex))
            .filter((row) => (!targetName || row.name === targetName) && (!query.type || row.type === query.type));
          const nextPage = decoded.meta?.pagination?.next_page;
          return {
            records,
            ...(typeof nextPage === "number" && nextPage > page ? { next: String(nextPage) } : {}),
          };
        });

      return {
        zones: ({ cursor }) => present(Effect.gen(function* () {
          const page = cursor === undefined ? 1 : Number(cursor);
          if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
            return yield* new ProviderRefusedError({ provider: "Hetzner Cloud DNS", message: "The zone page cursor is invalid." });
          }
          const { status, body } = yield* call("GET", `/zones?page=${page}&per_page=50`, undefined, true);
          const decoded = yield* decodeZones(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "Hetzner Cloud DNS", message: "Hetzner Cloud DNS returned an unexpected zone list.", status })),
          );
          const zones = decoded.zones.map((z) => {
            const id = String(z.id);
            const apex = normalizeFqdn(z.name);
            zoneApexCache.set(id, apex);
            zoneApexCache.set(apex, apex);
            return { id, apex };
          });
          const nextPage = decoded.meta?.pagination?.next_page;
          const last = decoded.meta?.pagination?.last_page;
          const hasNext = (typeof nextPage === "number" && nextPage > page) || (typeof last === "number" && page < last);
          return { zones, ...(hasNext ? { next: String(nextPage ?? page + 1) } : {}) };
        })),
        records: (zoneId, { name, type }) => present(listPage(zoneId, { name, type }).pipe(Effect.map((p) => p.records))),
        listRecords: (zoneId, query = {}) => present(listPage(zoneId, query)),
        create: (zoneId, record) => present(Effect.gen(function* () {
          const zone = yield* checkZone(zoneId);
          const apex = yield* resolveApex(zone);
          const rel = fqdnToRelative(record.name, apex);
          const value = formatHetznerValue(record);
          const entry = { value, ...(record.comment ? { comment: record.comment } : {}) };
          const existing = yield* fetchRrset(zone, rel, record.type);
          if (existing) {
            yield* call(
              "POST",
              `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(rel)}/${encodeURIComponent(record.type)}/actions/add_records`,
              { records: [entry], ...(record.ttl ? { ttl: record.ttl } : {}) },
            );
          } else {
            yield* call("POST", `/zones/${encodeURIComponent(zone)}/rrsets`, {
              name: rel,
              type: record.type,
              ttl: record.ttl,
              records: [entry],
            });
          }
          return {
            id: encodeHetznerRecordId(rel, record.type, value),
            name: relativeToFqdn(rel, apex),
            type: record.type,
            content: record.content.trim(),
            ttl: record.ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
            ...(record.comment ? { comment: record.comment } : {}),
          };
        })),
        update: (zoneId, recordId, record) => present(Effect.gen(function* () {
          const zone = yield* checkZone(zoneId);
          const apex = yield* resolveApex(zone);
          const decoded = decodeHetznerRecordId(recordId);
          const rel = fqdnToRelative(record.name, apex);
          const value = formatHetznerValue(record);
          const entry = { value, ...(record.comment ? { comment: record.comment } : {}) };
          const sameSlot = decoded && decoded.name === rel && decoded.type === record.type;
          if (sameSlot) {
            const existing = yield* fetchRrset(zone, rel, record.type);
            const remaining = (existing?.records ?? []).filter((r) => r.value !== decoded.value);
            yield* call(
              "POST",
              `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(rel)}/${encodeURIComponent(record.type)}/actions/set_records`,
              { records: [...remaining, entry] },
            );
            if (record.ttl && existing?.ttl !== record.ttl) {
              yield* call(
                "POST",
                `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(rel)}/${encodeURIComponent(record.type)}/actions/change_ttl`,
                { ttl: record.ttl },
              );
            }
          } else {
            const existingTarget = yield* fetchRrset(zone, rel, record.type);
            if (existingTarget) {
              yield* call(
                "POST",
                `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(rel)}/${encodeURIComponent(record.type)}/actions/add_records`,
                { records: [entry], ...(record.ttl ? { ttl: record.ttl } : {}) },
              );
            } else {
              yield* call("POST", `/zones/${encodeURIComponent(zone)}/rrsets`, {
                name: rel, type: record.type, ttl: record.ttl, records: [entry],
              });
            }
            if (decoded) {
              const oldSet = yield* fetchRrset(zone, decoded.name, decoded.type);
              if (oldSet) {
                if (oldSet.records.length <= 1) {
                  yield* call("DELETE", `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(decoded.name)}/${encodeURIComponent(decoded.type)}`);
                } else {
                  yield* call(
                    "POST",
                    `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(decoded.name)}/${encodeURIComponent(decoded.type)}/actions/remove_records`,
                    { records: [{ value: decoded.value }] },
                  );
                }
              }
            }
          }
          return {
            id: encodeHetznerRecordId(rel, record.type, value),
            name: relativeToFqdn(rel, apex),
            type: record.type,
            content: record.content.trim(),
            ttl: record.ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
            ...(record.comment ? { comment: record.comment } : {}),
          };
        })),
        remove: (zoneId, recordId) => present(Effect.gen(function* () {
          const zone = yield* checkZone(zoneId);
          const decoded = decodeHetznerRecordId(recordId);
          if (!decoded) return;
          const existing = yield* fetchRrset(zone, decoded.name, decoded.type);
          if (!existing) return;
          const remaining = existing.records.filter((r) => r.value !== decoded.value);
          if (remaining.length === existing.records.length) return;
          if (remaining.length === 0) {
            yield* call("DELETE", `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(decoded.name)}/${encodeURIComponent(decoded.type)}`);
          } else {
            yield* call(
              "POST",
              `/zones/${encodeURIComponent(zone)}/rrsets/${encodeURIComponent(decoded.name)}/${encodeURIComponent(decoded.type)}/actions/remove_records`,
              { records: [{ value: decoded.value }] },
            );
          }
        })),
      };
    },
  };
}

export const hetznerDnsProvider = createHetznerDnsProvider();
