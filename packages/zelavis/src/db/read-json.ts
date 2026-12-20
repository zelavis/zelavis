/** Check JSON without trusting unbounded input, retaining the offending path. */
export const isPlainJson = (value: unknown): { readonly ok: true } | { readonly ok: false; readonly path: string } => {
  const pending: Array<{ value: unknown; path: string; depth: number }> = [{ value, path: "$", depth: 0 }];
  let nodes = 0;
  while (pending.length > 0) {
    const item = pending.pop()!;
    nodes++;
    if (nodes > 100_000 || item.depth > 64) return { ok: false, path: `${item.path} (too large or too deep)` };
    const v = item.value;
    if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) continue;
    if (Array.isArray(v)) {
      if (v.length > 100_000 - nodes - pending.length) return { ok: false, path: `${item.path} (too large or too deep)` };
      for (let i = v.length - 1; i >= 0; i--) pending.push({ value: v[i], path: `${item.path}[${i}]`, depth: item.depth + 1 });
      continue;
    }
    if (typeof v !== "object" || v === null || (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)) return { ok: false, path: item.path };
    if (Object.getOwnPropertySymbols(v).length > 0) return { ok: false, path: item.path };
    for (const key in v) {
      if (!Object.hasOwn(v, key)) continue;
      if (pending.length + nodes >= 100_000) return { ok: false, path: `${item.path} (too large or too deep)` };
      const entry: unknown = (v as Record<string, unknown>)[key];
      if (entry === undefined) nodes++;
      else pending.push({ value: entry, path: `${item.path}.${key}`, depth: item.depth + 1 });
    }
  }
  return { ok: true };
};
/** The bytes `JSON.stringify` writes for a string, quotes included, counted without building it. */
const jsonStringBytes = (value: string): number => {
  // Long strings with no escapes or multi-byte characters are common in document bodies.
  if (value.length >= 64 && !/["\\\x00-\x1f\u007f-\uffff]/.test(value)) return value.length + 2;
  let bytes = 2;
  for (let at = 0; at < value.length; at++) {
    const code = value.charCodeAt(at);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) bytes += 2;
    else if (code < 0x20) bytes += 6;
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && at + 1 < value.length && (value.charCodeAt(at + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      at += 1;
    } else if (code >= 0xd800 && code <= 0xdfff) bytes += 6; // a lone surrogate is written as an escape
    else bytes += 3;
  }
  return bytes;
};

/**
 * The size in bytes of `value` as JSON, or `undefined` once it passes `limit`, counted without building the
 * text: an answer that is too large is refused before anything the size of it is allocated. `value` is plain
 * JSON (`isPlainJson`), so its depth is already bounded.
 */
export const jsonSizeWithin = (value: unknown, limit: number): number | undefined => {
  let total = 0;
  const add = (bytes: number): boolean => {
    total += bytes;
    return total <= limit;
  };
  const walk = (node: unknown): boolean => {
    if (node === null) return add(4);
    switch (typeof node) {
      case "string": return node.length <= limit - total && add(jsonStringBytes(node));
      case "boolean": return add(node ? 4 : 5);
      case "number": return add(String(node).length);
    }
    if (Array.isArray(node)) {
      if (!add(2 + Math.max(0, node.length - 1))) return false;
      for (const item of node) if (!walk(item === undefined ? null : item)) return false;
      return true;
    }
    if (!add(2)) return false;
    let first = true;
    for (const key of Object.keys(node as object)) {
      const entry = (node as Record<string, unknown>)[key];
      if (entry === undefined) continue;
      if (!add((first ? 0 : 1) + jsonStringBytes(key) + 1)) return false;
      first = false;
      if (!walk(entry)) return false;
    }
    return true;
  };
  return walk(value) ? total : undefined;
};
