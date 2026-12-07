---
group: Zero Bluffs And Random Bluffs In PLO
options: [omahaMultiwayRiverBluffIsPricedOnBlockers]
guards: [anOmahaMultiwayRiverBluffIsPriced.law.test.ts]
---

### omahaMultiwayRiverBluffIsPricedOnBlockers (PR #12268)

- Symptom: multiway river air bets 0 of 122: a structural zero.
- Why: `riverBluffEligibility` returns 'multiway' for more than one opponent, so no river bluff path ran three-way. Class K7.
- How it got there: 57d9c627a68f (#9803) scoped the river bluff range to heads-up.
- Fix: `HorseOmahaMultiwayRiverBluff.ts`: three-way, a final check becomes the best-priced bluff when the bet clears the price by its margin, the Horse's cards raise the field's fold share, and it folds out better hands.
- Guard: `anOmahaMultiwayRiverBluffIsPriced.law.test.ts` (the rule on real three-way river nodes).
- Gap (closed in this change): every test called `omahaMultiwayRiverBluffRule` directly; with the HorseLogic gate replaced by `false` all 18 passed. Added "the three-way river bluff reaches the engine decision": the engine's decide on the same real three-way river nodes turns checks into bets with the option on, at least once, and changes nothing else.
