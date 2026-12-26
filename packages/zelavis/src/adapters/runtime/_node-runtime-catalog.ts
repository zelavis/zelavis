import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";
import { evaluate, integration, IntegrationFailure, unwrapFailure } from "../../core/runtime/effect-boundary.js";
import { isRecord } from "../../core/json-validation.js";
import { compareVersions, isExactVersion } from "../../updates.js";
import { ZelavisProjectValidationError } from "../../project.js";
import type { RuntimeRelease } from "../../core/runtime/handover.js";
import type { NodeRuntimeExecution } from "./_node-runtime-supervisor.js";
import { NODE_RUNTIME_PROTOCOL } from "../_node-runtime-protocol.js";
import { verifyNodeRuntimeArtifact } from "./_node-runtime-artifact.js";
import { fingerprintOf } from "../storage/_node-file-digest.js";

/**
 * The data layout of every release published before releases declared one: they all wrote format 2 (alpha.5 to
 * alpha.42), so an artifact without the field is read as that, not as unknown. A later release always declares its own.
 */
const FORMAT_OF_RELEASES_WITHOUT_A_DECLARATION = 2;
/** The layout of a Project that recorded no engine lock and whose data names none: installed releases that left the lock out wrote this. */
export const FORMAT_OF_UNLOCKED_PROJECTS = FORMAT_OF_RELEASES_WITHOUT_A_DECLARATION;
/** The last published release of each earlier layout. */
const LAST_RELEASE_OF_FORMAT: ReadonlyMap<number, string> = new Map([[2, "2.0.0-alpha.42"], [4, "2.0.0-alpha.44"]]);
const declaredDataFormat = (value: unknown): number => value === undefined ? FORMAT_OF_RELEASES_WITHOUT_A_DECLARATION : value as number;
const MAX_CATALOG_ENTRIES = 4096;
/** The first release with the handover protocol. An earlier one has no artifact to verify and runs no Project on its own. */
const FIRST_HANDOVER_RELEASE = "2.0.0-alpha.16";

type RuntimeAdvertisement = RuntimeRelease & { readonly nodeVersion: string; readonly dataFormat: number; readonly projectRole: boolean };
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
export function createNodeRuntimeCatalog(options: { readonly directory: string; readonly rootOwned: boolean; readonly requireProjectRole?: true }, remembered?: VerifiedRuntimeArtifacts) {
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
    const result = hit ?? (yield* verifyNodeRuntimeArtifact(yield* exactDirectory(version), expected, options.rootOwned));
    if (!hit) remembered?.set(key, result);
    if (options.requireProjectRole && result.projectRole !== true) {
      return yield* new IntegrationFailure(new Error(`Installed Zelavis ${version} does not support the direct native Project role.`));
    }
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
      return { version, digest: artifact.digest as string, nodeVersion: artifact.metadata.nodeVersion, dataFormat: declaredDataFormat(artifact.metadata.dataFormat), projectRole: artifact.metadata.projectRole === true };
    });
    const after = yield* integration(() => lstat(file, { bigint: true }));
    if (fingerprintOf(after) !== fingerprint) return yield* new IntegrationFailure(new Error("Runtime artifact manifest changed while it was read."));
    if (advertisements.size >= MAX_CATALOG_ENTRIES) advertisements.clear();
    advertisements.set(file, { fingerprint, value });
    return value;
  });
  /** Whether this is an installed release from before the handover protocol, which has no artifact to read. */
  const predatesHandover = Effect.fn("RuntimeCatalog.predatesHandover")(function* (version: string) {
    if (!isExactVersion(version) || compareVersions(version, FIRST_HANDOVER_RELEASE) >= 0) return false;
    const tree = yield* exactDirectory(version);
    return yield* integration(() => lstat(join(tree, "runtime-artifact.json"))).pipe(Effect.as(false),
      Effect.catchIf(error => { const cause = unwrapFailure(error); return isRecord(cause) && cause.code === "ENOENT"; }, () => Effect.succeed(true)));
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
      return yield* Effect.forEach(versions, version => Effect.result(entry(version)).pipe(Effect.map(result => {
        if (result._tag !== "Success") return { version, status: "unavailable" as const, error: result.failure.message };
        if (options.requireProjectRole && !result.success.projectRole) {
          return { version, status: "unavailable" as const, error: `Zelavis ${version} does not support the direct native Project role.` };
        }
        return { ...result.success, status: "available" as const };
      })), { concurrency: 4 });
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
    /** Whether the installed release runs direct native Projects, as its manifest declares it. Nothing is verified. */
    projectRole: Effect.fn("RuntimeCatalog.projectRole")(function* (version: string) {
      return !(yield* predatesHandover(version)) && (yield* entry(version)).projectRole;
    }),
    /**
     * What exports data in `format` of a Project that never recorded an engine lock. Releases before the handover
     * protocol, and package-manager copies of any release, ran every Project on the Platform's own engine, so the data
     * may be newer than `createdWith`: the newest installed release that wrote the same layout reads it. A release with an artifact is verified. An earlier one has none; its
     * tree is the installer's own, which ran this data until the update.
     */
    exporterForUnlocked: Effect.fn("RuntimeCatalog.exporterForUnlocked")(function* (createdWith: string, dataFormat: number): Effect.fn.Return<{ readonly version: string; readonly executable: string; readonly platform: string }, IntegrationFailure | ZelavisProjectValidationError> {
      const directories = yield* integration(() => readdir(directory, { withFileTypes: true }));
      const versions = directories.filter(value => value.isDirectory() && isExactVersion(value.name) && compareVersions(value.name, createdWith) >= 0)
        .map(value => value.name).sort((a, b) => compareVersions(b, a)).slice(0, MAX_CATALOG_ENTRIES);
      for (const version of versions) {
        if (!(yield* predatesHandover(version))) {
          const format = yield* Effect.result(catalog.dataFormat(version));
          if (format._tag === "Failure" || format.success !== dataFormat) continue;
          const execution = yield* catalog.resolve(yield* catalog.select(version), "project", {}, {});
          return { version, executable: execution.executable, platform: join(execution.cwd, "platform") };
        }
        if (dataFormat !== FORMAT_OF_UNLOCKED_PROJECTS) continue;
        const tree = yield* exactDirectory(version);
        const executable = join(tree, "runtime", "node", "bin", "node");
        for (const path of [tree, executable, join(tree, "platform", "dist", "db", "node-host.js")]) {
          const stats = yield* integration(() => lstat(path));
          if (stats.isSymbolicLink() || options.rootOwned && (stats.uid !== 0 || (stats.mode & 0o022) !== 0)) return yield* new IntegrationFailure(new Error(`Installed Zelavis ${version} is not an installer-owned release tree.`));
        }
        return { version, executable, platform: join(tree, "platform") };
      }
      const lastRelease = LAST_RELEASE_OF_FORMAT.get(dataFormat);
      return yield* Effect.fail(new ZelavisProjectValidationError(`No installed release from ${createdWith} on can read this Project's data.${lastRelease === undefined ? "" : ` Stage one, such as ${lastRelease}, with the installer and retry.`}`));
    }),
    select: Effect.fn("RuntimeCatalog.select")(function* (version: string) {
      const advertised = yield* entry(version);
      const selected = yield* verified(version, advertised);
      return selected.release;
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
