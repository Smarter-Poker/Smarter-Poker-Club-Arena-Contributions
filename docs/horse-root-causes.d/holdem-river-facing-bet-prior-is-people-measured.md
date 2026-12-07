---
group: Hold'em
options: [holdemRiverFacingBetPriorIsPeopleMeasured]
guards: [aHoldemRiverFacingBetPriorIsPeopleMeasured.law.test.ts]
---

### holdemRiverFacingBetPriorIsPeopleMeasured (PR #12294)

- Symptom: a person's heads-up river bet into one Horse: 0.7 to 1.1 pot folds 72.5% against 46.4% (+11.28 +/- 2.63 bb per bet, n 91); 0.4 to 0.7 pot +10.30 +/- 3.94 (n 81).
- Why: 87% of those folds left `decidePostflop` at the river call verdict (`v38_river_fold`): Monte Carlo equity against the Horse's range read, less one-pair river shades fitted on Horse stack-offs. No step read what a person's river bet is. Class K1.
- How it got there: `v38_river_fold` came with 568cd1863092 (#2739, 2026-09-02).
- Fix: the bettor's own shown river bets over people's measured river cell re-price the fold.
- Guard: `aHoldemRiverFacingBetPriorIsPeopleMeasured.law.test.ts` "real recorded river nodes against people: only fold to call, only with the river prior on". Bypass: 15 tests fail.
- Gaps: none found.
