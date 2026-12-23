import type {
  ZelavisServerLifecycle,
  ZelavisServerPlugin,
} from "./lifecycle.js";
import type { ZelavisRequestAuthenticator } from "./authentication.js";

export type ZelavisHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type ZelavisMenuFixedActionScope =
  | "local"
  | "inherit"
  | "replace"
  | "clear";

export type ZelavisPrincipalType =
  | "anonymous"
  | "user"
  | "service"
  | "system";

export type ZelavisAccessScope =
  | {
      type: "system";
    }
  | {
      type: "project";
      projectId?: string;
      projectIdParam?: string;
    }
  | {
      type: "service";
      serviceName?: string;
      serviceNameParam?: string;
    };

export interface ZelavisPrincipalGrant {
  permission: string;
  /** Omitted/system scopes match runtime-wide routes; named scopes match only
   * the same explicit Project or service and never an unscoped route. */
  scope?: ZelavisAccessScope;
}

export interface ZelavisPrincipal {
  id: string;
  type: ZelavisPrincipalType;
  roles?: readonly string[];
  /** Runtime-wide authority, including scoped routes. Use grants for narrower authority. */
  permissions?: readonly string[];
  grants?: readonly ZelavisPrincipalGrant[];
  metadata?: Record<string, unknown>;
}

export interface ZelavisAccessRequirement {
  /**
   * Require a non-anonymous principal before role or permission checks run.
   */
  authenticated?: boolean;
  roles?: readonly string[];
  permissions?: readonly string[];
  scope?: ZelavisAccessScope;
}

export interface ZelavisAccessDecision {
  allowed: boolean;
  status?: 401 | 403;
  reason?: string;
}

export interface ZelavisAccessResolveContext<TService = unknown> {
  request: Request;
  platform?: unknown;
  resolvedRoute: ZelavisResolvedRoute<TService>;
  params: Record<string, string>;
}

export interface ZelavisAccessAuthorizeContext<TService = unknown>
  extends ZelavisAccessResolveContext<TService> {
  principal?: ZelavisPrincipal;
  requirement: ZelavisAccessRequirement;
}

export type ZelavisPrincipalResolver<TService = unknown> = (
  context: ZelavisAccessResolveContext<TService>,
) => ZelavisPrincipal | undefined | Promise<ZelavisPrincipal | undefined>;

export type ZelavisAuthorizer<TService = unknown> = (
  context: ZelavisAccessAuthorizeContext<TService>,
) =>
  | boolean
  | ZelavisAccessDecision
  | Promise<boolean | ZelavisAccessDecision>;

export interface ZelavisRouteContext<TService = unknown> {
  service: TService;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  headers: Record<string, string | undefined>;
  requestHeaders: Headers;
  request: Request;
  principal?: ZelavisPrincipal;
  platform?: unknown;
  /** What the runtime knows about the caller's network origin; never a value the caller chose. */
  client: { readonly address?: string };
}

export interface ZelavisRouteResponse {
  status?: number;
  body?: unknown;
  headers?: HeadersInit;
}

/**
 * Hosts a route is willing to serve. A string is treated as a single exact
 * hostname; an array as the set of acceptable hostnames; `"*"` (the default
 * when omitted) means host-agnostic.
 *
 * This is the route-level half of the (host, path) two-pass matching the
 * dispatcher does. It exists primarily for service `app` mounts that want
 * to bind to a tenant domain.
 */
export type ZelavisRouteHostMatcher = string | readonly string[];

/**
 * JSON Schema-compatible parameter descriptor used by the OpenAPI spec
 * generator to document path and query parameters.
 */
export interface ZelavisRouteParamSchema {
  type: "string" | "number" | "integer" | "boolean";
  required?: boolean;
  description?: string;
  enum?: readonly string[];
  default?: unknown;
  examples?: readonly unknown[];
}

/**
 * JSON Schema-compatible body descriptor for OpenAPI request/response bodies.
 */
