import { VOCABULARY } from "./permission-vocabulary.ts";
import { Effect } from "effect";
import { array, label, object, request, type Config, type Project } from "./api.ts";
import { apiExplorerScreen } from "./api-explorer-page.ts";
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
import { tenantsScreen } from "./tenants-pages.ts";
import { crossTenantIndexesScreen } from "./cross-tenant-indexes-page.ts";
import { shardsScreen } from "./shards-page.ts";
import { databaseImagesScreen } from "./database-images-page.ts";

type HostPath =
  | "/server"
  | "/server/resources"
  | "/server/backups"
  | "/server/isolation"
  | "/server/domains"
  | "/server/database"
  | "/server/database/api"
  | "/server/database/tenants"
  | "/server/database/cross-tenant-indexes"
  | "/server/database/shards"
  | "/server/database/images"
  | "/server/storage"
  | "/server/workloads"
  | "/server/security"
  | "/server/access"
  | "/server/access/users"
  | "/server/access/roles"
  | "/server/access/permissions";

/** Server pages about the host itself: the overview, isolation, domains, the System Store, security and access. */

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
      title: "Isolation",
      path: `${base}/isolation`,
      status: isProject ? "Managed by Platform" : "Host policy",
      detail: isProject
        ? "Runtime isolation drivers managed by the host Platform."
        : "Host capabilities, minimum isolation and optional Docker images.",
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

