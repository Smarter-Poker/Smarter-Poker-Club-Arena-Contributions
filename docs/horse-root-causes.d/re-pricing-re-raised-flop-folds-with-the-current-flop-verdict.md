---
legacy-id: P16
group: Process Defects
options: [omahaReraisedFlopFoldIsPriced]
guards: [anOmahaReraisedFlopFoldIsPriced.law.test.ts]
---

### P16. Re-pricing re-raised flop folds with the current flop verdict over-calls (omahaReraisedFlopFoldIsPriced v1 #12472, v2)

- Symptom: the fold leak in re-raised PLO flops is real on matched realised chips (WOO96: one pair at 0.45-0.60 audit equity, calls +67.1 +/- 26.1 bb n 109; two pair +94.4 +/- 45.1 n 26). Re-pricing those folds with the flop facing-bet verdict over-calls: PLO5 heads-up fold 33.3% -> 19.0% against a 40.7% break-even on the memory-on replay; value-only flop bettor at six-max -7.60 +/- 5.57 bb/100 (86 divergent).
- Why: the verdict's value shares are stated, not fitted, and its realization is fitted on the Horses' own calls (circular, see omahaFlopFacingBetEv); its call is right on average where the edge is wide and wrong at the margin. v2 gated the call on an error built from the n of every measured input (people cell, realization fit, equity sample); those n are large, so the gate removed almost nothing (428 of 448 changes kept; 7 of the 8 audit-best-fold calls remained). An n-derived error gate cannot see model error.
- Guard: the option ships dark (Evidence NOT MET, both games, both fields); `anOmahaReraisedFlopFoldIsPriced.law.test.ts` pins fold -> call only and the v2 error test.
- Open: fit the value share and the realization for the folded classes (one pair, two pair in re-raised flop pots) on realised chips, people only, then re-price. It waits for the audit noise-correction verdict (December 3).
- Done (lead-13 FLOP3B, 2026-12-03): `omahaReraisedFlopFoldIsRealisedPrice` fits the folded classes on realised chips and asks no model; matched by made class the leak is far narrower than the audit-equity bands showed (section above).
