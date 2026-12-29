import { trimTrailing } from "../core/trim.js";
import { lookup } from "node:dns/promises";
import { Effect } from "effect";
import { integration, integrationValue, present, unwrapFailure, type IntegrationFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisEdgeRouteStore, ZelavisEdgeHostname } from "./routes.js";
import { toPublicationSummary } from "./routes.js";
import { isProjectDomainLoopbackTarget } from "./project-domains.js";
import type { ZelavisEdgeManager, ZelavisEdgePublication } from "./index.js";

export type ZelavisEdgeOnboardingMode = "managed" | "external" | "later";

export interface ZelavisEdgeOnboardingRequest {
  mode: ZelavisEdgeOnboardingMode;
  /** Required when mode is "managed" or "external". Fully qualified domain name. */
  hostname?: string;
  /** Defaults to the installed Platform listener, or http://127.0.0.1:3000 when embedded. */
  localTargetUrl?: string;
}

export interface ZelavisEdgeOnboardingPreflightResult {
  hostname: string;
  valid: boolean;
  dnsResolved: boolean;
  addresses?: readonly string[];
  error?: string;
}

export interface ZelavisEdgeOnboardingResult {
  mode: ZelavisEdgeOnboardingMode;
  status: "configured" | "deferred" | "failed";
  hostname?: string;
  canonicalUrl?: string;
  /** Local IP/port URL that remains reachable when deferred or rolled back. */
  recoveryUrl?: string;
  /** True when a failed onboarding attempt cleanly reverted its route/hostname writes. */
  rolledBack?: boolean;
  publication?: ZelavisEdgePublication;
  error?: string;
}

const HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Validate hostname format and check DNS resolution before onboarding.
 */
