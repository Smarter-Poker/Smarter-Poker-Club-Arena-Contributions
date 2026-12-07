---
group: Opponent Records
options: [omahaDeepTurnRealizationIsDynamic]
guards:
  [
    anOmahaWave2AdaptationIsPriced.law.test.ts,
    anOmahaWave2AdaptationIsFast.law.test.ts,
    HorseOmahaBetReadModeSplit.law.test.ts,
  ]
---

### omahaDeepTurnRealizationIsDynamic (horse-recency-wave2, 2026-12-06, ships dark)

- Symptom: deep-stack (150-400bb) turn calls in PLO4/PLO5 cash used fixed position realization constants (0.92 IP / 0.85 OOP or 0.84 / 0.60 under modeSplit) regardless of river SPR, nut redraw outs, or opponent river barreling/check-raising aggression.
- Why and how it got there: `HorseOmahaFacingBetEv.ts` passed static `realizationFactor` / `OMAHA_BET_READ_TURN_REALIZATION` without stack-depth or river-aggression conditioning. Class K5.
- Fix: `HorseOmahaDeepTurnRealization.ts` hooked inside `HorseOmahaFacingBetEv.ts` and `HorseLogic.ts` (`omahaFacingBetEvCount`), reusing already-computed `counted.runout` robustness + O(1) `omahaDrawQuality` nut redraw outs + effective river SPR after call + opponent `r.betCk` / `r.rBet` from `hudStat` (zero extra MC; `OMAHA_BET_READ_TURN_REALIZATION` untouched). Default OFF; Evidence NOT MET.
- Guard: `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsFast.law.test.ts` (ratio 1.67-1.72, limit 4), `HorseOmahaBetReadModeSplit.law.test.ts`.
- Gaps: requires live shadow validation across deep-stack PLO4/PLO5 tables before switch-on.
