# omahaFacingBetOwnRecordPricesBothWays: Authority For The Live Switch

**Evidence NOT MET for PLO5; Evidence NOT MET for PLO4 (graded once, 2026-12-08, commit 4b6741796187, against bars written and hashed before the build: lane `plo-lead16-01BNteGa/regime-read/BARS.md`, sha256 88cd7d391e2a441b34b2eb29163ce538f336d55d768843127cdc76366ebe1929, which holds lead-15's bars `plo-lead7-01TLQer8/l15-plo2side/BARS.md` (sha256 a30e211f...) verbatim, with `BARS-ADDENDUM.md` sha256 9e07426f119220fe..., a correction of the declared arithmetic written before any grade).** The option read a band at the decisions it covers and changed NONE of them: 0 of 3,372 PLO5 and 0 of 554 PLO4 real turn/river decisions facing people (Nov 17 to Dec 7), 0 in 120,000 simulated heads-up deals. It does no harm and it does not fix the defect it was built for. This file does not authorize switching it on. Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`, registered by migration `20261208173301_horse_option_register_own_record_both_ways`; it lands as a record.

**State: OFF** (release default: no switch row; never switched).

Designed by PLO-OWNER lead-15 (lane PLO2SIDE, 2026-12-06; commit 2312892e, never graded or pushed). Rebuilt on main's recent layer and one record, graded and landed by lead-16 worker regime-read (session 01BNteGa).

## The Defect It Answers

A frequent PLO5 player bluffed heavily through Dec 3 and bet for value on Dec 5 (his shown turn and river first bets were not value 61% of the time in the 72 hours before 2026-12-04 23:56Z, n 90, and 35% on Dec 5, n 54). The Horses kept calling: between Dec 4 23:00Z and Dec 6 01:00Z they made 26 losing heads-up calls of his turn and river bets after his 20th shown bet of that window. Two causes in the price (root cause: `docs/horse-root-causes.d/the-omaha-bettor-record-weighs-every-shown-bet-alike-and-its-reads-only-add-calls.md`): the bettor's record weighs every shown bet alike (72 hours at weight 1, or his lifetime under the one record), and every per-bettor read added after the Nov 27 over-fold order can only turn a fold into a call.

## What It Does

PLO4/PLO5 cash, HEADS-UP, a Horse facing the bettor's first wager on the turn or river. Multiway and raises are out of scope (counted as not covered in the grade). The bars declared a person's wager; the repository's law `anOmahaRuleNeverKeysOnPersonVsHorse` (owner rule 8) forbids a rule keyed on person against Horse, so the pushed code applies one rule to every bettor. Only decisions facing people were graded; decisions facing a Horse bettor were not.

- One accessor (`HorseOmahaBetRead.omahaOwnRecentRecordOf`) reads his turn and river first-bet cells twice: the row every price reads (the 72-hour row, or his one record's row when `opponentRecordIsOnePerPlayer` is installed) and the recent layer that store already keeps (#12792), aged to the decision's own time. No new store.
- `HorseOmahaOwnRecordBothWays.omahaOwnRecordBand`: observed not-value bets over the bets people's cell expects, a Gamma prior of 8 pseudo-bets at people's measured mean 1.092 (lead-15 M1), and two hypotheses at prior odds 1:1 (his recent bets come from the ratio of his older ones, or from their own). The mixture of the two posteriors gives his current ratio with its uncertainty, as a band around the ratio his whole record gives (1 = no change).
- Decision: the served call becomes a fold only where the WHOLE served price, re-run with his record ratio scaled to the band's top, still folds; the served fold becomes a call only where it calls at the band's bottom. A band that holds 1 changes nothing. Never a raise, no random draw (the strategy stream is put back after the re-run), nothing keyed to an identity or to person against Horse, public actions and shown cards only.

## Grade (once; every bar recorded)

Instruments: strict causal memory-ON people-only replay (every hand completed before each decision, bet-read store rebuilt at each 04:00 Chicago from 72 hours, hand times fed, live switch rows of 2026-12-07 as the off arm, node-mixed seeds 1/7/42, wager amounts recorded); simulated heads-up bettors (HorseGradeHarness, 5 kinds x 2 games x 40 worlds x 300 deals, memory on, paired by deal). The replay was run twice on the same commit: the first run's pull took the Horses' cards from `hand_history.hole_cards`, which holds only cards that reached showdown, so it dropped the decisions where the Horse folded (1,025 decisions, 97% recorded calls); the corrected run reads the Horses' cards from `ca_hand_facts` (5,536 decisions from Nov 1, 0 errors). Both changed 0 decisions; the numbers below are the corrected run's. After the grade the pre-push laws required two source changes (the person gate removed; the re-run no longer rewinds the stream first, the house isolation pair instead): the corrected replay was run again on the pushed code and its lines are identical to the graded ones (5,536 decisions, 0 differences in action, amount or receipts), and flag-off was re-run on the pushed head.

| Bar                                                    | Recorded                                                                                                                                                                                        | Verdict                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| B1 flag-off                                            | `scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`: 0 differences in 28,000 decisions (same action, amount, decision JSON and receipts)                                          | PASS                                        |
| B2 cost                                                | law (40 states): on/off 0.98 telemetry off, 1.00 on; all 904 covered states: median 1.01 and 1.08, p99 0.96 and 1.16; worst case one re-run of the served price (source-checked)                | PASS                                        |
| B3 both directions, zero raises                        | call to fold 0, fold to call 0, raises 0                                                                                                                                                        | FAIL                                        |
| B4a removed calls lost (change window)                 | n 0                                                                                                                                                                                             | FAIL (not evaluable)                        |
| B4b reaction after his 20th shown bet                  | 54 shown bets in the window; 26 losing in-scope calls after the 20th; removed 0                                                                                                                 | FAIL                                        |
| B5 no harm while he bluffed (Nov 20 to Dec 4)          | 0 changed of 2,043 decisions; removed n 0, added n 0                                                                                                                                            | FAIL (not evaluable; no harm seen)          |
| B6 people without him (10+ shown bets, Nov 1 to Dec 6) | PLO5 5 persons, 0 changed of 437; PLO4 9 persons, 0 changed of 1,042                                                                                                                            | FAIL (not evaluable; no harm seen)          |
| B7 simulated value-only / bluffer / switcher           | value-only: 0 calls removed; bluffer: 0% call to fold; switcher: no call removed                                                                                                                | FAIL                                        |
| B8 receipt only on a changed decision                  | behaviour law on 1,081 real states                                                                                                                                                              | PASS                                        |
| B9 source law (two-way or declared)                    | 4 of 4, mutation-checked                                                                                                                                                                        | PASS                                        |
| C1 no harm to players who did not change               | (a)(b) n 0; (c) 0 of 385 PLO5 and 0 of 482 PLO4 in-scope decisions changed; (d) simulated average bettor 0% changed, stationary bluffer and value-only on minus off 0.000 +/- 0.000 bb per deal | FAIL on (a)(b) (not evaluable); (c)(d) PASS |
| C2 reaction within 40 shown bets                       | real: none in his 75 shown bets after the change; simulated: none                                                                                                                               | FAIL                                        |
| C3 bluff-then-value (simulated)                        | he shows a median of 1 turn/river bet in the 150 deals after the switch (max 8); no call removed; on minus off 0                                                                                | FAIL                                        |
| C4 value-then-bluff (simulated)                        | median 4 shown bets after the switch (max 10); no call added; on minus off 0                                                                                                                    | FAIL                                        |
| C5 minimum samples (simulated)                         | 10 cells x 40 worlds x 300 deals; 294 to 880 band reads per cell                                                                                                                                | PASS                                        |
| C6 split table                                         | every cell 0 changed: before the change, him 2,727 decisions and others 423; after, him 198 and others 24 (PLO5); PLO4 554                                                                      | FAIL (not evaluable)                        |
| C7 determinism                                         | two runs, 1,025 decisions, 0 differences; the stream law passes                                                                                                                                 | PASS                                        |
| C8 Replay row                                          | four rows below, 0 errors                                                                                                                                                                       | PASS                                        |
| C9 guards fail without the fix                         | 6 of 6 mutants caught                                                                                                                                                                           | PASS                                        |

## Why It Changed Nothing (failure analysis)

**Calibration, not wiring.** The read reached the decision site (its receipt `omaha_own_record_both_ways_read` fired at 4,314 of the 5,536 replayed decisions, and the guard tests turn calls into folds through the same code on a value-only record), but the band never excluded 1, so the price was never re-run: of 4,619 in-scope band reads, the 2,192 served calls had a band top of at least 1.059 (PLO5) and 1.167 (PLO4) and the 2,289 served folds a band bottom of at most 0.901 and 0.849, and the weight of "he changed" never passed 0.611. The band is one standard deviation around a change / no-change mixture whose spread already includes the gap between the two hypotheses, so it can leave 1 only when that weight is well above 0.5, which a 1:1 prior, a Gamma prior of 8 and about 13 effective recent shown bets never reached; a narrower band or a longer recent layer is a new option with new bars, not a fix to this build. Per-node figures: `out/bands-corr.jsonl` in the lane folder, summarized by `plo-lead16-01BNteGa/pr-finish/bands.py`.

- The band never left 1. Against the frequent player after the change the band's top was never below 1.059 times his whole-record ratio and the weight of "he changed" never above 0.61 (3,774 bands read at the graded decisions; `out/bands-corr.jsonl` in the lane folder).
- The recent layer is too short to prove a change. With its decay (0.99 per street opportunity, 12-hour half-life) it held a median of 13 effective shown bets of his after the change (6 to 18). His change is 2.5 standard errors only after 40 shown bets at full weight (first 10: -1.9; 20: -1.3; 40: -2.5; 60: -2.9), and he made 54 between Dec 4 23:00Z and Dec 6 01:00Z. An honest one-standard-deviation rule on 15 bets cannot act.
- The change was one day long. His not-value share was 0.35 on Dec 5 (n 54), 0.54 on Dec 6 (n 13) and 0.75 on Dec 7 (n 8).
- A simulated heads-up bettor shows 1 to 4 turn/river first bets per 150 deals. No read of shown bets can see a switch inside 150 heads-up deals; that bar needs a read of what he does (how often he bets), not of what he shows.

## What The Existing Option Did On The Same Replay

`omahaOwnRecordIsRecencyWeighted` (off since audit #271) ran as a second arm: PLO5 24 changes (14 call to fold, 10 fold to call); removed calls realised -101.19 +/- 48.21 bb (n 9: it saved 910.8 bb); the one added call with a known result won 32.25 bb; on minus off +94.30 +/- 43.67 bb per changed decision (n 10). 20 of the 24 were before the change. PLO4: 2 fold to call, no known result. The losing added calls flagged on 2026-12-07 (-82.05 +/- 50.33 bb, n 11) do not appear under a causal feed: that replay fed the bet-read learner two days late and without hand times; fed the same way here it adds 15 calls (+55.61 +/- 53.15 bb, n 15), and with the fold-spiral breaker disabled both feeds give identical changes.

## Prior anchor

- Baseline: unchanged people-only cell and equilibrium anchor of `HorseOmahaFacingBetPeoplePrior`.
- Population weight: unchanged; the option writes nothing and reads no population row.
- Own record: his own shown bets only, in the cells every price already reads; the band only scales the ratio those cells give.
- No unshown cards: public actions and showdown reveals only.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 463; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo4 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 463 of 463
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 406; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo5 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 406 of 406
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 452; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo4 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 452 of 452
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2245; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo5 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 2245 of 2245

The audited replay feeds opponent history and no bet-read record, so the option reads no band there; these rows say nothing either way.

## Limits

- Input fidelity: the replays carry public actions, shown cards, the Horse's own cards and the bet-read record as of the decision. They do not carry the opponent HUD packet or the durable profile rows, and the one record was not installed (the option was graded on the 72-hour row).
- Realised chips exist only where the recorded Horse called. Nothing changed, so no realised-chips bar could be evaluated.
- The recent layer is per worker; a worker that missed his latest shown bets reads a wider band and acts less.
- Heads-up first wagers only. The 436 PLO5 and 69 PLO4 multiway, raise or Horse-bettor decisions of the window are not covered.

## What On Needs

A second version on the lead's go, graded against the same bars: a recent side that keeps at least his last 40 to 60 shown bets at full weight (the one record carrying dated bets was lead-15's planned swap point). Then every bar met for a game, then watch-only bars written before any live data.

## Tests

`server/src/engine/HorseOmahaOwnRecordBothWays.test.ts`, `server/src/engine/anOmahaFacingBetReadIsTwoWayOrDeclared.law.test.ts`, `server/src/engine/anOmahaOwnRecordBothWaysIsFast.law.test.ts`.

## Rollback

Switch row off (`fn_ca_horse_option_switch_set`); no data to undo.
