import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import { Schema } from "effect";
import type { ServerRequestContext } from "fuzor/server";
import { API_PREFIX } from "./mount.ts";
import { canAccess, projectDomainAccess } from "./navigation-menu.ts";
import { activeProjectDomainUrl, DOMAIN_ISSUES, DOMAIN_LABELS, DomainSchema } from "./project-domains-model.ts";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const decodeInventory = Schema.decodeUnknownEffect(Schema.Struct({ domains: Schema.Array(DomainSchema) }));
const decodeZones = Schema.decodeUnknownEffect(Schema.Struct({
  zones: Schema.Array(Schema.Struct({ apex: Schema.String, defaultForProjects: Schema.optionalKey(Schema.Boolean) })),
  defaultZoneApex: Schema.optionalKey(Schema.String),
}));

export interface DomainCardRow {
  readonly hostname: string;
  readonly state: string;
  readonly stateLabel: string;
  readonly modeLabel: string;
  readonly tlsMode: string;
  readonly dns: string;
  readonly revision: number;
  readonly hasIssue: boolean;
  readonly issueText: string;
  readonly hasChallenge: boolean;
  readonly challengeName: string;
  readonly challengeValue: string;
  readonly challengeExpiresLabel: string;
  readonly challengeExpired: boolean;
  readonly hasPublicUrl: boolean;
  readonly publicUrl: string;
  readonly canVerify: boolean;
  readonly verifyLabel: string;
  readonly canRemove: boolean;
  readonly removeLabel: string;
}

export type ProjectDomainsWorkspaceProps = {
  readonly allowed: boolean;
  readonly denied: boolean;
  readonly manage: boolean;
  readonly hasHostedZones: boolean;
  readonly isEmpty: boolean;
  readonly domains: readonly DomainCardRow[];
  readonly workspaceJson: string;
};

/**
 * Reads one Project's Domains workspace on the server with the caller's own session.
 * All authentication and authorization remain enforced by Zelavis itself.
 */
