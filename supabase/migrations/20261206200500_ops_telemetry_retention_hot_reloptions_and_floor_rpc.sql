-- 20261206200500_ops_telemetry_retention_hot_reloptions_and_floor_rpc.sql
--
-- PHASE 2 DATABASE HARDENING & OPS FLOOR TELEMETRY (2026-12-06)
--
-- WHAT WAS WRONG (measured 2026-12-06):
--   1. cron.job_run_details (~47,500+ rows/day from the 5s sentinel and 1m jobs)
--      and public.ca_horse_fleet_heartbeat (~2,635 rows/day) had zero rolling
--      retention, growing unboundedly and inflating autovacuum / page-cache
--      working set on the 4XL Postgres instance.
--   2. High-churn admission and telemetry tables (public.cash_hourly_table_starts,
--      public.ca_horse_fleet_heartbeat, public.cash_cluster_events) lacked
--      per-table fillfactor / autovacuum insert-threshold tuning.
--   3. Club operations had no Law-10.5-safe read-only RPC surfacing live cash
--      floor hourly cap vs occupied / demand-expanded tables alongside Lightning
--      pool target sizing (12/18/24...) in AdminDashboardPage.
--
-- WHAT THIS CHANGES (zero tournament impact, zero money/ledger impact, zero
-- human hand history deletion):
--   * public.fn_ca_prune_operational_telemetry(p_cron_keep, p_heartbeat_keep, p_batch):
--     owner-only bounded rolling retention (at least 7 days for cron.job_run_details,
--     at least 30 days for public.ca_horse_fleet_heartbeat, max 25,000 oldest rows
--     by PK per call, advisory-locked, 10s statement_timeout).
--   * cron job ca-ops-telemetry-retention hourly at :17 (off :00 bursts and
--     outside :55..:05 break windows).
--   * SHARE UPDATE EXCLUSIVE reloptions on public.cash_hourly_table_starts,
--     public.ca_horse_fleet_heartbeat, and public.cash_cluster_events.
--   * public.fn_ops_cash_floor_telemetry(p_club_id): SECURITY DEFINER read-only
--     operator RPC gated identically to fn_lightning_operator_overview and
--     redacted via fn_lightning_operator_redact (zero horse/human splits).
--
-- periodic-work: retention only. Bounded rolling retention of disposable
-- operational telemetry (cron.job_run_details and ca_horse_fleet_heartbeat) is
-- the product; nothing upstream fails that this compensates for.
--
-- @live-proof: to_regprocedure('public.fn_ca_prune_operational_telemetry(interval,interval,integer)') IS NOT NULL AND to_regprocedure('public.fn_ops_cash_floor_telemetry(uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ops_cash_floor_telemetry(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_ops_cash_floor_telemetry(uuid)', 'EXECUTE') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-ops-telemetry-retention' AND active AND command LIKE '%fn_ca_prune_operational_telemetry%') AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.cash_hourly_table_starts'::regclass AND c.reloptions @> ARRAY['fillfactor=70', 'autovacuum_vacuum_scale_factor=0.02']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.ca_horse_fleet_heartbeat'::regclass AND c.reloptions @> ARRAY['autovacuum_vacuum_insert_threshold=5000']) AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = 'public.cash_cluster_events'::regclass AND c.reloptions @> ARRAY['autovacuum_vacuum_insert_threshold=5000'])

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- ── 1. Hot-table fillfactor & autovacuum reloptions ──────────────────────────
DO $tune$
BEGIN
  IF to_regclass('public.cash_hourly_table_starts') IS NOT NULL THEN
    ALTER TABLE public.cash_hourly_table_starts SET (
      fillfactor = 70,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 0
    );
  END IF;

  IF to_regclass('public.ca_horse_fleet_heartbeat') IS NOT NULL THEN
    ALTER TABLE public.ca_horse_fleet_heartbeat SET (
      autovacuum_vacuum_insert_threshold = 5000,
      autovacuum_vacuum_insert_scale_factor = 0.0,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.02
    );
  END IF;

  IF to_regclass('public.cash_cluster_events') IS NOT NULL THEN
    ALTER TABLE public.cash_cluster_events SET (
      autovacuum_vacuum_insert_threshold = 5000,
      autovacuum_vacuum_insert_scale_factor = 0.0,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.02
    );
  END IF;
