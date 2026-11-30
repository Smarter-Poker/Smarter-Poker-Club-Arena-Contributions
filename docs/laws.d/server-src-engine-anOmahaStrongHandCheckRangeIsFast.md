# server/src/engine/anOmahaStrongHandCheckRangeIsFast.law.test.ts

The turn range protection (omahaStrongHandCheckIsPriced v2), decided by the engine's own decide on heads-up single-raised turn states where the final answer is a bet with nothing to call, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the option's entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for it.
