import type { ZelavisServerPlugin } from "./core/runtime/lifecycle.js";
import type { ZelavisServiceSecrets } from "./platform/service-secrets.js";
import { parseRecipeManifest, type RecipeManifest } from "./core/recipe/index.js";
import { Effect } from "effect";
import { IntegrationFailure, integration, integrationValue, present, unwrapFailure } from "./core/runtime/effect-boundary.js";
import { normalizeProjectHostPackages } from "./project-host-packages.js";
import type { ZelavisServiceStore } from "./platform/service-store.js";
import type { ZelavisHostOperationRecord, ZelavisHostOperationSubmitInput } from "./platform/host-operations.js";
import type { ZelavisPrincipal } from "./core/runtime/contracts.js";
import {
  normalizeProjectIsolationIntent,
  type ZelavisProjectIsolationIntent,
} from "./project-isolation.js";
import { normalizeProjectManaged, type ZelavisProjectManagedDefinition } from "./project-managed.js";
import {
  readFrontendManifest,
  toServiceAppDefinition,
} from "./core/service/frontend.js";
import {
  validatePluginPackageManifest,
  resolvePackageExportsEntry,
  validatePluginNamespace,
  readPluginEntrySource,
  type ZelavisPackageManifest,
} from "./core/service/manifest.js";
import {
  extractModuleJsDocs,
  MAX_DOCSTRING_SOURCE_CHARS,
} from "./core/runtime/docstring.js";
import {
  createPluginExecutionContext,
  activePluginStorage,
} from "./core/service/context.js";
import {
  getPluginIsolateEvaluator,
  PluginIsolateCrashError,
  PluginIsolateOverloadError,
  PluginIsolateRevokedError,
  PluginIsolateTimeoutError,
  PluginIsolateValidationError,
} from "./core/service/isolate.js";
import type {
  ZelavisAnyRuntimeServiceInput,
  ZelavisEndpointGroupInput,
  ZelavisRuntimeService,
} from "./core/runtime/contracts.js";
import { endpointGroupFromService } from "./core/runtime/contracts.js";
import type { BundleStore } from "./bundle-store.js";
import type { DomainBindingStore } from "./domain-binding.js";
import { synthesizeServiceAppService } from "./service-app.js";
import type {
  ZelavisServiceAppDefinition,
  ZelavisServiceAppDomainPolicy,
  ZelavisServiceAppMode,
  ZelavisServiceAppShellDefinition,
  ZelavisServiceAppShellRenderContext,
  ZelavisServiceAppShellResult,
  ZelavisServiceCapability,
  ZelavisServiceCatalogCompatibility,
  ZelavisServiceCatalogEntry,
  ZelavisServiceCatalogLinks,
  ZelavisServiceCatalogReviewStatus,
  ZelavisServiceCatalogSource,
  ZelavisServiceKind,
  ZelavisServiceMarketplaceMetadata,
  ZelavisServiceMenuDefinition,
  ZelavisServiceMenuPageDefinition,
  ZelavisServiceScope,
} from "./core/service/definition.js";

export {
  defineServiceCatalog,
  defineServiceCatalogEntry,
} from "./core/index.js";
export {
  validatePluginPackageManifest,
  resolvePackageExportsEntry,
} from "./core/service/manifest.js";
export {
  createPluginExecutionContext,
  activePluginStorage,
} from "./core/service/context.js";
export type {
  ZelavisPackageManifest,
  ZelavisManifestConfig,
} from "./core/service/manifest.js";
export type {
  PluginExecutionContext,
  ZelavisCommandDefinition,
} from "./core/service/context.js";

export type {
  ZelavisServiceAppDefinition,
  ZelavisServiceAppDomainPolicy,
  ZelavisServiceAppMode,
  ZelavisServiceAppShellDefinition,
  ZelavisServiceAppShellRenderContext,
  ZelavisServiceAppShellResult,
  ZelavisServiceCapability,
  ZelavisServiceCatalogCompatibility,
  ZelavisServiceCatalogEntry,
  ZelavisServiceCatalogLinks,
  ZelavisServiceCatalogReviewStatus,
  ZelavisServiceCatalogSource,
  ZelavisServiceKind,
  ZelavisServiceMarketplaceMetadata,
  ZelavisServiceMenuDefinition,
  ZelavisServiceMenuPageDefinition,
  ZelavisServiceScope,
};

/** Host execution family supported by a Project recipe and runtime driver. */
export type ZelavisProjectRuntimeKind = string;

/**
 * Project-specific recipe metadata locked when a Project is created.
 *
 * Services with `kind: "app"` are Project recipes. This field carries their
 * Project-specific runtime compatibility metadata. A `plugin` extends the
 * Platform without being something a Project can be created from, so it never
 * becomes a create-project option.
 */
export interface ZelavisProjectRecipeDefinition {
  /** Fixed host-operation package sets; installation always requires separate authorization. */
  readonly hostPackages?: readonly string[];
  readonly runtimeKinds: readonly ZelavisProjectRuntimeKind[];
  /** Isolation the recipe requires or advises; see `ZelavisProjectIsolationIntent`. */
  readonly isolation?: ZelavisProjectIsolationIntent;
  /** Present for a managed app (WordPress and the like); see `ZelavisProjectManagedDefinition`. */
  readonly managed?: ZelavisProjectManagedDefinition;
  /**
   * How to install and run the software: named methods and the software versions the recipe
   * can install. Contract 1 (`zelavis/recipe`). A Project locks one method and one version.
   */
  readonly install?: RecipeManifest;
}

