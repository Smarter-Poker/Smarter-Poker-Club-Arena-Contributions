# A satellite nobody entered is cancelled at its start, not thirty minutes later

2026-12-07. Follow-up to `2026-12-06-horse-supply-follows-human-demand-in-tournaments.md` (PR #12858), found in an
independent review before that change's first cutover.

## What was wrong

Rule A of #12858: no horse enters a scheduled satellite until a person has. A satellite nobody entered was then
left to the thirty-minute empty-event rule, so it sat `REGISTERING` for thirty minutes past its start. Two
production readings count exactly that state:

- `fn_tournament_launch_lateness_metrics` (read from production 2026-12-07): any `mtt-v1`/`mtt-v2` event that is
  `ANNOUNCED`/`REGISTERING`/`RUNNING` with no recorded hand 240 s after its start is `late_waiting`. The alert
  `MttStartedLate` (`infra/monitoring/tournament-rules.yml`) fires after one minute of it.
- `fn_ca_launch_health` reads its tournaments area red for any MTT still `REGISTERING` fifteen minutes past start.

Over the seven days #12858 measured, no person entered any of 139 satellites. The 45 satellites queued on
production on 2026-12-07 all had zero entrants (first start 09:45 Chicago). So with the rule on, about twenty
times a day `MttStartedLate` would have fired for twenty-five minutes and launch health would have read red for
fifteen, for events that were doing exactly what they were told. An alarm that is on most of the day is an alarm
that gets muted (CLAUDE.md 10.84).

A second, smaller defect in the same path: each declined ask counted as an empty top-up, so the event's asks backed
off to one every ten minutes. A person entering a held satellite late would have waited up to ten minutes for the
fleet to notice.

A third, in the roster read (`tournamentHumanEntry.ts`): it asked for up to 2,000 rows and called a roster
incomplete only at 2,000. PostgREST caps every response at 1,000 rows on this project without an error
(`supabase/pagination.ts`), so a roster of 1,000 or more came back as its first 1,000 rows and was read as
complete: "no person entered" could be answered from a partial read. No event the rule applies to is that large
today, so nothing was withheld; the limit is now the page itself and a full page answers "could not tell".

## What changed

- `server/src/tournament/emptyPastStartEvent.ts`: `heldForDemand` on the event and
  `HELD_FOR_DEMAND_CANCEL_AFTER_MS` (one minute). An empty event the fleet is holding its horses out of is
  cancelled one minute past its start, through the same single-flight lane and the same
  `atomic_cancel_tournament`. Every other condition is unchanged: complete roster read with nobody on it, counter
  at zero, pool not finalized, not seat-first. Every other empty event keeps the thirty-minute rule exactly.
  The thirty minutes exist so horses that can fill an event get the chance; here the fleet has already declined.
- `TournamentRecurringService.satelliteHeldForDemand`: true for two minutes after the fleet last answered "no
  horse enters: nobody has entered" for that satellite; cleared by any ask that does not decline.
- `GameServer` discovery: reads that answer for the cancel, and treats it as a deliberate wait (like an invite
  hold), so the event is asked again every 45 s instead of backing off.

Satellites on production carry `late_reg_mins = 0`, so nothing is lost by not keeping an empty one open past its
start. One minute leaves three busy-lane retries (one a minute) before the 240 s gauge reads the event.

Nothing is paid or refunded: the rule only ever applies to an event with no entrant. No horse identity is read
here (CLAUDE.md 10.5); the hold is the fleet's own registration decision.

## Proof

`server/src/tournament/aSatelliteNobodyEnteredIsCancelledAtItsStart.test.ts` drives the real
`GameServer.discoverTournaments` against the real `TournamentRecurringService` with only the database replaced:
the first pass asks the fleet and is declined, the next pass cancels through `atomic_cancel_tournament`; nothing
is cancelled inside the first minute; a satellite with a person entered is never held and never cancelled.

`server/src/services/tournamentHumanEntry.test.ts` pins the roster read: a capped page is "could not tell".

Not executed against production: the first real satellite under the rule starts after the cutover that carries
both changes.