export interface ZelavisRouteBodySchema {
  description?: string;
  required?: boolean;
  /** JSON Schema object or `$ref` reference. */
  schema: Record<string, unknown>;
}

/**
 * Per-status-code response descriptor for OpenAPI generation.
 */
export interface ZelavisRouteResponseSchema {
  description: string;
  schema?: Record<string, unknown>;
}

/**
 * Optional MCP-specific tool hints attached to a route specification.
 */
export interface ZelavisRouteMcpMetadata {
  /** Explicit MCP tool name override (`^[A-Za-z0-9_.-]{1,128}$`). */
  name?: string;
  /** Human-readable tool title hint. */
  title?: string;
  /** Hint: true when the tool does not mutate state. */
  readOnly?: boolean;
  /** Hint: true when the tool may perform destructive mutations. */
  destructive?: boolean;
  /** Hint: true when repeating the call with identical arguments has no extra side effect. */
  idempotent?: boolean;
  /** Hint: true when the tool interacts with external third-party systems. */
  openWorld?: boolean;
  /** Set true on browser redirects, static assets, or transport passthroughs that are not callable tools. */
  exclude?: boolean;
}

/**
 * Optional typed metadata attached to a route so the OpenAPI spec generator
 * and MCP tool generator can produce complete specifications without inspecting
 * handler internals.
 *
 * Routes without a `spec` field are still included with synthesized metadata.
 */
export interface ZelavisRouteSpec {
  /** Unique operation ID used as the SDK method and default MCP tool name, e.g. "insertDocument". */
  operationId: string;
  /** Short human-readable summary for docs and tool titles. */
  summary?: string;
  /** Longer operation description (Markdown) surfaced to SDK docs and LLM tool descriptions. */
  description?: string;
  /** Grouping tags, e.g. ["documents"]. */
  tags?: readonly string[];
  /** Path parameter schemas keyed by parameter name. */
  pathParams?: Record<string, ZelavisRouteParamSchema>;
  /** Query parameter schemas keyed by parameter name. */
  queryParams?: Record<string, ZelavisRouteParamSchema>;
  /** Request body schema. */
  requestBody?: ZelavisRouteBodySchema;
  /** Response schemas keyed by HTTP status code. */
  responses?: Record<number, ZelavisRouteResponseSchema>;
  /** Optional MCP tool annotations and visibility overrides. */
  mcp?: ZelavisRouteMcpMetadata;
}

export interface ZelavisServerRoute<TService = unknown> {
  id: string;
  method: ZelavisHttpMethod;
  path: string;
  /**
   * Restrict this route to specific hostnames. Omit (or pass `"*"`) for
   * host-agnostic routes — the dispatcher will match regardless of host.
   */
  host?: ZelavisRouteHostMatcher;
  access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[];
  meta?: Record<string, unknown>;
  /** Maximum request bytes after access checks, before body parsing. */
  maxRequestBodyBytes?: number;
  /** Leave request body unparsed as raw bytes for protocol transports such as MCP JSON-RPC. */
  rawRequestBody?: boolean;
  /** Machine-readable code for invalid JSON before the handler is reached. */
  invalidJsonBodyCode?: string;
  /** Typed schema metadata for OpenAPI generation and SDK codegen. */
  spec?: ZelavisRouteSpec;
  handler: (
    context: ZelavisRouteContext<TService>,
  ) => Promise<ZelavisRouteResponse> | ZelavisRouteResponse;
}

