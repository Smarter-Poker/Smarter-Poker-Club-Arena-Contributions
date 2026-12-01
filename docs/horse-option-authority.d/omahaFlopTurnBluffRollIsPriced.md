# omahaFlopTurnBluffRollIsPriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261129205843_horse_option_register_bluff_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaFlopTurnBluffRollIsPriced`.

**Evidence NOT MET (2026-11-29).** The price it hands the flop and turn to (the V38 EV engine: equity x realization against minimum defence x his read, no people level) over-states people's folds in PLO5: V38's own recorded heads-up flop bets against people fold 15% against a 24% break-even (-6.67 +/- 1.81 bb a bet, n 160), and with this option the memory-on replay raises bluff-class bets in the PLO5 heads-up flop c-bet cell from 62.4% to 74.7% where a zero-equity bet against people loses -5.20 +/- 1.78 bb (n 460). Do not switch it on. The remedy is a people-measured fold model inside V38 for the flop and the turn that keys on no identity (the existing `omahaFoldModelFittedOnPeople` is person-keyed and cannot be used); then this option can be re-graded. Re-graded 2026-12-01 as the pair with `omahaFlopTurnBluffIsLinePriced` (below): the memory-on replay and every harness card pass, but the replay on real audited decisions fails (pair: fixed 8, newly wrong 18; fixed 48, newly wrong 34): still NOT MET, both games.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

Every Omaha priced bluff rule (the river bluff priced on blockers, on range advantage, the three-way river bluff) sits in the wager_rules node and changes only a final CHECK into a bet. Upstream of them a Horse whose hand is not betting for value reaches a bet through unpriced draws: fixed frequency tables rolled against a random number (the flop/turn semi-bluff table, the heads-up river table with its leads, the multiway river table, the V7 barrel-plan rolls, the V17 river probe), and persona dials hashed against the spot (the V86 probes and combo-draw pump). A rolled bet never meets a price. On 8,540 real PLO4/PLO5 decisions with nothing to call in hands with a person (Nov 24 10:30Z to Nov 29 20:30Z; replay of main da0b17fb with the live switch rows, 3 seeds, memory off) the river table and multiway table make 26 / 47 and 11 / 6 bet-seeds (PLO4 / PLO5, all but 4 air) beside 66 / 286 by the priced river rules; the flop/turn table 172 / 204 (draws), the V86 probes 27 / 38. Live flush receipts on 2026-11-29 (all games): river table bets 1,082, river leads 193, multiway table 11, V86 range probe 77. Recorded heads-up river bets against people that the replay gives to the river table fold 44% against a 45% break-even (PLO5, n 9); those it gives to the priced blocker leg fold 81% against 45% (+72.83 +/- 18.47 bb a bet, n 27).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), heads-up flop and turn, nothing to call. The unpriced bluff rolls do not roll: the flop/turn semi-bluff frequency table (HorseFlopTurnBluffRange FT_BLUFF_BASE), the V86 persona probes that override a V38 check (range c-bet or probe, scare-card blocker probe), the V86 nut combo-draw pump, and the V7 turn barrel-plan continuation and give-up rolls. The decision falls to the V38 EV engine. Multiway (two or more opponents) nothing changes: there V38 would add multiway flop/turn bets, which people's answers measure as losing (lead-9 lane UB: -3 to -7 bb a bet). Receipts `omaha_bluff_roll_priced_flop_turn_table`, `_v86_probe`, `_combo_draw_pump`, `_barrel_plan`.

No identity input (person or Horse, name, account), no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

Memory-ON real-node replay (as for the river pair; 3,295 heads-up flop/turn decisions with nothing to call in hands with a person), bluff-class (draws and air) bet% live -> with the option: PLO5 flop c-bet 62.4 -> 74.7 (a zero-equity bet against people -5.20 +/- 1.78 bb, n 460: FAIL), PLO5 turn barrel 60.1 -> 69.1, delayed 37.0 -> 58.3, probe 55.3 -> 71.6; PLO4 flop c-bet 65.1 -> 72.4 (+1.53 +/- 0.64), turn barrel 53.1 -> 61.1 (+2.81 +/- 1.48), delayed 40.9 -> 50.0 (+5.15 +/- 1.93), probe 48.0 -> 54.5 (+1.01 +/- 0.78). V38's own recorded heads-up flop bets against people (PLO5) fold 15% against a 24% break-even (-6.67 +/- 1.81 bb a bet, n 160). PLO4 shows no cell against it but the harness was not run (time): Evidence NOT MET in both games. Flag-off 0 differences in 28,000 (head 352c2a11e3b4).

