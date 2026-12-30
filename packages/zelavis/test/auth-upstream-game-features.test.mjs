import test from "node:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { openAuth, openAuthTestTenant, composeAuth, recordingOutbox, waitFor, emailLinkOf, TEST_MASTER_SECRET } from "./_auth.mjs";
import { createAuth } from "../dist/auth/create-auth.js";
import { accountsTables } from "../dist/auth/accounts/tables.js";
import { createExpiredSessionsSweep } from "../dist/auth/core/sessions.js";
import { coreTables } from "../dist/auth/core/tables.js";
import { MIN_SESSION_LIFETIME_SECONDS, resolveTtlConfig } from "../dist/auth/lib/ttl.js";
import { normalizeDiscordProfile } from "../dist/auth/methods/discord.js";
import { createBrowserAuthSession } from "../dist/sdk/auth-session.js";
import { createServiceRuntime } from "../dist/core/index.js";

test("TTL config enforces 30s minimum session lifetime and inactivity timeout (#816)", () => {
  assert.equal(MIN_SESSION_LIFETIME_SECONDS, 30);
  assert.throws(() => resolveTtlConfig({ sessionMaxLifetimeSeconds: 29 }), /at least 30 seconds/i);
  assert.throws(() => resolveTtlConfig({ refreshInactivityTimeoutSeconds: 29, sessionMaxLifetimeSeconds: 60 }), /at least 30 seconds/i);
  const ok = resolveTtlConfig({ accessTokenTtlSeconds: 10, refreshInactivityTimeoutSeconds: 30, sessionMaxLifetimeSeconds: 30 });
  assert.equal(ok.sessionMaxLifetimeSeconds, 30);
});

test("core.expiredSessions sweep erases max-lifetime and inactive sessions while keeping active ones (#816, #785)", async (t) => {
  const ttl = { accessTokenTtlSeconds: 10, refreshInactivityTimeoutSeconds: 60, sessionMaxLifetimeSeconds: 180 };
  const a = await openAuth(t, { role: "project", projectId: "game-1", ttl });

  const s1 = await a.run(a.auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.1" }, { username: "inactive_player", password: "a-very-long-passphrase-1" },
  ));
  assert.equal(s1.status, "complete");

  const s2 = await a.run(a.auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.2" }, { username: "active_player", password: "a-very-long-passphrase-2" },
  ));
  assert.equal(s2.status, "complete");

  const sweep = createExpiredSessionsSweep(a.tenant, a.auth.core.ttl, () => a.clock.now);

  // Advance 40s: refresh s2 so it stays active; s1 does not refresh.
  a.clock.now += 40_000;
  const r2 = await a.run(a.auth.core.refreshSession({ ip: "10.0.0.2" }, { refreshToken: s2.tokens.refreshToken }));
  assert.equal(r2.kind, "rotated");

  // Advance another 30s (total 70s > 60s inactivity for s1, but only 30s since s2 refreshed).
  a.clock.now += 30_000;
  const removed1 = await a.run(sweep.run(a.auth.runtime));
  assert.equal(removed1, 1);

  const sessionsMid = await a.run(a.tenant.documents.findMany({ collection: coreTables.sessions.collection }));
  assert.equal(sessionsMid.length, 1);
  assert.equal(sessionsMid[0].data.userId, s2.tokens.userId);

  // Advance past max lifetime (total 190s > 180s max lifetime for s2).
  a.clock.now += 120_000;
  const removed2 = await a.run(sweep.run(a.auth.runtime));
  assert.equal(removed2, 1);
  assert.equal((await a.run(a.tenant.documents.findMany({ collection: coreTables.sessions.collection }))).length, 0);
});