export interface ZelavisRuntimeServiceMenuDefinition {
  title: string;
  path?: string;
  pageLabel?: string;
  panelLabel?: string;
  search?: Record<string, string | undefined>;
  /**
   * Sort order for sibling menu items on the same dashboard surface.
   * Lower numbers appear first; omitted values keep their default placement.
   */
  order?: number;
  /**
   * Render this item in the panel's fixed action area instead of the normal
   * scrollable menu list. Use for primary actions such as "Add Function".
   */
  fixed?: boolean;
  /**
   * Sort order for fixed actions. Lower numbers appear first; items with the
   * same order fall back to title sorting in the dashboard.
   */
  fixedOrder?: number;
  /**
   * Controls which fixed actions are visible when this item opens a nested
   * sidebar panel. The default is "local": only fixed actions declared inside
   * the opened panel are shown. "inherit" combines the parent panel's visible
   * fixed actions with the opened panel's local fixed actions. "replace" uses
   * only the opened panel's local fixed actions as an explicit boundary. "clear"
   * hides inherited and local fixed actions for the opened panel.
   */
  fixedActionScope?: ZelavisMenuFixedActionScope;
  sectionLabel?: string;
  disabled?: boolean;
  access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[];
  /**
   * Dashboard area where this menu should render.
   *
   * - platform: global `/zelavis` owner/operator shell
   * - root: first slide of a Zelavis-native project dashboard
   * - core: Backend slide of a Zelavis-native project dashboard
   * - extensions: Extensions slide of a Zelavis-native project dashboard
   * - settings: Settings slide of a Zelavis-native project dashboard
   */
  surface?: "platform" | "root" | "core" | "extensions" | "settings";
  dynamicItems?: {
    path: string;
    emptyTitle?: string;
    emptyPath?: string;
    emptySearch?: Record<string, string | undefined>;
  };
  items?: readonly ZelavisRuntimeServiceMenuDefinition[];
}

export interface ZelavisRuntimeServiceDynamicMenuResponse {
  items: readonly ZelavisRuntimeServiceMenuDefinition[];
}

export interface ZelavisRuntimeService<TService = unknown> {
  name: string;
  /** Public plugin API namespace, owned by the package manifest. */
  namespace?: string;
  /** Host operations the manifest allows this plugin to name (see `ZelavisServiceHostOperations`). */
  hostOperations?: readonly string[];
  kind?: string;
  basePath?: string;
  /**
   * Root directory of the package on the local filesystem, if backed by one.
   * When present, static service page assets can be resolved directly from disk.
   */
  packageDir?: string;
  /**
   * Versioned HTTP routes. Optional: provider plugins register through a
   * domain contract and mount no routes of their own.
   */
  api?: Record<string, readonly ZelavisServerRoute<TService>[]>;
  service: TService;
  menu?: ZelavisRuntimeServiceMenuDefinition;
  menus?: readonly ZelavisRuntimeServiceMenuDefinition[];
  /** Native-Web authentication mechanisms contributed by this service. */
  authenticators?: readonly ZelavisRequestAuthenticator[];
}

/**
 * A route-owning runtime component.
 *
 * Endpoint groups are deliberately smaller than services. They carry only the
 * information the HTTP runtime needs to dispatch a request and therefore
 * cannot accidentally become package, Marketplace, trust, or dashboard
 * identities. Native subsystems construct these directly; loaded packages are
 * adapted to them by the runtime composition boundary.
 */
export interface ZelavisEndpointGroup<TContext = unknown> {
  id: string;
  basePath?: string;
  api?: Record<string, readonly ZelavisServerRoute<TContext>[]>;
  context: TContext;
  authenticators?: readonly ZelavisRequestAuthenticator[];
  origin:
    | { type: "subsystem"; subsystem: string }
    | { type: "service"; serviceName: string }
    | { type: "frontend"; serviceName: string }
    | { type: "infrastructure"; component: string };
}

export type ZelavisEndpointGroupInput<TContext = unknown> =
  | ZelavisEndpointGroup<TContext>
  | Promise<ZelavisEndpointGroup<TContext>>;

export function endpointGroupFromService<TService>(
  service: ZelavisRuntimeService<TService>,
): ZelavisEndpointGroup<TService> {
  return {
    id: service.name,
    basePath: service.basePath,
    api: service.api,
    context: service.service,
    authenticators: service.authenticators,
    origin: { type: "service", serviceName: service.name },
  };
}

export type ZelavisRuntimeServiceInput<TService = unknown> =
  | ZelavisRuntimeService<TService>
  | Promise<ZelavisRuntimeService<TService>>;

