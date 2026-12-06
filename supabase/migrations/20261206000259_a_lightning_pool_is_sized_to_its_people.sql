-- @live-proof: to_regprocedure('public.fn_ca_horse_lightning_pool_room(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_horse_lightning_pool_full(uuid,uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_lightning_pool_needs_ring(uuid,uuid)') IS NOT NULL AND position('fn_ca_horse_lightning_pool_full(v_game, NEW.user_id)' IN pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure)) > 0 AND position('fn_ca_horse_lightning_pool_full(p_game_id)' IN pg_get_functiondef('public.fn_lightning_open_next_table(uuid,integer)'::regprocedure)) > 0 AND position('fn_ca_lightning_pool_needs_ring(p_game_id)' IN pg_get_functiondef('public.fn_lightning_open_next_table(uuid,integer)'::regprocedure)) > 0 AND position('fn_ca_horse_lightning_pool_full(t.cluster_id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND position('fn_ca_lightning_pool_needs_ring(t.cluster_id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND position('fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0 AND md5(pg_get_functiondef('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'::regprocedure)) = 'ba5d6df55992dde8d2dce9a9295816cd' AND NOT has_function_privilege('anon', 'public.fn_ca_horse_lightning_pool_room(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_horse_lightning_pool_full(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_lightning_pool_needs_ring(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_lightning_pool_needs_ring(uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_horse_lightning_pool_full(uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_lightning_pool_needs_ring(uuid,uuid)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM public.cash_games g, LATERAL public.fn_ca_horse_lightning_pool_room(g.id) r WHERE r.target IS DISTINCT FROM greatest(2, coalesce(g.handedness, 6)) * (r.humans + 2))
-- 20261206000259_a_lightning_pool_is_sized_to_its_people.sql
--
-- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (2026-12-05, Dan's Supabase cost
-- order, round 2: "FULLY BUILD, FIX AND ENHANCE ALL OF THESE").
--
-- WHAT WAS WRONG (production, read-only, 2026-12-05):
--   * Nothing bounds how many Horses a Lightning pool seats. In pool mode the
--     hourly census counts every occupied table of the game as a human table
--     while a person is in it or inside the human dwell (fn_cash_hourly_table_census),
--     so the hourly cap never applies once a ring is occupied; the paced door
--     (fn_lightning_horse_admit_paced) only spaces arrivals 70-90 s apart; and
--     fn_lightning_open_next_table opens another table whenever every chair is
--     taken and two Horses are buyers. Conversely, under the tightened 2-10
--     hourly horse-only floor caps (20261205234624), an empty 2nd or 3rd ring
--     needed by a human's Lightning pool had f.table_id IS NULL, so
--     fn_lightning_open_next_table, fn_cash_hourly_table_admissions, and
--     fn_cash_hourly_table_admit treated that empty ring as an unsolicited
--     horse-only floor start and refused it whenever the horse-only floor cap
--     was full, stranding a single human at 6 players instead of 18.
--   * Concurrent pool size (lightning_pool_session open at 15-minute samples):
--     2026-11-06..11-13 averaged 40-50 players a day, peaking at 63-84; since
--     11-14 the daily peak is 10-21.
--   * Human Lightning sessions over 5 minutes, 30 days, by the pool's average
--     size during the session (the person's own hands, the pool's hands):
--        pool 6-8:    person 131-133 hands/h, pool   264-266 hands/h
--        pool 8-12:   person 140-157 hands/h, pool   457-526 hands/h
--        pool 13-18:  person 102-193 hands/h, pool   632-906 hands/h
--        pool 20-30:  person 136 hands/h,     pool 1,420 hands/h
--        pool 34-84:  person 179 hands/h,     pool 2,396 hands/h  (46 sessions)
--     A person's own pace barely moves past one ring; the pool's hands grow
--     with every Horse.
--   * Waiting for the next hand (lightning_latency_window idle_to_match,
--     10 days, median of window medians / window p95s, by pool size):
--        6-8: 2.2 s / 19.6 s   9-11: 1.9 s / 10.0 s   12-14: 1.9 s / 7.3 s
--        15-17: 1.7 s / 6.0 s  18-21: 1.6 s / 5.8 s
--     The wait stops improving at about three six-max rings.
--
-- WHAT CHANGES (functions only; no table DDL, no hot-table lock, no money):
--   * fn_ca_horse_lightning_pool_room(game, exclude) reports, for a game running
--     as a pool (cluster_mode lightning or pending_off), its players (every
--     player holding a seat at the game's open tables), its people (players
--     who are not Horses) and its target:
--         target = ring x (people + 2), ring = the game's handedness (6)
--     A pool with nobody in it (the human dwell) keeps two rings, 12, Dan's
--     2026-11-17 "Fill each to 10-12" (LIGHTNING_SEEDED_POOL_PLAYERS). One
--     person gets three rings, 18: the plateau where the wait stops
--     improving, so the person's game is as full and as fast as before. Every
--     further person adds a ring (24, 30, ...).
--   * fn_ca_horse_lightning_pool_full(game, exclude): the pool already
--     holds its target.
--   * fn_ca_lightning_pool_needs_ring(game, exclude): true when an enabled
--     active Lightning pool (cluster_mode = 'lightning') has active human
--     demand (fn_cash_cluster_human_demand.demand = true) and is below its
--     target (!fn_ca_horse_lightning_pool_full). Allows Ring 2 / Ring 3 to open
--     and seat Horses as additional human-demand capacity even when the
--     horse-only hourly floor cap (2-10 tables) is full, without draining the
--     horse-only Must-Move floor; once human demand + dwell end, those rings
--     re-enter the hourly floor census and drain normally.
--   * fn_ca_horse_roster_seat_guard (the trigger every Horse seat passes), in
--     its branch for every Lightning game but c79d8ec2 (which keeps its own
--     10-player door): in pool mode a Horse is not seated while the pool holds
--     its target (LIGHTNING_ADMISSION_DEMAND, the refusal the fleet already
--     classifies as lightning_demand). It reads nothing but the pool's count;
--     the paced door fn_lightning_horse_admit_paced (70-90 s arrivals, the
--     heads-up rescue) is not touched, so the Lightning readiness law_10_5
--     recognition of its exact md5 (20261112135242) still holds. The new
--     helpers are fleet plumbing (fn_ca_*), like the guard itself.
--   * fn_lightning_open_next_table: a pool that holds its target opens no
--     table for Horse buyers (reason pool_holds_its_players); an active
--     human-demand pool below its target opens its next ring even when the
--     horse-only floor cap is full. A person's Join still opens a table when
--     every chair is taken (fn_cash_game_join is not touched), and a person is
--     never refused anywhere.
--   * fn_cash_hourly_table_admissions & fn_cash_hourly_table_admit: a pool
--     table is not offered to a Horse while the pool holds its target, and an
--     active human-demand pool below target admits its rings as human-demand
--     expansion capacity (preserving per-table arrival pacing and pool packing).
-- Nothing is taken from a seated Horse: a pool above its target shrinks only
-- as Horses leave on their own (they turn over every 20-30 minutes). Horses
-- are counted as players and keep every rule, pace, rebuy, chip and payout
-- (CLAUDE.md 10.5); this only decides how many Horses the fleet sends.
-- Tournaments are untouched: every function here reads cash games only.
--
-- Preimages are production's (md5-pinned); each body is changed by exact
-- anchored replacement. Native proof:
-- scripts/ci/test-a-lightning-pool-is-sized-to_its-people-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure))
       IS DISTINCT FROM '1ac012558b74645624102d94e92b3fa0' THEN
    RAISE EXCEPTION 'pool_sized_to_its_people_predecessor_changed:fn_ca_horse_roster_seat_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_open_next_table(uuid,integer)'::regprocedure))
       IS DISTINCT FROM '485f48a727fc13d9723a4771ca9a70c7' THEN
    RAISE EXCEPTION 'pool_sized_to_its_people_predecessor_changed:fn_lightning_open_next_table';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure))
       IS DISTINCT FROM 'ebaa91737c1204a8e50a305a9fa15aa7' THEN
    RAISE EXCEPTION 'pool_sized_to_its_people_predecessor_changed:fn_cash_hourly_table_admissions';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '92db5e43110482059e946db6b69ce363' THEN
    RAISE EXCEPTION 'pool_sized_to_its_people_predecessor_changed:fn_cash_hourly_table_admit';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_ca_horse_lightning_pool_room(p_game_id uuid, p_exclude uuid DEFAULT NULL)
 RETURNS TABLE(in_pool boolean, players integer, humans integer, target integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259). One row for a
 -- cash game: whether it runs as a pool, the players holding a seat at its open
 -- tables (p_exclude, the player being seated, is not counted), how many of
 -- them are people, and the pool's target: one six-max ring per person plus
 -- two (12 with nobody, 18 with one person, 24 with two).
 WITH g AS (
  SELECT cg.id,
         (cg.cluster_mode IN ('lightning', 'pending_off') AND coalesce(cg.lightning_enabled, false)) AS in_pool,
         greatest(2, coalesce(cg.handedness, 6)) AS ring
    FROM public.cash_games cg
   WHERE cg.id = p_game_id
 ), seated AS (
  SELECT DISTINCT s.user_id, coalesce(p.is_horse, false) AS horse
    FROM g
    JOIN public.tables t ON t.cluster_id = g.id
    JOIN public.table_seats s ON s.table_id = t.id
    LEFT JOIN public.profiles p ON p.id = s.user_id
   WHERE NOT coalesce(t.is_deleted, false) AND coalesce(t.lifecycle, '') <> 'closed'
     AND t.tournament_id IS NULL
     AND s.left_at IS NULL AND s.user_id IS NOT NULL
     AND NOT coalesce(s.leave_pending, false)
     AND s.user_id IS DISTINCT FROM p_exclude
 )
 SELECT g.in_pool,
        (SELECT count(*) FROM seated)::integer,
        (SELECT count(*) FROM seated WHERE NOT horse)::integer,
        (g.ring * ((SELECT count(*) FROM seated WHERE NOT horse) + 2))::integer
   FROM g;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_room(uuid, uuid) TO service_role;

CREATE FUNCTION public.fn_ca_horse_lightning_pool_full(p_game_id uuid, p_exclude uuid DEFAULT NULL)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): true when the
 -- game runs as a pool and already holds its target. False for every other
 -- game, and for an unknown one.
 SELECT coalesce((SELECT r.in_pool AND r.players >= r.target
                    FROM public.fn_ca_horse_lightning_pool_room(p_game_id, p_exclude) r), false);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_lightning_pool_full(uuid, uuid) TO service_role;

