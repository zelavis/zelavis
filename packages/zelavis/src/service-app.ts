import { trimEnds, trimTrailing } from "./core/trim.js";
import { Effect } from "effect";
import { present, integrationValue, type IntegrationFailure } from "./core/runtime/effect-boundary.js";
/**
 * Synthesize asset-serving routes from a service's `app` field.
 *
 * Services that declare an `app` are turned into a separate
 * `ZelavisRuntimeService` whose routes serve static bundle bytes via a
 * `BundleStore`. This keeps the request dispatcher itself unchanged:
 * everything still flows through the same route table; "static file" is
 * just a handler that happens to read from a bundle store and apply
 * SPA-fallback or MPA-filesystem semantics.
 *
 * Why a separate synthesized service and not in-place mutation of the
 * service's own service entry: service definitions are frozen, app-routes
 * are distinct in lifecycle (purely host-side, no service-state), and we
 * want them to appear as their own debuggable mount in the routes table.
 */

import type { BundleScope, BundleStore } from "./bundle-store.js";
import {
  listAuthorizedHostsForService,
  type DomainBindingStore,
} from "./domain-binding.js";
import type {
  ZelavisServiceAppDefinition,
  ZelavisServiceAppShellDefinition,
} from "./service.js";
import type {
  ZelavisRouteResponse,
  ZelavisServerRoute,
  ZelavisRuntimeService,
} from "./core/index.js";

const DEFAULT_BUNDLE = "dist";
const DEFAULT_INDEX_HTML = "index.html";
const DEFAULT_MOUNT = "/";

function servicePathSegment(serviceName: string): string {
  return encodeURIComponent(serviceName);
}

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

function guessContentType(path: string): string {
  const lastDot = path.lastIndexOf(".");
  if (lastDot < 0) {
    return "application/octet-stream";
  }
  const ext = path.slice(lastDot).toLowerCase();
  return CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
}

/**
 * Strip the mount prefix from the requested pathname to produce the
 * bundle-relative path. Returns the empty string for the mount root, so
 * callers know to serve `indexHtml`.
 */
function stripMount(mount: string, pathname: string): string | undefined {
  if (mount === "/" || mount === "") {
    return pathname.replace(/^\/+/, "");
  }
  if (pathname === mount) {
    return "";
  }
  const withSlash = mount.endsWith("/") ? mount : `${mount}/`;
  if (!pathname.startsWith(withSlash)) {
    return undefined;
  }
  return pathname.slice(withSlash.length);
}

interface AppHandlerOptions {
  bundleStore: BundleStore;
  scope: BundleScope;
  mount: string;
  /**
   * Rewrites a bundle asset's own references for the mount it is served from.
   * Absent when the bundle declares no asset base, which is the right answer
   * for one using relative references or built for its mount.
   */
  rewriteAssets?: (body: Uint8Array, contentType: string) => Uint8Array;
  indexHtml: string;
  mode: "spa" | "mpa";
  /**
   * When set, the synthesized handler calls `shell.render` for index
   * requests and SPA-fallback misses instead of reading `indexHtml` from
   * the bundle. Apps can use this to inject runtime config into their
   * HTML shell.
   */
  shell?: ZelavisServiceAppShellDefinition;
  /**
   * When set, the synthesized handler short-circuits every request
   * under the mount with a 307 redirect to `devUrl + relativePath +
   * querystring`. Used during local development so edits to the SPA's
   * own dev server (Vite/RR/Next) show up without rebuilding the
   * embedded bundle on every save.
   *
   * Redirect (not server-side proxy) is the right primitive: the browser
   * connects directly to the dev server, so its HMR socket, source-map
   * mapping, and dev-only headers all work as the framework expects.
   */
  devUrl?: string;
  /**
   * Mount-relative prefixes that should not redirect to `devUrl`. These paths
   * fall through to normal runtime handling so reserved API namespaces stay
   * reachable while a dashboard or app shell is served from a dev server.
   */
  devUrlExcludePaths?: readonly string[];
  /**
   * Optional override resolved when the route handler executes; lets
   * higher-level code (tenant context, dev-mode toggle) influence the
   * scope at request time without re-synthesizing routes.
   */
  resolveScope?: (request: Request) => BundleScope | undefined;
}

