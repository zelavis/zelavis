import { Effect } from "effect";
import { principalHasPermission, type ZelavisRouteResponse, type ZelavisServerRoute } from "../core/index.js";
import { evaluate, integration, present, unwrapFailure } from "../core/runtime/effect-boundary.js";
import {
  decodeConnectDnsProvider, decodeZoneRecordInput, EDGE_DNS_STATUSES, EdgeDnsError,
} from "../edge/dns-connections.js";
import { DNS_RECORD_TYPES, type DnsProviderRecordType } from "../edge/dns-provider.js";
import {
  decodeAdoptProjectDnsZone, type ProjectDnsController,
} from "../edge/project-dns-connections.js";
import {
  decodeAddProjectDomain, decodeVerifyProjectDomain, normalizeProjectDomainHostname,
  PROJECT_DOMAINS_MANAGE, PROJECT_DOMAINS_VIEW, ProjectDomainError, type ProjectDomainController,
} from "../edge/project-domains.js";

const statuses = {
  invalid_hostname: 400, invalid_domain_request: 400, domain_not_found: 404, hostname_unavailable: 409,
  domain_revision_conflict: 409, project_deleting: 409, dns_not_verified: 422, domain_limit: 429,
  domain_verification_busy: 429, domain_ingress_unavailable: 503, hosted_zone_unavailable: 400, dns_provider_failed: 502,
} as const;
const invalid = () => new ProjectDomainError({
  code: "invalid_domain_request", message: "Supply valid domain operation fields and a current revision when required.",
});
const headers = { "cache-control": "no-store" };
const response = (status: number, body: unknown): ZelavisRouteResponse => ({ status, headers, body });

const run = (program: Effect.Effect<ZelavisRouteResponse, Error>, audit?: {
  actor?: string; projectId: string; action: string; hostname?: string; revision?: number;
}) => present(Effect.gen(function* () {
  const result = yield* Effect.result(program);
  if (result._tag === "Success") {
    if (audit) yield* Effect.logInfo("Project domain operation", { ...audit, status: result.success.status });
    return result.success;
  }
  const error = unwrapFailure(result.failure);
  if (error instanceof ProjectDomainError) {
    if (audit) yield* Effect.logInfo("Project domain operation", { ...audit, code: error.code });
    return {
      ...response(statuses[error.code], { error: error.message, code: error.code }),
      headers: { ...headers, ...(error.retryAfter === undefined ? {} : { "retry-after": String(error.retryAfter) }) },
    };
  }
  if (error instanceof EdgeDnsError) {
    if (audit) yield* Effect.logInfo("Project DNS operation", { ...audit, code: error.code });
    return response(EDGE_DNS_STATUSES[error.code], { error: error.message, code: error.code });
  }
  yield* Effect.logWarning("Project domain storage or ingress operation failed", audit);
  return response(503, { error: "The Project domain operation is temporarily unavailable.", code: "domain_ingress_unavailable" });
}));

