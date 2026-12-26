import { stat } from "node:fs/promises";
import { Effect } from "effect";
import { renameStoredPermissions } from "../../auth/access/upgrade.js";
import { createAuthRuntime } from "../../auth/runtime/index.js";
import { integration, IntegrationFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { AUTH_TENANT_ID } from "../../db/naming.js";
import { openNodeDatabase } from "../../db/node-host.js";

/** Gives API keys, accounts and roles the permission names an earlier release reads. The Platform that owned the database is closed. */
export const returnStoredPermissions = Effect.fn("StoredPermissions.return")(function* (directory: string): Effect.fn.Return<void, TaggedFailure> {
  if (!(yield* integration(() => stat(directory).then(() => true, () => false)))) return;
  yield* Effect.acquireUseRelease(
    integration(() => openNodeDatabase({ directory, nodeId: "local", shards: ["identity-0"], backups: false })),
    // Renaming seals and sends nothing, which is all a runtime needs the master secret for.
    ({ database }) => renameStoredPermissions(createAuthRuntime({ tenant: database.forTenant(AUTH_TENANT_ID), masterSecret: "" }), "earlier").pipe(
      Effect.mapError(failure => new IntegrationFailure(failure))),
    opened => integration(() => opened.close()).pipe(Effect.orDie),
  );
});
