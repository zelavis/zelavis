/**
 * Operator DNS connections and adopted zones: Platform Edge authority in the System Store.
 *
 * A connection is one provider's credentials, encrypted with a key bound to that provider and never returned. An
 * adopted zone is an apex the operator chose from a connection's zones, with whether customers may take a hosted
 * subdomain one label below it and the addresses those subdomains point at. Every provider call goes through
 * `call`: at most four in flight per provider, ten seconds each, and one `edge.dns.call` log line naming the
 * provider, the operation, the zone apex and the outcome, never a credential.
 */
import { Data, Effect, Schema, Semaphore } from "effect";
import { evaluate, integration, present, unwrapFailure, type TaggedFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreRecord, ZelavisSystemStoreValue } from "../system-store.js";
import { decryptSecret, encryptSecret } from "./acme-crypto.js";
import {
  DNS_RECORD_TYPES,
  type DnsProviderClient,
  type DnsProviderListing,
  type DnsProviderRecord,
  type DnsProviderRecordPage,
  type DnsProviderRecordQuery,
  type DnsProviderRecordType,
  type DnsProviderZone,
  type ProviderSetupGuide,
} from "./dns-provider.js";
import { normalizeProjectDomainHostname } from "./project-domains.js";

export const DNS_CONNECTIONS_NAMESPACE = "edge.dns-connections";
export const DNS_ZONES_NAMESPACE = "edge.dns-zones";
export const DNS_POLICY_NAMESPACE = "edge.domain-policy";
export const MAX_DNS_ZONES = 50;
const MAX_ZONE_PAGES = 20;
const PERMITS_PER_PROVIDER = 4;

export type EdgeDnsErrorCode = "invalid_dns_connection" | "hosted_zone_unavailable" | "dns_zone_not_found" |
  "dns_revision_conflict" | "dns_in_use" | "dns_zone_limit" | "dns_provider_failed" | "dns_provider_unavailable";
export const EDGE_DNS_STATUSES: Readonly<Record<EdgeDnsErrorCode, number>> = {
  invalid_dns_connection: 400, hosted_zone_unavailable: 400, dns_zone_not_found: 404, dns_revision_conflict: 409,
  dns_in_use: 409, dns_zone_limit: 429, dns_provider_failed: 502, dns_provider_unavailable: 503,
};
export class EdgeDnsError extends Data.TaggedError("EdgeDnsError")<{ readonly code: EdgeDnsErrorCode; readonly message: string }> {}
const failure = (code: EdgeDnsErrorCode, message: string) => new EdgeDnsError({ code, message });

const ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$/u;
const isIpv6 = (value: string) => {
  if (!/^[0-9a-f:.]{2,45}$/iu.test(value) || !value.includes(":")) return false;
  try { return new URL(`http://[${value}]/`).hostname.length > 2; } catch { return false; }
};
const Timestamp = Schema.String.check(Schema.isMaxLength(40));
const Secret = Schema.Struct({ ciphertext: Schema.String, iv: Schema.String, tag: Schema.String, algorithm: Schema.Literal("AES-256-GCM") });
const StoredConnection = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  provider: Schema.String,
  credentials: Secret,
  revision: Schema.Natural,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
const Targets = Schema.Struct({
  a: Schema.Array(Schema.String.check(Schema.isPattern(ipv4))).check(Schema.isMaxLength(2)),
  aaaa: Schema.Array(Schema.String.check(Schema.makeFilter(isIpv6))).check(Schema.isMaxLength(2)),
  cname: Schema.optionalKey(Schema.String.check(Schema.makeFilter(value => normalizeProjectDomainHostname(value) === value))),
}).check(Schema.makeFilter(({ a, aaaa, cname }) => cname === undefined || (a.length === 0 && aaaa.length === 0)));
const Apex = Schema.String.check(Schema.makeFilter(value => normalizeProjectDomainHostname(value) === value));
const StoredZone = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  apex: Apex,
  provider: Schema.String,
  zoneId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)),
  hostedSubdomains: Schema.Boolean,
  /** When true, new top-level Projects automatically receive `<projectId>.<apex>` (Vercel-style). At most one zone holds this. */
  defaultForProjects: Schema.optionalKey(Schema.Boolean),
  targets: Targets,
  wildcardCertificateRef: Schema.optionalKey(Schema.String),
  revision: Schema.Natural,
  updatedAt: Timestamp,
});
export type EdgeDnsZone = typeof StoredZone.Type;

