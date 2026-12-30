import { Effect } from "effect";
import { ApiError, array, label, object, request, type Config, type Project } from "./api.ts";
import { assistantScreen } from "./assistant-pages.ts";
import { authOverviewScreen, authUsersScreen } from "./auth-management-pages.ts";
import { button, empty, link, node } from "./dom.ts";
import { emailSettingsCards } from "./email-settings.ts";
import { permissionsScreen, resourcesScreen, serverOverviewScreen } from "./host-pages.ts";
import { badge, card, columns, dataRow, flashNotice, page, resourceNotice, rowsCard, setFlash, statCard } from "./page-kit.ts";
import { dropdown } from "./dropdown.ts";
import { notRunning, projectContext } from "./project-context.ts";
import { recipesOf, siteUrl } from "./projects-pages.ts";
import { upgradeDoneMessage } from "./project-upgrade-model.ts";
import { rolesScreen } from "./roles-page.ts";
import { logsScreen } from "./server-pages.ts";
import { agentsScreen, appearanceScreen, extensionsOverviewScreen, providerCard } from "./settings-pages.ts";
import { servicePageScreen } from "./service-pages.ts";
import { formatBytes, mediaScreen, storageScreen } from "./storage-pages.ts";
import { workloadsScreen } from "./workloads-pages.ts";
import { contentScreen } from "./content-pages.ts";
import { tenantsScreen } from "./tenants-pages.ts";
import { crossTenantIndexesScreen } from "./cross-tenant-indexes-page.ts";
import { databaseImagesScreen } from "./database-images-page.ts";
import { backupSchedulesPanel } from "./backup-schedules-panel.ts";
import { shardsScreen } from "./shards-page.ts";
import { apiExplorerScreen } from "./api-explorer-page.ts";
import { projectDomainsScreen } from "./project-domains-page.ts";
import { frontendScreen } from "./frontend-pages.ts";
import { canAccess, findMenuItemForPath, parseRuntimeMenuEnvelope, projectDomainAccess } from "./navigation-menu.ts";
import type { ScreenContext } from "./screens.ts";

/** The Project's own pages that are not a database, content, storage or workload editor. */

const managed = (project: Project) => { const value = object(object(project.recipe).managed); return Object.keys(value).length ? value : undefined; };

const MANAGED_SECTIONS: Record<string, readonly [title: string, detail: string]> = {
  files: ["Files", "A project file manager and deployment file view will live here."],
  "app-database": ["App database", "Managed app database access belongs here, separate from Zelavis-native collections."],
  setup: ["Setup", "Values the application's own installer asks for."],
  backups: ["Backups", "Project restore points and backup policy overrides will live here."],
  logs: ["Logs", "Application and web server logs for this managed project will live here."],
  updates: ["Updates", "Managed app core, theme, plugin, or runtime update controls will live here."],
  admin: ["App Admin", "This opens or proxies the app's own admin area, such as the admin area a recipe declares."]
};

/** Sections that are still the React workspace. A page leaves this list when it is rebuilt natively. */
const LEGACY_SECTIONS = new Set<string>();

export const handlesProjectPath = (context: ScreenContext) => {
  if (!context.projectId) return false;
  const [, , , section, rest] = context.path.split("/");
  // Tables and Domains use compiled Fuzor server views; operator pages are native screens here.
  if (section === "database") return rest === "api" || rest === "tenants" || rest === "cross-tenant-indexes" || rest === "images" || rest === "shards";
  if (section === "domains" && !rest) return false;
  return !section || !LEGACY_SECTIONS.has(section);
};

