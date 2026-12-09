import * as Effect from "effect/Effect";
import { integration, present, unwrapFailure } from "../runtime/effect-boundary.js";
import { normalizeLensSelectFields, type ZelavisLensProjection } from "./lens-kernel.js";
import { isCapabilityVisibleInLens, type ZelavisInterfaceLens } from "./registry.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
} from "./types.js";

/**
 * Runtime-neutral, zero-dependency gRPC / Connect Protocol + Protobuf `.proto`
 * Interface Lens for Zelavis.
 *
 * Projects any `ZelavisCapabilityGraph` into:
 * 1. A standard `syntax = "proto3"` schema (`schema.proto`) with typed request
 *    and response messages and a `service ZelavisAppService` definition.
 * 2. A Connect Protocol v1 unary HTTP/JSON RPC dispatcher
 *    (`POST /app/connect/<package>.<Service>/<Method>`) with standard Connect
 *    status codes (`unauthenticated`, `permission_denied`, `not_found`,
 *    `invalid_argument`, `already_exists`, `internal`) and `fieldMask` /
 *    `select` pushdown through the unified lens execution kernel.
 */

export const DEFAULT_CONNECT_PACKAGE = "zelavis.app.v1";
export const DEFAULT_CONNECT_SERVICE = "ZelavisAppService";

export type ConnectErrorCode =
  | "invalid_argument"
  | "unauthenticated"
  | "permission_denied"
  | "not_found"
  | "already_exists"
  | "resource_exhausted"
  | "unimplemented"
  | "unavailable"
  | "internal";

export interface ConnectMethodBinding {
  readonly methodName: string;
  readonly fullServiceName: string;
  readonly requestTypeName: string;
  readonly responseTypeName: string;
  readonly capability: ZelavisCapabilityDescriptor;
}

export interface ConnectProjectionOptions {
  readonly packageName?: string;
  readonly serviceName?: string;
}

export interface ConnectProjection {
  readonly revision: string;
  readonly packageName: string;
  readonly serviceName: string;
  readonly fullServiceName: string;
  readonly proto: string;
  readonly methods: ReadonlyMap<string, ConnectMethodBinding>;
}