CREATE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game_id uuid, p_exclude uuid DEFAULT NULL)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): true when an
 -- enabled active Lightning pool has human demand (seated/pooled person or
 -- departure dwell) and has not yet reached its target (ring x (people + 2)).
 SELECT p_game_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.cash_games cg
       WHERE cg.id = p_game_id
         AND coalesce(cg.enabled, false)
         AND coalesce(cg.lightning_enabled, false)
         AND cg.cluster_mode = 'lightning'
    )
    AND coalesce((public.fn_cash_cluster_human_demand(p_game_id) ->> 'demand')::boolean, false)
    AND NOT public.fn_ca_horse_lightning_pool_full(p_game_id, p_exclude);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_pool_needs_ring(uuid, uuid) TO service_role;

-- The Horse seat door (the trigger every Horse seat passes). Replaced byte for
-- byte, exactly once, in the branch for every Lightning game but c79d8ec2.
DO $guard$
DECLARE
  s text;
  anchor constant text := $a$    -- Every other Lightning game: one Horse at a time (20261111214248).
    PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());
$a$;
  repl constant text := $r$    -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): a pool that
    -- already holds one ring per person plus two takes no further Horse.
    v_game := (SELECT t.cluster_id FROM public.tables t WHERE t.id=NEW.table_id);
    IF public.fn_ca_horse_lightning_pool_full(v_game, NEW.user_id) THEN
      RAISE EXCEPTION USING ERRCODE='P0001',
        MESSAGE='LIGHTNING_ADMISSION_DEMAND: the pool already holds the players its people need';
    END IF;
    -- Every other Lightning game: one Horse at a time (20261111214248).
    PERFORM public.fn_lightning_horse_admit_paced(NEW.table_id,NEW.user_id,clock_timestamp());