const StoredDomainPolicy = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  allowHostedSubdomains: Schema.Boolean,
  allowCustomDomains: Schema.Boolean,
  allowProjectDnsProviders: Schema.Boolean,
  allowProjectRegistrar: Schema.Boolean,
  autoAssignDefaultSubdomain: Schema.Boolean,
  /** Optional hosting-company percentage markup (0–200, up to 2 decimal places) applied to domain quotes. */
  resaleMarkupPercent: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 200 })),
  revision: Schema.Natural,
  updatedAt: Timestamp,
});
export interface EdgeDomainPolicy {
  readonly allowHostedSubdomains: boolean;
  readonly allowCustomDomains: boolean;
  readonly allowProjectDnsProviders: boolean;
  readonly allowProjectRegistrar: boolean;
  readonly autoAssignDefaultSubdomain: boolean;
  readonly resaleMarkupPercent: number;
  readonly revision: number;
  readonly updatedAt?: string;
}
export const DEFAULT_DOMAIN_POLICY: EdgeDomainPolicy = Object.freeze({
  allowHostedSubdomains: true,
  allowCustomDomains: true,
  allowProjectDnsProviders: true,
  allowProjectRegistrar: false,
  autoAssignDefaultSubdomain: true,
  resaleMarkupPercent: 0,
  revision: 0,
});
export const SetDomainPolicySchema = Schema.Struct({
  allowHostedSubdomains: Schema.optionalKey(Schema.Boolean),
  allowCustomDomains: Schema.optionalKey(Schema.Boolean),
  allowProjectDnsProviders: Schema.optionalKey(Schema.Boolean),
  allowProjectRegistrar: Schema.optionalKey(Schema.Boolean),
  autoAssignDefaultSubdomain: Schema.optionalKey(Schema.Boolean),
  resaleMarkupPercent: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 200 }))),
  expectedRevision: Schema.optionalKey(Schema.Natural),
});
export type SetDomainPolicyInput = typeof SetDomainPolicySchema.Type;

export const DnsRecordTypeSchema = Schema.Literals(DNS_RECORD_TYPES);
export const ZoneRecordInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(254)),
  type: DnsRecordTypeSchema,
  content: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  ttl: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 86_400 }))),
  priority: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
  proxied: Schema.optionalKey(Schema.Boolean),
  comment: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
});
export type ZoneRecordInput = typeof ZoneRecordInputSchema.Type;

const strict = { onExcessProperty: "error" } as const;
const decodeConnection = Schema.decodeUnknownSync(StoredConnection);
const decodeZone = Schema.decodeUnknownSync(StoredZone);
const decodePolicy = Schema.decodeUnknownSync(StoredDomainPolicy);

export const ConnectDnsProviderSchema = Schema.Struct({
  credentials: Schema.Record(Schema.String.check(Schema.isMaxLength(32)), Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))),
  expectedRevision: Schema.optionalKey(Schema.Natural),
});
export const AdoptDnsZoneSchema = Schema.Struct({
  provider: Schema.String.check(Schema.isMaxLength(32)),
  zoneId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)),
  hostedSubdomains: Schema.Boolean,
  defaultForProjects: Schema.optionalKey(Schema.Boolean),
  targets: Targets,
  expectedRevision: Schema.optionalKey(Schema.Natural),
});
export const decodeConnectDnsProvider = Schema.decodeUnknownSync(ConnectDnsProviderSchema, strict);
export const decodeAdoptDnsZone = Schema.decodeUnknownSync(AdoptDnsZoneSchema, strict);
export const decodeSetDomainPolicy = Schema.decodeUnknownSync(SetDomainPolicySchema, strict);
export const decodeZoneRecordInput = Schema.decodeUnknownSync(ZoneRecordInputSchema, strict);
export type ConnectDnsProviderInput = typeof ConnectDnsProviderSchema.Type;
export type AdoptDnsZoneInput = typeof AdoptDnsZoneSchema.Type;

/** Exact decimal resale markup (BigInt arithmetic — never floating-point money). */
export function applyResaleMarkup(amount: string, markupPercent: number): string {
  if (!Number.isFinite(markupPercent) || markupPercent <= 0) return amount;
  const [whole, frac = ""] = amount.split(".");
  const baseUnits = BigInt(whole!) * 10_000n + BigInt(frac.padEnd(4, "0").slice(0, 4));
  const basisPoints = BigInt(Math.round(markupPercent * 100)); // 1% = 100 bp, 100% = 10_000 bp
  const totalUnits = (baseUnits * (10_000n + basisPoints) + 5_000n) / 10_000n;
  const outWhole = totalUnits / 10_000n;
  const outFrac = (totalUnits % 10_000n).toString().padStart(4, "0").replace(/0+$/u, "");
  return outFrac.length > 0 ? `${outWhole}.${outFrac}` : `${outWhole}`;
}

/** Resolves a user-entered record name (`"@"`, `"www"`, or FQDN) and checks it belongs to `apex`. */
export function normalizeZoneRecordName(raw: string, apex: string): string | undefined {
  const trimmed = raw.trim().toLowerCase().replace(/\.$/u, "");
  if (!trimmed || trimmed === "@") return apex;
  const candidate = trimmed === apex || trimmed.endsWith(`.${apex}`) ? trimmed : `${trimmed}.${apex}`;
  if (candidate.length > 253) return undefined;
  const labels = candidate.split(".");
  // Allow leading `_` (for `_zelavis-challenge`, `_dmarc`, `_sip._tcp`) and `*` wildcard as first label.
  const validLabel = (part: string, idx: number) =>
    (idx === 0 && part === "*") || /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/u.test(part);
  if (!labels.every(validLabel)) return undefined;
  return candidate === apex || candidate.endsWith(`.${apex}`) ? candidate : undefined;
}

