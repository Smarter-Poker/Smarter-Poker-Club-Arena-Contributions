# tests/no-lane-scratch-is-tracked.law.test.ts

No agent lane scratch is ever a tracked file: a root lane folder (`l<digits>-<lane>/`) and every Node `node-compile-cache/` are ignored by .gitignore, and the build fails if any tracked path is one (PR #12430 carried 530 files of `l11-bluff/tmp/pre/node-compile-cache/` because the lane's TMPDIR was inside its worktree). Record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, Process P3.
