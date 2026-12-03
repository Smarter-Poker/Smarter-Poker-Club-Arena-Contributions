# Opponent Menu Note Features

Date: 2026-12-02

Six additions to private player notes, in the opponent menu a player opens by tapping a seat
(`src/components/table/ThrowableSelector.tsx`) and in the note editor and Notes Library
(`src/components/gameplay/PlayerNotesPanel.tsx`). No database change, no migration, and no edit to
`TablePage.tsx`, `SeatSlot`, `usePlayerNoteMarkers` or `PlayerNotesService.ts`.

## 1. Note Text Preview In The Opponent Menu

When the viewer already holds a note on the tapped opponent, the menu prints the note's text under
the note door, clamped to two lines with an ellipsis (`.throwable-selector__note-text`). The colour
and tags stay where they were, on the door. The text comes from the same `playerNotesService.getNote`
read the colour and tags already used. A read that fails clears the preview, so the menu never shows
a stale or default one. A colour only note prints no text line.

The preview is fresh after an edit or a delete because the editor's save and the service's delete
both clear the service cache, the menu reads again each time it opens, and the read reruns when the
table's own `hasNote` for that seat changes while the menu is open.

The older comment in the menu said the text never prints there. That was a choice made on
2026-11-04, replaced by this request. The menu is the viewer's own and the row is owner only under
RLS, so nobody else sees it.

## 2. One Tap Colour Tag

A "Color Tag" row in the menu: six colour swatches and a "Clear" word. One tap tags the opponent
without opening the editor. The writer is a new file, `src/services/playerNoteQuickTag.ts`:

- no note yet: a colour inserts a row with empty text, no tags and that colour. "None" writes nothing.
- a note exists: the update payload is `color_label` and `updated_at` only. The text and tags are
  never sent, so a tap cannot overwrite what was typed in the editor.
- "None" on a note with no text and no tags deletes the row, because a blank note must not exist
  (the same rule as "A BLANK SAVE IS A CLEAR" in the editor). Otherwise the colour is set to none.
- the read that decides between those is checked. A failed read throws and nothing is written.
- after the database confirms, the service cache is cleared and `playerNotesService.notifyChanged`
  is called, so the seat post it repaints at once.

The row is disabled for the whole round trip (a ref as well as state, so two taps in one commit
cannot both pass). On failure a toast goes through the Toast layer ("Could Not Tag This Player.
Please Try Again.") and the previous colour, preview and marker stay as they were. Each swatch has
an accessible name ("Tag This Player Red") and a 44px tall tap cell. Six cells share the console's
glass, about 46px wide each at a 375px viewport. "Clear" sits on the title line because seven 44px
cells do not fit in the 277px between the rails at that width. "Clear" is disabled when the player
has no note.

`updated_at` is written with the colour so "Recently Updated" in the library and the editor's
"Updated" date reflect the change.

## 3. Note Date In The Editor

The single note editor prints a quiet line when a note exists: "Noted Nov 27", or "Noted Nov 27,
Updated Dec 1" when the last change was on a different local day. The year appears only when it is
not the current year. `created_at` and `updated_at` are loaded by the editor's existing one row
read. The formatting lives in `src/utils/playerNoteDates.ts` (`formatNoteDate`, `formatNotedLine`),
which prints nothing when there is no readable creation date.

## 4. Privacy Line

"Only You Can See Your Notes" prints in the editor (it replaces "Private Notes. Only You Can See
These.") and at the top of the Notes Library.

## 5. First Use Hint

"Tap Add Note To Keep A Private Read On This Player", with a "Got It" word, prints in the opponent
menu for a viewer who has no notes. It prints only when a read of the viewer's notes came back
empty (`src/hooks/useHasAnyPlayerNote.ts`, one narrow `getNotedTargets` read). An unread or failed
answer shows no hint. The dismissal is stored with `usePlayerPreference` under
`playerNotes.addNoteHintDismissed`, the same per player mechanism the library search uses, not raw
browser storage. It is set by "Got It", by saving any note in the editor, by a one tap colour tag,
and when the menu finds the viewer already holds a note, so the hint does not return even if every
note is later deleted. Once dismissed, the menu skips the read.

## 6. Notes Library: Name And Order

Each library card leads with the opponent's current table name (already the prominent silver line,
and already searchable). A "Sort" row offers "Recently Updated" (the existing order) and
"Name (A To Z)". The choice is stored with `usePlayerPreference` under `playerNotes.librarySort`.
The search no longer throws on a note whose text is null.

"Recently Played Against" was not built. There is no client readable record of when the viewer
last played a hand with a given opponent. `ca_hand_player_idx` is too large to query from the
client and this change adds no SQL. `table_seats` (what friend suggestions read) holds only current
and recent seats and shows who sat at the same table id, not that two players were there at the
same time, so an order built on it would be a guess presented as a fact. It needs a small server
function first.

## Tests

- `tests/unit/playerNoteQuickTag.test.ts`: create, colour only update (payload keys asserted),
  none keeps a row with tags, none deletes a blank row, none with no note is a no op, failed read
  and refused write announce nothing, `notifyChanged` arguments.
- `tests/unit/opponentMenuNoteFeatures.test.tsx`: text preview shows with colour and tags, the two
  line clamp is in the stylesheet, nothing prints on a failed read, refresh on reopen and on
  delete; colour controls named, one tap creates and disables the row in flight, colour change
  keeps text and tags, clear removes the note from the menu, failure toasts and keeps the previous
  state, 44px cells; hint shows once, stays dismissed, never shows with notes or on a failed read,
  and is retired by a save or a one tap tag.
- `tests/unit/playerNoteDatesPrivacyAndLibrarySort.test.tsx`: date line formats, the editor loads
  the dates in its one read, privacy line in both modes, library name, both sorts, the remembered
  sort, search by name.
- `tests/the-post-it-marks-a-noted-opponent.law.test.ts`: four new source pins for the above. No
  existing pin was changed.

## Rendered Check

The menu (with and without a note), the editor and the library were rendered in headless Chromium
at a 375px viewport with the console skill's harness, real fonts and real global styles. Measured:
no element of any of the four surfaces extends past the viewport, the six colour cells are 46 by
44px, "Clear" and "Got It" are 44 by 44px, and the note text is 34px tall (two 17px lines) against
69px of content, so the clamp is in effect.

## Not Verified

Nothing was checked against the production database or on a physical phone. The one tap write was
exercised against a mocked client only, so the insert has not been run against the real unique
index and RLS policy.
