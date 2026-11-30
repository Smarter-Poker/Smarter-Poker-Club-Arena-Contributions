# server/src/engine/anOmahaBluffRollIsPricedIsFast.law.test.ts

The bluff-roll yield (omahaRiverBluffRollIsPriced, omahaFlopTurnBluffRollIsPriced) and the river math leg (omahaRiverBluffIsPricedOnPeopleFolds), decided by the engine's own decide on the real roll-site decisions, cost at most 3 times the same decisions with the options off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the three options' entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for them.
