---
group: NLH Tournament Parity, Short-Stack/PKO, Table-Shared ICM Cache And Aggression Registration (2026-12-06)
options: [holdemTournamentIcmCacheIsTableShared]
guards:
  [
    server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts,
    server/src/engine/aHoldemTournamentParityIsFast.law.test.ts,
  ]
---

### holdemTournamentIcmCacheIsTableShared

- Symptom: in 64-table MTTs, `IcmModel.createIcmEquityEstimator` still rebuilt once per seat and once per 20-second remote-table refresh (MTTCOST15 open gap above), forcing `HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX` to stay capped at 60 players.
- Why and how: each hero seat seeded its own Plackett-Luce clock population (`heroIdx` in seed and cache key), and mid-hand remote-table settlements changed `t.stacks` between preflop, flop, turn, and river of the same hand.
- Fix (`server/src/engine/IcmModel.ts`, `HorseTournamentUtility.ts`, `HorseLogic.ts`, default OFF): Step 2 pins per-hand remote field snapshots across streets of the same hand by provenance/plan key; Step 3 builds one table-shared Plackett-Luce clock population (omitting `heroIdx` from seed/key) bound per hero in O(1) under the same 64 MB ceiling, raising `HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX` from 60 to 200 when ON.
- Guard: `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts` and `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`.
- Gaps: ships dark at shadow cap; Monte Carlo seed parity differs slightly from per-hero seeds (unbiased equivalence verified in law tests).
