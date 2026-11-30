-- 20261129223443_weekends_run_a_third_more_cash_tables.sql
--
-- WEEKENDS RUN A THIRD MORE CASH TABLES.
--
-- Dan, 2026-11-29 16:12 Chicago: "AND THIS IS SUNDAY, ITS A PRIME DAY.
-- SATURDAY AND SUNDAY SHOULD ALWAYS HAVE MORE TABLES THEN WEEK DAYS BE 33%."
--
-- fn_cash_hourly_table_range (20261116153902) held one 24-hour schedule for
-- every day of the week, so a Sunday afternoon had the same 18-20 table cap
-- as a Tuesday. Measured at 16:10 Chicago today: 20 counted tables against a
-- cap of 20, every game on one table, 16 games waiting for a slot.
--
-- Saturday and Sunday (the Chicago calendar days, so Friday and Saturday
-- nights past midnight are weekend hours, as roomBandAt reads Sunday 02:30 as
-- Saturday night; Sunday night past midnight is Monday, a weekday) now read a
-- second schedule: every weekday number times 1.33, rounded up, so a weekend
-- hour always has at least 33% more tables than the same weekday hour.
--
--   weekday cap: 25 18 18 15 10  8  7  9 11 13 16 17 17 18 18 18 20 22 30 33 40 40 40 29
--   weekend cap: 34 24 24 20 14 11 10 12 15 18 22 23 23 24 24 24 27 30 40 44 54 54 54 39
--   weekday min: 18 15 15 12  7  5  5  7  9 10 12 13 15 15 15 15 15 18 22 25 30 30 30 25
--   weekend min: 24 20 20 16 10  7  7 10 12 14 16 18 20 20 20 20 20 24 30 34 40 40 40 34
--
-- Every hourly door (census, admissions, admit, feeder opener, call
-- admissibility, drain, close) and the engine's readHourlyCashRoom already
-- read this one function, so nothing else changes. Weekday numbers are
-- byte-for-byte the 2026-11-16 schedule. Zero table DDL. Native proof:
-- scripts/ci/test-weekends-run-a-third-more-tables-postgres.py.
-- Reserved by scripts/new-migration.mjs.
--
-- @live-proof: (SELECT bool_and(we.table_cap >= ceil(wd.table_cap * 1.33) AND we.target_min >= ceil(wd.target_min * 1.33) AND we.local_hour = wd.local_hour) FROM generate_series(0, 23) h, LATERAL public.fn_cash_hourly_table_range((timestamp '2026-11-28 00:30' + make_interval(hours => h)) AT TIME ZONE 'America/Chicago') we, LATERAL public.fn_cash_hourly_table_range((timestamp '2026-11-25 00:30' + make_interval(hours => h)) AT TIME ZONE 'America/Chicago') wd) AND (SELECT table_cap = 27 FROM public.fn_cash_hourly_table_range(timestamp '2026-11-29 16:10' AT TIME ZONE 'America/Chicago')) AND (SELECT table_cap = 20 FROM public.fn_cash_hourly_table_range(timestamp '2026-11-30 16:10' AT TIME ZONE 'America/Chicago')) AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy())

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
 IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
  md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
   IS DISTINCT FROM '9cff7fa91b138293b5ee0932d1742cb8' THEN
  RAISE EXCEPTION 'weekend_cash_tables_predecessor_changed:fn_cash_hourly_table_range';
 END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- Saturday and Sunday in Chicago run a third more tables (Dan 2026-11-29).
 SELECT h,
        CASE WHEN weekend THEN wlo[h+1] ELSE lo[h+1] END,
        CASE WHEN weekend THEN whi[h+1] ELSE hi[h+1] END
 FROM
 (SELECT extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer h,
  extract(isodow FROM p_at AT TIME ZONE 'America/Chicago') IN (6, 7) weekend,
  ARRAY[18,15,15,12,7,5,5,7,9,10,12,13,15,15,15,15,15,18,22,25,30,30,30,25] lo,
  ARRAY[25,18,18,15,10,8,7,9,11,13,16,17,17,18,18,18,20,22,30,33,40,40,40,29] hi,
  ARRAY[24,20,20,16,10,7,7,10,12,14,16,18,20,20,20,20,20,24,30,34,40,40,40,34] wlo,
  ARRAY[34,24,24,20,14,11,10,12,15,18,22,23,23,24,24,24,27,30,40,44,54,54,54,39] whi) q;
$function$;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
DECLARE v_cap integer;
BEGIN
 SELECT table_cap INTO v_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-11-29 16:10' AT TIME ZONE 'America/Chicago');
 IF v_cap IS DISTINCT FROM 27 THEN RAISE EXCEPTION 'probe_unexpected_weekend_cap:%', v_cap; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
