# Engine: anonymous seats on the wire, staff status, open subscriptions (2026-12-08)

Fixes from the private security review, lane 4 (F4.3, F4.7, F4.8, F4.9, F4.10
and the engine item of F4.12). Source only; the scheduled certified cutover
activates it. No release control input, migration or workflow was touched.

## F4.3 An anonymous table sent every seat's account id to every viewer

Cause. `seatIdentity` scrubbed the name, picture and cosmetics of each seat at a
table created with `tables.is_anonymous`, and every payload still carried the
seat's real account id (`user_id`, `current_player`, `winner_ids`,
`action_history[].userId`, `disconnect_states`, every event that names a
player). Any signed-in client can read `profiles.username` for an id. Several
events also carried the real username (`all_in_equity`, the insurance preview).

Fix. `server/src/transport/SeatAliasBook.ts`, applied at the one place a
table's frames leave the process:

- `TableStateHub` keeps one alias book per anonymous room. A room is anonymous
  when its dealer declares it (`declareAnonymous`, called by the table engine
  when the table row loads, when a roster is adopted and before every state
  publish) or when a published state says `is_anonymous: true` (covers the
  Lightning host and observer projections).
- Every frame the hub sends (snapshot, delta, event, replay, private frame) has
  each known account id replaced by a random per-table alias, except the
  viewer's own id. The alias is a UUID, so the client keeps keying seats on
  `user_id`; a lookup with an alias finds nothing.
- Events and private frames at an anonymous room are sent from a copy with
  every name field set to `Player <seat>` and every picture field emptied. The
  engine's own object is unchanged, so stats capture reads real data.
- `GET /state/:id` answers through the same book.
- `REQUEST_HAND_REPLAY` of a hand stored from an anonymous table aliases every
  other seat for that replay.
- Nothing reads whether a seat is a horse; a person and a horse have the same
  field shapes.

The engine keeps real ids inside: money, stats, rakeback, the stored hand and
the hub's own railbird logic are unchanged.

## F4.10 Public /health said how many seats were people

A caller from the public proxy with no internal key now receives `/health`
without `humansSeatedTotal`, each table's `humans` count and
`horseWorkSchedule` (`healthWithoutSeatMix`). A caller on the host or with the
internal key gets the whole body. Readers traced: the release route and drain
gate read `maintenance`, `handsInFlightTotal`, `releaseSha`, `status`,
`liveness` (all kept); `server/scripts/collect-monitoring-health.sh` reads
`horseWorkSchedule` from `127.0.0.1:8080` (unaffected);
`scripts/ops/release-plan.mjs` prints `humansSeatedTotal` when it reads the
public URL and already treats a missing value as null.

## F4.7 Staff actions ignored membership status

`authorizeTableAdmin` (pause, resume, kick) read `club_members.role` with no
status filter, on the club branch and the union member-club branch. Both now
require status `active` or `approved`. A read error still refuses.

## F4.8 An open table subscription outlived withdrawn access

The existing staggered re-auth sweep (`runReauthSweep`) gained one hook: when
the session is still valid, the socket's tables are put through the viewer gate
again. A definitive refusal (membership ended, observers restricted, banned)
ends that subscription: a mux socket gets the same error code SUBSCRIBE would
give, a single-table socket is closed and its reconnect is refused by the
upgrade. A seat is always allowed by that gate. `check_failed` and
`table_not_found` leave the subscription alone. No new timer.

## F4.9 The tournament channel accepted any signed-in user

`JOIN_TOURNAMENT` now waits for `tournamentViewerVerdict`
(`server/src/services/TournamentViewerAccess.ts`), which states the lobby's row
policy for `tournaments` with the engine's service client: no club, open; a
retired club, nobody; the Diamond Arena, any account; a chip club, an active
or approved member of its scope or a union overseer; plus any account entered
in the event. A failed read joins nothing and is retried with bounded backoff.

## F4.12 Internal key comparison

`verifyInternalKey` compares SHA-256 digests with `timingSafeEqual`.

## Verified

Named in the commit messages and the hand-back: each restricted case was run
against the unfixed file and failed there.

## Left, and not engine work

- The database still names anonymous seats to a signed-in client: `table_seats`
  rows are readable with `user_id`, and a participant can read the raw
  `hand_history.players[].userId` of an anonymous hand.
- The client tracks Supabase Realtime presence on `table:<id>` with
  `userId` and `username` for every viewer, anonymous tables included
  (`src/services/TableWebSocket.ts`).
- In a Lightning anonymous pool an opponent keeps one alias for the viewer's
  pool session, so the viewer can tell it is the same opponent across hands.
- An alias changes when the engine process restarts.
