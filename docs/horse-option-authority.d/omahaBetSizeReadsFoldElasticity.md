# omahaBetSizeReadsFoldElasticity: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-wave2-ad3eb4de`. Registered by migration `20261206182205_horse_option_register_omaha_adaptation_wave2`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaBetSizeReadsFoldElasticity`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** This option ships dark pending causal offline replay review and live shadow trial (`VERDICT=CLEAN`, audited replay bar, and +3h exploit gate). This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`).

## The Defect It Answers

Heads-up river opening (`HorseOmahaRiverOpeningBet.ts`) and flop/turn V38 opening bet pricing (`HorseLogic.ts`) previously pooled an opponent's small-bet (`fb.sm`) and big-bet (`fb.bg`) fold counts into one scalar multiplier, preventing candidate bet sizing from distinguishing elastic callers (who call small bets and fold to large bets) from inelastic folders (who fold nearly as often to 33% pot as to 90% pot).

## What It Does

`HorseOmahaSizingElasticity.ts` (`omahaSizingFoldElasticity`) shrinks small (`< 0.50` pot) and big (`>= 0.50` pot) opponent fold buckets independently toward MDF/people priors (`k = 20`) and linearly interpolates `m(potFrac)` and `nEff(potFrac)` across `[0.35, 0.85]` pot:

- Wired into `HorseOmahaRiverOpeningBet.ts` (`elasticity: true`) across candidate river opening sizes.
- Wired into `HorseLogic.ts` V38 heads-up PLO4/PLO5 cash flop/turn opening bets (`evaluateSpot` `foldShareOf`).
- Unread opponents (`opps = 0`) return `multiplier = 1` (exact identity with OFF). Zero extra Monte Carlo; per-hand receipt `omaha_bet_size_elasticity_changed`.

## What Was Measured

- Cost law (`anOmahaWave2AdaptationIsFast.law.test.ts`, limit 4.0): ratio `0.98` (telemetry off), `1.01` (telemetry on).
- Behaviour & scope law (`anOmahaWave2AdaptationIsPriced.law.test.ts`): verifies elastic vs inelastic fold curve separation, unread identity, flag-off byte-identity, and game scope 5.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, live switch stack baseline): `787` PLO5 / `39` PLO4 decisions -> `38` PLO5 flips (`5` river + `33` turn: `19` bet->bet, `14` bet->check, `4` check->bet, `1` all_in->check across `2` distinct human villains), `0` PLO4 flips, `0` missing receipts, `0` errors.

## Prior anchor

- Baseline: MDF-anchored baseline fold shares by street (`OMAHA_ELASTICITY_BASE_FOLD`: small `0.28-0.29`, big `0.46-0.47`) applied over the existing river/V38 population fold curves.
- Population weight: each size bucket shrinks independently toward its baseline with `OMAHA_ELASTICITY_PRIOR_K = 20` and clamps multiplier to `[0.45, 1.65]`.
- Own record: opponent's public small-bet and big-bet fold counts (`fb.sm.hu` and `fb.bg.hu`) from `HorseMind.omahaStrongHandCheckRecordsOf`.
- No unshown cards: public fold/continue actions only. Zero identity logic.

## Replay

- Replay: NOT RUN (memory-ON Wave 2 option; strictly causal memory-ON people-only replay recorded above; live shadow trial required before Evidence MET)

## Tests

`server/src/engine/anOmahaWave2AdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaWave2AdaptationIsFast.law.test.ts`.
