-- @live-proof: (SELECT to_regprocedure('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)') IS NOT NULL AND position('fn_cash_cluster_human_demand' IN pg_get_functiondef('public.fn_cash_cluster_lightning_state(uuid)'::regprocedure)) > 0 AND position('no_human_in_the_game' IN pg_get_functiondef('public.fn_cash_cluster_begin_pending_off(uuid,uuid,text)'::regprocedure)) > 0 AND position('human_demand' IN pg_get_functiondef('public.fn_cash_cluster_lightning_drive(uuid)'::regprocedure)) > 0 AND position('human_demand' IN pg_get_functiondef('public.fn_cash_cluster_commit_must_move(uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)', 'EXECUTE'))
-- 20261203195013_a_horse_only_lightning_pool_stands_down_to_must_move.sql
--
-- A HORSE-ONLY LIGHTNING POOL STANDS DOWN TO MUST-MOVE (Dan 2026-12-03).
--
-- Dan, 2026-12-03: "WE STILL HAVE WAY TOO MANY CASH GAMES RUNNING AT ALL
-- HOURS... WE ARE GETTING KILLED WITH SUPABASE BILLING... SIGNIFICANTLY
-- REDUCE THE AMOUNT OF TABLES RUNNING WHEN HUMANS ARE NOT ONLINE... NOTHING
-- SHOULD CHANGE FOR TOURNAMENTS, JUST CASH GAMES."
--
-- THE DEFECT, READ FROM ROWS (production, 2026-12-03 19:44 UTC).
--   NLH 1.00/2.00 Lightning Games (563279fc) and PLO4 0.25/0.50 Lightning
--   Games (705270cd) dealt ~92K hands in the last 7 days, 1-2% of them with a
--   human. The last human pool session in NLH 1/2 exited 03:34:51 UTC and the
--   cluster's last tables.last_human_seen_at is 03:35:52 UTC; in PLO4 .25/.50
--   00:09:39 / 00:09:45 UTC. Yet both were in cluster_mode 'lightning' at
--   19:44 UTC with live_eligible 18 and 8, every one of them a horse, and the
--   conversion log shows horse-only populations switching them back INTO
--   Lightning all day: 705270cd at 13:50 (5), 14:12 (7), 15:25 (5) and 19:06
--   (8); 563279fc at 11:21 (6), 13:29 (5) and 14:05 (6), each with no human
--   seated, pooled or within the departure dwell.
--
--   The cause is the verdict in fn_cash_cluster_lightning_state:
--     would_turn_on  = ... AND v_live >= v_on
--     would_turn_off = ... AND v_live <= v_off
--   v_live is fn_cash_cluster_live_eligible, every funded player, horses
--   included (correctly: horses count as players for the pool's size). The
--   ON threshold of these games is 5 and the OFF threshold 4, so the horse
--   fleet alone - which keeps two six-max rings filled (12-player starter
--   target, Midway occupancy bias) - satisfies ON and never reaches OFF. A
--   Lightning pool exists to give PEOPLE fast-fold play; with nobody there it
--   is two or three tables dealing ~500 horse hands an hour each, all day.
--
-- THE FIX, AT THAT LINE. Human presence is the DEMAND signal, exactly as
-- fn_cash_hourly_table_census already uses it to decide which tables the
-- hourly doors may close (20261129220330, 20261202040731):
--   * fn_cash_cluster_human_demand(game) (new, read-only): present = a
--     non-horse player seated at an open table of the game, in an open pool
--     session, or holding an open cash session in the game; within_dwell =
--     the game's latest tables.last_human_seen_at (stamped by
--     zz_note_human_seat_seen on every human seat insert, leave and delete,
--     pool anchors included) is inside fn_cash_human_departure_dwell (the
--     same 30-60 minute wait every cash door honours); demand = either.
--     An unknown profile counts as a person (is_horse IS DISTINCT FROM true),
--     as in the census.
--   * would_turn_on additionally needs a person PRESENT. Lightning comes back
--     exactly as today when a person sits down: the same ON threshold, the
--     same pending_on_dwell_ms and min_mode_dwell_ms, the same
--     begin_pending_on / commit_lightning.
--   * would_turn_off is also true once the game has had NO DEMAND (no person
--     present and none within the dwell). The OFF path is otherwise the one
--     that runs today: fn_cash_cluster_begin_pending_off records the sighting
--     and waits pending_off_dwell_ms (now under the reason
--     'no_human_in_the_game'), only undealt formations are voided, hands
--     already dealing finish, and fn_cash_cluster_commit_must_move returns
--     every pooled player to the anchor seat they never left with the money
--     digest unchanged (it writes no seat, session or ledger column).
--   * The two re-asks that cancel a reversion (the drive's pending_off
--     branch and commit_must_move's step 10) cancel only while a person is
--     still in demand; with none, a horse population above OFF no longer
--     aborts it.
-- After the reversion the game is an ordinary must-move game: the hourly
-- census no longer counts its tables as human tables (it does so only for
-- cluster_mode = 'lightning'), so they sit under the hourly cap like every
-- other horse table.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5). Nothing here denies a horse anything a
-- person gets: a seated horse keeps its seat, stack, cash session, rules and
-- every payout; no money path is touched (the commit's money digest is the
-- proof). is_horse is read only as the demand signal for how many tables a
-- game runs, the established use the hourly census makes of it. No horse is
-- removed from a count, a report, a ledger or a refund.
--
-- always_on games and operator drains are unchanged (the drive reads them
-- before the verdict). Tournaments are untouched.
--
-- Functions only: one new read-only SQL function, four existing bodies edited
-- at md5-pinned anchors. Zero DDL on tables, zero hot-table locks, zero rows
-- written, zero money moved. Native proof:
-- scripts/ci/test-a-horse-only-lightning-pool-stands-down-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_cluster_lightning_state(uuid)', 'a0a699c92231fba5acd1ea260dfb9e8f'),
  ('fn_cash_cluster_lightning_drive(uuid)', 'fd793a38b67a7e4dd5f930b5e3409d93'),
  ('fn_cash_cluster_begin_pending_off(uuid,uuid,text)', '88c7931ea5b600c81c29e4b379d110dd'),
  ('fn_cash_cluster_commit_must_move(uuid,uuid)', '1451cf6a299e4a18ef273741306c50ba')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
   md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'horse_only_lightning_stand_down_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
 IF to_regprocedure('public.fn_cash_cluster_human_demand(uuid,timestamp with time zone)') IS NOT NULL THEN
  RAISE EXCEPTION 'horse_only_lightning_stand_down_helper_already_exists';
 END IF;
END $preimage$;

-- 1. The demand reader. Read-only; one game at a time; every read is indexed
--    (tables_cluster_id_idx, idx_unique_active_user_per_table,
--    lightning_pool_session_open_by_cluster, cash_player_session_open_by_cluster).
CREATE FUNCTION public.fn_cash_cluster_human_demand(
  p_game_id uuid,
  p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- A HORSE-ONLY LIGHTNING POOL STANDS DOWN (20261203195013). Human presence is
 -- the demand signal for a Lightning pool, as it is for every hourly cash door.
 -- An unknown profile counts as a person (is_horse IS DISTINCT FROM true).
 WITH seen AS (
  SELECT
   EXISTS (SELECT 1 FROM public.tables t
            WHERE t.cluster_id = p_game_id
              AND (t.lifecycle <> 'closed' OR t.lifecycle IS NULL)
              AND NOT coalesce(t.is_deleted, false)
              AND EXISTS (SELECT 1 FROM public.table_seats s
                           LEFT JOIN public.profiles p ON p.id = s.user_id
                          WHERE s.table_id = t.id AND s.left_at IS NULL
                            AND s.user_id IS NOT NULL
                            AND p.is_horse IS DISTINCT FROM true))
   OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps
               LEFT JOIN public.profiles p ON p.id = ps.player_id
              WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL
                AND p.is_horse IS DISTINCT FROM true)
   OR EXISTS (SELECT 1 FROM public.cash_player_session cs
               LEFT JOIN public.profiles p ON p.id = cs.player_id
              WHERE cs.cluster_id = p_game_id AND cs.closed_at IS NULL
                AND p.is_horse IS DISTINCT FROM true) AS present,
   (SELECT max(t.last_human_seen_at) FROM public.tables t WHERE t.cluster_id = p_game_id) AS last_seen,
   public.fn_cash_human_departure_dwell(p_game_id) AS dwell
 )
 SELECT jsonb_build_object(
   'present', s.present,
   'last_human_seen_at', s.last_seen,
   'dwell_minutes', (extract(epoch FROM s.dwell) / 60)::integer,
   'within_dwell', coalesce(s.last_seen > p_now - s.dwell, false),
   'demand', s.present OR coalesce(s.last_seen > p_now - s.dwell, false))
 FROM seen s;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_human_demand(uuid, timestamp with time zone) TO service_role;

-- 2. The verdict: ON needs a person present; OFF also fires once nobody has
--    been in demand for the departure dwell.
DO $state$
DECLARE
  s text;
  a1 constant text := $a$  v_off    integer;
BEGIN$a$;
  r1 constant text := $r$  v_off    integer;
  v_demand jsonb;
BEGIN$r$;
  a2 constant text := $a$  v_off  := (v_th ->> 'off')::integer;
$a$;
  r2 constant text := $r$  v_off  := (v_th ->> 'off')::integer;
  -- A HORSE-ONLY LIGHTNING POOL STANDS DOWN (20261203195013): human presence
  -- is the pool's demand signal, as it is for every hourly cash door.
  v_demand := public.fn_cash_cluster_human_demand(g.id);
$r$;
  a3 constant text := $a$        AND g.enabled
        AND v_live >= v_on,$a$;
  r3 constant text := $r$        AND g.enabled
        AND v_live >= v_on
        -- 20261203195013: horses alone never convert a game into Lightning;
        -- a person at the game does, at the same threshold as before.
        AND coalesce((v_demand ->> 'present')::boolean, false),$r$;
  a4 constant text := $a$        g.cluster_mode IN ('lightning', 'pending_off')
        AND v_live <= v_off,$a$;
  r4 constant text := $r$        g.cluster_mode IN ('lightning', 'pending_off')
        AND (v_live <= v_off
             -- 20261203195013: nobody seated, pooled or within the departure
             -- dwell, so the pool reverts to must-move whatever horses hold it.
             OR NOT coalesce((v_demand ->> 'demand')::boolean, true)),$r$;
  a5 constant text := $a$      'live_eligible', v_live,
      'to_on',$a$;
  r5 constant text := $r$      'live_eligible', v_live,
      'human_present', coalesce((v_demand ->> 'present')::boolean, false),
      'human_demand', coalesce((v_demand ->> 'demand')::boolean, true),
      'last_human_seen_at', v_demand -> 'last_human_seen_at',
      'to_on',$r$;
  a text; r text; i integer;
  anchors constant text[] := ARRAY[a1, a2, a3, a4, a5];
  repls constant text[] := ARRAY[r1, r2, r3, r4, r5];
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_lightning_state(uuid)'::regprocedure);
  FOR i IN 1 .. array_length(anchors, 1) LOOP
    a := anchors[i]; r := repls[i];
    IF (length(s) - length(replace(s, a, ''))) / length(a) <> 1 THEN
      RAISE EXCEPTION 'fn_cash_cluster_lightning_state anchor % must appear exactly once', i;
    END IF;
    s := replace(s, a, r);
  END LOOP;
  EXECUTE s;
END $state$;

-- 3. The drive: a pending reversion is cancelled by a population above OFF
--    only while a person is still in demand.
DO $drive$
DECLARE
  s text;
  a constant text := $a$   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL)) OR v_live > v_off) THEN$a$;
  r constant text := $r$   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL))
 OR (v_live > v_off AND coalesce((v_state -> 'verdict' ->> 'human_demand')::boolean, true))) THEN$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_lightning_drive(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'fn_cash_cluster_lightning_drive pending_off anchor must appear exactly once';
  END IF;
  EXECUTE replace(s, a, r);
END $drive$;

-- 4. The OFF trigger names its reason and keeps the same pending_off dwell.
DO $begin_off$
DECLARE
  s text;
  a1 constant text := $a$    WHEN coalesce((v_state -> 'verdict' ->> 'would_turn_off')::boolean, false) THEN 'population_at_or_below_off_threshold'
$a$;
  r1 constant text := $r$    WHEN coalesce((v_state -> 'verdict' ->> 'would_turn_off')::boolean, false)
         AND coalesce((v_state -> 'verdict' ->> 'live_eligible')::integer, 0)
             <= coalesce((v_state -> 'thresholds' ->> 'off')::integer, 0) THEN 'population_at_or_below_off_threshold'
    -- 20261203195013: horses alone hold the pool, with no person in demand.
    WHEN coalesce((v_state -> 'verdict' ->> 'would_turn_off')::boolean, false) THEN 'no_human_in_the_game'
$r$;
  a2 constant text := $a$  IF v_why = 'population_at_or_below_off_threshold' AND coalesce($a$;
  r2 constant text := $r$  IF v_why IN ('population_at_or_below_off_threshold', 'no_human_in_the_game') AND coalesce($r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_begin_pending_off(uuid,uuid,text)'::regprocedure);
  IF (length(s) - length(replace(s, a1, ''))) / length(a1) <> 1
     OR (length(s) - length(replace(s, a2, ''))) / length(a2) <> 1 THEN
    RAISE EXCEPTION 'fn_cash_cluster_begin_pending_off anchors must each appear exactly once';
  END IF;
  EXECUTE replace(replace(s, a1, r1), a2, r2);
END $begin_off$;

-- 5. The commit's step 10 re-ask, the same way as the drive's.
DO $commit_off$
DECLARE
  s text;
  a constant text := $a$  IF coalesce(g.lightning_enabled, false) AND g.enabled IS NOT DISTINCT FROM true AND v_live > v_off THEN$a$;
  r constant text := $r$  IF coalesce(g.lightning_enabled, false) AND g.enabled IS NOT DISTINCT FROM true AND v_live > v_off
     -- 20261203195013: horses above OFF do not hold a pool nobody is in.
     AND coalesce((v_state -> 'verdict' ->> 'human_demand')::boolean, true) THEN$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_commit_must_move(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, a, ''))) / length(a) <> 1 THEN
    RAISE EXCEPTION 'fn_cash_cluster_commit_must_move step 10 anchor must appear exactly once';
  END IF;
  EXECUTE replace(s, a, r);
END $commit_off$;

-- Each replaced body keeps its own ACL (CREATE OR REPLACE preserves it); it
-- is restated so the file says who may call what.
REVOKE ALL ON FUNCTION public.fn_cash_cluster_lightning_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_lightning_state(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_lightning_drive(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_lightning_drive(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_begin_pending_off(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_begin_pending_off(uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_cluster_commit_must_move(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_commit_must_move(uuid, uuid) TO service_role;

-- @probe-for: public.fn_cash_cluster_human_demand
DO $probe$
DECLARE v jsonb;
BEGIN
  SELECT public.fn_cash_cluster_human_demand(cg.id) INTO v
    FROM public.cash_games cg WHERE cg.lightning_enabled ORDER BY cg.id LIMIT 1;
  IF v IS NOT NULL AND NOT (v ? 'present' AND v ? 'demand' AND v ? 'within_dwell') THEN
    RAISE EXCEPTION 'probe_human_demand_shape:%', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_lightning_state
DO $probe$
DECLARE v jsonb;
BEGIN
  SELECT public.fn_cash_cluster_lightning_state(cg.id) INTO v
    FROM public.cash_games cg WHERE cg.lightning_enabled ORDER BY cg.id LIMIT 1;
  IF v IS NOT NULL AND NOT (v -> 'verdict' ? 'human_demand') THEN
    RAISE EXCEPTION 'probe_state_has_no_demand:%', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_lightning_drive
DO $probe$
BEGIN
  IF public.fn_cash_cluster_lightning_drive(gen_random_uuid()) ->> 'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'probe_drive_unknown_game';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_begin_pending_off
DO $probe$
BEGIN
  IF public.fn_cash_cluster_begin_pending_off(gen_random_uuid(), gen_random_uuid(), NULL) ->> 'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'probe_begin_pending_off_unknown_game';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_commit_must_move
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_commit_must_move(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
