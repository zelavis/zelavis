import { evaluate, integrationValue, unwrapIntegrationResult, presentProtocol, present, integration, unwrapFailure, IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { isString, optional, objectFields, parseJson, isUnknown } from "../../core/json-validation.js";
/**
 * Shared service package infrastructure for local JS runtimes (Node.js, Bun).
 *
 * All APIs here depend only on standard node: built-ins that are available
 * identically in both Node.js and Bun — no runtime-specific imports.
 */
import { provideHostPackagesTo } from "./_service-resolution.js";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  attachPluginEntrySource,
  parseServicePackageManifest,
  resolvePackageExportsEntry,
  validatePluginPackageManifest,
} from "../../core/service/manifest.js";
import { createServiceModuleSourceAuthorizer, serviceModuleSource } from "../../core/service/module-source.js";
import { MAX_DOCSTRING_SOURCE_CHARS } from "../../core/runtime/docstring.js";
import type { ZelavisServiceRegistryModuleEntry } from "../../index.js";
import { loadPluginPackage } from "../../service.js";
import type { ZelavisSystemStore } from "../../system-store.js";
import { createSystemStoreServiceRegistryStore } from "../../platform/settings.js";
import { createLocalMarketplace, type LocalMarketplace, type MarketplaceOptions } from "./_marketplace-allowlist.js";
import type {
  ZelavisServiceRegistryEntry,
  ZelavisServiceSetupContext,
} from "../../service.js";
import { Effect } from "effect";
import type { LocalRuntimeServiceOptions } from "./local-service-options.js";
import { createLocalRuntimeServicePackageInstaller, pruneServicePackages } from "./package-installer.js";
import type {
  ZelavisPackageManifest,
  ZelavisServiceLoadOptions,
  ZelavisServiceManifestResolver,
  ZelavisServicePackageInstaller,
} from "../../index.js";
import type { ZelavisFileStorage, ZelavisServicePackageInstaller as LocalServicePackageInstaller, ZelavisServiceRegistryOptions } from "../../index.js";
import { createSharedBundleStore } from "../../bundle-store.js";
import type { BundleAsset, BundleScope, BundleStore } from "../../bundle-store.js";

// ---------------------------------------------------------------------------
// Shared service directory helpers
// ---------------------------------------------------------------------------

export function normalizeDataDirectory(path: string | undefined): string {
  return resolve(path?.trim() ? path : ".zelavis");
}

/**
 * True when a path resolves inside the host's managed service directory.
 *
 * Compares resolved paths with a separator-terminated prefix so a sibling
 * directory such as `.zelavis/services-evil` does not match.
 */
function isPathWithin(path: string, serviceDirectory: string): boolean {
  const resolved = resolve(path);
  const root = resolve(serviceDirectory);
  return resolved === root || resolved.startsWith(`${root}${sep}`);
}

/** Both the named path and its physical target must belong to the managed root. */
function isManagedServicePath(path: string, serviceDirectory: string): boolean {
  try {
    const physicalRoot = realpathSync(serviceDirectory);
    // Discovery imports canonical URLs. Hosts such as macOS expose the same
    // managed root through /var and /private/var, so accept either root name.
    if (!isPathWithin(path, serviceDirectory) && !isPathWithin(path, physicalRoot)) return false;
    return isPathWithin(realpathSync(path), physicalRoot);
  } catch {
    // Missing paths and broken links cannot qualify as host-managed code.
    return false;
  }
}

// ---------------------------------------------------------------------------
// ESM import with mtime-based cache busting
// ---------------------------------------------------------------------------

function importFilePath(filePath: string) {
    return present(Effect.gen(function* () {
  const resolvedPath = resolve(filePath);
  const fileStat = (yield* integrationValue(stat(resolvedPath)));
  return (yield* integrationValue(import(`${pathToFileURL(resolvedPath).href}?mtime=${fileStat.mtimeMs}`)));
}));
  }

// ---------------------------------------------------------------------------
// Remote service download (https:// specifiers)
// ---------------------------------------------------------------------------

function downloadRemoteService(
  specifier: string,
  serviceDirectory: string,
): Promise<string> {
    return present(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
  const response = (yield* integrationValue(fetch(specifier)));

  if (!response.ok) {
    throw new Error(
      `Failed to download service module from ${specifier}: ${response.status}`,
    );
  }

  const source = (yield* integrationValue(response.text()));
  const sourceHash = createHash("sha256").update(source).digest("hex");
  const specifierHash = createHash("sha256").update(specifier).digest("hex");
  const servicePath = join(serviceDirectory, specifierHash, `${sourceHash}.mjs`);

  (yield* integrationValue(writeFile(servicePath, source, { flag: "wx" }).catch((error) => present(Effect.gen(function* () {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      mkdirSync(dirname(servicePath), { recursive: true });
      (yield* integrationValue(writeFile(servicePath, source, { flag: "wx" }).catch((nextError) => {
        if (
          typeof nextError === "object" &&
          nextError !== null &&
          "code" in nextError &&
          nextError.code === "EEXIST"
        ) {
          return;
        }
        throw nextError;
      })));
      return;
    }

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      return;
    }

    throw error;
  })))));

  return servicePath;
}));
  }

