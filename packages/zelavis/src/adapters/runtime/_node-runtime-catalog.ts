import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";
import { evaluate, integration, IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { compareVersions, isExactVersion } from "../../updates.js";
import type { RuntimeRelease } from "../../core/runtime/handover.js";
import type { NodeRuntimeExecution } from "./_node-runtime-supervisor.js";
import { NODE_RUNTIME_PROTOCOL } from "../_node-runtime-protocol.js";
import { validatePluginPackageManifest } from "../../core/service/manifest.js";
import type { ZelavisProjectRecipeLock } from "../../project.js";
import { normalizeProjectIsolationIntent } from "../../project-isolation.js";
import { verifyNodeRuntimeArtifact } from "./_node-runtime-artifact.js";
import { fingerprintOf } from "../storage/_node-file-digest.js";

/**
 * The data layout of every release published before releases declared one: they all wrote format 2 (alpha.5 to
 * alpha.42), so an artifact without the field is read as that, not as unknown. A later release always declares its own.
 */
const FORMAT_OF_RELEASES_WITHOUT_A_DECLARATION = 2;
const declaredDataFormat = (value: unknown): number => value === undefined ? FORMAT_OF_RELEASES_WITHOUT_A_DECLARATION : value as number;
const MAX_CATALOG_ENTRIES = 4096;

type RuntimeAdvertisement = RuntimeRelease & { readonly nodeVersion: string; readonly dataFormat: number };
// Status requests can name the same multi-megabyte manifest for every managed Project.
// Keep its small decoded advertisement while its file identity matches. Selection still verifies the release.
const advertisements = new Map<string, { readonly fingerprint: string; readonly value: RuntimeAdvertisement }>();

/** The installation's already acquired immutable releases. Acquisition and
 * permission to install host code remain with the existing installer/updater;
 * selecting a Project version never runs npm, sudo, or an arbitrary executable.
 */
export type VerifiedRuntimeArtifacts = Map<string, Effect.Success<ReturnType<typeof verifyNodeRuntimeArtifact>>>;

/**
 * Pass `remembered` for one operation (a start, a migration) that names the same immutable release more than once: a
 * release whose every byte was just verified is not hashed again by that operation. Never keep one beyond the
 * operation; the next operation verifies the release again (see `verifyNodeRuntimeArtifact` for what that re-reads).
 */
export function createNodeRuntimeCatalog(options: { readonly directory: string; readonly rootOwned: boolean }, remembered?: VerifiedRuntimeArtifacts) {
  const directory = resolve(options.directory);
  const exactDirectory = Effect.fn("RuntimeCatalog.exactDirectory")(function* (version: string) {
    yield* evaluate(() => { if (!isExactVersion(version)) throw new Error("Runtime engine selection requires an exact version."); });
    const root = yield* integration(() => realpath(directory));
    const tree = yield* integration(() => realpath(join(root, version)));
    if (tree !== join(root, version) || !tree.startsWith(`${root}${sep}`)) return yield* new IntegrationFailure(new Error("Runtime engine selection must name an immutable release directory, never a link or external path."));
    return tree;
  });
  const verified = Effect.fn("RuntimeCatalog.verified")(function* (version: string, expected: { readonly version: string; readonly digest: string }) {
    const key = `${version}\u0000${expected.digest}`;
    const hit = remembered?.get(key);
    if (hit) return hit;
    const result = yield* verifyNodeRuntimeArtifact(yield* exactDirectory(version), expected, options.rootOwned);
    remembered?.set(key, result);
    return result;
  });
  const entry = Effect.fn("RuntimeCatalog.entry")(function* (version: string) {
    const tree = yield* exactDirectory(version);
    const file = join(tree, "runtime-artifact.json");
    const stats = yield* integration(() => lstat(file, { bigint: true }));
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 16n * 1024n * 1024n || options.rootOwned && (stats.uid !== 0n || (stats.mode & 0o022n) !== 0n)) return yield* new IntegrationFailure(new Error("Runtime engine catalog requires an installer-owned artifact manifest."));
    const fingerprint = fingerprintOf(stats);
    const cached = advertisements.get(file);
    if (cached?.fingerprint === fingerprint) return cached.value;
    const source = yield* integration(() => readFile(file, "utf8"));
    const value = yield* evaluate((): RuntimeAdvertisement => {
      const artifact = JSON.parse(source);
      if (artifact.version !== version || !/^sha256:[a-f0-9]{64}$/.test(artifact.digest) || artifact.metadata?.protocol !== NODE_RUNTIME_PROTOCOL || artifact.metadata.platform !== process.platform || artifact.metadata.architecture !== process.arch || typeof artifact.metadata.nodeVersion !== "string") throw new Error("Runtime engine does not declare this host's exact handover protocol.");
      return { version, digest: artifact.digest as string, nodeVersion: artifact.metadata.nodeVersion, dataFormat: declaredDataFormat(artifact.metadata.dataFormat) };
    });
    const after = yield* integration(() => lstat(file, { bigint: true }));
    if (fingerprintOf(after) !== fingerprint) return yield* new IntegrationFailure(new Error("Runtime artifact manifest changed while it was read."));
    if (advertisements.size >= MAX_CATALOG_ENTRIES) advertisements.clear();
    advertisements.set(file, { fingerprint, value });
    return value;
  });
  const catalog = {
    /** Advertised selections; nothing here is verified. `select` and `resolve` verify the release before it is used:
     * its whole inventory and links, and each file's digest, re-reading only files whose status changed since this
     * process hashed them (see `verifyNodeRuntimeArtifact`). Invalid releases remain visible so operator repair has an
     * explicit reason. */
    list: Effect.fn("RuntimeCatalog.list")(function* () {
      const directories = yield* integration(() => readdir(directory, { withFileTypes: true }));
      if (directories.length > MAX_CATALOG_ENTRIES) return yield* new IntegrationFailure(new Error("Runtime catalog exceeds its entry bound."));
      const versions = directories.filter(value => value.isDirectory() && isExactVersion(value.name)).map(value => value.name).sort((a, b) => compareVersions(b, a));
      return yield* Effect.forEach(versions, version => Effect.result(entry(version)).pipe(Effect.map(result => result._tag === "Success"
        ? { ...result.success, status: "available" as const }
        : { version, status: "unavailable" as const, error: result.failure.message })), { concurrency: 4 });
    }),
    latest: Effect.fn("RuntimeCatalog.latest")(function* (): Effect.fn.Return<RuntimeRelease, IntegrationFailure> {
      const listed = yield* catalog.list();
      const latest = listed.find(entry => entry.status === "available");
      if (!latest) return yield* new IntegrationFailure(new Error("No qualified installed runtime engine is available."));
      return yield* catalog.select(latest.version);
    }),
    /** The data layout the installed release writes and opens; see `engineConvergence`. */
    dataFormat: Effect.fn("RuntimeCatalog.dataFormat")(function* (version: string) {
      return (yield* entry(version)).dataFormat;
    }),
    select: Effect.fn("RuntimeCatalog.select")(function* (version: string) {
      const advertised = yield* entry(version);
      const selected = yield* verified(version, advertised);
      return selected.release;
    }),
    app: Effect.fn("RuntimeCatalog.app")(function* (version: string): Effect.fn.Return<{ engine: RuntimeRelease; recipe: ZelavisProjectRecipeLock; packageDirectory: string }, IntegrationFailure> {
      const engine = yield* catalog.select(version);
      const packageDirectory = join(yield* exactDirectory(version), "platform", "services", "zelavis-app");
      const source = yield* integration(() => readFile(join(packageDirectory, "package.json"), "utf8"));
      const recipe = yield* evaluate((): ZelavisProjectRecipeLock => {
        const manifest = validatePluginPackageManifest(JSON.parse(source));
        const definition = manifest.zelavis?.project as { runtimeKinds?: readonly string[]; runtime?: unknown; isolation?: unknown } | undefined;
        if (manifest.name !== "@zelavis/app" || !isExactVersion(manifest.version) || manifest.zelavis?.kind !== "app" ||
          definition?.runtime !== undefined || definition?.runtimeKinds?.length !== 1 || definition.runtimeKinds[0] !== "native")
          throw new Error("Installed engine does not contain the official native App recipe.");
        const isolation = normalizeProjectIsolationIntent(definition.isolation);
        return { name: manifest.name, version: manifest.version, title: "Zelavis App", specifier: manifest.name,
          runtimeKinds: ["native"], ...(isolation ? { isolation } : {}) };
      });
      return { engine, recipe, packageDirectory };
    }),
    resolve: Effect.fn("RuntimeCatalog.resolve")(function* (selected: RuntimeRelease, role: "platform" | "project", configuration: Readonly<Record<string, unknown>>, environment: Readonly<Record<string, string>>): Effect.fn.Return<NodeRuntimeExecution, IntegrationFailure> {
      yield* evaluate(() => { if (role !== "platform" && role !== "project") throw new Error("Runtime engine role requires explicit Platform or Project authority."); });
      const checked = yield* verified(selected.version, selected);
      return { executable: join(checked.root, "runtime", "node", "bin", "node"),
        worker: join(checked.root, "platform", "dist", "adapters", "_node-runtime-worker.js"),
        module: join(checked.root, "platform", "dist", "adapters", `_node-${role}-engine.js`),
        cwd: checked.root, environment, configuration };
    }),
  };
  return catalog;
}
