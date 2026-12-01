-- @live-proof: (SELECT public.fn_cash_hourly_table_settle() = interval '30 minutes' AND (SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE occupied AND settled IS NULL) = 0 AND NOT EXISTS (SELECT 1 FROM public.fn_cash_hourly_slot_plan() c WHERE NOT c.occupied AND c.yields AND NOT (SELECT w.settled FROM public.fn_cash_hourly_slot_plan() w WHERE w.occupied ORDER BY w.n DESC LIMIT 1)) AND position('AND pl.n = (SELECT max(p2.n) FROM plan p2 WHERE p2.occupied) AND pl.settled' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND md5(pg_get_functiondef('public.fn_cash_hourly_table_excess(uuid)'::regprocedure)) = '023a6685200f031bae553aa3945ecbe5' AND md5(pg_get_functiondef('public.fn_cash_hourly_table_drain_candidate()'::regprocedure)) = 'ee25291e8e33a43302108b60a9473dd7' AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()))
-- 20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES.
--
-- Dan, 2026-11-29: "WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR THE POPULAR
-- GAMES, WITH WAITING LISTS?" and "GAMES SHOULD BE CONSOLIDATED INTO SMALLER
-- GAMES WITH MORE PLAYER IN EACH GAME". 2026-12-01 09:19 Chicago: build the
-- churn fixes (a new table that vanishes minutes later; a low-ranked game that
-- starts and is drained within minutes).
--
-- WHAT PRODUCTION SHOWED (read 2026-12-01 15:00-15:20 UTC):
--   * 129 hourly-cap closures in 24 hours; 30 closed a table under 15 minutes
--     old, 40 under 30 minutes. 28 of the 30 were a popular game's new feeder
--     (PLO6 0.10/0.25, PLO4 0.25/0.50, PLO5 1/2 Madness, NLH 0.05/0.10 ...),
--     closed 4 to 8 minutes after it opened, with the hour's cap unchanged.
--   * 25 of the 30 had another table open during their short life. Example:
--     at 18:07:02 Chicago PLO6 0.10/0.25 (15 tables played by people in 7
--     days) and NLH 0.05/0.10 (22) each opened a feeder. Both seated; the floor
--     was one over; PLO6's 5-minute-old feeder ranked worst and was closed at
--     18:12:27 with its Horses cashed out.
--   * NLH 0.50/1.00 Lightning filled to five, switched to Lightning at 19:20
--     and its only table was drained at 19:22.
--
-- WHY IT BROKE. 20261129225316 lets an empty table that outranks the worst kept
-- Horse-only table take a slot at a full cap; the worst table then ranks past
-- the cap and closes. It never asked how long that worst table had run, so the
-- victim of an arrival was often a table that had itself arrived minutes
-- earlier: feeders ping-ponged between the popular games, and a low-ranked
-- game's start was closed as soon as anything arrived.
--
-- THE RULE NOW, at the one place an arrival displaces a running table:
--   * A Horse-only table is SETTLED once it has run 30 minutes
--     (fn_cash_hourly_table_settle(), the one place the number lives).
--   * An empty table takes a slot by rank (fn_cash_hourly_slot_plan's yields)
--     only when the table it would push past the cap, the WORST ranked kept
--     table, is settled. fn_cash_hourly_feeder_admissible's ranked branch asks
--     the same question.
--   * Nothing else changes. The drain still takes the worst ranked table
--     (fn_cash_hourly_table_excess and fn_cash_hourly_table_drain_candidate are
--     untouched), so when the floor goes over for any other reason (the hour's
--     cap steps down, a person's table returns to the Horses) the most played
--     games still keep their tables first; the rank is unchanged; a person is
--     never gated.
-- A rejected design, for the record: draining settled tables before young ones
-- would protect a young table of a game nobody plays over a settled table of
-- the most played game at an hour's cap step, inverting the rank Dan set.
--
-- Functions only, no table DDL, no hot-table lock, no money moves. Both
-- predecessors are md5-pinned and fail closed if they drifted. Native proof:
-- scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_hourly_slot_plan()', 'dcc271d32835a0913b73544c4e0fb894'),
  ('fn_cash_hourly_feeder_admissible(uuid)', '99ce08fdbb49ef18354af4eee02e5307')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
     md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'slot_settle_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- THE ONE PLACE THE NUMBER LIVES.
CREATE FUNCTION public.fn_cash_hourly_table_settle()
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 -- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918).
 SELECT interval '30 minutes';
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_settle() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_settle() TO service_role;

-- The plan gains one column (settled), so it is dropped and recreated (no
-- object depends on it: pg_depend read 2026-12-01). Every other column keeps
-- its name, type, position and meaning.
DROP FUNCTION public.fn_cash_hourly_slot_plan();

CREATE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean, deep boolean, played bigint, last_played numeric, ordinal bigint, settled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316). One row per counted
 -- Horse-only table (occupied: its rank n against the cap's budget) and one per
 -- empty cluster table that could start (yields: it ranks above the worst kept
 -- Horse-only table while the floor is not over its cap). The order: a game's
 -- first three tables before any fourth, then the game with more tables a
 -- person sat at in 7 days, then the game a person played last, then the
 -- game's own order, then age.
 --
 -- A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918): a kept table
 -- is settled once it has run fn_cash_hourly_table_settle(), and an empty table
 -- yields only when the worst kept table, the one it would push past the cap,
 -- is settled.
 WITH census AS MATERIALIZED (
  SELECT c.table_id, c.humans, c.opened_at FROM public.fn_cash_hourly_table_census() c),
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
 pop AS MATERIALIZED (SELECT * FROM public.fn_cash_game_popularity()),
 room AS MATERIALIZED (
  SELECT r.table_cap AS cap,
         (SELECT count(*) FROM counted) AS occupied,
         (SELECT count(*) FROM opening) AS reserved,
         greatest(0, r.table_cap - (SELECT count(*) FROM counted WHERE humans > 0))::bigint AS budget
    FROM public.fn_cash_hourly_table_range() r),
 live AS MATERIALIZED (
  SELECT c.table_id, t.cluster_id AS game_id, c.humans, c.opened_at,
         row_number() OVER (PARTITION BY coalesce(t.cluster_id, c.table_id)
                            ORDER BY (c.humans > 0) DESC, c.opened_at NULLS LAST, c.table_id) AS ordinal
    FROM census c JOIN public.tables t ON t.id = c.table_id),
 ranked AS MATERIALIZED (
  SELECT l.table_id, l.game_id, l.ordinal, l.opened_at,
         l.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played,
         coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, row_number() OVER (ORDER BY r.deep, r.played DESC, r.last_played DESC, r.ordinal,
                                          r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
 worst AS MATERIALIZED (
  SELECT nb.* FROM numbered nb ORDER BY nb.n DESC LIMIT 1),
 candidates AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.is_opening, e.ordinal, e.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,
                 (SELECT count(*) FROM live l WHERE l.game_id = tb.cluster_id)
                 + (SELECT count(*) FROM opening o WHERE o.cluster_id = tb.cluster_id AND o.id <> tb.id)
                 + 1 AS ordinal
            FROM public.tables tb
           WHERE tb.cluster_id IS NOT NULL AND tb.tournament_id IS NULL
             AND NOT coalesce(tb.is_spins, false) AND NOT coalesce(tb.is_template, false)
             AND NOT coalesce(tb.is_deleted, false) AND tb.status IN ('waiting', 'running')
             AND coalesce(tb.lifecycle, '') NOT IN ('closed', 'breaking')
             AND NOT EXISTS (SELECT 1 FROM census c WHERE c.table_id = tb.id)) e
    LEFT JOIN pop p ON p.game_id = e.game_id)
 SELECT nb.table_id, nb.game_id, true, nb.n, rm.budget, false,
        nb.deep, nb.played, nb.last_played, nb.ordinal, nb.settled
   FROM numbered nb CROSS JOIN room rm
 UNION ALL
 SELECT cd.table_id, cd.game_id, false, NULL::bigint, rm.budget,
        rm.occupied + rm.reserved - CASE WHEN cd.is_opening THEN 1 ELSE 0 END <= rm.cap
        AND EXISTS (SELECT 1 FROM worst wt
                     WHERE wt.settled
                       AND ROW(wt.deep, -wt.played, -wt.last_played, wt.ordinal)
                         > ROW(cd.deep, -cd.played, -cd.last_played, cd.ordinal)),
        cd.deep, cd.played, cd.last_played, cd.ordinal, NULL::boolean
   FROM candidates cd CROSS JOIN room rm;
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;

-- The feeder opener's ranked branch asks the plan's question: it outranks the
-- worst kept table, and that table is settled. Replaced byte for byte, once.
DO $feeder$
DECLARE
  s text;
  anchor constant text := $a$           WHERE pl.occupied
             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)$a$;
  repl constant text := $r$           WHERE pl.occupied
             AND pl.n = (SELECT max(p2.n) FROM plan p2 WHERE p2.occupied) AND pl.settled
             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the ranked branch of fn_cash_hourly_feeder_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $feeder$;

-- @probe-for: public.fn_cash_hourly_slot_plan
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_cash_hourly_slot_plan();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_settle
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_settle();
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

COMMIT;
