---
group: Zero Bluffs And Random Bluffs In PLO
options: [omahaRiverBluffIsPricedOnBlockers, omahaRiverBluffIsPricedOnRangeAdvantage]
guards:
  [HorseOmahaRiverOpeningBet.realHands.law.test.ts, anOmahaOpeningBluffIsPricedOnPeople.law.test.ts]
---

### omahaRiverBluffIsPricedOnBlockers and omahaRiverBluffIsPricedOnRangeAdvantage

- Symptom: heads-up river probe and barrel out of position under-bluffed: PLO5 probe 20.5% against people's 34.2% (zero-equity bluff +29.2 +/- 7.1 bb per bet).
- Why: the river bluff paths were fixed-frequency rolls; a final check of a hand with no value was never priced against the opponent's fold, so the price never produced a bluff. Class K6.
- How it got there: the baseline river bluff range of 57d9c627a68f (#9803, 2026-11-06) is a frequency table; the priced openings came with d99330ffd5ef (#12088) and d2fe27cb1310 (#12127).
- Fix: `HorseOmahaRiverOpeningBet.ts` and `HorseOmahaOpeningBluff.ts`: a final check becomes the best-priced bluff only when the math clears the binomial error of his fold rate AND the blockers (or the range advantage) hold.
- Guard: `HorseOmahaRiverOpeningBet.realHands.law.test.ts` (audited nodes: "the blocker bluff on people's measured fold: most bets are the audit's bet, few are newly wrong"; "the range-advantage river bluff makes no bet the audit calls a check"); `anOmahaOpeningBluffIsPricedOnPeople.law.test.ts` "on real audited river nodes every change is a check into a bet". Bypass: 2 tests fail for each.
- Gaps: none found.
