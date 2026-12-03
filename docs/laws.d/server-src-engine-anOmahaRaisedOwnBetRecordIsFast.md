# server/src/engine/anOmahaRaisedOwnBetRecordIsFast.law.test.ts

The raised-own-bet record price (omahaRaisedOwnBetReadsRaiserRecord), decided by the engine's own decide on the real decisions of its fixture, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the option's entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for it.
