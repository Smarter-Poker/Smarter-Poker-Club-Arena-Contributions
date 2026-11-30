# holdemRiverFacingBetMarginIsPeopleMeanError: Authority For The Live Switch

**Evidence NOT MET (2026-11-29): the recalibrated people-like river bettor card failed (-0.92 +/- 0.35 bb/100, -2.6 SE; bar -1 SE); every other pre-registered bar passed, including the memory-on real-node replay (added calls +11.02 +/- 6.47 bb per call against people's shown river bets) and both mirrors.** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`. Read only inside holdemRiverFacingBetPriorIsPeopleMeasured's price: inert unless that option is on. Built 2026-11-29 by PLO-OWNER lead-11 lane nlh (session 01BbZPDk) on the owner's orders of 2026-11-27 ("#1 priority ... the over folding bugs"; "all overfolding fixes for PLO4, PLO5, and No Limit").

**State: OFF** (release default: no switch row; never switched).

Owner orders it rests on: no blanket rules, every threshold is a price; "the stats need to be used against human players, not horses" (own record -> people-only population -> equilibrium anchor); zero unshown hole cards.

## The Defect It Answers

holdemRiverFacingBetPriorIsPeopleMeasured (ON since 2026-11-29 00:09Z) re-prices a Horse's fold facing a heads-up NLH cash river first bet, and calls only when the call's value clears one standard error of the not-top share. That error counts, for a bettor never shown, K_eff ~ 7.3 pseudo-bets: the measured spread BETWEEN bettors (K_own = 9.5 discounted by people's cell). Live 00:09Z to 19:34Z Nov 29 it flipped 49 of 1,634 priced folds (3.0%).

The spread of which bettor he is is not an error of the call's value. The value is linear in his shares, so against a bettor about whom little is known the expected value is the value at the posterior mean; the error of that mean that is not already averaged in is the sampling error of people's measured cell.

Measured (NLH cash, tables and Lightning, 2026-10-22 to 2026-11-29; 390 recorded Horse answers to a PERSON's heads-up river first bet; the deciding Horse's own cards; people's cards only where shown at the showdown):

- Of 220 recorded folds, 60 have a call value above zero at the river prior's own shares; the shipped margin lets 10 through. The 50 it blocks, called against people's SHOWN river first bets of the same size and line, earn +8.89 +/- 6.58 bb per call; the recorded calls of that class realized +7.69 +/- 7.91 (31) and +9.75 +/- 7.77 (19).
- The river prior is calibrated: on 152 recorded calls (bettor's cards shown) it predicted +11.13 bb per call and the calls realized +12.13 (+1.00 +/- 2.93).
- Not every fold is wrong: called against people's shown range all 220 folds lose -5.10 +/- 2.00 bb each; after a checked turn -9.25 +/- 1.62 (the Horse's own checked range loses to people's bets) and in re-raised pots -22.29 +/- 3.83. This option does not touch those (it only lowers the margin; their values are below zero).

## What It Does

Inside `HorseLogic.holdemRiverFacingBetOnPeople`, only when the river prior's price FOLDS: the same shares are priced again with the bets behind their error set to the error of the mean, `HorseHoldemFacingBetPeoplePrior.holdemFacingBetMeanErrorShares`: `n = people.n x ((K_own + m) / K_own)^2`, `people.n` the river prior's own people cell (finest cell bets + 20 pseudo-bets), `m` his shown bets in the cell, `K_own = 9.5` (measured). A stranger (`m = 0`) is priced on people's cell's sampling error; as his record grows his own bets dominate the mean and the people term fades. `n` is never smaller than the river prior's own, so the margin is never wider. When the call clears, the fold becomes a call (receipt `holdem_river_people_prior_mean_error_call` beside `holdem_river_people_prior_call`). Scope, regions, shares and the record are the river prior's: NLH cash table and Lightning, one board, heads-up at the bet, the river's first bet, fold to call only; it never folds a call, never raises, prices nothing facing a raise. No clamp, no floor, no size rule: a call still needs value above the error of its own estimate.

Off (absent, false or a truthy non-boolean), or with the river prior off: nothing here is read; byte-identical.

## Prior anchor

- Unchanged from holdemRiverFacingBetPriorIsPeopleMeasured: equilibrium `s / (1 + 2 s)`, people's measured river first bets (people only, shown cards only), his own shown river bets against `K_own = 9.5` measured pseudo-bets.
- What changes is only the error the call must clear: people's sampling error (people's cell), carried through his record.

## Grades

Fixed harness (`server/src/benchmark/HorseGradeHarness.ts`, forked worlds, own stores including the bet-read store, built-in same-seed no-op; every no-op arm read 0.00 with 0 divergent deals). Base = the live switch rows of 2026-11-29 19:55Z in both arms (holdemRiverFacingBetPriorIsPeopleMeasured ON); ON adds this option. Bars written before the first grade; seeds are the river prior's own (no seed added after a result). ON minus the same-seed no-op, bb/100, 100 bb stacks. Lane probes in `plo-lead7-01TLQer8/l11-nlh/src` (copies of lane nlof2's `grade-nlh.mts`, `ofe.mts`, `ofe-ft.mts` and lane nlt's `ofe-d.mts`).

| card                                                                                               | seeds      | result                                                                                | bar            | verdict  |
| -------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------- | -------------- | -------- |
| value-only river bettor (0.8 pot only with a hand beating 88% of holdings), HU, 8,000 deals a seed | 211, 212   | 0.00 (0 deals changed), -0.77 +/- 0.77 (1); pooled -0.39 +/- 0.39                     | at least -3.0  | pass     |
| people-calibrated river bettor as run                                                              | 211, 212   | +1.65 +/- 2.07, +0.05 +/- 0.32; pooled +0.85 +/- 1.05                                 | at least -1 SE | pass     |
| the same card re-solved to people's 63 / 13 / 24%                                                  | 211, 212   | -1.25 +/- 0.52, -0.58 +/- 0.46; pooled -0.92 +/- 0.35 (-2.6 SE)                       | at least -1 SE | **FAIL** |
| league mirror heads-up, 8,000 pairs a seed                                                         | 311, 312   | +1.28 +/- 4.26, +1.36 +/- 4.04; pooled +1.32 +/- 2.94                                 | at least -2 SE | pass     |
| league mirror 6-max, 4,000 pairs a seed                                                            | 311 to 314 | +0.43 +/- 1.55, +2.08 +/- 1.54, -1.86 +/- 1.21, +0.59 +/- 1.51; pooled +0.31 +/- 0.73 | at least -2 SE | pass     |

Bluffer cards (the bot's zero-equity result per line, two seeds pooled except ftk): river bluffer with production mucking and memory on -10.29 to -10.42 +/- 0.33 (river every-Horse-folds 8.7% to 8.0%, break-even 44%); memory off -4.29 to -4.36 +/- 0.29; FIRST ENCOUNTER (no memory, no record) -0.75 +/- 0.27 to -2.21 +/- 0.28, river every-Horse-folds 49.5% to 41.4% (break-even 44%); flop and turn barrel giving the river up unchanged (-2.79 +/- 0.24); delayed turn stab plus river barrel +1.04 to +0.91 +/- 0.32 (river 16.3% to 13.2%; its turn fold-through 77.7% is untouched); delayed turn stab giving the river up unchanged (+2.23 +/- 0.28).

What the failed card says: against a bettor whose river make-up is people's overall mix in EVERY cell, the calls the lower margin adds lose about 1 bb/100; people's thin cells whose shown bets read bluffier than the overall mix (0.7 to 1.1 pot after his own turn bet: 15 shown bets, 40% bottom) are priced above what that bettor holds. The real-node replay reads the same cells the other way (added calls +11.02 +/- 6.47 bb against people's shown bets), but the bar is the card's and it failed.

## Replay

Real-node replay with memory on (production-shaped learner): 390 recorded Horse answers to a PERSON's heads-up NLH cash river first bet, 2026-10-22 to 2026-11-29, the deciding Horse's own cards only; opponent memory as of each decision over every has_human NLH hand, and the whole bet-read store as of each decision in its 72 h window from every NLH cash person hand; base = the live switch rows; seeds 1, 7, 42. 22 nodes fold to call, none the other way. Fold 58.7% to 53.2% (break-even 36.8%); after his own turn bet 46.0% to 34.6% (break-even 33.0%), a zero-equity bluff there +3.51 +/- 3.49 to -3.61 +/- 3.40 bb per bet; 0.7 to 1.1 pot after his turn bet 68.7% to 49.0% (break-even 45.5%), +11.56 +/- 5.86 to -2.72 +/- 6.02; after a checked turn 70.5% to 69.9% (unchanged, +7.67 +/- 1.26: range shape, not a price); re-raised pots unchanged. The added calls against people's shown river first bets of the same size and line (bootstrap over those bets): +11.02 +/- 6.47 bb per call; where the recorded action was a call (bettor's cards shown): +36.72 +/- 28.94 (4).

- Replay: NOT RUN (the NLH cash audit sets hold no exact-tier river fold for a fold-to-call option to be scored on)

The real-node replay above stands in for it.

## Speed

Relative cost law: an applicable decision with the option on costs 1.01 times the river prior alone (0.42 ms against 0.42 ms; `aHoldemRiverFacingBetMarginIsPeopleMeanError.law.test.ts`, limit 16). Flag-off: `scripts/ops/horse-flag-off-check.sh da0b17fbad7e ad4fdef9ac56 --set full` = 0 differences in 28,000 decisions (same action, amount, full decision JSON and receipts).

## Limits

- River only, heads-up at the bet, first bet only, fold to call only, and only where the river prior already priced the call above the fold.
- It does not close the checked-turn line or re-raised pots: there the folded hands lose to people's shown bets (range shape).
- Never ON without holdemRiverFacingBetPriorIsPeopleMeasured ON.
- People's river cells are small (cash 144 shown bets in the fitted table); the error of their mean is the margin, so a mis-fit cell is the risk the mirrors and the people card check.

## What On Needs

Ships dark (lead-11 ruling 2026-11-29 3:20 PM CST): the failed people2 card stays recorded and is not waived; a live shadow read against people is the arbiter. ON needs at least 20 people-present fold-to-call changed re-decisions in the shadow stage (heads-up NLH cash river first bets, the river prior ON) whose realised chips against people are not below 0 by more than 2 standard errors, and the heads-up river fold-through of people's first bets after their own turn bet not below break-even. Until then Evidence stays NOT MET.

## Rollback

Set the switch row off (`node scripts/ops/horse-option-switch.mjs set holdemRiverFacingBetMarginIsPeopleMeanError off`); workers follow within two minutes. Rollback triggers for a live trial: its added calls (`holdem_river_people_prior_mean_error_call`) losing more than 2 standard errors below zero after 30 against people; the heads-up river fold-through of people's first bets after their own turn bet falling below break-even over 40 or more bets; any error or breaker receipt.
