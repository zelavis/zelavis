import * as Effect from "effect/Effect";
import { isRecord } from "../core/json-validation.js";
import type {
  ZelavisAccessRequirement,
  ZelavisAccessScope,
  ZelavisPrincipal,
} from "../core/runtime/contracts.js";
import { integration, present } from "../core/runtime/effect-boundary.js";
import { principalHasPermission } from "../core/runtime/request-dispatcher.js";
import type { DatabaseRuntimeApi } from "../db/runtime-api.js";
import {
  APP_TENANT_ID,
  AUTH_TENANT_ID,
  isReservedCollectionName,
  LEGACY_AUTH_SETTINGS_TENANT_ID,
  SYSTEM_TENANT_ID,
} from "../db/naming.js";
import { collectionToSystemNamespace } from "../db/system-store.js";
import { tenantOfPartition } from "../db/topology.js";
import type { ZelavisSystemStore } from "../system-store.js";
import type { WorkloadsStore } from "../app/workloads/workloads-service.js";
import { ZELAVIS_VERSION } from "../version.js";

/**
 * Unified Runtime Menu Engine (`GET /runtime/menu`).
 *
 * Every Zelavis instance — whether it runs as a root Platform (`role: "platform"`),
 * a native Zelavis App Project (`role: "project"`), or a recursive sub-Zelavis —
 * owns and serves its own versioned navigation structure from one canonical builder.
 *
 * Design invariants:
 * - Paths are ALWAYS instance-relative (`/auth`, `/database`, `/content/posts`, `/settings`).
 *   A host dashboard rebases a child instance's menu under its mount prefix
 *   (`/projects/:id`, or `/projects/:a/projects/:b` recursively).
 * - Every item declares `target` (`"native" | "service-page" | "external"`) so a host
 *   dashboard on version X can gracefully handle menus from a child instance on version Y.
 * - Authorization is enforced server-side against the authenticated caller's principal.
 * - Only `system`-scoped services may contribute to privileged surfaces; extensions
 *   (`scope !== "system"`) are always quarantined under Extensions.
 */

export type ZelavisRuntimeMenuTarget = "native" | "service-page" | "external";

export const RUNTIME_MENU_TYPE = "slide-v1" as const;
export const RUNTIME_MENU_VERSION = 1 as const;
export const RUNTIME_CONTENT_CONTRACT_TYPE = "zelavis.content" as const;
export const RUNTIME_CONTENT_CONTRACT_VERSION = 1 as const;

export interface ZelavisRuntimeMenuItemFallback {
  readonly kind: "api-explorer" | "remote-ui" | "service-page";
  readonly path?: string;
  readonly summary?: string;
}

export interface ZelavisRuntimeMenuServiceRef {
  readonly name: string;
  readonly scope: "system" | "extension";
  readonly src?: string;
  readonly bundle?: string;
}

export interface ZelavisRuntimeMenuItem {
  readonly id: string;
  readonly title: string;
  /** Instance-relative path starting with `/` (never `//`). */
  readonly path: string;
  readonly search?: Readonly<Record<string, string>>;
  readonly icon?: string;
  readonly panelId?: string;
  readonly target: ZelavisRuntimeMenuTarget;
  /** Optional content schema version & fallback hint so older or newer host dashboards degrade gracefully. */
  readonly contentVersion?: number;
  readonly minDashboardVersion?: string;
  readonly fallback?: ZelavisRuntimeMenuItemFallback;
  readonly service?: ZelavisRuntimeMenuServiceRef;
  readonly items?: readonly ZelavisRuntimeMenuItem[];
}

export interface ZelavisRuntimeContentContract {
  readonly type: typeof RUNTIME_CONTENT_CONTRACT_TYPE;
  readonly version: typeof RUNTIME_CONTENT_CONTRACT_VERSION;
}

export interface ZelavisRuntimeMenuResponse {
  readonly format: "zelavis.runtime-menu";
  readonly schemaVersion: 1;
  readonly menuType: typeof RUNTIME_MENU_TYPE;
  readonly menuVersion: typeof RUNTIME_MENU_VERSION;
  readonly contentContract: ZelavisRuntimeContentContract;
  readonly zelavisVersion: string;
  readonly role: "platform" | "project";
  readonly revision: string;
  readonly items: readonly ZelavisRuntimeMenuItem[];
}

export interface SerializedServiceForMenu {
  readonly name: string;
  readonly scope: "system" | "extension";
  readonly menu?: unknown;
  readonly menus?: readonly unknown[];
}

export interface BuildRuntimeMenuInput {
  readonly role: "platform" | "project";
  readonly zelavisVersion?: string;
  readonly principal?: ZelavisPrincipal;
  readonly capabilities: Readonly<Record<string, { readonly available: boolean; readonly used?: boolean }>>;
  readonly services: readonly SerializedServiceForMenu[];
  readonly systemStore?: ZelavisSystemStore;
  readonly database?: DatabaseRuntimeApi;
  readonly workloadsStore?: WorkloadsStore;
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Optional Project ID filter for workloads on single-project runtimes. */
  readonly projectId?: string;
  /** When `false`, skips dynamic tables/content/workloads/namespaces and returns the structural skeleton. */
  readonly includeDynamic?: boolean;
}

