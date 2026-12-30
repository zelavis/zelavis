import type {
  ZelavisAccessRequirement,
  ZelavisHttpMethod,
  ZelavisRouteParamSchema,
} from "../runtime/contracts.js";

/**
 * Canonical Capability & Resource Intermediate Representation (IR).
 *
 * Mirrors the Data Lens philosophy in `zelavis/db`: producers (Platform/Plugin
 * routes, App Database & CMS collection schemas, App Workloads/Entities, and
 * future domain surfaces) emit dialect-neutral `ZelavisResourceDescriptor` and
 * `ZelavisCapabilityDescriptor` nodes once, and Interface Lenses (`openapi`,
 * `rest`, `rpc`, `sdk`, `cli`, `mcp`, `typescript`, and future `graphql`,
 * `jsonrpc`, `soap`) project them cleanly without duplicating business logic
 * or authority rules.
 */

export type ZelavisCapabilityPlane = "platform" | "project";

export type ZelavisDataLensKind =
  | "document"
  | "search"
  | "measure"
  | "graph"
  | "spatial"
  | "vector";

export type ZelavisInterfaceLensId =
  | "rest"
  | "rpc"
  | "openapi"
  | "sdk"
  | "cli"
  | "mcp"
  | "typescript"
  | "graphql"
  | "soap"
  | "jsonrpc"
  | "odata"
  | "connect"
  | (string & {});

export interface ZelavisInterfaceExposurePolicy {
  /** Master switch to expose or hide this resource/capability across generated interfaces. Default: true. */
  readonly enabled?: boolean;
  /** Permit unauthenticated callers on read-only capabilities (e.g. published CMS collections). Default: false. */
  readonly publicRead?: boolean;
  /** Permit unauthenticated callers to invoke a function capability. Default: false. */
  readonly publicInvoke?: boolean;
  /** Permit any signed-in user to read this collection or entity state (combine with `ownerField` for row-level isolation). Default: false. */
  readonly authenticatedRead?: boolean;
  /** Permit any signed-in user to write to this collection (combine with `ownerField` for row-level isolation). Default: false. */
  readonly authenticatedWrite?: boolean;
  /** Permit any signed-in user to invoke this function/job/entity workload. Default: false. */
  readonly authenticatedInvoke?: boolean;
  /**
   * Declarative row-level security (RLS): top-level document field holding the owning account id (e.g. `"userId"`).
   * Signed-in callers without broad `database.read`/`database.write` permissions can only access documents where
   * `data[ownerField] === principal.id`, and writes automatically stamp/enforce ownership.
   */
  readonly ownerField?: string;
  /** Explicit permissions required when non-public; falls back to the producer's safe defaults. */
  readonly permissions?: readonly string[];
  /** Per-lens visibility overrides (e.g. `{ mcp: false, cli: true }`). */
  readonly lenses?: Readonly<Record<string, boolean>>;
}

export type ZelavisCapabilityOrigin =
  | {
      readonly kind: "route";
      readonly source: "platform" | "subsystem" | "plugin" | "infrastructure";
      readonly serviceName?: string;
      readonly namespace?: string;
    }
  | {
      readonly kind: "collection";
      readonly collection: string;
      readonly schemaVersion: number;
      readonly surface?: "database" | "content-studio";
      readonly dataLens: ZelavisDataLensKind;
    }
  | {
      readonly kind: "workload";
      readonly workloadId: string;
      readonly workloadType: "function" | "job" | "schedule" | "entity" | "room";
      readonly workloadName: string;
      readonly messageTag?: string;
    }
  | {
      readonly kind: "extension";
      readonly domain: string;
      readonly resource: string;
    };

export interface ZelavisCollectionLensSummary {
  readonly hasFullTextSearch: boolean;
  readonly measures: readonly string[];
  readonly edges: readonly { readonly name: string; readonly targetCollection: string }[];
  readonly spatial?: { readonly fields: readonly string[]; readonly resolution: number };
  readonly embedding?: {
    readonly field: string;
    readonly dimension: number;
    readonly metric: "cosine" | "dot" | "euclidean";
    readonly model?: string;
    readonly modelVersion?: string | number;
  };
}

