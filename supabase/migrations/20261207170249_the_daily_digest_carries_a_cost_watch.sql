-- 20261207170249_the_daily_digest_carries_a_cost_watch.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ============================================================================
-- THE DAILY DIGEST CARRIES A COST WATCH (cost programme, owner order 2026-12-06)
-- ============================================================================
--
-- WHY. The cost programme removes database work nobody benefits from (hands no
-- person is dealt into, satellites nobody entered, cash tables with nobody at
-- them). Until now its effect was only visible when an agent ran a query by
-- hand. The owner reads one email a day; the figures belong in it.
--
-- WHAT THIS CHANGES (read-only on game data; it changes no table, moves no
-- chip, switches nothing and adds NO cron job):
-- 1. public.fn_sp_digest_cost_day(p_day): the day's cost measures that the
--    nightly snapshot did not already hold: satellites dealt with no person
--    (and their hands), cash table hours run (a table counts for each five
--    minutes in which it dealt a hand), the part of those with no person, and
--    the designed limit for tables with no person (fn_cash_hourly_table_range,
--    summed over the day's hours as it stands when the snapshot runs).
-- 2. public.fn_sp_digest_cost_snapshot(p_day): that, plus the database's
--    write-ahead log position, recorded once for the day that just ended. The
--    log written in a day is the difference between two nightly positions, so
--    nothing is measured at send time. It never raises: a failure is stored as
--    {"unavailable": reason} and the rest of the nightly row is unaffected.
-- 3. public.fn_sp_daily_metrics_snapshot (the job that already writes the
--    nightly row, pg_cron sp-daily-metrics-snapshot) stores it under 'cost'.
--    One anchored line; preimage pinned by md5.
-- 4. public.fn_sp_digest_cost_watch(p_day): the block the email renders. It
--    reads only stored nightly rows (the day, the day before, the same weekday
--    last week and the two rows needed for their log figures) and returns
--    ready-to-print rows {label, value, note, worse} plus one line naming the
--    largest change for the worse when any figure worsened by more than 15%.
-- 5. public.fn_sp_daily_digest returns it under 'cost_watch' (anchored after
--    'promo_play_through', exactly once; preimage pinned by md5).
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5): every hand, table and satellite is
-- counted whoever sat in it. The only split is "a person was dealt in" versus
-- "nobody was", which is hand_history.has_human as the engine wrote it. No
-- money, refund, stat or rule reads this.
--
-- UNDO: see docs/changelog/2026-12-07-the-daily-digest-carries-a-cost-watch.md
-- (the two anchored lines are removed by the same replace() in reverse; the
-- three new functions are then unused and may be dropped).
--
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '12s';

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
  buckets AS (
    SELECT h.table_id, floor(extract(epoch FROM h.created_at) / 300) AS b,
           bool_or(COALESCE(h.has_human, false)) AS person
      FROM d JOIN public.hand_history h ON h.created_at >= d.t0 AND h.created_at < d.t1
     WHERE h.tournament_id IS NULL
     GROUP BY 1, 2
  ),
  th AS (
    SELECT round(count(*) / 12.0, 1) AS run,
           round(count(*) FILTER (WHERE NOT person) / 12.0, 1) AS run_no_person
      FROM buckets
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
        SELECT count(*) AS hands, COALESCE(bool_or(h.has_human), false) AS person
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

CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_snapshot(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_cost jsonb;
  v_kept jsonb;
BEGIN
  v_cost := public.fn_sp_digest_cost_day(p_day);
  -- The log position is a reading of "now", so it is true only for the day
  -- that just ended, and only the first time it is taken. A recomputed row
  -- keeps the position it already has; a row for an older day gets none.
  SELECT m.metrics -> 'cost' INTO v_kept FROM public.sp_daily_metrics m WHERE m.day = p_day;
  IF v_kept ? 'wal_lsn' THEN
    v_cost := v_cost || jsonb_build_object('wal_lsn', v_kept -> 'wal_lsn', 'wal_at', v_kept -> 'wal_at');
  ELSIF p_day = (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1 THEN
    v_cost := v_cost || jsonb_build_object('wal_lsn', pg_current_wal_lsn()::text, 'wal_at', clock_timestamp());
  END IF;
  RETURN v_cost;
EXCEPTION WHEN OTHERS THEN
  -- OTHERS does not catch a cancelled statement, so a timeout still stops the job.
  RETURN jsonb_build_object('unavailable', left(SQLERRM, 300));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_cost_snapshot(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_cost_snapshot(date) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_watch(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  m jsonb; p jsonb; w jsonb;          -- the day, the day before, the same weekday last week
  v_rows jsonb := '[]'::jsonb;
  v_worst_pct numeric := 15;          -- only a change for the worse above 15% is named
  v_worst text;
  r record;
  v_note text; v_value text; v_worse boolean;
  v_pct numeric; v_base numeric; v_against text;
BEGIN
  SELECT metrics INTO m FROM public.sp_daily_metrics WHERE day = p_day;
  IF m IS NULL THEN
    RETURN jsonb_build_object('day', p_day, 'recorded', false, 'rows', '[]'::jsonb, 'regression', NULL,
      'note', 'The nightly figures for this day have not been stored');
  END IF;
  SELECT metrics INTO p FROM public.sp_daily_metrics WHERE day = p_day - 1;
  SELECT metrics INTO w FROM public.sp_daily_metrics WHERE day = p_day - 7;

  FOR r IN
    WITH lsn AS (
      SELECT x.day, x.metrics #>> '{cost,wal_lsn}' AS lsn
        FROM public.sp_daily_metrics x
       WHERE x.day IN (p_day, p_day - 1, p_day - 2, p_day - 7, p_day - 8)
    ),
    wal AS (
      SELECT a.day,
             CASE WHEN pg_input_is_valid(a.lsn, 'pg_lsn') AND pg_input_is_valid(b.lsn, 'pg_lsn')
                  THEN round(pg_wal_lsn_diff(a.lsn::pg_lsn, b.lsn::pg_lsn) / 1024.0 ^ 3, 1) END AS gb
        FROM lsn a JOIN lsn b ON b.day = a.day - 1
    ),
    src(ord, label, cur, prev, week, direction, digits, unit, extra) AS (
      VALUES
        (1, 'Total Hands', (m #>> '{play,hands}')::numeric, (p #>> '{play,hands}')::numeric,
            (w #>> '{play,hands}')::numeric, 'up', 0, '', NULL::text),
        (2, 'Hands With A Person', (m #>> '{play,hands_with_human}')::numeric, (p #>> '{play,hands_with_human}')::numeric,
            (w #>> '{play,hands_with_human}')::numeric, 'down', 0, '', NULL),
        (3, 'Hands With No Person',
            (m #>> '{play,hands}')::numeric - (m #>> '{play,hands_with_human}')::numeric,
            (p #>> '{play,hands}')::numeric - (p #>> '{play,hands_with_human}')::numeric,
            (w #>> '{play,hands}')::numeric - (w #>> '{play,hands_with_human}')::numeric, 'up', 0, '',
            CASE WHEN (m #>> '{play,hands}')::numeric > 0
                 THEN to_char(100.0 * ((m #>> '{play,hands}')::numeric - (m #>> '{play,hands_with_human}')::numeric)
                              / (m #>> '{play,hands}')::numeric, 'FM990.0') || '% of all hands' END),
        (4, 'Cash Hands', (m #>> '{play,hands_cash}')::numeric, (p #>> '{play,hands_cash}')::numeric,
            (w #>> '{play,hands_cash}')::numeric, 'none', 0, '', NULL),
        (5, 'Tournament Hands', (m #>> '{play,hands_tournament}')::numeric, (p #>> '{play,hands_tournament}')::numeric,
            (w #>> '{play,hands_tournament}')::numeric, 'none', 0, '', NULL),
        (6, 'Satellites Dealt With No Person', (m #>> '{cost,satellites_dealt_no_person}')::numeric,
            (p #>> '{cost,satellites_dealt_no_person}')::numeric, (w #>> '{cost,satellites_dealt_no_person}')::numeric,
            'up', 0, '',
            CASE WHEN m #>> '{cost,satellite_hands_no_person}' IS NOT NULL
                 THEN 'should be 0; they dealt ' || to_char((m #>> '{cost,satellite_hands_no_person}')::numeric, 'FM999,999,999,990') || ' hands' END),
        (7, 'Cash Table Hours Run', (m #>> '{cost,cash_table_hours}')::numeric, (p #>> '{cost,cash_table_hours}')::numeric,
            (w #>> '{cost,cash_table_hours}')::numeric, 'none', 1, '', NULL),
        (8, 'Cash Table Hours With No Person', (m #>> '{cost,cash_table_hours_no_person}')::numeric,
            (p #>> '{cost,cash_table_hours_no_person}')::numeric, (w #>> '{cost,cash_table_hours_no_person}')::numeric,
            'up', 1, '',
            CASE WHEN m #>> '{cost,cash_table_hours_limit_no_person}' IS NOT NULL
                 THEN 'designed limit ' || to_char((m #>> '{cost,cash_table_hours_limit_no_person}')::numeric, 'FM999,990') || ' table hours' END),
        (9, 'Database Size', (m #>> '{capacity,db_size_gb}')::numeric, (p #>> '{capacity,db_size_gb}')::numeric,
            (w #>> '{capacity,db_size_gb}')::numeric, 'size', 1, ' GB', NULL),
        (10, 'Database Change Log Written', (SELECT gb FROM wal WHERE day = p_day), (SELECT gb FROM wal WHERE day = p_day - 1),
            (SELECT gb FROM wal WHERE day = p_day - 7), 'up', 1, ' GB', NULL)
    )
    SELECT * FROM src ORDER BY ord
  LOOP
    v_worse := false;
    IF r.cur IS NULL THEN
      v_value := 'Not Recorded Yet';
      v_note := CASE WHEN r.ord = 10 THEN 'needs two nightly readings; the first figure appears on the second morning'
                     ELSE 'this figure is stored from the first night after it was added' END;
    ELSE
      v_value := to_char(r.cur, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit;
      v_note := NULL;
      FOR v_against, v_base IN SELECT * FROM (VALUES ('day before', r.prev), ('same day last week', r.week)) c(a, b) LOOP
        IF v_base IS NULL THEN
          v_note := concat_ws('; ', v_note, v_against || ' not recorded');
          CONTINUE;
        END IF;
        IF r.direction = 'size' THEN
          v_note := concat_ws('; ', v_note, v_against || ' '
            || to_char(v_base, 'FM999,999,999,990.0') || r.unit || ' ('
            || CASE WHEN r.cur > v_base THEN 'up ' WHEN r.cur < v_base THEN 'down ' ELSE 'no change ' END
            || to_char(abs(r.cur - v_base), 'FM999,999,990.0') || r.unit || ')');
          CONTINUE;
        END IF;
        v_pct := CASE WHEN v_base = 0 THEN CASE WHEN r.cur = 0 THEN 0 ELSE NULL END
                      ELSE round(100.0 * (r.cur - v_base) / v_base, 0) END;
        v_note := concat_ws('; ', v_note, v_against || ' '
          || to_char(v_base, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit || ' ('
          || CASE WHEN v_pct IS NULL THEN 'up from none'
                  WHEN v_pct > 0 THEN 'up ' || to_char(v_pct, 'FM999,990') || '%'
                  WHEN v_pct < 0 THEN 'down ' || to_char(-v_pct, 'FM999,990') || '%'
                  ELSE 'no change' END || ')');
        -- "Worse" is more work for nobody (up) or less play by people (down).
        IF (r.direction = 'up' AND (v_pct IS NULL OR v_pct > 15))
           OR (r.direction = 'down' AND v_pct < -15) THEN
          v_worse := true;
          IF COALESCE(abs(v_pct), 1000000) > v_worst_pct THEN
            v_worst_pct := COALESCE(abs(v_pct), 1000000);
            v_worst := r.label || ' '
              || CASE WHEN v_pct IS NULL THEN 'rose from none to ' || v_value
                      WHEN r.direction = 'up' THEN 'rose ' || to_char(v_pct, 'FM999,990') || '%'
                      ELSE 'fell ' || to_char(-v_pct, 'FM999,990') || '%' END
              || ' against the ' || v_against || ' ('
              || v_value || ' against '
              || to_char(v_base, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit || ')';
          END IF;
        END IF;
      END LOOP;
      v_note := concat_ws('; ', r.extra, v_note);
    END IF;
    v_rows := v_rows || jsonb_build_object('label', r.label, 'value', v_value, 'note', v_note, 'worse', v_worse);
  END LOOP;

  v_rows := v_rows || jsonb_build_object(
    'label', 'Largest Change For The Worse',
    'value', CASE WHEN v_worst IS NULL THEN 'None Over 15%' ELSE 'See Note' END,
    'note', COALESCE(v_worst, 'no figure got worse by more than 15% against the day before or the same day last week'),
    'worse', v_worst IS NOT NULL);

  RETURN jsonb_build_object(
    'day', p_day,
    'recorded', true,
    'cost_recorded', (m -> 'cost') IS NOT NULL AND NOT ((m -> 'cost') ? 'unavailable'),
    'unavailable', m #>> '{cost,unavailable}',
    'rows', v_rows,
    'regression', v_worst);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_cost_watch(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_cost_watch(date) TO service_role;

-- The job that already writes the nightly row stores the cost figures in it.
DO $snapshot$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure);
  c_old constant text := E'  v_m := public.fn_sp_daily_metrics_compute(v_day);\n';
  c_new constant text := E'  v_m := public.fn_sp_daily_metrics_compute(v_day);\n  v_m := v_m || jsonb_build_object(''cost'', public.fn_sp_digest_cost_snapshot(v_day));\n';
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'c09e40be306548176f84cfae3571ff9b' THEN
    RAISE EXCEPTION 'COST_WATCH_SNAPSHOT_PREIMAGE_DRIFT: fn_sp_daily_metrics_snapshot is % and not the pinned preimage', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'COST_WATCH_SNAPSHOT_ANCHOR: the compute line of fn_sp_daily_metrics_snapshot did not match exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$snapshot$;

-- The digest returns the block the email renders.
DO $digest$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure);
  c_old constant text := E'    ''promo_play_through'', public.fn_ca_promo_daily_digest(v_day),\n';
  c_new constant text := E'    ''promo_play_through'', public.fn_ca_promo_daily_digest(v_day),\n    ''cost_watch'', public.fn_sp_digest_cost_watch(v_day),\n';
BEGIN
  IF md5(v_def) IS DISTINCT FROM '393b94d1910abc1622fbfabc01afd3f4' THEN
    RAISE EXCEPTION 'COST_WATCH_DIGEST_PREIMAGE_DRIFT: fn_sp_daily_digest is % and not the pinned preimage', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'COST_WATCH_DIGEST_ANCHOR: the promo_play_through line of fn_sp_daily_digest did not match exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$digest$;

-- @probe-for: public.fn_sp_digest_cost_snapshot
-- @probe-for: public.fn_sp_digest_cost_watch
-- @probe-exempt: public.fn_sp_daily_metrics_snapshot the anchored edit adds one line that calls fn_sp_digest_cost_snapshot, which is probed below and cannot raise; a full snapshot run takes 20 to 40 seconds and rewrites the nightly row, longer than this 12 s install transaction
-- @probe-exempt: public.fn_sp_daily_digest the anchored edit adds one jsonb key; a full digest run takes longer than the ordinary 12 s install transaction (its own statement timeout is 60 s), and fn_sp_digest_cost_watch is probed on its own below
DO $probe$
DECLARE
  v_day date := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1;
  v_cost jsonb;
  v_watch jsonb;
BEGIN
  v_cost := public.fn_sp_digest_cost_snapshot(v_day);
  IF v_cost IS NULL OR v_cost ? 'unavailable' OR NOT v_cost ? 'cash_table_hours'
     OR NOT v_cost ? 'satellites_dealt_no_person' OR NOT v_cost ? 'cash_table_hours_limit_no_person' THEN
    RAISE EXCEPTION 'COST_WATCH_PROBE: the nightly cost figures are incomplete (%)', v_cost;
  END IF;
  v_watch := public.fn_sp_digest_cost_watch(v_day);
  -- A stored day prints eleven rows; a day with no nightly row (a schema-only
  -- rehearsal copy has none) says so and prints nothing.
  IF v_watch IS NULL OR NOT v_watch ? 'recorded'
     OR jsonb_array_length(v_watch -> 'rows')
        <> (CASE WHEN (v_watch ->> 'recorded')::boolean THEN 11 ELSE 0 END) THEN
    RAISE EXCEPTION 'COST_WATCH_PROBE: the digest block has the wrong shape (%)', v_watch;
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure),
            '''cost_watch'', public.fn_sp_digest_cost_watch(v_day)') = 0 THEN
    RAISE EXCEPTION 'COST_WATCH_PROBE: fn_sp_daily_digest does not return cost_watch';
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure),
            'public.fn_sp_digest_cost_snapshot(v_day)') = 0 THEN
    RAISE EXCEPTION 'COST_WATCH_PROBE: fn_sp_daily_metrics_snapshot does not store the cost figures';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
