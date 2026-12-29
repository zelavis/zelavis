import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import { describeInstallation } from "../../cli/installation.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { createNodeRuntimeCatalog } from "../runtime/_node-runtime-catalog.js";
import { readNodeRuntimeJournal } from "../runtime/_node-runtime-journal.js";
import { assertProjectStateCanReturn, returnProjectState } from "../runtime/_project-state-upgrade.js";
import { returnStoredPermissions } from "../runtime/_stored-permissions.js";

/** Preflight while the Platform serves. Re-read the journal after close so a cancelled handover changes nothing. */
export function projectStateHandover(journalFile: string, dataDirectory: string) {
  const storeFile = resolve(dataDirectory, "system", "zelavis.sqlite");
  const targetWithoutProjectRole = Effect.gen(function* () {
    const target = (yield* readNodeRuntimeJournal(journalFile))?.transition?.target;
    if (!target || target.version === ZELAVIS_VERSION) return undefined;
    const installation = describeInstallation(fileURLToPath(new URL("../../cli.js", import.meta.url)));
    if (installation.kind !== "packaged" || !installation.root) return undefined;
    const catalog = createNodeRuntimeCatalog({ directory: resolve(installation.root, "releases"), rootOwned: false });
    return (yield* catalog.projectRole(target.version)) ? undefined : target.version;
  });
  return {
    preflight: Effect.gen(function* () {
      const version = yield* targetWithoutProjectRole;
      if (version) yield* assertProjectStateCanReturn(storeFile, version);
    }),
    afterClose: Effect.gen(function* () {
      const version = yield* targetWithoutProjectRole;
      if (!version) return;
      yield* returnStoredPermissions(resolve(dataDirectory, "identity-database", "shards"));
      yield* returnProjectState({ storeFile, backupFile: `${storeFile}.before-project-return`, version });
    }),
  };
}
