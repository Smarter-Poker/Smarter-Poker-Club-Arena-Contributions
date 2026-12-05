# server/src/benchmark/aGradedReplayRecordsAmountsWhenBothArmsBet.law.test.ts

A graded replay records the amount of every wager (2026-12-03). The memory-on real-node replay writes, per arm and per seed in order, the action kind and the amount of every bet, raise or jam in big blinds (a jam without an amount is the actor's whole reach), with the pot; replayArmChanges counts a size-only difference between two arms as a change and refuses a seed where both arms wager without an amount. A grade that kept kinds only could not see omahaBarrelPlanRollIsPriced change the bet size.
