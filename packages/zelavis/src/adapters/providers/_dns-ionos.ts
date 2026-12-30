/**
 * First-party IONOS Cloud DNS driver behind the `zelavis/edge:dns` contract.
 *
 * Uses the IONOS DNS API (`/dns/v1`) with `X-API-Key: <publicPrefix>.<secret>` authentication,
 * full zone record CRUD across `A | AAAA | TXT | CNAME | MX | SRV | CAA | NS`,
 * Effect Schema validation, bounded transient retries on reads, and credential redaction.
 */
import { Effect, Schema } from "effect";
import { trimTrailing } from "../../core/trim.js";
import { present } from "../../core/runtime/effect-boundary.js";
import {
  DNS_RECORD_TYPES,
  type DnsProviderClient,
  type DnsProviderDefinition,
  type DnsProviderRecord,
} from "../../edge/dns-provider.js";
import {
  normalizeFqdn,
  ProviderMalformedError,
  ProviderRefusedError,
  providerJsonRequest,
  redactProviderSecrets,
} from "./_provider-http.js";

const RecordType = Schema.Literals(DNS_RECORD_TYPES);
const isRecordType = Schema.is(RecordType);
const IDENTIFIER = /^[A-Za-z0-9-]{1,128}$/u;

const IonosZone = Schema.Struct({ id: Schema.String, name: Schema.String });
const IonosRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  content: Schema.String,
  ttl: Schema.optional(Schema.Number),
  prio: Schema.optional(Schema.NullOr(Schema.Number)),
});
const IonosZoneWithRecords = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  records: Schema.optional(Schema.Array(IonosRecord)),
});

const decodeZones = Schema.decodeUnknownEffect(Schema.Array(IonosZone));
const decodeZoneWithRecords = Schema.decodeUnknownEffect(IonosZoneWithRecords);
const decodeRecordArray = Schema.decodeUnknownEffect(Schema.Array(IonosRecord));
const decodeRecord = Schema.decodeUnknownEffect(IonosRecord);

