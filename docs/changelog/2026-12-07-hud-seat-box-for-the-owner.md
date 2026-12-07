# The Smarter HUD seat box, on the owner's account only (2026-12-07)

## What Dan asked for

> "what if, instead of doing it like this, when a player has the 'HUD ON' IT REPLACES THE AVATAR, WITH A BOX
> ABOVE THE NAME AND TOTALS ... WITH THE NEW BOX BEING THE HUD AND LISTING ALL CRITICAL INFO AND DATA, INSTEAD OF
> JUST 2 DATA POINTS"

He reviewed the mockup (design canvas "Smarter HUD Seat Box Mockup"), asked for the portrait to come out of the
box, for every number to sit in a fixed cell ("numbers should never ever appear outside the box/frame"), and for
taller boxes with larger type ("height only, not width"). Then: "publish this, but again, only turn it on for me
until I approve it for others to use".

## What shipped

- `src/services/playerHud/hudSeatBox.ts`: `HUD_SEAT_BOX_VIEWERS` holds one user id, the owner's playing account
  (kingfish, the only account on the HUD beta list). Approving it for others is adding ids there or replacing
  the list with a wider rule. The player type (NIT, TAG, LAG, FISH, NEW) is named from the same bands that colour
  the numbers (`hudStatRanges.ts`); NEW under 100 hands.
- `src/components/hud/HudSeatBox.tsx` + `.css`: the box. Type and hand count on top, then up to six statistics
  (VPIP, PFR, 3-Bet, Aggression, Flop C-Bet, Went To Showdown) in a grid of fixed cells, each a name with its arrow
  over a whole number. Every size is a box unit (the box's width over 92), every cell clips, and the box clips its
  cells. Tapping it opens the player sheet.
- SeatSlot: for a seat with a box, `.seat--hud-box` hides the portrait art (`visibility: hidden`); the wrap keeps
  its size, so nothing about the seat's geometry changes (CLAUDE.md 10.7c). HUD off: no box, portrait back.
- Placement (HudSeatBox.tsx): the box stands on the name plate. Its width starts at the approved 92/74 of the
  plate and steps down (to 0.86 of the plate at the least) only as far as needed to clear the other seats' plates,
  the board, the pot, the corner tiles and the other boxes, sliding up to 16px sideways if that helps; the
  narrowest any seat needs is used by every box at the table so they read as a set. Action tags and the
  sitting-out, waiting and disconnected notices read in the box's top line while they show (they keep their own
  animations); face-down cards stand beside the box (or just above it, or in its top line on a crowded table);
  the blind badge hangs from the name plate; at a showdown the box steps aside for the shown cards.
- `useProtectedCardLayout.ts`: `.hud-box` joins the obstacles every phone wager, shown hand and dealer placement
  keeps clear of, and off the phone a wager and the dealer button slide clear of a box as a wager already slid
  clear of the post-it.
- Engine (`PlayerHudFormatBuilder.ts`): `PLAYER_HUD_PLATE_MAX` 4 -> 6, so a table read may ask for six plate
  statistics. The picker still sends at most four; only the box sends six. Until the engine carrying this is live,
  the engine refuses six and the client asks once for the default four; the owner's saved plate choice is never
  cleared by that refusal.

## Measured (tests/harness/player-hud/shoot.mjs, `HUD_BOX=1`)

Every box, through every betting state (tags none, some and all, the button at every chair): each name and
number at least half a pixel inside its cell, every cell inside the box, nothing cut short, and no box touching a
name plate, tag, bet, card, the button, the board, the pot, a corner tile, another box or a showing portrait.
All clean at 375x812 and 360x740 (6-max and 9-max), 390x844 and 375x667 (9-max), 9-max PLO5, 768x1024 and
1440x900. The
regular plates (every other viewer) measured unchanged, with portraits the same size with the HUD on.
