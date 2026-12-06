# A migration-window release verifies access before the window opens and records its steps (2026-12-05)

## What happened

On December 4 at 7:10 p.m. Chicago, a follow-up for PR #12683 (`20261204172049`, head `72870eaf`, 77 passing checks, 16 skipped, only `Migration merge window` red before 7:10 p.m.) ran while the merge window was open, finished marked "requires user action", produced no merge receipt, had no next run scheduled, and did not name the failed step.

Two concrete gaps produced that result:

1. Session write permission (`mergePullRequest` / `enablePullRequestAutoMerge` on `Smarter-Software-PIQ/Smarter-Poker-Club-Arena`, including clearing exported read-only `GH_TOKEN` / `GITHUB_TOKEN` that shadow `gh`'s keychain login on the Ops Mac per `PUBLISHING.md` line 117) was not checked before the window opened, and GitHub native auto-merge was not armed ahead of the window on the unchanged green commit.
2. No structured receipt recorded the PR head, gate verdict, merge result, installer result, and first healthy probe, or named the exact failed step, window deadline, and command while time remained to take it.

## What changed

- `scripts/ci/arm-migration-merge-window.mjs`: explicit bounded CLI (`arm` and `verify`) with zero timers, cron jobs, or polling loops:
  - Strips shadowed shell `GH_TOKEN` / `GITHUB_TOKEN` for `gh` invocations without printing credentials.
  - Evaluates check runs and commit statuses on the exact `headRefOid` so passing checks are reused on the unchanged revision.
  - Verifies merge and auto-merge permissions before the window opens, arms `gh pr merge <pr> --auto --squash --match-head-commit <sha>` ahead of the window, or runs `--squash --match-head-commit <sha>` immediately when the window is open and all gates are green.
  - Writes a structured JSON receipt (`pr`, `window`, `access`, `gateVerdict`, `mergeResult`, `installerResult`, `firstHealthyProbe`, `requiredAction`) and surfaces `failedStep`, `deadlineChicago`, and `exactCommand` whenever an action cannot complete automatically.
- Law and tests: `tests/a-migration-window-release-verifies-access-and-records-its-steps.law.test.ts` and `docs/laws.d/a-migration-window-release-verifies-access-and-records-its-steps.md`.
