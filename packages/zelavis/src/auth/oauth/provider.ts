// Derived from Convex Auth (https://github.com/convex/convex-auth), packages/core/src/components/oauth/provider.ts
// at 3b580cb6ab3483950df042974e4345a19d0bdc2e. Copyright 2026 Convex, Inc.
// Licensed under the Apache License, Version 2.0; see packages/zelavis/LICENSE-APACHE.
// Modified for Zelavis: the functions are Effects over a transaction (T1-T4) on the shared `oauth_` tables; the accounts are those of one connection.
import * as Effect from "effect/Effect";
import type { TransactionTooLarge } from "../../db/errors.js";
import type { AccountStore } from "../lib/oauth/dbHelpers.js";
import type { AuthTxBase } from "../runtime/index.js";
import { oauthTables } from "./tables.js";

/** Delete every generic OpenID Connect account row belonging to `userId` across all issuers. */
export const deleteAllOidcAccounts = Effect.fn("auth.oauth.deleteAllOidcAccounts")(function* (
  tx: AuthTxBase,
  userId: string,
): Effect.fn.Return<number, TransactionTooLarge> {
  const accounts = yield* tx.db
    .query(oauthTables.accounts)
    .withIndex("userId", (q) => q.eq("userId", userId))
    .collect();
  for (const account of accounts) {
    yield* tx.db.delete(oauthTables.accounts, account._id);
  }
  return accounts.length;
});

/** The accounts of one verified issuer, in the shared `oauth_accounts` table. */
export const oauthAccounts = (issuer: string): AccountStore => ({
  findUserId: (tx, providerAccountId) =>
    tx.db
      .query(oauthTables.accounts)
      .withIndex("by_issuer_providerAccountId", (q) => q.eq("issuer", issuer).eq("providerAccountId", providerAccountId))
      .unique()
      .pipe(Effect.map((account) => account?.userId ?? null)),
  insert: (tx, { providerAccountId, userId }) => Effect.asVoid(tx.db.insert(oauthTables.accounts, { issuer, providerAccountId, userId })),
  deleteByUserId: (tx, userId) => Effect.gen(function* () {
    const accounts = yield* tx.db
      .query(oauthTables.accounts)
      .withIndex("userId", (q) => q.eq("userId", userId))
      .collect();
    let deleted = 0;
    for (const account of accounts) {
      if (account.issuer !== issuer) continue;
      yield* tx.db.delete(oauthTables.accounts, account._id);
      deleted += 1;
    }
    return deleted;
  }),
});
