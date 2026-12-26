/**
 * The permissions that releases up to `2.0.0-alpha.47` stored under another
 * name (Zelavis-own): API keys, accounts, custom roles and pending invitations
 * keep the access they were given. The Platform's Auth runs it once its release
 * is committed; until then the rows keep the names the earlier release reads.
 * Going back to such a release gives the names back.
 *
 * Every step is one transaction over a bounded page and finds nothing left to
 * do when it runs again, so an interrupted pass is simply run again.
 */
import * as Effect from "effect/Effect";
import type { TransactionConflict, TransactionTooLarge } from "../../db/errors.js";
import type { ZelavisPrincipalGrant } from "../../core/index.js";
import { accountsTables } from "../accounts/tables.js";
import { invitationsTables } from "../invitations/tables.js";
import { readCatalogue } from "../roles/catalogue.js";
import { rolesTables } from "../roles/tables.js";
import { type AuthRuntime, NO_REQUEST } from "../runtime/index.js";
import { accountGrantKey } from "./access.js";

const RENAMED: ReadonlyArray<readonly [earlier: string, current: string]> = [
  ["server.backends.view", "server.isolation.view"],
  ["server.backends.manage", "server.isolation.manage"],
];
const PAGE = 100;

type Names = ReadonlyMap<string, string>;
interface Access {
  readonly permissions: ReadonlyArray<string>;
  readonly grants: ReadonlyArray<ZelavisPrincipalGrant>;
}

const renameAll = (names: Names, permissions: ReadonlyArray<string>) =>
  [...new Set(permissions.map((permission) => names.get(permission) ?? permission))];

/** `access` under the other names, or undefined when it holds none of them. */
function renamed<A extends Access>(names: Names, access: A): Pick<A, "permissions" | "grants"> | undefined {
  if (!access.permissions.some((permission) => names.has(permission)) && !access.grants.some(({ permission }) => names.has(permission))) return undefined;
  const grants = new Map(access.grants.map((grant) => {
    const next = { ...grant, permission: names.get(grant.permission) ?? grant.permission };
    return [accountGrantKey(next), next];
  }));
  return { permissions: renameAll(names, access.permissions), grants: [...grants.values()] };
}

/** Stores permissions under the names `release` reads and answers how many rows changed. */
export const renameStoredPermissions = Effect.fn("auth.access.renameStoredPermissions")(function* (
  runtime: AuthRuntime,
  release: "current" | "earlier",
): Effect.fn.Return<number, TransactionConflict | TransactionTooLarge> {
  const names: Names = new Map(RENAMED.map(([earlier, current]) => release === "current" ? [earlier, current] : [current, earlier]));
  let changed = 0;

  changed += yield* runtime.mutation(NO_REQUEST, (tx) => Effect.gen(function* () {
    const read = yield* readCatalogue(tx);
    let roles = 0;
    for (const { id, rowId, ...definition } of read.roles) {
      const access = renamed(names, definition);
      if (access === undefined && !definition.projectPermissions.some((permission) => names.has(permission))) continue;
      yield* tx.db.replace(rolesTables.roles, rowId, {
        roleId: id,
        definition: { ...definition, ...access, projectPermissions: renameAll(names, definition.projectPermissions) },
      });
      roles += 1;
    }
    // An edit started against the earlier names must not write them back.
    if (roles > 0 && read.revisionRowId !== undefined) yield* tx.db.patch(rolesTables.catalogue, read.revisionRowId, { revision: read.revision + 1 });
    return roles;
  }));

  changed += yield* runtime.mutation(NO_REQUEST, (tx) => Effect.gen(function* () {
    let invitations = 0;
    for (const row of yield* tx.db.query(invitationsTables.invitations).withIndex("by_status", (q) => q.eq("status", "pending")).collect()) {
      const access = renamed(names, row.access);
      if (access === undefined) continue;
      yield* tx.db.patch(invitationsTables.invitations, row._id, { access: { ...row.access, ...access } });
      invitations += 1;
    }
    return invitations;
  }));

  let after: number | undefined;
  do {
    const cursor = after;
    const page = yield* runtime.mutation(NO_REQUEST, (tx) => Effect.gen(function* () {
      const rows = yield* tx.db.query(accountsTables.accounts)
        .withIndex("by_creation_time", cursor === undefined ? undefined : (q) => q.gt("_creationTime", cursor)).take(PAGE);
      let accounts = 0;
      for (const row of rows) {
        const access = renamed(names, row);
        if (access === undefined) continue;
        yield* tx.db.patch(accountsTables.accounts, row._id, { ...access, accessRevision: row.accessRevision + 1 });
        accounts += 1;
      }
      return { accounts, next: rows.length === PAGE ? rows.at(-1)?._creationTime : undefined };
    }));
    changed += page.accounts;
    after = page.next;
  } while (after !== undefined);
  return changed;
});
