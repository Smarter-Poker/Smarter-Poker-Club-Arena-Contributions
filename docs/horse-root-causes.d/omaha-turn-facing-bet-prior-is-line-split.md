---
group: Over-Folding In PLO
options: [omahaTurnFacingBetPriorIsLineSplit]
guards: [anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts]
---

### omahaTurnFacingBetPriorIsLineSplit (B, PR #12239)

- Symptom: split by the flop line, a person's 0.7 to 1.1 pot turn bet after a CHECKED-THROUGH flop folded PLO5 heads-up Horses 66.8% against 47.2% break-even (zero-equity bluff +9.9 +/- 2.6 bb per bet, n 337) and PLO4 84.4% against 48.1% (+5.9 +/- 1.5, n 160).
- Why: the facing-bet price read one people cell per size whatever the flop line (value-heavy after a flop bet, bluff-heavy after a checked flop), heads-up only; multiway turn bets kept the old constant. Classes K3, K7.
- How it got there: #12116 fitted the turn cell pooled over lines.
- Fix: `HorseOmahaTurnLinePeoplePrior.ts`: the people cell of his flop line, heads-up and multiway, behind his own shown bets.
- Guard: `anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts` "on, it prices heads-up and multiway turn bets, changes only calls and folds, and folds less after a checked flop" (real turn states, `HorseOmahaTurnLinePeoplePrior.states.ndjson.gz`); "the flop line is read from public actions only". Bypass: 1 test fails.
- Gaps: one test carries the decision-level guard; it asserts a direction on real nodes, so it is kept as is.
