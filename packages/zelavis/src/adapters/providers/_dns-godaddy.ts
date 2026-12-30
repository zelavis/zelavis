/**
 * First-party GoDaddy DNS driver behind the `zelavis/edge:dns` contract.
 *
 * Uses the GoDaddy REST API (`/v1/domains`) with `sso-key <apiKey>:<apiSecret>` authentication.
 * Because GoDaddy identifies DNS records by `(type, name, data)` rather than an opaque record id,
 * each record receives a stable URL-safe composite id derived from its type, relative name, and content.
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
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u;

const GoDaddyDomain = Schema.Struct({ domain: Schema.String, status: Schema.optional(Schema.String) });
const GoDaddyRecord = Schema.Struct({
  type: Schema.String,
  name: Schema.String,
  data: Schema.String,
  ttl: Schema.optional(Schema.Number),
  priority: Schema.optional(Schema.Number),
});
const decodeDomains = Schema.decodeUnknownEffect(Schema.Array(GoDaddyDomain));
const decodeRecords = Schema.decodeUnknownEffect(Schema.Array(GoDaddyRecord));

function encodeGoDaddyRecordId(type: DnsProviderRecordType, relName: string, data: string): string {
  return Buffer.from(JSON.stringify([type, relName, data]), "utf8").toString("base64url");
}

function decodeGoDaddyRecordId(id: string): { readonly type: DnsProviderRecordType; readonly name: string; readonly data: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 3) return undefined;
    const [type, name, data] = parsed;
    if (typeof type !== "string" || !isRecordType(type) || typeof name !== "string" || typeof data !== "string") return undefined;
    return { type, name, data };
  } catch {
    return undefined;
  }
}

export function createGoDaddyDnsProvider(options: { readonly apiBase?: string } = {}): DnsProviderDefinition {
  const apiBase = trimTrailing(options.apiBase ?? "https://api.godaddy.com/v1", "/");
  return {
    name: "godaddy",
    title: "GoDaddy DNS",
    credentials: [
      { name: "apiKey", label: "API key", secret: false },
      { name: "apiSecret", label: "API secret", secret: true },
    ],
    tokenGuidance: "Create a Production API Key & Secret in the GoDaddy Developer Portal (developer.godaddy.com/keys). Credentials are encrypted at rest.",
    setupGuide: {
      portalUrl: "https://developer.godaddy.com/keys",
      portalLabel: "Open GoDaddy API Keys",
      steps: [
        "Sign in to the GoDaddy Developer Portal and open API Keys.",
        "Click Create New API Key and give it a name (e.g. Zelavis DNS).",
        "Select the Production environment (OTE is only for test domains).",
        "Copy both the Key and Secret immediately (the Secret is only shown once) and paste them below.",
      ],
      note: "GoDaddy requires at least 1 active domain (or Discount Domain Club / Domain Pro) on your account to use the Production DNS API.",
    },
    createClient(credentials, context): DnsProviderClient {
      const apiKey = credentials.apiKey ?? "";
      const apiSecret = credentials.apiSecret ?? "";
      const secrets = [apiKey, apiSecret];

      const checkDomain = (zoneId: string) => {
        const clean = normalizeFqdn(zoneId);
        return DOMAIN_RE.test(clean)
          ? Effect.succeed(clean)
          : Effect.fail(new ProviderRefusedError({ provider: "GoDaddy DNS", message: "The GoDaddy zone domain is invalid." }));
      };

      const call = (method: "GET" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, retryable = false) =>
        Effect.gen(function* () {
          if (!/^[\x21-\x7e]{1,256}$/u.test(apiKey) || !/^[\x21-\x7e]{1,256}$/u.test(apiSecret)) {
            return yield* new ProviderRefusedError({ provider: "GoDaddy DNS", message: "GoDaddy API key or secret is missing or malformed." });
          }
          const res = yield* providerJsonRequest({
            provider: "GoDaddy DNS",
            url: `${apiBase}${path}`,
            method,
            headers: { authorization: `sso-key ${apiKey}:${apiSecret}` },
            body,
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
          });
          if (res.status >= 400 && !(method === "DELETE" && res.status === 404)) {
            const detail = typeof res.body === "object" && res.body !== null && "message" in res.body && typeof (res.body as { message?: unknown }).message === "string"
              ? (res.body as { message: string }).message
              : `HTTP ${res.status}`;
            return yield* new ProviderRefusedError({
              provider: "GoDaddy DNS",
              message: `GoDaddy DNS refused the request: ${redactProviderSecrets(detail, secrets)}`,
              status: res.status,
            });
          }
          return res;
        });

      const mapRecord = (row: typeof GoDaddyRecord.Type, apex: string): DnsProviderRecord | undefined => {
        const upper = row.type.toUpperCase();
        if (!isRecordType(upper)) return undefined;
        const rel = row.name.trim() || "@";
        return {
          id: encodeGoDaddyRecordId(upper, rel, row.data),
          name: relativeToFqdn(rel, apex),
          type: upper,
          content: row.data,
          ttl: typeof row.ttl === "number" && row.ttl >= 600 ? row.ttl : 600,
          ...(typeof row.priority === "number" ? { priority: row.priority } : {}),
        };
      };

      const fetchRecords = (domain: string, type?: DnsProviderRecordType, relName?: string) =>
        Effect.gen(function* () {
          const suffix = type && relName !== undefined
            ? `/${encodeURIComponent(type)}/${encodeURIComponent(relName)}`
            : type
              ? `/${encodeURIComponent(type)}`
              : "";
          const { status, body } = yield* call("GET", `/domains/${encodeURIComponent(domain)}/records${suffix}`, undefined, true);
          const decoded = yield* decodeRecords(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy DNS", message: "GoDaddy DNS returned an unexpected record list.", status })),
          );
          return decoded.map((row) => mapRecord(row, domain)).filter((row): row is DnsProviderRecord => row !== undefined);
        });

      return {
        zones: ({ cursor }) => present(Effect.gen(function* () {
          const marker = cursor ? `&marker=${encodeURIComponent(cursor)}` : "";
          const { status, body } = yield* call("GET", `/domains?statuses=ACTIVE&limit=100${marker}`, undefined, true);
          const decoded = yield* decodeDomains(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy DNS", message: "GoDaddy DNS returned an unexpected domain list.", status })),
          );
          const zones = decoded.map((row) => {
            const apex = normalizeFqdn(row.domain);
            return { id: apex, apex };
          });
          return {
            zones,
            ...(zones.length === 100 ? { next: zones[zones.length - 1]!.apex } : {}),
          };
        })),
        records: (zoneId, { name, type }) => present(Effect.gen(function* () {
          const domain = yield* checkDomain(zoneId);
          const rel = fqdnToRelative(name, domain);
          return yield* fetchRecords(domain, type, rel);
        })),
        listRecords: (zoneId, query = {}) => present(Effect.gen(function* () {
          const domain = yield* checkDomain(zoneId);
          const rel = query.name ? fqdnToRelative(query.name, domain) : undefined;
          const rows = yield* fetchRecords(domain, query.type, query.type ? rel : undefined);
          const filtered = query.name
            ? rows.filter((row) => row.name === normalizeFqdn(query.name!))
            : rows;
          return { records: filtered };
        })),
        create: (zoneId, record) => present(Effect.gen(function* () {
          const domain = yield* checkDomain(zoneId);
          const rel = fqdnToRelative(record.name, domain);
          const ttl = Math.max(600, Math.floor(record.ttl));
          yield* call("PATCH", `/domains/${encodeURIComponent(domain)}/records`, [{
            type: record.type,
            name: rel,
            data: record.content,
            ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
          }]);
          return {
            id: encodeGoDaddyRecordId(record.type, rel, record.content),
            name: relativeToFqdn(rel, domain),
            type: record.type,
            content: record.content,
            ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
          };
        })),
        update: (zoneId, recordId, record) => present(Effect.gen(function* () {
          const domain = yield* checkDomain(zoneId);
          const existing = decodeGoDaddyRecordId(recordId);
          const rel = fqdnToRelative(record.name, domain);
          const ttl = Math.max(600, Math.floor(record.ttl));
          const sameSlot = existing && existing.type === record.type && existing.name === rel;
          if (sameSlot) {
            const current = yield* fetchRecords(domain, record.type, rel);
            const next = current
              .filter((r) => r.content !== existing.data)
              .map((r) => ({ type: r.type, name: rel, data: r.content, ttl: r.ttl, ...(r.priority !== undefined ? { priority: r.priority } : {}) }));
            next.push({ type: record.type, name: rel, data: record.content, ttl, ...(record.priority !== undefined ? { priority: record.priority } : {}) });
            yield* call("PUT", `/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(record.type)}/${encodeURIComponent(rel)}`, next);
          } else {
            yield* call("PATCH", `/domains/${encodeURIComponent(domain)}/records`, [{
              type: record.type,
              name: rel,
              data: record.content,
              ttl,
              ...(record.priority !== undefined ? { priority: record.priority } : {}),
            }]);
            if (existing) {
              const oldRows = yield* fetchRecords(domain, existing.type, existing.name);
              const remaining = oldRows.filter((r) => r.content !== existing.data);
              if (remaining.length === 0) {
                yield* call("DELETE", `/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(existing.type)}/${encodeURIComponent(existing.name)}`);
              } else {
                yield* call("PUT", `/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(existing.type)}/${encodeURIComponent(existing.name)}`,
                  remaining.map((r) => ({ type: r.type, name: existing.name, data: r.content, ttl: r.ttl, ...(r.priority !== undefined ? { priority: r.priority } : {}) })));
              }
            }
          }
          return {
            id: encodeGoDaddyRecordId(record.type, rel, record.content),
            name: relativeToFqdn(rel, domain),
            type: record.type,
            content: record.content,
            ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
          };
        })),
        remove: (zoneId, recordId) => present(Effect.gen(function* () {
          const domain = yield* checkDomain(zoneId);
          const decoded = decodeGoDaddyRecordId(recordId);
          if (!decoded) return;
          const current = yield* fetchRecords(domain, decoded.type, decoded.name);
          const remaining = current.filter((row) => row.content !== decoded.data);
          if (remaining.length === current.length) return;
          if (remaining.length === 0) {
            yield* call("DELETE", `/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(decoded.type)}/${encodeURIComponent(decoded.name)}`);
          } else {
            yield* call("PUT", `/domains/${encodeURIComponent(domain)}/records/${encodeURIComponent(decoded.type)}/${encodeURIComponent(decoded.name)}`,
              remaining.map((r) => ({ type: r.type, name: decoded.name, data: r.content, ttl: r.ttl, ...(r.priority !== undefined ? { priority: r.priority } : {}) })));
          }
        })),
      };
    },
  };
}

export const godaddyDnsProvider = createGoDaddyDnsProvider();