$r$;
  decl_anchor constant text := $a$AS $function$
BEGIN
  IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;$a$;
  decl_repl constant text := $r$AS $function$
DECLARE
  v_game uuid;
BEGIN
  IF NEW.left_at IS NOT NULL THEN RETURN NEW; END IF;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_ca_horse_roster_seat_guard()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the Lightning branch of fn_ca_horse_roster_seat_guard must appear exactly once';
  END IF;
  IF (length(s) - length(replace(s, decl_anchor, ''))) / length(decl_anchor) <> 1 THEN
    RAISE EXCEPTION 'the opening of fn_ca_horse_roster_seat_guard must appear exactly once';
  END IF;
  EXECUTE replace(replace(s, anchor, repl), decl_anchor, decl_repl);
END $guard$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_roster_seat_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_roster_seat_guard() TO service_role;

-- The Horse buyers' table opener. Replaced byte for byte, once per anchor.
DO $opener$
DECLARE
  s text;
  anchor constant text := $a$    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tables tb$a$;
  repl constant text := $r$    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259): Horse buyers
  -- open no table for a pool that already holds its target. A person's Join
  -- opens its own table (fn_cash_game_join).
  IF public.fn_ca_horse_lightning_pool_full(p_game_id) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'pool_holds_its_players');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tables tb$r$;
  cap_anchor constant text := $a$  IF NOT public.fn_cash_hourly_feeder_admissible(p_game_id) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'hourly_cap');
  END IF;$a$;
  cap_repl constant text := $r$  IF NOT public.fn_ca_lightning_pool_needs_ring(p_game_id)
     AND NOT public.fn_cash_hourly_feeder_admissible(p_game_id) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'hourly_cap');
  END IF;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_lightning_open_next_table(uuid,integer)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the pool test of fn_lightning_open_next_table must appear exactly once';
  END IF;
  IF (length(s) - length(replace(s, cap_anchor, ''))) / length(cap_anchor) <> 1 THEN
    RAISE EXCEPTION 'the hourly cap test of fn_lightning_open_next_table must appear exactly once';
  END IF;
  EXECUTE replace(replace(s, anchor, repl), cap_anchor, cap_repl);
