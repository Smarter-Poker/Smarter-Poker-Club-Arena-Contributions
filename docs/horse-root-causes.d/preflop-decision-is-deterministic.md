---
group: Preflop And The VPIP Floor
options: [preflopDecisionIsDeterministic]
guards:
  [
    aPreflopDecisionIsDeterministic.law.test.ts,
    aPreflopDecisionIsDeterministicIsFast.law.test.ts,
    aForensicHardeningCoActivation.law.test.ts,
  ]
---

### preflopDecisionIsDeterministic (lead-14 lane PREFLOPROLL, ships dark)

- Symptom: the same preflop node gave different actions on different runs. With a person in the hand, PLO5 Horses changed their preflop ACTION between seeds at about 166 decisions a day (the V38 call band 66, the V7 strength jitter and the PLO 3-bet hash about 97), NLH at about 30 (the squeeze / 3-bet bluff roll); sizes changed on every open (owner 2026-12-03: "there must NEVER be random coin flips").
- Why: the preflop brain is a mixed strategy written as dice. V7 (2026-08) added a +/-0.03 strength jitter so border hands mix; V38 mixed call and fold inside 1.5 equity points of its own price; V86 keyed the PLO 3-bet mix on a hash of the player id, the pot and the cards; HorsePreflop took an injected rand() for every bluff, trap and limp share and every size band. Class: a roll standing where a price or a fixed rule belongs.
- How it got there: each roll was added as a frequency (a share of a band) and none was ever priced; the Omaha roll law (`everyOmahaRandomBetDrawIsDeclared.law.test.ts`) scanned HorseLogic and HorseOmaha\* for postflop bet rolls only, so the injected rand() calls of HorsePreflop, the size draws of HorseNlhOpenSize and HorseCashThreeBetSize and the hash were invisible until the ROLLCENSUS AST scan (2026-12-03). The preflop Monte Carlo shares one time-seeded stream with the dice, so no preflop price was reproducible either.
- Fix: `preflopDecisionIsDeterministic` (default OFF; `HorsePreflopDeterministic.ts`, staged in `HorseOptionShadowStage.ts` for PLO4/PLO5/NLH cash preflop). The preflop decision runs in a node-seeded stream frame (own cards and public state, including seat all-in/sit-out flags and known dead cards, put back afterwards); nested OFF calls and silent/counterfactual asks (`offHudRec`, `through`, `v4`, and the rewound `decidePreflopV7` counterfactuals) isolate frame state and receipt counters; the V38 band is priced (call iff gap >= 0, co-activating cleanly with `horseCoreEvIsDeterministic` without starving either option's receipts), the jitter is 0, sizes are priced (pot under pot limit, band centre in no-limit), short-stack NLH cash chart/Nash thresholds resolve deterministically without `followsSolver` identity hashing, and the share-only sites give their own share to the top of their strength band (deterministic, not a price, named apart in receipts `preflop_deterministic_unpriced_*`). Evidence MET for PLO5; NOT MET for PLO4 and NLH (corrected re-grade 2026-12-05).
- Guard: `aPreflopDecisionIsDeterministic.law.test.ts` (320 real nodes, fast and second look, tables and Lightning: one action and size on five seeds, 0 sentinel draws, receipts named, real decisions changed; source law fails on any bare rand() in HorsePreflop.ts or class-A draw in the glue outside the off arm), `aPreflopDecisionIsDeterministicIsFast.law.test.ts`, and `aForensicHardeningCoActivation.law.test.ts` (co-activation across all 22 hardened options, nested frame & counterfactual isolation, short-stack NLH cash Nash/solver determinism, shadow stage registration).
