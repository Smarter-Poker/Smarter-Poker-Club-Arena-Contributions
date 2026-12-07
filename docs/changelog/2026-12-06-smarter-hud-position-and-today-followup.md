# Smarter HUD wave 3 lane D follow-up: one band, true counts on My Stats (2026-12-06)

- By Position and Today are now built from full counts (`PlayerHudPositionTodayBuilder.ts` lost its own cap
  constants). The shared sample bands are applied where every other opponent count is: the send point of
  `/hud/table` and `/hud/player` (`PlayerHudSampleBands.ts`, new `playerHudShownRate`, `playerHudShownPositionRow`,
  `playerHudShownToday`). `/hud/me` sends the viewer his own true counts, as for the rest of his packet.
- `aPlayerHudCountNeverPassesItsBand.law.test.ts` now feeds By Position and Today at every profile size: banded for
  every seat on the opponent routes, true on `/hud/me`.
- My Stats (`HudMyStats.tsx`) gains the "Today And Position" view with true counts (`own`, the split Lane C made in
  `HudStatBoard`); the opponent sheet keeps "500+" / "200+" through `hudSampleBands.ts`.
- `HudPositionToday.css` sizes every font as `calc(N * var(--hud-px))`; the text-size test in
  `tests/unit/playerHudWave3PlayerUx.test.tsx` now scans every `src/components/hud/*.css`.