END $opener$;
REVOKE ALL ON FUNCTION public.fn_lightning_open_next_table(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_open_next_table(uuid, integer) TO service_role;

-- The fleet's advisory list (preimage pinned in $preimage$ above). Written in
-- full so tests/a-feeder-the-hourly-cap-would-refuse-is-not-opened.law.test.ts
-- verifies the new-table question and floor pacing stay intact.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admissions()
 RETURNS TABLE(table_id uuid, allowed boolean, max_horses integer, starts_game boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- Reuse materialized `floor` for `counted` instead of scanning `census` twice (incident 1e532243).
 WITH floor AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_table_census()),
 counted AS MATERIALIZED(
  SELECT c.* FROM floor c
  LEFT JOIN public.cash_hourly_table_origins o USING(table_id)
  WHERE NOT(coalesce(o.human_started,false) AND c.humans>0)
 ),
 -- AN OPENING FEEDER HOLDS ITS SLOT (20261123013241), as the admission counts it.
 opening AS MATERIALIZED(SELECT tb.id FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)),
 budget AS(SELECT table_cap cap,(SELECT count(*) FROM counted) occupied,(SELECT count(*) FROM opening) reserved,
 greatest(0,table_cap-(SELECT count(*) FROM counted WHERE humans>0)) retained
 FROM public.fn_cash_hourly_table_range()),
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316): kept by rank, and an
 -- empty table that outranks the worst kept one may take its slot.
 plan AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_slot_plan())
 SELECT t.id,
 (NOT public.fn_cash_hourly_table_enabled() OR ((coalesce(f.humans,0)>0 OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR CASE WHEN f.table_id IS NULL
  THEN b.occupied+b.reserved-CASE WHEN EXISTS(SELECT 1 FROM opening o WHERE o.id=t.id) THEN 1 ELSE 0 END<b.cap
       OR coalesce(pl.yields,false)
  ELSE coalesce(pl.n,0)<=b.retained END)
 AND (f.table_id IS NOT NULL OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id) OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
  WHERE scope='floor' AND next_open_at>clock_timestamp()))
 AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp())))
 -- A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659).
 AND NOT public.fn_lightning_pool_prefers_another_table(t.id)
 -- A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259).
 AND NOT public.fn_ca_horse_lightning_pool_full(t.cluster_id),
 CASE WHEN p.table_id IS NOT NULL OR f.table_id IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.table_seats s JOIN public.profiles hp ON hp.id=s.user_id
  WHERE s.table_id=t.id AND s.left_at IS NULL AND hp.is_horse) THEN 1 ELSE t.max_players END,
 f.table_id IS NULL
 FROM public.tables t CROSS JOIN budget b LEFT JOIN floor f ON f.table_id=t.id
 LEFT JOIN plan pl ON pl.table_id=t.id LEFT JOIN public.cash_hourly_table_starts p ON p.table_id=t.id
 WHERE t.tournament_id IS NULL AND NOT coalesce(t.is_spins,false)
 AND NOT coalesce(t.is_template,false) AND NOT coalesce(t.is_deleted,false)
 AND t.status IN('waiting','running') AND coalesce(t.lifecycle,'') NOT IN('closed','breaking');
