/**
 * First-party Tucows / OpenSRS Registrar driver behind the `zelavis/edge:registrar` contract.
 *
 * Uses the OpenSRS XML API (production `https://rr-n1-tor.opensrs.net:55443`,
 * Horizon sandbox `https://horizon.opensrs.net:55443`) with OpenSRS dual-MD5 `X-Signature`
 * authentication and the bounded XML parser in `_xml-response.ts`.
 */
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { present } from "../../core/runtime/effect-boundary.js";
import type {
  RegistrarAvailability,
  RegistrarClient,
  RegistrarContact,
  RegistrarDefinition,
  RegistrarPrice,
} from "../../edge/registrar-provider.js";
import {
  normalizeFqdn,
  ProviderMalformedError,
  ProviderRefusedError,
  providerTextRequest,
  redactProviderSecrets,
} from "./_provider-http.js";
import { parseXmlResponse, type XmlElement } from "./_xml-response.js";

function escapeXml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function encodeOpenSrsValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return escapeXml(String(value));
  }
  if (Array.isArray(value)) {
    return `<dt_array>${value.map((item, idx) => `<item key="${idx}">${encodeOpenSrsValue(item)}</item>`).join("")}</dt_array>`;
  }
  if (typeof value === "object" && value !== null) {
    return `<dt_assoc>${Object.entries(value).map(([k, v]) => `<item key="${escapeXml(k)}">${encodeOpenSrsValue(v)}</item>`).join("")}</dt_assoc>`;
  }
  return "";
}

function buildOpenSrsEnvelope(action: string, object: string, attributes: Record<string, unknown>): string {
  const payload = {
    protocol: "XCP",
    action,
    object,
    attributes,
  };
  return `<?xml version='1.0' encoding='UTF-8' standalone='no'?><OPS_envelope><header><version>0.9</version></header><body><data_block>${encodeOpenSrsValue(payload)}</data_block></body></OPS_envelope>`;
}

function decodeOpenSrsNode(element: XmlElement): unknown {
  const assoc = element.children.find((c) => c.name === "dt_assoc");
  if (assoc) {
    const out: Record<string, unknown> = {};
    for (const item of assoc.children) {
      if (item.name === "item" && item.attributes.key !== undefined) {
        out[item.attributes.key] = decodeOpenSrsNode(item);
      }
    }
    return out;
  }
  const arr = element.children.find((c) => c.name === "dt_array");
  if (arr) {
    return arr.children
      .filter((c) => c.name === "item")
      .sort((a, b) => Number(a.attributes.key ?? 0) - Number(b.attributes.key ?? 0))
      .map(decodeOpenSrsNode);
  }
  return element.text.trim();
}

function signOpenSrs(xml: string, apiKey: string): string {
  const first = createHash("md5").update(xml + apiKey, "utf8").digest("hex");
  return createHash("md5").update(first + apiKey, "utf8").digest("hex");
}

function toOpenSrsContact(c: RegistrarContact) {
  return {
    first_name: c.firstName,
    last_name: c.lastName,
    org_name: c.organization ?? `${c.firstName} ${c.lastName}`,
    address1: c.address1,
    ...(c.address2 ? { address2: c.address2 } : {}),
    city: c.city,
    state: c.stateProvince,
    postal_code: c.postalCode,
    country: c.country,
    phone: c.phone,
    email: c.email,
  };
}

