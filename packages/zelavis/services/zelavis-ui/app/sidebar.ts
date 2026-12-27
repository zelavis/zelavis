import { createSidebarUtilities } from "./sidebar-utilities.ts";
import { createSidebarIcons } from "./sidebar-icons.ts";
import { observeSidebarMotion } from "./sidebar-scrollbar.ts";
import { register } from "swiper/element/bundle";
import type { SwiperContainer } from "swiper/element";
import type { FuzorRouter } from "fuzor/runtime";
import { object, type Config, type Project } from "./api.ts";
import { backRow, node } from "./dom.ts";
import type { DashboardHandle } from "./routes.ts";

import { activeItemIndex, canonicalPath, createMenuStore, panelsFor, resolveTrail, trailForNavigation, workspacePanels, type Panel } from "./navigation-model.ts";
import { mounted, unmounted } from "./mount.ts";
import { observeScrollEdges } from "./scroll-edges.ts";
import { managedProjectMenu, stoppedProjectMenu, type MenuItem } from "./navigation-menu.ts";

/**
 * A label wider than its row ends in an ellipsis. Where a pointer hovers (or the keyboard focuses) the row, and motion is
 * allowed, the text slides to show its end and back; the full name is also the link's title, and touch screens, which cannot
 * hover, wrap it over two lines instead (styles.css).
 */
function revealOverflow(nav: HTMLElement) {
  const hover = matchMedia("(hover: hover)"), reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const running = new WeakMap<HTMLElement, Animation>();
  const slide = (anchor: HTMLElement, forward: boolean) => {
    const label = anchor.querySelector<HTMLElement>(".nav-label"), text = anchor.querySelector<HTMLElement>(".nav-text");
    if (!label || !text) return;
    const current = running.get(text);
    if (!forward) { current?.cancel(); running.delete(text); label.classList.remove("sliding"); return; }
    if (!hover.matches || reduced.matches) return;
    // Inline text only ends in an ellipsis while it is inline; it becomes a block to slide, so measure before that.
    const overflow = Math.ceil(label.scrollWidth - label.clientWidth);
    if (overflow <= 0 || current) return;
    label.classList.add("sliding");
    running.set(text, text.animate([{ transform: "translateX(0)" }, { transform: "translateX(0)", offset: 0.15 }, { transform: `translateX(-${overflow}px)`, offset: 0.85 }, { transform: `translateX(-${overflow}px)` }], { duration: Math.min(6000, 1400 + overflow * 25), iterations: Infinity, direction: "alternate", easing: "ease-in-out" }));
  };
  const anchorOf = (event: Event) => (event.target as HTMLElement | null)?.closest<HTMLElement>("a");
  nav.addEventListener("mouseover", event => { const anchor = anchorOf(event); if (anchor && !anchor.contains(event.relatedTarget as Node | null)) slide(anchor, true); });
  nav.addEventListener("mouseout", event => { const anchor = anchorOf(event); if (anchor && !anchor.contains(event.relatedTarget as Node | null)) slide(anchor, false); });
  nav.addEventListener("focusin", event => { const anchor = anchorOf(event); if (anchor) slide(anchor, true); });
  nav.addEventListener("focusout", event => { const anchor = anchorOf(event); if (anchor) slide(anchor, false); });
}

/** Moving a focused field in the document drops its focus, and typing then goes nowhere. Returns how to give it back. */
function holdFocus(container: HTMLElement): () => void {
  const root = container.ownerDocument;
  const focused = root.activeElement;
  if (!(focused instanceof HTMLElement) || !container.contains(focused)) return () => {};
  return () => { if (focused.isConnected && root.activeElement === root.body) focused.focus({ preventScroll: true }); };
}

