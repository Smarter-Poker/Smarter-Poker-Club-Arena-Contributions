# 2026-12-08: Anonymous tables, signed-out sessions and open channels

Security review findings F4.3 (the paths the engine fix does not reach), F2.6,
F5.8, F5.10 and the open grant on `fn_club_tournament_stats`. Delivered as three
ordered branches: `security/w3c-a-database-first-2026-12-08`,
`security/w3c-b-client-on-view-2026-12-08` and
`security/w3c-c-anonymous-hands-closed-2026-12-08`. Nothing was
applied by hand: every migration reaches production only by merging to main.

## Cause

At a table created with `tables.is_anonymous` the engine now aliases every other
seat's account id (branch `security/e1-engine-visibility-and-staff-checks-2026-12-08`),
but four other paths still named the seats:

- the public Realtime channel `table:<id>`: presence keyed on the account id and
  carrying id and username for every viewer, and reactions, throws and
  show-cards carrying the sender's id;
- `table_seats`, readable with `user_id` for every seat of a readable table;
- `hand_history.players[].userId` (and the same ids in actions, winners,
  showdown, pots) of an anonymous hand, readable by every participant, and the
  definer readers `ca_table_review_hands` (also to a Lightning observer) and
  `ca_own_hand_history_by_club`;
- the `table-observers-<id>` presence, keyed on the account id.

`fn_ca_player_session_live` answered "alive" for any account without a
revocation row, so sign-out and password change did not end a copied token on
the World Hub API, the engine, the record gateway or Commander staff sessions.
Table voice signalling and club presence ran on public channels, with voice's
"seated at a cash table and not silenced" rule checked only in the browser.
`messenger_media` was a public bucket any account could write into.
`fn_club_tournament_stats` was executable by anon and PUBLIC.

## Fix

