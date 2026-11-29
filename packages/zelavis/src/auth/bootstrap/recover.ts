/**
 * Local operator recovery for the Platform owner (Zelavis-own).
 *
 * When a self-hoster has no working email delivery and is locked out of the
 * owner account, the local CLI (`zelavis recover-owner`) runs this operation
 * directly against the stopped Platform's Auth partition.
 *
 * Invariants:
 * - Preserves the existing owner `accountId` and the closed `bootstrap_claims`
 *   state (never creates a second owner and never reopens public bootstrap).
 * - Validates and hashes the replacement password outside the transaction.
 * - Replaces the password hash, clears any password rate-limit bucket for the
 *   owner, invalidates pending authentication proofs, revokes every active
 *   session of the owner, optionally resets TOTP MFA, and writes a redacted
 *   `owner.recovered` security event in one atomic transaction.
 */
import * as Effect from "effect/Effect";
import { accountsTables } from "../accounts/tables.js";
import type { AuthTx } from "../core/context.js";
import { revokeSessions } from "../core/public.js";
import { sessionsOfUser } from "../core/sessions.js";
import { DEFAULT_MIN_PASSWORD_LENGTH } from "../lib/password.js";
import { hashPassword } from "../password/hashing.js";
import { _internal_dangerous_setPassword } from "../password/public.js";
import { type SetPasswordUserError, validateNewPassword } from "../password/validation.js";
import {
  type AuthRuntime,
  limiterTables,
  NO_REQUEST,
  sha256Base64Url,
} from "../runtime/index.js";
import { recordSecurityEvent } from "../security/events.js";
import { resetSecondFactor } from "../totp/policy.js";
import { getUsername, setUsername } from "../username/public.js";
import { type SetUsernameUserError, validateUsernameFormat } from "../username/validation.js";
import { OWNER_PERMISSIONS, OWNER_ROLES } from "./bootstrap.js";
import { bootstrapTables } from "./tables.js";

export interface RecoverPlatformOwnerInput {
  readonly password: string;
  readonly username?: string | undefined;
  readonly resetMfa?: boolean | undefined;
}

export type RecoverPlatformOwnerResult =
  | {
      readonly ok: true;
      readonly accountId: string;
      readonly username: string;
      readonly revokedSessions: number;
      readonly mfaReset: boolean;
      readonly removedMfaSecrets: number;
    }
  | { readonly ok: false; readonly code: "bootstrap_required" | "owner_account_missing" | "username_required" | "username_taken" }
  | { readonly ok: false; readonly code: "invalid_password"; readonly userError: SetPasswordUserError }
  | { readonly ok: false; readonly code: "invalid_username"; readonly userError: SetUsernameUserError };

export const recoverPlatformOwner = Effect.fn("auth.bootstrap.recoverOwner")(function* (
  runtime: AuthRuntime,
  input: RecoverPlatformOwnerInput,
) {
  const passwordError = validateNewPassword(input.password, DEFAULT_MIN_PASSWORD_LENGTH);
  if (passwordError !== null) {
    return { ok: false, code: "invalid_password", userError: passwordError } as const satisfies RecoverPlatformOwnerResult;
  }

  if (input.username !== undefined) {
    const usernameError = validateUsernameFormat(input.username);
    if (usernameError !== null) {
      return { ok: false, code: "invalid_username", userError: usernameError } as const satisfies RecoverPlatformOwnerResult;
    }
  }

  const passwordHashPHC = yield* hashPassword(input.password);

  return yield* runtime.mutation(NO_REQUEST, (baseTx) => Effect.gen(function* () {
    const tx = baseTx as AuthTx;
    const claim = yield* tx.db.query(bootstrapTables.claims).first();
    if (claim === null) {
      return { ok: false, code: "bootstrap_required" } as const satisfies RecoverPlatformOwnerResult;
    }

    const account = yield* tx.db.get(accountsTables.accounts, claim.accountId);
    if (account === null) {
      return { ok: false, code: "owner_account_missing" } as const satisfies RecoverPlatformOwnerResult;
    }

    const userId = account._id;
    let resolvedUsername: string;
    let usernameChanged = false;

    if (input.username !== undefined) {
      const saved = yield* setUsername(tx, { userId, username: input.username });
      if (!saved.success) {
        if (saved.userError.error === "USERNAME_TAKEN") {
          return { ok: false, code: "username_taken" } as const satisfies RecoverPlatformOwnerResult;
        }
        return { ok: false, code: "invalid_username", userError: saved.userError } as const satisfies RecoverPlatformOwnerResult;
      }
      resolvedUsername = input.username;
      usernameChanged = saved.previousUsername !== input.username;
    } else {
      const currentUsername = yield* getUsername(tx, { userId });
      if (currentUsername === null) {
        return { ok: false, code: "username_required" } as const satisfies RecoverPlatformOwnerResult;
      }
      resolvedUsername = currentUsername;
    }

    // Ensure the owner account retains canonical owner role & wildcard permission.
    const hasOwnerRole = account.roles.includes("owner");
    const hasWildcardPermission = account.permissions.includes("*");
    if (!hasOwnerRole || !hasWildcardPermission) {
      const nextRoles = hasOwnerRole ? account.roles : [...OWNER_ROLES, ...account.roles];
      const nextPermissions = hasWildcardPermission ? account.permissions : [...OWNER_PERMISSIONS, ...account.permissions];
      yield* tx.db.patch(accountsTables.accounts, userId, {
        roles: nextRoles,
        permissions: nextPermissions,
        accessRevision: account.accessRevision + 1,
      });
    }

    // Replace password hash ( clear any `imported` flag ) and bump proofRevision.
    yield* _internal_dangerous_setPassword(tx, { userId, passwordHashPHC });

    // Clear password rate-limit bucket so a previously throttled owner can sign in immediately.
    const bucketKey = `password:verifyPassword:${yield* sha256Base64Url(userId)}`;
    const bucketRow = yield* tx.db.query(limiterTables.buckets).withIndex("by_bucket", (q) => q.eq("bucket", bucketKey)).unique();
    if (bucketRow !== null) {
      yield* tx.db.delete(limiterTables.buckets, bucketRow._id);
    }

    // Revoke all active sessions and their refresh tokens for the owner.
    const existingSessions = yield* sessionsOfUser(tx, userId, "asc");
    const revokedIds = existingSessions.length > 0
      ? yield* revokeSessions(tx, { sessionIds: existingSessions.map((s) => s._id) })
      : [];

    // Optionally reset second factor (TOTP secrets + backup codes).
    let removedMfaSecrets = 0;
    if (input.resetMfa) {
      removedMfaSecrets = yield* resetSecondFactor(tx, userId);
    }

    // Redacted audit record in security_events (never logs password, hash, or tokens).
    yield* recordSecurityEvent(tx, {
      kind: "owner.recovered",
      accountId: userId,
      actorId: userId,
      detail: {
        by: "local_cli",
        revokedSessions: revokedIds.length,
        mfaReset: Boolean(input.resetMfa),
        removedMfaSecrets,
        usernameChanged,
      },
    });

    return {
      ok: true,
      accountId: userId,
      username: resolvedUsername,
      revokedSessions: revokedIds.length,
      mfaReset: Boolean(input.resetMfa),
      removedMfaSecrets,
    } as const satisfies RecoverPlatformOwnerResult;
  }));
});
