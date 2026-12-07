---
group: Zero Bluffs And Random Bluffs In PLO
options: [omahaRiverBluffIsPricedOnPeopleFolds, omahaRiverBluffRollIsPriced]
guards:
  [
    HorseOmahaBluffRollIsPriced.law.test.ts,
    server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts,
  ]
---

### omahaRiverBluffIsPricedOnPeopleFolds (C) and omahaRiverBluffRollIsPriced (R) (PR #12437)

- Symptom: live 2026-11-29: river table bets 1,082, river leads 193, multiway table 11; recorded heads-up river bets against people that came from the river table folded 44% against a 45% break-even (PLO5, n 9) while the priced blocker leg's folded 81%.
- Why: every priced bluff rule sits in the wager_rules node and changes only a final CHECK; upstream, rolled tables (the heads-up river table and leads, the multiway river table, the V7 barrel plan, the V17 probe) make bets that never meet a price. Class K6.
- How it got there: the rolled tables predate the priced rules (#9803 and earlier V7 / V17 work); the priced rules were added beside them, not in front of them.
- Fix: with R on no river bet is rolled (the Horse checks and the priced rules decide); C adds the math leg where the blocker leg does not hold. R is never on without C.
- Guard: `HorseOmahaBluffRollIsPriced.law.test.ts` "river option: no river bet is rolled; a river wager the off engine does not make is a priced rule's" and "the river math leg ... only turns a heads-up river check into a priced bluff" (fixture of real roll sites). Bypass: fails for each.
- Gap (closed 2026-12-01, second change): `server/src/engine/everyOmahaRandomBetDrawIsDeclared.law.test.ts` with `HorseRandomDrawSites.census.json`. Every random draw in `HorseLogic.ts` and `HorseOmaha*.ts` that selects an action (`fastRandom()`, `Math.random()` or the hashed persona dial `v86Hash01(...)` compared with `<`, or a raw roll handed to a bluff table) is listed with its class, keyed by its function, the nearest preceding const/let name and its code text: 57 on 2026-12-01 (13 bluff-roll sites R1 to R7 that call `bluffRollYields`, 3 declared unpriced raise rolls R8ft / R8gen / R8pump, 17 value-class, 8 preflop, 4 multi-board, 2 not pot-limit, 1 hold'em, 1 call, 1 think-time, 7 unattributed). A new selecting draw fails until it is classified; a bluff-roll site must name a site of `OMAHA_BLUFF_ROLL_SITES` whose yield call exists; a removed or changed roll must leave the census. The classes come from worker RANDOM's audit (`l12-random/out/aud-table.md`). Still open: the 3 R8 raise rolls and the 7 unattributed rolls (V54 bluff probability, V53 river bluff, the generic c-bet / semi-bluff / heads-up pure-bluff rolls, the V8 check-raise bluff and the V28 river bluff-raise) are declared, not priced.
