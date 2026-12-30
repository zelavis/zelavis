/**
 * The built-in Cloudflare DNS driver: REST calls behind the `zelavis/edge:dns` contract.
 *
 * Provider-specific, so it lives behind the adapter boundary and only the Node adapter hands it to the composition.
 * Supports full zone record listing, creation, in-place update, and idempotent deletion across
 * `A`, `AAAA`, `TXT`, `CNAME`, `MX`, `SRV`, `CAA`, and `NS` records.
 * The token is sent only as the `Authorization` header and never appears in an error message.
 */
import { trimTrailing } from "../../core/trim.js";
import { Data, Duration, Effect, Schedule, Schema } from "effect";
import { present } from "../../core/runtime/effect-boundary.js";
import {
  DNS_RECORD_TYPES,
  type DnsProviderClient,
  type DnsProviderDefinition,
  type DnsProviderRecord,
} from "../../edge/dns-provider.js";

export class CloudflareDnsError extends Data.TaggedError("CloudflareDnsError")<{ readonly message: string; readonly status?: number; readonly retryable?: boolean }> {}

const Failure = Schema.Struct({ code: Schema.optional(Schema.Number), message: Schema.String });
const Envelope = <A extends Schema.Top>(result: A) => Schema.Struct({
  success: Schema.Boolean,
  errors: Schema.optional(Schema.Array(Failure)),
  result: Schema.optional(Schema.NullOr(result)),
  result_info: Schema.optional(Schema.Struct({ page: Schema.optional(Schema.Number), total_pages: Schema.optional(Schema.Number) })),
});
const Zone = Schema.Struct({ id: Schema.String, name: Schema.String });
const RecordType = Schema.Literals(DNS_RECORD_TYPES);
const Record = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  content: Schema.String,
  ttl: Schema.Number,
  priority: Schema.optional(Schema.NullOr(Schema.Number)),
  proxied: Schema.optional(Schema.NullOr(Schema.Boolean)),
  comment: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeZones = Schema.decodeUnknownEffect(Envelope(Schema.Array(Zone)));
const decodeRecords = Schema.decodeUnknownEffect(Envelope(Schema.Array(Record)));
const decodeRecord = Schema.decodeUnknownEffect(Envelope(Record));
const decodeAny = Schema.decodeUnknownEffect(Envelope(Schema.Unknown));
const isRecordType = Schema.is(RecordType);

const IDENTIFIER = /^[A-Za-z0-9]{1,64}$/u;
const MAX_BODY = 1_048_576;

