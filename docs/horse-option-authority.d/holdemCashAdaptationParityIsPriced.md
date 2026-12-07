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

- Replay: NOT RUN (new default-OFF option; live shadow trial and offline Burls/NLH cash replay required before Evidence MET)

## Tests

`server/src/engine/aHoldemCashBurlsParityIsPriced.law.test.ts`, `server/src/engine/aHoldemCashBurlsParityIsFast.law.test.ts`, `server/src/engine/SecondLookIsNotLive.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`.