export const projectPagesScreen = Effect.fn("ui.projectPages")(function*(context: ScreenContext) {
  const section = context.path.split("/")[3] ?? "";
  if (section === "domains" && context.projectId) return yield* projectDomainsScreen(context, context.projectId);
  if (section === "auth" && context.projectId) return yield* authOverviewScreen(context, context.projectId);
  const entered = yield* projectContext(context);
  if (entered.missing) return entered.missing;
  const { project, scoped } = entered;
  const hosted = managed(project);
  const base = `/projects/${encodeURIComponent(project.id)}`;
  if (section === "") return yield* overviewScreen(context, project, scoped, hosted);
  if (section === "database" && scoped) {
    const view = context.path.split("/")[4];
    if (view === "api") return yield* apiExplorerScreen(context, scoped, project.id);
    if (view === "cross-tenant-indexes") return yield* crossTenantIndexesScreen(context, scoped, base);
    if (view === "images") return yield* databaseImagesScreen(context, scoped);
    if (view === "shards") return yield* shardsScreen(context, scoped, project.id);
    return yield* tenantsScreen(context, scoped, base, project.id);
  }
  if (section === "workloads") return yield* workloadsScreen(context);
  if (section === "content" && scoped) return yield* contentScreen(context, project, scoped);
  if (section === "settings") {
    const sub = context.path.split("/")[4];
    if (sub === "email") return page(...(yield* emailSettingsCards(context, project.id)));
    if (sub === "appearance") return yield* appearanceScreen(context);
    return yield* settingsScreen(context, project, scoped, base);
  }
  if (section === "assistant") return yield* assistantScreen(context, project.id);
  if (section === "extensions") return scoped ? extensionsOverviewScreen(context, { scoped, base }) : notRunning();
  if (section === "agents") return agentsScreen(project.id);
  if (section === "frontend") return yield* frontendScreen(context, "project", { project, scoped });
  if (section === "backend") return scoped ? yield* serverOverviewScreen(context, { base, scoped, hosted: hosted !== undefined }) : notRunning();
  if (hosted && MANAGED_SECTIONS[section]) return yield* managedScreen(context, project, section, hosted, scoped);
  if (section === "backups") return yield* projectBackupsScreen(context, project, scoped, base);
  if (section === "fabric") return yield* projectFabricScreen(context, project, scoped, base);
  if (section === "security") return yield* projectSecurityScreen(context, project, scoped, base);
  if (section === "isolation" || section === "terminal") {
    return managedByPlatformScreen(context, project, section, base);
  }
  if (!scoped) return notRunning();
  context.projectNavigation(project, scoped);
  if (section === "resources") return yield* resourcesScreen(context, { project, scoped, base });
  if (section === "logs") return yield* logsScreen(context, scoped, base);
  if (section === "users") return yield* authUsersScreen(context, scoped);
  if (section === "roles") return yield* rolesScreen(context, project.id);
  if (section === "permissions") return yield* permissionsScreen(context);
  if (section === "storage") return yield* storageScreen(context, scoped);
  if (section === "media") return yield* mediaScreen(context, scoped);
  const servicePage = yield* servicePageScreen(scoped, context.path, project.id);
  if (servicePage) return servicePage;
  // Forward-compatible version-skew fallback: if a newer (or older) Project runtime declared this route in its
  // versioned `/runtime/menu`, render a helpful host screen instead of a dead "Page not found".
  const rawMenu = yield* request(`${scoped.api.basePath}/runtime/menu?projectId=${encodeURIComponent(project.id)}&includeDynamic=false`)
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
  if (rawMenu) {
    const envelope = parseRuntimeMenuEnvelope(rawMenu, base);
    const declared = findMenuItemForPath(envelope.items, context.path);
    if (declared) {
      const projectVer = envelope.zelavisVersion ?? project.engineVersion ?? "unknown";
      const platformVer = label(object(context.config).version, "current");
      return page(
        columns(3,
          statCard("Section", declared.title, `Menu contract ${envelope.menuType} (v${envelope.menuVersion})`),
          statCard("Project engine", projectVer, `Content contract v${declared.contentVersion ?? envelope.contentVersion}`),
          statCard("Platform dashboard", platformVer, "Host dashboard version"),
        ),
        rowsCard("Version-skew compatibility view",
          dataRow("Why you see this", declared.fallback?.summary ?? `This Project's Zelavis engine (${projectVer}) exposes "${declared.title}" at ${declared.path}, which this Platform dashboard (${platformVer}) does not render natively yet.`),
          dataRow("Declared path", declared.path),
          dataRow("Recommended action", "You can keep running this Project on its newer engine safely, inspect its API directly via API Explorer, or update the Platform dashboard when ready."),
        ),
        node("div", { class: "actions" },
          link("Open API Explorer", declared.fallback?.path ?? `${base}/database/api`, { class: "primary" }),
          link("Project Settings", `${base}/settings`),
          link("App Runtimes", "/settings/app-runtimes"),
        ),
      );
    }
  }
  return empty("Page not found", "Choose a section from the sidebar to continue.");
});

const overviewScreen = Effect.fn("ui.projectOverview")(function*(context: ScreenContext, project: Project, scoped: Config | undefined, hosted: Record<string, unknown> | undefined) {
  if (hosted) {
    return page(
      canAccess(context.config.access, projectDomainAccess(project.id))
        ? node("div", { class: "actions" }, link("Domains", `/projects/${encodeURIComponent(project.id)}/domains`)) : undefined,
      columns(3,
        statCard("App", label(object(project.recipe).title, label(object(project.recipe).name)), "Managed through hosting-style controls."),
        statCard("Backups", "planned", "Project snapshots come from the host backup layer.")),
      rowsCard("Hosting controls",
        dataRow("Application admin", typeof hosted.adminPath === "string" ? `${label(hosted.adminTitle, "App Admin")} will open the app's own dashboard.` : "The app keeps its own runtime/admin surface.", badge("draft")),
        dataRow("Files", "Future file manager and deploy controls.", badge("draft")),
        dataRow("Logs", "Future project log stream from the server layer.")),
      resourceNotice("Different project surface", "Manage the application through hosting controls. Zelavis API sections appear automatically when its integration uses them."));
  }
  if (!scoped) return notRunning();
  const api = scoped.api.basePath;
  const capabilities = object(scoped.capabilities);
  const services = array(scoped.services).map(object);
  const health = object(yield* (object(capabilities.database).available === true ? request(`${api}/database/health`).pipe(Effect.catch(() => Effect.succeed(undefined))) : Effect.succeed(undefined)));
  const providers = array(object(yield* (object(capabilities.auth).available === true ? request(`${api}/auth/methods`).pipe(Effect.catch(() => Effect.succeed({}))) : Effect.succeed({}))).methods).map(object).filter(method => method.signIn === true).map(method => label(method.name));
  const ready = health.status !== undefined;
  return page(
    columns(3,
      statCard("Mounted core", `${services.length || 3} services`, services.map(service => label(service.name)).join(", ") || "dashboard, auth, database"),
      statCard("Database", label(health.nodeId, "checking"), ready ? label(health.status) : "waiting for /database/health"),
      statCard("Auth", `${providers.length} providers`, providers.length ? providers.join(", ") : "no credential providers registered yet")),
    columns(2,
      rowsCard("Service Map", ...(services.length
        ? services.map(service => dataRow(label(service.name), `${label(service.scope, "extension")} ${label(service.kind, "plugin")} · ${label(service.apiPath)}`, badge("ready")))
        : [resourceNotice("Runtime config unavailable", "Start Zelavis through the Node example to load live service metadata.")])),
      rowsCard("Activity",
        dataRow("Runtime config", api, "ready"),
        dataRow("Database health", ready ? `${label(health.status)} · ${label(health.nodeId)}` : "/database/health", ready ? "ready" : "offline"),
        dataRow("Auth providers", providers.length ? providers.join(", ") : "/auth/methods", providers.length ? "ready" : "offline"))));
});

