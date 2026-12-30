import { Effect } from "effect";
import { array, label, object, request, type Config, type Project } from "./api.ts";
import { button, empty, link, node } from "./dom.ts";
import { badge, columns, dataRow, flashNotice, page, resourceNotice, rowsCard, setFlash, statCard } from "./page-kit.ts";
import { API_PREFIX, ROOT } from "./mount.ts";
import { siteUrl } from "./projects-pages.ts";
import type { ScreenContext } from "./screens.ts";

/**
 * Unified Frontend workspace for both the Platform (`/frontend`) and native Zelavis Projects
 * (`/projects/:projectId/frontend`).
 *
 * A Zelavis instance's Frontend is its public face:
 * - On the Platform, the active system frontend is `@zelavis/ui` (the dashboard itself).
 * - On a native Zelavis Project, it can be either an in-process Static Frontend installed
 *   from the Project's Marketplace, or an owned Server Frontend child Project (`ownerProjectId`)
 *   that serves `/` (and optional WebSockets) while `/zelavis/api/v1/auth/*` and `/zelavis/api/v1/app/*`
 *   remain served natively by the parent Project's Auth, Database, and Workloads engine.
 */
export const frontendScreen = Effect.fn("ui.frontendScreen")(function*(
  context: ScreenContext,
  scope: "platform" | "project",
  options?: { readonly project: Project; readonly scoped?: Config },
) {
  if (scope === "platform") {
    const services = array(context.config.serviceRegistry).map(object);
    const uiService = services.find((svc) => svc.name === "@zelavis/ui");
    const installedCount = services.filter((svc) => svc.kind === "frontend" && svc.status === "installed").length;
    return page(
      flashNotice("Frontend"),
      columns(3,
        statCard("Active frontend", "@zelavis/ui", "Built-in Fuzor dashboard (system frontend)"),
        statCard("Mount root", ROOT || "/", `API ${API_PREFIX}`),
        statCard("Installed frontends", String(installedCount || 1), "System UI is pinned for operator recovery"),
      ),
      rowsCard("Platform frontend",
        dataRow("Package", label(uiService?.name, "@zelavis/ui"), badge("system")),
        dataRow("Version", label(uiService?.version ?? object(context.config).version, "current")),
        dataRow("Switching policy", "The Platform's own dashboard frontend cannot be disabled so operators never lose control-plane access. Projects choose their own frontend under Project → Frontend or Project → Marketplace."),
      ),
      node("div", { class: "actions" },
        link("Appearance settings", "/settings/appearance", { class: "primary" }),
        link("Open Marketplace", "/marketplace"),
      ),
    );
  }

  const project = options!.project;
  const scoped = options!.scoped;
  const control = context.config;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const controlApi = control.api.basePath;

  const ownedResponse = yield* request(`${controlApi}/runtime/projects?ownerProjectId=${encodeURIComponent(project.id)}`)
    .pipe(Effect.catch(() => Effect.succeed({ projects: [] })));
  const ownedFrontends = array(object(ownedResponse).projects)
    .map(object)
    .filter((child) => child.kind === "frontend");

  const projectRegistry = array(scoped?.serviceRegistry).map(object);
  const installedStaticFrontends = projectRegistry.filter(
    (svc) => svc.kind === "frontend" && svc.status === "installed" && svc.scope !== "system",
  );

  const platformRegistry = array(control.serviceRegistry).map(object);
  const availableFrontendRecipes = platformRegistry.filter(
    (svc) => svc.kind === "frontend" && svc.scope !== "system",
  );

  const activeServerFrontend = ownedFrontends.find((child) => object(child.runtime).status === "running") ?? ownedFrontends[0];
  const activeStaticFrontend = installedStaticFrontends[0];

  const mode = activeServerFrontend
    ? "Server Frontend"
    : activeStaticFrontend
      ? "Static Frontend"
      : "Placeholder";
  const activeName = activeServerFrontend
    ? label(object(activeServerFrontend.recipe).name ?? activeServerFrontend.name)
    : activeStaticFrontend
      ? label(object(activeStaticFrontend.marketplace).title ?? activeStaticFrontend.name)
      : "Default placeholder";
  const activeStatus = activeServerFrontend
    ? label(object(activeServerFrontend.runtime).status, "stopped")
    : activeStaticFrontend
      ? "served in-process"
      : "unconfigured";

  const previewHref = siteUrl(project, context.url);

  const attachServerFrontend = (recipe: Record<string, unknown>) => {
    const recipeName = label(recipe.name, "");
    const title = label(object(recipe.marketplace).title ?? recipeName, "Frontend");
    const childId = `${project.id}-frontend`.slice(0, 63);
    context.run(
      request(`${controlApi}/runtime/projects`, "POST", {
        id: childId,
        name: `${project.name} · ${title}`,
        ownerProjectId: project.id,
        recipeName,
        start: true,
      }),
      () => {
        setFlash(`Attached ${title} as Server Frontend for ${project.name}.`);
        context.refresh();
      },
    );
  };

  const controlChild = (childId: string, action: "start" | "stop" | "restart") => {
    context.run(
      request(`${controlApi}/runtime/projects/${encodeURIComponent(childId)}/${action}`, "POST", {}),
      () => {
        setFlash(`Frontend ${action} requested.`);
        context.refresh();
      },
    );
  };

  const removeChild = (childId: string) => {
    context.run(
      request(`${controlApi}/runtime/projects/${encodeURIComponent(childId)}`, "DELETE"),
      () => {
        setFlash("Removed attached Server Frontend.");
        context.refresh();
      },
    );
  };

  const activeRows = activeServerFrontend
    ? [
        dataRow("Frontend", activeName, badge(activeStatus)),
        dataRow("Owned Project ID", label(activeServerFrontend.id)),
        dataRow("Routing split", "/ → Server Frontend (HTML, assets & WebSockets) · /zelavis/api/v1/auth/* & /zelavis/api/v1/app/* → Zelavis App Engine"),
        ...(previewHref ? [dataRow("Site preview", previewHref, node("a", { href: previewHref, target: "_blank", rel: "noopener" }, "Open site"))] : []),
      ]
    : activeStaticFrontend
      ? [
          dataRow("Package", activeName, badge("in-process")),
          dataRow("Version", label(activeStaticFrontend.version, "installed")),
          dataRow("Routing split", "/ → Static Frontend (served directly by Project runtime) · /zelavis/api/v1/auth/* & /zelavis/api/v1/app/* → Zelavis App Engine"),
          ...(previewHref ? [dataRow("Site preview", previewHref, node("a", { href: previewHref, target: "_blank", rel: "noopener" }, "Open site"))] : []),
        ]
      : [];

  const activeActions = activeServerFrontend
    ? (() => {
        const childId = label(activeServerFrontend.id, "");
        const running = object(activeServerFrontend.runtime).status === "running";
        return node("div", { class: "actions" },
          running
            ? button("Restart", () => controlChild(childId, "restart"))
            : button("Start", () => controlChild(childId, "start"), { class: "primary" }),
          ...(running ? [button("Stop", () => controlChild(childId, "stop"))] : []),
          button("Detach", () => removeChild(childId)),
          link("Domains", `${base}/domains`),
          link("Browse Frontends", `${base}/marketplace?tab=frontends`),
        );
      })()
    : node("div", { class: "actions" },
        link("Choose in Marketplace", `${base}/marketplace?tab=frontends`, { class: "primary" }),
        link("Domains", `${base}/domains`),
      );

  const recipeCard = availableFrontendRecipes.length > 0
    ? rowsCard("Available Server Frontends",
        ...availableFrontendRecipes.map((recipe) => {
          const title = label(object(recipe.marketplace).title ?? recipe.name);
          const summary = label(object(recipe.marketplace).summary, `${label(recipe.name)} · attaches as an owned Server Frontend while keeping this Project's Auth, Database & Workloads.`);
          const alreadyAttached = ownedFrontends.some((child) => object(child.recipe).name === recipe.name);
          return dataRow(
            title,
            summary,
            alreadyAttached
              ? badge("attached")
              : button("Attach", () => attachServerFrontend(recipe)),
          );
        }),
      )
    : undefined;

  return page(
    flashNotice("Frontend"),
    columns(3,
      statCard("Mode", mode, activeName),
      statCard("Status", activeStatus, activeServerFrontend ? "Owned child process" : activeStaticFrontend ? "Zero-process static bundle" : "Serving built-in placeholder"),
      statCard("App Backend", project.engineVersion ?? "zelavis", "Auth, Database, RLS & Realtime Rooms stay intact when swapping frontends"),
    ),
    activeRows.length > 0
      ? rowsCard("Active frontend", ...activeRows)
      : empty("No frontend attached yet", "This Project serves a placeholder at /. Install a static frontend from Marketplace → Frontends or attach a Server Frontend below — your Auth accounts, Database collections, and Workloads stay untouched."),
    activeActions,
    ...(recipeCard ? [recipeCard] : []),
    resourceNotice("Same-origin Auth & Realtime", "Public domains bound to this Project automatically route /zelavis/api/v1/auth/* and /zelavis/api/v1/app/* (including Realtime Rooms & WebSocket subscriptions) directly to this Project's App Engine while forwarding everything else to the active Frontend."),
  );
});
