# omahaValueRollIsPriced: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for PLO5; Evidence NOT MET for PLO4.** Graded once on one build (engine commit c9f7c3c75817; bars written in the lane record before the grade). Both games FAIL bar G4 (rate band): in the heads-up nothing-to-call cells the Horses already bet more often than people do, and the price makes them bet a little more again (PLO5 flop 0.559 -> 0.581 against people's 0.406, turn 0.658 -> 0.665 against 0.475, river 0.541 -> 0.542 against 0.424; PLO4 turn 0.682 -> 0.685 against 0.274). Both games also FAIL the people 3-seat harness card (PLO5 -6.77 +/- 4.94 bb/100, PLO4 -5.51 +/- 4.78, bar -1 SE). The audited replays change 0 of 869 and 0 of 2,697 decisions (no audited node reaches a value-roll site), so they say nothing. Passing: value-only and heads-up people harness cards, river follow-through, the PLO5 V8 turn cell bar, cost, law and census. Caveats: the replay arm A puts the in-flight options (B, L4+F in PLO5, C+R, VALUE2) on before this option, and VALUE2's own grade is Evidence NOT MET. The flop/turn price this option reads is VALUE2's, and that price bets more than the roll in the PLO5 flop cell. This file does not authorize switching the option on: switches are made only by the lead through the delivery path. Game scope key: `horse.omahaGameScope.omahaValueRollIsPriced`.

Built 2026-12-03 by PLO-OWNER lead-13 worker RANDVAL (session 01TLQer8); lane record `plo-lead7-01TLQer8/l13-randval/BUILD.md` (census, bars, grade). Owner order: a Horse's decision comes from the math, never a roll.

## What It Does

PLO4/PLO5 cash in the priced scope (table and Lightning, one board, high only, no bomb pot), heads-up. At each value-class roll site of `HorseLogic.decidePostflop`, the roll is not drawn. The engine's existing price for that spot decides, and the price picks the size:

- nothing to call, flop or turn (V1 value leads, T1 bully-trap and T2 in-position nut check-back hashes, V2 slowplay, V4 dangered check, V7 thin value): the continuing-range price `omahaThinValueVerdictOf` (`HorseOmahaThinValueContinuingRange.ts`). It prices the check and sizes of 0.33, 0.5, 0.75 and 1 pot on his answer shares, read in order from his own record, then people, then equilibrium, against the holdings that continue. It bets only on an edge over the check that is larger than its error.
- nothing to call, river (V7 river thin value, V6 block bet, T3 block-trap hash, V3 no third barrel, V4, V1 river leads): `omahaRiverOpeningPeopleVerdict` (`HorseOmahaRiverOpeningBet.ts`). It reads his range by line cell with exact card removal, and his fold per size from his record, then people's population, then equilibrium. The value side and the bluff side use the same footing. It plays the best candidate size that beats the check by more than its margin, else checks.
- facing a wager (V8 value raise, V86 near-nut hash): the option proposes a raise at the middle of the roll's size band. On the flop, `omahaFlopRaisePricedRule` answers it on the bettor's measured range with people's fold to a raise (raise sizes, call, fold). On the turn and river, `omahaTurnRiverRaiseNeedsNutsRule` answers it with the priced raise rule forced on and the owner's nut rule behind it.

No size is filtered by a share of the pot. Where the spot cannot be priced, the roll stands and a receipt says so. Multiway rolls are untouched. Receipts: `omaha_value_roll_priced_<site>_<answer>`, `omaha_value_roll_unpriced_<site>`, and the per-hand acted receipts `omaha_value_roll_priced_bet / _check / _raise / _call / _fold`. Off: byte-identical.

## What Was Measured (bars G1 to G11, `l13-randval/BUILD.md`; replay out/g-people.jsonl, grade out/grade1.txt)

Census before building (memory-on replay, people-present decisions per day reached / went the rolled way, Nov 24 - Dec 1, after the in-flight options): PLO5 V8 33.1 / 28.7, V7 25.8 / 16.4 after VALUE2, V2 23.1 / 2.1, T1 22.0 / 7.7, V1 leads 13.5 / 4.0, T3 6.2 / 1.0. PLO4 V7 11.9 / 7.6, V2 12.2 / 1.3, V8 6.0 / 4.8, V6 4.7 / 1.9.

