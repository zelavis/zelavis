import { trimTrailing } from "../src/trim.ts";
import { servicePages } from "./service-pages.ts";
import { object, type Config, type Project } from "./api.ts";
import { unmounted } from "./mount.ts";
import type { MenuItem } from "./navigation-menu.ts";

export type PanelItem = { label: string; path: string; branch?: string; icon?: string };
export type Panel = { id: string; label: string; path: string; items: PanelItem[] };
/** The Projects overview selects a Project. Its own navigation is mounted for that route. */
export function panelsFor(projectId?: string, project?: Project, runtime?: Config, menu?: unknown): Panel[] {
  const root: Panel = { id: "platform", label: "Platform", path: "/", items: [
    { label: "Projects", path: "/projects" }, { label: "Marketplace", path: "/marketplace" },
    { label: "Server", path: "/server", branch: "server" }, { label: "Assistant", path: "/assistant" }, { label: "Settings", path: "/settings", branch: "settings" }
  ] };
  const server: Panel = { id: "server", label: "Server", path: "/server", items: [{ label: "Overview", path: "/server" }, ...["Nodes", "Domains", "Database", "Backends", "Backups", "Logs"].map(label => ({ label, path: `/server/${label.toLowerCase()}` }))] };
  const settings: Panel = { id: "settings", label: "Settings", path: "/settings", items: [{ label: "Overview", path: "/settings" }] };
  if (!projectId) {
    if (runtime) for (const page of servicePages(runtime)) {
      if (page.src && !root.items.some(item => item.path === page.path)) root.items.push({ label: page.title, path: page.path + (Object.keys(page.search).length ? `?${new URLSearchParams(page.search)}` : "") });
    }
    return [root, server, settings];
  }
  const path = `/projects/${encodeURIComponent(projectId)}`;
  const tabs = project ? ["Database", "Auth", "Content", "Storage", "Workloads"].filter(label => !object(project.recipe).managed || object(object(runtime?.capabilities)[label === "Content" ? "database" : label.toLowerCase()]).used === true) : [];
  const projectPanel: Panel = { id: "project", label: project?.name ?? "Project", path, items: [{ label: "Overview", path }, ...tabs.map(label => ({ label, path: `${path}/${label.toLowerCase()}`, branch: label.toLowerCase() })), { label: "Marketplace", path: `${path}/marketplace`, branch: "marketplace" }] };
  if (runtime) for (const page of servicePages(runtime, runtime.serviceRegistry, projectId)) {
    if (page.src && !projectPanel.items.some(item => item.path === page.path)) projectPanel.items.push({ label: page.title, path: page.path + (Object.keys(page.search).length ? `?${new URLSearchParams(page.search)}` : "") });
  }
  const domains: Panel[] = [...tabs, "Marketplace"].map(label => ({ id: label.toLowerCase(), label, path: `${path}/${label.toLowerCase()}`, items: [{ label: label === "Auth" ? "Users" : label === "Storage" ? "Files" : label === "Database" ? "Tables" : label === "Content" ? "Collections" : label === "Marketplace" ? "Project services" : "Overview", path: `${path}/${label.toLowerCase()}` }] }));
  const database = domains.find(panel => panel.id === "database");
  const groups: Panel[] = [];
  if (database && menu) {
    const system: Panel = { id: "system-tables", label: "System Tables", path: database.path, items: [] };
    for (const value of Array.isArray(object(menu).items) ? object(menu).items as unknown[] : []) {
      const entry = object(value);
      if (typeof entry.title !== "string") continue;
      const search = new URLSearchParams();
      for (const key of ["databaseTenant", "databaseTable", "databaseSystemView"]) { const value = object(entry.search)[key]; if (typeof value === "string" && !(key === "databaseTenant" && typeof object(entry.search).databaseSystemView === "string")) search.set(key, value); }
      const item = { label: entry.title, path: `${database.path}?${search}` };
      if (search.has("databaseSystemView")) system.items.push(item); else database.items.push(item);
    }
    if (system.items.length) { system.path = system.items[0].path; database.items.push({ label: "System Tables", path: system.path, branch: system.id }); groups.push(system); }
  }
  return [root, projectPanel, ...domains, ...groups, server, settings];
}
export function resolveTrail(panels: readonly Panel[], fallback: readonly string[], explicit: string | null): Panel[] {
  const ids = (explicit === null ? fallback : explicit.split("/")).filter(id => id && id !== "projects");
  const trail = [panels[0]];
  for (const id of ids) {
    const panel = panels.find(panel => panel.id === id);
    const projectRoot = id === "project" && trail.length === 1;
    if (!panel || (!projectRoot && !trail.at(-1)!.items.some(item => item.branch === id))) break;
    trail.push(panel);
  }
  return trail;
}


