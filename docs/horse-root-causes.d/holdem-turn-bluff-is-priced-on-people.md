---
group: Hold'em
options: [holdemTurnBluffIsPricedOnPeople]
guards: [aHoldemTurnBluffIsPricedOnPeople.law.test.ts]
---

### holdemTurnBluffIsPricedOnPeople (PR #12260)

- Symptom: people fold 38.6% of bets under 0.4 pot after a checked flop where equilibrium folds 22.4% (+3.15 +/- 1.28 bb per bet with no equity); Horses chose the half-pot size 59% of the time there.
- Why: no step priced the turn bluff after a checked flop on people's measured fold by size, so the small size that people over-fold was not chosen on price. Class K6.
- How it got there: no people turn fold table existed before #12260.
- Fix: people's turn fold by size after a checked flop, then his own turn record.
- Guard: `aHoldemTurnBluffIsPricedOnPeople.law.test.ts` real audited nodes (off checks, on bets one size; a station's record turns it back). Bypass: 6 tests fail.
- Gaps: none found.
