import { randomUUID } from "node:crypto";
import { chmod, chown, copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { Deferred, Effect } from "effect";
import { isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, integration, integrationValue, IntegrationFailure, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { installationInstanceScope } from "../../core/runtime/installation-instance.js";
import { assertInstallationPath, readNativeInstallationReceiptProgram } from "../../core/runtime/installation-plan.js";
import type { RuntimeRelease } from "../../core/runtime/handover.js";
import type { ZelavisSystemStore } from "../../system-store.js";
import { isExactVersion } from "../../updates.js";
import { createNodeInstallHost } from "../installation/_install-host.js";
import { snapshotSqliteSystemStoreFile } from "../storage/_sqlite-system-store.js";
import { requestNodeRuntimeControl } from "./_node-runtime-control.js";

/** Replicated Platform state directories synced on live storage cutover.
 * Node-local paths (`agent/`, `projects/`, `runtime-agent/`, `runtime-engines/`,
 * sockets, handover journals, and lockfiles) are intentionally excluded.
 */
export const PLATFORM_PRE_SYNC_DIRS = ["services", "backups"] as const;
export const PLATFORM_REPLICATED_DIRS = [
  "identity-database",
  "services-database",
  "services",
  "backups",
  "enrollment-tls",
] as const;

const HA_INSTALLATION_ID_FILE = ".zelavis-ha-installation-id";
const INSTALLATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_CUTOVER_FILES = 65_536;
const SKIPPED_BASENAMES = new Set([
  ".platform.lock",
  ".platform-owner.json",
  "runtime-control.sock",
  "runtime-handover.json",
  "LOCK",
]);

export interface PlatformStateTransferResult {
  readonly sourceDirectory: string;
  readonly targetDirectory: string;
  readonly installationId: string;
  readonly systemRecordCount: number;
  readonly copiedFiles: number;
}

export interface PlatformHaCutoverResult {
  readonly dryRun: boolean;
  readonly previousDataDirectory: string;
  readonly targetDataDirectory: string;
  readonly installationId?: string;
  readonly release: RuntimeRelease;
  readonly generation: number;
}

const isMissingFile = (error: unknown): boolean => {
  const cause = unwrapFailure(error) as NodeJS.ErrnoException | undefined;
  return cause?.code === "ENOENT";
};

const flushDirectory = (path: string) => process.platform === "win32" ? Effect.void : Effect.acquireUseRelease(
  integration(() => open(path, "r")),
  (handle) => integration(() => handle.sync()),
  (handle) => integration(() => handle.close()).pipe(Effect.orDie),
);

const writeAtomicFile = Effect.fn("PlatformCutover.writeAtomicFile")(function* (
  path: string,
  content: string,
  mode = 0o600,
  owner?: { readonly uid: number; readonly gid: number },
): Effect.fn.Return<void, TaggedFailure> {
  const temporary = `${path}.${randomUUID()}`;
  yield* Effect.gen(function* () {
    yield* Effect.acquireUseRelease(
      integration(() => open(temporary, "wx", mode)),
      (handle) => Effect.gen(function* () {
        yield* integration(() => handle.writeFile(content, "utf8"));
        yield* integration(() => handle.sync());
      }),
      (handle) => integration(() => handle.close()).pipe(Effect.orDie),
    );
    if (process.platform !== "win32") {
      yield* integration(() => chmod(temporary, mode));
      if (owner && process.getuid?.() === 0 && owner.uid !== 0) {
        yield* integration(() => chown(temporary, owner.uid, owner.gid));
      }
    }
    yield* integration(() => rename(temporary, path));
    yield* flushDirectory(dirname(path));
  }).pipe(Effect.ensuring(integration(() => rm(temporary, { force: true })).pipe(Effect.orDie)));
});

const alignModeAndOwner = (
  path: string,
  mode: number,
  owner?: { readonly uid: number; readonly gid: number },
): Effect.Effect<void, TaggedFailure> => Effect.gen(function* () {
  if (process.platform === "win32") return;
  yield* integration(() => chmod(path, mode));
  if (owner && process.getuid?.() === 0 && owner.uid !== 0) {
    yield* integration(() => chown(path, owner.uid, owner.gid));
  }
});

const readOptionalInstallationId = (directory: string): Effect.Effect<string | undefined, TaggedFailure> =>
  integration(() => readFile(join(directory, HA_INSTALLATION_ID_FILE), "utf8")).pipe(
    Effect.map((raw) => raw.trim() || undefined),
    Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
  );

/**
 * Validates that source and target are distinct, non-nested, real directories
 * and that the target holds no conflicting installation identity.
 */
export const validateCutoverTarget = Effect.fn("PlatformCutover.validateTarget")(function* (
  sourceDirectory: string,
  targetDirectory: string,
  installationId?: string,
): Effect.fn.Return<{ readonly source: string; readonly target: string; readonly installationId: string }, TaggedFailure> {
  yield* evaluate(() => {
    if (!isAbsolute(sourceDirectory) || !isAbsolute(targetDirectory)) {
      throw new Error("Live Platform cutover requires absolute source and target directories.");
    }
    if (installationId !== undefined && !INSTALLATION_ID_PATTERN.test(installationId)) {
      throw new Error("HA installation ID must be 1-128 ASCII characters ([A-Za-z0-9._:-]).");
    }
  });
  const sourceStat = yield* integration(() => lstat(sourceDirectory));
  const targetStat = yield* integration(() => lstat(targetDirectory));
  yield* evaluate(() => {
    if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
      throw new Error("Source Platform data directory must be a regular directory.");
    }
    if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
      throw new Error("Target HA Platform directory must be an existing regular directory, not a symlink.");
    }
  });
  const source = yield* integration(() => realpath(sourceDirectory));
  const target = yield* integration(() => realpath(targetDirectory));
  yield* evaluate(() => {
    const relTarget = relative(source, target);
    const relSource = relative(target, source);
    if (source === target || (relTarget !== "" && !relTarget.startsWith("..") && !isAbsolute(relTarget)) ||
        (relSource !== "" && !relSource.startsWith("..") && !isAbsolute(relSource))) {
      throw new Error("Target HA Platform directory must be distinct from and not nested with the source directory.");
    }
  });
  const sourceId = yield* readOptionalInstallationId(source);
  const targetId = yield* readOptionalInstallationId(target);
  const resolvedId = yield* evaluate(() => {
    const chosen = installationId ?? sourceId ?? targetId ?? randomUUID();
    if (!INSTALLATION_ID_PATTERN.test(chosen)) {
      throw new Error("Existing HA installation ID marker has an invalid format.");
    }
    if (sourceId && targetId && sourceId !== targetId) {
      throw new Error(`Target directory belongs to a different HA installation (${targetId} !== ${sourceId}).`);
    }
    if (installationId && targetId && targetId !== installationId) {
      throw new Error(`Target directory installation ID (${targetId}) differs from requested --installation-id (${installationId}).`);
    }
    return chosen;
  });
  return { source, target, installationId: resolvedId };
});

