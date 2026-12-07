---
group: Over-Folding In PLO
options: [omahaRiverBetPriorIsPotTypeSplit]
guards: [anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts]
---

### omahaRiverBetPriorIsPotTypeSplit (PR #12271, correction #12345)

- Symptom: heads-up, a person's first river bet in a RE-RAISED pot: PLO5 fold 58% against 38% break-even, +32.8 +/- 7.7 bb per bet (n 461); PLO5 re-raised 0.7 to 1.1 pot out of position +61.1 +/- 18.7 (n 68).
- Why (#12271): the people river cell pooled every pot type; people's re-raised-pot river bets hold fewer value hands (pot-size bets 35% in the value region against 64% in single-raised pots). Class K3.
- Why (#12345): inside the new path `omahaPeoplePriorShare` compared the bettor's pot-blind shown river record with the RE-RAISED cell's non-value share; an average person's record then read as a ratio of about 0.417 / 0.551 = 0.76 and undid the split as soon as opponent memory had a record. Class K4.
- How it got there: #12271 (b78ce89e987b) replaced the cell but kept the comparison against the new cell, while the record (`HorseOmahaBetRead`: street x size x line) has no pot type.
- Fix: the record is read against people's share in its own pooled cell; the ratio moves the re-raised cell (0311e0b7b1be).
- Guard: `anOmahaRiverBetPriorIsPotTypeSplit.law.test.ts` "an average person's record leaves the re-raised cell where it is: his record is pot-blind, so it is read against people's pot-blind share" (revert of #12345: this test fails) and "reads real heads-up river bets, and only in re-raised pots" (bypass: fails).
- Gaps: none for this option. The general rule (a record is compared in its own unit) is pinned per option, not repository-wide (see the open gaps).
