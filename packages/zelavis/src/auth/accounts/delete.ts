/**
 * Self-service account profile update and full account erasure (Zelavis-own).
 *
 * Erases every credential, OAuth binding (upstream #925), passkey, TOTP
 * authenticator, backup code, verified email, session, and account row for the
 * user in one atomic transaction, then notifies the host cleanup callback.
 */
import * as Effect from "effect/Effect";
import type { TransactionTooLarge } from "../../db/errors.js";
import { appleAccounts } from "../apple/provider.js";
import type { AuthTxBase } from "../runtime/index.js";
import { coreTables } from "../core/tables.js";
import { endAccountSessions } from "../core/sessions.js";
import { discordAccounts } from "../discord/provider.js";
import { emailTables } from "../email/tables.js";
import { githubAccounts } from "../github/provider.js";
import { googleAccounts } from "../google/provider.js";
import { deleteAllOidcAccounts } from "../oauth/provider.js";
import { passkeyTables } from "../passkey/tables.js";
import { passwordTables } from "../password/tables.js";
import { recordSecurityEvent } from "../security/events.js";
import { totpTables } from "../totp/tables.js";
import { usernameTables } from "../username/tables.js";
import { accountsTables } from "./tables.js";

const PROTECTED_SELF_DELETE_ROLES = new Set(["owner", "system"]);

export type DeleteAccountResult =
  | { readonly status: "deleted"; readonly oauthAccountsDeleted: number }
  | { readonly status: "not_found" }
  | { readonly status: "forbidden"; readonly reason: string };

/**
 * Update a human account's display name (trims whitespace; empty string clears it).
 */
export const updateAccountProfile = Effect.fn("auth.accounts.updateProfile")(function* (
  tx: AuthTxBase,
  args: { readonly userId: string; readonly displayName?: string | undefined },
) {
  const account = yield* tx.db.get(accountsTables.accounts, args.userId);
  if (account === null) return null;
  if (args.displayName === undefined) return account;
  const trimmed = args.displayName.trim();
  const next = trimmed.length === 0 ? undefined : trimmed;
  yield* tx.db.patch(accountsTables.accounts, account._id, { displayName: next });
  return { ...account, ...(next === undefined ? {} : { displayName: next }) };
});

/**
 * Atomically erase a human account and every credential/OAuth mapping it owns.
 * Refuses protected Platform owner/system accounts and service accounts.
 */
export const deleteOwnAccount = Effect.fn("auth.accounts.deleteOwn")(function* (
  tx: AuthTxBase,
  args: { readonly userId: string; readonly role: "platform" | "project" },
): Effect.fn.Return<DeleteAccountResult, TransactionTooLarge> {
  const account = yield* tx.db.get(accountsTables.accounts, args.userId);
  if (account === null) return { status: "not_found" };
  if (account.kind !== "human") {
    return { status: "forbidden", reason: "Service accounts must be revoked through service-account administration." };
  }
  if (args.role === "platform" && account.roles.some((role) => PROTECTED_SELF_DELETE_ROLES.has(role))) {
    return { status: "forbidden", reason: "Protected Platform accounts cannot delete themselves." };
  }

  // 1. Revoke every active session (orphan refresh tokens are cleared by `core.orphanTokens`).
  yield* endAccountSessions(tx, args.userId);

  // 2. Remove username, password, and verified emails.
  for (const row of yield* tx.db.query(usernameTables.usernames).withIndex("by_userId", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(usernameTables.usernames, row._id);
  }
  for (const row of yield* tx.db.query(passwordTables.passwords).withIndex("by_userId", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(passwordTables.passwords, row._id);
  }
  for (const row of yield* tx.db.query(emailTables.verifiedEmails).withIndex("by_userId", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(emailTables.verifiedEmails, row._id);
  }

  // 3. Remove passkeys and handles across all relying parties.
  for (const row of yield* tx.db.query(passkeyTables.passkeys).withIndex("by_user", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(passkeyTables.passkeys, row._id);
  }
  for (const row of yield* tx.db.query(passkeyTables.handles).withIndex("by_user", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(passkeyTables.handles, row._id);
  }

  // 4. Remove TOTP authenticators and backup codes.
  for (const status of ["active", "pending"] as const) {
    for (const row of yield* tx.db.query(totpTables.totpSecrets).withIndex("by_userId_status", (q) => q.eq("userId", args.userId).eq("status", status)).collect()) {
      yield* tx.db.delete(totpTables.totpSecrets, row._id);
    }
  }
  for (const row of yield* tx.db.query(totpTables.backupCodes).withIndex("by_userId_codeHash", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(totpTables.backupCodes, row._id);
  }

  // 5. Remove OAuth accounts across every built-in provider and all generic OIDC issuers (#925).
  let oauthAccountsDeleted = 0;
  for (const store of [googleAccounts, appleAccounts, githubAccounts, discordAccounts]) {
    oauthAccountsDeleted += yield* store.deleteByUserId(tx, args.userId);
  }
  oauthAccountsDeleted += yield* deleteAllOidcAccounts(tx, args.userId);

  // 6. Remove createdUserIds marker and account record.
  for (const row of yield* tx.db.query(coreTables.createdUserIds).withIndex("by_userId", (q) => q.eq("userId", args.userId)).collect()) {
    yield* tx.db.delete(coreTables.createdUserIds, row._id);
  }
  yield* tx.db.delete(accountsTables.accounts, account._id);

  yield* recordSecurityEvent(tx, {
    kind: "account.deleted",
    accountId: args.userId,
    actorId: args.userId,
    detail: { selfService: true, oauthAccountsDeleted },
  });

  return { status: "deleted", oauthAccountsDeleted };
});