const copyDirectoryTree = Effect.fn("PlatformCutover.copyDirectoryTree")(function* (
  sourceRoot: string,
  targetRoot: string,
  owner: { readonly uid: number; readonly gid: number } | undefined,
  counter: { count: number },
): Effect.fn.Return<void, TaggedFailure> {
  const sourceStat = yield* integration(() => lstat(sourceRoot)).pipe(
    Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
  );
  if (!sourceStat) return;
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    return yield* new IntegrationFailure(new Error(`Expected directory at ${sourceRoot}.`));
  }
  yield* integration(() => mkdir(targetRoot, { recursive: true, mode: 0o700 }));
  yield* alignModeAndOwner(targetRoot, 0o700, owner);

  const stack: Array<{ readonly from: string; readonly to: string }> = [{ from: sourceRoot, to: targetRoot }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = yield* integration(() => readdir(current.from, { withFileTypes: true }));
    for (const entry of entries) {
      if (SKIPPED_BASENAMES.has(entry.name)) continue;
      if (entry.name.endsWith("-wal") || entry.name.endsWith("-shm")) continue;
      const fromPath = join(current.from, entry.name);
      const toPath = join(current.to, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        yield* integration(() => mkdir(toPath, { recursive: true, mode: 0o700 }));
        yield* alignModeAndOwner(toPath, 0o700, owner);
        stack.push({ from: fromPath, to: toPath });
      } else if (entry.isFile()) {
        counter.count += 1;
        if (counter.count > MAX_CUTOVER_FILES) {
          return yield* new IntegrationFailure(new Error(`Cutover exceeded bounded file limit (${MAX_CUTOVER_FILES}).`));
        }
        const staged = `${toPath}.cutover-${randomUUID()}`;
        yield* Effect.gen(function* () {
          yield* integration(() => copyFile(fromPath, staged));
          const fileStat = yield* integration(() => stat(fromPath));
          yield* alignModeAndOwner(staged, fileStat.mode & 0o777, owner);
          yield* integration(() => rename(staged, toPath));
        }).pipe(Effect.ensuring(integration(() => rm(staged, { force: true })).pipe(Effect.orDie)));
      }
    }
  }
});

