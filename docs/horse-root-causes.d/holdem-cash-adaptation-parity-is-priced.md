---
group: Opponent Records
options: [holdemCashAdaptationParityIsPriced]
guards:
  [
    aHoldemCashBurlsParityIsPriced.law.test.ts,
    aHoldemCashBurlsParityIsFast.law.test.ts,
    everyHorseDecisionRollIsDeclared.law.test.ts,
    aHorseCoreEvIsDeterministic.law.test.ts,
    aHorseCoreEvIsDeterministicIsFast.law.test.ts,
    aTrialArmAndShareAreFixedAndCapped.law.test.ts,
    aTrialAppliesNothingWithoutARunningTrial.law.test.ts,
  ]
---

### holdemCashAdaptationParityIsPriced (nlh-cash-burls-parity, 2026-12-06, ships dark)

- Symptom: NLH cash Horses stood aside on turn barrel/probe bluffs against high-fold turn regulars (60%+ fold rate) because `holdemTurnBluffIsPricedOnPeople` hard-gated `turnLine === 'chk'`, vetoed profitable light 3-bets and squeezes against tight openers who fold heavily to 3-bets via `!tightOpener` and coin flips in `HorsePreflop.ts`, and lacked Wave-2 Omaha's sizing elasticity, deep-stack small-bet range protection, dynamic turn realization, and seat-relative IP/OOP aggression.
- Why and how it got there: `holdemTurnBluffIsPricedOnPeople` restricted to `chk` because people's aggregate barrel fold rate was near break-even, `HorsePreflop.ts` carried legacy boolean `!tightOpener` and `f3bScale <= 1.45` caps with `ctx.rand()` rolls, and Wave-2 Omaha adaptation modules had not yet been ported to NLH cash. Class K5.
- Fix: `HorseHoldemCashAdaptationParity.ts` wired into `HorseLogic.ts`, `HorsePreflop.ts`, and `OpponentHudStore.ts` (all-lines turn bluff with lifetime + 7d recency + session fold blending over people's line priors; deterministic EV light 3-bets/squeezes replacing `!tightOpener` and coin flips; sizing-elasticity fold curve; small-bet `<0.40`-pot range protection guarded by `effStack` and `mind !== false`; SPR-scaled deep turn realization; seat-relative IP/OOP aggression via `actsAfterPostflop`). Default OFF, Evidence NOT MET pending offline replay and live shadow.
- Guard: `aHoldemCashBurlsParityIsPriced.law.test.ts` (all-lines turn barrel/probe bluffs vs unknown stand-down, tight-opener EV 3-bet/squeeze vs low-f3b fold, sizing elasticity, small-bet upsize and trap + station/mind-off safety, deep turn realization, seat-relative IP/OOP aggression, tournament/Omaha isolation, per-hand receipts, flag-off byte-identity), `aHoldemCashBurlsParityIsFast.law.test.ts` (ratio <= 4, telemetry off and on), `everyHorseDecisionRollIsDeclared.law.test.ts`.
- Gaps: needs live shadow and full NLH cash replay before Evidence MET.

### horseCoreEvIsDeterministic (2026-12-06 Mandate #1, ships dark)

- Symptom: after the 2026-12-03 all-games roll census (`#12660`), core EV paths and hidden hash/clock helpers still introduced stochastic action flips, hourly wall-clock drift, and seed-dependent sizing across PLO4/PLO5 and NLH: `V38-pf-call-band` (55.5 flips/day), `V7-strength-jitter` (34.1 flips/day), `V38-mix` (`HorseEvEngine.evaluateSpot`, including the single remaining seed-moving node `613/614` in bomb-pot v4), `V38-river-call-band`, `V9-snap` (`+/-4%` pot size jitter), `V9-hourly-mood` (`moodOf` reading `Date.now()` hour), `resolveIndifferenceTieBreak` (`+/-0.02 BB` hash jitter), 17 live NLH `v87SpotUnit`/`unit87` hash rolls, `followsSolver` hash deviation, and `omahaValueSizeIsUnreadable` / `omahaSlowplayUnit` reading `saveFastRandom()` stream position (50 PLO size flips in MCSEED S3b).
- Why and how it got there: the original census scanner only matched `fastRandom`, `Math.random`, `rand/rng`, `*Hash01`, and `*Random`, leaving `unit87`/`v87SpotUnit`, `omahaSlowplayUnit`, `*MixUnit`/`*KeepUnit`, `moodOf`, `wantsStraddle`, `followsSolver`, and `personaHash` invisible to the census, while core EV indifference paths intentionally mixed inside tolerance bands (`MIX_WINDOW_POT`, `+/-0.015`, `+/-0.02 BB`). Classes K6, K9.
- Fix: (1) extended `HorseDecisionRollCensus.test-support.ts` and `HorseDecisionRollSites.census.json` to uncover and freeze all 53 pre-existing hidden Class-A hash/clock/jitter/persona-dial sites (shrink-only baseline 209 = 156 + 53) and synced stale `SHADOW` notes for `omahaRiverBluffRollIsPriced` and `omahaBarrelPlanRollIsPriced` (both switched OFF 2026-12-05); (2) built and registered `horseCoreEvIsDeterministic` (default OFF, read `=== true`, migration `20261206204503_horse_option_register_mathcore_deterministic`) wiring deterministic argmax EV (`check > call > bet > raise > fold` tie-break), `evCall >= 0`, `gap38 >= 0`, `jitter = 0`, neutral `mood = 0.5`, zero pot/strength jitter, neutral `unit87 = 0.5`, deterministic `followsSolver = true`, and deterministic `omahaValueSizeIsUnreadable`/`omahaSlowplayUnit`/`omahaPricedMix` with zero stream-position or FNV hash reads; (3) hardened `HorseOptionTrial.optionTrialScreen` (`#12698`) with `optionTrialSideOf` IP/OOP side-scoped declaration checks (`ip:<from>><to>`, `oop:<from>><to>`) failing closed on unscoped or unreadable side.
- Guard: `aHorseCoreEvIsDeterministic.law.test.ts` (50 random seeds and 24 wall-clock hours across all covered paths, fast and second look, per-hand receipts, flag-off identity), `aHorseCoreEvIsDeterministicIsFast.law.test.ts` (paired relative cost `ratio <= 4`), `everyHorseDecisionRollIsDeclared.law.test.ts` (hardened AST scanner and shrink-only baseline 209), `aTrialArmAndShareAreFixedAndCapped.law.test.ts` and `aTrialAppliesNothingWithoutARunningTrial.law.test.ts` (IP/OOP side-check screen).
- Gaps: ships dark (`Evidence NOT MET`) pending offline mixed-seed replay and live shadow verification; remaining non-core rolls (such as `V7` bluff/value rolls and `GTO-rollMix`) remain tracked in `HorseDecisionRollSites.census.json` for their dedicated priced options.
