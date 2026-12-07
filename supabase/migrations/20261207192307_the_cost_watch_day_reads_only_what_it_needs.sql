-- 20261207192307_the_cost_watch_day_reads_only_what_it_needs.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ============================================================================
-- THE COST WATCH DAY READS ONLY WHAT IT NEEDS (cost programme, 2026-12-07)
-- ============================================================================
--
-- WHY. public.fn_sp_digest_cost_day (20261207170249) found each cash hand of
-- the day by walking EVERY hand of the day on idx_hand_history_created and
-- fetching its heap row to read tournament_id and has_human (about 82,000 wide
-- rows a day, of which about 11,000 are cash), and it read has_human for every
-- satellite hand from the heap too. Measured read-only on production
-- 2026-12-07: 18.5 s, 28.9 s and 43.0 s for a day not in cache (12-03, 11-29,
-- 12-01), 0.1 to 0.5 s when cached. Its first install attempt was refused
-- after 12,085 ms by the applier's transaction timeout inside this function.
--
-- WHAT THIS CHANGES. Only the body of fn_sp_digest_cost_day; the same
-- signature, the same keys, the same values:
-- - the day's hands are read from idx_hand_history_time_identity
--   (created_at INCLUDE id, table_id, hand_number): table and time only, no
--   heap row; a hand is cash when its table is a cash table
--   (tables.tournament_id IS NULL), read once per table from the small
--   tables relation;
-- - "a person was dealt in" is read only from the hands that had one
--   (idx_hand_history_human_created, partial on has_human: about 1,400 a day),
--   once, and reused for the cash five-minute buckets and for the satellites;
-- - each satellite's hand count stays an index-only count on
--   idx_hand_history_tournament_created.
-- Proof, read-only on production, the new body run first (cold) and the old
-- function after it, results identical on every key:
--   2026-12-01  new 2,069 ms  old 43,047 ms  (436.6 / 416.8 table hours,
--                                             28 satellites, 16 and 6,582)
--   2026-12-03  new 1,917 ms  old 18,541 ms  (267.2 / 253.8, 44, 20 and 7,547)
--
-- Read-only on game data; no table, index, cron job or grant changes. It is
-- called once a night by pg_cron sp-daily-metrics-snapshot (00:15 Chicago,
-- statement_timeout 1500 s) through fn_sp_digest_cost_snapshot.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5): every hand and table is counted
-- whoever sat in it; the only split is has_human as the engine wrote it.
--
-- UNDO: re-run the CREATE OR REPLACE of fn_sp_digest_cost_day from
-- 20261207170249_the_daily_digest_carries_a_cost_watch.sql.
--
-- @live-proof: strpos(pg_get_functiondef('public.fn_sp_digest_cost_day(date)'::regprocedure), 'human AS MATERIALIZED') > 0 AND NOT has_function_privilege('anon', 'public.fn_sp_digest_cost_day(date)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_sp_digest_cost_day(date)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '12s';

DO $preimage$
DECLARE
  v_md5 text := md5(pg_get_functiondef('public.fn_sp_digest_cost_day(date)'::regprocedure));
BEGIN
  IF v_md5 <> 'bca3e6bc687fb1d022779b198302ce6a' THEN
    RAISE EXCEPTION 'COST_DAY_PREIMAGE_DRIFT: fn_sp_digest_cost_day is % and not the pinned preimage', v_md5;
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_day(p_day date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH d AS (
    SELECT (p_day::timestamp AT TIME ZONE 'America/Chicago') AS t0,
           ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago') AS t1
  ),
  -- Every hand a person was dealt into, the day and the 12 hours after it
  -- (a satellite that started late in the day ends after midnight).
  human AS MATERIALIZED (
    SELECT h.tournament_id, h.table_id, h.created_at
      FROM d JOIN public.hand_history h
        ON h.has_human AND h.created_at >= d.t0 AND h.created_at < d.t1 + interval '12 hours'
  ),
  -- Table and time of every hand of the day, from the index alone.
  hands AS (
    SELECT i.table_id, floor(extract(epoch FROM i.created_at) / 300) AS b
      FROM d JOIN public.hand_history i ON i.created_at >= d.t0 AND i.created_at < d.t1
  ),
  buckets AS (
    SELECT DISTINCT x.table_id, x.b
      FROM hands x
      JOIN public.tables tb ON tb.id = x.table_id AND tb.tournament_id IS NULL
  ),
  person AS (
    SELECT DISTINCT hu.table_id, floor(extract(epoch FROM hu.created_at) / 300) AS b
      FROM human hu, d
     WHERE hu.tournament_id IS NULL AND hu.created_at < d.t1
  ),
  th AS (
    SELECT round(count(*) / 12.0, 1) AS run,
           round(count(*) FILTER (WHERE p.table_id IS NULL) / 12.0, 1) AS run_no_person
      FROM buckets c
      LEFT JOIN person p ON p.table_id = c.table_id AND p.b = c.b
  ),
  sat AS (
    SELECT count(*) AS scheduled,
           count(*) FILTER (WHERE t.status = 'CANCELLED') AS cancelled,
           count(*) FILTER (WHERE s.hands > 0 AND NOT s.person) AS dealt_no_person,
           COALESCE(sum(s.hands) FILTER (WHERE s.hands > 0 AND NOT s.person), 0) AS hands_no_person
      FROM d
      JOIN public.tournaments t
        ON t.start_time >= d.t0 AND t.start_time < d.t1 AND t.satellite_target_id IS NOT NULL
      LEFT JOIN LATERAL (
        SELECT count(*) AS hands,
               EXISTS (SELECT 1 FROM human hu WHERE hu.tournament_id = t.id) AS person
          FROM public.hand_history h
         WHERE h.tournament_id = t.id
           AND h.created_at >= d.t0 AND h.created_at < d.t1 + interval '12 hours'
      ) s ON true
  ),
  cap AS (
    SELECT COALESCE(sum(r.table_cap), 0) AS table_hours
      FROM d
      CROSS JOIN LATERAL generate_series(d.t0, d.t1 - interval '1 hour', interval '1 hour') g(ts)
      CROSS JOIN LATERAL public.fn_cash_hourly_table_range(g.ts + interval '59 minutes') r
  )
  SELECT jsonb_build_object(
    'day', p_day,
    'satellites_scheduled', sat.scheduled,
    'satellites_cancelled', sat.cancelled,
    'satellites_dealt_no_person', sat.dealt_no_person,
    'satellite_hands_no_person', sat.hands_no_person,
    'cash_table_hours', th.run,
    'cash_table_hours_no_person', th.run_no_person,
    'cash_table_hours_limit_no_person', cap.table_hours)
    FROM th, sat, cap;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_cost_day(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_cost_day(date) TO service_role;

-- @probe-for: public.fn_sp_digest_cost_day
DO $probe$
DECLARE
  v_day date := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1;
  v jsonb;
BEGIN
  v := public.fn_sp_digest_cost_day(v_day);
  IF v IS NULL OR NOT v ?& ARRAY['day', 'satellites_scheduled', 'satellites_cancelled',
       'satellites_dealt_no_person', 'satellite_hands_no_person', 'cash_table_hours',
       'cash_table_hours_no_person', 'cash_table_hours_limit_no_person']
     OR (v ->> 'cash_table_hours_no_person')::numeric > (v ->> 'cash_table_hours')::numeric
     OR (v ->> 'satellites_dealt_no_person')::numeric > (v ->> 'satellites_scheduled')::numeric THEN
    RAISE EXCEPTION 'COST_DAY_PROBE: the day''s cost figures have the wrong shape (%)', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
