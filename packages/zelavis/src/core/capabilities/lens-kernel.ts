import * as Effect from "effect/Effect";
import { integration, present } from "../runtime/effect-boundary.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisDataLensKind,
  ZelavisInterfaceLensId,
} from "./types.js";

/**
 * Unified Lens Execution Kernel.
 *
 * Bridges Zelavis's two Lens layers into one canonical execution & projection model:
 * - **Materialized Lenses (Data Lenses in `zelavis/db`)**: stateful storage & index
 *   projections (`document`, `search`, `measure`, `graph`, `spatial`, `vector`).
 * - **Virtual Lenses (Wire & Client Interfaces)**: stateless protocol & presentation
 *   projections (`rest`, `rpc`, `graphql`, `soap`, `mcp`, `sdk`, `cli`, `row`, `document`).
 *
 * Wire Lenses compile incoming requests (GraphQL selections, SOAP operations, REST/RPC
 * queries, MCP tool calls) into a canonical `ZelavisLensExecutionPlan` carrying optional
 * pushed-down field projections (`select`), relation edge plans (`include`), and output
 * shape (`document` vs flat tabular `row`). The App runtime executes plans directly
 * against `zelavis/db` and App Workloads without an intermediate HTTP loopback.
 */

export type ZelavisLensOutputFormat = "document" | "row";

export interface ZelavisLensRelationInclude {
  /** Declared `ReferenceField` / graph edge name on the source collection. */
  readonly edge: string;
  /** Optional target field names to project on the related document(s). */
  readonly fields?: readonly string[];
}

export interface ZelavisLensPageInfo {
  readonly hasNextPage: boolean;
  readonly startCursor: string | null;
  readonly endCursor: string | null;
}

export interface ZelavisLensEdge<TNode = Record<string, unknown>> {
  readonly cursor: string;
  readonly node: TNode;
}

export interface ZelavisLensProjection {
  /**
   * Pushed-down `data` field paths to project directly inside `zelavis/db`
   * (e.g. `["summary", "total", "customer"]`). When omitted, all fields are kept.
   */
  readonly fields?: readonly string[];
  /**
   * Optional related edges to load in-engine with batched deduplication.
   */
  readonly include?: readonly ZelavisLensRelationInclude[];
  /**
   * Presentation shape for returned documents:
   * - `"document"` (default): `{ id, collection, version, createdAt, updatedAt, data: { ... } }`
   * - `"row"`: flat tabular record `{ _id, _collection, _version, _createdAt, _updatedAt, ...data }`
   */
  readonly format?: ZelavisLensOutputFormat;
  /**
   * When `true`, forces cursor-backed pagination (`findPage`) and emits Relay-compatible
   * `edges` and `pageInfo` alongside `documents`.
   */
  readonly includeCursors?: boolean;
}

export interface ZelavisLensExecutionPlan {
  readonly capability: ZelavisCapabilityDescriptor;
  readonly lens: ZelavisInterfaceLensId;
  readonly tenantId: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly projection?: ZelavisLensProjection;
}

export interface ZelavisLensExecutionMeta {
  /** How the plan was fulfilled (`direct-db` and `direct-workload` bypass internal HTTP). */
  readonly path: "direct-db" | "direct-workload" | "http-fallback";
  readonly dataLens?: ZelavisDataLensKind;
  readonly pushedProjection: boolean;
  readonly pushedFields?: readonly string[];
  readonly format: ZelavisLensOutputFormat;
}

export interface ZelavisLensExecutionResult {
  readonly status: number;
  readonly body: unknown;
  readonly meta: ZelavisLensExecutionMeta;
}

export const MAX_LENS_SELECT_FIELDS = 128;

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates and deduplicates pushed-down field paths (rejecting prototype keys and
 * bounding total projected fields).
 */
export function normalizeLensSelectFields(
  fields: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!fields || fields.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of fields) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    const segments = trimmed.split(".");
    if (segments.some((seg) => !seg || FORBIDDEN_PATH_SEGMENTS.has(seg))) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_LENS_SELECT_FIELDS) break;
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Parses a comma-separated `?select=a,b,c` query parameter into normalized field paths.
 */
export function parseSelectQueryParam(raw: string | null | undefined): readonly string[] | undefined {
  if (!raw || !raw.trim()) return undefined;
  return normalizeLensSelectFields(raw.split(","));
}

function readDottedPath(source: Record<string, unknown>, segments: readonly string[]): {
  readonly found: boolean;
  readonly value: unknown;
} {
  let current: unknown = source;
  for (const segment of segments) {
    if (!isPlainRecord(current) || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return { found: false, value: undefined };
    }
    current = current[segment];
  }
  return { found: true, value: current };
}

function writeDottedPath(
  target: Record<string, unknown>,
  segments: readonly string[],
  value: unknown,
): void {
  let cursor = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i]!;
    const existing = cursor[seg];
    if (isPlainRecord(existing)) {
      cursor = existing;
    } else {
      const next: Record<string, unknown> = {};
      cursor[seg] = next;
      cursor = next;
    }
  }
  cursor[segments[segments.length - 1]!] = value;
}

/**
 * Projects a plain `data` object to only the requested field paths (supporting
 * both top-level keys and dotted nested paths). Returns a shallow-projected copy.
 */
