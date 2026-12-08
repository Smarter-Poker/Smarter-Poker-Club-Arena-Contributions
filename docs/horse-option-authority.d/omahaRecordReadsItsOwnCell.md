# omahaRecordReadsItsOwnCell: Authority For The Live Switch

**Evidence MET for PLO5; Evidence NOT MET for PLO4 (corrected re-grade 2026-12-05, lead-15 ruling of 5:05 PM CST).** **State: SHADOW since audit #285, 2026-12-08T20:07:21Z.** (registered by migration 20261203074200, no switch row). Graded once on 2026-12-03 on bars written before the grade (lane `plo-lead7-01TLQer8/l13-keytype/BUILD.md` G0-G7, sha256 1c61d1c4fd8970d89655852d869b583d63116759b0a5d672ebb9ba7c2e85c23b), then re-graded once on 2026-12-05 on the same bars, the same job (6,033 nodes) and the same switch rows. Why the re-grade: the 2026-12-03 replay re-seeded the strategy stream at every node with the raw seeds 1, 7 and 42, whose first draws are 0.00006, 0.00044 and 0.00264, so every roll of the form rand() < p fired in both arms; that instrument defect was fixed by #12701 (one helper, harnessStreamSeed(nodeKey, seed), with a law), and the re-grade seeds every node through it (node-mixed seed indices 1, 7, 42). Both grades stay on record (Grades On Record below). PLO5, corrected: every bar passes. G1 (every change is fold to call or call to fold) PASS: 137 changes, call to fold 57, fold to call 80, no raise changed; G2 real added calls +57.13 +/- 37.48 bb (n 31); G3 real removed calls +16.39 +/- 48.90 bb (n 27); G4 and G5 no people-bettor cell crossing 2 SE. PLO4: no real calls in the window (G2 and G3 n 0), no evidence. Caveats: the 2026-12-03 grade FAILED G1 on one node (hand ce047ad9, PLO5 flop, a raise that becomes a call); on the corrected stream the option-off code raises there in about 26% of runs (8 of 31 mixed seeds), a coin flip of the off code that the old seeds always fired, so the G1 pass rests on that one seed-split node; the harness cards and mirrors were not run, and the audited-decision replay (memory off) changes no audited decision, so it says nothing either way. Game scope: PLO5 only, runtime setting `horse.omahaGameScope.omahaRecordReadsItsOwnCell` = 5 published before any switch write. Watch-only bars for PLO5 were written before any live data and are not in the repo: lane `plo-lead7-01TLQer8/l15-regrade/SHADOW-BARS-omahaRecordReadsItsOwnCell.md`, sha256 5cb6cde968f94a8855e3b0e06679aeb8752c36b1ca4a861484c5174d59fd8dfc.

Built 2026-12-03 by PLO-OWNER lead-13 worker KEYTYPE (session 01TLQer8rXJAzZpxbzcp9oxk; lane record `plo-lead7-01TLQer8/l13-keytype/BUILD.md`), on the lead ruling that a record compared with a reference in another band system, line family, field, game, pot type or hidden counting is a math error by construction. It ships as its own graded option and never inside the refactor. Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, and scopable per game.

## The Defect It Answers

The shared record key (`HorseRecordKey.ts`, "The Record Key Class Of Bug" in `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`) lists 14 comparison classes in which a price reads a bettor's own record against a people share of another key:

- L1: learner size bands (0.505 / 0.805) against the price's bands (0.4 / 0.7 / 1.1).
- L2: a shown-only record against a hidden-counted turn line cell.
- L4: a line-blind or barrel record against another line's cell.
- L5: a field-pooled record against a heads-up or multiway cell.
- L7: a per-game record against a game-pooled cell.
- L8: a pot-blind record against a pot-type split cell.
- L3 is a line choice, not a key difference: the reader takes the barrel cell for any wager on the street before, while the learner files only his first bet there.

## What It Does

PLO4 and PLO5 cash (tables and Lightning, one board, high only, no bomb pot). Wherever a price reads the bettor's own record (the people-measured turn and river price, the flop-line turn price, the multiway river price, the flop pressure cap and flop raise, the re-raised flop fold, the measured range), the reader asks `omahaOwnRecordOf(user, key, true)`. The record then carries people's share in its OWN cell: the learner's population row of the same game, street, line, size band and hidden counting, covering every person but him, measured by the same writer. The one ratio (`omahaPeoplePriorRecordRatio`), the river frequency and line priors, the flop cap region and the measured range read that share instead of the price's cell.

- With fewer than 12 people's shown bets in the cell, the record is not compared at all.
- The turn line price reads a hidden-counted record where its cell counts hidden bets (L2).
- The barrel cell is chosen by the learner's own rule, `omahaBetReadIsLaterBarrel` (L3).
- Expected value is still computed per hand and the price decides. The option acts in both directions.
- No clamp, no size rule, no identity input and no unshown card. Receipt: `omaha_record_own_cell_read`; per hand: `omaha_record_own_cell_decided` (none -> the action the decision left).

