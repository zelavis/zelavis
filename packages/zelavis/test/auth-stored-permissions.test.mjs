/**
 * Permissions that releases up to 2.0.0-alpha.47 stored under another name: API keys, accounts, custom roles and pending
 * invitations keep their access once the update is committed, and get the earlier names back when the Platform returns.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { Effect } from "effect";
import { accountsTables } from "../dist/auth/accounts/tables.js";
import { renameStoredPermissions } from "../dist/auth/access/upgrade.js";
import { createAuth } from "../dist/auth/create-auth.js";
import { invitationsTables } from "../dist/auth/invitations/tables.js";
import { rolesTables } from "../dist/auth/roles/tables.js";
import { NO_REQUEST } from "../dist/auth/runtime/index.js";
import { TEST_MASTER_SECRET, openAuth, waitFor } from "./_auth.mjs";

const project = { type: "project", projectId: "shop" };
// What the dashboard of 2.0.0-alpha.47 gave a "Debug" and an "Operator" API key, shortened.
const DEBUG = ["server.debug.read", "server.backends.view", "projects.list"];
const OPERATOR = [...DEBUG, "server.backends.manage"];

async function stored(t) {
  const a = await openAuth(t);
  const account = (fields) => ({ kind: "service", roles: ["service"], permissions: [], grants: [], accessRevision: 3, ...fields });
  const definition = { title: "Host", permissions: ["server.backends.view"], grants: [{ permission: "server.backends.manage", scope: { type: "system" } }], projectPermissions: ["project.view"], createdAt: 1, updatedAt: 2 };
  const invitation = (status, tokenHash) => ({
    email: "a@example.com", normalizedEmail: "a@example.com", access: { role: "operator", permissions: ["server.backends.view"], grants: [], roleAssignments: [] },
    invitedBy: { kind: "account", accountId: "test-owner" }, tokenHash: tokenHash.repeat(64), status, expiresAt: 9e12,
  });
  await a.run(a.auth.runtime.mutation(NO_REQUEST, (tx) => Effect.gen(function* () {
    yield* tx.db.insert(accountsTables.accounts, account({ permissions: DEBUG }), "debug");
    yield* tx.db.insert(accountsTables.accounts, account({ permissions: OPERATOR }), "operator");
    yield* tx.db.insert(accountsTables.accounts, account({ grants: [{ permission: "server.backends.view", scope: { type: "system" } }, { permission: "project.view", scope: project }] }), "granted");
    yield* tx.db.insert(accountsTables.accounts, account({ permissions: ["projects.list"] }), "other");
    yield* tx.db.insert(accountsTables.accounts, account({ kind: "human", roles: ["user"], roleAssignments: [{ roleId: "host" }] }), "member");
    yield* tx.db.insert(rolesTables.catalogue, { revision: 5 });
    yield* tx.db.insert(rolesTables.roles, { roleId: "host", definition });
    yield* tx.db.insert(invitationsTables.invitations, invitation("pending", "a"));
    yield* tx.db.insert(invitationsTables.invitations, invitation("revoked", "b"));
  })));
  // Pages hold 100 accounts: the last one is on a later page.
  for (let from = 0; from < 210; from += 70) {
    await a.run(a.auth.runtime.mutation(NO_REQUEST, (tx) => Effect.forEach(Array.from({ length: 70 }, (_, n) => `filler-${from + n}`),
      (id) => tx.db.insert(accountsTables.accounts, account({ permissions: id === "filler-209" ? ["server.backends.view"] : [] }), id), { discard: true })));
  }
  const read = () => a.run(a.auth.runtime.query(NO_REQUEST, (tx) => Effect.gen(function* () {
    const accounts = {};
    for (const id of ["debug", "operator", "granted", "other", "member", "filler-209"]) {
      const { permissions, grants, accessRevision } = yield* tx.db.get(accountsTables.accounts, id);
      accounts[id] = { permissions, grants, accessRevision };
    }
    const [role] = yield* tx.db.query(rolesTables.roles).collect(), [catalogue] = yield* tx.db.query(rolesTables.catalogue).collect();
    const invitations = yield* tx.db.query(invitationsTables.invitations).collect();
    return { accounts, role: role.definition, revision: catalogue.revision, invitations: invitations.map(({ status, access }) => [status, access.permissions]) };
  })));
  return { ...a, read, definition };
}

test("every stored use of an earlier permission name is renamed once, and given back on the way back", async (t) => {
  const a = await stored(t), before = await a.read();
  assert.equal(await a.run(renameStoredPermissions(a.auth.runtime, "current")), 6);
  const after = await a.read();
  assert.deepEqual(after.accounts.debug, { permissions: ["server.debug.read", "server.isolation.view", "projects.list"], grants: [], accessRevision: 4 });
  assert.deepEqual(after.accounts.operator.permissions, ["server.debug.read", "server.isolation.view", "projects.list", "server.isolation.manage"]);
  assert.deepEqual(after.accounts.granted.grants, [{ permission: "server.isolation.view", scope: { type: "system" } }, { permission: "project.view", scope: project }]);
  assert.deepEqual(after.accounts.other, before.accounts.other, "an account without the names is not written");
  assert.deepEqual(after.accounts["filler-209"].permissions, ["server.isolation.view"]);
  assert.deepEqual(after.role, { ...a.definition, permissions: ["server.isolation.view"], grants: [{ permission: "server.isolation.manage", scope: { type: "system" } }] });
  assert.equal(after.revision, 6, "an open role edit is refused");
  assert.deepEqual(after.invitations.sort(), [["pending", ["server.isolation.view"]], ["revoked", ["server.backends.view"]]]);

  assert.equal(await a.run(renameStoredPermissions(a.auth.runtime, "current")), 0);
  assert.deepEqual(await a.read(), { ...after, invitations: (await a.read()).invitations });

  await a.run(renameStoredPermissions(a.auth.runtime, "earlier"));
  const returned = await a.read();
  for (const id of Object.keys(before.accounts)) {
    assert.deepEqual([returned.accounts[id].permissions, returned.accounts[id].grants], [before.accounts[id].permissions, before.accounts[id].grants], id);
  }
  assert.deepEqual(returned.role, before.role);
  assert.deepEqual(returned.invitations.sort(), before.invitations.sort());
});

test("both names on one account become one", async (t) => {
  const a = await stored(t);
  await a.run(a.auth.runtime.mutation(NO_REQUEST, (tx) => tx.db.patch(accountsTables.accounts, "debug", { permissions: ["server.isolation.view", "server.backends.view"] })));
  await a.run(renameStoredPermissions(a.auth.runtime, "current"));
  assert.deepEqual((await a.read()).accounts.debug.permissions, ["server.isolation.view"]);
});

test("Auth renames before it serves on a committed release, and otherwise waits for the commit", async (t) => {
  const a = await stored(t), before = await a.read();
  let committed = false, asked = 0;
  const open = (releaseCommitted) => a.run(createAuth({ tenant: a.tenant, masterSecret: TEST_MASTER_SECRET, role: "platform", ...(releaseCommitted ? { releaseCommitted } : {}) }));

  const plain = await open();
  await a.run((await a.run(plain.start())).stop());
  assert.deepEqual(await a.read(), before, "a host tool that opens Auth changes nothing");

  const waiting = await open(Effect.sync(() => { asked += 1; return committed; }));
  const running = await a.run(waiting.start());
  await waitFor(() => asked > 2);
  assert.deepEqual(await a.read(), before, "the earlier release can still take over");
  committed = true;
  await waitFor(() => a.logs.some(({ text }) => /Renamed the permissions of 6 stored/.test(text)));
  assert.deepEqual((await a.read()).accounts.debug.permissions, ["server.debug.read", "server.isolation.view", "projects.list"]);
  await a.run(running.stop());

  await a.run(renameStoredPermissions(a.auth.runtime, "earlier"));
  const direct = await a.run((await open(Effect.succeed(true))).start());
  assert.deepEqual((await a.read()).accounts.debug.permissions, ["server.debug.read", "server.isolation.view", "projects.list"], "renamed when start returns");
  await a.run(direct.stop());
});