export function createCloudflareDnsProvider(options: { readonly apiBase?: string } = {}): DnsProviderDefinition {
  const apiBase = trimTrailing(options.apiBase ?? "https://api.cloudflare.com/client/v4", "/");
  return {
    name: "cloudflare",
    title: "Cloudflare",
    credentials: [{ name: "apiToken", label: "API token", secret: true }],
    tokenGuidance: "Create an API token with Zone → DNS → Edit for only the zones Zelavis should manage. It cannot change your account or other zones.",
    setupGuide: {
      portalUrl: "https://dash.cloudflare.com/profile/api-tokens",
      portalLabel: "Open Cloudflare API Tokens",
      steps: [
        "Open Cloudflare Dashboard → My Profile → API Tokens and click Create Token.",
        "Click Use template next to Edit zone DNS (pre-fills Zone → DNS → Edit).",
        "Under Zone Resources, choose Include → Specific zone (recommended) or All zones.",
        "Click Continue to summary → Create Token, then copy the token immediately (shown only once).",
      ],
      note: "Do not use your Global API Key. A scoped API token limits access strictly to DNS records on the selected zones.",
    },
    createClient(credentials, context): DnsProviderClient {
      const token = credentials.apiToken ?? "";
      const identifier = (value: string, what: string) => IDENTIFIER.test(value)
        ? Effect.succeed(value) : Effect.fail(new CloudflareDnsError({ message: `The Cloudflare ${what} id is invalid.` }));

      const request = Effect.fn("Cloudflare.request")(function* (
        method: "GET" | "POST" | "PUT" | "DELETE",
        path: string,
        body?: unknown,
        retryable = false,
      ) {
        if (!/^[\x21-\x7e]{1,512}$/u.test(token)) return yield* new CloudflareDnsError({ message: "The Cloudflare API token is missing or malformed." });
        const attempt = Effect.gen(function* () {
          const response = yield* Effect.tryPromise({
            try: () => context.fetch(`${apiBase}${path}`, {
              method,
              headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
              redirect: "error",
              ...(context.signal ? { signal: context.signal } : {}),
            }),
            catch: () => new CloudflareDnsError({ message: "Cloudflare could not be reached.", retryable: true }),
          });
          const text = yield* Effect.tryPromise({
            try: () => response.text(),
            catch: () => new CloudflareDnsError({ message: "Cloudflare's answer could not be read.", status: response.status }),
          });
          if (text.length > MAX_BODY) return yield* new CloudflareDnsError({ message: "Cloudflare's answer is too large.", status: response.status });
          const parsed: unknown = yield* Effect.try({
            try: (): unknown => JSON.parse(text),
            catch: () => new CloudflareDnsError({ message: `Cloudflare answered HTTP ${response.status} without JSON.`, status: response.status, retryable: response.status >= 500 || response.status === 429 }),
          });
          if (retryable && (response.status === 429 || response.status >= 500)) {
            return yield* new CloudflareDnsError({ message: `Cloudflare answered HTTP ${response.status}.`, status: response.status, retryable: true });
          }
          return { status: response.status, body: parsed };
        });
        if (retryable) {
          return yield* attempt.pipe(
            Effect.retry({
              times: 2,
              schedule: Schedule.exponential(Duration.millis(120)).pipe(Schedule.jittered),
              while: (err) => err.retryable === true && !context.signal?.aborted,
            }),
          );
        }
        return yield* attempt;
      });

      const unwrap = <A>(status: number, envelope: { readonly success: boolean; readonly errors?: readonly { readonly message: string }[]; readonly result?: A | null }) => {
        if (envelope.success && envelope.result !== undefined && envelope.result !== null) return Effect.succeed(envelope.result);
        const detail = envelope.errors?.map((error) => error.message).filter(Boolean).join("; ").slice(0, 300) || `HTTP ${status}`;
        // The provider's own message, which names the request and never echoes the token.
        return Effect.fail(new CloudflareDnsError({ message: `Cloudflare refused the request: ${detail.split(token).join("[token]")}`, status }));
      };
      const malformed = (status: number) => () => new CloudflareDnsError({ message: "Cloudflare's answer has an unexpected shape.", status });

      const mapRecord = (value: typeof Record.Type): DnsProviderRecord | undefined => {
        if (!isRecordType(value.type)) return undefined;
        return {
          id: value.id,
          name: value.name.toLowerCase().replace(/\.$/u, ""),
          type: value.type,
          content: value.content,
          ttl: value.ttl,
          ...(typeof value.priority === "number" ? { priority: value.priority } : {}),
          ...(typeof value.proxied === "boolean" ? { proxied: value.proxied } : {}),
          ...(typeof value.comment === "string" && value.comment.length > 0 ? { comment: value.comment } : {}),
        };
      };

      const toRecord = (value: typeof Record.Type): Effect.Effect<DnsProviderRecord, CloudflareDnsError> => {
        const mapped = mapRecord(value);
        return mapped
          ? Effect.succeed(mapped)
          : Effect.fail(new CloudflareDnsError({ message: "Cloudflare answered with a record of another type." }));
      };

      const recordPayload = (record: Omit<DnsProviderRecord, "id">) => ({
        type: record.type,
        name: record.name,
        content: record.content,
        ttl: record.ttl,
        ...(record.priority !== undefined ? { priority: record.priority } : {}),
        ...(record.proxied !== undefined ? { proxied: record.proxied } : {}),
        ...(record.comment !== undefined ? { comment: record.comment } : {}),
      });

      return {
        zones: ({ cursor }) => present(Effect.gen(function* () {
          const page = cursor === undefined ? 1 : Number(cursor);
          if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) return yield* new CloudflareDnsError({ message: "The zone page cursor is invalid." });
          const { status, body } = yield* request("GET", `/zones?page=${page}&per_page=50`, undefined, true);
          const envelope = yield* decodeZones(body).pipe(Effect.mapError(malformed(status)));
          const zones = yield* unwrap(status, envelope);
          const total = envelope.result_info?.total_pages ?? page;
          return {
            zones: zones.map((zone) => ({ id: zone.id, apex: zone.name.toLowerCase().replace(/\.$/u, "") })),
            ...(page < total ? { next: String(page + 1) } : {}),
          };
        })),
        records: (zoneId, { name, type }) => present(Effect.gen(function* () {
          const zone = yield* identifier(zoneId, "zone");
          const search = new URLSearchParams({ name, type, per_page: "100" });
          const { status, body } = yield* request("GET", `/zones/${zone}/dns_records?${search}`, undefined, true);
          const records = yield* unwrap(status, yield* decodeRecords(body).pipe(Effect.mapError(malformed(status))));
          return yield* Effect.forEach(records, toRecord);
        })),
        listRecords: (zoneId, query = {}) => present(Effect.gen(function* () {
          const zone = yield* identifier(zoneId, "zone");
          const page = query.cursor === undefined ? 1 : Number(query.cursor);
          if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) return yield* new CloudflareDnsError({ message: "The record page cursor is invalid." });
          const search = new URLSearchParams({ page: String(page), per_page: "100" });
          if (query.name) search.set("name", query.name);
          if (query.type) search.set("type", query.type);
          const { status, body } = yield* request("GET", `/zones/${zone}/dns_records?${search}`, undefined, true);
          const envelope = yield* decodeRecords(body).pipe(Effect.mapError(malformed(status)));
          const raw = yield* unwrap(status, envelope);
          const records = raw.map(mapRecord).filter((row): row is DnsProviderRecord => row !== undefined);
          const total = envelope.result_info?.total_pages ?? page;
          return {
            records,
            ...(page < total ? { next: String(page + 1) } : {}),
          };
        })),
        create: (zoneId, record) => present(Effect.gen(function* () {
          const zone = yield* identifier(zoneId, "zone");
          const { status, body } = yield* request("POST", `/zones/${zone}/dns_records`, recordPayload(record));
          return yield* toRecord(yield* unwrap(status, yield* decodeRecord(body).pipe(Effect.mapError(malformed(status)))));
        })),
        update: (zoneId, recordId, record) => present(Effect.gen(function* () {
          const zone = yield* identifier(zoneId, "zone");
          const id = yield* identifier(recordId, "record");
          const { status, body } = yield* request("PUT", `/zones/${zone}/dns_records/${id}`, recordPayload(record));
          return yield* toRecord(yield* unwrap(status, yield* decodeRecord(body).pipe(Effect.mapError(malformed(status)))));
        })),
        remove: (zoneId, recordId) => present(Effect.gen(function* () {
          const zone = yield* identifier(zoneId, "zone");
          const id = yield* identifier(recordId, "record");
          const { status, body } = yield* request("DELETE", `/zones/${zone}/dns_records/${id}`);
          if (status === 404) return;
          yield* unwrap(status, yield* decodeAny(body).pipe(Effect.mapError(malformed(status))));
        })),
      };
    },
  };
}

export const cloudflareDnsProvider = createCloudflareDnsProvider();
