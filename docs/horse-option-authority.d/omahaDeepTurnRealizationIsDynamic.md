# omahaDeepTurnRealizationIsDynamic: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-wave2-ad3eb4de`. Registered by migration `20261206182205_horse_option_register_omaha_adaptation_wave2`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaDeepTurnRealizationIsDynamic`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** This option ships dark pending causal offline replay review and live shadow trial (`VERDICT=CLEAN`, audited replay bar, and +3h exploit gate). This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`).

## The Defect It Answers

Turn facing-bet calls in PLO4/PLO5 cash used fixed position realization constants (`0.92` IP / `0.85` OOP from `GtoFacingDefenseV32`, or `0.84` / `0.60` under `modeSplit`) regardless of remaining river stack-to-pot ratio (SPR), nut redraw outs, or the bettor's river aggression. At deep stacks (150-400bb), vulnerable OOP made hands under-realize severely when facing aggressive river bettors while nut-redraw hands IP realize extra equity.

## What It Does

Inside `HorseOmahaFacingBetEv.ts` and `HorseLogic.ts` (`omahaFacingBetEvCount`), on non-final PLO4/PLO5 cash turn facing-bet decisions (`HorseOmahaDeepTurnRealization.ts`):

- Computes `sprAfterCall = min(heroBehind, oppBehind) / (winnable + paid)` with smooth depth factor from `SPR = 0.5` to `4.0`.
- Reads the bettor's public river aggression (`r.betCk` and `r.rBet.hu|mw` from injected `hudStat`, zero excess when unread).
- Reuses already-computed `counted.runout` robustness (zero extra Monte Carlo) plus O(1) `omahaDrawQuality` nut redraw outs (`nutFlushDraw ? 9 : 0 + nutStraightOuts`) as a redraw shield and nut redraw bonus.
- Preserves `OMAHA_BET_READ_TURN_REALIZATION` constants and all existing multiway, paired-board, and barrel upper caps. Per-hand receipt `omaha_deep_turn_realization_changed`.

## What Was Measured

- Cost law (`anOmahaWave2AdaptationIsFast.law.test.ts`, limit 4.0): ratio `1.67` (telemetry off), `1.72` (telemetry on).
- Behaviour & scope law (`anOmahaWave2AdaptationIsPriced.law.test.ts` + `HorseOmahaBetReadModeSplit.law.test.ts`): verifies deep OOP drag vs river aggressors, IP nut-redraw shield, flag-off byte-identity, and game scope 5.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, live switch stack baseline): `261` PLO5 / `13` PLO4 turn decisions -> `0` flips in this 3-day slice (deep OOP borderline spots rare in short window; live shadow required), `0` missing receipts, `0` errors.

## Prior anchor

- Baseline: existing `HorseOmahaFacingBetEv` turn realization base (`realizationFactor` / `runoutRealization`) and population river aggression baselines (`r.betCk = 0.35`, `r.rBet = 0.08`).
- Population weight: opponent river aggression deltas come from shrunk `hudStat` counts (`k` from `OpponentHud`, 0 excess when unread).
- Own record: bettor's public `r.betCk` and `r.rBet.hu|mw` HUD statistics only; unchanged bettor range/prior from `omahaFacingBetEvCount`.
- No unshown cards: reads only public stack/pot geometry, public HUD stats, and hero's own hole cards. Zero identity logic.

## Replay

- Replay: NOT RUN (memory-ON Wave 2 option; strictly causal memory-ON people-only replay recorded above; live shadow trial required before Evidence MET)

## Tests

`server/src/engine/anOmahaWave2AdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaWave2AdaptationIsFast.law.test.ts`, `server/src/engine/HorseOmahaBetReadModeSplit.law.test.ts`.
