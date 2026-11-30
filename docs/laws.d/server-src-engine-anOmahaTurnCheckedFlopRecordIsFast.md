# server/src/engine/anOmahaTurnCheckedFlopRecordIsFast.law.test.ts

The checked-flop turn record (omahaTurnCheckedFlopRecordIsLineCell), decided by the engine's own decide on real heads-up turn decisions after a checked flop where the option applies, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts). It is the option's entry in OPTION_COST_LAWS, so the option cost gate (aPricedOptionProvesItsDecisionCost) holds for it.