export function createSidebar(host: HTMLElement, sidebar: HTMLElement, workspace: HTMLElement, main: HTMLElement, router: FuzorRouter, options: { onSignOut: () => void; config: () => Config | undefined }) {
  register();
  const iconFor = createSidebarIcons(host.ownerDocument);
  const media = matchMedia("(max-width: 1023px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const swiper = document.createElement("swiper-container") as SwiperContainer;
  swiper.setAttribute("init", "false"); swiper.setAttribute("aria-label", "Platform navigation");
  const mobileSlide = host.querySelector<HTMLElement>("[data-shell-mobile]")!;
  const mobileHeading = mobileSlide.querySelector<HTMLElement>("[data-shell-mobile-heading]")!;
  const mobileBack = mobileHeading.querySelector<HTMLButtonElement>("button")!;
  const mobileTitle = mobileHeading.querySelector<HTMLElement>(".back-title")!;
  const openMenu = () => showMenu();
  mobileBack.addEventListener("click", openMenu);
  const placeholder = sidebar.querySelector<HTMLElement>("[data-shell-navigation]");
  swiper.hidden = true;
  const utilities = createSidebarUtilities(router, options.onSignOut);
  sidebar.querySelector<HTMLAnchorElement>("[data-shell-brand]")!.href = mounted("/");
  sidebar.insertBefore(swiper, placeholder);
  sidebar.append(utilities.view);
  const menus = createMenuStore();
  let auth = false;
  let trail: Panel[] = [];
  let synchronizing = false;
  let initialized = false;
  let stopObservingMotion: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: { path: string; projectId?: string; project?: Project; runtime?: Config; menu?: unknown } = { path: "/" };
  const slides: {
    element: HTMLElement;
    scrollport: HTMLElement;
    back?: { button: HTMLButtonElement; title: HTMLElement; action: () => void };
    navKey?: string;
    dispose: () => void;
  }[] = [];
  const navigate = (path: string, ids: readonly string[], view: "menu" | "content") => {
    const url = new URL(mounted(path), location.href);
    if (ids.length) url.searchParams.set("sidebar", ids.join("/")); else url.searchParams.delete("sidebar");
    if (media.matches) url.searchParams.set("sidebarView", view);
    void router.navigate(url.href).catch(console.error);
  };
  function showMenu() {
    const url = new URL(router.url()); url.searchParams.set("sidebarView", "menu");
    url.searchParams.delete("sidebarUtility"); url.searchParams.delete("sidebarUtilityPanel");
    void router.navigate(url.href, { focus: "preserve", scroll: "preserve" }).catch(console.error);
  }
  function sync(path: string, projectId?: string, project?: Project, runtime?: Config, menu?: unknown) {
    snapshot = { path, projectId, project, runtime, menu };
    placeholder?.remove();
    const utilityVisible = utilities.sync(projectId, options.config());
    swiper.hidden = utilityVisible;
    host.classList.toggle("utility-open", utilityVisible);
    const control = options.config();
    const platformItems = menus.get(undefined);
    const managed = Boolean(project && Object.keys(object(object(project.recipe).managed)).length > 0);
    const reported = projectId
      ? menus.get(projectId)
        ?? (control && project
          ? (managed
            ? managedProjectMenu({ control, project, runtime, content: [], tables: [], workloads: {} })
            : stoppedProjectMenu(control, project))
          : undefined)
      : undefined;
    const base = panelsFor(projectId, project, runtime, menu);
    const withPlatform = platformItems ? workspacePanels(base, platformItems) : base;
    const panels = projectId && reported
      ? workspacePanels(withPlatform, reported, projectId)
      : withPlatform;
    const matches = router.matches();
    const handle = matches.at(-1)?.handle as DashboardHandle | undefined;
    const url = new URL(router.url());
    // While the exact Project is loading, retain its route-declared panels; capability filtering follows the response.
    const explicit = url.searchParams.get("sidebar");
    const declared = handle?.sidebarTrail ?? [];
    let next = trailForNavigation(panels, url, declared);
    if (!project && projectId && explicit === null) next = resolveTrail(panels, ["project"], null);
    const previousDepth = trail.length;
    trail = next;
    mobileTitle.textContent = handle?.pageLabel ?? "Workspace";
    if (timer) clearTimeout(timer);
    synchronizing = true;
    // Reuse the container, each depth's slide, and its heading control so background syncs never drop focus or keypresses.
    trail.forEach((panel, index) => {
      let slide = slides[index];
      if (index > 0) {
        const parentLabel = trail[index - 1].label;
        const backAction = () => navigate(trail[index - 1].path, trail.slice(1, index).map(panel => panel.id), "menu");
        if (!slide) {
          const back = { button: undefined as unknown as HTMLButtonElement, title: undefined as unknown as HTMLElement, action: backAction };
          const heading = backRow(panel.label, parentLabel, () => back.action());
          back.button = heading.querySelector<HTMLButtonElement>("button.back-row")!;
          back.title = heading.querySelector<HTMLElement>(".back-title")!;
          const scrollport = node("div", { class: "sidebar-scrollport" });
          const element = document.createElement("swiper-slide");
          element.className = "navigation-panel";
          element.append(heading, scrollport);
          swiper.insertBefore(element, mobileSlide.parentNode === swiper ? mobileSlide : null);
          slide = { element, scrollport, back, dispose: observeScrollEdges(scrollport) };
          slides.push(slide);
        } else if (slide.back) {
          slide.back.action = backAction;
          const backLabel = `Back to ${parentLabel}`;
          if (slide.back.button.title !== backLabel) slide.back.button.title = backLabel;
          if (slide.back.button.getAttribute("aria-label") !== backLabel) slide.back.button.setAttribute("aria-label", backLabel);
          if (slide.back.title.textContent !== panel.label) slide.back.title.textContent = panel.label;
        }
      } else if (!slide) {
        const heading = node("div", { class: "panel-heading" }, node("strong", {}, "Platform"));
        const scrollport = node("div", { class: "sidebar-scrollport" });
        const element = document.createElement("swiper-slide");
        element.className = "navigation-panel";
        element.append(heading, scrollport);
        swiper.insertBefore(element, mobileSlide.parentNode === swiper ? mobileSlide : null);
        slide = { element, scrollport, dispose: observeScrollEdges(scrollport) };
        slides.push(slide);
      }
      const activeIndex = activeItemIndex(panel.items, { current: path, search: url.searchParams, trail: trail.map(panel => panel.id) });
      const entries = panel.items.map((item, position) => {
        const destination = new URL(mounted(item.path), location.href);
        const ids = trail.slice(1, index + 1).map(panel => panel.id);
        if (item.branch) ids.push(item.branch);
        if (ids.length) destination.searchParams.set("sidebar", ids.join("/")); else destination.searchParams.delete("sidebar");
        if (media.matches) destination.searchParams.set("sidebarView", item.branch ? "menu" : "content");
        const itemPath = canonicalPath(unmounted(destination.pathname));
        const dialog = destination.searchParams.get("databaseDialog");
        // Opening a dialog from the page it belongs to keeps what is on that page (the open table, filter, sort).
        const href = new URL(destination);
        if (dialog !== null && canonicalPath(path) === itemPath) { const kept = new URL(url); for (const key of ["sidebar", "sidebarView"]) { const value = destination.searchParams.get(key); if (value === null) kept.searchParams.delete(key); else kept.searchParams.set(key, value); } kept.searchParams.set("databaseDialog", dialog); href.search = kept.search; }
        const active = position === activeIndex;
        return { item, href: `${href.pathname}${href.search}`, active };
      });
      const navKey = JSON.stringify([panel.label, entries.map(({ item, href, active }) => [href, item.label, item.path, item.icon ?? "", active, item.branch ?? ""])]);
      if (slide.navKey !== navKey) {
        const nav = node("nav", { "aria-label": `${panel.label} navigation` });
        revealOverflow(nav);
        for (const { item, href, active } of entries) {
          const anchor = node("a", { href, title: item.label, ...(active ? { class: "active" } : {}), ...(active ? { "aria-current": "page" } : {}) }, iconFor(item.path, item.icon), node("span", { class: "nav-label" }, node("span", { class: "nav-text" }, item.label)), item.branch ? node("span", { "aria-hidden": "true", class: "chevron" }, "›") : undefined);
          nav.append(anchor);
        }
        slide.scrollport.replaceChildren(nav);
        slide.navKey = navKey;
      }
    });
    const trim = () => {
      while (slides.length > trail.length) {
        const slide = slides.pop()!;
        slide.dispose();
        slide.element.remove();
      }
      swiper.swiper?.update();
    };
    // Outgoing panels stay present until Back has animated to its parent.
    if (previousDepth > trail.length && initialized) timer = setTimeout(() => { synchronizing = true; trim(); if (media.matches && new URL(router.url()).searchParams.get("sidebarView") !== "menu") swiper.swiper.slideTo(trail.length, 0); synchronizing = false; }, reduced.matches ? 0 : 310); else trim();
    // The workspace moves between the two layouts, for one when a tablet is turned while someone types.
    const restoreFocus = holdFocus(workspace);
    if (media.matches) { if (mobileSlide.parentNode !== swiper) swiper.append(mobileSlide); if (workspace.parentNode !== mobileSlide) mobileSlide.append(workspace); } else { mobileSlide.remove(); if (workspace.parentNode !== main) main.append(workspace); }
    if (utilities.footer.parentNode !== sidebar) sidebar.append(utilities.footer);
    if (!initialized) {
      // Mouse/trackpad clicks can drift between press and release. Swiper's
      // simulated drag otherwise cancels them even with allowTouchMove=false.
      // Real touch gestures still control the mobile panels.
      Object.assign(swiper, { slidesPerView: 1, speed: reduced.matches ? 0 : 300, simulateTouch: false, allowTouchMove: media.matches, injectStyles: [":host{height:100%;min-height:0}.swiper{height:100%}.swiper-wrapper{height:100%}"] });
      swiper.initialize(); initialized = true;
      stopObservingMotion = observeSidebarMotion(swiper);
    }
    swiper.swiper.allowTouchMove = media.matches;
    swiper.swiper.params.speed = reduced.matches ? 0 : 300;
    swiper.swiper.update();
    const contentVisible = media.matches && url.searchParams.get("sidebarView") !== "menu";
    const index = contentVisible ? slides.length : trail.length - 1;
    swiper.swiper.slideTo(index, initialized && previousDepth ? undefined : 0);
    Array.from(swiper.children).forEach((slide, position) => { const inactive = position !== index; slide.setAttribute("aria-hidden", String(inactive)); (slide as HTMLElement).inert = inactive; });
    mobileSlide.classList.remove("shell-mobile-stage");
    mobileBack.disabled = false;
    host.dataset.shellAdopted = "true";
    host.classList.toggle("mobile-content", contentVisible);
    restoreFocus();
    synchronizing = false;
  }
  const changed = () => {
    if (synchronizing || !media.matches) return;
    const index = swiper.swiper.activeIndex;
    if (index >= trail.length) { const url = new URL(router.url()); url.searchParams.set("sidebarView", "content"); void router.navigate(url.href).catch(console.error); }
    else if (index === trail.length - 1) showMenu();
    else if (trail[index]) navigate(trail[index].path, trail.slice(1, index + 1).map(panel => panel.id), "menu");
  };
  swiper.addEventListener("swiperslidechange", changed);
  const resized = () => { if (auth) { if (workspace.parentNode !== main) main.append(workspace); return; } sync(snapshot.path, snapshot.projectId, snapshot.project, snapshot.runtime, snapshot.menu); };
  media.addEventListener("change", resized); reduced.addEventListener("change", resized);
  return { sync, showMenu, clearNavigation() { menus.clear(); }, setWorkspaceNavigation(items: MenuItem[], projectId?: string) { menus.set(projectId, items); resized(); }, closeUtility: utilities.close, setAuth(value: boolean) { auth = value; if (auth) { if (workspace.parentNode !== main) main.append(workspace); mobileSlide.remove(); host.dataset.shellAdopted = "true"; } }, dispose() { mobileBack.removeEventListener("click", openMenu); utilities.dispose(); slides.forEach(slide => slide.dispose()); if (timer) clearTimeout(timer); media.removeEventListener("change", resized); reduced.removeEventListener("change", resized); swiper.removeEventListener("swiperslidechange", changed); stopObservingMotion?.(); swiper.swiper?.destroy(true, true); } };
}
