# The cash floor follows live humans (2026-12-07)

Migration `20261207164110_the_cash_floor_follows_live_humans.sql`. Owner cost
programme: stop dealing horse-only cash hands that nobody is around to join.

**The rule is built, proved and installed switched OFF.** Nothing changes on
the floor until the switch below is turned on. Why it is off is under "The
player cost"; it is a decision for the lead, not a default.

## What the rule does when it is on

The number of horse-only cash tables follows the clock alone today: 4 in every
Chicago hour, 2 from 04:00 to 08:59. With the rule on, that schedule is the
ceiling.

- Nobody on the cash floor: 2 tables (the quiet level). Outside 04:00-08:59
  those two are the Classic 1/2 No Limit and Classic 1/2 PLO4 tables the
  2026-11-05 ruling reserves, so that ruling is still met at every hour.
- A person on the cash floor: the ceiling, at once. A person is exactly what
  `fn_cash_hourly_table_census` already calls a human table: a human seated at
  an open cash table, or a table whose last human left less than its 30-60
  minute dwell ago. Horse activity is never read.
- After the last human table's dwell ends the cap goes down one table per 15
  minutes (4, then 3, then 2). The existing floor pacing still spaces any two
  closures 2 to 4 minutes apart.
- 04:00-08:59 is unchanged (the ceiling there is already 2).
- `target_min`, which only the alarms and telemetry read, follows the live cap
  down at once (cap minus 1) and back up only after a person has been on the
  floor for 15 minutes, so a floor that was just asked to grow is not paged
  for not having grown yet.

What stays true for a person either way: a table with a human on it is
admitted whatever the cap says (`fn_cash_hourly_table_admissions`), a
human-started table is on top of the cap, a table a human left under 30 minutes
ago is never closed, horses join a person's table on the same 3 to 7 minute
pacing as before, and hands are dealt at the same speed.

## The player cost (why it installs off)

Production, read-only, the same 30 days: of 846 human cash sessions, 112 began
while this rule would have had the floor lowered. 17 of those joined a table
that was already dealing, and 14 of the 17 were not one of the two ruled 1/2
games (PLO5 1/2 six times, No Limit 0.05/0.10 four times, four other games once
each). At the quiet level those tables are not running. So about one arriving
person every two days would have to start the table and wait for horses (the
usual 3 to 7 minutes) where today they sit straight into a running game. The
owner's standing rule is that nothing makes a real player wait longer, and the
saving below is small, so the rule ships off. Method: `cash_player_session`
rows of non-horse profiles; "lowered" means no human cash hand in the 45 minutes
before the session opened, outside 04:00-08:59; "already dealing" means a hand
at that table in the 5 minutes before. Caps were higher than 4 for most of
those 30 days, so more games were running then than the schedule keeps now.

A quiet level of 3 (`quiet_tables = 3`) keeps one more game running for about
half the saving.

## Why 2 and not 1

The engine's alarms read `target_min` and clamp it to at least 2
(`DealRateVerifier` `FLEET_FLOOR_TABLES`, `StableHand` `NIGHT_MIN_OPEN_TABLES`,
alert `HorseFleetNotSeated` fallback `< 8`). A floor of 1 would page exactly as
the 2026-12-05 cap change did (critical for 2h 17m). The quiet level is the same
cap (2) and minimum (1, clamped to 2) the floor already runs every night from
04:30 to 08:59, so no alarm sees a number it does not already see every day.

## What it saves (measured, with the method)

Production, read-only, 2026-12-07 about 11:00 Chicago:

- `hand_history`, cash (`tournament_id IS NULL`) and `has_human`, the last 30
  days cut into 8,640 five-minute buckets: a person was dealt a cash hand in
  51.6% of them.
- Replay: for each bucket the ceiling is 4 (2 in 04:00-08:59); the cap is the
  ceiling until N minutes after the last bucket with a human hand, then one
  table lower per 15 minutes, never below 2. Horse-only table-hours a day:

  | hold N         | table-hours/day | saved/day | rises in 30 days |
  | -------------- | --------------- | --------- | ---------------- |
  | fixed schedule | 86.0            | 0         | 0                |
  | 30 min         | 76.4            | 9.6       | 122              |
  | 45 min         | 78.1            | 7.9       | 102              |
  | 60 min         | 79.5            | 6.5       | 87               |

  The real hold is each table's own dwell, 30 to 60 minutes, so expect about
  7.9 table-hours a day (9%), between 6.5 and 9.6.

