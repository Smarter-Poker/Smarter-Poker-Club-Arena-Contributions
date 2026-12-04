# Player Notes, Wave 2: One Writer, A Library That Scales, And An Editor That Listens (2026-12-03)

Owner order, 2026-12-03: finish and fully build, wire and test every item on
the player-notes list. This is the PANEL lane: the editor, the Notes Library,
the notes service and the opponent menu.

## One Writer

Three code paths wrote a note, each with its own rules: the editor's own
upsert, the opponent menu's colour tag, and an older `saveNote` in the
service (find, then update or insert; default colour blue while the editor's
default was none).

Every write now goes through `playerNotesService`
(`src/services/PlayerNotesService.ts`, "THE ONE WRITER"):

| Method           | Who Calls It                                  |
| ---------------- | --------------------------------------------- |
| `saveNote`       | The editor's Save, and an import              |
| `setNoteColor`   | The one-tap colour tag (`playerNoteQuickTag`) |
| `appendNoteLine` | A one-tap read (`notes/playerNoteQuickReads`) |
| `clearNote`      | A save that left nothing to keep              |
| `deleteNote`     | The library's Delete                          |

One set of rules:

- a note with no text, no tags and no colour is removed, never stored;
- a read that decides what to write is checked: a failed read throws, it is
  never "no note yet";
- text is capped at 2,000 characters and the colour must be one of the seven
  labels, refused before anything is sent; the default colour is `none`, for
  a write and now for a read too (a missing note used to read as blue);
- `updated_at` moves only when something the note holds changed: a save
  identical to what is stored sends nothing, so the note's history (below)
  gains no empty entry;
- the cache is replaced and subscribers are told only after the database has
  confirmed, and never on a failure;
- no retry: a write that failed is reported to the caller once, with the step
  that failed (`playerNoteFailureStage`).

`tests/unit/playerNotesOneWriter.test.ts` reads `src/` and refuses a second
file that inserts, updates, upserts or deletes `player_notes`. The one other
statement on the table is the "last played" stamp
(`src/services/playerNoteLastSeen.ts`), which writes one column that is not
part of what a note says.

## A Selected Tag Reads As Selected

Report: under the #SmarterDesign skin a selected tag differed from an
unselected one only by a thin blue rim.

Cause, read in a browser: the skin lights a pressed key with a cobalt gradient
whose three stops are custom properties (`--sd-cobalt-top`, `-mid`, `-deep`).
The skin sheet does not declare them. They live in
`src/styles/design-tokens.css`, which no module imports: it reaches the app
through a preload link in `index.html`. In a document without that sheet the
whole `background` declaration is invalid, the fill falls away, and only the
lit rim (which the skin does declare) is left. The app's own bundle carries
the tokens (checked in a full `vite build`: `--sd-cobalt-top: #087cfa` is in
the index stylesheet), so players saw the fill; a render harness built from a
component and its providers did not, and that is where the report came from.

Fix in this lane: the notes dialog and the opponent menu state the lit fill
themselves, with the same tokens and the token values as their fallbacks, so
a pressed key is lit in every document. Verified in Chrome with the three
tokens knocked out. The same fallbacks belong in the skin sheet itself
(`src/components/console/SpadeConsole.css`), which is outside this lane; the
exact edit is in the hand-back.

## One-Tap Reads In The Opponent Menu

Under the colour tag: Three Bets Light, Calls Down Light, Folds To Pressure,
Bluffs Rivers, Slow Plays Big Hands, Overvalues Top Pair. One tap adds a dated
line to the note ("Dec 3: Folds To Pressure") through the one writer, creating
the note when none exists, never touching the tags or the colour.

- A read that is already the note's last line today is lit, and tapping it
  writes nothing.
- The row shares the colour tag's latch: both rows are disabled for the round
  trip and a second tap cannot race the first.
- A failure toasts once through the Toast layer and changes nothing; a full
  note says "This Note Is Full. Open It To Make Room."
- The seat post-it appears from the service's own announcement.
- Six 44px keys, two to a line, whole at 375px, in the colour tag row's dress.
- Not offered at an anonymous table: the row sits behind the same gate as the
  colour tag (the menu is handed no note door there).

The menu's note preview keeps a note's lines as lines.

## Voice To Text

A microphone key under the note field, where the browser has speech
recognition (`window.SpeechRecognition || window.webkitSpeechRecognition`).
Where it has none the key is not rendered at all.

- A dictated phrase is inserted at the caret (the end, until the field is
  touched), with a space where the text would otherwise run together. It is
  always an insertion: nothing typed is replaced, a selection included.
- Nothing is saved until Save.
- While it listens the key is the lit key and reads "Listening... Tap To
  Stop".
- A refused microphone or any recognition error toasts once and leaves the
  draft untouched; our own stop and a silence are not errors.
- Recognition stops when the dialog closes, when a save starts, and when the
  note is full.

## The Cap

A note's text holds 2,000 characters. The field stops there, a count appears
once the draft has used 80% of it ("1,600 Of 2,000 Characters"), and the
writer refuses anything longer. A draft handed in over the cap (a note taken
from a hand, added to an existing note) is shown with its count in red and is
refused at Save with the draft kept.

## A Library That Scales

