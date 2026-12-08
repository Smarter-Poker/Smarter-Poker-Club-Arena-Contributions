# holdemCashAdaptationParityIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261206204501_horse_option_register_nlh_cash_burls_parity`. **Evidence NOT MET.** This file does not authorize switching the option on.

Built 2026-12-06 (branch `agent/nlh-cash-burls-parity-ad3eb4de`, owner explicit order 2026-12-06 14:35 CST: upgrade NLH cash with Wave-2 adaptation parity and Burls TAG exploitation).

## The Defect It Answers

1. **Checked-flop turn-bluff ceiling**: `holdemTurnBluffIsPricedOnPeople` stood aside on barrel (`agg`) and probe (`vsAgg`) turn lines, leaving high-fold turn regulars (60%+ fold to turn barrels) unpunished even when their own lifetime, 7d recency, and live-session turn fold record cleared break-even plus standard error.
2. **Hard `!tightOpener` preflop veto and coin flips (`HorsePreflop.ts`)**: preflop light 3-bets and squeezes were blocked categorically by `!tightOpener`, capped by `f3bScale <= 1.45`, and resolved with `ctx.rand()` coin flips instead of deterministic EV pricing from `ctx.raiserFoldTo3Bet`.
3. **Wave-2 Omaha adaptation gap in NLH cash**: NLH cash lacked Wave-2 Omaha's sizing-elasticity fold curve, deep-stack small-bet range protection, SPR-scaled dynamic turn realization, and exact postflop seat-relative IP/OOP aggression adjustment.

## What It Does

Scope: no-limit hold'em cash (table and Lightning; never tournaments, Short Deck, fixed limit, bomb pots, all-in-or-fold tables, or multi-board).

