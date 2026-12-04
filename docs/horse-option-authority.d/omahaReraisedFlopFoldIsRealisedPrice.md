# omahaReraisedFlopFoldIsRealisedPrice: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/plo-lead13-01TLQer8/flop3b`. Registered by migration `20261203053554_horse_option_register_reraised_flop_fold_is_realised_price`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaReraisedFlopFoldIsRealisedPrice`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** PLO4 has no table (20 calls and 16 folds in the fit window), so the option never acts there. PLO5 was graded once against bars written before any grade, under two pre-registered readings, because the lead rules on the instrument after the audit noise-correction verdict of December 3: under the fold-rate reading it FAILS (the serving build already folds below the pure-bluff break-even in every judged re-raised flop cell, heads-up 33.3% against 40.7%, and the option moves it to 29.1%, 7.8 SE beyond the serving shortfall); under the realised reading the held-out realised bar passes (+92.3 +/- 54.6 bb per call in the classes it flips, z 1.69, Nov 27 to Dec 2) and so does calibration (z -0.26), but those held-out days are one frequent player's (440 of 442 held-out calls faced him; without him the flipped classes read +2.85 +/- 60.44 bb in sample, n 15), and a bar common to both readings fails: the value-only flop bettor on the re-raised card loses more than the -4.0 bb/100 limit at six-max tables (heads-up wagers -7.96 +/- 3.53, 38 divergent; multiway -8.03 +/- 4.79, 45 divergent) and the heads-up table card is THIN (-1.81 +/- 1.67, 19 divergent, under the 30 the bar asks). It ships dark. This file does not authorize switching the option on: switches are made only by the lead, and the switch tool refuses an `on` while this paragraph does not state the evidence as met for the game.

Built 2026-12-03 by PLO-OWNER lead-13 worker FLOP3B (Claude session 01TLQer8rXJAzZpxbzcp9oxk) on the lead's ruling after `omahaReraisedFlopFoldIsPriced` v1 (#12472) and v2 (#12511) failed: do not re-price the folds with the current model; fit the value share and the realisation on realised chips of the folded classes. Lane record: `plo-lead7-01TLQer8/l13-flop3b/BUILD.md`.

## The Defect It Answers

Lead-12 AUDITALL (14 days, every person) ranked the PLO5 re-raised flop fold facing a person's wager as the largest proven live leak: matched calls +45.3 +/- 9.3 bb (n 870), +65.8 +/- 25.6 against people other than the most frequent one (n 72). The folds come from the priced pressure cap (175 of the still-live audit mistakes against him, 24 against others), the V40 made-class cap (64 / 9), the categorical paired-board fold (42 / 3) and the reference call-or-fold check (49 / 4). The two re-pricing builds failed because the marginal calls were wrong through model error (the stated value share and the realization fitted on the Horses' own calls), not sample error.

## The Fit (Nov 18 to 26 Chicago, people-present PLO5 cash hands)

Class = made type (straight or better, trips, two pair, top pair or overpair, other pair, nothing) x draw (flush draw or eight or more straight outs) x board texture (paired, monotone, open) x stack-to-pot band after the call (under 1, 1 to 3, 3 and up), read from the Horse's own cards and the public board only. Value = chips the Horses' own calls of a person's re-raised flop wager realised from the call on, over the pot after the call. Within-class spread pooled over the classes (0.942 pots); between-class spread measured (DerSimonian-Laird, tau 0.178); each class shrunk toward the fold-weighted level of the fold paths that fold it (fold paths from the served replay receipts). A fold becomes a call only where value minus SE is above 0. 508 calls (+37.5 +/- 8.4 bb), 511 folds.

| fold path             | folds (vs others) | matched-class realised call bb | people's shown value share (above the fold's made type / two pair or better) | flips |
| --------------------- | ----------------- | ------------------------------ | ---------------------------------------------------------------------------- | ----- |
| priced pressure cap   | 187 (34)          | +1.0 +/- 12.3                  | 0.58 / 0.47                                                                  | 8     |
| V40 made-class cap    | 120 (26)          | +9.1 +/- 12.3                  | 0.49 / 0.48                                                                  | 13    |
| paired-board fold     | 26 (4)            | +118.6 +/- 83.6                | 0.43 / 0.93                                                                  | 26    |
| reference check (V38) | 90 (5)            | -8.0 +/- 21.0                  | 0.63 / 0.56                                                                  | 2     |
| other                 | 88 (21)           | +35.2 +/- 27.8                 | 0.55 / 0.55                                                                  | 5     |

54 of 511 folds flip (10.6%): two pair on a flop-paired board at low stack-to-pot (38), pair or top pair with a draw (14), trips on a paired board (2). The largest fold classes stay folds (top pair, no draw, open board, mid stack-to-pot: -0.091 +/- 0.128 pots, 109 folds). Matched by made class, the pressure-cap, V40 and V38 folds realise about 0 when called: the +45 bb was the stronger classes the Horses already call, matched by one-street audit-equity bands (correction recorded in docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md).

## What It Does