/**
 * Resolves the package directory for a frontend Project's locked recipe.
 *
 * A recipe lock names the entry module of an installed package, so the package
 * root is the nearest ancestor holding a `package.json`. Walking up rather than
 * assuming a fixed depth keeps this working for a package whose entry is
 * `dist/index.js`, `src/index.js`, or the root itself.
 *
 * A specifier that is not a path — a bare package name, or a `data:` module —
 * is refused rather than guessed at. A frontend runs files from a directory,
 * and there is no directory to run.
 */
export function createLocalFrontendDirectoryResolver(
  options: LocalRuntimeServiceOptions = {},
): (
  project: unknown,
  recipe: { readonly name: string; readonly specifier: string },
) => Promise<string> {
  const serviceDirectory = resolve(options.directory ?? ".zelavis/services");

  return (_project, recipe) => present(Effect.gen(function* () {
    const specifier = recipe.specifier;
    if (!specifier || !specifier.startsWith("/")) {
      throw new Error(
        `Frontend "${recipe.name}" is not installed as a package directory. Install it from a source before running it.`,
      );
    }

    // Bounded by the service directory: a lock pointing outside the place
    // packages are installed is not something to walk the filesystem for.
    const root = serviceDirectory;
    if (!isManagedServicePath(specifier, root)) {
      throw new Error(
        `Frontend "${recipe.name}" recipe lock does not point at an installed package.`,
      );
    }
    const physicalRoot = realpathSync(root);
    let current = dirname(realpathSync(specifier));
    while (isPathWithin(current, physicalRoot) && current !== physicalRoot) {
      const manifestPath = join(current, "package.json");
      if (existsSync(manifestPath)) {
        if (!isManagedServicePath(manifestPath, current)) {
          throw new Error(`Frontend "${recipe.name}" manifest does not point at an installed package.`);
        }
        return current;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }

    throw new Error(
      `Frontend "${recipe.name}" has no package.json under ${root}; its recipe lock does not point at an installed package.`,
    );
  }));
}

// ---------------------------------------------------------------------------
// Service importer (specifier → ESM module)
// ---------------------------------------------------------------------------

export function createLocalRuntimeServiceImporter(
  options: LocalRuntimeServiceOptions = {},
): NonNullable<ZelavisServiceLoadOptions["importer"]> {
  const serviceDirectory = resolve(options.directory ?? ".zelavis/services");
  const managedDirectories = [
    serviceDirectory,
    ...(options.managedDirectories ?? []).map((directory) => resolve(directory)),
  ];
  // A service finds `zelavis` and `effect` in the host, wherever its folder lies.
  for (const directory of managedDirectories) provideHostPackagesTo(directory);
  // Packages shipped in this distribution's `services/` folder are the host's
  // own code: the same trust as a bare dependency, and immutable to operators.
  const authorize = createServiceModuleSourceAuthorizer(options.sources, (specifier, source) => {
    const path = source === "file" ? fileURLToPath(specifier) : specifier;
    return managedDirectories.some((directory) => isManagedServicePath(path, directory)) ||
      isBundledServicePath(path);
  });

  return (specifier) => present(Effect.gen(function* (): Effect.fn.Return<unknown, IntegrationFailure> {
    const source = authorize(specifier);
    if (source === "data") {
      return yield* integrationValue(import(specifier));
    }

    if (source === "http" || source === "https") {
      return yield* integrationValue(importFilePath(
        yield* integrationValue(downloadRemoteService(specifier, serviceDirectory)),
      ));
    }

    if (source === "file") {
      const originalUrl = new URL(specifier);
      const physicalUrl = pathToFileURL(realpathSync(fileURLToPath(originalUrl)));
      physicalUrl.search = originalUrl.search;
      physicalUrl.hash = originalUrl.hash;
      return yield* integrationValue(import(physicalUrl.href));
    }

    if (source === "path") {
      return yield* integrationValue(importFilePath(realpathSync(specifier)));
    }

    // A bare package specifier resolves through the host's own installed
    // dependencies, which is the same trust as the host's own code. When
    // nothing is installed under that name, a first-party service bundled in this
    // distribution answers instead — the same trust again, since it shipped
    // as part of the host.
    return yield* integrationValue(import(specifier)).pipe(Effect.catch((failure) => {
      // Only a resolution failure falls through. A package that is installed
      // but throws while loading must surface its own error, not be quietly
      // replaced by the bundled copy of the same name.
      const code = (unwrapFailure(failure) as { code?: string } | undefined)?.code;

      if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") {
        return Effect.fail(failure);
      }

      const bundled = resolveBundledServiceDirectory(specifier);
      const entry = bundled ? bundledServiceEntry(bundled) : undefined;

      if (!entry) {
        return Effect.fail(failure);
      }

      return integrationValue(import(pathToFileURL(entry).href));
    }));
  }));
}

// ---------------------------------------------------------------------------
// First-party services bundled in the distribution
// ---------------------------------------------------------------------------

