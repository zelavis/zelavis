/**
 * First-party Namecheap DNS driver behind the `zelavis/edge:dns` contract.
 *
 * Uses Namecheap XML API (`domains.getList`, `domains.dns.getHosts`, `domains.dns.setHosts`)
 * over the bounded XML parser in `_xml-response.ts`. Supports `A | AAAA | TXT | CNAME | MX | CAA | NS`.
 * Because `domains.dns.setHosts` replaces the zone's host list atomically, mutations perform a
 * read-modify-write preserving every untouched host record.
 */
import { Effect } from "effect";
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
  providerTextRequest,
  redactProviderSecrets,
  relativeToFqdn,
} from "./_provider-http.js";
import { parseXmlResponse, xmlChild } from "./_xml-response.js";

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u;
const SUPPORTED = new Set<string>(DNS_RECORD_TYPES);

function splitDomain(domain: string): { readonly sld: string; readonly tld: string } | undefined {
  const clean = normalizeFqdn(domain);
  if (!DOMAIN_RE.test(clean)) return undefined;
  const dot = clean.indexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return undefined;
  return { sld: clean.slice(0, dot), tld: clean.slice(dot + 1) };
}

interface RawNamecheapHost {
  readonly id: string;
  readonly hostName: string;
  readonly recordType: string;
  readonly address: string;
  readonly mxPref: string;
  readonly ttl: number;
}

