---
group: Preflop And The VPIP Floor
options: [omahaAcesFoldReraisesWhenCommitted]
guards: [anOmahaAcesFoldReraisesWhenCommitted.law.test.ts]
---

### omahaAcesFoldReraisesWhenCommitted (PR #12437)

- Symptom: in the memory-on replay of 2,488 public aces decisions the serving engine folded aces in 33 commit-zone decisions (PLO4 17, PLO5 16; 28 heads-up); live after the call twin went on, 3 commit-zone folds in the first hour.
- Why: 30 of the 33 came from the V7 preflop intent "raises >= 3: jam or fold on true premiums" (`HorsePreflop`: the aces' strength percentile under the jam and call bars, or the call over 30% of the stack), 2 from the V38 preflop all-in price refusal. Class K6.
- How it got there: the V7 intent's premium bar treats aces with weak side cards as non-premium at three raises.
- Fix: a heads-up final fold of aces in the commit zone becomes the pot re-raise when the share still to put in is at most the measured aces equity floor (0.470).
- Guard: `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts` (the rule function on synthetic states).
- Gap (closed in this change): the seeded census asserted `raised >= 0`, so it passed with no fold ever reached; with the HorseLogic gate replaced by `false` all 10 tests passed. Added "the fold twin reaches the engine decision": the public shape of 30 of the 33 recorded folds (the Horse 3-bets, then faces a 4-bet heads-up), where the engine folds the aces with the option off (asserted) and the option turns the fold into the re-raise through `HorseLogic.decide`, with its receipt and a validator-admitted amount.
- Gap (closed in this change): the law's cost test measured 1 warmup and 3 timed rounds instead of the helper's 3 and 15, so one stall on the loaded shared Mac decided the minimum (ratio 1.63 to 1.69 against a limit of 1.5 on three of five runs on 2026-12-01, 0.95 to 1.07 otherwise). It now uses the helper's defaults; the limit is unchanged.
