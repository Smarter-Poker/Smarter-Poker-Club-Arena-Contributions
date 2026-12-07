---
group: Opponent Records
options: [omahaSmallBetRangeIsProtected]
guards:
  [
    anOmahaWave2AdaptationIsPriced.law.test.ts,
    anOmahaWave2AdaptationIsFast.law.test.ts,
    TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts,
  ]
---

### omahaSmallBetRangeIsProtected (horse-recency-wave2, 2026-12-06, ships dark)

- Symptom: live Horse small flop bets (< 0.40 pot) contain only 13.4% strong hands (trips+) vs 35.9% at half-pot (turn 26.9% vs 51.3-57.7%), creating an exploitable size tell where aggressive regulars raise small bets 18.9% vs 9.1% people and Horses fold 69.2% vs 52.7% break-even.
- Why and how it got there: postflop value rules sized strong hands up to half/three-quarter/pot while V4/V38 c-bets sized weak hands at 0.28-0.35 pot with no counter-pricing of opponent small-bet raise rates. Class K5.
- Fix: `HorseOmahaSmallBetRangeProtection.ts` wired in `HorseLogic.ts` (`wagerRulesNode`) with two strictly priced legs on people-only `OMAHA_THIN_VALUE_PEOPLE` shrunk with injected `hudStat` (`f|t.fBet|rBet.s|m|l`): up-sizes exposed weak small bets (< 0.40 pot) to half-pot when `EV(half) - EV(small) > SE`, and protects small bets (0.33 pot) with non-vulnerable strong hands only when facing an aggressive small-bet raiser (never traps calling stations). Zero extra MC; default OFF; Evidence NOT MET.
- Guard: `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsFast.law.test.ts` (ratio 1.15-1.20, limit 4), `TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts`.
- Gaps: requires live shadow validation and size-tell monitoring via `horse-regime-and-tell-report.mjs` before switch-on.