const resolveStateOwner = (sourceDirectory: string): Effect.Effect<{ readonly uid: number; readonly gid: number } | undefined, TaggedFailure> =>
  Effect.gen(function* () {
    const sqliteStat = yield* integration(() => stat(join(sourceDirectory, "system", "zelavis.sqlite"))).pipe(
      Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
    );
    const chosen = sqliteStat ?? (yield* integration(() => stat(sourceDirectory)));
    return { uid: chosen.uid, gid: chosen.gid };
  });

/**
 * Stage 1 (online pre-sync): copies cold bulk directories (`services/`, `backups/`)
 * while the standalone Platform keeps serving normally, minimizing the paused cutover window.
 */
export const preSyncPlatformState = Effect.fn("PlatformCutover.preSync")(function* (options: {
  readonly sourceDirectory: string;
  readonly targetDirectory: string;
  readonly installationId?: string;
}): Effect.fn.Return<{ readonly copiedFiles: number; readonly installationId: string }, TaggedFailure> {
  const { source, target, installationId } = yield* validateCutoverTarget(
    options.sourceDirectory,
    options.targetDirectory,
    options.installationId,
  );
  const owner = yield* resolveStateOwner(source);
  const counter = { count: 0 };
  for (const dir of PLATFORM_PRE_SYNC_DIRS) {
    yield* copyDirectoryTree(join(source, dir), join(target, dir), owner, counter);
  }
  return { copiedFiles: counter.count, installationId };
});

export interface PlatformSystemStoreTransferDriver {
  /** Transfers the Platform System Store from `sourceDirectory` into `targetDirectory`, returning the verified record count. */
  readonly transfer: (options: {
    readonly sourceDirectory: string;
    readonly targetDirectory: string;
    readonly owner?: { readonly uid: number; readonly gid: number };
  }) => Effect.Effect<number, TaggedFailure>;
}

/**
 * Default System Store transfer driver for the local SQLite System Store:
 * delegates to `snapshotSqliteSystemStoreFile` (`VACUUM INTO`, `PRAGMA quick_check`,
 * and exact record-count parity), then aligns ownership and flushes the directory.
 */
export const sqliteSystemStoreTransferDriver: PlatformSystemStoreTransferDriver = {
  transfer: Effect.fn("PlatformCutover.copySqliteSystemStore")(function* (options) {
    const sourceFile = join(options.sourceDirectory, "system", "zelavis.sqlite");
    const targetSystemDir = join(options.targetDirectory, "system");
    const targetFile = join(targetSystemDir, "zelavis.sqlite");
    yield* integration(() => mkdir(targetSystemDir, { recursive: true, mode: 0o700 }));
    yield* alignModeAndOwner(targetSystemDir, 0o700, options.owner);
    const { recordCount } = yield* snapshotSqliteSystemStoreFile(sourceFile, targetFile);
    yield* alignModeAndOwner(targetFile, 0o600, options.owner);
    yield* flushDirectory(targetSystemDir);
    return recordCount;
  }),
};

