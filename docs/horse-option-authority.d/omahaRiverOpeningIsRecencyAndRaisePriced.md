# omahaRiverOpeningIsRecencyAndRaisePriced: Authority For The Live Switch

**State: OFF.** Pull request from branch `agent/horse-recency-ad3eb4de`. Registered by migration `20261206120056_horse_option_register_omaha_recency_adaptation`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRiverOpeningIsRecencyAndRaisePriced`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** In a strictly causal, memory-ON people-only offline replay across 18,421 PLO4/PLO5 cash hands (Nov 17-26 warm-up, 5,879 evaluation hands / 2,804 Horse turn/river decisions across Nov 27 to Dec 5, zero errors, zero missing per-hand receipts), the option changed 48 decisions (32 PLO5 Nov 27-Dec 3, 14 PLO5 Dec 4-5, 2 PLO4 Nov 27-Dec 3 across 3 distinct people). Crucially, on the 18 real river bets it turned into checks where the real hand had a bet (12 in Dec 4-5, 6 in Nov 27-Dec 3), the opponent actually folded 15 of 18 times (83.3%: 10/12 on Dec 4-5 and 5/6 on Nov 27-Dec 3) and raised 0 times. Adding `raiseBack.se * B` onto the bluff error margin combined with live-session fold tightening was overly conservative on real river bluffs and would give up profitable folds. It ships dark and must stay OFF until recalibrated and re-graded. This file does not authorize switching the option on.

Built 2026-12-06 (lane `horse-brain`, session `ad3eb4de-0c68-483e-b525-59c33e674d89`) following the Dec 4-5 PLO5 regime-shift forensic investigation.

## The Defect It Answers

`HorseOmahaRiverOpeningBet` priced river opening bets using undecayed lifetime river fold counts (`lc['r.fb.sm.hu']`, `lc['r.fb.bg.hu']`) and ignored the opponent's river raise-facing-bet rate (`r.rBet.hu`), leaving Horses slow to respond if an opponent stopped folding rivers in a live session or began check-raising rivers aggressively.

## What It Does

Inside `omahaRiverOpeningBetRule` (PLO4/PLO5 cash heads-up river opening price, reusing the same single river bin enumeration with zero extra card enumeration), `omahaRiverOpeningIsRecencyAndRaisePriced`:

1. Reads the opponent's already-shipped 7-day recency-blended river fold counts (`eff['r.fb.<sm|bg>.hu']`) and live-session river fold counts (`ss.st['r.fb.<sm|bg>.hu']`, deterministic from `actionHistory` timestamps within `HUD_SESSION_GAP_MS`, never wall-clock `Date.now()`) via `OmahaTurn4bHudProviders` -> `HorseOmahaLifetimeHudAdapter` -> `HorseMind.omahaRecentRiverOpeningRecordsOf`, blending them on sample size and divergence `z^2` (`omahaRiverOpeningBlendFoldRecord`).
2. Reads `eff['r.rBet.hu']` and shrinks it (`k = 40`) toward empirically measured production people-only HU river raise-facing-bet rates (`OMAHA_RIVER_RAISE_PEOPLE_RATE`: PLO4 `0.0889`, 51 people, 1,037.2 capped opps; PLO5 `0.0689`, 37 people, 1,052.6 capped opps; zero Horses, each person capped <= 20%).
3. Prices bluffs (`eqCall <= 0.5`) with the 3-outcome EV (fold / call / raise-back fold) and combined fold + raise-back uncertainty margin. Zero HUD packet schema changes; public actions only; no identity; exact per-hand receipt `omaha_river_opening_recency_changed`.

## What Was Measured

Strictly causal memory-ON people-only replay (Nov 17 to Dec 5, 2026, `EQUITY_GOVERNOR=off`, exact live production switch stack as baseline):

| slice                        | decisions | changed | b2c / c2b / resize | distinct villains | missing receipts | real-hand outcomes on stopped bets (b2c)                            |
| ---------------------------- | --------- | ------- | ------------------ | ----------------- | ---------------- | ------------------------------------------------------------------- |
| PLO5 Nov 27 - Dec 3 (all)    | 2,161     | 32      | 21 / 4 / 7         | 1                 | 0                | 6 real bets: 5 opp folds, 1 opp call, 0 opp raises (15 real checks) |
| PLO5 Dec 4 - Dec 5 (all)     | 415       | 14      | 12 / 0 / 2         | 1                 | 0                | 12 real bets: 10 opp folds, 2 opp calls, 0 opp raises               |
| PLO4 Nov 27 - Dec 3 (others) | 215       | 2       | 2 / 0 / 0          | 2                 | 0                | 0 real bets (2 real checks)                                         |
| PLO4 Dec 4 - Dec 5 (all)     | 13        | 0       | 0 / 0 / 0          | 0                 | 0                | none                                                                |

Diagnostic finding (Wave 1, why Evidence was NOT MET): even against a normal ~8.1% river raise rate, adding `raiseBack.se * B` onto `margin` inflated the river bluff hurdle enough to cancel 15 winning river bluffs that actually folded the opponent (15/18 = 83.3% real fold rate).

### Wave 2 Recalibration (2026-12-06, branch `agent/horse-recency-wave2-ad3eb4de`)

Recalibrated `omahaRiverOpeningBetRule` in `HorseOmahaRiverOpeningBet.ts`:

- Prices raise-back exclusively on **excess** raise frequency above `popRate` (`excessRaise = max(0, raiseRate - popRate)`) with `equityAtRisk = eqCall * (pot + 2 * B) * (1 - r)` (`0` when `eqCall = 0`, removing the unpriced `+ B` term that penalized pure river bluffs against normal raise rates) and preserves stationary `nEff` weighting when recent and lifetime fold rates agree.
- Re-tested in a strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, exact live production switch stack as baseline): across 196 PLO5 and 10 PLO4 river decisions, changed 3 PLO5 decisions (`2` `check -> bet`, `1` `bet -> bet`, **0 cancelled bluffs (`bet -> check`)**, 1 distinct human villain, 0 PLO4 changes, 0 errors, 0 missing receipts). Stays OFF until live shadow and multi-villain replay satisfy Evidence MET.

- Cost law (`anOmahaRecencyAdaptationIsFast.law.test.ts`, limit 4.0): ratio 1.00 (telemetry off), 0.98 (telemetry on).
- Behaviour & receipt law (`anOmahaRecencyAdaptationIsPriced.law.test.ts`): passes unit checks, fast look, second look, expired-session guard, and flag-off identity.
- Flag-off check (`scripts/ops/horse-flag-off-check.sh --set full`): 0 differences.

## Prior anchor

- Baseline: people-only HU river raise-facing-bet rate (`0.0889` PLO4 / `0.0689` PLO5, `k = 40`) and existing `HorseOmahaPeopleFold` / equilibrium fold anchor.
- Population weight: people-only measurements; Horse play never enters.
- Own record: opponent's public `eff` and live `ss.st` counts; deterministic from action timestamps.
- No unshown cards: public actions and deciding Horse's own cards only.

## Replay

- Replay: NOT RUN (memory-ON river opening recency option; strictly causal Nov 17 - Dec 5 replay above showed over-conservative bluff cancellation at 15/18 real opponent folds; stays OFF until recalibrated)

## Tests

`server/src/engine/anOmahaRecencyAdaptationIsPriced.law.test.ts`, `server/src/engine/anOmahaRecencyAdaptationIsFast.law.test.ts`, `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`, `server/src/engine/TheLifetimeHudConsumerIsTheOnlyDecisionReader.law.test.ts`.