const MANAGED_BY_PLATFORM: Record<"fabric" | "isolation" | "security" | "terminal", {
  readonly title: string;
  readonly summary: string;
  readonly detail: string;
  readonly platformPath: string;
  readonly projectAction?: (base: string) => { readonly label: string; readonly path: string };
}> = {
  fabric: {
    title: "Fabric",
    summary: "Managed by Platform",
    detail: "Cluster nodes, cloud providers, and placement policies are managed by the host Platform. This Project's database shards and replicas can be inspected directly under Database → Shards.",
    platformPath: "/server/fabric",
    projectAction: (base) => ({ label: "Open Project Shards", path: `${base}/database/shards` }),
  },
  isolation: {
    title: "Isolation",
    summary: "Managed by Platform",
    detail: "The Platform records isolation at creation. Changing the server policy leaves this assignment in place.",
    platformPath: "/server/isolation",
    projectAction: (base) => ({ label: "Open Project Settings", path: `${base}/settings` }),
  },
  security: {
    title: "Security",
    summary: "Managed by Platform",
    detail: "Host hardening, TLS termination, and infrastructure security checks are managed by the host Platform. Configure this Project's sign-in methods, users, and roles under Auth.",
    platformPath: "/server/security",
    projectAction: (base) => ({ label: "Open Project Auth", path: `${base}/auth` }),
  },
  terminal: {
    title: "Terminal",
    summary: "Managed by Platform",
    detail: "Interactive host shell access is managed by the host Platform. Inspect this Project's live execution output under Server → Logs.",
    platformPath: "/server/terminal",
    projectAction: (base) => ({ label: "Open Project Logs", path: `${base}/logs` }),
  },
};

const projectFabricScreen = Effect.fn("ui.projectFabricScreen")(function*(
  context: ScreenContext,
  project: Project,
  scoped: Config | undefined,
  base: string,
) {
  const fabricSection = context.path.split("/")[4] ?? "";
  const fabricDetail = context.path.split("/")[5] ?? "";
  const soft = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.catch(() => Effect.succeed(fallback)));
  const canOpenHost = canAccess(context.config.access, { permissions: ["server.manage"], scope: { type: "system" } });

  if (fabricSection === "data" && (fabricDetail === "shards" || fabricDetail === "replicas")) {
    return scoped ? yield* shardsScreen(context, scoped, project.id) : notRunning();
  }
  if (fabricSection === "backups") {
    return yield* projectBackupsScreen(context, project, scoped, base);
  }

  const platformTarget = fabricSection
    ? `/server/fabric/${encodeURIComponent(fabricSection)}${fabricDetail ? `/${encodeURIComponent(fabricDetail)}` : ""}`
    : "/server/fabric";

  const [placementRes, shardsRes] = yield* Effect.all([
    soft(request(`${context.config.api.basePath}/runtime/fabric/placements/projects/${encodeURIComponent(project.id)}`), undefined),
    scoped && object(object(scoped.capabilities).database).available === true
      ? soft(request(`${scoped.api.basePath}/database/shards`), undefined)
      : Effect.succeed(undefined),
  ], { concurrency: 2 });

  const placement = object(object(placementRes).placement);
  const shards = array(object(shardsRes).shards);
  const nodeLabel = label(placement.nodeId ?? placement.primaryNodeId, "local host");
  const modeLabel = label(placement.status ?? placement.mode, project.runtime.status);

  if (!fabricSection || fabricSection === "placements" || fabricSection === "data") {
    return page(
      columns(3,
        statCard("Placement", nodeLabel, `Status: ${modeLabel}`),
        statCard("Shards", String(shards.length), shards.length > 0 ? "Active database shards in this Project" : "Database shard telemetry available while running"),
        statCard("Engine", label(project.engineVersion, "zelavis"), "Cluster topology is inherited from the host Platform"),
      ),
      rowsCard(
        fabricSection === "placements" ? "Project placement" : fabricSection === "data" ? "Project data distribution" : "Project Fabric",
        dataRow("Assigned node", nodeLabel, badge(modeLabel)),
        dataRow("Database shards & replicas", `${shards.length} shard(s) tracked for this Project.`, link("Open Shards", `${base}/fabric/data/shards`)),
        dataRow("Project backups", "Encrypted off-site snapshots and database images for this Project.", link("Open Backups", `${base}/fabric/backups`)),
        dataRow("Cluster-wide Fabric", "Nodes, cloud providers, autoscaling, and placement policies are managed by the host Platform.",
          canOpenHost ? link("Open Platform Fabric", platformTarget) : badge("Managed by Platform")),
      ),
      node("div", { class: "actions" },
        link("Shards & Replicas", `${base}/fabric/data/shards`, { class: "primary" }),
        link("Backups", `${base}/fabric/backups`),
        ...(canOpenHost ? [link("Open Platform Fabric", platformTarget)] : []),
      ),
    );
  }

  const sectionTitle = [fabricSection, fabricDetail]
    .filter(Boolean)
    .map((part) => part.replace(/-/g, " ").replace(/^\w/, (ch) => ch.toUpperCase()))
    .join(" · ");

  return page(
    columns(2,
      statCard("Scope", "Managed by Platform", `Fabric → ${sectionTitle}`),
      statCard("Project placement", nodeLabel, `Engine: ${label(project.engineVersion, "zelavis")}`),
    ),
    rowsCard(`Fabric · ${sectionTitle}`,
      dataRow("Host-managed capability", `Cluster-wide ${sectionTitle.toLowerCase()} controls belong to the host Platform until this Project attaches its own dedicated cluster nodes.`, badge("Managed by Platform")),
      dataRow("Project-local view", "Inspect this Project's live shards, replicas, and placement status directly inside its Fabric workspace.", link("Open Project Shards", `${base}/fabric/data/shards`)),
    ),
    node("div", { class: "actions" },
      link("Open Project Shards", `${base}/fabric/data/shards`, { class: "primary" }),
      ...(canOpenHost ? [link(`Open Platform Fabric (${sectionTitle})`, platformTarget)] : []),
    ),
  );
});

