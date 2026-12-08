# server/src/engine/aHoldemFlopFirstBetIsPricedIsFast.law.test.ts

The NLH flop first-bet price (holdemFlopFirstBetIsPriced), decided by the engine's own decide on real decisions that reach a flop coin-flip site, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the option's entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for it.
