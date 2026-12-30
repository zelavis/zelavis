import { trimTrailing } from "../src/trim.ts";
import { Effect } from "effect";
import { array, label, object, request, type Config, type Project } from "./api.ts";
import { buildContentTypeRows, type ContentTypeRow } from "./content-studio.ts";

/**
 * Navigation menus for the dashboard sidebar.
 *
 * Each Zelavis runtime — both the root Platform and every running native Zelavis App —
 * serves its own versioned, caller-filtered navigation tree at `GET /runtime/menu` with
 * instance-relative paths (`/auth`, `/database`, `/content/posts`, `/settings`).
 *
 * The host dashboard rebases a child Project's menu under `/projects/:projectId` and
 * overlays parent-owned Project controls (Domains, Platform-offered Marketplace) while
 * keeping Platform and Project workspaces in separate recursive slides.
 */
export interface MenuItemFallback {
  kind: "api-explorer" | "remote-ui" | "service-page";
  path?: string;
  summary?: string;
}

export interface MenuItem {
  id?: string;
  title: string;
  path: string;
  search?: Record<string, string>;
  items?: MenuItem[];
  access?: unknown;
  panelId?: string;
  icon?: string;
  target?: "native" | "service-page" | "external";
  contentVersion?: number;
  minDashboardVersion?: string;
  fallback?: MenuItemFallback;
  service?: { name: string; scope: "system" | "extension"; src?: string; bundle?: string };
}

export interface RuntimeMenuEnvelope {
  readonly menuType: string;
  readonly menuVersion: number;
  readonly zelavisVersion?: string;
  readonly contentVersion: number;
  readonly revision?: string;
  readonly items: MenuItem[];
}

type Requirement = {
  authenticated?: boolean;
  roles?: readonly string[];
  permissions?: readonly string[];
  scope?: { type?: string; projectId?: string; projectIdParam?: string; serviceName?: string };
};

function scopesMatch(requirement: Requirement, grant: Record<string, unknown>, projectId?: string) {
  const required = requirement.scope;
  const granted = object(grant.scope);
  if (!required) return !grant.scope || granted.type === "system";
  if (!grant.scope) return required.type === "system";
  if (required.type !== granted.type) return false;
  if (required.type === "project") {
    const id = required.projectId ?? (required.projectIdParam ? projectId : undefined);
    return id !== undefined && id === granted.projectId;
  }
  if (required.type === "service") {
    return required.serviceName !== undefined && required.serviceName === granted.serviceName;
  }
  return true;
}

function allows(access: unknown, requirement: Requirement, projectId?: string) {
  const principal = object(object(access).principal);
  const permissions = array(principal.permissions).map(String);
  const needsLogin = requirement.authenticated === true || Boolean(requirement.roles?.length) || Boolean(requirement.permissions?.length);
  if (needsLogin && (!principal.type || principal.type === "anonymous")) return false;
  if (requirement.roles?.length && !requirement.roles.some(role => array(principal.roles).includes(role))) return false;
  return (requirement.permissions ?? []).every(permission =>
    permissions.includes("*")
    || permissions.includes(permission)
    || array(principal.grants).map(object).some(grant =>
      (grant.permission === "*" || grant.permission === permission) && scopesMatch(requirement, grant, projectId)),
  );
}

/** True when the principal satisfies any requirement of the item; no access declared means everyone. */
export function canAccess(access: unknown, requirement: unknown, projectId?: string): boolean {
  if (!requirement) return true;
  const requirements = (Array.isArray(requirement) ? requirement : [requirement]) as Requirement[];
  return requirements.some(entry => allows(access, entry, projectId));
}

export function projectDomainAccess(projectId: string, manage = false, navigation = false) {
  const scope = { type: "project", projectId };
  const grant = (permission: string) => ({ scope, permissions: navigation ? ["project.view", permission] : [permission] });
  return manage ? [grant("project.domains.manage")] : [grant("project.domains.manage"), grant("project.domains.view")];
}

export function filterMenu(items: readonly MenuItem[], access: unknown, projectId?: string): MenuItem[] {
  return items
    .filter(item => canAccess(access, item.access, projectId))
    .map(({ access: _, ...item }) => ({
      ...item,
      ...(item.items ? { items: filterMenu(item.items, access, projectId) } : {}),
    }));
}