const projectSecurityScreen = Effect.fn("ui.projectSecurityScreen")(function*(
  context: ScreenContext,
  project: Project,
  scoped: Config | undefined,
  base: string,
) {
  const soft = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.catch(() => Effect.succeed(fallback)));
  const canOpenHost = canAccess(context.config.access, { permissions: ["server.security.view"], scope: { type: "system" } });
  const hasAuth = scoped && object(object(scoped.capabilities).auth).available === true;
  const [methodsRes, domainsRes] = yield* Effect.all([
    hasAuth ? soft(request(`${scoped!.api.basePath}/auth/methods`), undefined) : Effect.succeed(undefined),
    soft(request(`${context.config.api.basePath}/runtime/projects/${encodeURIComponent(project.id)}/domains`), undefined),
  ], { concurrency: 2 });

  const methods = array(object(methodsRes).methods).map(object);
  const enabledMethods = methods.filter((m) => m.signIn === true).map((m) => label(m.name));
  const regEnabled = object(object(methodsRes).registration).enabled === true;
  const domains = array(object(domainsRes).domains).map(object);
  const verifiedDomains = domains.filter((d) => typeof d.verifiedAt === "string" && d.verifiedAt.length > 0);
  const isolationLabels: Record<string, string> = {
    process: "Standard process",
    "hardened-os": "Hardened Linux sandbox",
    microvm: "Firecracker microVM",
    container: "Docker image",
  };
  const isolation = isolationLabels[project.isolationMode ?? ""] ?? label(project.isolationMode, "process");

  return page(
    columns(3,
      statCard("Auth methods", String(enabledMethods.length), enabledMethods.length ? enabledMethods.join(", ") : "Configure under Auth"),
      statCard("Verified domains", String(verifiedDomains.length), domains.length ? `${domains.length} total binding(s)` : "Using preview/local host"),
      statCard("Isolation", isolation, "Enforced by host Platform"),
    ),
    rowsCard("Project security checklist",
      dataRow("Authentication methods", enabledMethods.length ? `Enabled: ${enabledMethods.join(", ")}. Public registration is ${regEnabled ? "open" : "closed"}.` : "No sign-in methods enabled yet.",
        node("div", { class: "actions" }, badge(enabledMethods.length > 0 ? "active" : "attention"), link("Auth", `${base}/auth`))),
      dataRow("HTTPS & custom domains", verifiedDomains.length > 0 ? `${verifiedDomains.length} verified domain(s) serving TLS with same-origin HttpOnly cookies.` : "Bind and verify a domain for automatic TLS and same-origin App Auth.",
        node("div", { class: "actions" }, badge(verifiedDomains.length > 0 ? "verified" : "pending"), link("Domains", `${base}/domains`))),
      dataRow("Runtime isolation", `This Project runs under "${isolation}".`,
        node("div", { class: "actions" }, badge(project.isolationMode === "microvm" || project.isolationMode === "hardened-os" ? "hardened" : "standard"), link("Isolation", `${base}/isolation`))),
      dataRow("Host hardening & SSH", "Firewall, SSH, TLS certificates, and host OS checks are managed by the host Platform.",
        canOpenHost ? link("Open Platform Security", "/server/security") : badge("Managed by Platform")),
    ),
    resourceNotice("Unified security model", "App authentication, RLS collection policies, and domain bindings belong to this Project. Host OS hardening is inherited from the Platform."),
  );
});

