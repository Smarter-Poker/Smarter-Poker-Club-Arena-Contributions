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

Run 2026-12-08T01:36Z on `6940ad1f7214` (live 105-row production switch snapshot as of `2026-12-08T01:30Z`, `EQUITY_GOVERNOR=off`, node-mixed seeds `1, 7, 42`), scored unedited by `server/scripts/audited-decision-replay.ts --row`:

- Replay: fixed 1; newlyWrong 0; changed 11; unchanged 2723; unjudged 10; set HVH48-D Hold'em cash vs people 48h (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm fb2 vs off; replayed 2734 of 3891

Unedited scorer line (`HVH48-D`): `arm fb2 changed 11 (1 more aggressive, 10 more passive), resized 0, illegal 0, refused 0, errors 0; fixed 1, newly wrong 0, still wrong 0, ok to ok 0, unjudged 10; per receipt: holdem_facing_bet_two_sided_call 1 changed / 1 fixed / 0 newly wrong; holdem_facing_bet_two_sided_fold 10 changed / 0 fixed / 0 newly wrong.` Additional 7-day memory-ON live NLH cash replay (Dec 1-7, 2026 on `276ce82972c5`, `11,709` decisions): `41` action changes (`turn:fold>call:37`, `turn:call>fold:2`, `river:call>fold:2`, `0` raises, `0` errors). Remains `Evidence NOT MET` pending real-card EV grading and live shadow trial.

## Tests

`server/src/engine/aHoldemCashBurlsParityIsPriced.law.test.ts`, `server/src/engine/aHoldemCashBurlsParityIsFast.law.test.ts`, `server/src/engine/SecondLookIsNotLive.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`.