export const readProjectDomainsWorkspace = (context: Pick<ServerRequestContext, "request" | "url" | "params" | "signal">): Promise<ProjectDomainsWorkspaceProps> => Effect.runPromise(Effect.gen(function* () {
  const signal = context.signal;
  const platform = (globalThis as { __zelavisDashboardPlatform?: { fetch(request: Request): Promise<Response> } }).__zelavisDashboardPlatform;
  const origin = platform ? new URL(context.request.url).origin : new URL(process.env.ZELAVIS_DEV_SERVER ?? "http://127.0.0.1:3000").origin;
  const send = (url: URL, init: RequestInit) => platform ? platform.fetch(new Request(url, init)) : fetch(url, init);
  let requiresLogin = false;
  const projectId = context.params.projectId;
  const read = Effect.fn("new-ui.server.domains.read")(function*(path: string) {
    if (!path.startsWith(API_PREFIX) || path.includes("..")) throw new Error("Invalid dashboard API mount");
    const response = yield* Effect.tryPromise({ try: operationSignal => send(new URL(path, origin), { signal: AbortSignal.any([signal, operationSignal]), method: "GET", redirect: "error", headers: {
      accept: "application/json", origin,
      ...(context.request.headers.get("cookie") ? { cookie: context.request.headers.get("cookie")! } : {}),
      ...(context.request.headers.get("authorization") ? { authorization: context.request.headers.get("authorization")! } : {}),
    } }), catch: error => error });
    if (!response.ok) {
      requiresLogin ||= response.status === 401;
      // A failure rather than a throw, so that optional reads can go on without their answer.
      return yield* Effect.fail(new Error(response.status === 401 ? "Sign in to manage domains for this Project." : `Domains request failed (${response.status}).`));
    }
    if (!response.body) return yield* Effect.fail(new Error("Domains response has no body"));
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => response.body!.getReader()),
      reader => Effect.gen(function* () {
        const decoder = new TextDecoder(); let text = "", bytes = 0;
        while (true) {
          const part = yield* Effect.tryPromise({ try: () => reader.read(), catch: error => error });
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 2 * 1024 * 1024) return yield* Effect.fail(new Error("Domains response exceeds the size limit"));
          text += decoder.decode(part.value, { stream: true });
        }
        text += decoder.decode();
        return yield* Effect.try({ try: () => JSON.parse(text) as unknown, catch: error => error });
      }),
      reader => Effect.tryPromise({ try: () => reader.cancel(), catch: error => error }).pipe(Effect.catch(() => Effect.void), Effect.ensuring(Effect.sync(() => reader.releaseLock())))
    );
  });

  return yield* Effect.gen(function* () {
    const control = object(yield* read(`${API_PREFIX}v1/runtime/config`));
    const base = String(object(control.api).basePath);
    const access = yield* read(`${base}/runtime/access`);
    if (!projectId) throw new Error("A domains view requires a project ID");
    const projects: Record<string, unknown>[] = array(object(yield* read(`${base}/runtime/projects`)).projects).map(value => {
      const project = object(value);
      return { ...project, status: object(project.runtime).status };
    });
    const project = projects.find(entry => entry.id === projectId);
    if (!project) {
      return {
        allowed: false, denied: false, manage: false, hasHostedZones: false, isEmpty: false, domains: [],
        workspaceJson: JSON.stringify({ missing: true, projectId, navigation: { access } }),
      } satisfies ProjectDomainsWorkspaceProps;
    }
    let scoped: Record<string, unknown> | undefined;
    if (project.status === "running") {
      const proxy = `${base}/runtime/projects/${encodeURIComponent(projectId)}/proxy`;
      scoped = yield* read(`${proxy}${API_PREFIX}v1/runtime/config`).pipe(
        Effect.map(raw => {
          const runtime = object(raw);
          const projectBase = String(object(runtime.api).basePath ?? "");
          return projectBase.startsWith(API_PREFIX) ? { ...runtime, api: { basePath: proxy + projectBase } } : undefined;
        }),
        Effect.catch(() => Effect.succeed(undefined))
      );
    }
    const allowed = canAccess(access as never, projectDomainAccess(projectId));
    const manage = canAccess(access as never, projectDomainAccess(projectId, true));
    const apiPath = `${base}/runtime/projects/${encodeURIComponent(projectId)}/domains`;
    if (!allowed) {
      return {
        allowed: false, denied: true, manage: false, hasHostedZones: false, isEmpty: false, domains: [],
        workspaceJson: JSON.stringify({ projectId, apiPath, allowed: false, manage: false, hostedZones: [], domains: [], navigation: { project, runtime: scoped, access } }),
      } satisfies ProjectDomainsWorkspaceProps;
    }
    const inventory = yield* read(apiPath).pipe(Effect.flatMap(decodeInventory));
    const hostedResult = manage ? yield* read(`${apiPath}/hosted-zones`).pipe(
      Effect.flatMap(decodeZones),
      Effect.catch(() => Effect.succeed({ zones: [] as { apex: string }[], defaultZoneApex: undefined as string | undefined }))
    ) : { zones: [] as { apex: string }[], defaultZoneApex: undefined as string | undefined };
    const hostedZones = hostedResult.zones.map(zone => zone.apex);
    const defaultZoneApex = hostedResult.defaultZoneApex;
    const now = Date.now();
    const domains: DomainCardRow[] = inventory.domains.map(domain => {
      const expiry = domain.challenge ? new Date(domain.challenge.expiresAt) : undefined;
      const expired = expiry !== undefined && expiry.getTime() <= now;
      const activeUrl = activeProjectDomainUrl(domain);
      return {
        hostname: domain.hostname,
        state: domain.state,
        stateLabel: DOMAIN_LABELS[domain.state],
        modeLabel: domain.defaultSubdomain
          ? "Default subdomain · Zelavis-managed HTTPS"
          : domain.dns === "automatic"
            ? "Hosted subdomain · Zelavis-managed HTTPS"
            : domain.tlsMode === "external"
              ? "External TLS"
              : "Zelavis-managed HTTPS",
        tlsMode: domain.tlsMode,
        dns: domain.dns,
        revision: domain.revision,
        hasIssue: Boolean(domain.issue),
        issueText: domain.issue ? DOMAIN_ISSUES[domain.issue] : "",
        hasChallenge: Boolean(domain.challenge && expiry),
        challengeName: domain.challenge?.name ?? "",
        challengeValue: domain.challenge?.value ?? "",
        challengeExpiresLabel: expiry ? `Expires ${expiry.toLocaleString()}` : "",
        challengeExpired: expired,
        hasPublicUrl: Boolean(activeUrl),
        publicUrl: activeUrl ?? "",
        canVerify: manage && domain.state !== "active" && domain.state !== "removing",
        verifyLabel: expired ? "Renew challenge" : domain.state === "pending_dns" ? "Verify DNS" : "Retry activation",
        canRemove: manage,
        removeLabel: domain.state === "removing" ? "Retry removal" : "Remove domain",
      };
    });
    return {
      allowed: true, denied: false, manage, hasHostedZones: hostedZones.length > 0, isEmpty: domains.length === 0, domains,
      workspaceJson: JSON.stringify({ projectId, apiPath, allowed: true, manage, hostedZones, defaultZoneApex, domains, navigation: { project, runtime: scoped, access } }),
    } satisfies ProjectDomainsWorkspaceProps;
  }).pipe(Effect.catchCause(cause => {
    const error = Cause.squash(cause);
    if (signal.aborted) return Effect.fail(error);
    return Effect.succeed({
      allowed: false, denied: false, manage: false, hasHostedZones: false, isEmpty: false, domains: [],
      workspaceJson: JSON.stringify({ signin: requiresLogin, error: error instanceof Error ? error.message : "The Project domain inventory could not be read." }),
    } satisfies ProjectDomainsWorkspaceProps);
  }));
}).pipe(Effect.timeout("30 seconds")), { signal: context.signal });
