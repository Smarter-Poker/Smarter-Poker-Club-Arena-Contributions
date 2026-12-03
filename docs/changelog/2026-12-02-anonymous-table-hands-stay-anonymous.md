# A Hand From An Anonymous Table Stays Anonymous In Review

Date: 2026-12-02

## What Was Exposed

A cash table can be created as an anonymous table (`tables.is_anonymous`). On
the felt the engine keeps that promise: `seatIdentity` in
`server/src/engine/ServerTableEngine.ts` publishes every seat as
`Player <seat>` with no avatar, frame or aura, to every viewer.

The moment the hand was over, the archive broke it. Anyone who played the
hand (and anyone who watched it and could review it) could open it and read
who every "anonymous" seat was:

- Previous Hand at the table, summary and detail tabs.
- The Hand History page: the list, the expanded hand, the replayer.
- The by-id replayer page and the replay inside the table.
- Every share link and share card built from one of those hands, which then
  carried the real names and avatars to whoever opened the link.
- The tracker (PokerStars format) export and the copied text summary.
- The raw "My Hand History" CSV or JSON export in club settings.
- The viewer's own note markers beside each seat, which name the seat even
  when the name itself is hidden.

There were no anonymous tables in production when this was fixed
(`select count(*) from tables where is_anonymous` returned 0), so nobody was
exposed. It was fixed before the first one existed.

## The Cause

Two things, both on the read path.

1. The engine writes each player's real username into
   `hand_history.players[]` regardless of the table's setting
   (`server/src/services/supabase/handHistory.ts`). The live scrub happens
   only when a table state is serialised, not when the hand is recorded.
2. `HandHistoryService.mapHandHistoryRow` then read `profiles` for every
   player of the hand and put the current arena name and avatar on the
   record. It never asked the table whether it was anonymous, and the hand
   row does not carry the flag.

The replay model, the panel record, the share payload and the exports are all
built from that one record, so the names reached every surface.

## The Fix

One scrub, at the one door, before anything is built.

- `src/lib/anonymousHand.ts` is the single definition: the seat name the
  engine writes (`Player <seat>`), and `anonymiseHandRow`, which replaces each
  stored player's name with the seat name and removes any art.
- `HandHistoryService` already read the hand's table for its name and size.
  That same read now selects `is_anonymous`. For an anonymous table,
  `mapHandHistoryRow` scrubs the stored row and drops the resolved profiles
  before it reads a player or builds the replay model. The record says so
  (`anonymous_table`) and so does the model (`replay.anonymousTable`).
- It is uniform for every seat, the viewer's included, exactly as the live
  table is. The surfaces already light the viewer's own row by user id, so a
  player still finds their seat.
- If the table read fails, whether the table is anonymous is unknown, and
  unknown must not read as "not anonymous". That read names nobody; the next
  successful read shows names again where they are allowed.
- Things keyed by user id read the flag and stay off: note markers in
  `HandDetailView` and `HandDetailModal` (no prop needed, the model carries
  it, and the existing `anonymousTable` prop from the live table still
  works), the public avatar lookup in `SharedTableStage`, and the observed
  seat art that `panelHandToShareable` lays over a shared hand.
- The raw own-hands export in `StatsExport` scrubs rows from anonymous tables
  before it writes the file.

Horses and humans are treated identically. Nothing here reads what kind of
player a seat is.

## Who Still Sees Real Identities

One surface, deliberately: the club Hand Review page
(`/clubs/:clubId/hand-review`). Its read is `fn_ca_operator_read_hand`, which
Postgres refuses for anyone who is not an owner or admin of the club and
writes to the club audit trail with the reason given. Integrity work needs to
know who sat where. It does not use `HandHistoryService`.

## What Remains Server Side

A client fix decides what the app draws. It cannot hide what the database
returns to a signed-in player who reads the network response. These need a
server change and were not attempted here:

1. `hand_history.players[].username` holds the real username for hands dealt
   at an anonymous table, and `players[].userId` with it. Rows are returned
   to the hand's players under `hand_history` RLS and to observers through
   `ca_table_review_hands`
   (`20261115144452_completed_observers_can_review_public_hands.sql`), and
   through `ca_own_hand_history_by_club`. The engine should record the seat
   name, and the hand row should record that the table was anonymous.
2. Because the hand row does not record the flag, the client asks the table.
   A table that is later deleted, hidden from the viewer by table RLS, or
   switched back to non-anonymous cannot be asked, and its old hands show the
   stored names. This case is pinned in the unit test so it is visible.
3. `profiles` is readable by user id, so the ids in the row can be turned
   back into names by a determined reader.
4. Jackpot surfaces name players from their own functions regardless of the
   table: `fn_bbj_recent_hits`
   (`20260911133927_the_winners_list_can_be_asked_for_one_jackpot_at_a_time.sql`),
   `fn_bbj_hand_detail`
   (`20260911133435_the_mini_jackpot_is_seen_and_discoverable_like_the_main.sql`)
   and `fn_poker_diamond_jackpot_hand_detail`.
5. Aggregates that name opponents include hands from anonymous tables:
   `ca_player_nemesis` (the Nemesis panel) and `ca_club_activity`.
6. Hand clips ("Share As Video") are rendered by the World Hub from the
   stored row, so a clip of an anonymous-table hand would show stored names.

## Tests

- `tests/unit/anonymousTableHandIdentity.test.ts`: the resolution itself.
- `tests/components/anonymous-table-hand-review.test.tsx`: the rendered
  hand detail and Previous Hand summary carry no name, avatar address, link
  or note marker of another player.
- `tests/a-hand-from-an-anonymous-table-stays-anonymous-in-review.law.test.ts`:
  the structure that keeps it that way.
