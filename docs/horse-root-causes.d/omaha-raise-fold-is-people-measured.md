---
group: Preflop And The VPIP Floor
options: [omahaRaiseFoldIsPeopleMeasured]
guards: [HorseOmahaPeopleRaiseFold.law.test.ts, anOmahaRaiseFoldIsPeopleMeasuredIsFast.law.test.ts]
---

### omahaRaiseFoldIsPeopleMeasured (lead-12 lane value, ships dark)

- Symptom: Horse heads-up flop raises against people lose -45.54 +/- 4.23 bb a raise at zero equity (n 607); the raise prices folded people at the equilibrium share, while people fold 20.4% to single-raised flop raises (equilibrium 29.5%), 34.5% on the turn (25.8%), 42.9% on the river (24.3%) and about 50 to 66% per multiway answerer (about 30%).
- Why: every Omaha raise price (flop X / (P + A + X), turn/river 1 - price, sampled fold to a bet x fixed scale) had no people level between the opponent's own record and the equilibrium anchor. Class K2 (an anchor read as a measurement).
- How it got there: the flop raise price (2026-11-26) compared the equilibrium with people's flop answers by size only (26.7 to 37.0%, all pot types pooled) and found them within one standard error; the pot-type and street split was never measured.
- Fix: people's measured fold to a raise by street, heads-up or multiway, pot type, size and position (HorseOmahaPeopleRaiseFold.ts), shrunk level by level to the equilibrium, in all three prices behind the option (default OFF; Evidence NOT MET: price and realised raises disagree at the non-nut and draw cells, so the owner rules stay).
- Guard: `HorseOmahaPeopleRaiseFold.law.test.ts` (fails when the flop price ignores the leg on real nodes; the engine reaches the leg on tables and Lightning in both looks), `anOmahaRaiseFoldIsPeopleMeasuredIsFast.law.test.ts`.
