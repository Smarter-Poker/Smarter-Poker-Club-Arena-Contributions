-- 20261202013927_weekly_pnl_precertify_alerts_close_on_completed_week.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WEEKLY P&L PRECERTIFY ALERTS CLOSE ON VERIFIED UNION WEEK COMPLETION
--
-- Incident 59818085-696e-4fa5-a39a-b41bcf390ab4 (weekly_pnl_precertify,
-- financial_alerts 11cdb291-6a21-4170-baeb-da401f8f376e, ca_drift_incidents
-- 7db10aea-4215-49f7-8959-bc23a2515254):
--
-- WHY IT STAYED OPEN AFTER THE WEEK CLOSED. smarter_private.weekly_pnl_precertify
-- (added 2026-11-26) runs only between week close and ten minutes before the
-- Monday payout. When it raises a critical financial_alerts row (source =
-- 'weekly_pnl_precertify') for a blocked union week, it never runs again for
-- that week once the payout window starts. When the union week later completes
-- cleanly (e.g. fade0000 2026-11-23..2026-11-30 completed 2026-12-02 01:26:59Z
-- after #12490), fn_process_weekly_accounting_scope resolved only
-- union_accounting_scheduler alerts, and smarter_private.financial_alerts_proven_over
-- (last updated 2026-11-24, two days before weekly_pnl_precertify existed) had
-- branches (a)-(e) for weekly_club_accounting, union_accounting_scheduler,
-- lightning_alerts, and BBJ payouts - none for weekly_pnl_precertify. As a
-- result, the resolved block kept paging indefinitely.
--
-- THE FIX. Add branch (f) to smarter_private.financial_alerts_proven_over(boolean,
-- integer) via a counted text edit of the exact production body:
--   close a weekly_pnl_precertify alert with 'verified: union <id> week ...'
--   ONLY when public.union_accounting_runs records scope_kind = 'union', exact
--   scope_id = union_id, exact period_start and period_end, status = 'complete',
--   result->>'success' = 'true', and finished_at > alert.created_at.
-- Existing echo closure (branch (d)) and drift-incident triggers then close the
-- linked drift_incident echo and ca_drift_incidents row automatically on the
-- next ordinary fn_resolve_settled_financial_alerts run.
--
-- PROVED BEFORE WRITING (2026-12-02, production, session-local pg_temp copy,
-- nothing persisted):
--   * pg_temp.financial_alerts_proven_over(false, 50) completed in 887 ms and
--     identified exactly 1 proven alert (11cdb291-6a21-4170-baeb-da401f8f376e)
--     and its 1 echo (e502ae69-8e01-4c55-a886-1b99dc8b25cf), and zero others.
--
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.financial_alerts_proven_over(boolean,integer)'::regprocedure)) = '3864bdeea6cd29ea317fe46fac63a544')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

DO $edit$
DECLARE
  v_fn regprocedure := 'smarter_private.financial_alerts_proven_over(boolean,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text[] := ARRAY[
$o0$     ORDER BY p.created_at DESC LIMIT 1)
   END evidence
  FROM public.financial_alerts a
  WHERE a.resolved IS NOT TRUE
    AND a.source IN('weekly_club_accounting','union_accounting_scheduler','lightning_alerts','processBBJPayout.exhausted','FeeReconciler.exhausted')$o0$,
$o1$      WHEN 'club_week_complete' THEN 'verified: club '||(x.evidence->>'club_id')||' week '||(x.evidence->>'period_start')||' to '
       ||(x.evidence->>'period_end')||' was recorded complete in union_accounting_runs at '||(x.evidence->>'finished_at')
       ||' (attempt '||(x.evidence->>'attempts')||'), after this alert.'$o1$
  ];
  v_new text[] := ARRAY[
$n0$     ORDER BY p.created_at DESC LIMIT 1)
   WHEN a.source='weekly_pnl_precertify'
    AND a.context->>'union_id' ~ c_uuid AND a.context->>'period_start' ~ c_ts AND a.context->>'period_end' ~ c_ts THEN (
    SELECT jsonb_build_object('kind','union_week_complete','union_id',r.scope_id,'period_start',r.period_start,
      'period_end',r.period_end,'finished_at',r.finished_at,'attempts',r.attempts)
     FROM public.union_accounting_runs r
     WHERE r.scope_kind='union' AND r.scope_id=(a.context->>'union_id')::uuid
      AND r.period_start=(a.context->>'period_start')::timestamptz AND r.period_end=(a.context->>'period_end')::timestamptz
      AND r.status='complete' AND r.result->>'success'='true' AND r.finished_at>a.created_at)
   END evidence
  FROM public.financial_alerts a
  WHERE a.resolved IS NOT TRUE
    AND a.source IN('weekly_club_accounting','union_accounting_scheduler','weekly_pnl_precertify','lightning_alerts','processBBJPayout.exhausted','FeeReconciler.exhausted')$n0$,
$n1$      WHEN 'club_week_complete' THEN 'verified: club '||(x.evidence->>'club_id')||' week '||(x.evidence->>'period_start')||' to '
       ||(x.evidence->>'period_end')||' was recorded complete in union_accounting_runs at '||(x.evidence->>'finished_at')
       ||' (attempt '||(x.evidence->>'attempts')||'), after this alert.'
      WHEN 'union_week_complete' THEN 'verified: union '||(x.evidence->>'union_id')||' week '||(x.evidence->>'period_start')||' to '
       ||(x.evidence->>'period_end')||' was recorded complete in union_accounting_runs at '||(x.evidence->>'finished_at')
       ||' (attempt '||(x.evidence->>'attempts')||'), after this alert.'$n1$
  ];
  i integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '984d813efc32298ec48def9cba9cb1c4' THEN
    RAISE EXCEPTION 'preimage of smarter_private.financial_alerts_proven_over changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  FOR i IN 1..array_length(v_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, v_old[i], ''))) / length(v_old[i]) <> 1 THEN
      RAISE EXCEPTION 'smarter_private.financial_alerts_proven_over must hold edit % exactly once', i
        USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, v_old[i], v_new[i]);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '3864bdeea6cd29ea317fe46fac63a544' THEN
    RAISE EXCEPTION 'post-image of smarter_private.financial_alerts_proven_over is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END
$edit$;

REVOKE ALL ON FUNCTION smarter_private.financial_alerts_proven_over(boolean,integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.financial_alerts_proven_over
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := smarter_private.financial_alerts_proven_over(false, 1);
  IF v_r IS NULL OR NOT (v_r ? 'proven_over') OR NOT (v_r ? 'echoes_closed') THEN
    RAISE EXCEPTION 'probe expected proven_over summary jsonb, got %', v_r USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
