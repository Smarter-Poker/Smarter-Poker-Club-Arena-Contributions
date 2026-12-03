# omahaOpenerFacingThreeBetRealisedPrice: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** One grade on the bars written 2026-12-01 16:13Z (unchanged): PLO5 passes B1, B2, B4, B5, B7, B9, B10 and fails B3 in position (fold 10% -> 11%, heads-up 2% -> 10%, against people's 0%), B6 out of position (17 dropped continues realise +59.1 +/- 51.4 bb, above the kept ones) and B8 (147 audit mistakes fixed, 413 newly wrong, 281 of them in position, mostly calls turned into 4-bets). PLO4 also fails B3 in position and B5. Out of position in PLO5 the option moves the fold rate from 41% to 16% and every aces fold is gone (6 -> 0). This file does not authorize switching the option on: switches are made only by the lead through the delivery path. Game scope key: `horse.omahaGameScope.omahaOpenerFacingThreeBetRealisedPrice`.

Built 2026-12-02 by PLO-OWNER lead-13 worker PREFLOP (session 01TLQer8; scratch `plo-lead7-01TLQer8/l12-preflop/`, BUILD.md from "LEAD-13 WORKER RESUMES"; bars written 2026-12-01 16:13Z before any grade and unchanged).

## What It Does

PLO4/PLO5 cash (tables and Lightning), preflop: the Horse opened and faces exactly one 3-bet (heads-up or multiway), fold legal, chips behind. The final answer is the largest of fold (0), call and the pot-size 4-bet. Each continue is priced by the anchor verdict of the priced defence (`HorseOmahaPreflopReraiseDefence.omahaPreflopDefenceVerdict`: the Horse's exact cards against the 3-bettor's own measured width, his fold share to a 4-bet over the people prior, the fitted realization model; no fixed margin, so the V53 0.10 / 0.05, the PLO5 domination 0.06 and the maniac 0.03 do not enter) plus the realised-chip residual of the branch's own matched class times the chips in play (pot after the call plus effective chips behind). Out of position the call is priced like every branch. Cells an aces option answered stand. Receipts `omaha_opener_three_bet_realised_fold`, `_call`, `_raise`, `_changed` (acted).

## The Measured Table

`HorseOmahaOpenerThreeBetRealisedPrice.data.ts`, generated from 1,778 Horse decisions where the Horse opened and faced one 3-bet from a PERSON (PLO4/PLO5 people-present cash, 2026-11-20 19:12Z to 2026-12-01 15:00Z, the Horse's own stored preflop cards). Residual of a continue = (realised bb from the decision on minus the anchor's EV of the action taken) / chips in play. Three levels, every weight tau^2 / (tau^2 + SE^2) by method of moments, no hand-set prior: level (game, side, branch) shrunk to 0; cell (heads-up or multiway, equity band, SPR band) shrunk to its level.

| level (share of chips in play) | n       | measured                      | after shrinkage |
| ------------------------------ | ------- | ----------------------------- | --------------- |
| PLO5 out of position, call     | 243     | +0.079 +/- 0.023              | +0.066          |
| PLO5 out of position, 4-bet    | 235     | +0.038 +/- 0.039              | +0.024          |
| PLO5 in position, call         | 406     | -0.017 +/- 0.015              | -0.016          |
| PLO5 in position, 4-bet        | 243     | +0.082 +/- 0.041              | +0.051          |
| PLO4 (all four)                | 5 to 29 | all negative, SE 0.07 to 0.33 | -0.02 to -0.24  |

## Why A Branch Mean Cannot Price Hands Outside Its Own Range (lead-13 ruling, 2026-12-02)

Every residual was earned by hands the serving policy sent down that branch: Horses 4-bet their best hands and call the next tier. A branch's level therefore says nothing about hands the policy never sent down it. The residual applies only inside the branch's own observations (the cell has n >= 2 and the node's equity lies inside the cell's observed equity range); anywhere else the anchor prices alone, never the level.