/**
 * Storage-engine-agnostic System Store transfer driver built purely on the
 * `ZelavisSystemStore` logical contract (`namespaces()`, `page()`, `set()`).
 * Any future non-SQLite persistent System Store plugs into live HA cutover
 * through this driver without changing the cutover orchestrator.
 */
export const createLogicalSystemStoreTransferDriver = (options: {
  readonly openSource: (sourceDirectory: string) => Effect.Effect<ZelavisSystemStore, TaggedFailure>;
  readonly openTarget: (targetDirectory: string) => Effect.Effect<ZelavisSystemStore, TaggedFailure>;
}): PlatformSystemStoreTransferDriver => ({
  transfer: Effect.fn("PlatformCutover.copyLogicalSystemStore")(function* (transferOptions) {
    return yield* Effect.acquireUseRelease(
      options.openSource(transferOptions.sourceDirectory),
      (source) => Effect.acquireUseRelease(
        options.openTarget(transferOptions.targetDirectory),
        (target) => Effect.gen(function* () {
          const sourceNamespaces = yield* integrationValue(source.namespaces());
          let expectedTotal = 0;
          let copiedTotal = 0;
          for (const ns of sourceNamespaces) {
            expectedTotal += ns.recordCount;
            let after: string | undefined;
            for (;;) {
              const page = yield* integrationValue(source.page(ns.namespace, {
                limit: 200,
                ...(after === undefined ? {} : { after }),
              }));
              for (const record of page.records) {
                yield* integrationValue(target.set(record.namespace, record.key, record.value));
                copiedTotal += 1;
              }
              if (page.next === undefined) break;
              after = page.next;
            }
          }
          const targetNamespaces = yield* integrationValue(target.namespaces());
          const verifiedTotal = targetNamespaces.reduce((sum, ns) => sum + ns.recordCount, 0);
          if (copiedTotal !== expectedTotal || verifiedTotal !== expectedTotal) {
            return yield* new IntegrationFailure(
              new Error(`Cutover target System Store record count mismatch (copied ${copiedTotal}, verified ${verifiedTotal}, expected ${expectedTotal}).`),
            );
          }
          return verifiedTotal;
        }),
        (target) => integration(() => target.close?.()).pipe(Effect.orDie),
      ),
      (source) => integration(() => source.close?.()).pipe(Effect.orDie),
    );
  }),
});

/**
 * Stage 2 (atomic delta transfer): invoked inside `createRuntimeHandover`'s `beforeActivate`
 * hook while HTTP admission is paused and the outgoing Platform engine has released all stores.
 * Leaves `sourceDirectory` untouched so rollback is always lossless.
 */
export const transferPlatformState = Effect.fn("PlatformCutover.transfer")(function* (options: {
  readonly sourceDirectory: string;
  readonly targetDirectory: string;
  readonly installationId?: string;
  readonly systemStoreDriver?: PlatformSystemStoreTransferDriver;
}): Effect.fn.Return<PlatformStateTransferResult, TaggedFailure> {
  const { source, target, installationId } = yield* validateCutoverTarget(
    options.sourceDirectory,
    options.targetDirectory,
    options.installationId,
  );
  const owner = yield* resolveStateOwner(source);
  const systemStoreDriver = options.systemStoreDriver ?? sqliteSystemStoreTransferDriver;
  const systemRecordCount = yield* systemStoreDriver.transfer({
    sourceDirectory: source,
    targetDirectory: target,
    owner,
  });
  const counter = { count: 1 };
  for (const dir of PLATFORM_REPLICATED_DIRS) {
    yield* copyDirectoryTree(join(source, dir), join(target, dir), owner, counter);
  }
  const custodySource = join(source, "runtime-custody.json");
  const custodyExists = yield* integration(() => lstat(custodySource)).pipe(
    Effect.map((s) => s.isFile() && !s.isSymbolicLink()),
    Effect.catchIf(isMissingFile, () => Effect.succeed(false)),
  );
  if (custodyExists) {
    const raw = yield* integration(() => readFile(custodySource, "utf8"));
    yield* writeAtomicFile(join(target, "runtime-custody.json"), raw, 0o600, owner);
    counter.count += 1;
  }
  yield* writeAtomicFile(join(target, HA_INSTALLATION_ID_FILE), `${installationId}\n`, 0o600, owner);
  return {
    sourceDirectory: source,
    targetDirectory: target,
    installationId,
    systemRecordCount,
    copiedFiles: counter.count,
  };
});

