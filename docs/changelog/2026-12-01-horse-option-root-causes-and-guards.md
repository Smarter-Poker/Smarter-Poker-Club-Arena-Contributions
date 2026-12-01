# 2026-12-01: Horse Option Root Causes And Guards

Owner order of 2:24 AM CST: find why each Horse fix broke and how, and harden each one so it cannot regress; keep the method in the repository and in every handoff.

- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`: the method (verify a real source fix, find why it broke and how it got there, harden, record, hand over), one section per PLO4 / PLO5 / No Limit Hold'em cash fix of 2026-11-26 to 2026-12-01 and per process defect, with the guard that fails on revert and the gaps.
- Each guard was tested by bypassing the option's gate in a scratch tree: two options passed every test with the gate bypassed (omahaMultiwayRiverBluffIsPricedOnBlockers, omahaAcesFoldReraisesWhenCommitted) and one passed its own law (omahaPeoplePriorCountsHiddenBets). Each now has a test at the engine's decide that fails when its gate is bypassed.
- New laws: `everyRuntimeJsonImportIsAnEmitRoot`, `no-lane-scratch-is-tracked` (with .gitignore entries), `repo-code-imports-only-inside-the-repository`, `the-root-cause-record-names-live-guards`.
- No decision code changed: tests, laws, .gitignore and documents only.