- **Turn bluffs across all lines (`HorseLogic.holdemOpeningPriced`, `HorseHoldemCashAdaptationParity.ts`)**: extends priced turn bluffs beyond `chk` to barrel (`agg`) and probe (`vsAgg`) lines whenever the opponent's blended lifetime + 7d recency (`eff`) + live-session (`ss.st`) turn fold record over people's line prior clears break-even plus standard error (keeping people's lower `agg`/`vsAgg` cell as no-record prior so unknown opponents are not over-bluffed).
- **Deterministic EV light 3-bets and squeezes (`HorsePreflop.ts`, `holdemPreflopLightThreeBetEv`)**: replaces the boolean `!tightOpener` veto, `f3bScale <= 1.45` cap, and light-3-bet coin flip with deterministic EV pricing reading `ctx.raiserFoldTo3Bet` (zero `rand()` calls).
- **Sizing-elasticity curve (`holdemSizingFoldElasticity`)**: fits size-conditioned fold response from small (`<=0.70` pot) vs big (`>0.70` pot) HUD anchors plus relative tilt to sharpen NLH cash opening-bet sizing EV.
- **Small-bet range protection (`holdemSmallBetRangeProtectionRule`)**: protects against `<0.40`-pot value-tell / stab exploitation on deep stacks (upsizing vulnerable weak small bets and trapping select nut hands into aggressive opponents; guarded by `effStack` and `opts.mind !== false`).
- **Deep-stack dynamic turn realization (`holdemDeepTurnRealization`)**: SPR-scaled turn realization with position, opponent aggression, and draw-outs shielding in NLH cash pots.
- **Seat-relative IP/OOP aggression (`holdemSeatRelativeAdjustment`)**: uses exact postflop acting order (`actsAfterPostflop`) to adjust preflop opening/OOP calling thresholds and flop OOP realization from the opponent's own public aggression record.

Pure arithmetic, zero unshown opponent cards, zero identity checks, zero random draws. Per-hand receipts: `holdem_cash_adaptation_parity_preflop_changed`, `holdem_cash_adaptation_parity_turn_bluff_bet`, `holdem_cash_adaptation_parity_opening_changed`, `holdem_cash_adaptation_parity_small_bet_changed`.

## Prior anchor

- Baseline: equilibrium minimum-defence fold `B / (P + B)` for postflop sizing elasticity and turn bluffs, equilibrium preflop 3-bet fold threshold `risk / (risk + pot)` for light 3-bets, and neutral 1.0x realization/aggression factors with zero record.
- Population weight: people-only NLH cash turn fold table (`HorseHoldemPeopleTurnFoldTables.json`) shrunk by `k = 44.4` pseudo-answers for all turn lines (`chk`, `agg`, `vsAgg`), plus conservative prior pseudo-counts (`k = 20` for preflop fold-to-3-bet and sizing elasticity, `k = 12` for small-bet raise protection).
- Own record: opponent's own lifetime, 7d recency (`eff`), and live-session (`ss.st`) public fold, raise, and aggression counts dominate as sample size grows while thin-sample opponents stay anchored to the people/equilibrium prior.
- No unshown cards: every formula reads only public action history, public HUD/exploit counters, board cards, and the deciding Horse's own hole cards.

## Replay

- Replay: fixed 1; newlyWrong 11; changed 16; unchanged 2718; unjudged 4; set hvh48-D-nlh-asof-burls; scorer a65e649867c; source placed verdict-only; arm cap vs off; replayed 2734 of 3891
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 5356; unjudged 0; set hvh48-E-nlh-asof-burls; scorer a65e649867c; source placed verdict-only; arm cap vs off; replayed 5356 of 10937

## Grade 2026-12-08 (PLO lead-16 burls-grade): Evidence NOT MET

Graded once against tight, fundamentally sound bettors who rarely bluff (the owner's Dec 5 profile). Lane record `plo-lead16-01BNteGa/burls-grade/` (BARS.md sha256 05d7798e27536c7cf0831d9973ae6251272958fa4b0686f5d82a9df625583d9a written and hashed before any grade; two dated addenda, each hashed before any replay output, fix only the replay driver's HUD inputs and change no bar: final BARS.md sha256 42ea2a92c888bcfe78f383c3e40675a6b77f06834370e4b43a3afc3f93b4a4c3). Code graded: origin/main `f460c4ba9463`, decision code unchanged. One grade.

Method. (R) people-only causal replay of every recorded Horse decision with known own cards in has_human NLH hands 2026-11-20 06:00Z to 2026-12-08 11:00Z (PC cash 30,495 nodes, PT tournament 51,658), seeds 1, 7, 42, base = the 107 production switch rows read 2026-12-08, memory ON as of each decision: HorseMind (AsOfOpponentMemory over all has_human hands from 2026-11-10), the Hold'em bet read learned from holdings revealed at showdown only (NLH hands from 2026-10-15), and the lifetime HUD packet rebuilt from public actions (NLH hands from 2026-10-15; installed for every arm at heads-up turn and river cash decisions, as production attaches it today, and at other cash decisions only for the holdemCashAdaptationParityIsPriced arm); real-card grade by `server/scripts/audited-node-real-card-grade.py`. Tight stratum (never a decision input): a person with at least 200 NLH hands in 2026-11-10..12-08, VPIP <= 0.32 and PFR <= 0.18. (D/E) the audited sets HVH48-D and HVH48-E re-placed by `scripts/hvh48-audit-nodes.py` from a fresh pull, same driver and memory. (P) simulated players, heads-up NLH cash 100bb, 16,000 deals per persona (seeds 20261208, 20261209), fork + no-op arms of `HorseGradeHarness.gradeProbe`, memory ON (HorseMind, shown-card bet read, street record, a SparringHudStore HUD packet before every Horse decision): honest = the measured tight-honest profile (calibrated against the Horse: VPIP .304, PFR .124, 3-bet .040, folds to a 3-bet .651, folds to a flop bet .519, turn .658, river .488, air share of turn bets .088 and river bets .044; turn barrel after a flop bet .537 against the measured .33), value = the same player betting two pair or better only, bluffer = the same sizes betting every air hand, horse = the production Horse in seat 0 (not tight), potbarreler = `nlh_pot_barreler_v1`. Result: the Horse's net ON minus no-op, bb/100 +/- SE (no-op divergence 0 deals in every run).

| bar                                        | result                                                                                                                                             | verdict             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| C1 reach, people-only action changes >= 20 | 47 (18 people), plus 57 resizes                                                                                                                    | PASS                |
| C2 replay real cards                       | -2.80 +/- 1.37 bb per changed decision (n 45); without the most frequent person -1.67 +/- 1.18 (n 38)                                              | FAIL                |
| C3 no-harm vs not tight                    | replay vs not-tight people -3.45 +/- 1.60 (n 38); probe vs horse +0.84 +/- 3.48; vs potbarreler -27.21 +/- 8.24 bb/100                             | FAIL                |
| C4 gain vs tight-honest                    | probe +3.06 +/- 1.87 bb/100 (314 divergent deals); replay vs tight people +0.74 +/- 0.58 (n 7, too few, reported)                                  | PASS                |
| C5 value-only not paid off                 | probe -0.05 +/- 1.78 bb/100                                                                                                                        | PASS                |
| C6 bluffer not over-folded                 | probe -1.11 +/- 2.06 bb/100                                                                                                                        | PASS                |
| C7 audited Replay row HVH48-D              | fixed 1, newly wrong 11 (turn_bluff_bet 6 changed / 6 newly wrong; seat_rel_open 4 / 4; seat_rel_call 2 / 1)                                       | FAIL                |
| C8 hard safety                             | 0 illegal, 0 refused, 0 arm-only errors (PC, PT, D, E); probe 0 illegal, no-op 0                                                                   | PASS                |
| C9 flag-off 28,000                         | 0 differences in 28,000 (origin/main e27a08ef6d9a vs graded f460c4ba9463, set full; this change is documentation only)                             | PASS                |
| C10 cost / speed                           | ON/OFF time per node where its receipt fired (PC, n 582): median 0.91, p99 4.68 (bar 3), max 5.99; speed law `aHoldemCashBurlsParityIsFast` passes | FAIL (p99)          |
| T1 tournament scope                        | 0 changes, 0 resizes on 51,658 PT nodes and 5,356 HVH48-E nodes                                                                                    | PASS (does not act) |
| T2 tournament safety                       | 0 errors beyond base                                                                                                                               | PASS                |

People-only changes by transition (real cards, bb): turn check->bet n 37 -3.39 +/- 1.65; flop check->bet n 3 +0.53; turn bet->check n 2 -0.88; preflop call->fold n 2 +0.10; river check->bet n 1 -0.21. The turn bets this option adds into people lose on real cards and the audited set judges all six it changed wrong.

Findings on current main (code read, file:line of `f460c4ba9463`):

1. The earlier cloud-audit flag (light 3-bet bluffs zeroed against unread openers) is stale on current main: with no fold-to-3-bet sample the baseline 3-bet bluffs are kept (`HorsePreflop.ts:3946-3990`, `suppressBaselineLight3b` is true only on an evidenced low fold or a tight-opener read). Against a read tight opener the baseline bluffs are still removed unless the EV price raises, which is the old veto by another route.
2. The light 3-bet price gives a session fold-to-3-bet read (HorseMind.foldTo3BetOf, at least 8 opportunities) a fixed pseudo-sample of 12 when the HUD has none (`HorseLogic.ts:28799-28801`): a sample size the data did not supply.
3. The turn bluff on barrel and probe lines (`HorseLogic.ts:43813-43880`) bets even when his own fold record shows no edge over the people prior, whenever the Horse's range advantage exceeds 0.5 (`43856-43866`); this file's description ("whenever the opponent's own ... record clears break-even plus standard error") is narrower than the code.
4. Feature "deep-stack dynamic turn realization" has no effect with this option alone: it is consumed only inside holdemFacingBetIsTwoSidedAndRecencyPriced (`HorseLogic.ts:43121-43155`).
5. No sign error, identity key, unshown card or coin flip found in the graded paths; the option acts in NLH cash only (0 tournament changes).

Verdict: cash NOT MET (C2, C3, C7, C10 fail); tournament: does not act. Not ready for watch-only.

## Tests

`server/src/engine/aHoldemCashBurlsParityIsPriced.law.test.ts`, `server/src/engine/aHoldemCashBurlsParityIsFast.law.test.ts`, `server/src/engine/SecondLookIsNotLive.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`.
