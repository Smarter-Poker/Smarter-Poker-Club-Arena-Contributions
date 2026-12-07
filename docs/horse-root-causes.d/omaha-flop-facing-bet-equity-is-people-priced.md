---
group: Over-Folding In PLO
options: [omahaFlopFacingBetEquityIsPeoplePriced]
guards: [anOmahaFlopFacingBetEquityIsPeoplePriced.law.test.ts]
---

### omahaFlopFacingBetEquityIsPeoplePriced (PR #12362)

- Symptom: production-shaped real-node replay, heads-up single-raised pot facing the preflop raiser's 0.7 to 1.1 pot c-bet: PLO4 folds 65% against 48% break-even (+2.69 +/- 0.47 bb per bet, n 289), PLO5 57% against 47% (+2.30 +/- 0.42, n 683). With opponent memory OFF the cells were closed (PLO4 -0.61 +/- 0.48), so the leak only showed in a memory-on replay.
- Why: with history every bettor gets a PREFLOP range band from his counters, and the sampler's equity on the hands that flip from call to fold falls from 0.499 to 0.387; the flop call-or-fold read that band, not a people-priced range. Class K1.
- How it got there: the history range band is part of the HorseMind record path; the flop check had no people-priced equity to read until the flop cap (#12184) built one.
- Fix: the heads-up single-raised flop call-or-fold reads the people-priced equity of the flop cap (`HorseOmahaFlopFacingBetPeopleEquity.ts`).
- Guard: `anOmahaFlopFacingBetEquityIsPeoplePriced.law.test.ts` "lifts real audited decisions, only in single-raised pots with the bet made heads-up" and "every change is a fold that becomes a call". Bypass: 3 tests fail.
- Gaps: the defect was only visible with opponent memory ON (Process P6 below): no repository test runs a memory-on replay.