/**
 * The distribution carries its first-party services — `@zelavis/app`, `@zelavis/auth`,
 * `@zelavis/marketplace`, `@zelavis/ui` — inside its own `services/` folder.
 *
 * Resolving them by bare name through `import.meta.resolve` looks in
 * `node_modules` and finds nothing there, so they had to be declared as
 * registry dependencies and published as separate packages purely to satisfy
 * resolution. Reading the folder that already ships beside the code removes
 * that requirement: the package installs and runs standalone.
 *
 * An installed copy of the same name still wins, because the lookup runs only
 * after the ordinary resolution fails.
 */
let bundledServiceIndex: Map<string, string> | undefined;

/** Locates the `services/` folder of the `zelavis` package this module is part of. */
function distributionServicesDirectory(): string | undefined {
  let current = dirname(fileURLToPath(import.meta.url));

  while (current && current !== dirname(current)) {
    const manifestPath = join(current, "package.json");

    if (existsSync(manifestPath)) {
      try {
        const raw = parseJson(readFileSync(manifestPath, "utf-8"), objectFields<{
          name?: string;
        }>({name: optional(isString)}));

        if (raw?.name === "zelavis") {
          return join(current, SERVICES_DIRECTORY);
        }
      } catch {
        // An unreadable ancestor is not evidence of a Platform package.
        console.warn("Skipping an unreadable ancestor package manifest.");
      }
    }

    current = dirname(current);
  }

  return undefined;
}

function indexBundledServices(): Map<string, string> {
  if (bundledServiceIndex) {
    return bundledServiceIndex;
  }

  const index = new Map<string, string>();
  const directory = distributionServicesDirectory();

  if (directory && existsSync(directory)) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }

      const packageDir = join(directory, entry.name);
      const manifestPath = join(packageDir, "package.json");

      if (!existsSync(manifestPath)) {
        continue;
      }

      try {
        const raw = parseJson(readFileSync(manifestPath, "utf-8"), objectFields<{
          name?: string;
        }>({name: optional(isString)}));

        if (typeof raw?.name === "string" && raw.name.length > 0) {
          index.set(raw.name, packageDir);
        }
      } catch {
        // Discovery can proceed with other independent packages.
        console.warn("Skipping an unreadable bundled service manifest.");
      }
    }
  }

  bundledServiceIndex = index;
  return index;
}

/** Whether a path lies inside a package shipped in this distribution. */
export function isBundledServicePath(path: string): boolean {
  let physical: string;
  try {
    physical = realpathSync(path);
  } catch {
    return false;
  }
  return [...indexBundledServices().values()].some((directory) => {
    try {
      return isManagedServicePath(physical, realpathSync(directory));
    } catch {
      return false;
    }
  });
}

/** Absolute directory of a first-party service shipped inside this distribution. */
export function resolveBundledServiceDirectory(
  packageName: string,
): string | undefined {
  return indexBundledServices().get(packageName);
}

/**
 * The directory of a package the marketplace installed, from the registry's own
 * record of it (the registry stores the path of its entry file).
 */
function installedPackageDirectory(
  store: ZelavisSystemStore,
  name: string,
  version?: string,
): Promise<string | undefined> {
    return present(Effect.gen(function* (): Effect.fn.Return<string | undefined, IntegrationFailure> {
  const entries = (yield* integrationValue(createSystemStoreServiceRegistryStore(store).read()));
  const specifier = entries.find((entry) => entry.name === name)?.specifier;
  if (!specifier || !isAbsolute(specifier)) return undefined;
  const directory = packageDirectoryOf(specifier, name);
  return directory && (!version || JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).version === version) ? directory : undefined;
}));
  }