/** Validates record content for well-known record types so broken zone edits fail early. */
export function validateZoneRecordContent(type: DnsProviderRecordType, content: string): string | undefined {
  const trimmed = content.trim();
  if (!trimmed) return "Record content is required.";
  if (type === "A" && !ipv4.test(trimmed)) return "A records require a valid IPv4 address.";
  if (type === "AAAA" && !isIpv6(trimmed)) return "AAAA records require a valid IPv6 address.";
  if ((type === "CNAME" || type === "NS") && !normalizeProjectDomainHostname(trimmed)) {
    return `${type} records require a valid hostname target.`;
  }
  return undefined;
}

export interface EdgeDnsProviderSummary {
  readonly name: string;
  readonly title: string;
  readonly source: "built-in" | "plugin";
  readonly plugin?: string;
  readonly credentials: readonly { readonly name: string; readonly label: string; readonly secret: boolean }[];
  readonly tokenGuidance: string;
  readonly setupGuide?: ProviderSetupGuide;
  readonly connected: boolean;
  readonly revision?: number;
}
export interface EdgeDnsZoneSummary {
  readonly apex: string;
  readonly provider: string;
  readonly zoneId: string;
  readonly hostedSubdomains: boolean;
  readonly defaultForProjects: boolean;
  readonly targets: EdgeDnsZone["targets"];
  readonly wildcardCertificateRef?: string;
  readonly revision: number;
  readonly updatedAt: string;
}
/** A record Zelavis created, named by the provider's id so it is removed by exactly that id. */
export interface DnsRecordRef {
  readonly provider: string;
  readonly zoneId: string;
  readonly recordId: string;
  readonly type: DnsProviderRecordType;
}

/** The address records a hosted subdomain gets from its zone: A and AAAA, or one CNAME; at most four. */
export function hostedRecordsFor(zone: EdgeDnsZone): readonly { readonly type: "A" | "AAAA" | "CNAME"; readonly content: string }[] {
  if (zone.targets.cname) return [{ type: "CNAME", content: zone.targets.cname }];
  return [...zone.targets.a.map(content => ({ type: "A" as const, content })), ...zone.targets.aaaa.map(content => ({ type: "AAAA" as const, content }))];
}

/** What certificates and Project domains use. Not an HTTP surface. */
export interface EdgeDnsAccess {
  /** The adopted zone with the longest apex covering `name` (the apex itself or below it). */
  zoneFor(name: string): Effect.Effect<EdgeDnsZone | undefined, TaggedFailure>;
  /** The zone `hostname` is exactly one label below, when it allows hosted subdomains. */
  hostedZoneFor(hostname: string): Effect.Effect<EdgeDnsZone | undefined, TaggedFailure>;
  /** The single adopted hosted zone marked `defaultForProjects`, if any. */
  defaultHostedZone(): Effect.Effect<EdgeDnsZone | undefined, TaggedFailure>;
  /** Current Platform-level domain policy. */
  policy(): Effect.Effect<EdgeDomainPolicy, TaggedFailure>;
  createRecord(zone: EdgeDnsZone, record: { readonly name: string; readonly type: DnsProviderRecordType; readonly content: string; readonly ttl: number }):
    Effect.Effect<DnsRecordRef, TaggedFailure>;
  removeRecord(ref: DnsRecordRef, apex: string): Effect.Effect<void, TaggedFailure>;
  /** A record at `name` holding exactly `content`, created earlier by Zelavis but whose id was never recorded. */
  findRecord(zone: EdgeDnsZone, record: { readonly name: string; readonly type: DnsProviderRecordType; readonly content: string }):
    Effect.Effect<DnsRecordRef | undefined, TaggedFailure>;
  /** Removes the records at `name` holding exactly `content`: cleanup for a create whose id was never recorded. */
  removeMatching(target: { readonly provider: string; readonly zoneId: string; readonly apex: string },
    record: { readonly name: string; readonly type: DnsProviderRecordType; readonly content: string }): Effect.Effect<number, TaggedFailure>;
  /** True when the live DNS zone already has an address/alias record (`A`, `AAAA`, or `CNAME`) at `hostname`. */
  hasExistingRecords?(zone: EdgeDnsZone, hostname: string): Effect.Effect<boolean, TaggedFailure>;
  setWildcardCertificate(apex: string, ref: string): Effect.Effect<void, TaggedFailure>;
  hostedApexes(): Effect.Effect<readonly string[], TaggedFailure>;
}

export interface EdgeDnsController {
  providers(): Promise<{ readonly providers: readonly EdgeDnsProviderSummary[] }>;
  connect(provider: string, input: ConnectDnsProviderInput): Promise<{ readonly provider: string; readonly revision: number; readonly connected: true }>;
  disconnect(provider: string): Promise<void>;
  providerZones(provider: string, cursor?: string): Promise<{ readonly zones: readonly DnsProviderZone[]; readonly next?: string }>;
  zones(): Promise<{ readonly zones: readonly EdgeDnsZoneSummary[] }>;
  zone(apex: string): Promise<EdgeDnsZoneSummary | undefined>;
  defaultHostedZone(): Promise<EdgeDnsZoneSummary | undefined>;
  adoptZone(apex: string, input: AdoptDnsZoneInput): Promise<EdgeDnsZoneSummary>;
  releaseZone(apex: string): Promise<void>;
  listZoneRecords(apex: string, query?: DnsProviderRecordQuery): Promise<DnsProviderRecordPage>;
  createZoneRecord(apex: string, input: ZoneRecordInput): Promise<DnsProviderRecord>;
  updateZoneRecord(apex: string, recordId: string, input: ZoneRecordInput): Promise<DnsProviderRecord>;
  deleteZoneRecord(apex: string, recordId: string): Promise<void>;
  policy(): Promise<EdgeDomainPolicy>;
  setPolicy(input: SetDomainPolicyInput): Promise<EdgeDomainPolicy>;
  readonly access: EdgeDnsAccess;
}