$function$;
ALTER FUNCTION public.fn_cash_hourly_table_admissions() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;

-- The authoritative Horse cash admission door (preimage pinned in $preimage$).
-- An empty ring opened to serve human demand in a Lightning pool records
-- human_started = true (so it stays additional capacity while human demand is
-- active and drains normally once human demand ends) and treats the ring as
-- human-demand admitted up to target.
DO $admit$
DECLARE
  s text;
  origin_anchor constant text := $a$ IF empty THEN
  INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,false)
  ON CONFLICT(table_id) DO UPDATE SET human_started=false;
 END IF;$a$;
  origin_repl constant text := $r$ IF empty THEN
  INSERT INTO public.cash_hourly_table_origins(table_id,human_started)
  VALUES(p_table_id, public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id))
  ON CONFLICT(table_id) DO UPDATE SET human_started=EXCLUDED.human_started;
 END IF;$r$;
  human_anchor constant text := $a$ SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
 OR public.fn_cash_table_holds_its_human(p_table_id, now_at) INTO human;$a$;
  human_repl constant text := $r$ SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
 OR public.fn_cash_table_holds_its_human(p_table_id, now_at)
 OR public.fn_ca_lightning_pool_needs_ring(t.cluster_id, p_user_id) INTO human;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, origin_anchor, ''))) / length(origin_anchor) <> 1 THEN
    RAISE EXCEPTION 'the empty-table origin branch of fn_cash_hourly_table_admit must appear exactly once';
  END IF;
  IF (length(s) - length(replace(s, human_anchor, ''))) / length(human_anchor) <> 1 THEN
    RAISE EXCEPTION 'the human-wait branch of fn_cash_hourly_table_admit must appear exactly once';
  END IF;
  EXECUTE replace(replace(s, origin_anchor, origin_repl), human_anchor, human_repl);
END $admit$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admit(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admit(uuid, uuid) TO service_role;

-- @probe-for: public.fn_ca_horse_lightning_pool_room
DO $probe$
BEGIN
  PERFORM public.fn_ca_horse_lightning_pool_full(gen_random_uuid());
  PERFORM public.fn_ca_lightning_pool_needs_ring(gen_random_uuid());
  PERFORM * FROM public.fn_ca_horse_lightning_pool_room(
    coalesce((SELECT g.id FROM public.cash_games g WHERE coalesce(g.lightning_enabled, false) ORDER BY g.id LIMIT 1),
             gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_lightning_pool_needs_ring
DO $probe$
BEGIN
  IF public.fn_ca_lightning_pool_needs_ring(NULL) THEN
    RAISE EXCEPTION 'probe_needs_ring_null_must_be_false';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_horse_roster_seat_guard trigger function cannot be called directly, and a probe insert would take row locks on the hot table_seats table; the native PG proof runs it as the real BEFORE trigger

-- @probe-for: public.fn_lightning_open_next_table
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_lightning_open_next_table(gen_random_uuid(), 5);
  IF v->>'reason' IS DISTINCT FROM 'not_a_lightning_pool' THEN
    RAISE EXCEPTION 'probe_open_next_table_unexpected:%', v;
  END IF;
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

-- @probe-for: public.fn_cash_hourly_table_admit
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_admit(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
