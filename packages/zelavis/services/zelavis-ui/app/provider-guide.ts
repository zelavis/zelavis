import { array, label, object } from "./api.ts";
import { node } from "./dom.ts";

/**
 * Renders a collapsible, verified step-by-step setup guide for a DNS or Registrar provider,
 * including a safe external HTTPS portal link, numbered instructions, and prerequisite notes.
 */
export function renderProviderGuide(provider: Record<string, unknown>): HTMLElement | undefined {
  const raw = provider.setupGuide;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const guide = object(raw);
  const portalUrl = typeof guide.portalUrl === "string" && /^https:\/\/[^\s]+$/u.test(guide.portalUrl)
    ? guide.portalUrl
    : undefined;
  const portalLabel = typeof guide.portalLabel === "string" && guide.portalLabel.trim()
    ? guide.portalLabel.trim()
    : "Open provider portal";
  const steps = array(guide.steps).filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  const note = typeof guide.note === "string" && guide.note.trim() ? guide.note.trim() : undefined;
  if (!portalUrl && steps.length === 0 && !note) return undefined;

  const title = label(provider.title) || "provider";
  return node("details", { class: "provider-guide", "data-provider-guide": label(provider.name) },
    node("summary", {}, `How to create ${title} API credentials`),
    node("div", { class: "provider-guide-body" },
      portalUrl
        ? node("p", {}, node("a", { href: portalUrl, target: "_blank", rel: "noreferrer noopener" }, `${portalLabel} ↗`))
        : undefined,
      steps.length > 0
        ? node("ol", {}, ...steps.map((step) => node("li", {}, step)))
        : undefined,
      note ? node("p", { class: "muted" }, note) : undefined));
}