With `omahaFlopTurnBluffIsLinePriced` (the line price, 2026-12-01, lead-12 worker LINE, `plo-lead7-01TLQer8/l12-line/BUILD.md`): Memory-on real-node replay (production-shaped learner, 6,139 PLO4/PLO5 decisions with nothing to call in hands with a person, Nov 24 to Nov 29, 3 seeds): bluff-class (air and draws) heads-up bet% live -> L -> L+F: PLO4 flop c-bet 65.1 -> 86.2 -> 94.2 (people bet 50%), turn barrel 53.1 -> 59.3 -> 74.7 (58%), turn probe 48.0 -> 61.0 -> 84.6 (26%); PLO5 flop c-bet 62.4 -> 76.5 -> 90.4 (52%), turn barrel 60.1 -> 62.5 -> 76.4 (61%), turn delayed 37.0 -> 53.7 -> 80.6 (53%), turn probe 55.3 -> 61.0 -> 85.2 (63%). No new under-bluffed cell; no cell whose zero-equity LINE against people loses by more than 2 SE gets more bluffs (line value per bet, people's answers: PLO5 flop c-bet street -5.20 +/- 1.78 but line +31.63 +/- 7.42, n 460; PLO4 flop c-bet +6.00 +/- 1.86, n 257; the only negative line, PLO4 turn donk -7.92 +/- 4.27, n 7, unchanged at 0%). The PLO5 line values rest mostly on people's PLO5 river barrel answers (+74 bb a bet, n 142). With L+F every flop/turn table roll yields (ft*bluff_baseline*\* 687 -> 0, omaha_bluff_roll_priced_flop_turn_table 691), and every heads-up flop/turn bet left is a V38 priced bet (omaha_flop_turn_line_priced 3,589). Cost law: ratio 1.03 / 1.04 (telemetry off / on), limit 3. Flag-off: 0 differences in 28,000 decisions (origin/main 77f5cb67e720 against the branch head, scripts/ops/horse-flag-off-check.sh --set full).

What is not proven: L+F bluffs far more often than people do in most heads-up flop/turn cells (75 to 94% bluff-class against people's own 23 to 63%); the harness shows no cost of that against a station, an over-folder, a people-calibrated responder or the mirrors, but the people responder is a model and no added bet of this option has been read against live people (the declaration requires 60 before ON is judged).

Fixed harness (scripts/horse-grade.ts, ON minus the same-seed no-op, bb/100, pooled over 2 seeds; probes 6,000 deals seeds 611/612, three seats 621/622, mirrors 5,000 pairs heads-up and 2,500 six-max seeds 631/632; base = the live switch rows of 2026-11-29 19:3xZ with the v18 game scopes; every no-op 0.00 with 0 divergent deals, 0 illegal; bars written before the run, lane BUILD.md JOB C K2):

| card                      | PLO4 L+F (`omahaFlopTurnBluffRollIsPriced` on) | PLO5 L+F             | PLO4 L alone            | PLO5 L alone        | bar                     |
| ------------------------- | ---------------------------------------------- | -------------------- | ----------------------- | ------------------- | ----------------------- |
| people responder heads-up | +0.82 +/- 3.00 PASS                            | +1.25 +/- 3.20 PASS  | +0.84 +/- 2.33 PASS     | -1.22 +/- 2.96 PASS | >= -1 SE                |
| people responder 3 seats  | +8.79 +/- 3.71 PASS                            | +4.76 +/- 3.14 PASS  | +5.28 +/- 3.02 PASS     | +1.56 +/- 2.41 PASS | >= -1 SE                |
| calling station           | -0.30 +/- 1.48 PASS                            | +0.86 +/- 1.45 PASS  | -0.33 +/- 0.42 PASS     | -0.29 +/- 0.48 PASS | >= -1 SE                |
| over-folder               | +11.95 +/- 2.21 PASS                           | +13.50 +/- 2.34 PASS | **-0.17 +/- 1.93 FAIL** | +0.17 +/- 1.64 PASS | point >= 0 and >= -1 SE |
| balanced                  | +4.59 +/- 2.39 PASS                            | +8.80 +/- 3.21 PASS  | +1.30 +/- 2.39 PASS     | +5.14 +/- 2.50 PASS | >= -2 SE                |
| mirror heads-up           | +3.32 +/- 3.30 PASS                            | +2.63 +/- 3.86 PASS  | +6.24 +/- 2.86 PASS     | +1.77 +/- 3.75 PASS | >= -2 SE                |
| mirror six-max            | -0.22 +/- 1.98 PASS                            | +3.26 +/- 2.08 PASS  | -0.56 +/- 1.56 PASS     | +2.54 +/- 1.74 PASS | >= -2 SE                |

ON-divergent deals per card and seed: 23 to 912 (station 23 to 185; every other card 126 or more).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- River bluffs it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. Where his record and people's cell are thin, his fold share is the balanced B / (P + B) of the size (the river opening price, `OMAHA_RIVER_OPENING_EQ_FOLD`), and on the flop and the turn the V38 EV engine's minimum-defence fold share.
- Population weight: PEOPLE-ONLY. The river price reads people's answers to heads-up river first wagers for the Horse's line and the size (`omahaPeopleFoldMultiplier`, HorseOmahaPeopleFold.ts, fit on answers by people only), shrunk by k = 27.8 river answers.
- Own record: his own lifetime public river fold record (small and big wagers) moves the share as it grows.
- No unshown cards: the price reads public actions and cards people showed; at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 4; newlyWrong 0; changed 6; unchanged 863; unjudged 2; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm F vs off; replayed 869 of 869
- Replay: fixed 13; newlyWrong 4; changed 38; unchanged 2659; unjudged 20; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm F vs off; replayed 2697 of 2697
- Note (2026-12-01, lead-12 worker LINE): the arm F rows were re-run on this branch (main 77f5cb67 + the line price, live switch rows of 2026-12-01 05:3xZ); the 2026-11-29 rows (0 changed on both sets) came from a node-replay script that imported another lane's checkout and are superseded. The arm LF rows are the pair with `omahaFlopTurnBluffIsLinePriced`: their newly wrong exceeds fixed on the daily set, so the pair is NOT MET; F alone (fixed 4 / 13, newly wrong 0 / 4) stays NOT MET on the memory-on replay (the PLO5 flop c-bet cell, above).
- Replay: fixed 8; newlyWrong 18; changed 45; unchanged 824; unjudged 19; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm LF vs off; replayed 869 of 869
- Replay: fixed 48; newlyWrong 34; changed 130; unchanged 2567; unjudged 47; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm LF vs off; replayed 2697 of 2697