## Root Cause

See `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, section omahaOpenerFacingThreeBetRealisedPrice: fixed V53 constants fitted on 88 hands on 2026-10-24 and never refitted; the lead-12 rebuild's hand-set prior erased the measured out-of-position signal.

## Grades

- Replay: NOT RUN (the repository audited sets hold no preflop decision; B8 was scored on the lane's own-card hand audit of the same 1,778 nodes, below)

One grade on build 43a0bc5c / 1452d2bd (merge of main, code-identical option), lane `l12-preflop` BUILD.md from "LEAD-13 WORKER RESUMES".

| bar                                                                           | PLO5                                                                                                                                                                                                         | PLO4                                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| B1 flag-off, full set                                                         | PASS: 0 of 28,000 differ                                                                                                                                                                                     | same run                                                              |
| B2 behaviour law on 27 real nodes, fast and second look, tables and Lightning | PASS: 9/9; 6 of 6 mutants fail it (gate bypass, empty table, support range, n >= 2, hand-set weight, anchor action)                                                                                          | same law                                                              |
| B3 fold to a person's 3-bet, served to ON (people 0%)                         | FAIL: out of position 41% to 16% (n 982, toward); in position 10% to 11% (n 721, away; heads-up 2% to 10%)                                                                                                   | FAIL: out of position 50% to 34% (n 38); in position 3% to 19% (n 37) |
| B4 exploit that 3-bets every open in position, 6-max                          | PASS: exploit -146.81 +/- 22.96 bb/100 against ON                                                                                                                                                            | PASS: -144.60 +/- 23.35                                               |
| B5 value-only 3-bettor, ON minus no-op                                        | PASS: heads-up -2.36 +/- 3.72, 6-max -3.81 +/- 7.86 (limit -4.0)                                                                                                                                             | FAIL: heads-up -3.97 +/- 2.28, 6-max -7.73 +/- 5.30 (limit -3.0)      |
| B6 realised, kept against dropped continues                                   | FAIL out of position: kept calls +7.6 +/- 9.6 (n 232), kept 4-bets +16.3 +/- 13.2 (n 229), dropped +59.1 +/- 51.4 (n 17); in position PASS: kept 4-bets +14.6 +/- 6.4 (n 579), dropped -17.8 +/- 18.7 (n 53) | too few (n 2 to 17)                                                   |
| B7 mirrors, 12,000 hands each                                                 | PASS: heads-up -0.88 +/- 6.74, 6-max +4.77 +/- 3.86                                                                                                                                                          | PASS: heads-up +10.79 +/- 5.81, 6-max -2.12 +/- 3.07                  |
| B8 audited (own-card audit, judged where served equals recorded)              | FAIL: fixed 147, newly wrong 413 for both games (PLO5 in position 281, out of position 107)                                                                                                                  | PLO4 newly wrong 25                                                   |
| B9 cost                                                                       | PASS: p95 0.77 ms on 1,773 spots, max 13.3 ms, ratio 1.45                                                                                                                                                    | same                                                                  |
| B10 the 9 recorded aces folds                                                 | PASS: served folds 6 to 0 (replay), 3 to 4 to 0 (law)                                                                                                                                                        | none                                                                  |

## What The Numbers Support On Out-Of-Position Calls

PLO5, heads-up, out of position, equity at least 0.50 against his range, SPR under 8: calling a person's 3-bet beats folding in realised chips, and the audit price points the same way (75 audit-mistake 4-bets become calls and 19 folds become calls, all fixed). Multiway out-of-position calls realise above the anchor, but the audit prices the added ones at equity 0.20 to 0.35 as losing 2 to 6 bb (37 newly wrong). Price and result disagree there, so it is NOT PROVEN. In position, the measured 4-bet level turns 322 calls into 4-bets that the audit prices as losing (249 newly wrong). That in-position 4-bet extension is the part that fails.