function managedByPlatformScreen(
  context: ScreenContext,
  project: Project,
  section: "fabric" | "isolation" | "security" | "terminal",
  base: string,
) {
  const spec = MANAGED_BY_PLATFORM[section];
  if (section === "isolation") {
    const modes: Record<string, string> = { process: "Standard process", "hardened-os": "Hardened Linux sandbox", microvm: "Firecracker microVM", container: "Docker image" };
    const mode = modes[project.isolationMode ?? ""] ?? "Unknown";
    const recipe = object(project.recipe);
    const install = object(recipe.install);
    const docker = project.isolationMode === "container";
    const persistent = docker && install.persistent === true;
    const manage = canAccess(context.config.access, { permissions: ["server.isolation.manage"] }) &&
      canAccess(context.config.access, { permissions: ["project.runtime.manage"], scope: { type: "project", projectId: project.id } });
    const maintain = (action: "snapshot" | "restore") => {
      const restore = action === "restore";
      if (!window.confirm(restore
        ? `Replace ${project.name}'s data with the last local snapshot? This discards changes made since the snapshot.`
        : `Save a local snapshot of ${project.name}? This replaces the previous snapshot.`)) return;
      context.run(request(`${context.config.api.basePath}/runtime/isolation/storage`, "POST", {
        projectId: project.id, action, ...(restore ? { confirm: project.id } : {}),
      }), () => {
        setFlash(restore ? "Local data restored." : "Local snapshot saved.");
        context.refresh();
      });
    };
    const stopped = project.runtime.status === "stopped" && !project.deletion;
    return page(rowsCard("Project isolation", dataRow(project.name, spec.detail, badge(mode)),
      ...(docker ? [
        dataRow("Network", install.outbound === true ? "Dedicated bridge with outbound access." : "Private loopback only. Outbound connections are blocked."),
        dataRow("HTTP replicas", `${project.runtime.readyReplicas ?? 0} of ${Number(install.replicas ?? 1)} ready on this host.`),
        dataRow("Storage", persistent ? "One writer at /data. A local snapshot is lost with this host or Project." : "Temporary files are discarded on replacement."),
      ] : []),
      ...(persistent && manage ? [
        dataRow("Local snapshot", stopped ? "Save the current data on this host." : "Stop the Project before saving or restoring a snapshot.",
          stopped ? button("Save snapshot", () => maintain("snapshot")) : undefined),
        ...(stopped ? [dataRow("Restore data", "Replace /data with the last local snapshot.",
          button("Restore snapshot", () => maintain("restore"), { class: "danger" }))] : []),
      ] : []),
      ...(canAccess(context.config.access, { permissions: ["server.isolation.view"] })
        ? [dataRow("Host policy", "View requirements for new Projects.", link("Open isolation", spec.platformPath))] : [])));
  }
  const canOpenPlatform = canAccess(context.config.access, { permissions: ["server.manage"], scope: { type: "system" } });
  const projectLink = spec.projectAction?.(base);
  return page(
    columns(2,
      statCard(spec.title, spec.summary, `Inherited from the host Platform for ${project.name}.`),
      statCard("Scope", "Project", "When a Zelavis instance attaches its own nodes or cloud providers, these controls activate here directly.")),
    rowsCard("Managed by Platform",
      dataRow(spec.title, spec.detail, badge("Managed by Platform")),
      ...(projectLink ? [dataRow("Project controls", `Open ${project.name}'s own related settings.`, link(projectLink.label, projectLink.path))] : []),
      ...(canOpenPlatform ? [dataRow("Host Platform", "Open this section on the parent Platform.", link(`Open Platform ${spec.title}`, spec.platformPath))] : [])),
    resourceNotice("Managed by Platform", spec.detail));
}

const projectBackupsScreen = Effect.fn("ui.projectBackups")(function*(context: ScreenContext, project: Project, scoped: Config | undefined, base: string) {
  const retained = yield* retainedBackupsCard(context, project);
  const hasDb = scoped && object(object(scoped.capabilities).database).available === true;
  const imagesNode = hasDb ? yield* databaseImagesScreen(context, scoped) : undefined;
  if (!retained && !imagesNode) {
    return page(
      empty("No backups available", scoped ? "Enable the Project database subsystem to create images and encrypted off-site backup schedules." : "Start this Project to inspect or create database backups."),
      node("div", { class: "actions" }, link("Project Settings", `${base}/settings`)));
  }
  return page(
    ...(retained ? [retained] : []),
    ...(imagesNode ? [imagesNode] : []));
});

function backupDetails(entry: Record<string, unknown>): { readonly title: string; readonly detail: string } {
  const name = label(entry.name, "");
  const bytes = formatBytes(Number(entry.bytes || 0));
  const formatMatch = /^data\.format-(\d+)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/u.exec(name);
  const discardedMatch = /^data\.discarded-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/u.exec(name);
  const parts = formatMatch ? formatMatch.slice(2, 8) : discardedMatch ? discardedMatch.slice(1, 7) : undefined;
  const parsed = parts ? new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), Number(parts[3]), Number(parts[4]), Number(parts[5]))) : undefined;
  const when = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleString() : undefined;
  const title = entry.kind === "set-aside-by-undo"
    ? "Rolled-back migration copy"
    : formatMatch
      ? `Pre-upgrade backup (format ${formatMatch[1]})`
      : "Pre-upgrade backup";
  return { title, detail: [when, bytes, name].filter(Boolean).join(" · ") };
}

