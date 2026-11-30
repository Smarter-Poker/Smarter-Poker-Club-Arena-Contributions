# A table never breaks within 30-60 minutes of its last human

Owner, 2026-11-29 15:53 Chicago: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF
THE HUMAN GOING BUST!! THAT CAN NEVER HAPPEN AND WE HAD RULES IN PLACE TO
PREVENT THAT". 16:02: "30 MINUTES IS FINE AND WHAT IT SHOULD BE, NEVER BEFORE
THAT...". 16:05: "NOT A FLAT, A MINIMUM... IT SHOULD VARY FROM 30 MINUTES TO AN
HOUR."

## What happened

PLO5 1/2 Madness (table 9a8d34f8). WooWoo busted in hand 61416959 (ended
21:50:04Z) and stood up at 21:50:10Z. The next hand was Horse-only. At
21:50:42Z the engine's hand-boundary call to `fn_cash_hourly_table_close`
cashed out the five Horses (each credited once) and closed the table; the
cluster tick opened an empty Main 1 and the game went dormant.

## Why the old rule did not stop it

The 2026-11-11 "20-30 MINUTE MINIMUM TIME TO BREAK A GAME" rule lived only in
the Horse seating plan (`HorseUnionCashPlan.withinHumanDepartureDwellFor`). The
hourly cash table cap added on 2026-11-16 protected a table only while a person
was seated: `fn_cash_hourly_table_census` counted the table as Horse-only the
instant he stood up, `fn_cash_hourly_table_drain_candidate` chose it as excess
(3 PM cap 18), and the close ran at the next hand boundary. Since 2026-11-16 the
cap closed 182 of 542 tables within 30 minutes of a human leaving, 164 within
five minutes.

## The fix

- `public.fn_cash_human_departure_dwell(table)`: the one wait, 30 to 60
  minutes, fixed per table, `30 + md5(id || ':human_departure_dwell')` first 32
  bits mod 31. The engine's `humanDepartureDwellMinutes` is the same arithmetic
  (min 30, max 60).
- `fn_cash_hourly_table_census`: a table whose `last_human_seen_at` is inside
  its wait counts as a human table, so drain, excess, admissions and close all
  protect it as they protect a seated person; a Lightning pool is protected
  whole. Same plan and cost as before (about 9 ms live).
- `fn_cash_hourly_table_close`: refuses such a table with reason
  `human_departure_dwell`; drain_candidate is still re-read under its locks.
- Engine variety drain (`HorseVarietyFirst.varietyDrainDecision`): never
  releases a table a person left inside its wait, and stops releasing one when
  that happens (`personLeftWithinDwellAt`, wired in `HorseFleetManager`).

`tables.last_human_seen_at` is stamped at every human seat event by
`zz_note_human_seat_seen`; it covered 125 of 125 human cash departures in the
last seven days.

## Proof

- `scripts/ci/test-a-table-keeps-its-last-human-postgres.py` (35 checks, run
  from `test-hourly-cash-caps-postgres.py`): red before (the table a person
  left a minute ago is chosen and closed), green after, the per-table wait,
  expiry, Lightning, ACLs, live-proof and fail-closed replay.
- `server/src/services/aTableNeverBreaksWithinItsHumanDwell.law.test.ts`: the
  engine and database waits agree on ids evaluated on production, the census
  and close lines, and the variety drain guard and its wiring.

The database part is live when the migration installs from main; the engine
part (30-60 minute seating wait and the drain guard) rides the next certified
engine cutover.
