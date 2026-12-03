-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-02 04:45' AT TIME ZONE 'America/Chicago')) = 3 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-02 21:05' AT TIME ZONE 'America/Chicago')) = 7 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-05 21:05' AT TIME ZONE 'America/Chicago')) = 10 AND (SELECT occupancy_bias FROM public.ca_horse_fleet_policy WHERE scope = 'club' AND scope_key = 'fade0000-0000-0000-0000-000000000001') = 1.0 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE')
-- 20261203194215_cash_tables_follow_human_play.sql
--
-- CASH TABLES FOLLOW HUMAN PLAY (Dan, 2026-12-03).
--
-- Dan, verbatim: "WE STILL HAVE WAY TOO MANY CASH GAMES RUNNING AT ALL HOURS...
-- WE ARE GETTING KILLED WITH SUPABASE BILLING FOR ALL THE SERVER AND REAL TIME.
-- ... SIGNIFICANTLY REDUCE THE AMOUNT OF TABLES RUNNING WHEN HUMANS ARE NOT
-- ONLINE, OR ONLY A HANDFULL ARE LIVE ... NOTHING SHOULD CHANGE FOR
-- TOURNAMENTS, JUST CASH GAMES." He approved the plan below the same day.
--
-- MEASURED (production, read-only, 2026-12-03):
--   * 30 days of human cash hands (2026-11-04 .. 2026-12-03 Chicago): 102
--     humans. The most cash tables with a human on them at one moment (5-minute
--     buckets) in ANY hour of the day was 6; the hourly maximum ranges 2-6 and
--     the hourly average 0.5-2.4.
--   * 7 days of all cash hands: 404,209 cash hands, 8,741 (2.2%) with a human.
--     Horse-only cash hands were 46% of every hand dealt on the platform.
--   * Concurrent dealing cash tables tracked fn_cash_hourly_table_range's
--     caps exactly: ~40 at 20:00-22:59 weekdays, 54 weekend peak, 5-8 overnight.
--     The floor followed a fixed curve, not demand.
--   * 44% of last week's human cash sessions started at a table that was not
--     already dealing, so humans do not depend on a pre-running horse table.
--
-- WHAT CHANGES (functions and one config row only; zero DDL on tables, zero
-- hot-table locks, zero money moves, tournaments untouched - the census and
-- every hourly door already exclude tournament and Spin tables):
--
-- 1. fn_cash_hourly_table_range: new weekday caps, Chicago hours 0..23,
--      5 4 4 3 3 3 3 3 3 4 4 4 5 5 5 5 5 6 6 6 6 7 7 6   (112 table-hours)
--    replacing 25 18 18 8 7 6 6 7 11 13 16 17 17 18 18 18 20 22 30 33 40 40 40 29
--    (477). The plan Dan approved first was sized at two tables above the
--    30-day maximum of human tables in each hour (169 table-hours); Dan then
--    ordered it cut by another third ("i would even cut the cash games by 33%
--    more then your suggestion... we don't need this many running for a hand
--    full of humans"), so every weekday hour is round(that plan x 0.67), never
--    below 3. The cap only limits HORSE-ONLY tables: a human-started table is
--    always admitted on top of it (20261116153902 human expansion), and a table
--    with a human on it, or one a human left under 30 minutes ago
--    (fn_cash_hourly_table_census), is never counted against the budget or
--    closed. Weekend arrays stay ceil(weekday x 1.33), so Dan's 2026-11-29 "a
--    third more on Saturday and Sunday" holds unchanged. Nothing else in the
--    function moves: the quarter-hour smoothing, the weekend floor and the
--    output columns are byte-for-byte the 20261202174000 body. The existing
--    drain closes one settled, least-played horse-only table every 2-4 minutes
--    through the platform cash-out door; horses keep every chip.
--
-- 2. Midway Union horse fleet policy occupancy_bias 2.0 -> 1.0. The 2.0 was set
--    on 2026-10-23 so the Lightning test games could reach 50 horses; that
--    test is over. 1.0 returns occupancyTargetFor's target unchanged, exactly
--    as every other club and the global row run.
--
-- Native proof: scripts/ci/test-cash-tables-follow-human-play-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
     md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'e77d635d47058079541921360ce89eb8' THEN
    RAISE EXCEPTION 'cash_tables_follow_human_play_predecessor_changed:fn_cash_hourly_table_range';
  END IF;
END $preimage$;

-- 1. The hourly cash table curve follows measured human play.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- CASH TABLES FOLLOW HUMAN PLAY (Dan 2026-12-03, 20261203194215): the weekday
 -- caps are sized from 30 days of measured human cash play, then cut a further
 -- third on Dan's order. They limit horse-only tables; humans always get a table.
 -- Saturday and Sunday in Chicago run at least a third more tables (Dan 2026-11-29).
 -- Downward hour transitions step smoothly across four 15-minute quarters so
 -- top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 WITH cfg AS (
   SELECT
     ARRAY[4,3,3,2,2,2,2,2,2,3,3,3,4,4,4,4,4,5,5,5,5,6,6,5] AS lo,
     ARRAY[5,4,4,3,3,3,3,3,3,4,4,4,5,5,5,5,5,6,6,6,6,7,7,6] AS hi,
     ARRAY[6,4,4,3,3,3,3,3,3,4,4,4,6,6,6,6,6,7,7,7,7,8,8,7] AS wlo,
     ARRAY[7,6,6,4,4,4,4,4,4,6,6,6,7,7,7,7,7,8,8,8,8,10,10,8] AS whi
 ),
 clocks AS (
   SELECT
     extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer AS h,
     extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') IN (6, 7) AS wk,
     (floor(extract(minute FROM p_at AT TIME ZONE 'America/Chicago') / 15)::integer + 1) AS step,
     extract(hour FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago')::integer AS ph,
     extract(isodow FROM (p_at - interval '1 hour') AT TIME ZONE 'America/Chicago') IN (6, 7) AS pwk
 ),
 raw AS (
   SELECT
     c.h,
     c.wk,
     c.step,
     g.lo[c.h + 1] AS wd_cur_min,
     g.hi[c.h + 1] AS wd_cur_cap,
     g.lo[((c.h + 23) % 24) + 1] AS wd_prev_min,
     g.hi[((c.h + 23) % 24) + 1] AS wd_prev_cap,
     CASE WHEN c.wk THEN g.wlo[c.h + 1] ELSE g.lo[c.h + 1] END AS cur_min,
     CASE WHEN c.wk THEN g.whi[c.h + 1] ELSE g.hi[c.h + 1] END AS cur_cap,
     CASE WHEN c.pwk THEN g.wlo[c.ph + 1] ELSE g.lo[c.ph + 1] END AS prev_min,
     CASE WHEN c.pwk THEN g.whi[c.ph + 1] ELSE g.hi[c.ph + 1] END AS prev_cap
   FROM clocks c CROSS JOIN cfg g
 ),
 smoothed AS (
   SELECT
     r.h,
     r.wk,
     CASE WHEN r.wd_cur_cap < r.wd_prev_cap
          THEN r.wd_prev_cap - round(((r.wd_prev_cap - r.wd_cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_cap END AS wd_eff_cap,
     CASE WHEN r.wd_cur_min < r.wd_prev_min
          THEN r.wd_prev_min - round(((r.wd_prev_min - r.wd_cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.wd_cur_min END AS wd_eff_min,
     CASE WHEN r.cur_cap < r.prev_cap
          THEN r.prev_cap - round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_cap END AS raw_cap,
     CASE WHEN r.cur_min < r.prev_min
          THEN r.prev_min - round(((r.prev_min - r.cur_min)::numeric * r.step) / 4.0)::integer
          ELSE r.cur_min END AS raw_min
   FROM raw r
 ),
 enforced AS (
   SELECT
     s.h,
     CASE WHEN s.wk THEN greatest(s.raw_cap, ceil(s.wd_eff_cap * 1.33)::integer) ELSE s.raw_cap END AS eff_cap,
     CASE WHEN s.wk THEN greatest(s.raw_min, ceil(s.wd_eff_min * 1.33)::integer) ELSE s.raw_min END AS eff_min
   FROM smoothed s
 )
 SELECT e.h, least(e.eff_min, e.eff_cap), e.eff_cap
   FROM enforced e;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

-- 2. Midway Union fleet policy: the Lightning-test occupancy bias ends.
UPDATE public.ca_horse_fleet_policy
   SET occupancy_bias = 1.0,
       notes = 'Dan 2026-12-03: cash tables follow human play (20261203194215); the 2026-10-23 Lightning-test bias of 2.0 ended. Previous note: Dan 2026-10-23: Midway tables fill full so the Lightning test games (NLH and PLO4 0.25/0.50 Madness) reach their 50 horses',
       updated_at = now()
 WHERE scope = 'club'
   AND scope_key = 'fade0000-0000-0000-0000-000000000001'
   AND occupancy_bias = 2.0;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (timestamp '2026-12-02 04:45', 3),   -- Wednesday 04:45, steady night hour
    (timestamp '2026-12-02 21:05', 7),  -- Wednesday 21:05, rising hour
    (timestamp '2026-12-02 23:59', 6),   -- Wednesday 23:59, last quarter of a step-down
    (timestamp '2026-12-05 21:05', 10),  -- Saturday 21:05, weekend peak
    (timestamp '2026-12-06 04:45', 4)    -- Sunday 04:45
  ) x(at_local, cap) LOOP
    IF (SELECT table_cap FROM public.fn_cash_hourly_table_range(v.at_local AT TIME ZONE 'America/Chicago'))
       IS DISTINCT FROM v.cap THEN
      RAISE EXCEPTION 'probe_cash_cap_wrong:% expected %', v.at_local, v.cap;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postcondition$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_horse_fleet_policy
              WHERE scope = 'club' AND scope_key = 'fade0000-0000-0000-0000-000000000001'
                AND occupancy_bias IS DISTINCT FROM 1.0) THEN
    RAISE EXCEPTION 'cash_tables_follow_human_play_midway_bias_not_reset';
  END IF;
END $postcondition$;

COMMIT;