/** Use the same permission-filtered menu contributions as the current workspace. */
export function workspacePanels(base: readonly Panel[], values: unknown, projectId?: string): Panel[] {
  if (!Array.isArray(values)) return [...base];
  const root = { ...base[0], items: [...base[0].items] };
  if (!projectId) root.items = root.items.filter(item => item.label === "Projects");
  const replaced = projectId ? ["platform", "project"] : ["platform"];
  const result: Panel[] = [root, ...base.filter(panel => !replaced.includes(panel.id)).map(panel => ({ ...panel, items: [...panel.items] }))];
  const parent = projectId ? { ...base.find(panel => panel.id === "project")!, items: [] as Panel["items"] } : root;
  if (projectId) result.push(parent);
  const panelIds = new Set(result.map(panel => panel.id));
  const append = (panel: Panel, entries: unknown[], prefix: string) => {
    for (const raw of entries) {
      const entry = object(raw);
      if (typeof entry.title !== "string" || typeof entry.path !== "string" || !entry.path.startsWith("/") || entry.path.startsWith("//")) continue;
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(object(entry.search))) if (typeof value === "string") query.set(key, value);
      const path = entry.path + (query.size ? `?${query}` : "");
      const children = Array.isArray(entry.items) ? entry.items : [];
      const existing = panel.items.findIndex(item => item.path === path);
      const previousBranch = panel.items[existing]?.branch;
      const explicitRaw = typeof entry.panelId === "string" && /^[a-z][a-z0-9-]*$/.test(entry.panelId) ? entry.panelId : undefined;
      const explicitId = explicitRaw
        ? (projectId ? `${prefix}-${explicitRaw}` : explicitRaw)
        : undefined;
      const builtIn = !projectId && panel.id === "platform" && (path === "/server" || path === "/settings") ? path.slice(1) : undefined;
      const stem = `${prefix}-${entry.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      let branch = previousBranch;
      if (children.length && !branch) {
        const preferred = explicitId ?? builtIn ?? stem;
        branch = preferred;
        if (projectId || (preferred !== "server" && preferred !== "settings")) {
          for (let suffix = 2; panelIds.has(branch); suffix++) branch = `${preferred}-${suffix}`;
        }
        panelIds.add(branch);
      }
      const icon = typeof entry.icon === "string" ? entry.icon : undefined;
      const item = { label: entry.title, path, ...(branch ? { branch } : {}), ...(icon ? { icon } : {}) };
      if (existing >= 0) panel.items[existing] = item;
      else panel.items.push(item);
      if (children.length && branch) {
        const child: Panel = { id: branch, label: entry.title, path, items: [] };
        const previous = result.findIndex(panel => panel.id === branch);
        if (previous >= 0) result[previous] = child;
        else result.push(child);
        append(child, children, branch);
      }
    }
  };
  append(parent, values, projectId ? "project-menu" : "platform-menu");
  return result;
}

/**
 * The menus the Platform reported, one per scope: the Platform's own (`undefined`) and each Project's.
 *
 * A single slot is not enough. The dashboard loads a menu beside each page and leaves an unchanged one alone, so after
 * the Platform's menu replaced a Project's in one slot, coming back found the Project's menu "unchanged", did not set it
 * again, and the sidebar fell back to the basic menu without the Project's destinations.
 */
export function createMenuStore() {
  const menus = new Map<string, MenuItem[]>();
  const key = (projectId?: string) => projectId ?? "";
  return {
    set(projectId: string | undefined, items: MenuItem[]) { menus.set(key(projectId), items); },
    get(projectId?: string) { return menus.get(key(projectId)); },
    clear() { menus.clear(); },
  };
}

const NAVIGATION_PARAMS = new Set(["sidebar", "sidebarView", "sidebarUtility", "sidebarUtilityPanel"]);
/** "/" and "/projects" are the same page. */
export const canonicalPath = (path: string) => { const clean = trimTrailing(path, "/") || "/"; return clean === "/" ? "/projects" : clean; };

/**
 * Which item of a slide is the active one: exactly one, or none. Never more.
 *
 * Two things make an item active, and they are decided in this order:
 *
 * 1. It opens a slide the page is inside (its `branch` is on the open trail). If several items name that branch,
 *    the matching path disambiguates them.
 * 2. It is the page itself: same path, and every query parameter the item declares has that value in the URL. Parameters the item
 *    does not declare (a dialog, a filter, the open table) are the page's and are ignored. Where several items match, the one that
 *    declares the most parameters wins, so a slide's Overview (no parameters) is active only while none of its siblings
 *    (`?resourceView=storage`) is, and equal ties go to the first.
 *
 * An item that matches only because its siblings' differences were never compared is the bug this replaces: a slide with
 * Overview, Processes, Storage and Limits at one path, told apart by a query parameter, lit all four.
 */
export function activeItemIndex(items: readonly { readonly path: string; readonly branch?: string }[], input: { readonly current: string; readonly search: URLSearchParams; readonly trail: readonly string[] }): number {
  const current = canonicalPath(input.current);
  const onTrail = items.flatMap((item, index) => item.branch !== undefined && input.trail.includes(item.branch) ? [index] : []);
  if (onTrail.length === 1) return onTrail[0]!;
  if (onTrail.length > 1) {
    const own = onTrail.filter(index => { const path = canonicalPath(new URL(items[index]!.path, "http://item").pathname); return current === path || current.startsWith(`${path}/`); });
    return own[0] ?? -1;
  }
  let best = -1, bestCount = -1;
  items.forEach((item, index) => {
    const target = new URL(item.path, "http://item");
    if (canonicalPath(target.pathname) !== current) return;
    const declared = [...target.searchParams].filter(([key]) => !NAVIGATION_PARAMS.has(key));
    if (!declared.every(([key, value]) => input.search.get(key) === value)) return;
    if (declared.length > bestCount) { best = index; bestCount = declared.length; }
  });
  return best;
}

export function trailForLocation(panels: readonly Panel[], url: URL): string[] {
  let best: { score: number; ids: string[] } = { score: -1, ids: [] };
  const pathname = unmounted(url.pathname);
  const visit = (panel: Panel, ids: string[]) => {
    for (const item of panel.items) {
      const target = new URL(item.path, url.origin);
      const match = (trimTrailing(target.pathname, "/") || "/") === pathname && [...target.searchParams].every(([key, value]) => url.searchParams.get(key) === value);
      const trail = item.branch ? [...ids, item.branch] : ids;
      if (match && trail.length * 10 + target.searchParams.size > best.score) best = { score: trail.length * 10 + target.searchParams.size, ids: trail };
      if (item.branch) { const child = panels.find(value => value.id === item.branch); if (child && !ids.includes(child.id)) visit(child, trail); }
    }
  };
  visit(panels[0], []);
  const project = panels.find(panel => panel.id === "project");
  if (project && (pathname === project.path || pathname.startsWith(`${project.path}/`))) {
    best = { score: 10, ids: ["project"] };
    visit(project, ["project"]);
  }
  return best.ids;
}

export function trailForNavigation(panels: readonly Panel[], url: URL, declared: readonly string[]): Panel[] {
  const explicit = url.searchParams.get("sidebar");
  const inferred = trailForLocation(panels, url);
  const fallback = inferred.length ? inferred : declared;
  const trail = resolveTrail(panels, fallback, explicit);
  if (!explicit || !inferred.length) return trail;
  const requestedDepth = explicit.split("/").filter(id => id && id !== "projects").length;
  if (trail.length - 1 < requestedDepth) return resolveTrail(panels, fallback, null);
  if (trail[1]?.id !== "project" || inferred[0] !== "project") return trail;

  // Saved Project links can name a slide that used to contain this page. Recover its current home.
  const last = trail.at(-1)!;
  const current = unmounted(url.pathname);
  const hasPage = canonicalPath(new URL(last.path, url.origin).pathname) === canonicalPath(current)
    || activeItemIndex(last.items, { current, search: url.searchParams, trail: [] }) >= 0;
  return hasPage ? trail : resolveTrail(panels, fallback, null);
}
