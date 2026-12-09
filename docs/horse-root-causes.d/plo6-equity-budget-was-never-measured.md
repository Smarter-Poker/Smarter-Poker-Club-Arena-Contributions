---
group: PLO6
options: [plo6EquityBudgetIsMeasured]
guards: [aPlo6EquityBudgetIsMeasured.law.test.ts]
---
### plo6EquityBudgetIsMeasured (PR pending, plo6-bluff 2026-12-08)

Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully; this supersedes the 2026-11-19 "PLO6 never" notes for this option.

- Symptom: PLO6 Horse decisions moved with the Monte Carlo stream more than with any rule. Re-seeding the estimates alone changed 217 of 1,000 PLO6 mirror pairs (lane audit, `plo6-audit/REPORT.md`); on 1,526 real PLO6 person-present Horse facing-bet nodes (30 days, the Horse's own cards) the estimate's SD was 0.040 at the 120-sample budget (0.057 at the governor's 60-sample floor) and 51 nodes sat within 2 SD of the price.
- Why and how: `variantInfo` sets the sample budget per variant by hand ("budgeted for <15ms total"). Six-card scoring is the most expensive path, so PLO6 was given the smallest budget of any game (120; PLO5 170, PLO4 220, NLH 450). The number was never measured against PLO6's decision margins or against what a PLO6 decision costs today (median 1.7 ms, p99 6.1 ms at depth 1). Every later noise fix (`omahaCheapCallEquityIsNodeKeyed`, 3x budget) was scoped to PLO4/PLO5 by the 2026-11-19 "PLO6 never" order, so PLO6 kept the 120-sample estimate everywhere.
- Fix: `HorsePlo6EquityBudget.ts` (default OFF): a PLO6 high cash postflop decision runs at equity depth 2.5 through the existing equity-depth bracket of the second look in `HorseLogic.decideCaptured`; the load governor still applies after the multiplier. 2.5 is the largest depth whose measured decision cost stays under the 3x relative-cost law (depth 3 measured p99 3.08). Determinism stays with `horseEstimatesAreSeededPerNode` (already covers PLO6).
- Guard: `aPlo6EquityBudgetIsMeasured.law.test.ts` (a real PLO6 node draws 2.3-2.5x the option-off Monte Carlo samples and names the option per hand; PLO5, tournaments and preflop are identical; cost < 3x). Proven to fail with the wiring removed (the decision's depth forced to 1): 1 failing test.
- Gap (open): stream dependence that comes from the class-A dice (the unpriced PLO6 roll tables) is untouched by a budget; it is the river and turn roll lanes' work.
