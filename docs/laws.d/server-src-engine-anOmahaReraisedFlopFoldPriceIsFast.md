# server/src/engine/anOmahaReraisedFlopFoldPriceIsFast.law.test.ts

The re-raised flop fold price (omahaReraisedFlopFoldIsPriced), decided by the engine's own decide on the real re-raised-pot flop decisions of its fixture where the option prices the fold, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the option's entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for it.