/** Pre-upgrade backups kept on disk after a non-empty data layout migration; only fetched when opening Project Settings. */
const retainedBackupsCard = Effect.fn("ui.projectRetainedBackups")(function*(context: ScreenContext, project: Project) {
  const path = `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(project.id)}`;
  const entries = yield* request(`${path}/retained-data`).pipe(
    Effect.map(result => array(object(result).retained).map(object)),
    Effect.catch(() => Effect.succeed([] as Record<string, unknown>[])),
  );
  if (entries.length === 0) return undefined;
  const total = entries.reduce((sum, entry) => sum + Number(entry.bytes || 0), 0);
  const canRemove = canAccess(context.config.access, { permissions: ["project.runtime.manage"], scope: { type: "project", projectId: project.id } });
  const upgrading = object(project.upgrade).state === "running";
  const blocked = !!project.deletion || upgrading;
  const rows = entries.map(entry => {
    const name = label(entry.name, "");
    const bytes = formatBytes(Number(entry.bytes || 0));
    const info = backupDetails(entry);
    const remove = button("Delete backup", () => {
      if (!window.confirm(`Delete this pre-upgrade backup (${bytes})? This frees disk space and cannot be undone. ${project.name}'s live data is not affected.`)) return;
      context.run(request(`${path}/retained-data/${encodeURIComponent(name)}`, "DELETE"), () => {
        setFlash("Pre-upgrade backup deleted.");
        context.refresh();
      });
    }, { class: "danger", ...(blocked ? { disabled: "" } : {}), "aria-label": `Delete backup ${name}` });
    return node("div", { class: "k-row" },
      node("div", {}, node("p", { class: "k-row-label" }, info.title), node("p", { class: "k-row-detail" }, info.detail)),
      canRemove ? node("div", { class: "k-row-meta" }, remove) : undefined);
  });
  return card(`Pre-upgrade backups (${formatBytes(total)})`,
    node("p", { class: "muted" }, "Created automatically before a data layout upgrade so you could roll back if anything went wrong. Once your app is working normally, you can safely delete these backups to free disk space. Deleting a backup never touches your live data."),
    ...rows);
});

const managedTrackedUpgrades = new Map<string, { readonly id: string; readonly mode: "recipe" | "migration" }>();

