import { VOCABULARY } from "./permission-vocabulary.ts";
import { Effect } from "effect";
import { array, label, object, request, type Config, type Project } from "./api.ts";
import { authUsersScreen } from "./auth-management-pages.ts";
import { button, empty, link, node } from "./dom.ts";
import { badge, card, columns, dataRow, facts, flashNotice, page, resourceNotice, rowsCard, setFlash, statCard } from "./page-kit.ts";
import type { ScreenContext } from "./screens.ts";
import { backupSchedulesPanel } from "./backup-schedules-panel.ts";
import { rolesScreen } from "./roles-page.ts";
import { registrarCards } from "./registrar-panel.ts";
import { canAccess } from "./navigation-menu.ts";
import { dnsAutomationCards } from "./dns-automation.ts";
import { formatBytes } from "./storage-pages.ts";

type HostPath = "/server" | "/server/resources" | "/server/backups" | "/server/runtimes" | "/server/domains" | "/server/database" | "/server/storage" | "/server/workloads" | "/server/security" | "/server/access" | "/server/access/users" | "/server/access/roles" | "/server/access/permissions";

/** Server pages about the host itself: the overview, backends, domains, the System Store, security and access. */

/** Unified Server overview shared by Platform (`/server`) and every Zelavis App (`/projects/:projectId/backend`). */
export const serverOverviewScreen = Effect.fn("ui.serverOverviewScreen")(function*(
  _context: ScreenContext,
  options?: { readonly base: string; readonly scoped: Config; readonly hosted?: boolean },
) {
  const isProject = options !== undefined;
  const base = options?.base ?? "/server";
  const hasCap = (name: string) => {
    const caps = object((options?.scoped ?? _context.config).capabilities);
    const entry = object(caps[name]);
    return entry.available === true && (!options?.hosted || entry.used === true);
  };
  const items = [
    {
      title: "Database",
      path: `${base}/database`,
      status: isProject ? (hasCap("database") ? "ready" : "planned") : "ready",
      detail: isProject
        ? "Tables, document collections, tenants, shards, images, and queries."
        : "Read-only Platform System Store tables and records.",
    },
    {
      title: "Storage",
      path: `${base}/storage`,
      status: isProject ? (hasCap("storage") ? "ready" : "planned") : (hasCap("storage") ? "ready" : "project-scoped"),
      detail: isProject
        ? "Buckets, media assets, uploads, and isolated file storage."
        : "Project-scoped file storage overview and host disk capacity.",
    },
    {
      title: "Workloads",
      path: `${base}/workloads`,
      status: isProject ? (hasCap("workloads") ? "ready" : "planned") : (hasCap("workloads") ? "ready" : "project-scoped"),
      detail: isProject
        ? "Functions, jobs, schedules, webhooks, and durable entities."
        : "Project-scoped workloads overview and host process supervision.",
    },
    {
      title: "Domains",
      path: `${base}/domains`,
      status: "ready",
      detail: isProject
        ? "Custom hostnames, DNS verification, TLS, and preview links."
        : "Platform and verified Project hostnames, DNS automation, and registrar.",
    },
    {
      title: "Resources",
      path: `${base}/resources`,
      status: isProject ? "ready" : "monitoring",
      detail: isProject
        ? "Runtime engine, database footprint, shards, and storage usage."
        : "Processes, host CPU and memory usage, storage, and limits.",
    },
    {
      title: "Fabric",
      path: `${base}/fabric`,
      status: isProject ? "Managed by Platform" : "single-node",
      detail: isProject
        ? "Cluster nodes, placement, and cloud capacity inherited from the host Platform."
        : "Nodes, placement, routing, balancing, data distribution, and infrastructure providers.",
    },
    {
      title: "Deployment backends",
      path: `${base}/runtimes`,
      status: isProject ? "Managed by Platform" : "native default",
      detail: isProject
        ? "Runtime isolation drivers managed by the host Platform."
        : "Native, Docker, and future isolation backend detection and default policy.",
    },
    {
      title: "Security",
      path: `${base}/security`,
      status: isProject ? "Managed by Platform" : "checklist",
      detail: isProject
        ? "Host hardening and TLS managed by the host Platform; configure App auth under Auth."
        : "Host security posture, checklist, and platform hardening.",
    },
    {
      title: "Backups",
      path: `${base}/backups`,
      status: "ready",
      detail: isProject
        ? "Database images, encrypted off-site schedules, and pre-upgrade backups."
        : "Scheduled, encrypted off-site System Store backups and restore points.",
    },
    {
      title: "Logs",
      path: `${base}/logs`,
      status: "ready",
      detail: isProject
        ? "Filterable Project runtime logs and workload execution history."
        : "The Platform's recent log and the cause behind an error reference.",
    },
    {
      title: "Terminal",
      path: `${base}/terminal`,
      status: isProject ? "Managed by Platform" : "ready",
      detail: isProject
        ? "Interactive host shell managed by the host Platform."
        : "A shell on this server, inside tmux.",
    },
  ];
  const stats = [
    statCard("Database", items[0]!.status, items[0]!.detail),
    statCard("Storage", items[1]!.status, items[1]!.detail),
    statCard("Workloads", items[2]!.status, items[2]!.detail),
    statCard("Domains", items[3]!.status, items[3]!.detail),
    statCard("Resources", items[4]!.status, items[4]!.detail),
    statCard("Fabric", items[5]!.status, items[5]!.detail),
  ];
  return page(
    columns(3, ...stats),
    rowsCard(
      isProject ? "Project Server" : "Host management",
      ...items.map(item => dataRow(item.title, item.detail, node("div", { class: "actions" }, badge(item.status), link("Open", item.path)))),
    ),
    resourceNotice(
      isProject ? "Project Server" : "Server settings",
      isProject
        ? "Database, Storage, Workloads, Domains, Resources, Backups, and Logs belong to this Project. Host-level controls show Managed by Platform until this instance attaches its own nodes."
        : "These controls apply to the Platform installation and its host.",
    ),
  );
});

