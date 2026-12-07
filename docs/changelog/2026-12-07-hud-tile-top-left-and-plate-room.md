# 2026-12-07: the HUD tile moves top left and matches the table buttons; the seat plates get room

Dan, on the live HUD: "the stats and numbers under the avatars are kinda clipped, can you fix that? also move
the HUD ON OFF BUTTON TO THE TOP. (OPPOSITE LOCATION OF THE CHAT BUTTON) AND MAKE IT THE SAME SIZE, COLORS ETC
AS THE OTHER BUTTONS ON THIS PAGE (LOBBY, MESSAGE, PREVIOUS HAND AND TIME BANK)".

## The tile
- One painted chrome tile, `hud-key-{on,off,vip,live}-{black,blue}-v1.webp` in `public/assets/club-buttons/`,
  painted on the time bank's own 256px frame (`scripts/art/hud-key-tiles.py`), in the player's chosen button
  skin (`useHudKeyArt`, same `blue_buttons_enabled` switch as every table button), drawn at the hamburger size
  with the time bank's measured frame normalisation, so its painted frame is the size of chat, previous hand
  and time bank.
- Top left, at the chat tile's height and edge on phones (`--table-chat-top`, `--table-chat-edge`); it steps
  down one tile while a cash table's seat-change tile or a Lightning table's leave tile holds that corner.
- One tap switches the seat numbers on or off (it is also the streamer's hide; the separate Hide HUD key is
  gone). While the viewer is live on Smarter.Poker it reads LIVE and a tap explains why. A locked viewer's
  tile reads VIP and opens the same panel as before. Choose Plate Stats and the help page moved into My Stats,
  one tap from any opponent's sheet.
- The first-time line and the trial count stand in the clear lower right corner (above the chat tile on wide
  tables); beside or under the new tile they overlapped a full ring's top-left chair.

## The plates
- 1px more room above the digits (they stood flush against the name plate), 3px inside each rim (was 1px)
  and a 3px gap between the two numbers (was 2px). Measured in `tests/harness/player-hud`: a little more
  than this stood 19 plates down over a full-ring hand on a 375x812 phone; this stands none down.
- A strip kept on screen now keeps 4px from the phone's edge (was 2px): a side chair's strip read as cut off
  by the edge.

Verified: the render harness at every view (no overlap, no plate standing down at 375x812 or 360x740 full
ring, portraits unchanged), tsc, and 42 HUD test files.
