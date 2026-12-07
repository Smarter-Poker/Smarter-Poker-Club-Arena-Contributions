-- @live-proof: EXISTS (SELECT 1 FROM public.cash_floor_presence_policy WHERE id) AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 06:30' AT TIME ZONE 'America/Chicago')) = 2 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 12:05' AT TIME ZONE 'America/Chicago')) = 4 AND (SELECT target_min FROM public.fn_cash_hourly_table_range(timestamp '2026-12-09 21:05' AT TIME ZONE 'America/Chicago')) = 3 AND (SELECT table_cap BETWEEN 2 AND 4 AND target_min BETWEEN 1 AND table_cap FROM public.fn_cash_hourly_table_range()) AND (SELECT live_cap FROM public.fn_cash_floor_live_cap(2, clock_timestamp())) = 2 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone)', 'EXECUTE') AND NOT has_table_privilege('anon', 'public.cash_floor_presence_policy', 'SELECT')
-- 20261207164110_the_cash_floor_follows_live_humans.sql
--
-- THE CASH FLOOR FOLLOWS LIVE HUMANS (owner cost programme, 2026-12-07).
--
-- Until now the number of HORSE-ONLY cash tables followed the clock alone: 4 in
-- every Chicago hour except 04:00-08:59 (2), whoever was or was not around.
-- This file builds the rule that makes that schedule the CEILING and runs the
-- floor at the quiet level (2 tables) while no person is on the cash floor. It
-- installs switched OFF (see THE SWITCH below): until the row is turned on,
-- every number is exactly today's.
--
-- MEASURED (production, read-only, 2026-12-07 about 11:00 Chicago):
--   * hand_history, tournament_id IS NULL AND has_human, the last 30 days in
--     5-minute buckets (8,640): a person was dealt a cash hand in 51.6% of them.
--   * Replaying this rule over those buckets (ceiling 4, or 2 in 04:00-08:59;
--     hold 45 minutes after the last human hand, the middle of the 30-60 minute
--     dwell; then one table down per 15 minutes; quiet level 2): 78.1 horse-only
--     table-hours a day against the schedule's 86.0, so 7.9 a day fewer (9%),
--     and the floor rose for a person 102 times in 30 days (3.4 a day).
--   * The engine's alarms read target_min and clamp it to at least 2
--     (DealRateVerifier FLEET_FLOOR_TABLES, StableHand NIGHT_MIN_OPEN_TABLES,
--     alert HorseFleetNotSeated fallback < 8), so 2 stays the absolute floor: a
--     quiet level of 1 would page exactly as the 2026-12-05 cap change did.
--
-- THE RULE (public.fn_cash_floor_live_cap, read by fn_cash_hourly_table_range):
--   * A person is "on the cash floor" exactly as the census already says it
--     (fn_cash_hourly_table_census): seated at an open cash table, or the
--     table's last human left less than fn_cash_human_departure_dwell ago
--     (30-60 minutes, fixed per table). Horse activity is never read.
--   * While a person is on the floor: the ceiling, at once. Rising has no
--     delay and no step, so a person is never slowed. (A person's own table
--     never depended on the cap: fn_cash_hourly_table_admissions admits any
--     table with a human on it, whatever the budget says.)
--   * When the last human table's dwell ends the cap steps down one table per
--     15 minutes (ceiling - 1 at once, ceiling - 2 fifteen minutes later) and
--     stops at the quiet level, 2. The existing floor pacing still spaces any
--     two closures 2-4 minutes apart (cash_hourly_table_pacing.next_close_at),
--     so nothing mass-closes even if the evidence table itself has closed.
--   * It cannot oscillate: it rises only on a real person and falls only after
--     that person's table has been without one for 30-60 minutes.
--   * target_min (read only by the alarms and telemetry) follows the live cap
--     down immediately (live cap - 1, never above the schedule's minimum) and
--     back up only once a person has been on the floor for 15 minutes, so a
--     floor that has just been asked to grow is not paged for not yet growing.
--   * Any p_at more than 2 minutes from the present returns the schedule: live
--     presence only speaks for now. Every existing probe and proof that asks
--     about a named future instant therefore reads exactly what it read before.
--   * Platform-wide presence (lobby, profiles.last_seen) is NOT read: neither is
--     indexed for a "most recent person" read, and a 1.1M-row or per-profile
--     scan inside the slot plan is not cheap. Cash presence only.
--
-- THE SWITCH: one row, public.cash_floor_presence_policy. enabled FALSE (or a
-- missing row) returns exactly the schedule at every instant; the presence read
-- is not even executed. quiet_tables is the quiet level (2, never below 2).
--
-- INSTALLED OFF, and why. The alarm side is settled: the quiet level is the
-- same cap (2) and minimum (1, clamped to 2 by the engine) the floor already
-- runs every night from 04:30 to 08:59. What is not settled is a player cost
-- measured while building this (production, read-only, same 30 days): of 846
-- human cash sessions, 112 began while this rule would have had the floor
-- lowered, and 17 of those joined a table that was already dealing; 14 of the
-- 17 were not one of the two ruled 1/2 games (PLO5 1/2 six times, No Limit
-- 0.05/0.10 four times). At the quiet level those tables are not running, so
-- about one arriving person every two days would start the table and wait for
-- Horses (the usual 3-7 minutes) instead of sitting straight into a running
-- game, to save about 340 horse-only hands a day. The owner's standing rule is
-- that nothing makes a real player wait longer, so the rule ships built,
-- proved and OFF, and turning it on is a decision, not a default.
--   Switch on (data only, no DDL, no reload, effective on the next read):
--     UPDATE public.cash_floor_presence_policy SET enabled = true, updated_at = now() WHERE id;
--   Switch off again:
--     UPDATE public.cash_floor_presence_policy SET enabled = false, updated_at = now() WHERE id;
--   A quiet level of 3 (keeps one more game running; about half the saving):
--     UPDATE public.cash_floor_presence_policy SET quiet_tables = 3, updated_at = now() WHERE id;
--
-- WHAT DOES NOT CHANGE: the schedule arrays, the quarter-hour step-down, the
-- weekend ceiling, local_hour (so fn_cash_hourly_ruled_games still reserves the
-- Classic 1/2 No Limit and Classic 1/2 PLO4 tables outside 04:00-08:59; at the
-- quiet level they are the two tables that run), every other cash-floor
-- function, the human dwell, human-started tables on top of the cap, grants.
-- No table is altered, no hot table is locked, no money moves.
--
-- UNDO: switch it off (above). To remove it entirely, reinstall the body of
-- fn_cash_hourly_table_range from 20261207045821 and then
--   DROP FUNCTION public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone);
--   DROP TABLE public.cash_floor_presence_policy;
--
-- Native proof: scripts/ci/test-the-cash-floor-follows-live-humans-postgres.py
-- (chained from scripts/ci/test-hourly-cash-caps-postgres.py).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_table_range(timestamp with time zone)') IS NULL OR
     md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '9dd3a1ca14fc3adde652c2373e3adbe4' THEN
    RAISE EXCEPTION 'cash_floor_follows_live_humans_predecessor_changed:fn_cash_hourly_table_range';
  END IF;
  IF to_regprocedure('public.fn_cash_human_departure_dwell(uuid)') IS NULL THEN
    RAISE EXCEPTION 'cash_floor_follows_live_humans_predecessor_missing:fn_cash_human_departure_dwell';
  END IF;
  IF to_regclass('public.cash_floor_presence_policy') IS NOT NULL OR
     to_regprocedure('public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone)') IS NOT NULL THEN
    RAISE EXCEPTION 'cash_floor_follows_live_humans_already_installed';
  END IF;
