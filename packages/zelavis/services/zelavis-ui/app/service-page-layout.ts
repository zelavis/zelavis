import { applyFramedContentInset } from "./content-area.ts";
import { observeScrollEdges } from "./scroll-edges.ts";

let stop: (() => void) | undefined;
let revision: number | undefined;

function start() {
  const scrollport = document.scrollingElement;
  if (!(scrollport instanceof HTMLElement) || revision === undefined) return;
  const current = revision;
  stop?.();
  stop = observeScrollEdges(scrollport, edges => {
    window.parent.postMessage({ zelavis: "service-page-scroll", revision: current, ...edges }, location.origin);
  });
}

window.addEventListener("message", event => {
  if (window.parent === window || event.source !== window.parent || event.origin !== location.origin) return;
  const data = event.data;
  if (data?.zelavis !== "service-page-scroll-request" || !Number.isSafeInteger(data.revision)) return;
  if (typeof data.inset === "string" && /^\d{1,2}px$/.test(data.inset)) {
    applyFramedContentInset(document, data.inset);
  }
  revision = data.revision;
  start();
});
window.addEventListener("pagehide", () => { stop?.(); stop = undefined; });
window.addEventListener("pageshow", event => { if (event.persisted) start(); });
