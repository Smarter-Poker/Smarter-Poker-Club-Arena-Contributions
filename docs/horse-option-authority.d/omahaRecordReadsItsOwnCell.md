# omahaRecordReadsItsOwnCell: Authority For The Live Switch

**Evidence NOT MET on the code that would go live, for PLO4 and PLO5 (re-grade 2026-12-08 on origin/main f460c4ba9463, PLO lead-16 worker owncell-regrade; Re-Grade 2026-12-08 below).** **State: SHADOW since audit #285, 2026-12-08T20:07:21Z.** (registered by migration 20261203074200, no switch row). The 2026-12-05 PLO5 pass was graded on f56c9db592cb; the 2026-12-08 re-grade on the current code could not reproduce its replay job (its inputs were deleted), so G0-G5 are NOT REPRODUCED there, G6 and G7 pass, and on the nearest inputs on disk the current code decides exactly as the graded code at all 6,033 nodes while G4 and G5 fail for both. History: graded once on 2026-12-03 on bars written before the grade (lane `plo-lead7-01TLQer8/l13-keytype/BUILD.md` G0-G7, sha256 1c61d1c4fd8970d89655852d869b583d63116759b0a5d672ebb9ba7c2e85c23b), then re-graded once on 2026-12-05 on the same bars, the same job (6,033 nodes) and the same switch rows. Why the re-grade: the 2026-12-03 replay re-seeded the strategy stream at every node with the raw seeds 1, 7 and 42, whose first draws are 0.00006, 0.00044 and 0.00264, so every roll of the form rand() < p fired in both arms; that instrument defect was fixed by #12701 (one helper, harnessStreamSeed(nodeKey, seed), with a law), and the re-grade seeds every node through it (node-mixed seed indices 1, 7, 42). Both grades stay on record (Grades On Record below). PLO5, corrected, on f56c9db592cb: every bar passed. G1 (every change is fold to call or call to fold) PASS: 137 changes, call to fold 57, fold to call 80, no raise changed; G2 real added calls +57.13 +/- 37.48 bb (n 31); G3 real removed calls +16.39 +/- 48.90 bb (n 27); G4 and G5 no people-bettor cell crossing 2 SE. PLO4: no real calls in the window (G2 and G3 n 0), no evidence. Caveats: the 2026-12-03 grade FAILED G1 on one node (hand ce047ad9, PLO5 flop, a raise that becomes a call); on the corrected stream the option-off code raises there in about 26% of runs (8 of 31 mixed seeds), a coin flip of the off code that the old seeds always fired, so the G1 pass rests on that one seed-split node; the harness cards and mirrors were not run, and the audited-decision replay (memory off) changes no audited decision, so it says nothing either way. Game scope: PLO5 only, runtime setting `horse.omahaGameScope.omahaRecordReadsItsOwnCell` = 5 published before any switch write. Watch-only bars for PLO5 were written before any live data and are not in the repo: lane `plo-lead7-01TLQer8/l15-regrade/SHADOW-BARS-omahaRecordReadsItsOwnCell.md`, sha256 5cb6cde968f94a8855e3b0e06679aeb8752c36b1ca4a861484c5174d59fd8dfc.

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

## Re-Grade 2026-12-08 On Current Code