export interface ZelavisServiceRegistryEntry<TContext = unknown> {
  service: ZelavisRuntimeService<any> & {
    scope?: ZelavisServiceScope;
    version?: string;
    app?: ZelavisServiceAppDefinition;
    marketplace?: ZelavisServiceMarketplaceMetadata;
    project?: ZelavisProjectRecipeDefinition;
    capabilities?: readonly ZelavisServiceCapability[];
    principal?: { readonly permissions: readonly string[] };
    setup?: (
      context: TContext,
    ) =>
      | void
      | { endpointGroups?: readonly ZelavisEndpointGroupInput<any>[] }
      | Promise<void | { endpointGroups?: readonly ZelavisEndpointGroupInput<any>[] }>;
  };
  specifier?: string;
  status: "installed" | "available";
  source?: "official" | "community";
  /** Who maintains the package (`zelavis` for the officially maintained services). */
  maintainer?: string;
  order?: number;
  manifest?: ZelavisPackageManifest;
}

export interface ZelavisServiceRegistryModuleEntry {
  specifier: string;
  status?: "installed" | "available";
  source?: "official" | "community";
  maintainer?: string;
  order?: number;
  manifest?: ZelavisPackageManifest;
  packageDir?: string;
}

export interface ZelavisServiceRegistryStateEntry {
  name: string;
  specifier?: string;
  status?: "installed" | "available";
  source?: "official" | "community";
  order?: number;
}

export interface ZelavisServiceRegistrySnapshot {
  readonly entries: readonly ZelavisServiceRegistryStateEntry[];
  /** Opaque adapter revision. null means the caller observed absence. */
  readonly revision: string | null;
}

export interface ZelavisServiceRegistryStore {
  read(): Promise<readonly ZelavisServiceRegistryStateEntry[]> | readonly ZelavisServiceRegistryStateEntry[];
  readSnapshot(): Promise<ZelavisServiceRegistrySnapshot> | ZelavisServiceRegistrySnapshot;
  /** false is a clean conflict; errors (including unknown outcomes) are not retried. */
  compareAndSet(
    revision: string | null,
    entries: readonly ZelavisServiceRegistryStateEntry[],
  ): Promise<boolean> | boolean;
}

export interface ZelavisServiceLoadOptions {
  importer?: (specifier: string) => Promise<unknown>;
  manifest?: ZelavisPackageManifest;
  manifestResolver?: ZelavisServiceManifestResolver;
  packageDir?: string;
  configuration?: unknown;
  scope?: ZelavisServiceScope;
}

/**
 * Resolves a package manifest for a service specifier.
 *
 * The runtime core never scans a filesystem for plugins. Hosts that can do so
 * (the Node adapter, developer tooling) install a resolver explicitly.
 */
export type ZelavisServiceManifestResolver = (
  specifier: string,
) => Promise<ZelavisPackageManifest | undefined>;



export interface ZelavisServiceSetupApiContext {
  prefix: string;
  version: string;
  basePath: string;
}

export interface ZelavisServiceSetupPlatformContext {
  presets: readonly string[];
  resources: {
    keyValueStore: boolean;
    fileStorage: boolean;
  };
  metadata: Readonly<Record<string, unknown>>;
}

export interface ZelavisServiceSetupCoreContext {
  database?: unknown;
  /** Native Project APIs. Using them is reflected in the existing dashboard. */
  auth?: import("./auth/subsystem.js").AuthServiceApi;
  storage?: import("./index.js").ZelavisFileStorage;
  workloads?: import("./app/workloads/workloads-service.js").WorkloadsApi;
  /**
   * Durable storage scoped to this service.
   *
   * Present when the host has a System Store. Its namespace is fixed to the
   * service that received it, so a plugin cannot reach another one's records.
   */
  store?: ZelavisServiceStore;
  secrets?: ZelavisServiceSecrets;
  /** Platform API requests as this service's approved account, or anonymously. */
  fetch?: (input: Request) => Promise<Response>;
  /**
   * Present when the manifest names host operations (`zelavis.hostOperations`) and the host has an operation
   * Agent. A plugin asks for the operations it was allowed to name, on behalf of the caller whose request it is
   * serving: the broker authorizes the caller's own permissions, so a plugin never has authority of its own.
   */
  hostOperations?: ZelavisServiceHostOperations;
}

export interface ZelavisServiceHostOperations {
  /** The operation ids the manifest allows, nothing more. */
  readonly allowed: readonly string[];
  submit(input: ZelavisHostOperationSubmitInput, principal: ZelavisPrincipal | undefined): Promise<ZelavisHostOperationRecord>;
  get(operationId: string, principal: ZelavisPrincipal | undefined): Promise<ZelavisHostOperationRecord>;
}

export interface ZelavisServiceSetupContext {
  service: Readonly<ZelavisRuntimeService<any>>;
  registry: readonly Readonly<ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>>[];
  rootPath: string;
  api: ZelavisServiceSetupApiContext;
  platform: ZelavisServiceSetupPlatformContext;
  core: ZelavisServiceSetupCoreContext;
  endpointGroups: readonly ZelavisEndpointGroupInput<any>[];
  /** Contributes a worker through the existing runtime lifecycle; start and cleanup belong to that runtime. */
  addRuntimePlugin: (plugin: ZelavisServerPlugin) => void;
  addEndpointGroup: (endpointGroup: ZelavisEndpointGroupInput<any>) => void;
  addEndpointGroups: (endpointGroups: readonly ZelavisEndpointGroupInput<any>[]) => void;
}

