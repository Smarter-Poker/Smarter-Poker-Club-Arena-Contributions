# omahaHudReadsAreRecencyBlended: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-wave2-ad3eb4de`. Registered by migration `20261206182205_horse_option_register_omaha_adaptation_wave2`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaHudReadsAreRecencyBlended`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** This option ships dark pending causal offline replay review and live shadow trial (`VERDICT=CLEAN`, audited replay bar, and +3h exploit gate). This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`).

## The Defect It Answers

Wave 1 applied 7-day `eff` and live-session `ss.st` recency only to `omahaRiverFreqIsRecencyBlended` and `omahaRiverOpeningIsRecencyAndRaisePriced`. Preflop HUD reads (`HorseOmahaPreflopHudPriced.ts`), flop/turn context reads (`hudLifetimeCount`, `hudLifetimeCountOf`, `hudCheckedLineRecord`, `hudFirstWagerRecord`), and general `hudStat` reads remained anchored on undecayed lifetime counts (`lc`) or omitted live-session shifts (`ss.st`).

## What It Does

Wraps PLO4/PLO5 cash decisions inside `HorseLogic.decide` (after `withOmahaOptionGameScope`) in `withHudRecencyBlend(true, omahaDecisionAtMs(gameState), ...)` (`OpponentHud.ts`):

- `hudLifetimeCount`, `hudLifetimeCountOf`, `hudCheckedLineRecord`, and `hudFirstWagerRecord` prefer the recency-blended `eff` + fresh live-session `ss.st` pair (validated against deterministic `actionHistory` timestamps within `HUD_SESSION_GAP_MS`, never `Date.now()`) over stale lifetime `lc`.
- `hudStat` blends `eff` with fresh live-session `ss.st` when session opportunities diverge from the 7-day baseline.
- `HorseOmahaPreflopHudPriced.ts` (`readShRate`) blends short-handed exact preflop counts with 7-day recency `eff` when the frame is active.
- Exact per-hand receipt `omaha_hud_recency_changed` via rewound counterfactual when `hudRecencyBlendMark()` advances.

## What Was Measured

- Cost law (`anOmahaWave2AdaptationIsFast.law.test.ts`, limit 4.0): ratio `0.99` (telemetry off), `1.03` (telemetry on).
- Behaviour & scope law (`anOmahaWave2AdaptationIsPriced.law.test.ts` + `OpponentHudContextReads.law.test.ts`): verifies `eff` + `ss.st` shift, flag-off byte-identity, game scope 5, and zero `.ss` references between `hudStat` and `hudSessionRecord`.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, live switch stack baseline): `870` PLO5 / `45` PLO4 decisions -> `3` PLO5 river flips (`2` check->bet, `1` bet->bet), `0` PLO4 flips, `0` missing receipts, `0` errors.

## Prior anchor

- Baseline: unchanged priors of each consuming priced rule (equilibrium or people-only cell).
- Population weight: unchanged; `withHudRecencyBlend` alters only the opponent's public count pair read by existing HUD accessors.
- Own record: blends each opponent's already-shipped 7-day `eff` count with fresh live-session `ss.st` count using sample-size and `z^2` divergence weighting.
- No unshown cards: public actions and non-mucked showdown stats already stored in `OpponentHudPacket` only. Zero identity logic.

## Replay

- Replay: NOT RUN (memory-ON Wave 2 option; strictly causal memory-ON people-only replay recorded above; live shadow trial required before Evidence MET)

## Tests

`server/src/engine/anOmahaWave2AdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaWave2AdaptationIsFast.law.test.ts`, `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`.
