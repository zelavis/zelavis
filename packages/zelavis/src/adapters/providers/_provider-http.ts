/**
 * Shared Effect HTTP & resilience primitives for DNS and Registrar provider drivers.
 *
 * Inspired by Effect-based domain infrastructure patterns:
 * - Explicit typed failure taxonomy (`ProviderNetworkError`, `ProviderRateLimitError`,
 *   `ProviderServerError`, `ProviderAuthError`, `ProviderRefusedError`, `ProviderMalformedError`)
 *   instead of untyped `try/catch` or happy-path assumptions.
 * - Bounded exponential retry with jitter ONLY for transient failures on explicitly idempotent reads
 *   (never auto-retrying non-idempotent mutations or purchases).
 * - Mandatory credential redaction on every surfaced error message.
 * - Strict response size bounds and `redirect: "error"` so external endpoints cannot SSRF-redirect.
 */
import { Data, Duration, Effect, Schedule } from "effect";

export const MAX_PROVIDER_RESPONSE_BYTES = 1_048_576;

export class ProviderNetworkError extends Data.TaggedError("ProviderNetworkError")<{
  readonly provider: string;
  readonly message: string;
}> {}

export class ProviderRateLimitError extends Data.TaggedError("ProviderRateLimitError")<{
  readonly provider: string;
  readonly message: string;
  readonly status: number;
  readonly retryAfterMs?: number;
}> {}

export class ProviderServerError extends Data.TaggedError("ProviderServerError")<{
  readonly provider: string;
  readonly message: string;
  readonly status: number;
}> {}

export class ProviderAuthError extends Data.TaggedError("ProviderAuthError")<{
  readonly provider: string;
  readonly message: string;
  readonly status: number;
  readonly definite: true;
}> {}

export class ProviderRefusedError extends Data.TaggedError("ProviderRefusedError")<{
  readonly provider: string;
  readonly message: string;
  readonly status?: number;
  readonly definite?: boolean;
}> {}

export class ProviderMalformedError extends Data.TaggedError("ProviderMalformedError")<{
  readonly provider: string;
  readonly message: string;
  readonly status?: number;
}> {}

export type ProviderHttpError =
  | ProviderNetworkError
  | ProviderRateLimitError
  | ProviderServerError
  | ProviderAuthError
  | ProviderRefusedError
  | ProviderMalformedError;

/** Strips every credential secret from a diagnostic string before it can leave a driver. */
export function redactProviderSecrets(message: string, secrets: readonly string[]): string {
  let clean = message;
  for (const secret of secrets) {
    if (secret.length >= 4) clean = clean.split(secret).join("[credential]");
  }
  return clean.slice(0, 400);
}

/** Transient-only retry policy for idempotent read operations (429 / 5xx / network blip). */
const isTransientError = (error: ProviderHttpError): boolean =>
  error._tag === "ProviderNetworkError" ||
  error._tag === "ProviderRateLimitError" ||
  error._tag === "ProviderServerError";

const readRetrySchedule = () =>
  Schedule.exponential(Duration.millis(150)).pipe(Schedule.jittered);

export interface ProviderRequestOptions {
  readonly provider: string;
  readonly url: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  readonly secrets?: readonly string[];
  /** Only set `true` for idempotent read requests (zones, records, availability, quotes). Never for purchases. */
  readonly retryable?: boolean;
  readonly maxRetries?: number;
  /** When true, 401/403/429/5xx are returned to caller as raw status+text rather than failing early. */
  readonly passThroughHttpStatus?: boolean;
}

