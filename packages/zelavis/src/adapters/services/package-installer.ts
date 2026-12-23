import { existsSync, renameSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Effect } from "effect";
import {
  parseServicePackageManifest,
  type ZelavisPackageManifest,
} from "../../core/service/manifest.js";
import { readFrontendManifest } from "../../core/service/frontend.js";
import { integrationValue, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import type {
  ZelavisServicePackageAcquireInput,
  ZelavisServicePackageInstaller,
  ZelavisServicePackageScaffoldInput,
} from "../../index.js";
import {
  parsePackageSourceRef,
  resolveServiceAcquisitionPolicy,
  ZELAVIS_DEFAULT_NPM_REGISTRY,
} from "../../platform/package-sources.js";
import {
  AcquisitionFailed,
  MaterializationFailed,
  SourceRefused,
  UnusablePackage,
} from "../../platform/service-lifecycle-errors.js";
import { ZelavisValidationError } from "../../platform/shared.js";
import { acquirePackage, type PackageEntry } from "./_package-acquisition.js";
import { readScaffoldOutput, resolveCreatePackageBin, runCreatePackage } from "./_package-scaffold.js";
import { unprovidedDependencies } from "./_service-resolution.js";
import type { LocalRuntimeServiceOptions } from "./local-service-options.js";
import { readServicePackageZip, resolveServicePackageEntry } from "./package-archive.js";

function resolvePackageFilePath(root: string, path: string): string {
  const resolved = resolve(root, path);
  const relativePath = relative(root, resolved);

  if (
    relativePath.startsWith("..") ||
    relativePath === "" ||
    resolve(relativePath) === relativePath
  ) {
    throw new Error(`Service package path "${path}" escapes the package root.`);
  }

  return resolved;
}

/**
 * Writes a package into its content-addressed home, or writes nothing.
 *
 * The temp directory is a scoped resource, so it is removed when the scope
 * closes however that happens — the previous code cleaned up in a `catch`,
 * which covered a throw but not an interruption.
 *
 * Losing the rename to `EEXIST` is success, not failure: another install
 * materialized the same digest first, and the same bytes are already there.
 */
const materializePackage = Effect.fn("materializePackage")(function* (
  serviceDirectory: string,
  packageHash: string,
  entries: readonly PackageEntry[],
  reference: string,
) {
  const packageDirectory = join(serviceDirectory, "packages", packageHash);
  if (existsSync(packageDirectory)) return packageDirectory;

  const temporaryDirectory = yield* Effect.acquireRelease(
    Effect.sync(() => join(serviceDirectory, ".tmp", `${packageHash}-${randomUUID()}`)),
    (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
  );

  yield* Effect.tryPromise({
    try: () => present(Effect.gen(function* () {
      (yield* integrationValue(rm(temporaryDirectory, { recursive: true, force: true })));
      (yield* integrationValue(mkdir(temporaryDirectory, { recursive: true })));
      for (const entry of entries) {
        const filePath = resolvePackageFilePath(temporaryDirectory, entry.path);
        (yield* integrationValue(mkdir(dirname(filePath), { recursive: true })));
        (yield* integrationValue(writeFile(filePath, entry.body)));
      }
      (yield* integrationValue(mkdir(dirname(packageDirectory), { recursive: true })));
      renameSync(temporaryDirectory, packageDirectory);
    })),
    catch: (cause) => {
      const raced =
        typeof cause === "object" && cause !== null && "code" in cause
        && (cause as { code?: unknown }).code === "EEXIST";
      return raced
        ? undefined
        : new MaterializationFailed({ reference, cause });
    },
  }).pipe(
    // `undefined` is the raced case: another install won, which is a success.
    Effect.catch((failure) => (failure ? Effect.fail(failure) : Effect.void)),
  );

  return packageDirectory;
});

/**
 * Removes what the registry no longer points at from a services folder.
 *
 * An installed package lives in `packages/<digest>`, so each update leaves the
 * previous version behind and an uninstall leaves the package. Done once, at
 * start, because nothing is loaded then: a folder deleted under a running
 * service would break a lazy import it makes later. `.tmp` holds installs that
 * were interrupted. Anything that cannot be read as a registry is left alone.
 */
export function pruneServicePackages(options: {
  readonly directory: string;
  readonly referencedSpecifiers: readonly string[];
}): Promise<{ readonly removed: readonly string[] }> {
    return present(Effect.gen(function* (): Effect.fn.Return<{ readonly removed: readonly string[] }, IntegrationFailure> {
  const root = resolve(options.directory);
  const packages = join(root, "packages");
  const referenced = new Set<string>();
  for (const specifier of options.referencedSpecifiers) {
    if (!isAbsolute(specifier)) continue;
    const relativePath = relative(packages, specifier);
    if (relativePath.startsWith("..") || isAbsolute(relativePath)) continue;
    const digest = relativePath.split(sep)[0];
    if (digest) referenced.add(digest);
  }

  const removed: string[] = [];
  if (existsSync(packages)) {
    for (const entry of (yield* integrationValue(readdir(packages, { withFileTypes: true })))) {
      if (!entry.isDirectory() || referenced.has(entry.name)) continue;
      (yield* integrationValue(rm(join(packages, entry.name), { recursive: true, force: true })));
      removed.push(join("packages", entry.name));
    }
  }
  const temporary = join(root, ".tmp");
  if (existsSync(temporary)) {
    (yield* integrationValue(rm(temporary, { recursive: true, force: true })));
    removed.push(".tmp");
  }
  return { removed };
}));
  }

export function createLocalRuntimeServicePackageInstaller(
  options: LocalRuntimeServiceOptions = {},
): ZelavisServicePackageInstaller {
  const serviceDirectory = resolve(options.directory ?? ".zelavis/services");
  const acquisitionPolicy = resolveServiceAcquisitionPolicy({
    sources: options.sources,
    defaultRegistry: options.defaultRegistry,
    marketplaceGate: Boolean(options.acquisitionGate),
  });


  /**
   * Fetches a package under the source policy and writes it down.
   *
   * The policy's refusals and the network's failures are different answers:
   * a refused source is this installation's configuration and will refuse
   * again, while a failed fetch may well work on a retry. They arrived as one
   * thrown Error and became one 400.
   */
  const acquire = Effect.fn("ServicePackageInstaller.acquire")(function* (
    input: ZelavisServicePackageAcquireInput,
  ) {
    const acquired = yield* Effect.tryPromise({
      try: () => present(Effect.gen(function* () {
        const gate = options.acquisitionGate;
        const ref = gate
          ? parsePackageSourceRef(input.reference, {
              defaultRegistry: options.defaultRegistry ?? ZELAVIS_DEFAULT_NPM_REGISTRY,
            })
          : undefined;
        // Before anything is fetched: the package and the exact version must
        // be on the list. A tag or a range is never a listed version.
        if (gate && ref?.kind === "npm") {
          (yield* integrationValue(gate.authorize({ name: ref.name, version: ref.version })));
        } else if (gate && ref && !options.sources?.archives && !options.sources?.git) {
          throw new ZelavisValidationError(
            "Only packages on the marketplace allow-list can be installed from a source reference.",
          );
        }
        const result = (yield* integrationValue(acquirePackage(input.reference, {
          policy: acquisitionPolicy,
          defaultRegistry: options.defaultRegistry,
        })));
        // After the bytes arrived: they must be the bytes that were vouched for.
        if (gate && ref?.kind === "npm") {
          const resolved = result.resolved.replace(/^npm:/, "");
          const at = resolved.lastIndexOf("@");
          (yield* integrationValue(gate.verifyAcquired({
            name: resolved.slice(0, at),
            version: resolved.slice(at + 1),
            integrity: result.integrity,
          })));
        }
        return result;
      })),
      // Validation is the policy talking: an unallowed registry, a range
      // where an exact version is required, a name that is not a name.
      catch: (cause) =>
        cause instanceof ZelavisValidationError ||
        (cause as { name?: string } | undefined)?.name === "AllowlistRefusal"
          ? new SourceRefused({ reference: input.reference, reason: (cause as Error).message })
          : new AcquisitionFailed({ reference: input.reference, cause }),
    });

    const entry = yield* Effect.try({
      try: () => resolveServicePackageEntry(acquired.entries),
      catch: (cause) =>
        new UnusablePackage({
          reference: input.reference,
          reason: cause instanceof Error ? cause.message : String(cause),
        }),
    });

    // A service carries what it needs: the Platform installs nobody's
    // dependencies, so one that lists some would fail to load, and it should
    // say why here, before anything is written down, not at import.
    yield* Effect.try({
      try: () => {
        const manifestEntry = acquired.entries.find((candidate) => candidate.path === "package.json");
        const missing = manifestEntry
          ? unprovidedDependencies(JSON.parse(new TextDecoder().decode(manifestEntry.body)))
          : [];
        if (missing.length > 0) {
          throw new Error(
            `${acquired.resolved} lists runtime dependencies the Platform does not install (${missing.join(", ")}). ` +
              "A service has to carry what it needs, bundled into its own files; only zelavis and effect come from the host.",
          );
        }
      },
      catch: (cause) =>
        new UnusablePackage({
          reference: input.reference,
          reason: cause instanceof Error ? cause.message : String(cause),
        }),
    });

    // Addressed by the verified digest rather than a hash of the bytes we
    // happened to receive: the digest is what the source committed to, and it
    // is what makes two installs of the same reference the same install.
    const packageDirectory = yield* materializePackage(
      serviceDirectory,
      createHash("sha256").update(acquired.integrity).digest("hex"),
      acquired.entries,
      input.reference,
    );

    return {
      specifier: join(packageDirectory, entry),
      resolved: acquired.resolved,
      integrity: acquired.integrity,
      message: `Installed ${acquired.resolved}.`,
    };
  });

  /**
   * Scaffolds a frontend by running a create package's bin.
   *
   * The create package is acquired through the same verified path as any
   * other install, so the source policy governs what can be run here. What
   * the run produces is then treated exactly like an uploaded package:
   * validated as a Zelavis frontend, materialized content-addressed, and
   * returned as a specifier the registry installs. A scaffold that did not
   * produce a frontend is refused rather than registered as something else.
   */
  const scaffold = Effect.fn("ServicePackageInstaller.scaffold")(function* (
    input: ZelavisServicePackageScaffoldInput,
  ) {
    const acquired = yield* Effect.tryPromise({
      try: () =>
        acquirePackage(input.reference, {
          policy: acquisitionPolicy,
          defaultRegistry: options.defaultRegistry,
        }),
      catch: (cause) =>
        cause instanceof ZelavisValidationError
          ? new SourceRefused({ reference: input.reference, reason: (cause as Error).message })
          : new AcquisitionFailed({ reference: input.reference, cause }),
    });

    const unusable = (reason: string) =>
      new UnusablePackage({ reference: input.reference, reason });

    const manifestEntry = acquired.entries.find((entry) => entry.path === "package.json");
    if (!manifestEntry) {
      return yield* unusable("A create package must include package.json.");
    }

    const binPath = yield* Effect.try({
      try: () => {
        const createManifest = parseServicePackageManifest(new TextDecoder().decode(manifestEntry.body));
        return resolveCreatePackageBin(createManifest, input.command);
      },
      catch: (cause) =>
        unusable(cause instanceof Error ? cause.message : String(cause)),
    });

    const createDirectory = yield* materializePackage(
      serviceDirectory,
      createHash("sha256").update(acquired.integrity).digest("hex"),
      acquired.entries,
      input.reference,
    );

    // Run-local, and removed whatever happens -- including an interruption,
    // which the previous `finally` did not cover. A half-finished scaffold is
    // not something a later run should find and reuse.
    const runDirectory = yield* Effect.acquireRelease(
      Effect.sync(() => join(serviceDirectory, ".scaffold", randomUUID())),
      (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
    );
    const outputDirectory = join(runDirectory, "out");

    const entries = yield* Effect.tryPromise({
      try: () => present(Effect.gen(function* () {
        (yield* integrationValue(mkdir(outputDirectory, { recursive: true })));
        (yield* integrationValue(runCreatePackage({
          packageDirectory: createDirectory,
          binPath,
          outputDirectory,
          runDirectory,
          args: input.args,
          ...(options.scaffoldTimeoutMs === undefined
            ? {}
            : { timeoutMs: options.scaffoldTimeoutMs }),
        })));
        return (yield* integrationValue(readScaffoldOutput(outputDirectory)));
      })),
      catch: (cause) =>
        unusable(cause instanceof Error ? cause.message : String(cause)),
    });

    const entry = yield* Effect.try({
      try: () => resolveScaffoldedFrontendEntry(entries),
      catch: (cause) =>
        unusable(cause instanceof Error ? cause.message : String(cause)),
    });

    const packageDirectory = yield* materializePackage(
      serviceDirectory,
      createHash("sha256")
        .update(
          entries
            .map(
              (item) =>
                `${item.path}:${createHash("sha256").update(item.body).digest("hex")}`,
            )
            .join("\n"),
        )
        .digest("hex"),
      entries,
      input.reference,
    );

    return {
      specifier: join(packageDirectory, entry),
      resolved: acquired.resolved,
      integrity: acquired.integrity,
      message: `Scaffolded a frontend with ${acquired.resolved}.`,
    };
  });

  return {
    install: Effect.fn("ServicePackageInstaller.install")(function* (input) {
      if (!input.fileName.toLowerCase().endsWith(".zip")) {
        return yield* new UnusablePackage({
          reference: input.fileName,
          reason: "Service package uploads must be ZIP archives.",
        });
      }

      // Reading the archive and finding its entry point are the caller's
      // problem with the file they sent, not ours with the disk.
      const { entries, entry } = yield* Effect.try({
        try: () => {
          const read = readServicePackageZip(input.body);
          return { entries: read, entry: resolveServicePackageEntry(read) };
        },
        catch: (cause) =>
          new UnusablePackage({
            reference: input.fileName,
            reason: cause instanceof Error ? cause.message : String(cause),
          }),
      });

      const packageDirectory = yield* materializePackage(
        serviceDirectory,
        createHash("sha256").update(input.body).digest("hex"),
        entries,
        input.fileName,
      );

      return {
        specifier: join(packageDirectory, entry),
        message: `Installed service package ${input.fileName}.`,
      };
    }),

    // Present only when sources are actually configured.
    //
    // Callers decide whether to offer installing from a source by whether this
    // exists, so it has to mean "this will work" rather than "this host has the
    // code for it". An installer that always exposed it would advertise a
    // capability that refuses every call.
    //
    // Scaffolding is gated on the same policy for the same reason: it begins
    // with the same verified acquisition, and a host that acquires nothing has
    // no create package to run.
    ...(acquisitionPolicy ? { acquire, scaffold } : {}),
  };
}

/**
 * Validates that a scaffold produced a Zelavis frontend and resolves its entry.
 *
 * The generic service check answers "is this a Zelavis package"; a scaffold
 * registered as a frontend has to also be one, or the Project it becomes runs
 * under a driver that does not match what was written.
 */
function resolveScaffoldedFrontendEntry(
  entries: readonly PackageEntry[],
): string {
  const manifestEntry = entries.find((entry) => entry.path === "package.json");
  if (!manifestEntry) {
    throw new Error(
      "The scaffold produced no package.json, so it is not an installable frontend.",
    );
  }

  let manifest: ZelavisPackageManifest;
  try {
    manifest = parseServicePackageManifest(new TextDecoder().decode(manifestEntry.body));
  } catch {
    throw new Error("The scaffold's package.json is not valid JSON.");
  }

  if (!readFrontendManifest(manifest)) {
    throw new Error(
      `The scaffold produced "${manifest.name ?? "an unnamed package"}", which does not declare "zelavis": { "kind": "frontend" }.`,
    );
  }

  return resolveServicePackageEntry(entries);
}