export const serverHomeScreen = (context: ScreenContext) => serverOverviewScreen(context);

/**
 * The Platform's own scheduled, encrypted, off-site backups of its System Store (`runtime/backups`). Restoring
 * gives the records back as a file; applying them is done with the Platform stopped, on the host.
 */
export const backupsScreen = Effect.fn("ui.backupsScreen")(function*(context: ScreenContext) {
  const api = `${context.config.api.basePath}/runtime/backups`;
  const act = (effect: Effect.Effect<unknown, unknown>, done: (result: unknown) => string) =>
    context.run(effect as Effect.Effect<unknown, never>, result => { setFlash(done(result)); context.refresh(); });
  const panel = yield* backupSchedulesPanel(`${api}/schedules`, `${api}/runs`, act);
  return page(flashNotice("Backups updated"),
    resourceNotice("Platform backups", "Each run captures the System Store (Projects, placements, accounts, Edge routes and certificates, and the master secret) and encrypts it with the schedule's own key. Keep the recovery key shown at creation off this host. A restored run is applied with the Platform stopped: zelavis system-store import <restored>/system-store/records.jsonl --confirm import. Each Project's data is backed up from its own Database → Images page."),
    ...panel);
});

type BackendAction = "detect" | "enable" | "disable" | "default";

export const runtimesScreen = Effect.fn("ui.runtimesScreen")(function*(context: ScreenContext) {
  const api = `${context.config.api.basePath}/runtime/deployment-backends`;
  const data = object(yield* request(api));
  const defaultBackend = label(object(data.policy).defaultBackend);
  const act = (id: string, action: BackendAction) => context.run(
    action === "detect" ? request(`${api}/detect`, "POST", { id }) : request(`${api}/${encodeURIComponent(id)}/${action}`, "POST", {}),
    () => context.refresh());
  const cards = array(data.backends).map(object).map(backend => {
    const id = label(backend.id, "");
    const detection = object(backend.detection);
    const capabilities = object(backend.capabilities);
    const enabled = backend.enabled === true;
    const isDefault = backend.isDefault === true;
    const executable = backend.executable === true;
    const state = label(detection.state, "unknown");
    const actions = [button("Detect", () => act(id, "detect"))];
    if (!enabled && executable && state === "ready") actions.push(button("Enable", () => act(id, "enable"), { class: "primary" }));
    if (enabled && !isDefault) actions.push(button("Make default", () => act(id, "default")));
    if (enabled && !isDefault && id !== "native") actions.push(button("Disable", () => act(id, "disable"), { class: "danger" }));
    return card(undefined,
      node("div", { class: "toolbar" }, node("div", {}, node("h2", {}, label(backend.title)), node("p", {}, label(capabilities.description, ""))), badge(state)),
      facts([
        ["Policy", isDefault ? "Enabled · Default" : enabled ? "Enabled" : "Disabled"],
        ["Project driver", executable ? "Registered" : "Not registered"],
        ["Isolation boundary", label(capabilities.isolationBoundary, "").replace("-", " ")],
        ...(typeof detection.version === "string" ? [["Version", detection.version] as const] : [])]),
      ...(typeof detection.error === "string" ? [node("p", { class: "danger" }, detection.error)] : []),
      node("div", { class: "actions" }, ...actions));
  });
  return page(
    rowsCard("Deployment policy", dataRow("Default for new Projects", "Changing this policy never migrates an existing Project. Every Project keeps its stored backend assignment.", defaultBackend)),
    columns(2, ...cards),
    resourceNotice("Detection is read-only", "This phase does not install Docker, access its control socket, migrate Projects, or claim that the current native process driver provides a hardened Linux jail. Those require the privileged Agent and native-isolation implementation described in the architecture plan."));
});

