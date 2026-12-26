# Coverage

## Answers to the questions asked

| Question | Answer | Evidence |
|---|---|---|
| Are the pins aligned? | Yes. All 16 manifests pin `effect` to `4.2.1`, `@effect/platform-node` matches, and the lockfile agrees. | `check:effect-source` passed |
| Is the reference record right? | Yes. `repos/effect` is clean at `97bb35b0…`, version 4.2.1. | Same check |
| Does the lockfile hold other Effect versions? | `effect@4.0.1` stays, bundled by `fuzor@0.10.0`, and was there before. `sql-d1` and `sql-sqlite-do` stay at 4.0.1 through `alchemy`; their `^4.0.1` peer range is now met, which 4.0.0 did not. | `pnpm-lock.yaml` |
| Does `keys` page correctly? | Yes: 0, exactly 1,000 and 2,507 keys, on memory and SQLite. It is not one snapshot (BUG-010). | Probe |
| Is `clearPrefix` correct? | Yes for sibling prefixes, `%`, `_`, `*`, emoji, U+FFFF, expired entries, the empty prefix and a missing collection. | Probe |
| Concurrent writes during `clearPrefix`? | It repeats until a page is empty, so keys added meanwhile are removed too, and a constant writer can prolong it. The native `clear` works the same way. | Source only |
| Are errors wrapped? | Yes. Both report `KeyValueStoreError` with the right method. | Probe |
| Is the finalizer's LIFO order safe? | Yes. It is added after the fork, so it runs before the fiber is interrupted. | Source and probe |
| Does it leak? | Yes (BUG-001). | Probe |
| Shutdown against explicit interrupt? | Plain shutdown is right, and better than HEAD, which ran non-activity compensations on shutdown. An interrupt pending at shutdown is not safe (BUG-003). | Probe |
| Is moving `trackRun` safe? | Yes. It matches upstream's order, and providing `WorkflowInstance` outside `intoResult` is required by the new types. Deferred wakes now yield `Suspended` rather than an interrupted fiber. | Source and tests |
| Does the engine need scope reuse? | Yes (BUG-005). | Probe |
| Does it need `RetryingExecution` clearing? | Yes (BUG-002). | Probe |
| Did `HashRing` change? | Ties now break by node key and the weight total is summed in key order. 32,000 lookups over 2 to 9 nodes matched 4.0.0. The unstable tag is new. | Differential run |
| Is the HA cutover failure old and macOS-only? | Yes, it is old: it fails the same way on 4.0.0. It affects any symlinked temp path, which is the macOS default. | TEST-002 |

## Other Effect changes that reach Zelavis

| Area | Change | Effect on Zelavis |
|---|---|---|
| `Cron.next` with no time zone | Now follows the host's daylight saving. On a Berlin host `0 0 1 * *` was an hour off in months where the clocks change. | Fixes `app/workloads/durable.ts:40` and backup schedules with no time zone. No difference in UTC over 2,119 comparisons. |
| `Base64Url` decode | Rejects partial padding such as `CA=`. | Used only for key/value cursors, which are unpadded. No effect. |
| `Result` as JSON | The field `value` is now `success`. | No use found that serializes a `Result`. |
| MCP over HTTP | At most 10,000 sessions by default; the least recently used idle one is dropped with a 404. | Applies to `core/mcp/server.ts:417`, which sets no limit. A reasonable bound. |
| Workflow records | Format unchanged. | Suspended and finished executions carried over 4.0.0 → 4.2.1 and back, with no step run twice. |
| Persisted `KeyValueStore` use | `clearPrefix` and `keys` are now required. | The bridge is exported, but nothing in the repository consumes it. |

The changelog from 4.0.1 to 4.2.1 was filtered to the modules Zelavis imports. It was not read line by line, and the comparison covered Cron, HashRing, Base64, Base64Url and Hex only.

## Checks run

| Check | Result |
|---|---|
| `check:effect-source`, `check:effect-usage`, `check:tigerstyle` | Passed |
| `tsc --noEmit` for `packages/zelavis` | Passed |
| Effect diagnostics (`--strict`) | 0 errors, 0 warnings, 687 files |
| `db-workflows` and `db-key-value` tests | 12 of 12 passed |
| All `packages/zelavis` tests, short real temp path | 3,645 passed, 0 failed, 40 skipped |

## Not checked

- `pnpm run verify` from the root, which rebuilds `dist` and so writes to the checkout. AGENTS.md requires it before this is called done, and it has not run since the workflow fix.
- Tests of the other workspace packages, and `ci:ui`.
- RocksDB for the key/value probes.
- An update from a published release (`release:qualify:native-upgrade`).
- PR #642 itself. It holds only Dependabot's manifest and lockfile changes; the source fixes and the `platform-node` bump exist only in this working tree. Its CI is failing.
