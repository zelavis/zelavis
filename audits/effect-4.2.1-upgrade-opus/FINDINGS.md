# Findings: Effect 4.0.0 → 4.2.1

Line numbers refer to the working tree on top of `30db10dc93`. "Upstream" is `effect@4.2.1`, `packages/effect/src/workflow/`.

How each finding was compared:

- **HEAD**: a scratch copy of the current build with the engine changes reverted, running on `effect@4.0.0`.
- **New**: the working tree build on `effect@4.2.1`.
- **Upstream**: `WorkflowEngine.layerMemory` from `effect@4.2.1`.

| ID | Severity | Origin | Summary |
|---|---|---|---|
| BUG-001 | Medium | **This change** | One scope finalizer is kept for every workflow run, for the life of the registration |
| BUG-002 | Medium | **This change** | A `SuspendOnFailure` parent can fail for good instead of suspending |
| BUG-003 | High | Already on HEAD | An interrupted saga is compensated, then completes after a restart |
| BUG-004 | High | Already on HEAD | A deferred completing during a parallel activity breaks the execution until restart |
| BUG-005 | Medium | Already on HEAD | Compensation runs once per replay, and can run during a successful resume |
| BUG-006 | Medium | Already on HEAD | Concurrent starts of one execution ID each run the body |
| BUG-007 | Medium | Already on HEAD | Payloads and results read back from records are not decoded |
| BUG-008 | Medium | Already on HEAD | Only the first parent of a shared child is woken |
| BUG-009 | Low | Already on HEAD | A safe interrupt undoes a run that finished successfully |
| BUG-010 | Low | **This change** | `keys` is not a snapshot across pages |
| TEST-001 | Low | **This change** | No tests for `keys`, `clearPrefix` or the abandonment rules |
| TEST-002 | Low | Already on HEAD | HA cutover test compares an unresolved macOS temp path |
| DOC-001 | Low | **This change** | Version references are stale and there is no changeset |

## Introduced by this change

### BUG-001: one finalizer is kept per run

**Medium, confirmed.** `packages/zelavis/src/db/workflow-engine.ts:210-212`

`entry.scope` is the registration's scope and lives as long as the workflow layer. `Effect.forkIn` removes its own finalizer when the fiber ends. The added `Scope.addFinalizer` is never removed, and its closure holds `state` and that run's `instance`.

| | Start | After 200 executions | After 200 more replays of one execution |
|---|---|---|---|
| HEAD | 0 | 0 | 0 |
| New | 0 | 200 | 401 |

The engine already keeps one `state` per execution in `executions`, so the new cost is mainly the replaced instances: a workflow that polls or sleeps in a loop grows with every wake. Closing the scope also has to walk every entry.

**Fix.** In `register`, fork a child scope for runs, then add one finalizer to the registration scope that marks every live, uninterrupted instance of that workflow abandoned. It is added after the fork, so it runs before the child scope closes. In a scratch copy the count stayed constant, shutdown behaved the same, and the six workflow tests passed.

```ts
const registration = yield* Effect.scope;
const runs = yield* Scope.fork(registration);
workflows.set(workflow._tag, { workflow, execute, scope: runs });
yield* Scope.addFinalizer(registration, Effect.sync(() => {
  for (const state of executions.values()) {
    if (state.instance.workflow._tag === workflow._tag && !state.interrupted) state.instance.abandoned = true;
  }
}));
```

### BUG-002: the retry marker leaks into a parent's replay

**Medium, confirmed.** `packages/zelavis/src/db/workflow-engine.ts:195-209`

In 4.2.1 `Activity.retry` sets an internal `RetryingExecution` reference, and `intoResult` ignores `SuspendOnFailure` while it equals the current execution ID. A child started inside the parent's retry inherits it. When the child completes, it forks `resume(parent)` (line 207), so the parent's whole replay believes it is inside a retry.

**Trigger.** A parent annotated `SuspendOnFailure` awaits a child inside `Activity.retry`, then fails. HEAD and upstream give `Suspended`. New gives `Complete(failure)`, which is recorded, so the execution can no longer be resumed.

