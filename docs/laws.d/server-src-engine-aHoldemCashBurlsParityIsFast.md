# server/src/engine/aHoldemCashBurlsParityIsFast.law.test.ts

The NLH cash Burls and Wave-2 parity options (`holdemFacingBetIsTwoSidedAndRecencyPriced` and `holdemCashAdaptationParityIsPriced`), decided by the engine's own `HorseLogic.decide` where each option applies (both telemetry off and telemetry on), each cost at most 4 times the same decisions with the option off, measured in alternating rounds on the same machine (`src/testing/relativeCost.ts`).