/** Hosting recipe and bound integration engine status & update controls for managed apps (Updates and Settings). */
const managedRecipeUpdatesCard = Effect.fn("ui.managedRecipeUpdates")(function*(context: ScreenContext, project: Project, title = "Hosting recipe & runtime") {
  const path = `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(project.id)}`;
  const recipe = object(project.recipe);
  const status = object(project.recipeStatus);
  const capabilities = object(project.capabilities);
  const activeUpgrade = project.upgrade ? object(project.upgrade) : undefined;
  const rtUpdate = project.runtimeUpdate ? object(project.runtimeUpdate) : undefined;
  const layout = project.dataLayout ? object(project.dataLayout) : undefined;
  const auto = layout ? object(layout.autoMigration) : undefined;
  const managesRuntime = canAccess(context.config.access, { permissions: ["project.runtime.manage"], scope: { type: "project", projectId: project.id } });
  const idle = project.runtime.status === "stopped" || project.runtime.status === "failed";
  const live = project.runtime.status === "running" && capabilities.zeroDowntimeUpdates === true;
  const integration = capabilities.recipeUpdateMode === "integration";
  const restarts = project.runtime.status === "running" && !live && !integration;
  const canUpgrade = !project.deletion && (idle || live || restarts);
  const upgrading = activeUpgrade?.state === "running";
  const autoRunning = auto?.state === "running";
  const activeUpdate = rtUpdate !== undefined && typeof rtUpdate.error !== "string";
  const recipes = recipesOf(context.config);

  const runUpgrade = (body: Record<string, unknown>, mode: "recipe" | "migration") => {
    context.run(request(`${path}/upgrade`, "POST", body), result => {
      const upgraded = object(object(result).project ?? result);
      const up = upgraded.upgrade ? object(upgraded.upgrade) : undefined;
      if (up?.state === "running" && typeof up.id === "string") {
        managedTrackedUpgrades.set(project.id, { id: up.id, mode });
      } else {
        setFlash(upgradeDoneMessage(upgraded, mode));
      }
      context.refresh();
    });
  };

  const statusBadge = upgrading
    ? badge("upgrading")
    : status.state === "upgradeAvailable"
      ? badge("update available")
      : status.state === "unavailable"
        ? badge("unavailable")
        : badge("current");

  const items: (Node | undefined)[] = [
    dataRow(
      "Hosting recipe",
      `${label(recipe.title, label(recipe.name))}${recipe.version ? ` ${label(recipe.version)}` : ""}`,
      statusBadge,
    ),
  ];

  let phaseNode: HTMLElement | undefined;
  if (upgrading) {
    phaseNode = node("p", { class: "muted" }, typeof activeUpgrade?.phase === "string" ? `${activeUpgrade.phase}…` : "Applying update…");
    items.push(node("div", { class: "notice", "aria-label": "Project upgrade in progress" },
      node("strong", {}, "Upgrade in progress"),
      phaseNode));
  } else if (rtUpdate) {
    const retry = managesRuntime ? button("Retry update", () => runUpgrade({ restart: true, async: true }, "recipe")) : undefined;
    items.push(node("div", { class: rtUpdate.error ? "notice error" : "notice", "aria-label": "Project update" },
      node("strong", {}, rtUpdate.error ? "Update recovery required" : "Update in progress"),
      ...(typeof rtUpdate.error === "string" ? [node("p", {}, rtUpdate.error), ...(retry ? [retry] : [])] : [])));
  } else {
    const failedUpgrade = activeUpgrade?.state === "failed" && typeof activeUpgrade.error === "string" ? activeUpgrade.error : undefined;
    if (failedUpgrade) {
      items.push(node("div", { class: "notice error", "aria-label": "Recipe upgrade failed" },
        node("strong", {}, "Last recipe update failed"),
        node("p", {}, failedUpgrade)));
    }
    if (status.state === "upgradeAvailable") {
      const go = managesRuntime ? button(failedUpgrade ? "Retry update" : "Update recipe", () => runUpgrade({ restart: true, async: true }, "recipe")) : undefined;
      if (go && !canUpgrade) go.setAttribute("disabled", "");
      items.push(node("div", { class: "notice", "aria-label": "Recipe update available" },
        node("p", {}, `A newer hosting recipe (${label(status.version)}) is available. Updates this app's Zelavis hosting integration while its service keeps running. The app manages its own software updates.`),
        ...(go ? [go] : []),
        ...(go && !canUpgrade ? [node("span", { class: "muted" }, "Wait for the Project to finish starting or stopping.")] : [])));
    } else if (status.state === "unavailable") {
      const target = dropdown({ label: "Recipe to move to" }, recipes.map(entry => ({ value: entry.name, label: entry.title })));
      const go = managesRuntime ? button("Update recipe", () => runUpgrade({ restart: true, async: true, recipeName: target.value }, "recipe")) : undefined;
      if (go && (!canUpgrade || recipes.length === 0)) go.setAttribute("disabled", "");
      items.push(node("div", { class: "notice", "aria-label": "Recipe unavailable" },
        node("p", {}, `${label(status.reason, "")} Choose a recipe to move this Project to; its data is kept.`),
        ...(managesRuntime ? [target, ...(go ? [go] : [])] : [])));
    } else {
      items.push(node("p", { class: "muted" }, "This app's Zelavis hosting recipe is up to date."));
    }
  }

  if (layout?.state === "upgradeRequired" && !upgrading && !rtUpdate) {
    if (autoRunning) {
      items.push(node("div", { class: "notice", "aria-label": "Integration data migration in progress" },
        node("strong", {}, "Updating Zelavis integration data"),
        node("p", { class: "muted" }, `Migrating bound integration data automatically from format ${label(layout.from)} to format ${label(layout.to)} while your app keeps running…`)));
    } else if (auto?.state === "failed") {
      const retry = managesRuntime ? button("Retry migration", () => runUpgrade({ restart: true, async: true, dataLayoutOnly: true }, "migration")) : undefined;
      if (retry && !canUpgrade) retry.setAttribute("disabled", "");
      items.push(node("div", { class: "notice error", "aria-label": "Integration data migration failed" },
        node("strong", {}, "Integration data migration failed"),
        ...(typeof auto.error === "string" ? [node("p", {}, auto.error)] : []),
        node("p", {}, `This app keeps running on its previous Zelavis integration engine (format ${label(layout.from)}) until migration to format ${label(layout.to)} succeeds.`),
        ...(retry ? [retry] : [])));
    } else {
      const migrate = managesRuntime ? button("Migrate integration data", () => runUpgrade({ restart: true, async: true, dataLayoutOnly: true }, "migration")) : undefined;
      if (migrate && !canUpgrade) migrate.setAttribute("disabled", "");
      items.push(node("div", { class: "notice", "aria-label": "Integration data migration pending" },
        node("strong", {}, "Zelavis integration data layout"),
        node("p", {}, `Bound integration data is on format ${label(layout.from)} and will migrate automatically to format ${label(layout.to)} without restarting your app.`),
        ...(migrate ? [migrate] : [])));
    }
  }

  if (upgrading || autoRunning || activeUpdate) {
    yield* Effect.forkScoped(Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep("1500 millis");
        const polled = yield* request(path).pipe(
          Effect.map(result => object(object(result).project ?? result)),
          Effect.catch(() => Effect.succeed(undefined)),
        );
        if (!polled) continue;
        const up = polled.upgrade ? object(polled.upgrade) : undefined;
        const rt = polled.runtimeUpdate ? object(polled.runtimeUpdate) : undefined;
        const nextLayout = polled.dataLayout ? object(polled.dataLayout) : undefined;
        const nextAuto = nextLayout ? object(nextLayout.autoMigration) : undefined;
        const stillBusy = up?.state === "running" || nextAuto?.state === "running" || (rt !== undefined && typeof rt.error !== "string");
        if (!stillBusy) {
          if (up?.state === "completed" && typeof up.id === "string") {
            const tracked = managedTrackedUpgrades.get(project.id);
            if (tracked?.id === up.id) {
              managedTrackedUpgrades.delete(project.id);
              setFlash(upgradeDoneMessage(polled, tracked.mode));
            }
          } else if (up?.state === "failed") {
            managedTrackedUpgrades.delete(project.id);
          } else if (autoRunning && !nextLayout) {
            setFlash(`${project.name}'s Zelavis integration data was migrated automatically.`);
          }
          context.refresh();
          return;
        }
        if (phaseNode && typeof up?.phase === "string") {
          phaseNode.textContent = `${up.phase}…`;
        }
      }
    }));
  }

  return card(title, ...items);
});

const managedUpdatesScreen = Effect.fn("ui.managedUpdates")(function*(context: ScreenContext, project: Project) {
  const [recipeCard, backups] = yield* Effect.all([
    managedRecipeUpdatesCard(context, project, "Updates"),
    retainedBackupsCard(context, project),
  ], { concurrency: 2 });
  return page(
    flashNotice("Updated"),
    recipeCard,
    backups,
    resourceNotice("Application software updates", "Managed applications update their own software, themes, and plugins from inside the app. This page manages the Zelavis hosting recipe and integration engine around the app."));
});

