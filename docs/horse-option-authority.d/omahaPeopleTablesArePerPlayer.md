# omahaPeopleTablesArePerPlayer: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-08: graded once against the pre-registered bars).** **State: OFF (registered by migration 20261208224728; no switch row).** Game scope: `horse.omahaGameScope.omahaPeopleTablesArePerPlayer` (0 both, 4 PLO4 only, 5 PLO5 only). NLH, PLO6 and tournaments: not in scope (no live pooled Omaha people table is read there; the Hold'em people tables are 10-30% one person). It may go to shadow or on only after its grade is MET for that game; the grade's bars were written and hashed before the build (lane folder plo-lead16-01BNteGa, people-tables worker, b2 BARS.md, sha256 eeae180ad19b...).

Built 2026-12-08 by PLO lead-16 worker people-tables (build 2 of the adapt-audit programme; Claude session 01BNteGaom7BMrGxsikVsRt3; lane record: worker folder people-tables-b2, LOG.md and GRADE.md). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game. Ported, not merged, from lead-15's peopleCellsArePerBettor (branch agent/plo-lead15-01Gw7aDs/people-cell-per-bettor, head fe52c2e67770, graded NOT MET 2026-12-06): the estimator (a57d35fc), the per-person grouping of the fold and facing-bet fits (75103270, 8c03cfac and the river regions refit of fe52c2e6), the receipt frame and the law shapes (fe52c2e6). New here: the top-three rule, real per-player refits of the hidden, river pot type, turn pot type and turn line splits, the multiway river fold and the raise-fold tables, the caller width and the flop cells, and the one door (HorseOmahaPeopleTables.ts) instead of a flag threaded to each reader.

## The Defect It Answers

Every live Omaha people table tallied spots into a cell, so a person counted in proportion to how often he plays. In the fit window (people export Oct 27 - Dec 1 2026) one person made 73.2% of the PLO5 people contributions (top three 85.8%; PLO4 23.6% / 47.3%), and every PLO5 cell was his price: river fold to a 0.7-1.1 pot opening bet heads-up pooled .727 (both games) against .648 over players; the PLO5 people fold table's river all-lines 0.7-1.1 cell .748 pooled against .636 over players; multiway river fold to a big bet .898 against .809. Root cause: docs/horse-root-causes.d/every-omaha-people-table-was-one-player-because-the-fits-counted-spots.md.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot: the Omaha option game scope), every street. Every live Omaha people table is read from its fit PER PLAYER (`scripts/ops/people-per-player-fit-lib.mjs`: beta-binomial per family, each person's own rate shrunk to the population with one saturating weight per person, a bootstrap over people as the uncertainty, a cell whose top player holds over 1/3 of its weight or top three over 2/3 carries its parent; PLO4 and PLO5 pooled per person). Fit window: people export Oct 27 00Z - Dec 1 00Z 2026 (`server/scripts/omaha-facing-bet-people-prior-export.sql`, read-only), 30,481 hands. Tables (each beside its live table, same shape, in `server/src/engine/*.perPlayer.data.ts`):

- facing-bet bettor cells (bluff, fold, record reference nonTop20, river regions, flop, caller width) and the hidden, river pot type and turn pot type splits: `server/scripts/omaha-facing-bet-people-prior-fit.ts`;
- turn line split: `server/scripts/omaha-turn-line-people-prior-fit.ts`;
- people's heads-up fold to an opening turn / river bet: `scripts/ops/omaha-people-fold-fit.mjs --export`;
- people's multiway fold to an opening river bet: `scripts/ops/omaha-multiway-river-fold-fit.mjs --export`;
- people's fold to a postflop raise: `scripts/ops/omaha-people-raise-fold-fit.mjs` (new in the repository: the live table's lane script no longer exists; this generator re-implements its stated definitions and reproduces 180 of the live table's 356 cells exactly, root cells within 12%).