/** Walks up from a package's entry file to the folder whose package.json names it. */
function packageDirectoryOf(entryFile: string, name: string): string | undefined {
  for (let current = dirname(entryFile); current !== dirname(current); current = dirname(current)) {
    const manifest = join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        const parsed = parseJson(readFileSync(manifest, "utf8"), objectFields<{ name?: unknown }>({name: optional(isUnknown)}));
        if (parsed.name === name) return current;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Fetches the exact locked version of a recipe the marketplace offered but this
 * installation never installed. It goes through the ordinary acquisition path,
 * so the allow-list authorizes the exact version before any fetch and checks
 * the digest after; a Project can never be frozen from anything else.
 */
function acquireRecipePackage(
  installer: ZelavisServicePackageInstaller,
  name: string,
  version: string,
): Promise<string> {
  return present(Effect.gen(function* (): Effect.fn.Return<string, Error> {
    const { acquire } = installer;
    if (!acquire) return yield* Effect.fail(new IntegrationFailure(new Error(`Cannot install ${name}@${version}: this installation does not fetch packages.`)));
    return yield* Effect.scoped(acquire({ reference: `npm:${name}@${version}` })).pipe(
      Effect.flatMap((result) => {
        const directory = packageDirectoryOf(result.specifier, name);
        return directory ? Effect.succeed(directory) : Effect.fail(new IntegrationFailure(new Error("the downloaded package has no package.json naming it")));
      }),
      Effect.mapError((cause) => {
        const reason = (cause as { reason?: string; message?: string })?.reason ?? (cause as Error)?.message ?? String(cause);
        return new IntegrationFailure(new Error(`Project recipe ${name}@${version} could not be installed from the marketplace allow-list: ${reason}`));
      }),
    );
  }));
}

/**
 * Loads a package the host itself selected (bundled, or a recipe artifact it
 * materialized and verified) through the ordinary package loader. Trust comes
 * from that host-side selection, never from anything the package exports.
 */
function readBoundedPluginEntrySource(packageDir: string, exportsField: unknown): string | undefined {
  try {
    if (exportsField === undefined || exportsField === null) return undefined;
    const rawEntry = resolvePackageExportsEntry(exportsField);
    const entryPath = rawEntry.startsWith("file://")
      ? fileURLToPath(rawEntry)
      : resolve(packageDir, rawEntry);
    if (!isPathWithin(entryPath, packageDir) || !existsSync(entryPath)) return undefined;
    const info = statSync(entryPath);
    if (!info.isFile() || info.size > MAX_DOCSTRING_SOURCE_CHARS) return undefined;
    return readFileSync(entryPath, "utf8");
  } catch {
    return undefined;
  }
}

export function loadSystemPackage(
  manifest: ZelavisPackageManifest & { packageDir: string },
) {
    return present(Effect.gen(function* () {
  provideHostPackagesTo(manifest.packageDir);
  const entrySource = readBoundedPluginEntrySource(manifest.packageDir, manifest.exports);
  return (yield* integrationValue(loadPluginPackage({
    manifest,
    packageDir: manifest.packageDir,
    ...(entrySource !== undefined ? { entrySource } : {}),
    scope: "system",
    importer: (entry) => import(pathToFileURL(entry).href),
  })));
}));
  }

export interface BundledServiceCatalogSelection {
  readonly name: string;
  readonly status: "installed" | "available";
  readonly order?: number;
}

/**
 * Loads official distribution packages through the ordinary package loader.
 * Their trust comes from this host-selected immutable source, never an export.
 */
export function loadBundledServiceCatalog(
  selections: readonly BundledServiceCatalogSelection[],
): Promise<readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[]> {
  return present(Effect.forEach(
    selections,
    (selection) => Effect.gen(function* () {
      const directory = resolveBundledServiceDirectory(selection.name);
      const manifest = resolveLocalPackageManifest(directory ?? selection.name);
      if (!manifest) {
        throw new Error(
          `Unable to resolve bundled service manifest for ${selection.name}.`,
        );
      }

      const service = (yield* integrationValue(loadSystemPackage(manifest)));

      return (yield* integrationValue(Object.freeze({
        service,
        specifier: selection.name,
        status: selection.status,
        source: "official" as const,
        ...(selection.order === undefined ? {} : { order: selection.order }),
        manifest,
      })));
    }),
    { concurrency: Math.max(1, selections.length) },
  ));
}

/**
 * The official service catalog every host adapter starts from: the packages the
 * distribution bundles. Everything else officially maintained (WordPress, and
 * the rest of `zelavis-services`) comes through the marketplace.
 */
export function loadOfficialServiceCatalog(): Promise<
  readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[]
> {
    return present(integration(() => loadBundledServiceCatalog([
    { name: "@zelavis/app", status: "available", order: 0 },
    { name: "@zelavis/marketplace", status: "installed", order: 10 },
    { name: "@zelavis/auth", status: "installed", order: 20 },
  ])));
  }

const BUNDLE_CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
});

/**
 * Serves the static bundle of packages that live in a services folder.
 *
 * A frontend dropped into a runtime's services folder is already on disk, so
 * its bundle is read from the package directory instead of being uploaded into
 * shared file storage. Only the packages this host discovered are served, each
 * confined to its declared bundle directory; anything else falls through to
 * `fallback`.
 */
export function createPackageDirectoryBundleStore(
  packageDirectories: ReadonlyMap<string, string>,
  fallback?: BundleStore,
): BundleStore {
  const read = (scope: BundleScope, path: string): Promise<BundleAsset | undefined> => {
    const packageDirectory = packageDirectories.get(scope.serviceName);
    if (!packageDirectory) return Promise.resolve(fallback?.read(scope, path));

    const bundleRoot = resolve(packageDirectory, scope.bundle);
    const target = resolve(bundleRoot, path.replace(/^\/+/, ""));
    if (!isPathWithin(target, bundleRoot)) return Promise.resolve(undefined);

    return present(Effect.gen(function* (): Effect.fn.Return<BundleAsset | undefined, IntegrationFailure> {
      const physical = realpathSync(target);
      // A symlink inside the bundle must not lead out of the package.
      if (!isPathWithin(physical, realpathSync(bundleRoot))) return undefined;
      if (!(yield* integrationValue(stat(physical))).isFile()) return undefined;
      const body = new Uint8Array(yield* integrationValue(readFile(physical)));
      const extension = physical.slice(physical.lastIndexOf(".")).toLowerCase();
      return {
        path,
        body,
        size: body.byteLength,
        contentType: BUNDLE_CONTENT_TYPES[extension] ?? "application/octet-stream",
      };
    }).pipe(Effect.catchCause(() => Effect.succeed(undefined))));
  };

  return {
    read,
    ...(fallback?.deleteProject
      ? { deleteProject: (projectId: string) => fallback.deleteProject!(projectId) }
      : {}),
  };
}

