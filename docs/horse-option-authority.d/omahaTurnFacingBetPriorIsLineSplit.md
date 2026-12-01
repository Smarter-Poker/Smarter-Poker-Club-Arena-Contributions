# omahaTurnFacingBetPriorIsLineSplit: Authority For The Live Switch

**State: LIVE ON since audit #218, 2026-11-28T08:31:16Z.** Built 2026-11-27 by lead-8 over-fold lane OFB (session 013U37ba) on Dan's order of 2026-11-27 12:27 PM ("we still aren't even close to fixing the over folding bug, and that should be your number 1 priority"). Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, scopable per game (`horse.omahaGameScope.omahaTurnFacingBetPriorIsLineSplit`; compiled scope 0 = PLO4 and PLO5). **Evidence NOT MET** (PLO-OWNER lead-12 record, 2026-12-01, "Live Switch Record 2026-12-01" below): switched ON at audit #218 (2026-11-28T08:31:16Z) by PLO-OWNER lead-10, never alone (omahaPeoplePriorCountsHiddenBets ON first). Its heads-up bars failed; with omahaPeoplePriorCountsHiddenBets on it acts multiway only, where its bars pass. It stays ON by PLO-OWNER lead-12 ruling while a re-grade as served runs.

## Live Switch Record 2026-12-01 (PLO-OWNER lead-12)

Ruling (PLO-OWNER lead-12, 2026-12-01, verbatim): "KEEP ON, status stays NOT MET, truthful text (failed HU bars alone; with A on it acts multiway-only where its bars pass; live in-scope calls vs people +61.84 ± 15.06, n 293). I am ordering a re-grade of B AS SERVED (A on, multiway scope) with an audited replay from a separate worker (REGRADE); its doc is updated from that result."

Ruling after the re-grade as served (PLO-OWNER lead-12, 2026-12-01, verbatim): "KEPT ON by PLO-OWNER lead-12 2026-12-01; bars iii and v recorded FAIL on small samples; a resolving PLO4 6-max value-only run is ordered; PLO4 added calls (-18.02 ± 19.78, n 22) are a standing watch".

Sources: the lane BUILD.md named in each row (`plo-lead7-01TLQer8/...`), the ON declaration cited by the switch evidence row, and the live rollback read `plo-lead7-01TLQer8/l12-val/READ-0308CT.md` (2026-12-01 09:08Z). Bars are the ones the lane wrote before its grades; "replaced" means the bar was changed and the change is stated.

| Bar (lane OFB, `plo-lead7-01TLQer8/l8-ofb/BUILD.md`, written 1:00 PM CST 2026-11-27) | Recorded grade                                                                                                                                                                                                         | Verdict                                                                                             |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1 checked-flop-line zero-equity bluff not above 0 by more than 2 SE                  | both ON, final head 058c92af (`plo-lead7-01TLQer8/l9-mt/BUILD.md`): PLO4 heads-up +4.8 +/- 1.5 (z 3.2), PLO5 heads-up +8.7 +/- 2.6 (z 3.3); PLO4 3-way +1.7 +/- 1.7, PLO5 3-way -3.0 +/- 2.7, PLO5 4+ way -5.7 +/- 2.0 | Heads-up FAILED; multiway PASS                                                                      |
| 2 value-only bettor not below -2 SE                                                  | both ON heads-up: PLO4 -1.48 +/- 0.66 (-2.2 SE), PLO5 -3.63 +/- 1.60 (-2.3 SE); multiway 6-max PLO5 -2.45 +/- 4.07, PLO4 +2.17 +/- 6.99                                                                                | Heads-up FAILED; multiway PASS                                                                      |
| 3 people-calibrated responder not below -1 SE                                        | alone PLO5 heads-up -0.14 +/- 0.12 (-1.2 SE), PLO4 -0.28 +/- 0.59; both ON heads-up PLO5 -5.44 +/- 2.84 (-1.9 SE), PLO4 +0.08 +/- 2.42; multiway 6-max PLO5 +0.10 +/- 5.72                                             | Heads-up FAILED; multiway PASS                                                                      |
| 4 audited replay, fixed at least 2 x newly wrong                                     | first rows: alone (arm LS) 0 fixed / 3 newly wrong, with A 0 / 0; as served (2026-12-01) 0 fixed / 0 newly wrong on both sets, 1 unjudged change                                                                       | Alone FAILED (a configuration no longer run); as served the replay law holds (0 / 0); uninformative |
| 5 flag-off                                                                           | 0 differences in 28,000                                                                                                                                                                                                | PASS                                                                                                |
| 6 cost                                                                               | p95 2.27 ms, max 9.43 ms; ratio 0.99 / 1.01                                                                                                                                                                            | PASS                                                                                                |
| Live since ON (READ-0308CT)                                                          | errors 0; in-scope (turn first wager) Horse calls against people: tables +65.92 +/- 16.12 bb (n 273), Lightning +6.13 +/- 8.24 bb (n 20), pooled +61.84 +/- 15.06 bb (n 293)                                           | No rollback trigger                                                                                 |
| Re-grade as served, B-i (`plo-lead7-01TLQer8/l12-regrade/BUILD.md`)                  | real turn nodes: 239 of 9,898 change, all multiway, 0 heads-up; 0 of 9,765 flop and 0 of 5,633 river nodes                                                                                                             | Acts on the multiway turn only                                                                      |
| B-ii multiway checked-flop turn bluffer, not above 0 by 2 SE                         | PLO4 +0.75 +/- 1.88 (n 95; B off +5.37), PLO5 +1.08 +/- 1.80 (n 347; B off +3.28)                                                                                                                                      | PASS                                                                                                |
| B-iii value-only, PLO4 at least -3.0, PLO5 at least -4.0 bb/100                      | PLO4 6-max -4.83 +/- 5.50 (4 divergent deals); PLO5 within                                                                                                                                                             | PLO4 FAILED as written (small sample; a resolving run is ordered); PLO5 PASS                        |
| B-v over-call                                                                        | one PLO5 3-way cell z -2.13 against -1.84 with B off (one hand); real added calls +5.68 +/- 11.71 bb (n 72); PLO4 added calls -18.02 +/- 19.78 bb (n 22)                                                               | FAILED as written (one cell, one hand); standing watch on PLO4 added calls                          |

