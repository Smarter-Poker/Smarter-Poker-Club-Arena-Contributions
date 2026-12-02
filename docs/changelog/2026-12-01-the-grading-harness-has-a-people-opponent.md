# The Grading Harness Has A People Opponent

Date: 2026-12-01. Lane: Horse Decisions, on the owner's order of 2026-12-01 9:13 AM CST. Offline grading code, a data file, two read-only queries, tests and docs. No engine decision changes; no option is switched.

## What Was Missing

`server/scripts/horse-grade.ts` grades a Horse option against other Horses or against a scripted seat. For Hold'em the scripted seats were one that never folds and several that open by a fixed rule. None played like the people on this platform. On 2026-11-28 the dark option `horseSlowplayIsPriced` read +0.08 ± 0.49 bb per 100 hands pooled and gained only against the seat that never folds, while a replay of real hands against people read +2.79 ± 1.18 bb per changed decision. The harness could not tell two versions of the option apart.

## Why

The harness was built (#12212) around the PLO lanes' probes. A people-calibrated responder existed for PLO only (`probe people plo4|plo5`). An older human-calibrated population (`HumanCalibratedPopulation.ts`, 2026-10-08) rests on 5 people with one person at 68.5% of the hands, is inadequate by its own stated minimums, and was never a seat of this harness. `probe people nlh` fell into the PLO responder and threw.

## What Changed

- `server/src/benchmark/PeopleHoldemFrequencies.v1.ts`: people's measured Hold'em cash frequencies and wager sizes, with the source window, the scope, n, the number of people and the top person's count for every cell. 14,141 hands, 87 people, 26,750 decisions, 2026-10-19T00:00Z to 2026-12-01T11:00Z. Counts only: no card, no id.
- `scripts/sql/people-holdem-frequencies-rates.sql` and `-sizes.sql`: the exact read-only statements that produced version 1, so it can be measured again.
- `server/src/benchmark/PeopleHoldemOpponent.ts`: the seat. It folds its weakest share, wagers with its strongest share and calls or checks between, at the measured share of its situation; sizes are drawn from the measured sizes; a cell under 30 decisions is answered by the next wider level. It never asks the production Horse for a decision. Same seed, same play.
- `server/scripts/horse-grade.ts`: `probe people nlh ...` plays the new seat. Every other kind, and `people` on PLO, is untouched; `HorseGradeHarness.ts` is not edited.
- `docs/HORSE-GRADE-PEOPLE-OPPONENT.md`: how to run it, what is and is not measured, the full table.

## Existing Opponents Are Unchanged

The cell `probe caller nlh 2 100 6000 1` with `horseSlowplayIsPriced` ON was run with main's script and with this branch's script on the same tree: both print `horsesOn 451.48 ± 28.78`, `horsesOff 418.91 ± 28.04`, `onMinusNoop 32.57 ± 5.53`, 122 divergent deals, 0 illegal, 0 truncated. Identical in every field but the run time.

## Tests

`server/src/benchmark/PeopleHoldemOpponent.test.ts` (8 tests; the file cannot load on the old code, where neither the seat nor its table exists): the table records its source and adds up level by level; a thin cell is answered by the next wider level and no cell is played on fewer than 30 decisions; one seed gives the same play hand for hand and another seed a different one; no action outside the offered actions and no amount outside the legal range, heads-up and six-handed, with 0 illegal and 0 truncated hands; the played share of folds and wagers matches the measured share in every cell played at least 150 times; a game it was not measured on is refused.

## First Grade With It

`horseSlowplayIsPriced`, bar declared and hashed before the runs: pooled +1.57 ± 0.70 bb per 100 hands at 24,000 deals per cell (z 2.25), a pass by the declared bar and the same sign as the real-hand replay. It is a weak result: the cells disagree across seeds more than their errors allow, and at 6,000 deals the reading was z 1.82. The numbers and the cautions are in `docs/horse-option-authority.d/horseSlowplayIsPriced.UNREGISTERED.md`. The option stays OFF.

## Limits

Frequencies and sizes are measured; hand selection is not. The seat never bluffs and never slowplays. It is one seat among Horses. Heads-up it folds the first-in small blind 80% of the time because people here do (336 of 420). The Horses beat it by about 40 bb per 100 hands heads-up and about 100 six-handed, far more than they beat people, so a grade against it is a comparison of two versions of an option, not a forecast of winnings.