export function projectDomainRoutes(
  controller: ProjectDomainController,
  projectDns?: ProjectDnsController,
): readonly ZelavisServerRoute[] {
  const path = "/projects/:projectId/domains";
  const scope = { type: "project" as const, projectIdParam: "projectId" };
  const write = { permissions: [PROJECT_DOMAINS_MANAGE], scope };
  const bodyOptions = { maxRequestBodyBytes: 1024, invalidJsonBodyCode: "invalid_domain_request" };
  const dnsBodyOptions = { maxRequestBodyBytes: 8192, invalidJsonBodyCode: "invalid_dns_connection" };
  const invalidDns = () => new EdgeDnsError({ code: "invalid_dns_connection", message: "Supply valid DNS fields." });
  const canRead = (principal: Parameters<typeof principalHasPermission>[0], projectId: string) => {
    const exact = { type: "project" as const, projectId };
    return principalHasPermission(principal, PROJECT_DOMAINS_VIEW, exact) ||
      principalHasPermission(principal, PROJECT_DOMAINS_MANAGE, exact);
  };
  return [
    {
      id: "runtime.projects.domains.hosted-zones", method: "GET", path: `${path}/hosted-zones`, access: write,
      spec: { operationId: "listProjectHostedZones", summary: "List the operator zones a Project may take a hosted subdomain under", tags: ["projects"],
        responses: { 200: { description: "Zone apexes that allow hosted subdomains" }, 403: { description: "Missing domain permission" } } },
      handler: ({ params }) => run(integration(() => controller.hostedZones(params.projectId ?? "")).pipe(Effect.map(body => response(200, body)))),
    },
    {
      id: "runtime.projects.domains.list", method: "GET", path,
      spec: { operationId: "listProjectDomains", summary: "List an exact Project's domains", tags: ["projects"],
        responses: { 200: { description: "Project domains" }, 403: { description: "Missing domain permission" } } },
      access: { authenticated: true, scope },
      handler: ({ params, principal }) => {
        const projectId = params.projectId ?? "";
        const exact = { type: "project" as const, projectId };
        if (!principalHasPermission(principal, PROJECT_DOMAINS_VIEW, exact) &&
            !principalHasPermission(principal, PROJECT_DOMAINS_MANAGE, exact)) {
          return response(403, { error: "Missing required permission", code: "forbidden" });
        }
        return run(integration(() => controller.list(projectId)).pipe(Effect.map(body => response(200, body))));
      },
    },
    {
      id: "runtime.projects.domains.add", method: "POST", path, access: write, ...bodyOptions,
      spec: { operationId: "addProjectDomain", summary: "Create a DNS TXT challenge for a Project domain, or take a hosted subdomain", tags: ["projects"],
        responses: { 201: { description: "Challenge created" }, 200: { description: "Existing domain" }, 409: { description: "Hostname unavailable" } } },
      handler: ({ params, principal, body }) => {
        const projectId = params.projectId ?? "";
        const audit = { actor: principal?.id, projectId, action: "add", hostname: undefined as string | undefined, revision: undefined as number | undefined };
        return run(Effect.gen(function* () {
          const input = yield* evaluate(() => decodeAddProjectDomain(body)).pipe(Effect.mapError(invalid));
          audit.hostname = normalizeProjectDomainHostname(input.hostname);
          const { domain, created } = yield* integration(() => controller.add(projectId, input));
          audit.revision = domain.revision;
          return response(created ? 201 : 200, domain);
        }), audit);
      },
    },
    {
      id: "runtime.projects.domains.verify", method: "POST", path: `${path}/:hostname/verify`, access: write, ...bodyOptions,
      spec: { operationId: "verifyProjectDomain", summary: "Verify a Project domain and apply its ingress", tags: ["projects"],
        responses: { 200: { description: "Active domain" }, 202: { description: "Activation pending" }, 422: { description: "TXT proof missing" } } },
      handler: ({ params, principal, body }) => {
        const projectId = params.projectId ?? "";
        const hostname = params.hostname ?? "";
        const audit = { actor: principal?.id, projectId, action: "verify", hostname: normalizeProjectDomainHostname(hostname), revision: undefined as number | undefined };
        return run(Effect.gen(function* () {
          const input = yield* evaluate(() => decodeVerifyProjectDomain(body)).pipe(Effect.mapError(invalid));
          audit.revision = input.expectedRevision;
          const domain = yield* integration(() => controller.verify(projectId, hostname, input));
          audit.revision = domain.revision;
          if (domain.issue === "edge_unavailable") return yield* new ProjectDomainError({
            code: "domain_ingress_unavailable", message: "The hostname is verified. This installation has no available ingress for the selected TLS mode.",
          });
          return response(domain.state === "active" ? 200 : 202, domain);
        }), audit);
      },
    },
    {
      id: "runtime.projects.domains.remove", method: "DELETE", path: `${path}/:hostname`, access: write, maxRequestBodyBytes: 0,
      spec: { operationId: "removeProjectDomain", summary: "Withdraw a Project domain", tags: ["projects"],
        responses: { 200: { description: "Domain withdrawn" }, 202: { description: "Withdrawal pending" }, 409: { description: "Revision conflict" } } },
      handler: ({ params, principal, query }) => {
        const projectId = params.projectId ?? "";
        const hostname = params.hostname ?? "";
        const values = query.getAll("revision");
        const raw = values[0] ?? "";
        const revision = values.length === 1 && /^\d{1,16}$/.test(raw) ? Number(raw) : NaN;
        const audit = { actor: principal?.id, projectId, action: "remove", hostname: normalizeProjectDomainHostname(hostname), revision };
        return run(Effect.gen(function* () {
          if (!Number.isSafeInteger(revision)) return yield* invalid();
          const result = yield* integration(() => controller.remove(projectId, hostname, revision));
          return response(result.pending ? 202 : 200, result);
        }), audit);
      },
    },
    {
      id: "runtime.projects.domains.assign-default", method: "POST", path: `${path}/default`, access: write, maxRequestBodyBytes: 0,
      spec: { operationId: "assignDefaultProjectDomain", summary: "Assign an automatic Vercel-style default subdomain from the Platform's default hosted zone", tags: ["projects"],
        responses: { 200: { description: "Assigned or existing default subdomain (or null if no default zone is configured)" } } },
      handler: ({ params, principal }) => {
        const projectId = params.projectId ?? "";
        return run(integration(() => controller.assignDefaultSubdomain(projectId)).pipe(
          Effect.map((domain) => response(200, { domain: domain ?? null })),
        ), { actor: principal?.id, projectId, action: "assign-default" });
      },
    },
    ...(projectDns ? ([
      {
        id: "runtime.projects.domains.dns.providers", method: "GET", path: `${path}/dns/providers`,
        access: { authenticated: true, scope },
        spec: { operationId: "listProjectDnsProviders", summary: "List installed DNS providers and whether this Project connected each", tags: ["projects"], responses: { 200: { description: "Providers" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          if (!canRead(principal, projectId)) return response(403, { error: "Missing required permission", code: "forbidden" });
          return run(integration(() => projectDns.providers(projectId)).pipe(Effect.map((body) => response(200, body))));
        },
      },
      {
        id: "runtime.projects.domains.dns.connect", method: "PUT", path: `${path}/dns/connections/:provider`, access: write, ...dnsBodyOptions,
        spec: { operationId: "connectProjectDnsProvider", summary: "Connect this Project's own DNS provider credentials (encrypted per-Project)", tags: ["projects"], responses: { 200: { description: "Connected" } } },
        handler: ({ params, body, principal }) => {
          const projectId = params.projectId ?? "";
          return run(Effect.gen(function* () {
            const input = yield* evaluate(() => decodeConnectDnsProvider(body)).pipe(Effect.mapError(invalidDns));
            return response(200, yield* integration(() => projectDns.connect(projectId, params.provider ?? "", input)));
          }), { actor: principal?.id, projectId, action: "dns.connect" });
        },
      },
      {
        id: "runtime.projects.domains.dns.disconnect", method: "DELETE", path: `${path}/dns/connections/:provider`, access: write, maxRequestBodyBytes: 0,
        spec: { operationId: "disconnectProjectDnsProvider", summary: "Disconnect a Project-level DNS provider", tags: ["projects"], responses: { 204: { description: "Disconnected" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          return run(integration(() => projectDns.disconnect(projectId, params.provider ?? "")).pipe(Effect.map(() => ({ status: 204, headers }))),
            { actor: principal?.id, projectId, action: "dns.disconnect" });
        },
      },
      {
        id: "runtime.projects.domains.dns.provider-zones", method: "GET", path: `${path}/dns/connections/:provider/zones`, access: write,
        spec: { operationId: "listProjectDnsProviderZones", summary: "List zones from this Project's connected DNS provider", tags: ["projects"], responses: { 200: { description: "Zones" } } },
        handler: ({ params, query }) => run(integration(() => projectDns.providerZones(params.projectId ?? "", params.provider ?? "", query.get("cursor") ?? undefined))
          .pipe(Effect.map((body) => response(200, body)))),
      },
      {
        id: "runtime.projects.domains.dns.zones", method: "GET", path: `${path}/dns/zones`,
        access: { authenticated: true, scope },
        spec: { operationId: "listProjectDnsZones", summary: "List DNS zones linked to this Project", tags: ["projects"], responses: { 200: { description: "Zones" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          if (!canRead(principal, projectId)) return response(403, { error: "Missing required permission", code: "forbidden" });
          return run(integration(() => projectDns.zones(projectId)).pipe(Effect.map((body) => response(200, body))));
        },
      },
      {
        id: "runtime.projects.domains.dns.adopt-zone", method: "PUT", path: `${path}/dns/zones/:apex`, access: write, ...dnsBodyOptions,
        spec: { operationId: "adoptProjectDnsZone", summary: "Link a DNS zone from this Project's connected DNS provider", tags: ["projects"], responses: { 200: { description: "Zone linked" } } },
        handler: ({ params, body, principal }) => {
          const projectId = params.projectId ?? "";
          return run(Effect.gen(function* () {
            const input = yield* evaluate(() => decodeAdoptProjectDnsZone(body)).pipe(Effect.mapError(invalidDns));
            return response(200, yield* integration(() => projectDns.adoptZone(projectId, params.apex ?? "", input)));
          }), { actor: principal?.id, projectId, action: "dns.adopt-zone" });
        },
      },
      {
        id: "runtime.projects.domains.dns.release-zone", method: "DELETE", path: `${path}/dns/zones/:apex`, access: write, maxRequestBodyBytes: 0,
        spec: { operationId: "releaseProjectDnsZone", summary: "Unlink a Project DNS zone", tags: ["projects"], responses: { 204: { description: "Unlinked" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          return run(integration(() => projectDns.releaseZone(projectId, params.apex ?? "")).pipe(Effect.map(() => ({ status: 204, headers }))),
            { actor: principal?.id, projectId, action: "dns.release-zone" });
        },
      },
      {
        id: "runtime.projects.domains.dns.records.list", method: "GET", path: `${path}/dns/zones/:apex/records`,
        access: { authenticated: true, scope },
        spec: { operationId: "listProjectDnsZoneRecords", summary: "List DNS records in a Project-linked zone", tags: ["projects"], responses: { 200: { description: "Records" } } },
        handler: ({ params, query, principal }) => {
          const projectId = params.projectId ?? "";
          if (!canRead(principal, projectId)) return response(403, { error: "Missing required permission", code: "forbidden" });
          return run(Effect.gen(function* () {
            const rawType = query.get("type")?.toUpperCase();
            if (rawType && !(DNS_RECORD_TYPES as readonly string[]).includes(rawType)) return yield* invalidDns();
            const page = yield* integration(() => projectDns.listZoneRecords(projectId, params.apex ?? "", {
              ...(query.get("name") ? { name: query.get("name")! } : {}),
              ...(rawType ? { type: rawType as DnsProviderRecordType } : {}),
              ...(query.get("cursor") ? { cursor: query.get("cursor")! } : {}),
            }));
            return response(200, page);
          }));
        },
      },
      {
        id: "runtime.projects.domains.dns.records.create", method: "POST", path: `${path}/dns/zones/:apex/records`, access: write, ...dnsBodyOptions,
        spec: { operationId: "createProjectDnsZoneRecord", summary: "Create a DNS record in a Project-linked zone", tags: ["projects"], responses: { 201: { description: "Created" } } },
        handler: ({ params, body, principal }) => {
          const projectId = params.projectId ?? "";
          return run(Effect.gen(function* () {
            const input = yield* evaluate(() => decodeZoneRecordInput(body)).pipe(Effect.mapError(invalidDns));
            const record = yield* integration(() => projectDns.createZoneRecord(projectId, params.apex ?? "", input));
            return response(201, { record });
          }), { actor: principal?.id, projectId, action: "dns.create-record" });
        },
      },
      {
        id: "runtime.projects.domains.dns.records.update", method: "PUT", path: `${path}/dns/zones/:apex/records/:recordId`, access: write, ...dnsBodyOptions,
        spec: { operationId: "updateProjectDnsZoneRecord", summary: "Update a DNS record in a Project-linked zone", tags: ["projects"], responses: { 200: { description: "Updated" } } },
        handler: ({ params, body, principal }) => {
          const projectId = params.projectId ?? "";
          return run(Effect.gen(function* () {
            const input = yield* evaluate(() => decodeZoneRecordInput(body)).pipe(Effect.mapError(invalidDns));
            const record = yield* integration(() => projectDns.updateZoneRecord(projectId, params.apex ?? "", params.recordId ?? "", input));
            return response(200, { record });
          }), { actor: principal?.id, projectId, action: "dns.update-record" });
        },
      },
      {
        id: "runtime.projects.domains.dns.records.delete", method: "DELETE", path: `${path}/dns/zones/:apex/records/:recordId`, access: write, maxRequestBodyBytes: 0,
        spec: { operationId: "deleteProjectDnsZoneRecord", summary: "Delete a DNS record from a Project-linked zone", tags: ["projects"], responses: { 204: { description: "Deleted" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          return run(integration(() => projectDns.deleteZoneRecord(projectId, params.apex ?? "", params.recordId ?? "")).pipe(Effect.map(() => ({ status: 204, headers }))),
            { actor: principal?.id, projectId, action: "dns.delete-record" });
        },
      },
      {
        id: "runtime.projects.domains.auto-publish-challenge", method: "POST", path: `${path}/:hostname/auto-publish-challenge`, access: write, maxRequestBodyBytes: 0,
        spec: { operationId: "autoPublishProjectDomainChallenge", summary: "Publish the pending DNS TXT challenge automatically using this Project's connected DNS provider", tags: ["projects"], responses: { 200: { description: "Challenge published" }, 404: { description: "Pending domain or matching zone not found" } } },
        handler: ({ params, principal }) => {
          const projectId = params.projectId ?? "";
          const hostname = normalizeProjectDomainHostname(params.hostname ?? "");
          return run(Effect.gen(function* () {
            if (!hostname) return yield* new ProjectDomainError({ code: "invalid_hostname", message: "Enter an exact public hostname." });
            const { domains } = yield* integration(() => controller.list(projectId));
            const entry = domains.find((d) => d.hostname === hostname);
            if (!entry || !entry.challenge) {
              return yield* new ProjectDomainError({ code: "domain_not_found", message: "No pending DNS challenge exists for this hostname." });
            }
            const published = yield* integration(() => projectDns.publishChallenge(projectId, hostname, entry.challenge!.name, entry.challenge!.value));
            if (!published.published) {
              return yield* new EdgeDnsError({ code: "dns_zone_not_found", message: `No linked Project DNS zone covers ${hostname}. Link a zone under Project DNS first.` });
            }
            return response(200, published);
          }), { actor: principal?.id, projectId, hostname, action: "dns.auto-publish-challenge" });
        },
      },
    ] satisfies readonly ZelavisServerRoute[]) : []),
  ];
}
