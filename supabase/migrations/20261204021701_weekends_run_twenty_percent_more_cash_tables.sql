-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-05 21:05' AT TIME ZONE 'America/Chicago')) = 8 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-05 04:45' AT TIME ZONE 'America/Chicago')) = 3 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-02 21:05' AT TIME ZONE 'America/Chicago')) = 7 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE')
-- 20261204021701_weekends_run_twenty_percent_more_cash_tables.sql
--
-- WEEKENDS RUN AT MOST 20% MORE CASH TABLES (Dan, 2026-12-03 20:14-20:15 CST).
--
-- Dan, verbatim: "WE DO NOT NEED 11-29 ON THE WEEKENDS. YOU CAN INCREASE WEEKEND
-- TABLES BY 20% FROM THERE BASE LINE ONLY." / "NO WEEKEND CAN INCREASE BY UP TO
-- 20% FROM WHAT IT CURRENTLY IS AT NOW FOR THE MONDAY - THURSDAY" / "DON'T GO
-- NUTS AND ADD A SHIT TON OF TABLES ON THE WEEKEND".
--
-- This replaces Dan's 2026-11-29 "a third more on Saturday and Sunday" rule.
-- Weekday caps (20261203194215) are unchanged. Saturday and Sunday (Chicago)
-- now run floor(weekday x 1.2) in every hour, so no hour ever exceeds +20%:
--   weekday  5 4 4 3 3 3 3 3 3 4 4 4 5 5 5 5 5 6 6 6 6 7 7 6   (112 table-hours)
--   weekend  6 4 4 3 3 3 3 3 3 4 4 4 6 6 6 6 6 7 7 7 7 8 8 7   (125 table-hours, was 156)
-- The weekend enforcement changes from a floor of ceil(x1.33) to a ceiling of
-- floor(x1.2), applied to the smoothed weekday value, so the quarter-hour
-- step-down across a weekday/weekend boundary can never lift an hour above it.
-- Nothing else moves. The cap limits horse-only tables; humans always get a
-- table (20261116153902 human expansion). Tournaments are not in the census.
-- Native proof: scripts/ci/test-weekends-run-twenty-percent-more-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
     md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '64da147729998e7bf3f9994742c6cd9c' THEN
    RAISE EXCEPTION 'weekends_twenty_percent_predecessor_changed:fn_cash_hourly_table_range';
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
 -- Downward hour transitions step smoothly across four 15-minute quarters so
 -- top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 WITH cfg AS (
   SELECT
     ARRAY[4,3,3,2,2,2,2,2,2,3,3,3,4,4,4,4,4,5,5,5,5,6,6,5] AS lo,
     ARRAY[5,4,4,3,3,3,3,3,3,4,4,4,5,5,5,5,5,6,6,6,6,7,7,6] AS hi,
     ARRAY[4,3,3,2,2,2,2,2,2,3,3,3,4,4,4,4,4,6,6,6,6,7,7,6] AS wlo,
     ARRAY[6,4,4,3,3,3,3,3,3,4,4,4,6,6,6,6,6,7,7,7,7,8,8,7] AS whi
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
    (timestamp '2026-12-02 21:05', 7),
    (timestamp '2026-12-05 21:05', 8),
    (timestamp '2026-12-05 04:45', 3),
    (timestamp '2026-12-06 13:30', 6)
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
