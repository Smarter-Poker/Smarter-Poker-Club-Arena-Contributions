# server/src/engine/aShadowStageIsolatesIcmCacheAndPrefiltersRareSpots.law.test.ts

Shadow/read-only ICM Monte Carlo evaluations reuse a strictly isolated bounded shadow LRU cache with zero live cache mutation, and `holdemPremiumFourBetIsOneSize` admits rare preflop `QQ+/AK` 3-bet spots through its pure predicate.
