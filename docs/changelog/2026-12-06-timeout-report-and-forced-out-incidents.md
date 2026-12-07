# 2026-12-06: Timeout Report data and a live incident when a connected player is forced out

## What happened

In the Satellite Into Sunday Funday Mini Main Event (tournament
`bea2dd83-e019-45eb-9797-f63e77f12c16`, table `d596b428-747d-4394-8fa9-1c3a09bd64b7`)
Coachtim68 said the table folded his KK when he tried to go all in and kept
auto-folding him while he was trying to act. Read from production:

- Hand 62128648: the server checked for him on the flop (12:10:17.776 PM
  Chicago) and on the turn (12:10:36.107 PM), his own tap reached the engine
  7.5 s after the flop clock and was refused as STALE_ACTION, and the turn fold
  came 1.5 s later on the sat-out beat: he had been force-sat-out.
- Twelve hands in a row after it (12:10:38 to 12:17:11 PM) were folded for
  him on the sat-out beat while his phone was still reporting from the table.
- 25 of his 54 decisions after the 11:55 break were taken by the server, 0 of
  22 before it.

Nobody was told until he complained, and the player record had nothing an
operator could open to see it.

## Why nobody knew

The forced sit-out is decided inside the engine (`DisconnectEngine`) and its
only outside trace was a Prometheus counter (`forcedSitOutsTotal`) with no
per-player alert. The late tap was a client log row (`client_error_events`)
that nothing read. Neither path reached the reliability controller, so no
incident opened and no message reached the owner's conversation.

## What changed

1. `public.ca_club_member_timeouts(club, user, days)`: every server-made fold
   or check for a player in the last 7, 14 or 30 days (at most 300), with the
   event, hand number, hole cards, street, what the server did and why
   (timeout, sat out, or a refused late tap and how late), plus the player's own
   late or unconfirmed taps. It applies the same access rule as the record's
   Win / Loss card. Measured on production: 28 ms for Coachtim68's 14 days.
2. `public.fn_ca_player_timeout_signal(...)` (service_role only) and a
   `client_health` reliability class for `ConnectedPlayerForcedOut` and
   `PlayerLateActionRefused` (source `player-timeout-watch`).
3. The engine's existing PLAYER_SAT_OUT handler (`ServerTableEngineBase`) now
   calls `signalPlayerTimeout` the instant the ladder sits out a player whose
   app is still connected, and every sit-back resolves it. One incident per
   player and table; nothing is scheduled or polled; no horse filter.

## Still to wire

- A refused late tap: the call
  `signalPlayerTimeout({ kind: 'late_action_refused', failing: true, userId, tableId, tournamentId, handNumber, detail: { lateByMs } })`
  belongs where the engine refuses a seated player's own late action (the
  timeout-ladder lane's STALE_ACTION path), owned by that lane.
- The Timeout Report card on the player record (`MemberTimeoutReport`) is
  built in #SmarterDesign and held for the owner's before/after approval
  before it is pushed.

## Back-audit (2026-11-22 to 2026-12-06)

45 real players had at least one server-made fold or check; 34 show evidence
their app was active (late or lost taps, a screen that fell behind, or sat-out
folds while their client was still logging from the table); 188 sat-out folds
were dealt to players whose app was demonstrably open. The per-player sheet is
the "Timeout Back-Audit Nov 22 to Dec 6" artifact. No money was moved.

## Pins

- `tests/a-connected-player-forced-out-is-an-incident.law.test.ts`
- `server/src/services/AConnectedPlayerForcedOutIsSignalled.test.ts`

## Late taps (added after the engine timeout-ladder fix merged, #12824)

`noteLateActionFromSeat` in `ServerTableEngineTurns.ts`, the point where the
engine refuses a seated player's tap that arrived after it had already acted
for them, now raises the same incident class as `late_action_refused` with
`lateByMs`. Pinned by `tests/a-connected-player-forced-out-is-an-incident.law.test.ts`.
