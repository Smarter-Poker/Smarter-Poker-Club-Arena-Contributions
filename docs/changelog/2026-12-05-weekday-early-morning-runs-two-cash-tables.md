# The weekday early morning runs two cash tables (2026-12-05)

Round 2 of Dan's Supabase cost order: lower the weekday overnight cash cap from 3
to 2 horse-only tables in the hours where human cash play shows essentially no
use beyond one table.

## Measured (production, read-only, 2026-12-05 17:50 Chicago)

`hand_history` cash hands with a human (`has_human`, `tournament_id IS NULL`),
last 30 days, 22 weekdays, Chicago time, 5-minute buckets (264 per hour of day):

| hour | avg human tables | buckets with >=1 | with >=2 human tables | most at once | old cap |
| ---- | ---------------- | ---------------- | --------------------- | ------------ | ------- |
| 03   | 0.52             | 40.2%            | 11.4%                 | 2            | 3       |
| 04   | 0.40             | 31.1%            | 8.7%                  | 2            | 3       |
| 05   | 0.34             | 28.8%            | 4.5%                  | 3            | 3       |
| 06   | 0.26             | 22.7%            | 3.0%                  | 2            | 3       |
| 07   | 0.25             | 23.1%            | 0.8%                  | 3            | 3       |
| 08   | 0.26             | 22.0%            | 3.8%                  | 2            | 3       |
| 09   | 0.29             | 21.2%            | 6.4%                  | 4            | 4       |

Rule: a cap-3 weekday hour drops to 2 when a second simultaneous human table
appeared in under 5% of its buckets. That is 05:00-08:59. 03:00-04:59 keep 3.

## What changed (20261205234624)

- Weekday caps `5 4 4 3 3 2 2 2 2 4 4 4 5 5 5 5 5 6 6 6 6 7 7 6` (108
  table-hours, was 112); minimums stay one below.
- Weekends stay `floor(weekday x 1.2)` exactly: 121 table-hours (was 125).
- Quarter-hour step-down, the 20% ceiling, grants and output are unchanged.
- The cap only limits horse-only tables. Humans always get a table on top of it,
  and a table a human left under 30 minutes ago is never closed.
- Tournaments and Spins are not in the census and are untouched.

With 20261205145812, cap 2 gives the two most-played games one table each.
Measured today (`fn_cash_game_popularity_ranked`, human tables 7d/30d): PLO5
1/2 Madness 28/89, NLH 0.05/0.10 Classic 27/63, then NLH 1/2 Classic 12/37.
So one Omaha and one Hold'em game.

## Proof

- `scripts/ci/test-weekday-early-morning-two-tables-postgres.py` (481 checks,
  chained from `scripts/ci/test-hourly-cash-caps-postgres.py`): the pinned
  preimage equals production's live md5 `18a8d1fc`, RED before (06:30 ran 3),
  every weekday and weekend quarter-hour, both DST Sundays, grants,
  `@live-proof`, and a replay fails closed. Post-image md5 `9c52022e`.
- `tests/the-weekday-early-morning-runs-two-cash-tables.law.test.ts`.