const summary = (zone: EdgeDnsZone): EdgeDnsZoneSummary => ({
  apex: zone.apex, provider: zone.provider, zoneId: zone.zoneId, hostedSubdomains: zone.hostedSubdomains,
  defaultForProjects: zone.defaultForProjects === true, targets: zone.targets,
  ...(zone.wildcardCertificateRef ? { wildcardCertificateRef: zone.wildcardCertificateRef } : {}),
  revision: zone.revision, updatedAt: zone.updatedAt,
});

export function createEdgeDnsController(options: {
  readonly store: ZelavisSystemStore;
  readonly masterSecret: string;
  readonly providers: readonly DnsProviderListing[];
  readonly fetch?: typeof fetch;
  /** True while a Project domain depends on the zone; release is refused until then. */
  readonly zoneInUse?: (apex: string) => Effect.Effect<boolean, TaggedFailure>;
  readonly callTimeoutMs?: number;
  readonly now?: () => Date;
}): EdgeDnsController {
  const { store, masterSecret } = options;
  const fetcher = options.fetch ?? globalThis.fetch;
  const callTimeoutMs = options.callTimeoutMs ?? 10_000;
  const now = options.now ?? (() => new Date());
  const listings = new Map(options.providers.map(listing => [listing.definition.name, listing]));
  const permits = new Map<string, Semaphore.Semaphore>();
  const permitsFor = (provider: string) => {
    let held = permits.get(provider);
    if (!held) permits.set(provider, held = Semaphore.makeUnsafe(PERMITS_PER_PROVIDER));
    return held;
  };
  const keyFor = (provider: string) => `${masterSecret}\u0000edge.dns:${provider}`;

  const listing = (provider: string) => {
    const found = listings.get(provider);
    return found ? Effect.succeed(found) : Effect.fail(failure("dns_provider_unavailable", `The DNS provider "${provider}" is not installed.`));
  };
  const readConnection = Effect.fn("EdgeDns.readConnection")(function* (provider: string) {
    const record = yield* integration(() => store.get(DNS_CONNECTIONS_NAMESPACE, provider));
    if (!record) return undefined;
    return { record, value: yield* evaluate(() => decodeConnection(record.value)) };
  });
  const readZones = Effect.fn("EdgeDns.readZones")(function* () {
    const records = yield* integration(() => store.list(DNS_ZONES_NAMESPACE));
    return yield* Effect.forEach(records, record => evaluate(() => ({ record, value: decodeZone(record.value) })));
  });
  const readZone = Effect.fn("EdgeDns.readZone")(function* (apex: string) {
    const record = yield* integration(() => store.get(DNS_ZONES_NAMESPACE, apex));
    return record ? { record, value: yield* evaluate(() => decodeZone(record.value)) } : undefined;
  });
  const readPolicy = Effect.fn("EdgeDns.readPolicy")(function* () {
    const record = yield* integration(() => store.get(DNS_POLICY_NAMESPACE, "current"));
    if (!record) return { record: undefined, value: DEFAULT_DOMAIN_POLICY };
    const decoded = yield* evaluate(() => decodePolicy(record.value));
    const value: EdgeDomainPolicy = {
      allowHostedSubdomains: decoded.allowHostedSubdomains,
      allowCustomDomains: decoded.allowCustomDomains,
      allowProjectDnsProviders: decoded.allowProjectDnsProviders,
      allowProjectRegistrar: decoded.allowProjectRegistrar,
      autoAssignDefaultSubdomain: decoded.autoAssignDefaultSubdomain,
      resaleMarkupPercent: decoded.resaleMarkupPercent,
      revision: decoded.revision,
      updatedAt: decoded.updatedAt,
    };
    return { record, value };
  });

  /** One provider call: permit, deadline, audit line; the error says what failed and never repeats a credential. */
  const call = <A>(provider: string, operation: string, apex: string | undefined, use: (client: DnsProviderClient) => Promise<A>) =>
    Effect.gen(function* () {
      const { definition } = yield* listing(provider);
      const connection = yield* readConnection(provider);
      if (!connection) return yield* failure("invalid_dns_connection", `No ${definition.title} connection is configured.`);
      const credentials = yield* evaluate((): Readonly<Record<string, string>> => {
        const decoded: unknown = JSON.parse(decryptSecret(connection.value.credentials, keyFor(provider)));
        return Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String))(decoded);
      });
      return yield* attempt(provider, operation, apex, credentials, use);
    });
  const attempt = <A>(provider: string, operation: string, apex: string | undefined,
    credentials: Readonly<Record<string, string>>, use: (client: DnsProviderClient) => Promise<A>) =>
    Effect.gen(function* () {
      const { definition } = yield* listing(provider);
      const secrets = Object.values(credentials).filter(value => value.length >= 4);
      const clean = (message: string) => secrets.reduce((text, secret) => text.split(secret).join("[credential]"), message).slice(0, 400);
      const outcome = yield* permitsFor(provider).withPermits(1)(
        integration(signal => use(definition.createClient(credentials, { fetch: fetcher, signal })), { interruptible: true }).pipe(
          Effect.timeoutOrElse({
            duration: callTimeoutMs,
            orElse: () => Effect.fail(failure("dns_provider_failed", `${definition.title} did not answer within ${Math.round(callTimeoutMs / 1000)} s.`)),
          }),
          Effect.result,
        ));
      yield* Effect.logInfo("edge.dns.call", { provider, operation, zone: apex ?? null, outcome: outcome._tag === "Success" ? "ok" : "failed" });
      if (outcome._tag === "Success") return outcome.success;
      const error = unwrapFailure(outcome.failure);
      if (error instanceof EdgeDnsError) return yield* error;
      const message = error instanceof Error ? error.message : String(error);
      return yield* failure("dns_provider_failed", `${definition.title} ${operation} failed: ${clean(message)}`);
    });

  const zonesPage = (provider: string, cursor: string | undefined, apex: string | undefined,
    credentials?: Readonly<Record<string, string>>) => {
    if (cursor !== undefined && !/^[A-Za-z0-9._~-]{1,256}$/u.test(cursor)) return Effect.fail(failure("invalid_dns_connection", "The zone page cursor is invalid."));
    const use = (client: DnsProviderClient) => client.zones(cursor === undefined ? {} : { cursor });
    return (credentials ? attempt(provider, "zones", apex, credentials, use) : call(provider, "zones", apex, use)).pipe(
      Effect.flatMap(page => Array.isArray(page?.zones) && page.zones.length <= 500 &&
          page.zones.every(zone => typeof zone?.id === "string" && typeof zone.apex === "string") &&
          (page.next === undefined || typeof page.next === "string")
        ? Effect.succeed({ zones: page.zones.map(zone => ({ id: zone.id, apex: zone.apex })), ...(page.next ? { next: page.next } : {}) })
        : Effect.fail(failure("dns_provider_failed", "The DNS provider answered with an unexpected zone list."))));
  };

  const zoneFor = Effect.fn("EdgeDns.zoneFor")(function* (name: string) {
    const host = name.toLowerCase().replace(/\.$/u, "");
    let best: EdgeDnsZone | undefined;
    for (const { value } of yield* readZones()) {
      if ((host === value.apex || host.endsWith(`.${value.apex}`)) && (!best || value.apex.length > best.apex.length)) best = value;
    }
    return best;
  });

  const defaultHostedZoneEffect = Effect.fn("EdgeDns.defaultHostedZone")(function* () {
    const zones = yield* readZones();
    return zones.find(({ value }) => value.hostedSubdomains && value.defaultForProjects === true)?.value;
  });

  const access: EdgeDnsAccess = {
    zoneFor,
    hostedZoneFor: Effect.fn("EdgeDns.hostedZoneFor")(function* (hostname: string) {
      const dot = hostname.indexOf(".");
      if (dot <= 0) return undefined;
      const zone = (yield* readZone(hostname.slice(dot + 1)))?.value;
      return zone?.hostedSubdomains ? zone : undefined;
    }),
    defaultHostedZone: defaultHostedZoneEffect,
    policy: () => readPolicy().pipe(Effect.map(({ value }) => value)),
    createRecord: Effect.fn("EdgeDns.createRecord")(function* (zone, record) {
      const created = yield* call(zone.provider, "create", zone.apex, client => client.create(zone.zoneId, record));
      if (typeof created?.id !== "string" || created.id.length === 0 || created.id.length > 128) {
        return yield* failure("dns_provider_failed", "The DNS provider answered without a record id.");
      }
      return { provider: zone.provider, zoneId: zone.zoneId, recordId: created.id, type: record.type };
    }),
    removeRecord: (ref, apex) => call(ref.provider, "remove", apex, client => client.remove(ref.zoneId, ref.recordId)),
    findRecord: Effect.fn("EdgeDns.findRecord")(function* (zone, record) {
      const found = yield* call(zone.provider, "records", zone.apex, client => client.records(zone.zoneId, { name: record.name, type: record.type }));
      const row = (Array.isArray(found) ? found : []).find(entry => entry?.content === record.content && typeof entry.id === "string" && entry.id.length <= 128);
      return row ? { provider: zone.provider, zoneId: zone.zoneId, recordId: row.id, type: record.type } : undefined;
    }),
    removeMatching: Effect.fn("EdgeDns.removeMatching")(function* (target, record) {
      const found = yield* call(target.provider, "records", target.apex, client => client.records(target.zoneId, { name: record.name, type: record.type }));
      const matching = (Array.isArray(found) ? found : []).filter(row => row?.content === record.content && typeof row.id === "string").slice(0, 16);
      for (const row of matching) yield* call(target.provider, "remove", target.apex, client => client.remove(target.zoneId, row.id));
      return matching.length;
    }),
    hasExistingRecords: Effect.fn("EdgeDns.hasExistingRecords")(function* (zone, hostname) {
      const targetName = hostname.toLowerCase().replace(/\.$/u, "");
      const conflictTypes: readonly DnsProviderRecordType[] = ["A", "AAAA", "CNAME"];
      const matchesTarget = (rows: readonly DnsProviderRecord[]) =>
        rows.some(row => row && conflictTypes.includes(row.type) && row.name.toLowerCase().replace(/\.$/u, "") === targetName);
      const page = yield* Effect.result(call(zone.provider, "listRecords", zone.apex, client =>
        client.listRecords?.(zone.zoneId, { name: targetName }) ?? Promise.resolve(undefined)));
      if (page._tag === "Success" && page.success) {
        return matchesTarget(Array.isArray(page.success.records) ? page.success.records : []);
      }
      const rows = yield* Effect.result(Effect.forEach(conflictTypes, type =>
        call(zone.provider, "records", zone.apex, client => client.records(zone.zoneId, { name: targetName, type }))));
      if (rows._tag === "Failure") return false;
      return matchesTarget(rows.success.flat());
    }),
    setWildcardCertificate: Effect.fn("EdgeDns.setWildcardCertificate")(function* (apex: string, ref: string) {
      for (let round = 0; round < 4; round++) {
        const current = yield* readZone(apex);
        if (!current) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
        if (current.value.wildcardCertificateRef === ref) return;
        const next = { ...current.value, wildcardCertificateRef: ref, revision: current.value.revision + 1, updatedAt: now().toISOString() };
        if (yield* integration(() => store.compareAndSet(DNS_ZONES_NAMESPACE, apex, current.record.updatedAt, next as unknown as ZelavisSystemStoreValue, current.record.value))) return;
      }
      return yield* failure("dns_revision_conflict", "The zone changed while its wildcard certificate was recorded.");
    }),
    hostedApexes: () => readZones().pipe(Effect.map(zones => zones.filter(({ value }) => value.hostedSubdomains).map(({ value }) => value.apex).sort())),
  };

  const apexOf = (raw: string) => {
    const apex = normalizeProjectDomainHostname(raw);
    return apex ? Effect.succeed(apex) : Effect.fail(failure("dns_zone_not_found", "Enter an exact zone apex."));
  };
  const conflict = () => failure("dns_revision_conflict", "The DNS setting changed. Refresh and retry.");
  const saveCas = (namespace: string, key: string, observed: ZelavisSystemStoreRecord | undefined, value: unknown) =>
    Effect.gen(function* () {
      const stored = value as ZelavisSystemStoreValue;
      const saved = observed
        ? yield* integration(() => store.compareAndSet(namespace, key, observed.updatedAt, stored, observed.value))
        : (yield* integration(() => store.setIfAbsent(namespace, key, stored))).created;
      if (!saved) return yield* conflict();
    });

  return {
    access,
    providers: () => present(Effect.gen(function* () {
      const providers = yield* Effect.forEach(options.providers, ({ definition, source, plugin }) => Effect.gen(function* () {
        const connection = yield* readConnection(definition.name);
        return {
          name: definition.name, title: definition.title, source, ...(plugin ? { plugin } : {}),
          credentials: definition.credentials.map(({ name, label, secret }) => ({ name, label, secret })),
          tokenGuidance: definition.tokenGuidance,
          ...(definition.setupGuide ? { setupGuide: definition.setupGuide } : {}),
          connected: Boolean(connection),
          ...(connection ? { revision: connection.value.revision } : {}),
        };
      }), { concurrency: 4 });
      return { providers };
    })),
    connect: (provider, input) => present(Effect.gen(function* () {
      const { definition } = yield* listing(provider);
      const names = Object.keys(input.credentials).sort();
      const expected = definition.credentials.map(field => field.name).sort();
      if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
        return yield* failure("invalid_dns_connection", `${definition.title} needs exactly: ${expected.join(", ")}.`);
      }
      const existing = yield* readConnection(provider);
      if (input.expectedRevision !== undefined && input.expectedRevision !== (existing?.value.revision ?? 0)) return yield* conflict();
      // The credentials must reach the provider before they are kept.
      yield* zonesPage(provider, undefined, undefined, input.credentials);
      const time = now().toISOString();
      const revision = (existing?.value.revision ?? 0) + 1;
      yield* saveCas(DNS_CONNECTIONS_NAMESPACE, provider, existing?.record, {
        schemaVersion: 1, provider, credentials: { ...encryptSecret(JSON.stringify(input.credentials), keyFor(provider)) },
        revision, createdAt: existing?.value.createdAt ?? time, updatedAt: time,
      });
      yield* Effect.logInfo("edge.dns.connection", { provider, action: "connect", revision });
      return { provider, revision, connected: true as const };
    })),
    disconnect: provider => present(Effect.gen(function* () {
      yield* listing(provider);
      const existing = yield* readConnection(provider);
      if (!existing) return;
      if ((yield* readZones()).some(({ value }) => value.provider === provider)) {
        return yield* failure("dns_in_use", "Release the zones adopted through this connection first.");
      }
      if (!(yield* integration(() => store.compareAndDelete(DNS_CONNECTIONS_NAMESPACE, provider, existing.record.updatedAt, existing.record.value)))) {
        return yield* conflict();
      }
      yield* Effect.logInfo("edge.dns.connection", { provider, action: "disconnect" });
    })),
    providerZones: (provider, cursor) => present(zonesPage(provider, cursor, undefined)),
    zones: () => present(readZones().pipe(Effect.map(zones => ({
      zones: zones.map(({ value }) => summary(value)).sort((a, b) => (a.apex < b.apex ? -1 : a.apex > b.apex ? 1 : 0)),
    })))),
    zone: raw => present(Effect.gen(function* () {
      const apex = normalizeProjectDomainHostname(raw);
      const found = apex ? yield* readZone(apex) : undefined;
      return found ? summary(found.value) : undefined;
    })),
    defaultHostedZone: () => present(defaultHostedZoneEffect().pipe(Effect.map(found => found ? summary(found) : undefined))),
    adoptZone: (raw, input) => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      yield* listing(input.provider);
      if (input.defaultForProjects === true && !input.hostedSubdomains) {
        return yield* failure("hosted_zone_unavailable", "Only a zone with hosted subdomains enabled can be the default Project zone.");
      }
      if (input.hostedSubdomains && input.targets.a.length + input.targets.aaaa.length === 0 && input.targets.cname === undefined) {
        return yield* failure("hosted_zone_unavailable", "Hosted subdomains need an IPv4, IPv6 or CNAME target.");
      }
      const existing = yield* readZone(apex);
      if (input.expectedRevision !== undefined && input.expectedRevision !== (existing?.value.revision ?? 0)) return yield* conflict();
      if (existing && (existing.value.provider !== input.provider || existing.value.zoneId !== input.zoneId) &&
          (yield* (options.zoneInUse?.(apex) ?? Effect.succeed(false)))) {
        return yield* failure("dns_in_use", "Project domains use this zone; release them before moving it to another provider zone.");
      }
      if (!existing && (yield* integration(() => store.list(DNS_ZONES_NAMESPACE))).length >= MAX_DNS_ZONES) {
        return yield* failure("dns_zone_limit", `At most ${MAX_DNS_ZONES} zones can be adopted.`);
      }
      // The provider zone must exist in this connection and contain the apex.
      let found: DnsProviderZone | undefined;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_ZONE_PAGES && !found; page++) {
        const listed = yield* zonesPage(input.provider, cursor, apex);
        found = listed.zones.find(zone => zone.id === input.zoneId);
        cursor = listed.next;
        if (!cursor) break;
      }
      if (!found || !(apex === found.apex || apex.endsWith(`.${found.apex}`))) {
        return yield* failure("dns_zone_not_found", `The provider zone does not exist in this connection or does not contain ${apex}.`);
      }
      const isDefault = input.defaultForProjects !== undefined
        ? input.defaultForProjects && input.hostedSubdomains
        : (existing?.value.defaultForProjects === true && input.hostedSubdomains);
      if (isDefault) {
        // Ensure at most one zone holds `defaultForProjects: true`.
        for (const other of yield* readZones()) {
          if (other.value.apex !== apex && other.value.defaultForProjects === true) {
            const cleared: EdgeDnsZone = {
              ...other.value,
              defaultForProjects: false,
              revision: other.value.revision + 1,
              updatedAt: now().toISOString(),
            };
            yield* saveCas(DNS_ZONES_NAMESPACE, other.value.apex, other.record, cleared);
          }
        }
      }
      const zone: EdgeDnsZone = {
        schemaVersion: 1, apex, provider: input.provider, zoneId: input.zoneId, hostedSubdomains: input.hostedSubdomains,
        ...(isDefault ? { defaultForProjects: true } : {}),
        targets: { a: [...input.targets.a], aaaa: [...input.targets.aaaa], ...(input.targets.cname ? { cname: input.targets.cname } : {}) },
        ...(existing?.value.wildcardCertificateRef && existing.value.provider === input.provider
          ? { wildcardCertificateRef: existing.value.wildcardCertificateRef } : {}),
        revision: (existing?.value.revision ?? 0) + 1, updatedAt: now().toISOString(),
      };
      yield* saveCas(DNS_ZONES_NAMESPACE, apex, existing?.record, zone);
      yield* Effect.logInfo("edge.dns.zone", { apex, provider: input.provider, action: "adopt", defaultForProjects: isDefault, revision: zone.revision });
      return summary(zone);
    })),
    releaseZone: raw => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
      if (yield* (options.zoneInUse?.(apex) ?? Effect.succeed(false))) {
        return yield* failure("dns_in_use", "Project domains use this zone; remove them first.");
      }
      if (!(yield* integration(() => store.compareAndDelete(DNS_ZONES_NAMESPACE, apex, existing.record.updatedAt, existing.record.value)))) {
        return yield* conflict();
      }
      yield* Effect.logInfo("edge.dns.zone", { apex, provider: existing.value.provider, action: "release" });
    })),
    listZoneRecords: (raw, query = {}) => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
      const zone = existing.value;
      const normalizedName = query.name ? normalizeZoneRecordName(query.name, apex) : undefined;
      if (query.name && !normalizedName) return yield* failure("invalid_dns_connection", `Record name must belong to ${apex}.`);
      const page = yield* call(zone.provider, "listRecords", apex, client => client.listRecords?.(zone.zoneId, {
        ...(normalizedName ? { name: normalizedName } : {}),
        ...(query.type ? { type: query.type } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
      }) ?? Promise.resolve(undefined));
      if (page) return page;
      const types: readonly DnsProviderRecordType[] = query.type ? [query.type] : ["A", "AAAA", "CNAME", "TXT"];
      const rows = yield* Effect.forEach(types, type =>
        call(zone.provider, "records", apex, client => client.records(zone.zoneId, { name: normalizedName ?? apex, type })));
      return { records: rows.flat() };
    })),
    createZoneRecord: (raw, input) => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
      const name = normalizeZoneRecordName(input.name, apex);
      if (!name) return yield* failure("invalid_dns_connection", `Record name must belong to ${apex}.`);
      const contentError = validateZoneRecordContent(input.type, input.content);
      if (contentError) return yield* failure("invalid_dns_connection", contentError);
      const payload: Omit<DnsProviderRecord, "id"> = {
        name,
        type: input.type,
        content: input.content.trim(),
        ttl: input.ttl ?? 300,
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.proxied !== undefined ? { proxied: input.proxied } : {}),
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
      };
      const created = yield* call(existing.value.provider, "createRecord", apex, client => client.create(existing.value.zoneId, payload));
      yield* Effect.logInfo("edge.dns.record", { apex, provider: existing.value.provider, action: "create", type: payload.type, name: payload.name });
      return created;
    })),
    updateZoneRecord: (raw, recordId, input) => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
      if (!recordId || recordId.length > 256) return yield* failure("invalid_dns_connection", "Record id is required.");
      const name = normalizeZoneRecordName(input.name, apex);
      if (!name) return yield* failure("invalid_dns_connection", `Record name must belong to ${apex}.`);
      const contentError = validateZoneRecordContent(input.type, input.content);
      if (contentError) return yield* failure("invalid_dns_connection", contentError);
      const payload: Omit<DnsProviderRecord, "id"> = {
        name,
        type: input.type,
        content: input.content.trim(),
        ttl: input.ttl ?? 300,
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.proxied !== undefined ? { proxied: input.proxied } : {}),
        ...(input.comment !== undefined ? { comment: input.comment } : {}),
      };
      const replaced = yield* call(existing.value.provider, "updateRecord", apex, client =>
        client.update?.(existing.value.zoneId, recordId, payload) ?? Promise.resolve(undefined));
      const updated = replaced ?? (yield* call(existing.value.provider, "createRecord", apex, client => client.create(existing.value.zoneId, payload)));
      if (!replaced) yield* call(existing.value.provider, "deleteRecord", apex, client => client.remove(existing.value.zoneId, recordId));
      yield* Effect.logInfo("edge.dns.record", { apex, provider: existing.value.provider, action: "update", type: payload.type, name: payload.name });
      return updated;
    })),
    deleteZoneRecord: (raw, recordId) => present(Effect.gen(function* () {
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not adopted.`);
      if (!recordId || recordId.length > 256) return yield* failure("invalid_dns_connection", "Record id is required.");
      yield* call(existing.value.provider, "deleteRecord", apex, client => client.remove(existing.value.zoneId, recordId));
      yield* Effect.logInfo("edge.dns.record", { apex, provider: existing.value.provider, action: "delete", recordId });
    })),
    policy: () => present(readPolicy().pipe(Effect.map(({ value }) => value))),
    setPolicy: (input) => present(Effect.gen(function* () {
      const current = yield* readPolicy();
      if (input.expectedRevision !== undefined && input.expectedRevision !== current.value.revision) {
        return yield* conflict();
      }
      const next: EdgeDomainPolicy = {
        allowHostedSubdomains: input.allowHostedSubdomains ?? current.value.allowHostedSubdomains,
        allowCustomDomains: input.allowCustomDomains ?? current.value.allowCustomDomains,
        allowProjectDnsProviders: input.allowProjectDnsProviders ?? current.value.allowProjectDnsProviders,
        allowProjectRegistrar: input.allowProjectRegistrar ?? current.value.allowProjectRegistrar,
        autoAssignDefaultSubdomain: input.autoAssignDefaultSubdomain ?? current.value.autoAssignDefaultSubdomain,
        resaleMarkupPercent: input.resaleMarkupPercent !== undefined
          ? Math.round(input.resaleMarkupPercent * 100) / 100
          : current.value.resaleMarkupPercent,
        revision: current.value.revision + 1,
        updatedAt: now().toISOString(),
      };
      yield* saveCas(DNS_POLICY_NAMESPACE, "current", current.record, { schemaVersion: 1, ...next });
      yield* Effect.logInfo("edge.dns.policy", { action: "update", revision: next.revision });
      return next;
    })),
  };
}
