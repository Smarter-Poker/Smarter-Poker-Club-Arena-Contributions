-- 20261207060332_the_ruled_half_games_always_run
--
-- THE RULED 1/2 GAMES ALWAYS RUN (Dan, 2026-11-05).
--
-- Dan, verbatim, 2026-11-05 15:38 Chicago: "WE NEED TO HAVE AT LEAST ONE 1/2 NO
-- LIMIT GAME, AND AT LEAST ONE 1/2 PLO GAME RUNNING DURING ALL HOURS EXCEPT
-- 'NONE PEAK TIMES' LIKE 4AM TO 9AM. MAKE SURE THAT THERE IS ALWAYS A MINIMUM OF
-- ONE GAME RUNNING", then "NOT LIGHTNING GAME, REGULAR CLASSIC POKER".
--
-- MEASURED (production, read-only, 2026-12-07 00:03 Chicago):
--   * The two ruled games exist and are enabled in the Midway Union:
--     NLH 1/2 Classic  (bc1a347f, variant nlh,  1/2, template classic, not Lightning)
--     PLO4 1/2 Classic (a20ceacc, variant plo4, 1/2, template classic, not Lightning)
--   * PLO4 1/2 Classic has an empty Main 1 a player can sit at, and Horses dealt
--     it daily until the caps fell (1,437 hands on 2026-11-29). Its last hand was
--     2026-12-02 20:33 Chicago. fn_cash_hourly_table_admissions answers
--     allowed = false for that table: no person played the game in 7 days, so its
--     first table never outranks the worst kept table (fn_cash_hourly_slot_plan,
--     beats_worst = false). Nothing else refuses it.
--   * NLH 1/2 Classic deals only because people play it: it ranks 4th by 7-day
--     human play (25, 20, 12, 11) and is out at a cap of 3.
--
-- CAUSE: the slot plan hands every Horse-only slot out by human play alone.
-- Nothing in it knows the two games the owner ruled must run.
--
-- WHAT CHANGES (one new read-only function, three replaced; zero table DDL, zero
-- hot-table locks, zero money moves; tournaments and Spins untouched, as every
-- one of these functions already excludes them):
--   * fn_cash_hourly_ruled_games() (new) names the ruled games by what they are,
--     not by name or id: enabled, union-scoped, template 'classic', not Lightning,
--     blinds 1/2, variant nlh or plo4; one game per union per variant (the
--     oldest). It names nothing while fn_cash_hourly_table_range says the
--     Chicago hour is 4 to 8, so 04:00-08:59 behaves exactly as before.
--   * fn_cash_hourly_slot_plan: a ruled game's FIRST table is tier 0. It ranks
--     ahead of every other Horse-only table, its empty table always yields
--     (so the hourly admission and fn_cash_hourly_table_admit start it), and the
--     budget the drain and the excess check read never drops below the ruled
--     tables running, so a ruled table is never the drain candidate.
--   * fn_cash_hourly_feeder_admissible: the same tier 0, so another game's next
--     table never outranks a ruled table for its slot.
--   * fn_cash_hourly_table_admissions: a kept table is one within the plan's
--     budget (one comparison), so a ruled table keeps taking Horses.
--   The ruled tables count INSIDE the cap: fn_cash_hourly_table_range is not
--   touched, and the slots left after them go out by human play as before.
--
-- WHAT DOES NOT CHANGE: the caps, the 30-minute human dwell, human-started
-- tables on top of the cap, a table with a person on it never closing, the
-- waitlist bypass, pacing, the settle period, host scoping, the top-3 swap
-- admission, Lightning pool sizing, and everything inside 04:00-08:59. A ruled
-- game with a person at one of its tables is already running: that table is the
-- game's first, and its Horse-only tables rank as any other game's extras.
--
-- ONE CASE HOLDS MORE THAN THE CAP, ON PURPOSE: when tables with real people
-- on them leave fewer than two Horse-only slots, the ruled tables still stay
-- (at most two tables over, only while those people play). The ruling says the
-- two games run at all of these hours; a table with a person is never closed.
--
-- Proof: scripts/ci/test-the-ruled-half-games-always-run-postgres.py (RED on
-- the predecessors, GREEN here) and
-- tests/the-ruled-half-games-always-run.law.test.ts.
--
-- @live-proof: to_regprocedure('public.fn_cash_hourly_ruled_games()') IS NOT NULL AND position('fn_cash_hourly_ruled_games' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('fn_cash_hourly_ruled_games' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND position('coalesce(pl.budget,0)' IN pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_ruled_games()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_cash_hourly_ruled_games()') IS NOT NULL THEN
    RAISE EXCEPTION 'ruled_half_games_predecessor_changed:fn_cash_hourly_ruled_games_exists';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure))
       IS DISTINCT FROM 'be835458b1c19f157ff13b03f8435c0f' THEN
    RAISE EXCEPTION 'ruled_half_games_predecessor_changed:fn_cash_hourly_slot_plan';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure))
       IS DISTINCT FROM '42044bd787b9b3ad2a8bcf9af652ecb8' THEN
    RAISE EXCEPTION 'ruled_half_games_predecessor_changed:fn_cash_hourly_feeder_admissible';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure))
       IS DISTINCT FROM '7dec4d8791198c4e3392e2c0abf88980' THEN
    RAISE EXCEPTION 'ruled_half_games_predecessor_changed:fn_cash_hourly_table_admissions';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_cash_hourly_ruled_games()
 RETURNS TABLE(game_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- THE RULED 1/2 GAMES ALWAYS RUN (Dan 2026-11-05, 20261207060332): "AT LEAST
 -- ONE 1/2 NO LIMIT GAME, AND AT LEAST ONE 1/2 PLO GAME RUNNING DURING ALL
 -- HOURS EXCEPT 'NONE PEAK TIMES' LIKE 4AM TO 9AM", "NOT LIGHTNING GAME, REGULAR
 -- CLASSIC POKER". The games are named by what they are: enabled, union-scoped,
 -- Classic, not Lightning, blinds 1/2, No Limit Hold'em or four-card PLO. One
 -- per union per variant (the oldest). The hour is the cap's own Chicago clock;
 -- inside 04:00-08:59 no game is ruled and the floor is handed out by play.
 SELECT x.id
   FROM (SELECT cg.id,
                row_number() OVER (PARTITION BY cg.union_id, cg.variant
                                   ORDER BY cg.created_at, cg.id) AS pick
           FROM public.cash_games cg
          WHERE coalesce(cg.enabled, false)
            AND cg.union_id IS NOT NULL
            AND cg.template_name = 'classic'
            AND NOT coalesce(cg.lightning_enabled, false)
            AND coalesce(cg.cluster_mode, '') <> 'lightning'
            AND cg.sb = 1 AND cg.bb = 2
            AND cg.variant IN ('nlh', 'plo4')) x
  WHERE x.pick = 1
    AND (SELECT r.local_hour FROM public.fn_cash_hourly_table_range() r) NOT BETWEEN 4 AND 8;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- THE RULED 1/2 GAMES ALWAYS RUN (Dan 2026-11-05, 20261207060332): outside
 -- 04:00-08:59 Chicago the first table of each game fn_cash_hourly_ruled_games
 -- names (Classic 1/2 No Limit Hold'em, Classic 1/2 PLO) is tier 0. It ranks
 -- ahead of every other Horse-only table, its empty table always yields, and
 -- the budget never drops below the ruled tables that are running, so neither
 -- is ever past the budget. The slots left are handed out as before.
 -- EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (Dan 2026-12-05,
 -- 20261205145812). Tables rank by TIER first: ordinal within the game when
 -- humans played it in 30 days, ordinal + 1000 when not. deep = tier > 1.
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316, hardened 20261202174000):
 -- within a tier, 7-day human play, then 30-day, then recency, then fuller
 -- seated count first. Worst is chosen from SETTLED Horse-only tables. At most
 -- the top 3 ranked dormant candidates (plus any already-opening feeder) per
 -- host receive yields = true.
 WITH census AS MATERIALIZED (
  SELECT c.table_id, c.occupied AS seated, c.humans, c.opened_at
    FROM public.fn_cash_hourly_table_census() c),
 counted AS MATERIALIZED (
  SELECT c.table_id, c.humans FROM census c
    LEFT JOIN public.cash_hourly_table_origins o USING (table_id)
   WHERE NOT (coalesce(o.human_started, false) AND c.humans > 0)),
 opening AS MATERIALIZED (
  SELECT tb.id, tb.cluster_id FROM public.tables tb
   WHERE tb.cluster_id IS NOT NULL AND tb.role = 'feeder' AND tb.lifecycle = 'opening'
     AND tb.status IN ('waiting', 'running', 'active') AND NOT coalesce(tb.is_deleted, false)
     AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins, false)
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL)),
 pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity_ranked()),
 ruled AS MATERIALIZED (SELECT rg.game_id FROM public.fn_cash_hourly_ruled_games() rg),
 room AS MATERIALIZED (
  SELECT r.table_cap AS cap,
         (SELECT count(*) FROM counted) AS occupied,
         (SELECT count(*) FROM opening) AS reserved,
         greatest(0, r.table_cap - (SELECT count(*) FROM counted WHERE humans > 0))::bigint AS budget
    FROM public.fn_cash_hourly_table_range() r),
 live AS MATERIALIZED (
  SELECT c.table_id, t.cluster_id AS game_id, c.seated, c.humans, c.opened_at,
         row_number() OVER (PARTITION BY coalesce(t.cluster_id, c.table_id)
                            ORDER BY (c.humans > 0) DESC, c.opened_at NULLS LAST, c.table_id) AS ordinal
    FROM census c JOIN public.tables t ON t.id = c.table_id),
 ranked AS MATERIALIZED (
  SELECT l.table_id, l.game_id, l.ordinal, l.seated, l.opened_at,
         CASE WHEN l.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = l.game_id) THEN 0
              WHEN coalesce(p.human_tables_30d, 0) > 0 THEN l.ordinal
              ELSE l.ordinal + 1000 END AS tier,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played,
         coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, r.tier > 1 AS deep,
         row_number() OVER (ORDER BY r.tier, r.played DESC, r.played_30d DESC,
                                     r.last_played DESC, r.seated DESC,
                                     r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
 worst AS MATERIALIZED (
  SELECT nb.* FROM numbered nb WHERE nb.settled ORDER BY nb.n DESC LIMIT 1),
 kept AS MATERIALIZED (
  -- The budget every door reads: never below the ruled first tables running.
  SELECT greatest(rm.budget, (SELECT count(*) FROM numbered nb WHERE nb.tier = 0))::bigint AS budget
    FROM room rm),
 candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.host_id, e.is_opening, e.ordinal,
         CASE WHEN e.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = e.game_id) THEN 0
              WHEN coalesce(p.human_tables_30d, 0) > 0 THEN e.ordinal
              ELSE e.ordinal + 1000 END AS tier,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 coalesce(cg.union_id, cg.club_id) AS host_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,
                 (SELECT count(*) FROM live l WHERE l.game_id = tb.cluster_id)
                 + (SELECT count(*) FROM opening o WHERE o.cluster_id = tb.cluster_id AND o.id <> tb.id)
                 + 1 AS ordinal
            FROM public.tables tb
            JOIN public.cash_games cg ON cg.id = tb.cluster_id AND coalesce(cg.enabled, false)
           WHERE tb.cluster_id IS NOT NULL AND tb.tournament_id IS NULL
             AND NOT coalesce(tb.is_spins, false) AND NOT coalesce(tb.is_template, false)
             AND NOT coalesce(tb.is_deleted, false) AND tb.status IN ('waiting', 'running')
             AND coalesce(tb.lifecycle, '') NOT IN ('closed', 'breaking')
             AND NOT EXISTS (SELECT 1 FROM census c WHERE c.table_id = tb.id)) e
    LEFT JOIN pop p ON p.game_id = e.game_id),
 candidates AS MATERIALIZED (
  SELECT cd.*, cd.tier > 1 AS deep,
         cd.tier = 0
         OR EXISTS (SELECT 1 FROM worst wt
                  WHERE ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)
                      > ROW(cd.tier, -cd.played, -cd.played_30d, -cd.last_played)) AS beats_worst
    FROM candidates_raw cd),
 ranked_candidates AS MATERIALIZED (
  SELECT cd.*,
         CASE WHEN cd.beats_worst THEN
           dense_rank() OVER (PARTITION BY cd.beats_worst, cd.host_id
                              ORDER BY cd.tier, cd.played DESC, cd.played_30d DESC,
                                       cd.last_played DESC, cd.ordinal, cd.game_id)
         END AS cand_rank
    FROM candidates cd)
 SELECT nb.table_id, nb.game_id, true, nb.n, kp.budget, false,
        nb.deep, nb.played, nb.last_played, nb.ordinal, nb.settled
   FROM numbered nb CROSS JOIN kept kp
 UNION ALL
 SELECT rc.table_id, rc.game_id, false, NULL::bigint, kp.budget,
        (rc.tier = 0
         OR rm.occupied + rm.reserved - CASE WHEN rc.is_opening THEN 1 ELSE 0 END <= rm.cap)
        AND rc.beats_worst
        AND (rc.is_opening OR rc.cand_rank <= 3),
        rc.deep, rc.played, rc.last_played, rc.ordinal, NULL::boolean
   FROM ranked_candidates rc CROSS JOIN room rm CROSS JOIN kept kp;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- THE RULED 1/2 GAMES ALWAYS RUN (20261207060332): the first table of a game
  -- fn_cash_hourly_ruled_games names is tier 0 here exactly as in the slot plan,
  -- so no other game's next table ever outranks a ruled table for its slot.
  -- EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (20261205145812):
  -- the next table of p_game ranks by tier (ordinal when humans played the game
  -- in 30 days, ordinal + 1000 when not), and a 2nd+ Horse-only table (tier > 1)
  -- yields on BOTH free-slot and full-cap paths whenever a first table of
  -- another played game still needs a slot (FIRST-TABLE yield; it used to apply
  -- from the 4th table, 20261202174000 / 20261203014500).
  -- A real person waiting on cash_game_waitlist always bypasses the cap.
  WITH beat AS (
    SELECT h.detail -> 'variety_owed_games' AS owed,
           coalesce(h.detail ->> 'owed_starts_admitted_only', '') = 'true' AS ranked_engine
      FROM public.ca_horse_fleet_heartbeat h
     WHERE h.beat_at > clock_timestamp() - interval '90 seconds'
     ORDER BY h.beat_at DESC
     LIMIT 1
  ),
  owed AS (
    SELECT count(*) AS n
      FROM public.cash_games cg
     WHERE cg.id <> p_game
       AND coalesce(cg.enabled, false)
       AND cg.id::text IN (
         SELECT jsonb_array_elements_text(b.owed) FROM beat b WHERE jsonb_typeof(b.owed) = 'array')
       AND NOT EXISTS (
         SELECT 1 FROM public.tables tb
           JOIN public.table_seats ts ON ts.table_id = tb.id AND ts.left_at IS NULL
          WHERE tb.cluster_id = cg.id
            AND coalesce(tb.is_deleted, false) = false
            AND coalesce(tb.lifecycle, '') <> 'closed')
  ),
  opening AS (
    SELECT tb.id, tb.cluster_id FROM public.tables tb
     WHERE tb.cluster_id IS NOT NULL
       AND tb.role = 'feeder'
       AND tb.lifecycle = 'opening'
       AND tb.status IN ('waiting', 'running', 'active')
       AND coalesce(tb.is_deleted, false) = false
       AND tb.tournament_id IS NULL
       AND NOT coalesce(tb.is_spins, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.table_id = tb.id AND ts.left_at IS NULL)
  ),
  room AS (
    SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census())
           + (SELECT count(*) FROM opening) AS used,
           (SELECT r.table_cap FROM public.fn_cash_hourly_table_range() r) AS cap,
           EXISTS (SELECT 1 FROM public.cash_hourly_table_pacing p
                    WHERE p.scope = 'floor' AND p.next_open_at > clock_timestamp()) AS paced
  ),
  plan AS MATERIALIZED (SELECT * FROM public.fn_cash_hourly_slot_plan()),
  pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity_ranked()),
  ruled AS MATERIALIZED (SELECT rg.game_id FROM public.fn_cash_hourly_ruled_games() rg),
  next_raw AS (
    SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_census() c
              JOIN public.tables tb ON tb.id = c.table_id WHERE tb.cluster_id = p_game)
           + (SELECT count(*) FROM opening o WHERE o.cluster_id = p_game) + 1 AS ordinal,
           coalesce((SELECT pp.human_tables_7d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played_30d,
           coalesce((SELECT extract(epoch FROM pp.last_human_at) FROM pop pp WHERE pp.game_id = p_game), 0)::numeric AS last_played
  ),
  next_table AS (
    SELECT nr.*,
           CASE WHEN nr.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = p_game) THEN 0
                WHEN nr.played_30d > 0 THEN nr.ordinal ELSE nr.ordinal + 1000 END AS tier
      FROM next_raw nr
  ),
  worst_settled AS (
    SELECT pl.*,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0)::bigint AS played_30d,
           CASE WHEN pl.ordinal = 1 AND EXISTS (SELECT 1 FROM ruled rg WHERE rg.game_id = pl.game_id) THEN 0
                WHEN coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0) > 0
                THEN pl.ordinal ELSE pl.ordinal + 1000 END AS tier
      FROM plan pl
     WHERE pl.occupied AND pl.settled
     ORDER BY pl.n DESC
     LIMIT 1
  ),
  deep_yields_to_first_three AS (
    -- Name kept from 20261202174000; the rule is now FIRST-TABLE yield: a 2nd+
    -- Horse-only table yields to another played game's unoccupied first table.
    SELECT (SELECT nt.tier > 1 FROM next_table nt)
       AND EXISTS (
         SELECT 1 FROM plan c
           JOIN public.cash_games cg_c ON cg_c.id = c.game_id
           JOIN public.cash_games cg_p ON cg_p.id = p_game
          WHERE NOT c.occupied AND NOT c.deep AND c.game_id <> p_game
            AND coalesce(cg_c.union_id, cg_c.club_id) IS NOT DISTINCT FROM coalesce(cg_p.union_id, cg_p.club_id)
            AND (
              (
                (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) >= (SELECT rm.cap FROM room rm)
                AND c.yields
              )
              OR (
                (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
                AND (
                  (SELECT o.n FROM owed o) > 0
                  OR EXISTS (SELECT 1 FROM public.cash_hourly_table_pacing pc
                              WHERE pc.scope = 'floor'
                                AND pc.next_open_at > clock_timestamp() - interval '45 seconds')
                  OR extract(epoch FROM (clock_timestamp() - date_trunc('hour', clock_timestamp()))) < 45
                )
              )
            )
       ) AS blocked
  )
  SELECT NOT public.fn_cash_hourly_table_enabled()
      OR (
        (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
        AND NOT (SELECT rm.paced FROM room rm)
        AND NOT (SELECT dy.blocked FROM deep_yields_to_first_three dy)
      )
      OR (
        coalesce((SELECT b.ranked_engine FROM beat b), false)
        AND NOT (SELECT rm.paced FROM room rm)
        AND (SELECT rm.used <= rm.cap FROM room rm)
        AND NOT (SELECT dy.blocked FROM deep_yields_to_first_three dy)
        AND EXISTS (
          SELECT 1 FROM worst_settled wt, next_table nt
           WHERE ROW(wt.tier, -wt.played, -wt.played_30d, -wt.last_played)
               > ROW(nt.tier, -nt.played, -nt.played_30d, -nt.last_played))
      )
      OR EXISTS (SELECT 1 FROM public.cash_game_waitlist w
                   JOIN public.profiles pr ON pr.id = w.user_id
                  WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')
                    AND NOT coalesce(pr.is_horse, false));
$function$;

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
  -- THE RULED 1/2 GAMES ALWAYS RUN (20261207060332): the plan's budget never
  -- drops below the ruled first tables running, so they keep taking Horses.
  ELSE coalesce(pl.n,0)<=greatest(b.retained,coalesce(pl.budget,0)) END)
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

-- Engine-only doors. The three replaced functions keep the grants production
-- holds ({postgres=X/postgres,service_role=X/postgres}), restated so it is
-- explicit (20261205145812 and 20261206000259 restated them the same way).
REVOKE ALL ON FUNCTION public.fn_cash_hourly_ruled_games() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_ruled_games() TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;

-- Every body executes before COMMIT (read-only; any error rolls the file back).
DO $probe$
DECLARE v_game uuid;
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_ruled_games();
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
  PERFORM count(*) FROM public.fn_cash_hourly_table_admissions();
  SELECT id INTO v_game FROM public.cash_games ORDER BY id LIMIT 1;
  IF v_game IS NOT NULL THEN
    PERFORM public.fn_cash_hourly_feeder_admissible(v_game);
  END IF;
END $probe$;

COMMIT;
