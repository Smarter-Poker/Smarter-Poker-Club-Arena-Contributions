# tests/weekends-run-at-most-twenty-percent-more.law.test.ts

Dan 2026-12-03: Saturday and Sunday run at most 20% more cash tables than the same weekday hour ("DON'T GO NUTS AND ADD A SHIT TON OF TABLES ON THE WEEKEND"). fn_cash_hourly_table_range runs floor(weekday x 1.2) and enforces it as a ceiling (125 weekend table-hours against 112 weekday). Replaces the 2026-11-29 third-more rule. Native proof: scripts/ci/test-weekends-run-twenty-percent-more-postgres.py.
