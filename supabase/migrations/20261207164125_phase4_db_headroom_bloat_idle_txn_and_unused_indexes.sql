-- 20261207164125_phase4_db_headroom_bloat_idle_txn_and_unused_indexes.sql
--
-- Phase 4 DB Headroom Upgrade:
--   Extends Law-10.5-safe read-only public.fn_ops_db_headroom_scorecard(uuid)
--   with idle-in-transaction connection telemetry, lock wait count, longest
--   active query duration, database size, non-PK/non-unique unused large index
--   bytes and top-8 breakdown, and dead_pct + last_autovacuum on top dead-tuple
--   tables.
--
-- @live-proof: position('idle_in_transaction_connections' in pg_get_functiondef('public.fn_ops_db_headroom_scorecard(uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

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
AS $fn$
DECLARE
  v_now timestamptz := now();
  v_active integer := 0;
  v_idle integer := 0;
  v_idle_in_txn integer := 0;
  v_longest_idle_in_txn_sec integer := 0;
  v_longest_active_query_sec integer := 0;
  v_waiting_locks integer := 0;
  v_total integer := 0;
  v_max_conn integer := 100;
  v_cache_hit_pct numeric := 0;
  v_cron_est_rows bigint := 0;
  v_cron_bytes bigint := 0;
  v_unused_idx_count integer := 0;
  v_unused_idx_bytes bigint := 0;
  v_db_size_bytes bigint := 0;
  v_top_dead jsonb := '[]'::jsonb;
  v_unused_indexes jsonb := '[]'::jsonb;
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
    count(*) FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)'))::integer,
    floor(coalesce(
      max(greatest(extract(epoch FROM (v_now - state_change)), 0))
        FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')),
      0
    ))::integer,
    floor(coalesce(
      max(greatest(extract(epoch FROM (v_now - query_start)), 0))
        FILTER (WHERE state = 'active' AND pid <> pg_catalog.pg_backend_pid()),
      0
    ))::integer,
    count(*) FILTER (WHERE wait_event_type = 'Lock')::integer,
    count(*)::integer
    INTO
      v_active,
      v_idle,
      v_idle_in_txn,
      v_longest_idle_in_txn_sec,
      v_longest_active_query_sec,
      v_waiting_locks,
      v_total
    FROM pg_catalog.pg_stat_activity
   WHERE datname = current_database();

  v_max_conn := coalesce(nullif(current_setting('max_connections', true), '')::integer, 100);
  v_db_size_bytes := coalesce(pg_catalog.pg_database_size(current_database()), 0);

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

  SELECT
    count(*)::integer,
    coalesce(sum(pg_catalog.pg_relation_size(ui.indexrelid)), 0)::bigint
    INTO v_unused_idx_count, v_unused_idx_bytes
    FROM pg_catalog.pg_stat_user_indexes ui
    JOIN pg_catalog.pg_index ix ON ix.indexrelid = ui.indexrelid
   WHERE ui.schemaname = 'public'
     AND ui.idx_scan = 0
     AND NOT ix.indisprimary
     AND NOT ix.indisunique
     AND pg_catalog.pg_relation_size(ui.indexrelid) > 10485760;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'index_name', u.indexrelname,
        'table_name', u.relname,
        'index_bytes', u.index_bytes
      )
      ORDER BY u.index_bytes DESC, u.indexrelname ASC
    ),
    '[]'::jsonb
  )
    INTO v_unused_indexes
    FROM (
      SELECT
        ui.indexrelname,
        ui.relname,
        pg_catalog.pg_relation_size(ui.indexrelid)::bigint AS index_bytes
        FROM pg_catalog.pg_stat_user_indexes ui
        JOIN pg_catalog.pg_index ix ON ix.indexrelid = ui.indexrelid
       WHERE ui.schemaname = 'public'
         AND ui.idx_scan = 0
         AND NOT ix.indisprimary
         AND NOT ix.indisunique
         AND pg_catalog.pg_relation_size(ui.indexrelid) > 10485760
       ORDER BY pg_catalog.pg_relation_size(ui.indexrelid) DESC, ui.indexrelname ASC
       LIMIT 8
    ) u;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'table_name', t.relname,
        'dead_tuples', t.n_dead_tup,
        'live_tuples', t.n_live_tup,
        'dead_pct', t.dead_pct,
        'total_bytes', t.total_bytes,
        'last_autovacuum', t.last_autovacuum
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
        round(
          CASE
            WHEN (ut.n_live_tup + ut.n_dead_tup) > 0
              THEN (ut.n_dead_tup::numeric * 100.0) / (ut.n_live_tup + ut.n_dead_tup)::numeric
            ELSE 0.0
          END,
          2
        ) AS dead_pct,
        pg_catalog.pg_total_relation_size(ut.relid) AS total_bytes,
        ut.last_autovacuum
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
        'idle_in_transaction_connections', v_idle_in_txn,
        'longest_idle_in_txn_sec', v_longest_idle_in_txn_sec,
        'longest_active_query_sec', v_longest_active_query_sec,
        'waiting_on_locks_count', v_waiting_locks,
        'total_connections', v_total,
        'max_connections', v_max_conn,
        'cache_hit_pct', v_cache_hit_pct,
        'cron_run_details_est_rows', coalesce(v_cron_est_rows, 0),
        'cron_run_details_bytes', coalesce(v_cron_bytes, 0),
        'unused_large_indexes_count', coalesce(v_unused_idx_count, 0),
        'unused_large_indexes_bytes', coalesce(v_unused_idx_bytes, 0),
        'database_size_bytes', coalesce(v_db_size_bytes, 0),
        'bloat_and_txn_healthy', (v_idle_in_txn = 0 AND v_longest_idle_in_txn_sec < 30 AND v_waiting_locks = 0)
      ),
      'top_dead_tuple_tables', v_top_dead,
      'unused_large_indexes', v_unused_indexes
    )
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) IS
  'Law-10.5-safe read-only operator RPC surfacing Postgres connection headroom, idle-in-transaction and lock wait telemetry, buffer cache hit %, database size, cron.job_run_details estimate, non-PK/non-unique unused large index breakdown, and top dead-tuple tables with bloat ratio.';

DO $verify$
BEGIN
  IF to_regprocedure('public.fn_ops_db_headroom_scorecard(uuid)') IS NULL THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_MISSING';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_PRIVILEGES';
  END IF;
END $verify$;

-- @probe-for: public.fn_ops_db_headroom_scorecard
DO $probe$
BEGIN
  PERFORM public.fn_ops_db_headroom_scorecard('fade0000-0000-0000-0000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
