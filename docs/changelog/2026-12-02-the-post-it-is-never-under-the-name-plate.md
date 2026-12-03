# The Post-It Is Never Under The Name Plate (2026-12-02)

## What Was Reported

A player (WooWoo) told Dan: "I'll create a note it'll show it on that player
while that game is running, but I never see it again after the game ends and I
see the same player."

## What Was Read From Production

- The notes were stored. All of his rows were in `player_notes` with their
  text, and RLS returned them to his own session.
- The notes were loaded. The edge logs show his phone asking for his noted
  players (`select=target_user_id,color_label`) on table open, authenticated as
  him, and receiving every row (`content-range: 0-7/*` for eight notes).
- The marker is keyed to the opponent's account id
  (`notedPlayerIds.has(displayPlayer.id)` in `TablePage.tsx`), and the engine
  publishes the same id for a player at every table.

So nothing was lost and nothing was mis-keyed.

## The Defect

The marker was painted where the name plate paints over it.

`.seat__note-marker` lives inside `.seat__avatar-wrap` (z-index 2) and sat at
`bottom: 1px`. `.seat__info`, the name plate, is z-index 3 and overlaps the
bottom of the wrap by `--sp-wrap-overlap`. The marker's lower edge was
therefore always inside the strip the plate covers:

- on most seats the plate cut the bottom third of the 16px marker;
- on the six-max top chair of a phone, where the overlap is a quarter of the
  avatar (`--sp-six-cap-overlap`, added with the November phone portrait
  work), the plate covered the marker completely.

Measured in Chromium with the table's real stylesheets and layout code, before
the fix: iPhone 14 six-max, 0 to 2 of 5 markers fully painted; iPhone Pro Max
six-max, 0 of 5; desktop six-max, 1 of 5. After: 104 of 104 across four
viewports, both table sizes and both avatar styles.

## Why It Broke

The marker shipped on 2026-11-04 positioned with a literal (`bottom: 1px`)
against a box whose bottom strip belongs to another element. The plate's
overlap is a token that later work retuned per breakpoint and per chair. Each
of those changes was correct for the plate and the portrait, and none of them
could see the marker: the only guard was a source-level law that checked the
marker exists, and a browser spec that checked which chair it belongs to, not
whether it can be seen.

## The Fix

`bottom: calc(var(--sp-wrap-overlap, 6px) + 1px)`. The marker stands on the
same token the plate overlaps by, so its floor is the plate's top edge at
every seat, breakpoint and table size. One declaration; no portrait, plate or
card size changes.

## Hardening

- `tests/the-post-it-marks-a-noted-opponent.law.test.ts` pins the token-based
  floor and refuses a literal `bottom`.
- `tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts` (CSS Beat E2E)
  renders the table in a real browser on three phones and a desktop, six-max
  and full ring, bust art and circle, and requires every opponent's marker to
  be the topmost paint across its whole box and to sit above its own plate.
  Any future change to the overlap, the plate or the portrait that hides the
  marker fails this spec.

## Also Found, Not Changed Here

All of the reporting player's notes are on Horses, and Horses share avatars:
each one he noted wears a picture that 6 to 36 other accounts also wear. In
the 4,810 hands he played after his first note, 860 included a player he had
noted and 1,499 included a different, un-noted account wearing a noted
player's avatar. The marker is correctly absent on those. Whether Horses
should share portraits is a Horse-lane product question, not a notes defect.