export function createServiceRegistry<TContext = unknown>(
  entries: readonly ZelavisServiceRegistryEntry<TContext>[],
): readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[] {
  const seen = new Set<string>();
  const namespaces = new Map<string, string>();

  return Object.freeze(
    entries.map((entry) => {
      if (!entry || typeof entry !== "object") {
        throw new TypeError("A service registry entry object is required.");
      }

      const service = entry.service;
      if (!service || typeof service !== "object" || !("name" in service) || typeof service.name !== "string" || !service.name.trim()) {
        throw new TypeError("Service registry entry must have a service with a string name.");
      }

      if (seen.has(service.name)) {
        throw new TypeError(
          `Service registry entries must use unique names. Duplicate: ${service.name}`,
        );
      }

      seen.add(service.name);

      if (service.namespace !== undefined) {
        const namespace = validatePluginNamespace(service.namespace);
        const owner = namespaces.get(namespace);
        if (owner) {
          throw new TypeError(`Plugin namespace "${namespace}" is already owned by "${owner}"; "${service.name}" cannot claim it.`);
        }
        namespaces.set(namespace, service.name);
      }

      if (entry.status !== "installed" && entry.status !== "available") {
        throw new TypeError(
          'Service registry entries must use status "installed" or "available".',
        );
      }

      if (
        entry.source !== undefined &&
        entry.source !== "official" &&
        entry.source !== "community"
      ) {
        throw new TypeError(
          'Service registry entries must use source "official" or "community" when provided.',
        );
      }

      if (
        entry.order !== undefined &&
        (!Number.isInteger(entry.order) || entry.order < 0)
      ) {
        throw new TypeError(
          "Service registry entry order must be a non-negative integer when provided.",
        );
      }

      return Object.freeze({
        ...entry,
        service: Object.freeze({ ...service }),
      });
    }),
  );
}

/**
 * Projects a frontend manifest onto the service fields that serve it.
 *
 * A static frontend is files, not code: it reuses the existing service `app`
 * definition so bundles, SPA and MPA resolution, and the shell all behave the
 * same as any other app-serving service, rather than growing a second file
 * server beside them.
 *
 * A static frontend is files, so it projects onto the existing service app
 * definition — bundles, SPA and MPA resolution, the shell.
 *
 * A server frontend is a process, so it has no app definition at all. It runs
 * as an owned Project: the Project runtime spawns its declared command on an
 * allocated port, and the Gateway routes its owner's public traffic to it once
 * it is listening. Nothing here needs to describe that, which is why this
 * returns nothing rather than synthesizing something that would serve files it
 * does not have.
 */
function frontendServiceFields(
  manifest: ZelavisPackageManifest,
): { app?: ZelavisServiceAppDefinition } {
  const frontend = readFrontendManifest(manifest);
  if (!frontend) return {};

  if (frontend.runtime === "server") {
    return {};
  }

  return { app: toServiceAppDefinition(frontend) };
}

export function resolveServiceModule<TContext = unknown>(
  module: unknown,
  manifest?: ZelavisPackageManifest,
): Readonly<ZelavisServiceRegistryEntry<TContext>["service"]> {
  if (typeof module === "function" && manifest) {
    return Object.freeze({
      name: manifest.name,
      namespace: manifest.zelavis?.namespace,
      ...(manifest.zelavis?.hostOperations ? { hostOperations: Object.freeze([...manifest.zelavis.hostOperations]) } : {}),
      kind: manifest.zelavis?.kind ?? "plugin",
      version: manifest.version,
      packageDir: (manifest as any)?.packageDir,
      api: {},
      service: {},
      marketplace: (manifest.zelavis as any)?.marketplace,
      project: manifestProjectRecipe(manifest),
      capabilities: (manifest.zelavis?.capabilities as any) ?? [],
      principal: manifest.zelavis?.principal,
      setup: module as any,
      ...frontendServiceFields(manifest),
    }) as any;
  }

  if (!module || typeof module !== "object") {
    throw new TypeError("A service module object is required.");
  }

  const raw = module as Record<string, unknown>;

  if (!("name" in raw) && "default" in raw && raw.default !== undefined) {
    return resolveServiceModule(raw.default, manifest);
  }

  if (("name" in raw && typeof raw.name === "string") || manifest) {
    const name =
      "name" in raw && typeof raw.name === "string" ? raw.name : manifest!.name;
    const setupFn =
      typeof raw.setup === "function"
        ? (raw.setup as any)
        : typeof (raw as any).default === "function"
          ? (raw as any).default
          : undefined;

    return Object.freeze({
      name,
      namespace: manifest?.zelavis?.namespace ?? (raw.namespace as string | undefined),
      // Only the manifest can grant it: a module's own exports never widen what a plugin may ask the host.
      ...(manifest?.zelavis?.hostOperations ? { hostOperations: Object.freeze([...manifest.zelavis.hostOperations]) } : {}),
      basePath: typeof raw.basePath === "string" ? raw.basePath : undefined,
      packageDir: (raw.packageDir as string | undefined) ?? (manifest as any)?.packageDir,
      api: (raw.api as Record<string, any>) ?? {},
      service: raw.service ?? raw,
      menu: raw.menu as any,
      menus: raw.menus as any,
      authenticators: raw.authenticators as any,
      kind: (raw.kind as string) ?? manifest?.zelavis?.kind ?? "plugin",
      version: (raw.version as string) ?? manifest?.version,
      marketplace: (raw.marketplace as any) ?? (manifest?.zelavis as any)?.marketplace,
      project: (raw.project as any) ?? (manifest ? manifestProjectRecipe(manifest) : undefined),
      capabilities: ((raw.capabilities ?? manifest?.zelavis?.capabilities) as any) ?? [],
      principal: manifest?.zelavis?.principal,
      app: raw.app as any,
      setup: setupFn,
      ...(manifest ? frontendServiceFields(manifest) : {}),
    }) as any;
  }

  if ("service" in raw && raw.service !== undefined) {
    return resolveServiceModule(raw.service, manifest);
  }

  if ("default" in raw && raw.default !== undefined) {
    return resolveServiceModule(raw.default, manifest);
  }

  throw new TypeError(
    "Service modules must export a service definition either directly, as `service`, or as `default`.",
  );
}

