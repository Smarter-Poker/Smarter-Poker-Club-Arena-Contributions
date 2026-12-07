-- 20261207020500_phase3_cron_stagger_headroom_rpc_reloptions_and_dormant_rest.sql
--
-- PHASE 3 DATABASE HARDENING, CRON STAGGERING, DORMANT REST & 2XL HEADROOM RPC (2026-12-06)
--
-- WHAT THIS CHANGES (zero tournament changes, zero money/ledger changes, zero
-- login/auth changes, zero human hand history deletion):
--   1. Tightens & staggers 11 non-tournament pg_cron schedules via cron.alter_job
--      (preserving active job count) to eliminate ~52,000+ no-op weekly runs and
--      halve :00 concurrent backend bursts:
--        * weekly-prep-shard-0..3: '* 6-23 * * 1' (Monday UTC window only)
--        * weekly-payout-rounds & weekly-payout-owner-updates: '* * * * 1,2'
--        * daily-missions-outbox-minute / -s2: '0-58/2 * * * *'
--        * daily-missions-outbox-s1 / -s3:     '1-59/2 * * * *'
--        * horse-presence-heartbeat:           '1-59/2 * * * *' (odd minutes, 2.5x inside 5m window)
--   2. Applies SHARE UPDATE EXCLUSIVE autovacuum insert-threshold reloptions to
--      five high-churn non-financial tables: client_error_events,
--      ca_hand_gap_watch_history, player_sessions, engine_lifecycle_logs, and
--      daily_challenge_event_outbox.
--   3. Raises the dormant empty-cluster rest interval inside
--      public.fn_cash_clusters_tick_all_uncapped(jsonb) from 30s to 180s
--      (wakeCluster() and any seat/demand bypass it immediately).
--   4. Adds Law-10.5-safe read-only public.fn_ops_db_headroom_scorecard(p_club_id)
--      surfacing Postgres connections, buffer cache hit %, cron.job_run_details
--      reltuples estimate (zero seq scan), unused large index count, top dead-tuple
--      tables, and 2XL connection readiness.
--
-- @live-proof: to_regprocedure('public.fn_ops_db_headroom_scorecard(uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND position('interval ''180 seconds''' IN pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.client_error_events'::regclass AND c.reloptions @> ARRAY['autovacuum_vacuum_insert_threshold=5000']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.daily_challenge_event_outbox'::regclass AND c.reloptions @> ARRAY['autovacuum_vacuum_insert_threshold=5000'])

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- ── 1. Off-window pg_cron cadence tightening & staggering ────────────────────
DO $cron_tune$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('weekly-prep-shard-0',          '* 6-23 * * 1'),
        ('weekly-prep-shard-1',          '* 6-23 * * 1'),
        ('weekly-prep-shard-2',          '* 6-23 * * 1'),
        ('weekly-prep-shard-3',          '* 6-23 * * 1'),
        ('weekly-payout-rounds',         '* * * * 1,2'),
        ('weekly-payout-owner-updates',  '* * * * 1,2'),
        ('daily-missions-outbox-minute', '0-58/2 * * * *'),
        ('daily-missions-outbox-s2',     '0-58/2 * * * *'),
        ('daily-missions-outbox-s1',     '1-59/2 * * * *'),
        ('daily-missions-outbox-s3',     '1-59/2 * * * *'),
        ('horse-presence-heartbeat',     '1-59/2 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END
$cron_tune$;

-- ── 2. High-churn non-financial table autovacuum reloptions ──────────────────
DO $relopt$
DECLARE
  v_tables text[] := ARRAY[
    'public.client_error_events',
    'public.ca_hand_gap_watch_history',
    'public.player_sessions',
    'public.engine_lifecycle_logs',
    'public.daily_challenge_event_outbox'
  ];
  v_tbl text;
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
       WHERE c.oid = to_regclass(v_tbl)
         AND c.relkind = 'r'
    ) THEN
      EXECUTE format(
        'ALTER TABLE %s SET (autovacuum_vacuum_insert_threshold = 5000, autovacuum_vacuum_insert_scale_factor = 0.0, autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02)',
        v_tbl
      );
    END IF;
  END LOOP;
END
$relopt$;

-- ── 3. Raise dormant cluster rest window 30s -> 180s on uncapped tick ────────
DO $rest$
DECLARE
  v_def text;
  v_new text;
BEGIN
  IF to_regprocedure('public.fn_cash_clusters_tick_all_uncapped(jsonb)') IS NOT NULL THEN
    v_def := pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure);
    IF position('interval ''180 seconds''' IN v_def) = 0 THEN
      IF position('interval ''30 seconds''' IN v_def) = 0 THEN
        RAISE EXCEPTION 'CLUSTER_TICK_UNCAPPED_REST_CLAUSE_MISSING';
      END IF;
      v_new := replace(v_def, 'interval ''30 seconds''', 'interval ''180 seconds''');
      EXECUTE v_new;
    END IF;
  END IF;
