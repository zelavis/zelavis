import { trimTrailing } from "../core/trim.js";
import { Effect } from "effect";
import { present, integrationValue, type IntegrationFailure } from "../core/runtime/effect-boundary.js";
export type RuntimeServiceStatus = "installed" | "available";
export type RuntimeServiceSource = "official" | "community";

import type { PublicServiceRegistryIdentity, ServiceSourceDiagnostic } from "../platform/service-registry-view.js";

export interface RuntimeServiceRegistryEntry extends PublicServiceRegistryIdentity {}

export interface RuntimeServiceActivationResult {
  status: "active" | "pending";
  message?: string;
}

export interface RuntimeServiceRegistryMutationResult {
  services: RuntimeServiceRegistryEntry[];
  activation?: RuntimeServiceActivationResult;
}

export interface RuntimeServiceRegistryCreateInput {
  approvePermissions?: readonly string[];
  specifier: string;
  name?: string;
  status?: RuntimeServiceStatus;
  source?: RuntimeServiceSource;
  order?: number;
}

export interface RuntimeServiceRegistryUpdateInput {
  approvePermissions?: readonly string[];
  status?: RuntimeServiceStatus;
  source?: RuntimeServiceSource;
  order?: number;
}

export interface RuntimeServicesClientOptions {
  url?: string;
  fetch?: typeof fetch;
  headers?: HeadersInit;
}

const DEFAULT_RUNTIME_URL = "http://localhost:3000/zelavis";

export function resolveRuntimeApiBase(url = DEFAULT_RUNTIME_URL): string {
  const normalized = trimTrailing(url.trim(), "/");

  if (!normalized) {
    throw new Error("Runtime URL cannot be empty.");
  }

  if (/\/api\/[^/]+$/u.test(normalized)) {
    return normalized;
  }

  return `${normalized}/api/v1`;
}

function readJson<TBody>(
  response: Response,
  url: string,
): Promise<TBody> {
    return present(Effect.gen(function* (): Effect.fn.Return<TBody, IntegrationFailure> {
  const text = (yield* integrationValue(response.text()));
  const body = text ? JSON.parse(text) as unknown : undefined;

  if (!response.ok) {
    const message =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : `Request failed with status ${response.status}.`;

    const permissions = body && typeof body === "object" && "permissions" in body && Array.isArray(body.permissions)
      ? body.permissions.filter((p): p is string => typeof p === "string") : [];
    throw new Error(`${message}${permissions.length ? `: ${permissions.join(", ")}. Approve each with --approve-permission.` : ""} (${url})`);
  }

  return body as TBody;
}));
  }

function requestJson<TBody>(
  path: string,
  options: RuntimeServicesClientOptions & {
    method?: string;
    body?: unknown;
  } = {},
): Promise<TBody> {
    return present(Effect.gen(function* (): Effect.fn.Return<TBody, IntegrationFailure> {
  const fetcher = options.fetch ?? fetch;
  const apiBase = resolveRuntimeApiBase(options.url);
  const url = `${apiBase}${path}`;
  const headers = new Headers(options.headers);
  if (options.body) headers.set("content-type", "application/json");
  const response = (yield* integrationValue(fetcher(url, {
    method: options.method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })));

  return (yield* integrationValue(readJson<TBody>(response, url)));
}));
  }

export function listRuntimeServices(
  options: RuntimeServicesClientOptions = {},
): Promise<RuntimeServiceRegistryEntry[]> {
    return present(Effect.gen(function* (): Effect.fn.Return<RuntimeServiceRegistryEntry[], IntegrationFailure> {
  const body = (yield* integrationValue(requestJson<{ services: RuntimeServiceRegistryEntry[] }>(
    "/runtime/services",
    options,
  )));

  return body.services;
}));
  }

export function listRuntimeServiceSources(
  options: RuntimeServicesClientOptions = {},
): Promise<readonly ServiceSourceDiagnostic[]> {
    return present(Effect.gen(function* (): Effect.fn.Return<readonly ServiceSourceDiagnostic[], IntegrationFailure> {
  const body = (yield* integrationValue(requestJson<{ sources: readonly ServiceSourceDiagnostic[] }>(
    "/runtime/services/sources", options,
  )));
  return body.sources;
}));
  }

