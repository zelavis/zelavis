import { Effect, Semaphore } from "effect";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readBoundedBody } from "../../core/bounded-stream.js";
import { evaluate, integration, IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { readTarGzEntries, stripPackagePrefix, verifyIntegrity } from "../services/_package-acquisition.js";
import { ROCKSDB_PACKAGE, ROCKSDB_PACKAGES, ROCKSDB_PREBUILDS, ROCKSDB_VERSION } from "./_rocksdb-pins.js";

const REGISTRY = "https://registry.npmjs.org";
const MAX_TARBALL_BYTES = 32 * 1024 * 1024;
export const ROCKSDB_INSTALL_TIMEOUT_MS = 60_000;

export function rocksdbTarget(
  platform: string = process.platform,
  arch: string = process.arch,
  libc?: "glibc" | "musl",
): string | undefined {
  if (arch !== "arm64" && arch !== "x64") return undefined;
  const target = platform === "linux" ? `${platform}-${arch}-${libc ?? "glibc"}` : `${platform}-${arch}`;
  return Object.hasOwn(ROCKSDB_PREBUILDS, target) ? target : undefined;
}

const localTarget = (): string | undefined => {
  if (process.platform !== "linux") return rocksdbTarget();
  const report = process.report.getReport();
  if ("header" in report && report.header && typeof report.header === "object" &&
      "glibcVersionRuntime" in report.header && typeof report.header.glibcVersionRuntime === "string") {
    return rocksdbTarget("linux", process.arch, "glibc");
  }
  if ("sharedObjects" in report && Array.isArray(report.sharedObjects) &&
      report.sharedObjects.some((path: unknown) => typeof path === "string" && /\b(?:ld-musl-|libc\.musl-)/.test(path))) {
    return rocksdbTarget("linux", process.arch, "musl");
  }
  return undefined;
};

interface PinnedPackage {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

const packageArchive = (pin: PinnedPackage) =>
  `${REGISTRY}/${pin.name}/-/${pin.name.split("/").at(-1)}-${pin.version}.tgz`;

const installed = (directory: string): boolean => {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat === undefined) return false;
  if (!stat.isDirectory()) throw new Error("RocksDB package cache is not a directory.");
  return true;
};

/** Installs only the fixed package tree for this Agent, with no npm lifecycle or compiler. */
export function createAgentRocksdbInstaller(directory: string, fetchArchive: typeof fetch = fetch) {
  const target = localTarget();
  const permit = Semaphore.makeUnsafe(1);
  const moduleUrl = permit.withPermit(Effect.gen(function* () {
    const integrity = target === undefined ? undefined : ROCKSDB_PREBUILDS[target];
    if (integrity === undefined) return yield* new IntegrationFailure(new Error("No RocksDB prebuild for this Agent."));
    const native = { name: `${ROCKSDB_PACKAGE}-${target}`, version: ROCKSDB_VERSION, integrity };
    const pins = [...ROCKSDB_PACKAGES, native];
    const digest = createHash("sha256").update(JSON.stringify(pins)).digest("hex");
    const destination = join(directory, digest);
    const module = pathToFileURL(join(destination, "node_modules", ROCKSDB_PACKAGE, "dist", "index.mjs"));
    if (yield* evaluate(() => installed(destination))) return module;

    yield* integration(() => mkdir(directory, { recursive: true, mode: 0o700 }));
    yield* Effect.acquireUseRelease(
      integration(() => mkdtemp(join(directory, ".install-"))),
      (staging) => Effect.gen(function* () {
        const deadline = AbortSignal.timeout(ROCKSDB_INSTALL_TIMEOUT_MS);
        for (const pin of pins) {
          const label = `${pin.name}@${pin.version}`;
          const response = yield* integration((signal) => fetchArchive(packageArchive(pin), {
            redirect: "error", signal: AbortSignal.any([signal, deadline]),
          }), { interruptible: true });
          if (!response.ok) {
            yield* integration(() => response.body?.cancel());
            return yield* new IntegrationFailure(new Error(`RocksDB package ${label} returned HTTP ${response.status}.`));
          }
          const archive = yield* readBoundedBody(response, MAX_TARBALL_BYTES, label);
          const entries = yield* evaluate(() => {
            verifyIntegrity(archive, pin.integrity);
            return stripPackagePrefix(readTarGzEntries(archive));
          });
          const packageDirectory = join(staging, "node_modules", pin.name);
          yield* Effect.forEach(entries, (entry) => Effect.gen(function* () {
            const file = join(packageDirectory, entry.path);
            yield* integration(() => mkdir(dirname(file), { recursive: true, mode: 0o700 }));
            yield* integration(() => writeFile(file, entry.body, { flag: "wx", mode: 0o600, flush: true }));
          }), { concurrency: 4, discard: true });
        }
        // Another Agent process can finish the same immutable installation first.
        yield* integration(() => rename(staging, destination)).pipe(Effect.catch((failure) =>
          Effect.flatMap(evaluate(() => installed(destination)), (exists) => exists ? Effect.void : Effect.fail(failure))));
      }),
      (staging) => integration(() => rm(staging, { recursive: true, force: true })).pipe(
        Effect.catch(error => Effect.logWarning("Could not remove the RocksDB package staging directory", error.message))),
    );
    return module;
  })).pipe(Effect.mapError((cause) => cause instanceof IntegrationFailure ? cause : new IntegrationFailure(cause)));
  return { supported: target !== undefined, moduleUrl };
}
