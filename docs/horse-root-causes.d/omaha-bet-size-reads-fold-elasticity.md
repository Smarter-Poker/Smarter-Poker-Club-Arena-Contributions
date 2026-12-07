---
group: Opponent Records
options: [omahaBetSizeReadsFoldElasticity]
guards: [anOmahaWave2AdaptationIsPriced.law.test.ts, anOmahaWave2AdaptationIsFast.law.test.ts]
---

### omahaBetSizeReadsFoldElasticity (horse-recency-wave2, 2026-12-06, ships dark)

- Symptom: river opening and flop/turn V38 opening bet rules pooled an opponent's small-bet (`fb.sm`) and big-bet (`fb.bg`) fold counts into one scalar multiplier, blinding sizing choice to elastic callers vs inelastic folders.
- Why and how it got there: `omahaRiverOpeningFoldMultiplier` summed `foldSmall` and `foldBig` into one `m`, and V38 used a flat MDF curve. Class K5.
- Fix: `HorseOmahaSizingElasticity.ts` (`omahaSizingFoldElasticity`) keeping small (< 0.50 pot) and big (>= 0.50 pot) fold records independent and linearly interpolating `m(potFrac)` between 0.35 and 0.85 pot, wired into both `HorseOmahaRiverOpeningBet.ts` and `HorseLogic.ts` V38 HU flop/turn opening bets. Default OFF; Evidence NOT MET.
- Guard: `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsFast.law.test.ts` (ratio 0.98-1.01, limit 4).
- Gaps: requires live shadow validation across HU opening spots before switch-on.