/**
 * Package admission.
 *
 * With the portable single-slot context store, evaluation is serialized and
 * has no deadline: abandoning a load would let its later continuations see the
 * next package's context. Hosts that install async-propagating storage (the
 * Node and Bun adapters) get bounded concurrency and a per-package deadline;
 * an abandoned package's context is sealed so it can never register.
 *
 * A deadline releases the queue from a load that is waiting. It cannot stop
 * synchronous code that never yields — that needs an isolated worker.
 */
export const DEFAULT_PLUGIN_ADMISSION_TIMEOUT_MS = 30_000;
const ASYNC_CONTEXT_LOAD_CONCURRENCY = 8;
let activeLoads = 0;
const loadWaiters: (() => void)[] = [];

const acquireLoadSlot = (limit: number): Effect.Effect<void> => Effect.gen(function* () {
  while (activeLoads >= limit) {
    yield* Effect.callback<void>((resume) => {
      const waiter = () => resume(Effect.void);
      loadWaiters.push(waiter);
      // A waiter that was interrupted must not consume a wake-up meant for another load.
      return Effect.sync(() => {
        const index = loadWaiters.indexOf(waiter);
        if (index >= 0) loadWaiters.splice(index, 1);
      });
    });
  }
  activeLoads += 1;
});

function releaseLoadSlot() {
  activeLoads -= 1;
  loadWaiters.shift()?.();
}

/** Built outside the generators that throw it: a synchronous callback hands it to plugin code, not to a failure channel. */
const admissionRefusal = (message: string): ZelavisPluginAdmissionError => new ZelavisPluginAdmissionError(message);

export class ZelavisPluginAdmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisPluginAdmissionError";
  }
}