END $preimage$;

CREATE TABLE public.cash_floor_presence_policy (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled      boolean NOT NULL,
  quiet_tables integer NOT NULL DEFAULT 2 CHECK (quiet_tables BETWEEN 2 AND 8),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.cash_floor_presence_policy IS
  'One row. enabled = the horse-only cash floor follows live human presence (fn_cash_floor_live_cap): the hourly schedule is the ceiling and the floor runs quiet_tables tables (never below 2, the engine alarms'' floor) while nobody is on the cash floor. FALSE or no row = exactly the fixed schedule of fn_cash_hourly_table_range. Installed off. Data-only switch: UPDATE ... SET enabled = true.';
INSERT INTO public.cash_floor_presence_policy (id, enabled, quiet_tables) VALUES (true, false, 2);
ALTER TABLE public.cash_floor_presence_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cash_floor_presence_policy FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.cash_floor_presence_policy TO service_role;

CREATE FUNCTION public.fn_cash_floor_live_cap(
  p_ceiling integer,
  p_at timestamp with time zone,
  p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(live_cap integer, floor_basis integer)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- THE CASH FLOOR FOLLOWS LIVE HUMANS (20261207164110). p_ceiling is the fixed
 -- schedule's cap. live_cap is the cap the floor runs now; floor_basis is the cap
 -- the alarm minimum is taken from (it lags a rise by c_grow).
 -- A person on the cash floor is what fn_cash_hourly_table_census calls a human
 -- table: a human seated at an open cash table, or a table inside its
 -- fn_cash_human_departure_dwell (30-60 minutes). Horses are never read.
DECLARE
  c_floor constant integer := 2;                      -- the engine alarms' absolute floor
  c_step  constant interval := interval '15 minutes'; -- one table down per step
  c_grow  constant interval := interval '15 minutes'; -- alarm minimum lags a rise
  v_enabled boolean;
  v_quiet integer;
  v_seated bigint;
  v_first_seated timestamptz;
  v_expiry timestamptz;
  v_first_dwell timestamptz;
  v_since timestamptz;
BEGIN
  live_cap := p_ceiling;
  floor_basis := p_ceiling;
  -- Nothing to lower, or not the present moment.
  IF p_ceiling IS NULL OR p_ceiling <= c_floor
     OR p_at IS NULL OR p_now IS NULL
     OR p_at < p_now - interval '2 minutes' OR p_at > p_now + interval '2 minutes' THEN
    RETURN NEXT;
    RETURN;
  END IF;
  -- The switch, read before anything else: off, or no row, is the schedule.
  SELECT y.enabled, greatest(c_floor, y.quiet_tables)
    INTO v_enabled, v_quiet
    FROM public.cash_floor_presence_policy y
   WHERE y.id;
  IF NOT coalesce(v_enabled, false) OR p_ceiling <= v_quiet THEN
    RETURN NEXT;
    RETURN;
  END IF;
  -- One pass over the open cash tables (the census's own filters; about 44 rows
  -- through idx_tables_platform_open): humans seated now and since when, when
  -- the last human dwell ends, and since when a table still inside its dwell
  -- has been without its human.
  SELECT coalesce(sum(x.humans), 0), min(x.first_joined),
         max(x.expires_at), min(x.seen_at) FILTER (WHERE x.expires_at > p_at)
    INTO v_seated, v_first_seated, v_expiry, v_first_dwell
    FROM (SELECT t.last_human_seen_at AS seen_at,
                 t.last_human_seen_at + public.fn_cash_human_departure_dwell(t.id) AS expires_at,
                 h.humans,
                 h.first_joined
            FROM public.tables t
            LEFT JOIN LATERAL (
              SELECT count(*) AS humans, min(coalesce(s.joined_at, p_at)) AS first_joined
                FROM public.table_seats s
                LEFT JOIN public.profiles p ON p.id = s.user_id
               WHERE s.table_id = t.id
                 AND s.left_at IS NULL
                 AND p.is_horse IS DISTINCT FROM true) h ON true
           WHERE t.tournament_id IS NULL
             AND t.is_deleted = false
             AND t.status <> 'closed'
             AND t.status IN ('waiting', 'running')
             AND NOT coalesce(t.is_spins, false)
             AND NOT coalesce(t.is_template, false)) x;
  IF v_seated > 0 OR (v_expiry IS NOT NULL AND v_expiry > p_at) THEN
    -- A person is on the floor: the ceiling, at once. The alarm minimum follows
    -- once the presence is c_grow old.
    v_since := least(v_first_seated, v_first_dwell);
    IF v_since IS NULL OR v_since > p_at - c_grow THEN
      floor_basis := v_quiet;
    END IF;
    RETURN NEXT;
    RETURN;
  END IF;
  -- Nobody: one table down per step since the last dwell ended, never below quiet.
  IF v_expiry IS NULL THEN
    live_cap := v_quiet;
  ELSE
    live_cap := greatest(v_quiet,
      p_ceiling - (floor(extract(epoch FROM (p_at - v_expiry)) / extract(epoch FROM c_step))::integer + 1));
  END IF;
  floor_basis := live_cap;
  RETURN NEXT;
  RETURN;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone) TO service_role;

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
 ),
 -- THE CASH FLOOR FOLLOWS LIVE HUMANS (20261207164110): everything above is the
 -- fixed schedule, unchanged, and is now the CEILING. fn_cash_floor_live_cap
 -- lowers it to the quiet level while nobody is on the cash floor and returns it
 -- unchanged when its switch is off, when the ceiling is already the quiet
 -- level, or when p_at is not the present moment. The minimum the alarms read
 -- follows the live number down at once and back up only after 15 minutes.
 live AS (
   SELECT e.h, e.eff_min, e.eff_cap, l.live_cap, l.floor_basis
     FROM enforced e
     CROSS JOIN LATERAL public.fn_cash_floor_live_cap(e.eff_cap, p_at) l
 )
 SELECT v.h,
        least(CASE WHEN v.floor_basis < v.eff_cap THEN least(v.eff_min, v.floor_basis - 1) ELSE v.eff_min END, v.live_cap),
        v.live_cap
   FROM live v;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

