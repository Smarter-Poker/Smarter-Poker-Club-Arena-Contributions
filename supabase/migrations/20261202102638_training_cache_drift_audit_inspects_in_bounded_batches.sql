-- 20261202102638_training_cache_drift_audit_inspects_in_bounded_batches.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A BULK SEED NEVER STALLS THE TRAINING CACHE DRIFT AUDIT
--
-- Incident 0e59f080-2aa7-44c1-bb60-d477c0ee631c (OpenClawOperationalAlert,
-- job=/api/cron/training-cache-drift-audit):
--
-- WHY IT REGRESSED ON 2026-12-02 AFTER WH #3465.
-- WH #3465 (20261130134010) bounded fn_training_cache_quarantine_invalid() to
-- 200 rows per call, which fixed the 2,320-row quarantine timeout on 2026-11-30.
-- However, on 2026-12-02 at 02:10 and 02:25 CST, /cron/training-cache-drift-audit
-- failed again with HTTP 500 ("canceling statement due to statement timeout",
-- 8,314 ms / 8,544 ms) after 41,940 SOLVER_EXACT rows were seeded (48,543 active
-- rows, 42,939 dirty rows).
--
-- public.fn_training_cache_run_drift_audit(date) had two unbounded scans inside
-- PostgREST's 8 s statement timeout:
--   1. OR c.source_classification IN ('SOLVER_EXACT', 'SOLVER_AGGREGATED',
--      'SOLVER_DERIVED_RESPONSE', 'CHART_AUDITED') bypassed the 32-shard budget
--      and forced all 43,010+ solver/chart rows to be SHA-256 hashed and joined
--      against solved_spots_gold on every single run.
--   2. Both `inspected` and `due` scanned every dirty row (contract_audited_at
--      IS NULL OR contract_stamped_at > contract_audited_at) with no LIMIT, so
--      a bulk seed of 42,939 rows always timed out, rolled back, and left all
--      42,939 rows dirty forever.
--
-- THE FIX.
-- Counted text edit of public.fn_training_cache_run_drift_audit(date) pinned by
-- exact pre-image and post-image hashes:
--   1. Select at most 300 dirty rows (using training_question_cache_drift_due_idx)
--      plus at most 500 scheduled shard rows (using training_question_cache_audit_shard_idx)
--      = max 800 rows per call.
--   2. Remove the unbounded OR c.source_classification IN (...) full-table bypass;
--      solver and chart rows are audited through the same dirty-first + 32-shard
--      rotation with zero drift checks weakened.
--   3. Scope counter reconciliation (`due`) strictly to the exact bounded
--      `v_audited_qids` inspected in step 1 instead of re-scanning all dirty rows.
--
-- PROVED BEFORE WRITING (2026-12-02, production, rolled-back pg_temp copy):
--   * pg_temp.fn_training_cache_run_drift_audit(DATE '2026-12-02') completed in
--     1.86 s (vs >8.5 s timeout before), status = 'healthy', rowsInspected = 800,
--     counterRowsInspected = 800, findings = [].
--
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_training_cache_run_drift_audit(date)'::regprocedure)) = 'ddbc9b4fb9cd8b0ad58a9a8adc833c18')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

DO $edit$
DECLARE
  v_fn regprocedure := 'public.fn_training_cache_run_drift_audit(date)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text[] := ARRAY[
