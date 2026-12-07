---
group: Zero Bluffs And Random Bluffs In PLO
options: [omahaBarrelPlanRollIsPriced]
guards:
  [
    HorseOmahaBarrelPlanRollIsPriced.law.test.ts,
    anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts,
    everyOmahaRandomBetDrawIsDeclared.law.test.ts,
  ]
---

### omahaBarrelPlanRollIsPriced (PR #12467)

- Symptom: after the flop/turn table and the river tables were put behind a price, the remaining unpriced flop and turn bluff draws were persona dials and the V7 barrel plan: the V86 persona probe overriding a V38 check, the V86 nut combo-draw pump, and the turn barrel plan's continuation roll (0.52 x bluff scale) and give-up roll (0.8), the plan itself drawn at 0.35. Re-audit on 7196431f (Nov 24 to Dec 1, PLO4/PLO5 cash, plan state injected): per day the give-up roll checked 3.6 (PLO4) / 7.0 (PLO5) decisions with a person in the hand, 1.7 / 3.1 of them where the priced engine bets; memory-on replay heads-up turn barrel bluff-class bet% PLO4 40.0 and PLO5 35.1 against people's 58% (n 57) and 61% (n 257).
- Why: a random draw decided the action at those sites and no price was consulted (class K6); the V38 turn scare-card blocker read also depended on the drawn plan.
- How it got there: the persona dials and pump came with V86 (#10441, 55b4306170b5, 2026-11-10) and the continuation and give-up rolls with the older V7 turn plan; the random-draw census of #12465 (`HorseRandomDrawSites.census.json`) declared them as selecting rolls (lane random labels R4 to R6) without pricing them.
- Fix (`server/src/engine/HorseOmahaBluffRollIsPriced.ts` site table and its call sites in `HorseLogic.ts`; census entries updated): with the option on, heads-up flop and turn with nothing to call, the persona probes, the combo-draw pump and the barrel-plan continuation and give-up rolls do not roll; the V38 EV engine prices the bet against the check; the plan is still drawn and recorded, so the river (the river option's) is unchanged. Default OFF; game scope 5 (PLO4 NOT MET: harness calling-station card -0.11 +/- 0.08, -1.4 SE).
- Guard: `HorseOmahaBarrelPlanRollIsPriced.law.test.ts` (111 real decisions, fast and second look, tables and Lightning: off the drawn plan decides; on it yields to V38; the river barrel plan untouched; facing a wager unchanged; scope 5 leaves PLO4 untouched) and `anOmahaBarrelPlanRollIsPricedIsFast.law.test.ts` (cost). Mutation check recorded in the lane (`l12-random/BUILD.md`, a57ea204): taking `barrel_plan` out of the option's site set fails 2 law tests (fast and second look). The random-draw census law (`everyOmahaRandomBetDrawIsDeclared.law.test.ts`) fails if a site is re-added as an undeclared roll.
- Gaps: the audited-decision replay is uninformative (0 / 0: audited nodes carry no plan state). Since 2026-12-03 it names its per-hand change (P17: `omaha_barrel_plan_roll_priced_decided`, none -> the action decided where a roll would have been drawn).
