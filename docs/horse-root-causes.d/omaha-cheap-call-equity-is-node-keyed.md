---
group: Omaha
options: [omahaCheapCallEquityIsNodeKeyed]
guards: [server/src/engine/aCheapCallEquityIsNodeKeyed.law.test.ts]
---

### A token-price Omaha call was decided by Monte Carlo noise on the shared stream (omahaCheapCallEquityIsNodeKeyed)

- Symptom: on the node-mixed stream the scaled token-call bar folded "plo5 6d Qs 4d 9c Jd" in 16 of 200 streams although `HorseTokenCallPriceVariants` says it never folds. Live (14 days, PLO4/PLO5 cash, person present): 20 of 70 token-price folds depend on the stream, and 17 that a 20x-budget estimate calls realised -180.9 +/- 26.5 bb each.
- Why and how: the committed branch compares the equity estimate with the bar (eq15 >= required). The estimate is `simulateEquity` on the shared stream (census class B) at the variant's small budget (PLO5 170 samples) with an adaptive early exit whose threshold list does not hold this bar; its error (about 0.03) is as large as the margin to the token-price bar. The raw seeds happened to give these spots calling streams.
- Fix: `omahaCheapCallEquityIsNodeKeyed` (default OFF, PLO4/PLO5): in the token-call scope the estimate is drawn from a stream keyed by the node (`HorseTokenCallNodeKeyedEquity.ts`, save/restore of the shared stream) at 3x the budget without the early exit: the same node always gets the same estimate.
- Guard: `server/src/engine/aCheapCallEquityIsNodeKeyed.law.test.ts` (one action and no fold at every one of 200 node-mixed streams at the three spots; the control shows the folds off; PLO6, price 0.15 or more and tournaments identical; cost under 3x).
