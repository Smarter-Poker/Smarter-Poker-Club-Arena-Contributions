# omahaStrongHandCheckIsPriced: Authority For The Live Switch

**State: OFF** (registered 2026-11-26 01:12Z, `ca_horse_option_whitelist` kind plain, shadow 'shadow'; no switch row in production; default OFF, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaStrongHandCheckIsPriced`, compiled scope 0 = PLO4 and PLO5).

**Evidence NOT MET.** The v2 check is priced and costs little, but it does NOT close the cell it was built for: on the memory-on real-node replay it lowers the river bluffer's profit by 1-2 bb per bet (significant in every pooled cell) and leaves the bluffer +10 to +19 bb per bet; against a delayed river bluffer in the fixed harness it never acts (the only river record the providers hold is line-blind); and against a calling station it reads -0.10 / -0.23 bb/100 at -1.2 SE, below the lane's -1 SE line (on 5 to 7 divergent deals of 12,000). Evidence NOT MET for PLO4 and for PLO5. This file does not authorize switching the option on: switches are made only by the lead through the delivery path.

Rebuilt 2026-11-29 as v2 by PLO-OWNER lead-11 lane l11-river (Claude session 01BbZPDk) after the lead lifted the build hold (ruling 1:34 PM CST Nov 29 under the owner's order of that minute). Lane record: `plo-lead7-01TLQer8/l11-river/BUILD.md`. v1 (EMERG lane STAB-DEFENCE-2, 2026-11-20) priced the hand alone with no river, on inputs fitted with Horses pooled; it was never graded and never switched on; its pure functions stay in `HorseOmahaStrongHandCheck.ts` for the constants other modules read, and its rule now calls v2 (`HorseOmahaStrongHandCheckRange.ts`).

## The Defect It Answers

Heads-up in a single-raised pot a person's first river bet after a checked-through turn wins against the Horses: on the older builds (people export Oct 27 - Nov 26) PLO5 big+mid fold 80.0% vs a 43.7% break-even, a zero-equity bluff +21.18 +/- 3.08 bb per bet (n 140); PLO4 82.1% vs 42.0%, +12.23 +/- 1.87 (n 95). The Horse bets almost every strong hand on the turn (shown hands Nov 26-29: PLO5 out of position 17 of 19, in position 8 of 8; PLO4 6 of 6, 2 of 2), so the range that checks the turn and meets the river bet is weak (shown at the river: PLO5 strong 2 of 33 by the turn, PLO4 0 of 10). The folds there are break-even or losing against people's real bets (lead-9 lane RSR: -1.1 +/- 5.8, n 47), so a call price cannot close the cell; the remedy is to check some strong hands on the turn, priced.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), THE TURN, heads-up, a single-raised preflop pot (exactly one preflop raise), the Horse with nothing to call (out of position first to act, or in position after his check), when the node's final answer is a bet the card-impact model counts as a value bet (at least half the equity against the hands that continue):

1. EV(bet) = the card-impact bet on people's answer to a Horse turn bet, plus the river after a called bet. EV(check) = the card-impact check (in position the pot times the showdown share; out of position his stab at people's turn stab rate with people's shown non-value share of stabs), plus the river after a checked-through turn. Both branches use one equity basis (the model held to its production calibration).
2. Each river: he bets first at people's measured rate after that line, size and non-value share, and the Horse calls; or the Horse bets its own turn pot share and he answers at people's measured river answer. In position he acts first; out of position the Horse takes the larger of leading and check-calling.
3. His own lifetime public records move people's rates as odds ratios (always a rate, never capped): his river first-wager rate (the river bets of both branches and, by the value-density identity, their non-value share), his turn unopened-bet rate (his stab and the raise share of his continues), and his fold record to a turn's and a river's first wager (the two answer curves).
4. The check is taken only when EV(check) > EV(bet). Phi of the difference over its error is reported. It changes only a bet into a check: it never folds, never raises (a non-nut hand never raises the turn or the river by this rule), and never acts facing a wager, multiway, on the flop or the river, in limped or re-raised pots, PLO6, PLO8, hold'em, tournaments, bomb pots or multi-board hands.

No identity input, no unshown card, no hand class, size rule or position rule decides. Receipt `omaha_strong_hand_check_priced` (a value bet became the check). Staged for shadow re-decision on the turn (games 4 and 5).

People fits (people's own actions against a Horse, PLO4/PLO5 cash Oct 27 - Nov 29 19:00Z, heads-up single-raised; public actions and cards people showed only; `l11-river/out/fit1b.json` sha256 8464c6d4..., `fit2.json` b6c7a906..., `fit3.json` 29e9db32...):

| measure                                                                            | PLO4                                                   | PLO5                                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------- |
| person folds to the Horse's turn bet small / mid / big (raise)                     | 25.7% n296 (9.8) / 24.1% n390 (8.5) / 48.6% n463 (6.0) | 22.0% n341 (17.6) / 27.7% n328 (8.8) / 46.9% n612 (4.7) |
| person stabs the turn after a Horse check (size; shown air)                        | 45.9% n468 (0.66; 8 of 54)                             | 48.9% n703 (0.80; 6 of 52)                              |
| person's first river wager after a checked-through turn (size; shown air)          | 33.0% n352 (0.67; 5 of 26)                             | 29.3% n540 (0.76; 2 of 33)                              |
| the same after he called a Horse turn bet                                          | 22.7% n506 (0.69; 9 of 48)                             | 29.5% n492 (0.78; 5 of 37)                              |
| person folds to the Horse's first river bet small / mid / big                      | 38.7% n93 / 51.4% n140 / 70.0% n247                    | 43.1% n130 / 66.1% n177 / 71.7% n300                    |
| his river unopened first-wager rate, every line (record definition)                | 32.4% n1725                                            | 35.6% n3153                                             |
| his fold to a first wager, turn small / big, river small / big (record definition) | 25.0% / 47.5%, 47.3% / 66.7%                           | 26.7% / 51.6%, 55.5% / 75.4%                            |

## What Was Measured

Memory-on real-node replay (lane l11-river; production-shaped bet-read learner, as-of opponent memory, seeds 1/7/42 majority, the deciding Horse's own cards only; live switch rows of 2026-11-29 19:35Z with the runtime v18 game scopes applied per game; the replay holds no lifetime record provider, so every bettor is priced as people). 4,065 heads-up single-raised turn decisions with nothing to call (people opponents, Oct 27 - Nov 29):

| game, position       | serving bets | changed bet -> check | strong hands bet, serving -> on |
| -------------------- | ------------ | -------------------- | ------------------------------- |
| PLO4 out of position | 768 of 1,084 | 53 (6.9%)            | 247 -> 225 of 253               |
| PLO4 in position     | 579 of 730   | 27 (4.7%)            | 186 -> 181 of 186               |
| PLO5 out of position | 814 of 1,404 | 119 (14.6%)          | 327 -> 293 of 353               |
| PLO5 in position     | 702 of 847   | 41 (5.8%)            | 255 -> 246 of 257               |

No change other than bet -> check. The river after a checked-through turn, re-decided on synthetic river nodes at every turn node either arm checks (the dealt river card or a deck card; the person bets 0.55 or 0.9 pot; out of position the Horse first chooses lead or check; weights from people's turn check-behind rate; paired bootstrap over turn nodes). Validation: the serving engine's fold on the synthetic nodes (80-88%) matches its fold on the 274 real recorded nodes of the cell (PLO4 85-86%, PLO5 big 87%; PLO5 mid 61% on 44 nodes is the one gap). Zero-equity bluffer bb per bet:

| cell            | serving                             | with the option                     | change         |
| --------------- | ----------------------------------- | ----------------------------------- | -------------- |
| PLO5 mid (0.55) | fold 80.2%, +19.11 +/- 1.24 (n 543) | fold 75.8%, +17.02 +/- 1.27 (n 649) | -2.08 +/- 0.78 |
| PLO5 big (0.9)  | fold 87.2%, +20.77 +/- 1.38         | fold 84.6%, +18.76 +/- 1.46         | -2.01 +/- 0.98 |
| PLO4 mid (0.55) | fold 86.4%, +12.03 +/- 0.84 (n 357) | fold 81.8%, +10.88 +/- 0.82 (n 395) | -1.15 +/- 0.32 |
| PLO4 big (0.9)  | fold 88.0%, +11.52 +/- 1.00         | fold 83.7%, +10.13 +/- 0.97         | -1.39 +/- 0.40 |

Out of position no cell moves by 2 SE (the converted hands mostly lead the river); in position PLO5 mid -3.14 +/- 1.47, PLO4 mid -1.75 +/- 0.55, PLO4 big -2.28 +/- 0.70. The option's own price on the converted decisions (bb per decision): turn value given up PLO4 OOP -0.86 +/- 0.23 / IP +0.32 +/- 0.22, PLO5 OOP -0.63 +/- 0.36 / IP -0.30 +/- 1.08; river gain -0.24 / +0.70 / -0.37 / +0.38: model-based, not realised chips.

Fixed harness (`server/scripts/horse-grade.ts`, ON minus the same-seed no-op, bb/100; every no-op 0.00 with 0 divergent deals; base = live rows + v18 scopes; probes 2 seats 100 bb):

| card                                                                                              | PLO4                                  | PLO5                                  | bar            | result               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------- | -------------- | -------------------- |
| value-only opener (never bluffs), 8,000 deals, seeds 211/212                                      | 0.00 (0 divergent)                    | 0.00 (0 divergent)                    | >= -3.0 / -4.0 | PASS (never reached) |
| people-calibrated responder, 6,000, 211/212                                                       | +0.75 +/- 1.65                        | +0.73 +/- 0.58                        | >= -1 SE       | PASS                 |
| calling station, 6,000, 211/212                                                                   | -0.10 +/- 0.08 (-1.2 SE; 5 divergent) | -0.23 +/- 0.19 (-1.2 SE; 7 divergent) | >= -1 SE       | FAIL                 |
| delayed river bluffer (value on the turn, every hand on a river after a checked turn), 6,000, 601 | 0.00 (0 divergent)                    | 0.00 (0 divergent)                    | >= 0           | PASS, inert          |
| three-street bluffer, 6,000, 601                                                                  | +3.94 +/- 4.29                        | +3.27 +/- 2.25                        | >= -2 SE       | PASS                 |

| mirror heads-up 5,000 pairs / 6-max 2,500 pairs, seed 311 | +3.98 +/- 3.51 (331 div) / +0.09 +/- 1.54 (136) | +4.10 +/- 4.67 (528) / -1.13 +/- 1.39 (116) | >= -2 SE | PASS (one seed) |

Earlier builds of v2 on the same bars, recorded (lane BUILD.md sections 8-10): v2b (the check taken with probability Phi(dEV / error), the bet priced on people's answer only) checked 80% of out-of-position strong hands and lost to a calling station -16.03 +/- 3.73 (PLO4) and -12.68 +/- 2.66 (PLO5) bb/100; v2c (plus his fold record) -11.77 +/- 3.36 (PLO4). v2d corrected three structural faults (check only when EV(check) > EV(bet); one equity basis for both branches; the raise share of his continues moved by his own aggression record); no constant was tuned and no seed re-drawn.

Speed: relative-cost law `anOmahaStrongHandCheckRangeIsFast` (57 heads-up single-raised turn bets): on 1.05 ms vs off 1.05 ms per decision telemetry off (ratio 1.00, limit 3), 1.03 vs 1.00 telemetry on. Flag-off: 0 differences in 28,000 decisions (`scripts/ops/horse-flag-off-check.sh`, set full, head dd5c086d0b05 against main 858905fbfba3, 2026-11-29).

Why the cell stays open inside the rules: (1) against people's measured play betting a strong hand on the turn is worth more than checking it in 85-95% of these spots (people fold 47-49% to a big turn bet and call otherwise; their river bets after a checked turn are rare, 29-33%, and mostly value), so a priced check converts few hands; (2) checking enough strong hands to bring the bluffer to zero needs a fixed slow-play share (a blanket rule) or the uncertainty mix of v2b, which loses 13-16 bb/100 to a calling station; (3) the opponent who profits, a delayed river bluffer, can only be priced by his own river bet rate AFTER A CHECKED TURN, and the providers hold only his rate on every line, which raises the bet branch's river as much as the check's. The next lever is that line-split record (a new public counter), not a constant.

## Watch And Rollback

- Any change that is not bet -> check; any change outside a heads-up single-raised turn with nothing to call; any error, breaker trip or decision over 50 ms.
- Change rate on the turn re-decisions above three times the replay's (PLO5 160 of 2,251 turn nodes, PLO4 80 of 1,814).
- Realised chips of the changed decisions against people below 0 by more than 2 SE after 30 such decisions.

## Prior anchor

- Baseline: equilibrium. People's shown non-value share of a stab or a river first wager is shrunk toward the bettor's indifference share z / (1 + 2z) (k = 20, the people responder's shrink); no record prices people's measured rates.
- Population weight: PEOPLE-ONLY (a person's own actions against a Horse); Horse play never enters. Where people's shown sample is thin the equilibrium share carries the weight (k 20 against 26-54 shown bets); people's rates are the measured ones, and people over-fold the Horse's river bet (70-72% at a big size), which this option uses only as people's answer to the Horse's own river bet.
- Own record: his lifetime public counts (river first-wager rate, turn unopened-bet rate, fold record to a street's first wager) move people's rates as odds ratios with n / (n + k), k measured on people (14.2, 10.4, 11.7): the record dominates once he has a real sample.
- No unshown cards: the fits read only cards people showed at showdown; the decision reads the public state and the deciding Horse's own cards.

## Replay

- Replay: NOT RUN (the audited-decision replay was not run for v2: the evidence is the memory-on real-node replay and the fixed harness above)