function updateEnvLine(content: string, key: string, value: string): string {
  const lines = content.split(/\r?\n/);
  let replaced = false;
  const next = lines.map((line) => {
    if (line.startsWith(`${key}=`)) {
      replaced = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!replaced) {
    while (next.length > 0 && next[next.length - 1] === "") next.pop();
    next.push(`${key}=${value}`, "");
  }
  return next.join("\n");
}

/**
 * Host-local live `2 -> 3` Platform state cutover driver.
 *
 * Pre-syncs cold directories online while the Platform keeps serving, then triggers
 * a single-handover live storage cutover over `runtime-control.sock` and commits the
 * updated root inventory (`installation.json`, `runtime.json`, `zelavis.env`) under
 * the same nonce-bound acknowledgement protocol used by live release updates.
 */
export const cutoverNodeInstallationPlatformState = Effect.fn("PlatformCutover.run")(function* (options: {
  readonly prefix: string;
  readonly instance: string;
  readonly targetDirectory: string;
  readonly installationId?: string;
  readonly dryRun?: boolean;
}): Effect.fn.Return<PlatformHaCutoverResult, TaggedFailure> {
  const scope = installationInstanceScope(options.prefix, options.instance);
  yield* evaluate(() => {
    assertInstallationPath(options.prefix, "HA cutover prefix");
    assertInstallationPath(options.targetDirectory, "HA cutover target");
  });
  const found = yield* readNativeInstallationReceiptProgram(createNodeInstallHost(), options.prefix, options.instance);
  const receipt = yield* evaluate(() => {
    if (!found || found.prefix !== options.prefix || found.instance !== options.instance || !isExactVersion(found.version)) {
      throw new Error("HA cutover disagrees with the installation receipt.");
    }
    if (found.mode === "system" && process.getuid?.() !== 0) {
      throw new Error("System installation HA cutover must run as root.");
    }
    return found;
  });
  const runtimeSource = yield* integration(() => readFile(scope.runtime, "utf8"));
  const runtime = yield* evaluate(() => {
    const value = parseJson(runtimeSource, isRecord, "Public runtime descriptor");
    if (value.schemaVersion !== 1 || value.version !== receipt.version || value.prefix !== options.prefix ||
        value.instance !== options.instance || value.dataDirectory !== receipt.dataDirectory) {
      throw new Error("Public runtime descriptor disagrees with root inventory.");
    }
    return value;
  });
  const endpoint = join(receipt.dataDirectory, "runtime-control.sock");
  const before = yield* requestNodeRuntimeControl(endpoint, { action: "status" });
  const beforeRelease = yield* evaluate(() => {
    if (before.ready !== true || before.requiresRecovery || !isRecord(before.release) ||
        typeof before.release.version !== "string" || typeof before.release.digest !== "string" ||
        before.release.version !== receipt.version) {
      throw new Error("Platform host is not ready or disagrees with installer inventory.");
    }
    return { version: before.release.version, digest: before.release.digest } as RuntimeRelease;
  });
  const currentDataDirectory = typeof before.dataDirectory === "string" ? before.dataDirectory : receipt.dataDirectory;
  const validated = yield* validateCutoverTarget(currentDataDirectory, options.targetDirectory, options.installationId);

  if (options.dryRun === true) {
    return {
      dryRun: true,
      previousDataDirectory: validated.source,
      targetDataDirectory: validated.target,
      installationId: validated.installationId,
      release: beforeRelease,
      generation: typeof before.generation === "number" ? before.generation : 0,
    };
  }

  // Stage 1: pre-sync bulk directories while traffic continues uninterrupted.
  yield* preSyncPlatformState({
    sourceDirectory: validated.source,
    targetDirectory: validated.target,
    installationId: validated.installationId,
  });

  // Stage 2 + 3: live handover over runtime-control.sock with nonce-bound inventory commit.
  const completed = Deferred.makeUnsafe<Readonly<Record<string, unknown>>, TaggedFailure>();
  const result = yield* Effect.scoped(Effect.gen(function* () {
    yield* Effect.forkChild(requestNodeRuntimeControl(endpoint, {
      action: "cutover",
      targetDirectory: validated.target,
      installationId: validated.installationId,
      commit: true,
    }).pipe(
      Effect.onExit((exit) => Deferred.done(completed, exit).pipe(Effect.asVoid)),
      Effect.ignore,
    ));
    const acknowledged = new Set<string>();
    for (;;) {
      if (yield* Deferred.isDone(completed)) {
        return yield* Deferred.await(completed);
      }
      const status = yield* requestNodeRuntimeControl(endpoint, { action: "status" });
      const pending = status.pendingCommit as { nonce: string; release: RuntimeRelease; generation: number; targetDataDirectory?: string } | undefined;
      if (pending && !acknowledged.has(pending.nonce)) {
        const committed = yield* Effect.result(Effect.gen(function* () {
          yield* evaluate(() => {
            if (typeof pending.nonce !== "string" || !Number.isSafeInteger(pending.generation) ||
                pending.release?.version !== receipt.version || pending.targetDataDirectory !== validated.target) {
              throw new Error("Pending HA cutover commit does not match the requested target directory.");
            }
          });
          yield* writeAtomicFile(scope.receipt, `${JSON.stringify({ ...receipt, dataDirectory: validated.target }, null, 2)}\n`, 0o600);
          yield* writeAtomicFile(scope.runtime, `${JSON.stringify({ ...runtime, dataDirectory: validated.target }, null, 2)}\n`, receipt.mode === "system" ? 0o644 : 0o600);
          const envPath = join(receipt.configDirectory, "zelavis.env");
          const envContent = yield* integration(() => readFile(envPath, "utf8")).pipe(
            Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
          );
          if (envContent !== undefined) {
            let nextEnv = updateEnvLine(envContent, "ZELAVIS_DATA_DIR", validated.target);
            // Keep the node-local Project Agent socket pinned outside the replicated volume.
            if (!/^ZELAVIS_AGENT_ENDPOINT=/m.test(nextEnv)) {
              nextEnv = updateEnvLine(nextEnv, "ZELAVIS_AGENT_ENDPOINT", join(validated.source, "agent"));
            }
            yield* writeAtomicFile(envPath, nextEnv, 0o600);
          }
        }));
        yield* requestNodeRuntimeControl(endpoint, {
          action: "commit",
          nonce: pending.nonce,
          version: pending.release.version,
          generation: pending.generation,
          accepted: committed._tag === "Success",
        });
        acknowledged.add(pending.nonce);
      }
      yield* Effect.sleep(20);
    }
  })).pipe(Effect.timeoutOrElse({
    duration: 150_000,
    orElse: () => Effect.fail(new IntegrationFailure(new Error("Platform HA storage cutover did not complete within its bounded handover window."))),
  }));

  const finalGeneration = typeof result.generation === "number" ? result.generation : (typeof before.generation === "number" ? before.generation + 1 : 1);
  return {
    dryRun: false,
    previousDataDirectory: validated.source,
    targetDataDirectory: validated.target,
    installationId: validated.installationId,
    release: beforeRelease,
    generation: finalGeneration,
  };
});
