---
group: Opponent Records
options: [holdemFacingBetIsTwoSidedAndRecencyPriced]
guards:
  [
    aHoldemCashBurlsParityIsPriced.law.test.ts,
    aHoldemCashBurlsParityIsFast.law.test.ts,
    SecondLookIsNotLive.test.ts,
  ]
---

### holdemFacingBetIsTwoSidedAndRecencyPriced (nlh-cash-burls-parity, 2026-12-06, ships dark)

- Symptom: in NLH cash against tight value-heavy regulars (e.g. 0.50-pot turn/river value bets and 100%-value turn/river raises), Horses repeatedly called off marginal bluff-catchers because `holdemRiverFacingBetOnPeople` and `holdemTurnRiverPlanOnPeople` were strictly one-way (`decision.action !== 'fold'`), `HorseHoldemBetRead` tracked zero turn barrels or turn/river raises and erased infrequent regulars every 72h, and `HorseOpponentStyle` ignored honest bets below `0.66`-pot.
- Why and how it got there: NLH cash facing-bet options were built specifically to fix over-folding (one-way `fold -> call`), `HorseHoldemBetRead` never added turn-barrel (`b`/`c`) or raise slots or fast timestamp-aware recency decay, and `STYLE_THRESHOLDS.bigBetMinPotFraction` was fixed at `0.66`. Class K5 (one-way defense gate and sample-window mismatch).
- Fix: `HorseHoldemFacingBetTwoSided.ts` + additive fast-decay (12h deterministic timestamp half-life + 0.99 per opp, out-of-order safe), turn barrel (`b`/`c`), and turn/river raise tracking in `HorseHoldemBetRead.ts` + continuous `0.40`-pot size-conditioned honesty in `HorseOpponentStyle.ts` + lifetime and 7d recency HUD frequency adjustment + NLH HUD turn/river packet attach in `OpponentHudStore.ts`. Default OFF, Evidence NOT MET pending offline Burls/NLH replay and live shadow.
- Guard: `aHoldemCashBurlsParityIsPriced.law.test.ts` (Burls 0.50-pot honest folds, 100%-value raise folds, loose-bluffer fold-to-call and value-heavy safety guard, 12h recency and out-of-order decay, pooled shift and fold-spiral breaker, tournament/Omaha isolation, per-hand receipts, flag-off byte-identity), `aHoldemCashBurlsParityIsFast.law.test.ts` (ratio <= 4, telemetry off and on), `SecondLookIsNotLive.test.ts`.
- Gaps: needs live shadow and full NLH cash replay before Evidence MET.
