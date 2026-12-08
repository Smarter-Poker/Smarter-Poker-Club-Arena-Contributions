# A test that reads old commits fetches them or names the one it is missing (2026-12-08)

## What broke

In a shallow clone (`git clone --depth 1`, or a cloud worktree fetched with `--depth=50`)
four release tests failed with raw git errors from inside the Python suites they spawn:

| test | read | error |
| --- | --- | --- |
| `tests/a-window-migration-waits-for-the-daily-break.law.test.ts` | `git cat-file commit 4e9c3228...`, `git show ef1d921b...:supabase/migrations/...` | `fatal: git cat-file ...: bad file`, `fatal: path ... exists on disk, but not in 'ef1d921b...'` |
| `tests/cross-version-bootstrap-compatibility.law.test.ts` | `git show eed06fe5...:server/src/maintenance/*.ts` | `fatal: path ... exists on disk, but not in 'eed06fe5...'` |
| `tests/the-break-clocks-agree.law.test.ts` | same as above | same |
| `tests/engine-release-seal.law.test.ts` (control-cache quarantine) | `rev-parse origin/main`, `rev-list --boundary 303d8cc7..origin/main`, `41551479` trees | `unknown revision`, then a cut range |

`tests/unit/aMigrationFitsTheInstallBudget.test.ts` printed `fatal: invalid object name
'978c425bef'` (and `d3e6fe1fe`, `4dc04652224f`, `f9abf5eb78fb`) and still passed: each
`git show` sat in a `try { ... } catch { continue; }` that skipped the case when the commit
was absent. Three of the four blocks also had their assertions inside the `try`, so a
failing assertion would have been swallowed in a FULL clone too.

CI is unaffected: every Client Unit Tests shard checks out with `fetch-depth: 0`.

## Fix

One shared helper, `tests/helpers/requiredGitHistory.ts`. Each test declares what history
it reads (`{ commit }`, `{ originMain }`, `{ ancestor, ofOriginMain }`, full SHAs) and calls
`requireGitHistory(root, needs)` before the read. Present history is a no-op (CI, the Mac).
Missing history is fetched from `origin`, exactly: `fetch --depth=1 origin <sha>` for a
commit, `+refs/heads/main:refs/remotes/origin/main` for the ref, and
`--shallow-since=<ancestor time - 1 day>` for a range, then re-checked. If it is still
missing (no network, proxy refuses) the test fails with ONE `MissingGitHistoryError` naming
the commit, why the test reads it, and the command that fixes it (plus `fetch --unshallow`).
Nothing skips. The budget test reads history only through `historicalMigration()`, with full
SHAs and no catch, so its four exact-bytes assertions always run.

Reproduced in a `git clone --depth 1` copy: before, 4 failed / 165 passed with the raw
errors above; after, the helper fetched the seven commits and the history from `303d8cc7`
(about 30 s, 83 MB once) and all 169 passed.

## Pinned

`tests/a-history-test-names-the-missing-commit.law.test.ts` (with `docs/laws.d` entry): a
real upstream and real `--depth 1` clones prove the no-op, the exact fetch, the origin/main
restore plus ancestor deepen, the single named failure with an unreachable origin, and the
refusal of an abbreviated SHA; and it pins that the five tests use the helper with their
SHAs and that the budget test has no skip.