/**
 * Build a 307 redirect from a mount-relative path + querystring to a
 * configured dev-server URL.
 *
 * The dev URL may itself contain a path (e.g.
 * `http://localhost:3001/zelavis`). We append the relative path with a
 * single slash separator and preserve the querystring verbatim.
 *
 * For the mount root (`relativePath === ""`), we still produce a
 * trailing slash on the target so the dev server's own routing sees
 * the directory form. Some dev servers (Vite history fallback) depend
 * on this.
 */
function buildDevRedirect(
  devUrl: string,
  relativePath: string,
  search: string,
) {
  const normalizedDevUrl = trimTrailing(devUrl, "/");
  const normalizedPath = relativePath.replace(/^\/+/, "");
  const targetPath = normalizedPath ? `/${normalizedPath}` : "/";
  return {
    status: 307 as const,
    headers: {
      location: `${normalizedDevUrl}${targetPath}${search}`,
      "cache-control": "no-cache",
    },
  };
}

function normalizeDevExcludePath(path: string): string {
  return trimEnds(path, "/");
}

function isDevRedirectExcluded(
  relativePath: string,
  excludePaths: readonly string[] | undefined,
): boolean {
  if (!excludePaths || excludePaths.length === 0) {
    return false;
  }

  const normalizedPath = normalizeDevExcludePath(relativePath);
  return excludePaths.some((path) => {
    const normalizedExclude = normalizeDevExcludePath(path);
    return (
      normalizedExclude.length > 0 &&
      (normalizedPath === normalizedExclude ||
        normalizedPath.startsWith(`${normalizedExclude}/`))
    );
  });
}

/**
 * Default content-type / cache-control applied when shell.render returns
 * a `string` body without explicit headers. Renderers that need to send
 * different headers (e.g. an error page, a redirect) can supply their
 * own `headers` and the synthesizer respects them verbatim.
 */
const DEFAULT_SHELL_CONTENT_TYPE = "text/html; charset=utf-8";
const DEFAULT_SHELL_CACHE_CONTROL = "no-cache";

function renderShell(
  shell: ZelavisServiceAppShellDefinition,
  request: Request,
  relativePath: string,
): Promise<ZelavisRouteResponse> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisRouteResponse, IntegrationFailure> {
  const result = (yield* integrationValue(shell.render({ request, path: relativePath })));
  const status = result.status ?? 200;
  const headers =
    result.headers ??
    ({
      "content-type": DEFAULT_SHELL_CONTENT_TYPE,
      "cache-control": DEFAULT_SHELL_CACHE_CONTROL,
    } as Record<string, string>);
  return { status, headers, body: result.body };
}));
  }

/** Text assets whose contents can carry references to other assets. */
const REWRITABLE_CONTENT = /^(?:text\/|application\/(?:javascript|json))/;

/**
 * Rewrites a bundle's own asset references for the path it is mounted at.
 *
 * A static frontend is built against a fixed base — Vite's `base`, and `/` by
 * default — so its HTML and JavaScript reference `/assets/...` absolutely. An
 * installation's root path is a runtime setting, so the same bundle has to work
 * at `/zelavis`, at `/`, or anywhere else without being rebuilt.
 *
 * Only the declared asset base is rewritten, and only where it appears as the
 * start of a quoted string. Rewriting every absolute path would also rewrite a
 * link to an API route, which is not the bundle's to move; a bundle that
 * references absolute paths outside its asset base has to be built for its
 * mount.
 */