PLO4/PLO5 cash (tables and Lightning), the flop, a re-raised pot, facing a wager: when the decision every rule arrives at (`omahaReraisedFlopFoldIsPriced` included) is a fold, the class is looked up; where the table calls, the Horse calls (the whole-stack call stays a whole-stack call); otherwise the fold stands. Never a call to a fold, never a raise, no draw, no identity, the same table for every bettor. The change is recorded per hand (`omaha_reraised_flop_realised_call`).

## What Was Measured

Bars written before any grade (lane BUILD.md, "BARS"); graded once.

| bar                                               | PLO5                                                                                      | verdict              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| B0 flag-off, 28,000 decisions                     | 0 differences                                                                             | PASS                 |
| B1 cost law (limit 1.5)                           | 0.88                                                                                      | PASS                 |
| B2 fold rate vs break-even per cell (reading A)   | every judged cell below break-even with the option off and on (heads-up 33% / 29% vs 41%) | FAIL                 |
| V1 shortfall growth (reading A)                   | heads-up -4.20 +/- 0.54 points (7.8 SE); multiway -3.57 +/- 0.91 (3.9 SE)                 | FAIL                 |
| B5 real added calls                               | +124.8 +/- 46.8 bb (n 16)                                                                 | PASS                 |
| H1 held-out realised (reading B)                  | +92.3 +/- 54.6 bb per call, z 1.69 (70 calls, 52 flipped folds)                           | PASS                 |
| H2 held-out calibration (reading B)               | held-out +0.220 +/- 0.195 pots vs fitted +0.276 +/- 0.104, z -0.26                        | PASS                 |
| B3 value-only, heads-up table (8000 x 2)          | -1.81 +/- 1.67 bb/100, 19 divergent                                                       | THIN (not PASS)      |
| B3 value-only, six-max heads-up wagers (6000 x 2) | -7.96 +/- 3.53 bb/100, 38 divergent                                                       | FAIL (limit -4.0)    |
| B3 value-only, multiway (6000 x 2)                | -8.03 +/- 4.79 bb/100, 45 divergent                                                       | FAIL (limit -4.0)    |
| B4 people-like responder, heads-up / six-handed   | +2.04 +/- 1.74 / +1.69 +/- 3.95 bb/100 (4 / 5 divergent)                                  | PASS                 |
| B4 mirrors, heads-up / 6-max                      | +0.75 +/- 2.13 / +0.77 +/- 1.41 bb/100                                                    | PASS                 |
| B6 audited replay                                 | fixed 0, newly wrong 0 on both repository sets (9 changes, all unjudged)                  | PASS (uninformative) |
| B7 WOO96 what-if (745 nodes)                      | fixed 28, audit-correct folds called 13 (11 on paired boards)                             | PASS (28 >= 26)      |
| B8 direction                                      | 126 changes on 3,050 nodes, all toward the call; 0 call to fold, 0 raises                 | PASS                 |
| B9 behaviour law, bypass                          | an always-off gate fails 2 of 8 tests                                                     | PASS                 |

Diagnostics the lead asked for (not bars): the held-out days are one player's (440 of 442 calls); without him H1 cannot be measured, and in sample his absence leaves the flipped classes at +2.85 +/- 60.44 bb (n 15, calibration z -2.32). The paired-board class: all 26 fit-window paired-board folds are on boards paired on the flop, 22 of them against him, stack-to-pot after the call 0 to 0.68; held out, that class has 13 calls and 33 folds.

## Prior anchor

- Baseline: break-even. A fold is worth 0 from the decision on; the class's call is anchored at 0 and must clear 0 by its own SE, so an unmeasured or thin class stays a fold unless the fold paths' level itself clears it.
- Population weight: PEOPLE-ONLY bettors (a person's re-raised flop wager; Horse bettors never enter the fit); each class is shrunk toward its fold paths' level with weight tau^2 / (tau^2 + SE^2) from the measured between-class and within-class spreads. The population here is on the over-folding side of break-even for a bluffer, and the option only turns folds into calls; it cannot add a fold.
- Own record: no per-opponent record is read. The table is the same for every bettor (no identity); a frequent player's weight in the fit is reported in the diagnostics, not used.
- No unshown cards: the fit reads the deciding Horse's own cards for its own decision, public actions and results, and only cards people showed (for the shown-range share); at decision time the option reads the public state and the deciding Horse's own cards.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer a65e649867c; source placed verdict-only; arm R vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 9; unchanged 2688; unjudged 9; set PLO-hand-audit-2026-11-20-to-24; scorer a65e649867c; source placed verdict-only; arm R vs off; replayed 2697 of 2697

The two repository audit sets are uninformative for this option (memory off; the 9 changes are unjudged). The informative audited replay is the WOO96 set (28 fixed, 13 audit-correct folds called).

## Tests

`server/src/engine/anOmahaReraisedFlopFoldIsRealisedPrice.law.test.ts` (RR-FLOP's 54 real re-raised flop decisions, tables and Lightning, fast and second look; 9 changes per look, all PLO5; an always-off gate fails 2 of its 8 tests), `server/src/engine/anOmahaReraisedFlopRealisedPriceIsFast.law.test.ts` (cost on against off, limit 1.5: 0.88). Flag-off: 0 differences in 28,000 decisions (`scripts/ops/horse-flag-off-check.sh --set full`).
