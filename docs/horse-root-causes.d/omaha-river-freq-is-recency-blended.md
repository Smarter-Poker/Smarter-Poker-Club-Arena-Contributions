---
group: Opponent Records
options: [omahaRiverFreqIsRecencyBlended]
guards:
  [
    TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts,
    anOmahaRecencyAdaptationIsFast.law.test.ts,
    anOmahaRecencyAdaptationIsPriced.law.test.ts,
  ]
---

### omahaRiverFreqIsRecencyBlended (horse-recency, 2026-12-06, ships dark)

- Symptom: `omahaRiverBetPriorReadsHisFrequency` read undecayed lifetime unopened river first-wager counts (`lc`) strictly one-way (`fold -> call` only), keeping a former high-frequency river bettor permanently priced as loose after recent aggression cooled and never tightening for value-heavy river bettors below people's 34.37% average.
- Why and how it got there: `HorseOmahaRiverFrequencyPrior.ts` intentionally clamped `rate <= f0` to null and `HorseOmahaLifetimeHudAdapter.ts` exposed only lifetime `lc` counters, even though `OpponentHud` already ships 7-day recency-blended `eff` counters in every decision packet. Class K5.
- Fix: additive `hudRecentFirstWagerRecord` (`OpponentHud.ts`) plumbed through `OmahaTurn4bHudProviders.ts` -> `HorseOmahaLifetimeHudAdapter.ts` -> `HorseMind.omahaRecentStabDefenceRecordOf`, plus `omahaRiverFrequencyPriorTwoWay` (`HorseOmahaRiverFrequencyPrior.ts`, clamped to `[0.08, 0.80]`) applied two-way inside `omahaFacingBetEvCount`. Default OFF, Evidence NOT MET pending live shadow against full multi-month production `opponent_hud_profiles`.
- Guard: `anOmahaRecencyAdaptationIsPriced.law.test.ts`, `anOmahaRecencyAdaptationIsFast.law.test.ts` (ratio 1.00, limit 4), `TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts`.
- Gaps: 18-day offline HUD warm-up had tight `lc` vs `eff` alignment (1 PLO4 flip); live shadow needed on full multi-month profiles.
