/**
 * Project-scoped ("Bring Your Own") DNS provider connections and zone record management.
 *
 * Allows individual Project owners (when permitted by the Platform's `EdgeDomainPolicy`)
 * to connect their own Cloudflare, Hetzner, GoDaddy, IONOS, Namecheap, or plugin DNS credentials,
 * manage DNS records for their own zones directly inside their Project's Domains screen,
 * and auto-publish `_zelavis-challenge` TXT + ingress records for 1-click custom domain verification.
 *
 * Credentials are encrypted with a key bound to `(masterSecret, projectId, provider)` so no
 * Project can ever read another Project's or the Platform's DNS credentials.
 */
import { Effect, Schema, Semaphore } from "effect";
import { evaluate, integration, present, unwrapFailure, type TaggedFailure } from "../core/runtime/effect-boundary.js";
import { isCanonicalProjectId } from "../project.js";
import type { ZelavisSystemStore, ZelavisSystemStoreRecord, ZelavisSystemStoreValue } from "../system-store.js";
import { decryptSecret, encryptSecret } from "./acme-crypto.js";
import {
  DEFAULT_DOMAIN_POLICY,
  EdgeDnsError,
  normalizeZoneRecordName,
  validateZoneRecordContent,
  type ConnectDnsProviderInput,
  type EdgeDnsProviderSummary,
  type EdgeDomainPolicy,
  type ZoneRecordInput,
} from "./dns-connections.js";
import type {
  DnsProviderClient,
  DnsProviderListing,
  DnsProviderRecord,
  DnsProviderRecordPage,
  DnsProviderRecordQuery,
  DnsProviderRecordType,
  DnsProviderZone,
} from "./dns-provider.js";
import { normalizeProjectDomainHostname } from "./project-domains.js";

export const PROJECT_DNS_CONNECTIONS_NAMESPACE = "edge.project-dns-connections.v1";
export const PROJECT_DNS_ZONES_NAMESPACE = "edge.project-dns-zones.v1";
const MAX_PROJECT_ZONES = 20;
const MAX_ZONE_PAGES = 20;
const PERMITS_PER_PROVIDER = 4;

const failure = (code: EdgeDnsError["code"], message: string) => new EdgeDnsError({ code, message });
const strict = { onExcessProperty: "error" } as const;
const Timestamp = Schema.String.check(Schema.isMaxLength(40));
const Secret = Schema.Struct({ ciphertext: Schema.String, iv: Schema.String, tag: Schema.String, algorithm: Schema.Literal("AES-256-GCM") });
const Apex = Schema.String.check(Schema.makeFilter((value) => normalizeProjectDomainHostname(value) === value));

const StoredProjectConnection = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  projectId: Schema.String,
  provider: Schema.String,
  credentials: Secret,
  revision: Schema.Natural,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
const StoredProjectZone = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  projectId: Schema.String,
  apex: Apex,
  provider: Schema.String,
  zoneId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)),
  revision: Schema.Natural,
  updatedAt: Timestamp,
});
export const AdoptProjectDnsZoneSchema = Schema.Struct({
  provider: Schema.String.check(Schema.isMaxLength(32)),
  zoneId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)),
  expectedRevision: Schema.optionalKey(Schema.Natural),
});
export type AdoptProjectDnsZoneInput = typeof AdoptProjectDnsZoneSchema.Type;
export const decodeAdoptProjectDnsZone = Schema.decodeUnknownSync(AdoptProjectDnsZoneSchema, strict);
const decodeConnection = Schema.decodeUnknownSync(StoredProjectConnection);
const decodeZone = Schema.decodeUnknownSync(StoredProjectZone);