$o0$    v_quarantined integer := 0;$o0$,
$o1$    WITH inspected AS MATERIALIZED (
        SELECT
            c.id,
            c.question_id,$o1$,
$o2$        FROM public.training_question_cache c
        WHERE c.quality_status IN ('active', 'active_fallback')
          AND (
              c.contract_audited_at IS NULL
              OR c.contract_stamped_at > c.contract_audited_at
              OR c.contract_audited_at >= v_started
              OR (
                  c.audit_shard = v_storage_shard
                  AND mod(
                      get_byte(decode(md5(c.question_id), 'hex'), 1),
                      2
                  ) = v_shard_half
              )
              OR c.source_classification IN (
                  'SOLVER_EXACT', 'SOLVER_AGGREGATED',
                  'SOLVER_DERIVED_RESPONSE', 'CHART_AUDITED'
              )
          )$o2$,
$o3$    SELECT
        count(*)::integer,
        count(*) FILTER (WHERE content_drift)::integer,
        count(*) FILTER (WHERE policy_drift)::integer,
        count(*) FILTER (WHERE classification_drift)::integer,
        count(*) FILTER (WHERE source_drift)::integer,
        count(*) FILTER (WHERE chart_source_missing)::integer,
        count(*) FILTER (WHERE lineage_gap)::integer
    INTO
        v_inspected, v_content_drift, v_policy_drift,
        v_classification_drift, v_source_drift,
        v_chart_source_missing, v_lineage_gaps$o3$,
$o4$    WITH due AS MATERIALIZED (
        SELECT c.question_id
        FROM public.training_question_cache c
        WHERE c.quality_status IN ('active', 'active_fallback')
          AND (
              c.contract_audited_at IS NULL
              OR c.contract_stamped_at > c.contract_audited_at
              OR c.contract_audited_at >= v_started
              OR (
                  c.audit_shard = v_storage_shard
                  AND mod(
                      get_byte(decode(md5(c.question_id), 'hex'), 1),
                      2
                  ) = v_shard_half
              )
          )
    )$o4$
  ];
  v_new text[] := ARRAY[
$n0$    v_quarantined integer := 0;
    v_audited_qids text[] := ARRAY[]::text[];$n0$,
$n1$    -- BOUNDED TRAINING DRIFT AUDIT (2026-12-02, incident 0e59f080):
    -- Cap dirty-row and shard-row selection per call (300 dirty + 500 shard =
    -- max 800 rows) and audit solver/chart rows through the same 32-shard
    -- rotation instead of scanning all 43k+ SOLVER_EXACT rows every run, so a
    -- bulk seed never exceeds PostgREST's 8 s statement timeout.
    WITH dirty_candidates AS MATERIALIZED (
        SELECT c.id
        FROM public.training_question_cache c
        WHERE c.quality_status IN ('active', 'active_fallback')
          AND (
              c.contract_audited_at IS NULL
              OR c.contract_stamped_at > c.contract_audited_at
          )
        ORDER BY c.contract_audited_at NULLS FIRST, c.id
        LIMIT 300
    ), shard_candidates AS MATERIALIZED (
        SELECT c.id
        FROM public.training_question_cache c
        WHERE c.quality_status IN ('active', 'active_fallback')
          AND c.audit_shard = v_storage_shard
          AND mod(
              get_byte(decode(md5(c.question_id), 'hex'), 1),
              2
          ) = v_shard_half
          AND c.id NOT IN (SELECT id FROM dirty_candidates)
        ORDER BY c.id
        LIMIT 500
    ), candidate_ids AS MATERIALIZED (
        SELECT id FROM dirty_candidates
        UNION ALL
        SELECT id FROM shard_candidates
    ), inspected AS MATERIALIZED (
        SELECT
            c.id,
            c.question_id,$n1$,
$n2$        FROM candidate_ids ci
        JOIN public.training_question_cache c ON c.id = ci.id$n2$,
$n3$    SELECT
        count(*)::integer,
        count(*) FILTER (WHERE content_drift)::integer,
        count(*) FILTER (WHERE policy_drift)::integer,
        count(*) FILTER (WHERE classification_drift)::integer,
        count(*) FILTER (WHERE source_drift)::integer,
        count(*) FILTER (WHERE chart_source_missing)::integer,
        count(*) FILTER (WHERE lineage_gap)::integer,
        coalesce(array_agg(question_id), ARRAY[]::text[])
    INTO
        v_inspected, v_content_drift, v_policy_drift,
        v_classification_drift, v_source_drift,
        v_chart_source_missing, v_lineage_gaps,
        v_audited_qids$n3$,
$n4$    WITH due AS MATERIALIZED (
        SELECT c.question_id
        FROM public.training_question_cache c
        WHERE c.question_id = ANY(v_audited_qids)
          AND c.quality_status IN ('active', 'active_fallback')
    )$n4$
  ];
  i integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '9fc4f777b03f8a8d3e63bd2954e8da19' THEN
    RAISE EXCEPTION 'preimage of public.fn_training_cache_run_drift_audit changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  FOR i IN 1..array_length(v_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, v_old[i], ''))) / length(v_old[i]) <> 1 THEN
      RAISE EXCEPTION 'public.fn_training_cache_run_drift_audit must hold edit % exactly once', i
        USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, v_old[i], v_new[i]);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'ddbc9b4fb9cd8b0ad58a9a8adc833c18' THEN
    RAISE EXCEPTION 'post-image of public.fn_training_cache_run_drift_audit is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END
$edit$;

-- @probe-for: public.fn_training_cache_run_drift_audit
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := public.fn_training_cache_run_drift_audit(DATE '2026-12-02');
  IF v_r IS NULL OR v_r->>'status' NOT IN ('healthy', 'warning', 'critical')
     OR COALESCE((v_r->'metrics'->>'rowsInspected')::integer, 999999) > 800 THEN
    RAISE EXCEPTION 'probe expected bounded audit result (<= 800 rows), got %', v_r USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
