---
group: How The Guards Were Tested (2026-12-01)
options: []
guards: [aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts]
kind: process
---

## How The Guards Were Tested (2026-12-01)

Bypass test (`l12-harden/mut/bypass.sh`): for each option, every gate `<x>.<option> === true` in non-test `server/src` was replaced with `false` in a scratch worktree of origin/main 7196431f5128, and every test file that names the option was run. Revert test (`l12-harden/mut/targeted.sh`, `targeted2.sh`): the source hunk of a correction was reverted by hand and its law run.

| Option                                     | Bypass: tests failing | Caught by                                                                                   |
| ------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------- |
| omahaFacingBetPriorIsPeopleMeasured        | 15 of 46              | its law (real audited hands) and every option built on it                                   |
| omahaPeoplePriorCountsHiddenBets           | 9 of 40               | only the laws of the options built on it; its own law passed (gap, closed below)            |
| omahaTurnFacingBetPriorIsLineSplit         | 1 of 7                | its law, the real turn states test                                                          |
| omahaFlopPressureCapIsPriced               | 5 of 32               | its law, section 4 (audited heads-up flop decisions), and the flop people-priced equity law |
| omahaFlopFacingBetEquityIsPeoplePriced     | 3 of 6                | its law (real audited decisions)                                                            |
| omahaRiverBetPriorIsPotTypeSplit           | 1 of 11               | its law, real heads-up river bets                                                           |
| omahaRiverBetPriorReadsHisFrequency        | 1 of 7                | its law, real river decisions                                                               |
| omahaMultiwayRiverBetPriorIsPeopleMeasured | 2 of 7                | its law                                                                                     |
| omahaReraisedPotFoldReraiseIsPriced        | 6 of 30               | its law and its real-hands law                                                              |
| omahaFlopRaiseIsPriced                     | 1                     | its real-hands law                                                                          |
| omahaHiddenBetsArePricedAsGiveUps          | 5 of 15               | its law and the give-up indifference law                                                    |
| omahaRiverBluffIsPricedOnBlockers          | 2 of 48               | the river opening real-hands law                                                            |
| omahaRiverBluffIsPricedOnRangeAdvantage    | 2 of 24               | the river opening real-hands law and the opening bluff law                                  |
| omahaMultiwayRiverBluffIsPricedOnBlockers  | 0 of 18               | nothing (gap, closed below)                                                                 |
| omahaRiverBluffIsPricedOnPeopleFolds       | 1 of 8                | the bluff roll law                                                                          |
| omahaRiverBluffRollIsPriced                | 2 of 8                | the bluff roll law                                                                          |
| holdemRiverBluffIsPricedOnPeople           | 7 of 14               | its law (real audited nodes)                                                                |
| holdemTurnBluffIsPricedOnPeople            | 6 of 18               | its law (real audited nodes)                                                                |
| holdemRiverFacingBetPriorIsPeopleMeasured  | 15 of 44              | its law and the river margin law (real recorded river nodes)                                |
| vpipFloorLimpFoldsToARaise                 | 1 of 25               | its law (real production nodes)                                                             |
| vpipFloorLimpOnlyTenHandWindow             | 11 of 45              | its tests (both call sites of `vpipFloorLimpOnlyTenHandWindowOn` replaced)                  |
| omahaLimpReraiseVsIsoRaiser                | 10 of 27              | its law and the reference-return laws                                                       |
| omahaAcesReraiseWhenCommitted              | 1 of 21               | its law, the seeded census in the decision                                                  |
| omahaAcesFoldReraisesWhenCommitted         | 0 of 10               | nothing (gap, closed below)                                                                 |

Revert tests: the #12345 unit fix reverted fails "an average person's record leaves the re-raised cell where it is"; the #12347 double-count fix reverted fails "the give-up class takes the verdict realization, never a second one"; the #12456 shadow-stage fix reverted fails two tests of `aListedOptionInShadowStageNeverChangesTheActedDecision.test.ts`.