-- Every body executes before COMMIT (read-only; any error rolls the file back).
-- @probe-for: public.fn_cash_hourly_table_range
-- @probe-for: public.fn_cash_floor_live_cap
DO $probe$
DECLARE v record; r record;
BEGIN
  -- Named instants away from the present read the schedule exactly.
  FOR v IN SELECT * FROM (VALUES
    (timestamp '2026-12-09 00:05', 4, 3),
    (timestamp '2026-12-09 04:05', 3, 2),
    (timestamp '2026-12-09 04:35', 2, 1),
    (timestamp '2026-12-09 06:30', 2, 1),
    (timestamp '2026-12-09 09:05', 4, 3),
    (timestamp '2026-12-09 21:05', 4, 3),
    (timestamp '2026-12-12 04:20', 3, 2),
    (timestamp '2026-12-12 21:05', 4, 3),
    (timestamp '2026-12-13 23:20', 4, 3)
  ) x(at_local, cap, lo) LOOP
    SELECT * INTO r FROM public.fn_cash_hourly_table_range(v.at_local AT TIME ZONE 'America/Chicago');
    IF r.table_cap IS DISTINCT FROM v.cap OR r.target_min IS DISTINCT FROM v.lo THEN
      RAISE EXCEPTION 'probe_cash_floor_schedule_wrong:% expected %/%', v.at_local, v.lo, v.cap;
    END IF;
  END LOOP;
  -- The present: between the quiet level and the schedule, minimum at or below it.
  SELECT * INTO r FROM public.fn_cash_hourly_table_range();
  IF r.table_cap IS NULL OR r.table_cap < 2 OR r.table_cap > 4
     OR r.target_min IS NULL OR r.target_min < 1 OR r.target_min > r.table_cap THEN
    RAISE EXCEPTION 'probe_cash_floor_live_wrong:% / %', r.target_min, r.table_cap;
  END IF;
  SELECT * INTO r FROM public.fn_cash_floor_live_cap(4, clock_timestamp());
  IF r.live_cap IS NULL OR r.live_cap NOT BETWEEN 2 AND 4 OR r.floor_basis NOT BETWEEN 2 AND r.live_cap THEN
    RAISE EXCEPTION 'probe_cash_floor_live_cap_wrong:% / %', r.live_cap, r.floor_basis;
  END IF;
  -- As installed (off): exactly the ceiling.
  IF r.live_cap IS DISTINCT FROM 4 OR r.floor_basis IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'probe_cash_floor_off_switch_wrong:% / %', r.live_cap, r.floor_basis;
  END IF;
  -- Switched on, against the real floor (read-only): between quiet and ceiling.
  -- Undone by the unwind below.
  UPDATE public.cash_floor_presence_policy SET enabled = true WHERE id;
  SELECT * INTO r FROM public.fn_cash_floor_live_cap(4, clock_timestamp());
  IF r.live_cap IS NULL OR r.live_cap NOT BETWEEN 2 AND 4 OR r.floor_basis NOT BETWEEN 2 AND r.live_cap THEN
    RAISE EXCEPTION 'probe_cash_floor_live_cap_wrong_on:% / %', r.live_cap, r.floor_basis;
  END IF;
  SELECT * INTO r FROM public.fn_cash_hourly_table_range();
  IF r.table_cap IS NULL OR r.table_cap < 2 OR r.table_cap > 4
     OR r.target_min IS NULL OR r.target_min < 1 OR r.target_min > r.table_cap THEN
    RAISE EXCEPTION 'probe_cash_floor_live_wrong_on:% / %', r.target_min, r.table_cap;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
