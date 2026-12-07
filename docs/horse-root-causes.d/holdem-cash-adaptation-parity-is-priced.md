---
group: Opponent Records
options: [holdemCashAdaptationParityIsPriced]
guards:
  [
    aHoldemCashBurlsParityIsPriced.law.test.ts,
    aHoldemCashBurlsParityIsFast.law.test.ts,
    everyHorseDecisionRollIsDeclared.law.test.ts,
  ]
---

### holdemCashAdaptationParityIsPriced (nlh-cash-burls-parity, 2026-12-06, ships dark)

- Symptom: NLH cash Horses stood aside on turn barrel/probe bluffs against high-fold turn regulars (60%+ fold rate) because `holdemTurnBluffIsPricedOnPeople` hard-gated `turnLine === 'chk'`, vetoed profitable light 3-bets and squeezes against tight openers who fold heavily to 3-bets via `!tightOpener` and coin flips in `HorsePreflop.ts`, and lacked Wave-2 Omaha's sizing elasticity, deep-stack small-bet range protection, dynamic turn realization, and seat-relative IP/OOP aggression.
- Why and how it got there: `holdemTurnBluffIsPricedOnPeople` restricted to `chk` because people's aggregate barrel fold rate was near break-even, `HorsePreflop.ts` carried legacy boolean `!tightOpener` and `f3bScale <= 1.45` caps with `ctx.rand()` rolls, and Wave-2 Omaha adaptation modules had not yet been ported to NLH cash. Class K5.
- Fix: `HorseHoldemCashAdaptationParity.ts` wired into `HorseLogic.ts`, `HorsePreflop.ts`, and `OpponentHudStore.ts` (all-lines turn bluff with lifetime + 7d recency + session fold blending over people's line priors; deterministic EV light 3-bets/squeezes replacing `!tightOpener` and coin flips; sizing-elasticity fold curve; small-bet `<0.40`-pot range protection guarded by `effStack` and `mind !== false`; SPR-scaled deep turn realization; seat-relative IP/OOP aggression via `actsAfterPostflop`). Default OFF, Evidence NOT MET pending offline replay and live shadow.
- Guard: `aHoldemCashBurlsParityIsPriced.law.test.ts` (all-lines turn barrel/probe bluffs vs unknown stand-down, tight-opener EV 3-bet/squeeze vs low-f3b fold, sizing elasticity, small-bet upsize and trap + station/mind-off safety, deep turn realization, seat-relative IP/OOP aggression, tournament/Omaha isolation, per-hand receipts, flag-off byte-identity), `aHoldemCashBurlsParityIsFast.law.test.ts` (ratio <= 4, telemetry off and on), `everyHorseDecisionRollIsDeclared.law.test.ts`.
- Gaps: needs live shadow and full NLH cash replay before Evidence MET.