- Hands: 2026-12-07 09:30-11:30 Chicago, 4 horse-only tables dealt 342 hands,
  42.75 per table-hour. 7.9 table-hours is about 340 hands a day (280 to 410),
  about 51 MB of WAL a day at 150 KB a hand.
- Limits of the replay: it reads "a human was dealt a hand", the rule reads "a
  human is seated or a table is inside its dwell". A person seated and not
  dealt in keeps the ceiling, so the real saving is at or slightly under these
  numbers. This is a small saving; most horse-only cash hours already have a
  person nearby.

## Cost of the read

One pass over the open cash tables (44 rows through `idx_tables_platform_open`),
their live seats and those seats' profiles. Production, `EXPLAIN (ANALYZE)` of
that statement: 4.1 ms execution, 379 buffer hits, no disk reads. The slot plan
(43.6 ms measured the same minute) asks the range twice a pass (once itself,
once through `fn_cash_hourly_ruled_games`), so expect a few milliseconds more a
pass. Local Postgres 16 with production's row counts (1,140,000 tables, 44 open
cash; 3,300,000 seats, 182 live; the same partial indexes), mean of 2,000
calls of the range: 1.12 ms before, 2.18 ms switched on, 1.63 ms switched off;
the presence statement alone 0.55 ms, 144 buffer hits. Switched off, the
presence read is not executed.

## Switch

`public.cash_floor_presence_policy`, one row: `enabled` (installed `false`) and
`quiet_tables` (2; the row refuses less than 2).

On (data only, no DDL, effective on the next read; ship it as a one-statement
migration through protected main):

```sql
UPDATE public.cash_floor_presence_policy SET enabled = true, updated_at = now() WHERE id;
```

Off again:

```sql
UPDATE public.cash_floor_presence_policy SET enabled = false, updated_at = now() WHERE id;
```

Off, or with the row missing, `fn_cash_hourly_table_range` returns exactly the
fixed schedule at every instant (proved at all 672 quarter hours of a week, as
installed, switched off, and with the row deleted).

## Undo

It installs off, and off is today's behaviour. To remove it entirely, reinstall the body of
`fn_cash_hourly_table_range` from `20261207045821`, then drop
`public.fn_cash_floor_live_cap(integer, timestamptz, timestamptz)` and
`public.cash_floor_presence_policy`.

## Known limits

- Platform-wide presence (lobby, `profiles.last_seen`) is not read: nothing
  indexed answers "who was here most recently" cheaply. Cash presence only.
- The fall is timed from the open table that still carries its
  `last_human_seen_at`. If that table itself is closed during the fall, the cap
  goes straight to 2; the two closures are still 2 to 4 minutes apart.
- For up to 15 minutes after a person arrives or leaves, the alarm minimum can
  read lower than the schedule's (never higher).
- A named instant more than 2 minutes from the present reads the schedule.

## Verify after install (read-only)

```sql
SELECT enabled, updated_at FROM public.cash_floor_presence_policy;
SELECT * FROM public.fn_cash_hourly_table_range();
SELECT * FROM public.fn_cash_floor_live_cap(4, clock_timestamp());
SELECT count(*) FILTER (WHERE humans > 0) AS human_tables, count(*) AS tables
  FROM public.fn_cash_hourly_table_census();
SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));
```

As installed (off) the range reads the schedule: `table_cap` 4 and `target_min`
3 outside 04:00-08:59. Once switched on, with no human table and outside
04:00-08:59 it reads `table_cap` 2 within 15 minutes of the last dwell ending
and the census settles at 2 horse-only tables; with a human table it reads 4.

Proof: `scripts/ci/test-the-cash-floor-follows-live-humans-postgres.py` (120
checks). Law: `tests/the-cash-floor-follows-live-humans.law.test.ts`.
