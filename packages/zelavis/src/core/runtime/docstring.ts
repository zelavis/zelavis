/**
 * Bounded, runtime-neutral parser for JSDoc blocks and function docstrings.
 *
 * Used by plugin loading, `zelavis.createAPI`, `defineOperation`, and the MCP
 * tool generator to map source-level documentation (`@summary`, `@description`,
 * `@param`, `@returns`, `@deprecated`, `@example`) into route specs and MCP
 * tool schemas without touching filesystem or host APIs.
 */

export const MAX_DOCSTRING_SOURCE_CHARS = 2 * 1024 * 1024;

export interface ParsedParamDoc {
  readonly name: string;
  readonly jsonType?: "string" | "number" | "integer" | "boolean" | "object" | "array";
  readonly enumValues?: readonly string[];
  readonly optional?: boolean;
  readonly defaultValue?: string;
  readonly description?: string;
}

export interface ParsedDocstring {
  readonly summary?: string;
  readonly description?: string;
  readonly params: Readonly<Record<string, ParsedParamDoc>>;
  readonly returns?: string;
  readonly deprecated?: boolean | string;
  readonly examples: readonly string[];
}

function cleanCommentBody(raw: string): string {
  const trimmed = raw.trim();
  const inner = trimmed.startsWith("/**") && trimmed.endsWith("*/")
    ? trimmed.slice(3, -2)
    : trimmed.startsWith("/*") && trimmed.endsWith("*/")
      ? trimmed.slice(2, -2)
      : trimmed;
  return inner
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd())
    .join("\n")
    .trim();
}

