import { copyFile, lstat, mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { integration, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { openNodeDatabase } from "../../db/node-host.js";
import { createLocalSqliteSystemStore } from "../storage/_sqlite-system-store.js";
import {
  isCloneExcludedSystemNamespace,
  isCloneExcludedTenant,
  sanitizeTenantBackupForClone,
  sanitizeWorkloadForClone,
  type NormalizedCloneMaskRule,
  type ZelavisProjectCloneSummary,
} from "../../platform/project-cloning.js";

const MAX_CLONE_MEDIA_FILES = 10_000;

export interface CloneNativeProjectDataInput {
  readonly sourceDataRoot: string;
  readonly targetDataRoot: string;
  readonly sourceProjectId: string;
  readonly targetProjectId: string;
  readonly includeMedia: boolean;
  readonly pauseWorkloads: boolean;
  readonly mask: readonly NormalizedCloneMaskRule[];
}

const pathExists = (path: string) =>
  integration(() => lstat(path)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const copyDirectoryFiles = Effect.fn("NodeProjectClone.copyMedia")(function* (
  sourceRoot: string,
  targetRoot: string,
): Effect.fn.Return<number, IntegrationFailure> {
  if (!(yield* pathExists(sourceRoot))) return 0;
  const stack: Array<{ readonly src: string; readonly dst: string }> = [{ src: sourceRoot, dst: targetRoot }];
  let copied = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = yield* integration(() => readdir(current.src, { withFileTypes: true }));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const srcPath = join(current.src, entry.name);
      const dstPath = join(current.dst, entry.name);
      if (entry.isDirectory()) {
        stack.push({ src: srcPath, dst: dstPath });
      } else if (entry.isFile()) {
        if (copied >= MAX_CLONE_MEDIA_FILES) {
          throw new Error(`Project clone media copy exceeded the ${MAX_CLONE_MEDIA_FILES} file limit.`);
        }
        yield* integration(() => mkdir(dirname(dstPath), { recursive: true, mode: 0o700 }));
        yield* integration(() => copyFile(srcPath, dstPath));
        copied += 1;
      }
    }
  }
  return copied;
});

/**
 * Clones a native Project's database shards, media files, and non-secret
 * runtime config into an isolated target Project data root over verified
 * `zelavis.db-backup.v1` export/restore.
 *
 * Excludes production Auth Tenants (`service:zelavis-auth*`), service secrets,
 * master secrets, and workload execution logs; pauses copied workloads and
 * strips webhook secrets when `pauseWorkloads` is enabled; applies explicit
 * data masking rules before restoring.
 */
export function cloneNativeProjectData(
  input: CloneNativeProjectDataInput,
): Promise<ZelavisProjectCloneSummary> {
  return present(
    Effect.gen(function* (): Effect.fn.Return<ZelavisProjectCloneSummary, IntegrationFailure> {
      let tenantsCopied = 0;
      let documentsCopied = 0;
      let documentsMasked = 0;
      let workloadsPaused = 0;

      const sourceShards = join(input.sourceDataRoot, "data", "primary", "shards");
      const targetShards = join(input.targetDataRoot, "data", "primary", "shards");

      if (yield* pathExists(sourceShards)) {
        yield* integration(() => mkdir(targetShards, { recursive: true, mode: 0o700 }));
        yield* Effect.acquireUseRelease(
          integration(() => openNodeDatabase({ directory: sourceShards, crossTenantRefresh: false })),
          (sourceDb) =>
            Effect.acquireUseRelease(
              integration(() => openNodeDatabase({ directory: targetShards, crossTenantRefresh: false })),
              (targetDb) =>
                Effect.gen(function* () {
                  const partitions = yield* integration(() => sourceDb.api.partitions());
                  for (const tenantId of partitions) {
                    if (isCloneExcludedTenant(tenantId)) continue;
                    const exported = yield* integration(() => sourceDb.api.forTenant(tenantId).backups.exportTenant());
                    const sanitized = sanitizeTenantBackupForClone(exported, input.mask);
                    yield* integration(() =>
                      targetDb.api.forTenant(tenantId).backups.restoreTenant(sanitized.backup, { into: "purge" }),
                    );
                    tenantsCopied += 1;
                    documentsCopied += sanitized.documentsCopied;
                    documentsMasked += sanitized.documentsMasked;
                  }
                }),
              (targetDb) => integration(() => targetDb.close()).pipe(Effect.orDie),
            ),
          (sourceDb) => integration(() => sourceDb.close()).pipe(Effect.orDie),
        );
      }

      const mediaFilesCopied = input.includeMedia
        ? yield* copyDirectoryFiles(join(input.sourceDataRoot, "files"), join(input.targetDataRoot, "files"))
        : 0;

      const sourceStoreFile = join(input.sourceDataRoot, "runtime", "zelavis.sqlite");
      const targetStoreFile = join(input.targetDataRoot, "runtime", "zelavis.sqlite");
      if (yield* pathExists(sourceStoreFile)) {
        yield* integration(() => mkdir(dirname(targetStoreFile), { recursive: true, mode: 0o700 }));
        yield* Effect.acquireUseRelease(
          Effect.sync(() => createLocalSqliteSystemStore({ filename: sourceStoreFile })),
          (sourceStore) =>
            Effect.acquireUseRelease(
              Effect.sync(() => createLocalSqliteSystemStore({ filename: targetStoreFile })),
              (targetStore) =>
                Effect.gen(function* () {
                  const namespaces = yield* integration(() => sourceStore.namespaces());
                  for (const entry of namespaces) {
                    if (isCloneExcludedSystemNamespace(entry.namespace)) continue;
                    const records = yield* integration(() => sourceStore.list(entry.namespace));
                    for (const record of records) {
                      if (
                        entry.namespace === "zelavis.workloads.definitions" &&
                        record.value &&
                        typeof record.value === "object" &&
                        !Array.isArray(record.value)
                      ) {
                        const sanitized = sanitizeWorkloadForClone(
                          record.value as Record<string, unknown>,
                          input.targetProjectId,
                          input.pauseWorkloads,
                        );
                        yield* integration(() => targetStore.set(entry.namespace, record.key, sanitized as typeof record.value));
                        if (input.pauseWorkloads) workloadsPaused += 1;
                      } else {
                        yield* integration(() => targetStore.set(entry.namespace, record.key, record.value));
                      }
                    }
                  }
                }),
              (targetStore) => integration(() => targetStore.close?.()).pipe(Effect.orDie),
            ),
          (sourceStore) => integration(() => sourceStore.close?.()).pipe(Effect.orDie),
        );
      }

      return {
        verifiedBackup: true,
        tenantsCopied,
        documentsCopied,
        documentsMasked,
        mediaFilesCopied,
        workloadsPaused,
        secretsExcluded: true,
        sessionsExcluded: true,
      };
    }),
  );
}