export const domainsScreen = Effect.fn("ui.domainsScreen")(function*(context: ScreenContext) {
  const edgeView = canAccess(context.config.access, { permissions: ["server.edge.view"] });
  const result = edgeView ? object(yield* request(`${context.config.api.basePath}/runtime/edge/routes`)) : {};
  const rows = array(result.hostnames).map(object).map(row => {
    const project = typeof row.projectId === "string" ? row.projectId : undefined;
    const proof = object(row.projectDomain);
    return dataRow(label(row.host), [project ? `Project ${project}` : "Platform", label(row.tlsMode), label(proof.routing, "")].filter(Boolean).join(" · "),
      project ? link("Project domains", `/projects/${encodeURIComponent(project)}/domains`) : undefined);
  });
  return page(rowsCard("Domain inventory", ...(rows.length ? rows : [dataRow("No hostnames configured", "Verified Project hostnames appear here.")])),
    ...(edgeView ? yield* dnsAutomationCards(context) : []),
    ...(yield* registrarCards(context)));
});

export const systemStoreScreen = Effect.fn("ui.systemStoreScreen")(function*(context: ScreenContext) {
  const api = `${context.config.api.basePath}/runtime/system-store/namespaces`;
  const namespace = context.url.searchParams.get("namespace") ?? "";
  const after = context.url.searchParams.get("after") ?? undefined;
  const notice = resourceNotice("Platform backend", "Read-only System Store tables. Credentials and secrets are redacted. Project databases are managed inside each Project.");
  const tableLink = (name: string, cursor?: string) => `/server/database?${new URLSearchParams({ namespace: name, ...(cursor === undefined ? {} : { after: cursor }) })}`;

  if (!namespace) {
    const namespaces = array(object(yield* request(api)).namespaces).map(object);
    const body = namespaces.length
      ? node("div", { class: "table-wrap" }, node("table", {},
        node("thead", {}, node("tr", {}, node("th", { scope: "col" }, "Table"), node("th", { scope: "col" }, "Records"))),
        node("tbody", {}, ...namespaces.map(entry => node("tr", {}, node("td", {}, link(label(entry.namespace), tableLink(label(entry.namespace, "")))), node("td", {}, label(entry.recordCount)))))))
      : empty("No backend tables", "Nothing is stored yet.");
    return page(notice, card(undefined, body));
  }

  const query = new URLSearchParams({ limit: "50", ...(after === undefined ? {} : { after }) });
  const result = object(yield* request(`${api}/${encodeURIComponent(namespace)}/records?${query}`));
  const records = array(result.records).map(object);
  const next = typeof result.next === "string" ? result.next : undefined;
  const body = records.length
    ? node("div", { class: "table-wrap" }, node("table", {},
      node("thead", {}, node("tr", {}, ...["Key", "Value", "Updated"].map(title => node("th", { scope: "col" }, title)))),
      node("tbody", {}, ...records.map(record => node("tr", {}, node("td", { class: "k-secret" }, label(record.key)), node("td", {}, node("pre", {}, JSON.stringify(record.value, null, 2))), node("td", {}, label(record.updatedAt)))))))
    : empty("No records on this page", "This table has nothing here.");
  return page(notice,
    node("div", { class: "toolbar" }, node("strong", {}, namespace), link("All tables", "/server/database")),
    card(undefined, body),
    node("div", { class: "actions" },
      ...(after === undefined ? [] : [link("First page", tableLink(namespace))]),
      ...(next === undefined ? [] : [link("Next page", tableLink(namespace, next))])));
});

