# The Notes Library Has A Door For Everyone, And Its Cards Open (2026-12-03)

## What Was Reported

Dan: taking a note on a player, seeing it later, and seeing the sticky note on
the players you have notes on "is not working or functional". He asked for the
whole path to be audited and fixed.

## What Was Read From Production (2026-12-03, 19:30 to 19:45 UTC)

- `player_notes` schema, policies and grants: owner-only RLS for all four
  verbs, table-level grants for `authenticated`, a full unique index on
  `(user_id, target_user_id)` (so the editor's upsert is sound), both foreign
  keys satisfied for every profile, horses included, `last_seen_at` present.
- 24 hours of API traffic on the table: every request answered 200, 201 or 204. No refused read, no refused write.
- `client_error_events`, six days: no error from any notes surface.
- 18 notes held by 7 players; the newest written that morning. The table
  stamped `last_seen_at` for a seated player's noted opponent minutes before
  the audit, which only happens when the seat matched a note, so the post-it
  was being painted for that player.
- The deployed build was current main, which carries the 2026-12-02 repairs
  (the post-it no longer under the name plate, the live feed that recovers).

So saving, loading and the seat post-it work on the live build. What the audit
did find is below.

## The Defects

1. **Nobody watching a table could read their notes back.** The Notes Library
   had one door: the hero hub, which opens from the player's own seat. A
   player who was not seated (watching, or between tables) had no way to open
   the library at all. Dan's own account, which watches tables, shows this:
   it read its noted players on every table open and never once reached an
   editor or the library.
2. **A library card could be deleted but not opened.** The library listed
   every note and offered only Delete. To change a note the player had to
   find that opponent seated at a table again.
3. **A deleted note could come back as a ghost post-it.** The table stamps
   `last_seen_at` on the note's row. That update's realtime echo could arrive
   after the player deleted the note on the same device, and the feed painted
   the post-it back until a reload.
4. **Another device's edit left a stale preview.** The opponent menu's note
   preview reads a per-device cache that the live feed never cleared.
5. **Save did nothing, silently, with no readable session.** The editor
   returned without a word when the signed-in user could not be read.

## The Fixes

1. `usePlayerNoteDialogStore` gains `openLibrary` / `closeLibrary`, and the one
   app-level host (`PlayerNoteDialogHost`) renders the existing notes dialog in
   library mode for it. The table menu carries **Player Notes** (TableMenu
   `onPlayerNotes`, wired in `TableTabBar`), so the library opens for a seated
   player and a watcher alike. The hero hub's door is unchanged.
2. Each library card has **Edit** beside Delete. It opens that note in the
   same editor, above the library; the library reads again when the note is
   saved, cleared or re-coloured, and closing the note leaves the library open.
3. The feed ignores a realtime row for an opponent whose note was deleted on
   this device in the last 15 seconds (`NOTE_DELETE_ECHO_MS`). Saving a note
   on them again from this device lifts that at once.
4. `PlayerNotesService.invalidate(userId, targetId)`, called by the feed when
   a row arrives, drops the one cached note that changed.
5. Save says "Sign In To Save Notes. Your Draft Is Still Here." instead of
   doing nothing.

## Verified

- Real browser (Chrome, 390 by 844 and 1280 by 800), the built bundle with the
  database answered by a stub: library opens from the store, Edit opens the
  note with its text, Save writes and closes the editor, the library shows the
  new text without being reopened, Escape closes the note first and the
  library second, no console error.
- `tests/components/notes-library-door.test.tsx` (host, menu, card, refresh)
  and a new case in `tests/unit/usePlayerNoteMarkers.test.tsx` (the echo).

## The Post-It Is Never Dimmed With Its Seat

Dan, 2026-12-03: "THE POST IT NOTE SHOULD ALWAYS APPEAR ON ANY VILLAIN THE HERO
IS PLAYING AGAINST IF THEY ARE AT THE SAME TABLE."

Measured on the real `SeatSlot` in Chrome: the post-it was never covered, but
it dimmed with its seat. A folded seat is painted at 0.75 and its avatar wrap
at 0.65 and grey, so the marker inside both reached the screen at about half
strength and grey; an away or sitting-out seat at 0.55. At a table where most
seats have folded, that is most of the noted opponents.

An ancestor's opacity cannot be undone by a child. On a seat that carries the
marker, `SeatSlot.css` now applies the same dimming to the leaves (the way the
phone bust rules already do for WebKit) and leaves the marker out. Every other
paint on the seat keeps exactly the strength it had; the fold gesture animates
transform only and is untouched; no portrait, plate or card changes size.

`tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts` gains twelve
cases (folded, away, sitting out; bust art and circle; phone and desktop): the
marker reaches the screen at opacity 1 with no ancestor filter, and every
other paint measures the same as on the same seat without a note.

## The Dialog In #SmarterDesign

Dan, 2026-12-03: "REMOVE THE LARGE BULK FRAME AND USE THE #SMARTERDESIGN."

The app already wears the #SmarterDesign console skin, so the live dialog is
the thin chrome case (the first screenshots sent to Dan were rendered without
the skin provider and showed the painted master, which is not what players
see). Rendering it with the skin showed three things left behind:

- **The colour labels had lost their colour in production.** The skin dresses
  every pressed toggle as a chrome key with an `!important` background, which
  painted over each swatch: seven identical dark keys. Each swatch now keeps
  its colour inside the chrome rim, square and 44px.
- Edit, Delete and Close were bare words on flat boxes. They are chrome keys.

All of it is scoped to the skin in `PlayerNotesPanel.module.css`.
