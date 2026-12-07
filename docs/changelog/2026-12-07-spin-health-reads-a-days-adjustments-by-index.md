# Spin health reads a day's adjustments by index (2026-12-07)

The World Hub's spin-sweep cron read `v_spin_reserve_health` and hit the 8 s
statement timeout, so it answered 500 before writing its heartbeat. One scan was
7.1 s of the 7.1 s read: a day of `adjustment` rows looked up through an index
that leads with `club_id`.

`20261207181150_spin_health_reads_a_days_adjustments_by_index.sql` adds a partial index on those rows
only, built concurrently. `tests/unit/spinHealthAdjustmentIndex.test.ts` pins it.
World Hub #3762 fixed the heartbeat's refused status and the 1,000-row cut-off in
the same job; this is the slow read that still stopped it.
