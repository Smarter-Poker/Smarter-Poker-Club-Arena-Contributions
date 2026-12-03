# Tap A Note Post-It To Open The Note, Last Played In The Editor, And The Flaky Row Height

2026-12-02

## What Was Built

### One note dialog for the whole app

`src/stores/usePlayerNoteDialogStore.ts` is a small store with no I/O:
`useOpenPlayerNote()` returns `open({ targetUserId, targetName, targetAvatar })`.
`src/components/common/PlayerNoteDialogHost.tsx` is mounted once in
`src/App.tsx`, beside `ConfirmHost`, and renders the existing
`PlayerNotesDialog` (the same dialog and single-note `PlayerNotesPanel` the
table opens) for whichever player was asked for. There is no second editor.
The dialog is loaded the first time a note opens, so the app's first load
carries no editor. It opens nothing for a signed-out visitor or for the
viewer's own id, and a note left open at sign-out closes.

`PlayerNotesDialog` gained two optional props: `targetAvatar` (passed to the
panel) and `aboveDialogs`. With `aboveDialogs` the overlay stacks at z-index
10200, above Find A Player (9999) and the tournament Watch dialog (9000), and
the dialog owns the keyboard: no key leaves it, Escape closes the note, and
Tab cycles inside it. That was needed because the hand review and the hand
history panel keep their own document-level focus traps and Escape handlers,
which pulled focus back on every Tab and closed themselves under the open
note. The table's own use of the dialog is unchanged.

### The tappable post-it

`PlayerNoteMarker` takes an optional `onOpen` and `playerName`;
`NotedPlayerMark` takes `opensNote`, `playerName` and `playerAvatar`; and
`useNoteMarkerOpener()` returns the `onOpen` for one player in a list. With
`onOpen` the post-it carries a real `<button type="button">` named
"Open Your Note On <name>" ("Open Your Note On This Player" with no name).
The glyph and its inline box are exactly as before: the button is laid over
the glyph, absolutely positioned and 44 by 44 pixels, and paints nothing. It
restates every longhand the dialog button chassis in
`src/styles/metallic-popups.css` sets, so no bevel or press shift draws over
the post-it. A tap stops at the button: click, pointer down, mouse down and
key down never reach the row. The marker element itself still takes no tap
(`pointer-events: none`). Without `onOpen` the post-it is the same image as
before. The table seat's post-it (`SeatSlot`) is untouched and stays
non-interactive.

### Last Played in the editor

The single-note read in `PlayerNotesPanel` now selects `last_seen_at`, and the
quiet date line becomes "Noted Nov 27, Updated Dec 1, Last Played Dec 2" once
the viewer has sat at a table with the player. With no `last_seen_at` the line
is unchanged and nothing is invented. The line already wraps at phone width
(`overflow-wrap: anywhere`). The select pin in
`tests/the-post-it-marks-a-noted-opponent.law.test.ts` moved in the same
commit and now also pins `formatLastPlayed(visibleNoteDates?.lastSeen)`.

## Which Surfaces Open The Note, And Why The Rest Do Not

Every surface was measured in a real browser before it was allowed the
button. The render spec now samples a 9 by 9 grid over each button's square
with `elementFromPoint`, checks that the square sits on the glyph, and lists
every other control the square overlaps. A surface is interactive only where
the whole 44 by 44 square takes the tap, nothing clips or covers it, and it
overlaps no other control, in Chromium and WebKit at 375 and 390 pixels.

Interactive:

- Public profile header (`src/pages/PublicProfilePage.tsx`).
- Operator Seated Players list (`src/components/club/TableOperationsPanel.tsx`).

Not interactive, because the row is itself a button or a link (a button may
not sit inside another, and the tap belongs to the row):

- Find A Player results and suggestions, Search, Friends (friend and request
  rows), Rivals cards, Leaderboard (podium, rows, tournament statistics).
- Tournament Entries and Ranking rows that are the Watch button.

Not interactive for another reason:

- Player Management card: a stretched row button lies under the whole card.
- Friend invite picker: it is a native modal dialog, so everything outside it,
  a note dialog included, is inert while it is open.
- Ranking's Watch This Player Live dialog: it keeps a capture-phase focus trap
  and Escape that would take the keyboard from a note opened over it.
- Name cells that end in an ellipsis clip the button with them. Measured
  effective squares: about 28 by 22 pixels on Entries, Ranking, Rewards
  (satellite, ladder and bounty), Unions and the profile friend list panel,
  and about 28 by 12 on My Players and the Hand Detail showdown rows. The
  Previous Hand summary reached 28 by 33 to 39. None reaches 44 by 44.
- Rows shorter than 44 pixels, where the square would overlap the next row's
  post-it: the lobby waiting list (24 pixel overlap), the tournament
  information panel ranking (14 to 15 pixels, and clipped as well) and the
  Hand Detail action rows (14 pixels, and clipped as well).
- The lobby seat map tiles: the square is wider than a tile and would cover
  the neighbouring seats.

The clip is the surfaces' own `overflow: hidden` for the ellipsis. Making
those surfaces tappable needs each name cell's clip changed (for example to
`overflow-x: clip` with the button anchored over the start of the name), with
a before and after layout proof of every row. That was not done here, because
the assignment forbade changing layout.

## The Flaky Row Height

"previous-hand-summary, short name, 375px: row height unchanged" failed in
WebKit (`webkit-footer`, iPhone 13 profile) 4 times in 40 runs of the Hand
Summary case, each time by exactly 69.59 pixels.

The cause was in the spec's measurement, not in the marker. The Previous Hand
summary rows (`.hdm-sd` in `src/components/table/HandDetailModal.css`) are
`content-visibility: auto` with `contain-intrinsic-size: 0 54px`. A row the
browser has not rendered yet measures as its 54 pixel placeholder instead of
its real height. The spec scrolled the first row into view and waited two
animation frames before reading, and in WebKit the short-name row, near the
viewport edge at 375 pixels, was sometimes still skipped when it was read in
one of the two passes. The 69.59 pixel difference is the real row height less
the placeholder.

The fix, in `tests/e2e/css/note-markers-fit-their-rows.spec.ts`: the read
brings the measured rows on screen and waits frame by frame, up to 120 tries,
until no measured cell is skipped by content-visibility
(`checkVisibility({ contentVisibilityAuto: true })` false while a plain
`checkVisibility()` is true), scrolling a still-skipped row to the nearest
edge. A row that never renders fails with "a measured row was never
rendered" instead of a height difference. No tolerance was changed.

The first test of a family in a worker bundles that family's real components;
the Hand Detail family took 26.6 seconds on a two-core WebKit run, so the
spec's timeout is 60 seconds.

## CI

`tests/e2e/css/note-markers-fit-their-rows.spec.ts` runs in the CSS Beat
command in `.github/workflows/ci.yml`, right after
`the-post-it-is-never-under-the-plate.spec.ts`, and `note-markers-fit-their-rows`
is in the `webkit-footer` project's `testMatch` in `playwright.config.ts`. The
CSS Beat count in `tests/unit/browserDeliveryParallel.test.ts` is 31 and the
`css-beats-e2e` fingerprint in `tests/unit/requiredCiRunnerRecovery.test.ts`
was updated to what the job now computes.
