# omahaFlopTurnBluffRollIsPriced: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261129205843_horse_option_register_bluff_roll_is_priced`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaFlopTurnBluffRollIsPriced`.

**Evidence NOT MET (2026-11-29).** The price it hands the flop and turn to (the V38 EV engine: equity x realization against minimum defence x his read, no people level) over-states people's folds in PLO5: V38's own recorded heads-up flop bets against people fold 15% against a 24% break-even (-6.67 +/- 1.81 bb a bet, n 160), and with this option the memory-on replay raises bluff-class bets in the PLO5 heads-up flop c-bet cell from 62.4% to 74.7% where a zero-equity bet against people loses -5.20 +/- 1.78 bb (n 460). Do not switch it on. The remedy is a people-measured fold model inside V38 for the flop and the turn that keys on no identity (the existing `omahaFoldModelFittedOnPeople` is person-keyed and cannot be used); then this option can be re-graded.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

Every Omaha priced bluff rule (the river bluff priced on blockers, on range advantage, the three-way river bluff) sits in the wager_rules node and changes only a final CHECK into a bet. Upstream of them a Horse whose hand is not betting for value reaches a bet through unpriced draws: fixed frequency tables rolled against a random number (the flop/turn semi-bluff table, the heads-up river table with its leads, the multiway river table, the V7 barrel-plan rolls, the V17 river probe), and persona dials hashed against the spot (the V86 probes and combo-draw pump). A rolled bet never meets a price. On 8,540 real PLO4/PLO5 decisions with nothing to call in hands with a person (Nov 24 10:30Z to Nov 29 20:30Z; replay of main da0b17fb with the live switch rows, 3 seeds, memory off) the river table and multiway table make 26 / 47 and 11 / 6 bet-seeds (PLO4 / PLO5, all but 4 air) beside 66 / 286 by the priced river rules; the flop/turn table 172 / 204 (draws), the V86 probes 27 / 38. Live flush receipts on 2026-11-29 (all games): river table bets 1,082, river leads 193, multiway table 11, V86 range probe 77. Recorded heads-up river bets against people that the replay gives to the river table fold 44% against a 45% break-even (PLO5, n 9); those it gives to the priced blocker leg fold 81% against 45% (+72.83 +/- 18.47 bb a bet, n 27).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), heads-up flop and turn, nothing to call. The unpriced bluff rolls do not roll: the flop/turn semi-bluff frequency table (HorseFlopTurnBluffRange FT_BLUFF_BASE), the V86 persona probes that override a V38 check (range c-bet or probe, scare-card blocker probe), the V86 nut combo-draw pump, and the V7 turn barrel-plan continuation and give-up rolls. The decision falls to the V38 EV engine. Multiway (two or more opponents) nothing changes: there V38 would add multiway flop/turn bets, which people's answers measure as losing (lead-9 lane UB: -3 to -7 bb a bet). Receipts `omaha_bluff_roll_priced_flop_turn_table`, `_v86_probe`, `_combo_draw_pump`, `_barrel_plan`.

No identity input (person or Horse, name, account), no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

Memory-ON real-node replay (as for the river pair; 3,295 heads-up flop/turn decisions with nothing to call in hands with a person), bluff-class (draws and air) bet% live -> with the option: PLO5 flop c-bet 62.4 -> 74.7 (a zero-equity bet against people -5.20 +/- 1.78 bb, n 460: FAIL), PLO5 turn barrel 60.1 -> 69.1, delayed 37.0 -> 58.3, probe 55.3 -> 71.6; PLO4 flop c-bet 65.1 -> 72.4 (+1.53 +/- 0.64), turn barrel 53.1 -> 61.1 (+2.81 +/- 1.48), delayed 40.9 -> 50.0 (+5.15 +/- 1.93), probe 48.0 -> 54.5 (+1.01 +/- 0.78). V38's own recorded heads-up flop bets against people (PLO5) fold 15% against a 24% break-even (-6.67 +/- 1.81 bb a bet, n 160). PLO4 shows no cell against it but the harness was not run (time): Evidence NOT MET in both games. Flag-off 0 differences in 28,000 (head 352c2a11e3b4).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- River bluffs it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. Where his record and people's cell are thin, his fold share is the balanced B / (P + B) of the size (the river opening price, `OMAHA_RIVER_OPENING_EQ_FOLD`), and on the flop and the turn the V38 EV engine's minimum-defence fold share.
- Population weight: PEOPLE-ONLY. The river price reads people's answers to heads-up river first wagers for the Horse's line and the size (`omahaPeopleFoldMultiplier`, HorseOmahaPeopleFold.ts, fit on answers by people only), shrunk by k = 27.8 river answers.
- Own record: his own lifetime public river fold record (small and big wagers) moves the share as it grows.
- No unshown cards: the price reads public actions and cards people showed; at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm F vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm F vs off; replayed 2697 of 2697
- Note (2026-11-29): the two audited sets reach no unpriced bluff roll in this harness (no river or flop/turn bluff-table bet or check receipt fires on any of their nodes), so the rows are 0 / 0 and say nothing about the option; the evidence is the memory-on real-node replay and the fixed-harness grades above.
