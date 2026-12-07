---
group: NLH Tournament Parity, Short-Stack/PKO, Table-Shared ICM Cache And Aggression Registration (2026-12-06)
options: [holdemTournamentPostflopParityIsPriced]
guards:
  [
    server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts,
    server/src/engine/aHoldemTournamentParityIsFast.law.test.ts,
  ]
---

### holdemTournamentPostflopParityIsPriced

- Symptom: NLH tournament postflop decisions suffered three structural gaps against people: (1) cash facing-bet readers exited on `isTournamentMode(gs)` and only moved fold to call, leaving marginal bluff-catchers calling honest low-bluff turn/river bettors and 100%-value raisers while missing evidenced bluffers; (2) blanket `!styleBountyContext(trustedTournament)` stand-downs disabled `styleTightPlayerExploit` and `styleBigBetHonesty` on 59% of all person-present tournament hands; (3) Wave-2 sizing fold elasticity, small-bet range protection, and seat-relative IP/OOP aggression (`actsAfterPostflop`) existed only in Omaha cash, and tournament reads suffered 72h amnesia without lifetime HUD fallback.
- Why and how: cash facing-bet readers explicitly excluded tournaments (classes K6, K7); style consumers stood down wholesale in bounty contexts rather than adjusting thresholds by knockout credit or cover discount; tournament first-bet and bluff pricers read only decayed pooled fold counts without small/big elasticity or OOP IP-aggressor realization drop.
- Fix (`server/src/engine/HorseHoldemTournamentPostflopParity.ts`, wired into `HorseLogic.ts`, default OFF): two-sided turn/river facing-bet & raise EV with ICM bubble factor and covered PKO bounty overlay; deterministic timestamp-aware recency decay + lifetime HUD blending; bounty-adjusted PKO style unblock; and Wave-2 sizing fold elasticity, small-bet range protection, and seat-relative OOP adjustments.
- Guard: `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts` and `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`.
- Gaps: ships dark at shadow cap pending live shadow & held-out replay grading.
