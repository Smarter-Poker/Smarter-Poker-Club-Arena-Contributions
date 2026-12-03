# server/src/engine/anOwnRecordLongWindowReadIsFast.law.test.ts

The own-record long window (omahaOwnRecordReadsLongWindow, holdemOwnRecordReadsLongWindow), decided by the engine's own decide on record-reading river decisions with a loaded long layer, costs at most 1.5 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the options' entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for them.
