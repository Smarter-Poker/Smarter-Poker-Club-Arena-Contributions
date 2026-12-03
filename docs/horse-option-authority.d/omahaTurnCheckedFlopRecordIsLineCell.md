# omahaTurnCheckedFlopRecordIsLineCell: Authority For The Live Switch

**State: OFF** (registered by migration 20261129201656, no switch row). **Evidence NOT MET**: the option alone does not close the checked-flop cells (memory-on real-node replay: PLO5 single-raised 0.7-1.1 pot +2.97 +/- 0.97 bb per zero-equity bet, PLO4 +3.50 +/- 0.84) and fails the fixed-harness people-calibrated responder in PLO4 (-0.54 +/- 0.31 bb/100, -1.7 SE; bar -1 SE). With `omahaHiddenBetsArePricedAsGiveUps` (corrected in the same pull request) the 0.7-1.1 pot cells close (PLO5 +1.89 +/- 0.98, PLO4 +1.63 +/- 0.90) but the pair fails the people-calibrated responder in PLO5 (-0.61 +/- 0.55, -1.1 SE) and the heads-up mirror in PLO4 (-5.95 +/- 2.34, -2.5 SE); PLO4 single-raised 0.4-0.7 pot (+3.40 +/- 1.23, n 32) and PLO5 re-raised (+15.37 +/- 4.21, n 204) stay open. Do not switch on.

Built 2026-11-29 by PLO-OWNER lead-11 worker TURN (session 01BbZPDk) for the heads-up turn over-fold after a checked flop (HANDOFF-NEXT P1; Dan's order of 2026-11-27 4:48 PM: "#1 priority ... are the over folding bugs ... not just multiway, but also heads up"). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaTurnCheckedFlopRecordIsLineCell`; compiled scope 0 = PLO4 and PLO5). It acts only with `omahaPeoplePriorCountsHiddenBets` on (it is ON).

## The Defect It Answers

`omahaPeoplePriorCountsHiddenBets` prices a person's heads-up turn bet after a CHECKED-THROUGH flop on people's checked-flop cell (`turn|<game>|hu|<size>|x`, hidden bets counted) and moves it by the bettor's own record: his not-value rate over people's not-value rate in that same cell (`omahaPeoplePriorShare`, step 1). The record it passed was `omahaBetReadOwnCellOf(..., laterBarrel = false)`: every first turn bet he made of the size, after his own flop bet, after a checked flop and after another player's flop bet. People bet the turn after their own flop bet with far more value than after a checked flop (people's heads-up turn cells, not-value in the record's unit, hidden counted: big b .483 / c .591 / x .686; mid b .539 / c .673 / x .922), so for an average person the all-lines record reads value-heavy against the checked-flop reference and his checked-flop non-value share is cut as his record grows. The bet-flop line has no such mismatch: it already reads his barrel cell (`cells2`).

Real-node replay with opponent memory on (production-shaped learner, l10-plx `replayD` recipe; Oct 27 to Nov 27 nodes, the deciding Horse's own cards only, seeds 1/7/42; serving rows of 2026-11-29 19:3xZ on main da0b17fb), per-node decomposition of the verdict (PLO5, single-raised pot, flop checked through, turn bet 0.7-1.1 pot, person bettor, 117 decisions): people prior .629; with his all-lines record .546 (his all-lines record 76.6 bets shown or hidden, 43% value); with his checked-flop record .634 (29.1 bets, 25% value). The turn verdict has no sampler equity, preflop range band or min() with a people price (the flop's PLX root): the record ratio is the opponent-memory input on this street.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), heads-up, the turn, a first bet (never a raise), inside `omahaPeoplePriorCountsHiddenBets`' price where its people cell is the checked-flop one (hidden key split `x`), single-raised and limped pots: the bettor's own record is his checked-through cell (`omahaBetReadOwnCheckedCellOf`: his first turn bets of the size made after a checked flop, the cell `omahaBetReadModeOf` already reads for line `x`), in the same unit and with the same hidden-bet counting. Not in a re-raised pot. Everything else of the price (people cell, balanced share, 8 pseudo-bets, realization, rake, margin) is unchanged.

No clamp, no size rule, no identity input (the same read for every bettor), no unshown card. The price decides: a fold may become a call and, for a bettor whose checked-flop bets are MORE value-heavy than his other bets, a call a fold. PLO6, tournaments, the flop, the river, raises, multiway pots, the bet-flop and other-player-bet lines and re-raised pots are untouched. Receipts `omaha_turn_checked_flop_record_read`, `omaha_turn_checked_flop_record_call`. Staged for shadow re-decision on the turn.