export function loadPluginPackage(options: {
  manifest: unknown;
  specifier?: string;
  importer?: (entry: string) => Promise<unknown>;
  packageDir?: string;
  /** Optional raw JavaScript/TypeScript entry source used to extract JSDoc metadata. */
  entrySource?: string;
  /** Host configuration passed to the package's per-load SDK registration hook. */
  configuration?: unknown;
  /** Trust is granted by the host, never by a package export. */
  scope?: ZelavisServiceScope;
  /**
   * Deadline for importing the package and running its register hook.
   * Enforced only with async-propagating context storage.
   */
  admissionTimeoutMs?: number;
  /**
   * When true, requires preflight evaluation in a bounded worker isolate before
   * importing into the host runtime. Defaults to automatic preflight for
   * runtime-installed `"extension"` packages when an isolate evaluator is
   * installed and no custom `importer` is provided.
   */
  isolate?: boolean;
  /** Host-approved grants intersected with the package's requested permissions during isolated preflight. */
  allowedGrants?: readonly string[];
  /** Live revocation check evaluated before and during isolated admission. */
  isRevoked?: () => boolean;
}): Promise<Readonly<ZelavisServiceRegistryEntry<any>["service"]>> {
  return present(Effect.gen(function* (): Effect.fn.Return<Readonly<ZelavisServiceRegistryEntry<any>["service"]>, IntegrationFailure | ZelavisPluginAdmissionError> {
  const manifest = validatePluginPackageManifest(options.manifest);
  const rawEntrypoint = resolvePackageExportsEntry(manifest.exports);
  const inlineSource = (() => {
    if (typeof options.entrySource === "string") return options.entrySource;
    const attached = readPluginEntrySource(manifest);
    if (typeof attached === "string") return attached;
    if (rawEntrypoint.startsWith("data:text/javascript")) {
      const commaIndex = rawEntrypoint.indexOf(",");
      if (commaIndex > 0) {
        const header = rawEntrypoint.slice(0, commaIndex);
        const payload = rawEntrypoint.slice(commaIndex + 1);
        if (payload.length <= MAX_DOCSTRING_SOURCE_CHARS) {
          try {
            return header.includes(";base64") ? atob(payload) : decodeURIComponent(payload);
          } catch {
            return undefined;
          }
        }
      }
    }
    return undefined;
  })();
  const context = createPluginExecutionContext(
    manifest,
    inlineSource ? extractModuleJsDocs(inlineSource) : undefined,
  );

  const initialPackageDir =
    options.packageDir ??
    (manifest as any)?.packageDir;

  const entrypoint =
    initialPackageDir && rawEntrypoint.startsWith(".")
      ? (initialPackageDir.endsWith("/")
          ? `${initialPackageDir}${rawEntrypoint.replace(/^\.\//, "")}`
          : `${initialPackageDir}/${rawEntrypoint.replace(/^\.\//, "")}`)
      : rawEntrypoint;

  const importer =
    options.importer ??
    ((specifier: string) => import(specifier));

  const timeoutMs = options.admissionTimeoutMs ?? DEFAULT_PLUGIN_ADMISSION_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    return yield* new IntegrationFailure(new TypeError("admissionTimeoutMs must be a positive integer."));
  }

  const evaluator = getPluginIsolateEvaluator();
  const shouldPreflightInIsolate =
    options.isolate === true ||
    (options.isolate !== false &&
      options.scope === "extension" &&
      !options.importer &&
      evaluator !== undefined);

  if (shouldPreflightInIsolate) {
    if (!evaluator) {
      return yield* new IntegrationFailure(
        new ZelavisPluginAdmissionError(
          `Package "${manifest.name}" requires an isolated worker evaluator, but none is installed in this host runtime.`,
        ),
      );
    }
    const preflightResult = yield* Effect.result(
      integration(() =>
        evaluator.preflight({
          manifest,
          entrypoint,
          configuration: options.configuration,
          timeoutMs,
          allowedGrants: options.allowedGrants,
          isRevoked: options.isRevoked,
        }),
      ),
    );
    if (preflightResult._tag === "Failure") {
      const cause = unwrapFailure(preflightResult.failure);
      if (
        cause instanceof PluginIsolateTimeoutError ||
        cause instanceof PluginIsolateOverloadError ||
        cause instanceof PluginIsolateRevokedError ||
        cause instanceof PluginIsolateValidationError ||
        cause instanceof PluginIsolateCrashError
      ) {
        return yield* new IntegrationFailure(new ZelavisPluginAdmissionError(cause.message));
      }
      return yield* Effect.fail(preflightResult.failure);
    }
  }

  const asyncContext = activePluginStorage.propagatesAsyncContext === true;
  yield* acquireLoadSlot(asyncContext ? ASYNC_CONTEXT_LOAD_CONCURRENCY : 1);
  const moduleResult: unknown = yield* Effect.gen(function* (): Effect.fn.Return<unknown, IntegrationFailure | ZelavisPluginAdmissionError> {
    const evaluation = activePluginStorage.run(context, () => present(Effect.gen(function* () {
      const module = (yield* integrationValue(importer(entrypoint)));
      if (module && typeof module === "object" && "register" in module) {
        if (typeof module.register !== "function") {
          throw new TypeError("A package register export must be a function.");
        }
        (yield* integrationValue(module.register(options.configuration)));
      }
      return module;
    })));
    if (!asyncContext) return yield* integrationValue(evaluation);
    // The abandoned evaluation may still settle later; nothing waits for it
    // once the deadline passes, and its rejection is handled here.
    return yield* Effect.callback<unknown, IntegrationFailure>((resume) => {
      evaluation.then(
        (value) => resume(Effect.succeed(value)),
        (error) => resume(Effect.fail(new IntegrationFailure(error))),
      );
    }).pipe(Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () => Effect.suspend(() => {
        context.sealed = `its load exceeded the ${timeoutMs} ms admission deadline.`;
        return Effect.fail(new IntegrationFailure(new ZelavisPluginAdmissionError(
          `Package "${manifest.name}" did not finish loading within ${timeoutMs} ms and was not admitted.`,
        )));
      }),
    }));
  }).pipe(Effect.ensuring(Effect.sync(() => releaseLoadSlot())));

  const rawExport =
    moduleResult && typeof moduleResult === "object" && "default" in moduleResult
      ? (moduleResult as any).default
      : moduleResult;

  const exportObj =
    rawExport && typeof rawExport === "object"
      ? (rawExport as Record<string, any>)
      : moduleResult && typeof moduleResult === "object"
        ? (moduleResult as Record<string, any>)
        : undefined;

  const setupFunction =
    typeof rawExport === "function"
      ? rawExport
      : typeof exportObj?.setup === "function"
        ? exportObj.setup
        : typeof (moduleResult as any)?.setup === "function"
          ? (moduleResult as any).setup
          : undefined;

  if (exportObj?.menu !== undefined || exportObj?.menus !== undefined) {
    return yield* new IntegrationFailure(new TypeError(
      `Package "${manifest.name}" must register menus with zelavis.plugins.ui.menus.create() from zelavis/sdk, not exported menu or menus fields.`,
    ));
  }
  if (exportObj?.namespace !== undefined && exportObj.namespace !== manifest.zelavis?.namespace) {
    return yield* new IntegrationFailure(new TypeError(`Package "${manifest.name}" cannot override its manifest namespace.`));
  }

  for (const field of ["name", "namespace", "version", "kind", "basePath", "scope", "capabilities", "principal", "hostOperations", "marketplace", "project", "packageDir"]) {
    if (exportObj?.[field] !== undefined) {
      return yield* new IntegrationFailure(new TypeError(`Package "${manifest.name}" must declare ${field} through its manifest or host loading options, not a module export.`));
    }
  }
  if (exportObj?.api !== undefined) {
    return yield* new IntegrationFailure(new TypeError(`Package "${manifest.name}" must register APIs through zelavis.createAPI or zelavis.operations.create, not an api export.`));
  }
  if (
    exportObj?.services !== undefined ||
    exportObj?.runtimeServices !== undefined
  ) {
    return yield* new IntegrationFailure(new TypeError(
      `Package "${manifest.name}" cannot export nested or runtime services. Register its own APIs, operations, menus and frontend behavior through the SDK.`,
    ));
  }
  const packageDir = initialPackageDir;

  const project = manifestProjectRecipe(manifest);
  const capabilities = manifest.zelavis?.capabilities ?? [];
  const marketplace = manifest.zelavis?.marketplace;
  const frontendFields = frontendServiceFields(manifest);
  const frontendApp = frontendFields.app
    ? { ...frontendFields.app, ...context.frontend }
    : undefined;

  const runtimeService: ZelavisServiceRegistryEntry<any>["service"] = {
    name: manifest.name,
    namespace: manifest.zelavis?.namespace,
    version: manifest.version,
    kind: manifest.zelavis?.kind ?? "plugin",
    packageDir,
    capabilities,
    principal: manifest.zelavis?.principal,
    ...(manifest.zelavis?.hostOperations ? { hostOperations: Object.freeze([...manifest.zelavis.hostOperations]) } : {}),
    marketplace,
    basePath: manifest.zelavis?.namespace ? `/plugins/${manifest.zelavis.namespace}` : undefined,
    api: { v1: [...context.routes] },
    menu: context.menus[0],
    menus: context.menus.length > 0 ? context.menus : undefined,
    authenticators: [
      ...(exportObj?.authenticators ?? []),
      ...context.authenticators,
    ],
    service: exportObj?.service ?? (typeof rawExport === "object" ? rawExport : moduleResult),
    ...(context.setup || setupFunction ? { setup: context.setup ?? setupFunction } : {}),
    ...(frontendApp ? { app: frontendApp } : exportObj?.app ? { app: exportObj.app } : {}),
    ...(project ? { project } : {}),
    ...(options.scope ? { scope: options.scope } : {}),
  };

  return Object.freeze(runtimeService);
  }));
}

