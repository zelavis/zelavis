import { accountPageTitles, isAccountPath } from "../src/account-routes.ts";
import { dashboardRoutes } from "./dashboard-routes.ts";
import type { RouteDefinition } from "fuzor/runtime";
export type DashboardHandle = { pageLabel: string; sidebarTrail: readonly string[] };
const handle = (pageLabel: string, ...sidebarTrail: string[]): DashboardHandle => ({ pageLabel, sidebarTrail });
const declared = dashboardRoutes.map(path => ({ path, id: path === "/" ? "projects" : path.slice(1).replace(/[^a-z0-9]+/gi, "-") }));
/** The Database and Domains workspaces are request-rendered HTML components (`pages/projects/[projectId]/*`), not runtime templates. */
const requestRendered = new Set(["/projects/:projectId/database", "/projects/:projectId/domains"]);
export const clientRoutes: Record<string, string> = Object.fromEntries(declared.filter(route => !requestRendered.has(route.path)).map(route => [route.path, route.path.startsWith("/projects/:projectId/") ? "/project-section/" : route.path === "/projects/:projectId" ? "/project/" : route.path.startsWith("/server/") ? "/server-section/" : route.path.startsWith("/settings/") ? "/settings/" : "/"]));
Object.assign(clientRoutes, { "/:section*": "/", "/projects/:projectId/:section*": "/project-section/", "/server/:section*": "/server-section/", "/settings/:section*": "/settings/" });
const routeHandle = (path: string): DashboardHandle => {
  if (path.startsWith("/projects/:projectId")) {
    const section = path.split("/")[3];
    const title = section === "backend" ? "Server"
      : section === "runtimes" ? "Deployment backends"
      : section ? section[0].toUpperCase() + section.slice(1) : "Project overview";
    return handle(title, "project", ...(section && !section.startsWith(":") ? [section] : []));
  }
  if (path.startsWith("/server")) {
    const seg = path.split("/")[2];
    const title = seg === "runtimes" ? "Deployment backends" : seg ? seg[0]!.toUpperCase() + seg.slice(1) : "Server";
    return handle(title, "server");
  }
  if (isAccountPath(path)) return handle(accountPageTitles[path]);
  if (path.startsWith("/settings")) return handle("Settings", "settings");
  if (path === "/auth") return handle("Auth", "auth");
  if (path === "/agents") return handle("Agents", "extensions");
  return handle(path === "/" || path === "/projects" ? "Projects" : path.slice(1));
};
export const routeTree: readonly RouteDefinition[] = [{ id: "platform", path: "/", handle: handle("Projects"), children: [
  ...[...new Map(declared.map(route => [route.path, route])).values()].filter(route => route.path !== "/").map(route => ({ id: route.id, path: route.path, handle: routeHandle(route.path) })),
  { id: "project-section", path: "/projects/:projectId/:section*", handle: handle("Project", "project") },
  { id: "service-page", path: "/:section*", handle: handle("Service page") }
] }];

/** Explicit domain routes carry projectId but have no dynamic :section parameter. */
export function dashboardSection(path: string, params: Readonly<Record<string, string | undefined>>): string | undefined {
  if (params.section !== undefined) return params.section;
  if (!params.projectId || !path.startsWith("/projects/")) return undefined;
  return path.split("/").slice(3).join("/") || undefined;
}
