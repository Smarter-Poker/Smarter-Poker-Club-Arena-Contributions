# 2026-12-02 - Training Cache Drift Audit Inspects In Bounded Batches

## Incident

- `0e59f080-2aa7-44c1-bb60-d477c0ee631c` (`OpenClawOperationalAlert`, `job=/api/cron/training-cache-drift-audit`)

## Root Cause (Why & How It Broke)

1. **What happened:** After WH #3465 bounded `fn_training_cache_quarantine_invalid()` to 200 rows per call, `/cron/training-cache-drift-audit` passed on 2026-12-01 (when `activeRows` was 5,610) and then failed again on 2026-12-02 at 02:10 and 02:25 CST with HTTP 500 (`canceling statement due to statement timeout`, 8,314 ms / 8,544 ms).
2. **Why the system allowed it:** 41,940 `SOLVER_EXACT` rows were seeded (bringing `active` to 48,543 rows and dirty rows to 42,939). `public.fn_training_cache_run_drift_audit(date)` had two unbounded scans inside PostgREST's 8 s statement timeout:
   - `OR c.source_classification IN ('SOLVER_EXACT', 'SOLVER_AGGREGATED', 'SOLVER_DERIVED_RESPONSE', 'CHART_AUDITED')` bypassed the 32-shard schedule and forced every solver/chart row to be SHA-256 hashed and joined to `solved_spots_gold` on every run.
   - Both `inspected` and `due` scanned every dirty row (`contract_audited_at IS NULL OR contract_stamped_at > contract_audited_at`) with no `LIMIT`, so a bulk seed always timed out, rolled back, and left all dirty rows unaudited forever.
3. **Why nothing caught it sooner:** Before the 41,940-row `SOLVER_EXACT` seed, the small solver/dirty row count fit under 8 s.
4. **Guard that now refuses regression:** Migration `20261202102638` bounds per-run inspection to `LIMIT 300` dirty rows + `LIMIT 500` scheduled shard rows (proved in 1.86 s on live production with all 48,543 active rows present), removes the unbounded solver full-scan bypass, scopes counter reconciliation (`due`) strictly to `v_audited_qids`, and pins the invariant with `tests/a-bulk-seed-never-stalls-the-training-cache-drift-audit.law.test.ts`.
