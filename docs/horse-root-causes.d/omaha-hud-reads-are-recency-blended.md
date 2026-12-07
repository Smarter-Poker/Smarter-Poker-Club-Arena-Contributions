---
group: Opponent Records
options: [omahaHudReadsAreRecencyBlended]
guards:
  [
    server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts,
    anOmahaWave2AdaptationIsPriced.law.test.ts,
    anOmahaWave2AdaptationIsFast.law.test.ts,
  ]
---

### omahaHudReadsAreRecencyBlended (horse-recency-wave2, 2026-12-06, ships dark)

- Symptom: only `omahaRiverFreqIsRecencyBlended` and `omahaRiverOpeningIsRecencyAndRaisePriced` read 7-day `eff` + live-session `ss.st`; preflop (`HorseOmahaPreflopHudPriced.ts`), flop, turn, and general `hudStat` / `hudLifetimeCount` / `hudFirstWagerRecord` readers remained anchored on undecayed lifetime counts (`lc` / `eff` without live session).
- Why and how it got there: Wave 1 intentionally scoped recency to the two river modules first. Class K5.
- Fix: `withHudRecencyBlend` frame in `OpponentHud.ts` (placed below `hudSessionRecord` to preserve `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`), wired at top-level `HorseLogic.decide` after `withOmahaOptionGameScope`, plus `readShRate` recency blend in `HorseOmahaPreflopHudPriced.ts`. Default OFF; Evidence NOT MET.
- Guard: `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsFast.law.test.ts` (ratio 0.99-1.03, limit 4), `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`.
- Gaps: requires live shadow on multi-month production `opponent_hud_profiles` before switch-on.
