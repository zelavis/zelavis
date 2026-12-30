// Derived from Convex Auth (https://github.com/convex/convex-auth), packages/core/src/components/discord/provider.ts
// at 3b580cb6ab3483950df042974e4345a19d0bdc2e. Copyright 2026 Convex, Inc.
// Licensed under the Apache License, Version 2.0; see packages/zelavis/LICENSE-APACHE.
// Modified for Zelavis: the functions are Effects over a transaction (T1-T4) on the module's accounts table.
import { accountStoreOf, buildProviderFunctions } from "../lib/oauth/providerFunctions.js";
import { discordTables } from "./tables.js";

export const discordAccounts = accountStoreOf(discordTables.accounts);

export const {
  claimAuthorizationRequest,
  createTicket,
  claimTicket,
  getUserIdByAccount,
  _internal_dangerous_createAccount,
  deleteUser,
} = buildProviderFunctions({ accounts: discordAccounts });