const CHECKLIST = [
  ["SSH password login", "Detect whether password authentication is disabled for the server SSH daemon."],
  ["Firewall baseline", "Check that only expected public ports are open, starting with HTTP, HTTPS, and SSH."],
  ["Automatic updates", "Verify unattended security updates or an equivalent patch workflow."],
  ["Root login", "Warn when direct root SSH login is enabled on Linux hosts."]
] as const;

export const securityScreen = Effect.fn("ui.securityScreen")(function*(_context: ScreenContext) {
  return page(
    columns(3,
      statCard("Checklist", "planned", "Runnable checks will report clear pass, warning, and fix states."),
      statCard("Linux hardening", "first", "SSH, firewall, updates, users, and permissions are the first target."),
      statCard("Guidance", "plain", "Every warning should explain why it matters and how to fix it.")),
    rowsCard("Linux security checklist", ...CHECKLIST.map(([title, detail]) => dataRow(title, detail, badge("planned")))),
    resourceNotice("Designed for guided hardening", "The future runner should gather facts locally, avoid making changes without confirmation, and turn each check into a simple recommendation."),
    rowsCard("Future check groups",
      dataRow("TLS and domains", "Certificate health, expiry, redirects, and domain ownership checks.", badge("planned")),
      dataRow("Application secrets", "Secret presence, file permissions, and accidental public exposure checks.", badge("planned"))));
});

const PROCESSES = [
  ["zelavis-runtime", "Main dashboard and service runtime."],
  ["site-host", "Local website hosting worker for project domains."],
  ["database-writer", "Serialized local SQL writes and event-log append flow."],
  ["backup-scheduler", "Snapshot queue and backup windows."]
] as const;
const LIMITS = [
  ["Sustained CPU", "Warn above 70% for 10 minutes, mark critical above 90%."],
  ["Memory pressure", "Watch used RAM, cache pressure, and swap activity together."],
  ["Disk capacity", "Warn before local media, database files, and backups fill the volume."],
  ["Outbound traffic", "Track project traffic so small VPS plans do not surprise the user."]
] as const;

