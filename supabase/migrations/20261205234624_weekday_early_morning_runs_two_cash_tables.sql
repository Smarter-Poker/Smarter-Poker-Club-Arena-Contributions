-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 06:30' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-12 06:30' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 04:45' AT TIME ZONE 'America/Chicago')) = 3 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 09:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 21:05' AT TIME ZONE 'America/Chicago')) = 7 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-12 21:05' AT TIME ZONE 'America/Chicago')) = 8 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE')
-- 20261205234624_weekday_early_morning_runs_two_cash_tables.sql
--
-- THE WEEKDAY EARLY MORNING RUNS TWO CASH TABLES, NOT THREE (Dan, 2026-12-05).
--
-- Dan, round 2 of the Supabase cost order, verbatim: "FINISH UP ANY AND ALL
-- UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF
-- THESE". This lane: lower the weekday overnight cash cap from 3 to 2 horse-only
-- tables in the hours where human cash play shows essentially no use beyond one
-- table.
--
-- MEASURED (production, read-only, 2026-12-05 17:50 Chicago; hand_history
-- has_human cash hands, tournament_id IS NULL, last 30 days, 22 weekdays,
-- Chicago time, 5-minute buckets = 264 per hour of day):
--   hour  avg human tables  buckets with >=1  >=2 human tables  max at once
--   03    0.52              40.2%             11.4%             2
--   04    0.40              31.1%              8.7%             2
--   05    0.34              28.8%              4.5%             3
--   06    0.26              22.7%              3.0%             2
--   07    0.25              23.1%              0.8%             3
--   08    0.26              22.0%              3.8%             2
--   09    0.29              21.2%              6.4%             4  (cap is 4)
-- Rule applied: a cap-3 weekday hour drops to 2 when a second simultaneous
-- human table occurred in under 5% of its 5-minute buckets. That is 05:00-08:59
-- (4.5, 3.0, 0.8, 3.8%). 03:00-04:59 (11.4, 8.7%) keep 3.
--
-- WHAT CHANGES (one function; zero table DDL, zero hot-table locks, zero money
-- moves; tournaments and Spins untouched, as the census excludes them):
--   weekday hi  5 4 4 3 3 2 2 2 2 4 4 4 5 5 5 5 5 6 6 6 6 7 7 6  (108, was 112)
--   weekday lo  4 3 3 2 2 1 1 1 1 3 3 3 4 4 4 4 4 5 5 5 5 6 6 5  (lo = hi - 1)
--   weekend     floor(weekday x 1.2), Dan's 2026-12-03 rule kept exactly:
--   whi         6 4 4 3 3 2 2 2 2 4 4 4 6 6 6 6 6 7 7 7 7 8 8 7  (121, was 125)
--   wlo         4 3 3 2 2 1 1 1 1 3 3 3 4 4 4 4 4 6 6 6 6 7 7 6
-- The quarter-hour step-down (05:00 steps 3 -> 2 over four quarters), the 20%
-- weekend ceiling and the output columns are byte-for-byte the 20261204021701
-- body. The cap only limits HORSE-ONLY tables: a human who starts a table is
-- always admitted on top of it (20261116153902), and a table with a human on
-- it, or one a human left under 30 minutes ago, is never counted or closed
-- (fn_cash_hourly_table_census). With 20261205145812 (every played game gets
-- one table before any game gets two) cap 2 keeps the two most-played games
-- one table each; measured today (fn_cash_game_popularity_ranked, 7d/30d):
-- PLO5 1/2 Madness 28/89 and NLH 0.05/0.10 Classic 27/63, then NLH 1/2
-- Classic 12/37. So one Omaha and one Hold'em table.
--
-- Native proof: scripts/ci/test-weekday-early-morning-two-tables-postgres.py
-- (chained from scripts/ci/test-hourly-cash-caps-postgres.py).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
     md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '18a8d1fc67d8043da6f856ecd48a47cf' THEN
    RAISE EXCEPTION 'early_morning_two_tables_predecessor_changed:fn_cash_hourly_table_range';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- CASH TABLES FOLLOW HUMAN PLAY (Dan 2026-12-03, 20261203194215): the weekday
 -- caps are sized from 30 days of measured human cash play, then cut a further
 -- third on Dan's order. They limit horse-only tables; humans always get a table.
 -- Saturday and Sunday in Chicago run AT MOST 20% more tables than the same weekday
 -- hour, rounded down (Dan 2026-12-03, 20261204021701; replaces the 2026-11-29 third).
 -- Weekday 05:00-08:59 run 2 tables, not 3: across 30 days a second simultaneous
 -- human cash table appeared in under 5% of those hours' 5-minute buckets (Dan
 -- 2026-12-05, 20261205234624). Hours 03:00-04:59 (8.7-11.4%) keep 3.
 -- Downward hour transitions step smoothly across four 15-minute quarters so
 -- top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 WITH cfg AS (
   SELECT
     ARRAY[4,3,3,2,2,1,1,1,1,3,3,3,4,4,4,4,4,5,5,5,5,6,6,5] AS lo,
     ARRAY[5,4,4,3,3,2,2,2,2,4,4,4,5,5,5,5,5,6,6,6,6,7,7,6] AS hi,
     ARRAY[4,3,3,2,2,1,1,1,1,3,3,3,4,4,4,4,4,6,6,6,6,7,7,6] AS wlo,
     ARRAY[6,4,4,3,3,2,2,2,2,4,4,4,6,6,6,6,6,7,7,7,7,8,8,7] AS whi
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
     CASE WHEN s.wk THEN least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer) ELSE s.raw_cap END AS eff_cap,
     CASE WHEN s.wk THEN least(s.raw_min, floor(s.wd_eff_min * 1.2)::integer) ELSE s.raw_min END AS eff_min
   FROM smoothed s
 )
 SELECT e.h, least(e.eff_min, e.eff_cap), e.eff_cap
   FROM enforced e;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
DECLARE v record;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    (timestamp '2026-12-09 06:30', 2),
    (timestamp '2026-12-09 05:50', 2),
    (timestamp '2026-12-09 05:05', 3),
    (timestamp '2026-12-09 04:45', 3),
    (timestamp '2026-12-09 09:05', 4),
    (timestamp '2026-12-09 21:05', 7),
    (timestamp '2026-12-12 06:30', 2),
    (timestamp '2026-12-12 21:05', 8)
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

COMMIT;