test("Discord OAuth provider: startSignIn includes prompt=none, callback normalizes profile, and deleteUser clears mapping (#914, #936, #942, #925)", async (t) => {
  const discordFetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "disc_tok_123", token_type: "Bearer" }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/v10/users/@me")) {
      return new Response(JSON.stringify({
        id: "123456789012345678",
        username: "pixelhero",
        global_name: "Pixel Hero",
        avatar: "a_hash/with?chars",
        email: "",
        verified: true,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  };

  const a = await openAuth(t, {
    role: "project",
    projectId: "lootbattles",
    oauth: {
      allowedRedirectOrigins: ["https://play.zelavis.com"],
      fetch: discordFetch,
      environment: {
        ZELAVIS_AUTH_DISCORD_CLIENT_ID: "discord-client-id",
        ZELAVIS_AUTH_DISCORD_CLIENT_SECRET: "discord-client-secret",
        ZELAVIS_AUTH_DISCORD_REDIRECT_URI: "https://play.zelavis.com/zelavis/api/v1/auth/oauth/discord/callback",
      },
    },
  });

  // Profile normalization sanity: empty email -> undefined, emailVerified false, avatar hash encoded.
  const norm = normalizeDiscordProfile({
    user: { id: "123456789012345678", username: "pixelhero", global_name: "", avatar: "a_hash/1", email: "", verified: true },
  });
  assert.equal(norm.email, undefined);
  assert.equal(norm.emailVerified, false);
  assert.equal(norm.name, "pixelhero");
  assert.equal(norm.avatarUrl, "https://cdn.discordapp.com/avatars/123456789012345678/a_hash%2F1.gif");

  const started = await a.run(a.auth.methods.oauth.startSignIn(
    { ip: "10.0.0.1" },
    { provider: "discord", redirectTo: "https://play.zelavis.com/callback" },
  ));
  assert.equal(started.status, "started");
  const authUrl = new URL(started.redirect);
  assert.equal(authUrl.origin, "https://discord.com");
  assert.equal(authUrl.searchParams.get("prompt"), "none");
  assert.equal(authUrl.searchParams.get("client_id"), "discord-client-id");
  assert.equal(authUrl.searchParams.get("state"), started.state);

  const cbUrl = new URL("https://play.zelavis.com/zelavis/api/v1/auth/oauth/discord/callback");
  cbUrl.searchParams.set("code", "auth-code-1");
  cbUrl.searchParams.set("state", started.state);
  const cbRes = await a.run(a.auth.methods.oauth.callback({
    request: new Request(cbUrl),
    query: cbUrl.searchParams,
    body: undefined,
    params: { provider: "discord" },
    headers: {},
    requestHeaders: new Headers(),
    service: {},
    client: {},
  }, "discord"));
  assert.equal(cbRes.status, 302);
  const location = new URL(cbRes.headers.location ?? cbRes.headers.Location);
  const ticket = new URLSearchParams(location.hash.slice(1)).get("ticket");
  assert.ok(ticket);

  const signedIn = await a.run(a.auth.methods.oauth.completeSignIn(
    { ip: "10.0.0.1" },
    { provider: "discord", code: ticket, state: started.state },
  ));
  assert.equal(signedIn.status, "complete");
  const userId1 = signedIn.tokens.userId;

  // Delete own account through HTTP route and verify the freed Discord snowflake creates a fresh account on next sign-in (#925).
  const runtime = await createServiceRuntime({
    endpointGroups: [{
      id: "auth",
      basePath: "/auth",
      context: a.auth,
      authenticators: [a.auth.requestAuthenticator],
      origin: { type: "subsystem", subsystem: "auth-test" },
      api: { v1: [...a.auth.routes] },
    }],
  });

  const patchRes = await runtime.fetch(new Request("https://play.zelavis.com/auth/account", {
    method: "PATCH",
    headers: { authorization: `Bearer ${signedIn.tokens.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Captain Pixel" }),
  }));
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.account.displayName, "Captain Pixel");

  const delRes = await runtime.fetch(new Request("https://play.zelavis.com/auth/account", {
    method: "DELETE",
    headers: { authorization: `Bearer ${signedIn.tokens.accessToken}` },
  }));
  assert.equal(delRes.status, 204);

  // Old access token immediately stops authenticating.
  const sessionAfter = await runtime.fetch(new Request("https://play.zelavis.com/auth/session", {
    headers: { authorization: `Bearer ${signedIn.tokens.accessToken}` },
  }));
  assert.equal(sessionAfter.status, 401);

  // Signing in with the same Discord account creates a brand-new userId (no dangling OAuth row!).
  const started2 = await a.run(a.auth.methods.oauth.startSignIn(
    { ip: "10.0.0.1" },
    { provider: "discord", redirectTo: "https://play.zelavis.com/callback" },
  ));
  assert.equal(started2.status, "started");
  const cbUrl2 = new URL("https://play.zelavis.com/zelavis/api/v1/auth/oauth/discord/callback");
  cbUrl2.searchParams.set("code", "auth-code-2");
  cbUrl2.searchParams.set("state", started2.state);
  const cbRes2 = await a.run(a.auth.methods.oauth.callback({
    request: new Request(cbUrl2), query: cbUrl2.searchParams, body: undefined,
    params: { provider: "discord" }, headers: {}, requestHeaders: new Headers(), service: {}, client: {},
  }, "discord"));
  const ticket2 = new URLSearchParams(new URL(cbRes2.headers.location ?? cbRes2.headers.Location).hash.slice(1)).get("ticket");
  const signedIn2 = await a.run(a.auth.methods.oauth.completeSignIn(
    { ip: "10.0.0.1" },
    { provider: "discord", code: ticket2, state: started2.state },
  ));
  assert.equal(signedIn2.status, "complete");
  assert.notEqual(signedIn2.tokens.userId, userId1);
});

test("Email Magic Link unified sign-up/sign-in and exact verified-email casing (#944, #946, #947)", async (t) => {
  const outbox = recordingOutbox();
  const a = await openAuth(t, { role: "project", projectId: "lootbattles", emailOutbox: outbox });
  const running = await a.run(a.auth.start());
  t.after(() => a.run(running.stop()));

  // 1. New user signs up with MixedCase@Example.Test via magic link.
  const sent1 = await a.run(a.auth.methods.emailMagicLink.sendEmailMagicLink(
    { ip: "10.0.0.1" }, { email: "Alice.Hero@Example.Test" },
  ));
  assert.equal(sent1.success, true);
  await waitFor(() => outbox.delivered.length === 1, { what: "first magic link email" });
  const link1 = emailLinkOf(outbox.delivered[0]);
  assert.equal(link1.page, "/magic-link");
  assert.equal(outbox.delivered[0].to, "Alice.Hero@Example.Test");

  const signIn1 = await a.run(a.auth.methods.emailMagicLink.signInWithEmailMagicLink(
    { ip: "10.0.0.1" },
    { emailCode: link1.code, browserSecret: sent1.browserSecret, displayName: "Alice" },
  ));
  assert.equal(signIn1.status, "complete");

  // 2. Returning user enters lowercase `alice.hero@example.test`; challenge must be delivered to verified casing `Alice.Hero@Example.Test` (#944).
  const sent2 = await a.run(a.auth.methods.emailMagicLink.sendEmailMagicLink(
    { ip: "10.0.0.1" }, { email: "alice.hero@example.test" },
  ));
  assert.equal(sent2.success, true);
  await waitFor(() => outbox.delivered.length === 2, { what: "second magic link email" });
  assert.equal(outbox.delivered[1].to, "Alice.Hero@Example.Test");

  const link2 = emailLinkOf(outbox.delivered[1]);
  const signIn2 = await a.run(a.auth.methods.emailMagicLink.signInWithEmailMagicLink(
    { ip: "10.0.0.1" },
    { emailCode: link2.code, browserSecret: sent2.browserSecret },
  ));
  assert.equal(signIn2.status, "complete");
  assert.equal(signIn2.tokens.userId, signIn1.tokens.userId);
});

test("configurable minPasswordLength lets games relax password minimum below 15 while keeping 8-char floor", async (t) => {
  const { tenant } = await openAuthTestTenant(t);
  const auth = await Effect.runPromise(createAuth({
    tenant,
    masterSecret: TEST_MASTER_SECRET,
    role: "project",
    projectId: "lootbattles",
    minPasswordLength: 10,
    registration: { initiallyEnabled: true },
  }));
  const tooShort = await Effect.runPromise(auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.1" }, { username: "kid1", password: "9charpass" },
  ));
  assert.equal(tooShort.status, "error");
  assert.equal(tooShort.userError.error, "PASSWORD_TOO_SHORT");
  assert.equal(tooShort.userError.minimumLength, 10);

  const ok = await Effect.runPromise(auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.1" }, { username: "kid1", password: "10char_x9!" },
  ));
  assert.equal(ok.status, "complete");
});

test("createBrowserAuthSession keeps newer accept() tokens when an async storage load() finishes late (#967)", async () => {
  let resolveGet;
  const staleTokens = {
    userId: "u_old",
    accessToken: "a.b.c",
    refreshToken: "r_old",
    refreshTokenExpiresAt: Date.now() + 60_000,
  };
  const freshTokens = {
    userId: "u_new",
    accessToken: "d.e.f",
    refreshToken: "r_new",
    refreshTokenExpiresAt: Date.now() + 60_000,
  };
  const map = new Map();
  const storage = {
    getItem: () => new Promise((resolve) => { resolveGet = () => resolve(JSON.stringify(staleTokens)); }),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
  const session = createBrowserAuthSession("https://play.zelavis.com", {
    current: async () => { throw new Error("unused"); },
    refresh: async () => ({ kind: "noSession" }),
    signOut: async () => {},
  }, { storage });

  const loadPromise = Effect.runPromise(session.load());
  await Effect.runPromise(session.accept(freshTokens));
  resolveGet();
  const loaded = await loadPromise;
  assert.equal(loaded?.userId, "u_new");
});

test("PATCH /auth/account and DELETE /auth/account support profile updates and full self-service erasure", async (t) => {
  const a = await composeAuth(t, { role: "project", projectId: "lootbattles", origin: "https://play.zelavis.com" });

  const signUp = await a.run(a.auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.1" }, { username: "delete_me", password: "a-very-long-passphrase-99" },
  ));
  assert.equal(signUp.status, "complete");

  // Update display name via PATCH /auth/account.
  const patchRes = await a.call("account", {
    method: "PATCH",
    headers: a.bearer(signUp.tokens),
    body: { displayName: "Captain Nova" },
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.account.displayName, "Captain Nova");

  // Delete own account via DELETE /auth/account.
  const delRes = await a.call("account", {
    method: "DELETE",
    headers: a.bearer(signUp.tokens),
  });
  assert.equal(delRes.status, 204);

  // Access token is now rejected and account & sessions are gone.
  const meAfter = await a.call("session", { headers: a.bearer(signUp.tokens) });
  assert.equal(meAfter.status, 401);
  assert.equal((await a.run(a.tenant.documents.findMany({ collection: coreTables.sessions.collection }))).length, 0);
  assert.equal((await a.rows(accountsTables.accounts)).length, 0);

  // Signing up again with the freed username succeeds.
  const reSignUp = await a.run(a.auth.methods.usernamePassword.signUpWithUsernamePassword(
    { ip: "10.0.0.1" }, { username: "delete_me", password: "another-long-passphrase-100" },
  ));
  assert.equal(reSignUp.status, "complete");
});