/** Entry module of a bundled service, from its own `exports` or `main`. */
function bundledServiceEntry(packageDir: string): string | undefined {
  let raw: {
    exports?: unknown;
    module?: string;
    main?: string;
  };

  try {
    raw = parseJson(readFileSync(join(packageDir, "package.json"), "utf-8"), objectFields<typeof raw>({ exports: isUnknown, module: optional(isString), main: optional(isString) }));
  } catch {
    return undefined;
  }

  const root = (raw.exports as Record<string, unknown> | undefined)?.["."];
  const candidate =
    typeof root === "string"
      ? root
      : typeof root === "object" && root !== null
        ? ((root as Record<string, unknown>).import ??
            (root as Record<string, unknown>).default)
        : undefined;

  const entry =
    (typeof candidate === "string" ? candidate : undefined) ??
    raw.module ??
    raw.main;

  if (!entry) {
    return undefined;
  }

  const resolved = join(packageDir, entry);
  return existsSync(resolved) ? resolved : undefined;
}

// ---------------------------------------------------------------------------
// Service manifest resolver (specifier → package.json)
// ---------------------------------------------------------------------------

/**
 * Automatically discovers and resolves the `package.json` manifest for a given
 * package specifier, filesystem path, or file URL.
 *
 * For bare package names (e.g. `@zelavis/auth`), uses Node's standard `import.meta.resolve`
 * and walks up to the owning directory to read `package.json`.
 * For filesystem paths and file URLs, walks up from the entry module or directory to find `package.json`.
 *
 * Injects `packageDir` directly as the absolute path of the directory containing `package.json`.
 */
export function resolveLocalPackageManifest(
  specifierOrPath: string,
): (ZelavisPackageManifest & { packageDir: string }) | undefined {
  if (!specifierOrPath || typeof specifierOrPath !== "string") {
    return undefined;
  }

  const source = serviceModuleSource(specifierOrPath);
  if (source === "http" || source === "https" || source === "data") {
    return undefined;
  }

  const isBareSpecifier =
    !specifierOrPath.startsWith("file://") &&
    !specifierOrPath.startsWith("/") &&
    !specifierOrPath.startsWith("./") &&
    !specifierOrPath.startsWith("../");

  let startPath: string;
  if (specifierOrPath.startsWith("file://")) {
    startPath = fileURLToPath(specifierOrPath);
  } else if (!isBareSpecifier) {
    startPath = resolve(specifierOrPath);
  } else {
    const bundled = resolveBundledServiceDirectory(specifierOrPath);

    try {
      const resolvedUrl = import.meta.resolve(specifierOrPath);
      startPath = fileURLToPath(resolvedUrl);
    } catch {
      // Nothing is installed under that name. A first-party service bundled in this
      // distribution lives in its own folder rather than in node_modules, so
      // it never resolves this way and has to be looked up directly.
      startPath = bundled ?? resolve(specifierOrPath);
    }
  }

  const parseAndValidate = (manifestPath: string, packageDir: string) => {
    if (!existsSync(manifestPath)) return undefined;
    const raw = parseServicePackageManifest(readFileSync(manifestPath, "utf-8"));
    if (!raw || typeof raw !== "object" || !raw.zelavis || typeof raw.zelavis !== "object" || !raw.zelavis.kind) {
      return undefined;
    }
    if (isBareSpecifier && raw.name !== specifierOrPath) {
      return undefined;
    }
    const entrySource = readBoundedPluginEntrySource(packageDir, raw.exports);
    return attachPluginEntrySource({
      ...raw,
      packageDir,
    }, entrySource);
  };

  try {
    let current = startPath;
    if (existsSync(current) && statSync(current).isDirectory()) {
      const result = parseAndValidate(join(current, "package.json"), current);
      if (result) return result;
    }

    current = dirname(startPath);
    while (current && current !== dirname(current)) {
      const result = parseAndValidate(join(current, "package.json"), current);
      if (result) return result;
      current = dirname(current);
    }
  } catch {
    return undefined;
  }

  return undefined;
}

/**
 * Resolves the `package.json` manifest that sits beside a local service
 * specifier. This lives in the local-runtime adapter, not the runtime core,
 * because filesystem plugin scanning is an explicit core non-goal.
 */
export function createLocalRuntimeServiceManifestResolver(): ZelavisServiceManifestResolver {
  return (specifier) => present(integration(() => resolveLocalPackageManifest(specifier)));
}

// ---------------------------------------------------------------------------
// services discovery
// ---------------------------------------------------------------------------

/** Folder name operators drop service packages into, under the data directory. */
export const SERVICES_DIRECTORY = "services";

