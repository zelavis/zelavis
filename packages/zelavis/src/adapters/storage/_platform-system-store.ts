import * as Effect from "effect/Effect";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { integration, present } from "../../core/runtime/effect-boundary.js";
import { openNodeDatabase, type OpenNodeDatabase } from "../../db/node-host.js";
import {
  createDatabaseSystemStore,
  createMirroredDatabaseSystemStore,
  migrateSystemStoreRecords,
} from "../../db/system-store.js";
import type { ZelavisSystemStore } from "../../system-store.js";
import { createLocalSqliteSystemStore } from "./_sqlite-system-store.js";

export interface OpenedPlatformSystemStore {
  readonly store: ZelavisSystemStore;
  readonly database?: OpenNodeDatabase;
  readonly kind: "zelavis-db" | "legacy-sqlite";
  close(): Promise<void>;
}

const exists = (path: string) =>
  integration(() => stat(path).then(() => true)).pipe(Effect.orElseSucceed(() => false));

/**
 * Opens a host-local Platform System Store for maintenance CLI commands (`system-store import`,
 * `recover-owner`, `master-secret`).
 *
 * Uses the Platform's unified `zelavis/db` (`services-database/shards`, Tenant `zelavis-system`)
 * mirrored with `system/zelavis.sqlite` so both `zelavis/db` and legacy upgrade/recovery paths
 * stay 100% synchronized.
 */
export function openPlatformSystemStore(
  dataDirectory: string,
  options: { readonly create?: boolean } = {},
): Promise<OpenedPlatformSystemStore | undefined> {
  return present(
    Effect.gen(function* () {
      const shardsDir = join(dataDirectory, "services-database", "shards");
      const legacyFile = join(dataDirectory, "system", "zelavis.sqlite");
      const hasShards = yield* exists(shardsDir);
      const hasLegacy = yield* exists(legacyFile);

      if (!hasShards && !options.create) {
        if (!hasLegacy) return undefined;
        const legacy = createLocalSqliteSystemStore({ filename: legacyFile });
        return {
          store: legacy,
          kind: "legacy-sqlite" as const,
          close: () => present(Effect.sync(() => { legacy.close?.(); })),
        };
      }

      const db = yield* integration(() =>
        openNodeDatabase({
          directory: shardsDir,
          nodeId: "local",
          shards: ["services-0"],
          backups: false,
        }),
      );
      const dbStore = createDatabaseSystemStore(db.api);
      const sqliteMirror = createLocalSqliteSystemStore({ filename: legacyFile });
      if (hasLegacy) {
        yield* integration(() => migrateSystemStoreRecords(sqliteMirror, dbStore));
      }
      const mirrored = createMirroredDatabaseSystemStore(dbStore, sqliteMirror);
      return {
        store: mirrored,
        database: db,
        kind: "zelavis-db" as const,
        close: () =>
          present(
            Effect.gen(function* () {
              yield* integration(() => mirrored.close?.()).pipe(Effect.orElseSucceed(() => undefined));
              yield* integration(() => db.close()).pipe(Effect.orElseSucceed(() => undefined));
            }),
          ),
      };
    }),
  );
}