/** Fuzor owns this URL-backed 4-tab view (Overview, Processes, Storage, Limits) for both Platform and Project. */
export const resourcesScreen = Effect.fn("ui.resourcesScreen")(function*(
  context: ScreenContext,
  projectScope?: { readonly project: Project; readonly scoped: Config; readonly base: string },
) {
  const requested = context.url.searchParams.get("resourceView");
  const view = requested === "processes" || requested === "storage" || requested === "limits" ? requested : "overview";
  const tab = (name: string, title: string) => node("button", { type: "button", "data-fuzor-view-value": name, class: view === name ? "primary" : "", "aria-pressed": String(view === name) }, title);
  const panel = (views: readonly string[], content: HTMLElement) => { content.setAttribute("data-fuzor-view-values", views.join(" ")); content.hidden = !views.includes(view); return content; };

  if (projectScope) {
    const { project, scoped, base } = projectScope;
    const api = scoped.api.basePath;
    const capabilities = object(scoped.capabilities);
    const hasDb = object(capabilities.database).available === true;
    const hasStorage = object(capabilities.storage).available === true;
    const soft = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.catch(() => Effect.succeed(fallback)));
    const [health, tenantsRes, shardsRes, filesRes] = yield* Effect.all([
      hasDb ? soft(request(`${api}/database/health`), undefined) : Effect.succeed(undefined),
      hasDb ? soft(request(`${api}/database/tenants`), undefined) : Effect.succeed(undefined),
      hasDb ? soft(request(`${api}/database/shards`), undefined) : Effect.succeed(undefined),
      hasStorage ? soft(request(`${api}/storage/files`), undefined) : Effect.succeed(undefined),
    ], { concurrency: 4 });
    const healthObj = object(health);
    const tenants = array(object(tenantsRes).tenants);
    const shards = array(object(shardsRes).shards);
    const files = array(object(filesRes).files).map(object);
    const storageBytes = files.reduce((sum, entry) => sum + Number(entry.size || 0), 0);
    const runtimeStatus = label(project.runtime.status, "unknown");
    const runtimeEngine = label(object(object(scoped).runtime).engine, "node");
    const layout = project.dataLayout ? object(project.dataLayout) : undefined;
    const canOpenHost = canAccess(context.config.access, { permissions: ["server.manage"], scope: { type: "system" } });

    const workspace = page(
      node("div", { class: "actions", "aria-label": "Resource views" }, tab("overview", "Overview"), tab("processes", "Processes"), tab("storage", "Storage"), tab("limits", "Limits")),
      panel(["overview"], columns(3,
        statCard("Runtime", runtimeStatus, `Engine: ${runtimeEngine}`),
        statCard("Database", hasDb ? label(healthObj.status, "ready") : "unavailable", hasDb ? `${tenants.length} tenant(s) · ${shards.length} shard(s)` : "Database subsystem not enabled"),
        statCard("Storage", hasStorage ? formatBytes(storageBytes) : "unavailable", hasStorage ? `${files.length} stored file(s)` : "Storage subsystem not enabled"))),
      panel(["overview", "processes"], rowsCard("Processes",
        dataRow("App runtime", `${runtimeStatus} (${runtimeEngine})`, badge(runtimeStatus === "running" ? "ready" : runtimeStatus)),
        ...(layout?.current !== undefined ? [dataRow("Data layout", `Format ${label(layout.current)}${layout.target !== undefined && layout.target !== layout.current ? ` → target ${label(layout.target)}` : ""}`, badge("active"))] : []),
        dataRow("Runtime logs", "Inspect live execution logs and workload traces.", link("Open Logs", `${base}/logs`)))),
      panel(["storage"], rowsCard("Storage",
        ...(hasDb ? [
          dataRow("Database tenants", `${tenants.length} active tenant(s)`, link("Open Tenants", `${base}/database/tenants`)),
          dataRow("Database shards", `${shards.length} shard(s)`, link("Open Shards", `${base}/database/shards`)),
        ] : []),
        ...(hasStorage ? [dataRow("Stored files", `${files.length} file(s) · ${formatBytes(storageBytes)}`, link("Open Storage", `${base}/storage`))] : [dataRow("Stored files", "Storage subsystem not enabled", badge("unavailable"))]))),
      panel(["overview", "limits"], rowsCard("Limits",
        dataRow("Host resource limits", "CPU, memory, disk, and outbound limits are enforced by the host Platform.", canOpenHost ? link("Open Platform Resources", "/server/resources?resourceView=limits") : badge("Managed by Platform")))),
    );
    workspace.setAttribute("data-fuzor-view-query", "resourceView");
    workspace.setAttribute("data-fuzor-view-default", "overview");
    workspace.setAttribute("data-fuzor-view-active-class", "primary");
    return workspace;
  }

  const workspace = page(
    node("div", { class: "actions", "aria-label": "Resource views" }, tab("overview", "Overview"), tab("processes", "Processes"), tab("storage", "Storage"), tab("limits", "Limits")),
    resourceNotice("Host metrics are not collected yet", "This Platform does not report CPU, memory, disk or network usage, so nothing is charted here rather than showing numbers that are not real. The rows below are what this page will cover."),
    panel(["overview"], columns(3, statCard("CPU and memory", "planned", "Host pressure over time."), statCard("Disk", "planned", "What is consuming local storage."), statCard("Network", "planned", "Traffic per project."))),
    panel(["overview", "processes"], rowsCard("Processes", ...PROCESSES.map(([title, detail]) => dataRow(title, detail, badge("planned"))))),
    panel(["storage"], rowsCard("Storage", dataRow("Projects", "Project files and runtime state.", badge("planned")), dataRow("Databases", "Project databases and the System Store.", badge("planned")), dataRow("Backups and logs", "Retained snapshots and log files.", badge("planned")))),
    panel(["overview", "limits"], rowsCard("Limits", ...LIMITS.map(([title, detail]) => dataRow(title, detail, badge("planned")))))
  );
  workspace.setAttribute("data-fuzor-view-query", "resourceView");
  workspace.setAttribute("data-fuzor-view-default", "overview");
  workspace.setAttribute("data-fuzor-view-active-class", "primary");
  return workspace;
});

