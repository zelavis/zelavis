import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ASSISTANT_SPEND_LIMITS,
  createAssistantSpendController,
  createMemorySystemStore,
  zelavis,
} from "../dist/index.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";

test("Assistant spend controller enforces daily turns, daily chars, and monthly turn budgets", async () => {
  const store = createMemorySystemStore();
  let clock = Date.UTC(2026, 11, 9, 10, 0, 0);
  const spend = createAssistantSpendController({ store, now: () => clock });

  assert.deepEqual(await spend.getLimits(), DEFAULT_ASSISTANT_SPEND_LIMITS);
  assert.deepEqual(await spend.checkBudget("alice", 500), { allowed: true });

  const invalid = await spend.setLimits({ enabled: true, dailyTurnsPerPrincipal: 0 });
  assert.equal(invalid.ok, false);

  const configured = await spend.setLimits({
    enabled: true,
    dailyTurnsPerPrincipal: 2,
    monthlyTurnsTotal: 3,
    dailyCharsPerPrincipal: 1000,
  });
  assert.equal(configured.ok, true);

  await spend.recordUsage("alice", 400);
  assert.deepEqual(await spend.checkBudget("alice", 500), { allowed: true });

  // Char budget exceeded
  const charBlocked = await spend.checkBudget("alice", 700);
  assert.equal(charBlocked.allowed, false);
  assert.match(charBlocked.reason, /character budget/i);

  // Second turn hits daily turn cap
  await spend.recordUsage("alice", 200);
  const dailyBlocked = await spend.checkBudget("alice", 10);
  assert.equal(dailyBlocked.allowed, false);
  assert.match(dailyBlocked.reason, /Daily Assistant turn limit/i);

  // Another principal can still spend 1 turn before hitting monthly cap of 3
  assert.deepEqual(await spend.checkBudget("bob", 100), { allowed: true });
  await spend.recordUsage("bob", 100);
  const monthlyBlocked = await spend.checkBudget("bob", 100);
  assert.equal(monthlyBlocked.allowed, false);
  assert.match(monthlyBlocked.reason, /monthly Assistant turn limit/i);

  // Advancing to next UTC month resets both daily and monthly counters
  clock = Date.UTC(2027, 0, 1, 0, 1, 0);
  assert.deepEqual(await spend.checkBudget("alice", 100), { allowed: true });
});

test("Assistant spend limits and owner thread cleanup enforce permissions and work via HTTP/SDK", async (t) => {
  const store = createMemorySystemStore();
  let principal = {
    id: "owner",
    type: "user",
    permissions: ["assistant.use", "system.settings.manage"],
  };

  const runtime = await zelavis({
    systemStore: store,
    assistant: {
      name: "test-echo",
      respond: ({ prompt }) => ({ content: `Echo: ${prompt}` }),
    },
    resolvePrincipal: () => principal,
  });
  t.after(() => runtime.close());

  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => runtime.fetch(new Request(input, init)),
  });

  // Non-admin cannot read/write limits or cleanup another owner's threads
  principal = { id: "alice", type: "user", permissions: ["assistant.use"] };
  await assert.rejects(client.assistant.limits(), (err) => err.response?.status === 403);
  await assert.rejects(client.assistant.setLimits({ enabled: true, dailyTurnsPerPrincipal: 1 }), (err) => err.response?.status === 403);
  await assert.rejects(client.assistant.cleanupOwnerThreads("alice"), (err) => err.response?.status === 403);

  // Admin enables strict 1-turn daily limit
  principal = { id: "owner", type: "user", permissions: ["assistant.use", "system.settings.manage"] };
  const updated = await client.assistant.setLimits({ enabled: true, dailyTurnsPerPrincipal: 1 });
  assert.equal(updated.limits.enabled, true);
  assert.equal(updated.limits.dailyTurnsPerPrincipal, 1);

  // Alice creates a thread and sends 1 message -> succeeds; 2nd message -> 429
  principal = { id: "alice", type: "user", permissions: ["assistant.use"] };
  const { thread } = await client.assistant.createThread({ title: "Alice thread" });
  const first = await client.assistant.sendMessage(thread.id, "Hello");
  assert.equal(first.assistantMessage.content, "Echo: Hello");

  await assert.rejects(
    client.assistant.sendMessage(thread.id, "Second turn"),
    (err) => err.response?.status === 429,
  );

  // Admin reads usage and cleans up all of Alice's threads
  principal = { id: "owner", type: "user", permissions: ["assistant.use", "system.settings.manage"] };
  const limitsState = await client.assistant.limits();
  assert.equal(limitsState.usage.monthlyTurnsUsed, 1);

  const cleaned = await client.assistant.cleanupOwnerThreads("alice");
  assert.equal(cleaned.ownerId, "alice");
  assert.equal(cleaned.deletedThreads, 1);

  // Alice's thread is gone
  principal = { id: "alice", type: "user", permissions: ["assistant.use"] };
  const remaining = await client.assistant.threads();
  assert.equal(remaining.threads.length, 0);
});
