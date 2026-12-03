# A Hand From An Anonymous Table Is Stored Anonymous

Date: 2026-12-02

## What Was Stored

At a table created as anonymous (`tables.is_anonymous`) the engine shows every
seat as `Player <seat>` with no avatar, frame or aura, to every viewer
(`seatIdentity` in `server/src/engine/ServerTableEngine.ts`, and the Lightning
host's own `seatIdentity`). The stored hand did not keep that promise. Both
hand-row writers put each player's real username into `hand_history.players[]`:

- `logHandHistory` in `server/src/services/supabase/handHistory.ts`, the writer
  for every classic cash and tournament hand (called from
  `ServerTableEngineSettlement.postHandTasks`).
- `LightningHandHost.handRow` in `server/src/lightning/LightningHandHost.ts`,
  the writer for every Lightning hand.

The client fix earlier today (`2026-12-02-anonymous-table-hands-stay-anonymous.md`)
scrubs hands on read by asking `tables.is_anonymous`. That left three gaps: the
stored row still carried the real names; a table later deleted, hidden by RLS
or switched back leaked its old hands; and every other reader of the raw row
(RPCs returning `SELECT h.*`, the World Hub clip renderer) printed real names.

There were no anonymous tables in production when this was written, so no
stored hand is affected and nothing needs settling. This is a fix before first
use.

## The Change

`server/src/engine/presentation/anonymousSeat.ts` is now the one definition of
an anonymous seat's name (`anonymousSeatName`). Both live serializers call it,
and both writers pass their stored roster through `anonymousHandRoster`, so
the felt and the record cannot drift apart.

- At an anonymous table every stored `players[].username` is `Player <seat>`,
  for classic cash, tournament and Lightning hands alike. The physical table's
  settlement passes `anonymous: tableInfo.is_anonymous === true` to
  `logHandHistory`; the Lightning host reads `rules.is_anonymous`.
- `userId` is never changed. Money, stats, rakeback, VIP, integrity and the
  `hand_history` RLS policy (`players @> [{userId}]`) all key on it.
- Every player is treated the same. Horses are players and nothing reads
  whether a seat is a horse.
- At an ordinary table the roster is returned untouched, so those rows are
  byte-identical to before.

Nothing else on the hand row carries a name: `winners`, `showdown`, `actions`,
`hole_cards`, `pots` and `daily_mission_events` are keyed by user id and seat.
The two cross-table bad beat jackpot announcements emitted from a hand
(`bbj_hit_global`, main and diamond) now name the seat instead of the player
when the table is anonymous.

## The Stamp

The hand now says it was anonymous, so a reader never needs the `tables` row.
`hand_history` has no general metadata column (checked against production's
column list), and a new column on this hot table would wait for the 04:00
window. The stamp therefore lives in the one jsonb column every hand writes:
each entry of `players[]` carries `anonymous: true`. The atomic hand insert
stores `players` as given, no trigger on `hand_history` reads `username`, and
there is no check constraint on `players`, so no schema change was needed.

The client honours it. `handRowIsStampedAnonymous` in `src/lib/anonymousHand.ts`
reads the stamp; `HandHistoryService.mapHandHistoryRow` and the raw own-hands
export in `StatsExport` treat a hand as anonymous when the stamp is set OR the
table says so. The table check stays for hands written before this change.

## Safe For A Mid-Session Release

The engine reaches production through the certified three-hourly cutover.
Hands already settled by the previous engine have no stamp and are covered by
the client's existing table check, as before. A hand retained before the
cutover is resumed from its stored payload, unchanged. A new engine writing a
stamped row against an older client is harmless: the stored names are already
seat names.

## What The Jackpot And Nemesis RPCs Still Expose

These resolve names from user ids through `profiles`, so storing the seat name
does not fix them. They were read, not changed.

- `fn_bbj_recent_hits` (`20260911133927_the_winners_list_can_be_asked_for_one_jackpot_at_a_time.sql`).
  Yes, it exposes real identity for a hit at an anonymous table:
  `bad_beat_name` and `hand_winner_name` through `fn_arena_name` on
  `profiles`, falling back to `bbj_winners.*_display_name`, plus
  `bad_beat_avatar_url` and `bad_beat_player_number`, and every recipient's
  `name` in `recipients`. Minimal change: in `hits`, compute
  `anon := COALESCE(t.is_anonymous, false) OR h.players @> '[{"anonymous": true}]'`
  (join `public.tables t ON t.id = p.table_id`), and when `anon` return the
  seat name from `h.players` for that user id (`'Player ' || seat`), NULL
  avatar and player number, and the same seat name for each recipient.
- `fn_bbj_hand_detail` (`20260911133435_the_mini_jackpot_is_seen_and_discoverable_like_the_main.sql`).
  Yes: `players_out` puts `fn_arena_name(...)` ahead of the stored
  `s.p->>'username'`, plus `playerNumber` and `avatarUrl`; `recips` names
  every recipient; the hand-unavailable branch returns
  `bbj_winners.winner_display_name` and `loser_display_name`. Minimal change:
  with the same `anon` test on `hh`, return `s.p->>'username'` (now the seat
  name) with NULL `playerNumber` and `avatarUrl`, name recipients by their
  seat in `hh.players`, and return `Player` in the unavailable branch.
- `fn_poker_diamond_jackpot_hand_detail` (`20261012191143_diamond_cash_jackpots_settle_with_the_accepted_hand.sql`).
  Yes, the same shape: `players_out` and `recips` through `fn_arena_name`,
  and `win` returns raw `profiles.username` for both sides. Same minimal
  change.
- `ca_player_nemesis` (`20261031161532_separate_cash_and_tournament_statistics_and_histories.sql`).
  Yes: it aggregates `ca_hand_transfers` and `ca_hand_facts.opponent_ids`
  across every cash hand, anonymous ones included, and names each opponent by
  `profiles.username` and `profiles.avatar_url`. An aggregate per opponent id
  across anonymous hands identifies the opponent however it is labelled, so
  the minimal change is to leave hands dealt at anonymous tables out of
  `flows` and `shared` (join each row's hand to `hand_history` and skip it
  when stamped, or when its table is anonymous).
- `bbj_winners.winner_display_name` and `loser_display_name` are themselves
  stored names, written by the SQL jackpot payout functions
  (`fn_bbj_mini_payout` in `20260911140713_a_club_without_a_union_owns_its_mini_jackpot_switch.sql`,
  the main payout in `20260907203446_bbj_preserves_parked_funding_and_replays_stored_obligations.sql`)
  from `profiles`. Minimal change: write the seat name there when the hand is
  anonymous.

## Tests

- `server/src/services/supabase/handHistory.test.ts`: a cash hand and a
  tournament hand at an anonymous table store `Player <seat>` with the stamp
  and unchanged ids; an ordinary hand is untouched.
- `server/src/lightning/aHandFromAnAnonymousTableIsStoredAnonymous.law.test.ts`:
  every writer routes through `anonymousHandRoster`, both serializers use
  `anonymousSeatName`, and a played Lightning hand is stored anonymous at an
  anonymous pool and untouched at an ordinary one.
- `tests/unit/anonymousTableHandIdentity.test.ts`: a stamped hand reads
  anonymous when the table says it is not, and when the table row is gone.
- `tests/a-hand-from-an-anonymous-table-stays-anonymous-in-review.law.test.ts`:
  the seat-name pin moved to the shared server helper, and the mapper pin now
  includes the stamp.
