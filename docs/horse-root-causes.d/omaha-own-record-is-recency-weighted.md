---
group: Opponent Records
options: [omahaOwnRecordIsRecencyWeighted]
guards:
  [
    aRecordReadOrWriteUsesTheSharedKey.law.test.ts,
    anOmahaRecencyAdaptationIsFast.law.test.ts,
    anOmahaRecencyAdaptationIsPriced.law.test.ts,
    anOmahaWave2AdaptationIsPriced.law.test.ts,
  ]
---

### omahaOwnRecordIsRecencyWeighted (horse-recency, 2026-12-06, ships dark)

- Symptom: during Dec 4-5, 2026 PLO5 cash, a high-volume regular who had logged 1,000+ loose/maniac hands over Dec 1-3 shifted to calm value-heavy river betting (73.5% river-bet W$SD); `omahaFacingBetPriorIsPeopleMeasured` swung from +6,350.9 bb incremental EV (Dec 1-3) to -980.6 bb (Dec 4-5) until Dec 1-2 aged out of the 72-hour boot window.
- Why and how it got there: `HorseOmahaBetRead` uses `OMAHA_BET_READ_DECAY = 1` over the 72-hour boot window (chosen in `CR2.md` because a uniform decay erased thin-sample opponents' records). High-volume regime shifts therefore remained weighted 100% by stale hands for up to 72 hours. Class K5 (sample-weighting window mismatch on regime change).
- Fix: `HorseOmahaOwnRecordRecency.ts` + parallel `fastRows` (decay 0.99 per street opportunity + Wave 2 deterministic 12h half-life timestamp decay from `handTimestampMs`, O(1) pooled 3x3 cross-street shift `z^2`, faster `big`-bucket response, and frequency-implied fold-spiral breaker) in `HorseOmahaBetRead.ts`, blended smoothly inside `omahaFacingBetEvCount` and the 4 flop `omahaOwnRecordOf` call sites only when an opponent has >= 4 fast shown bets and >= 4 older shown bets. Default OFF, Evidence NOT MET pending multi-player / live-shadow validation (live shadow started 2026-12-06 audit #269).
- Guard: `anOmahaRecencyAdaptationIsPriced.law.test.ts`, `anOmahaWave2AdaptationIsPriced.law.test.ts`, `anOmahaRecencyAdaptationIsFast.law.test.ts` (ratio 1.00-1.01, limit 4), `aRecordReadOrWriteUsesTheSharedKey.law.test.ts`.
- Gaps: offline flips concentrated on one high-volume regular; needs live shadow across the full player pool before switch-on.