export function preflightHostname(
  rawHostname: string,
): Promise<ZelavisEdgeOnboardingPreflightResult> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisEdgeOnboardingPreflightResult> {
  const hostname = trimTrailing(rawHostname.trim().toLowerCase(), ".");

  if (!hostname || !HOSTNAME_PATTERN.test(hostname)) {
    return {
      hostname,
      valid: false,
      dnsResolved: false,
      error: `"${hostname}" is not a valid fully qualified domain name.`,
    };
  }

  // Check DNS resolution
  return yield* integration(() => lookup(hostname, { all: true })).pipe(
    Effect.map((results): ZelavisEdgeOnboardingPreflightResult => {
      const addresses = results.map((r) => r.address);
      return {
        hostname,
        valid: true,
        dnsResolved: addresses.length > 0,
        addresses,
      };
    }),
    Effect.catch((failure) => {
      const error = unwrapFailure(failure);
      return Effect.succeed<ZelavisEdgeOnboardingPreflightResult>({
        hostname,
        valid: true,
        dnsResolved: false,
        error: `DNS lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }),
  );
  }));
}

import type { ZelavisCertificateController } from "./certificates.js";

export interface PerformOnboardingContext {
  routeStore: ZelavisEdgeRouteStore;
  edgeManager?: ZelavisEdgeManager;
  certificateController?: ZelavisCertificateController;
}

/**
 * Performs hostname onboarding for Zelavis Edge.
 *
 * Safe and idempotent:
 * - "later": Leaves public routing deferred.
 * - "external": Configures external TLS hostname + Platform root route.
 * - "managed": Configures managed TLS hostname + Platform root route and switches Edge.
 */
export function performEdgeOnboarding(
  context: PerformOnboardingContext,
  request: ZelavisEdgeOnboardingRequest,
): Promise<ZelavisEdgeOnboardingResult> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisEdgeOnboardingResult, IntegrationFailure> {
  const { routeStore, edgeManager } = context;
  const fallback = request.localTargetUrl ? undefined : yield* integration(() => routeStore.getRoute("platform:default"));
  const installed = fallback?.scope === "platform" && fallback.hostname === "*" && fallback.targets.length === 1
    ? fallback.targets[0]?.url : undefined;
  const localTargetUrl = request.localTargetUrl ??
    (installed && isProjectDomainLoopbackTarget(installed) ? installed : "http://127.0.0.1:3000");

  if (request.mode === "later") {
    return {
      mode: "later",
      status: "deferred",
      recoveryUrl: localTargetUrl,
    };
  }

  if (!request.hostname) {
    return {
      mode: request.mode,
      status: "failed",
      error: "Hostname is required for managed or external onboarding.",
    };
  }

  const hostname = trimTrailing(request.hostname.trim().toLowerCase(), ".");
  if (!HOSTNAME_PATTERN.test(hostname)) {
    return {
      mode: request.mode,
      status: "failed",
      error: `"${hostname}" is not a valid fully qualified domain name.`,
    };
  }

  const tlsMode = request.mode === "managed" ? "managed" : "external";
  const certificateRef = tlsMode === "managed" ? `certificate:${hostname}` : undefined;

  const hostnameEntry: ZelavisEdgeHostname = {
    host: hostname,
    scope: "platform",
    tlsMode,
    ...(certificateRef ? { certificateRef } : {}),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const previousHostname = yield* integrationValue(routeStore.getHostname(hostname));
  const previousRoute = yield* integrationValue(routeStore.getRoute("platform:root"));

  const rollback = Effect.gen(function* () {
    if (previousRoute) {
      yield* integration(() => routeStore.putRoute(previousRoute)).pipe(Effect.ignore);
    } else {
      yield* integration(() => routeStore.deleteRoute("platform:root")).pipe(Effect.ignore);
    }
    if (previousHostname) {
      yield* integration(() => routeStore.putHostname(previousHostname)).pipe(Effect.ignore);
    } else {
      yield* integration(() => routeStore.deleteHostname(hostname)).pipe(Effect.ignore);
    }
  });

  // 1. Put Hostname
  yield* integrationValue(routeStore.putHostname(hostnameEntry));

  // 2. Issue or verify certificate if certificate controller is provided
  const certificateController = context.certificateController;
  if (tlsMode === "managed" && certificateController) {
    const issued = yield* integration(() => certificateController.orderCertificate({
      hostname,
    })).pipe(
      Effect.as(undefined),
      Effect.catch((failure) => {
        const certError = unwrapFailure(failure);
        return rollback.pipe(
          Effect.as<ZelavisEdgeOnboardingResult>({
            mode: request.mode,
            status: "failed",
            hostname,
            recoveryUrl: localTargetUrl,
            rolledBack: true,
            error: `Certificate issuance failed: ${certError instanceof Error ? certError.message : String(certError)}`,
          }),
        );
      }),
    );
    if (issued) return issued;
  }

  // 3. Put Platform Root Route
  yield* integrationValue(routeStore.putRoute({
    id: "platform:root",
    scope: "platform",
    hostname,
    pathPrefix: "/",
    pathMatch: "prefix",
    targets: [{ url: localTargetUrl, weight: 100 }],
    protocols: ["http", "websocket", "sse"],
    priority: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }));

  // 4. Compile publication
  const compiled = yield* integrationValue(routeStore.compile());
  const pubSummary = toPublicationSummary(compiled);

  // 5. Switch edge adapter if Edge manager is active
  if (edgeManager) {
    const switched = yield* integration(() => edgeManager.switchAdapter("traefik", pubSummary)).pipe(
      Effect.as(undefined),
      Effect.catch((failure) => {
        const switchError = unwrapFailure(failure);
        return rollback.pipe(
          Effect.as<ZelavisEdgeOnboardingResult>({
            mode: request.mode,
            status: "failed",
            hostname,
            recoveryUrl: localTargetUrl,
            rolledBack: true,
            publication: pubSummary,
            error: `Edge switch failed: ${switchError instanceof Error ? switchError.message : String(switchError)}`,
          }),
        );
      }),
    );
    if (switched) return switched;
  }

  return {
    mode: request.mode,
    status: "configured",
    hostname,
    canonicalUrl: `https://${hostname}`,
    recoveryUrl: localTargetUrl,
    publication: pubSummary,
  };
  }));
}

/**
 * Reverts Platform HTTPS onboarding back to deferred local IP:port recovery
 * without reopening owner bootstrap.
 */
export function rollbackEdgeOnboarding(
  context: PerformOnboardingContext,
  options: { readonly hostname?: string; readonly localTargetUrl?: string } = {},
): Promise<ZelavisEdgeOnboardingResult> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisEdgeOnboardingResult, IntegrationFailure> {
    const localTargetUrl = options.localTargetUrl ?? "http://127.0.0.1:3000";
    const existingRoute = yield* integrationValue(context.routeStore.getRoute("platform:root"));
    const requestedHostname = options.hostname?.trim().toLowerCase();
    const targetHostname = requestedHostname === undefined ? existingRoute?.hostname : trimTrailing(requestedHostname, ".");
    yield* integration(() => context.routeStore.deleteRoute("platform:root")).pipe(Effect.ignore);
    if (targetHostname && targetHostname !== "*") {
      yield* integration(() => context.routeStore.deleteHostname(targetHostname)).pipe(Effect.ignore);
    }
    return {
      mode: "later",
      status: "deferred",
      ...(targetHostname ? { hostname: targetHostname } : {}),
      recoveryUrl: localTargetUrl,
      rolledBack: true,
    };
  }));
}
