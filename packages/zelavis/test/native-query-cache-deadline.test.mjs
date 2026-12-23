import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Scope } from "effect";
import { discoverResults } from "../dist/db/native-query-cache.js";

test("cold cache directory discovery tolerates startup latency past 100ms while staying bounded", async () => {
  const scope = Scope.makeUnsafe();
  try {
    let calls = 0;
    // Simulate a cold Platform cache-directory discovery taking 160ms (> steady-state 100ms frame budget).
    const slowDiscover = Effect.sleep("160 millis").pipe(
      Effect.map(() => {
        calls += 1;
        return undefined;
      }),
    );
    const shared = discoverResults(slowDiscover, scope);
    const result = await Effect.runPromise(shared.get("k"));
    assert.equal(result, null);
    assert.equal(calls, 1);

    // Still bounded by DISCOVER_DEADLINE (1000ms) when discovery truly hangs.
    const hanging = discoverResults(Effect.never, scope);
    const started = performance.now();
    await assert.rejects(() => Effect.runPromise(hanging.get("k")), /Timeout/);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 900 && elapsed < 3_000, `expected ~1000ms discovery timeout, got ${Math.round(elapsed)}ms`);
  } finally {
    await Effect.runPromise(Scope.close(scope, Effect.void));
  }
});
