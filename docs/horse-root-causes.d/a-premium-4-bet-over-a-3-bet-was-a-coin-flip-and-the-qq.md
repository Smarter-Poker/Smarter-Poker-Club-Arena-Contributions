---
group: Process Defects
options: [holdemPremiumFourBetIsOneSize]
guards:
  [
    server/src/engine/aPremiumFourBetIsOneSize.law.test.ts,
    HorseFourBetThenFoldRealHands.law.test.ts,
    tests/a-measuring-harness-seeds-the-stream-through-one-mixer.law.test.ts,
  ]
---

### A premium 4-bet over a 3-bet was a coin flip, and the QQ complaint law passed on raw seeds only (holdemPremiumFourBetIsOneSize)

- Symptom: on the node-mixed stream (#12701) the QQ complaint law (hand d4ec1ccd: QQ 4-bet a 3-bet and folded to the deeper opener's jam) failed: the balanced style 4-bets at decision 9 in 26 of 200 streams and the replay of decision 12 folds; the Phase 3 law (83 real 4-bet-then-fold hands) failed in 13 hand-styles. Both passed only on raw small seeds.
- Why and how: at the 4-bet node two draws decide. V7-strength-jitter (`HorseLogic.decidePreflopV7Glue`, +/-0.03, the first draw of the decision) decides whether a premium reaches the 4-bet bar; PF-4bet-size (`HorsePreflop`, 2.2-2.6x) is the size rule 4a then priced. A larger drawn size commits where a smaller one does not, so the same node 4-bet or flatted by chance. On raw seeds the first draw is ~0 (jitter -0.03): QQ never reached the bar and the law was vacuous from the day it was written (#9542). Rebuilt with the replay's own 4-bet size, decision 12 never folds: the jam-call price (rule 4b) is consistent with 4a, so the live path is not taken (14 days: 1 of 34,018 Horse 4-bets folded, a different shape); the coin flip is 4-bet versus flat.
- Fix: `holdemPremiumFourBetIsOneSize` (default OFF; the owner preflop range hold lifted for it by name 2026-12-05, `OPTION_SWITCH_PREFLOP_HOLD_LIFTED`): a premium 4-bet over a 3-bet is priced by rule 4a and made at the one rule-2 size (2.3x the 3-bet plus one per caller), whichever layer proposed it.
- Guard: `server/src/engine/aPremiumFourBetIsOneSize.law.test.ts` (one action and one size at every one of 200 node-mixed streams; the control shows the stream dependence off), the QQ complaint law and `HorseFourBetThenFoldRealHands.law.test.ts` checked with the option on 200 node-mixed streams. Why the measuring-harness law missed the Phase 3 law: `tests/a-measuring-harness-seeds-the-stream-through-one-mixer.law.test.ts` (a) read only the harness roots and skipped every `*.test.ts`, and that law reseeded the stream raw by itself instead of through replayAt. Now the Phase 3 law seeds through `harnessStreamSeedFor` (its old seeds pinned with `pinnedRawSeeds` as a regression pin; the law itself is the 200 node-mixed run, with an off control that takes the path) and the harness law's (d) holds every real-hand law test (a `*.law.test.ts` importing a `.fixture.json`, or named realHands) to the helper, with the 27 raw calls of 2026-12-05 listed as a ratchet (mutation-checked: putting the raw seed back in the Phase 3 law fails (d)).
