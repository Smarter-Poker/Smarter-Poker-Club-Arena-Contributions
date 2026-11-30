-- @live-proof: (SELECT to_regprocedure('public.fn_lightning_open_next_table(uuid,integer)') IS NOT NULL AND position('public.fn_lightning_open_next_table(p_game_id, p_eligible_horses)' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_lightning_open_next_table(uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_lightning_open_next_table(uuid,integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_lightning_open_next_table(uuid,integer)', 'EXECUTE'))
-- 20261130015136_a_lightning_pool_opens_its_next_table.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan 2026-11-29 16:09 Chicago: "LIGHTNING GAMES LITERALLY HAVE 6 PLAYERS IN
-- ALL OF THEM... NO WAITING LISTS". Dan 2026-11-17, on the seeded Lightning
-- pools: "Fill each to 10-12" (LIGHTNING_SEEDED_POOL_PLAYERS = 12, two full
-- six-max rings, HorseUnionCashPlan.ts).
--
-- Read from production at 01:50 UTC on November 30: every Lightning game in
-- pool mode (cluster_mode = 'lightning') held exactly ONE front table and its
-- pool exactly six players, each anchored to one of that table's six chairs.
-- At 19:30 Chicago on each of the last eleven days the biggest pool was 6 on
-- eight of them. The pools of PLO4 0.25/0.50, PLO5 1.00/2.00 and NLH 0.25/0.50
-- converted lightning -> must_move -> lightning every 15 to 20 minutes all day
-- (cash_cluster_conversion): six players convert the game to a pool (on
-- threshold 5), the pool can never grow, the drift thins it to two or three,
-- it reverts, refills to six and converts again.
--
-- THE CAUSE. A pool grows by its next front table, and in pool mode nothing
-- opens one for a Horse:
-- * fn_cash_cluster_tick_uncapped, the only opener of a feeder for Horse
--   buyers (the full table's buyer probe the 2026-11-17 change relied on:
--   "A full Main hands the start to the game's feeder, which the
--   ClusterController opens on the full table's buyer probe"), returns at its
--   first statement for any game whose cluster_mode is not 'must_move'
--   (STAND DOWN BEFORE THE LOCK, 2026-09-26);
-- * fn_cash_game_join opens one more live table when every chair is taken
--   (LIGHTNING NEVER QUEUES, 20261024073506) - but only for the person who
--   pressed Join;
-- * Horses never queue for a Lightning game (HorseGameQueue).
-- So a person joining a full pool gets a new table and a Horse never does
-- (CLAUDE.md 10.5: the same door for both). The 17:31 and 17:55 second tables
-- of NLH 1.00/2.00 tonight were both opened for one person's join.
--
-- THE FIX, in the stand-down itself, not a sweep (CLAUDE.md 10.11/10.12).
-- The stand-down now also answers the full table's buyer probe the engine
-- already sends with every tick (p_eligible_horses), through one new
-- function, fn_lightning_open_next_table. It opens one more live table for a
-- pool exactly as the join door does (fn_cash_cluster_open_table(game,
-- 'feeder', NULL, 'live', NULL)) when, and only when:
--   1. the game is enabled, Lightning-enabled and in pool mode;
--   2. at least two Horses are buyers for it (the must-move tick's own rule,
--      v_buyers >= 2; FULL_TABLE_BUYER_PROBE = 2 in HorseBuyerAllocation);
--   3. no chair is open anywhere in it - the join door's own test, the same
--      tables and fn_cash_game_open_seats - so a new table, whose chairs are
--      all open, stops the next one: one table at a time, by construction;
--   4. the hourly cash-table cap would admit the game's next table
--      (fn_cash_hourly_feeder_admissible: room under the cap, or at a full cap
--      the next table outranks the worst kept Horse-only table, 20261129225316);
--   5. the game row is free. It is taken FOR NO KEY UPDATE SKIP LOCKED - the
--      join door's lock, never waited for - so the stand-down still never
--      holds a pool's row against a formation, a conversion or a join; a held
--      row costs this pass, and the next pass asks again five seconds later.
-- Tests 1 to 4 read rows without a lock, so a pass that opens nothing (almost
-- every pass) takes no lock at all.
--
-- What fills the new table is unchanged: the fleet's seeded-pool target of 12
-- (lightningStarterTables passes a full table over, so the new table becomes
-- the starter), the 70-90 s arrival pace of fn_lightning_horse_admit_paced and
-- every admission rule. A pool that has its twelve stops asking (the fleet
-- reports no buyers), and the frozen platform still returns before this step.
-- Opening a table moves no chips and seats nobody.
--
-- Applied as one text replacement of the live tick, guarded by the replaced
-- block itself (it must appear byte for byte, exactly once - the pattern of
-- 20261124003437 and 20261124172239, which also rewrote this tick in place),
-- so a drifted block aborts instead of overwriting someone else's change,
-- while an unrelated edit elsewhere in the tick does not block this one.
-- One transaction; DDL only on functions.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE s text := pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure);
BEGIN
  -- What the replacement below relies on: the tick's own names, and that it
  -- has not been given this step already. The block it replaces is matched
  -- byte for byte, exactly once, in $tick$.
  IF position('fn_cash_cluster_tick_uncapped(p_game_id uuid, p_eligible_horses integer' IN s) = 0
     OR position('  g_mode record;' IN s) = 0 THEN
    RAISE EXCEPTION 'fn_cash_cluster_tick_uncapped changed shape since 20261130015136 was written; requalify the Lightning next-table step';
  END IF;
  IF position('fn_lightning_open_next_table' IN s) > 0
     OR to_regprocedure('public.fn_lightning_open_next_table(uuid,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'public.fn_lightning_open_next_table(uuid,integer) already exists';
  END IF;
END $pin$;

CREATE FUNCTION public.fn_lightning_open_next_table(p_game_id uuid, p_eligible integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING POOL OPENS ITS NEXT TABLE (20261130015136). Called from the
-- pool-mode stand-down of fn_cash_cluster_tick_uncapped with the full table's
-- buyer probe. One more live table, opened as the join door opens it, when
-- every chair is taken, two Horses are buyers and the hourly cap admits the
-- game's next table. Lock-free until it is about to open; then the join
-- door's lock, never waited for.
DECLARE
  v_mode text;
  v_table uuid;
  v_sqlstate text;
  v_message text;
BEGIN
  IF coalesce(p_eligible, 0) < 2 THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'fewer_than_two_buyers');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cash_games cg
                  WHERE cg.id = p_game_id AND coalesce(cg.enabled, false)
                    AND coalesce(cg.lightning_enabled, false) AND cg.cluster_mode = 'lightning') THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tables tb
                  WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                    AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle = 'live') THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'no_live_table');
  END IF;
  -- The join door's chair test (fn_cash_game_join, LIGHTNING NEVER QUEUES).
  IF EXISTS (SELECT 1 FROM public.tables tb
              WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
                AND public.fn_cash_game_open_seats(tb.id) > 0) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'a_chair_is_open');
  END IF;
  IF NOT public.fn_cash_hourly_feeder_admissible(p_game_id) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'hourly_cap');
  END IF;

  -- The join door's lock, never waited for.
  SELECT cg.cluster_mode INTO v_mode FROM public.cash_games cg
   WHERE cg.id = p_game_id FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'game_row_busy');
  END IF;
  IF v_mode IS DISTINCT FROM 'lightning' THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  -- Again under the lock: a join that committed a moment ago may have opened one.
  IF EXISTS (SELECT 1 FROM public.tables tb
              WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
                AND public.fn_cash_game_open_seats(tb.id) > 0) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'a_chair_is_open');
  END IF;

  BEGIN
    v_table := public.fn_cash_cluster_open_table(p_game_id, 'feeder', NULL, 'live', NULL);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    RETURN jsonb_build_object('opened', false, 'reason', 'open_failed',
                              'sqlstate', v_sqlstate, 'message', v_message);
  END;
  INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload)
  VALUES (p_game_id, v_table, 'lightning_table_opened_for_buyers',
          jsonb_build_object('eligible_horses', p_eligible));
  RETURN jsonb_build_object('opened', true, 'table_id', v_table);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_lightning_open_next_table(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_open_next_table(uuid, integer) TO service_role;

DO $tick$
DECLARE
  s text;
  n text;
  anchor constant text := $a$  IF FOUND AND g_mode.must_move AND g_mode.cluster_mode IS DISTINCT FROM 'must_move' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lightning_cluster_stands_down',
      'cluster_mode', g_mode.cluster_mode, 'cluster_epoch', g_mode.cluster_epoch,
      'locked', false);
  END IF;$a$;
  repl constant text := $r$  IF FOUND AND g_mode.must_move AND g_mode.cluster_mode IS DISTINCT FROM 'must_move' THEN
    -- A LIGHTNING POOL OPENS ITS NEXT TABLE (20261130015136). A pool's
    -- full table answers its buyer probe here, as the join door answers a
    -- person: fn_lightning_open_next_table opens one more live table only
    -- when every chair is taken, two Horses are buyers and the hourly cap
    -- admits it, and it never waits for the game row.
    RETURN jsonb_build_object('ok', false, 'reason', 'lightning_cluster_stands_down',
      'cluster_mode', g_mode.cluster_mode, 'cluster_epoch', g_mode.cluster_epoch,
      'locked', false,
      'next_table', CASE WHEN g_mode.cluster_mode = 'lightning'
                         THEN public.fn_lightning_open_next_table(p_game_id, p_eligible_horses) END);
  END IF;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the pool-mode stand-down of fn_cash_cluster_tick_uncapped must appear exactly once; requalify the Lightning next-table step';
  END IF;
  n := replace(s, anchor, repl);
  EXECUTE n;
END $tick$;

-- @probe-for: public.fn_lightning_open_next_table
DO $probe$
BEGIN
  PERFORM public.fn_lightning_open_next_table(gen_random_uuid(), 2);
  PERFORM public.fn_lightning_open_next_table(
    coalesce((SELECT cg.id FROM public.cash_games cg WHERE cg.cluster_mode = 'lightning' ORDER BY cg.id LIMIT 1),
             gen_random_uuid()), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_tick_uncapped
DO $probe$
BEGIN
  -- A pool-mode game with no buyers: the new stand-down path, no lock taken.
  PERFORM public.fn_cash_cluster_tick_uncapped(
    coalesce((SELECT cg.id FROM public.cash_games cg
               WHERE cg.cluster_mode = 'lightning' AND coalesce(cg.must_move, false)
               ORDER BY cg.id LIMIT 1),
             gen_random_uuid()), 0);
  PERFORM public.fn_cash_cluster_tick_uncapped(gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
