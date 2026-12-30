// Derived from Convex Auth (https://github.com/convex/convex-auth), packages/core/src/components/discord/schema.ts
// at 3b580cb6ab3483950df042974e4345a19d0bdc2e. Copyright 2026 Convex, Inc.
// Licensed under the Apache License, Version 2.0; see packages/zelavis/LICENSE-APACHE.
// Modified for Zelavis: tables are declared through defineTables (T5); the module is named discord and keeps only its accounts: authorization requests and tickets are the shared `oauth_` tables.
import { defineTables } from "../runtime/index.js";
import { accountsTable } from "../lib/oauth/schema.js";

export const discordTables = defineTables("discord", {
  accounts: accountsTable,
});