export interface ZelavisResourceDescriptor {
  readonly id: string;
  readonly kind: "collection" | "workload" | "plugin" | "extension";
  readonly name: string;
  readonly plane: ZelavisCapabilityPlane;
  readonly title?: string;
  readonly description?: string;
  readonly version?: number | string;
  readonly surface?: string;
  /** Canonical JSON Schema 2020-12 describing the resource's stored or primary shape. */
  readonly schema?: Readonly<Record<string, unknown>>;
  /** Optional TypeScript type expression representing a single resource record/payload. */
  readonly typescriptType?: string;
  /** Active `zelavis/db` Data Lens declarations when `kind === "collection"`. */
  readonly dataLenses?: ZelavisCollectionLensSummary;
  readonly exposure?: ZelavisInterfaceExposurePolicy;
}

export interface ZelavisCapabilitySemantics {
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly idempotent: boolean;
  readonly openWorld: boolean;
}

export interface ZelavisCapabilityHttpBinding {
  readonly method: ZelavisHttpMethod;
  /** Full or mount-relative path template using `:param` / `*param` placeholders. */
  readonly path: string;
  readonly style: "rest" | "rpc";
}

export interface ZelavisCapabilityInputDescriptor {
  readonly pathParams: Readonly<Record<string, ZelavisRouteParamSchema>>;
  readonly queryParams: Readonly<Record<string, ZelavisRouteParamSchema>>;
  readonly bodySchema?: Readonly<Record<string, unknown>>;
  readonly bodyRequired?: boolean;
  readonly bodyDescription?: string;
  readonly acceptsRawBytes?: boolean;
  /** Unified JSON Schema 2020-12 object root (`type: "object"`) combining path, query, and body arguments. */
  readonly combinedJsonSchema: {
    readonly type: "object";
    readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
    readonly $defs?: Readonly<Record<string, Record<string, unknown>>>;
    readonly [key: string]: unknown;
  };
}

export interface ZelavisCapabilityDescriptor {
  /** Stable internal identifier, e.g. `collections.orders.create` or `workloads.functions.sendInvoice`. */
  readonly id: string;
  /** SEP-986-compliant operation/tool name (`^[A-Za-z0-9_.-]{1,128}$`). */
  readonly name: string;
  readonly plane: ZelavisCapabilityPlane;
  readonly origin: ZelavisCapabilityOrigin;
  /** Logical group/resource name for SDK & CLI hierarchy (`orders`, `functions`, `tickets`). */
  readonly resource?: string;
  /** Action name within `resource` (`list`, `create`, `aggregate`, `sendInvoice`). */
  readonly action?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly description: string;
  readonly tags?: readonly string[];
  readonly deprecated?: boolean | string;
  readonly http: ZelavisCapabilityHttpBinding;
  readonly input: ZelavisCapabilityInputDescriptor;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  /** Optional TypeScript input/output type expressions for `.d.ts` generation. */
  readonly typescript?: {
    readonly inputType?: string;
    readonly outputType?: string;
  };
  readonly semantics: ZelavisCapabilitySemantics;
  readonly access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[];
  readonly exposure?: ZelavisInterfaceExposurePolicy;
}

export interface ZelavisCapabilityGraph {
  readonly format: "zelavis.capability-graph";
  readonly version: 1;
  readonly plane: ZelavisCapabilityPlane;
  readonly projectId?: string;
  readonly tenantId?: string;
  /** Deterministic content revision of resources + capabilities for caching & MCP list_changed sync. */
  readonly revision: string;
  readonly resources: readonly ZelavisResourceDescriptor[];
  readonly capabilities: readonly ZelavisCapabilityDescriptor[];
}

export interface ZelavisAppCapabilityManifest {
  readonly format: "zelavis.app-capabilities";
  readonly version: 1;
  readonly projectId?: string;
  readonly tenantId: string;
  readonly revision: string;
  readonly resources: readonly ZelavisResourceDescriptor[];
  readonly capabilities: readonly {
    readonly id: string;
    readonly name: string;
    readonly origin: ZelavisCapabilityOrigin;
    readonly resource?: string;
    readonly action?: string;
    readonly title?: string;
    readonly summary?: string;
    readonly description: string;
    readonly tags?: readonly string[];
    readonly method: ZelavisHttpMethod;
    readonly path: string;
    readonly style: "rest" | "rpc";
    readonly inputSchema: ZelavisCapabilityInputDescriptor["combinedJsonSchema"];
    readonly outputSchema?: Readonly<Record<string, unknown>>;
    readonly semantics: ZelavisCapabilitySemantics;
    readonly public: boolean;
  }[];
}

export interface ZelavisGeneratedAppTypes {
  readonly filename: "zelavis-app.d.ts";
  readonly revision: string;
  readonly source: string;
}
