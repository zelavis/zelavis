import { sidebarIcons } from "virtual:zelavis-sidebar-icons";

const artwork = new Map(Object.entries({
  projects: "M3 7h6l2 2h10v10H3z",
  overview: "M4 13h7V4H4zM15 4h5v5h-5zM4 17h7v3H4zM15 13h5v7h-5z",
  marketplace: "M4 10l2-5h12l2 5M4 10v9h16v-9M4 10h16M9 10V8m6 2V8M10 19v-5h4v5",
  auth: "M12 3l7 3v5c0 4-2.7 7.3-7 10-4.3-2.7-7-6-7-10V6zM9 12l2 2 4-4",
  database: "M19 6c0 1.7-3.1 3-7 3S5 7.7 5 6s3.1-3 7-3 7 1.3 7 3zM5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3",
  server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01M12 7h5m-5 10h5",
  assistant: "M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z",
  settings: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-5 2v4",
  domains: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c2 2.5 3 5.5 3 9s-1 6.5-3 9c-2-2.5-3-5.5-3-9s1-6.5 3-9z",
  users: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-2a7 7 0 0 1 7-4h2a7 7 0 0 1 7 4v2",
  roles: "M8 7h6l5 5-7 7-7-7 3-5zM10 10h.01",
  content: "M7 3h7l4 4v14H7zM14 3v5h4M10 12h5m-5 4h5",
  storage: "M4 7h16v13H4zM3 4h18v3H3zM9 12h6",
  media: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M16 9h.01",
  workloads: "M13 3l-8 11h6l-1 7 9-11h-7z",
  extensions: "M4 9h4V5h4v4h4V5h4v15H4zM9 20v-4h6v4",
  frontend: "M4 5h16v14H4zM4 9h16M7 7h.01",
  resources: "M3 12h4l3-7 4 14 3-7h4",
  fabric: "M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  isolation: "M4 6h16v4H4zM4 14h16v4H4zM8 8h.01M8 16h.01",
  security: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z",
  backups: "M4 12a8 8 0 1 0 2-5M4 5v7h6m2-4v5l3 2",
  logs: "M5 5h14v14H5zM8 9h8m-8 3h8m-8 3h5",
  terminal: "M4 5h16v14H4zM7 9l3 3-3 3m6 0h4",
  page: "M6 3h8l4 4v14H6zM14 3v5h4M9 13h6m-6 4h6",
}));

export function createSidebarIcons(document: Document) {
  const create = sidebarIcons(document, (name, owner) => {
    const path = artwork.get(name) ?? artwork.get("page")!;
    const namespace = "http://www.w3.org/2000/svg";
    const svg = owner.createElementNS(namespace, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.6");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("focusable", "false");
    const line = owner.createElementNS(namespace, "path");
    line.setAttribute("d", path);
    svg.append(line);
    return svg;
  });
  return (path: string, iconName?: string) => {
    const [, scope, resource, section] = path.split("?")[0].split("/");
    const name = iconName ?? (scope === "projects" && section === "backend" ? "server"
      : scope === "services" ? "extensions"
      : scope === "projects" && resource ? section || "overview"
      : scope === "server" || scope === "settings" ? resource || scope : scope || "projects");
    const icon = create(artwork.has(name) ? name : "page");
    icon?.classList.add("sidebar-item-icon");
    icon?.setAttribute("aria-hidden", "true");
    return icon;
  };
}
