# The BBJ meter reads only the pools that can have moved (2026-12-05)

Lane: Supabase cost reduction round 2, long jobs and cron (wt2-long-jobs-cron).

## What was measured (production, 2026-12-05)

- `rake-bbj-invariant-audit-hourly` (cron 155): 43-44 s per run, 24 runs, 1,040 s of DB time a day.
  `fn_rake_bbj_invariants(2)` is 1.6 s of that; `fn_bbj_reconcile_all()` is the rest.
- `fn_bbj_reconcile_all()` re-read all 4,536 active BBJ pools every hour (about 9 ms each: a
  cumulative read of every leg since the pool opened) and wrote one `ca_bbj_pool_snapshots` row
  per pool per hour: 4,531 rows an hour, 108,744 a day, into a table of 3.79M rows and 1,273 MB.
- 37 pools had any bbj ledger leg in the last 24 hours, and 1 of 4,531 had banks different from
  its last reading.

## What changed

Migration `20261205185931_the_bbj_meter_reads_only_pools_that_moved.sql` declares the meter's
loop as `fn_bbj_meter_read_moved_pools()` and points `fn_rake_bbj_audit` (its only caller, cron
155) at it; the audit body is otherwise byte-identical to production. `fn_bbj_reconcile_all()` is
left exactly as it is (a full read, still callable by hand): the band-aid gate refuses any
redefinition of a name carrying `reconcile`, and adding this detector to the debt allowlist (which
may only get shorter) would be wrong, because it repairs nothing and moves no money. A pool is not read again (and no row is written) when a new reading
would repeat its last one: the last reading is a regular reading on the current basis, under a
day old, no bbj write failure followed it, the three banks equal it, and no bbj leg to or from
the pool was created after six hours before it (the straddle margin; `created_at` is a
transaction's start). Every pool is still read in full at least once a day; a write failure still
reads every pool. `fn_bbj_reconcile`, the growth test, the kill switch, the incident and the
`ca_detector_runs` row are unchanged. The result and the detector run gain `unchanged`.

The selection, run as one set query on production: 217 ms for all 4,536 pools, choosing 7.

## Proof

- `scripts/ci/test-bbj-meter-reads-only-what-moved.py` (workflow `the-bbj-meter-reads-only-what-moved.yml`): the byte-exact production
  predecessor and the new meter replay one history in two databases (idle pool, legitimate drop,
  a leak growing twice, a leg without a bank, two straddling legs, a write failure, a quiet hour,
  a day-old reading, a lone promo bank move). Every run's incidents, kill-switch calls, alerts and
  residues are identical; the new meter reads only the pools that moved and wrote 33 readings
  where the predecessor wrote 56.
- `tests/the-bbj-meter-reads-only-pools-that-moved.law.test.ts` pins the skip conditions, the
  unchanged decisions, the grants and the CI step.

## Expected after

About 2-3 s per run instead of 43 s, and tens of snapshot rows an hour instead of 4,531, plus one
full read per pool per day (all pools share the hour of their last full read, so one run a day
reads every pool).
