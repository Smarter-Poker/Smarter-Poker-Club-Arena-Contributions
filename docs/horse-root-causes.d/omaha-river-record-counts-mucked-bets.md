---
group: Over-Folding In PLO
options: [omahaRiverRecordCountsMuckedBets]
guards:
  [
    anOmahaRiverRecordCountsMuckedBets.law.test.ts,
    anOmahaRiverRecordMuckedBetsIsFast.law.test.ts,
    aForensicHardeningCoActivation.law.test.ts,
    aRecordReadOrWriteUsesTheSharedKey.law.test.ts,
    aRecordReaderKeyHasAWriter.law.test.ts,
  ]
---

### omahaRiverRecordCountsMuckedBets (RV, ported from PR #12256 & forensically hardened 2026-12-07)

- Symptom: against a first-encounter bluffer who bets flop, turn and river with every holding and mucks losing showdowns, the Horses still lost on the river with `omahaPeoplePriorCountsHiddenBets` on (PLO4 +1.36 +/- 0.62 bb/line, PLO5 OOP +2.04 +/- 0.90; river fold rate 73% / 71% vs 44% break-even). His river record held 2 shown value bets and 23 called-and-mucked bets that the river record ignored, making him read as 2-for-2 value and causing more river folds than against a stranger.
- Why and how it got there: `omahaFacingBetPriorIsPeopleMeasured`'s river record read shown bets only (Class K2: unshown called-and-mucked river bets dropped from the opponent's cell). When porting PR #12256 onto `origin/main`, six co-activation defects were also found and fixed at the root: (1) PR #12256 called the retired positional reader `omahaBetReadOwnCellOf` for telemetry, violating `aRecordReadOrWriteUsesTheSharedKey`, mismatching `omahaRecordReadsItsOwnCell`'s barrel line, and mutating `recencyRowsBlended` / `RecordCensus` only when telemetry was on; (2) `omahaFacingBetEvCountMemo` did not key on `riverMuckedBets`; (3) `omahaOwnRecordOf`'s cross-street `pooledZ2` loop summed flop/turn `hidden` counts when `countsHidden` was true on a river read, leaking flop/turn hidden bets into river recency blending even when the bettor had 0 mucked river bets; (4) `omahaBetReadApply`'s census writer emitted `shownAndHidden` only when `inc.bet.hidden === true`, creating orphan read failures on production hands where all called river bettors are tabled; (5) `HorseOptionShadowStage` lacked the `omahaFacingBetEv` + `omahaFacingBetPriorIsPeopleMeasured` companions; and (6) the option lacked its per-hand receipt in `HorseHandOptionReceipts.ts`.
- Fix: `omahaRiverRecordCountsMuckedBets` in `HorseOmahaPeoplePriorHidden.ts` (PLO4/PLO5 cash, heads-up river bet outside re-raised pots, default OFF `=== true`) wires `countsHidden` on the single shared-key `omahaOwnRecordOf` read in `HorseLogic.ts`, tags included hidden counts non-enumerably (`omahaOwnRecordIncludedHidden`), street-scopes cross-street `pooledZ2` hidden counting in `HorseOmahaBetRead.ts`, records `shownAndHidden` writes in the census whenever `shown || hidden`, keys `omahaFacingBetEvCountMemo` on `riverMuckedBets`, adds `withRecordCensusSuspended` in `HorseRecordKey.ts` for RNG- and census-neutral counterfactual per-hand receipt attribution (`omaha_river_mucked_bets_record_changed` in `HorseHandOptionReceipts.ts`), stages `HorseOptionShadowStage` on PLO4/PLO5 river with its parent companions, and extends `HorseGradeHarness.ts` `muckedSeats` listing cleanly to Omaha.
- Guard: `anOmahaRiverRecordCountsMuckedBets.law.test.ts`, `anOmahaRiverRecordMuckedBetsIsFast.law.test.ts`, `aForensicHardeningCoActivation.law.test.ts`, `aRecordReadOrWriteUsesTheSharedKey.law.test.ts`, `aRecordReaderKeyHasAWriter.law.test.ts`.
- Gap (open): production `HandController` tables every called river bettor today (0 of 2,820 mucked in Nov 24-27), so live replay has no divergent production decisions; guarded by harness grades and committed-state law tests until or unless showdown reveal rules change.
