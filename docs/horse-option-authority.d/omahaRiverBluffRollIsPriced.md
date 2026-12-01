# omahaRiverBluffRollIsPriced: Authority For The Live Switch

**State: SHADOW since audit #251, 2026-12-01T16:41:53Z.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261129205843_horse_option_register_bluff_roll_is_priced`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverBluffRollIsPriced`. **Evidence MET for PLO4 and PLO5 as the pair with `omahaRiverBluffIsPricedOnPeopleFolds` (2026-11-29: memory-on real-node replay and every fixed-harness card, below). Alone it is NOT MET: it removes river bluffs the priced rules do not replace (memory-on replay: PLO5 river probe heads-up 27.6% -> 20.2% against people's 31%, where a zero-equity bet wins +37.96 +/- 16.14 bb against people), so it is never ON while `omahaRiverBluffIsPricedOnPeopleFolds` is off: switch C first, then this.** This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Built 2026-11-29 by PLO-OWNER lead-11 lane bluff (session 01BbZPDk) on Dan's order of 2026-11-29 2:12 PM CST: "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)". Lane record: `plo-lead7-01TLQer8/l11-bluff/BUILD.md`.

## The Defect It Answers

Every Omaha priced bluff rule (the river bluff priced on blockers, on range advantage, the three-way river bluff) sits in the wager_rules node and changes only a final CHECK into a bet. Upstream of them a Horse whose hand is not betting for value reaches a bet through unpriced draws: fixed frequency tables rolled against a random number (the flop/turn semi-bluff table, the heads-up river table with its leads, the multiway river table, the V7 barrel-plan rolls, the V17 river probe), and persona dials hashed against the spot (the V86 probes and combo-draw pump). A rolled bet never meets a price. On 8,540 real PLO4/PLO5 decisions with nothing to call in hands with a person (Nov 24 10:30Z to Nov 29 20:30Z; replay of main da0b17fb with the live switch rows, 3 seeds, memory off) the river table and multiway table make 26 / 47 and 11 / 6 bet-seeds (PLO4 / PLO5, all but 4 air) beside 66 / 286 by the priced river rules; the flop/turn table 172 / 204 (draws), the V86 probes 27 / 38. Live flush receipts on 2026-11-29 (all games): river table bets 1,082, river leads 193, multiway table 11, V86 range probe 77. Recorded heads-up river bets against people that the replay gives to the river table fold 44% against a 45% break-even (PLO5, n 9); those it gives to the priced blocker leg fold 81% against 45% (+72.83 +/- 18.47 bb a bet, n 27).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), the river, nothing to call. The unpriced river bluff rolls do not roll: the heads-up river frequency table (HorseRiverBluffRange, with the river lead bluffs), the multiway river table (HorseMultiwayRiverBluff), the V7 barrel-plan continuation and give-up rolls on the river, the V17 river probe and the generic river ladder. At each of those points the Horse checks, and the final check meets the priced river rules in the wager_rules node (`omahaRiverBluffIsPricedOnBlockers`, `omahaRiverBluffIsPricedOnRangeAdvantage`, the three-way `omahaMultiwayRiverBluffIsPricedOnBlockers`, and with it `omahaRiverBluffIsPricedOnPeopleFolds`), which bet only where the bet beats the check by more than the error of his fold share. Receipts `omaha_bluff_roll_priced_river_table`, `_multiway_river_table`, `_barrel_plan`, `_river_ladder`. Never facing a bet, never a raise, never a value hand (the value ladders run before these sites).

No identity input (person or Horse, name, account), no unshown card, no size rule, no clamp. PLO6, tournaments and Hold'em are untouched.

## What Was Measured

