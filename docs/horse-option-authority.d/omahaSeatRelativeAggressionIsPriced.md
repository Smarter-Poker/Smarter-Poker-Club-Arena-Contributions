# omahaSeatRelativeAggressionIsPriced: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-wave2-ad3eb4de`. Registered by migration `20261206182205_horse_option_register_omaha_adaptation_wave2`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaSeatRelativeAggressionIsPriced`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** This option ships dark pending causal offline replay review and live shadow trial (`VERDICT=CLEAN`, audited replay bar, and +3h exploit gate). This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`).

## The Defect It Answers

In 6-max PLO4/PLO5 cash, having a loose-aggressive opponent seated directly to hero's left (holding postflop position on hero every street) severely penalizes marginal EP/MP opens, passive OOP preflop flats, and OOP flop c-bets. Previously only a binary `lagBullyIpBehind` flag existed for EP/MP opens, leaving continuous seat-relative IP aggression unpriced.

## What It Does

`HorseOmahaSeatRelativeAggression.ts` (`omahaSeatRelativeAdjustment`) reads shrunk public aggression excess (`pf.3bet`, `f.stab.hu`, `f.rBet.hu`) via `hudStat` across live opponents who will hold postflop position on hero:

- Preflop unopened (`HorsePreflop.ts`): adds smooth bounded `openBump` in `[0, 0.06]` for EP/MP/CO opens when aggressive IP seats act behind hero.
- Preflop facing 1 open OOP (`HorsePreflop.ts`): adds smooth bounded `oopCallBump` in `[0, 0.035]` against aggressive IP openers or IP squeezers waiting behind.
- OOP flop c-bet (`HorseLogic.ts`): subtracts bounded `oopFlopRealizationDrop` in `[0, 0.08]` in V38 and multiplies `cbetFreqMult` by `oopFlopCbetMult` in `[0.75, 1.0]`.
- Unread opponents yield exact `0` adjustment (byte-identical to OFF). Pure arithmetic; per-hand receipt `omaha_seat_relative_aggression_changed`.

## What Was Measured

- Cost law (`anOmahaWave2AdaptationIsFast.law.test.ts`, limit 4.0): ratio `1.00` (telemetry off), `1.00` (telemetry on).
- Behaviour & scope law (`anOmahaWave2AdaptationIsPriced.law.test.ts`): verifies smooth tightening vs IP aggressors, unread identity, identity independence, flag-off byte-identity, and game scope 5.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, live switch stack baseline): `413` PLO5 / `22` PLO4 decisions -> `3` PLO5 preflop flips (`3` raise->fold tightening marginal opens vs aggressive IP seats across `2` distinct human villains), `0` PLO4 flips, `0` missing receipts, `0` errors.

## Prior anchor

- Baseline: population priors `pf.3bet = 0.08`, `f.stab.hu = 0.42`, `f.rBet.hu = 0.14` (`HorseOmahaSeatRelativeAggression.ts`).
- Population weight: each stat is read shrunk through `hudStat` (`OpponentHud`); unread or below-prior opponents produce `0` excess.
- Own record: in-position opponents' own public `pf.3bet`, `f.stab.hu`, and `f.rBet.hu` counts in the active decision HUD packet.
- No unshown cards: reads only public seat order and public decision HUD stats. Zero identity logic.

## Replay

- Replay: NOT RUN (memory-ON Wave 2 option; strictly causal memory-ON people-only replay recorded above; live shadow trial required before Evidence MET)

## Tests

`server/src/engine/anOmahaWave2AdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaWave2AdaptationIsFast.law.test.ts`.