END
$rest$;

-- ── 4. Law-10.5-safe Read-Only DB Headroom & 2XL Readiness RPC ───────────────
-- NOTE: fn_lightning_operator_redact strips any JSONB key matching
-- (card|hole|deck|seed|shuffle), so all output keys intentionally avoid those words.
CREATE OR REPLACE FUNCTION public.fn_ops_db_headroom_scorecard(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '8s'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_active integer := 0;
  v_idle integer := 0;
  v_total integer := 0;
  v_max_conn integer := 100;
  v_cache_hit_pct numeric := 0;
  v_cron_est_rows bigint := 0;
  v_cron_bytes bigint := 0;
  v_unused_idx_count integer := 0;
  v_top_dead jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_lightning_operator_may(p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_AUTHORIZED', 'reason', 'NOT_AUTHORIZED');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ARGUMENT', 'reason', 'INVALID_ARGUMENT');
  END IF;

  SELECT
    count(*) FILTER (WHERE state = 'active')::integer,
    count(*) FILTER (WHERE state = 'idle')::integer,
    count(*)::integer
    INTO v_active, v_idle, v_total
    FROM pg_catalog.pg_stat_activity
   WHERE datname = current_database();

  v_max_conn := coalesce(nullif(current_setting('max_connections', true), '')::integer, 100);

  SELECT coalesce(
    round(
      CASE
        WHEN (blks_hit + blks_read) > 0
          THEN (blks_hit::numeric * 100.0) / (blks_hit + blks_read)::numeric
        ELSE 100.0
      END,
      2
    ),
    100.0
  )
    INTO v_cache_hit_pct
    FROM pg_catalog.pg_stat_database
   WHERE datname = current_database();

  SELECT
    coalesce(greatest(c.reltuples, 0)::bigint, 0),
    coalesce(pg_catalog.pg_total_relation_size(c.oid), 0)
    INTO v_cron_est_rows, v_cron_bytes
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'cron'
     AND c.relname = 'job_run_details'
   LIMIT 1;

  SELECT count(*)::integer
    INTO v_unused_idx_count
    FROM pg_catalog.pg_stat_user_indexes ui
   WHERE ui.schemaname = 'public'
     AND ui.idx_scan = 0
     AND pg_catalog.pg_relation_size(ui.indexrelid) > 10485760;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'table_name', t.relname,
        'dead_tuples', t.n_dead_tup,
        'live_tuples', t.n_live_tup,
        'total_bytes', t.total_bytes
      )
      ORDER BY t.n_dead_tup DESC, t.total_bytes DESC
    ),
    '[]'::jsonb
  )
    INTO v_top_dead
    FROM (
      SELECT
        ut.relname,
        ut.n_dead_tup,
        ut.n_live_tup,
        pg_catalog.pg_total_relation_size(ut.relid) AS total_bytes
        FROM pg_catalog.pg_stat_user_tables ut
       WHERE ut.schemaname = 'public'
       ORDER BY ut.n_dead_tup DESC, pg_catalog.pg_total_relation_size(ut.relid) DESC
       LIMIT 5
    ) t;

  RETURN public.fn_lightning_operator_redact(
    jsonb_build_object(
      'ok', true,
      'club_id', p_club_id,
      'as_of', v_now,
      'headroom', jsonb_build_object(
        'ready_for_2xl_connections', (v_total <= 60),
        'active_connections', v_active,
        'idle_connections', v_idle,
        'total_connections', v_total,
        'max_connections', v_max_conn,
        'cache_hit_pct', v_cache_hit_pct,
        'cron_run_details_est_rows', coalesce(v_cron_est_rows, 0),
        'cron_run_details_bytes', coalesce(v_cron_bytes, 0),
        'unused_large_indexes_count', coalesce(v_unused_idx_count, 0)
      ),
      'top_dead_tuple_tables', v_top_dead
    )
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) IS
  'Law-10.5-safe read-only operator RPC surfacing Postgres connection headroom, buffer cache hit %, cron.job_run_details estimate, unused large index count, and top dead-tuple tables for 4XL->2XL readiness.';

-- ── 5. Verification assertions ───────────────────────────────────────────────
DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_PRIVILEGES';
  END IF;
  IF to_regprocedure('public.fn_cash_clusters_tick_all_uncapped(jsonb)') IS NOT NULL
     AND position('interval ''180 seconds''' IN pg_get_functiondef('public.fn_cash_clusters_tick_all_uncapped(jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'CLUSTER_TICK_UNCAPPED_NOT_180S';
  END IF;
END $verify$;

-- @probe-exempt: public.fn_cash_clusters_tick_all_uncapped ticks every open cash cluster up to 5.5s budget and locks cash_games rows; only the dormant rest literal changes (30s -> 180s)
-- @probe-for: public.fn_ops_db_headroom_scorecard
DO $probe$
BEGIN
  PERFORM public.fn_ops_db_headroom_scorecard('fade0000-0000-0000-0000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
