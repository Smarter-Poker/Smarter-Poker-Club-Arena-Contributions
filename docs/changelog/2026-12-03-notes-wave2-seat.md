# Player notes, wave 2: the seat lane (2026-12-03)

Owner order, 2026-12-03: finish every item on the player-notes list. This is
the table-seat lane: the post-it on the felt and what a player can do with it
without opening the editor.

## What was wrong or missing

1. **The post-it was a picture.** The only way into a note at the table was
   the avatar menu, the note door and a full sheet over the felt.
2. **A note could not be read without opening the editor.**
3. **The note was not there at the decision.** When a noted opponent bet into
   the hero, the note was two taps and a sheet away.
4. **A noted player sitting down was silent.** The post-it appeared on a chair
   the viewer might not be looking at.
5. **The post-it was dimmed for most of every hand.** The acting-seat
   spotlight dims every other occupied seat (`.seat-wrapper--dim`: opacity
   0.78, brightness 0.85, saturation 0.9). The post-it lives inside the seat
   and dimmed with it, on exactly the opponents still in the hand.
6. **The post-it was painted under the cards on half the table.** Found while
   doing item 6 of the brief. The closed hand fans over one shoulder of the
   portrait (`seatCardSide`: left-half chairs fan left) and paints above the
   avatar wrap. The post-it stood on the lower-left shoulder of every chair,
   so on every left-fanning chair the card backs covered it for as long as
   that opponent held cards (measured: every `seat--cards-left` chair at 375,
   393, 430, 768, 844x390 and 1280 wide, six-max and full ring; between 481
   and 640 wide in portrait the fans swap shoulders and it was the
   right-fanning chairs instead).
7. **The browser spec could not see either defect.** It wrote a seat's markup
   by hand, with no hole cards and no dimmed wrapper.

## What changed

- `SeatSlot.tsx` / `SeatSlot.css`
  - The post-it carries a real button when the table gives it `onNoteOpen`:
    44 by 44, absolutely positioned over the glyph (no layout), named "Open
    Your Note On <name>", `aria-expanded` for its preview, a focus ring round
    the glyph. Pointer, mouse and key events stop at the button, so the tap
    never opens the player menu and Enter / Space never reach the table
    hotkeys on `window`. The 44px square is pinned by its inner edge 2px past
    the glyph and lies outward over felt: centred, it took nearly all of a
    34px full-ring phone portrait away from the avatar tap.
  - The post-it stands on the shoulder the cards are not on
    (`--sp-note-left` / `--sp-note-right` on `.seat--cards-left`, swapped
    again in the 481 to 640 portrait block). The status dot takes the other
    shoulder on a chair that carries a post-it.
  - The acting-seat dimming moves to the leaves on a seat that carries the
    post-it, the marker left out; the phone bust rule that already dimmed on
    the leaves now leaves the marker out too. A leaf with a filter of its own
    (the closed hand's shadow and glows, the grey away portrait) composes the
    scene filter after its own through `--sp-note-scene`.
- `src/components/table/notes/` (new)
  - `SeatNotePreview`: the card a tap on the post-it opens. Colour, tags, the
    first four lines, "Only You Can See Your Notes", an Edit Note key that
    opens the app-level editor through `usePlayerNoteDialogStore`. Toggled by
    the post-it; closes on its X, Escape, an outside tap, or Edit Note; no
    timer. Placed inside the table root, wholly above the action bar, and off
    the hero's seat and cards wherever a side is free. #SmarterDesign: the
    dialog's chrome case and chrome keys from the same painted slices.
  - `DecisionNoteStrip`: one line above the action buttons (opponent, first
    line of the note, the post-it in its colour) while the hero faces that
    opponent's bet. Out of the flow, `pointer-events: none`, 62px clear of
    each corner (HUD tiles, chat button), taken down while the raise panel is
    open. Nothing for a wordless note or a failed read.
  - `useNotedPlayerSatDown`: one toast per noted player per table session,
    through `useToast()`: "<Name> Sat Down. You Have A Note On This Player."
    Never the players already seated when the table opens, never the viewer,
    not in a Lightning pool (the hero is the one who moves there).
  - `seatNoteLogic`: the rules as plain functions. The engine's table state
    names no last aggressor, so `facedAggressorSeat` reads it: the seat whose
    latest action is bet / raise / all_in and whose chips in front equal the
    bet to match, only while the action is on the hero and the hero owes
    chips; nobody when two seats qualify.
  - `useSeatNoteText`, `useSeatNotePreview`, `SeatNoteGlyph`.
- `TablePage.tsx`: wires the three surfaces to the existing gated map
  (`notedPlayerIds`, empty at an anonymous table), so none exists there.

## How it was verified

- `tests/unit/seatNoteLogic.test.ts` (27), `tests/unit/seatNoteSurfaces.test.tsx`
  (20), `tests/unit/seatNoteMarkerMarkup.test.tsx` (20),
  `tests/unit/seatNoteStatesFixture.test.tsx` (21),
  `tests/the-post-it-marks-a-noted-opponent.law.test.ts` (updated in the same
  commit where it pinned the non-interactive marker).
- `tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts`, Chromium, 77
  passed and 1 fixme (below). It now seats three things:
  - the hand-written seats as before, plus the button and five dimmed states;
  - the markup the real `SeatSlot` renders for 16 states
    (`tests/e2e/support/seatNoteStates.fixture.json`, regenerated and held to
    the component by `seatNoteStatesFixture.test.tsx`), on four viewports, six-max
    and full ring, as they are and dimmed: never covered, full strength, on
    screen, and every other paint on the seat as strong and wearing the same
    filters as on the same seat without the post-it;
  - a live table of real components
    (`tests/e2e/support/thePostItSeat/scene.tsx`): the button's size, name,
    tappable share and that its box crosses no other control; real taps; the
    preview's placement, contents, dress, keyboard and dismissal; the strip's
    position against the buttons, hero plate, hero cards, hand-strength label
    and HUD at 320, 375, 393 and 1280 wide with two and six hole cards; the
    anonymous table; the sat-down toast.
- WebKit was not run here (no WebKit build on this machine).

## The post-it is never under a wager (follow-up, same day)

The gap first recorded here is closed. Off the portrait phone no wager solver
runs: a wager rests where the seat geometry puts it, and on a desktop full
ring the mid-side chairs (3 and 8) rest an all-in puck on the inboard shoulder
the post-it stands on (9 to 15 of its 25 sample points covered at 1024, 1280
and 1440 wide).

- `src/hooks/useProtectedCardLayout.ts`: on a portrait phone the solver's
  obstacle lists now include `.seat__note-marker`. Everywhere else a new step,
  `clearWagersOfNoteMarkers`, slides a wager (or the all-in group that carries
  it) clear of its own seat's post-it, recomputed from the inherited rest
  point on every pass. A wager that already clears the post-it, and every
  wager on a seat without one, is not touched; no portrait is.
- `src/lib/protectedWagerPlacement.ts`: `slideClearOfNoteMarker`, the shortest
  straight move that leaves 3px of air and lands on no plate, tag, badge,
  card, board, pot or other wager.
- The spec's `test.fixme` is replaced by cases that put every chair all in at
  1024, 1280 and 1440 wide, six-max and full ring, and the desktop live scene
  is all in too.

## Still not true

On a phone held sideways (844 by 390) the hero's own seat is drawn over chair
2, post-it included, with or without a wager. That is the landscape seat
layout, not the post-it or the wager, and it is not changed here.
