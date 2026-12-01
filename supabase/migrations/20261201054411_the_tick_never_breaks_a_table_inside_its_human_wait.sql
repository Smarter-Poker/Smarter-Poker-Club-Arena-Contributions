-- @live-proof: (SELECT to_regprocedure('public.fn_cash_table_holds_its_human(uuid,timestamptz)') IS NOT NULL AND position('AND NOT public.fn_cash_table_holds_its_human(c.id, v_now)' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0 AND position('AND public.fn_cash_table_holds_its_human(tb.id, v_now);' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_table_holds_its_human(uuid,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_table_holds_its_human(uuid,timestamptz)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_table_holds_its_human(uuid,timestamptz)', 'EXECUTE'))
-- 20261201054411_the_tick_never_breaks_a_table_inside_its_human_wait.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE CLUSTER TICK NEVER BREAKS A TABLE INSIDE ITS HUMAN WAIT.
--
-- Dan, 2026-11-29: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF THE HUMAN
-- GOING BUST!! THAT CAN NEVER HAPPEN", "30 MINUTES IS FINE AND WHAT IT SHOULD
-- BE, NEVER BEFORE THAT...", "NOT A FLAT, A MINIMUM... IT SHOULD VARY FROM 30
-- MINUTES TO AN HOUR."
--
-- 20261129220330 put the 30 to 60 minute wait (fn_cash_human_departure_dwell)
-- into the hourly cap, and the Horse engine's plan carries the same wait. A
-- third closer never read it: the consolidation break inside
-- fn_cash_cluster_tick_uncapped. Its candidate is the emptiest, newest live
-- table that is not the front table; for a non-Classic game it may even be a
-- table a person is sitting at (the must-move path moves them).
--
-- Production, read 2026-12-01 05:40 UTC:
--   * Lightning PLO4 0.25/0.50, table c168713a: a person played 23 hands and
--     left at 23:11:02Z on 2026-11-30. The game turned Lightning off at
--     23:28:48Z, and the tick broke c168713a at 23:29:48Z (table_break_started,
--     eligible_since 23:28:48Z): 18.8 minutes after the person left, inside a
--     wait of at least 30. The only close since 20261129220330 installed that
--     came inside a person's wait; it was this path.
--   * Last 7 days: 23 tick breaks of tables a person had sat at, 15 of them
--     inside the table's wait, 4 within 5 minutes.
--
-- THE CHANGE, at the line that produced it:
-- 1. fn_cash_table_holds_its_human(table, now) holds the rule in one place: a
--    person is seated at the table, or its last person left less than
--    fn_cash_human_departure_dwell(table) ago (tables.last_human_seen_at,
--    stamped at every human seat event).
-- 2. The tick's break candidate excludes every table that holds its human,
--    and a break notice (break_eligible_since) armed on such a table before
--    its person sat is cleared, so it never breaks without a fresh notice.
--    Nothing else in the tick changes: the front table, the Classic rule, the
--    strict fit, the 60 second / 5 minute window and the order of the others.
--    A protected table is simply never the candidate; once its wait has run
--    it is an ordinary table again.
-- No money moves, no seat or table row is written, no table DDL, no hot-table
-- lock. The replaced block is matched byte for byte, exactly once
-- (md5 b22accb1cfa5fc012cfecd20bfa89694), so a drifted tick fails closed.
-- Native proof: scripts/ci/test-the-tick-never-breaks-a-table-inside-its-human-wait-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_cash_table_holds_its_human(p_table_id uuid, p_now timestamptz DEFAULT clock_timestamp())
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A TABLE HOLDS ITS HUMAN (20261201054411): a person sits at it, or its last
 -- person left inside its own 30 to 60 minute wait (20261129220330). No path
 -- may break such a table.
 SELECT EXISTS (
          SELECT 1 FROM public.table_seats ts
            JOIN public.profiles p ON p.id = ts.user_id
           WHERE ts.table_id = p_table_id AND ts.left_at IS NULL
             AND NOT coalesce(p.is_horse, false))
     OR EXISTS (
          SELECT 1 FROM public.tables t
           WHERE t.id = p_table_id AND t.last_human_seen_at IS NOT NULL
             AND t.last_human_seen_at > p_now - public.fn_cash_human_departure_dwell(t.id));
$function$;
COMMENT ON FUNCTION public.fn_cash_table_holds_its_human(uuid, timestamptz) IS
 'True while a person is seated at the table or its last person left inside fn_cash_human_departure_dwell. The cluster tick never breaks such a table (20261201054411).';
REVOKE ALL ON FUNCTION public.fn_cash_table_holds_its_human(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_table_holds_its_human(uuid, timestamptz) TO service_role;

DO $tick$
DECLARE
  s text;
  n text;
  anchor constant text := $a$  SELECT * INTO v_candidate FROM unnest(v_census) c
   WHERE c.id IS DISTINCT FROM v_front AND c.lifecycle = 'live'
     AND (NOT v_classic OR (c.seated = 0 AND c.reserved = 0))
$a$;
  repl constant text := $r$  -- A TABLE THAT HOLDS ITS HUMAN CARRIES NO BREAK NOTICE (20261201054411):
  -- a notice armed before a person sat is cleared, so the table gets a full
  -- 60 second / 5 minute notice of its own once its wait has run.
  UPDATE public.tables tb SET break_eligible_since = NULL
   WHERE tb.cluster_id = g.id AND tb.break_eligible_since IS NOT NULL
     AND public.fn_cash_table_holds_its_human(tb.id, v_now);
  SELECT * INTO v_candidate FROM unnest(v_census) c
   WHERE c.id IS DISTINCT FROM v_front AND c.lifecycle = 'live'
     AND (NOT v_classic OR (c.seated = 0 AND c.reserved = 0))
     -- A TABLE NEVER BREAKS INSIDE ITS HUMAN WAIT (20261201054411): not while
     -- a person sits at it, nor within 30 to 60 minutes of its last person.
     AND NOT public.fn_cash_table_holds_its_human(c.id, v_now)
$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure);
  IF md5(anchor) <> 'b22accb1cfa5fc012cfecd20bfa89694' THEN
    RAISE EXCEPTION 'the break-candidate anchor is not production''s bytes';
  END IF;
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the break candidate of fn_cash_cluster_tick_uncapped must appear exactly once; requalify the human-wait step';
  END IF;
  n := replace(s, anchor, repl);
  EXECUTE n;
END $tick$;

-- @probe-for: public.fn_cash_table_holds_its_human
DO $probe$
BEGIN
  PERFORM public.fn_cash_table_holds_its_human(gen_random_uuid(), clock_timestamp());
  PERFORM public.fn_cash_table_holds_its_human(
    coalesce((SELECT t.id FROM public.tables t WHERE t.last_human_seen_at IS NOT NULL ORDER BY t.last_human_seen_at DESC LIMIT 1),
             gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_tick_uncapped
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_tick_uncapped(gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
