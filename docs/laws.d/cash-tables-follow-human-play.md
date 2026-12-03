# tests/cash-tables-follow-human-play.law.test.ts

Dan 2026-12-03: cash tables follow human play, not a fixed curve, cut a further third on his order ("i would even cut the cash games by 33% more"). fn_cash_hourly_table_range runs 112 weekday table-hours (was 477), never below 3 tables an hour; the cap limits horse-only tables only, so a human always gets a table; Saturday and Sunday stay at least a third higher, the quarter-hour step-down stays, and tournaments are never counted. Native proof: scripts/ci/test-cash-tables-follow-human-play-postgres.py.
