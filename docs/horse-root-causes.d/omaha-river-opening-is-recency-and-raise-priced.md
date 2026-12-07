---
group: Opponent Records
options: [omahaRiverOpeningIsRecencyAndRaisePriced]
guards:
  [
    anOmahaRecencyAdaptationIsPriced.law.test.ts,
    anOmahaWave2AdaptationIsPriced.law.test.ts,
    anOmahaRecencyAdaptationIsFast.law.test.ts,
    server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts,
  ]
---

### omahaRiverOpeningIsRecencyAndRaisePriced (horse-recency, 2026-12-06, recalibrated Wave 2, ships dark)

- Symptom: `HorseOmahaRiverOpeningBet` read undecayed lifetime river fold counts (`lc`) and omitted the opponent's river raise-facing-bet rate (`r.rBet.hu`), making river opening bluffs blind to live-session fold shifts and elevated river check-raise frequencies. In Wave 1, applying full `r * (B + P)` and a spurious `+ B` derivative in the margin cancelled 18 winning pure river bluffs (83.3% actual fold rate, 0 raises).
- Why and how it got there: `HorseOmahaRiverOpeningBet.ts` read only lifetime `lc` and Wave 1 double-counted baseline river raising already baked into equilibrium fold curves plus used `(evFold - evCall) + B` in `dF`. Class K5.
- Fix: Wave 2 recalibration in `HorseOmahaRiverOpeningBet.ts`: prices strictly EXCESS raise-back `rExcess = max(0, rate - popRate)` above people's baseline (`PLO4 0.0889 / PLO5 0.0689`), removes the spurious `+ B` derivative error, and shrinks stationary `nEff` cleanly so normal raisers (`rObs <= popRate`) suffer zero tax while heavy river check-raisers are priced accurately. Default OFF, Evidence NOT MET pending Wave 2 replay and live shadow.
- Guard: `anOmahaRecencyAdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaRecencyAdaptationIsFast.law.test.ts` (ratio 0.98-1.00, limit 4), `server/src/engine/opponentHud/OpponentHudContextReads.law.test.ts`.
- Gaps: needs live shadow verification against production river opening spots before switch-on.
