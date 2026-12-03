# server/src/services/weekendsRunAThirdMoreTables.law.test.ts

Dan 2026-11-29: Saturday and Sunday always run at least 33% more cash tables than weekdays. fn_cash_hourly_table_range reads a weekend schedule (every weekday number times 1.33, rounded up) on the Chicago Saturday and Sunday; the weekday schedule that file carries is the 2026-11-16 owner numbers, superseded on 2026-12-03 by the human-play schedule (tests/cash-tables-follow-human-play.law.test.ts), which keeps this third-more rule. Native proof: scripts/ci/test-weekends-run-a-third-more-tables-postgres.py.