**Fix.** Clear the reference on every run, as upstream does. `effect/workflow/internal/*` is not exported, but references are matched by key, so this works (checked in the scratch copy):

```ts
const RetryingExecution = Context.Reference<string | undefined>(
  "effect/workflow/Activity/RetryingExecution", { defaultValue: () => undefined });
// after Workflow.intoResult
Effect.provideService(RetryingExecution, undefined),
```

This depends on an upstream internal key, so it needs a regression test.

### BUG-010: `keys` is not a snapshot

**Low, confirmed.** `packages/zelavis/src/db/key-value-effect.ts:120-132`

Upstream documents `keys` as "a snapshot of the keys in the store". Each page here is its own snapshot. With more than 1,000 keys, an atomic batch that removed `zz-token` and added `a-token` between two pages produced a list with neither. The neighbouring `size` is one snapshot because `key-value.ts:479` wraps it in `consistently`.

**Fix.** Add a `keys` read to the namespace beside `size`, inside the same `consistently` wrapper, and have the bridge call it. It could read `scanIdentities` rather than every document, but must still hide expired keys.

### TEST-001: the new behaviour is untested

**Low, confirmed.** `test/db-key-value.test.mjs:98-126` never calls `keys` or `clearPrefix`. Nothing in `test/db-workflows.test.mjs` covers finalizer growth, `SuspendOnFailure`, interrupts, or shutdown with a non-activity compensation. The file header (`workflow-engine.ts:5-6`) relies on that test to hold the engine's behaviour on every bump.

**Add at least:** more than 1,000 keys, sibling prefixes (`a/` against `a` and `a0`), the empty prefix, expired entries, and one test per workflow finding fixed.

### DOC-001: stale version text and no changeset

**Low, confirmed.**

- `docs/references/effect-version-local-reference-source.md:31` still says "stable `4.0.0` since 2026-10-01".
- `docs/references/plan-writer.md:57` tells plan authors that `4.0.0` is pinned.
- `packages/zelavis/src/core/mcp/server.ts:2` says "Effect 4.0.0's".
- The release runbook (`.agents/skills/zelavis-release-maintainer/SKILL.md`, step 1) requires a changeset per change. Users will see at least two effects: cron times on hosts with daylight saving, and no compensation on shutdown.

## Already on HEAD

These reproduce the same way on 4.0.0, so they do not block the version bump. BUG-004, 005, 006, 008 and 009 do not occur in upstream 4.2.1.

### BUG-003: an interrupted saga is undone, then completes

**High, confirmed.** `workflow-engine.ts:271-282`, `:196-206`, `:211`

The interrupt request lives only in `state.interrupted`; it is never recorded. If the process stops while an interrupted run is still busy:

1. The new finalizer skips abandonment, because `state.interrupted` is true.
2. Compensation runs.
3. The fiber is already interrupted, so `recordResult` (line 206) never runs.
4. After a restart the execution replays as if it had never been interrupted, and completes.

The probe ended with one compensation, one `credit`, and `Complete(ok)`. For the documented transfer example, the debit is refunded and the credit is still paid.

`interruptUnsafe` needs no unlucky timing: it cuts the run off, compensates, records nothing, and the next restart completes it. Upstream 4.2.1 added a replay after a hard interrupt to record the outcome.

**Fix.** Record the interrupt on the execution before acting on it and restore it in `start`. Replay after `interruptUnsafe`. Once the request is durable, shutdown can abandon every run, so compensation happens only in a run that can record its result.

### BUG-004: a preempted activity is cached as interrupted

**High, confirmed.** `workflow-engine.ts:289-297`, `:307`

A workflow runs an activity and `DurableDeferred.await` in parallel. If the deferred completes first, the run is preempted and the activity interrupted. Line 307 caches that interrupt as the activity's exit, and every replay returns it.

The caller got an interrupt error and `poll` died. Upstream ran the activity again and succeeded. By reading the code, a restart clears the cache; that step was not run.

**Fix.** As upstream: `held.exit = Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? undefined : exit`. Also port upstream's guard that stops a pending interrupt from starting new activities.

