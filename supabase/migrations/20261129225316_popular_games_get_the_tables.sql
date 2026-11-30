-- 20261129225316_popular_games_get_the_tables.sql
--
-- THE MOST PLAYED GAMES GET THE TABLES.
--
-- Dan, 2026-11-29 16:09 Chicago: "AND WHY ARE ALL THE GAMES LIMITED TO THE
-- TABLE LIMIT?! WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR THE POPULAR GAMES,
-- WITH WAITING LISTS?" and 16:12: "GAMES SHOULD BE CONSOLIDATED INTO SMALLER
-- GAMES WITH MORE PLAYER IN EACH GAME, RATHER THEN MORE GAME TYPES."
--
-- Measured at 16:42 Chicago: 20 counted tables against a cap of 20, every one
-- full, every one a DIFFERENT game. Four of those games no person has ever
-- played (Fixed Limit Holdem 0.25/0.50, Omaha 8o Fixed Limit 0.25/0.50,
-- Pineapple 0.50/1, Short Deck 0.50/1). PLO5 1/2 Madness, the most played game
-- on the platform (25 tables with a person on them in the last 7 days, on 8
-- different days), had no table at all. NLH 0.05/0.10 Classic, played by a
-- person four hours earlier, had one.
--
-- WHY IT BROKE. At a full cap three rules decided which tables run, and none
-- of them asked which games people play:
--   1. fn_cash_hourly_table_excess / _drain_candidate / _admissions kept the
--      OLDEST Horse-only tables and drained the newest (20261116153902).
--   2. fn_cash_hourly_feeder_admissible refused a game's second table while any
--      game the fleet listed as owed had none (20261124072701).
--   3. The fleet held every extra table while a game was owed a start
--      (HorseVarietyFirst, 2026-11-18 / 11-24), and 16 games were owed.
-- Together: one table per game, chosen by age, for ever.
--
-- THE RULE NOW. Every counted Horse-only table is ranked by how much people
-- play its game, and the cap keeps the best ranked:
--   - first a game's 1st, 2nd and 3rd tables, then any 4th or later table;
--   - within that, the game with more tables a person sat at in the last
--     7 Chicago days, then the game a person played most recently;
--   - then the game's own order (its 1st table before its 2nd), then age.
-- So the most played games run two or three tables before a game nobody plays
-- runs one. An empty table (a dormant game's Main 1, a Lightning pool's next
-- ring, a feeder) that ranks ABOVE the worst kept Horse-only table may take
-- the slot even at a full cap; the worst table then ranks past the cap, is
-- excess, and closes at its own hand boundary through fn_cash_hourly_table_close
-- (one at a time: no table may take a slot while the floor is over its cap,
-- and the floor clock still spaces every start). A table with a person on it,
-- or that a person left within its 30-60 minute wait (20261129220330), is
-- never ranked and never displaced. A person is never refused by any of this.
--
-- WHAT COUNTS AS PLAYED: public.cash_game_human_days, one row per game per
-- Chicago day, counting each table the first time a person sits at it that
-- day. fn_cash_game_roster_track (the seat trigger that already keeps each
-- game's roster) now also writes it, in a block of its own; backfilled here
-- from tables.last_human_seen_at for the last 30 days. Horses play every table
-- exactly as before (CLAUDE.md 10.5): this only decides which games' tables
-- the cap keeps, the same question it already answered by age.
--
-- THE SECOND TABLE OF A RUNNING GAME (fn_cash_hourly_feeder_admissible) takes
-- a slot by rank only while the fleet publishes `owed_starts_admitted_only` on
-- its heartbeat. An engine that predates it still holds every extra table for
-- its owed games, and a feeder it holds would open and be abandoned; until the
-- new engine runs, the feeder opener asks its old question. Starts and
-- Lightning rings take a slot by rank at once.
--
-- One shared plan, fn_cash_hourly_slot_plan(), computed once per question, is
-- read by admissions, admit, seat calls, excess, the drain and the feeder
-- opener, so all of them agree on the same order. Zero hot-table DDL: one new
-- table, functions only. Native proof:
-- scripts/ci/test-popular-games-get-the-tables-postgres.py.
-- Reserved by scripts/new-migration.mjs.
--
-- @live-proof: (SELECT count(*) > 0 FROM public.cash_game_human_days) AND (SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE occupied) = (SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census() WHERE humans = 0) AND (SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE occupied AND n > budget) <= greatest(0, (SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census()) - (SELECT table_cap FROM public.fn_cash_hourly_table_range())) AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_game_popularity()', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy())

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
 v record;
BEGIN
 FOR v IN SELECT * FROM (VALUES
   ('fn_cash_hourly_table_admissions()', '1f6ed0a48ab350ff978a5c327540ea91'),
   ('fn_cash_hourly_table_excess(uuid)', 'd6c576b3d316c3d03657171ec252b395'),
   ('fn_cash_hourly_table_drain_candidate()', '5d50c8e9bdafe53602f35bfbe0c310a2'),
   ('fn_cash_hourly_table_admit(uuid,uuid)', 'f24e8b677b9a1ba754a27f6cf8383fa8'),
   ('fn_cash_hourly_call_admissible(uuid,uuid)', '2dd9a74d6904abfa57ac200f91e683be'),
   ('fn_cash_hourly_feeder_admissible(uuid)', '29d7e134b069d4ae24de4718798c8862'),
   ('fn_cash_game_roster_track()', '1ce40780d8a8b510b88549de225a9b25')) AS x(sig, digest)
 LOOP
  IF to_regprocedure('public.' || v.sig) IS NULL OR
     md5(pg_get_functiondef(('public.' || v.sig)::regprocedure)) IS DISTINCT FROM v.digest THEN
   RAISE EXCEPTION 'popular_games_predecessor_changed:%', v.sig;
  END IF;
 END LOOP;
 IF to_regclass('public.cash_game_human_days') IS NOT NULL THEN
  RAISE EXCEPTION 'popular_games_predecessor_changed:cash_game_human_days';
 END IF;
END $preimage$;

-- ── WHAT COUNTS AS PLAYED ───────────────────────────────────────────────────
CREATE TABLE public.cash_game_human_days (
 game_id uuid NOT NULL,
 day date NOT NULL,
 human_tables integer NOT NULL DEFAULT 0 CHECK (human_tables >= 0),
 last_human_at timestamptz NOT NULL,
 PRIMARY KEY (game_id, day)
);
COMMENT ON TABLE public.cash_game_human_days IS
 'Per cash game and America/Chicago day: tables a person sat at that day (each table counted once a day) and the latest such seat. Written by fn_cash_game_roster_track; ranks which games the hourly cap keeps (20261129225316).';
ALTER TABLE public.cash_game_human_days ENABLE ROW LEVEL SECURITY;
-- Written by the seat trigger fn_cash_game_roster_track, which runs as the role
-- that seats the player (the engine's service_role, or a definer RPC's owner).
REVOKE ALL ON public.cash_game_human_days FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.cash_game_human_days TO service_role;

INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at)
SELECT t.cluster_id, (t.last_human_seen_at AT TIME ZONE 'America/Chicago')::date, count(*)::integer, max(t.last_human_seen_at)
  FROM public.tables t
 WHERE t.cluster_id IS NOT NULL AND t.tournament_id IS NULL
   AND t.last_human_seen_at > clock_timestamp() - interval '30 days'
 GROUP BY 1, 2;

