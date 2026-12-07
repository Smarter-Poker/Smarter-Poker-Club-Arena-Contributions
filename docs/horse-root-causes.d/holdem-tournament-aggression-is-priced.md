---
group: NLH Tournament Parity, Short-Stack/PKO, Table-Shared ICM Cache And Aggression Registration (2026-12-06)
options: [holdemTournamentAggressionIsPriced]
guards:
  [
    server/src/engine/AHoldemTournamentAggressionIsPriced.law.test.ts,
    server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts,
    server/src/engine/aHoldemTournamentParityIsFast.law.test.ts,
  ]
---

### holdemTournamentAggressionIsPriced

- Symptom: `v57TournamentAggression` used random postflop coin flips and blanket rules (0.50 barrel-plan roll, low-SPR blanket jam, turn/river barrel continuation rolls, and unconditional one-card low-flush fold). After passing league evaluation at +1.053 +/- 0.374 bb/100, it remained blocked in `OPTION_SWITCH_REFUSED` with no switch-list migration or per-hand receipt.
- Why and how: built dark during Wave 10.1 without a switch-list migration or `HorseHandOptionReceipts` entry (class K6).
- Fix (`server/src/engine/HorseHoldemTournamentAggressionPriced.ts`, `HorseOptionSwitch.ts`, `HorseHandOptionReceipts.ts`, `HorseLogic.ts`, migration `20261206204502_horse_option_register_nlh_tourn_burls_parity.sql`, default OFF): removed from `OPTION_SWITCH_REFUSED`, registered default OFF at shadow cap with per-hand receipts (`holdem_tourney_aggro_priced_decided`) and cost proof.
- Guard: `server/src/engine/AHoldemTournamentAggressionIsPriced.law.test.ts`, `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`, and `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`.
- Gaps: ships dark at shadow cap pending live shadow trial.
