# tests/a-history-test-names-the-missing-commit.law.test.ts

A test that reads old commits calls `tests/helpers/requiredGitHistory.ts` first: in a shallow clone it fetches exactly the missing commit (or connected history back to an ancestor) from origin, or fails with one message naming the commit and the command that fixes it; it never skips, and the five history-reading release and migration tests are pinned to use it.
