# Cash tables follow human play (2026-12-03)

Dan, verbatim: "WE STILL HAVE WAY TOO MANY CASH GAMES RUNNING AT ALL HOURS ...
WE ARE GETTING KILLED WITH SUPABASE BILLING FOR ALL THE SERVER AND REAL TIME.
... SIGNIFICANTLY REDUCE THE AMOUNT OF TABLES RUNNING WHEN HUMANS ARE NOT
ONLINE, OR ONLY A HANDFULL ARE LIVE ... NOTHING SHOULD CHANGE FOR TOURNAMENTS,
JUST CASH GAMES." He approved the plan the same afternoon and ordered it built.

## What was measured (production, read-only)

- 30 days of human cash hands (2026-11-04 to 2026-12-03, Chicago): 102 humans.
  The most cash tables with a human on them at one moment (5-minute buckets),
  per hour of day: 4 3 3 3 2 3 2 3 2 4 3 3 4 4 3 3 5 6 5 5 4 5 6 5 (hours 0-23).
  The hourly average was 0.5 to 2.4 tables.
- 7 days of all cash hands: 404,209, of which 8,741 (2.2%) had a human.
  Horse-only cash hands were 46% of every hand dealt on the platform.
- The number of cash tables dealing at once tracked `fn_cash_hourly_table_range`
  exactly: about 40 from 20:00 to 22:59 on weekdays, 54 at the weekend peak,
  5 to 8 overnight. The floor followed a fixed curve, not demand.
- 44% of last week's human cash sessions started at a table that was not
  already dealing, so humans do not need a horse table waiting for them.

## What changed (20261203194215)

1. `fn_cash_hourly_table_range` weekday caps, Chicago hours 0-23:
   `5 4 4 3 3 3 3 3 3 4 4 4 5 5 5 5 5 6 6 6 6 7 7 6` (112 table-hours a day),
   replacing `25 18 18 8 7 6 6 7 11 13 16 17 17 18 18 18 20 22 30 33 40 40 40 29`
   (477). The approved plan kept two tables above the 30-day maximum of human
   tables in each hour (169 table-hours); Dan then ordered another third off
   ("i would even cut the cash games by 33% more then your suggestion... we
   don't need this many running for a hand full of humans"). The cap only limits
   horse-only tables: a human who starts a table is always admitted on top of it
   (20261116153902). Weekends stay `ceil(weekday x 1.33)` (Dan, 2026-11-29),
   and the quarter-hour step-down is unchanged. A table with a human on it, or
   one a human left under 30 minutes ago, is never counted against the cap or
   closed; the existing drain order walks the surplus down and horses already
   seated finish and leave normally. Tournament and Spin tables are not in the
   census, so tournaments are untouched.
2. The Midway Union horse fleet policy `occupancy_bias` goes from 2.0 back to
   1.0. The 2.0 was set on 2026-10-23 so the Lightning test games could reach 50
   horses; that test is over.

Expected effect: about 76% fewer cash table-hours, roughly 43,000 fewer
horse-only cash hands a day, which is about 35% fewer hands across the whole
platform and the same share of hand-driven database writes and storage growth.

## Proof

- `scripts/ci/test-cash-tables-follow-human-play-postgres.py` (chained from
  `scripts/ci/test-hourly-cash-caps-postgres.py`): installs the live body,
  checks the pinned md5 matches production (`e77d635d...`), then proves every
  weekday and weekend hour, the headroom rule, the step-down, both DST Sundays,
  the policy row, grants, `@live-proof`, and that a replay fails closed.
- `tests/cash-tables-follow-human-play.law.test.ts` pins the schedule and the
  headroom rule.

## Related lanes from the same order

- Lightning pools that run around the clock for horses only, Spins and Sit and
  Gos (Dan asked for the same cut there), and per-hand table retention for the
  2 TB database, are separate pull requests.
