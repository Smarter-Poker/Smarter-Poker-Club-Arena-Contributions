---
group: Over-Folding In PLO
options: [omahaMultiwayRiverBetPriorIsPeopleMeasured]
guards: [anOmahaMultiwayRiverBetPriorIsPeopleMeasured.law.test.ts]
---

### omahaMultiwayRiverBetPriorIsPeopleMeasured (PR #12287)

- Symptom: multiway river after a checked turn, PLO4 fold 79.5% against 39.5% break-even (+14.4 +/- 3.1, n 44), PLO5 58.2% against 40.3% (+15.3 +/- 5.7, n 98).
- Why: the people-measured prior and the bettor's own record acted heads-up only; a multiway river first bet was priced on the old constant (0.13 / 0.15 / 0.19 by size) against the Horse mean. Class K7.
- How it got there: `OMAHA_EV_PRIOR_BLUFF` (#11020); #12116 scoped its people prior to heads-up.
- Fix: his own shown river bets over people's multiway river cell (nothing changes on a first encounter: people's multiway bluff share 0.17 cannot justify the calls).
- Guard: `anOmahaMultiwayRiverBetPriorIsPeopleMeasured.law.test.ts` "prices only multiway river first bets outside re-raised pots", "his shown river bluffs turn folds into calls, never the reverse". Bypass: 2 tests fail.
- Gaps: none found.