export function projectDataFields<T extends Record<string, unknown>>(
  data: T,
  select: readonly string[] | undefined,
): Record<string, unknown> {
  const normalized = normalizeLensSelectFields(select);
  if (!normalized) return data;
  const out: Record<string, unknown> = {};
  for (const path of normalized) {
    const segments = path.split(".");
    const read = readDottedPath(data, segments);
    if (read.found) {
      writeDottedPath(out, segments, read.value);
    }
  }
  return out;
}

/**
 * Projects a stored document object into a flat tabular Row Lens record:
 * `{ _id, _collection, _version, _createdAt, _updatedAt, ...data }`.
 */
export function projectDocumentToRow(doc: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (doc.id !== undefined) row._id = doc.id;
  if (doc.collection !== undefined) row._collection = doc.collection;
  if (doc.version !== undefined) row._version = doc.version;
  if (doc.createdAt !== undefined) row._createdAt = doc.createdAt;
  if (doc.updatedAt !== undefined) row._updatedAt = doc.updatedAt;
  if (doc.score !== undefined) row._score = doc.score;
  if (doc.distance !== undefined) row._distance = doc.distance;
  if (isPlainRecord(doc.data)) {
    for (const [key, value] of Object.entries(doc.data)) {
      if (!FORBIDDEN_PATH_SEGMENTS.has(key)) {
        row[key] = value;
      }
    }
  }
  return row;
}

/**
 * Applies `format: "row"` transformation to a single-document or `{ documents: [...] }`
 * collection payload. When `format` is `"document"` (or omitted), returns the payload unchanged.
 */
export function applyLensOutputFormat(
  body: unknown,
  format: ZelavisLensOutputFormat | undefined,
): unknown {
  if (format !== "row" || !isPlainRecord(body)) return body;
  if (Array.isArray(body.documents)) {
    const rows = body.documents.map((doc) =>
      isPlainRecord(doc) ? projectDocumentToRow(doc) : doc,
    );
    const { documents: _docs, ...rest } = body;
    return { ...rest, rows };
  }
  if (typeof body.id === "string" && isPlainRecord(body.data)) {
    return projectDocumentToRow(body);
  }
  return body;
}

/**
 * Builds a Relay-compatible `{ edges, pageInfo }` envelope from a `zelavis/db`
 * `findPage` result (`documents`, `cursors`, `next`).
 */
export function buildRelayPageEnvelope<TNode extends Record<string, unknown>>(input: {
  readonly documents: readonly TNode[];
  readonly cursors?: readonly string[];
  readonly next?: string;
}): {
  readonly documents: readonly TNode[];
  readonly edges: readonly ZelavisLensEdge<TNode>[];
  readonly pageInfo: ZelavisLensPageInfo;
} {
  const { documents, cursors, next } = input;
  const edges: ZelavisLensEdge<TNode>[] = documents.map((node, idx) => ({
    cursor: cursors?.[idx] ?? String(node.id ?? idx),
    node,
  }));
  return {
    documents,
    edges,
    pageInfo: {
      hasNextPage: Boolean(next),
      startCursor: edges.length > 0 ? edges[0]!.cursor : null,
      endCursor: next ?? (edges.length > 0 ? edges[edges.length - 1]!.cursor : null),
    },
  };
}

/**
 * Per-request DataLoader-style cache for batched relation loading across
 * interface lenses (GraphQL nested edges, OData `$expand`, lens `include`).
 *
 * Caches `(targetCollection, selectKey, id)` so repeated references across
 * sibling rows or nested branches are fetched from `zelavis/db` at most once.
 */
export function createLensRelationBatchLoader(
  fetchBatch: (
    targetCollection: string,
    ids: readonly string[],
    select?: readonly string[],
  ) => Promise<ReadonlyMap<string, Record<string, unknown>>>,
): (
  targetCollection: string,
  ids: readonly string[],
  select?: readonly string[],
) => Promise<ReadonlyMap<string, Record<string, unknown>>> {
  const cache = new Map<string, Map<string, Record<string, unknown> | null>>();
  return (targetCollection, ids, select) => {
    const normalizedSelect = normalizeLensSelectFields(select);
    const cacheKey = `${targetCollection}::${normalizedSelect ? normalizedSelect.join(",") : "*"}`;
    let bucket = cache.get(cacheKey);
    if (!bucket) {
      bucket = new Map<string, Record<string, unknown> | null>();
      cache.set(cacheKey, bucket);
    }
    const missing: string[] = [];
    const seenMissing = new Set<string>();
    for (const id of ids) {
      if (!id || bucket.has(id) || seenMissing.has(id)) continue;
      seenMissing.add(id);
      missing.push(id);
    }
    if (missing.length === 0) {
      const hit = new Map<string, Record<string, unknown>>();
      for (const id of ids) {
        const val = bucket.get(id);
        if (val) hit.set(id, val);
      }
      return Promise.resolve(hit);
    }
    const targetBucket = bucket;
    return present(
      Effect.gen(function* () {
        const loaded = yield* integration(() => fetchBatch(targetCollection, missing, normalizedSelect));
        for (const id of missing) {
          targetBucket.set(id, loaded.get(id) ?? null);
        }
        const out = new Map<string, Record<string, unknown>>();
        for (const id of ids) {
          const val = targetBucket.get(id);
          if (val) out.set(id, val);
        }
        return out;
      }),
    );
  };
}