/** Executes one bounded HTTP request to an external DNS or Registrar API inside Effect. */
export const providerTextRequest = Effect.fn("Provider.httpRequest")(function* (options: ProviderRequestOptions) {
  const secrets = options.secrets ?? [];
  const attempt = Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => options.fetch(options.url, {
        method: options.method,
        ...(options.headers ? { headers: options.headers } : {}),
        ...(options.body === undefined ? {} : { body: options.body }),
        redirect: "error",
        ...(options.signal ? { signal: options.signal } : {}),
      }),
      catch: () => new ProviderNetworkError({
        provider: options.provider,
        message: `${options.provider} could not be reached.`,
      }),
    });
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new ProviderMalformedError({
        provider: options.provider,
        message: `${options.provider}'s answer could not be read.`,
        status: response.status,
      }),
    });
    if (text.length > MAX_PROVIDER_RESPONSE_BYTES) {
      return yield* new ProviderMalformedError({
        provider: options.provider,
        message: `${options.provider}'s answer is too large.`,
        status: response.status,
      });
    }
    if (!options.passThroughHttpStatus) {
      if (response.status === 429) {
        const retryHeader = response.headers.get("retry-after");
        const retrySec = retryHeader ? Number(retryHeader) : NaN;
        return yield* new ProviderRateLimitError({
          provider: options.provider,
          message: `${options.provider} rate limited the request (HTTP 429).`,
          status: response.status,
          ...(Number.isFinite(retrySec) && retrySec > 0 ? { retryAfterMs: Math.min(retrySec * 1000, 5000) } : {}),
        });
      }
      if (response.status >= 500) {
        return yield* new ProviderServerError({
          provider: options.provider,
          message: redactProviderSecrets(`${options.provider} answered HTTP ${response.status}.`, secrets),
          status: response.status,
        });
      }
      if (response.status === 401 || response.status === 403) {
        return yield* new ProviderAuthError({
          provider: options.provider,
          message: redactProviderSecrets(`${options.provider} authentication failed (HTTP ${response.status}).`, secrets),
          status: response.status,
          definite: true,
        });
      }
    }
    return { status: response.status, text, headers: response.headers };
  });

  if (options.retryable && (options.maxRetries ?? 2) > 0) {
    return yield* attempt.pipe(
      Effect.retry({
        times: options.maxRetries ?? 2,
        schedule: readRetrySchedule(),
        while: (error) => isTransientError(error) && !options.signal?.aborted,
      }),
    );
  }
  return yield* attempt;
});

/** Executes a JSON request against an external DNS or Registrar API with Effect error typing. */
export const providerJsonRequest = Effect.fn("Provider.jsonRequest")(function* (
  options: Omit<ProviderRequestOptions, "body"> & { readonly body?: unknown },
) {
  const { body: jsonBody, headers: rawHeaders, ...rest } = options;
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(rawHeaders ?? {}),
    ...(jsonBody === undefined ? {} : { "content-type": "application/json" }),
  };
  const { status, text } = yield* providerTextRequest({
    ...rest,
    headers,
    ...(jsonBody === undefined ? {} : { body: JSON.stringify(jsonBody) }),
  });
  if (status === 204 || text.trim() === "") {
    return { status, body: undefined as unknown };
  }
  const parsed: unknown = yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () => new ProviderMalformedError({
      provider: options.provider,
      message: `${options.provider} answered HTTP ${status} without JSON.`,
      status,
    }),
  });
  return { status, body: parsed };
});

/** Normalizes any FQDN to lowercase without a trailing dot. */
export const normalizeFqdn = (value: string): string => value.trim().toLowerCase().replace(/\.$/u, "");

/** Converts a relative host label (`"@"`, `"www"`, `"sub.a"`) and zone apex into an FQDN. */
export function relativeToFqdn(relative: string, apex: string): string {
  const cleanApex = normalizeFqdn(apex);
  const cleanRel = normalizeFqdn(relative);
  if (!cleanRel || cleanRel === "@") return cleanApex;
  if (cleanRel === cleanApex || cleanRel.endsWith(`.${cleanApex}`)) return cleanRel;
  return `${cleanRel}.${cleanApex}`;
}

/** Converts an FQDN back into a zone-relative label (`"@"` for apex). */
export function fqdnToRelative(fqdn: string, apex: string): string {
  const cleanApex = normalizeFqdn(apex);
  const cleanFqdn = normalizeFqdn(fqdn);
  if (cleanFqdn === cleanApex || cleanFqdn === "@") return "@";
  if (cleanFqdn.endsWith(`.${cleanApex}`)) return cleanFqdn.slice(0, -(cleanApex.length + 1));
  return cleanFqdn;
}
