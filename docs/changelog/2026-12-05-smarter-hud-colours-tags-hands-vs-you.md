# Smarter HUD: colour ranges, note tags, Hands Vs You, 3-bet training (2026-12-05)

Lane 2 (client UI) of the HUD build-out swarm. Client only: no engine change, no migration. The HUD is still
rollout 1 (beta list only); nothing here widens who sees it.

## 1. Colour-coded stats, colour-blind safe

- `src/services/playerHud/hudStatRanges.ts` is the ONE table that decides the colour of a printed number on
  the seat plate and in the player sheet. Inputs: the rate and its chances, nothing else, so the same rate
  and sample colour the same way on every seat.
- Ranged stats (VPIP Tight/Normal/Loose, PFR Passive/Normal/Aggressive, 3-Bet, Fold To 3-Bet, Flop C-Bet,
  Fold To C-Bet, Went To Showdown) band from fixed thresholds; every other stat keeps the engine's tone
  against the field. Below the stat's minimum chances (`minN`, default 20) the number is neutral: plain
  ink, no mark, no word.
- Palette moved from ice blue / silver / gold to blue `#5cc8ff` / silver / orange `#ff9d3c` (apart under
  deuteranopia, protanopia and tritanopia, and both ends differ in brightness from the silver middle).
  Colour is never the only signal: the existing shape marks stay, the ends print heavier (800 against 600),
  and the sheet prints the band word.

## 2. Note tags

- The HUD Notes tab offers a short quick list (`src/services/playerHud/hudNoteTags.ts`: Calls Too Much,
  Bluffs Rivers, Tight, Loose, Aggressive, Passive, Tilts) plus any tag the note already holds, so a tag set
  in the table's note dialog is never dropped. Stored in the existing `player_notes.tags` column through the
  one writer (`playerNotesService.saveNote`): no schema change, same owner-only privacy as the note.
- A tagged opponent's seat plate carries a small lavender label mark (`HudNoteTagMark`). Its tags are read
  by `playerNotesService.getTagsForTargets` (one narrow read per table, ids and tags only, owner-only RLS)
  only while the plates may draw, and move on a save from this device through the service's change event.
  The plate's spoken label names the tags. The mark adds no width beyond 8px on the one-row strip and no
  row on the side tabs (dog-ear corner) or the wide block (foot).
- "Calls Too Much" joins the stale-read expectations (same read as Station).

## 3. Hands Vs You

- A "Hands Vs You" key under the sheet's numbers lists the viewer's last 15 hands with that opponent
  (`HandHistoryService.getHandsTogether`): `hand_history` RLS returns only hands the viewer was dealt into,
  the two-player containment is answered by the `players` GIN index (51 ms measured on production for a
  pair with 159 shared hands), and the common mapper applies the same card visibility as every other hand
  view. Hands from anonymous tables are left out. The list prints no card; a row opens the app's own
  `HandReplay`, which stands in place of the sheet and returns to the list.
- The HUD law (`tests/the-opponent-hud-renders-only-for-an-entitled-viewer.law.test.tsx`) forbade any HUD
  source from reading the hand history. It now allows exactly one door, pinned: `HudHandsVsYou.tsx` may call
  only `getHandsTogether`, touches no card field and no Supabase client, and that method must read
  `hand_history` through the mapper and drop anonymous tables. The statistics still never read it.

## 4. 3-bet training links

`foldToThreeBetHigh` and `threeBetLow` now open World Hub game `cash-007` (3-Bet Pots) instead of Preflop
Charts. Read from World Hub main `src/data/TRAINING_LIBRARY.js`; `/hub/training/play/cash-007` renders the
training game page on smarter.poker. `docs/player-hud/LEAKS.md` updated.

## Not done

- `staleNoteRead.ts` still judges a tag against the engine's tone, not the new range table, so its "may be
  out of date" line can disagree with the plate's colour at the edges of a range. Left as is to keep this
  change to the owner list; aligning it is a one-line change once the ranges are approved.
