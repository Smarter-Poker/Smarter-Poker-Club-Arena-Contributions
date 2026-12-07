---
group: Gaps Closed In This Change
options: []
guards:
  [
    anOmahaPeoplePriorCountsHiddenBets.law.test.ts,
    anOmahaMultiwayRiverBluffIsPriced.law.test.ts,
    anOmahaAcesFoldReraisesWhenCommitted.law.test.ts,
    server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts,
    tests/no-lane-scratch-is-tracked.law.test.ts,
    tests/repo-code-imports-only-inside-the-repository.law.test.ts,
    tests/the-root-cause-record-names-live-guards.law.test.ts,
    server/src/benchmark/MemoryOnRealNodeReplay.test.ts,
    server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts,
    tests/an-on-option-names-its-changes-per-hand.law.test.ts,
    tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts,
    server/src/engine/aLaneOptionNamesItsChangesPerHand.law.test.ts,
  ]
kind: process
---

## Gaps Closed In This Change

1. `anOmahaPeoplePriorCountsHiddenBets.law.test.ts`: the option at the engine decision on real turn nodes (fold to call only; re-raised pots unchanged).
2. `anOmahaMultiwayRiverBluffIsPriced.law.test.ts`: the three-way river bluff at the engine decision on real three-way river nodes.
3. `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`: the fold twin at the engine decision on pinned engine folds (the census no longer stands alone with nothing reached).
4. (retired in the second change as a duplicate of `server/src/engine/aRuntimeSourceImportsOnlyEmittedJson.law.test.ts`, which the lane precheck now runs).
5. `tests/no-lane-scratch-is-tracked.law.test.ts` and `.gitignore`: lane scratch cannot be tracked.
6. `tests/repo-code-imports-only-inside-the-repository.law.test.ts`: repository code imports only from its own checkout.
7. `tests/the-root-cause-record-names-live-guards.law.test.ts`: this file keeps the method, names only test files that exist, and keeps a section for every option it lists.
8. Second change (2026-12-01): `server/src/benchmark/MemoryOnRealNodeReplay.test.ts` with the committed memory-on replay (P6); `server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts` (rolled bluff sites); the imports law refuses a variable path in grade and replay tooling (P5); the lane precheck runs the new laws and compiles at 8 GB.
9. Third change (2026-12-02, lead-13 worker KIT, hardening audit of the PRs merged on 2026-12-01, `plo-lead7-01TLQer8/l13-kit/HARDENING-MATRIX.md`): sections for `omahaFlopTurnBluffIsLinePriced` and `omahaBarrelPlanRollIsPriced`; P9 names its guard; P17 with `tests/an-on-option-names-its-changes-per-hand.law.test.ts`; `tests/the-root-cause-record-names-live-guards.law.test.ts` now also fails when an option section heading is dropped from its covered list or a covered option loses its section; P18 with `.github/workflows/the-pair-list-matches-main-on-the-merge-result.yml` and `tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts`.
10. Fourth change (2026-12-03, lead-13 worker RECEIPTS): the seven owed per-hand receipts (P17) and `server/src/engine/aLaneOptionNamesItsChangesPerHand.law.test.ts` (real-node corpus law per option; registry ON-capable options need a per-hand receipt or a place on a closed list). On the merge with main the registry part refused `omahaRaisedOwnBetReadsRaiserRecord` (#12514, merged ON-capable 2026-12-03 19:16Z with no per-hand receipt): its fold -> call now records `omaha_raised_own_bet_record_call` at its source and the corpus law runs on its 87-node fixture (the law caught the eighth before it could go ON; it was not added to the closed list).
