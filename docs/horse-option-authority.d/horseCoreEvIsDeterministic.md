# horseCoreEvIsDeterministic: Authority For The Live Switch

**State: OFF (default OFF in source, never switched).** Registered by migration `20261206204503_horse_option_register_mathcore_deterministic`; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on` across PLO4/PLO5 cash and NLH cash, Lightning, and tournaments. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH.** Built on explicit owner order (2026-12-06 13:20 CST Mandate #1: "INSURE THAT ANY AND ALL DECISIONS ARE COMING FROM THE 'MATH BASED CORE ENGINE' AND NOT BY RANDOMNESS EVER"). Ships dark; this file does not authorize switching the option on before live shadow / offline grading meets all required bars.

Built 2026-12-06 (Horse Swarm Builder #5, branch `agent/horse-mathcore-deterministic-ad3eb4de`).

## The Defect It Answers

After the December 3 roll census (`#12660`), core EV pricing and preflop/postflop decision paths still carried live coin flips, wall-clock hourly mood drift, random sizing/strength jitter, and 22+ previously un-censused hidden hash-unit rolls:

1. `HorseEvEngine.evaluateSpot` (`V38-mix`): mixed near-indifference candidates via `spot.rand()` inside `MIX_WINDOW_POT` (0.08 pot), causing non-deterministic action flips across seeds (including the sole remaining seed-moving node `613/614` in bomb-pot v4).
2. `HorseEvEngine.riverCallVerdict` (`V38-river-call-band`) and `HorseLogic.decidePreflopV7Glue` (`V38-pf-call-band`): flipped a coin via `rand()` / `fastRandom()` within `+/-0.015` equity of the call price (55.5 action flips/day for `V38-pf-call-band`, the #1 flip source in the Dec 5 census recount).
3. `HorsePersona.resolveIndifferenceTieBreak`: added `+/-0.02 BB` hash jitter from `(handKey, street)` inside the indifference tie-break band.
4. `HorseLogic.moodOf` (`V9-hourly-mood`): hashed `userId + Math.floor(Date.now() / 3_600_000)` to drift `bluffFreq` (`+/-12%`) and `aggression` (`+/-4%`) with wall-clock time on every decision.
5. `HorseLogic.snapFraction` (`V9-snap`) and `decidePreflopV7Glue` (`V7-strength-jitter`): added `+/-4%` pot size jitter and `+/-3%` preflop strength jitter via `fastRandom()` (34.1 action flips/day).
6. `HorseLogic.v87SpotUnit` / `unit87` (17 live NLH sites) and `HorsePersona.followsSolver`: ran `personaHash(...) %` coin flips outside the prior AST census scanner.
7. `HorseLogic.omahaValueSizeIsUnreadableRule`, `omahaStrongHandSlowplayMixRule`, and `HorseOmahaPricedWiring.mixTakesLower`: called `omahaSlowplayUnit(saveFastRandom(), ...)`, leaking PRNG stream-position randomness into PLO nut sizing and mixing.
8. Remaining live preflop `NASH-call` (`decidePreflopV7Glue`), 8 live postflop action rolls (`NLH-overbet-value`, `V53-river`, `R8ft-semibluff-raise`, `R8gen-raise`, `ucr-checkraise-bluff`, `u28-river-raise-bluff`, `R8pump-raise`, `CALLDOWN-mix`), and 14 live postflop sizing jitter sites (`NUT-size`, `GTO-size`, `NLH-overbet-size`, `VALUE-size`, `V7-size`, `V86-value-size`, `V53-size`, `CBET-size`, `V8-raise-size`, `R8ft-size`, `R8gen-size`, `ucr-size`, `u28-size`, `R8pump-size`): still called `fastRandom()` or `v86Hash01(...)` even when `horseCoreEvIsDeterministic === true`.

## What It Does

When `opts.horseCoreEvIsDeterministic === true` (default OFF; 100% byte-identical when OFF):

- `HorseEvEngine.evaluateSpot`: strict deterministic `argmax EV`, breaking exact mathematical ties (`< 1e-9`) canonically by `check > call > bet > raise > fold` (smaller wager on identical kind), with zero `spot.rand()` call.
- `HorseEvEngine.riverCallVerdict`: strict deterministic `evCall >= 0`, with zero `+/-0.015` band coin flip.
- `HorseLogic.decidePreflopV7Glue` (`V38-pf-call-band`, `NASH-call`, `NASH-push`, `NASH-call2`): strict deterministic `gap38 >= 0` and deterministic `>= 0.5` Nash thresholds, with zero `fastRandom()` call.
- `HorsePersona.resolveIndifferenceTieBreak`: `jitter = 0`, zero `+/-0.02 BB` hash perturbation.
- `HorseLogic.moodOf` (`decideInternal`): neutral `0.5` (`bluffMod = 1.0`, `aggroMod = 1.0`), zero hourly `Date.now()` clock drift.
- `HorseLogic.snapFraction` (`V9-snap`) and `V7-strength-jitter`: zero `+/-4%` pot size jitter and zero `+/-3%` preflop strength jitter.
- `HorseLogic.unit87` (17 NLH sites): deterministic neutral `0.5` threshold/midpoint instead of `personaHash % 10000 / 10000`, and `followsSolver` returns deterministic `true`.
- `HorseLogic.omahaValueSizeIsUnreadableRule` / `omahaStrongHandSlowplayMixRule` / `HorseOmahaPricedWiring.mixTakesLower`: deterministic neutral midpoint `0.5` / `false` with zero `saveFastRandom()` read and zero `omahaSlowplayUnit` FNV hash draw.
- `HorseLogic.decidePostflop` remaining action & sizing rolls: deterministic polarized nut/equity check `(nutClass15 || cat >= 7) && equity >= 0.92` for `NLH-overbet-value`, deterministic `>= 0.5` thresholds for `V53-river`, `R8ft-semibluff-raise`, `R8gen-raise`, `ucr-checkraise-bluff`, `u28-river-raise-bluff`, `R8pump-raise`, and `CALLDOWN-mix`, and exact deterministic midpoints (`base + span * 0.5`) across all 14 postflop sizing jitter sites (`NUT-size`, `GTO-size`, `NLH-overbet-size`, `VALUE-size`, `V7-size`, `V86-value-size`, `V53-size`, `CBET-size`, `V8-raise-size`, `R8ft-size`, `R8gen-size`, `ucr-size`, `u28-size`, `R8pump-size`) plus `MONSTER-size` / `MONSTER-size2`, with zero `fastRandom()` or `v86Hash01` calls.

Public actions and own cards only; zero unshown opponent cards; zero identity keys; zero new random draws; exact per-hand receipt `horse_core_ev_deterministic_decided` mapped in `HorseHandOptionReceipts.ts`.

## What Was Measured

- Determinism law (`server/src/engine/aHorseCoreEvIsDeterministic.law.test.ts`): proves 100% identical decisions across 50 random seeds AND across 24 wall-clock hours on every covered path (evaluateSpot V38-mix, riverCallVerdict, V38-pf-call-band, NASH-call/push/call2, resolveIndifferenceTieBreak, moodOf 24-hour stability, snapFraction & strengthJitter, unit87 17 NLH sites, followsSolver, omahaValueSizeIsUnreadable / omahaSlowplayUnit / mixTakesLower, and all 8 postflop action rolls + 14 postflop sizing jitter sites with zero RNG stream consumption), plus exact flag-off identity.
- Cost law (`server/src/engine/aHorseCoreEvIsDeterministicIsFast.law.test.ts`, limit `ratio <= 4`): removes random/hash/clock mixing work without adding sampling or loops.
- Flag-off check (`scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full`): 0 / 28,000 differences.
- Hardened roll census (`server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts` and `everyOmahaRandomBetDrawIsDeclared.law.test.ts`): AST scanner extended to uncover 56 pre-existing hidden hash/clock/jitter/persona-dial Class-A sites (baseline frozen and shrink-only at `212 + 3 = 215`), with `NASH-call`, `NASH-push`, `NASH-call2`, `MONSTER-size`, `MONSTER-size2`, and all 22 postflop action & sizing jitter sites synced to name `horseCoreEvIsDeterministic`.

## Prior anchor

- Baseline: unchanged EV calculations, people priors, opponent records, and equilibrium anchors on every street and game; this option only removes stochastic mixing, hash/clock drift, and random jitter on top of the already computed EVs.
- Population weight: unchanged; adds no population table or fit.
- Own record: unchanged; reads no new opponent record or identity.
- No unshown cards: public actions and the deciding Horse's own cards only.

## Replay

- Replay: NOT RUN (core EV determinism infrastructure option shipping dark; requires mixed-seed offline replay and live shadow verification before Evidence MET)

## Tests

`server/src/engine/aHorseCoreEvIsDeterministic.law.test.ts`, `server/src/engine/aHorseCoreEvIsDeterministicIsFast.law.test.ts`, `server/src/engine/everyHorseDecisionRollIsDeclared.law.test.ts`, `server/src/engine/aTrialArmAndShareAreFixedAndCapped.law.test.ts`.
