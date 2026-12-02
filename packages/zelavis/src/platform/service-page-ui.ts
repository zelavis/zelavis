/**
 * Components for service pages that did not ask for them.
 *
 * A service page is plain HTML in its own document. When the installed frontend supplies a component runtime
 * (`serviceUi`), the Platform adds a stylesheet and a module to each HTML page it serves, so the page can write
 * `<zv-select>` and have it work with no build step of its own. A page that brings its own components opts out with
 * `<meta name="zelavis-service-ui" content="none">`.
 */

const optOut = /<meta\b[^>]*\bname\s*=\s*["']?zelavis-service-ui["']?[^>]*\bcontent\s*=\s*["']?none["']?/i;
const marker = "data-zelavis-service-ui";
const layoutMarker = "data-zelavis-service-layout";

export interface ServiceUiLinks {
  readonly stylesheet: string;
  readonly script: string;
  readonly layoutScript?: string;
}

/** Inject frame layout and optional components once, at the top of the head. */
export function injectServiceUi(html: string, links: ServiceUiLinks): string {
  const components = optOut.test(html) || html.includes(marker) ? ""
    : `<link rel="stylesheet" href="${links.stylesheet}" ${marker}><script type="module" src="${links.script}" ${marker}></script>`;
  const layout = links.layoutScript && !html.includes(layoutMarker)
    ? `<script type="module" src="${links.layoutScript}" ${layoutMarker}></script>` : "";
  const tags = components + layout;
  if (!tags) return html;
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return `${html.slice(0, head.index + head[0].length)}${tags}${html.slice(head.index + head[0].length)}`;
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return `${html.slice(0, root.index + root[0].length)}<head>${tags}</head>${html.slice(root.index + root[0].length)}`;
  return `${tags}${html}`;
}

/** A short revision of an asset's text, for its ETag: the same text always names the same revision. */
export function serviceUiRevision(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}
