import { dashboardSection } from "../app/routes.ts";
import { isPublicAuthPath } from "../app/dashboard-routes.ts";
import { clearDraftJournals } from "../app/grids/drafts.ts";
import { Effect, Fiber } from "effect";
import { getRouter, mountIslands } from "fuzor/runtime";
import { registerButton } from "fuzor/ui";
import { ApiError, bootstrap, loadConfig, object, request, type Config, type Project } from "../app/api.ts";
import { button, link, message, node } from "../app/dom.ts";
import { createSidebar } from "../app/sidebar.ts";
import { mountContentArea } from "../app/content-area.ts";
import { loadScreen, type ScreenContext } from "../app/screens.ts";
import { mounted, unmounted } from "../app/mount.ts";
import { startUpdateWatch } from "../app/update-watch.ts";
import { mountUpdateBanner } from "../app/update-views.ts";
import { canAccess, loadPlatformMenu, loadProjectMenu } from "../app/navigation-menu.ts";

export function mount(host: HTMLElement) {
  registerButton();
  const router = getRouter(host.ownerDocument);
  if (!router) throw new Error("The dashboard needs Fuzor’s SPA router.");
  const themeMedia = matchMedia("(prefers-color-scheme: dark)");
  const applyTheme = () => {
    // Storage can be blocked (a private window, site data cleared): "auto" then follows the system preference.
    const mode = Effect.runSync(Effect.try({ try: () => localStorage.getItem("theme") ?? "auto", catch: cause => cause }).pipe(Effect.orElseSucceed(() => "auto")));
    host.ownerDocument.documentElement.dataset.dashboardTheme = mode === "auto" ? themeMedia.matches ? "dark" : "light" : mode;
  };
  applyTheme(); themeMedia.addEventListener("change", applyTheme); window.addEventListener("storage", applyTheme);
  const fibers = new Set<Fiber.Fiber<unknown, never>>();
  let pageFiber: Fiber.Fiber<unknown, never> | undefined;
  let screenFiber: Fiber.Fiber<unknown, unknown> | undefined;
  let screenScope: string | undefined;
  let disposed = false;
  let config: Config | undefined;
  let mutating = false;
  let generation = 0;
  let workspacePath: string | undefined;
  const projectCache = new Map<string, { project: Project; runtime?: Config; menu?: unknown }>();
  // The document owns the frame; startup attaches behavior without replacing its DOM.
  const required = <T extends HTMLElement>(selector: string): T => {
    const element = host.querySelector<T>(selector);
    if (!element) throw new Error(`Dashboard shell is missing ${selector}`);
    return element;
  };
  const content = required<HTMLDivElement>("#workspace");
  const stopObservingWorkspace = mountContentArea(content);
  const legacyContent = required<HTMLDivElement>("[data-screen-content]");
  const outlet = required<HTMLElement>("fuzor-router");
  const errors = required<HTMLDivElement>(".errors");
  const updateBanner = required<HTMLDivElement>(".update-slot");
  const unmountUpdateBanner = mountUpdateBanner(updateBanner);
  let stopUpdates: (() => void) | undefined;
  const sidebar = required<HTMLElement>("#dashboard-navigation");
  const title = required<HTMLElement>("[data-shell-title]");
  const footer = required<HTMLElement>("[data-shell-footer]");
  const toggleButton = required<HTMLButtonElement>('[data-shell-action="navigation"]');
  const signOutButton = required<HTMLButtonElement>('[data-shell-action="signout"]');
  const refresh = required<HTMLElement>('[data-shell-action="refresh"]');
  function signOut() {
    if (!config) return;
    run(request(`${config.api.basePath}/auth/session`, "DELETE").pipe(Effect.tap(() => clearDraftJournals(() => host.ownerDocument.defaultView!.sessionStorage).pipe(Effect.catch(cause => Effect.logWarning("Could not clear tab draft journals on sign out", cause))))), () => navigate("/login"));
  }
  const main = required<HTMLElement>(".main");
  const sidebarController = createSidebar(host, sidebar, required<HTMLElement>(".workspace-viewport"), main, router, { onSignOut: signOut, config: () => config });
  const openNavigation = () => sidebarController.showMenu();
  const refreshWorkspace = () => refreshPage();
  toggleButton.addEventListener("click", openNavigation);
  signOutButton.addEventListener("click", signOut);
  refresh.addEventListener("click", refreshWorkspace);
  const shellReady = () => {
    host.classList.remove("dashboard-starting");
    content.inert = false; sidebar.inert = false; footer.inert = false;
    toggleButton.disabled = false; signOutButton.disabled = false; refresh.removeAttribute("disabled");
  };
  const initialAuth = isPublicAuthPath(unmounted(new URL(router.url()).pathname));
  host.classList.toggle("auth-layout", initialAuth);
  sidebarController.setAuth(initialAuth);

  const menuSnapshots = new Map<string, string>();
  function receiveConfig(latest: Config) {
    if (JSON.stringify(config?.access) !== JSON.stringify(latest.access)) {
      sidebarController.clearNavigation(); menuSnapshots.clear(); projectCache.clear();
      if (screenScope !== undefined) replaceScreen();
    }
    config = latest;
  }
  /** The sidebar's menus come from what the Platform reports; they load beside the page and replace the basic ones. */
  function loadMenu(projectId: string | undefined, project?: Project, runtime?: Config) {
    const control = config;
    if (!control) return;
    const work = projectId
      ? project ? loadProjectMenu(control, project, runtime) : undefined
      : loadPlatformMenu(control);
    if (!work) return;
    const requested = new URL(router!.url()).pathname;
    fork(work.pipe(Effect.tap(items => Effect.sync(() => {
      if (disposed || new URL(router!.url()).pathname !== requested || JSON.stringify(config?.access) !== JSON.stringify(control.access)) return;
      // Rebuilding the sidebar under someone's fingers loses their keypress, so an unchanged menu is left alone.
      const serialized = JSON.stringify(items);
      host.dataset.menuReady = projectId ?? "platform";
      if (menuSnapshots.get(projectId ?? "") === serialized) return;
      menuSnapshots.set(projectId ?? "", serialized);
      sidebarController.setWorkspaceNavigation(items, projectId);
      syncNavigation();
    })), Effect.catch(error => Effect.logWarning("The navigation menu could not be loaded", error))));
  }

  function fork(work: Effect.Effect<unknown, never>) {
    const fiber = Effect.runFork(work);
    fibers.add(fiber);
    fiber.addObserver(() => fibers.delete(fiber));
    return fiber;
  }
  function navigate(path: string) {
    // URL changes remain owned by Fuzor, including query updates and Back/Forward.
    const outcome = router!.navigate(mounted(path));
    void outcome.catch(cause => { if (!disposed) errors.replaceChildren(message(String(cause), true)); });
  }
  function run<A>(work: Effect.Effect<A, ApiError>, success?: (value: A) => void) {
    if (mutating) return;
    mutating = true;
    host.setAttribute("aria-busy", "true");
    const controls = Array.from(legacyContent.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    controls.forEach(control => { control.disabled = true; });
    errors.replaceChildren();
    fork(work.pipe(Effect.ensuring(Effect.sync(() => { mutating = false; host.removeAttribute("aria-busy"); controls.forEach(control => { control.disabled = false; }); })), Effect.tap(value => Effect.sync(() => { if (!disposed) { if (success) success(value); else refreshPage(); } })), Effect.catch(error => Effect.sync(() => {
      if (disposed) return;
      if (error.status === 401 && error.code === "not_signed_in") {
        const url = new URL(router!.url());
        const path = unmounted(url.pathname);
        if (!isPublicAuthPath(path)) { navigate(`/login?returnTo=${encodeURIComponent(path + url.search)}`); return; }
      }
      // Even a failed mutation may have persisted lifecycle state or a deletion tombstone.
      refreshPage();
      errors.replaceChildren(message(error.message, true));
    }))));
  }
  function navigation(path: string, projectId?: string, project?: Project, runtime?: Config, menu?: unknown) {
    if (projectId) {
      const cached = projectCache.get(projectId);
      if (project) projectCache.set(projectId, { project, runtime: runtime ?? cached?.runtime, menu: menu ?? cached?.menu });
      project = project ?? cached?.project; runtime = runtime ?? cached?.runtime; menu = menu ?? cached?.menu;
    }
    const auth = isPublicAuthPath(path);
    host.classList.toggle("auth-layout", auth);
    sidebarController.setAuth(auth);
    if (auth) {
      sidebarController.clearNavigation(); menuSnapshots.clear(); projectCache.clear();
      return;
    }
    sidebarController.sync(path, projectId, project, runtime ?? (projectId ? undefined : config), menu);
    const matched = router!.matches().at(-1)?.handle as { pageLabel?: string } | undefined;
    title.textContent = matched?.pageLabel ?? "Workspace";
  }

  let serverViewRetry: string | undefined;
  const isServerView = () => /\/projects\/[^/]+\/(?:database|domains)\/?$/.test(new URL(router!.url()).pathname) && router!.route()?.kind === "page";
  function refreshPage() {
    if (isServerView()) void router!.navigate(router!.url(), { focus: "preserve", scroll: "preserve" }).catch(cause => errors.replaceChildren(message(String(cause), true)));
    else reload();
  }
  function replaceScreen(...nodes: HTMLElement[]) {
    if (screenFiber) Effect.runFork(Fiber.interrupt(screenFiber));
    screenFiber = undefined;
    screenScope = undefined;
    legacyContent.replaceChildren(...nodes);
  }
  function setScreenPending(pending: boolean) {
    legacyContent.inert = pending;
    if (pending) legacyContent.setAttribute("aria-busy", "true");
    else legacyContent.removeAttribute("aria-busy");
  }
  function resetWorkspaceScroll(path: string) {
    if (workspacePath === path) return;
    workspacePath = path;
    content.scrollTo({ top: 0, left: 0 });
  }
  function reload() {
    if (disposed) return;
    const version = ++generation;
    if (pageFiber) Effect.runFork(Fiber.interrupt(pageFiber));
    const url = new URL(router!.url());
    const path = unmounted(url.pathname);
    const publicAuth = isPublicAuthPath(path);
    if (publicAuth) { stopUpdates?.(); stopUpdates = undefined; }
    const params = router!.params();
    const projectId = params.projectId;
    const section = dashboardSection(path, params);
    const serverView = isServerView();
    outlet.classList.toggle("server-workspace", serverView);
    legacyContent.hidden = serverView;
    if (serverView) {
      replaceScreen();
      setScreenPending(false);
      resetWorkspaceScroll(path);
      if (outlet.querySelector("[data-requires-login]")) {
        const signIn = () => navigate(`/login?returnTo=${encodeURIComponent(path + url.search)}`);
        if (!config || serverViewRetry === url.href) { signIn(); return; }
        serverViewRetry = url.href;
        // Refresh uses the cookie-only session endpoint in the browser. The server
        // document that was already drawn may have seen the expired access token.
        pageFiber = fork(request(`${config.api.basePath}/runtime/access`).pipe(
          Effect.tap(() => Effect.sync(() => { if (!disposed && version === generation) refreshPage(); })),
          Effect.catch(error => Effect.sync(() => {
            if (disposed || version !== generation) return;
            if (error.status === 401) signIn();
            else errors.replaceChildren(message(error.message, true));
          })),
        ));
        return;
      }
      serverViewRetry = undefined;
      shellReady();
      const raw = outlet.querySelector<HTMLElement>("[data-project-context]")?.dataset.projectContext;
      if (raw) {
        const loaded = JSON.parse(raw);
        if (config) receiveConfig({ ...config, access: loaded.access });
        navigation(path, projectId, loaded.project, loaded.runtime, loaded.menu);
        loadMenu(undefined);
        loadMenu(projectId, loaded.project, loaded.runtime);
      } else navigation(path, projectId);
      return;
    }
    navigation(path, projectId);
    // Keep the current screen in place during reads within the same workspace.
    // Its controls must not act on the new URL while the destination loads.
    const scope = publicAuth || path === "/logout" ? undefined : projectId ?? "";
    if (screenFiber && (scope === undefined || screenScope !== scope)) replaceScreen();
    setScreenPending(true);
    const context: ScreenContext | undefined = config ? {
      config, url, path, projectId, section, navigate, run, refresh: refreshPage, signOut,
      projectNavigation(project, runtime, menu) { if (version === generation) { navigation(path, projectId, project, runtime, menu); loadMenu(projectId, project, runtime); } },
      setSearch(values) { const next = new URL(router!.url()); for (const [key, value] of Object.entries(values)) { if (value === undefined) next.searchParams.delete(key); else next.searchParams.set(key, value); } navigate(`${path}${next.search}${next.hash}`); }
    } : undefined;
    if (!context) return;
    const reportScreenError = (error: ApiError) => Effect.sync(() => {
      if (disposed || version !== generation) return;
      setScreenPending(false);
      if (error.status === 401 && !publicAuth) {
        replaceScreen();
        navigate(`/login?returnTo=${encodeURIComponent(path + url.search)}`);
        return;
      }
      resetWorkspaceScroll(path);
      replaceScreen(message(error.message, true), button("Retry", reload));
    });
    pageFiber = fork(Effect.gen(function*() {
      const status = yield* bootstrap(context.config);
      if (status.required && path !== "/setup") { replaceScreen(); navigate("/setup"); return; }
      const access = !status.required && !publicAuth ? yield* request(`${context.config.api.basePath}/runtime/access`) : undefined;
      const latest = { ...yield* loadConfig, access };
      if (disposed || version !== generation) return;
      receiveConfig(latest); context.config = latest;
      shellReady();
      if (!publicAuth && path !== "/logout") loadMenu(undefined);
      const seesUpdates = !publicAuth && canAccess(latest.access, { permissions: ["system.updates.view"], scope: { type: "system" } });
      updateBanner.hidden = !seesUpdates;
      if (seesUpdates) stopUpdates = startUpdateWatch(latest.api.basePath);
      else { stopUpdates?.(); stopUpdates = undefined; }
      navigation(path, projectId);
      const screen = router!.route()?.kind === "not-found"
        ? node("section", { class: "panel" }, node("h1", {}, "Page not found"), node("p", {}, "This address does not match a dashboard route."), link("Projects", "/"))
        : yield* loadScreen(context);
      if (!disposed && version === generation) {
        replaceScreen(screen);
        screenScope = scope;
        resetWorkspaceScroll(path);
        setScreenPending(false);
        screenFiber = yield* Effect.fiber;
        pageFiber = undefined;
        // The outgoing screen can still be finalizing. Its island owner belongs to its own DOM root.
        yield* Effect.acquireRelease(Effect.tryPromise({ try: signal => mountIslands(screen, { "database-grid": () => import("../app/grids/controller.ts"), "terminal": () => import("../app/terminal-view.ts"), "update-card": () => import("../app/update-views.ts"), "media-gallery": () => import("../app/media-view.ts"), "code-editor": () => import("../app/code-editor.ts"), "schema-builder": () => import("../app/schema-builder.ts"), "assistant-chat": () => import("../app/assistant-chat.ts"), "rich-text": () => import("../app/rich-text-editor.ts") }, undefined, { signal }), catch: cause => new ApiError({ message: String(cause) }) }), cleanup => Effect.promise(cleanup));
        yield* Effect.never;
      }
    }).pipe(Effect.scoped, Effect.catch(reportScreenError)));
  }
  // Path data reloads after the route and params commit; query changes retain the shell.
  let renderedPath = new URL(router.url()).pathname;
  const dataIdentity = (raw: string) => { const url = new URL(raw); for (const key of ["sidebar", "sidebarView", "sidebarUtility", "sidebarUtilityPanel", "databaseRow"]) url.searchParams.delete(key); url.hash = ""; return url.href; };
  let renderedData = dataIdentity(router.url());
  const syncNavigation = () => { const path = unmounted(new URL(router!.url()).pathname); navigation(path, router!.params().projectId); };
  const workspaceDrawn = () => { if (config && isServerView()) reload(); };
  outlet.addEventListener("zelavis:database-drawn", workspaceDrawn);
  outlet.addEventListener("zelavis:domains-drawn", workspaceDrawn);
  const unsubscribeRoute = router.subscribeRoute(() => { renderedPath = new URL(router!.url()).pathname; renderedData = dataIdentity(router!.url()); if (config) reload(); });
  const unsubscribeUrl = router.subscribeUrl(url => {
    if (new URL(url).pathname !== renderedPath || !config) return;
    if (isServerView()) { syncNavigation(); return; }
    const nextData = dataIdentity(url);
    if (nextData === renderedData || router.isViewNavigation(renderedData, nextData)) { renderedData = nextData; syncNavigation(); }
    else { renderedData = nextData; reload(); }
  });
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && new URL(router!.url()).searchParams.has("sidebarUtility")) sidebarController.closeUtility();
    else if (event.key === "Escape" && matchMedia("(max-width: 1023px)").matches) sidebarController.showMenu(); };
  host.addEventListener("keydown", escape);
  fork(Effect.gen(function* () {
    const value = yield* loadConfig;
    config = value;
    const status = yield* bootstrap(value);
    const path = unmounted(new URL(router.url()).pathname);
    if (status.required && path !== "/setup") { navigate("/setup"); return; }
    const access = !status.required && !isPublicAuthPath(path) ? yield* request(`${value.api.basePath}/runtime/access`) : undefined;
    receiveConfig({ ...value, access });
    reload();
  }).pipe(Effect.catch(error => Effect.sync(() => {
    const url = new URL(router.url());
    const path = unmounted(url.pathname);
    if (error.status === 401 && !isPublicAuthPath(path)) navigate(`/login?returnTo=${encodeURIComponent(path + url.search)}`);
    else legacyContent.replaceChildren(message(error.message, true));
  }))));
  return () => {
    disposed = true; themeMedia.removeEventListener("change", applyTheme); window.removeEventListener("storage", applyTheme);
    outlet.removeEventListener("zelavis:database-drawn", workspaceDrawn);
    outlet.removeEventListener("zelavis:domains-drawn", workspaceDrawn);
    toggleButton.removeEventListener("click", openNavigation); signOutButton.removeEventListener("click", signOut); refresh.removeEventListener("click", refreshWorkspace);
    unsubscribeRoute(); unsubscribeUrl(); sidebarController.dispose(); stopObservingWorkspace(); host.removeEventListener("keydown", escape);
    stopUpdates?.(); unmountUpdateBanner();
    for (const fiber of fibers) Effect.runFork(Fiber.interrupt(fiber));
    fibers.clear();
  };
}
