---
group: Over-Folding In PLO
options: [omahaReraisedPotFoldReraiseIsPriced]
guards:
  [
    anOmahaReraisedPotFoldReraiseIsPriced.law.test.ts,
    anOmahaReraisedPotFoldReraiseIsPriced.realHands.law.test.ts,
  ]
---

### omahaReraisedPotFoldReraiseIsPriced (PR #12201)

- Symptom: of 494 real out-of-position folds to a 3-bet (PLO5, seven days), 345 were heads-up against the 3-bettor; the option's price clears at 139 of them by 6.2 big blinds on average (a model figure). People fold to a 4-bet 0 of 786 (PLO5).
- Why: every re-raised-pot rule priced a standing fold against the CALL only (`HorseOmahaReraisedPotPricedRule`); out of position the call is priced out by the realization, so the fold stood without the 4-bet being asked. Class K6.
- How it got there: the re-raised-pot priced rules (`omahaReraisedPotCallIsPriced`) were built as call-or-fold verdicts.
- Fix: a standing fold becomes the pot re-raise only where EV(re-raise) clears max(EV(call), 0) plus the deadband and the sampling error, on his own 3-bet record behind people's person-level rate.
- Guard: `anOmahaReraisedPotFoldReraiseIsPriced.law.test.ts` and `anOmahaReraisedPotFoldReraiseIsPriced.realHands.law.test.ts` (eleven real folds; "a standing fold becomes the pot re-raise at the largest legal raise-to or stays a fold, never a call"). Bypass: 6 tests fail.
- Gaps: none found.
