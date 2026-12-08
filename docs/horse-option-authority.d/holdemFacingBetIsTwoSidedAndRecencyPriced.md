# holdemFacingBetIsTwoSidedAndRecencyPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261206204501_horse_option_register_nlh_cash_burls_parity`. **Evidence NOT MET.** This file does not authorize switching the option on.

Built 2026-12-06 (branch `agent/nlh-cash-burls-parity-ad3eb4de`, owner explicit order 2026-12-06 14:35 CST: upgrade NLH cash with Wave-2 recency parity and the Burls TAG facing-bet and facing-raise defence).

## The Defect It Answers

1. **One-way river gate (`decision.action !== 'fold'`)**: `HorseLogic.holdemRiverFacingBetOnPeople` and `holdemTurnRiverPlanOnPeople` only evaluate standing folds (`fold -> call`) and never fold marginal bluff-catchers (`call -> fold`) against honest low-bluff bettors or value-heavy turn and river raisers.
2. **Zero turn barrel and turn/river raise tracking**: `HorseHoldemBetRead` previously tracked only river first bets and checked-flop turn stabs, leaving turn barrels and turn/river raises unread (allowing tight value-heavy turn and river raises to collect repeated stack-offs).
3. **72-hour amnesia and 0.66-pot honesty floor**: `HorseHoldemBetRead` decayed uniformly at boot every 72 hours (erasing infrequent regulars' read history while holding stale bluffs of high-volume regime shifters at full weight), and `HorseOpponentStyle` set `bigBetMinPotFraction = 0.66`, blinding the honesty read to 0.50-pot value bets.

## What It Does

Scope: no-limit hold'em cash (table and Lightning; never tournaments, Short Deck, fixed limit, bomb pots, all-in-or-fold tables, or multi-board), heads-up at the time of the wager, turn and river, facing a wager or raise.

- **Recency, barrel, and raise tracking (`HorseHoldemBetRead.ts`, additive, zero OFF impact)**: maintains a deterministic parallel fast-decay layer (`HOLDEM_BET_READ_FAST_DECAY = 0.99` per opp plus 12h timestamp half-life from the decision clock, out-of-order safe), pooled cross-street regime-shift `z^2` blend, frequency-implied fold-spiral breaker, turn barrel (`b`/`c`) counts, and per-raiser shown turn and river raise counts (`raise` line).
- **Two-sided EV consumer (`HorseHoldemFacingBetTwoSided.ts`, wired in `HorseLogic.ts`)**: evaluates both standing folds and standing calls against exact turn suit-isomorphism and river 6-region showdown equities. Calls when `EV - err > 0` (subject to value-heavy safety guard) and folds marginal bluff-catchers (`call -> fold`) when `EV + err < 0` against honest bettors and value-heavy turn/river raisers.
- **Lifetime + 7d recency HUD prior (`holdemHudAdjustedPeopleShares`)**: adjusts people's cell using the opponent's lifetime and 7d recency (`eff`) public river/turn first-wager frequency so infrequent regulars do not suffer 72h amnesia.
- **Continuous size-conditioned honesty down to 0.40-pot (`HorseOpponentStyle.ts`)**: lowers the big-bet honesty floor from `0.66`-pot to `0.40`-pot (scaled smoothly from 0.60x at 0.40-pot to 1.00x at 0.66-pot) and includes turn raises when this option is ON.

Pure arithmetic, zero unshown opponent cards, zero identity checks, zero random draws. Per-hand receipts: `holdem_facing_bet_two_sided_fold`, `holdem_facing_bet_two_sided_call`.

## Prior anchor

- Baseline: equilibrium indifference bluff share `s / (1 + 2 s)` for first bets, and the frozen people-only NLH turn/river raise table (`nlh-raise-people-20261020-20261119`) anchored to equilibrium for raises.
- Population weight: people-only measured NLH cash river and turn bet tables (`HorseHoldemFacingBetPeoplePriorTables.json`, `HorseHoldemTurnRiverPlanTables.json`, and frozen `HOLDEM_PEOPLE_RAISE_CELLS`), shrunk with `HOLDEM_FACING_RAISE_OWN_PRIOR_BETS = 4.8` and existing people prior pseudo-bets.
- Own record: opponent's own public shown wagers in the matching street, line, and size cell from `HorseHoldemBetRead` (blended across 12h/72h windows with pooled cross-street shift `z^2` and fold-spiral breaker) plus lifetime and 7d recency (`eff`) public frequency HUD evidence.
- No unshown cards: cells, bet-read store, and HUD records read only public actions and non-mucked showdown reveals; the only private hole cards read at decision time are the deciding Horse's own.

## Replay

- Replay: fixed 3; newlyWrong 1; changed 8; unchanged 2726; unjudged 4; set hvh48-D-nlh-asof-burls; scorer a65e649867c; source placed verdict-only; arm fb vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 5356; unjudged 0; set hvh48-E-nlh-asof-burls; scorer a65e649867c; source placed verdict-only; arm fb vs off; replayed 5356 of 10937

Run 2026-12-08T01:36Z on `6940ad1f7214` (live 105-row production switch snapshot as of `2026-12-08T01:30Z`, `EQUITY_GOVERNOR=off`, node-mixed seeds `1, 7, 42`), scored unedited by `server/scripts/audited-decision-replay.ts --row`:

- Replay: fixed 1; newlyWrong 0; changed 11; unchanged 2723; unjudged 10; set HVH48-D Hold'em cash vs people 48h (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm fb2 vs off; replayed 2734 of 3891

Unedited scorer line (`HVH48-D`): `arm fb2 changed 11 (1 more aggressive, 10 more passive), resized 0, illegal 0, refused 0, errors 0; fixed 1, newly wrong 0, still wrong 0, ok to ok 0, unjudged 10; per receipt: holdem_facing_bet_two_sided_call 1 changed / 1 fixed / 0 newly wrong; holdem_facing_bet_two_sided_fold 10 changed / 0 fixed / 0 newly wrong.` Additional 7-day memory-ON live NLH cash replay (Dec 1-7, 2026 on `276ce82972c5`, `11,709` decisions): `41` action changes (`turn:fold>call:37`, `turn:call>fold:2`, `river:call>fold:2`, `0` raises, `0` errors). Remains `Evidence NOT MET` pending real-card EV grading and live shadow trial.

## Grade 2026-12-08 (PLO lead-16 burls-grade): Evidence NOT MET

Graded once against tight, fundamentally sound bettors who rarely bluff (the owner's Dec 5 profile). Lane record `plo-lead16-01BNteGa/burls-grade/` (BARS.md sha256 05d7798e27536c7cf0831d9973ae6251272958fa4b0686f5d82a9df625583d9a written and hashed before any grade; two dated addenda, each hashed before any replay output, fix only the replay driver's HUD inputs and change no bar: final BARS.md sha256 42ea2a92c888bcfe78f383c3e40675a6b77f06834370e4b43a3afc3f93b4a4c3). Code graded: origin/main `f460c4ba9463`, decision code unchanged. One grade.

Method. (R) people-only causal replay of every recorded Horse decision with known own cards in has_human NLH hands 2026-11-20 06:00Z to 2026-12-08 11:00Z (PC cash 30,495 nodes, PT tournament 51,658), seeds 1, 7, 42, base = the 107 production switch rows read 2026-12-08, memory ON as of each decision: HorseMind (AsOfOpponentMemory over all has_human hands from 2026-11-10), the Hold'em bet read learned from holdings revealed at showdown only (NLH hands from 2026-10-15), and the lifetime HUD packet rebuilt from public actions (NLH hands from 2026-10-15; installed for every arm at heads-up turn and river cash decisions, as production attaches it today, and at other cash decisions only for the holdemCashAdaptationParityIsPriced arm); real-card grade by `server/scripts/audited-node-real-card-grade.py`. Tight stratum (never a decision input): a person with at least 200 NLH hands in 2026-11-10..12-08, VPIP <= 0.32 and PFR <= 0.18. (D/E) the audited sets HVH48-D and HVH48-E re-placed by `scripts/hvh48-audit-nodes.py` from a fresh pull, same driver and memory. (P) simulated players, heads-up NLH cash 100bb, 16,000 deals per persona (seeds 20261208, 20261209), fork + no-op arms of `HorseGradeHarness.gradeProbe`, memory ON (HorseMind, shown-card bet read, street record, a SparringHudStore HUD packet before every Horse decision): honest = the measured tight-honest profile (calibrated against the Horse: VPIP .304, PFR .124, 3-bet .040, folds to a 3-bet .651, folds to a flop bet .519, turn .658, river .488, air share of turn bets .088 and river bets .044; turn barrel after a flop bet .537 against the measured .33), value = the same player betting two pair or better only, bluffer = the same sizes betting every air hand, horse = the production Horse in seat 0 (not tight), potbarreler = `nlh_pot_barreler_v1`. Result: the Horse's net ON minus no-op, bb/100 +/- SE (no-op divergence 0 deals in every run).

| bar                                        | result                                                                                                                                               | verdict             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| C1 reach, people-only action changes >= 20 | 45 (14 people)                                                                                                                                       | PASS                |
| C2 replay real cards                       | +4.29 +/- 8.94 bb per changed decision (n 45); without the most frequent person +1.07 +/- 13.75 (n 27)                                               | PASS (noisy)        |
| C3 no-harm vs not tight                    | replay vs not-tight people +4.11 +/- 9.14 (n 44); probe vs horse +2.23 +/- 3.00, vs potbarreler +1.86 +/- 7.77 bb/100                                | PASS                |
| C4 gain vs tight-honest                    | probe +5.02 +/- 1.14 bb/100 (171 divergent deals); replay vs tight people n 1 (+12.0, too few, reported)                                             | PASS                |
| C5 value-only not paid off                 | probe +4.74 +/- 1.10 bb/100                                                                                                                          | PASS                |
| C6 bluffer not over-folded                 | probe +1.23 +/- 1.90 bb/100                                                                                                                          | PASS                |
| C7 audited Replay row HVH48-D              | fixed 3, newly wrong 1                                                                                                                               | PASS                |
| C8 hard safety                             | 0 illegal, 0 refused, 0 arm-only errors (PC, PT, D, E); probe 0 illegal, no-op 0                                                                     | PASS                |
| C9 flag-off 28,000                         | 0 differences in 28,000 (origin/main e27a08ef6d9a vs graded f460c4ba9463, set full; this change is documentation only)                               | PASS                |
| C10 cost / speed                           | ON/OFF time per node where its receipt fired (PC, n 1,652): median 1.17, p99 3.15 (bar 3), max 5.59; speed law `aHoldemCashBurlsParityIsFast` passes | FAIL (p99)          |
| T1 tournament scope                        | 0 changes, 0 resizes on 51,658 PT nodes and 5,356 HVH48-E nodes                                                                                      | PASS (does not act) |
| T2 tournament safety                       | 0 errors beyond base                                                                                                                                 | PASS                |

People-only changes by transition (real cards, bb): turn fold->call n 20 +6.71 +/- 8.16; river call->fold n 12 -12.73 +/- 28.44; river fold->call n 7 +24.86 +/- 20.07; turn call->fold n 6 +6.22 +/- 9.21. On real people the option mostly CALLS more on the turn (20 of 26 turn changes), not the extra folding the tight-honest read is meant to add; against the simulated tight-honest and value-only players it gains (+5.0 and +4.7 bb/100).

Findings on current main (code read, file:line of `f460c4ba9463`):

1. Not a sign error, identity key, unshown card or coin flip: the verdict (`HorseHoldemFacingBetTwoSided.ts:575-593`) folds when EV + err < 0 and calls when EV - err > 0, reading public actions, revealed holdings and the Horse's own cards only.
2. The turn call is priced as if the hand checks down (`HorseHoldemFacingBetPeoplePrior.ts:278-305` with turn region equities through the river card): no river wager after the call is modelled. The only correction, a turn realization factor, is applied only when holdemCashAdaptationParityIsPriced is ALSO on (`HorseLogic.ts:43121-43155`), an undocumented coupling: with this option alone the turn price overstates a call against a bettor who keeps betting the river with value.
3. ON, it replaces the production-ON holdemRiverFacingBetPriorIsPeopleMeasured on every NLH cash river (`HorseLogic.ts:22717-22721`).
4. Its 0.40-pot continuous honesty extends styleBigBetHonesty's bigBetRespect to 0.40-0.66 pot turn and river bets (`HorseLogic.ts:39079-39085`, `40190-40200`), and at the call-down site it does so even where styleBigBetHonesty itself is not switched (`contSmallMedOnly`); styleBigBetHonesty is on in production, so today this only widens its size range.
5. Unread opponents are priced on the people prior and acted on (the error term uses the prior's pseudo-count), so most changes on real hands fall on players with little or no shown record.

Verdict: cash NOT MET (C10 fails: p99 cost ratio 3.15 against the bar's 3; every other cash bar passes, C2 and C3a only within wide standard errors); tournament: does not act. Not ready for watch-only under the pre-written bars.

## Tests

`server/src/engine/aHoldemCashBurlsParityIsPriced.law.test.ts`, `server/src/engine/aHoldemCashBurlsParityIsFast.law.test.ts`, `server/src/engine/SecondLookIsNotLive.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`.