Regenerate: run each fit on the export days with `--per-player-only` / `--per-player-out`, then prettier. `server/src/engine/HorseOmahaPeopleTables.ts` is the one door to every table; HorseLogic.decide opens the per-player frame for a decision in the option's scope, so every reader of the decision reads the per-player table, with its own arithmetic unchanged. Off: no frame, every reader reads the live table (flag-off 0 differences). Both directions: whatever each price does with the cell. No clamp, size rule, identity key or unshown card. Not refitted: the V38 people fold tables by pot type (read only by default-off V38 options) and the Hold'em people tables.

Per-hand receipt `omaha_people_tables_per_player_changed` (option off action > option on action): with telemetry armed the engine makes the same decision again with the option off on the rewound RNG, telemetry suspended; it decides nothing. Guards: `server/src/engine/thePeopleTablesAreFittedPerPlayer.law.test.ts`, `server/src/engine/theOmahaPeopleTablesPerPlayerChangeRealDecisions.law.test.ts`, `server/src/engine/theOmahaPeopleTablesPerPlayerAreFast.law.test.ts`.

## What Was Measured

Graded once, 2026-12-08, on head 13caf3cef9b6 against the pre-registered bars (sha256 eeae180ad19b...), never loosened. Memory-ON strict-causal replay of every postflop PLO4/PLO5 cash Horse decision with a person live, production switch rows of 2026-12-08, seeds 1/7/42, every line labelled with the build-1 traffic band of the fit window: unseen Dec 1 - Dec 8 21Z 6,431 decisions, plus the in-sample extension back to Oct 27 (lead ruling) 71,477 decisions. Changed decisions: PLO4 320 (77 against the top player, 243 against everyone else), PLO5 440 (328 / 112). Realised chips of valued changes (one arm the recorded action, the other a fold or check); audit = the repository PLO hand audit at the built head, own cards only (718 of 760 changes priced).

| Bar                                            | PLO4                                                          | PLO5                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| F1 flag-off (absent and off)                   | PASS 0 of 34,254 each                                         | PASS                                                                 |
| C1 cost                                        | PASS: median on/off 2.02, worst case 0, p99 21.46 vs 10.70 ms | PASS                                                                 |
| L1 law (both mutations fail it)                | PASS                                                          | PASS                                                                 |
| R1 without the top player, n >= 30             | NOT MET (thin): +2.30 +/- 5.49 bb, n 28 (unseen n 1)          | NOT MET (thin): -1.93 +/- 7.59 bb, n 19 (unseen n 1)                 |
| R2 the top player                              | PASS: -0.34 +/- 4.89 bb n 10; audit fixed 59 / newly wrong 10 | FAIL: -10.48 +/- 13.43 bb n 79, but audit fixed 99 / newly wrong 161 |
| R3 audit                                       | PASS: fixed 221 / newly wrong 39; 1 judged cell, agrees       | FAIL: fixed 123 / newly wrong 219; 1 judged cell, agrees             |
| S1 / S2 / S3 synthetic bettors (ON-OFF bb/100) | PASS -0.01 +/- 4.55 / +6.22 +/- 5.99 / +0.13 +/- 3.58         | PASS -0.75 +/- 4.01 / +1.37 +/- 5.58 / -3.71 +/- 4.41                |
| P1 receipt on every change                     | PASS 320 / 320                                                | PASS 440 / 440                                                       |

What failed in PLO5: river opening bets removed (bet to check). Against the top player 150 audited, 8 fixed and 113 newly wrong (audit -5.32 bb each, realised -20.14 bb, n 51); against everyone else 60 audited, audit -9.32 bb, realised -10.84 bb, n 9. The per-player fold table is lower than the pooled one (river 0.7-1.1 pot, all lines: .636 against .748), so the bluff prices give up river bets both the audit and the results say were profitable. PLO4 fails on sample alone (28 valued changes against everyone else, 30 needed).

## Replay

- Replay: NOT RUN (the audited-decision scorer was not run for this option; its grade replayed every postflop PLO4/PLO5 cash Horse decision with a person live and judged the changes with the repository PLO hand audit, in the table above)