export function rewriteBundleAssetBase(
  body: Uint8Array,
  contentType: string,
  assetBase: string,
  mount: string,
): Uint8Array {
  if (!REWRITABLE_CONTENT.test(contentType)) return body;

  const normalizedMount = mount === "/" ? "" : trimTrailing(mount, "/");
  if (!normalizedMount) return body;

  const base = assetBase.startsWith("/") ? assetBase : `/${assetBase}`;
  const source = new TextDecoder().decode(body);
  // Anchored to an opening quote or `(` so a path that merely contains the
  // base — a sourcemap comment, a string built at runtime — is left alone.
  // The `(` is for CSS: `url(/assets/font.woff2)` carries no quotes, so a
  // quote-only anchor left every font and background image pointing at the
  // server root, which 404s on any installation not mounted there.
  const pattern = new RegExp(
    `(["'\`(])${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
    "g",
  );

  return new TextEncoder().encode(
    source.replace(pattern, (_match, quote: string) => `${quote}${normalizedMount}${base}`),
  );
}

/**
 * Tells the served page which path it is mounted at.
 *
 * Rewriting moves references that appear in the markup. It cannot tell a
 * client-side router where it lives, because that is a value the bundle reads
 * at boot rather than a path sitting in an attribute — which is why a bundle
 * had to be built for a fixed mount, and why a frontend could be supplied but
 * not installed anywhere else.
 *
 * The script goes first inside `<head>` so the value exists before anything
 * else on the page runs. The Platform knows nothing about what reads it.
 */
export function injectFrontendBasePath(
  body: Uint8Array,
  contentType: string,
  globalName: string,
  mount: string,
): Uint8Array {
  if (!/^text\/html\b/i.test(contentType)) return body;

  const source = new TextDecoder().decode(body);
  const normalizedMount = mount === "/" ? "/" : `/${trimEnds(mount, "/")}`;
  // `<` is escaped as well as JSON-encoded. JSON.stringify does not touch it,
  // and the HTML parser ends a script element at the first `</script>` even
  // inside a string literal — so a mount containing one would close the
  // element and let whatever followed run as markup.
  const encodeForScript = (value: string) =>
    JSON.stringify(value).replaceAll("<", "\\u003c");
  const script = `<script>window[${encodeForScript(
    globalName,
  )}]=${encodeForScript(normalizedMount)};</script>`;

  const headMatch = /<head\b[^>]*>/i.exec(source);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return new TextEncoder().encode(
      `${source.slice(0, at)}${script}${source.slice(at)}`,
    );
  }

  // A fragment with no <head> still gets the value, before anything else.
  return new TextEncoder().encode(`${script}${source}`);
}

function buildResponse(
  body: Uint8Array,
  contentType: string,
  cacheControl?: string,
  status = 200,
  rewrite?: (body: Uint8Array, contentType: string) => Uint8Array,
): ZelavisRouteResponse {
  if (rewrite) {
    body = rewrite(body, contentType);
  }

  const headers: Record<string, string> = { "content-type": contentType };
  if (cacheControl) {
    headers["cache-control"] = cacheControl;
  }
  return { status, headers, body };
}

function readWithFallback(
  store: BundleStore,
  scope: BundleScope,
  candidates: readonly string[],
) {
    return present(Effect.gen(function* () {
  for (const candidate of candidates) {
    const asset = (yield* integrationValue(store.read(scope, candidate)));
    if (asset) {
      return { asset, resolvedPath: candidate };
    }
  }
  return undefined;
}));
  }

function createAppAssetHandler(options: AppHandlerOptions) {
  const {
    bundleStore,
    scope: defaultScope,
    mount,
    rewriteAssets,
    indexHtml,
    mode,
    shell,
    devUrl,
    devUrlExcludePaths,
  } = options;

  return (context: {
    request: Request;
    params: Record<string, string>;
  }) => present(Effect.gen(function* () {
    const { request, params } = context;
    const scope = options.resolveScope?.(request) ?? defaultScope;
    // Resolve the mount-relative path. Three cases:
    //
    //  - `*path` route via the dispatcher → `params.path` is set and
    //    already mount-relative, regardless of any higher-level
    //    dispatcher prefix.
    //  - index route via the dispatcher → no `*path` param, but the
    //    handler is mounted at the index by construction. The request
    //    is the mount root; relativePath is "".
    //  - direct handler invocation outside the dispatcher (e.g. in
    //    tests, or unit-level handler calls) → no params at all. Fall
    //    back to URL-based mount stripping, which only knows about the
    //    synthesized mount and may produce a wrong answer if the host
    //    stacked extra prefixes on top.
    const relativePath =
      typeof params?.path === "string"
        ? params.path
        : params !== undefined && Object.keys(params).length === 0
          ? ""
          : (stripMount(mount, new URL(request.url).pathname) ?? "");
    if (relativePath === undefined) {
      // Defensive: this handler is only mounted under the mount prefix, so
      // a non-match here would be a routing bug. Surface a 404 rather than
      // serving the app shell from an unrelated URL.
      return { status: 404, body: "Not found" };
    }

    // Dev-server short-circuit: when `devUrl` is set, every request
    // under the mount becomes a 307 redirect to the dev server. Bundle
    // store, shell renderer, and MPA resolution all sit out — the
    // browser talks to Vite/RR/Next directly so HMR works.
    if (devUrl && !isDevRedirectExcluded(relativePath, devUrlExcludePaths)) {
      const url = new URL(request.url);
      return (yield* integrationValue(buildDevRedirect(devUrl, relativePath, url.search)));
    }

    if (mode === "spa") {
      // Root request: shell.render takes precedence over a static
      // `indexHtml` so services can inject runtime config.
      if (relativePath === "") {
        if (shell) {
          return (yield* integrationValue(renderShell(shell, request, relativePath)));
        }
        const indexHit = (yield* integrationValue(bundleStore.read(scope, indexHtml)));
        if (!indexHit) {
          return { status: 404, body: "Not found" };
        }
        return (yield* integrationValue(buildResponse(
          indexHit.body,
          indexHit.contentType ?? guessContentType(indexHtml),
          indexHit.cacheControl,
          200,
          rewriteAssets,
        )));
      }

      // Sub-path: try the exact asset, then SPA-fallback to either the
      // shell renderer or the static index document.
      const exactHit = (yield* integrationValue(bundleStore.read(scope, relativePath)));
      if (exactHit) {
        return (yield* integrationValue(buildResponse(
          exactHit.body,
          exactHit.contentType ?? guessContentType(relativePath),
          exactHit.cacheControl,
          200,
          rewriteAssets,
        )));
      }
      if (shell) {
        return (yield* integrationValue(renderShell(shell, request, relativePath)));
      }
      const fallbackHit = (yield* integrationValue(bundleStore.read(scope, indexHtml)));
      if (!fallbackHit) {
        return { status: 404, body: "Not found" };
      }
      return (yield* integrationValue(buildResponse(
        fallbackHit.body,
        fallbackHit.contentType ?? guessContentType(indexHtml),
        fallbackHit.cacheControl,
        200,
        rewriteAssets,
      )));
    }

    // MPA mode: filesystem-style resolution. Try the exact path, then
    // `<path>.html`, then `<path>/index.html`. No SPA fallback, but if a
    // shell renderer is configured it gets a chance to handle the root.
    if (relativePath === "" && shell) {
      return (yield* integrationValue(renderShell(shell, request, relativePath)));
    }
    const candidates: string[] = [];
    if (relativePath === "") {
      candidates.push(indexHtml);
    } else {
      candidates.push(relativePath);
      if (!relativePath.endsWith(".html")) {
        candidates.push(`${relativePath}.html`);
        candidates.push(
          `${trimTrailing(relativePath, "/")}/${indexHtml}`,
        );
      }
    }
    const hit = (yield* integrationValue(readWithFallback(bundleStore, scope, candidates)));
    if (!hit) {
      return { status: 404, body: "Not found" };
    }
    const contentType =
      hit.asset.contentType ?? guessContentType(hit.resolvedPath);
    return (yield* integrationValue(buildResponse(
      hit.asset.body,
      contentType,
      hit.asset.cacheControl,
      200,
      rewriteAssets,
    )));
  }));
}

export interface SynthesizeServiceAppOptions {
  /**
   * The service whose `app` field should be turned into a service. If the
   * service has no `app`, returns `undefined`.
   */
  service: Readonly<
    ZelavisRuntimeService<unknown> & {
      scope?: string;
      app?: ZelavisServiceAppDefinition;
    }
  >;
  /** Bundle store the synthesized handlers will read from. */
  bundleStore: BundleStore;
  /**
   * Project this service belongs to. Optional — undefined is treated as
   * system scope by the default `SharedBundleStore`.
   */
  projectId?: string;
  /**
   * Override the effective mount path after scope-based rewriting. The
   * caller (`activateServiceRegistry`) supplies this for extension-scoped
   * services, which are forced under `/apps/<service-name>` regardless of
   * what their definition claims.
   */
  effectiveMount?: string;
  /**
   * Domain bindings store. When set, extension-scoped service apps can be
   * host-bound to verified bindings owned by their project or by the
   * service itself. Concrete hostnames are runtime activation state, not
   * service metadata.
   */
  domainBindings?: DomainBindingStore;
}

/**
 * Produce a `ZelavisRuntimeService` that serves the service's app bundle, or
 * `undefined` if the service doesn't declare an `app`.
 *
 * Async because the domain-binding store lookups it does for
 * extension services may be I/O-bound (KV / blob backends).
 */
export function synthesizeServiceAppService(
  options: SynthesizeServiceAppOptions,
): Promise<ZelavisRuntimeService | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<ZelavisRuntimeService | undefined, IntegrationFailure> {
  const { service, bundleStore, projectId, effectiveMount, domainBindings } =
    options;
  const app = service.app;
  if (!app) {
    return undefined;
  }

  const bundle = app.bundle ?? DEFAULT_BUNDLE;
  const indexHtml = app.indexHtml ?? DEFAULT_INDEX_HTML;
  const mode = app.mode ?? "spa";
  const domainPolicy = app.domainPolicy ?? "optional";

  // Gate extension services behind verified runtime domain bindings.
  // System services are trusted host-side code, so their synthesized
  // routes stay host-agnostic unless the host provides a narrower mount
  // through a future deployment adapter.
  let hosts: readonly string[] | undefined;
  if (service.scope === "extension") {
    const authorized = (yield* integrationValue(listAuthorizedHostsForService({
      scope: "extension",
      projectId,
      serviceName: service.name,
      domainBindings,
    })));
    hosts = authorized.length > 0 ? Object.freeze([...authorized]) : undefined;

    if ((!hosts || hosts.length === 0) && domainPolicy === "required") {
      return undefined;
    }
  }

  // Mount selection:
  //  - System services keep whatever mount they declared.
  //  - Extension services with verified host bindings serve their
  //    declared mount (typically "/") restricted to those hosts. The
  //    host itself provides namespace isolation, so no path-prefix
  //    rewrite is needed.
  //  - Extension services without verified hosts get the
  //    `/apps/<service-name>` namespaced mount on the shared host,
  //    where path-prefixing is the only thing preventing collisions.
  //
  // Callers may override via `effectiveMount` — primarily for tests
  // or for system services whose effective mount is chosen by the host.
  let mount: string;
  if (effectiveMount !== undefined) {
    mount = effectiveMount;
  } else if (service.scope === "extension" && (!hosts || hosts.length === 0)) {
    mount = `/apps/${servicePathSegment(service.name)}`;
  } else {
    mount = app.mount ?? DEFAULT_MOUNT;
  }

  // A bundle built for a fixed base has to serve from wherever it is actually
  // mounted, so its own asset references are rewritten on the way out. Absent
  // `assetBase` nothing is rewritten, which is the right answer for a bundle
  // using relative references or built for its mount.
  const rewriteBundleAssets =
    app.assetBase || app.basePathGlobal
      ? (body: Uint8Array, contentType: string) => {
          let next = app.assetBase
            ? rewriteBundleAssetBase(body, contentType, app.assetBase, mount)
            : body;
          if (app.basePathGlobal) {
            next = injectFrontendBasePath(
              next,
              contentType,
              app.basePathGlobal,
              mount,
            );
          }
          return next;
        }
      : undefined;

  const scope: BundleScope = {
    projectId,
    serviceName: service.name,
    bundle,
  };

  const handler = createAppAssetHandler({
    bundleStore,
    scope,
    mount,
    ...(rewriteBundleAssets ? { rewriteAssets: rewriteBundleAssets } : {}),
    indexHtml,
    mode,
    shell: app.shell,
    devUrl: app.devUrl,
    devUrlExcludePaths: app.devUrlExcludePaths,
  });

  const routes: ZelavisServerRoute<unknown>[] = [
    {
      id: `${service.name}.app.index`,
      method: "GET",
      path: "/",
      host: hosts,
      handler,
    },
    {
      id: `${service.name}.app.assets`,
      method: "GET",
      path: "/*path",
      host: hosts,
      handler,
    },
  ];

  return (yield* integrationValue(Object.freeze({
    name: `${service.name}:app`,
    basePath: mount,
    service: Object.freeze({}),
    api: Object.freeze({
      v1: Object.freeze(routes),
    }),
  }) as ZelavisRuntimeService));
}));
  }

/**
 * Apply scope-based mount rewriting. Extension-scoped services (uploaded
 * ZIPs, marketplace installs) are corralled under `/apps/<service-name>`
 * regardless of what mount they declare, so a tenant can't squat a
 * reserved prefix like `/zelavis` or `/api`. System-scope services keep
 * whatever mount they declared.
 */
export function resolveEffectiveMount(
  service: Readonly<
    ZelavisRuntimeService<unknown> & {
      scope?: string;
      app?: ZelavisServiceAppDefinition;
    }
  >,
): string {
  const declared = service.app?.mount ?? DEFAULT_MOUNT;
  if (service.scope === "system") {
    return declared;
  }
  // Extension scope: always namespaced.
  return `/apps/${servicePathSegment(service.name)}`;
}