export interface ServiceDiscoveryOptions {
  /** Absolute path of the folder to scan. */
  directory: string;
  /**
   * Called once per package that cannot be used, with the reason. Discovery
   * never throws for a bad package: one malformed folder must not stop a
   * Platform from booting, or an operator could brick their installation by
   * dropping in a broken download.
   */
  onSkipped?: (name: string, reason: string) => void;
}

function readDirectoryEntries(directory: string): Promise<string[]> {
  return present(integrationValue(readdir(directory, { withFileTypes: true })).pipe(
    Effect.map((entries) => entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith(".") && name !== "node_modules")),
    // A missing folder is the normal case for an installation nobody has added
    // anything to, not an error.
    Effect.orElseSucceed((): string[] => []),
  ));
}

/**
 * Lists the package directories in a services folder.
 *
 * Scoped packages live one level deeper, exactly as they do in node_modules,
 * so `@acme/theme` is the directory `@acme/theme` rather than a flattened name.
 */
function listProductServicePackages(directory: string): Promise<string[]> {
    return present(Effect.gen(function* (): Effect.fn.Return<string[], IntegrationFailure> {
  const packages: string[] = [];
  for (const name of (yield* integrationValue(readDirectoryEntries(directory)))) {
    // Managed install/upload artifacts are addressed by registry state below
    // this directory; the directory itself is not a manually dropped package.
    if (name === "packages") {
      continue;
    }
    if (name.startsWith("@")) {
      for (const scoped of (yield* integrationValue(readDirectoryEntries(join(directory, name))))) {
        packages.push(join(name, scoped));
      }
      continue;
    }
    packages.push(name);
  }
  return (yield* integrationValue(packages.sort()));
}));
  }

/**
 * Discovers installable services from a folder on this server.
 *
 * This is the WordPress `wp-content/plugins` shape: an operator drops a package
 * in, restarts, and the Platform picks it up. Code found here runs with
 * Platform authority — which is inherent to a folder on the operator's own
 * server, and the reason discovery refuses anything that resolves outside its
 * own package directory rather than trusting the manifest's own paths.
 */
/**
 * Makes `zelavis` resolvable from packages in the services folder.
 *
 * A package dropped into a folder outside `node_modules` cannot resolve its
 * own peer dependency: Node walks parent directories looking for
 * `node_modules/zelavis` and finds none, so any service importing
 * `zelavis/core` fails to load. Nearly every real plugin does.
 *
 * Linking the running Platform package into `<folder>/node_modules` puts it
 * exactly where that walk looks. The link points at whichever `zelavis` is
 * actually executing, so a folder package always compiles against the same
 * Platform that loaded it rather than some other copy on the machine.
 */
export function linkPlatformPackage(folder: string): Promise<void> { return presentProtocol(Effect.gen(function* () {
  const { mkdir: makeDirectory, symlink, readlink } = (yield* integrationValue(import("node:fs/promises")));
  const platformRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
  const modules = join(folder, "node_modules");
  const link = join(modules, "zelavis");

  try {
    if (existsSync(link)) {
      // Repointed when it is stale, so upgrading or moving the Platform does
      // not leave every folder package importing a version that is gone.
      const current = unwrapIntegrationResult(yield* Effect.result(integrationValue(readlink(link).catch(() => undefined))));
      if (current && resolve(dirname(link), current) === platformRoot) return;
      unwrapIntegrationResult(yield* Effect.result(integrationValue(rm(link, { recursive: true, force: true }))));
    }
    unwrapIntegrationResult(yield* Effect.result(integrationValue(makeDirectory(modules, { recursive: true }))));
    unwrapIntegrationResult(yield* Effect.result(integrationValue(symlink(platformRoot, link, "junction"))));
  } catch {
    // Independent bundled packages can still load; packages requiring the
    // host dependency report their own import failure.
    console.warn("The host package dependency link could not be created.");
  }
}).pipe(Effect.withSpan("linkPlatformPackage"))); }

