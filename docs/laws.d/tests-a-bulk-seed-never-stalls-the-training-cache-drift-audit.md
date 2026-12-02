# tests/a-bulk-seed-never-stalls-the-training-cache-drift-audit.law.test.ts

Pins migration 20261202102638 (incident 0e59f080, 2026-12-02): `public.fn_training_cache_run_drift_audit(date)` caps per-run inspection to bounded dirty candidates (`LIMIT 300`) plus bounded scheduled shard candidates (`LIMIT 500`), removes the unbounded `OR c.source_classification IN ('SOLVER_EXACT', ...)` full-table scan bypass, and scopes counter reconciliation (`due`) strictly to the inspected `v_audited_qids`, keeping execution well inside PostgREST's 8-second statement timeout even after a 40k+ row bulk seed.