/**
 * Reads recipe metadata, validating isolation intent at load so a malformed
 * requirement fails when the package is loaded rather than when a Project is
 * first created from it.
 */
export function manifestProjectRecipe(
  manifest: ZelavisPackageManifest,
): ZelavisProjectRecipeDefinition | undefined {
  const project = (manifest.zelavis as { project?: unknown } | undefined)?.project as
    | (Omit<ZelavisProjectRecipeDefinition, "isolation" | "managed" | "install"> & { isolation?: unknown; managed?: unknown; install?: unknown })
    | undefined;
  if (!project) return undefined;
  const hostPackages = normalizeProjectHostPackages(project.hostPackages);
  let install: RecipeManifest | undefined;
  if (project.install !== undefined) {
    try {
      install = parseRecipeManifest(project.install);
    } catch (error) {
      throw new TypeError(
        `Package "${manifest.name}" declares invalid zelavis.project.install: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  let managed: ZelavisProjectManagedDefinition | undefined;
  try {
    managed = normalizeProjectManaged(project.managed);
  } catch (error) {
    throw new TypeError(
      `Package "${manifest.name}" declares invalid zelavis.project.managed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (project.isolation === undefined) {
    const { managed: _managed, isolation: _isolation, install: _install, ...rest } = project;
    return { ...rest, ...(hostPackages ? { hostPackages } : {}), ...(managed ? { managed } : {}), ...(install ? { install } : {}) };
  }
  let isolation: ZelavisProjectIsolationIntent | undefined;
  try {
    isolation = normalizeProjectIsolationIntent(project.isolation);
  } catch (error) {
    throw new TypeError(
      `Package "${manifest.name}" declares invalid zelavis.project.isolation: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { isolation: _declared, managed: _managed, install: _install, ...rest } = project;
  return { ...rest, ...(hostPackages ? { hostPackages } : {}), ...(isolation ? { isolation } : {}), ...(managed ? { managed } : {}), ...(install ? { install } : {}) };
}

/**
 * Builds the service for a frontend package.
 *
 * A static frontend is files with no JavaScript entry, so the plugin-loading
 * path — which resolves and executes an ESM export — cannot apply to it. It is
 * synthesized from the manifest alone instead.
 */
function loadFrontendPackage(
  manifest: ZelavisPackageManifest,
): Readonly<ZelavisServiceRegistryEntry<any>["service"]> {
  return Object.freeze({
    name: manifest.name,
    kind: "frontend",
    version: manifest.version,
    api: {},
    service: {},
    ...frontendServiceFields(manifest),
  }) as any;
}

export function loadService<TContext = unknown>(
  specifier: string,
  options: ZelavisServiceLoadOptions = {},
): Promise<Readonly<ZelavisServiceRegistryEntry<TContext>["service"]>> {
    return present(Effect.gen(function* (): Effect.fn.Return<Readonly<ZelavisServiceRegistryEntry<TContext>["service"]>, IntegrationFailure> {
  if (!specifier || typeof specifier !== "string") {
    throw new TypeError("A service module specifier string is required.");
  }

  if (options.manifest) {
    if (options.manifest.zelavis?.kind === "frontend" && (options.manifest.exports === undefined || readFrontendManifest(options.manifest)?.runtime === "server")) {
      return (yield* integrationValue(loadFrontendPackage(options.manifest) as any));
    }
    return (yield* integrationValue(loadPluginPackage({
      manifest: options.manifest,
      configuration: options.configuration,
      scope: options.scope,
      importer: options.importer,
      packageDir: options.packageDir ?? (options.manifest as any)?.packageDir,
    }) as any));
  }

  // The core never touches a filesystem. A host that can resolve a manifest
  // for this specifier installs a resolver explicitly.
  const resolver = options.manifestResolver;
  const manifest = resolver ? (yield* integrationValue(resolver(specifier))) : undefined;

  if (manifest) {
    if (manifest.zelavis?.kind === "frontend" && (manifest.exports === undefined || readFrontendManifest(manifest)?.runtime === "server")) {
      return (yield* integrationValue(loadFrontendPackage(manifest) as any));
    }
    return (yield* integrationValue(loadPluginPackage({
      manifest,
      specifier,
      configuration: options.configuration,
      scope: options.scope,
      importer: options.importer,
      packageDir: options.packageDir ?? (manifest as any)?.packageDir,
    }) as any));
  }

  const importer =
    options.importer ??
    ((moduleSpecifier: string) => import(moduleSpecifier));

  const mod = (yield* integrationValue(importer(specifier)));
  return (yield* integrationValue(resolveServiceModule<TContext>(mod)));
}));
  }

export function loadServiceRegistry<TContext = unknown>(
  entries: readonly ZelavisServiceRegistryModuleEntry[],
  options: ZelavisServiceLoadOptions = {},
): Promise<readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[]> {
  return present(Effect.gen(function* (): Effect.fn.Return<readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[], IntegrationFailure> {
    const resolvedEntries = yield* Effect.forEach(entries, (entry) => Effect.gen(function* () {
      if (!entry || typeof entry !== "object") {
        throw new TypeError("A service registry module entry object is required.");
      }

      if (!entry.specifier || typeof entry.specifier !== "string") {
        throw new TypeError(
          "Service registry module entries must include a string specifier.",
        );
      }

      const service = (yield* integrationValue(loadService<TContext>(entry.specifier, {
        ...options,
        manifest: entry.manifest ?? options.manifest,
        packageDir: entry.packageDir ?? (entry.manifest as any)?.packageDir ?? options.packageDir,
      })));

      return {
        service,
        specifier: entry.specifier,
        status: entry.status ?? "installed",
        source: entry.source,
        ...(entry.maintainer ? { maintainer: entry.maintainer } : {}),
        manifest: entry.manifest,
        packageDir: entry.packageDir ?? service.packageDir,
        ...(entry.order !== undefined ? { order: entry.order } : {}),
      };
    }), { concurrency: Math.max(1, entries.length) });

    return createServiceRegistry(resolvedEntries);
  }));
}

export function removeServiceFromRegistry<TContext = unknown>(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[],
  serviceName: string,
): readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[] {
  if (!serviceName || typeof serviceName !== "string") {
    throw new TypeError("A service name string is required.");
  }

  return Object.freeze(
    registry.filter((entry) => entry.service.name !== serviceName),
  );
}

export function serializeServiceRegistryState<TContext = unknown>(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[],
): readonly ZelavisServiceRegistryStateEntry[] {
  return Object.freeze(
    registry.map((entry) =>
      Object.freeze({
        name: entry.service.name,
        ...(entry.specifier ? { specifier: entry.specifier } : {}),
        status: entry.status,
        ...(entry.source ? { source: entry.source } : {}),
        ...(entry.order !== undefined ? { order: entry.order } : {}),
      }),
    ),
  );
}

export function applyServiceRegistryState<TContext = unknown>(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[],
  stateEntries: readonly ZelavisServiceRegistryStateEntry[] | undefined,
): readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[] {
  if (!stateEntries || stateEntries.length === 0) {
    return registry;
  }

  const stateByName = new Map(stateEntries.map((entry) => [entry.name, entry]));

  return createServiceRegistry(
    registry.map((entry) => {
      const state = stateByName.get(entry.service.name);

      if (!state) {
        return entry;
      }

      return {
        ...entry,
        status: state.status ?? entry.status,
        source: state.source ?? entry.source,
        order: state.order ?? entry.order,
      };
    }),
  );
}

export const DEFAULT_SERVICE_SETUP_TIMEOUT_MS = 60_000;

export interface ActivateServiceRegistryOptions {
  /**
   * Deadline for each service's setup hook. A setup that misses it fails
   * composition naming the service, and anything it adds afterwards is
   * refused. Defaults to `DEFAULT_SERVICE_SETUP_TIMEOUT_MS`.
   */
  setupTimeoutMs?: number;
  bundleStore?: BundleStore;
  projectId?: string;
  domainBindings?: DomainBindingStore;
  /** Builds the durable store a named service is given. */
  serviceStore?: (serviceName: string) => ZelavisServiceStore;
  serviceSecrets?: (serviceName: string) => ZelavisServiceSecrets;
  serviceFetch?: (serviceName: string) => (input: Request) => Promise<Response>;
  /** Builds the host-operation handle a service whose manifest names operations is given. */
  hostOperations?: (serviceName: string, allowed: readonly string[]) => ZelavisServiceHostOperations | undefined;
  /**
   * The frontend serving this runtime's root path. It is mounted where the
   * runtime's face belongs rather than corralled under `/apps/<name>` like an
   * extension's app.
   */
  siteFrontendName?: string;
}

export function activateServiceRegistry<
  TContext extends ZelavisServiceSetupContext = ZelavisServiceSetupContext,
>(
  registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[],
  context: Omit<
    TContext,
    | "service"
    | "registry"
    | "endpointGroups"
    | "addEndpointGroup"
    | "addEndpointGroups"
    | "addRuntimePlugin"
  >,
  options: ActivateServiceRegistryOptions = {},
): Promise<{
  registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[];
  services: readonly ZelavisAnyRuntimeServiceInput[];
  endpointGroups: readonly ZelavisEndpointGroupInput<any>[];
  plugins: readonly ZelavisServerPlugin[];
}> {
  return present(Effect.gen(function* (): Effect.fn.Return<{
    registry: readonly Readonly<ZelavisServiceRegistryEntry<TContext>>[];
    services: readonly ZelavisAnyRuntimeServiceInput[];
    endpointGroups: readonly ZelavisEndpointGroupInput<any>[];
    plugins: readonly ZelavisServerPlugin[];
  }, IntegrationFailure | ZelavisPluginAdmissionError> {
  const runtimePlugins: ZelavisServerPlugin[] = [];
  const activatedServices: ZelavisAnyRuntimeServiceInput[] = [];
  const activatedEndpointGroups: ZelavisEndpointGroupInput<any>[] = [];
  const installedServices = [...registry]
    .filter((entry) => entry.status === "installed")
    .sort((left, right) => {
      const leftOrder = left.order ?? Number.MAX_SAFE_INTEGER;
      const rightOrder = right.order ?? Number.MAX_SAFE_INTEGER;
      return leftOrder - rightOrder || left.service.name.localeCompare(right.service.name);
    });

  for (const entry of installedServices) {
    activatedServices.push(
      entry.service as unknown as ZelavisAnyRuntimeServiceInput,
    );

    if (entry.service.app && options.bundleStore) {
      const appService = yield* integrationValue(synthesizeServiceAppService({
        service: entry.service as any,
        bundleStore: options.bundleStore,
        projectId: options.projectId,
        domainBindings: options.domainBindings,
        ...(options.siteFrontendName === entry.service.name
          ? { effectiveMount: entry.service.app.mount ?? "/" }
          : {}),
      }));
      if (appService) {
        activatedEndpointGroups.push({
          ...endpointGroupFromService(appService),
          origin: {
            type: "frontend",
            serviceName: entry.service.name,
          },
        });
      }
    }

    let setupAbandoned = false;
    const addEndpointGroup = (endpointGroup: ZelavisEndpointGroupInput<any>) => {
      if (setupAbandoned) {
        throw admissionRefusal(
          `Service "${entry.service.name}" can no longer add endpoint groups: its setup exceeded its deadline.`,
        );
      }
      activatedEndpointGroups.push(endpointGroup);
    };
    const addEndpointGroups = (endpointGroups: readonly ZelavisEndpointGroupInput<any>[]) => {
      for (const endpointGroup of endpointGroups) {
        addEndpointGroup(endpointGroup);
      }
    };

    if (!entry.service.setup) {
      continue;
    }

    const setupTimeoutMs = options.setupTimeoutMs ?? DEFAULT_SERVICE_SETUP_TIMEOUT_MS;
    if (!Number.isSafeInteger(setupTimeoutMs) || setupTimeoutMs <= 0) {
      return yield* new IntegrationFailure(new TypeError("setupTimeoutMs must be a positive integer."));
    }
    const setup = Promise.resolve(entry.service.setup({
      ...(context as TContext),
      // Built per service so the namespace is decided here, from the name the
      // registry knows, rather than by a plugin naming one for itself.
      core: {
        ...((context as unknown as ZelavisServiceSetupContext).core ?? {}),
        ...(options.serviceSecrets ? { secrets: options.serviceSecrets(entry.service.name) } : {}),
        ...(options.serviceFetch ? { fetch: options.serviceFetch(entry.service.name) } : {}),
        ...(options.serviceStore
          ? { store: options.serviceStore(entry.service.name) }
          : {}),
        ...(options.hostOperations && entry.service.hostOperations?.length
          ? (() => {
              const handle = options.hostOperations!(entry.service.name, entry.service.hostOperations!);
              return handle ? { hostOperations: handle } : {};
            })()
          : {}),
      },
      service: entry.service as any,
      registry: registry as any,
      endpointGroups: activatedEndpointGroups,
      addEndpointGroup,
      addEndpointGroups,
      addRuntimePlugin: (plugin: ZelavisServerPlugin) => {
        if (setupAbandoned) throw admissionRefusal(`Service "${entry.service.name}" setup exceeded its deadline.`);
        if (typeof plugin !== "function" || runtimePlugins.length >= 128) throw admissionRefusal("Invalid or excessive runtime plugin contribution.");
        runtimePlugins.push(plugin);
      },
    } as TContext));
    // An abandoned setup may still settle later; its rejection is handled here
    // and nothing waits for it once the deadline passes.
    const result = yield* Effect.callback<Awaited<typeof setup>, IntegrationFailure>((resume) => {
      setup.then(
        (value) => resume(Effect.succeed(value)),
        (error) => resume(Effect.fail(new IntegrationFailure(error))),
      );
    }).pipe(Effect.timeoutOrElse({
      duration: setupTimeoutMs,
      orElse: () => Effect.suspend(() => {
        setupAbandoned = true;
        return Effect.fail(new IntegrationFailure(new ZelavisPluginAdmissionError(
          `Service "${entry.service.name}" setup did not finish within ${setupTimeoutMs} ms.`,
        )));
      }),
    }));

    if (result?.endpointGroups?.length) {
      addEndpointGroups(result.endpointGroups);
    }
  }

  return {
    registry,
    plugins: Object.freeze([...runtimePlugins]),
    services: Object.freeze([...activatedServices]),
    endpointGroups: Object.freeze([...activatedEndpointGroups]),
  };
  }));
}
