# tests/the-weekday-early-morning-runs-two-cash-tables.law.test.ts

2026-12-05 (Dan's Supabase cost order, round 2): weekday 05:00-08:59 Chicago run 2 horse-only cash tables, not 3, because across 30 days a second simultaneous human cash table appeared in under 5% of those hours' 5-minute buckets (03:00-04:59 at 8.7-11.4% keep 3). Every other weekday hour is unchanged, weekends stay floor(weekday x 1.2), humans always get a table on top of the cap. Native proof: scripts/ci/test-weekday-early-morning-two-tables-postgres.py.