## The Defect It Answers

The serving engine (3aa21caa9f7d, live switch rows, runtime settings v15) re-decided every recorded Horse turn decision facing a wager in PLO4/PLO5 cash hands with a person, Oct 27 23Z to Nov 27 05Z (9,898 decisions, the deciding Horse's own cards only, seeds 1/7/42; `plo-lead7-01TLQer8/l8-ofb/BUILD.md`). Pooled over lines no turn size cell leaks, but split by the flop line the over-fold sits in one place: a person's 0.7-1.1 pot turn bet after a CHECKED-THROUGH flop, faced only by Horses. Fold-through and the zero-equity bluff's result per bet against today's engine:

| cell (checked-through flop, 0.7-1.1 pot) | bets | fold-through | break-even | zero-equity bluff, bb per bet |
| ---------------------------------------- | ---- | ------------ | ---------- | ----------------------------- |
| PLO5 heads-up                            | 337  | 66.8%        | 47.2%      | +9.9 +/- 2.6                  |
| PLO4 heads-up                            | 160  | 84.4%        | 48.1%      | +5.9 +/- 1.5                  |
| PLO5 3-way                               | 201  | 65.2%        | 47.9%      | +6.5 +/- 2.7                  |
| PLO5 4+ way                              | 146  | 62.3%        | 47.5%      | +5.5 +/- 2.1                  |
| PLO4 3-way                               | 76   | 77.6%        | 47.2%      | +7.1 +/- 1.6                  |

After the bettor's own flop bet the same bluff loses (PLO5 heads-up -23.1, PLO4 -35.3 bb per bet). Every one of those folds is `omahaFacingBetEv` (`omaha_facing_bet_ev_fold`): heads-up priced by `omahaFacingBetPriorIsPeopleMeasured`, whose people cell is one per street and size whatever the flop line; multiway on the old constant bettor share (that option is heads-up only). The Horse's turn holdings after a checked flop are mostly one pair and board two pair, which it folds 80-86% of the time.

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot), the turn, a first wager (never a raise), heads-up or multiway, inside the facing-bet verdict (`HorseOmahaTurnLinePeoplePrior.ts`, wired in `HorseLogic.ts`): the bettor's non-value share is

