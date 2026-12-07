# server/src/services/playerHud/aPlayerHudCountNeverPassesItsBand.law.test.ts

No opponent count a client receives passes its band: on /hud/table and /hud/player every `hands` is at most 500 and every statistic `n` at most 200, for any profile size and every seat, by one formula with no per-seat input (PlayerHudSampleBands.ts); rates, tones and confidence still come from the full sample, the client mirrors both constants, and /hud/me returns the viewer's own true counts.
