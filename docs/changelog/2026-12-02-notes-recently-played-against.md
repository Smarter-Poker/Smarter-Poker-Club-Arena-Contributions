# Notes: Recently Played Against

2026-12-02

## What Changed

A private note on an opponent now remembers when its owner last held a seat at
a table with that opponent, and the Notes Library can sort on it.

- `src/hooks/useStampNotedPlayersSeen.ts` (new), called once from
  `src/pages/TablePage.tsx` right after `notedPlayerIds`. While the viewer
  holds a seat (hero seat set; watching does not count), each seated opponent
  in the table's noted map gets `player_notes.last_seen_at` set to now.
- `src/services/playerNoteLastSeen.ts` (new) holds the one database call: an
  update of `last_seen_at` on the viewer's own row for that opponent. It does
  not touch `updated_at`, so "Recently Updated" still means the note itself
  changed, and it does not announce a change on the notes service feed.
- `src/components/gameplay/PlayerNotesPanel.tsx`: the library read selects
  `last_seen_at`; a third sort, "Recently Played Against", orders by it with
  never-played notes last and the most recently updated first among equals;
  each card prints a quiet "Last Played Dec 2" line when the date exists (the
  year only when it is not the current year). The choice persists under the
  existing `playerNotes.librarySort` preference. A stored value this build does
  not recognise reads as "Recently Updated".
- `src/utils/playerNoteDates.ts`: `formatLastPlayed`.

## Rules The Stamp Follows

- Seated only. A viewer who is watching stamps nothing.
- Anonymous tables stamp nothing: the hook is given the table's gated noted
  map, which is empty there.
- Every seated player is treated the same. The hook never asks what kind of
  player an opponent is.
- Never the viewer's own id, never signed out, never a guest.
- At most one write per opponent per ten minutes for the life of the page,
  shared by every table on screen (a module-level map; nothing in
  localStorage). While the same opponents stay seated the stamp is refreshed
  once per window, so a long session ends with a current date.
- The effect is keyed on the sorted ids of the seated noted opponents, so a
  render or an engine frame that leaves that set alone writes nothing.
- Fire and forget. A refused write never reaches React and never toasts. It is
  reported once per opponent through `reportError` and tried again after the
  window.

## The Realtime Echo

Each stamp is an UPDATE of the owner's row, and the note feed in
`usePlayerNoteMarkers` subscribes to those. The feed applies it as "this
opponent has a note in this colour", finds the colour unchanged and returns
before publishing: readers keep the same map object, no table re-renders, and
the noted set is not read again. `usePlayerNoteMarkers.ts` was not changed.
Pinned by `tests/unit/playerNoteStampEchoReadsNothing.test.tsx`.

## Depends On

The column comes from
`supabase/migrations/20261203033836_player_notes_remember_when_the_noted_player_was_last_seen_at.sql`,
which is delivered separately and must be installed in production before this
client ships: the library read names the column, so without it the library
would fail to load. Checked on 2026-12-02: production `player_notes` did not
have the column yet and carries no trigger that would move `updated_at` on a
stamp.

## Not Done

- The single-note editor's date line does not add "Last Played". Its read is
  pinned by `tests/the-post-it-marks-a-noted-opponent.law.test.ts`, and the
  line was optional.
- The three-word sort row was not rendered in a browser at 375px. The row
  wraps and each word stays on one line, so it takes a second line on a phone
  instead of clipping.

## Tests

- `tests/unit/useStampNotedPlayersSeen.test.tsx`
- `tests/unit/playerNoteLastSeenService.test.ts`
- `tests/unit/playerNotesRecentlyPlayedAgainst.test.tsx`
- `tests/unit/playerNoteStampEchoReadsNothing.test.tsx`