CREATE OR REPLACE FUNCTION public.fn_cash_game_roster_track()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_game uuid;
  v_move uuid;
  v_prev timestamptz;
  v_day date;
BEGIN
  IF NEW.user_id IS NULL THEN RETURN NEW; END IF;
  SELECT cluster_id INTO v_game FROM public.tables WHERE id = NEW.table_id;
  IF v_game IS NULL THEN RETURN NEW; END IF;

  BEGIN
    IF NEW.left_at IS NULL THEN
      -- A live chair in the game. On the roster once, at the time of the
      -- first chair; a second chair (a move, mid-transaction) changes nothing.
      INSERT INTO public.cash_game_roster (game_id, user_id, joined_at)
      VALUES (v_game, NEW.user_id, coalesce(NEW.joined_at, now()))
      ON CONFLICT (game_id, user_id) WHERE left_at IS NULL DO NOTHING;
    ELSIF TG_OP = 'UPDATE' AND OLD.left_at IS NULL THEN
      -- The chair emptied. A move declares itself (app.cash_seat_move) and is
      -- not a leave; a player with another live chair in the game is still in
      -- the game. ANYTHING ELSE IS A LEAVE, whatever was planned for them.
      --
      -- A LEAVE CANCELS THE MOVE (2026-09-09). This used to wait while a move
      -- was pending, so the destination chair stayed reserved for a player who
      -- had gone, a swap partner was held for a side that would never come,
      -- and a rejoin inside that window kept the old roster row - the old list
      -- position and the old seat change. Dan: a player who leaves and joins
      -- the same game again goes to the BOTTOM of the list.
      IF current_setting('app.cash_seat_move', true) IS DISTINCT FROM 'on'
         AND NOT EXISTS (SELECT 1 FROM public.table_seats ts
                           JOIN public.tables t ON t.id = ts.table_id
                          WHERE ts.user_id = NEW.user_id AND ts.left_at IS NULL AND ts.id <> NEW.id
                            AND t.cluster_id = v_game AND t.lifecycle <> 'closed') THEN
        -- One pending move per player (cash_seat_moves_one_pending_per_player),
        -- so a scalar RETURNING is the whole set.
        v_move := NULL;
        UPDATE public.cash_seat_moves m
           SET state = 'cancelled', note = 'player_left_game'
         WHERE m.player_id = NEW.user_id AND m.game_id = v_game AND m.state = 'pending'
        RETURNING m.id INTO v_move;
        -- A swap partner is released at once: the held side is dealt back in
        -- at its next boundary and the tick puts its request back on the list.
        IF v_move IS NOT NULL THEN
          UPDATE public.cash_seat_moves p
             SET state = 'cancelled', note = 'swap_partner_gone'
           WHERE p.swap_move_id = v_move AND p.state = 'pending';
        END IF;
        UPDATE public.cash_game_roster SET left_at = now()
         WHERE game_id = v_game AND user_id = NEW.user_id AND left_at IS NULL;
        UPDATE public.cash_seat_change_requests
           SET status = 'cancelled', resolved_at = now(), note = 'left_game'
         WHERE game_id = v_game AND user_id = NEW.user_id AND status = 'requested';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_cash_game_roster_track: % (seat %, user %)', SQLERRM, NEW.id, NEW.user_id;
  END;
  -- A GAME REMEMBERS HOW MUCH PEOPLE PLAY IT (20261129225316). A person's
  -- chair at a table counts that table once per Chicago day in
  -- cash_game_human_days, which ranks the games the hourly cap keeps. Its own
  -- block, after the roster's: a failure here is a warning and never undoes
  -- the roster row. zz_note_human_seat_seen stamps tables.last_human_seen_at
  -- after this trigger, so v_prev is the touch before this one.
  IF NEW.left_at IS NULL THEN
    BEGIN
      IF EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = NEW.user_id AND COALESCE(p.is_horse, false) = false) THEN
        SELECT t.last_human_seen_at INTO v_prev FROM public.tables t WHERE t.id = NEW.table_id;
        v_day := (now() AT TIME ZONE 'America/Chicago')::date;
        INSERT INTO public.cash_game_human_days AS d(game_id, day, human_tables, last_human_at)
        VALUES (v_game, v_day,
                CASE WHEN v_prev IS NULL OR (v_prev AT TIME ZONE 'America/Chicago')::date < v_day THEN 1 ELSE 0 END,
                now())
        ON CONFLICT (game_id, day) DO UPDATE
          SET human_tables = d.human_tables + EXCLUDED.human_tables,
              last_human_at = greatest(d.last_human_at, EXCLUDED.last_human_at);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_cash_game_roster_track played-tables count: % (seat %, user %)', SQLERRM, NEW.id, NEW.user_id;
    END;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_game_popularity()
 RETURNS TABLE(game_id uuid, human_tables_7d bigint, last_human_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- Tables a person sat at in the last 7 Chicago days (today and the six
 -- before), and the latest time a person touched any of the game's tables.
 SELECT d.game_id,
        coalesce(sum(d.human_tables) FILTER (
          WHERE d.day > (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 7), 0)::bigint,
        max(d.last_human_at)
   FROM public.cash_game_human_days d
  GROUP BY d.game_id;
$function$;

-- ── ONE PLAN FOR EVERY DOOR ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_slot_plan()
 RETURNS TABLE(table_id uuid, game_id uuid, occupied boolean, n bigint, budget bigint, yields boolean,
               deep boolean, played bigint, last_played numeric, ordinal bigint)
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
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM live l LEFT JOIN pop p ON p.game_id = l.game_id
   WHERE l.humans = 0 AND EXISTS (SELECT 1 FROM counted k WHERE k.table_id = l.table_id)),
 numbered AS MATERIALIZED (
  SELECT r.*, row_number() OVER (ORDER BY r.deep, r.played DESC, r.last_played DESC, r.ordinal,
                                          r.opened_at NULLS LAST, r.table_id) AS n
    FROM ranked r),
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
        nb.deep, nb.played, nb.last_played, nb.ordinal
   FROM numbered nb CROSS JOIN room rm
 UNION ALL
 SELECT cd.table_id, cd.game_id, false, NULL::bigint, rm.budget,
        rm.occupied + rm.reserved - CASE WHEN cd.is_opening THEN 1 ELSE 0 END <= rm.cap
        AND EXISTS (SELECT 1 FROM numbered nb
                     WHERE ROW(nb.deep, -nb.played, -nb.last_played, nb.ordinal)
                         > ROW(cd.deep, -cd.played, -cd.last_played, cd.ordinal)),
        cd.deep, cd.played, cd.last_played, cd.ordinal
   FROM candidates cd CROSS JOIN room rm;
$function$;

-- ── THE DOORS READ THE PLAN ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_excess(p_table_id uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- The least played Horse-only tables past the cap's budget (20261129225316).
 SELECT EXISTS(SELECT 1 FROM public.fn_cash_hourly_slot_plan() p
                WHERE p.table_id = p_table_id AND p.occupied AND p.n > p.budget);
$function$;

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
 -- THE LEAST PLAYED TABLE GOES FIRST (20261129225316), not the newest.
 SELECT p.table_id INTO v_candidate
   FROM public.fn_cash_hourly_slot_plan() p
  WHERE p.occupied AND p.n > p.budget
  ORDER BY p.n DESC, p.table_id DESC
  LIMIT 1;
 RETURN v_candidate;
END;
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
 (NOT public.fn_cash_hourly_table_enabled() OR ((coalesce(f.humans,0)>0 OR CASE WHEN f.table_id IS NULL
  THEN b.occupied+b.reserved-CASE WHEN EXISTS(SELECT 1 FROM opening o WHERE o.id=t.id) THEN 1 ELSE 0 END<b.cap
       OR coalesce(pl.yields,false)
  ELSE coalesce(pl.n,0)<=b.retained END)
 AND (f.table_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing
  WHERE scope='floor' AND next_open_at>clock_timestamp()))
 AND (p.table_id IS NULL OR p.next_horse_at<=clock_timestamp()))),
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

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admit(p_table_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE t public.tables%ROWTYPE; n integer; cap integer; human boolean; empty boolean;
 funded_move boolean; releases_source boolean; neutral_swap boolean; policy_enabled boolean;
 called boolean; own_seating boolean; reserved integer:=0;
 now_at timestamptz:=clock_timestamp(); pace public.cash_hourly_table_starts%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.tables WHERE id=p_table_id;
 IF NOT FOUND OR t.tournament_id IS NOT NULL OR coalesce(t.is_spins,false) THEN RETURN; END IF;
 policy_enabled:=public.fn_cash_hourly_table_enabled();
 -- A first human seat and boundary close share this lock. Existing stack,
 -- settlement and departure updates bypass this function in the caller.
 SELECT * INTO t FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
 IF policy_enabled AND (t.status='closed' OR t.lifecycle='closed') THEN
  RAISE EXCEPTION 'cash_hourly_table_closed' USING ERRCODE='42501'; END IF;
 -- The original atomic swap temporarily clears BOTH old chairs first. Its
 -- reciprocal, ready, unexpired plans prove a headcount-neutral exchange;
 -- never mistake that temporary empty state for a newly started game.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.cash_seat_moves m JOIN public.cash_seat_moves partner
 ON partner.id=m.swap_move_id AND partner.swap_move_id=m.id
 WHERE m.player_id=p_user_id AND m.to_table_id=t.id AND m.game_id=t.cluster_id
 AND partner.game_id=m.game_id AND partner.from_table_id=m.to_table_id
 AND partner.to_table_id=m.from_table_id AND partner.player_id<>m.player_id
 AND m.state='pending' AND partner.state='pending'
 AND m.ready_at IS NOT NULL AND partner.ready_at IS NOT NULL
 AND m.expires_at>now_at AND partner.expires_at>now_at) INTO neutral_swap;
 IF neutral_swap THEN RETURN; END IF;
 SELECT NOT EXISTS(SELECT 1 FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)
 INTO empty;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN
  IF empty AND EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse IS FALSE) THEN
   INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,true)
   ON CONFLICT(table_id) DO UPDATE SET human_started=true;
  END IF;
  RETURN;
 END IF;
 IF empty THEN
  INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,false)
  ON CONFLICT(table_id) DO UPDATE SET human_started=false;
 END IF;
 -- Origin follows actual first seating across cold starts/older rollbacks;
 -- capacity and arrival restrictions still remain inactive for that leader.
 IF NOT policy_enabled THEN RETURN; END IF;
 SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true) INTO human;
 -- One-way funded moves into established games keep their ordinary behavior.
 -- An assembling game still admits one arrival per window, whoever funds it.
 -- The original one-way executor inserts before releasing its source chair.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id
 AND src.cluster_id=t.cluster_id AND src.tournament_id IS NULL AND NOT coalesce(src.is_spins,false))
 INTO funded_move;
 IF funded_move AND NOT empty
 AND NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_starts WHERE table_id=t.id)
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=t.id AND s.left_at IS NULL AND p.is_horse) THEN RETURN; END IF;
 SELECT coalesce(funded_move,false) AND EXISTS(
 SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id AND src.cluster_id=t.cluster_id
 AND NOT EXISTS(SELECT 1 FROM public.table_seats other WHERE other.table_id=src.id
 AND other.left_at IS NULL AND other.id<>s.id)) INTO releases_source;
 -- THE GAME'S OWN SEATING IS NOT PACED (20261123013241). A name the list called
 -- to THIS table (a live hold fn_offer_open_seat wrote) and a sanctioned move
 -- inside the game (must-move, a feeder start's bump, a break) are the game's
 -- own seating, already spaced by the game itself: one name per table at a
 -- time, a move at a hand boundary. The 2-4 minute arrival and start clocks
 -- space the fleet's own unsolicited purchases; refusing a called name lapsed
 -- its sixty-second hold and took it off the list, and refusing a bump
 -- abandoned the feeder. The table cap still applies to both.
 SELECT EXISTS(SELECT 1 FROM public.table_waitlist h WHERE h.table_id=p_table_id AND h.user_id=p_user_id
 AND h.status='notified' AND coalesce(h.hold_expires_at,h.notified_at+interval '60 seconds')>now_at) INTO called;
 own_seating:=coalesce(funded_move,false) OR called;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 IF NOT human THEN
  SELECT table_cap INTO STRICT cap FROM public.fn_cash_hourly_table_range();
  SELECT count(*) INTO n FROM public.fn_cash_hourly_table_capacity_census();
  -- AN OPENING FEEDER HOLDS ITS SLOT (20261123013241). The opener admitted it on
  -- the census plus every empty opening feeder (fn_cash_hourly_feeder_admissible);
  -- a new start counts the same reservations, other than its own table, so an
  -- unrelated start cannot take the slot before the feeder's first player sits.
  IF empty THEN
   SELECT count(*) INTO reserved FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)
      AND tb.id<>p_table_id;
  END IF;
  IF (empty AND n+reserved-CASE WHEN releases_source THEN 1 ELSE 0 END>=cap) THEN
   -- A MORE PLAYED GAME TAKES THE SLOT OF A LESS PLAYED ONE (20261129225316):
   -- the worst kept Horse-only table then ranks past the cap and closes at its
   -- own hand boundary.
   IF NOT coalesce((SELECT pl.yields FROM public.fn_cash_hourly_slot_plan() pl
                     WHERE pl.table_id=p_table_id AND NOT pl.occupied), false) THEN
    RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  ELSIF NOT empty AND public.fn_cash_hourly_table_excess(p_table_id) THEN
   RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  IF empty THEN
   -- A feeder the opener admitted starts with its first called name or bump;
   -- that start still restarts the floor clock for every other start.
   IF NOT (own_seating AND t.cluster_id IS NOT NULL AND t.role='feeder')
      AND EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_open_at>now_at) THEN
    RAISE EXCEPTION 'cash_hourly_table_start_paced' USING ERRCODE='42501'; END IF;
   UPDATE public.cash_hourly_table_pacing SET next_open_at=greatest(next_open_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE scope='floor';
  END IF;
 END IF;
 -- Every NEW game builds its Horse seats individually over 2-4 minute gaps.
 -- A human who starts an empty table grants only THAT table the cap exception.
 -- Once established, ordinary replenishment keeps its existing behavior.
 IF empty OR NOT EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
                        WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse) THEN
  INSERT INTO public.cash_hourly_table_starts(table_id,started_at,next_horse_at)
  VALUES(p_table_id,now_at,'-infinity') ON CONFLICT(table_id) DO NOTHING;
 END IF;
 SELECT * INTO pace FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
 IF FOUND THEN
  IF pace.next_horse_at>now_at AND NOT own_seating THEN
   RAISE EXCEPTION 'cash_hourly_horse_arrival_paced' USING ERRCODE='42501'; END IF;
  IF (SELECT count(*) FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)+1>=t.max_players THEN
   DELETE FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
  ELSE
   UPDATE public.cash_hourly_table_starts SET next_horse_at=greatest(next_horse_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE table_id=p_table_id;
  END IF;
 END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_call_admissible(p_table_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- WOULD THE ADMISSION SEAT THIS PLAYER IF THE LIST CALLED THEM HERE NOW?
 -- fn_cash_hourly_table_admit's own branches, in its order, for a called name:
 -- no clock refuses one (THE GAME'S OWN SEATING IS NOT PACED), so only the
 -- table cap can. fn_offer_open_seat asks this before it holds a chair, and
 -- the native proof holds the two to the same answer at every kind of table.
 -- An empty table that outranks the worst kept one takes its slot as the
 -- admission does (20261129225316).
 WITH t AS (SELECT * FROM public.tables WHERE id=p_table_id)
 SELECT CASE
  WHEN NOT EXISTS(SELECT 1 FROM t) THEN true
  WHEN (SELECT tournament_id IS NOT NULL OR coalesce(is_spins,false) FROM t) THEN true
  WHEN NOT public.fn_cash_hourly_table_enabled() THEN true
  WHEN (SELECT status='closed' OR lifecycle='closed' FROM t) THEN false
  WHEN NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN true
  WHEN EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
   WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true) THEN true
  WHEN EXISTS(SELECT 1 FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)
   THEN NOT public.fn_cash_hourly_table_excess(p_table_id)
  ELSE ((SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census())
     + (SELECT count(*) FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)
      AND tb.id<>p_table_id)
     < (SELECT r.table_cap FROM public.fn_cash_hourly_table_range() r)
     OR coalesce((SELECT pl.yields FROM public.fn_cash_hourly_slot_plan() pl
                   WHERE pl.table_id=p_table_id AND NOT pl.occupied), false))
   AND ((SELECT cluster_id IS NOT NULL AND role='feeder' FROM t)
        OR NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_open_at>clock_timestamp()))
 END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- THE SAME QUESTION AS THE ADMISSION (fn_cash_hourly_table_admissions, the
  -- f.table_id IS NULL branch), plus empty active 'opening' cash feeders so
  -- concurrent cluster ticks cannot open more feeders than remaining hourly
  -- cap slots. A person on the line is never gated by the hourly policy.
  --
  -- AN OWED MAIN STARTS BEFORE AN EXTRA TABLE (20261124072701). Every game
  -- that calls this already holds a table; its feeder is an EXTRA table. It
  -- opens only if every owed start still fits under the cap after it: a game
  -- the fleet's newest heartbeat (90 s at most) lists as owed a start
  -- (HorseVarietyFirst), other than this one, enabled, and still with no
  -- occupied table. No fresh heartbeat, no owed start: the question is the
  -- one it was before.
  --
  -- THE MOST PLAYED GAMES GET THE TABLES (20261129225316). At a full cap the
  -- game's next table also opens when it outranks the worst kept Horse-only
  -- table (fn_cash_hourly_slot_plan's order), which then closes at its own
  -- hand boundary. Only while the fleet's fresh heartbeat says it lists as
  -- owed only the starts the cap admits (`owed_starts_admitted_only`): an
  -- engine that predates that still holds every extra table for its owed
  -- games, and a feeder it held would open and be abandoned.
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
  )
  SELECT NOT public.fn_cash_hourly_table_enabled()
      OR (
        (SELECT rm.used FROM room rm) + (SELECT o.n FROM owed o) < (SELECT rm.cap FROM room rm)
        AND NOT (SELECT rm.paced FROM room rm)
      )
      OR (
        coalesce((SELECT b.ranked_engine FROM beat b), false)
        AND NOT (SELECT rm.paced FROM room rm)
        AND (SELECT rm.used <= rm.cap FROM room rm)
        AND EXISTS (
          WITH plan AS MATERIALIZED (SELECT * FROM public.fn_cash_hourly_slot_plan()),
          next_table AS (
            SELECT (SELECT count(*) FROM public.fn_cash_hourly_table_census() c
                      JOIN public.tables tb ON tb.id = c.table_id WHERE tb.cluster_id = p_game)
                   + (SELECT count(*) FROM opening o WHERE o.cluster_id = p_game) + 1 AS ordinal,
                   coalesce((SELECT pp.human_tables_7d FROM public.fn_cash_game_popularity() pp
                              WHERE pp.game_id = p_game), 0)::bigint AS played,
                   coalesce((SELECT extract(epoch FROM pp.last_human_at) FROM public.fn_cash_game_popularity() pp
                              WHERE pp.game_id = p_game), 0)::numeric AS last_played)
          SELECT 1 FROM plan pl, next_table nt
           WHERE pl.occupied
             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)
               > ROW(nt.ordinal > 3, -nt.played, -nt.last_played, nt.ordinal))
      )
      OR EXISTS (SELECT 1 FROM public.cash_game_waitlist w
                   JOIN public.profiles pr ON pr.id = w.user_id
                  WHERE w.game_id = p_game AND w.status IN ('waiting', 'notified')
                    AND NOT coalesce(pr.is_horse, false));
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_game_popularity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_excess(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_drain_candidate() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admit(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_call_admissible(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_game_popularity() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_slot_plan() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_excess(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_drain_candidate() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admit(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_call_admissible(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_feeder_admissible(uuid) TO service_role;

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

-- @probe-for: public.fn_cash_hourly_table_admissions
DO $probe$
DECLARE v_rows bigint;
BEGIN
 SELECT count(*) INTO v_rows FROM public.fn_cash_hourly_table_admissions();
 PERFORM public.fn_cash_hourly_table_drain_candidate();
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

-- @probe-for: public.fn_cash_hourly_table_admit
DO $probe$
BEGIN
 -- A table that does not exist returns before any write; the body compiles and
 -- runs. The native proof drives every changed branch.
 PERFORM public.fn_cash_hourly_table_admit(gen_random_uuid(), gen_random_uuid());
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
