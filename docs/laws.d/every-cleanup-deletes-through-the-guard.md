# tests/every-cleanup-deletes-through-the-guard.law.test.ts

A cleanup on the operations Mac deletes a folder only through operations/ops-mac/guarded-delete.py, which refuses (and logs why) when a symlink in the user's config or bin folders, a launchd job, a running process's cwd or open file, or a git worktree registration points into it; the janitor and the stale worktree pruner never rm -r a folder and remove a worktree only after the guard answers CLEAR.
