# TigerStyle Adaptation

Apply safety-first TigerStyle principles throughout `packages/zelavis`, using
[the TypeScript and Effect v4 adaptation](tigerstyle-typescript.md).
Effect v4 remains mandatory for new asynchronous orchestration; pure synchronous
calculations remain TypeScript. Define authority, invariants, resource limits,
and interruption/recovery behavior before implementing state transitions.
Validate external and persisted data, preserve typed failures, bound concurrency
and growing work, use scoped cleanup, and test failure paths. Database and
ownership code require explicit fencing and corruption/recovery evidence; throwing
inside Effect does not itself guarantee a process stops or writes are fenced.
Keep existing TypeScript conventions; no assertion quotas or arbitrary line limits.

`pnpm check:tigerstyle` and `pnpm test:repo-rules` run in `pnpm verify`.
The AST gate rejects all silent catch handlers, direct Effect.ignore/ignoreCause,
literal unlimited Effect concurrency, and unchecked JSON.parse casts in sensitive
source directories. The initial 105 recorded occurrences have been migrated;
the TigerStyle gate has no baseline, suppression directives or debt allowances.
Every finding fails verification. Syntax checks supplement,
not replace, invariant review and behavioral tests; see the reference for scope
and limitations. Seeded model/fault tests are appropriate for new state-machine
algorithms and must preserve reproducible seeds and traces.
