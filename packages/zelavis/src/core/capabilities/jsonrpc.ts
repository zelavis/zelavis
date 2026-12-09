import * as Effect from "effect/Effect";
import { evaluate, integration, present, unwrapFailure } from "../runtime/effect-boundary.js";
import { normalizeLensSelectFields, type ZelavisLensProjection } from "./lens-kernel.js";
import { isCapabilityVisibleInLens, type ZelavisInterfaceLens } from "./registry.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
} from "./types.js";

/**
 * Runtime-neutral, zero-dependency JSON-RPC 2.0 + OpenRPC 1.3.2 Interface Lens.
 *
 * Projects any `ZelavisCapabilityGraph` into:
 * 1. An OpenRPC 1.3.2 discovery document (`openrpc.json` and `rpc.discover`).
 * 2. A strict JSON-RPC 2.0 single & bounded-batch dispatcher that maps every
 *    method directly onto `ZelavisCapabilityDescriptor`s via the unified lens
 *    execution kernel (`select` + `format: "document" | "row"` pushdown).
 */

export const MAX_JSONRPC_BATCH_SIZE = 32;
export const MAX_JSONRPC_BODY_BYTES = 256 * 1024;

export interface JsonRpcProjectionOptions {
  readonly title?: string;
  readonly version?: string;
  readonly serverUrl?: string;
}

