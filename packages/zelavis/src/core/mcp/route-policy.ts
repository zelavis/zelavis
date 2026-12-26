import { trimEnds } from "../trim.js";
import type { ZelavisResolvedRoute } from "../runtime/contracts.js";

export const MAX_MCP_TOOL_NAME_LENGTH = 128;
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * Normalizes an operation or route identifier into a valid MCP tool name
 * (`1..128` characters, matching SEP-986 `[A-Za-z0-9_.-]`).
 */
export function normalizeMcpToolName(raw: string): string {
  const cleaned = trimEnds(raw.trim().replace(/[^A-Za-z0-9_.-]+/g, "_"), "._-");
  const base = cleaned.length > 0 ? cleaned : "zelavis_tool";
  return base.length <= MAX_MCP_TOOL_NAME_LENGTH
    ? base
    : base.slice(0, MAX_MCP_TOOL_NAME_LENGTH);
}

/**
 * Identifies infrastructure, browser-redirect, static-asset, and wildcard
 * passthrough routes that are not callable user/agent operations.
 */
export function isNonToolInfrastructureRoute(resolved: ZelavisResolvedRoute<any>): boolean {
  const { endpointGroup, route, fullPath } = resolved;
  if (route.spec?.mcp?.exclude === true) return true;
  if (endpointGroup.origin.type === "frontend") return true;

  const method = route.method.toUpperCase();
  const normalized = fullPath.replace(/\{([^{}]+)\}/g, ":$1");

  // Root / frontend catch-alls
  if (method === "GET" && (normalized === "/*path" || normalized === "/:path" || /\/\*path$/.test(normalized) && !normalized.includes("/api/"))) {
    return true;
  }

  // Static service UI assets, page capabilities, OpenAPI, and the MCP endpoint itself
  if (
    /\/runtime\/(?:service-page(?:\.css|-capability|-assets\/)|service-elements\.js$|service-ui(?:\.js|\.css|\/)|page-capabilities\/|openapi(?:\.json)?$|mcp(?:\/|$))/.test(normalized)
  ) {
    return true;
  }

  // Browser OAuth redirect callbacks
  if (/\/auth\/oauth\/:[^/]+\/callback$/.test(normalized)) {
    return true;
  }

  // Provider webhook ingress and public HTTP workload ingress
  if (
    (method === "POST" && /\/plugins\/[a-z][A-Za-z0-9]*\/webhooks\/:[^/]+$/.test(normalized)) ||
    (method === "POST" && /\/workloads\/webhooks\/:[^/]+\/:[^/]+$/.test(normalized)) ||
    /\/workloads\/http\/:[^/]+\/\*path$/.test(normalized)
  ) {
    return true;
  }

  // Internal Project-to-Platform capability-token heartbeats
  if (/\/runtime\/project-(?:leases|shards)\//.test(normalized)) {
    return true;
  }

  // Internal dashboard sidebar helper
  if (route.id === "database.menu.tables" || /\/database\/menu\/tables$/.test(normalized)) {
    return true;
  }

  // Wildcard Gateway passthroughs and Project-scoped App MCP endpoints (Two-Plane Split)
  if (
    /\/runtime\/projects\/:[^/]+\/(?:proxy|data|followers|app)\/\*path$/.test(normalized) ||
    /\/runtime\/projects\/:[^/]+\/mcp$/.test(normalized)
  ) {
    return true;
  }

  return false;
}