Run once by PLO lead-16 worker owncell-regrade (session 01BNteGaom7BMrGxsikVsRt3; lane record `plo-lead16-01BNteGa/owncell-regrade/LOG.md`; instrument `plo-lead16-01BNteGa/owncell-regrade/INSTRUMENT.md`, sha256 62e782c715f6828e508829708fdb9c7b563c85a6cb2f9b045aefbcb9d973a886, written before any replay). Same bars G0-G7 (sha256 1c61d1c4, verified unchanged), same job definition (the 6,033 nodes of `l13-keytype/meas/job-fb.json`, arms off against off plus this option, seeds 1, 7 and 42 through `harnessStreamSeedFor`), same grade script (`l15-regrade/src/own-grade.py`, only the path of the realised file changed). Code graded on 2026-12-05: f56c9db592cb (#12629 head 8b3f012c plus a local merge of #12701, never pushed). Code graded now: origin/main f460c4ba9463 (the hashed source below is unchanged at ca02ed4cff83).

- Graded-Code: sha256 b3dd5bd7cc15219f656a6726a1a06471b331295b5c924c9990a5012ab51e4c7a; files server/src/engine/HorseOmahaBetRead.ts, server/src/engine/HorseOmahaFacingBetPeoplePrior.ts, server/src/engine/HorseOmahaMeasuredBettorRange.ts, server/src/engine/HorseRecordKey.ts, server/src/engine/HorseOmahaFlopPressureCapPriced.ts, server/src/engine/HorseOmahaFlopCallTree.ts, server/src/engine/HorseOmahaFlopFacingBetEvRule.ts, server/src/engine/HorseOmahaReraisedFlopFoldPriced.ts, server/src/engine/HorseLogic.ts; graded 2026-12-08 on f460c4ba9463

### What Changed On The Option Path Since The 2026-12-05 Grade

Line numbers are on f460c4ba9463. The other files of the path (`HorseOmahaFlopPressureCapPriced.ts`, `HorseOmahaFlopCallTree.ts`, `HorseOmahaFlopFacingBetEvRule.ts`, `HorseOmahaReraisedFlopFoldPriced.ts`) are unchanged since f56c9db592cb.

1. `HorseOmahaFacingBetPeoplePrior.ts:396-438` (#12873, 276ce82972c5): a thin own cell (fewer than 12 people shown bets, own reference null). Before: the thin own cell became the reference, its value was null, and the shown record, the river frequency prior and the river line prior were all dropped (ratio 1). Now: the shown record stays dropped, but the frequency prior (`omahaRiverBetPriorReadsHisFrequency`, live ON) and the line prior read the price cell (`freqPnt`). A decision change wherever a river bettor has a thin own cell and a frequency record.
2. `HorseLogic.ts:39275-39296` (#12873): the priced flop value raise of `omahaValueRollIsPriced` (`r8OwnRec`) now passes this option, so with both on it reads the own-cell record (before: the plain record). `omahaValueRollIsPriced` has no live row (OFF): no live effect today.
3. `HorseOmahaBetRead.ts:1600-1606` and `1794-1801` (#12917, f87843daa29e): the leave-one-out of the own-cell population reference subtracts the decision record row (`ownC`) under `opponentRecordIsOnePerPlayer`; with that option off (no live row) `ownC` is the same cell as before. Line 1801: the receipt mark is set only when the record has shown bets and a usable reference (receipt only).
4. Every own-record read on the path (`HorseLogic.ts` 14944, 17640-18017, 18427-18439, 24594, 37447, 39289) is wrapped in `omahaBetReadWithRecency(opts.omahaOwnRecordIsRecencyWeighted === true, ...)` (#12792, #12822, landed through #12852 and #12873); with that option off (live: off) the read is the same. `HorseLogic.ts:17759` adds `|| riverMucked` to the record key hidden counting only under `omahaRiverRecordCountsMuckedBets` (#12915, no live row).
5. Receipts only: `omahaPeoplePriorRecordRatio` (`HorseOmahaFacingBetPeoplePrior.ts:315-343`), `omahaFlopPeoplePriorShare` and `omahaMeasuredBettorRange` (`HorseOmahaMeasuredBettorRange.ts:243-247`) fire `omaha_record_own_cell_read` only with telemetry on and only when a reference was read (#12873); the per-hand receipt block at `HorseLogic.ts:15138`; telemetry-only counterfactual reads at `HorseLogic.ts:24649` and `39333`; `HorseRecordKey.withRecordCensusSuspended` (#12915).
6. #12852 (9369e6de016c) landed the option on main; a site-by-site read of the path against f56c9db592cb found no other change.

### The Grade

The recorded job could not be re-run exactly: its switch rows (`l12-auditall/out/switch-rows-now.json`), realised file (`l12-auditall/out/realised-raw.json`) and memory inputs (`l12-woo96/hist`, `l12-woo96/betread`) were deleted from the lane disk, and this worker had no production read. Substitutes: realised `l15-peoplecell/g/realised.json` (re-grading the 2026-12-05 output with it gives exactly G2 +57.13 +/- 37.48 n31 and G3 +16.39 +/- 48.90 n27); switch rows of 2026-12-02 23:11 (`l13-randval/switch-rows-live.json`, 76 ON); history to Nov 20 06Z plus Nov 22 06Z to Dec 8 06Z (a two-day gap); bet-read days from Nov 22 only (7,651 bet-read hands against 29,496 in the recorded run). Reproduction check, written before it ran: the graded code f56c9db592cb on the substitutes differs from the recorded 2026-12-05 output at 155 of 6,033 nodes in the off arm and 135 in the option arm, so the substitutes do not reproduce the job, and G1-G5 are recorded NOT REPRODUCED, not passed.

On those same substitutes the current code and the graded code make the same majority decision at all 6,033 nodes in both arms (only the `omaha_record_own_cell_read` receipt differs, at 565 nodes: item 5). So on this job the code changes since the grade change no decision; the job itself is what could not be repeated.

| Bar                      | 2026-12-05 (f56c9db592cb, recorded inputs) | 2026-12-08 (f460c4ba9463)                                                                                                                            |
| ------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0 flag-off 0 in 28,000  | PASS (on the 2026-12-03 branch)            | NOT REPRODUCED: the job compared the option branch with its pre-option base; on main the option is merged and no pre-option base of this code exists |
| G1 direction             | PASS (137 changes)                         | NOT REPRODUCED (on the substitutes: PASS, 115 changes, call to fold 72, fold to call 43, no raise changed)                                           |
| G2 real added calls      | PASS +57.13 +/- 37.48 bb (n31)             | NOT REPRODUCED (on the substitutes: -13.54 +/- 25.88 bb, n16)                                                                                        |
| G3 real removed calls    | PASS +16.39 +/- 48.90 bb (n27)             | NOT REPRODUCED (on the substitutes: +87.54 +/- 61.27 bb, n28: the calls it removes won on average, not by 2 SE)                                      |
| G4 over-call             | PASS                                       | NOT REPRODUCED (on the substitutes: FAIL, PLO5 heads-up turn under 0.4 pot moves from z -1.4 to -2.4)                                                |
| G5 under-call            | PASS                                       | NOT REPRODUCED (on the substitutes: FAIL, PLO5 heads-up river 0.4-0.7 pot moves from z +1.9 to +4.3)                                                 |
| G6 census like with like | PASS (law)                                 | PASS (`anOmahaRecordReadsItsOwnCell.law.test.ts` 4/4, `aRecordReaderKeyHasAWriter.law.test.ts` 4/4)                                                  |
| G7 cost bounded          | PASS (law)                                 | PASS (`anOmahaRecordOwnCellIsFast.law.test.ts` 2/2, ratio 0.98, limit 3)                                                                             |

The substitute numbers are the same for the graded code (decisions identical): they show that the 2026-12-05 pass of G4 and G5 depended on the memory inputs, not that the code regressed. Verdict on the bars as written: no bar of G0-G5 passed on the current code, so Evidence is NOT MET on the code that would go live, for PLO4 and PLO5. Nothing was tuned and no switch was changed.

### Information For The Lead (Not A Bar): Who It Helps

Memory-on replay on f460c4ba9463 with the live rows of 2026-12-08 (off arm = live rows, option arm = live rows plus this option), seeds 1, 7, 42 mixed: 6,252 PLO5 Horse decisions facing a person wager since 2026-11-20 06Z, from the on-disk jobs (other people Nov 20-28 and Dec 1-6, the frequent player Nov 20 to Dec 6, the 2026-12-03 job, and the 26 post-Dec-4 changed calls against the frequent player). Not covered: other people after Dec 6 00Z, the frequent player Dec 6-8 outside those 26 calls; memory has the same two-day gap and bet-read from Nov 22. Realised = chips from the decision on, public results, only where the Horse really called; unvalued changes are counted.

| Group                                        | Nodes | Changed           | Calls removed: realised of those calls | Calls added: realised of those calls | Net on valued nodes |
| -------------------------------------------- | ----- | ----------------- | -------------------------------------- | ------------------------------------ | ------------------- |
| Post-Dec-4 calls against the frequent player | 26    | 7                 | -104.32 +/- 44.59 bb (n7)              | n0                                   | +730.2 bb           |
| Frequent player from Dec 4 23:56Z            | 326   | 12 (2 unvalued)   | -62.05 +/- 54.55 bb (n10)              | n0                                   | +620.5 bb           |
| Frequent player before Dec 4 23:56Z          | 5,173 | 144 (80 unvalued) | +85.57 +/- 41.85 bb (n46)              | -13.45 +/- 33.85 bb (n18)            | -4,178.4 bb         |
| Everyone except the frequent player          | 753   | 0                 | n0                                     | n0                                   | 0                   |
| Everyone                                     | 6,252 | 156 (82 unvalued) | +59.21 +/- 36.36 bb (n56)              | -13.45 +/- 33.85 bb (n18)            | -3,557.9 bb         |

Reading: against other people it changes nothing in this window (their own cells are too thin to be read); against the frequent player it removes losing calls after his Dec 4 shift and removed winning calls before it. It is not a fix for people in general.

## Grades On Record

- 2026-12-03 (lead-13 KEYTYPE; bars sha256 1c61d1c4; replay seeds 1, 7, 42 raw, the stream re-seeded at every node): G1 FAIL (1 raise to call, hand ce047ad9 flop), G2 +57.13 +/- 37.48 bb (n 31) PASS, G3 -8.83 +/- 43.54 bb (n 26) PASS, G4/G5 PASS. Evidence NOT MET in both games.
- 2026-12-05 (lead-15 REGRADE15; same bars, job and switch rows; seeds through harnessStreamSeed (#12701), node-mixed indices 1, 7, 42; lane record `plo-lead7-01TLQer8/l15-regrade/omahaRecordReadsItsOwnCell-CORRECTED.md`): G1 PASS (137 changes, 0 raises), G2 +57.13 +/- 37.48 bb (n 31) PASS, G3 +16.39 +/- 48.90 bb (n 27) PASS, G4/G5 PASS. Evidence MET for PLO5; NOT MET for PLO4 (n 0). Diagnostic, not a grade: hand ce047ad9 at 31 mixed seeds, off raise 8 / call 23, on call 31.
- 2026-12-08 (lead-16 owncell-regrade; same bars and job definition; code origin/main f460c4ba9463): G0-G5 NOT REPRODUCED (recorded inputs deleted; on the nearest inputs G1 PASS, G2 -13.54 +/- 25.88 bb n16, G3 +87.54 +/- 61.27 bb n28, G4 FAIL, G5 FAIL, identically for the graded code), G6 PASS, G7 PASS (ratio 0.98). Evidence NOT MET on the current code, PLO4 and PLO5.