const settingsScreen = Effect.fn("ui.projectSettings")(function*(context: ScreenContext, project: Project, scoped: Config | undefined, base: string) {
  const [provider, recipeCard, backups] = yield* Effect.all([
    providerCard(context, project.id),
    managed(project) ? managedRecipeUpdatesCard(context, project) : Effect.succeed(undefined),
    retainedBackupsCard(context, project),
  ], { concurrency: 3 });
  const capabilities = scoped
    ? Object.entries(object(scoped.capabilities)).filter(([, value]) => object(value).available === true).map(([name]) => name).join(", ") || "none"
    : "stopped";
  const engine = label(object(object(scoped).runtime).engine, "node");
  return page(
    flashNotice("Saved"),
    rowsCard("Configuration",
      dataRow("Project ID", project.id, badge("ready")),
      dataRow("Project type", project.runtimeKind === "managed" ? "Managed app" : "Zelavis-native app", badge("ready")),
      ...(scoped ? [
        dataRow("Root path", label(scoped.rootPath)),
        dataRow("API prefix", label(scoped.api.basePath)),
      ] : []),
      dataRow("Runtime engine", engine),
      dataRow("Native capabilities", capabilities)),
    recipeCard,
    backups,
    provider,
    rowsCard("Email delivery", dataRow("SMTP", "Configure how this Project sends email, send a test, and follow deliveries.", link("Open", `${base}/settings/email`))),
    rowsCard("Appearance", dataRow("Theme", "Configure dashboard light, dark, or system mode.", link("Open", `${base}/settings/appearance`))),
    rowsCard("Runtime Services", dataRow("Mounted services", "Inspect the subsystems and services registered in this Project runtime.", link("Open", `${base}/extensions`))));
});

const managedBackupsScreen = Effect.fn("ui.managedBackups")(function*(context: ScreenContext, project: Project, scoped: Config | undefined) {
  if (!scoped) return notRunning();
  const act = (effect: Effect.Effect<unknown, unknown>, done: (result: unknown) => string) =>
    context.run(effect as Effect.Effect<unknown, never>, result => { setFlash(done(result)); context.refresh(); });
  const offsite = yield* backupSchedulesPanel(
    `${scoped.api.basePath}/database/maintenance/backup-schedules`,
    `${scoped.api.basePath}/database/maintenance/backup-runs`,
    act,
    { managedApp: project.name },
  );
  return page(
    flashNotice("Backups updated"),
    resourceNotice("Application backups", "Each run captures the application's files and its recipe database dump while the app keeps serving, packed and encrypted with the schedule's own key (AES-256-GCM). Restoring a run stops the app, puts its files back, loads its database dump through the recipe, and starts the app again."),
    ...offsite,
  );
});

const managedScreen = Effect.fn("ui.managedSection")(function*(context: ScreenContext, project: Project, section: string, hosted: Record<string, unknown>, scoped: Config | undefined) {
  const [title, detail] = MANAGED_SECTIONS[section];
  if (section === "setup") return yield* setupScreen(context, project);
  if (section === "updates") return yield* managedUpdatesScreen(context, project);
  if (section === "backups") return yield* managedBackupsScreen(context, project, scoped);
  const site = siteUrl(project as unknown as Record<string, unknown>, context.url);
  const admin = typeof hosted.adminPath === "string" && section === "admin" && site
    ? [node("a", { class: "primary", href: `${site.replace(/\/$/, "")}${hosted.adminPath}`, target: "_blank", rel: "noreferrer" }, `Open ${label(hosted.adminTitle, "App Admin")}`)]
    : [];
  return page(
    rowsCard(title, dataRow(project.id, "Project-specific host controls are scaffolded; provider-backed behavior comes next.", badge("draft")), node("p", { class: "muted" }, detail)),
    resourceNotice("Managed app boundary", "Hosting controls manage the application itself. When its services use Zelavis APIs, the existing Zelavis sections appear in this project."),
    ...admin);
});

/** What the application's own installer asks for; revealing the secrets is audited by the Platform. */
const setupScreen = Effect.fn("ui.projectSetup")(function*(context: ScreenContext, project: Project) {
  const path = `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(project.id)}/setup`;
  const revealed = context.url.searchParams.get("reveal") === "1";
  const reveals = yield* request(`${path}/audit`).pipe(Effect.map(result => array(object(result).reveals).map(object)), Effect.catch(() => Effect.succeed([] as Record<string, unknown>[])));
  const outcome = yield* request(revealed ? `${path}/reveal` : path, revealed ? "POST" : "GET", revealed ? {} : undefined).pipe(Effect.map(result => ({ values: array(object(result).values).map(object) })), Effect.catch((error: ApiError) => Effect.succeed({ values: [] as Record<string, unknown>[], error: error.message })));
  const hasSecrets = outcome.values.some(value => value.secret === true);
  const rows = outcome.values.map(value => dataRow(label(value.label), label(value.value, "Hidden until revealed"), value.secret === true ? badge(revealed ? "active" : "draft") : undefined));
  return page(rowsCard("Setup",
    ...(rows.length || "error" in outcome ? rows : [dataRow("No setup values", "This application's own installer asks for nothing the Platform generated.")]),
    ...("error" in outcome && outcome.error ? [resourceNotice("Setup values", outcome.error)] : []),
    ...reveals.slice(0, 5).map(entry => dataRow(`Revealed by ${label(entry.principalType)}:${label(entry.principalId)}`, `${new Date(Number(entry.at)).toLocaleString()} (${array(entry.revealed).join(", ")})`)),
    ...(hasSecrets && !revealed ? [node("div", { class: "k-row" }, node("div", {}, button("Reveal secrets", () => context.setSearch({ reveal: "1" }), { class: "primary" }), node("p", { class: "muted" }, "Revealing is recorded in the audit trail and needs the project.setup.reveal permission.")))] : [])));
});
