# Ops Mac Tooling Defects (2026-12-03)

Five defects met by the 77e3 lanes on the Ops Mac on 2026-12-02. Four are fixed here; the fifth was read and needs no change.

## 1. GNU `date -d` In Tests

Already shimmed: `tests/cutover-release-controls-hardening.law.test.ts` (main), `tests/the-backup-host-reclaims-its-disk.law.test.ts` and `tests/dr-posture.test.ts` (PR #12593). Swept every other test under `tests/`, `server/src` and `scripts/ci` whose spawned script could reach `date -d` or `--date`:

- Every script in the repository that calls GNU-only `date -d` was listed (`server/standby/standby-engine.sh`, `scripts/agent-tree-janitor.sh`, `scripts/ops/journal-*`, `scripts/ops/human-horse-capture/*`, `.github/scripts/pr-triage.sh`, two workflow steps, one horse-measure script) and matched against the tests that run them. The ones that already fall back to BSD `date` (`-r`, `-v`, `-j`), or whose tests stub `date()` themselves (`the-backup-day-ends-with-only-a-four-am-release`, `a-late-nightly-backup-schedule-yields-and-never-retests-a-failed-commit`), pass on the Mac.
- All 167 client test files that spawn bash were run on the Mac (load 41 to 43): 3758 passed, 13 failed, and none of the 13 failures prints a `date` error. They are load timeouts (300 s, 214 s, 120 s, 90 s, 60 s, 30 s budgets), one `/private/var` versus `/var` realpath difference (`downlineJourneyPin`), one Node 24 test-reporter format difference (`certifiedCheckpointContract`), a process-tree timing bound (`agentPushVerifiesTheRemoteRef`) and the janitor report-mode case in `pushLineIsWiredIn`.

No other test needed the shim, so no test or script changed for this item.

## 2. The Cutover Budget Guard Counted Untracked Local Artifacts

`scripts/ci/check-cutover-ci-budgets.mjs` walked `server/` on disk and counted `server/.npm-cache/` (left by the pre-push hook's own `npm ci` remedy) and `__pycache__` directories toward the Docker-context budget, reporting `90.26 MiB > 90.00 MiB` for a tree whose tracked files were under budget. Neither is ever tracked, so neither reaches a git-archive Docker build. `.npm-cache/` joins `LOCAL_SKIP_PREFIXES`, `__pycache__` is skipped at any depth (`isLocalArtifactPath`), and `tests/unit/cutoverCiBudgets.test.ts` proves those bytes are not counted while the same bytes in a trackable path still are.

## 3. The Clone Push Lock Is First Come, First Served

`scripts/ops/push-lock.mjs wait-acquire` let every waiter poll and gave a released lock to whoever polled first; one push starved its whole 60-minute budget (exit 4). A waiter now writes a ticket into `<git common dir>/ca-push-queue`, named by arrival millisecond (zero padded) and pid so names sort in arrival order, and only the head of the line may take a free lock. A ticket whose pid is gone, or that outlived the wait budget it recorded, is removed when the line is read, so a crashed waiter never blocks anyone; an unreadable ticket gets 30 s to finish being written. A lone waiter takes a free lock on its first attempt, a push the lock is already held for (re-entrant) never queues, and the ticket is removed on every return. `status` lists the line. Old-lock compatibility, stale-lock takeover and release on exit are unchanged, and the plain `acquire` that old wrappers loop on does not queue. Tests: `tests/unit/pushLockIsFirstComeFirstServed.test.ts` (10 cases: order honoured, later arrival does not block the head, dead and expired waiters skipped, unreadable grace, budget exhaustion leaves the line, re-entrant bypass, status order).

## 4. A Pre-Push Selection Test Waited On The Whole Test Tree

`tests/unit/prePushRunsOnlyRelatedTests.test.ts` "an engine or database path keeps the full local selection" ran the hook's entire selection block three times. On the full path that block greps the whole `tests/` tree for every changed basename and checks each hit, which took 8 to 26 s per call on an idle-ish Mac and 193 s inside a loaded pre-push. The case asserts only the scope, and the scope is decided before that work. It now runs only the decision block (`scopeOf`), and a new pin proves `CA_LOCAL_SCOPE` is never assigned after the line that announces it, so the answer cannot differ. The helper also still answers `related` for a client-only push. The case went from about 58 s to about 1 s; the docs-only full-scope case uses the same helper.

## 5. Merge Window Versus CI Duration (No Change Needed)

The required status `Migration merge window` is not computed once. `scripts/ci/migration-merge-window.mjs` runs a keeper (started by the OpenClaw dispatch at :04 of every cycle hour, by any push to main near a window, and by the :10 and :40 backstops) that rewrites every active pull request's status on each minute of the window, ready pull requests and most recently updated first, and closes it itself. A pull request whose other checks finish after a window closes reads failure until the next window, where the keeper writes success at the opening minute; an armed auto-merge on a fully green pull request fires then. Evidence on #12593 (head `1b31bff65bce`, auto-merge armed): failure at 22:09:37, success at 22:10:00, failure at 22:27:00 CST. It missed that window only because its CI finished after 22:27. Note the next window for it is 04:15 CST, not 01:10: the 01:00 cycle falls inside the nightly 23:45 to 04:15 freeze, which the status text itself states ("next 4:15 AM CST"). Nothing is stale, so no event needed to be added.
