# omahaSmallBetRangeIsProtected: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-wave2-ad3eb4de`. Registered by migration `20261206182205_horse_option_register_omaha_adaptation_wave2`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaSmallBetRangeIsProtected`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** This option ships dark pending causal offline replay review and live shadow trial (`VERDICT=CLEAN`, audited replay bar, and +3h exploit gate). This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`).

## The Defect It Answers

Measured live Horse small flop bets (`< 0.40` pot) contain only `13.4%` strong hands (trips+) versus `35.9%` at half-pot (turn `26.9%` vs `51.3% - 57.7%`; confirmed in live 48h `horse-regime-and-tell-report.mjs` PLO5 size-tell gap `+13.7pp`). Aggressive regulars exploit that size tell by raising Horse small bets `18.9%` versus `9.1%` for people, where Horses fold `69.2%` against a `52.7%` zero-equity break-even.

## What It Does

Inside `HorseLogic.ts` (`wagerRulesNode`, `HorseOmahaSmallBetRangeProtection.ts`), on PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit) heads-up flop or turn with nothing to call when the rules chose a non-committing `'bet'`:

- Reads people-only measured answer shares `[fold, call, raise]` per `(game, street, boardHigh, band)` from `OMAHA_THIN_VALUE_PEOPLE`, shrunk with the opponent's injected decision HUD (`f|t.fBet|rBet.s|m|l`).
- Leg 1: Up-sizes exposed weak small bets (`< 0.40` pot, not strong) to half-pot when `EV(half) - EV(small) > SE(dEV)`.
- Leg 2: Protects small bets (`0.33` pot) with non-vulnerable strong hands (`isNutClass` or non-beaten trips+ on non-threatening boards, `SPR >= 2.0`) when facing an aggressive small-bet raiser makes inducing a raise strictly higher EV than betting large by more than `SE(dEV)`. Never traps passive calling stations.
- Pure arithmetic (zero extra Monte Carlo, zero identity, zero unshown cards, zero random draw); per-hand receipt `omaha_small_bet_range_protected_changed`.

## What Was Measured

- Cost law (`anOmahaWave2AdaptationIsFast.law.test.ts`, limit 4.0): ratio `1.20` (telemetry off), `1.16` (telemetry on).
- Behaviour & scope law (`anOmahaWave2AdaptationIsPriced.law.test.ts`): verifies both priced legs, passive-station safety, flag-off byte-identity, game scope 5, and `HAND_OPTION_RECEIPT_OPTIONS` registration.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up hands + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, live switch stack baseline, causal as-of HUD + 72h daily-rebuild `HorseOmahaBetRead`): `591` PLO5 / `29` PLO4 flop+turn decisions -> `30` PLO5 flips (`12` flop + `18` turn, all `bet -> bet` sizing adjustments across `2` distinct human villains), `0` PLO4 flips, `0` missing receipts, `0` errors.

## Prior anchor

- Baseline: people-only measured flop/turn answer shares in `OMAHA_THIN_VALUE_PEOPLE` (24,372 hands, 8,129 wagers, zero Horses), backed by equilibrium fold/raise anchors (`CELL_PRIOR_K = 20`).
- Population weight: hierarchical shrinkage (`cell` -> `wildcard board parent` -> `equilibrium anchor`, `k = 20`) prior to opponent HUD shrinkage.
- Own record: opponent's own public decision HUD `f|t.fBet.s|m|l` and `f|t.rBet.s|m|l` injected from `HorseLogic.ts` and shrunk by `n / (n + k)`.
- No unshown cards: reads only public table state, decision HUD counts, and the deciding Horse's own cards. Zero identity logic.

## Replay

Run 2026-12-08T01:36Z on `6940ad1f7214` (live 105-row production switch snapshot as of `2026-12-08T01:30Z`, `EQUITY_GOVERNOR=off`, node-mixed seeds `1, 7, 42`), scored unedited by `server/scripts/audited-decision-replay.ts --row` (memory-off audited sets; HUD-dependent sizing leg requires live HUD / memory-ON replay recorded above and below):

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 406; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo5 (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sbr vs off; replayed 406 of 406
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2245; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo5 (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sbr vs off; replayed 2245 of 2245
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 463; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo4 (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sbr vs off; replayed 463 of 463
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 452; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo4 (node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm sbr vs off; replayed 452 of 452

Additional 7-day memory-ON live replay (Dec 1-7, 2026 on `276ce82972c5`, `18,330` PLO4/PLO5 cash decisions): `357` sizing protections (`0` unintended action flips, `0` errors); `HUD=1 raisesmall` multi-seed harness probe (1,200 deals): `+15.24 ± 21.30 bb/100` (`41` divergent deals, `0` illegal). Remains `Evidence NOT MET` pending live shadow trial.

## Tests

`server/src/engine/anOmahaWave2AdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaWave2AdaptationIsFast.law.test.ts`, `server/src/engine/TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts`.