const LEVELS = [
  ["Owner", "Full system grants for the Zelavis instance and every project."],
  ["Operator", "Delegated support and operations grants across selected resources."],
  ["Reseller", "Scoped customer and project grants under a reseller boundary."],
  ["Customer", "Project-scoped grants for the customer's own apps and sites."]
] as const;

function scopeText(scope: unknown) {
  const value = object(scope);
  if (value.type === "project") return `project:${label(value.projectId ?? value.projectIdParam, "*")}`;
  if (value.type === "service") return `service:${label(value.serviceName ?? value.serviceNameParam, "*")}`;
  return value.type === "system" ? "system" : "global";
}

export const accessScreen = Effect.fn("ui.accessScreen")(function*(context: ScreenContext) {
  const access = object(context.config.access);
  const principal = object(access.principal);
  const permissions = array(principal.permissions).map(String);
  const grants = array(principal.grants).map(object);
  const wildcard = permissions.includes("*");
  return page(
    columns(3,
      statCard("Current view", label(access.label, "Unknown"), "The dashboard filters projects, menus, and actions from this principal."),
      statCard("Roles", array(principal.roles).map(String).join(", ") || "none", "Roles describe broad shape; permissions authorize concrete actions."),
      statCard("Project grants", String(array(access.projects).length), "Customer and reseller dashboards are project-scope first.")),
    rowsCard("Authenticated access",
      dataRow("Principal", label(principal.id, "No principal"), badge(label(principal.type, "anonymous"))),
      dataRow("Mode", label(access.mode, "unknown"), badge(label(access.mode, "unknown"))),
      dataRow("Permissions", permissions.join(", ") || "grants only", badge(wildcard ? "ready" : "planned"))),
    columns(2,
      rowsCard("Current grants", ...(grants.length
        ? grants.map(grant => dataRow(label(grant.permission), scopeText(grant.scope), badge("active")))
        : [dataRow("Wildcard owner", wildcard ? "All permissions" : "No grants", badge(wildcard ? "ready" : "planned"))])),
      rowsCard("User levels", ...LEVELS.map(([title, detail]) => dataRow(title, detail, badge(title === access.label ? "active" : "planned"))))),
    resourceNotice("One access model", "Platform users have roles and explicit scoped grants. Edit human account access in Users. Reseller organizations and Hosting Provider billing remain planned."));
});



