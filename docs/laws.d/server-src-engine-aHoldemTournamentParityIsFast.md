# server/src/engine/aHoldemTournamentParityIsFast.law.test.ts

Cost proof (`measureRelativeCost`, `ratio <= 4`, telemetry off and on) for `holdemTournamentPostflopParityIsPriced`, `holdemTournamentShortStackAndBountyIsPriced`, `holdemTournamentIcmCacheIsTableShared`, and `holdemTournamentAggressionIsPriced` through real `HorseLogic.decide` NLH tournament decisions, plus a 9-seat table and multi-street benchmark proving Step 2 + Step 3 table-shared ICM caching eliminates redundant per-seat Plackett-Luce clock population builds.
