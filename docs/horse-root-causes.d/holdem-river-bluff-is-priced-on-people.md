---
group: Hold'em
options: [holdemRiverBluffIsPricedOnPeople]
guards: [aHoldemRiverBluffIsPricedOnPeople.law.test.ts]
---

### holdemRiverBluffIsPricedOnPeople (PR #12195)

- Symptom: "NLH cash river: missed profitable bluff" was the top Hold'em chip leak (2026-11-26: 18 decisions, 175 bb). After a checked turn heads-up, Horses bluffed 11.9% against people's 35.5% while people fold 63% against 37% break-even.
- Why: the existing river bluff options priced on `HOLDEM_EMPIRICAL_RIVER_FOLD_TO_FIRST_BET`, a curve of 14,830 Horse answers pooled with 793 people's (72.7% and 79.2% folds where people fold 55.6% and 58.3%). Class K1.
- How it got there: 9ea7cd665362 (#11724, 2026-11-22, "measured NLH empirical priors").
- Fix: people's fold by size and line (`HorseHoldemPeopleRiverFoldTables.json`, people only), then his own lifetime river record by size.
- Guard: `aHoldemRiverBluffIsPricedOnPeople.law.test.ts` "real audited nodes: off checks, on bets one size with its receipt" and "his own river record decides". Bypass: 7 tests fail.
- Gaps: none found.