interface InternalMenuItem {
  readonly id?: string;
  readonly title: string;
  readonly path: string;
  readonly search?: Readonly<Record<string, string>>;
  readonly icon?: string;
  readonly panelId?: string;
  readonly target?: ZelavisRuntimeMenuTarget;
  readonly contentVersion?: number;
  readonly minDashboardVersion?: string;
  readonly fallback?: ZelavisRuntimeMenuItemFallback;
  readonly service?: ZelavisRuntimeMenuServiceRef;
  readonly access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[];
  readonly items?: readonly InternalMenuItem[];
}

const INTERNAL_CONTENT_COLLECTIONS = new Set(["zelavis_system"]);

function isSystemCollectionName(name: string): boolean {
  return INTERNAL_CONTENT_COLLECTIONS.has(name) || isReservedCollectionName(name) || name.startsWith("zelavis_");
}

function slug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function serviceSlug(name: string): string {
  return slug(name.replace(/^@/, "").replace(/^zelavis\//, ""));
}

function readLabel(value: unknown, fallback = "—"): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function compareCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isDatabaseTenantVisible(tenantId: string): boolean {
  const base = tenantOfPartition(tenantId);
  return base !== AUTH_TENANT_ID && base !== LEGACY_AUTH_SETTINGS_TENANT_ID;
}

function isAuthenticatedPrincipal(principal: ZelavisPrincipal | undefined): boolean {
  return principal !== undefined && principal.type !== "anonymous";
}

function principalHasRole(principal: ZelavisPrincipal | undefined, role: string): boolean {
  return Boolean(principal?.roles?.includes(role));
}

function normalizeScopeForCheck(
  scope: ZelavisAccessRequirement["scope"],
  role: "platform" | "project",
): ZelavisAccessScope | undefined {
  if (!scope) return undefined;
  if (scope.type === "system") return { type: "system" };
  if (scope.type === "service") {
    return scope.serviceName ? { type: "service", serviceName: scope.serviceName } : undefined;
  }
  if (scope.type === "project") {
    // Inside a Project runtime, proxy-forwarded project grants are already scoped to this instance.
    if (role === "project") return undefined;
    return scope.projectId ? { type: "project", projectId: scope.projectId } : undefined;
  }
  return undefined;
}

function satisfiesRequirement(
  principal: ZelavisPrincipal | undefined,
  requirement: ZelavisAccessRequirement,
  role: "platform" | "project",
): boolean {
  const needsAuth =
    requirement.authenticated === true ||
    Boolean(requirement.roles?.length) ||
    Boolean(requirement.permissions?.length);
  if (needsAuth && !isAuthenticatedPrincipal(principal)) return false;
  if (requirement.roles?.length && !requirement.roles.some((r) => principalHasRole(principal, r))) {
    return false;
  }
  const scope = normalizeScopeForCheck(requirement.scope, role);
  return (requirement.permissions ?? []).every((permission) =>
    principalHasPermission(principal, permission, scope),
  );
}

function canSeeAccess(
  principal: ZelavisPrincipal | undefined,
  access: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[] | undefined,
  role: "platform" | "project",
): boolean {
  if (!access) return true;
  const list = Array.isArray(access) ? access : [access];
  return list.some((req) => satisfiesRequirement(principal, req, role));
}

function sanitizeMenuPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "/";
  return trimmed;
}

function menusOfService(service: SerializedServiceForMenu): Record<string, unknown>[] {
  const list = Array.isArray(service.menus) && service.menus.length > 0
    ? service.menus
    : service.menu !== undefined
      ? [service.menu]
      : [];
  return list.filter(isRecord);
}

/**
 * Only `system`-scoped services may choose their surface; extensions are always
 * quarantined under `"extensions"`.
 */
function surfaceOfMenu(menu: Record<string, unknown>, service: SerializedServiceForMenu): string {
  if (service.scope !== "system") return "extensions";
  const topMenu = isRecord(service.menu) ? service.menu : undefined;
  const candidate = typeof menu.surface === "string"
    ? menu.surface
    : typeof topMenu?.surface === "string"
      ? topMenu.surface
      : "core";
  return candidate;
}

function fromRegisteredMenu(
  menu: Record<string, unknown>,
  service: SerializedServiceForMenu,
  parents: readonly string[] = [],
): InternalMenuItem {
  const title = readLabel(menu.title, "Service");
  const own = slug(title);
  const svc = serviceSlug(service.name);
  const segments = [
    svc && ((parents.length === 0 && svc === own) || parents[0] === svc) ? undefined : svc,
    ...parents,
    parents.at(-1) === own ? undefined : own,
  ].filter((part): part is string => Boolean(part));
  const path = typeof menu.path === "string" ? sanitizeMenuPath(menu.path) : `/${segments.join("/")}`;
  const rawSearch = isRecord(menu.search) ? menu.search : undefined;
  const search = rawSearch
    ? Object.fromEntries(
        Object.entries(rawSearch).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      )
    : undefined;
  const rawPage = isRecord(menu.page) ? menu.page : undefined;
  const isServicePage = Boolean(rawPage && (typeof rawPage.src === "string" || typeof rawPage.file === "string"));
  const children = Array.isArray(menu.items)
    ? menu.items
        .filter(isRecord)
        .filter((item) => item.disabled !== true)
        .map((item) => fromRegisteredMenu(item, service, [...parents, own]))
    : [];
  const rawAccess = menu.access as ZelavisAccessRequirement | readonly ZelavisAccessRequirement[] | undefined;

  return {
    title,
    path,
    ...(search && Object.keys(search).length > 0 ? { search } : {}),
    target: isServicePage ? "service-page" : "native",
    ...(isServicePage
      ? {
          service: {
            name: service.name,
            scope: service.scope,
            ...(typeof rawPage?.src === "string" ? { src: rawPage.src } : {}),
            ...(typeof rawPage?.bundle === "string" ? { bundle: rawPage.bundle } : {}),
          },
        }
      : {}),
    ...(children.length > 0 ? { items: children } : {}),
    ...(rawAccess ? { access: rawAccess } : {}),
  };
}

function iconForPath(path: string, explicit?: string): string | undefined {
  if (explicit) return explicit;
  if (path === "/projects") return "projects";
  if (path === "/") return "overview";
  if (path === "/auth" || path === "/users" || path === "/roles") return "auth";
  if (path === "/marketplace") return "marketplace";
  if (path === "/server" || path === "/backend") return "server";
  if (path === "/database" || path === "/server/database") return "database";
  if (path === "/storage" || path === "/server/storage") return "storage";
  if (path === "/workloads" || path === "/server/workloads") return "workloads";
  if (path === "/domains" || path === "/server/domains") return "domains";
  if (path === "/resources" || path === "/server/resources") return "resources";
  if (path === "/fabric" || path === "/server/fabric") return "fabric";
  if (path === "/isolation" || path === "/server/isolation") return "isolation";
  if (path === "/security" || path === "/server/security") return "security";
  if (path === "/backups" || path === "/server/backups") return "backups";
  if (path === "/logs" || path === "/server/logs") return "logs";
  if (path === "/terminal" || path === "/server/terminal") return "terminal";
  if (path === "/content") return "content";
  if (path === "/media") return "media";
  if (path === "/frontend") return "frontend";
  if (path === "/services" || path === "/extensions") return "extensions";
  if (path === "/assistant") return "assistant";
  if (path === "/settings") return "settings";
  return undefined;
}

function finalizeMenuItems(
  items: readonly InternalMenuItem[],
  principal: ZelavisPrincipal | undefined,
  role: "platform" | "project",
  parentPrefix = "",
): ZelavisRuntimeMenuItem[] {
  const out: ZelavisRuntimeMenuItem[] = [];
  const usedIds = new Set<string>();
  for (const item of items) {
    if (!canSeeAccess(principal, item.access, role)) continue;
    const baseId = item.id ?? `${parentPrefix ? `${parentPrefix}.` : ""}${slug(item.title) || "item"}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    const children = item.items ? finalizeMenuItems(item.items, principal, role, id) : undefined;
    const icon = iconForPath(item.path, item.icon);
    out.push({
      id,
      title: item.title,
      path: sanitizeMenuPath(item.path),
      ...(item.search && Object.keys(item.search).length > 0 ? { search: item.search } : {}),
      ...(icon ? { icon } : {}),
      ...(item.panelId ? { panelId: item.panelId } : {}),
      target: item.target ?? "native",
      ...(item.contentVersion !== undefined ? { contentVersion: item.contentVersion } : {}),
      ...(item.minDashboardVersion ? { minDashboardVersion: item.minDashboardVersion } : {}),
      ...(item.fallback ? { fallback: item.fallback } : {}),
      ...(item.service ? { service: item.service } : {}),
      ...(children && children.length > 0 ? { items: children } : {}),
    });
  }
  return out;
}

/** Deterministic 64-bit FNV-1a hex digest (runtime-neutral, zero `node:crypto` imports). */
function computeMenuRevision(payload: unknown): string {
  const text = JSON.stringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function loadDynamicPlatformNamespaces(
  systemStore: ZelavisSystemStore | undefined,
  principal: ZelavisPrincipal | undefined,
): Effect.Effect<readonly string[]> {
  if (
    !systemStore ||
    !principalHasPermission(principal, "server.database.inspect", { type: "system" })
  ) {
    return Effect.succeed([]);
  }
  return integration(() => systemStore.namespaces()).pipe(
    Effect.map((list) => list.map((entry) => entry.namespace)),
    Effect.catch(() => Effect.succeed([] as readonly string[])),
  );
}

interface DynamicProjectMenuData {
  readonly tables: readonly InternalMenuItem[];
  readonly pluginTables: readonly InternalMenuItem[];
  readonly systemTables: readonly InternalMenuItem[];
  readonly contentTypes: readonly { readonly name: string; readonly label: string }[];
  readonly workloads: Readonly<Record<string, readonly { readonly id: string; readonly name: string }[]>>;
}

const EMPTY_DYNAMIC_PROJECT: DynamicProjectMenuData = {
  tables: [],
  pluginTables: [],
  systemTables: [],
  contentTypes: [],
  workloads: { functions: [], jobs: [], schedules: [], webhooks: [], entities: [], rooms: [] },
};

interface DynamicDatabaseMenu {
  readonly tables: readonly InternalMenuItem[];
  readonly pluginTables: readonly InternalMenuItem[];
  readonly systemTables: readonly InternalMenuItem[];
}

const EMPTY_DYNAMIC_DATABASE: DynamicDatabaseMenu = {
  tables: [],
  pluginTables: [],
  systemTables: [],
};

function loadDynamicDatabaseMenu(
  database: DatabaseRuntimeApi | undefined,
  basePath: string,
  principal: ZelavisPrincipal | undefined,
): Effect.Effect<DynamicDatabaseMenu, never> {
  return Effect.gen(function* () {
    const canRead =
      principalHasPermission(principal, "database.read") ||
      principalHasPermission(principal, "database.inspect") ||
      principalHasPermission(principal, "server.database.inspect", { type: "system" });
    if (!database || !canRead) return EMPTY_DYNAMIC_DATABASE;

    const tables: InternalMenuItem[] = [];
    const pluginTables: InternalMenuItem[] = [];
    const systemTables: InternalMenuItem[] = [];

    const partitions = yield* integration(() => database.partitions()).pipe(
      Effect.catch(() => Effect.succeed([] as readonly string[])),
    );
    const visibleTenants = partitions.filter(isDatabaseTenantVisible);
    const several = visibleTenants.length > 1;

    for (const tenantId of visibleTenants) {
      const collections = yield* integration(() =>
        database.forTenant(tenantId).documents.listCollections(),
      ).pipe(Effect.catch(() => Effect.succeed([])));
      const sorted = [...collections].sort((a, b) => a.name.localeCompare(b.name));
      for (const col of sorted) {
        const isPlugin = tenantId.startsWith("service:");
        const isSystemTenant = tenantId === SYSTEM_TENANT_ID;
        const itemTitle = isSystemTenant
          ? collectionToSystemNamespace(col.name)
          : isPlugin
            ? `${tenantId.replace(/^service:/u, "")} · ${col.name}`
            : tenantId === APP_TENANT_ID
              ? col.name
              : several
                ? `${tenantId} · ${col.name}`
                : col.name;
        const entry: InternalMenuItem = {
          title: itemTitle,
          path: basePath,
          search: { databaseTenant: tenantId, databaseTable: col.name },
        };
        if (isSystemTenant || isSystemCollectionName(col.name)) systemTables.push(entry);
        else if (isPlugin) pluginTables.push(entry);
        else tables.push(entry);
      }
    }

    const ownTenant = typeof principal?.metadata?.tenantId === "string" ? principal.metadata.tenantId : undefined;
    const viewTenant = visibleTenants[0] ?? (ownTenant && isDatabaseTenantVisible(ownTenant) ? ownTenant : undefined);
    if (viewTenant) {
      const views = database.forTenant(viewTenant).systemViews.list();
      for (const view of views) {
        systemTables.push({
          title: view.title,
          path: basePath,
          search: { databaseSystemView: view.name },
        });
      }
    }

    return { tables, pluginTables, systemTables };
  });
}

function loadDynamicProjectData(input: {
  readonly database?: DatabaseRuntimeApi;
  readonly workloadsStore?: WorkloadsStore;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly principal?: ZelavisPrincipal;
  readonly projectId?: string;
}): Effect.Effect<DynamicProjectMenuData> {
  return Effect.gen(function* () {
    const tables: InternalMenuItem[] = [];
    const pluginTables: InternalMenuItem[] = [];
    const systemTables: InternalMenuItem[] = [];
    const contentTypes: { name: string; label: string }[] = [];
    const workloads: Record<string, { id: string; name: string }[]> = {
      functions: [],
      jobs: [],
      schedules: [],
      webhooks: [],
      entities: [],
      rooms: [],
    };

    const { database, workloadsStore, settings, principal, projectId } = input;
    const dbMenu = yield* loadDynamicDatabaseMenu(database, "/database", principal);
    tables.push(...dbMenu.tables);
    pluginTables.push(...dbMenu.pluginTables);
    systemTables.push(...dbMenu.systemTables);

    if (database && principalHasPermission(principal, "database.read")) {
      // Content Studio types on the App's default tenant
      const appCollections = yield* integration(() =>
        database.forTenant(APP_TENANT_ID).documents.listCollections(),
      ).pipe(Effect.catch(() => Effect.succeed([])));
      const prefs = isRecord(settings) && isRecord(settings.preferences) && isRecord(settings.preferences.content)
        ? settings.preferences.content
        : undefined;
      const pinnedList = Array.isArray(prefs?.pinnedTypes)
        ? prefs.pinnedTypes.filter((v): v is string => typeof v === "string")
        : [];
      const pinnedIndex = new Map(pinnedList.map((name, idx) => [name, idx] as const));
      const labels = isRecord(prefs?.labels) ? prefs.labels : {};

      const rows = appCollections
        .filter((col) => !INTERNAL_CONTENT_COLLECTIONS.has(col.name) && col.surface === "content-studio")
        .map((col) => {
          const customLabel = typeof labels[col.name] === "string" ? (labels[col.name] as string).trim() : "";
          return {
            name: col.name,
            label: customLabel.length > 0 ? customLabel : col.name,
            pinned: pinnedIndex.has(col.name),
            pinnedIdx: pinnedIndex.get(col.name) ?? Number.MAX_SAFE_INTEGER,
          };
        })
        .sort((left, right) =>
          left.pinned !== right.pinned
            ? left.pinned
              ? -1
              : 1
            : left.pinned && left.pinnedIdx !== right.pinnedIdx
              ? left.pinnedIdx - right.pinnedIdx
              : compareCodePoint(left.label, right.label),
        );
      for (const row of rows) {
        contentTypes.push({ name: row.name, label: row.label });
      }
    }

    if (workloadsStore) {
      const list = yield* integration(() =>
        Promise.resolve(workloadsStore.list(projectId ? { projectId } : undefined)),
      ).pipe(Effect.catch(() => Effect.succeed([])));
      const plural: Record<string, string> = {
        function: "functions",
        job: "jobs",
        schedule: "schedules",
        webhook: "webhooks",
        entity: "entities",
        room: "rooms",
      };
      for (const entry of list) {
        const bucket = plural[entry.type] ?? "functions";
        workloads[bucket]?.push({ id: entry.id, name: entry.name });
      }
    }

    return { tables, pluginTables, systemTables, contentTypes, workloads };
  });
}

function buildCanonicalResourcesSubmenu(basePath: string): readonly InternalMenuItem[] {
  return [
    { id: "overview", title: "Overview", path: basePath, icon: "overview" },
    { id: "processes", title: "Processes", path: basePath, search: { resourceView: "processes" } },
    { id: "storage", title: "Storage", path: basePath, search: { resourceView: "storage" } },
    { id: "limits", title: "Limits", path: basePath, search: { resourceView: "limits" } },
  ];
}

function buildCanonicalFabricSubmenu(basePath: string): readonly InternalMenuItem[] {
  return [
    { id: "overview", title: "Overview", path: basePath, icon: "overview" },
    { id: "nodes", title: "Nodes", path: `${basePath}/nodes` },
    { id: "placements", title: "Placements", path: `${basePath}/placements` },
    { id: "migrations", title: "Migrations", path: `${basePath}/migrations` },
    {
      id: "data",
      title: "Data",
      path: `${basePath}/data`,
      items: [
        { id: "overview", title: "Overview", path: `${basePath}/data`, icon: "overview" },
        { id: "shards", title: "Shards", path: `${basePath}/data/shards` },
        { id: "replicas", title: "Replicas", path: `${basePath}/data/replicas` },
        { id: "schema-rollouts", title: "Schema rollouts", path: `${basePath}/data/schema-rollouts` },
      ],
    },
    {
      id: "infrastructure",
      title: "Infrastructure",
      path: `${basePath}/infrastructure`,
      items: [
        { id: "overview", title: "Overview", path: `${basePath}/infrastructure`, icon: "overview" },
        { id: "providers", title: "Providers", path: `${basePath}/infrastructure/providers` },
        { id: "autoscaling", title: "Autoscaling", path: `${basePath}/infrastructure/autoscaling` },
      ],
    },
    { id: "balancing", title: "Balancing", path: `${basePath}/balancing` },
    { id: "replication", title: "Replication", path: `${basePath}/replication` },
    { id: "backups", title: "Backups", path: `${basePath}/backups` },
    { id: "observability", title: "Observability", path: `${basePath}/observability` },
    {
      id: "settings",
      title: "Settings",
      path: `${basePath}/settings`,
      items: [
        { id: "overview", title: "Overview", path: `${basePath}/settings`, icon: "overview" },
        { id: "placement-policies", title: "Placement policies", path: `${basePath}/settings/placement-policies` },
        { id: "networking", title: "Networking", path: `${basePath}/settings/networking` },
        { id: "limits", title: "Limits and safety", path: `${basePath}/settings/limits` },
      ],
    },
  ];
}

function buildCanonicalSecuritySubmenu(basePath: string): readonly InternalMenuItem[] {
  return [
    { id: "checklist", title: "Checklist", path: basePath, icon: "security" },
  ];
}

function buildWorkspaceSkeleton(input: {
  readonly home: InternalMenuItem;
  readonly sections: readonly InternalMenuItem[];
  readonly extensions?: InternalMenuItem;
  readonly assistant?: InternalMenuItem;
  readonly settings: InternalMenuItem;
}): InternalMenuItem[] {
  return [
    input.home,
    ...input.sections,
    ...(input.extensions ? [input.extensions] : []),
    ...(input.assistant ? [input.assistant] : []),
    input.settings,
  ];
}

/**
 * Builds the canonical, caller-filtered, instance-relative navigation menu
 * for either a Platform (`role: "platform"`) or native Zelavis App (`role: "project"`).
 */
export function buildRuntimeMenu(input: BuildRuntimeMenuInput): Promise<ZelavisRuntimeMenuResponse> {
  return present(
    Effect.gen(function* () {
      const { role, principal, capabilities, services } = input;
      const version = input.zelavisVersion ?? ZELAVIS_VERSION;
      const includeDynamic = input.includeDynamic !== false;

      let rawItems: InternalMenuItem[];

      if (role === "platform") {
        const hasPlatformDb = capabilities.database?.available === true && input.database !== undefined;
        const platformDbMenu = includeDynamic && hasPlatformDb
          ? yield* loadDynamicDatabaseMenu(input.database, "/server/database", principal)
          : EMPTY_DYNAMIC_DATABASE;
        const namespaces = includeDynamic && !hasPlatformDb
          ? yield* loadDynamicPlatformNamespaces(input.systemStore, principal)
          : [];
        const contributed = services
          .filter((svc) => svc.scope === "system")
          .flatMap((svc) =>
            menusOfService(svc)
              .filter((menu) => surfaceOfMenu(menu, svc) === "platform")
              .map((menu) => ({
                order: Number(menu.order ?? Number.MAX_SAFE_INTEGER),
                item: fromRegisteredMenu(menu, svc),
              })),
          )
          .sort((a, b) => a.order - b.order);

        const accessChildren: InternalMenuItem[] = ([
          {
            id: "users",
            title: "Users",
            path: "/server/access/users",
            icon: "users",
            access: { permissions: ["access.manage"], scope: { type: "system" as const } },
          },
          {
            id: "roles",
            title: "Roles",
            path: "/server/access/roles",
            icon: "roles",
            access: { permissions: ["access.manage"], scope: { type: "system" as const } },
          },
          {
            id: "permissions",
            title: "Permissions",
            path: "/server/access/permissions",
            icon: "auth",
            access: { permissions: ["access.manage"], scope: { type: "system" as const } },
          },
        ] satisfies InternalMenuItem[]).filter((entry) => canSeeAccess(principal, entry.access, role));

        let sawAuthSection = false;
        const sections: InternalMenuItem[] = [];
        for (const { item } of contributed) {
          if (item.path === "/auth") {
            sawAuthSection = true;
            const authOverviewAllowed = canSeeAccess(principal, item.access, role);
            const authItems: InternalMenuItem[] = [
              ...(authOverviewAllowed
                ? [{ id: "overview", title: "Overview", path: "/auth", icon: "overview", target: "native" as const }]
                : []),
              ...accessChildren,
            ];
            if (authItems.length > 0) {
              sections.push({
                id: "auth",
                title: "Auth",
                path: authItems[0]!.path,
                icon: "auth",
                target: "native",
                ...(authItems.length > 1 ? { items: authItems } : {}),
              });
            }
            continue;
          }
          if (item.path === "/server") {
            sections.push({
              ...item,
              id: "server",
              icon: "server",
              panelId: "server",
              items: (item.items ?? []).map((child) => {
                if (child.path === "/server") {
                  return { ...child, icon: "overview" };
                }
                if (child.path === "/server/database") {
                  return {
                    ...child,
                    icon: "database",
                    items: hasPlatformDb
                      ? [
                          { id: "overview", title: "Overview", path: "/server/database", icon: "overview" },
                          { id: "api-explorer", title: "API Explorer", path: "/server/database/api", icon: "workloads" },
                          ...platformDbMenu.tables,
                          ...(platformDbMenu.pluginTables.length > 0
                            ? [{
                                id: "plugin-tables",
                                title: "Plugin Tables",
                                path: "/server/database",
                                search: platformDbMenu.pluginTables[0]!.search,
                                items: platformDbMenu.pluginTables,
                              }]
                            : []),
                          {
                            id: "system-tables",
                            title: "System Tables",
                            path: platformDbMenu.systemTables[0]?.path ?? "/server/database/tenants",
                            ...(platformDbMenu.systemTables[0]?.search ? { search: platformDbMenu.systemTables[0]!.search } : {}),
                            items: [
                              { id: "tenants", title: "Tenants", path: "/server/database/tenants", icon: "users" },
                              { id: "cross-tenant-indexes", title: "Cross-Tenant Indexes", path: "/server/database/cross-tenant-indexes", icon: "database" },
                              { id: "shards", title: "Shards", path: "/server/database/shards", icon: "fabric" },
                              { id: "images", title: "Images", path: "/server/database/images", icon: "backups" },
                              ...platformDbMenu.systemTables,
                            ],
                          },
                        ]
                      : [
                          { id: "overview", title: "Overview", path: "/server/database", icon: "overview" },
                          { id: "api-explorer", title: "API Explorer", path: "/server/database/api", icon: "workloads" },
                          ...(namespaces.length > 0
                            ? [{
                                id: "system-tables",
                                title: "System Tables",
                                path: "/server/database",
                                search: { namespace: namespaces[0]! },
                                items: namespaces.map((namespace) => ({
                                  title: namespace,
                                  path: "/server/database",
                                  search: { namespace },
                                })),
                              }]
                            : []),
                        ],
                  };
                }
                return child;
              }),
            });
            continue;
          }
          sections.push(item);
        }
        if (!sawAuthSection && accessChildren.length > 0) {
          sections.unshift({
            id: "auth",
            title: "Auth",
            path: accessChildren[0]!.path,
            icon: "auth",
            items: accessChildren,
          });
        }

        const extensions = services
          .filter((svc) => svc.scope !== "system")
          .flatMap((svc) => menusOfService(svc).map((menu) => fromRegisteredMenu(menu, svc)));

        const showExtensions =
          extensions.length > 0 ||
          principalHasPermission(principal, "system.services.manage", { type: "system" });

        rawItems = buildWorkspaceSkeleton({
          home: {
            id: "projects",
            title: "Projects",
            path: "/projects",
            icon: "projects",
            access: { authenticated: true },
          },
          sections: [
            ...sections,
            {
              id: "frontend",
              title: "Frontend",
              path: "/frontend",
              icon: "frontend",
              access: { permissions: ["system.settings.manage"] },
            },
          ],
          extensions: showExtensions
            ? {
                id: "extensions",
                title: "Extensions",
                path: "/services",
                icon: "extensions",
                items: [
                  { id: "overview", title: "Overview", path: "/services", icon: "overview" },
                  { id: "agents", title: "Agents", path: "/agents" },
                  ...extensions,
                ],
              }
            : undefined,
          assistant: {
            id: "assistant",
            title: "Assistant",
            path: "/assistant",
            icon: "assistant",
            access: { permissions: ["assistant.use"] },
          },
          settings: {
            id: "settings",
            title: "Settings",
            path: "/settings",
            icon: "settings",
            panelId: "settings",
            access: { permissions: ["system.settings.manage"] },
            items: [
              { id: "overview", title: "Overview", path: "/settings" },
              { id: "email", title: "Email", path: "/settings/email" },
              { id: "appearance", title: "Appearance", path: "/settings/appearance" },
              { id: "app-runtimes", title: "App runtimes", path: "/settings/app-runtimes" },
            ],
          },
        });
      } else {
        // role === "project" — exact same unified workspace skeleton, populated from this instance's capabilities
        const dynamic = includeDynamic
          ? yield* loadDynamicProjectData({
              database: input.database,
              workloadsStore: input.workloadsStore,
              settings: input.settings,
              principal,
              projectId: input.projectId,
            })
          : EMPTY_DYNAMIC_PROJECT;

        const has = (name: string) => capabilities[name]?.available === true;
        const bySurface = (surface: string): InternalMenuItem[] =>
          services
            .filter((svc) => svc.name !== "@zelavis/ui")
            .flatMap((svc) =>
              menusOfService(svc)
                .filter((menu) => surfaceOfMenu(menu, svc) === surface && menu.path !== "/")
                .map((menu) => fromRegisteredMenu(menu, svc)),
            );

        // Auth section (same unified 4-item order as Platform's Auth: Overview, Users, Roles, Permissions)
        const authCandidates: InternalMenuItem[] = has("auth")
          ? [
              { id: "overview", title: "Overview", path: "/auth", icon: "overview", access: { permissions: ["project.settings.manage"] } },
              { id: "users", title: "Users", path: "/users", icon: "users", access: { permissions: ["project.users.manage"] } },
              { id: "roles", title: "Roles", path: "/roles", icon: "roles", access: { permissions: ["project.users.manage"] } },
              { id: "permissions", title: "Permissions", path: "/permissions", icon: "auth", access: { permissions: ["project.users.manage"] } },
            ].filter((entry) => canSeeAccess(principal, entry.access, role))
          : [];
        const authSection: InternalMenuItem[] = authCandidates.length > 0
          ? [{
              id: "auth",
              title: "Auth",
              path: authCandidates[0]!.path,
              icon: "auth",
              ...(authCandidates.length > 1 ? { items: authCandidates } : {}),
            }]
          : [];

        // Server / Infrastructure section (same placement as Platform's Server)
        const workloadList = (kind: string): InternalMenuItem[] =>
          (dynamic.workloads[kind] ?? []).map((entry) => ({
            title: entry.name,
            path: `/workloads/${kind}/${encodeURIComponent(entry.id)}`,
          }));

        const backendChildren: InternalMenuItem[] = [
          { id: "overview", title: "Overview", path: "/backend", icon: "overview" },
          {
            id: "database",
            title: "Database",
            path: "/database",
            icon: "database",
            ...(has("database")
              ? {
                  items: [
                    {
                      id: "overview",
                      title: "Overview",
                      path: "/database",
                      icon: "overview",
                    },
                    {
                      id: "create-table",
                      title: "Create Table",
                      path: "/database",
                      search: { databaseDialog: "create-table" },
                      icon: "page",
                      access: { permissions: ["project.runtime.manage"] },
                    },
                    {
                      id: "api-explorer",
                      title: "API Explorer",
                      path: "/database/api",
                      icon: "workloads",
                    },
                    ...dynamic.tables,
                    ...(dynamic.pluginTables.length > 0
                      ? [{
                          id: "plugin-tables",
                          title: "Plugin Tables",
                          path: "/database",
                          search: dynamic.pluginTables[0]!.search,
                          items: dynamic.pluginTables,
                        }]
                      : []),
                    {
                      id: "system-tables",
                      title: "System Tables",
                      path: dynamic.systemTables[0]?.path ?? "/database/tenants",
                      ...(dynamic.systemTables[0]?.search ? { search: dynamic.systemTables[0]!.search } : {}),
                      items: [
                        { id: "tenants", title: "Tenants", path: "/database/tenants", icon: "users" },
                        { id: "cross-tenant-indexes", title: "Cross-Tenant Indexes", path: "/database/cross-tenant-indexes", icon: "database" },
                        { id: "shards", title: "Shards", path: "/database/shards", icon: "fabric" },
                        { id: "images", title: "Images", path: "/database/images", icon: "backups" },
                        ...dynamic.systemTables,
                      ],
                    },
                  ],
                }
              : {}),
          },
          { id: "storage", title: "Storage", path: "/storage", icon: "storage" },
          {
            id: "workloads",
            title: "Workloads",
            path: "/workloads",
            icon: "workloads",
            ...(has("workloads")
              ? {
                  items: [
                    {
                      id: "functions",
                      title: "Functions",
                      path: "/workloads/functions",
                      items: [
                        { id: "add-function", title: "Add Function", path: "/workloads/new" },
                        ...workloadList("functions"),
                      ],
                    },
                    {
                      id: "jobs",
                      title: "Jobs",
                      path: "/workloads/jobs",
                      ...(workloadList("jobs").length > 0 ? { items: workloadList("jobs") } : {}),
                    },
                    {
                      id: "schedules",
                      title: "Schedules",
                      path: "/workloads/schedules",
                      ...(workloadList("schedules").length > 0 ? { items: workloadList("schedules") } : {}),
                    },
                    {
                      id: "webhooks",
                      title: "Webhooks",
                      path: "/workloads/webhooks",
                      ...(workloadList("webhooks").length > 0 ? { items: workloadList("webhooks") } : {}),
                    },
                    {
                      id: "entities",
                      title: "Entities",
                      path: "/workloads/entities",
                      ...(workloadList("entities").length > 0 ? { items: workloadList("entities") } : {}),
                    },
                    {
                      id: "rooms",
                      title: "Rooms",
                      path: "/workloads/rooms",
                      contentVersion: 1,
                      fallback: {
                        kind: "api-explorer",
                        path: "/database/api",
                        summary: "Realtime Room workloads expose authenticated binary/JSON WebSockets under /app/workloads/rooms/:name/:roomId/ws.",
                      },
                      ...(workloadList("rooms").length > 0 ? { items: workloadList("rooms") } : {}),
                    },
                    { id: "logs", title: "Logs", path: "/workloads/logs" },
                    { id: "settings", title: "Settings", path: "/workloads/settings" },
                  ],
                }
              : {}),
          },
          {
            id: "resources",
            title: "Resources",
            path: "/resources",
            icon: "resources",
            items: buildCanonicalResourcesSubmenu("/resources"),
          },
          {
            id: "fabric",
            title: "Fabric",
            path: "/fabric",
            icon: "fabric",
            items: buildCanonicalFabricSubmenu("/fabric"),
          },
          { id: "isolation", title: "Isolation", path: "/isolation", icon: "isolation" },
          {
            id: "security",
            title: "Security",
            path: "/security",
            icon: "security",
            items: buildCanonicalSecuritySubmenu("/security"),
          },
          { id: "backups", title: "Backups", path: "/backups", icon: "backups" },
          {
            id: "logs",
            title: "Logs",
            path: "/logs",
            icon: "logs",
            access: [{ permissions: ["project.logs.read"] }, { permissions: ["workloads.logs.read"] }],
          },
          { id: "terminal", title: "Terminal", path: "/terminal", icon: "terminal" },
          ...bySurface("core"),
        ];

        const serverSection: InternalMenuItem[] = [{
          id: "server",
          title: "Server",
          path: "/backend",
          icon: "server",
          panelId: "server",
          access: { permissions: ["project.view"] },
          items: backendChildren,
        }];

        // Content & Media sections
        const contentSection: InternalMenuItem[] = has("database")
          ? [{
              id: "content",
              title: "Content",
              path: "/content",
              icon: "content",
              access: { permissions: ["project.content.read"] },
              items: [
                { id: "all-content-types", title: "All Content Types", path: "/content" },
                { id: "add-content-type", title: "Add Content Type", path: "/content/new" },
                ...dynamic.contentTypes.map((ct) => ({
                  title: ct.label,
                  path: `/content/${encodeURIComponent(ct.name)}`,
                  items: [
                    { title: "Entries", path: `/content/${encodeURIComponent(ct.name)}` },
                    { title: "Fields", path: `/content/${encodeURIComponent(ct.name)}/fields` },
                  ],
                })),
              ],
            }]
          : [];

        const mediaSection: InternalMenuItem[] = has("storage")
          ? [{
              id: "media",
              title: "Media",
              path: "/media",
              icon: "media",
              access: { permissions: ["project.media.manage"] },
            }]
          : [];

        const frontendSection: InternalMenuItem[] = has("site")
          ? [{
              id: "frontend",
              title: "Frontend",
              path: "/frontend",
              icon: "frontend",
              access: { permissions: ["project.website.manage"] },
            }]
          : [];

        rawItems = buildWorkspaceSkeleton({
          home: {
            id: "overview",
            title: "Overview",
            path: "/",
            icon: "overview",
            access: { permissions: ["project.view"] },
          },
          sections: [
            ...authSection,
            ...bySurface("root"),
            ...serverSection,
            ...contentSection,
            ...mediaSection,
            ...frontendSection,
          ],
          extensions: {
            id: "extensions",
            title: "Extensions",
            path: "/extensions",
            icon: "extensions",
            access: { permissions: ["project.extensions.manage"] },
            items: [
              { id: "overview", title: "Overview", path: "/extensions", icon: "overview" },
              { id: "agents", title: "Agents", path: "/agents" },
              ...bySurface("extensions"),
            ],
          },
          assistant: {
            id: "assistant",
            title: "Assistant",
            path: "/assistant",
            icon: "assistant",
            access: { permissions: ["assistant.use"] },
          },
          settings: {
            id: "settings",
            title: "Settings",
            path: "/settings",
            icon: "settings",
            panelId: "settings",
            access: { permissions: ["project.settings.manage"] },
            items: [
              { id: "overview", title: "Overview", path: "/settings" },
              { id: "email", title: "Email", path: "/settings/email" },
              { id: "appearance", title: "Appearance", path: "/settings/appearance" },
              ...bySurface("settings"),
            ],
          },
        });
      }

      const items = finalizeMenuItems(rawItems, principal, role);
      const contentContract = {
        type: RUNTIME_CONTENT_CONTRACT_TYPE,
        version: RUNTIME_CONTENT_CONTRACT_VERSION,
      } as const;
      const revision = computeMenuRevision({
        schemaVersion: 1,
        menuType: RUNTIME_MENU_TYPE,
        menuVersion: RUNTIME_MENU_VERSION,
        contentContract,
        zelavisVersion: version,
        role,
        items,
      });

      return {
        format: "zelavis.runtime-menu" as const,
        schemaVersion: 1 as const,
        menuType: RUNTIME_MENU_TYPE,
        menuVersion: RUNTIME_MENU_VERSION,
        contentContract,
        zelavisVersion: version,
        role,
        revision,
        items,
      };
    }),
  );
}