export type ZelavisAnyRuntimeServiceInput =
  | ZelavisRuntimeService<any>
  | Promise<ZelavisRuntimeService<any>>;

export interface ZelavisResolvedRoute<TService = unknown> {
  endpointGroup: ZelavisEndpointGroup<TService>;
  route: ZelavisServerRoute<TService>;
  fullPath: string;
}

export interface ZelavisServerErrorContext<TService = unknown> {
  error: unknown;
  request: Request;
  executionContext?: ZelavisServerExecutionContext;
  resolvedRoute: ZelavisResolvedRoute<TService>;
  /**
   * Identifier shared with the generic client response for this failure, so a
   * structured log line can be joined to what the caller actually saw.
   */
  correlationId?: string;
}

export type ZelavisServerErrorHandler<TService = unknown> = (
  context: ZelavisServerErrorContext<TService>,
) => ZelavisRouteResponse | Promise<ZelavisRouteResponse>;

export interface ZelavisServerMountOptions<TService = unknown> {
  prefix?: string;
  version?: string;
  servicePrefixes?: Record<string, string>;
  pathOverrides?: Record<string, string>;
  resolvePrincipal?: ZelavisPrincipalResolver<TService>;
  authorize?: ZelavisAuthorizer<TService>;
  onError?: ZelavisServerErrorHandler<TService>;
}

export interface ZelavisServerExecutionContext {
  principal?: ZelavisPrincipal;
  platform?: unknown;
}

export interface ZelavisServerDispatchResult<TService = unknown> {
  matched: boolean;
  response: Response;
  resolvedRoute?: ZelavisResolvedRoute<TService>;
}

export type ZelavisServerDispatchHandler<TService = unknown> = (
  request: Request,
  context?: ZelavisServerExecutionContext,
) => Promise<ZelavisServerDispatchResult<TService>>;

export type ZelavisServerFetchHandler<TService = unknown> = (
  request: Request,
  context?: ZelavisServerExecutionContext,
) => Promise<Response>;

export interface ZelavisPlainRequest {
  url: string;
  method?: string;
  headers?: HeadersInit;
  body?: unknown;
  baseUrl?: string;
  request?: Request;
  principal?: ZelavisPrincipal;
  platform?: unknown;
  /** Aborted when the caller goes away, so handlers can stop early. */
  signal?: AbortSignal;
}

export interface ZelavisPlainResponse<TService = unknown> {
  matched: boolean;
  status: number;
  headers: Record<string, string>;
  headerEntries: readonly [string, string][];
  responseHeaders: Headers;
  body: unknown;
  response: Response;
  resolvedRoute?: ZelavisResolvedRoute<TService>;
}

export type ZelavisServerPlainHandler<TService = unknown> = (
  request: ZelavisPlainRequest,
) => Promise<ZelavisPlainResponse<TService>>;

export interface ZelavisServerOptions<
  TService = unknown,
> extends ZelavisServerMountOptions<TService> {
  /** Loadable package services exposed by this runtime. */
  services?: readonly ZelavisAnyRuntimeServiceInput[];
  /** Native and package-backed HTTP/authentication mounts. */
  endpointGroups?: readonly ZelavisEndpointGroupInput<any>[];
  /** Lock runtime and provider behavior to a YYYY-MM-DD compatibility date. */
  compatibilityDate?: string;
  /** Explicit startup plugins. Filesystem scanning belongs in optional tooling. */
  plugins?: readonly ZelavisServerPlugin<TService>[];
}

export interface ZelavisServerRuntime<TService = unknown> {
  services: Record<string, ZelavisRuntimeService<any>>;
  endpointGroups: Record<string, ZelavisEndpointGroup<any>>;
  routes: readonly ZelavisResolvedRoute<TService>[];
  compatibilityDate?: string;
  hooks: ZelavisServerLifecycle<TService>;
  dispatch: ZelavisServerDispatchHandler<TService>;
  fetch: ZelavisServerFetchHandler<TService>;
  plain: ZelavisServerPlainHandler<TService>;
  close(): Promise<void>;
}