## What Was Measured

Real-node replay, opponent memory on (production-shaped learner: `l10-plx/src/replayD.mts` recipe with a node tag, `--history chooser/hist --betread plo-defence/people/data2`; l8-ofb turn jobs 0-7, Oct 27 to Nov 27; serving switch rows read 2026-11-29 19:3xZ on main da0b17fb; seeds 1/7/42 majority; event = a PERSON's first turn bet heads-up with a Horse to answer; zero-equity bluff bb per bet = fold ? pot : -bet). Arms: serving; E = `omahaHiddenBetsArePricedAsGiveUps` as corrected in the same pull request (no re-raised key); X = this option; X+E. Bar: not more than +2 SE above zero.

| heads-up, flop checked through, turn bet | n   | break-even | fold serving / E / X / X+E | bluff serving   | E               | X               | X+E                                       |
| ---------------------------------------- | --- | ---------- | -------------------------- | --------------- | --------------- | --------------- | ----------------------------------------- |
| PLO5 single-raised, 0.7-1.1 pot          | 122 | 48%        | 66 / 61 / 61 / 57%         | +3.80 +/- 0.95  | +2.96 +/- 0.97  | +2.97 +/- 0.97  | +1.89 +/- 0.98 (z 1.9)                    |
| PLO5 single-raised, every size           | 148 | 45%        | 61 / 57 / 57 / 53%         | +3.50 +/- 0.84  | +2.58 +/- 0.85  | +2.59 +/- 0.85  | +1.70 +/- 0.86 (z 2.0)                    |
| PLO4 single-raised, 0.7-1.1 pot          | 83  | 48%        | 72 / 59 / 69 / 58%         | +4.04 +/- 0.81  | +1.78 +/- 0.89  | +3.50 +/- 0.84  | +1.63 +/- 0.90 (z 1.8)                    |
| PLO4 single-raised, 0.4-0.7 pot          | 32  | 35%        | 62 / 59 / 59 / 59%         | +3.85 +/- 1.21  | +3.40 +/- 1.23  | +3.40 +/- 1.23  | +3.40 +/- 1.23 (OPEN)                     |
| PLO4 limped, 0.7-1.1 pot                 | 56  | 49%        | 84 / 82 / 84 / 77%         | +1.64 +/- 0.25  | +1.55 +/- 0.26  | +1.64 +/- 0.25  | +1.34 +/- 0.28 (accepted limped residual) |
| PLO5 re-raised, 0.7-1.1 pot (untouched)  | 204 | 47%        | 61 / 61 / 61 / 61%         | +15.37 +/- 4.21 | +15.37 +/- 4.21 | +15.37 +/- 4.21 | +15.37 +/- 4.21 (OPEN)                    |

The option alone moves 11 decisions (PLO4 4 of 226, PLO5 7 of 159 single-raised and limped checked-flop turn decisions; all 11 single-raised), all fold -> call; 0 decisions on the bet-flop and other-player-bet lines, 0 in re-raised pots, 0 raises. It does not close a cell alone; with E it closes the 0.7-1.1 pot cells of both games. What is left in PLO4 0.4-0.7 pot (n 32): 18 of 19 folds have negative EV by 1.7 bb on average (pWin .17, 11 at the paired-board realization cap): the Horse's own checked range is weak there. PLO5 re-raised: E's re-raised key would close it but its added calls lost on the real hands (see E's file).

Over-call bar (corrected, three parts): (i) no heads-up turn cell's fold rate falls below break-even by more than 2 SE where serving's did not (this option changes nothing off the checked line; with E the bet-flop mid cells read PLO4 22% vs 34%, n 41, 1.85 SE, PLO5 25% vs 34%, n 48, 1.4 SE): PASS; (ii) fixed-harness value-only bettor below; (iii) real added calls (the option adds a call where the recorded Horse called; realised bb from the call on): X +3.05 +/- 11.85 (n 2), X+E +11.47 +/- 14.22 (n 6): not negative, thin.

Fixed harness (grade worktree = this branch's engine + Omaha muck listing, local only; base = serving rows 2026-11-29 + runtime settings v18 game scopes; ON minus same-seed no-op, bb/100, 2 seeds pooled; every no-op 0.00 with 0 divergent deals; bars written before the run):

| card (bars written before the run)                         | game | this option alone                 | this option + corrected E           |
| ---------------------------------------------------------- | ---- | --------------------------------- | ----------------------------------- |
| value-only bettor (limit -3.0 PLO4 / -4.0 PLO5)            | PLO4 | -0.34 +/- 0.14 PASS               | -0.84 +/- 0.74 PASS                 |
|                                                            | PLO5 | -0.01 +/- 0.30 PASS               | -0.72 +/- 0.52 PASS                 |
| people-calibrated responder (>= -1 SE)                     | PLO4 | -0.54 +/- 0.31 (-1.7 SE) FAIL     | +1.05 +/- 0.66 PASS                 |
|                                                            | PLO5 | +0.36 +/- 0.29 PASS               | -0.61 +/- 0.55 (-1.1 SE) FAIL       |
| mirror heads-up, seeds 311/312 (>= -2 SE)                  | PLO4 | +2.74 +/- 2.15 PASS               | -5.95 +/- 2.34 (-2.5 SE) FAIL       |
|                                                            | PLO5 | -3.82 +/- 2.78 PASS               | -1.67 +/- 3.26 PASS                 |
| mirror 6-max, seeds 311/312 (>= -2 SE)                     | PLO4 | -0.29 +/- 0.50 PASS               | -0.04 +/- 0.87 PASS                 |
|                                                            | PLO5 | -1.14 +/- 0.65 PASS               | -1.36 +/- 1.14 PASS                 |
| give-up bluffer bot ftk (flop + turn), bb/line, change     | PLO4 | +0.00 +/- 0.52 PASS (not reached) | -0.47 +/- 0.51 PASS (bluffer -1.23) |
|                                                            | PLO5 | +0.00 +/- 0.62 PASS (not reached) | -0.72 +/- 0.63 PASS (bluffer -1.98) |
| three-street bluffer bot bp (production muck rule), change | PLO4 | +0.00 +/- 0.91 PASS (not reached) | -0.51 +/- 0.92 PASS (bluffer -6.14) |
|                                                            | PLO5 | +0.00 +/- 1.06 PASS (not reached) | -0.36 +/- 1.08 PASS (bluffer -6.44) |

The option alone passes every card in PLO5 and fails the people-calibrated responder in PLO4; the pair fails the people-calibrated responder in PLO5 (by 0.1 SE) and the heads-up mirror in PLO4. The people-calibrated responder answers bets at people's measured rates but bets as the production Horse, so its card prices this option against a Horse-style bettor's checked-flop record; the failure is recorded, not waived. The bots never bet the turn after a checked flop, so the option alone does not reach them.

Speed (relative-cost law, 40 real heads-up checked-flop turn decisions where it applies): on 7.89 ms vs off 7.80 ms per decision telemetry off (ratio 1.01), 8.05 vs 8.07 telemetry on (1.00), limit 3. Flag-off: 0 differences in 28,000 decisions (head bddacf0d vs main da0b17fb, set full).

## Watch And Rollback

- Roll back (switch off) if changed decisions against people (turn calls the option adds after a checked flop) lose by 2 SE after 30, or any changed decision falls outside a heads-up single-raised or limped checked-flop turn bet, or any breaker, error or decision over 50 ms appears in the shadow read.

## Prior anchor

- Baseline: unchanged. The prior is `omahaPeoplePriorCountsHiddenBets`' (people's hidden-corrected checked-flop cell, blended toward the equilibrium anchor behind a thin cell by 30 pseudo-bets); this option fits nothing.
- Population weight: unchanged (people's checked-flop cell, people-only data).
- Own record: his own public record of the SAME line (first turn bets after a checked flop, shown, with hidden bets counted as the cell counts them), 8 pseudo-bets at people's rate as before; it dominates as it grows.
- No unshown cards: the record is learned from public actions and cards shown at showdown; at decision time only the deciding Horse's own cards.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm X vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm X vs off; replayed 2697 of 2697
- Note (2026-11-29): arm X = serving rows of 2026-11-29 19:3xZ + this option, opponent memory off; the audited sets hold no decision this option changes (the arm with the corrected give-up price as well, XE, also changes 0 judged rows): the bar (fixed >= 2 x newly wrong) is met trivially and says nothing. The evidence is the memory-on real-node replay and the fixed harness above.
