-- 20261205145812_every_played_game_gets_a_table_before_any_game_gets_two
--
-- EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (Dan, 2026-12-05).
--
-- Dan, verbatim, 08:56 Chicago: "THERE IS CURRENTLY ZERO HOLDEM GAMES RUNNING
-- AND ONLY ONE PLO GAME. MAKE SURE THATS RIGHT AND WHAT WE ARE SUPPOSED TO HAVE
-- RUNNING CURRENTLY AND IF NOT, FIX ANY AND ALL ISSUES."
--
-- MEASURED (production, read-only, 2026-12-05 08:56 Chicago, Saturday):
--   * fn_cash_hourly_table_range said cap 3. The census held exactly 3
--     horse-only cash tables, all one game: PLO5 1/2 Madness (its main, Main 2
--     and its Feeder). No Hold'em table was dealing.
--   * fn_cash_game_popularity_ranked (human tables, 7d / 30d): PLO5 1/2 Madness
--     27/88, NLH 0.05/0.10 Classic 25/61, NLH 1/2 Classic 12/37, NLH 1/2
--     Lightning 8/16, PLO4 0.10/0.25 Classic 5/37, PLO6 0.10/0.25 Classic 5/31.
--   * The fleet heartbeat reported variety_owed_games = [] and
--     variety_drain_why = 'nothing_owed', because the engine lists only owed
--     starts the database admits (owed_starts_admitted_only).
--
-- CAUSE: fn_cash_hourly_slot_plan and fn_cash_hourly_feeder_admissible rank
-- every horse-only table by ROW(deep, -played_7d, -played_30d, -last_played,
-- ordinal), where deep = "this is the game's 4th or later table". That rule
-- (first three tables, 20261202040731 / 20261202174000) was written for caps of
-- 16-54. Since 20261203194215 the caps are 2-8, so a game's 2nd and 3rd tables
-- are never "deep" and they rank purely on that game's play: PLO5 Madness's
-- 3rd table (played 27) outranked NLH 0.05/0.10 Classic's FIRST table (played
-- 25), beats_worst was false, the Hold'em table never yielded, and one game
-- held the entire floor.
--
-- WHAT CHANGES (two functions; zero table DDL, zero hot-table locks, zero money
-- moves; tournaments and Spins untouched, as both functions already exclude
-- them):
--   * Both functions rank by TIER first: a table's ordinal within its game when
--     humans played that game in the last 30 days, ordinal + 1000 when they did
--     not. So every game humans actually play gets its 1st table before any
--     game gets a 2nd, then 2nds before 3rds, each tier ordered by 7-day then
--     30-day human play as before. A game no human played in 30 days never
--     takes a slot from a played game.
--   * deep now means "not a played game's first table" (tier > 1), so the
--     existing yield rules make a game's 2nd+ horse-only table give way to an
--     owed first table of another played game. Previously that only happened
--     from the 4th table.
--   * Nothing else moves: the caps, the 30-minute human dwell, human-started
--     tables on top of the cap, the waitlist bypass, pacing, the settle period,
--     host scoping, the top-3 swap admission and the drain order (settled,
--     worst-ranked first) are byte-for-byte the predecessor's.
--
-- EFFECT at cap 3 (Saturday morning): PLO5 1/2 Madness, NLH 0.05/0.10 Classic,
-- NLH 1/2 Classic, one table each. At cap 2: PLO5 Madness + NLH 0.05/0.10. The
-- existing swap (an empty first table that outranks the worst kept table is
-- admitted, then the worst kept table drains with its horses cashed out through
-- the normal cash-out) moves the floor over one table at a time, paced as
-- before. No table with a human on it, or left by a human under 30 minutes ago,
-- is ever drained (fn_cash_hourly_table_census, unchanged).
--
-- Proof: scripts/ci/test-every-played-game-gets-a-table-first-postgres.py (RED
-- on the predecessor, GREEN here) and
-- tests/every-played-game-gets-a-table-before-any-game-gets-two.law.test.ts.
--
-- @live-proof: position('ordinal + 1000' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('ordinal + 1000' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure))
       IS DISTINCT FROM '0d8e1e0819a0f2c5fe9dbc86a55859f8' THEN
    RAISE EXCEPTION 'every_played_game_first_predecessor_changed:fn_cash_hourly_slot_plan';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure))
       IS DISTINCT FROM '4866d587a571664c7acb2ad37fcd8207' THEN
    RAISE EXCEPTION 'every_played_game_first_predecessor_changed:fn_cash_hourly_feeder_admissible';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
         CASE WHEN coalesce(p.human_tables_30d, 0) > 0 THEN l.ordinal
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
 candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.host_id, e.is_opening, e.ordinal,
         CASE WHEN coalesce(p.human_tables_30d, 0) > 0 THEN e.ordinal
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
         EXISTS (SELECT 1 FROM worst wt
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
 SELECT nb.table_id, nb.game_id, true, nb.n, rm.budget, false,
        nb.deep, nb.played, nb.last_played, nb.ordinal, nb.settled
   FROM numbered nb CROSS JOIN room rm
 UNION ALL
 SELECT rc.table_id, rc.game_id, false, NULL::bigint, rm.budget,
        rm.occupied + rm.reserved - CASE WHEN rc.is_opening THEN 1 ELSE 0 END <= rm.cap
        AND rc.beats_worst
        AND (rc.is_opening OR rc.cand_rank <= 3),
        rc.deep, rc.played, rc.last_played, rc.ordinal, NULL::boolean
   FROM ranked_candidates rc CROSS JOIN room rm;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
           CASE WHEN nr.played_30d > 0 THEN nr.ordinal ELSE nr.ordinal + 1000 END AS tier
      FROM next_raw nr
  ),
  worst_settled AS (
    SELECT pl.*,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0)::bigint AS played_30d,
           CASE WHEN coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0) > 0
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

-- Engine-only doors, exactly as production grants them today
-- ({postgres=X/postgres,service_role=X/postgres}); restated so it is explicit.
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) TO service_role;

-- Both bodies execute before COMMIT (read-only; any error rolls the file back).
DO $probe$
DECLARE v_game uuid;
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
  SELECT id INTO v_game FROM public.cash_games ORDER BY id LIMIT 1;
  IF v_game IS NOT NULL THEN
    PERFORM public.fn_cash_hourly_feeder_admissible(v_game);
  END IF;
END $probe$;

COMMIT;