1. his own shown bets of the turn, size and line (the same record cell `omahaFacingBetPriorIsPeopleMeasured` reads), as a Beta-binomial ratio over people's rate in the record unit of this line's cell (8 pseudo-bets);
2. the PEOPLE-ONLY cell of the flop line (checked through / wagered), heads-up or multiway, and size (`HorseOmahaTurnLinePeoplePrior.data.ts`, fitted by `server/scripts/omaha-turn-line-people-prior-fit.ts`: people's turn bets shown at showdown by people, no Horse play, no HUD population rows);
3. the balanced share for the price behind a thin cell (30 pseudo-bets).

One reader, `omahaTurnLinePeopleCell(potFrac, multiway, line, hidden)`, serves the cells. With `omahaPeoplePriorCountsHiddenBets` on (lane OFA: people's bets never shown although they did not win uncontested count as non-value) the multiway cells are the hidden-corrected ones, and a heads-up turn bet stays with that option's own hidden-corrected cell and hidden-counting record, so this option never undoes it. People cells (shown-only / hidden-corrected), 0.7-1.1 pot: checked heads-up 0.528 / 0.662 (n 53 + 21 hidden), wagered heads-up 0.389 / 0.554; checked multiway 0.385 / 0.667 (65 + 55), wagered multiway 0.318 / 0.483. A split by whether the turn was checked to the bettor was measured and not kept (0.556, n 18 vs 0.514, n 35).

No input reads whether a player is a person or a Horse, a name or an account; no unshown card. It never raises; it changes calls and folds only. PLO6, tournaments, the flop and the river are untouched. Receipts `omaha_turn_line_prior_priced`, `_checked_flop`, `_multiway`, `_record_read`, `_changed`. Staged for shadow re-decision on the turn.

## What Was Measured

Serving-engine replay of the 9,898 turn decisions with the option on (live switch rows as the base; same seeds). Checked-through flop, 0.7-1.1 pot, zero-equity bluff bb per bet (bar: not more than +2 SE above zero):

| cell                                                                           | today        | this option alone (shown-only cells) | this option, hidden cells | both options on (shipped code) |
| ------------------------------------------------------------------------------ | ------------ | ------------------------------------ | ------------------------- | ------------------------------ |
| PLO5 heads-up                                                                  | +9.1 +/- 2.7 | +1.6 +/- 2.7                         | -5.8 +/- 2.7              | -5.8 +/- 2.7                   |
| PLO4 heads-up                                                                  | +5.6 +/- 1.6 | +4.2 +/- 1.6                         | +0.1 +/- 1.6              | +3.4 +/- 1.6                   |
| PLO5 3-way                                                                     | +5.7 +/- 3.0 | -0.9 +/- 3.0                         | -10.2 +/- 2.8             | -10.2 +/- 2.8                  |
| PLO5 4+ way                                                                    | +4.5 +/- 2.2 | -2.4 +/- 2.2                         | -5.4 +/- 2.2              | -5.7 +/- 2.2                   |
| PLO4 3-way                                                                     | +7.1 +/- 1.7 | +3.7 +/- 1.8                         | -1.1 +/- 1.8              | +1.3 +/- 1.8                   |
| (OFA's option alone, for reference) PLO4 heads-up / PLO5 heads-up / PLO5 3-way |              |                                      |                           | +3.4 / -5.8 / -7.0             |

(The hidden column's heads-up rows use this option's hidden-corrected cells; with both options on in the shipped code the heads-up bet is priced by `omahaPeoplePriorCountsHiddenBets`' own cell.) Both options on, PLO4 heads-up stays just over the bar (+3.4 +/- 1.6, z 2.1): OFA's per-game PLO4 turn cell is milder than this option's pooled hidden cell (+0.1 +/- 1.6 when this option prices the heads-up bet itself).

Flag-off: `horse-flag-off-check.sh origin/main HEAD --set full`: 0 differences in 28,000 decisions. Speed (relative-cost law, 40 real turn decisions it prices, engine decide): on 8.15 ms vs off 8.20 ms per decision telemetry off (ratio 0.99), 8.27 vs 8.20 telemetry on (1.01). Fixed-harness grades: in the PR body.

## Prior anchor

- Baseline: equilibrium. The balanced non-value share for the price (`omahaEquilibriumAnchor`, two streets on the turn) weighs 30 pseudo-bets behind the people cell and is the whole prior where a cell is unmeasured.
- Population weight: the PEOPLE-ONLY cell of the flop line, heads-up / multiway and size, n / (n + 30).
- Own record: his own shown turn bets of that size and line move the share by their not-value rate over people's (8 pseudo-bets); it dominates as it grows.
- No unshown cards: the fit reads only cards people showed at showdown; at decision time the option reads the public state and the deciding Horse's own cards.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 2696; unjudged 1; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm B vs off; replayed 2697 of 2697
- Rows replaced 2026-12-01 (PLO-OWNER lead-12; re-grade `plo-lead7-01TLQer8/l12-regrade/BUILD.md`, aud/rows.B.txt): the two rows above are the replay as served, base = the live switch rows with this option off (omahaPeoplePriorCountsHiddenBets on) and runtime settings v20, arm = the same with it on, seeds 1 / 7 / 42, opponent memory off. The four rows first recorded here no longer apply: two scored this option ALONE (arm LS: 0 fixed / 2 and 0 / 1 newly wrong), a configuration the engine no longer runs (since 2026-12-01 it acts only with omahaPeoplePriorCountsHiddenBets on), and two scored it on the audit sets' older switch rows. The one change as served is a PLO5 multiway out-of-position turn fold -> call (hand f4a9f91b seat 4), unjudged (the base did not reproduce the recorded call).

Arm LS = this option alone on the live switch rows; arm B = this option with omahaPeoplePriorCountsHiddenBets (OFA's commit 26d03cb3 merged locally). Alone it changes 10 audited decisions and makes 3 newly wrong, 0 fixed (bar: fixed >= 2x newly wrong: NOT MET); with the hidden-bets option it changes 1 (unjudged).

## Known Limits

- Evidence NOT MET until the fixed-harness grades (value-only bettor, people-calibrated responder, the mucking barreller and give-up bots), the audited replay, flag-off and speed are recorded here.
- With shown-only cells (`omahaPeoplePriorCountsHiddenBets` off) PLO4 heads-up and 3-way stay above the bar: trial it with that option on.
- PLO4 heads-up out of position after a checked flop stays over (+3.8 +/- 1.0 bb per bet with hidden cells, n 52): not a people-cell question (stab and lead cells do not differ); the Horse's checked range is weak there.
