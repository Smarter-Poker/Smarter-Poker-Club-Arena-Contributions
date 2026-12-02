-- @live-proof: (SELECT position('lifecycle = ''live''' IN pg_get_functiondef('public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure)) > 0 AND position('Table ' IN pg_get_functiondef('public.fn_cash_cluster_open_table(uuid,text,integer,text,uuid)'::regprocedure)) > 0 AND position('fn_cash_game_popularity_ranked' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('WHERE nb.settled' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('cand_rank <= 3' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('ORDER BY p.settled DESC' IN pg_get_functiondef('public.fn_cash_hourly_table_drain_candidate()'::regprocedure)) > 0 AND position('date_trunc(''hour''' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-02 04:45' AT TIME ZONE 'America/Chicago')) = 7 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-05 04:45' AT TIME ZONE 'America/Chicago')) = 10 AND (SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '2026-12-02 23:05' AT TIME ZONE 'America/Chicago')) = 37 AND NOT EXISTS (SELECT 1 FROM public.tables t JOIN public.cash_games cg ON cg.id = t.cluster_id WHERE cg.cluster_mode = 'lightning' AND coalesce(t.is_deleted, false) = false AND t.lifecycle = 'opening') AND NOT has_function_privilege('anon', 'public.fn_cash_game_popularity_ranked()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_game_popularity_ranked()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_game_popularity_ranked()', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()))
-- 20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql
--
-- CASH FLOOR ROUND 2: LIFECYCLE HYGIENE, DEPTH CONSOLIDATION, SMOOTH CAPS,
-- RANKED SWAP ADMISSION, 30-DAY POPULARITY TIEBREAK, AND UNPLAYED CLEANUP.
--
-- Live production audit on 2026-12-02 (after PR #12529 installed at 04:17 CST)
-- confirmed zero live human-wait breaks and zero <30m arrival-displacement
-- closures, and uncovered six remaining root-cause gaps plus two owner policy
-- updates authorized on 2026-12-02:
--
-- 1. LIGHTNING CONVERSION PROMOTES OPENING FEEDERS TO LIVE.
--    Live on 2026-12-02: NLH 1.00/2.00 Lightning Games Feeder (76228cf9) sat
--    at lifecycle = 'opening' for 5h 10m while dealing 6/6 Lightning hands.
--    fn_cash_cluster_commit_lightning halted cash dealing without promoting
--    'opening' member tables, and fn_cash_cluster_tick_uncapped stood down in
--    'lightning' mode. Now commit_lightning promotes active 'opening' tables
--    to 'live' and this migration repairs any currently stuck rows.
--
-- 2. SETTLED-ONLY WORST SELECTION & SETTLED/THIN-FIRST DRAIN ORDER.
--    Live at 11:08 CST: a 7-minute unsettled deep feeder at n = 17 shielded a
--    60-minute settled deep table at n = 15 because fn_cash_hourly_slot_plan's
--    worst CTE inspected only the single highest n. Now worst selects the worst
--    SETTLED Horse-only table, fn_cash_hourly_slot_plan breaks rank ties by
--    fuller tables first (so thin 1-3 seat tables drain before full rings),
--    and fn_cash_hourly_table_drain_candidate closes settled over-cap tables
--    before unsettled ones.
--
-- 3. TOP-3 RANKED SWAP ADMISSION.
--    At a full cap, yields previously broadcast true to 15-20 dormant games
--    simultaneously for one swap slot. Now only the top 3 ranked dormant
--    candidates (plus any already-opening feeder) receive yields = true.
--
-- 4. FREE-SLOT DEEP-FEEDER YIELD & 3-TABLE HORSE-ONLY DEPTH CAP.
--    Live at 11:00:00.710 CST: a 4th table (NLH 1/2 Classic Feeder) grabbed
--    the new 11 AM cap slot 0.71 s into the hour before the 30 s Horse fleet
--    beat could wake dormant top games, leaving 5 games holding 17 slots
--    (PLO5 1/2 Madness at 5 tables). Now fn_cash_hourly_feeder_admissible
--    applies first-three-tables priority on BOTH free-slot and full-cap
--    branches: a 4th+ Horse-only table waits whenever any enabled played
--    first-three-tables game still needs a slot (humans waiting always bypass).
--
-- 5. SMOOTH QUARTER-HOUR CAP STEP-DOWNS & 3-8 AM NIGHT-CAP ALIGNMENT.
--    Stable Hand's 03:00-08:00 CST night cap holds 30 Horse bodies / 39 seats
--    (ceil(39/6) = 7 tables), whereas weekday 03:00-07:00 table caps were
--    15/10/8/7/9 (weekend 20/14/11/10/12), causing thin 1-4 player churn.
--    Weekday 03:00-07:00 caps now align to 8/7/6/6/7 (weekend 11/10/8/8/10,
--    preserving >= ceil(1.33x) every hour). Downward hour transitions (such as
--    22:00->23:00 40->29 weekday / 54->39 weekend) now step down smoothly over
--    four 15-minute intervals instead of a single cliff at :00.
--
-- 6. POPULARITY SCORING (IGNORE LONE OPENING-FEEDER TAPS + 30D TIEBREAK).
--    fn_cash_game_roster_track ignores lone taps on empty 'opening' feeders,
--    and new fn_cash_game_popularity_ranked() breaks 7-day ties using 30-day
--    human tables before last_human_at.
--
-- 7. NUMBERED LIGHTNING POOL TABLES.
--    fn_cash_cluster_open_table names additional tables in a 'lightning'
--    cluster '<game> Table N' instead of duplicate '<game> Feeder' labels.
--
-- 8. RETIRE 19 ZERO-HUMAN-HISTORY MIDWAY UNION CASH GAMES.
--    Disables only the 19 zero-human-ever Midway Union games with zero seated
--    players; all 26 played Midway Union games and all other clubs untouched.
--
-- Functions + bounded row updates only; zero DDL, zero hot-table locks, zero
-- money moves. All modified functions are md5-pinned and fail closed on drift.
-- Native proof: scripts/ci/test-cash-floor-lifecycle-depth-and-cap-hardening-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_cluster_commit_lightning(uuid,uuid)', 'e1edf0a3a4a1cecf749f2ed24d35cc71'),
  ('fn_cash_cluster_open_table(uuid,text,integer,text,uuid)', '984dc26079b7de9a03be2c3ab78d9a63'),
  ('fn_cash_game_roster_track()', 'bd02eb053db4551ee44a5909d1eb72c4'),
  ('fn_cash_hourly_table_range(timestamp with time zone)', 'ae52d07bf53055a3b399ac7f72471058'),
  ('fn_cash_hourly_slot_plan()', '4b5de4e466f43d62a76b95c41805c5b4'),
  ('fn_cash_hourly_table_drain_candidate()', 'ee25291e8e33a43302108b60a9473dd7'),
  ('fn_cash_hourly_feeder_admissible(uuid)', 'c286546ebe045b58415bfbea310b8d43')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
   md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'cash_floor_round2_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- 1. Lightning conversion promotes any active 'opening' feeder to 'live'.
DO $commit_lightning$
DECLARE
  s text;
  anchor constant text := $a$     AND (dealing_halted_at IS NULL OR dealing_halted_reason = 'lightning_pending_on');$a$;
  repl constant text := $r$     AND (dealing_halted_at IS NULL OR dealing_halted_reason = 'lightning_pending_on');

  -- A LIGHTNING CONVERSION PROMOTES OPENING FEEDERS TO LIVE (20261202174000).
  UPDATE public.tables
     SET lifecycle = 'live',
         live_at = coalesce(live_at, clock_timestamp())
   WHERE cluster_id = g.id
     AND coalesce(is_deleted, false) = false
     AND lifecycle = 'opening';$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_commit_lightning(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'halt update anchor of fn_cash_cluster_commit_lightning must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $commit_lightning$;

-- Repair any currently stuck 'opening' tables inside active Lightning clusters.
UPDATE public.tables t
   SET lifecycle = 'live',
       live_at = coalesce(t.live_at, clock_timestamp())
  FROM public.cash_games cg
 WHERE t.cluster_id = cg.id
   AND cg.cluster_mode = 'lightning'
   AND coalesce(t.is_deleted, false) = false
   AND t.lifecycle = 'opening';

-- 2. Lightning pool tables get numbered 'Table N' names instead of duplicate 'Feeder'.
DO $open_table$
DECLARE
  s text;
  anchor constant text := $a$    WHEN v_n = 0 THEN g.name
    ELSE left(g.name, 50) || ' Feeder' END;$a$;
  repl constant text := $r$    WHEN v_n = 0 THEN g.name
    -- LIGHTNING POOL TABLES ARE NUMBERED PEER RINGS (20261202174000).
    WHEN g.cluster_mode = 'lightning' THEN left(g.name, 50) || ' Table ' || (v_n + 1)
    ELSE left(g.name, 50) || ' Feeder' END;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_open_table(uuid,text,integer,text,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'table naming anchor of fn_cash_cluster_open_table must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $open_table$;

-- 3. Ignore lone taps on empty 'opening' feeders when tallying human popularity.
DO $roster_track$
DECLARE
  s text;
  anchor constant text := $a$      IF EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = NEW.user_id AND COALESCE(p.is_horse, false) = false) THEN
        SELECT t.last_human_seen_at INTO v_prev FROM public.tables t WHERE t.id = NEW.table_id;
        v_day := (now() AT TIME ZONE 'America/Chicago')::date;
        INSERT INTO public.cash_game_human_days AS d(game_id, day, human_tables, last_human_at)
        VALUES (v_game, v_day,
                CASE WHEN v_prev IS NULL OR (v_prev AT TIME ZONE 'America/Chicago')::date < v_day THEN 1 ELSE 0 END,
                now())$a$;
  repl constant text := $r$      IF EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = NEW.user_id AND COALESCE(p.is_horse, false) = false)
         AND (
           EXISTS (SELECT 1 FROM public.tables t
                    WHERE t.id = NEW.table_id AND coalesce(t.lifecycle, 'live') <> 'opening')
           OR EXISTS (SELECT 1 FROM public.table_seats other
                       WHERE other.table_id = NEW.table_id
                         AND other.left_at IS NULL
                         AND other.id <> NEW.id)
         ) THEN
        SELECT t.last_human_seen_at INTO v_prev FROM public.tables t WHERE t.id = NEW.table_id;
        v_day := (now() AT TIME ZONE 'America/Chicago')::date;
        INSERT INTO public.cash_game_human_days AS d(game_id, day, human_tables, last_human_at)
        VALUES (v_game, v_day,
                CASE WHEN v_prev IS NULL
                       OR (v_prev AT TIME ZONE 'America/Chicago')::date < v_day
                       OR NOT EXISTS (SELECT 1 FROM public.cash_game_human_days d0
                                       WHERE d0.game_id = v_game AND d0.day = v_day AND d0.human_tables > 0)
                     THEN 1 ELSE 0 END,
                now())$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_game_roster_track()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'popularity guard anchor of fn_cash_game_roster_track must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $roster_track$;

-- 4. Popularity helper with 7-day primary and 30-day decay tiebreak.
CREATE OR REPLACE FUNCTION public.fn_cash_game_popularity_ranked()
 RETURNS TABLE(
   game_id uuid,
   human_tables_7d bigint,
   human_tables_30d bigint,
   last_human_at timestamp with time zone
 )
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- 7-day primary popularity with 30-day decay tiebreak (20261202174000).
 SELECT d.game_id,
        coalesce(sum(d.human_tables) FILTER (
          WHERE d.day > (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 7), 0)::bigint,
        coalesce(sum(d.human_tables) FILTER (
          WHERE d.day > (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 30), 0)::bigint,
        max(d.last_human_at)
   FROM public.cash_game_human_days d
  GROUP BY d.game_id;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_game_popularity_ranked() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_game_popularity_ranked() TO service_role;

-- 5. Smooth quarter-hour cap step-downs and 03:00-08:00 night-cap alignment.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamp with time zone DEFAULT clock_timestamp())
 RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- Saturday and Sunday in Chicago run at least a third more tables (Dan 2026-11-29).
 -- 03:00-07:59 Chicago caps align to Stable Hand's 30-body / 39-seat night cap,
 -- and downward hour transitions step smoothly across four 15-minute quarters
 -- so top-of-hour cliffs never mass-evict newly opened tables (20261202174000).
 WITH cfg AS (
   SELECT
     ARRAY[18,15,15,6,5,5,5,5,9,10,12,13,15,15,15,15,15,18,22,25,30,30,30,25] AS lo,
     ARRAY[25,18,18,8,7,6,6,7,11,13,16,17,17,18,18,18,20,22,30,33,40,40,40,29] AS hi,
     ARRAY[24,20,20,8,7,7,7,7,12,14,16,18,20,20,20,20,20,24,30,34,40,40,40,34] AS wlo,
     ARRAY[34,24,24,11,10,8,8,10,15,18,22,23,23,24,24,24,27,30,40,44,54,54,54,39] AS whi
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
     CASE WHEN s.wk THEN greatest(s.raw_cap, ceil(s.wd_eff_cap * 1.33)::integer) ELSE s.raw_cap END AS eff_cap,
     CASE WHEN s.wk THEN greatest(s.raw_min, ceil(s.wd_eff_min * 1.33)::integer) ELSE s.raw_min END AS eff_min
   FROM smoothed s
 )
 SELECT e.h, least(e.eff_min, e.eff_cap), e.eff_cap
   FROM enforced e;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;

-- 6. Slot plan: settled-only worst, 30d tiebreak, thin-first drain, top-3 swap admission.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316, hardened 20261202174000).
 -- 1. Worst is chosen from SETTLED Horse-only tables so one fresh table cannot
 --    freeze swaps across older settled deep tables.
 -- 2. Ties in 7-day human play break by 30-day human play, then recency, then
 --    ordinal, then fuller seated count first (so thin 1-3 seat tables drain first).
 -- 3. At most the top 3 ranked dormant candidates (plus any already-opening
 --    feeder) receive yields = true so swap slots go to the highest-ranked game.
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
         l.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played,
         coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, row_number() OVER (ORDER BY r.deep, r.played DESC, r.played_30d DESC,
                                          r.last_played DESC, r.ordinal, r.seated DESC,
                                          r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
 worst AS MATERIALIZED (
  SELECT nb.* FROM numbered nb WHERE nb.settled ORDER BY nb.n DESC LIMIT 1),
 candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.is_opening, e.ordinal, e.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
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
  SELECT cd.*,
         EXISTS (SELECT 1 FROM worst wt
                  WHERE ROW(wt.deep, -wt.played, -wt.played_30d, -wt.last_played, wt.ordinal)
                      > ROW(cd.deep, -cd.played, -cd.played_30d, -cd.last_played, cd.ordinal)) AS beats_worst
    FROM candidates_raw cd),
 ranked_candidates AS MATERIALIZED (
  SELECT cd.*,
         CASE WHEN cd.beats_worst THEN
           dense_rank() OVER (PARTITION BY cd.beats_worst
                              ORDER BY cd.deep, cd.played DESC, cd.played_30d DESC,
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

REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;

-- 7. Drain candidate: prefer closing settled over-cap tables before unsettled ones.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
 v_candidate uuid;
BEGIN
 -- Short-circuit before running the floor census when caps are disabled or
 -- floor closure pacing is active (incident 1e532243).
 IF NOT public.fn_cash_hourly_table_enabled()
    OR EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
              WHERE scope = 'floor' AND next_close_at > clock_timestamp()) THEN
  RETURN NULL;
 END IF;
 -- SETTLED OVER-CAP TABLES CLOSE FIRST (20261202174000); within settled tables
 -- the worst-ranked (deep, least played, thinnest) goes first.
 SELECT p.table_id INTO v_candidate
   FROM public.fn_cash_hourly_slot_plan() p
  WHERE p.occupied AND p.n > p.budget
  ORDER BY p.settled DESC, p.n DESC, p.table_id DESC
  LIMIT 1;
 RETURN v_candidate;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_drain_candidate() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_drain_candidate() TO service_role;

-- 8. Feeder opener: free-slot deep yield, 3-table Horse-only depth cap, and
-- settled-only worst comparison. Humans waiting always bypass.
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- FIRST-THREE-TABLES DEPTH CAP & FREE-SLOT YIELD (20261202174000).
  -- A game's 2nd and 3rd tables open immediately when room or swap rank allows.
  -- A 4th+ Horse-only feeder (ordinal > 3) yields on BOTH free-slot and full-cap
  -- paths whenever any enabled first-three-tables game still needs a slot
  -- (any yielding deep=false candidate, any played_30d > 0 dormant game, or any
  -- dormant game inside the 45 s post-pacing / top-of-hour fleet grace window).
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
  next_table AS (
    SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_census() c
              JOIN public.tables tb ON tb.id = c.table_id WHERE tb.cluster_id = p_game)
           + (SELECT count(*) FROM opening o WHERE o.cluster_id = p_game) + 1 AS ordinal,
           coalesce((SELECT pp.human_tables_7d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = p_game), 0)::bigint AS played_30d,
           coalesce((SELECT extract(epoch FROM pp.last_human_at) FROM pop pp WHERE pp.game_id = p_game), 0)::numeric AS last_played
  ),
  worst_settled AS (
    SELECT pl.*,
           coalesce((SELECT pp.human_tables_30d FROM pop pp WHERE pp.game_id = pl.game_id), 0)::bigint AS played_30d
      FROM plan pl
     WHERE pl.occupied AND pl.settled
     ORDER BY pl.n DESC
     LIMIT 1
  ),
  deep_yields_to_first_three AS (
    SELECT (SELECT nt.ordinal > 3 FROM next_table nt)
       AND EXISTS (
         SELECT 1 FROM plan c
          WHERE NOT c.occupied AND NOT c.deep AND c.game_id <> p_game
            AND (
              c.yields
              OR (
                (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
                AND (
                  c.played > 0
                  OR EXISTS (SELECT 1 FROM pop pp WHERE pp.game_id = c.game_id AND pp.human_tables_30d > 0)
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
           WHERE ROW(wt.deep, -wt.played, -wt.played_30d, -wt.last_played, wt.ordinal)
               > ROW(nt.ordinal > 3, -nt.played, -nt.played_30d, -nt.last_played, nt.ordinal))
      )
      OR EXISTS (SELECT 1 FROM public.cash_game_waitlist w
                   JOIN public.profiles pr ON pr.id = w.user_id
                  WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')
                    AND NOT coalesce(pr.is_horse, false));
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) TO service_role;

-- 9. Retire the 19 zero-human-ever Midway Union cash games (zero seated players).
-- All 26 played Midway Union games and all other clubs remain untouched.
UPDATE public.cash_games cg
   SET enabled = false,
       updated_at = clock_timestamp()
 WHERE cg.club_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND cg.enabled = true
   AND cg.closed_at IS NULL
   AND cg.id IN (
     '3f294ec3-8a4e-41f4-a11e-35e50618da3e'::uuid, -- Fixed Limit Holdem 0.25/0.50 Classic
     '3a02580d-92b4-4404-9d2d-d0b5f8b8031c'::uuid, -- Fixed Limit Holdem 0.50/1 Classic
     'b52239dc-a29a-4959-a27e-6972a6d05584'::uuid, -- Fixed Limit Holdem 1/2 Classic
     'eaa16dec-30b2-45f2-8567-ee581183ac60'::uuid, -- Fixed Limit Holdem 2/5 Classic
     '580989b9-f245-45b8-9e82-e035b10b85cb'::uuid, -- Fixed Limit Holdem 5/10 Classic
     '38f4bb9b-e287-462f-99ef-eb20c7d2ee4a'::uuid, -- Omaha 8o Fixed Limit 0.25/0.50 Classic
     '4757f674-2492-4fb8-91a7-b1aa428d969d'::uuid, -- Omaha 8o Fixed Limit 0.50/1 Classic
     'a24ff583-304a-442d-b8f1-639b7b5a0887'::uuid, -- Omaha 8o Fixed Limit 1/2 Classic
     '27485559-e68e-4b3d-b5ed-4048b8e90973'::uuid, -- Omaha 8o Fixed Limit 2/5 Classic
     '0736e5db-79fe-48cf-a316-c887b5667634'::uuid, -- Omaha 8o Fixed Limit 5/10 Classic
     '6d1d8537-26c5-4f3f-9375-82e61c732221'::uuid, -- Pineapple 0.25/0.50 Classic
     'be58fe80-1744-44fa-92e8-dfe3c7c7ba55'::uuid, -- Pineapple 0.50/1 Classic
     '4ce1449e-4dc5-4d24-ab43-cc3154707c0e'::uuid, -- PLO5 0.25/0.50 Lightning Games
     'ccf9a4f4-9f61-47bd-8bb4-8730b17608bd'::uuid, -- PLO6 0.50/1.00 Lightning Games
     '1db812e6-159c-4fc0-9a0f-fa715210f4d1'::uuid, -- PLO8 0.25/0.50 Action
     '524be733-a1c9-4a80-adc0-8a5275a4da90'::uuid, -- Short Deck 0.25/0.50 Classic
     '59a58b1c-6881-416f-a122-4804db63b6dc'::uuid, -- SHORT_DECK 0.25/0.50 Madness
     'a7067b2e-50f9-47b4-975c-79468f907a65'::uuid, -- Short Deck 0.50/1 Classic
     'a80b38df-58ab-4192-b960-ddadc4ecd382'::uuid  -- SHORT_DECK 0.50/1.00 Madness
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.cash_game_human_days d
      WHERE d.game_id = cg.id AND d.human_tables > 0
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.table_seats ts
       JOIN public.tables tb ON tb.id = ts.table_id
      WHERE tb.cluster_id = cg.id AND ts.left_at IS NULL
   );

-- @probe-for: public.fn_cash_game_popularity_ranked
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_game_popularity_ranked();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_range
DO $probe$
BEGIN
  PERFORM * FROM public.fn_cash_hourly_table_range(clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_slot_plan
DO $probe$
DECLARE v_occupied bigint; v_counted bigint;
BEGIN
  SELECT count(*) INTO v_occupied FROM public.fn_cash_hourly_slot_plan() WHERE occupied;
  SELECT count(*) INTO v_counted FROM public.fn_cash_hourly_table_capacity_census() WHERE humans = 0;
  IF v_occupied IS DISTINCT FROM v_counted THEN
    RAISE EXCEPTION 'probe_slot_plan_misses_tables:%:%', v_occupied, v_counted;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_drain_candidate
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_drain_candidate();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_feeder_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_feeder_admissible(coalesce((SELECT cg.id FROM public.cash_games cg WHERE cg.enabled ORDER BY cg.id LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_commit_lightning
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_commit_lightning(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_open_table
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_open_table(gen_random_uuid(), 'feeder', NULL, 'live', NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN others THEN
  -- Non-existent game raises GAME_NOT_FOUND, proving body compiles and binds.
  IF SQLERRM <> 'probe-unwind' AND SQLERRM NOT LIKE 'GAME_NOT_FOUND:%' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_game_roster_track
DO $probe$
BEGIN
  IF to_regprocedure('public.fn_cash_game_roster_track()') IS NULL THEN
    RAISE EXCEPTION 'fn_cash_game_roster_track missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
