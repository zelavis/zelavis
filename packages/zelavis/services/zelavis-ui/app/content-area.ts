import { observeScrollEdges, setScrollEdges } from "./scroll-edges.ts";

const noOverflow = { above: false, below: false };

/** Count space reserved for the scrollbar as part of the shared inset. */
export function mountContentArea(scrollport: HTMLElement): () => void {
  const align = () => {
    const width = `${scrollport.offsetWidth - scrollport.clientWidth}px`;
    if (scrollport.style.getPropertyValue("--content-area-scrollbar") !== width) {
      scrollport.style.setProperty("--content-area-scrollbar", width);
    }
  };
  const resize = new ResizeObserver(align);
  resize.observe(scrollport);
  align();
  const stop = observeScrollEdges(scrollport);
  return () => {
    resize.disconnect();
    stop();
    scrollport.style.removeProperty("--content-area-scrollbar");
  };
}

export function applyFramedContentInset(document: Document, inset: string) {
  document.documentElement.style.setProperty("--zelavis-service-page-inset", inset);
  if (document.head.querySelector("style[data-content-area]")) return;
  const layout = document.createElement("style");
  layout.setAttribute("data-content-area", "");
  layout.textContent = `:root body {
    box-sizing: border-box;
    margin: 0;
    padding: var(--zelavis-service-page-inset);
    padding-inline-end: max(0px, calc(var(--zelavis-service-page-inset) - (100vw - 100%)));
  }`;
  document.head.prepend(layout);
}

/** Attach the current frame to the same viewport fades as native content. */
export function mountFramedContentArea(frame: HTMLIFrameElement, trusted: boolean): () => void {
  const owner = frame.ownerDocument.defaultView!;
  let stop: (() => void) | undefined;
  let revision = 0;
  const receive = (event: MessageEvent) => {
    if (!frame.isConnected || event.source !== frame.contentWindow || event.origin !== "null" || revision === 0) return;
    const data = event.data;
    if (data?.zelavis !== "service-page-scroll" || data.revision !== revision || typeof data.above !== "boolean" || typeof data.below !== "boolean") return;
    setScrollEdges(frame, { above: data.above, below: data.below });
  };
  const load = () => {
    stop?.();
    stop = undefined;
    setScrollEdges(frame, noOverflow);
    const inset = owner.getComputedStyle(frame).getPropertyValue("--section-gap").trim();
    if (trusted) {
      const document = frame.contentDocument;
      const scrollport = document?.scrollingElement;
      if (!document || !scrollport || !document.head) return;
      applyFramedContentInset(document, inset);
      stop = observeScrollEdges(scrollport, edges => setScrollEdges(frame, edges));
    } else {
      frame.contentWindow?.postMessage({ zelavis: "service-page-scroll-request", revision: ++revision, inset }, "*");
    }
  };
  if (!trusted) owner.addEventListener("message", receive);
  frame.addEventListener("load", load);
  return () => {
    stop?.();
    if (!trusted) owner.removeEventListener("message", receive);
    frame.removeEventListener("load", load);
    setScrollEdges(frame, noOverflow);
  };
}