## What Was Measured

Memory-on real-node replay (`server/scripts/horse-memory-replay.ts`), 6,033 Horse decisions facing a wager in people-present PLO hands, 2026-11-24 06Z to 12-01. Production switch rows of 2026-12-01 (76 ON), seeds 1, 7 and 42, opponent history and the production bet-read learner on. Changed: 137 (2.3%), of which fold to call 80, call to fold 56 and raise to call 1. "Realised" counts only nodes where the Horse really took the action, from that action on, on public results.

| Bar                                                             | Result                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| G0 flag-off 0 in 28,000                                         | PASS: 0 differences in 28,000 (full set, 5f6cf2c4 against a33ce617)             |
| G1 direction fold to call or call to fold only                  | FAIL (1 raise to call, flop, hand ce047ad9 ord 13: the flop raise price called) |
| G2 real added calls not below 0 by 2 SE                         | PASS +57.13 +/- 37.48 (n 31)                                                    |
| G3 real removed calls not above 0 by 2 SE                       | PASS -8.83 +/- 43.54 (n 26)                                                     |
| G4 no people cell moves from within 2 SE of break-even to below | PASS                                                                            |
| G5 no people cell moves from within 2 SE of break-even to above | PASS                                                                            |
| G6 the record key census with the option on is like with like   | PASS (law)                                                                      |
| G7 cost bounded                                                 | PASS (law, ratio under 3)                                                       |

Largest cell moves: PLO5 heads-up river under 0.4 pot fold went from 0.357 to 0.196 against a 0.218 break-even (z +2.2 to -0.4). PLO5 heads-up turn 0.7 to 1.1 went from 0.576 to 0.554 against 0.476 (z +5.1 to +3.9). PLO5 heads-up river 0.4 to 0.7 went from 0.526 to 0.611 against 0.337 (z +3.7 to +5.5): the option folds more there.

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer a65e649867c; source placed verdict-only; arm O vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer a65e649867c; source placed verdict-only; arm O vs off; replayed 2697 of 2697

The two rows above were written by the scorer (`server/scripts/audited-decision-replay.ts --row`, unedited) on 2026-12-05 by lead-15 worker MET15 (lane `plo-lead7-01TLQer8/l15-met/aud/`): the standing PLO hand-audit sets re-decided at this branch (merged with main a30ab7b0) with the live switch rows of 2026-12-05T23:15Z, off against off plus this option, seeds through harnessStreamSeed, opponent memory off. With no opponent record the option has nothing to read, so the rows are uninformative (0 changed): they record that the option moves no audited decision, not that it helps.

## Guards

`server/src/engine/anOmahaRecordReadsItsOwnCell.law.test.ts` covers four points. On real decisions it changes at least one decision through the engine decide, carrying its receipt. Every change is fold to call or call to fold. Off never fires the receipt. With the option on, every record comparison of the census agrees on every dimension. Replacing the gate with false fails two of its tests. `server/src/engine/anOmahaRecordOwnCellIsFast.law.test.ts` is the cost law. `aRecordReaderKeyHasAWriter.law.test.ts` keeps listing the mismatch classes while the option is off.

## What Is Not Done

The per-hand receipt (`HorseHandOptionReceipts`, added 2026-12-03 by lead-14 worker OWNCELL) is `omaha_record_own_cell_decided` with before none: the option acts inside the prices, so a before/after change would need the off verdict computed as well; the receipt names the action of every decision in which a price read a record through the option, including decisions the read left unchanged. The harness value-only and people cards, the mirrors and the audited replay were not run by this worker.

## Grades On Record

- 2026-12-03 (lead-13 KEYTYPE; bars sha256 1c61d1c4; replay seeds 1, 7, 42 raw, the stream re-seeded at every node): G1 FAIL (1 raise to call, hand ce047ad9 flop), G2 +57.13 +/- 37.48 bb (n 31) PASS, G3 -8.83 +/- 43.54 bb (n 26) PASS, G4/G5 PASS. Evidence NOT MET in both games.
- 2026-12-05 (lead-15 REGRADE15; same bars, job and switch rows; seeds through harnessStreamSeed (#12701), node-mixed indices 1, 7, 42; lane record `plo-lead7-01TLQer8/l15-regrade/omahaRecordReadsItsOwnCell-CORRECTED.md`): G1 PASS (137 changes, 0 raises), G2 +57.13 +/- 37.48 bb (n 31) PASS, G3 +16.39 +/- 48.90 bb (n 27) PASS, G4/G5 PASS. Evidence MET for PLO5; NOT MET for PLO4 (n 0). Diagnostic, not a grade: hand ce047ad9 at 31 mixed seeds, off raise 8 / call 23, on call 31.
