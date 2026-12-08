# server/src/engine/aPreflopDecisionIsDeterministicIsFast.law.test.ts

No preflop coin flips (preflopDecisionIsDeterministic), decided by the engine's own decide on the real preflop decisions, costs at most 3 times the same decisions with the option off, with telemetry off and on, measured in alternating rounds on the same machine (src/testing/relativeCost.ts).