export interface JsonRpcProjection {
  readonly revision: string;
  readonly openRpc: Readonly<Record<string, unknown>>;
  readonly methods: ReadonlyMap<string, ZelavisCapabilityDescriptor>;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponseObject {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorObject;
}

export interface ExecuteJsonRpcOptions {
  readonly projection: JsonRpcProjection;
  readonly rawBody: string | unknown;
  readonly invokeCapability: (
    capability: ZelavisCapabilityDescriptor,
    args: Record<string, unknown>,
    projection?: ZelavisLensProjection,
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
}

export interface JsonRpcExecutionResult {
  readonly status: number;
  /** `undefined` when all messages in the request were notifications (HTTP 204). */
  readonly body?: JsonRpcResponseObject | readonly JsonRpcResponseObject[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapHttpStatusToJsonRpcCode(status: number): number {
  if (status === 400) return -32602;
  if (status === 401) return -32001;
  if (status === 403) return -32003;
  if (status === 404) return -32004;
  if (status === 409) return -32009;
  if (status === 429) return -32029;
  return -32603;
}

/**
 * Projects a `ZelavisCapabilityGraph` into an OpenRPC 1.3.2 discovery document
 * and a JSON-RPC 2.0 method dispatch table.
 */
export function projectGraphToJsonRpc(
  graph: ZelavisCapabilityGraph,
  options: JsonRpcProjectionOptions = {},
): JsonRpcProjection {
  const methods = new Map<string, ZelavisCapabilityDescriptor>();
  const openRpcMethods: Record<string, unknown>[] = [];

  for (const cap of graph.capabilities) {
    if (!isCapabilityVisibleInLens(cap, "jsonrpc")) continue;
    const methodName = cap.name;
    if (methods.has(methodName) || methodName.startsWith("rpc.")) continue;
    methods.set(methodName, cap);

    const combined = cap.input.combinedJsonSchema;
    const props = isPlainRecord(combined.properties) ? combined.properties : {};
    const requiredSet = new Set(
      Array.isArray(combined.required)
        ? combined.required.filter((k): k is string => typeof k === "string")
        : [],
    );
    const params = Object.entries(props).map(([name, schema]) => ({
      name,
      required: requiredSet.has(name),
      ...(isPlainRecord(schema) && typeof schema.description === "string"
        ? { description: schema.description }
        : {}),
      schema: isPlainRecord(schema) ? schema : {},
    }));

    openRpcMethods.push({
      name: methodName,
      ...(cap.summary ? { summary: cap.summary } : {}),
      description: cap.description,
      paramStructure: "by-name",
      params,
      result: {
        name: "result",
        schema: cap.outputSchema ?? { type: "object", additionalProperties: true },
      },
      ...(cap.tags && cap.tags.length > 0 ? { tags: cap.tags.map((t) => ({ name: t })) } : {}),
    });
  }

  const openRpc: Record<string, unknown> = {
    openrpc: "1.3.2",
    info: {
      title: options.title ?? (graph.projectId ? `Zelavis App JSON-RPC (${graph.projectId})` : "Zelavis App JSON-RPC"),
      version: options.version ?? "v1",
      description: "Auto-generated OpenRPC 1.3.2 specification projected from the Zelavis Capability Graph.",
    },
    ...(options.serverUrl ? { servers: [{ name: "default", url: options.serverUrl }] } : {}),
    methods: openRpcMethods,
  };

  return {
    revision: graph.revision,
    openRpc,
    methods,
  };
}

export const jsonRpcInterfaceLens: ZelavisInterfaceLens<JsonRpcProjection, JsonRpcProjectionOptions> = {
  id: "jsonrpc",
  description: "Projects the Capability Graph into a JSON-RPC 2.0 dispatch table and OpenRPC 1.3.2 discovery schema.",
  project: projectGraphToJsonRpc,
};

function extractProjectionFromParams(
  rawParams: Record<string, unknown>,
): { readonly args: Record<string, unknown>; readonly projection?: ZelavisLensProjection } {
  const rawProj = rawParams._projection;
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawParams)) {
    if (k !== "_projection") args[k] = v;
  }
  if (!isPlainRecord(rawProj)) {
    return { args };
  }
  const fields = Array.isArray(rawProj.select)
    ? normalizeLensSelectFields(rawProj.select.filter((s): s is string => typeof s === "string"))
    : Array.isArray(rawProj.fields)
      ? normalizeLensSelectFields(rawProj.fields.filter((s): s is string => typeof s === "string"))
      : undefined;
  const format = rawProj.format === "row" ? ("row" as const) : rawProj.format === "document" ? ("document" as const) : undefined;
  const includeCursors = rawProj.includeCursors === true ? true : undefined;
  if (!fields && !format && !includeCursors) {
    return { args };
  }
  return {
    args,
    projection: {
      ...(fields ? { fields } : {}),
      ...(format ? { format } : {}),
      ...(includeCursors ? { includeCursors } : {}),
    },
  };
}

function executeSingleCall(
  item: unknown,
  options: ExecuteJsonRpcOptions,
): Effect.Effect<JsonRpcResponseObject | undefined> {
  return Effect.gen(function* () {
    if (!isPlainRecord(item)) {
      return {
        jsonrpc: "2.0" as const,
        id: null,
        error: { code: -32600, message: "Invalid Request: expected a JSON object." },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(item, "id");
    const rawId = item.id;
    const validId =
      !hasId || rawId === null || typeof rawId === "string" || (typeof rawId === "number" && Number.isFinite(rawId));
    if (!validId) {
      return {
        jsonrpc: "2.0" as const,
        id: null,
        error: { code: -32600, message: "Invalid Request: `id` must be a string, number, or null." },
      };
    }
    const id = hasId ? (rawId as string | number | null) : undefined;
    const reply = (payload: { result: unknown } | { error: JsonRpcErrorObject }): JsonRpcResponseObject | undefined =>
      hasId ? { jsonrpc: "2.0" as const, id: id ?? null, ...payload } : undefined;

    if (item.jsonrpc !== "2.0" || typeof item.method !== "string" || item.method.trim().length === 0) {
      return reply({
        error: { code: -32600, message: 'Invalid Request: expected `jsonrpc: "2.0"` and non-empty `method`.' },
      });
    }

    if (item.method === "rpc.discover") {
      return reply({ result: options.projection.openRpc });
    }

    const cap = options.projection.methods.get(item.method);
    if (!cap) {
      return reply({
        error: { code: -32601, message: `Method not found: "${item.method}".` },
      });
    }

    let rawArgs: Record<string, unknown> = {};
    if (item.params !== undefined) {
      if (isPlainRecord(item.params)) {
        rawArgs = item.params;
      } else if (Array.isArray(item.params)) {
        const propNames = Object.keys(cap.input.combinedJsonSchema.properties ?? {});
        for (let idx = 0; idx < item.params.length && idx < propNames.length; idx += 1) {
          rawArgs[propNames[idx]!] = item.params[idx];
        }
      } else {
        return reply({
          error: { code: -32602, message: "Invalid params: expected an object or array." },
        });
      }
    }

    const { args, projection } = extractProjectionFromParams(rawArgs);

    const callResult = yield* Effect.result(
      integration(() => options.invokeCapability(cap, args, projection)),
    );
    if (callResult._tag === "Failure") {
      const err = unwrapFailure(callResult.failure);
      return reply({
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : "Internal JSON-RPC error.",
        },
      });
    }

    const { status, body } = callResult.success;
    if (status >= 400) {
      const errMessage =
        isPlainRecord(body) && typeof body.error === "string"
          ? body.error
          : `Method "${item.method}" failed with status ${status}.`;
      return reply({
        error: {
          code: mapHttpStatusToJsonRpcCode(status),
          message: errMessage,
          data: { status },
        },
      });
    }

    return reply({ result: body });
  });
}

/**
 * Executes a single or batched JSON-RPC 2.0 request against a projected
 * `JsonRpcProjection`, enforcing bounds and routing every call through
 * `invokeCapability`.
 */
export function executeJsonRpcRequest(options: ExecuteJsonRpcOptions): Promise<JsonRpcExecutionResult> {
  return present(
    Effect.gen(function* () {
      let decoded: unknown = options.rawBody;
      if (typeof options.rawBody === "string") {
        if (new TextEncoder().encode(options.rawBody).byteLength > MAX_JSONRPC_BODY_BYTES) {
          return {
            status: 413,
            body: {
              jsonrpc: "2.0" as const,
              id: null,
              error: { code: -32600, message: `JSON-RPC payload exceeds ${MAX_JSONRPC_BODY_BYTES} bytes.` },
            },
          };
        }
        const parsed = yield* Effect.result(evaluate((): unknown => JSON.parse(options.rawBody as string)));
        if (parsed._tag === "Failure") {
          return {
            status: 200,
            body: {
              jsonrpc: "2.0" as const,
              id: null,
              error: { code: -32700, message: "Parse error: invalid JSON payload." },
            },
          };
        }
        decoded = parsed.success;
      }

      if (Array.isArray(decoded)) {
        if (decoded.length === 0) {
          return {
            status: 200,
            body: {
              jsonrpc: "2.0" as const,
              id: null,
              error: { code: -32600, message: "Invalid Request: empty JSON-RPC batch." },
            },
          };
        }
        if (decoded.length > MAX_JSONRPC_BATCH_SIZE) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0" as const,
              id: null,
              error: {
                code: -32600,
                message: `Invalid Request: batch size (${decoded.length}) exceeds maximum (${MAX_JSONRPC_BATCH_SIZE}).`,
              },
            },
          };
        }
        const results = yield* Effect.forEach(decoded, (entry) => executeSingleCall(entry, options), {
          concurrency: 4,
        });
        const responses = results.filter((r): r is JsonRpcResponseObject => r !== undefined);
        if (responses.length === 0) {
          return { status: 204 };
        }
        return { status: 200, body: responses };
      }

      const single = yield* executeSingleCall(decoded, options);
      if (!single) return { status: 204 };
      return { status: 200, body: single };
    }),
  );
}
