-- @live-proof: (SELECT position('generate_series(2, v_n + 2)' IN pg_get_functiondef('public.fn_cash_cluster_open_table(uuid,text,integer,text,uuid)'::regprocedure)) > 0 AND position('PARTITION BY cd.beats_worst, cd.host_id' IN pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure)) > 0 AND position('(SELECT o.n FROM owed o) > 0' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND position('COALESCE(p0.is_horse, false) = false' IN pg_get_functiondef('public.fn_cash_game_roster_track()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_hourly_slot_plan()', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()))
-- 20261203014500_cash_floor_round2_postinstall_hardening.sql
--
-- POST-INSTALL LINE-BY-LINE AUDIT HARDENING OF CASH FLOOR ROUND 2 (20261202174000).
--
-- Deep forensic audit of 20261202174000 against live production on 2026-12-02
-- identified four subtle edge-case gaps and hard-codes root-cause fixes for all
-- four before they can manifest under weekend peaks or multi-table churn:
--
-- 1. COLLISION-FREE LIGHTNING POOL TABLE NUMBERING (fn_cash_cluster_open_table).
--    20261202174000 named extra Lightning tables '<game> Table ' || (v_n + 1).
--    If Table 2 closed while Table 3 stayed open (v_n = 2), the next table would
--    open as a duplicate 'Table 3'. Now selects the lowest unused integer >= 2
--    across all non-closed, non-deleted tables in the cluster.
--
-- 2. OPENING-FEEDER 2ND-SEAT POPULARITY COUNT FOR HUMAN+HORSE AND MULTI-TABLE (fn_cash_game_roster_track).
--    In 20261202174000, a lone human sitting at an empty 'opening' table was
--    skipped so ghost taps do not inflate popularity. Two real follow-ups were
--    missed: (a) if a Horse joined that human as seat #2 to start the game,
--    NEW.user_id was a Horse so the trigger skipped cash_game_human_days
--    completely; (b) if Main 1 had already counted human_tables > 0 today and
--    Human 2 joined Human 1 on opening feeder T2, zz_note_human_seat_seen had
--    already stamped T2.last_human_seen_at = now() so the 2nd seat scored 0.
--    Now any 1 -> 2 transition on an 'opening' table where at least one of the
--    two seats is human counts 1, while lone taps, Horse-only tables, and 3rd+
--    seats still count 0.
--
-- 3. HOST-SCOPED TOP-3 SWAP ADMISSION (fn_cash_hourly_slot_plan).
--    Live audit spotted Poker Club 3f4fcf8f's empty 'Classic PLO6 0.50/1.00'
--    tables inside candidates_raw; partitioning cand_rank by (beats_worst, host_id)
--    prevents unrelated clubs from consuming Midway Union's top-3 swap slots.
--
-- 4. DEADLOCK-FREE FREE-SLOT DEEP-FEEDER YIELD (fn_cash_hourly_feeder_admissible).
--    People-only Midway Union games with 30-day visits (e.g. PLO5 2/5 Madness)
--    are never started by Horses; checking played_30d > 0 unconditionally on the
--    free-slot branch would permanently block 4th tables on weekend 54-table peaks
--    after all Horse-startable games already hold 3 tables. Scoping to the same
--    host and binding free-slot yield to owed.n > 0 or the 45 s post-pacing /
--    top-of-hour grace window stops cap-step-up stealing without ever deadlocking
--    on people-only games.
--
-- Functions only, zero DDL, zero hot-table locks, zero money moves. All four
-- predecessors are md5-pinned to 20261202174000 and fail closed on drift.
-- Native proof: scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_cluster_open_table(uuid,text,integer,text,uuid)', 'd86c3bcd941a6fa524ed0f5c02ac87fe'),
  ('fn_cash_game_roster_track()', 'f3f7c0d88e0cdb1d0497839ee0def860'),
  ('fn_cash_hourly_slot_plan()', '8f49491d59554c4162627c1138872b68'),
  ('fn_cash_hourly_feeder_admissible(uuid)', 'dc12a4a6b47139ef668c8ecbf5f72a37')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
   md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'cash_floor_r2_postinstall_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- 1. Collision-free lowest unused Table N numbering for Lightning pool rings.
DO $open_table$
DECLARE
  s text;
  anchor constant text := $a$    -- LIGHTNING POOL TABLES ARE NUMBERED PEER RINGS (20261202174000).
    WHEN g.cluster_mode = 'lightning' THEN left(g.name, 50) || ' Table ' || (v_n + 1)$a$;
  repl constant text := $r$    -- LIGHTNING POOL TABLES ARE NUMBERED PEER RINGS, COLLISION-FREE (20261203014500).
    WHEN g.cluster_mode = 'lightning' THEN left(g.name, 50) || ' Table ' || (
      SELECT min(gs) FROM generate_series(2, v_n + 2) gs
       WHERE NOT EXISTS (
         SELECT 1 FROM public.tables existing
          WHERE existing.cluster_id = p_game_id
            AND existing.lifecycle <> 'closed'
            AND coalesce(existing.is_deleted, false) = false
            AND existing.name = left(g.name, 50) || ' Table ' || gs
       )
    )$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_open_table(uuid,text,integer,text,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'lightning table naming anchor of fn_cash_cluster_open_table must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $open_table$;

-- 2. Exact 2nd-seat transition count on opening feeders (both Human+Horse and
-- Human+Human, even when another table of the same game already counted today).
DO $roster_track$
DECLARE
  s text;
  anchor constant text := $a$      IF EXISTS (SELECT 1 FROM public.profiles p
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
                now())$a$;
  repl constant text := $r$      IF (
           EXISTS (SELECT 1 FROM public.profiles p
                    WHERE p.id = NEW.user_id AND COALESCE(p.is_horse, false) = false)
           AND (
             EXISTS (SELECT 1 FROM public.tables t
                      WHERE t.id = NEW.table_id AND coalesce(t.lifecycle, 'live') <> 'opening')
             OR EXISTS (SELECT 1 FROM public.table_seats other
                         WHERE other.table_id = NEW.table_id
                           AND other.left_at IS NULL
                           AND other.id <> NEW.id)
           )
         )
         OR (
           EXISTS (SELECT 1 FROM public.tables t0
                    WHERE t0.id = NEW.table_id AND t0.lifecycle = 'opening')
           AND (SELECT count(*) FROM public.table_seats other0
                 WHERE other0.table_id = NEW.table_id
                   AND other0.left_at IS NULL
                   AND other0.id <> NEW.id) = 1
           AND EXISTS (SELECT 1 FROM public.table_seats other0
                         JOIN public.profiles p0 ON p0.id = other0.user_id
                        WHERE other0.table_id = NEW.table_id
                          AND other0.left_at IS NULL
                          AND other0.id <> NEW.id
                          AND COALESCE(p0.is_horse, false) = false)
         ) THEN
        SELECT t.last_human_seen_at INTO v_prev FROM public.tables t WHERE t.id = NEW.table_id;
        v_day := (now() AT TIME ZONE 'America/Chicago')::date;
        INSERT INTO public.cash_game_human_days AS d(game_id, day, human_tables, last_human_at)
        VALUES (v_game, v_day,
                CASE WHEN v_prev IS NULL
                       OR (v_prev AT TIME ZONE 'America/Chicago')::date < v_day
                       OR (
                         EXISTS (SELECT 1 FROM public.tables t0
                                  WHERE t0.id = NEW.table_id AND t0.lifecycle = 'opening')
                         AND (SELECT count(*) FROM public.table_seats other0
                               WHERE other0.table_id = NEW.table_id
                                 AND other0.left_at IS NULL
                                 AND other0.id <> NEW.id) = 1
                       )
                     THEN 1 ELSE 0 END,
                now())$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_game_roster_track()'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'opening feeder 2nd-seat anchor of fn_cash_game_roster_track must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $roster_track$;

-- 3. Host-scoped top-3 swap admission in fn_cash_hourly_slot_plan.
DO $slot_plan$
DECLARE
  s text;
  anchor_sel constant text := $a$ candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.is_opening, e.ordinal, e.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,$a$;
  repl_sel constant text := $r$ candidates_raw AS MATERIALIZED (
  SELECT e.table_id, e.game_id, e.host_id, e.is_opening, e.ordinal, e.ordinal > 3 AS deep,
         coalesce(p.human_tables_7d, 0)::bigint AS played,
         coalesce(p.human_tables_30d, 0)::bigint AS played_30d,
         coalesce(extract(epoch FROM p.last_human_at), 0)::numeric AS last_played
    FROM (SELECT tb.id AS table_id, tb.cluster_id AS game_id,
                 coalesce(cg.union_id, cg.club_id) AS host_id,
                 EXISTS (SELECT 1 FROM opening o WHERE o.id = tb.id) AS is_opening,$r$;
  anchor_part constant text := $a$           dense_rank() OVER (PARTITION BY cd.beats_worst
                              ORDER BY cd.deep, cd.played DESC, cd.played_30d DESC,$a$;
  repl_part constant text := $r$           dense_rank() OVER (PARTITION BY cd.beats_worst, cd.host_id
                              ORDER BY cd.deep, cd.played DESC, cd.played_30d DESC,$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure);
  IF (length(s) - length(replace(s, anchor_sel, ''))) / length(anchor_sel) <> 1 THEN
    RAISE EXCEPTION 'candidates_raw anchor of fn_cash_hourly_slot_plan must appear exactly once';
  END IF;
  s := replace(s, anchor_sel, repl_sel);
  IF (length(s) - length(replace(s, anchor_part, ''))) / length(anchor_part) <> 1 THEN
    RAISE EXCEPTION 'dense_rank partition anchor of fn_cash_hourly_slot_plan must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor_part, repl_part);
END $slot_plan$;

-- 4. Host-scoped, deadlock-free free-slot deep-feeder yield in fn_cash_hourly_feeder_admissible.
DO $feeder$
DECLARE
  s text;
  anchor constant text := $a$  deep_yields_to_first_three AS (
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
  )$a$;
  repl constant text := $r$  deep_yields_to_first_three AS (
    -- Same-host first-three-tables priority without people-only deadlock (20261203014500):
    -- on free slots, a 4th+ Horse-only feeder yields whenever the fleet lists an
    -- owed start or during the 45 s post-pacing / top-of-hour fleet grace window.
    SELECT (SELECT nt.ordinal > 3 FROM next_table nt)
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
  )$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'deep_yields_to_first_three anchor of fn_cash_hourly_feeder_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $feeder$;

-- @probe-for: public.fn_cash_cluster_open_table
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_open_table(gen_random_uuid(), 'feeder', NULL, 'live', NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN others THEN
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

-- @probe-for: public.fn_cash_hourly_feeder_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_feeder_admissible(coalesce((SELECT cg.id FROM public.cash_games cg WHERE cg.enabled ORDER BY cg.id LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
