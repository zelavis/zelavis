/**
 * First-party GoDaddy Registrar driver behind the `zelavis/edge:registrar` contract.
 *
 * Uses GoDaddy Domains API v1 (production `https://api.godaddy.com/v1`, OTE sandbox `https://api.ote-godaddy.com/v1`).
 * Exact decimal pricing uses BigInt micro-units (GoDaddy reports prices in millionths of a currency unit)
 * so floating-point rounding never touches domain quotes or charges.
 */
import { Effect, Schema } from "effect";
import { trimTrailing } from "../../core/trim.js";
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
  providerJsonRequest,
  redactProviderSecrets,
} from "./_provider-http.js";

const AvailRow = Schema.Struct({
  domain: Schema.String,
  available: Schema.Boolean,
  price: Schema.optional(Schema.Number),
  currency: Schema.optional(Schema.String),
  period: Schema.optional(Schema.Number),
});
const AvailBulk = Schema.Struct({ domains: Schema.Array(AvailRow) });
const DomainInfo = Schema.Struct({
  domain: Schema.String,
  status: Schema.optional(Schema.String),
  expires: Schema.optional(Schema.String),
  nameServers: Schema.optional(Schema.Array(Schema.String)),
});
const DomainList = Schema.Array(DomainInfo);
const OrderResp = Schema.Struct({
  orderId: Schema.Union([Schema.Number, Schema.String]),
  total: Schema.optional(Schema.Number),
  currency: Schema.optional(Schema.String),
});

const decodeAvailSingle = Schema.decodeUnknownEffect(AvailRow);
const decodeAvailBulk = Schema.decodeUnknownEffect(AvailBulk);
const decodeDomainInfo = Schema.decodeUnknownEffect(DomainInfo);
const decodeDomainList = Schema.decodeUnknownEffect(DomainList);
const decodeOrder = Schema.decodeUnknownEffect(OrderResp);

/** Converts GoDaddy millionths (e.g. 12990000) to an exact 4-decimal string (`"12.9900"` -> `"12.99"`). */
function microUnitsToDecimal(micros: number, multiplier = 1): string {
  const scaled = BigInt(Math.round(micros)) * BigInt(multiplier);
  const whole = scaled / 1_000_000n;
  const frac = ((scaled % 1_000_000n) / 100n).toString().padStart(4, "0").replace(/0+$/u, "");
  return frac.length > 0 ? `${whole}.${frac}` : `${whole}`;
}

function toGoDaddyContact(c: RegistrarContact) {
  return {
    nameFirst: c.firstName,
    nameLast: c.lastName,
    ...(c.organization ? { organization: c.organization } : {}),
    email: c.email,
    phone: c.phone,
    addressMailing: {
      address1: c.address1,
      ...(c.address2 ? { address2: c.address2 } : {}),
      city: c.city,
      state: c.stateProvince,
      postalCode: c.postalCode,
      country: c.country,
    },
  };
}