export function discoverProductServices(
  options: ServiceDiscoveryOptions,
): Promise<ZelavisServiceRegistryModuleEntry[]> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisServiceRegistryModuleEntry[], IntegrationFailure> {
  const root = resolve(options.directory);
  const skip = (name: string, reason: string) => options.onSkipped?.(name, reason);
  const discovered: ZelavisServiceRegistryModuleEntry[] = [];
  const packageNames = yield* integrationValue(listProductServicePackages(root));
  if (packageNames.length > 0) {
    yield* integrationValue(linkPlatformPackage(root));
  }

  for (const packageName of packageNames) {
    const packageDirectory = join(root, packageName);
    const loaded = yield* integrationValue(readFile(join(packageDirectory, "package.json"), "utf8")).pipe(
      Effect.flatMap((text) => evaluate(() => validatePluginPackageManifest(JSON.parse(text)))),
      Effect.map((value) => ({ value })),
      Effect.catch((failure) => {
        const error = unwrapFailure(failure);
        skip(packageName, error instanceof Error ? error.message : String(error));
        return Effect.succeed(undefined);
      }),
    );
    if (!loaded) continue;
    const manifest = loaded.value;

    // A frontend may be files with no JavaScript entry. It is discovered by its
    // directory: there is nothing to import, and the package loader serves it
    // from the manifest alone.
    if (manifest.zelavis?.kind === "frontend" && manifest.exports === undefined) {
      if (!isManagedServicePath(packageDirectory, root) ||
          !isManagedServicePath(join(packageDirectory, "package.json"), packageDirectory)) {
        skip(packageName, 'its physical source resolves outside the package directory or discovery root.');
        continue;
      }
      discovered.push({
        specifier: pathToFileURL(realpathSync(packageDirectory)).href,
        status: "installed",
        source: "community",
        packageDir: packageDirectory,
        manifest: { ...manifest, packageDir: packageDirectory },
      });
      continue;
    }

    let entryPath: string;
    try {
      entryPath = resolve(packageDirectory, resolvePackageExportsEntry(manifest.exports));
    } catch (error) {
      skip(packageName, error instanceof Error ? error.message : String(error));
      continue;
    }

    // The manifest is data supplied by whoever wrote the package, so its
    // exports path is not allowed to reach out of the package it belongs to.
    // Without this an `exports` of "../../../etc/something" would make the
    // Platform import a file the operator never put in this folder.
    if (!isPathWithin(entryPath, packageDirectory)) {
      skip(packageName, 'its "exports" entry resolves outside the package directory.');
      continue;
    }
    if (!existsSync(entryPath)) {
      skip(packageName, `its entry file ${relative(root, entryPath)} does not exist.`);
      continue;
    }

    if (!isManagedServicePath(packageDirectory, root) ||
        !isManagedServicePath(join(packageDirectory, "package.json"), packageDirectory) ||
        !isManagedServicePath(entryPath, packageDirectory)) {
      skip(packageName, 'its physical source resolves outside the package directory or discovery root.');
      continue;
    }

    const entryUrl = pathToFileURL(realpathSync(entryPath)).href;
    const entrySource = readBoundedPluginEntrySource(packageDirectory, entryUrl);
    discovered.push({
      specifier: entryUrl,
      status: "installed",
      source: "community",
      packageDir: packageDirectory,
      // `exports` is rewritten to the entry this scan actually resolved and
      // containment-checked. Plugin loading imports the manifest's `exports`
      // string verbatim, so leaving it relative would import "../index.js"
      // against the Platform's working directory rather than against the
      // package the file came from.
      manifest: attachPluginEntrySource({
        ...manifest,
        exports: entryUrl,
        packageDir: packageDirectory,
      }, entrySource),
    });
  }

  return discovered;
  }));
}

// ---------------------------------------------------------------------------
// Everything a local host needs to serve services, in one place
// ---------------------------------------------------------------------------

export type LocalServiceSourceOptions = LocalRuntimeServiceOptions & {
  /** The marketplace allow-list and, for development, a checkout of the official services. */
  marketplace?: MarketplaceOptions;
  catalog?: readonly ZelavisServiceRegistryEntry<ZelavisServiceSetupContext>[];
  /**
   * Folder on this server that services are dropped into.
   *
   * Defaults to `<dataDirectory>/services`. It lives here rather than in an
   * option of its own because two options both named for services is how the
   * folder and the registry drifted apart in the first place.
   */
  directory?: string;
};

export interface LocalServiceSourcesInput {
  dataDirectory: string;
  /** The adapter's `services` option; `false` turns every service source off. */
  services: false | LocalServiceSourceOptions | undefined;
  isProjectRuntime: boolean;
  fileStorage?: ZelavisFileStorage;
  /** Where the allow-list is cached. */
  systemStore?: ZelavisSystemStore;
  /** Where the Platform's Projects live, so a refreshed allow-list can be handed to each. */
  projectsDirectory?: string;
}

export interface LocalServiceSources {
  /** The marketplace this host built, for its status and refresh operations. */
  marketplace?: LocalMarketplace;
  /**
   * Where a recipe package lies: the checkout copy in development, or the copy
   * the marketplace installed. What Projects are frozen from when it is not bundled.
   */
  recipePackageDirectory?: (name: string, version?: string) => Promise<string | undefined>;
  /** Whether the marketplace lets a recipe provide the runtime its Projects run under. */
  recipeRuntimeTrusted?: (name: string) => Promise<boolean>;
  serviceRegistry?: ZelavisServiceRegistryOptions;
  servicePackages?: LocalServicePackageInstaller;
  bundleStore?: BundleStore;
}

/**
 * The service sources of one local runtime: the official catalog, packages
 * dropped into its services folder, installed and uploaded packages, and the
 * bundle store that serves folder frontends from where they lie.
 *
 * Node and Bun both call this, so the two hosts cannot drift apart: what a
 * Project or the Platform loads from its own `services` folder is the same on
 * either. Only filesystem and module-loading APIs both hosts provide are used.
 */
