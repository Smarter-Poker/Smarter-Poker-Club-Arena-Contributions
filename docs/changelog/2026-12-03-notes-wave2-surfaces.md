# Player Notes Outside The Table: A Door To The Library, A Note From A Hand, And A Notes Filter In Find A Player

2026-12-03

## What Was Built

### The Notes Library opens from the main menu and from your own profile

Until today the viewer's Notes Library opened from the table menu and from the
player's own seat. A player in the lobby or on any other page could not read
their notes back.

- **Main menu** (`src/components/navigation/HamburgerMenu.tsx`): a Player
  Notes row under the profile card (and under Verify Your Phone Number when
  that is showing), above the arena context. It is the drawer's own `navItem`
  row, the one Table Studio and the Device Check use, with the same label,
  description and arrow. It is rendered only for a signed-in player. The tap
  calls `openLibrary()` and closes the drawer, as Table Studio and the Device
  Check do, because the drawer keeps a focus trap. The menu's destinations
  list (`src/config/clubArenaNavigation.ts`) holds routes only, and every
  entry in it is checked against a route in `App.tsx`; the library is a
  dialog, so the row sits with the drawer's other dialog doors and not in
  that list. No hamburger artwork or trigger was touched.
- **Profile page** (`src/pages/ProfilePage.tsx`, the player's own page): a
  Player Notes door at the end of the Player Workspaces row, in the same row
  dress as its neighbours.

Neither surface mounts a dialog: both ask `usePlayerNoteDialogStore`, and the
one host in `App.tsx` renders the library.

The profile sheet opened from the table (`ClubProfileModal`) was not given a
door: it is mounted by the table and by the hero hub, which already has one,
and those files belong to another change in flight.

### Note This Player, from a hand

`src/components/handdetail/HandNotePlayers.tsx` is a Take A Note section: one
row per opponent in the hand, with the opponent's position and name and one
key. The key reads Note This Player, or Add To Note when the viewer already
holds a note on that player (the row then also wears the post-it). It opens
the one app-level editor through `usePlayerNoteDialogStore.open` with
`prefill` set; the editor seeds a new note with that line and appends it on a
new line to an existing note, and writes nothing until Save.

It is drawn:

- at the foot of the hand rundown (`HandDetailView`), so every surface that
  draws the rundown has it: the Detail tab of Previous Hand, the Hand History
  page and panel, the replay page, the Bad Beat hand detail and the club Hand
  Review page;
- on the Summary tab of Previous Hand (`HandDetailModal`), after the showdown.
  Each tab has the section once.

The last-hand card on the table (`PreviousHandCard`) is a single icon button
whose tap opens Previous Hand. It was left as it is: the note action is on
the surface it opens.

It is a section of its own, not a button on each action row, because the
rundown's action rows are shorter than a 44 pixel tap target and the showdown
rows clip their name cell; the 2026-12-02 tap-to-open study measured both.

Never offered:

- on a hand from an anonymous table, by the caller's flag or the model's own
  (`model.anonymousTable`), and never beside a row that carries a seat name;
- for the viewer's own seat. The viewer is the signed-in player from the user
  store, not the hand view's `currentUserId`, which on a shared replay is the
  sender;
- to a signed-out reader.

The line (`src/lib/handNotePrefill.ts`) is built from the hand record only:
date, game and blinds, hand number, the opponent's position, their own
decisions by street, the cards they tabled with the hand they made, and what
they won or lost. Example:

```
Nov 27, 2026, NLH 1/2, Hand #48213. SB: PreFlop Called, Flop Checked, Called. Showed Kc Jc, Pair. Lost 60.00.
```

It is capped at 160 characters. When the full line is longer the action list
is shortened first (the last action on each street, then the last action of
the hand). Cards print as rank and suit letter. The hand view holds no share
link, so the hand number is what identifies the hand.

### Find A Player: a My Notes filter

`src/components/modals/FindPlayerModal.tsx` has a fourth rail in its Filters,
My Notes, built from the same `WordFilter` as Network, Status and Sort. Its
options are Any Player, Players I Have Noted, and one option per note colour
the viewer currently uses (Red Notes, Green Notes and so on). It narrows the
results on screen. `src/hooks/useNoteFilter.ts` reads the viewer's one shared
note feed (`usePlayerNoteMarkers`), so the filter adds no query and asks
nothing per row. The rail is absent for a signed-out viewer and for a viewer
with no notes, and a chosen colour whose last note is deleted falls back to
Any Player. The choice is not remembered between visits.

The filter is applied in the browser to the results already loaded, because
the search itself is a server call that knows nothing about the viewer's
notes. When every loaded result is hidden the list says so, and Load More
stays available. The Found count in the header and the Directory line remain
the search's own totals.

## Not Built: The Lobby's Table List

The lobby's list of tables cannot be narrowed to "a noted player is seated"
without a new database read, so no filter was added there.

The list's rows (`LobbyEntry` in `src/components/lobby/lobbyEntries.ts`) carry
player counts, not player ids. The only seat read the lobby makes for other
players is in the game drawer (`GameLobbyPanel`), for the one table that is
open, and that drawer already marks noted seats and waiting-list rows.
`ClubHomePage` reads `table_seats` for the viewer's own seats only.

What it would take: one read of `table_seats` (`table_id, user_id`, open
seats) for the viewer's noted player ids, or for the listed table ids, with
tournament seats through the same table, and with anonymous tables and
Lightning pools left out so the filter cannot be used to find out who is
seated at them. That is a new query on the lobby's hot path and is left for a
decision.

## Rendered At Phone Width

Each surface was rendered from the real components in Chrome at 393 pixels,
inside the #SmarterDesign skin provider and the toast provider, with the
database stubbed: the open menu, the profile page's workspaces row, both tabs
of Previous Hand, the editor opened from a hand for a new note and for an
existing one, an anonymous hand, and Find A Player with the filter at each
setting and with no notes. Measured: both note keys are 164 by 44 pixels and
line up on the right edge; the My Notes words are 44 pixels tall; a 25
character name is cut with an ellipsis and does not move the key; nothing
scrolls sideways; one read of the viewer's notes and one search served every
filter change.

## Tests

- `tests/components/notes-library-doors-outside-the-table.test.tsx` (new):
  renders the real drawer; Player Notes opens the library through the store
  and closes the drawer, wears the Table Studio row, and is absent signed
  out; pins the profile page's wiring.
- `tests/components/profilePageIsPinned.test.tsx`: each signed-in pin gained
  the one Player Notes control line; a new case clicks the door.
- `tests/components/note-this-player-from-a-hand.test.tsx` (new): the section
  in the rundown and on both tabs of Previous Hand, the target and line that
  reach the store, Add To Note, the viewer rule, signed out, anonymous by
  flag and by model, seat-named rows, no nested control, and the line's
  content, omissions and length cap.
- `tests/components/anonymous-table-hand-review.test.tsx`: an anonymous hand
  shows no note door, with the names and markers it already checked.
- `tests/components/FindPlayerLocator.test.tsx`: the My Notes rail's options,
  narrowing to noted and to a colour and back with no new search, the empty
  message, the viewer's own result, the fallback when a colour goes, and no
  rail signed out or with no notes.

## Follow-Up: The Lobby's "Players I Have Noted" Filter

The lobby's table list could not be filtered by noted players because its rows
carry player counts, not seated player ids. It now can:

- **One read, only while the filter is on**: open seats in `table_seats` for the
  viewer's noted opponent ids (from the shared note feed), in requests of at
  most 150 ids, re-read only when the filter is switched on, the asked-for ids
  grow, or the lobby re-reads its own board. No timer, nothing per row.
  Production grants `authenticated` SELECT on every column it names, and row
  security returns a seat only where the viewer may read its table.
- **Never at an anonymous table or a Lightning pool**: a seat counts only when
  its own table row says `is_anonymous` is exactly false, and a lobby entry
  matches only when it carries no Anonymous rule, says `is_anonymous: false`
  and is not running or switching Lightning.
- **A failed read is not "nobody is seated"**: the filter switches itself off,
  the lobby shows every game, and the player is told once.
- The Filters sheet carries a "My Notes" section (Players I Have Noted, and one
  chip per note colour the viewer uses), hidden signed out or with no notes,
  and cleared by Clear All and on a club change.
- Tests: `tests/components/lobby-noted-players-filter.test.tsx`.

Known gap: on a phone the lobby renders its game cards, which do not carry the
row's name cell, so the small post-its beside a matching game appear on the
table layout only. The filter itself narrows the cards on every layout.

The opponent menu's first-use hint (`useHasAnyPlayerNote`) now answers from the
shared note feed instead of its own read on every menu open.