export function createNamecheapDnsProvider(options: { readonly endpoint?: string } = {}): DnsProviderDefinition {
  const endpoint = options.endpoint ?? "https://api.namecheap.com/xml.response";
  return {
    name: "namecheap",
    title: "Namecheap DNS",
    credentials: [
      { name: "apiUser", label: "API user", secret: false },
      { name: "apiKey", label: "API key", secret: true },
      { name: "userName", label: "Username", secret: false },
      { name: "clientIp", label: "Whitelisted client IP", secret: false },
    ],
    tokenGuidance: "Enable API access in Namecheap Profile → Tools → API Access and whitelist this server's static public IPv4 address.",
    setupGuide: {
      portalUrl: "https://ap.www.namecheap.com/settings/tools/apiaccess",
      portalLabel: "Open Namecheap API Access",
      steps: [
        "Sign in to Namecheap and go to Profile → Tools → Business & Dev Tools → Namecheap API Access → Manage.",
        "Switch API Access to ON and copy your API Key (API User and Username are both your Namecheap login username).",
        "Under Whitelisted IPs, click Edit and add this server's static public IPv4 address.",
        "Enter that exact same IPv4 address in Whitelisted client IP below.",
      ],
      note: "Namecheap requires at least 20 domains, $50 account balance, or $50 spent in the last 2 years to unlock API access. Dynamic IPs are not supported.",
    },
    createClient(credentials, context): DnsProviderClient {
      const apiUser = credentials.apiUser ?? "";
      const apiKey = credentials.apiKey ?? "";
      const userName = credentials.userName ?? "";
      const clientIp = credentials.clientIp ?? "";
      const secrets = [apiKey];

      const call = (command: string, params: Record<string, string>, retryable = false) =>
        Effect.gen(function* () {
          if (!apiUser || !apiKey || !userName || !clientIp) {
            return yield* new ProviderRefusedError({ provider: "Namecheap DNS", message: "Namecheap DNS credentials are incomplete." });
          }
          const form = new URLSearchParams({
            ApiUser: apiUser,
            ApiKey: apiKey,
            UserName: userName,
            ClientIp: clientIp,
            Command: `namecheap.${command}`,
            ...params,
          });
          const { status, text } = yield* providerTextRequest({
            provider: "Namecheap DNS",
            url: endpoint,
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/xml, text/xml" },
            body: form.toString(),
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
          });
          const root = yield* Effect.try({
            try: () => parseXmlResponse(text),
            catch: () => new ProviderMalformedError({ provider: "Namecheap DNS", message: "Namecheap DNS returned invalid XML.", status }),
          });
          if (root.name !== "ApiResponse") {
            return yield* new ProviderMalformedError({ provider: "Namecheap DNS", message: "Namecheap DNS returned an unexpected root element.", status });
          }
          if (root.attributes.Status !== "OK") {
            const errors = root.children.find((c) => c.name === "Errors")?.children.map((e) => e.text).filter(Boolean).join("; ") || `HTTP ${status}`;
            return yield* new ProviderRefusedError({
              provider: "Namecheap DNS",
              message: `Namecheap DNS refused the request: ${redactProviderSecrets(errors, secrets)}`,
              status,
            });
          }
          return yield* Effect.try({
            try: () => xmlChild(root, "CommandResponse"),
            catch: () => new ProviderMalformedError({ provider: "Namecheap DNS", message: "Namecheap DNS answer lacked CommandResponse.", status }),
          });
        });

      const readRawHosts = (domain: string) =>
        Effect.gen(function* () {
          const parts = splitDomain(domain);
          if (!parts) return yield* new ProviderRefusedError({ provider: "Namecheap DNS", message: "The Namecheap zone domain is invalid." });
          const response = yield* call("domains.dns.getHosts", { SLD: parts.sld, TLD: parts.tld }, true);
          const result = response.children.find((c) => c.name === "DomainDNSGetHostsResult");
          if (!result) return [] as RawNamecheapHost[];
          return result.children
            .filter((c) => c.name === "host")
            .map((h, index): RawNamecheapHost => ({
              id: h.attributes.HostId || `nc-${index}`,
              hostName: h.attributes.Name ?? "@",
              recordType: (h.attributes.Type ?? "").toUpperCase(),
              address: h.attributes.Address ?? "",
              mxPref: h.attributes.MXPref ?? "10",
              ttl: Number(h.attributes.TTL ?? "1800") || 1800,
            }));
        });

      const writeRawHosts = (domain: string, hosts: readonly RawNamecheapHost[]) =>
        Effect.gen(function* () {
          const parts = splitDomain(domain);
          if (!parts) return yield* new ProviderRefusedError({ provider: "Namecheap DNS", message: "The Namecheap zone domain is invalid." });
          const params: Record<string, string> = { SLD: parts.sld, TLD: parts.tld };
          hosts.forEach((host, idx) => {
            const n = String(idx + 1);
            params[`HostName${n}`] = host.hostName;
            params[`RecordType${n}`] = host.recordType;
            params[`Address${n}`] = host.address;
            params[`TTL${n}`] = String(Math.max(60, Math.min(60_000, Math.floor(host.ttl))));
            if (host.recordType === "MX") params[`MXPref${n}`] = host.mxPref || "10";
          });
          yield* call("domains.dns.setHosts", params, false);
        });

      const toRecord = (host: RawNamecheapHost, domain: string): DnsProviderRecord | undefined => {
        if (!SUPPORTED.has(host.recordType)) return undefined;
        return {
          id: host.id,
          name: relativeToFqdn(host.hostName, domain),
          type: host.recordType as DnsProviderRecordType,
          content: host.address,
          ttl: host.ttl,
          ...(host.recordType === "MX" ? { priority: Number(host.mxPref) || 10 } : {}),
        };
      };

      return {
        zones: ({ cursor }) => present(Effect.gen(function* () {
          const page = cursor === undefined ? 1 : Number(cursor);
          if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
            return yield* new ProviderRefusedError({ provider: "Namecheap DNS", message: "The zone page cursor is invalid." });
          }
          const response = yield* call("domains.getList", { Page: String(page), PageSize: "100" }, true);
          const list = response.children.find((c) => c.name === "DomainGetListResult");
          const paging = response.children.find((c) => c.name === "Paging");
          const zones = (list?.children ?? [])
            .filter((c) => c.name === "Domain" && typeof c.attributes.Name === "string")
            .map((c) => {
              const apex = normalizeFqdn(c.attributes.Name!);
              return { id: apex, apex };
            });
          const totalItems = Number(paging?.children.find((c) => c.name === "TotalItems")?.text ?? "0");
          const hasMore = page * 100 < totalItems;
          return { zones, ...(hasMore ? { next: String(page + 1) } : {}) };
        })),
        records: (zoneId, { name, type }) => present(Effect.gen(function* () {
          const domain = normalizeFqdn(zoneId);
          const hosts = yield* readRawHosts(domain);
          const target = normalizeFqdn(name);
          return hosts
            .map((h) => toRecord(h, domain))
            .filter((r): r is DnsProviderRecord => r !== undefined && r.name === target && r.type === type);
        })),
        listRecords: (zoneId, query = {}) => present(Effect.gen(function* () {
          const domain = normalizeFqdn(zoneId);
          const hosts = yield* readRawHosts(domain);
          const target = query.name ? normalizeFqdn(query.name) : undefined;
          const records = hosts
            .map((h) => toRecord(h, domain))
            .filter((r): r is DnsProviderRecord => r !== undefined)
            .filter((r) => (!target || r.name === target) && (!query.type || r.type === query.type));
          return { records };
        })),
        create: (zoneId, record) => present(Effect.gen(function* () {
          const domain = normalizeFqdn(zoneId);
          const hosts = yield* readRawHosts(domain);
          const rel = fqdnToRelative(record.name, domain);
          const next: RawNamecheapHost[] = [
            ...hosts,
            {
              id: "",
              hostName: rel,
              recordType: record.type,
              address: record.content,
              mxPref: String(record.priority ?? 10),
              ttl: record.ttl,
            },
          ];
          yield* writeRawHosts(domain, next);
          const refreshed = yield* readRawHosts(domain);
          const match = refreshed.find((h) => h.hostName.toLowerCase() === rel.toLowerCase() && h.recordType === record.type && h.address === record.content);
          return {
            id: match?.id ?? `nc-${refreshed.length}`,
            name: relativeToFqdn(rel, domain),
            type: record.type,
            content: record.content,
            ttl: match?.ttl ?? record.ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
          };
        })),
        update: (zoneId, recordId, record) => present(Effect.gen(function* () {
          const domain = normalizeFqdn(zoneId);
          const hosts = yield* readRawHosts(domain);
          const rel = fqdnToRelative(record.name, domain);
          let replaced = false;
          const next = hosts.map((h) => {
            if (h.id !== recordId) return h;
            replaced = true;
            return {
              ...h,
              hostName: rel,
              recordType: record.type,
              address: record.content,
              mxPref: String(record.priority ?? 10),
              ttl: record.ttl,
            };
          });
          if (!replaced) {
            return yield* new ProviderRefusedError({ provider: "Namecheap DNS", message: "The Namecheap DNS record was not found." });
          }
          yield* writeRawHosts(domain, next);
          const refreshed = yield* readRawHosts(domain);
          const match = refreshed.find((h) => h.hostName.toLowerCase() === rel.toLowerCase() && h.recordType === record.type && h.address === record.content);
          return {
            id: match?.id ?? recordId,
            name: relativeToFqdn(rel, domain),
            type: record.type,
            content: record.content,
            ttl: match?.ttl ?? record.ttl,
            ...(record.priority !== undefined ? { priority: record.priority } : {}),
          };
        })),
        remove: (zoneId, recordId) => present(Effect.gen(function* () {
          const domain = normalizeFqdn(zoneId);
          const hosts = yield* readRawHosts(domain);
          const next = hosts.filter((h) => h.id !== recordId);
          if (next.length === hosts.length) return;
          yield* writeRawHosts(domain, next);
        })),
      };
    },
  };
}

export const namecheapDnsProvider = createNamecheapDnsProvider();