export const isolationScreen = Effect.fn("ui.isolationScreen")(function*(context: ScreenContext) {
  const api = `${context.config.api.basePath}/runtime/isolation`;
  const data = object(yield* request(api));
  const policy = object(data.policy);
  const docker = object(data.docker);
  const manage = canAccess(context.config.access, { permissions: ["server.isolation.manage"] });
  const update = (patch: Record<string, unknown>) => context.run(request(`${api}/policy`, "POST", patch), () => context.refresh());
  const choices = [
    ["auto", "Automatic", "Use Firecracker first, then Hardened Linux. A trusted process is the last option."],
    ["hardened-os", "Require OS isolation", "Refuse a standard process. Allow a qualified sandbox, guest or Docker image."],
    ["microvm", "Require a microVM", "Only a qualified Firecracker guest can run. Host Docker images are excluded."],
  ] as const;
  const modes = array(object(data.host).isolationModes).map(object).map(mode => {
    const ready = mode.executable === true && mode.available === true && mode.state === "ready";
    return dataRow(label(mode.title), label(mode.error, label(mode.description)),
      badge(ready ? "ready" : mode.state === "degraded" ? "degraded" : "unavailable"));
  });
  const enabled = policy.docker === true;
  const qualified = docker.executable === true && docker.state === "ready";
  return page(
    resourceNotice("New Projects", "Zelavis selects the strongest compatible mode that meets the recipe requirements. Policy changes leave existing assignments in place."),
    rowsCard("Minimum isolation", ...choices.map(([minimum, title, detail]) =>
      dataRow(title, detail, policy.minimum === minimum ? badge("Selected") :
        manage ? button("Select", () => update({ minimum })) : ""))),
    rowsCard("Host capabilities", ...modes,
      ...(manage ? [dataRow("Check this host", "Refresh isolation and Docker availability.",
        button("Check again", () => context.run(request(`${api}/detect`, "POST", {}), () => context.refresh())))] : [])),
    rowsCard("Docker images",
      dataRow(enabled ? "Enabled" : "Disabled", "Run pinned HTTP images. Outbound connections are blocked by default. Recipes can request a bridge with outbound access. Fabric controls placement.",
        manage && (enabled || qualified) ? button(enabled ? "Disable Docker" : "Enable Docker", () => update({ docker: !enabled })) : badge(enabled ? "Enabled" : "Disabled")),
      dataRow("Local Agent", qualified ? "Docker Engine passed the host checks." : label(docker.error, "A qualified local Agent is required."),
        badge(qualified ? "ready" : "unavailable"))));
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
  const hasPlatformDb = object(object(context.config.capabilities).database).available === true;
  const legacyNamespace = context.url.searchParams.get("namespace") ?? "";
  const dbTenant = context.url.searchParams.get("databaseTenant") ?? "";
  const dbTable = context.url.searchParams.get("databaseTable") ?? "";
  const dbSystemView = context.url.searchParams.get("databaseSystemView") ?? "";
  const dbAfter = context.url.searchParams.get("databaseAfter") ?? undefined;

  // Unified Platform `zelavis/db` Database Browser (100% parity with Native Projects).
  if (hasPlatformDb && !legacyNamespace) {
    const dbApi = `${context.config.api.basePath}/database`;
    const dbLink = (params: Record<string, string | undefined>) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, v);
      return qs.size ? `/server/database?${qs}` : "/server/database";
    };
    const navBar = node("div", { class: "actions" },
      link("API Explorer", "/server/database/api"),
      link("Tenants", "/server/database/tenants"),
      link("Cross-Tenant Indexes", "/server/database/cross-tenant-indexes"),
      link("Shards", "/server/database/shards"),
      link("Images", "/server/database/images"),
    );

    if (dbSystemView) {
      const tenantsRes = yield* request(`${dbApi}/tenants`).pipe(Effect.catch(() => Effect.succeed({ tenants: [] })));
      const tenants = array(object(tenantsRes).tenants).filter((v): v is string => typeof v === "string");
      const activeTenant = dbTenant || tenants[0] || "zelavis-system";
      const result = object(yield* request(`${dbApi}/maintenance/system/views/${encodeURIComponent(dbSystemView)}?tenantId=${encodeURIComponent(activeTenant)}&limit=50`));
      const rows = array(result.rows).map((row, index) => {
        const rec = object(row);
        return { id: label(rec.id ?? rec.name ?? rec.collection, `row-${index}`), data: rec };
      });
      const body = rows.length > 0
        ? (() => {
            const island = document.createElement("fz-island");
            island.setAttribute("src", "database-grid");
            island.setAttribute("props", JSON.stringify({
              readonly: true,
              collection: `System · ${dbSystemView}`,
              recordsJson: JSON.stringify(rows),
            }));
            return node("div", { class: "persistent-grid" }, island);
          })()
        : empty("No system rows", `System view "${dbSystemView}" is empty for Tenant ${activeTenant}.`);
      return page(
        node("div", { class: "database-head" },
          node("div", { class: "database-title" }, node("strong", {}, `System · ${dbSystemView}`), node("span", { class: "muted" }, `in ${activeTenant}`)),
          navBar,
        ),
        tenants.length > 1
          ? node("div", { class: "actions" }, ...tenants.map((tId) =>
              link(tId, dbLink({ databaseTenant: tId, databaseSystemView: dbSystemView }), tId === activeTenant ? { class: "primary" } : undefined),
            ))
          : undefined,
        body,
      );
    }

    if (dbTable) {
      const activeTenant = dbTenant || "zelavis-system";
      const pageRes = object(yield* request(`${dbApi}/documents/${encodeURIComponent(dbTable)}/page`, "POST", {
        tenantId: activeTenant,
        limit: 50,
        ...(dbAfter ? { after: dbAfter } : {}),
      }));
      const docs = array(pageRes.documents).map(object);
      const next = typeof pageRes.next === "string" ? pageRes.next : undefined;
      const gridRecords = docs.map((doc, index) => ({
        id: label(doc.id, `row-${index}`),
        data: object(doc.data),
      }));
      const isReadOnly = activeTenant === "zelavis-system";
      const body = gridRecords.length > 0
        ? (() => {
            const island = document.createElement("fz-island");
            island.setAttribute("src", "database-grid");
            island.setAttribute("props", JSON.stringify({
              readonly: isReadOnly,
              collection: dbTable,
              recordsJson: JSON.stringify(gridRecords),
            }));
            return node("div", { class: "persistent-grid" }, island);
          })()
        : empty("No records on this page", `Collection "${dbTable}" in ${activeTenant} has no records.`);
      return page(
        ...(isReadOnly ? [resourceNotice("Platform System Store (zelavis/db)", "Tenant zelavis-system is read-only through the Database API; credentials and secrets are redacted automatically.")] : []),
        node("div", { class: "database-head" },
          node("div", { class: "database-title" }, node("strong", {}, dbTable), node("span", { class: "muted" }, `in ${activeTenant}`)),
          node("div", { class: "actions" }, link("All tables", "/server/database"), link("API Explorer", "/server/database/api"), link("Tenants", "/server/database/tenants")),
        ),
        body,
        node("div", { class: "actions" },
          ...(dbAfter === undefined ? [] : [link("First page", dbLink({ databaseTenant: activeTenant, databaseTable: dbTable }))]),
          ...(next === undefined ? [] : [link("Next page", dbLink({ databaseTenant: activeTenant, databaseTable: dbTable, databaseAfter: next }))]),
        ),
      );
    }

    // Overview: show all Platform zelavis/db tenants, collections, and system views.
    const [menuRes, tenantsRes] = yield* Effect.all([
      request(`${dbApi}/menu/tables`).pipe(Effect.catch(() => Effect.succeed({ items: [] }))),
      request(`${dbApi}/tenants/overview`).pipe(Effect.catch(() => Effect.succeed({ tenants: [] }))),
    ], { concurrency: 2 });
    const tableItems = array(object(menuRes).items).map(object);
    const dataTables = tableItems.filter((item) => typeof object(item.search).databaseTable === "string");
    const systemViews = tableItems.filter((item) => typeof object(item.search).databaseSystemView === "string");
    const tenants = array(object(tenantsRes).tenants).map(object);

    return page(
      columns(3,
        statCard("Engine", "zelavis/db", "Platform runs on the same multi-tenant engine as Native Projects"),
        statCard("Tenants", String(tenants.length), "zelavis-system (read-only + redacted) & Platform services"),
        statCard("Tables", String(dataTables.length), `${systemViews.length} system view(s)`),
      ),
      navBar,
      dataTables.length > 0
        ? rowsCard("Platform Database tables", ...dataTables.map((item) => {
            const search = object(item.search);
            const tId = label(search.databaseTenant, "zelavis-system");
            const tbl = label(search.databaseTable, "");
            return dataRow(label(item.title), `Tenant ${tId}`, link("Open", dbLink({ databaseTenant: tId, databaseTable: tbl })));
          }))
        : empty("No database tables yet", "Platform System Store collections and service tables appear here as records are written."),
      ...(systemViews.length > 0
        ? [rowsCard("System views", ...systemViews.map((item) => {
            const search = object(item.search);
            const view = label(search.databaseSystemView, "");
            const tId = label(search.databaseTenant, "zelavis-system");
            return dataRow(label(item.title), `zelavis/db metadata view`, link("Inspect", dbLink({ databaseTenant: tId, databaseSystemView: view })));
          }))]
        : []),
      resourceNotice("Platform Database", "Platform System Store records live in Tenant zelavis-system on zelavis/db (read-only with automatic secret redaction). Platform Auth remains strictly isolated in identity-database."),
    );
  }

  const api = `${context.config.api.basePath}/runtime/system-store/namespaces`;
  const namespace = legacyNamespace;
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
    return page(notice, node("div", { class: "actions" }, link("API Explorer", "/server/database/api")), card(undefined, body));
  }

  const query = new URLSearchParams({ limit: "50", ...(after === undefined ? {} : { after }) });
  const result = object(yield* request(`${api}/${encodeURIComponent(namespace)}/records?${query}`));
  const records = array(result.records).map(object);
  const next = typeof result.next === "string" ? result.next : undefined;
  const gridRecords = records.map((record, index) => {
    const rawValue = record.value;
    const isPlainObj = rawValue !== null && typeof rawValue === "object" && !Array.isArray(rawValue);
    const updatedAt = label(record.updatedAt, "");
    const data: Record<string, unknown> = isPlainObj
      ? { ...(rawValue as Record<string, unknown>), ...(updatedAt ? { updatedAt } : {}) }
      : { value: rawValue ?? null, ...(updatedAt ? { updatedAt } : {}) };
    return {
      id: label(record.key, `row-${index}`),
      data,
    };
  });
  let body: HTMLElement;
  if (gridRecords.length > 0) {
    const island = document.createElement("fz-island");
    island.setAttribute("src", "database-grid");
    island.setAttribute("props", JSON.stringify({
      readonly: true,
      collection: namespace,
      recordsJson: JSON.stringify(gridRecords),
    }));
    body = node("div", { class: "persistent-grid" }, island);
  } else {
    body = empty("No records on this page", "This table has nothing here.");
  }
  return page(notice,
    node("div", { class: "database-head" },
      node("div", { class: "database-title" }, node("strong", {}, namespace), node("span", { class: "muted" }, "in Platform System Store")),
      node("div", { class: "actions" }, link("API Explorer", "/server/database/api"), link("All tables", "/server/database"))),
    body,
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

const FALLBACK_LIMITS = [
  ["Sustained CPU", "Warn above 70%, mark critical above 90%."],
  ["Memory pressure", "Warn above 80% used RAM, mark critical above 95%."],
  ["Disk capacity", "Warn above 80% volume usage, mark critical above 92%."],
  ["Request error rate", "Warn above 5% 5xx errors, mark critical above 15%."],
] as const;

const numOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const fmtPercentOrUnavailable = (value: unknown): string => {
  const n = numOrNull(value);
  return n === null ? "unavailable" : `${n}%`;
};

const fmtBytesOrUnavailable = (value: unknown): string => {
  const n = numOrNull(value);
  return n === null ? "unavailable" : formatBytes(n);
};

const fmtMsOrUnavailable = (value: unknown): string => {
  const n = numOrNull(value);
  return n === null ? "unavailable" : `${n} ms`;
};

/** Fuzor owns this URL-backed 4-tab view (Overview, Processes, Storage, Limits) for both Platform and Project. */
export const resourcesScreen = Effect.fn("ui.resourcesScreen")(function*(
  context: ScreenContext,
  projectScope?: { readonly project: Project; readonly scoped: Config; readonly base: string },
) {
  const requested = context.url.searchParams.get("resourceView");
  const view = requested === "processes" || requested === "storage" || requested === "limits" ? requested : "overview";
  const tab = (name: string, title: string) => node("button", { type: "button", "data-fz-view-value": name, class: view === name ? "primary" : "", "aria-pressed": String(view === name) }, title);
  const panel = (views: readonly string[], content: HTMLElement) => { content.setAttribute("data-fz-view-values", views.join(" ")); content.hidden = !views.includes(view); return content; };
  const soft = <A>(effect: Effect.Effect<A, unknown>, fallback: A) => effect.pipe(Effect.catch(() => Effect.succeed(fallback)));

  if (projectScope) {
    const { project, scoped, base } = projectScope;
    const api = scoped.api.basePath;
    const platformApi = context.config.api.basePath;
    const capabilities = object(scoped.capabilities);
    const hasDb = object(capabilities.database).available === true;
    const hasStorage = object(capabilities.storage).available === true;
    const [health, tenantsRes, shardsRes, filesRes, metricsRes] = yield* Effect.all([
      hasDb ? soft(request(`${api}/database/health`), undefined) : Effect.succeed(undefined),
      hasDb ? soft(request(`${api}/database/tenants`), undefined) : Effect.succeed(undefined),
      hasDb ? soft(request(`${api}/database/shards`), undefined) : Effect.succeed(undefined),
      hasStorage ? soft(request(`${api}/storage/files`), undefined) : Effect.succeed(undefined),
      soft(request(`${platformApi}/runtime/projects/${encodeURIComponent(project.id)}/metrics`), undefined),
    ], { concurrency: 5 });
    const healthObj = object(health);
    const tenants = array(object(tenantsRes).tenants);
    const shards = array(object(shardsRes).shards);
    const files = array(object(filesRes).files).map(object);
    const storageBytes = files.reduce((sum, entry) => sum + Number(entry.size || 0), 0);
    const metricsObj = object(metricsRes);
    const latest = object(metricsObj.latest);
    const latestCpu = object(latest.cpu);
    const latestMem = object(latest.memory);
    const latestDisk = object(latest.disk);
    const latestNet = object(latest.network);
    const latestReq = object(latest.requests);
    const projectAlerts = array(metricsObj.alerts).map(object);
    const runtimeStatus = label(project.runtime.status, "unknown");
    const runtimeEngine = label(object(object(scoped).runtime).engine, "node");
    const layout = project.dataLayout ? object(project.dataLayout) : undefined;
    const canOpenHost = canAccess(context.config.access, { permissions: ["server.manage"], scope: { type: "system" } });
    const reqTotal = numOrNull(latestReq.total);

    const workspace = page(
      node("div", { class: "actions", "aria-label": "Resource views" }, tab("overview", "Overview"), tab("processes", "Processes"), tab("storage", "Storage"), tab("limits", "Limits")),
      panel(["overview"], columns(3,
        statCard("Runtime", runtimeStatus, `Engine: ${runtimeEngine} · CPU ${fmtPercentOrUnavailable(latestCpu.utilizationPercent)} · RSS ${fmtBytesOrUnavailable(latestMem.rssBytes)}`),
        statCard("Requests", reqTotal === null ? "unavailable" : `${reqTotal} req`, `p95 ${fmtMsOrUnavailable(latestReq.p95LatencyMs)} · errors ${fmtPercentOrUnavailable(latestReq.errorRatePercent)}`),
        statCard("Storage", hasStorage ? formatBytes(storageBytes) : fmtBytesOrUnavailable(latestDisk.bytes), hasStorage ? `${files.length} stored file(s) · disk ${fmtBytesOrUnavailable(latestDisk.bytes)}` : `Database: ${hasDb ? label(healthObj.status, "ready") : "unavailable"}`))),
      panel(["overview", "processes"], rowsCard("Processes",
        dataRow("App runtime", `${runtimeStatus} (${runtimeEngine}) · CPU ${fmtPercentOrUnavailable(latestCpu.utilizationPercent)} · RSS ${fmtBytesOrUnavailable(latestMem.rssBytes)}`, badge(runtimeStatus === "running" ? "ready" : runtimeStatus)),
        dataRow("Network & traffic", `rx ${fmtBytesOrUnavailable(latestNet.rxBytes)} · tx ${fmtBytesOrUnavailable(latestNet.txBytes)}`, badge(reqTotal === null ? "unavailable" : `${reqTotal} req`)),
        ...(layout?.current !== undefined ? [dataRow("Data layout", `Format ${label(layout.current)}${layout.target !== undefined && layout.target !== layout.current ? ` → target ${label(layout.target)}` : ""}`, badge("active"))] : []),
        dataRow("Runtime logs", "Inspect live execution logs and workload traces.", link("Open Logs", `${base}/logs`)))),
      panel(["storage"], rowsCard("Storage",
        dataRow("Project disk usage", "Bounded local directory usage for this Project.", badge(fmtBytesOrUnavailable(latestDisk.bytes))),
        ...(hasDb ? [
          dataRow("Database tenants", `${tenants.length} active tenant(s)`, link("Open Tenants", `${base}/database/tenants`)),
          dataRow("Database shards", `${shards.length} shard(s)`, link("Open Shards", `${base}/database/shards`)),
        ] : []),
        ...(hasStorage ? [dataRow("Stored files", `${files.length} file(s) · ${formatBytes(storageBytes)}`, link("Open Storage", `${base}/storage`))] : [dataRow("Stored files", "Storage subsystem not enabled", badge("unavailable"))]))),
      panel(["overview", "limits"], rowsCard("Limits",
        ...(projectAlerts.length > 0
          ? projectAlerts.map(alert => dataRow(label(alert.title), label(alert.detail, label(alert.description, "")), badge(label(alert.status, "unavailable"))))
          : []),
        dataRow("Host resource limits", "CPU, memory, disk, and outbound limits are enforced by the host Platform.", canOpenHost ? link("Open Platform Resources", "/server/resources?resourceView=limits") : badge("Managed by Platform")))),
    );
    workspace.setAttribute("data-fz-view-query", "resourceView");
    workspace.setAttribute("data-fz-view-default", "overview");
    workspace.setAttribute("data-fz-view-active-class", "primary");
    return workspace;
  }

  const apiBase = context.config.api.basePath;
  const canReadDebug = canAccess(context.config.access, { permissions: ["server.debug.read"], scope: { type: "system" } });
  const [metricsRes, processesRes] = yield* Effect.all([
    soft(request(`${apiBase}/runtime/metrics`), undefined),
    canReadDebug ? soft(request(`${apiBase}/runtime/debug/processes`), undefined) : Effect.succeed(undefined),
  ], { concurrency: 2 });

  const metricsObj = object(metricsRes);
  const hasTelemetry = metricsRes !== undefined && Object.keys(object(metricsObj.latest)).length > 0;
  const latest = object(metricsObj.latest);
  const cpu = object(latest.cpu);
  const mem = object(latest.memory);
  const disk = object(latest.disk);
  const net = object(latest.network);
  const req = object(latest.requests);
  const retention = object(metricsObj.retention);
  const alerts = array(metricsObj.alerts).map(object);
  const projectMetrics = array(metricsObj.projects).map(object);
  const liveProcesses = array(object(processesRes).processes).map(object);
  const reqTotal = numOrNull(req.total);

  const processRows = liveProcesses.length > 0
    ? liveProcesses.slice(0, 12).map(proc =>
      dataRow(
        `PID ${label(proc.pid)}${typeof proc.projectId === "string" ? ` · ${proc.projectId}` : ""}`,
        label(proc.command, ""),
        badge(label(proc.elapsed, "running"))))
    : projectMetrics.length > 0
      ? projectMetrics.map(entry => {
        const pCpu = object(entry.cpu);
        const pMem = object(entry.memory);
        const pReq = object(entry.requests);
        return dataRow(
          label(entry.projectId),
          `CPU ${fmtPercentOrUnavailable(pCpu.utilizationPercent)} · RSS ${fmtBytesOrUnavailable(pMem.rssBytes)} · ${numOrNull(pReq.total) ?? 0} req (p95 ${fmtMsOrUnavailable(pReq.p95LatencyMs)})`,
          badge(fmtPercentOrUnavailable(pCpu.utilizationPercent)));
      })
      : [dataRow("Platform runtime", hasTelemetry ? `Process RSS ${fmtBytesOrUnavailable(mem.rssBytes)} · heap ${fmtBytesOrUnavailable(mem.heapUsedBytes)}` : "Process listing is unavailable on this runtime.", badge(hasTelemetry ? "active" : "unavailable"))];

  const storageRows = [
    dataRow("Host volume", hasTelemetry ? `${fmtBytesOrUnavailable(disk.usedBytes)} used of ${fmtBytesOrUnavailable(disk.totalBytes)} (${fmtBytesOrUnavailable(disk.availableBytes)} free)` : "Host filesystem metrics unavailable.", badge(fmtPercentOrUnavailable(disk.utilizationPercent))),
    dataRow("Zelavis data directory", "Local databases, Project files, and retained snapshots.", badge(fmtBytesOrUnavailable(disk.dataDirectoryBytes))),
    ...projectMetrics.map(entry => dataRow(`Project ${label(entry.projectId)}`, "Bounded per-Project directory footprint.", badge(fmtBytesOrUnavailable(object(entry.disk).bytes)))),
  ];

  const limitRows = alerts.length > 0
    ? alerts.map(alert => dataRow(label(alert.title), label(alert.detail, label(alert.description, "")), badge(label(alert.status, "unavailable"))))
    : FALLBACK_LIMITS.map(([title, detail]) => dataRow(title, detail, badge("unavailable")));

  const workspace = page(
    node("div", { class: "actions", "aria-label": "Resource views" }, tab("overview", "Overview"), tab("processes", "Processes"), tab("storage", "Storage"), tab("limits", "Limits")),
    ...(hasTelemetry
      ? []
      : [resourceNotice("Host telemetry unavailable", "This runtime did not return operational metrics. Unavailable samples are reported explicitly rather than shown as zero.")]),
    panel(["overview"], columns(3,
      statCard("CPU and memory", hasTelemetry ? `${fmtPercentOrUnavailable(cpu.utilizationPercent)} · ${fmtPercentOrUnavailable(mem.utilizationPercent)}` : "unavailable", hasTelemetry ? `Load 1m: ${cpu.loadAverage1m ?? "unavailable"} · RSS ${fmtBytesOrUnavailable(mem.rssBytes)}` : "Host CPU and memory pressure."),
      statCard("Disk", fmtPercentOrUnavailable(disk.utilizationPercent), hasTelemetry ? `Data dir: ${fmtBytesOrUnavailable(disk.dataDirectoryBytes)} · Free: ${fmtBytesOrUnavailable(disk.availableBytes)}` : "Local storage capacity."),
      statCard("Network and requests", reqTotal === null ? "unavailable" : `${reqTotal} req`, hasTelemetry ? `p95 ${fmtMsOrUnavailable(req.p95LatencyMs)} · rx ${fmtBytesOrUnavailable(net.rxBytes)} · tx ${fmtBytesOrUnavailable(net.txBytes)} · ${label(retention.sampleCount, "0")} samples` : "Request latency, errors, and traffic."))),
    panel(["overview", "processes"], rowsCard("Processes", ...processRows)),
    panel(["storage"], rowsCard("Storage", ...storageRows)),
    panel(["overview", "limits"], rowsCard("Limits", ...limitRows)),
  );
  workspace.setAttribute("data-fz-view-query", "resourceView");
  workspace.setAttribute("data-fz-view-default", "overview");
  workspace.setAttribute("data-fz-view-active-class", "primary");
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
  "/server/isolation": isolationScreen,
  "/server/domains": domainsScreen,
  "/server/database": systemStoreScreen,
  "/server/database/api": (context) => apiExplorerScreen(context),
  "/server/database/tenants": (context) => tenantsScreen(context, context.config, "/server", "platform"),
  "/server/database/cross-tenant-indexes": (context) => crossTenantIndexesScreen(context, context.config, "/server"),
  "/server/database/shards": (context) => shardsScreen(context, context.config, "platform"),
  "/server/database/images": (context) => databaseImagesScreen(context, context.config),
  "/server/storage": platformStorageScreen,
  "/server/workloads": platformWorkloadsScreen,
  "/server/security": securityScreen,
  "/server/access": accessScreen,
  "/server/access/users": accessUsersScreen,
  "/server/access/roles": (context: ScreenContext) => rolesScreen(context),
  "/server/access/permissions": permissionsScreen
} as const satisfies Record<HostPath, (context: ScreenContext) => Effect.Effect<HTMLElement, unknown>>;