Memory-ON real-node replay (production-shaped learner as lead-10 lane PLX replayD: as-of public history 96,965 hands and the people bet-read export; the live switch rows of 2026-11-29 19:3xZ with the v18 game scopes; seeds 1/7/42; the 1,001 heads-up and multiway river decisions with nothing to call in hands with a person, Nov 24 10:30Z to Nov 29 20:30Z, the deciding Horse's own cards only). Cell = game x line x heads-up; "people" = people's own first-bet rate in the cell and the zero-equity value of a bet against people's recorded answers (public actions only):

| cell (heads-up river) | live bet% | R alone | C alone | R + C | people bet% (n) | zero-equity bb a bet vs people (n answers) |
| --------------------- | --------- | ------- | ------- | ----- | --------------- | ------------------------------------------ |
| PLO5 barrel           | 54.8      | 53.6    | 64.8    | 64.5  | 60 (149)        | +77.75 +/- 12.71 (142)                     |
| PLO5 probe            | 27.6      | 20.2    | 43.4    | 40.4  | 31 (72)         | +37.96 +/- 16.14 (30)                      |
| PLO5 delayed          | 42.9      | 37.6    | 62.4    | 61.4  | 30 (91)         | +27.14 +/- 17.05 (25)                      |
| PLO5 stab             | 66.0      | 61.8    | 66.0    | 61.8  | 41 (86)         | +58.66 +/- 31.39 (30)                      |
| PLO4 barrel           | 50.6      | 48.5    | 53.2    | 53.0  | 56 (39)         | +7.00 +/- 3.85 (78)                        |
| PLO4 probe            | 43.4      | 36.4    | 56.6    | 54.5  | 30 (56)         | +12.82 +/- 6.43 (13)                       |
| PLO4 delayed          | 34.9      | 27.8    | 42.9    | 37.3  | 57 (14)         | +8.90 +/- 2.86 (14, too few)               |

R + C changes 218 bet-seeds up (158 air, 60 medium) and 42 down (39 air, 3 value) of 3,003 river node-seeds (1,001 decisions x 3 seeds); multiway river cells move under 1 point (the three-way priced bluff decides there). No river cell where a zero-equity bet loses against people by more than 2 SE gets more bluffs. R ALONE opens an under-bluff (PLO5 probe 27.6% -> 20.2% against people's 31% where a zero-equity bet wins +37.96 +/- 16.14 bb): R is never on without C. Selection is kept: in both arms the weakest hands bluff most (R + C, PLO5 heads-up river with nothing to call: beats under 20% of random holdings 89%, 20-35% 69%, 35-50% 45%, 50-60% 21%).

Flag-off: 0 differences in 28,000 decisions (`scripts/ops/horse-flag-off-check.sh`, set full, head 352c2a11e3b4 against main 00d71d349ec6, 2026-11-29). Speed: relative-cost law `anOmahaBluffRollIsPricedIsFast`, 60 roll-site decisions: ratio 0.80 telemetry off, 0.83 on (limit 3).

Fixed harness, the pair R + C (`server/scripts/horse-grade.ts`, ON minus the same-seed no-op, bb/100, pooled over 2 seeds; every no-op 0.00 with 0 divergent deals; base = the live switch rows of 2026-11-29 19:3xZ with the v18 game scopes; 100 bb; probes 6,000 deals seeds 411/412 heads-up and 421/422 three-handed; mirrors 5,000 pairs heads-up and 2,500 pairs 6-max seeds 431/432; bars written before the run in the lane record):

| card                     | game | seeds | pooled ON minus no-op bb/100 | SE units | bar                     | result | per seed (ON divergent deals)                        |
| ------------------------ | ---- | ----- | ---------------------------- | -------- | ----------------------- | ------ | ---------------------------------------------------- |
| people responder HU      | plo4 | 2     | +5.87 +/- 2.14               | +2.7     | >= -1 SE                | PASS   | 411: +6.21 +/- 3.19 (88); 412: +5.53 +/- 2.86 (91)   |
| people responder HU      | plo5 | 2     | +5.63 +/- 2.45               | +2.3     | >= -1 SE                | PASS   | 411: +5.28 +/- 2.92 (66); 412: +5.99 +/- 3.94 (83)   |
| people responder 3 seats | plo4 | 2     | +3.85 +/- 1.94               | +2.0     | >= -1 SE                | PASS   | 421: +6.73 +/- 3.20 (74); 422: +0.96 +/- 2.18 (37)   |
| people responder 3 seats | plo5 | 2     | +6.42 +/- 2.75               | +2.3     | >= -1 SE                | PASS   | 421: +5.96 +/- 3.25 (71); 422: +6.87 +/- 4.44 (82)   |
| calling station          | plo4 | 2     | -0.04 +/- 0.06               | -0.6     | >= -1 SE                | PASS   | 411: -0.07 +/- 0.11 (2); 412: +0.00 +/- 0.00 (0)     |
| calling station          | plo5 | 2     | +0.02 +/- 0.15               | +0.1     | >= -1 SE                | PASS   | 411: +0.07 +/- 0.30 (3); 412: -0.03 +/- 0.03 (1)     |
| over-folder              | plo4 | 2     | +11.18 +/- 1.83              | +6.1     | point >= 0 and >= -1 SE | PASS   | 411: +9.94 +/- 2.45 (67); 412: +12.41 +/- 2.71 (67)  |
| over-folder              | plo5 | 2     | +9.17 +/- 2.12               | +4.3     | point >= 0 and >= -1 SE | PASS   | 411: +4.96 +/- 3.24 (66); 412: +13.38 +/- 2.75 (61)  |
| balanced                 | plo4 | 2     | +0.73 +/- 1.11               | +0.7     | >= -2 SE                | PASS   | 411: +0.37 +/- 1.48 (59); 412: +1.08 +/- 1.65 (53)   |
| balanced                 | plo5 | 2     | -0.23 +/- 1.45               | -0.2     | >= -2 SE                | PASS   | 411: +0.70 +/- 2.28 (75); 412: -1.16 +/- 1.78 (70)   |
| mirror HU                | plo4 | 2     | +0.63 +/- 2.54               | +0.2     | >= -2 SE                | PASS   | 431: +5.07 +/- 4.02 (431); 432: -3.82 +/- 3.10 (348) |
| mirror HU                | plo5 | 2     | -6.91 +/- 3.57               | -1.9     | >= -2 SE                | PASS   | 431: -6.94 +/- 4.87 (596); 432: -6.87 +/- 5.21 (615) |
| mirror 6-max             | plo4 | 2     | +1.84 +/- 1.15               | +1.6     | >= -2 SE                | PASS   | 431: +2.44 +/- 1.78 (151); 432: +1.25 +/- 1.45 (136) |
| mirror 6-max             | plo5 | 2     | +1.04 +/- 1.73               | +0.6     | >= -2 SE                | PASS   | 431: +2.87 +/- 2.42 (264); 432: -0.80 +/- 2.47 (267) |

It acts: 1,356 (PLO4) and 2,044 (PLO5) ON-divergent deals over the people cards and mirrors. The closest bar is the heads-up PLO5 mirror at -1.9 SE (bar -2 SE). Against a calling station the pair is flat (no bluff bleeds into him: his own record moves the fold share), against an over-folder it gains +11.18 +/- 1.83 (PLO4) and +9.17 +/- 2.12 (PLO5).

## Watch And Rollback

- Any option receipt in a hand that is not PLO4/PLO5 cash, any raise or facing-bet change, any error, breaker trip or decision over 50 ms: roll back.
- River bluffs it adds against people losing below 0 by more than 2 SE after 30 such bets (realised all-fold share against the break-even): roll back.

## Prior anchor

- Baseline: equilibrium. Where his record and people's cell are thin, his fold share is the balanced B / (P + B) of the size (the river opening price, `OMAHA_RIVER_OPENING_EQ_FOLD`), and on the flop and the turn the V38 EV engine's minimum-defence fold share.
- Population weight: PEOPLE-ONLY. The river price reads people's answers to heads-up river first wagers for the Horse's line and the size (`omahaPeopleFoldMultiplier`, HorseOmahaPeopleFold.ts, fit on answers by people only), shrunk by k = 27.8 river answers.
- Own record: his own lifetime public river fold record (small and big wagers) moves the share as it grows.
- No unshown cards: the price reads public actions and cards people showed; at decision time the option reads the public state and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm R vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm R vs off; replayed 2697 of 2697
- Note (2026-11-29): the two audited sets reach no unpriced bluff roll in this harness (no river or flop/turn bluff-table bet or check receipt fires on any of their nodes), so the rows are 0 / 0 and say nothing about the option; the evidence is the memory-on real-node replay and the fixed-harness grades above.
- Note (2026-11-29): the pair R + C replays the same: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0 (daily set) and fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0 (first set).
