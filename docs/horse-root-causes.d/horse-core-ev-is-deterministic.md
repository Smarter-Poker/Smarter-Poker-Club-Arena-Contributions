---
group: Coin Flips In Every Game
options: [horseCoreEvIsDeterministic]
guards:
  [
    aHorseCoreEvIsDeterministic.law.test.ts,
    aHorseCoreEvIsDeterministicIsFast.law.test.ts,
    everyHorseDecisionRollIsDeclared.law.test.ts,
    aTrialArmAndShareAreFixedAndCapped.law.test.ts,
    aTrialAppliesNothingWithoutARunningTrial.law.test.ts,
  ]
---

### horseCoreEvIsDeterministic (2026-12-06 Mandate #1, ships dark)

- Symptom: after the 2026-12-03 all-games roll census (`#12660`), core EV paths and hidden hash/clock helpers still introduced stochastic action flips, hourly wall-clock drift, and seed-dependent sizing across PLO4/PLO5 and NLH: `V38-pf-call-band` (55.5 flips/day), `V7-strength-jitter` (34.1 flips/day), `V38-mix` (`HorseEvEngine.evaluateSpot`, including the single remaining seed-moving node `613/614` in bomb-pot v4), `V38-river-call-band`, `V9-snap` (`+/-4%` pot size jitter), `V9-hourly-mood` (`moodOf` reading `Date.now()` hour), `resolveIndifferenceTieBreak` (`+/-0.02 BB` hash jitter), 17 live NLH `v87SpotUnit`/`unit87` hash rolls, `followsSolver` hash deviation, and `omahaValueSizeIsUnreadable` / `omahaSlowplayUnit` reading `saveFastRandom()` stream position (50 PLO size flips in MCSEED S3b).
- Why and how it got there: the original census scanner only matched `fastRandom`, `Math.random`, `rand/rng`, `*Hash01`, and `*Random`, leaving `unit87`/`v87SpotUnit`, `omahaSlowplayUnit`, `*MixUnit`/`*KeepUnit`, `moodOf`, `wantsStraddle`, `followsSolver`, and `personaHash` invisible to the census, while core EV indifference paths intentionally mixed inside tolerance bands (`MIX_WINDOW_POT`, `+/-0.015`, `+/-0.02 BB`). Classes K6, K9.
- Fix: (1) extended `HorseDecisionRollCensus.test-support.ts` and `HorseDecisionRollSites.census.json` to uncover and freeze all pre-existing hidden Class-A hash/clock/jitter/persona-dial sites (shrink-only baseline `212 + 3 = 215` frozen Class-A sites: `frozenClassA: 212`, `frozenDiscoveredClassA: 3`) and synced stale `SHADOW` notes for `omahaRiverBluffRollIsPriced` and `omahaBarrelPlanRollIsPriced` (both switched OFF 2026-12-05); (2) built and registered `horseCoreEvIsDeterministic` (default OFF, read `=== true`, migration `20261206204503_horse_option_register_mathcore_deterministic`) wiring deterministic argmax EV (`check > call > bet > raise > fold` tie-break), `evCall >= 0`, `gap38 >= 0`, `jitter = 0`, neutral `mood = 0.5`, zero pot/strength jitter, identity-independent node-keyed `unit87`, deterministic `followsSolver = true` + deterministic Nash push/call (`>= 0.5`) + deterministic `monsterFrac`/`poundFrac`, and node-seeded deterministic `omahaValueSizeIsUnreadable`/`omahaSlowplayUnit` (preserving calibrated mix frequencies with zero RNG stream-position drift); (3) hardened `HorseOptionTrial.optionTrialScreen` (`#12698`) with `optionTrialSideOf` IP/OOP side-scoped declaration checks (`ip:<from>><to>`, `oop:<from>><to>`) failing closed on unscoped or unreadable side.
- Guard: `aHorseCoreEvIsDeterministic.law.test.ts` (50 random seeds and 24 wall-clock hours across all covered paths, fast and second look, per-hand receipts, flag-off identity), `aHorseCoreEvIsDeterministicIsFast.law.test.ts` (paired relative cost `ratio <= 4`), `everyHorseDecisionRollIsDeclared.law.test.ts` (hardened AST scanner and shrink-only baseline `212 + 3 = 215`), `aTrialArmAndShareAreFixedAndCapped.law.test.ts` and `aTrialAppliesNothingWithoutARunningTrial.law.test.ts` (IP/OOP side-check screen).
- Gaps: ships dark (`Evidence NOT MET`) pending offline mixed-seed replay and live shadow verification; remaining non-core rolls (such as `V7` bluff/value rolls and `GTO-rollMix`) remain tracked in `HorseDecisionRollSites.census.json` for their dedicated priced options.