export function createIonosDnsProvider(options: { readonly apiBase?: string } = {}): DnsProviderDefinition {
  const apiBase = trimTrailing(options.apiBase ?? "https://api.hosting.ionos.com/dns/v1", "/");
  return {
    name: "ionos",
    title: "IONOS DNS",
    credentials: [
      { name: "publicPrefix", label: "Public prefix", secret: false },
      { name: "secret", label: "API secret", secret: true },
    ],
    tokenGuidance: "Generate an API key pair (Public Prefix + Secret) in the IONOS Developer Portal (developer.hosting.ionos.com/keys). Stored encrypted.",
    setupGuide: {
      portalUrl: "https://developer.hosting.ionos.com/keys",
      portalLabel: "Open IONOS API Keys",
      steps: [
        "Sign in to the IONOS Developer Portal and open API Keys.",
        "Click Create New Key and enter a name (e.g. Zelavis DNS).",
        "Copy both the Public Prefix and Secret (the Secret is only shown once).",
        "Paste the Public Prefix and Secret into the separate fields below — Zelavis formats the X-API-Key header automatically.",
      ],
      note: "IONOS API keys grant DNS and hosting API access for your IONOS account; store them only in Zelavis.",
    },
    createClient(credentials, context): DnsProviderClient {
      const prefix = credentials.publicPrefix ?? "";
      const secret = credentials.secret ?? "";
      const apiKey = `${prefix}.${secret}`;
      const secrets = [secret, apiKey];

      const checkId = (value: string, what: string) => IDENTIFIER.test(value)
        ? Effect.succeed(value)
        : Effect.fail(new ProviderRefusedError({ provider: "IONOS DNS", message: `The IONOS DNS ${what} id is invalid.` }));

      const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, retryable = false) =>
        Effect.gen(function* () {
          if (!/^[\x21-\x7e]{1,256}$/u.test(prefix) || !/^[\x21-\x7e]{1,512}$/u.test(secret)) {
            return yield* new ProviderRefusedError({ provider: "IONOS DNS", message: "IONOS DNS API key prefix or secret is missing or malformed." });
          }
          const res = yield* providerJsonRequest({
            provider: "IONOS DNS",
            url: `${apiBase}${path}`,
            method,
            headers: { "X-API-Key": apiKey },
            body,
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
          });
          if (res.status >= 400 && !(method === "DELETE" && res.status === 404)) {
            const detail = Array.isArray(res.body) && typeof res.body[0]?.message === "string"
              ? res.body[0].message
              : typeof res.body === "object" && res.body !== null && "message" in res.body && typeof (res.body as { message?: unknown }).message === "string"
                ? (res.body as { message: string }).message
                : `HTTP ${res.status}`;
            return yield* new ProviderRefusedError({
              provider: "IONOS DNS",
              message: `IONOS DNS refused the request: ${redactProviderSecrets(detail, secrets)}`,
              status: res.status,
            });
          }
          return res;
        });

      const mapRecord = (row: typeof IonosRecord.Type): DnsProviderRecord | undefined => {
        const upper = row.type.toUpperCase();
        if (!isRecordType(upper)) return undefined;
        return {
          id: row.id,
          name: normalizeFqdn(row.name),
          type: upper,
          content: row.content,
          ttl: typeof row.ttl === "number" && row.ttl > 0 ? row.ttl : 3600,
          ...(typeof row.prio === "number" ? { priority: row.prio } : {}),
        };
      };

      const fetchZoneRecords = (zoneId: string, query?: { readonly name?: string; readonly type?: DnsProviderRecord["type"] }) =>
        Effect.gen(function* () {
          const zone = yield* checkId(zoneId, "zone");
          const search = new URLSearchParams();
          if (query?.name) search.set("recordName", normalizeFqdn(query.name));
          if (query?.type) search.set("recordType", query.type);
          const qs = search.toString();
          const { status, body } = yield* call("GET", `/zones/${zone}${qs ? `?${qs}` : ""}`, undefined, true);
          const decoded = yield* decodeZoneWithRecords(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned an unexpected zone response.", status })),
          );
          const targetName = query?.name ? normalizeFqdn(query.name) : undefined;
          return (decoded.records ?? [])
            .map(mapRecord)
            .filter((row): row is DnsProviderRecord => row !== undefined)
            .filter((row) => (!targetName || row.name === targetName) && (!query?.type || row.type === query.type));
        });

      return {
        zones: () => present(Effect.gen(function* () {
          const { status, body } = yield* call("GET", "/zones", undefined, true);
          const decoded = yield* decodeZones(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned an unexpected zone list.", status })),
          );
          return { zones: decoded.map((z) => ({ id: z.id, apex: normalizeFqdn(z.name) })) };
        })),
        records: (zoneId, { name, type }) => present(fetchZoneRecords(zoneId, { name, type })),
        listRecords: (zoneId, query = {}) => present(fetchZoneRecords(zoneId, query).pipe(Effect.map((records) => ({ records })))),
        create: (zoneId, record) => present(Effect.gen(function* () {
          const zone = yield* checkId(zoneId, "zone");
          const { status, body } = yield* call("POST", `/zones/${zone}/records`, [{
            name: normalizeFqdn(record.name),
            type: record.type,
            content: record.content,
            ttl: record.ttl,
            ...(record.priority !== undefined ? { prio: record.priority } : {}),
            disabled: false,
          }]);
          const created = yield* decodeRecordArray(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned an unexpected created record.", status })),
          );
          const mapped = created[0] ? mapRecord(created[0]) : undefined;
          if (!mapped) return yield* new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned no created record.", status });
          return mapped;
        })),
        update: (zoneId, recordId, record) => present(Effect.gen(function* () {
          const zone = yield* checkId(zoneId, "zone");
          const id = yield* checkId(recordId, "record");
          const { status, body } = yield* call("PUT", `/zones/${zone}/records/${id}`, {
            content: record.content,
            ttl: record.ttl,
            ...(record.priority !== undefined ? { prio: record.priority } : {}),
            disabled: false,
          });
          const decoded = yield* decodeRecord(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned an unexpected updated record.", status })),
          );
          const mapped = mapRecord(decoded);
          if (!mapped) return yield* new ProviderMalformedError({ provider: "IONOS DNS", message: "IONOS DNS returned an unsupported record type.", status });
          return mapped;
        })),
        remove: (zoneId, recordId) => present(Effect.gen(function* () {
          const zone = yield* checkId(zoneId, "zone");
          const id = yield* checkId(recordId, "record");
          yield* call("DELETE", `/zones/${zone}/records/${id}`);
        })),
      };
    },
  };
}

export const ionosDnsProvider = createIonosDnsProvider();