export function createLocalServiceSources(
  input: LocalServiceSourcesInput,
): Promise<LocalServiceSources> {
    return present(Effect.gen(function* (): Effect.fn.Return<LocalServiceSources, IntegrationFailure> {
  if (input.services === false) return {};

  const serviceOptions = input.services;
  const serviceDirectory = join(input.dataDirectory, SERVICES_DIRECTORY);
  const productServiceDirectory = serviceOptions?.directory
    ? resolve(serviceOptions.directory)
    : serviceDirectory;

  // Scanned before composition so the runtime sees dropped-in services the same
  // way it sees installed ones. Every runtime has its own folder: the
  // Platform's is `<data>/services`, and a Project's is the `services` folder
  // of its own `.zelavis` data root, so what a Project installs belongs to that
  // Project and to no other.
  const discovered = (yield* integrationValue(discoverProductServices({
    directory: productServiceDirectory,
    onSkipped: (name, reason) => {
      // Reported rather than swallowed: a package that silently fails to load
      // looks identical to one nobody installed.
      console.warn(`Zelavis skipped product service "${name}": ${reason}`);
    },
  })));

  // What the registry no longer points at is removed, once, before anything is
  // loaded. Best effort: a registry that cannot be read leaves everything in place.
  if (input.systemStore) {
    const store = input.systemStore;
    void (() => present(Effect.gen(function* () {
      const entries = (yield* integrationValue(createSystemStoreServiceRegistryStore(store).read()));
      (yield* integrationValue(pruneServicePackages({
        directory: productServiceDirectory,
        referencedSpecifiers: entries.flatMap((entry) => (entry.specifier ? [entry.specifier] : [])),
      })));
    })))().catch(() => undefined);
  }

  // Static frontends dropped into this runtime's services folder are served
  // from where they lie. Other bundles keep using the shared store.
  const folderFrontends = new Map(
    discovered.flatMap((entry) =>
      entry.manifest?.zelavis?.kind === "frontend" &&
      entry.manifest.exports === undefined &&
      entry.packageDir
        ? [[entry.manifest.name, entry.packageDir] as const]
        : [],
    ),
  );

  const official = input.isProjectRuntime ? [] : (yield* integrationValue(loadOfficialServiceCatalog()));
  // The marketplace: what its allow-list offers, the gate that decides what may
  // be installed, and (in a development checkout) the official services on disk.
  // A Project has one too, for what may be installed into it: the same list and
  // the same gate, offering plugins and frontends (an app is a Project, not
  // something installed into one).
  const marketplace = (yield* integrationValue(createLocalMarketplace({
    options: serviceOptions?.marketplace,
    systemStore: input.systemStore,
    bundledNames: new Set(official.map((entry) => entry.service.name)),
    role: input.isProjectRuntime ? "project" : "platform",
    dataDirectory: input.dataDirectory,
    ...(input.projectsDirectory ? { projectsDirectory: input.projectsDirectory } : {}),
  })));
  const installerOptions = {
    directory: serviceDirectory,
    ...(serviceOptions ?? {}),
    ...(marketplace?.gate ? { acquisitionGate: marketplace.gate } : {}),
  };

  const packageInstaller = createLocalRuntimeServicePackageInstaller(installerOptions);

  return {
    ...(folderFrontends.size > 0
      ? {
          bundleStore: createPackageDirectoryBundleStore(
            folderFrontends,
            input.fileStorage
              ? createSharedBundleStore({ storage: input.fileStorage })
              : undefined,
          ),
        }
      : {}),
    serviceRegistry: {
      catalog: input.isProjectRuntime
        ? (marketplace?.catalog ?? []).filter((entry) => entry.service.kind !== "app")
        : [...official, ...(marketplace?.catalog ?? []), ...(serviceOptions?.catalog ?? [])],
      discovered,
      importer: createLocalRuntimeServiceImporter({
        directory: serviceDirectory,
        ...(serviceOptions ?? {}),
        managedDirectories: [
          productServiceDirectory,
          ...(marketplace?.managedDirectories ?? []),
          ...(serviceOptions?.managedDirectories ?? []),
        ],
      }),
      // Supplied per runtime rather than installed process-globally, so two
      // embedded runtimes cannot affect each other.
      manifestResolver: createLocalRuntimeServiceManifestResolver(),
    },
    servicePackages: packageInstaller,
    ...(marketplace ? { marketplace } : {}),
    ...(input.isProjectRuntime
      ? {}
      : {
          recipePackageDirectory: (name: string, version?: string) =>
            present(Effect.gen(function* () {
    return (marketplace?.localPackages.get(name) && (!version || JSON.parse(readFileSync(join(marketplace.localPackages.get(name)!, "package.json"), "utf8")).version === version) ? marketplace.localPackages.get(name) : undefined) ??
            discovered.find((entry) => entry.manifest?.name === name && (!version || entry.manifest?.version === version))?.packageDir ??
            (input.systemStore
              ? (yield* integrationValue(installedPackageDirectory(input.systemStore, name, version)))
              : undefined) ??
            // Offered by the allow-list but never installed: fetch exactly the locked version.
            (version && marketplace?.gate
              ? (yield* integrationValue(acquireRecipePackage(packageInstaller, name, version)))
              : undefined);
  })),
          ...(marketplace ? { recipeRuntimeTrusted: (name: string) => marketplace.runtimeTrusted(name) } : {}),
        }),
  };
}));
  }
