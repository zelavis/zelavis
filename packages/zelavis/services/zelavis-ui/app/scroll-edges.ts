export interface ScrollEdges {
  readonly above: boolean;
  readonly below: boolean;
}

export function setScrollEdges(element: Element, { above, below }: ScrollEdges) {
  element.toggleAttribute("data-scroll-above", above);
  element.toggleAttribute("data-scroll-below", below);
}

/** Reflect vertical overflow so the scrollport can fade the edges that hide content. */
export function observeScrollEdges(scrollport: Element, onChange?: (edges: ScrollEdges) => void): () => void {
  const document = scrollport.ownerDocument;
  const scrollTarget = scrollport === document.scrollingElement ? document : scrollport;
  let previous: ScrollEdges | undefined;
  const update = () => {
    const remaining = scrollport.scrollHeight - scrollport.clientHeight - scrollport.scrollTop;
    const visible = scrollport.clientHeight > 0;
    const edges = { above: visible && scrollport.scrollTop > 1, below: visible && remaining > 1 };
    if (previous?.above === edges.above && previous.below === edges.below) return;
    previous = edges;
    setScrollEdges(scrollport, edges);
    onChange?.(edges);
  };

  const sizes = new ResizeObserver(update);
  const observeChildren = () => {
    sizes.disconnect();
    sizes.observe(scrollport);
    for (const child of scrollport.children) sizes.observe(child);
    update();
  };
  const children = new MutationObserver(observeChildren);
  children.observe(scrollport, { childList: true });
  scrollTarget.addEventListener("scroll", update, { passive: true });
  observeChildren();

  return () => {
    children.disconnect();
    sizes.disconnect();
    scrollTarget.removeEventListener("scroll", update);
    setScrollEdges(scrollport, { above: false, below: false });
  };
}
