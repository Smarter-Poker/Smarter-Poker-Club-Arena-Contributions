# The cluster tick never breaks a table inside its human wait (2026-11-30)

Dan, 2026-11-29: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF THE HUMAN GOING BUST!! THAT CAN NEVER HAPPEN", then "IT SHOULD VARY FROM 30 MINUTES TO AN HOUR."

## What was measured (production, 2026-12-01 05:00-05:45 UTC)

- Since 20261129220330 installed, 1,967 cash tables closed. One closed inside a person's wait: Lightning PLO4 0.25/0.50 table `c168713a`. A person played 23 hands and left at 23:11:02Z. The game turned Lightning off at 23:28:48Z, and the cluster tick broke the table at 23:29:48Z (`table_break_started`), 18.8 minutes later.
- Over the last 7 days the tick broke 23 tables a person had sat at, 15 of them inside the table's wait and 4 within 5 minutes.

## Cause

20261129220330 put the wait into the hourly cap, and the engine's plan (`humanDepartureDwellMinutes`) carries it too. The consolidation break inside `fn_cash_cluster_tick_uncapped` is a third closer, and it never read the wait. Its candidate is the emptiest, newest live table other than the front table; in a non-Classic game it may even be a table a person is sitting at.

## Change (20261201054411)

- `fn_cash_table_holds_its_human(table, now)` holds the rule in one place: a person is seated, or the table's last person left less than `fn_cash_human_departure_dwell(table)` ago.
- The tick's break candidate excludes every table that holds its human, and a break notice (`break_eligible_since`) armed on such a table before its person sat is cleared each pass. Without that, the table would break the instant its wait ran out, with no 60 second / 5 minute notice of its own. Nothing else in the tick changes. The replaced block is matched by md5 and must appear exactly once, so a drifted tick fails closed.

## Why it broke, and the hardening

The Nov 29 fix guarded the closers that had been seen breaking tables and assumed that was all of them. Every closing path now reads the same wait, through `fn_cash_human_departure_dwell`. `scripts/ci/test-the-tick-never-breaks-a-table-inside-its-human-wait-postgres.py` (29 checks, chained into `test-hourly-cash-caps-postgres.py`) proves red before, green after, both edges of the wait, seated person and seated Horse, and drift and replay failing closed. `tests/the-tick-never-breaks-a-table-inside-its-human-wait.law.test.ts` fails the build if the guard is removed.