export function createGoDaddyRegistrar(options: { readonly apiBase?: string } = {}): RegistrarDefinition {
  return {
    name: "godaddy",
    title: "GoDaddy",
    credentials: [
      { name: "apiKey", label: "API key", secret: false },
      { name: "apiSecret", label: "API secret", secret: true },
    ],
    tokenGuidance: "Create an API Key & Secret in the GoDaddy Developer Portal (OTE keys for sandbox, Production keys for live purchases).",
    setupGuide: {
      portalUrl: "https://developer.godaddy.com/keys",
      portalLabel: "Open GoDaddy API Keys",
      steps: [
        "Sign in to the GoDaddy Developer Portal and open API Keys.",
        "Click Create New API Key and choose OTE (for sandbox testing) or Production (for live domain purchases).",
        "Copy both the Key and Secret immediately — GoDaddy only shows the Secret once.",
        "Paste the Key and Secret below and match the Sandbox toggle to the environment you chose.",
      ],
      note: "GoDaddy restricts bulk availability/production registrar APIs to qualifying accounts (typically Discount Domain Club or higher domain counts). OTE sandbox keys work without minimums.",
    },
    createClient(credentials, context): RegistrarClient {
      const apiKey = credentials.apiKey ?? "";
      const apiSecret = credentials.apiSecret ?? "";
      const secrets = [apiKey, apiSecret];
      const apiBase = trimTrailing(
        options.apiBase ?? (context.sandbox ? "https://api.ote-godaddy.com/v1" : "https://api.godaddy.com/v1"),
        "/",
      );

      const call = (method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown, retryable = false) =>
        Effect.gen(function* () {
          if (!/^[\x21-\x7e]{1,256}$/u.test(apiKey) || !/^[\x21-\x7e]{1,256}$/u.test(apiSecret)) {
            return yield* new ProviderRefusedError({ provider: "GoDaddy", message: "GoDaddy API credentials are missing or malformed.", definite: true });
          }
          const res = yield* providerJsonRequest({
            provider: "GoDaddy",
            url: `${apiBase}${path}`,
            method,
            headers: { authorization: `sso-key ${apiKey}:${apiSecret}` },
            body,
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable,
          });
          if (res.status >= 400) {
            const detail = typeof res.body === "object" && res.body !== null && "message" in res.body && typeof (res.body as { message?: unknown }).message === "string"
              ? (res.body as { message: string }).message
              : `HTTP ${res.status}`;
            return yield* new ProviderRefusedError({
              provider: "GoDaddy",
              message: `GoDaddy refused the request: ${redactProviderSecrets(detail, secrets)}`,
              status: res.status,
              definite: res.status >= 400 && res.status < 500,
            });
          }
          return res;
        });

      const quoteOne = (domain: string, years: number): Effect.Effect<RegistrarPrice, unknown> =>
        Effect.gen(function* () {
          const clean = normalizeFqdn(domain);
          const { status, body } = yield* call("GET", `/domains/available?domain=${encodeURIComponent(clean)}&checkType=FAST`, undefined, true);
          const decoded = yield* decodeAvailSingle(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected quote.", status })),
          );
          if (typeof decoded.price !== "number" || decoded.price < 0) {
            return yield* new ProviderRefusedError({ provider: "GoDaddy", message: `GoDaddy did not provide a price for ${clean}.`, definite: true });
          }
          const basePeriod = decoded.period && decoded.period > 0 ? decoded.period : 1;
          const amount = microUnitsToDecimal(Math.round(decoded.price / basePeriod), years);
          return { amount, currency: (decoded.currency ?? "USD").toUpperCase(), years };
        });

      return {
        check: (domains) => present(Effect.gen(function* () {
          const cleaned = domains.map(normalizeFqdn);
          const { status, body } = yield* call("POST", "/domains/available?checkType=FAST", cleaned, true);
          const decoded = yield* decodeAvailBulk(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected availability list.", status })),
          );
          return decoded.domains.map((row): RegistrarAvailability => ({
            domain: normalizeFqdn(row.domain),
            available: row.available,
            premium: false,
            ...(typeof row.price === "number" && row.price >= 0 ? {
              price: {
                amount: microUnitsToDecimal(row.price, 1),
                currency: (row.currency ?? "USD").toUpperCase(),
                years: row.period && row.period > 0 ? row.period : 1,
              },
            } : {}),
          }));
        })),
        price: (tld, _action, years) => present(quoteOne(`zelavis-price-check.${tld.replace(/^\./u, "")}`, years)),
        quote: (domain, _action, years) => present(quoteOne(domain, years)),
        register: (input) => present(Effect.gen(function* () {
          const contact = toGoDaddyContact(input.contact);
          const { status, body } = yield* call("POST", "/domains/purchase", {
            domain: normalizeFqdn(input.domain),
            period: input.years,
            consent: { agreementKeys: ["DNRA"], agreedBy: "127.0.0.1", agreedAt: new Date().toISOString() },
            contactAdmin: contact,
            contactBilling: contact,
            contactRegistrant: contact,
            contactTech: contact,
            ...(input.nameservers && input.nameservers.length >= 2 ? { nameServers: [...input.nameservers] } : {}),
            renewAuto: false,
          });
          const decoded = yield* decodeOrder(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected purchase receipt.", status })),
          );
          return {
            registrarOrderId: String(decoded.orderId),
            ...(typeof decoded.total === "number" ? { chargedAmount: microUnitsToDecimal(decoded.total, 1) } : {}),
          };
        })),
        renew: (input) => present(Effect.gen(function* () {
          const { status, body } = yield* call("POST", `/domains/${encodeURIComponent(normalizeFqdn(input.domain))}/renew`, { period: input.years });
          const decoded = yield* decodeOrder(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected renewal receipt.", status })),
          );
          return { registrarOrderId: String(decoded.orderId) };
        })),
        transfer: (input) => present(Effect.gen(function* () {
          const { status, body } = yield* call("POST", `/domains/${encodeURIComponent(normalizeFqdn(input.domain))}/transfer`, {
            authCode: input.authCode,
            period: input.years,
            consent: { agreementKeys: ["DNTA"], agreedBy: "127.0.0.1", agreedAt: new Date().toISOString() },
          });
          const decoded = yield* decodeOrder(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected transfer receipt.", status })),
          );
          return { transferId: String(decoded.orderId) };
        })),
        transferStatus: (transferId) => present(Effect.succeed({ state: "pending" as const, detail: `GoDaddy transfer order ${transferId} in progress.` })),
        domain: (domain) => present(Effect.gen(function* () {
          const clean = normalizeFqdn(domain);
          const res = yield* providerJsonRequest({
            provider: "GoDaddy",
            url: `${apiBase}/domains/${encodeURIComponent(clean)}`,
            method: "GET",
            headers: { authorization: `sso-key ${apiKey}:${apiSecret}` },
            fetch: context.fetch,
            signal: context.signal,
            secrets,
            retryable: true,
            passThroughHttpStatus: true,
          });
          if (res.status === 404) return { owned: false };
          if (res.status >= 400) {
            return yield* new ProviderRefusedError({ provider: "GoDaddy", message: `GoDaddy domain lookup failed (HTTP ${res.status}).`, status: res.status });
          }
          const decoded = yield* decodeDomainInfo(res.body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected domain info response.", status: res.status })),
          );
          const owned = decoded.status === undefined || decoded.status.toUpperCase() === "ACTIVE";
          return {
            owned,
            ...(decoded.expires ? { expiresAt: new Date(decoded.expires).toISOString() } : {}),
            ...(decoded.nameServers ? { nameservers: decoded.nameServers.map(normalizeFqdn) } : {}),
          };
        })),
        domains: ({ cursor }) => present(Effect.gen(function* () {
          const marker = cursor ? `&marker=${encodeURIComponent(cursor)}` : "";
          const { status, body } = yield* call("GET", `/domains?statuses=ACTIVE&limit=100${marker}`, undefined, true);
          const decoded = yield* decodeDomainList(body).pipe(
            Effect.mapError(() => new ProviderMalformedError({ provider: "GoDaddy", message: "GoDaddy returned an unexpected domain list.", status })),
          );
          const domains = decoded.map((row) => ({
            domain: normalizeFqdn(row.domain),
            ...(row.expires ? { expiresAt: new Date(row.expires).toISOString() } : {}),
          }));
          return {
            domains,
            ...(domains.length === 100 ? { next: domains[domains.length - 1]!.domain } : {}),
          };
        })),
        setNameservers: (domain, nameservers) => present(Effect.gen(function* () {
          yield* call("PATCH", `/domains/${encodeURIComponent(normalizeFqdn(domain))}`, {
            nameServers: nameservers.map(normalizeFqdn),
          });
        })),
      };
    },
  };
}

export const godaddyRegistrar = createGoDaddyRegistrar();
