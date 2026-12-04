# Weekends run at most 20% more cash tables (2026-12-03)

Dan, 20:14-20:15 CST: "WE DO NOT NEED 11-29 ON THE WEEKENDS. YOU CAN INCREASE
WEEKEND TABLES BY 20% FROM THERE BASE LINE ONLY." / "NO WEEKEND CAN INCREASE BY
UP TO 20% FROM WHAT IT CURRENTLY IS AT NOW FOR THE MONDAY - THURSDAY" / "DON'T
GO NUTS AND ADD A SHIT TON OF TABLES ON THE WEEKEND".

Migration 20261204021701 changes only the weekend half of
`fn_cash_hourly_table_range`: Saturday and Sunday (Chicago) now run
`floor(weekday x 1.2)` in every hour, enforced as a ceiling instead of the
2026-11-29 floor of `ceil(weekday x 1.33)`.

|                        | Weekday (unchanged) | Weekend before | Weekend now |
| ---------------------- | ------------------- | -------------- | ----------- |
| Overnight (3-8 AM)     | 3                   | 4              | 3           |
| Daytime                | 4-5                 | 6-7            | 4-6         |
| Evening peak (9-10 PM) | 7                   | 10             | 8           |
| Table-hours a day      | 112                 | 156            | 125         |

The cap still limits horse-only tables only; a human always gets a table.
Native proof `scripts/ci/test-weekends-run-twenty-percent-more-postgres.py`
(349 checks, every quarter-hour of both weekend days, both DST Sundays) and law
`tests/weekends-run-at-most-twenty-percent-more.law.test.ts`.