| bar                                   | PLO5                                                                                                                                                                              | PLO4                                                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| G1 flag-off, 28,000 deals             | 0 differences: PASS                                                                                                                                                               | 0 differences: PASS                                                                    |
| G2 cost law (ratio, limit 3)          | 2.45 off / 2.43 on: PASS                                                                                                                                                          | same law: PASS                                                                         |
| G3 behaviour law + mutations          | PASS (V8, V6, V2, river-family mutations each fail the law)                                                                                                                       | PASS                                                                                   |
| G4 rate band vs people                | FAIL (flop open 0.559 -> 0.581 vs 0.406 +/- 0.011; turn 0.658 -> 0.665 vs 0.475; river 0.541 -> 0.542 vs 0.424; facing cells pass, flop facing raise 0.137 -> 0.145 toward 0.189) | FAIL (turn open 0.682 -> 0.685 vs 0.274; flop open 0.413 -> 0.376 toward 0.274 passes) |
| G5 value-only (point >= -4.0 / -3.0)  | +3.67 +/- 2.57: PASS                                                                                                                                                              | +0.35 +/- 3.62: PASS                                                                   |
| G5 people heads-up (>= -1 SE)         | +1.56 +/- 2.88: PASS                                                                                                                                                              | +1.77 +/- 4.62: PASS                                                                   |
| G5 people 3 seats (>= -1 SE)          | -6.77 +/- 4.94: FAIL                                                                                                                                                              | -5.51 +/- 4.78: FAIL                                                                   |
| G6 audited replay (daily / Nov 20-24) | 0/0, 0/0: says nothing                                                                                                                                                            | 0/0, 0/0: says nothing                                                                 |
| G7 river follow-through               | river barrel bluff-class share 0.885 -> 0.885; heads-up turn bets/day 126.7 -> 128.1 (SE 1.4): PASS                                                                               | 0.458 -> 0.458; 45.5 -> 45.7: PASS                                                     |
| G8 PLO5 V8 turn cell                  | 25/25 rolled raises keep raising (all nut class); 2 nut-class calls become raises; 0 non-nut raises live or with the option; cell value +5.11 vs live +1.71 +/- 24.18: PASS       | n/a                                                                                    |
| G9 per-hand receipt                   | PASS (an-on-option-names-its-changes-per-hand)                                                                                                                                    | PASS                                                                                   |
| G10 census                            | PASS (value-class entries name the option)                                                                                                                                        |                                                                                        |

Option-priced decisions with people present per day: PLO5 V8 raise 32.1 / call 11.7 / fold 0.6 (unpriced 2.3), T1 bet 16.1, V2 bet 14.6, V1 lead bet 13.1 / check 2.4, T3 bet 5.7 / check 2.0, V7 river bet 2.5 / check 5.6. PLO4 V8 raise 8.6 / call 4.5, V2 bet 6.1 / check 6.0, V6 check 5.9 / bet 0.6.

Authority Replay rows (O), copied unedited from `l13-randval/aud/rows.txt`:

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer a65e649867c; source placed verdict-only; arm O vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer a65e649867c; source placed verdict-only; arm O vs off; replayed 2697 of 2697

## Lead Rulings Recorded (2026-12-03, PLO-OWNER lead-13)

- The option ships dark as the record of this grade (NOT MET in both games); no re-grade.
- Small river first bets (under 40% of the pot): the roll-made ones (the V6 block bet, the T3 block-trap hash and small V7 river thin bets) are among the sites this option replaces with the price. Measured against people (stratified match, lane record): PLO4 -9.49 +/- 4.92 bb a bet (n 15), PLO5 +30.64 +/- 37.68 (n 45), NLH +7.34 +/- 7.40 (n 14); people raise them 23% of the time in PLO against 7-9% for larger bets. No game is proven to lose, so the owner's Nov 19 order (horseRiverNoBlockerBet) stays not switched on, recorded as not proven by the measurement under the owner's Nov 20 rule; PLO4 small river bets are on the scoreboard watch list.
- V8: every one of the 25 live heads-up PLO5 turn value raises against people was nut class, and there were 0 non-nut raises live or with the option. So the owner's rule that a non-nut hand never raises the turn or river is untested by this data; the rule stands and the nut rule stays in this build.

## Prior anchor

- Baseline: the equilibrium of each price it hands the site to (his fold anchored at the bettor's break-even B / (P + B); the facing-a-wager prices at the street verdict's own anchor); the roll it replaces is the arm it is graded against, never a prior.
- Own record: his own answer record by size and line, where he has one, leads each price it reads (the thin-value cells, the river opening verdict and the flop/turn raise rules), and dominates once it has a real sample.
- Population weight: PEOPLE's measured answers only (no Horse answer enters a table it reads), each cell shrunk to its parent and then to the equilibrium anchor by the measured between-player prior strength; the Horse population is never a prior.
- No unshown cards: every table it reads is built from public actions; ranges are pools ranked by strength or line cells with card removal of the Horse's own cards, never anyone's unshown hole cards.

## Root cause

`docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`, P22.