export const permissionsScreen = Effect.fn("ui.permissionsScreen")(function*(_context: ScreenContext) {
  return page(
    columns(3,
      statCard("Scopes", "system / project / service", "Permissions become useful only when paired with a scope."),
      statCard("Authority", "endpoint", "Dashboard filtering is presentation; endpoints enforce access."),
      statCard("Plugin rule", "shared", "Hosting Provider and other modules use the same permission model.")),
    rowsCard("Initial permission vocabulary", ...VOCABULARY.map(([group, permission, detail]) => dataRow(permission, detail, badge(group.toLowerCase())))),
    resourceNotice("Permission names are still early", "The important part is the core shape: explicit permissions, system/project/service scopes, and endpoint enforcement before dashboard controls."));
});

export const accessUsersScreen = (context: ScreenContext) => authUsersScreen(context);

const platformStorageScreen = Effect.fn("ui.platformStorageScreen")(function*(context: ScreenContext) {
  const storageAvailable = object(object(context.config.capabilities).storage).available === true;
  return page(
    columns(2,
      statCard("Platform Storage", storageAvailable ? "ready" : "project-scoped", storageAvailable ? "File storage is mounted on this Platform runtime." : "Each Zelavis App manages its own isolated file storage inside its Project workspace."),
      statCard("Disk & quotas", "Resources", "Inspect host disk usage and storage limits under Server → Resources.")),
    rowsCard("Storage scope",
      dataRow("Project storage", "Open any Project's Server → Storage to browse buckets, uploads, and media assets.", link("Open Projects", "/projects")),
      dataRow("Host disk usage", "View storage capacity and limits for this Platform installation.", link("Open Resources", "/server/resources?resourceView=storage"))));
});

const platformWorkloadsScreen = Effect.fn("ui.platformWorkloadsScreen")(function*(context: ScreenContext) {
  const workloadsAvailable = object(object(context.config.capabilities).workloads).available === true;
  return page(
    columns(2,
      statCard("Platform Workloads", workloadsAvailable ? "ready" : "project-scoped", workloadsAvailable ? "Workloads are mounted on this Platform runtime." : "Functions, jobs, schedules, webhooks, and durable entities run inside each Project's isolated runtime."),
      statCard("Host processes", "Resources", "Inspect live Platform and Project processes under Server → Resources.")),
    rowsCard("Workloads scope",
      dataRow("Project workloads", "Open any Zelavis App's Server → Workloads to manage functions, jobs, schedules, webhooks, and entities.", link("Open Projects", "/projects")),
      dataRow("Running processes", "Monitor active host and Project processes.", link("Open Resources", "/server/resources?resourceView=processes"))));
});

export const hostScreens = {
  "/server": serverHomeScreen,
  "/server/resources": resourcesScreen,
  "/server/backups": backupsScreen,
  "/server/runtimes": runtimesScreen,
  "/server/domains": domainsScreen,
  "/server/database": systemStoreScreen,
  "/server/storage": platformStorageScreen,
  "/server/workloads": platformWorkloadsScreen,
  "/server/security": securityScreen,
  "/server/access": accessScreen,
  "/server/access/users": accessUsersScreen,
  "/server/access/roles": (context: ScreenContext) => rolesScreen(context),
  "/server/access/permissions": permissionsScreen
} as const satisfies Record<HostPath, (context: ScreenContext) => Effect.Effect<HTMLElement, unknown>>;
