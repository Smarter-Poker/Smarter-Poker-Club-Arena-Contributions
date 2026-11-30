# Weekends run a third more cash tables

Owner, 2026-11-29 16:12 Chicago: "AND THIS IS SUNDAY, ITS A PRIME DAY. SATURDAY
AND SUNDAY SHOULD ALWAYS HAVE MORE TABLES THEN WEEK DAYS BE 33%."

The hourly cash table cap (`fn_cash_hourly_table_range`, 2026-11-16) had one
schedule for every day, so a Sunday afternoon was capped like a Tuesday: at
16:10 today 20 counted tables against a cap of 20, every game on one table and
16 games waiting for a slot.

Saturday and Sunday (Chicago calendar days, so Friday and Saturday nights past
midnight count as the weekend and Sunday night past midnight is Monday) now read
a weekend schedule: every weekday cap and minimum times 1.33, rounded up. Sunday
4 PM goes from 20 to 27 tables; 8-10 PM from 40 to 54. Weekday numbers are
unchanged. Every hourly door already reads this one function.

Proof: `scripts/ci/test-weekends-run-a-third-more-tables-postgres.py` (85
checks: preimage, red before, every hour of both weekend days, weekday hours
unchanged, the midnight edges, both DST Sundays, live-proof, fail-closed replay)
and `server/src/services/weekendsRunAThirdMoreTables.law.test.ts`.