| Migration                                                            | Install                                                                                 | What it closes                                                                                                                                                                |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261208201041_anonymous_hands_are_read_through_an_aliasing_reader` | ordinary (functions, a view, a one-row secret table; ACCESS SHARE on hand_history only) | view `hand_history_for_viewer`; per-hand aliases and seat names for anonymous hands; the two definer readers alias (preimages pinned)                                         |
| `20261208201147_anonymous_seats_and_hands_close_their_direct_reads`  | `daily-maintenance` window, `@locks: public.table_seats, public.hand_history`           | restrictive policies: another seat's row at an anonymous table only for its owner, club staff, union overseer, admin or a server job; an anonymous hand only through the view |
| `20261208201517_a_signed_out_session_is_not_alive`                   | ordinary (one function, preimage pinned)                                                | F2.6: a token with a session id is alive only while `auth.sessions` holds it                                                                                                  |
| `20261208201521_club_tournament_stats_need_a_sign_in`                | ordinary (grants only)                                                                  | EXECUTE withdrawn from PUBLIC and anon                                                                                                                                        |
| `20261208204131_table_voice_and_club_presence_are_private_channels`  | ordinary (two functions, four `realtime.messages` policies)                             | F5.8: voice for seated, unsilenced cash players; club presence for members                                                                                                    |

Client: presence on `table:<id>` and `table-observers-<id>` is keyed on a random
token (`src/lib/presenceKey.ts`); identity is published only by a seated player
at a table the engine has declared not anonymous. `RoomService` withholds the
sender until the same is known. Voice and club presence open private channels.
Every Club Arena read of a stored hand reads `hand_history_for_viewer`. The
lobby draws no seat map at an anonymous table (it showed each seat's picture).

## Merge order

1. **W3C-A** (`security/w3c-a-database-first-2026-12-08`): the presence and
   sender client change (no database dependency) and the four ordinary
   migrations `201041`, `201517`, `201521`, `204131`. The realtime policies
   govern private channels only, so they are safe before the client.
2. **W3C-B** (`security/w3c-b-client-on-view-2026-12-08`, on A): Club Arena
   reads `hand_history_for_viewer`; voice and club presence open private
   channels; presence keys are random. Merge only after A's migrations are
   installed and read back, or hand history goes blank and voice and club
   presence are refused.
3. **W3C-C** (`security/w3c-c-anonymous-hands-closed-2026-12-08`, on B): the
   window file `201147` (restrictive policies). Held until the World Hub's
   user-JWT readers of `hand_history` read `hand_history_for_viewer`; then it
   waits for the 04:00 window like every window file.
4. F5.10 (`messenger_media` private) is not in any branch. It is kept as
   `held-patches/0001-fix-db-messenger-attachments-are-private-HOLD-until-.patch`
   in the W3C worktree and comes back once the World Hub serves that bucket
   through short-lived signed URLs. The bucket held 0 objects on 2026-12-08.
   The patch was cut on the earlier single branch; its proof-harness and law
   hunks need re-applying by hand to the split files.

## Callers traced

- Presence: `TablePage` (seed seats before the first engine snapshot, avatar
  backfill), `SpectatorBadge` (not rendered), `RoomService` join sound.
- Broadcast sender: `TableReactions`, `useTableAnimations` (throws),
  `TableModalsLayer` (show cards); receiver `useTableChat.parseIncomingMessage`
  resolves the sender against engine seat ids, which are aliases at an
  anonymous table, so an anonymous sender starts at no seat, exactly as a
  horse's gesture does there.
- `table_seats`: 31 client reads (26 of them the caller's own row), engine and
  servers with the service role. Not in the realtime publication.
- `hand_history`: see the migration header. World Hub browser components that
  read it directly keep ordinary hands and lose anonymous ones once `201147`
  installs, until they read the view.
- Session liveness: World Hub `playerSessionAccess.mjs` / `serverAuth.js`,
  engine `PlayerSessionAccess.ts`, `fn_ca_private_record_gateway_session_live`,
  Commander `platformSessionVerdict` (branch `security/w2c-remaining-routes-2026-12-08`).
- `fn_club_tournament_stats`: `LeaderboardService.getClubTournamentStats`, signed-in only.
- Voice: `VoiceSignalService`; club presence: `PresenceService` via `ClubDetailPage`.

## Verified

- `bash tests/sql/anonymous-tables-2026-12-08/run.sh` on PostgreSQL 16 with
  production's captured definitions: every case passes after the migrations
  and every restricted case fails before them (10 on A and B, 12 on C), and
  every preimage pin accepted the captured definitions.
- `tests/anonymous-seats-sessions-and-stats-stay-closed.law.test.ts` (mutation
  checked: a permissive seat policy and a session answer without
  `auth.sessions` each fail it).
- `tests/unit/theTableChannelNamesNoAnonymousSeat.test.ts`, voice and presence
  private-channel cases: fail on the previous source, pass now.
- `npx tsc --noEmit -p tsconfig.app.json`, the hand-history and realtime test
  files, `check-migration-hot-row-locks`, `check-migration-preimage-collisions`,
  `check-new-migration-version-collisions`, `check-new-migration-law-invariants`
  (113 of 114 law files pass; the other fails identically on unmodified main in
  this container: a shallow clone cannot read the commit its seal-journal test
  needs).

## Not verified, and left

- No statement ran on production or a schema copy; the required rehearsal is
  the first execution there. Cost of the view at scale is untimed: the aliasing
  functions carry a high COST so they run after ORDER BY ... LIMIT, and
  ordinary columns stay plain so filters reach the indexes. Time a 50-row
  archive page on Backup before `201147` merges.
- Engine, not this branch: `time_bank_activated` (engine) carries the real
  `player_id` on the public `table:<id>` channel; horse gestures
  (`HorseTableGestures.broadcastChat`) send the horse's real id as `sender`.
  Both should send no account id at an anonymous table, and once they send on a
  private topic the client's table channel can go private and nobody can spoof
  a reaction or a time-bank event.
- Table voice presence is keyed on the account id among the seated peers, so at
  an anonymous table voice tells seated players who the other voice users are.
- The PostgREST pre-request hook asks `fn_ca_player_session_live` only for an
  account with a revocation row, so a copied token still works on the database
  API after sign-out until it expires. Asking for every authenticated request
  adds one primary-key lookup per request; it needs a measured rollout.
- `hand_history.has_human` and `horse_exploit_dealt_count` are readable by
  participants; by their names they may say whether horses were in a hand (not checked).
- `messenger_media` stays public until the held patch lands; `uploads` stays
  public and older messenger attachments live there.
