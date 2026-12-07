---
group: Opponent Records
options: [omahaSeatRelativeAggressionIsPriced]
guards: [anOmahaWave2AdaptationIsPriced.law.test.ts, anOmahaWave2AdaptationIsFast.law.test.ts]
---

### omahaSeatRelativeAggressionIsPriced (horse-recency-wave2, 2026-12-06, ships dark)

- Symptom: in 6-max PLO4/PLO5 cash, having a loose-aggressive opponent seated immediately to hero's left (acting in position every street) only triggered a binary `lagBullyIpBehind` flag on EP/MP opens, leaving continuous IP aggression unpriced on preflop opens, OOP calls facing 1 open, and OOP flop c-bets.
- Why and how it got there: `HorseLogic.ts` / `HorsePreflop.ts` used only binary `isLagBully` checks without continuous shrunk HUD aggression pricing. Class K5.
- Fix: `HorseOmahaSeatRelativeAggression.ts` (`omahaSeatRelativeAdjustment`) reading shrunk `pf.3bet`, `f.stab.hu`, and `f.rBet.hu` excess across IP opponents, wired into `HorsePreflop.ts` (`seatRelOpenBump`, `seatRelOopCallBump`) and `HorseLogic.ts` OOP flop c-bet realization & frequency trim. Zero effect when unread; default OFF; Evidence NOT MET.
- Guard: `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsFast.law.test.ts` (ratio 1.00, limit 4).
- Gaps: requires live shadow validation across 6-max cash seats before switch-on.