export interface ProjectDnsZoneSummary {
  readonly projectId: string;
  readonly apex: string;
  readonly provider: string;
  readonly zoneId: string;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface ProjectDnsController {
  providers(projectId: string): Promise<{ readonly enabled: boolean; readonly providers: readonly EdgeDnsProviderSummary[] }>;
  connect(projectId: string, provider: string, input: ConnectDnsProviderInput): Promise<{ readonly provider: string; readonly revision: number; readonly connected: true }>;
  disconnect(projectId: string, provider: string): Promise<void>;
  providerZones(projectId: string, provider: string, cursor?: string): Promise<{ readonly zones: readonly DnsProviderZone[]; readonly next?: string }>;
  zones(projectId: string): Promise<{ readonly zones: readonly ProjectDnsZoneSummary[] }>;
  adoptZone(projectId: string, apex: string, input: AdoptProjectDnsZoneInput): Promise<ProjectDnsZoneSummary>;
  releaseZone(projectId: string, apex: string): Promise<void>;
  listZoneRecords(projectId: string, apex: string, query?: DnsProviderRecordQuery): Promise<DnsProviderRecordPage>;
  createZoneRecord(projectId: string, apex: string, input: ZoneRecordInput): Promise<DnsProviderRecord>;
  updateZoneRecord(projectId: string, apex: string, recordId: string, input: ZoneRecordInput): Promise<DnsProviderRecord>;
  deleteZoneRecord(projectId: string, apex: string, recordId: string): Promise<void>;
  /** Finds a Project-owned adopted zone covering `hostname` and publishes the DNS TXT challenge record into it. */
  publishChallenge(projectId: string, hostname: string, challengeName: string, challengeValue: string): Promise<{ readonly published: boolean; readonly apex?: string; readonly provider?: string; readonly recordId?: string }>;
  /** Called during Project deletion to purge all encrypted DNS connections and zones owned by this Project. */
  cleanup(projectId: string): Effect.Effect<void, TaggedFailure>;
}

const zoneSummary = (z: typeof StoredProjectZone.Type): ProjectDnsZoneSummary => ({
  projectId: z.projectId,
  apex: z.apex,
  provider: z.provider,
  zoneId: z.zoneId,
  revision: z.revision,
  updatedAt: z.updatedAt,
});

export function createProjectDnsController(options: {
  readonly store: ZelavisSystemStore;
  readonly masterSecret: string;
  readonly providers: readonly DnsProviderListing[];
  readonly policy?: () => Effect.Effect<EdgeDomainPolicy, TaggedFailure>;
  readonly fetch?: typeof fetch;
  readonly callTimeoutMs?: number;
  readonly now?: () => Date;
}): ProjectDnsController {
  const { store, masterSecret } = options;
  const fetcher = options.fetch ?? globalThis.fetch;
  const callTimeoutMs = options.callTimeoutMs ?? 10_000;
  const now = options.now ?? (() => new Date());
  const listings = new Map(options.providers.map((row) => [row.definition.name, row]));
  const permits = new Map<string, Semaphore.Semaphore>();
  const permitsFor = (key: string) => {
    let held = permits.get(key);
    if (!held) permits.set(key, (held = Semaphore.makeUnsafe(PERMITS_PER_PROVIDER)));
    return held;
  };
  const keyFor = (projectId: string, provider: string) => `${masterSecret}\u0000edge.project-dns:${projectId}:${provider}`;
  const connKey = (projectId: string, provider: string) => `${projectId}:${provider}`;
  const zoneKey = (projectId: string, apex: string) => `${projectId}:${apex}`;

  const checkProjectId = (projectId: string) =>
    isCanonicalProjectId(projectId)
      ? Effect.succeed(projectId)
      : Effect.fail(failure("invalid_dns_connection", "Invalid Project id."));

  const readPolicy = () => options.policy ? options.policy() : Effect.succeed(DEFAULT_DOMAIN_POLICY);
  const requireEnabled = Effect.fn("ProjectDns.requireEnabled")(function* () {
    const policy = yield* readPolicy();
    if (!policy.allowProjectDnsProviders) {
      return yield* failure("hosted_zone_unavailable", "Project-level DNS provider connections are disabled by Platform policy.");
    }
  });

  const listing = (provider: string) => {
    const found = listings.get(provider);
    return found ? Effect.succeed(found) : Effect.fail(failure("dns_provider_unavailable", `The DNS provider "${provider}" is not installed.`));
  };
  const readConnection = (projectId: string, provider: string) => Effect.gen(function* () {
    const record = yield* integration(() => store.get(PROJECT_DNS_CONNECTIONS_NAMESPACE, connKey(projectId, provider)));
    if (!record) return undefined;
    return { record, value: yield* evaluate(() => decodeConnection(record.value)) };
  });
  const readZones = (projectId: string) => Effect.gen(function* () {
    const prefix = `${projectId}:`;
    const all = yield* integration(() => store.list(PROJECT_DNS_ZONES_NAMESPACE));
    const owned = all.filter((row) => row.key.startsWith(prefix));
    return yield* Effect.forEach(owned, (record) => evaluate(() => ({ record, value: decodeZone(record.value) })));
  });
  const readZone = (projectId: string, apex: string) => Effect.gen(function* () {
    const record = yield* integration(() => store.get(PROJECT_DNS_ZONES_NAMESPACE, zoneKey(projectId, apex)));
    return record ? { record, value: yield* evaluate(() => decodeZone(record.value)) } : undefined;
  });

  const attempt = <A>(
    projectId: string,
    provider: string,
    operation: string,
    apex: string | undefined,
    credentials: Readonly<Record<string, string>>,
    use: (client: DnsProviderClient) => Promise<A>,
  ) =>
    Effect.gen(function* () {
      const { definition } = yield* listing(provider);
      const secrets = Object.values(credentials).filter((value) => value.length >= 4);
      const clean = (message: string) => secrets.reduce((text, secret) => text.split(secret).join("[credential]"), message).slice(0, 400);
      const outcome = yield* permitsFor(`${projectId}:${provider}`).withPermits(1)(
        integration((signal) => use(definition.createClient(credentials, { fetch: fetcher, signal })), { interruptible: true }).pipe(
          Effect.timeoutOrElse({
            duration: callTimeoutMs,
            orElse: () => Effect.fail(failure("dns_provider_failed", `${definition.title} did not answer within ${Math.round(callTimeoutMs / 1000)} s.`)),
          }),
          Effect.result,
        ),
      );
      yield* Effect.logInfo("edge.project-dns.call", { projectId, provider, operation, zone: apex ?? null, outcome: outcome._tag === "Success" ? "ok" : "failed" });
      if (outcome._tag === "Success") return outcome.success;
      const error = unwrapFailure(outcome.failure);
      if (error instanceof EdgeDnsError) return yield* error;
      const message = error instanceof Error ? error.message : String(error);
      return yield* failure("dns_provider_failed", `${definition.title} ${operation} failed: ${clean(message)}`);
    });

  const call = <A>(projectId: string, provider: string, operation: string, apex: string | undefined, use: (client: DnsProviderClient) => Promise<A>) =>
    Effect.gen(function* () {
      const { definition } = yield* listing(provider);
      const connection = yield* readConnection(projectId, provider);
      if (!connection) return yield* failure("invalid_dns_connection", `No ${definition.title} connection is configured for this Project.`);
      const credentials = yield* evaluate((): Readonly<Record<string, string>> => {
        const decoded: unknown = JSON.parse(decryptSecret(connection.value.credentials, keyFor(projectId, provider)));
        return Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.String))(decoded);
      });
      return yield* attempt(projectId, provider, operation, apex, credentials, use);
    });

  const zonesPage = (
    projectId: string,
    provider: string,
    cursor: string | undefined,
    apex: string | undefined,
    credentials?: Readonly<Record<string, string>>,
  ) => {
    if (cursor !== undefined && !/^[A-Za-z0-9._~-]{1,256}$/u.test(cursor)) {
      return Effect.fail(failure("invalid_dns_connection", "The zone page cursor is invalid."));
    }
    const use = (client: DnsProviderClient) => client.zones(cursor === undefined ? {} : { cursor });
    return (credentials ? attempt(projectId, provider, "zones", apex, credentials, use) : call(projectId, provider, "zones", apex, use)).pipe(
      Effect.flatMap((page) => Array.isArray(page?.zones) && page.zones.length <= 500 &&
        page.zones.every((zone) => typeof zone?.id === "string" && typeof zone.apex === "string") &&
        (page.next === undefined || typeof page.next === "string")
        ? Effect.succeed({ zones: page.zones.map((zone) => ({ id: zone.id, apex: zone.apex })), ...(page.next ? { next: page.next } : {}) })
        : Effect.fail(failure("dns_provider_failed", "The DNS provider answered with an unexpected zone list."))),
    );
  };

  const apexOf = (raw: string) => {
    const apex = normalizeProjectDomainHostname(raw);
    return apex ? Effect.succeed(apex) : Effect.fail(failure("dns_zone_not_found", "Enter an exact zone apex."));
  };
  const conflict = () => failure("dns_revision_conflict", "The Project DNS setting changed. Refresh and retry.");
  const saveCas = (namespace: string, key: string, observed: ZelavisSystemStoreRecord | undefined, value: unknown) =>
    Effect.gen(function* () {
      const stored = value as ZelavisSystemStoreValue;
      const saved = observed
        ? yield* integration(() => store.compareAndSet(namespace, key, observed.updatedAt, stored, observed.value))
        : (yield* integration(() => store.setIfAbsent(namespace, key, stored))).created;
      if (!saved) return yield* conflict();
    });

  return {
    providers: (projectId) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      const policy = yield* readPolicy();
      const providers = yield* Effect.forEach(options.providers, ({ definition, source, plugin }) => Effect.gen(function* () {
        const connection = yield* readConnection(projectId, definition.name);
        return {
          name: definition.name,
          title: definition.title,
          source,
          ...(plugin ? { plugin } : {}),
          credentials: definition.credentials.map(({ name, label, secret }) => ({ name, label, secret })),
          tokenGuidance: definition.tokenGuidance,
          ...(definition.setupGuide ? { setupGuide: definition.setupGuide } : {}),
          connected: Boolean(connection),
          ...(connection ? { revision: connection.value.revision } : {}),
        };
      }), { concurrency: 4 });
      return { enabled: policy.allowProjectDnsProviders, providers };
    })),

    connect: (projectId, provider, input) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      const { definition } = yield* listing(provider);
      const names = Object.keys(input.credentials).sort();
      const expected = definition.credentials.map((field) => field.name).sort();
      if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
        return yield* failure("invalid_dns_connection", `${definition.title} needs exactly: ${expected.join(", ")}.`);
      }
      const existing = yield* readConnection(projectId, provider);
      if (input.expectedRevision !== undefined && input.expectedRevision !== (existing?.value.revision ?? 0)) return yield* conflict();
      yield* zonesPage(projectId, provider, undefined, undefined, input.credentials);
      const time = now().toISOString();
      const revision = (existing?.value.revision ?? 0) + 1;
      yield* saveCas(PROJECT_DNS_CONNECTIONS_NAMESPACE, connKey(projectId, provider), existing?.record, {
        schemaVersion: 1,
        projectId,
        provider,
        credentials: { ...encryptSecret(JSON.stringify(input.credentials), keyFor(projectId, provider)) },
        revision,
        createdAt: existing?.value.createdAt ?? time,
        updatedAt: time,
      });
      return { provider, revision, connected: true as const };
    })),

    disconnect: (projectId, provider) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* listing(provider);
      const existing = yield* readConnection(projectId, provider);
      if (!existing) return;
      if ((yield* readZones(projectId)).some(({ value }) => value.provider === provider)) {
        return yield* failure("dns_in_use", "Release the Project zones linked through this provider first.");
      }
      if (!(yield* integration(() => store.compareAndDelete(PROJECT_DNS_CONNECTIONS_NAMESPACE, connKey(projectId, provider), existing.record.updatedAt, existing.record.value)))) {
        return yield* conflict();
      }
    })),

    providerZones: (projectId, provider, cursor) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      return yield* zonesPage(projectId, provider, cursor, undefined);
    })),

    zones: (projectId) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      const rows = yield* readZones(projectId);
      return {
        zones: rows.map(({ value }) => zoneSummary(value)).sort((a, b) => (a.apex < b.apex ? -1 : a.apex > b.apex ? 1 : 0)),
      };
    })),

    adoptZone: (projectId, raw, input) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      const apex = yield* apexOf(raw);
      yield* listing(input.provider);
      const existing = yield* readZone(projectId, apex);
      if (input.expectedRevision !== undefined && input.expectedRevision !== (existing?.value.revision ?? 0)) return yield* conflict();
      if (!existing && (yield* readZones(projectId)).length >= MAX_PROJECT_ZONES) {
        return yield* failure("dns_zone_limit", `A Project may link at most ${MAX_PROJECT_ZONES} DNS zones.`);
      }
      let found: DnsProviderZone | undefined;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_ZONE_PAGES && !found; page++) {
        const listed = yield* zonesPage(projectId, input.provider, cursor, apex);
        found = listed.zones.find((zone) => zone.id === input.zoneId);
        cursor = listed.next;
        if (!cursor) break;
      }
      if (!found || !(apex === found.apex || apex.endsWith(`.${found.apex}`))) {
        return yield* failure("dns_zone_not_found", `The provider zone does not exist in this connection or does not contain ${apex}.`);
      }
      const next: typeof StoredProjectZone.Type = {
        schemaVersion: 1,
        projectId,
        apex,
        provider: input.provider,
        zoneId: input.zoneId,
        revision: (existing?.value.revision ?? 0) + 1,
        updatedAt: now().toISOString(),
      };
      yield* saveCas(PROJECT_DNS_ZONES_NAMESPACE, zoneKey(projectId, apex), existing?.record, next);
      return zoneSummary(next);
    })),

    releaseZone: (projectId, raw) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(projectId, apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not linked to this Project.`);
      if (!(yield* integration(() => store.compareAndDelete(PROJECT_DNS_ZONES_NAMESPACE, zoneKey(projectId, apex), existing.record.updatedAt, existing.record.value)))) {
        return yield* conflict();
      }
    })),

    listZoneRecords: (projectId, raw, query = {}) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(projectId, apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not linked to this Project.`);
      const zone = existing.value;
      const normalizedName = query.name ? normalizeZoneRecordName(query.name, apex) : undefined;
      if (query.name && !normalizedName) return yield* failure("invalid_dns_connection", `Record name must belong to ${apex}.`);
      return yield* call(projectId, zone.provider, "listRecords", apex, async (client) => {
        if (client.listRecords) {
          return client.listRecords(zone.zoneId, {
            ...(normalizedName ? { name: normalizedName } : {}),
            ...(query.type ? { type: query.type } : {}),
            ...(query.cursor ? { cursor: query.cursor } : {}),
          });
        }
        if (normalizedName && query.type) {
          const records = await client.records(zone.zoneId, { name: normalizedName, type: query.type });
          return { records };
        }
        const types: readonly DnsProviderRecordType[] = query.type ? [query.type] : ["A", "AAAA", "CNAME", "TXT"];
        const collected: DnsProviderRecord[] = [];
        for (const t of types) {
          const rows = await client.records(zone.zoneId, { name: normalizedName ?? apex, type: t });
          collected.push(...rows);
        }
        return { records: collected };
      });
    })),

    createZoneRecord: (projectId, raw, input) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(projectId, apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not linked to this Project.`);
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
      return yield* call(projectId, existing.value.provider, "createRecord", apex, (client) => client.create(existing.value.zoneId, payload));
    })),

    updateZoneRecord: (projectId, raw, recordId, input) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(projectId, apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not linked to this Project.`);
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
      return yield* call(projectId, existing.value.provider, "updateRecord", apex, async (client) => {
        if (client.update) return client.update(existing.value.zoneId, recordId, payload);
        const created = await client.create(existing.value.zoneId, payload);
        await client.remove(existing.value.zoneId, recordId);
        return created;
      });
    })),

    deleteZoneRecord: (projectId, raw, recordId) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      yield* requireEnabled();
      const apex = yield* apexOf(raw);
      const existing = yield* readZone(projectId, apex);
      if (!existing) return yield* failure("dns_zone_not_found", `The zone ${apex} is not linked to this Project.`);
      if (!recordId || recordId.length > 256) return yield* failure("invalid_dns_connection", "Record id is required.");
      yield* call(projectId, existing.value.provider, "deleteRecord", apex, (client) => client.remove(existing.value.zoneId, recordId));
    })),

    publishChallenge: (projectId, hostname, challengeName, challengeValue) => present(Effect.gen(function* () {
      yield* checkProjectId(projectId);
      const policy = yield* readPolicy();
      if (!policy.allowProjectDnsProviders) return { published: false };
      const host = hostname.toLowerCase().replace(/\.$/u, "");
      const zones = yield* readZones(projectId);
      let best: typeof StoredProjectZone.Type | undefined;
      for (const { value } of zones) {
        if ((host === value.apex || host.endsWith(`.${value.apex}`)) && (!best || value.apex.length > best.apex.length)) {
          best = value;
        }
      }
      if (!best) return { published: false };
      const existingRecords = yield* call(projectId, best.provider, "records", best.apex, (client) =>
        client.records(best!.zoneId, { name: challengeName, type: "TXT" }),
      );
      const already = existingRecords.find((r) => r.content === challengeValue || r.content === `"${challengeValue}"`);
      if (already) return { published: true, apex: best.apex, provider: best.provider, recordId: already.id };
      const created = yield* call(projectId, best.provider, "createRecord", best.apex, (client) =>
        client.create(best!.zoneId, { name: challengeName, type: "TXT", content: challengeValue, ttl: 120 }),
      );
      return { published: true, apex: best.apex, provider: best.provider, recordId: created.id };
    })),

    cleanup: (projectId) => Effect.gen(function* () {
      const prefix = `${projectId}:`;
      for (const ns of [PROJECT_DNS_ZONES_NAMESPACE, PROJECT_DNS_CONNECTIONS_NAMESPACE]) {
        const rows = yield* integration(() => store.list(ns));
        for (const row of rows) {
          if (row.key.startsWith(prefix)) {
            yield* integration(() => store.delete(ns, row.key));
          }
        }
      }
    }),
  };
}