### BUG-005: compensation runs once per replay

**Medium, confirmed.** `workflow-engine.ts:193`

Every replay reuses `state.instance.scope`, so each registers the same compensation again.

| Suspensions before failure | HEAD and New | Upstream |
|---|---|---|
| 0 | 1 call | 1 call |
| 1 | 2 calls | 1 call |
| 3 | 4 calls | 1 call |

A compensation that is a recorded activity, as in the docs, is answered from its record, so its write lands once. Any other effect repeats.

The same reuse causes a second fault. With `CaptureDefects` set to false, a defect closes the scope. On `resume`, registering a compensation on the closed scope runs it at once, before a run that then succeeds.

**Fix.** Keep one scope per execution and fork a child per run. Close the parent with `Exit.void` after the final run, and replace it if it is already closed. Upstream's helper is internal, but `Scope.forkUnsafe` is public. On abandonment, earlier runs' `Workflow.addFinalizer` callbacks must be skipped too.

### BUG-006: concurrent starts run the body more than once

**Medium, confirmed.** `workflow-engine.ts:216-237`

`start` checks `executions`, then yields on database reads and writes before setting the entry. Ten concurrent `execute` calls with one ID ran the body and its activity ten times. Upstream ran them once. `tenantWriteActivity` still writes once, through its idempotency key; other activities repeat.

**Fix.** Serialize `start` and run setup, or claim the entry before the first yield. Upstream uses a one-permit semaphore for run setup.

### BUG-007: recovered payloads and results are not decoded

**Medium, confirmed.** `workflow-engine.ts:222`, `:231`, `:256`, `:317`

Payloads and results are stored through `Schema.Any`, and never decoded with the workflow's own schemas. After a restart a `Schema.Date` payload reaches the body as a string, and a completed `Schema.Date` result comes back as a string. Code that calls a `Date` method then dies, and that defect is recorded as the final result. Activity results are decoded correctly.

**Fix.** Encode and decode with `payloadSchema`, `successSchema` and `errorSchema`. Check that existing records still read, as the Upgrade Policy requires.

### BUG-008: a second parent is never woken

**Medium, confirmed.** `workflow-engine.ts:158`, `:207`, `:220`

Execution state holds one `parent`. When two parents awaited one child, the first completed and the second stayed `Suspended`. Upstream keeps a set of parents. **Fix:** do the same, and record it so it survives a restart.

### BUG-009: a safe interrupt undoes a finished run

**Low, confirmed.** `workflow-engine.ts:196-201`

An interrupt requested while a run is finishing turns a successful body into an interrupted, compensated result. Upstream 4.2.1 applies safe interrupts only where the run would suspend. **Fix:** port its condition, including the separate unsafe flag, or document the difference.

### TEST-002: the HA cutover test depends on the temp path

**Low, confirmed.** `packages/zelavis/test/platform-ha-cutover.test.mjs:153`

Confirmed as unrelated to Effect. The product resolves both directories (`_node-platform-state-cutover.ts:140-141`) and the test compares against an unresolved path.

| Temp directory | Effect | Result |
|---|---|---|
| `/var/folders/…` (a symlink) | 4.0.0 | Fails at line 153, same message |
| `/var/folders/…` (a symlink) | 4.2.1 | Fails at line 153 |
| Short real path | 4.2.1 | Passes |

`/private/var/folders/…` also fails, for another reason: it exceeds the 103-byte macOS socket limit. **Fix:** resolve `root` in the test and keep it short, for example under `/private/tmp`.

## Optional improvements

- **Narrower suppression in `native-query-cache.ts`.** File-wide matches the other three bridge files and is acceptable. This file also holds pooling and discovery code, so moving the `HashRing` calls into a small module would keep the check active for the rest.
- **`awaitComplete`.** Upstream added this optional hook so callers of a suspended execution wake on completion rather than on the retry schedule, which reaches 30 seconds. The engine does not provide it.
- **`clearPrefix` cost.** It reads every document through `scan` before deleting. The native `clear` lists identities only.
