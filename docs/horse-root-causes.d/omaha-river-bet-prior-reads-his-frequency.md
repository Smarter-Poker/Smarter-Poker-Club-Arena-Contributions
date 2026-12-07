---
group: Over-Folding In PLO
options: [omahaRiverBetPriorReadsHisFrequency]
guards: [anOmahaRiverBetPriorReadsHisFrequency.law.test.ts]
---

### omahaRiverBetPriorReadsHisFrequency (PR #12305)

- Symptom: single-raised heads-up river, a zero-equity bluff still profits (PLO5 big +14.2 +/- 5.7 bb per bet in position, +20.2 +/- 6.8 out of position; PLO4 mid +11.2 / +16.4), while calling more against the average person loses (-1.1 +/- 5.8 bb, n 47).
- Why: the only lawful lever is the bettor's own record, and a shown-bet record grows slowly; his public river first-bet frequency (non-value 33% below 0.8x people's rate to 56% above 1.2x, 26,823 hands) was not read. Class K2.
- How it got there: #12116 built the record from shown bets only.
- Fix: his frequency, shrunk to people's rate by measured pseudo-opportunities, is the prior of his shown record (`HorseOmahaRiverFrequencyPrior.ts`).
- Guard: `anOmahaRiverBetPriorReadsHisFrequency.law.test.ts` "on real river decisions: off and on without a record decide the same; with a frequent record only folds become calls". Bypass: fails.
- Gaps: none found.
