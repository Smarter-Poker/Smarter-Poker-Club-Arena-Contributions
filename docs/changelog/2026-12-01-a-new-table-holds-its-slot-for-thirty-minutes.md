# A new table holds its slot for thirty minutes (2026-12-01)

Dan, 2026-12-01 09:19 Chicago: build the churn fixes (an extra Classic table that vanishes minutes after it opens; an unpopular Lightning game that fills, switches on and is drained minutes later).

## What was measured (production, 24 hours to 2026-12-01 15:00 UTC)

- 129 hourly-cap closures; 30 closed a table under 15 minutes old and 40 under 30 minutes.
- 28 of the 30 were a popular game's new feeder (PLO6 0.10/0.25, PLO4 0.25/0.50, PLO5 1/2 Madness, NLH 0.05/0.10 and others), closed 4 to 8 minutes after opening, with the hour's cap unchanged. None had a person waiting and none was sat at by a person.
- 25 of the 30 had another table open during their short life. At 18:07:02 Chicago PLO6 0.10/0.25 (15 tables played by people in 7 days) and NLH 0.05/0.10 (22) each opened a feeder. Both seated, the floor went one over, and PLO6's 5-minute-old feeder ranked worst and was closed at 18:12:27.
- NLH 0.50/1.00 Lightning filled to five, switched to Lightning at 19:20 and its only table was drained at 19:22.

## Cause

20261129225316 lets an empty table that outranks the worst kept Horse-only table take a slot at a full cap; the worst table then ranks past the cap and closes. It never asked how long that worst table had run, so the victim of an arrival was often a table that had itself arrived minutes earlier.

## Change (20261201152918)

- `fn_cash_hourly_table_settle()` is 30 minutes, the one place the number lives. A table that has run that long is settled.
- `fn_cash_hourly_slot_plan` gains `settled`. An empty table yields (takes a slot by rank) only when the worst kept table, the one it would push past the cap, is settled. `fn_cash_hourly_feeder_admissible`'s ranked branch asks the same question. A popular game's next table may wait up to 30 minutes for that.
- The drain is untouched (`fn_cash_hourly_table_excess`, `fn_cash_hourly_table_drain_candidate`): when the floor goes over for any other reason (the hour's cap steps down, a person's table returns to the Horses) it still closes the worst ranked table, so the most played games keep their tables first. The rank is unchanged and a person is never gated.
- Rejected on review: an earlier draft of this PR drained settled tables before young ones. At an hour's cap step that would close a settled table of the most played game to keep a young table of a game nobody plays, inverting the rank Dan set. It never merged.

## Not changed, and why

The Lightning matcher's `CASH_HOURLY_CAP_DRAIN` holds only the pool players anchored to the single table about to close (`fn_cash_hourly_table_drain_candidate`), so the pool finishes its hand and the table closes; on 2026-11-30 that took 17 seconds. That is the intended close, not a stall.

## Why it broke, and the hardening

The ranking decided who deserves a slot but never protected a slot that had just been given, so an arrival could take it back within minutes. `scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py` (33 checks, rebuilt on production's installed chain from the popular-games proof's own setup, chained into `test-hourly-cash-caps-postgres.py`) proves red before, green after, the untouched drain (no rank inversion), the feeder opener, drift and replay. `tests/a-new-table-holds-its-slot-for-thirty-minutes.law.test.ts` fails the build if any of it is removed.