END
$tune$;

-- ── 2. Owner-only bounded retention pruner ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_ca_prune_operational_telemetry(
  p_cron_keep interval DEFAULT interval '7 days',
  p_heartbeat_keep interval DEFAULT interval '30 days',
  p_batch integer DEFAULT 10000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '10s'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_batch integer := LEAST(25000, GREATEST(COALESCE(p_batch, 10000), 1));
  v_cron_cutoff timestamptz;
  v_hb_cutoff timestamptz;
  v_cron_deleted integer := 0;
  v_hb_deleted integer := 0;
BEGIN
  IF p_cron_keep IS NULL OR p_cron_keep < interval '7 days' THEN
    RAISE EXCEPTION 'cron.job_run_details keeps at least 7 days' USING ERRCODE = '22023';
  END IF;
  IF p_heartbeat_keep IS NULL OR p_heartbeat_keep < interval '30 days' THEN
    RAISE EXCEPTION 'ca_horse_fleet_heartbeat keeps at least 30 days' USING ERRCODE = '22023';
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_prune_operational_telemetry', 0)) THEN
    RETURN jsonb_build_object(
      'skipped', true,
      'cron_deleted', 0,
      'heartbeat_deleted', 0
    );
  END IF;

  v_cron_cutoff := now() - p_cron_keep;
  v_hb_cutoff := now() - p_heartbeat_keep;

  IF to_regclass('cron.job_run_details') IS NOT NULL THEN
    WITH lowest AS MATERIALIZED (
      SELECT r.runid, r.start_time
        FROM cron.job_run_details r
       ORDER BY r.runid
       LIMIT v_batch
    ), doomed AS MATERIALIZED (
      SELECT l.runid
        FROM lowest l
       WHERE l.start_time < v_cron_cutoff
    )
    DELETE FROM cron.job_run_details t
     USING doomed d
     WHERE t.runid = d.runid
       AND t.start_time < v_cron_cutoff;

    GET DIAGNOSTICS v_cron_deleted = ROW_COUNT;
  END IF;

  IF to_regclass('public.ca_horse_fleet_heartbeat') IS NOT NULL THEN
    WITH lowest AS MATERIALIZED (
      SELECT h.id, h.beat_at
        FROM public.ca_horse_fleet_heartbeat h
       ORDER BY h.id
       LIMIT v_batch
    ), doomed AS MATERIALIZED (
      SELECT l.id
        FROM lowest l
       WHERE l.beat_at < v_hb_cutoff
    )
    DELETE FROM public.ca_horse_fleet_heartbeat t
     USING doomed d
     WHERE t.id = d.id
       AND t.beat_at < v_hb_cutoff;

    GET DIAGNOSTICS v_hb_deleted = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'skipped', false,
    'cron_deleted', v_cron_deleted,
    'heartbeat_deleted', v_hb_deleted
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_operational_telemetry(interval, interval, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.fn_ca_prune_operational_telemetry(interval, interval, integer) IS
  'Owner-only bounded rolling retention for cron.job_run_details (>= 7 days) and public.ca_horse_fleet_heartbeat (>= 30 days), at most 25,000 oldest rows by PK per call.';

SELECT cron.schedule(
  'ca-ops-telemetry-retention',
  '17 * * * *',
  $cron$SET statement_timeout = '10s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_operational_telemetry(interval '7 days', interval '30 days', 10000);$cron$
);

-- ── 3. Law-10.5-safe Cash Floor & Lightning Ops Telemetry RPC ────────────────
CREATE OR REPLACE FUNCTION public.fn_ops_cash_floor_telemetry(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '8s'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_range record;
  v_occupied integer := 0;
  v_total_open integer := 0;
  v_pools jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_lightning_operator_may(p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_AUTHORIZED', 'reason', 'NOT_AUTHORIZED');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ARGUMENT', 'reason', 'INVALID_ARGUMENT');
  END IF;

  SELECT local_hour, target_min, table_cap
    INTO v_range
    FROM public.fn_cash_hourly_table_range(v_now)
   LIMIT 1;

  SELECT count(*)::integer
    INTO v_occupied
    FROM public.fn_cash_hourly_table_census() c
   WHERE c.occupied > 0;

  SELECT count(*)::integer
    INTO v_total_open
    FROM public.tables t
   WHERE t.tournament_id IS NULL
     AND NOT coalesce(t.is_spins, false)
     AND NOT coalesce(t.is_template, false)
     AND NOT coalesce(t.is_deleted, false)
     AND t.status IN ('waiting', 'running');

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'cluster_id', cg.id,
        'name', cg.name,
        'cluster_mode', cg.cluster_mode,
        'handedness', greatest(2, coalesce(cg.handedness, 6)),
        'live_players', coalesce(rm.players, 0),
        'target_pool_size', coalesce(rm.target, greatest(2, coalesce(cg.handedness, 6)) * 2),
        'open_rings', (
          SELECT count(*)::integer
            FROM public.tables t
           WHERE t.cluster_id = cg.id
             AND t.tournament_id IS NULL
             AND NOT coalesce(t.is_deleted, false)
             AND t.status IN ('waiting', 'running')
        )
      )
      ORDER BY cg.name, cg.id
    ),
    '[]'::jsonb
  )
    INTO v_pools
    FROM public.cash_games cg
    LEFT JOIN LATERAL public.fn_ca_horse_lightning_pool_room(cg.id) rm ON true
   WHERE cg.club_id = p_club_id
     AND cg.lightning_enabled IS TRUE
     AND cg.closed_at IS NULL;

  RETURN public.fn_lightning_operator_redact(
    jsonb_build_object(
      'ok', true,
      'club_id', p_club_id,
      'as_of', v_now,
      'floor', jsonb_build_object(
        'local_hour', coalesce(v_range.local_hour, 0),
        'hourly_floor', coalesce(v_range.target_min, 0),
        'hourly_cap', coalesce(v_range.table_cap, 0),
        'occupied_tables', v_occupied,
        'demand_expanded_tables', greatest(0, v_occupied - coalesce(v_range.table_cap, 0)),
        'total_open_tables', v_total_open
      ),
      'lightning_pools', v_pools
    )
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_ops_cash_floor_telemetry(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ops_cash_floor_telemetry(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ops_cash_floor_telemetry(uuid) IS
  'Law-10.5-safe operator telemetry returning current cash floor hourly cap vs occupied/demand-expanded tables and club Lightning pool target sizing (12/18/24...). Gated identically to fn_lightning_operator_overview.';

-- ── 4. Verification assertions ───────────────────────────────────────────────
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)'::regprocedure
       AND p.prosecdef
       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'OPS_TELEMETRY_PRUNER_SHAPE';
  END IF;

  BEGIN
    PERFORM public.fn_ca_prune_operational_telemetry(interval '6 days', interval '30 days', 1);
    RAISE EXCEPTION 'OPS_TELEMETRY_PRUNER_ACCEPTED_SHORT_CRON_KEEP';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  BEGIN
    PERFORM public.fn_ca_prune_operational_telemetry(interval '7 days', interval '29 days', 1);
    RAISE EXCEPTION 'OPS_TELEMETRY_PRUNER_ACCEPTED_SHORT_HB_KEEP';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  IF (SELECT count(*) FROM cron.job WHERE jobname = 'ca-ops-telemetry-retention' AND active) <> 1 THEN
    RAISE EXCEPTION 'OPS_TELEMETRY_RETENTION_JOB_MISSING';
  END IF;

  IF has_function_privilege('anon', 'public.fn_ops_cash_floor_telemetry(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ops_cash_floor_telemetry(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPS_CASH_FLOOR_TELEMETRY_PRIVILEGES';
  END IF;
END $verify$;

-- @probe-for: public.fn_ca_prune_operational_telemetry
DO $probe$
BEGIN
  PERFORM public.fn_ca_prune_operational_telemetry(interval '7 days', interval '30 days', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ops_cash_floor_telemetry
DO $probe_floor$
BEGIN
  PERFORM public.fn_ops_cash_floor_telemetry('fade0000-0000-0000-0000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_floor$;

COMMIT;