The library read every note in one query, then searched and sorted in the
browser. It now reads 50 at a time (`src/services/notes/playerNotesLibrary.ts`):

- "Recently Updated" and "Recently Played Against" are an ORDER BY and a
  range in the database (never-played last, most recently updated first among
  equals, the note id as the tie-break so a page never repeats or skips);
- the search is a filter in the same query: the note's text, its tags, and
  the opponents whose table name matches; it waits a quarter of a second for
  the player to stop typing;
- "Show More" adds the next page under the ones shown; "Showing 50 Of 137"
  says where the list stands;
- the pill is the true total, with or without a search;
- a note changed elsewhere re-reads what is shown (up to 200 at once) without
  blanking the list;
- a card enters once, when it is added, instead of the whole list replaying
  its entrance whenever the count changed.

The one thing the database cannot do here is a name: `player_notes` holds an
id, the name the viewer sees is worked out from five profile columns, and a
browser query cannot order by it. The name sort and the name half of the
search use an index of the noted opponents' ids and names (ids only, the same
5,000 ceiling as the seat markers' read; names in chunks of 200). The note
text is still read one page at a time. No SQL was added.

Beyond 5,000 notes: the seat markers' read (`getNotedTargets`) and the name
index stop at 5,000 rows, so a note past that may have no post-it at a seat,
and cannot be found by its opponent's name or placed by the name sort. It is
still listed and paged by the two date sorts, found by its text and tags,
counted in the pill, opened by the editor, and exported. Nothing is
overwritten: every write reads the row it is about to change.

## Export And Import

At the foot of the library (`src/services/notes/playerNotesTransfer.ts`).

Export downloads every note as `smarter-poker-player-notes-YYYY-MM-DD.json`:
the note (text, tags, colour, its three dates) and the opponent's current
table name for reading. Only the name columns are read from another player's
profile. The file goes through the
app's one door for files (`utils/downloadCsv`): a download on the web, the
share sheet inside the native app, where a download attribute does nothing.

Import reads such a file back:

1. The file is refused whole, with a toast, when it is not this format, or
   holds more than 5,000 rows.
2. Each row is validated on its own: a uuid that is not the viewer, one of
   the seven colour labels, tags from the known list, text within the cap,
   not blank, one row per opponent. A row that fails is skipped; nothing is
   written for it.
3. Rows for players who no longer exist are skipped.
4. The merge never overwrites. No note yet: the row is created. A note
   already there: imported text is added on a new line under the existing
   text unless it is empty or already part of it (if the two together would
   pass the cap the row is skipped, never trimmed); tags are the existing
   tags plus any new ones; the colour is kept unless the note has none.
5. Every write is the one writer's `saveNote`. The list reads once, after.
   The toast says what happened: "2 Notes Imported, 1 Already Up To Date,
   4 Skipped."

## Note History

The database keeps one row per saved change in `player_note_revisions`
(migration in the DB lane). The editor shows a "History" disclosure listing
the earlier versions, newest first (date, colour, tags, text; 20 at most).
"Restore" puts a past version's text into the draft; nothing is saved until
Save.

Until the table exists, and on any read error after that, the editor renders
exactly as if the feature did not exist: no History control, no message, no
toast. The error is reported once per session.

## Numbers Beside The Note: Not Built

The order was to show an opponent's numbers beside the note only if the
client can already read them cheaply. It cannot, honestly:

- `ca_player_menu_cash_stats` (the opponent menu's "Player Stats") answers
  only for an agent looking at their own downline, covers the current sitting
  only, needs a table id the app-level editor does not have, and reads hand
  history on every call.
- The hero hub and the profile sheet read `sessionStatsService`: the viewer's
  own session, not an opponent's.
- `player_stats` is readable for a shared club, but its `vpip` and `pfr` are
  rewritten each hour from that refresh's window of hands while
  `hands_played` keeps the largest window ever seen: no column says how many
  hands the VPIP was measured over, so a "minimum 100 hands" rule cannot be
  kept and a labelled number would mislead. Its hand counts are also the
  figure migration 20261006135147 stopped publishing because they tell horses
  from humans.
- `player_position_stats` is read only by the admin analytics page, and its
  scale is recorded as inconsistent in `statBenchmarks.ts`.
- The Stats page's shared-overview functions are hand-evidence reports.

So nothing was built for this item, and no "This Read May Be Out Of Date"
line. It needs a per-opponent counter the database maintains (hands, VPIP
hands, PFR hands), which is new SQL and was out of scope.

## Tests

New: `playerNotesOneWriter`, `playerNoteQuickReads`, `opponentMenuQuickReads`,
`playerNoteEditorVoiceCapHistory`, `playerNotesLibraryPaging`,
`playerNotesTransfer` (all under `tests/unit/`), over a small in-memory
database (`tests/support/notesFakeDb.ts`) that answers the query actually
sent.

Changed, where a test pinned how a write or a read was spelled rather than
what it did: the two blocks of `tests/the-post-it-marks-a-noted-opponent.law.test.ts`
that pinned the colour tag's own SQL and the editor's own announcement (the
rules are the same and are now pinned where they live, in the service); five
panel suites moved from a fixed reply per builder method to the in-memory
table; the discarded-error ratchet for the panel went from 1 to 0.

Rendered in Chrome at 393px and 375px under the #SmarterDesign skin, from the
real components.
