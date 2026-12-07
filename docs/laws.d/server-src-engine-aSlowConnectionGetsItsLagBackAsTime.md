# server/src/engine/aSlowConnectionGetsItsLagBackAsTime.law.test.ts

A slow connection gets its lag back as time: the seat's server-measured one-way delay (median of the last three PING round trips the server itself timed, halved, under 300 ms ignored, capped at 5 s, stale after 120 s) is added to the clock it is shown and twice that delay to the enforcement grace, on the turn arm and on both refused-action restore paths; a new turn starts from zero; the rule never reads seat identity, so a horse (no socket, no samples) gets exactly what a human on a perfect connection gets.
