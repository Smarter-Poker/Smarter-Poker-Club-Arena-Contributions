# An engine alert says whether a player connection was observed (2026-12-05)

On December 4 from 08:10:49 to 08:11:30 Chicago the outside watcher's reads of
`https://engine.smarter.poker/health` failed for 41 seconds (incident
`937401d7-0ad1-4fb2-866a-c6d7ad7fe273`, `ca_engine_crash_events` id 11).
`20261205210935` recorded that the engine itself kept serving. The incident
still could not answer the player's question: could anyone open a table?

That question is already asked from outside every five minutes. The World Hub's
`table-socket-probe` signs in, opens a real WebSocket to a table that is
dealing, waits for the first `SNAPSHOT` and writes one row to
`public.probe_heartbeats` (`docs/REALTIME-CONNECTIONS-PROGRAMME.md`, phase 6).
Read from production on December 5, it ran at 08:08:01 Chicago (heartbeat
99496, ok, snapshot in 608 ms) and at 08:13:01 (heartbeat 99497, ok, snapshot
in 573 ms). Neither ran inside the 41 seconds, and nothing on the incident
said so.

## What changed (migration `20261205235402`)

- `smarter_private.ca_engine_crash_player_path`: one row per alerted crash
  event, written once. It holds the interval, the probe samples around it (the
  nearest that ended before it, every one whose own run overlapped it, the
  first that started after it) and one observation: `player_connected`,
  `player_connection_failed`, `mixed` or `unobserved`. An interval with no
  sample inside carries the words "player connection unobserved during this
  interval". A run the probe itself marked skipped (the announced break, an
  owner floor park) is listed and not counted. The table refuses UPDATE and
  DELETE.
- The record is written when the first `table-socket-probe` sample after the
  interval arrives: an AFTER INSERT trigger on `public.probe_heartbeats`, for
  that probe's rows only, records every recovered alerted event of the live
  watch that has no record yet. The incident the event's own alert opened gets
  one appended `engine_crash_player_path` event.
- `smarter_private.ca_engine_crash_incident_outcomes` gains `player_path`,
  `player_path_samples_inside` and `player_path_evidence` after its existing
  columns. An incident whose event has no record yet reads `pending`.
- History: event 11 gets its record from heartbeats 99496 and 99497 and reads
  `unobserved`. The install is refused if production's probe rows around that
  interval are not exactly those two.

## What did not change

`fn_ca_engine_crash_watch_step`, the 15 second tick, the critical page and its
text, the classes, the 15-minute grouping, the thresholds, the quiet windows
and every schedule: the migration defines none of them. The probe, its five
minute cadence and its runner are untouched. A page never waits for a probe
sample, because the record is written later by the probe's own insert, and the
trigger catches its own errors so a heartbeat is never refused.

## Why no extra probe run is requested on the first failed read

A 41 second outage falls between two samples five minutes apart most of the
time, so a run requested at the first failed health read would capture the
player path. It was evaluated and not built here. The probe's runner is the
World Hub route `/api/cron/table-socket-probe`; the only thing that calls it is
the OpenClaw dispatcher's own clock, authenticated with the World Hub's cron
secret. The watcher that sees the failed read runs inside this database, which
holds no credential for that route, and the dispatcher takes no requests.
Asking for a run from this repository would need that secret copied into the
database or a poller added to the dispatcher, and neither is allowed. A
request the route itself could verify (a single-use request row this database
writes and the route claims before running) would reuse the probe and its
runner with no schedule and no new process, but it is a World Hub change to
how a cron route authenticates, outside this repository.

## Proof

- Local PostgreSQL 17 harness (stub tables, the real grouping trigger and the
  `20261205210935` view): empty schema, in-migration probe and the verify
  query (`VERIFY PASSED: 20 checks held`); a seeded copy of events 10 and 11,
  incident 937401d7 and the real heartbeats (event 11 row byte-identical
  before and after, record `unobserved` with heartbeats 99496 and 99497,
  incident event appended, live proof true); and a seeded copy with one more
  sample inside the interval (install refused, everything rolled back).
- Verify query for the rehearsal copy:
  `scripts/dev/rehearsals/20261205235402_an_engine_alert_says_whether_a_player_connection_was_observe.verify.sql`.
- Law: `tests/an-engine-alert-says-whether-a-player-connection-was-observed.law.test.ts`.
