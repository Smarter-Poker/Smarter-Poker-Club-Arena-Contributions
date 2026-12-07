---
group: Opponent Records
options: [omahaOwnRecordIsRecencyWeighted]
guards:
  [
    aRecordReadOrWriteUsesTheSharedKey.law.test.ts,
    anOmahaRecencyAdaptationIsFast.law.test.ts,
    anOmahaRecencyAdaptationIsPriced.law.test.ts,
  ]
---

### omahaOwnRecordIsRecencyWeighted (horse-recency, 2026-12-06, ships dark)

- Symptom: during Dec 4-5, 2026 PLO5 cash, a high-volume regular who had logged 1,000+ loose/maniac hands over Dec 1-3 shifted to calm value-heavy river betting (73.5% river-bet W$SD); `omahaFacingBetPriorIsPeopleMeasured` swung from +6,350.9 bb incremental EV (Dec 1-3) to -980.6 bb (Dec 4-5) until Dec 1-2 aged out of the 72-hour boot window.
- Why and how it got there: `HorseOmahaBetRead` uses `OMAHA_BET_READ_DECAY = 1` over the 72-hour boot window (chosen in `CR2.md` because a uniform decay erased thin-sample opponents' records). High-volume regime shifts therefore remained weighted 100% by stale hands for up to 72 hours. Class K5 (sample-weighting window mismatch on regime change).
- Fix: `HorseOmahaOwnRecordRecency.ts` + parallel `fastRows` (decay 0.99 per street opportunity) in `HorseOmahaBetRead.ts`, blended smoothly inside `omahaFacingBetEvCount` only when an opponent has >= 4 fast shown bets and >= 4 older shown bets, weighted by sample size and standardized two-proportion divergence `z^2`. Default OFF, Evidence NOT MET pending multi-player / live-shadow validation (offline Nov 17-Dec 5 replay: 15 PLO5 flips, 0 PLO4 flips, +655.5 bb across 4 scored call-to-fold decisions, 0 missing receipts).
- Guard: `anOmahaRecencyAdaptationIsPriced.law.test.ts` (unit math, real `HorseLogic.decide` fast & second look in both shift directions, tournament scope, per-hand receipts, flag-off identity), `anOmahaRecencyAdaptationIsFast.law.test.ts` (ratio 1.00-1.01, limit 4), `aRecordReadOrWriteUsesTheSharedKey.law.test.ts`.
- Gaps: offline flips concentrated on one high-volume regular; needs live shadow across the full player pool before switch-on.
