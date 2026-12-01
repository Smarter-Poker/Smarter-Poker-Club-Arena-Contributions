# tests/a-new-table-holds-its-slot-for-thirty-minutes.law.test.ts

An empty table takes an hourly-cap slot by rank only when the worst kept table, the one it would push past the cap, has run 30 minutes (`fn_cash_hourly_table_settle`); the drain still closes by rank alone. Found 2026-12-01, when 30 of 129 closures in a day closed a popular game's feeder 4 to 8 minutes after it opened.