export function registerRuntimeService(
  input: RuntimeServiceRegistryCreateInput,
  options: RuntimeServicesClientOptions = {},
): Promise<RuntimeServiceRegistryMutationResult> {
    return present(Effect.gen(function* (): Effect.fn.Return<RuntimeServiceRegistryMutationResult, IntegrationFailure> {
  if (!input.specifier.trim()) {
    throw new Error("Service registration requires a specifier.");
  }

  return (yield* integrationValue(requestJson<RuntimeServiceRegistryMutationResult>(
    "/runtime/services",
    {
      ...options,
      method: "POST",
      body: input,
    },
  )));
}));
  }

export function updateRuntimeService(
  name: string,
  input: RuntimeServiceRegistryUpdateInput,
  options: RuntimeServicesClientOptions = {},
): Promise<RuntimeServiceRegistryMutationResult> {
    return present(Effect.gen(function* (): Effect.fn.Return<RuntimeServiceRegistryMutationResult, IntegrationFailure> {
  if (!name.trim()) {
    throw new Error("Service name is required.");
  }

  return (yield* integrationValue(requestJson<RuntimeServiceRegistryMutationResult>(
    `/runtime/services/${encodeURIComponent(name)}`,
    {
      ...options,
      method: "PATCH",
      body: input,
    },
  )));
}));
  }

export function formatRuntimeServiceList(
  services: readonly RuntimeServiceRegistryEntry[],
): string {
  if (services.length === 0) {
    return "No runtime services are registered.";
  }

  const rows = services.map((service) => {
    const version = service.version ? `@${service.version}` : "";
    const source = service.source ? ` ${service.source}` : "";
    const update = service.update ? ` (update to ${service.update.version}: zelavis marketplace update ${service.name})` : "";
    return `${service.status.padEnd(9)} ${service.name}${version}${source}${update}`;
  });

  return rows.join("\n");
}

export function formatActivationResult(
  activation: RuntimeServiceActivationResult | undefined,
): string | undefined {
  if (!activation) {
    return undefined;
  }

  return activation.message
    ? `${activation.status}: ${activation.message}`
    : activation.status;
}

export interface RuntimeServiceExtension {
  name: string;
  version?: string;
  status: RuntimeServiceStatus;
  source?: RuntimeServiceSource;
  capabilities: readonly string[];
  marketplace?: { title?: string; summary?: string };
}

export interface RuntimeExtensionPoint {
  owner: string;
  ownerInstalled: boolean;
  capabilities: readonly string[];
  extensions: readonly RuntimeServiceExtension[];
}

/**
 * Lists services that extend another, grouped by what they extend.
 *
 * Separate from `services list` on purpose: an extension belongs beside the
 * plugin it extends rather than in a general catalogue, where a payment
 * provider sitting next to a dashboard theme tells nobody anything.
 */
export function listRuntimeExtensions(
  options: RuntimeServicesClientOptions & { owner?: string } = {},
): Promise<RuntimeExtensionPoint[]> {
    return present(Effect.gen(function* (): Effect.fn.Return<RuntimeExtensionPoint[], IntegrationFailure> {
  const query = options.owner
    ? `?owner=${encodeURIComponent(options.owner)}`
    : "";
  const body = (yield* integrationValue(requestJson<{ extensionPoints: RuntimeExtensionPoint[] }>(
    `/runtime/extensions${query}`,
    options,
  )));

  return body.extensionPoints;
}));
  }

export function formatRuntimeExtensions(
  points: readonly RuntimeExtensionPoint[],
): string {
  if (points.length === 0) {
    return "No installed service declares an extension point.";
  }

  return points
    .map((point) => {
      const heading = point.ownerInstalled
        ? point.owner
        : `${point.owner} (not installed)`;
      const rows = point.extensions.map((extension) => {
        const version = extension.version ? `@${extension.version}` : "";
        const title = extension.marketplace?.title
          ? `  ${extension.marketplace.title}`
          : "";
        return `  ${extension.status.padEnd(9)} ${extension.name}${version}${title}`;
      });
      return [heading, ...rows].join("\n");
    })
    .join("\n\n");
}