function parseJsDocType(rawType: string | undefined): {
  jsonType?: ParsedParamDoc["jsonType"];
  enumValues?: readonly string[];
  optional?: boolean;
} {
  if (!rawType) return {};
  let text = rawType.trim();
  let optional = false;
  if (text.endsWith("=")) {
    optional = true;
    text = text.slice(0, -1).trim();
  }
  const parts = text.split("|").map((part) => part.trim()).filter(Boolean);
  const nonUndefined = parts.filter((part) => part !== "undefined" && part !== "void");
  if (nonUndefined.length < parts.length) optional = true;

  if (
    nonUndefined.length > 0 &&
    nonUndefined.every((part) => /^(['"])(?:\\.|(?!\1).)*\1$/.test(part))
  ) {
    return {
      jsonType: "string",
      enumValues: nonUndefined.map((part) => part.slice(1, -1)),
      ...(optional ? { optional: true } : {}),
    };
  }

  const primary = (nonUndefined[0] ?? text).toLowerCase();
  if (primary === "string") return { jsonType: "string", ...(optional ? { optional: true } : {}) };
  if (primary === "int" || primary === "integer" || primary === "bigint") {
    return { jsonType: "integer", ...(optional ? { optional: true } : {}) };
  }
  if (primary === "number" || primary === "float" || primary === "double") {
    return { jsonType: "number", ...(optional ? { optional: true } : {}) };
  }
  if (primary === "boolean" || primary === "bool") {
    return { jsonType: "boolean", ...(optional ? { optional: true } : {}) };
  }
  if (primary.endsWith("[]") || primary.startsWith("array") || primary.startsWith("readonlyarray")) {
    return { jsonType: "array", ...(optional ? { optional: true } : {}) };
  }
  if (primary === "object" || primary.startsWith("record<") || primary.startsWith("{")) {
    return { jsonType: "object", ...(optional ? { optional: true } : {}) };
  }
  return optional ? { optional: true } : {};
}

function parseParamTag(body: string): ParsedParamDoc | undefined {
  let cursor = body.trim();
  let rawType: string | undefined;
  if (cursor.startsWith("{")) {
    let depth = 0;
    let end = -1;
    for (let i = 0; i < cursor.length; i += 1) {
      if (cursor[i] === "{") depth += 1;
      else if (cursor[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > 0) {
      rawType = cursor.slice(1, end);
      cursor = cursor.slice(end + 1).trim();
    }
  }

  let optional = false;
  let defaultValue: string | undefined;
  let rawName: string | undefined;
  let rest = "";

  if (cursor.startsWith("[")) {
    const close = cursor.indexOf("]");
    if (close > 1) {
      optional = true;
      const bracketed = cursor.slice(1, close).trim();
      const eq = bracketed.indexOf("=");
      if (eq > 0) {
        rawName = bracketed.slice(0, eq).trim();
        defaultValue = bracketed.slice(eq + 1).trim();
      } else {
        rawName = bracketed;
      }
      rest = cursor.slice(close + 1).trim();
    }
  } else {
    const match = /^([A-Za-z_$][A-Za-z0-9_$.]*)(?:\s+(.*))?$/s.exec(cursor);
    if (match) {
      rawName = match[1];
      rest = (match[2] ?? "").trim();
    }
  }

  if (!rawName) return undefined;
  // Normalize `input.field` / `params.field` / `args.field` onto `field` so object-input
  // functions document individual properties directly.
  const dotIndex = rawName.indexOf(".");
  const normalizedName = dotIndex > 0 && ["input", "params", "args", "options", "payload", "body"].includes(rawName.slice(0, dotIndex))
    ? rawName.slice(dotIndex + 1)
    : rawName;
  if (!normalizedName || normalizedName.includes(".")) {
    // Skip root container placeholders like `@param {object} input` when nested fields follow,
    // unless it carries a standalone scalar parameter name.
    if (normalizedName.includes(".")) return undefined;
  }

  const description = rest.replace(/^-\s*/, "").trim() || undefined;
  const parsedType = parseJsDocType(rawType);
  return {
    name: normalizedName,
    ...(parsedType.jsonType ? { jsonType: parsedType.jsonType } : {}),
    ...(parsedType.enumValues ? { enumValues: parsedType.enumValues } : {}),
    ...((optional || parsedType.optional) ? { optional: true } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(description ? { description } : {}),
  };
}

/** Parses a JSDoc comment block (`/** ... *\/`) or plain docstring text. */
export function parseDocstring(raw: string): ParsedDocstring {
  if (!raw || raw.length > MAX_DOCSTRING_SOURCE_CHARS) {
    return { params: {}, examples: [] };
  }
  const cleaned = cleanCommentBody(raw);
  if (!cleaned) return { params: {}, examples: [] };

  const proseLines: string[] = [];
  const tags: Array<{ tag: string; value: string }> = [];
  let activeTag: { tag: string; lines: string[] } | undefined;

  for (const line of cleaned.split("\n")) {
    const tagMatch = /^@([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(line.trim());
    if (tagMatch) {
      if (activeTag) {
        tags.push({ tag: activeTag.tag, value: activeTag.lines.join("\n").trim() });
      }
      activeTag = { tag: tagMatch[1]!.toLowerCase(), lines: [tagMatch[2] ?? ""] };
    } else if (activeTag) {
      activeTag.lines.push(line);
    } else {
      proseLines.push(line);
    }
  }
  if (activeTag) {
    tags.push({ tag: activeTag.tag, value: activeTag.lines.join("\n").trim() });
  }

  const paragraphs = proseLines
    .join("\n")
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  let explicitSummary: string | undefined;
  let explicitDescription: string | undefined;
  let returns: string | undefined;
  let deprecated: boolean | string | undefined;
  const examples: string[] = [];
  const params: Record<string, ParsedParamDoc> = {};

  for (const entry of tags) {
    switch (entry.tag) {
      case "summary":
        explicitSummary = entry.value.replace(/\s+/g, " ").trim() || undefined;
        break;
      case "description":
      case "desc":
        explicitDescription = entry.value.trim() || undefined;
        break;
      case "param":
      case "arg":
      case "argument": {
        const param = parseParamTag(entry.value);
        if (param) params[param.name] = param;
        break;
      }
      case "returns":
      case "return": {
        const cleanedReturn = entry.value.replace(/^\{[^}]*\}\s*/, "").replace(/^-\s*/, "").trim();
        if (cleanedReturn) returns = cleanedReturn;
        break;
      }
      case "deprecated":
        deprecated = entry.value.trim() || true;
        break;
      case "example":
        if (entry.value.trim()) examples.push(entry.value.trim());
        break;
      default:
        break;
    }
  }

  const summary = explicitSummary ?? paragraphs[0];
  const restProse = explicitSummary
    ? paragraphs.join("\n\n")
    : paragraphs.slice(1).join("\n\n");
  const descriptionParts = [explicitDescription, restProse].filter((part): part is string => Boolean(part && part.trim()));
  const description = descriptionParts.length > 0 ? descriptionParts.join("\n\n") : undefined;

  return {
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    params,
    ...(returns ? { returns } : {}),
    ...(deprecated !== undefined ? { deprecated } : {}),
    examples,
  };
}

/** Merges two parsed docstrings, preferring fields from `primary` when present. */
export function mergeDocstrings(
  primary: ParsedDocstring | undefined,
  secondary: ParsedDocstring | undefined,
): ParsedDocstring | undefined {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const summary = primary.summary ?? secondary.summary;
  const description = primary.description ?? secondary.description;
  const returns = primary.returns ?? secondary.returns;
  const deprecated = primary.deprecated ?? secondary.deprecated;
  return {
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    params: { ...secondary.params, ...primary.params },
    ...(returns ? { returns } : {}),
    ...(deprecated !== undefined ? { deprecated } : {}),
    examples: primary.examples.length > 0 ? primary.examples : secondary.examples,
  };
}

/**
 * Extracts inline parameter JSDoc comments and leading body docstrings (`/** ... *\/`)
 * preserved on a runtime JavaScript function via `Function.prototype.toString()`.
 */
export function extractFunctionDocstring(fn: (...args: any[]) => unknown): ParsedDocstring | undefined {
  if (typeof fn !== "function") return undefined;
  let source: string;
  try {
    source = Function.prototype.toString.call(fn);
  } catch {
    return undefined;
  }
  if (!source || source.length > MAX_DOCSTRING_SOURCE_CHARS || !source.includes("/**")) {
    return undefined;
  }

  let merged: ParsedDocstring | undefined;

  // 1. Leading docstring immediately inside the function body: `(...) { /** ... */ ... }` or `=> { /** ... */ }`
  const bodyOpen = source.indexOf("{");
  if (bodyOpen >= 0) {
    const afterBrace = source.slice(bodyOpen + 1);
    const leadingMatch = /^\s*(\/\*\*[\s\S]*?\*\/)/.exec(afterBrace);
    if (leadingMatch?.[1]) {
      merged = mergeDocstrings(merged, parseDocstring(leadingMatch[1]));
    }
  }

  // 2. Inline parameter comments inside the parameter list: `fn(/** @param ... */ x)`
  const parenOpen = source.indexOf("(");
  if (parenOpen >= 0 && (bodyOpen < 0 || parenOpen < bodyOpen)) {
    const headerSlice = bodyOpen >= 0 ? source.slice(parenOpen + 1, bodyOpen) : source.slice(parenOpen + 1);
    const paramRegex = /\/\*\*([\s\S]*?)\*\/\s*([A-Za-z_$][A-Za-z0-9_$]*)/g;
    const inlineParams: Record<string, ParsedParamDoc> = {};
    let match: RegExpExecArray | null;
    while ((match = paramRegex.exec(headerSlice)) !== null) {
      const comment = parseDocstring(`/**${match[1] ?? ""}*/`);
      const paramName = match[2]!;
      if (Object.keys(comment.params).length > 0) {
        Object.assign(inlineParams, comment.params);
      } else if (comment.summary && !["input", "ctx", "context", "req"].includes(paramName)) {
        inlineParams[paramName] = { name: paramName, description: comment.summary };
      }
    }
    if (Object.keys(inlineParams).length > 0) {
      merged = mergeDocstrings(merged, { params: inlineParams, examples: [] });
    }
  }

  if (!merged) return undefined;
  const hasContent = Boolean(
    merged.summary ||
      merged.description ||
      merged.returns ||
      merged.deprecated !== undefined ||
      merged.examples.length > 0 ||
      Object.keys(merged.params).length > 0,
  );
  return hasContent ? merged : undefined;
}

/**
 * Scans a JavaScript or TypeScript module source string for `/** ... *\/` JSDoc
 * blocks immediately preceding object properties/methods (`resource: { /** ... *\/ action() {} }`)
 * or route identifiers (`id: "..."`, `operationId: "..."`).
 *
 * Bounded to `MAX_DOCSTRING_SOURCE_CHARS` so pathological inputs are skipped in O(1).
 */
export function extractModuleJsDocs(source: string): ReadonlyMap<string, ParsedDocstring> {
  const result = new Map<string, ParsedDocstring>();
  if (!source || source.length > MAX_DOCSTRING_SOURCE_CHARS || !source.includes("/**")) {
    return result;
  }

  // Track enclosing object property identifiers using brace depth so nested
  // `{ resource: { /** doc */ action() {} } }` maps to both `resource.action` and `action`.
  const propertyStack: Array<{ depth: number; name: string }> = [];
  let depth = 0;
  let index = 0;
  const length = source.length;
  let pendingDoc: ParsedDocstring | undefined;

  const currentContainer = (): string | undefined => {
    for (let k = propertyStack.length - 1; k >= 0; k -= 1) {
      if (propertyStack[k]!.depth === depth - 1) {
        return propertyStack[k]!.name;
      }
    }
    return undefined;
  };

  while (index < length) {
    const ch = source[index]!;

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      index += 1;
      continue;
    }

    // String / template literals
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      index += 1;
      while (index < length) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }

    // Line comment
    if (ch === "/" && source[index + 1] === "/") {
      const nl = source.indexOf("\n", index + 2);
      index = nl === -1 ? length : nl + 1;
      continue;
    }

    // Block or JSDoc comment
    if (ch === "/" && source[index + 1] === "*") {
      const isJsDoc = source[index + 2] === "*" && source[index + 3] !== "/";
      const close = source.indexOf("*/", index + 2);
      if (close === -1) break;
      if (isJsDoc) {
        pendingDoc = parseDocstring(source.slice(index, close + 2));
      }
      index = close + 2;
      continue;
    }

    if (ch === "{") {
      // If a JSDoc preceded an object literal `{ id: "route.id", ... }`, bind it to `id` / `operationId`.
      if (pendingDoc) {
        const snippet = source.slice(index, Math.min(length, index + 512));
        const idMatch = /\b(?:operationId|id)\s*:\s*(['"])([A-Za-z0-9_.-]+)\1/.exec(snippet);
        if (idMatch?.[2]) {
          result.set(idMatch[2], pendingDoc);
        }
        pendingDoc = undefined;
      }
      depth += 1;
      index += 1;
      continue;
    }

    if (ch === "}") {
      while (propertyStack.length > 0 && propertyStack[propertyStack.length - 1]!.depth >= depth - 1) {
        propertyStack.pop();
      }
      depth = Math.max(0, depth - 1);
      pendingDoc = undefined;
      index += 1;
      continue;
    }

    // Identifiers (potential object property or method names)
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      let end = index + 1;
      while (end < length) {
        const c = source[end]!;
        if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "$") {
          end += 1;
        } else {
          break;
        }
      }
      const ident = source.slice(index, end);
      index = end;

      // Skip modifier keywords (`async`, `get`, `set`, `static`, `export`, `const`, `function`)
      if (ident === "async" || ident === "export" || ident === "const" || ident === "let" || ident === "function") {
        continue;
      }

      // Peek past whitespace to see if this identifier is a property/method key (`ident:` or `ident(`)
      let lookahead = index;
      while (lookahead < length && (source[lookahead] === " " || source[lookahead] === "\t" || source[lookahead] === "\r" || source[lookahead] === "\n")) {
        lookahead += 1;
      }
      const nextChar = source[lookahead];
      if (nextChar === ":" || nextChar === "(" || nextChar === "<") {
        if (pendingDoc) {
          const parent = currentContainer();
          if (parent) {
            result.set(`${parent}.${ident}`, pendingDoc);
          }
          if (!result.has(ident)) {
            result.set(ident, pendingDoc);
          }
          pendingDoc = undefined;
        }
        if (nextChar === ":") {
          let afterColon = lookahead + 1;
          while (afterColon < length && (source[afterColon] === " " || source[afterColon] === "\t" || source[afterColon] === "\r" || source[afterColon] === "\n")) {
            afterColon += 1;
          }
          if (source[afterColon] === "{") {
            propertyStack.push({ depth: depth, name: ident });
          }
        }
      } else {
        pendingDoc = undefined;
      }
      continue;
    }

    pendingDoc = undefined;
    index += 1;
  }

  return result;
}