export interface ConnectExecutionResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface ExecuteConnectOptions {
  readonly projection: ConnectProjection;
  readonly serviceName: string;
  readonly methodName: string;
  readonly payload: unknown;
  readonly invokeCapability: (
    capability: ZelavisCapabilityDescriptor,
    args: Record<string, unknown>,
    projection?: ZelavisLensProjection,
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPascalCase(raw: string): string {
  const parts = raw
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "Operation";
  const joined = parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("");
  return /^[A-Za-z_]/.test(joined) ? joined : `M${joined}`;
}

function toSnakeCase(raw: string): string {
  const snaked = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  if (!snaked) return "field";
  return /^[a-z_]/.test(snaked) ? snaked : `f_${snaked}`;
}

function deriveConnectMethodName(cap: ZelavisCapabilityDescriptor): string {
  if (cap.origin.kind === "collection") {
    return `${toPascalCase(cap.action ?? "op")}${toPascalCase(cap.origin.collection)}`;
  }
  if (cap.origin.kind === "workload") {
    const w = toPascalCase(cap.origin.workloadName);
    if (cap.origin.workloadType === "function") return `Invoke${w}`;
    if (cap.origin.workloadType === "job") return `Enqueue${w}`;
    if (cap.origin.workloadType === "schedule") return `Trigger${w}`;
    if (cap.origin.workloadType === "entity") {
      if (cap.action === "state") return `Get${w}State`;
      if (cap.origin.messageTag) return `Send${w}${toPascalCase(cap.origin.messageTag)}`;
      return `Send${w}`;
    }
  }
  return toPascalCase(cap.id);
}

function jsonSchemaToProtoType(schema: Record<string, unknown> | undefined): {
  readonly repeated: boolean;
  readonly protoType: string;
} {
  if (!schema) return { repeated: false, protoType: "google.protobuf.Value" };
  if (schema.type === "string") return { repeated: false, protoType: "string" };
  if (schema.type === "integer") return { repeated: false, protoType: "int64" };
  if (schema.type === "number") return { repeated: false, protoType: "double" };
  if (schema.type === "boolean") return { repeated: false, protoType: "bool" };
  if (schema.type === "array") {
    const item = isPlainRecord(schema.items) ? schema.items : undefined;
    const inner = jsonSchemaToProtoType(item);
    return { repeated: true, protoType: inner.protoType };
  }
  if (schema.type === "object") {
    return { repeated: false, protoType: "google.protobuf.Struct" };
  }
  return { repeated: false, protoType: "google.protobuf.Value" };
}

function renderProtoMessage(
  name: string,
  schema: Record<string, unknown> | undefined,
  extraFields: readonly { readonly name: string; readonly protoType: string; readonly repeated?: boolean }[] = [],
): string {
  const props = schema && isPlainRecord(schema.properties) ? schema.properties : {};
  const lines: string[] = [`message ${name} {`];
  let fieldNumber = 1;
  const usedNames = new Set<string>();
  for (const [key, rawProp] of Object.entries(props)) {
    const fieldName = toSnakeCase(key);
    if (usedNames.has(fieldName)) continue;
    usedNames.add(fieldName);
    const propObj = isPlainRecord(rawProp) ? rawProp : undefined;
    const { repeated, protoType } = jsonSchemaToProtoType(propObj);
    lines.push(`  ${repeated ? "repeated " : ""}${protoType} ${fieldName} = ${fieldNumber};`);
    fieldNumber += 1;
  }
  for (const extra of extraFields) {
    if (usedNames.has(extra.name)) continue;
    usedNames.add(extra.name);
    lines.push(`  ${extra.repeated ? "repeated " : ""}${extra.protoType} ${extra.name} = ${fieldNumber};`);
    fieldNumber += 1;
  }
  lines.push(`}`);
  return lines.join("\n");
}

/**
 * Projects a `ZelavisCapabilityGraph` into a proto3 `.proto` contract and
 * Connect unary RPC method table.
 */
export function projectGraphToConnect(
  graph: ZelavisCapabilityGraph,
  options: ConnectProjectionOptions = {},
): ConnectProjection {
  const packageName = options.packageName ?? DEFAULT_CONNECT_PACKAGE;
  const serviceName = options.serviceName ?? DEFAULT_CONNECT_SERVICE;
  const fullServiceName = `${packageName}.${serviceName}`;
  const methods = new Map<string, ConnectMethodBinding>();
  const usedNames = new Set<string>();

  for (const cap of graph.capabilities) {
    if (!isCapabilityVisibleInLens(cap, "connect")) continue;
    const base = deriveConnectMethodName(cap);
    let methodName = base;
    let suffix = 2;
    while (usedNames.has(methodName)) {
      methodName = `${base}${suffix}`;
      suffix += 1;
    }
    usedNames.add(methodName);
    methods.set(methodName, {
      methodName,
      fullServiceName,
      requestTypeName: `${methodName}Request`,
      responseTypeName: `${methodName}Response`,
      capability: cap,
    });
  }

  const ordered = [...methods.values()];
  const rpcLines = ordered.map(
    (m) => `  rpc ${m.methodName}(${m.requestTypeName}) returns (${m.responseTypeName});`,
  );

  const messageBlocks: string[] = [];
  for (const m of ordered) {
    messageBlocks.push(
      renderProtoMessage(m.requestTypeName, m.capability.input.combinedJsonSchema, [
        { name: "field_mask", protoType: "string", repeated: true },
      ]),
    );
    messageBlocks.push(
      renderProtoMessage(
        m.responseTypeName,
        m.capability.outputSchema && isPlainRecord(m.capability.outputSchema)
          ? m.capability.outputSchema
          : undefined,
        m.capability.outputSchema ? [] : [{ name: "result", protoType: "google.protobuf.Value" }],
      ),
    );
  }

  const proto = [
    `// Auto-generated proto3 schema from Zelavis Capability Graph (revision ${graph.revision})`,
    `syntax = "proto3";`,
    ``,
    `package ${packageName};`,
    ``,
    `import "google/protobuf/struct.proto";`,
    ``,
    `service ${serviceName} {`,
    ...(rpcLines.length > 0 ? rpcLines : [`  // No capabilities exposed on the connect lens.`]),
    `}`,
    ``,
    ...messageBlocks.flatMap((block) => [block, ""]),
  ].join("\n");

  return {
    revision: graph.revision,
    packageName,
    serviceName,
    fullServiceName,
    proto,
    methods,
  };
}

export const connectInterfaceLens: ZelavisInterfaceLens<ConnectProjection, ConnectProjectionOptions> = {
  id: "connect",
  description: "Projects the Capability Graph into a proto3 `.proto` contract and gRPC/Connect unary RPC bindings.",
  project: projectGraphToConnect,
};

function mapHttpToConnectError(status: number): { readonly code: ConnectErrorCode; readonly httpStatus: number } {
  if (status === 400) return { code: "invalid_argument", httpStatus: 400 };
  if (status === 401) return { code: "unauthenticated", httpStatus: 401 };
  if (status === 403) return { code: "permission_denied", httpStatus: 403 };
  if (status === 404) return { code: "not_found", httpStatus: 404 };
  if (status === 409) return { code: "already_exists", httpStatus: 409 };
  if (status === 429) return { code: "resource_exhausted", httpStatus: 429 };
  if (status === 503) return { code: "unavailable", httpStatus: 503 };
  return { code: "internal", httpStatus: 500 };
}

function connectError(status: number, code: ConnectErrorCode, message: string): ConnectExecutionResponse {
  return {
    status,
    headers: {
      "content-type": "application/json",
      "connect-protocol-version": "1",
      "cache-control": "no-store",
    },
    body: { code, message },
  };
}

/**
 * Executes a Connect Protocol v1 unary JSON RPC call against a projected
 * `ConnectProjection`, supporting both camelCase and proto snake_case field
 * names plus `fieldMask` / `field_mask` DB-level projection pushdown.
 */
export function executeConnectRequest(options: ExecuteConnectOptions): Promise<ConnectExecutionResponse> {
  return present(
    Effect.gen(function* () {
      if (
        options.serviceName !== options.projection.fullServiceName &&
        options.serviceName !== options.projection.serviceName
      ) {
        return connectError(
          404,
          "unimplemented",
          `Unknown Connect service "${options.serviceName}". Expected "${options.projection.fullServiceName}".`,
        );
      }

      const binding = options.projection.methods.get(options.methodName);
      if (!binding) {
        return connectError(
          404,
          "unimplemented",
          `Unknown Connect method "${options.methodName}" on "${options.projection.fullServiceName}".`,
        );
      }

      const rawPayload = isPlainRecord(options.payload) ? options.payload : {};

      // Map proto snake_case keys back to canonical capability camelCase keys.
      const propKeys = Object.keys(binding.capability.input.combinedJsonSchema.properties ?? {});
      const snakeToCamel = new Map<string, string>();
      for (const k of propKeys) {
        snakeToCamel.set(toSnakeCase(k), k);
      }

      const args: Record<string, unknown> = {};
      let fieldMask: readonly string[] | undefined;
      for (const [k, v] of Object.entries(rawPayload)) {
        if (k === "fieldMask" || k === "field_mask") {
          if (Array.isArray(v)) {
            fieldMask = normalizeLensSelectFields(v.filter((item): item is string => typeof item === "string"));
          } else if (typeof v === "string") {
            fieldMask = normalizeLensSelectFields(v.split(","));
          }
          continue;
        }
        const canonicalKey = snakeToCamel.get(k) ?? k;
        args[canonicalKey] = v;
      }

      const projection: ZelavisLensProjection | undefined = fieldMask
        ? { fields: fieldMask }
        : undefined;

      const callResult = yield* Effect.result(
        integration(() => options.invokeCapability(binding.capability, args, projection)),
      );
      if (callResult._tag === "Failure") {
        const err = unwrapFailure(callResult.failure);
        return connectError(500, "internal", err instanceof Error ? err.message : "Connect RPC failed.");
      }

      const { status, body } = callResult.success;
      if (status >= 400) {
        const mapped = mapHttpToConnectError(status);
        const msg = isPlainRecord(body) && typeof body.error === "string"
          ? body.error
          : `RPC "${binding.methodName}" failed with status ${status}.`;
        return connectError(mapped.httpStatus, mapped.code, msg);
      }

      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "connect-protocol-version": "1",
          "cache-control": "no-store",
        },
        body: isPlainRecord(body) ? body : { result: body },
      };
    }),
  );
}
