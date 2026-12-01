-- @live-proof: (SELECT to_regprocedure('public.fn_lightning_pool_prefers_another_table(uuid)') IS NOT NULL AND position('AND NOT public.fn_lightning_pool_prefers_another_table(t.id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND position('A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST' IN pg_get_functiondef('public.fn_cash_game_join(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_lightning_pool_prefers_another_table(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_pool_prefers_another_table(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_lightning_pool_prefers_another_table(uuid)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.fn_cash_hourly_table_admissions() a WHERE a.allowed AND public.fn_lightning_pool_prefers_another_table(a.table_id)))
-- 20261201153659_a_lightning_pool_fills_its_fullest_table_first.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST.
--
-- Dan, 2026-11-29: "GAMES SHOULD BE CONSOLIDATED INTO SMALLER GAMES WITH MORE
-- PLAYER IN EACH GAME". 2026-12-01 09:19 Chicago: build the fix for a Lightning
-- pool holding more tables than its players need.
--
-- WHAT PRODUCTION SHOWED. On 2026-12-01 at 01:10 Chicago Lightning PLO4
-- 0.25/0.50 held three tables for seven players (3, 1 and 3 seated), each one
-- a counted slot under the hourly cap that the popular Classic games wanted.
-- A pool opens its next table only when every chair is taken
-- (fn_lightning_open_next_table, 20261130015136), so it had once held 13 or
-- more; as players left nothing ever gave a table back.
--
-- WHY. In pool mode a player's chair is only an anchor: hands are formed across
-- the whole pool, whatever table the chair is at. Yet both doors that seat a
-- player spread anchors out instead of packing them:
--   * fn_cash_game_join (a person) takes the EMPTIEST table with a free chair
--     first, the Classic must-move order (mains, then fewest seated);
--   * fn_cash_hourly_table_admissions (the Horse fleet seats only at tables it
--     allows) allows every pool table with a free chair.
-- So a pool that shrank kept refilling its emptiest table, and every table it
-- ever opened stayed partly seated and counted. The cluster tick stands down in
-- pool mode, so nothing consolidates it either, and moving an anchor would move
-- a live pool player's custody.
--
-- THE RULE NOW, at both doors, in pool mode only (cluster_mode = 'lightning'):
-- a new anchor goes to the FULLEST live table with a free chair (ties: the
-- oldest). fn_lightning_pool_prefers_another_table(table) holds the rule in one
-- place; admissions refuses a Horse at a table it prefers another over, and the
-- join door orders its search fullest first. A sparse table is no longer
-- refilled, empties as its players leave, and an empty table is not counted.
-- No chair moves, no anchor moves, no money moves; must-move and Classic games
-- are untouched; a person is still never refused (the join door only orders its
-- search, and still opens a new table when no chair is free).
--
-- Functions only, no table DDL, no hot-table lock. The admissions predecessor
-- is md5-pinned and the join door's ordering is replaced byte for byte, exactly
-- once (anchor md5 7c3aa9961a8d4fd35c92f422167fd476). Native proof:
-- scripts/ci/test-a-lightning-pool-fills-its-fullest-table-first-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
 IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure))
    IS DISTINCT FROM '71d3f0bf9cbb3458fa4e3b09fdbf818d' THEN
  RAISE EXCEPTION 'pool_packing_predecessor_changed:fn_cash_hourly_table_admissions()';
 END IF;
END $preimage$;

CREATE FUNCTION public.fn_lightning_pool_prefers_another_table(p_table_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659). True when
 -- the table belongs to a game running as a pool and another live table of the
 -- same game with a free chair holds more players (or as many and is older).
 WITH me AS (
  SELECT t.id, t.cluster_id, t.created_at,
         (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL) AS seated
    FROM public.tables t JOIN public.cash_games g ON g.id = t.cluster_id
   WHERE t.id = p_table_id AND g.cluster_mode = 'lightning')
 SELECT EXISTS (
  SELECT 1 FROM me
    JOIN public.tables s ON s.cluster_id = me.cluster_id AND s.id <> me.id
   CROSS JOIN LATERAL (SELECT count(*) AS seated FROM public.table_seats ts
                        WHERE ts.table_id = s.id AND ts.left_at IS NULL) sn
   WHERE coalesce(s.is_deleted, false) = false
     AND s.tournament_id IS NULL
     AND s.status IN ('waiting', 'running', 'active') AND s.lifecycle IN ('live', 'opening')
     AND public.fn_cash_game_open_seats(s.id) > 0
     AND (sn.seated > me.seated
          OR (sn.seated = me.seated AND (s.created_at, s.id) < (me.created_at, me.id))));
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) TO service_role;

-- The Horse door: admissions allows a pool table only where the rule puts the
-- next anchor. Replaced byte for byte, exactly once.
DO $admissions$
DECLARE
  s text;
  anchor constant text := $a$ AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp()))),
 CASE WHEN p.table_id IS NOT NULL$a$;
  repl constant text := $r$ AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp())))
 -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659).
 AND NOT public.fn_lightning_pool_prefers_another_table(t.id),
 CASE WHEN p.table_id IS NOT NULL$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the allowed column of fn_cash_hourly_table_admissions must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $admissions$;

-- The person's door: the join searches a pool's tables fullest first. Replaced
-- byte for byte, exactly once.
DO $join$
DECLARE
  s text;
  anchor constant text := $a$     ORDER BY (tb.role = 'feeder' AND NOT v_never_moves) ASC,
              (CASE WHEN v_never_moves THEN -1 ELSE 1 END)
                * (SELECT count(*) FROM public.table_seats ts2 WHERE ts2.table_id = tb.id AND ts2.left_at IS NULL) ASC,
              tb.main_index ASC NULLS LAST, tb.created_at ASC
  LOOP$a$;
  repl constant text := $r$     -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659): in
     -- pool mode a chair is only an anchor, so the next one goes to the
     -- fullest table with a free chair and a sparse table is never refilled.
     ORDER BY CASE WHEN g.cluster_mode = 'lightning'
                   THEN -(SELECT count(*) FROM public.table_seats ts3 WHERE ts3.table_id = tb.id AND ts3.left_at IS NULL)
                   ELSE 0 END ASC,
              (tb.role = 'feeder' AND NOT v_never_moves) ASC,
              (CASE WHEN v_never_moves THEN -1 ELSE 1 END)
                * (SELECT count(*) FROM public.table_seats ts2 WHERE ts2.table_id = tb.id AND ts2.left_at IS NULL) ASC,
              tb.main_index ASC NULLS LAST, tb.created_at ASC
  LOOP$r$;
BEGIN
  IF md5(anchor) <> '7c3aa9961a8d4fd35c92f422167fd476' THEN
    RAISE EXCEPTION 'the join anchor is not production''s bytes';
  END IF;
  s := pg_get_functiondef('public.fn_cash_game_join(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the table search of fn_cash_game_join must appear exactly once; requalify the pool packing step';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $join$;

-- @probe-for: public.fn_lightning_pool_prefers_another_table
DO $probe$
BEGIN
  PERFORM public.fn_lightning_pool_prefers_another_table(gen_random_uuid());
  PERFORM public.fn_lightning_pool_prefers_another_table(
    coalesce((SELECT t.id FROM public.tables t JOIN public.cash_games g ON g.id = t.cluster_id
               WHERE g.cluster_mode = 'lightning' ORDER BY t.id LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_admissions
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_table_admissions();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_cash_game_join a join is authenticated by auth.uid() and writes waitlist holds; only its ORDER BY changed, proved natively by the fixture loop and in CI by plpgsql_check

COMMIT;