export function createOpenSrsRegistrar(options: { readonly endpoint?: string } = {}): RegistrarDefinition {
  return {
    name: "opensrs",
    title: "Tucows / OpenSRS",
    credentials: [
      { name: "resellerUsername", label: "Reseller username", secret: false },
      { name: "apiKey", label: "API key", secret: true },
    ],
    tokenGuidance: "Use your OpenSRS (Tucows) Reseller Username and API Key from the Reseller Control Panel (Horizon for sandbox, Live for production).",
    setupGuide: {
      portalUrl: "https://manage.opensrs.net",
      portalLabel: "Open OpenSRS Reseller Control Panel",
      steps: [
        "Sign in to the OpenSRS Reseller Control Panel (or manage.horizon.opensrs.net for Horizon sandbox).",
        "Click Account Settings (gear icon) → API Settings.",
        "View or regenerate your Reseller API Key.",
        "Under IP Access Rules, add this server's static outgoing IPv4 address (or CIDR) and save.",
      ],
      note: "OpenSRS authenticates requests with your Reseller Username, dual-MD5 API Key signature, and IP Access Rules whitelist.",
    },
    createClient(credentials, context): RegistrarClient {
      const username = credentials.resellerUsername ?? "";
      const apiKey = credentials.apiKey ?? "";
      const secrets = [apiKey];
      const endpoint = options.endpoint ?? (context.sandbox ? "https://horizon.opensrs.net:55443" : "https://rr-n1-tor.opensrs.net:55443");

      const call = (action: string, object: string, attributes: Record<string, unknown>, retryable = false) =>
        Effect.gen(function* () {
          if (!username || !apiKey) {
            return yield* new ProviderRefusedError({ provider: "OpenSRS", message: "OpenSRS reseller credentials are incomplete.", definite: true });
          }
          const xml = buildOpenSrsEnvelope(action, object, attributes);
          const { status, text } = yield* providerTextRequest({
            provider: "OpenSRS",
            url: endpoint,
            method: "POST",
            headers: {
              "content-type": "text/xml",
              "X-Username": username,
              "X-Signature": signOpenSrs(xml, apiKey),
            },
            body: xml,
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
          });
          // OpenSRS responses may include a DOCTYPE line; strip it safely without expanding entities.
          const cleanedXml = text.replace(/<!DOCTYPE\s+OPS_envelope[^>]*>/iu, "");
          const root = yield* Effect.try({
            try: () => parseXmlResponse(cleanedXml),
            catch: () => new ProviderMalformedError({ provider: "OpenSRS", message: "OpenSRS returned malformed XML.", status }),
          });
          const bodyEl = root.children.find((c) => c.name === "body");
          const blockEl = bodyEl?.children.find((c) => c.name === "data_block");
          if (!blockEl) {
            return yield* new ProviderMalformedError({ provider: "OpenSRS", message: "OpenSRS response lacked data_block.", status });
          }
          const parsed = decodeOpenSrsNode(blockEl);
          if (typeof parsed !== "object" || parsed === null) {
            return yield* new ProviderMalformedError({ provider: "OpenSRS", message: "OpenSRS response was not an associative block.", status });
          }
          const map = parsed as Record<string, unknown>;
          const responseCode = Number(map.response_code ?? 0);
          const isSuccess = map.is_success === "1" || map.is_success === 1 || map.is_success === true;
          return { responseCode, isSuccess, responseText: String(map.response_text ?? ""), attributes: (map.attributes ?? {}) as Record<string, unknown> };
        });

      const requireOk = (action: string, object: string, attributes: Record<string, unknown>, retryable = false) =>
        Effect.gen(function* () {
          const res = yield* call(action, object, attributes, retryable);
          if (!res.isSuccess) {
            return yield* new ProviderRefusedError({
              provider: "OpenSRS",
              message: `OpenSRS refused ${action}: ${redactProviderSecrets(res.responseText || `code ${res.responseCode}`, secrets)}`,
              definite: res.responseCode >= 400 && res.responseCode < 500,
            });
          }
          return res;
        });

      const quoteOne = (domain: string, action: "register" | "renew" | "transfer", years: number): Effect.Effect<RegistrarPrice, unknown> =>
        Effect.gen(function* () {
          const regType = action === "register" ? "new" : action;
          const res = yield* requireOk("GET_PRICE", "DOMAIN", { domain: normalizeFqdn(domain), period: years, reg_type: regType }, true);
          const rawPrice = String(res.attributes.price ?? "");
          if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/u.test(rawPrice)) {
            return yield* new ProviderMalformedError({ provider: "OpenSRS", message: "OpenSRS did not return a valid decimal price." });
          }
          return { amount: rawPrice, currency: "USD", years };
        });

      return {
        check: (domains) => present(Effect.forEach(domains, (raw) => Effect.gen(function* () {
          const domain = normalizeFqdn(raw);
          const res = yield* call("LOOKUP", "DOMAIN", { domain }, true);
          const available = res.responseCode === 210 || res.attributes.status === "available";
          return { domain, available, premium: false } satisfies RegistrarAvailability;
        }), { concurrency: 4 })),
        price: (tld, action, years) => present(quoteOne(`zelavis-price-check.${tld.replace(/^\./u, "")}`, action, years)),
        quote: (domain, action, years) => present(quoteOne(domain, action, years)),
        register: (input) => present(Effect.gen(function* () {
          const c = toOpenSrsContact(input.contact);
          const res = yield* requireOk("SW_REGISTER", "DOMAIN", {
            domain: normalizeFqdn(input.domain),
            period: input.years,
            reg_type: "new",
            handle: "process",
            custom_nameservers: input.nameservers && input.nameservers.length >= 2 ? 1 : 0,
            ...(input.nameservers && input.nameservers.length >= 2
              ? { nameserver_list: input.nameservers.map((name, idx) => ({ name: normalizeFqdn(name), sortorder: idx + 1 })) }
              : {}),
            contact_set: { owner: c, admin: c, billing: c, tech: c },
          });
          return { registrarOrderId: String(res.attributes.id ?? res.attributes.order_id ?? "") };
        })),
        renew: (input) => present(Effect.gen(function* () {
          const info = yield* requireOk("GET", "DOMAIN", { domain: normalizeFqdn(input.domain), type: "expire_action" }, true);
          const expYear = String(info.attributes.expiredate ?? "").slice(0, 4) || String(new Date().getUTCFullYear());
          const res = yield* requireOk("RENEW", "DOMAIN", {
            domain: normalizeFqdn(input.domain),
            period: input.years,
            currentexpirationyear: expYear,
            handle: "process",
          });
          return {
            registrarOrderId: String(res.attributes.order_id ?? res.attributes.id ?? ""),
            ...(typeof res.attributes["registration expiration date"] === "string"
              ? { expiresAt: new Date(res.attributes["registration expiration date"]).toISOString() }
              : {}),
          };
        })),
        transfer: (input) => present(Effect.gen(function* () {
          const res = yield* requireOk("SW_REGISTER", "DOMAIN", {
            domain: normalizeFqdn(input.domain),
            period: input.years,
            reg_type: "transfer",
            auth_info: input.authCode,
            handle: "process",
          });
          return { transferId: String(res.attributes.id ?? res.attributes.order_id ?? "") };
        })),
        transferStatus: (transferId) => present(Effect.gen(function* () {
          const res = yield* call("CHECK_TRANSFER", "DOMAIN", { order_id: transferId }, true);
          const status = String(res.attributes.status ?? "").toLowerCase();
          if (status === "completed") return { state: "completed" as const };
          if (status === "cancelled" || status === "failed" || status === "declined") {
            return { state: "failed" as const, detail: res.responseText || status };
          }
          return { state: "pending" as const, detail: res.responseText || status || "in progress" };
        })),
        domain: (domain) => present(Effect.gen(function* () {
          const res = yield* call("GET", "DOMAIN", { domain: normalizeFqdn(domain), type: "all_info" }, true);
          if (!res.isSuccess) return { owned: false };
          const expiresRaw = res.attributes.expiredate;
          const nsList = Array.isArray(res.attributes.nameserver_list)
            ? res.attributes.nameserver_list
                .map((row) => typeof row === "object" && row !== null && "name" in row ? normalizeFqdn(String((row as { name: unknown }).name)) : "")
                .filter(Boolean)
            : undefined;
          return {
            owned: true,
            ...(typeof expiresRaw === "string" && Number.isFinite(Date.parse(expiresRaw)) ? { expiresAt: new Date(expiresRaw).toISOString() } : {}),
            ...(nsList && nsList.length > 0 ? { nameservers: nsList } : {}),
          };
        })),
        domains: ({ cursor }) => present(Effect.gen(function* () {
          const page = cursor === undefined ? 1 : Number(cursor);
          const from = "2000-01-01";
          const to = "2099-12-31";
          const res = yield* requireOk("GET_DOMAINS_BY_EXPIREDATE", "DOMAIN", { exp_from: from, exp_to: to, page, limit: 100 }, true);
          const list = Array.isArray(res.attributes.exp_domains) ? res.attributes.exp_domains : [];
          const domains = list
            .map((row) => {
              if (typeof row !== "object" || row === null) return undefined;
              const rec = row as Record<string, unknown>;
              if (typeof rec.name !== "string") return undefined;
              const exp = typeof rec.expiredate === "string" && Number.isFinite(Date.parse(rec.expiredate))
                ? new Date(rec.expiredate).toISOString()
                : undefined;
              return { domain: normalizeFqdn(rec.name), ...(exp ? { expiresAt: exp } : {}) };
            })
            .filter((row): row is { domain: string; expiresAt?: string } => row !== undefined);
          const remainder = Number(res.attributes.remainder ?? 0);
          return { domains, ...(remainder > 0 ? { next: String(page + 1) } : {}) };
        })),
        setNameservers: (domain, nameservers) => present(Effect.gen(function* () {
          yield* requireOk("ADVANCED_UPDATE_NAMESERVERS", "DOMAIN", {
            domain: normalizeFqdn(domain),
            op_type: "assign",
            assign_ns: nameservers.map(normalizeFqdn),
          });
        })),
      };
    },
  };
}

export const openSrsRegistrar = createOpenSrsRegistrar();
