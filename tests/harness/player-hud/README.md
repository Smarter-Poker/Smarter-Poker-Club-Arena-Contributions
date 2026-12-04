# Smarter HUD render harness

Renders the real table (seat, board, pot, corner tiles, the same components and stylesheets the
`tests/e2e/support/portraitRailScene.tsx` fixture draws) with made-up players, inside the real
`PlayerHudProvider`, with the engine stood in by `fixtures.ts`. Nothing reaches a live service.

    HUD_FONT_DIR=/path/to/woff2 node tests/harness/player-hud/shoot.mjs /home/claude/hud-screens

It writes PNGs at 375x812 (six-max and full ring), 768x1024 and 1440x900 for: the table with the HUD
unavailable (the engine answers 404), the seat plates, the player sheet on each tab, the "?" panel,
My Stats, the locked key and the membership sheet it opens, and the trial key; plus the tightest phones
(375x667) and the busiest tables (jackpot banner, a watched table). After each table it measures every
plate against the cards, stacks, name plates, action tags, bet chips, dealer button, board, pot, corner
tiles and the HUD key, prints any overlap it finds, and confirms the portrait heights are the same with
and without the HUD.

- `HUD_VIEWS=375x812-9max,768x1024` renders only those views; `HUD_DEBUG=1` prints page errors.
- Browser: Playwright's chromium, or the Chrome at `CHROME_PATH` (default `/usr/bin/google-chrome`).
- Fonts: Roboto Condensed, Rajdhani and Inter must be installed, or passed as woff2 files through
  `HUD_FONT_DIR` (named as @fontsource names them, for example `roboto-condensed-latin-700-normal.woff2`).
  Without them the numerals render in a wider face and the plate widths are not the real ones.
- Nothing here is imported by the app or shipped.
