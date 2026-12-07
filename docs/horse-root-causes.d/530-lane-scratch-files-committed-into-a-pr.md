---
legacy-id: P3
group: Process Defects
options: []
guards: [tests/no-lane-scratch-is-tracked.law.test.ts]
kind: process
---

### P3. 530 lane scratch files committed into a PR (PR #12430)

- Symptom: #12430 (and #12437 stacked on it) carried 530 files under `l11-bluff/tmp/pre/node-compile-cache/`; the lead caught it by reading the file list before the merge job.
- Why: the lane kept its scratch folder inside its worktree and pointed TMPDIR there for the pre-push run; Node wrote its compile cache under TMPDIR; a whole-tree add staged it. Nothing in the repository refused it.
- Gap (closed in this change): `.gitignore` ignores a root lane folder (`/l[0-9]*-*/`) and every `node-compile-cache/`; `tests/no-lane-scratch-is-tracked.law.test.ts` fails if any tracked path is lane scratch.
