# Audit: Effect 4.0.0 → 4.2.1

26 December 2026. Audited the uncommitted working tree on `dev` at `30db10dc93`, read-only. This directory is visible to Git and is not ignored; other reports under `audits/` are committed.

[Findings](FINDINGS.md) · [Coverage and answers to the questions asked](COVERAGE.md)

## Verdict

**Fix BUG-001 and BUG-002 before merging.** The version alignment is correct, and the workflow changes follow upstream's order. But the change adds two workflow engine regressions: a finalizer kept for every run, and a retry marker that can turn a resumable failure into a permanent one. Both have small fixes that worked in a scratch copy.

The comparison also found seven older engine defects. They do not block the bump. BUG-003 and BUG-004 matter most: an interrupted transfer can be refunded and still paid out after a restart, and a parallel activity can leave an execution broken until restart.

## Before merging

1. Fix BUG-001 and BUG-002, with a regression test for each.
2. Add `keys` and `clearPrefix` tests (TEST-001), and update the version text and changeset (DOC-001).
3. Put the source fixes and the `@effect/platform-node` bump on the PR. PR #642 holds only the `effect` pins and lockfile, and its CI is failing.
4. Run `pnpm run verify` from the root with a short, real temp path.

## Method

Read the diff, the repository rules, and both Effect versions' workflow, key/value and `HashRing` sources. Suspected defects were run as small probes against three engines: the working tree, HEAD's engine logic on Effect 4.0.0, and upstream's in-memory engine. Probes, scratch builds and their databases stayed outside the repository. Only this directory was written.

The HEAD baseline is the current build with the engine edits reverted, not a separate build of the HEAD commit. The other source changes are the two new key/value methods and a comment.

## Verification status

Every finding marked confirmed was reproduced, or read directly from the cited file for TEST-001 and DOC-001. Fixes for BUG-001 and BUG-002 were tried on a scratch copy; the other proposed fixes were not. Checks that were not run are listed in [Coverage](COVERAGE.md#not-checked).