const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const servicePart = (name: string) => slug(name.replace(/^@/, "").replace(/^zelavis\//, ""));

/** A registered menu as an item (used for Platform-offered Project overlays and Managed App controls). */
function fromMenu(menu: Record<string, unknown>, serviceName: string | undefined, parents: string[] = []): MenuItem {
  const title = label(menu.title, "Service");
  const own = slug(title);
  const service = serviceName ? servicePart(serviceName) : undefined;
  const segments = [
    service && ((parents.length === 0 && service === own) || parents[0] === service) ? undefined : service,
    ...parents,
    parents.at(-1) === own ? undefined : own,
  ].filter(Boolean);
  const path = typeof menu.path === "string" ? menu.path : `/${segments.join("/")}`;
  const search = Object.fromEntries(Object.entries(object(menu.search)).filter(([, value]) => typeof value === "string")) as Record<string, string>;
  const children = array(menu.items).map(object).filter(item => item.disabled !== true).map(item => fromMenu(item, serviceName, [...parents, own]));
  return {
    title,
    path,
    ...(Object.keys(search).length ? { search } : {}),
    ...(children.length ? { items: children } : {}),
    ...(menu.access ? { access: menu.access } : {}),
  };
}

const menusOf = (service: Record<string, unknown>) =>
  (array(service.menus).length ? array(service.menus) : service.menu ? [service.menu] : []).map(object);

const surfaceOf = (menu: Record<string, unknown>, service: Record<string, unknown>) =>
  service.scope === "system" ? label(menu.surface ?? object(service.menu).surface, "core") : "extensions";

/** Reject non-relative, protocol, or parent-traversal paths from any runtime menu response. */
function sanitizeInstancePath(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return undefined;
  if (trimmed.split("/").some(seg => seg === "..")) return undefined;
  return trimmed;
}

/** Decode items returned by `GET /runtime/menu`, optionally rebasing every path under `mountPrefix`. */
export function parseRuntimeMenuItems(raw: unknown, mountPrefix = ""): MenuItem[] {
  const prefix = trimTrailing(mountPrefix, "/");
  const rebase = (path: string) => (prefix ? (path === "/" ? prefix : `${prefix}${path}`) : path);
  const convert = (list: unknown): MenuItem[] => {
    const out: MenuItem[] = [];
    for (const entry of array(list)) {
      const rec = object(entry);
      const title = typeof rec.title === "string" ? rec.title.trim() : "";
      const path = sanitizeInstancePath(rec.path);
      if (!title || !path) continue;
      const searchEntries = Object.entries(object(rec.search)).filter((pair): pair is [string, string] => typeof pair[1] === "string");
      const children = Array.isArray(rec.items) ? convert(rec.items) : undefined;
      const svc = object(rec.service);
      const target = rec.target === "service-page" || rec.target === "external" ? rec.target : "native";
      const fb = object(rec.fallback);
      const fallbackKind = fb.kind === "api-explorer" || fb.kind === "remote-ui" || fb.kind === "service-page" ? fb.kind : undefined;
      out.push({
        ...(typeof rec.id === "string" ? { id: rec.id } : {}),
        title,
        path: rebase(path),
        ...(searchEntries.length ? { search: Object.fromEntries(searchEntries) } : {}),
        ...(typeof rec.icon === "string" ? { icon: rec.icon } : {}),
        ...(typeof rec.panelId === "string" ? { panelId: rec.panelId } : {}),
        target,
        ...(typeof rec.contentVersion === "number" ? { contentVersion: rec.contentVersion } : {}),
        ...(typeof rec.minDashboardVersion === "string" ? { minDashboardVersion: rec.minDashboardVersion } : {}),
        ...(fallbackKind
          ? {
              fallback: {
                kind: fallbackKind,
                ...(typeof fb.path === "string" && sanitizeInstancePath(fb.path) ? { path: rebase(sanitizeInstancePath(fb.path)!) } : {}),
                ...(typeof fb.summary === "string" ? { summary: fb.summary } : {}),
              },
            }
          : {}),
        ...(typeof svc.name === "string" && (svc.scope === "system" || svc.scope === "extension")
          ? {
              service: {
                name: svc.name,
                scope: svc.scope,
                ...(typeof svc.src === "string" ? { src: svc.src } : {}),
                ...(typeof svc.bundle === "string" ? { bundle: svc.bundle } : {}),
              },
            }
          : {}),
        ...(children && children.length ? { items: children } : {}),
      });
    }
    return out;
  };
  return convert(raw);
}

/**
 * Decodes a full `GET /runtime/menu` payload including its versioned menu/content contract
 * (`menuType`, `menuVersion`, `contentContract.version`, `zelavisVersion`), tolerating older
 * runtimes that only return `schemaVersion` + `items`.
 */
export function parseRuntimeMenuEnvelope(raw: unknown, mountPrefix = ""): RuntimeMenuEnvelope {
  const rec = object(raw);
  const content = object(rec.contentContract);
  return {
    menuType: typeof rec.menuType === "string" ? rec.menuType : "slide-v1",
    menuVersion: typeof rec.menuVersion === "number" ? rec.menuVersion : (typeof rec.schemaVersion === "number" ? rec.schemaVersion : 1),
    ...(typeof rec.zelavisVersion === "string" ? { zelavisVersion: rec.zelavisVersion } : {}),
    contentVersion: typeof content.version === "number" ? content.version : 1,
    ...(typeof rec.revision === "string" ? { revision: rec.revision } : {}),
    items: parseRuntimeMenuItems(rec.items, mountPrefix),
  };
}

/** Finds the menu item matching a normalized pathname (used for forward-compatible version-skew screens). */
export function findMenuItemForPath(items: readonly MenuItem[], pathname: string): MenuItem | undefined {
  const target = trimTrailing(pathname, "/") || "/";
  for (const item of items) {
    if ((trimTrailing(item.path, "/") || "/") === target) return item;
    if (item.items) {
      const found = findMenuItemForPath(item.items, target);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * Rebases a child Zelavis Project's `/runtime/menu` items under `/projects/:projectId`
 * and overlays parent-control-plane items owned by the Platform (Domains, Platform-offered Marketplace).
 */
export function rebaseProjectMenu(
  rawChildItems: unknown,
  options: { readonly control: Config; readonly project: Project },
): MenuItem[] {
  const { control, project } = options;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const at = (path: string) => (path === "/" ? base : `${base}${path}`);
  const items = parseRuntimeMenuItems(rawChildItems, base);

  // 1. Overlay parent-owned Domains inside the Project's Server slide (Edge TLS/DNS live on the parent Platform).
  const domainsAccess = projectDomainAccess(project.id, false, true);
  if (canAccess(control.access, domainsAccess, project.id)) {
    const domainsItem: MenuItem = { id: "domains", title: "Domains", path: at("/domains"), icon: "domains", target: "native" };
    const serverIndex = items.findIndex(item => item.path === at("/backend") || item.id === "server");
    if (serverIndex >= 0) {
      const server = items[serverIndex]!;
      const children = [...(server.items ?? [])];
      if (!children.some(child => child.path === at("/domains"))) {
        // Place Domains in the same canonical Server order as Platform:
        // Overview -> Database -> Storage -> Workloads -> Domains -> ...
        const afterPaths = new Set([at("/backend"), at("/database"), at("/storage"), at("/workloads")]);
        let insertAt = 0;
        children.forEach((child, idx) => {
          if (afterPaths.has(child.path)) insertAt = idx + 1;
        });
        children.splice(insertAt, 0, domainsItem);
      }
      items[serverIndex] = { ...server, items: children };
    } else {
      items.push({ id: "server", title: "Server", path: at("/backend"), icon: "server", target: "native", items: [domainsItem] });
    }
  }

  // 2. Overlay trusted Platform-offered Project-surface system menus (`root`, `core`, `settings`), never `platform` or extensions.
  const offeredBySurface = (surface: "root" | "core" | "settings"): MenuItem[] => {
    const raw = array(control.services)
      .map(object)
      .filter(svc => svc.scope === "system" && svc.name !== "@zelavis/ui")
      .flatMap(svc =>
        menusOf(svc)
          .filter(menu => surfaceOf(menu, svc) === surface && menu.path !== "/")
          .map(menu => {
            const item = fromMenu(menu, label(svc.name, ""));
            const prefixed = (node: MenuItem): MenuItem => ({
              ...node,
              path: node.path.startsWith(base) ? node.path : at(node.path),
              ...(node.items ? { items: node.items.map(prefixed) } : {}),
            });
            return prefixed(item);
          }),
      );
    return filterMenu(raw, control.access, project.id);
  };

  for (const extra of offeredBySurface("root")) {
    if (items.some(item => item.path === extra.path)) continue;
    const authIdx = items.findIndex(item => item.id === "auth" || item.title === "Auth");
    const homeIdx = items.findIndex(item => item.path === base);
    const insertAt = authIdx >= 0 ? authIdx + 1 : homeIdx >= 0 ? homeIdx + 1 : 0;
    items.splice(insertAt, 0, { ...extra, icon: extra.path === at("/marketplace") ? "marketplace" : extra.icon });
  }
  const offeredCore = offeredBySurface("core");
  if (offeredCore.length > 0) {
    const serverIndex = items.findIndex(item => item.path === at("/backend") || item.id === "server");
    if (serverIndex >= 0) {
      const server = items[serverIndex]!;
      const children = [...(server.items ?? [])];
      for (const extra of offeredCore) {
        if (!children.some(child => child.path === extra.path)) children.push(extra);
      }
      items[serverIndex] = { ...server, items: children };
    }
  }
  const offeredSettings = offeredBySurface("settings");
  if (offeredSettings.length > 0) {
    const settingsIndex = items.findIndex(item => item.path === at("/settings") || item.id === "settings");
    if (settingsIndex >= 0) {
      const settings = items[settingsIndex]!;
      const children = [...(settings.items ?? [])];
      for (const extra of offeredSettings) {
        if (!children.some(child => child.path === extra.path)) children.push(extra);
      }
      items[settingsIndex] = { ...settings, items: children };
    }
  }

  return items;
}

/** Parent-owned Project shell shown while a native Zelavis App is stopped (not running its own runtime yet). */
export function stoppedProjectMenu(control: Config, project: Project): MenuItem[] {
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const at = (path: string) => (path === "/" ? base : `${base}${path}`);
  const projectAccess = (permission: string) => ({ permissions: [permission], scope: { type: "project", projectId: project.id } });
  const domains = { title: "Domains", path: at("/domains"), access: projectDomainAccess(project.id, false, true) };
  const canSeeDomains = canAccess(control.access, domains.access, project.id);
  return filterMenu([
    { title: "Overview", path: base, icon: "overview", access: projectAccess("project.view") },
    ...(canSeeDomains
      ? [{ title: "Server", path: at("/backend"), icon: "server", access: projectAccess("project.view"), items: [{ title: "Overview", path: at("/backend") }, domains] }]
      : []),
    { title: "Settings", path: at("/settings"), icon: "settings", access: projectAccess("project.settings.manage"), items: [{ title: "Project Settings", path: at("/settings") }] },
  ], control.access, project.id);
}

/** Managed apps (WordPress, PrestaShop, TYPO3, etc.) use hosting controls and reveal native sections only when `used: true`. */
export function managedProjectMenu(input: {
  control: Config;
  project: Project;
  runtime?: Config;
  content: readonly ContentTypeRow[];
  tables: readonly Record<string, unknown>[];
  workloads: Readonly<Record<string, readonly { id: string; name: string }[]>>;
}): MenuItem[] {
  const { project, runtime } = input;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const at = (path: string) => (path === "/" ? base : `${base}${path}`);
  const capabilities = object(runtime?.capabilities);
  const used = (name: string) => object(capabilities[name]).available === true && object(capabilities[name]).used === true;
  const projectAccess = (permission: string) => ({ permissions: [permission], scope: { type: "project", projectId: project.id } });
  const admin = label(object(object(project.recipe).managed).adminTitle, "App Admin");
  const domains = { title: "Domains", path: at("/domains"), access: projectDomainAccess(project.id, false, true) };
  const runtimeServices = array(runtime?.services).map(object);
  const offeredNames = new Set(runtimeServices.map(svc => label(svc.name, "")));
  const services = [
    ...runtimeServices,
    ...array(input.control.services).map(object).filter(svc => svc.scope === "system" && svc.name !== "@zelavis/ui" && !offeredNames.has(label(svc.name, ""))),
  ];
  const prefixed = (item: MenuItem): MenuItem => ({
    ...item,
    path: item.path.startsWith(base) ? item.path : at(item.path),
    ...(item.items ? { items: item.items.map(prefixed) } : {}),
  });

  const tableTitle = (entry: Record<string, unknown>) => {
    const search = object(entry.search);
    return search.databaseTenant === "zelavis-app" && typeof search.databaseTable === "string" ? search.databaseTable : label(entry.title);
  };
  const pluginTable = (entry: Record<string, unknown>) => String(object(entry.search).databaseTenant ?? "").startsWith("service:");
  const asItem = (entry: Record<string, unknown>, title: string) => ({
    title,
    path: at("/database"),
    search: Object.fromEntries(Object.entries(object(entry.search)).filter(([, value]) => typeof value === "string")) as Record<string, string>,
  });
  const userTables = input.tables.filter(entry => !object(entry.search).databaseSystemView);
  const tableItems = userTables.filter(entry => !pluginTable(entry)).map(entry => asItem(entry, tableTitle(entry)));
  const pluginItems = userTables.filter(pluginTable).map(entry => asItem(entry, label(entry.title).replace(/^service:/u, "")));
  const systemItems = input.tables
    .filter(entry => object(entry.search).databaseSystemView)
    .map(entry => ({
      title: label(entry.title).replace(/^System · /u, ""),
      path: at("/database"),
      search: Object.fromEntries(Object.entries(object(entry.search)).filter(([key, value]) => key !== "databaseTenant" && typeof value === "string")) as Record<string, string>,
    }));
  const workloadList = (kind: string) => (input.workloads[kind] ?? []).map(entry => ({ title: entry.name, path: at(`/workloads/${kind}/${encodeURIComponent(entry.id)}`) }));

  const nativeItems: MenuItem[] = [
    ...(used("auth") ? [{ title: "Auth", path: at("/auth"), access: projectAccess("project.settings.manage") }] : []),
    ...(used("database")
      ? [{
          title: "Database",
          path: at("/database"),
          items: [
            { title: "Create Table", path: at("/database"), search: { databaseDialog: "create-table" }, access: projectAccess("project.runtime.manage") },
            { title: "Tenants", path: at("/database/tenants") },
            { title: "Cross-Tenant Indexes", path: at("/database/cross-tenant-indexes") },
            { title: "Shards", path: at("/database/shards") },
            { title: "Images", path: at("/database/images") },
            ...tableItems,
            ...(pluginItems.length ? [{ title: "Plugin Tables", path: at("/database"), search: pluginItems[0].search, items: pluginItems }] : []),
            ...(systemItems.length ? [{ title: "System Tables", path: at("/database"), search: systemItems[0].search, items: systemItems }] : []),
          ],
        }]
      : []),
    ...(used("storage") ? [{ title: "Storage", path: at("/storage") }] : []),
    ...(used("workloads")
      ? [{
          title: "Workloads",
          path: at("/workloads"),
          items: [
            { title: "Functions", path: at("/workloads/functions"), items: [{ title: "Add Function", path: at("/workloads/new") }, ...workloadList("functions")] },
            { title: "Jobs", path: at("/workloads/jobs"), ...(workloadList("jobs").length ? { items: workloadList("jobs") } : {}) },
            { title: "Schedules", path: at("/workloads/schedules"), ...(workloadList("schedules").length ? { items: workloadList("schedules") } : {}) },
            { title: "Webhooks", path: at("/workloads/webhooks"), ...(workloadList("webhooks").length ? { items: workloadList("webhooks") } : {}) },
            { title: "Entities", path: at("/workloads/entities"), ...(workloadList("entities").length ? { items: workloadList("entities") } : {}) },
            { title: "Rooms", path: at("/workloads/rooms"), ...(workloadList("rooms").length ? { items: workloadList("rooms") } : {}) },
            { title: "Logs", path: at("/workloads/logs") },
            { title: "Settings", path: at("/workloads/settings") },
          ],
        }]
      : []),
  ];

  const accounts: MenuItem[] = used("auth")
    ? [
        { title: "Users", path: at("/users"), access: projectAccess("project.users.manage") },
        { title: "Roles", path: at("/roles"), access: projectAccess("project.users.manage") },
      ]
    : [];
  const contentItems: MenuItem[] = [
    { title: "All Content Types", path: at("/content") },
    { title: "Add Content Type", path: at("/content/new") },
    ...input.content.map(row => ({
      title: row.label,
      path: at(`/content/${encodeURIComponent(row.name)}`),
      items: [
        { title: "Entries", path: at(`/content/${encodeURIComponent(row.name)}`) },
        { title: "Fields", path: at(`/content/${encodeURIComponent(row.name)}/fields`) },
      ],
    })),
  ];
  const appItems: MenuItem[] = [
    ...(used("database") ? [{ title: "Content", path: at("/content"), items: contentItems, access: projectAccess("project.content.read") }] : []),
    ...(used("storage") ? [{ title: "Media", path: at("/media"), access: projectAccess("project.media.manage") }] : []),
  ];

  return filterMenu([
    { title: "Overview", path: base },
    domains,
    { title: "Files", path: at("/files") },
    { title: "App database", path: at("/app-database") },
    { title: "Setup", path: at("/setup") },
    { title: "Backups", path: at("/backups") },
    { title: "Logs", path: at("/logs") },
    { title: "Updates", path: at("/updates") },
    { title: admin, path: at("/admin") },
    ...accounts,
    ...appItems,
    ...(nativeItems.length ? [{ title: "Server", path: at("/backend"), icon: "server", items: nativeItems, access: projectAccess("project.view") }] : []),
    ...services.flatMap(service =>
      menusOf(service)
        .filter(menu => surfaceOf(menu, service) !== "platform" && menu.path !== "/")
        .map(menu => prefixed(fromMenu(menu, label(service.name, "")))),
    ),
  ], input.control.access, project.id);
}

/** Loads the Platform's own versioned, caller-filtered menu directly from `GET /runtime/menu`. */
export const loadPlatformMenu = Effect.fn("ui.loadPlatformMenu")(function*(config: Config) {
  const response = yield* request(`${config.api.basePath}/runtime/menu`);
  return parseRuntimeMenuItems(object(response).items);
});

/**
 * Loads a Project's sidebar menu:
 * - Running native Zelavis App: fetches `GET /runtime/menu` from that Project's own Zelavis runtime version in 1 call.
 * - Stopped native Zelavis App: renders parent-owned controls (`Overview`, `Domains`, `Settings`).
 * - Managed App (WordPress, etc.): renders hosting controls and reveals native capabilities only when `used: true`.
 */
export const loadProjectMenu = Effect.fn("ui.loadProjectMenu")(function*(control: Config, project: Project, runtime?: Config) {
  const managed = Object.keys(object(object(project.recipe).managed)).length > 0;
  if (managed) {
    if (!runtime) return managedProjectMenu({ control, project, content: [], tables: [], workloads: {} });
    const api = runtime.api.basePath;
    const capabilities = object(runtime.capabilities);
    const used = (name: string) => object(capabilities[name]).available === true && object(capabilities[name]).used === true;
    const soft = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.catch(() => Effect.succeed(fallback)));
    const [collections, schemas, settings, tables, workloads] = yield* Effect.all([
      used("database") ? soft(request(`${api}/database/documents/collections?tenantId=zelavis-app`), {}) : Effect.succeed({}),
      used("database") ? soft(request(`${api}/database/schemas/collections?tenantId=zelavis-app`), {}) : Effect.succeed({}),
      used("database") ? soft(request(`${api}/runtime/settings`), {}) : Effect.succeed({}),
      used("database") ? soft(request(`${api}/database/menu/tables`), {}) : Effect.succeed({}),
      used("workloads") ? soft(request(`${api}/workloads?projectId=${encodeURIComponent(project.id)}`), {}) : Effect.succeed({}),
    ], { concurrency: 5 });
    const preferences = object(object(object(settings).preferences).content);
    const content = buildContentTypeRows(
      array(object(collections).collections).map(object).map(entry => ({
        name: label(entry.name, ""),
        surface: typeof entry.surface === "string" ? entry.surface : undefined,
        documentCount: Number(entry.documentCount) || 0,
        tenantId: label(entry.tenantId, "zelavis-app"),
      })),
      array(object(schemas).collections).map(object).map(entry => ({
        collection: label(entry.collection, ""),
        activeVersion: typeof entry.activeVersion === "number" ? entry.activeVersion : null,
        versions: array(entry.versions).filter((value): value is number => typeof value === "number"),
      })),
      {
        pinnedTypes: array(preferences.pinnedTypes).map(String),
        labels: Object.fromEntries(Object.entries(object(preferences.labels)).filter(([, value]) => typeof value === "string")) as Record<string, string>,
      },
    );
    const grouped: Record<string, { id: string; name: string }[]> = { functions: [], jobs: [], schedules: [], webhooks: [], entities: [], rooms: [] };
    const plural: Record<string, string> = { function: "functions", job: "jobs", schedule: "schedules", webhook: "webhooks", entity: "entities", room: "rooms" };
    for (const entry of array(object(workloads).workloads).map(object)) {
      grouped[plural[label(entry.type, "")] ?? "functions"]?.push({ id: label(entry.id, ""), name: label(entry.name) });
    }
    return managedProjectMenu({ control, project, runtime, content, tables: array(object(tables).items).map(object), workloads: grouped });
  }

  if (!runtime) {
    return stoppedProjectMenu(control, project);
  }

  const response = yield* request(`${runtime.api.basePath}/runtime/menu?projectId=${encodeURIComponent(project.id)}`);
  return rebaseProjectMenu(object(response).items, { control, project });
});
