-- @live-proof: (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 06:30' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 04:50' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 12:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 21:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-12 21:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-13 00:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 21:05' AT TIME ZONE 'America/Chicago')) = 3 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE')
-- 20261207045821_cash_caps_follow_human_play_round_three.sql
--
-- CASH CAPS FOLLOW HUMAN PLAY, ROUND 3 (owner cost order, 2026-12-06).
--
-- The owner asked for the number of horse-only cash tables to be cut again to
-- lower the Supabase bill. This lowers the hourly cap of HORSE-ONLY cash tables
-- in every Chicago hour that still ran more than the measured human play needs.
--
-- MEASURED (production, read-only, 2026-12-06 22:55 Chicago; hand_history,
-- tournament_id IS NULL, Chicago hours 2026-12-04 00:00 .. 2026-12-06 22:59):
--   * Hours with no human hand at all still dealt 136-702 cash hands, all of
--     them horse against horse (for example 2026-12-04 05:00-11:59: 242-313 an
--     hour on 3-4 tables; 2026-12-06 21:00: 702 hands on 9 tables).
--   * Distinct cash tables that dealt a human in during one clock hour: 0 in
--     24 of 71 hours, 1 in 26, 2 in 16, 3 in 4, 4 in 1. Never more than 4.
--   * Since 20261205145812 (every played game gets one table before any game
--     gets two) the three most played games hold the first three horse-only
--     slots: PLO5 1/2 Madness, NLH 0.05/0.10 Classic, NLH 1/2 Classic. From
--     2026-12-05 10:30 Chicago both 1/2 games dealt in every 5-minute bucket of
--     every hour outside 05:00-07:59, including the cap-3 stretch 2026-12-06
--     03:15-04:59 (the only other gaps are the three-hourly engine cutovers).
--
-- WHAT CHANGES (one function; zero table DDL, zero hot-table locks, zero money
-- moves; tournaments and Spins untouched, as the census excludes them):
--   weekday hi  4 4 4 4 2 2 2 2 2 4 4 4 4 4 4 4 4 4 4 4 4 4 4 4  (86, was 108)
--   weekday lo  3 3 3 3 1 1 1 1 1 3 3 3 3 3 3 3 3 3 3 3 3 3 3 3  (lo = hi - 1)
--   weekend     floor(weekday x 1.2), the 2026-12-03 rule kept exactly. At caps
--               of 2 and 4 that is 2 and 4, so Saturday and Sunday run the
--               weekday schedule (86, was 121). "At most 20% more" still holds
--               and stays enforced as a ceiling in the function.
-- The quarter-hour step-down (04:00 steps 4 -> 3 -> 2: 3 until 04:29, 2 from
-- 04:30), the 20% weekend ceiling, the output columns, the grants and
-- every statement outside the four arrays and the leading comment are
-- byte-for-byte the 20261205234624 body.
--
-- WHAT DOES NOT CHANGE:
--   * The cap only limits HORSE-ONLY tables. A human who starts a table is
--     always admitted on top of it (20261116153902), and a table with a human on
--     it, or one a human left under 30 minutes ago, is never closed
--     (fn_cash_hourly_table_census, 20261129220330).
--   * The lowest cap stays 2, so the engine floor constants tied to it
--     (DealRateVerifier FLEET_FLOOR_TABLES = 2, StableHand NIGHT_MIN_OPEN_TABLES
--     = 2, alert HorseFleetNotSeated fallback < 8) need no change. The running
--     engine reads this function's target_min every check and clamps it to at
--     least 2, so its floor alarm follows the new lower minimums at once; no
--     engine release is needed and none is waiting.
--     tests/fleet-floor-honours-designed-cash-cap.law.test.ts pins this.
--   * Owner ruling 2026-11-05 (a Classic 1/2 No Limit and a Classic 1/2 PLO
--     game run at all hours except 4 AM to 9 AM Chicago): the cap-2 hours are
--     exactly 04:00 to 08:59. Every other hour runs 4, not 3, on purpose: a
--     companion change reserves one horse-only slot each for NLH 1/2 Classic
--     and PLO4 1/2 Classic outside 04:00-08:59, and at cap 3 that would leave
--     one slot chosen by human play, so PLO5 1/2 Madness (the most played human
--     cash game) would lose its horse table. Cap 4 keeps two such slots.
--
-- Native proof: scripts/ci/test-cash-caps-round-three-postgres.py (chained
-- from scripts/ci/test-hourly-cash-caps-postgres.py).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
     md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '9c52022e3625be096810b02c658d6f2f' THEN
    RAISE EXCEPTION 'cash_caps_round_three_predecessor_changed:fn_cash_hourly_table_range';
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
 -- 2026-12-05, 20261205234624).
 -- ROUND 3 (owner cost order 2026-12-06, 20261207045821): 04:00-08:59 run 2,
 -- every other hour runs 4 (86 weekday table-hours, was 108). Measured
 -- 2026-12-04..06: hours with no human still dealt 136-702 horse-only cash
 -- hands. At these sizes floor(weekday x 1.2) equals the weekday number, so
 -- Saturday and Sunday run the weekday schedule; the 20% ceiling stays enforced.
 -- Downward hour transitions step smoothly across four 15-minute quarters so
 -- top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 WITH cfg AS (
   SELECT
     ARRAY[3,3,3,3,1,1,1,1,1,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3] AS lo,
     ARRAY[4,4,4,4,2,2,2,2,2,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4] AS hi,
     ARRAY[3,3,3,3,1,1,1,1,1,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3] AS wlo,
     ARRAY[4,4,4,4,2,2,2,2,2,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4] AS whi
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
    (timestamp '2026-12-09 00:05', 4),
    (timestamp '2026-12-09 03:50', 4),
    (timestamp '2026-12-09 04:05', 3),
    (timestamp '2026-12-09 04:20', 3),
    (timestamp '2026-12-09 04:35', 2),
    (timestamp '2026-12-09 04:50', 2),
    (timestamp '2026-12-09 06:30', 2),
    (timestamp '2026-12-09 08:50', 2),
    (timestamp '2026-12-09 09:05', 4),
    (timestamp '2026-12-09 16:50', 4),
    (timestamp '2026-12-09 21:05', 4),
    (timestamp '2026-12-09 23:20', 4),
    (timestamp '2026-12-12 04:20', 3),
    (timestamp '2026-12-12 06:30', 2),
    (timestamp '2026-12-12 12:05', 4),
    (timestamp '2026-12-12 21:05', 4),
    (timestamp '2026-12-13 23:20', 4)
  ) x(at_local, cap) LOOP
    IF (SELECT table_cap FROM public.fn_cash_hourly_table_range(v.at_local AT TIME ZONE 'America/Chicago'))
       IS DISTINCT FROM v.cap THEN
      RAISE EXCEPTION 'probe_cash_cap_wrong:% expected %', v.at_local, v.cap;
    END IF;
  END LOOP;
  IF (SELECT min(r.table_cap) FROM generate_series(
        timestamptz '2026-12-07 00:00 America/Chicago',
        timestamptz '2026-12-13 23:45 America/Chicago', interval '15 minutes') g,
        LATERAL public.fn_cash_hourly_table_range(g) r) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'probe_cash_cap_wrong:lowest cap of the week must be 2';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
