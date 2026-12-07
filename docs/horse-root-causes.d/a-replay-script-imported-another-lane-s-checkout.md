---
legacy-id: P5
group: Process Defects
options: []
guards: [tests/repo-code-imports-only-inside-the-repository.law.test.ts]
kind: process
---

### P5. A replay script imported another lane's checkout (audited rows 0 / 0)

- Symptom: a lane replay re-decided with an engine imported by absolute path from another lane's worktree; its audited rows read 0 fixed / 0 newly wrong.
- Why: the script lived outside the repository and named its import by absolute path, so it ran without an error against code that was not under test.
- Gap (closed for repository code): `tests/repo-code-imports-only-inside-the-repository.law.test.ts`: no tracked file under server/src, server/scripts or scripts/ imports by an absolute path, a file: URL or a relative path that leaves the checkout; since the second change also no grade, replay, audit or league file imports from a path built from a variable (the lane replay imported `${WT}/server/src/...`, the checkout named in an environment variable).
- Gap (not closable here): scripts kept in lane folders are not in the repository. The lane rule stands: run every replay from inside the worktree under test, and commit a replay tool once it is used for a grade (the memory-on replay was committed in the second change, see P6).
