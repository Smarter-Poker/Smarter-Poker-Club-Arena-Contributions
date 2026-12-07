# Cash caps follow human play, round 3 (2026-12-06)

The owner asked for the number of horse-only cash tables to be cut again to lower
the Supabase bill. This lowers the hourly cap of horse-only cash tables in every
Chicago hour that still ran more than the measured human play needs. Horses are
players; a horse-only table is a table with no human seated and none who left in
the last 30 minutes.

## Measured (production, read-only, 2026-12-06 22:55 Chicago)

`hand_history` cash hands (`tournament_id IS NULL`), Chicago hours
2026-12-04 00:00 to 2026-12-06 22:59 (71 hours):

- Hours with no human hand at all still dealt 136 to 702 cash hands, every one
  horse against horse (2026-12-04 05:00-11:59: 242 to 313 an hour on 3 to 4
  tables; 2026-12-06 21:00: 702 hands on 9 tables).
- Distinct cash tables that dealt a human in during one clock hour: 0 in 24
  hours, 1 in 26, 2 in 16, 3 in 4, 4 in 1. Never more than 4.

## What changed (20261207045821)

One function, `public.fn_cash_hourly_table_range`. No table DDL, no hot-table
lock, no money moved.

| Chicago hour      | old weekday | old weekend | new, every day |
| ----------------- | ----------- | ----------- | -------------- |
| 00:00             | 5           | 6           | 4              |
| 01:00-02:59       | 4           | 4           | 4              |
| 03:00             | 3           | 3           | 4              |
| 04:00             | 3           | 3           | 2              |
| 05:00-08:59       | 2           | 2           | 2              |
| 09:00-11:59       | 4           | 4           | 4              |
| 12:00-16:59       | 5           | 6           | 4              |
| 17:00-20:59       | 6           | 7           | 4              |
| 21:00-22:59       | 7           | 8           | 4              |
| 23:00             | 6           | 7           | 4              |
| table-hours a day | 108         | 121         | 86             |

- Minimums stay one below the cap.
- Weekends stay `floor(weekday x 1.2)` exactly (Dan, 2026-12-03: at most 20%
  more). At caps of 2 and 4 that is 2 and 4, so Saturday and Sunday now run
  the weekday numbers. The 20% ceiling is still enforced inside the function.
- The quarter-hour step-down is unchanged: 04:00 goes 4 to 3 to 2 (3 until
  04:29, 2 from 04:30), never all at once at the top of the hour.
- One hour rises: 03:00-03:59 goes from 3 to 4, for the reason in the ruling
  section below. No other hour rises.
- Everything in the function outside the four arrays and its leading comment is
  byte-for-byte the 20261205234624 body. Grants are restated unchanged.

## What did not change

- The cap only limits horse-only tables. A human who starts a table is always
  admitted on top of it, and a table with a human on it, or one a human left
  under 30 minutes ago, is never closed.
- Tournaments and Spins are not in the census and are untouched.

## Engine and alarms: checked, no change needed

A cap change on 2026-12-05 paged CRITICAL for 2 h 17 m because engine constants
assumed a floor of 3 (`2026-12-06-fleet-floor-honours-designed-cash-cap.md`).
Checked for this change:

- The lowest cap is still 2. `FLEET_FLOOR_TABLES` (DealRateVerifier) and
  `NIGHT_MIN_OPEN_TABLES` (StableHand) are 2 and the `HorseFleetNotSeated`
  fallback is under 8 seated horses; `tests/fleet-floor-honours-designed-cash-cap.law.test.ts`
  passes against the new arrays.
- The engine does not hold an hourly curve of its own. `DealRateVerifier`,
  `StableHandSnapshot` and the `poker_fleet_floor_target_tables` gauge read this
  function's `target_min` on every check and clamp it to at least 2, so the
  floor alarms follow the new lower minimums the moment the migration installs.
  The new evening floor is 3 tables (was 6) and 12 seated horses (was 24); it
  is the same 3 tables in every hour outside 04:00-08:59.
- `HorseFleetCollapsed`, `HorseCashActionsStopped` and `ClassicCashFloorDark`
  fire on zero, not on a count. `HorseFleetThroughputRelativeDrop` only judges
  when the six-day same-hour mean is above 0.5 hands a second (1,800 an hour);
  the cash floor has dealt 136 to 1,000 hands an hour since 2026-12-03 17:00, so
  a baseline that high can only come from days before the cost programme, against
  which the old caps already read under half.
- `scripts/audit/cash-floor-health.py` checks that the Stable Hand seat ceiling
  covers `cap x 4`; a lower cap only makes that easier.

So this is a database-only change. No engine release is needed and none is
waiting on a cutover.

## The 2026-11-05 ruling on the two 1/2 games

Ruling: at least one Classic 1/2 No Limit game and one Classic 1/2 PLO game run
at all hours except 4 AM to 9 AM Chicago.

- Nothing in the database or the engine reserves a slot for either game. Which
  games hold the horse-only slots is decided by human play
  (`fn_cash_hourly_slot_plan`, 20261205145812: every played game gets one table
  before any game gets two, most played first).
- Today that order is PLO5 1/2 Madness (27 human tables in 7 days), NLH
  0.05/0.10 Classic (25), NLH 1/2 Classic (12), then PLO4 0.25/0.50 Lightning
  (8). Measured in 5-minute buckets from 2026-12-05 10:30 to 2026-12-06 22:55
  Chicago, PLO5 1/2 Madness and NLH 1/2 Classic both dealt in every bucket of
  every hour outside 05:00-07:59, apart from single buckets at the three-hourly
  engine cutovers. That includes 2026-12-06 03:15-04:59, which already ran at
  cap 3.
- PLO4 1/2 Classic dealt no hand in the 54 hours checked, at caps of 4 to 8. If
  the ruling means four-card PLO, it is not met today at any cap and this change
  does not alter that. PLO5 1/2 Madness is the 1/2 PLO game that runs.
- The new cap-2 hours are exactly 04:00-08:59, the exempt hours. Every other
  hour runs 4.

Why 4 and not 3 (decided 2026-12-07 00:45 Chicago, before this installed): a
companion change reserves one horse-only slot each for NLH 1/2 Classic and PLO4
1/2 Classic outside 04:00-08:59, so the ruling stops depending on the popularity
order. With cap 3 that would leave one slot chosen by human play, and PLO5 1/2
Madness, the most played human cash game, would lose its horse table in 13 hours
of the day. Cap 4 keeps two such slots in every hour outside 04:00-08:59. The
first draft of this change ran 3 in most hours (73 table-hours); it was never
installed.

## Proof

- `scripts/ci/test-cash-caps-round-three-postgres.py` (1,128 checks, chained
  from `scripts/ci/test-hourly-cash-caps-postgres.py`): the pinned preimage
  equals production's live md5 `9c52022e` (read from production 2026-12-06 22:53
  Chicago), RED before (a weekday 21:00 ran 7, a Saturday 8), every weekday and
  weekend quarter-hour, the lowest cap of the week, both DST Sundays, grants,
  `@live-proof`, and a replay fails closed. Post-image md5 `9dd3a1ca`.
- `tests/cash-caps-follow-human-play-round-three.law.test.ts`.
- `tests/cost-programme-invariants-never-regress.law.test.ts` tightened to 86
  table-hours, no hour above 4, and never below 2.
