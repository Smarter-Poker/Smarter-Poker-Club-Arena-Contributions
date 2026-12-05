# Player Notes, Closing Round: A Read The Numbers Disagree With, Lobby Post-Its On Every Layout, And A Colour The HUD Kept Losing (2026-12-05)

Owner order (carried from 2026-12-03): finish every item on the player-notes
list, fully wired and tested. This round audits what waves 1 and 2 shipped
against that list, closes what was still open, and records what was measured
instead of changed.

## Audit Of The List, Against Production (2026-12-05 14:40 UTC)

- **Database.** Both notes migrations of 2026-12-03 are installed
  (`20261203033836`, `20261203213645`): `player_note_revisions` (18 rows) and
  `player_note_removals` exist, `player_notes.kind` is set (one `live` row),
  and the overlapping unique index is gone (`player_notes_pkey`,
  `uq_player_notes_user_target` remain).
- **"Two duplicate foreign keys per column" was a wrong finding.** The four
  keys are two pairs that do different things: `fk_player_notes_*_profiles`
  (ON DELETE CASCADE to `profiles`) and `player_notes_*_fkey` to `auth.users`,
  where the target's key is ON DELETE SET NULL. The account-deletion path
  depends on that SET NULL (a live note about a deleted account keeps its text
  and loses its target). Nothing was dropped.
- **Signed-in live check.** `post-deploy-e2e.yml` run 47421470707, job
  "Client browser verification", on the published revision `9edb1eb1dd`
  (which carries every notes PR): the notes journey passed on production with
  real accounts. No post-it before a note; after Save, one post-it on the
  opponent's seat only, on screen, topmost and at full strength in the saved
  colour; painted again from the database after a reload; gone after Clear,
  on the same page and after a cold reload. That run's red cases are other
  lanes (a Lightning lobby fixture, a HUD request in the seat-move proof, a
  bankroll-challenge RPC in the financial read-only guard); none is a notes
  surface.
- **Landscape phone, hero seat over chair 2.** Not reachable by a player:
  every touch device held sideways is covered by `PortraitLock` ("Rotate Your
  Device"). Only a desktop window resized to 844 by 390 draws it. Not changed;
  the phone avatar sizes are pinned by law and this is not a reason to touch
  them.
- **Anonymous tables.** Still no post-it there, by design: a post-it names
  which seat a known player is in, which is the one thing an anonymous table
  hides. Dan's "always appear on any villain" is held everywhere the villain
  is identifiable.
- **Numbers beside the note.** Delivered by the Smarter HUD (merged
  2026-12-04, dark launch): its player sheet puts the Notes tab beside the
  opponent's Preflop, Postflop and Showdown numbers, one data source, as the
  plan asked. Nothing was built twice.

## What Was Built Or Fixed

### 1. A read the numbers disagree with

`src/services/notes/staleNoteRead.ts`. The HUD sheet hands the Notes tab the
opponent's groups and sample confidence. A tag is flagged when the stat it
names sits at the opposite end of the engine's own tone (judged by the engine
against the same game family and format): Tight, Nit, Rock and TAG expect a
low VPIP; Loose, Fish, Whale, Gambler, Station, Maniac and LAG a high one;
Aggressive, Maniac, LAG and TAG a high AF (PFR when AF is absent); Passive
and Station a low one. A middle tone never flags. It needs a fair sample
(confidence 2 or more), a printed rate, and 20 opportunities (the engine's
own raw-rate floor). Only the Preflop and Postflop groups are read, never a
position split or Versus You. Tags that are not a claim about a measured rate
(Shark, Bluffs, Value Heavy, Tilts Easy, Tricky) are never judged.

The tab shows "Your Read May Be Out Of Date" over the note, one line per tag
("Tagged Tight, But VPIP Reads High At 41.5% Over 230 Chances"). It writes
nothing; taking the tag off clears the line at once. No threshold of its own,
no advice (HUD contract rule 3).

### 2. The HUD Notes tab erased colour-only notes

`HudNotesTab` showed a note's colour only when the note also had text or
tags. A colour alone is exactly what the opponent menu's one-tap colour tag
writes, so such a note opened as Default, and the next Save there wiped the
colour (or, with nothing typed, deleted the note). It now always opens in the
stored colour.

### 3. Lobby post-its on the phone, and the duplicate seated pill

The 2026-12-03 lobby filter's "known gap": the phone list never showed the
post-its. Placing them in the phone row's name bay painted them over the
Stakes and Players numbers (rendered in Chrome at 375 and 430 under the real
lobby stylesheets), and showed a defect older than notes: every row on both
layouts has a heading row (`TournamentHeadingRow`, cash included), and the
heading already prints the seated pill under the title, so the body row's
second pill was painted over the numbers (phone) and over the table name
(wide). The comment in `PlayerStateChip` saying cash rows have no heading row
was no longer true.

- The post-its print in the heading, under the title, on both layouts
  (`notedCtx` on `TournamentHeadingRow`). With a pill they share one line
  (`.lt-heading-badges`), three post-its then "+N", so the title keeps its two
  lines of glass.
- The body row prints neither the pill nor the post-its any more.
- Rendered after the change at 375, 430, 900 and 1280: titles, names and
  numbers all readable, one pill per game.

## Tests

- New `tests/unit/staleNoteRead.test.tsx` (10): the rules above, and the HUD
  tab (flag shown and cleared, no flag without the packet, a colour-only note
  saved with its colour).
- `tests/components/lobby-noted-players-filter.test.tsx`: the marks are in
  the heading on both layouts; a new case pins one pill per layout, in the
  heading beside at most three post-its.
- `tests/unit/lobbyMobileCards.test.ts`: "renders the chip in the title,
  which no breakpoint hides" now pins the chip in the heading row for both
  renderers and forbids the name cell's copy (same rule, new home).
