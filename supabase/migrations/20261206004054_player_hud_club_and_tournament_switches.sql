-- 20261206004054_player_hud_club_and_tournament_switches.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-06 00:40:54 UTC.
--
-- THE SMARTER HUD: WHOLE-CLUB, TOURNAMENT, SCHEDULE AND LINEAGE SWITCHES (2026-12-06, lane HUD-OPS).
--
-- WHAT WAS MISSING:
-- Migration 20261203195942_player_hud_format_and_versus_profiles.sql added
-- public.player_hud_table_switches, fn_player_hud_set_table_switch(uuid, boolean),
-- fn_player_hud_get_table_switch(uuid) and fn_player_hud_table_switch_read(uuid),
-- accepting only cash_games.id and tables.id.
--   1. Club owners, co-owners and admins (including union-affiliated clubs where
--      fn_can_create_games delegates table creation to union operators) needed
--      authority over their own club's whole-club HUD switch via fn_club_is_staff.
--   2. Recurring tournament schedules (public.tournament_schedules.id), auto-restarted
--      tournaments (tournaments.restart_source_id), multi-day/flight children
--      (tournaments.parent_tournament_id) and heads-up rematches
--      (ca_heads_up_rematches.source_tournament_id) needed full lineage inheritance
--      so turning HUD off on a schedule or parent tournament governs every spawned
--      tournament and table automatically.
--   3. Individual game dialogs needed club_hud_off in fn_player_hud_get_table_switch
--      so operators see when a whole-club switch overrides an individual game.
--
-- WHAT THIS CHANGES:
-- Replaces the three existing functions in place (identical parameter signatures
-- and grants; zero DDL on tables, zero foreign keys, zero new columns, single
-- transaction) and performs a bounded one-time PK backfill of any existing
-- tournament table switch rows onto their parent tournament_id.
--
-- @live-proof: (to_regprocedure('public.fn_player_hud_set_table_switch(uuid,boolean)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_get_table_switch(uuid)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_table_switch_read(uuid)') IS NOT NULL AND strpos(pg_get_functiondef('public.fn_player_hud_set_table_switch(uuid,boolean)'::regprocedure), 'fn_club_is_staff') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_set_table_switch(uuid,boolean)'::regprocedure), 'tournament_schedules') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_get_table_switch(uuid)'::regprocedure), 'club_hud_off') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_table_switch_read(uuid)'::regprocedure), 'restart_source_id') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_table_switch_read(uuid)'::regprocedure), 'ca_heads_up_rematches') > 0 AND strpos(pg_get_functiondef('public.fn_player_hud_table_switch_read(uuid)'::regprocedure), 'bool_or(s.hud_off)') > 0 AND has_function_privilege('authenticated', 'public.fn_player_hud_set_table_switch(uuid,boolean)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_player_hud_get_table_switch(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_player_hud_table_switch_read(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_player_hud_set_table_switch(uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_player_hud_table_switch_read(uuid)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Bounded PK-driven backfill: copy any existing per-table tournament switch onto tournaments.id.
WITH existing_switches AS (
  SELECT s.game_key, s.hud_off, s.set_by, s.set_at
    FROM public.player_hud_table_switches s
   ORDER BY s.game_key
   LIMIT 500
),
tournament_rows AS (
  SELECT t.tournament_id AS game_key,
         bool_or(es.hud_off) AS hud_off,
         (array_agg(es.set_by ORDER BY es.set_at DESC))[1] AS set_by,
         max(es.set_at) AS set_at
    FROM existing_switches es
    JOIN public.tables t ON t.id = es.game_key
   WHERE t.tournament_id IS NOT NULL
   GROUP BY t.tournament_id
)
INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_by, set_at)
SELECT tr.game_key, tr.hud_off, tr.set_by, tr.set_at
  FROM tournament_rows tr
ON CONFLICT (game_key) DO UPDATE
  SET hud_off = public.player_hud_table_switches.hud_off OR EXCLUDED.hud_off,
      set_by  = coalesce(EXCLUDED.set_by, public.player_hud_table_switches.set_by),
      set_at  = greatest(public.player_hud_table_switches.set_at, EXCLUDED.set_at);

CREATE OR REPLACE FUNCTION public.fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_key uuid;
  v_is_club_key boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL OR p_hud_off IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;

  SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
  IF FOUND THEN
    v_key := p_key;
    v_is_club_key := true;
  ELSE
    SELECT tr.club_id INTO v_club FROM public.tournaments tr WHERE tr.id = p_key;
    IF FOUND THEN
      v_key := p_key;
    ELSE
      SELECT ts.club_id INTO v_club FROM public.tournament_schedules ts WHERE ts.id = p_key;
      IF FOUND THEN
        v_key := p_key;
      ELSE
        SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
        IF FOUND THEN
          v_key := p_key;
        ELSE
          SELECT t.club_id, t.cluster_id, t.tournament_id
            INTO v_club, v_cluster, v_tourn
            FROM public.tables t
           WHERE t.id = p_key;
          IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
          v_key := coalesce(v_cluster, v_tourn, p_key);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_club IS NULL OR NOT (
    CASE
      WHEN v_is_club_key THEN
        coalesce(public.fn_club_is_staff(v_club, v_uid), false)
        OR coalesce(public.fn_can_create_games(v_club, v_uid), false)
      ELSE
        coalesce(public.fn_can_create_games(v_club, v_uid), false)
    END
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  INSERT INTO public.player_hud_table_switches AS s (game_key, hud_off, set_by, set_at)
  VALUES (v_key, p_hud_off, v_uid, now())
  ON CONFLICT (game_key) DO UPDATE
    SET hud_off = EXCLUDED.hud_off,
        set_by = EXCLUDED.set_by,
        set_at = now();

  RETURN jsonb_build_object('ok', true, 'key', v_key, 'hud_off', p_hud_off);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_get_table_switch(p_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_key uuid;
  v_is_club_key boolean := false;
  v_off boolean;
  v_club_off boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request'); END IF;

  SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
  IF FOUND THEN
    v_key := p_key;
    v_is_club_key := true;
  ELSE
    SELECT tr.club_id INTO v_club FROM public.tournaments tr WHERE tr.id = p_key;
    IF FOUND THEN
      v_key := p_key;
    ELSE
      SELECT ts.club_id INTO v_club FROM public.tournament_schedules ts WHERE ts.id = p_key;
      IF FOUND THEN
        v_key := p_key;
      ELSE
        SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
        IF FOUND THEN
          v_key := p_key;
        ELSE
          SELECT t.club_id, t.cluster_id, t.tournament_id
            INTO v_club, v_cluster, v_tourn
            FROM public.tables t
           WHERE t.id = p_key;
          IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
          v_key := coalesce(v_cluster, v_tourn, p_key);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_club IS NULL OR NOT (
    CASE
      WHEN v_is_club_key THEN
        coalesce(public.fn_club_is_staff(v_club, v_uid), false)
        OR coalesce(public.fn_can_create_games(v_club, v_uid), false)
      ELSE
        coalesce(public.fn_can_create_games(v_club, v_uid), false)
    END
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  SELECT s.hud_off INTO v_off FROM public.player_hud_table_switches s WHERE s.game_key = v_key;
  IF v_club IS NOT NULL AND v_key IS DISTINCT FROM v_club THEN
    SELECT s.hud_off INTO v_club_off FROM public.player_hud_table_switches s WHERE s.game_key = v_club;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'key', v_key,
    'hud_off', coalesce(v_off, false),
    'club_hud_off', coalesce(v_club_off, false)
  );
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_table_switch_read(p_key uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_club uuid;
  v_cluster uuid;
  v_tourn uuid;
  v_sched uuid;
  v_restart uuid;
  v_parent uuid;
  v_rematch_src uuid;
  v_keys uuid[];
  v_cursor uuid;
  v_next uuid;
  v_hop integer;
  v_hop_sched uuid;
  v_hop_restart uuid;
  v_hop_parent uuid;
  v_hop_club uuid;
  v_hop_rematch uuid;
  v_any_off boolean;
  v_any_on boolean;
BEGIN
  IF p_key IS NULL THEN RETURN NULL; END IF;

  SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
  IF NOT FOUND THEN
    SELECT tr.club_id, tr.id, tr.schedule_id, tr.restart_source_id, tr.parent_tournament_id
      INTO v_club, v_tourn, v_sched, v_restart, v_parent
      FROM public.tournaments tr
     WHERE tr.id = p_key;
    IF NOT FOUND THEN
      SELECT t.club_id, t.cluster_id, t.tournament_id
        INTO v_club, v_cluster, v_tourn
        FROM public.tables t
       WHERE t.id = p_key;
      IF FOUND THEN
        IF v_tourn IS NOT NULL THEN
          SELECT coalesce(v_club, tr.club_id), tr.schedule_id, tr.restart_source_id, tr.parent_tournament_id
            INTO v_club, v_sched, v_restart, v_parent
            FROM public.tournaments tr
           WHERE tr.id = v_tourn;
        END IF;
      ELSE
        SELECT ts.club_id INTO v_club FROM public.tournament_schedules ts WHERE ts.id = p_key;
        IF NOT FOUND THEN
          SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_key;
        END IF;
      END IF;
    END IF;
  END IF;

  SELECT r.source_tournament_id
    INTO v_rematch_src
    FROM public.ca_heads_up_rematches r
   WHERE r.target_tournament_id = coalesce(v_tourn, p_key)
   LIMIT 1;

  v_keys := array_remove(
    ARRAY[p_key, v_cluster, v_tourn, v_sched, v_restart, v_parent, v_rematch_src, v_club],
    NULL
  );

  v_cursor := coalesce(v_restart, v_parent, v_rematch_src);
  FOR v_hop IN 1..8 LOOP
    EXIT WHEN v_cursor IS NULL;
    v_hop_sched := NULL;
    v_hop_restart := NULL;
    v_hop_parent := NULL;
    v_hop_club := NULL;
    v_hop_rematch := NULL;

    SELECT tr.schedule_id, tr.restart_source_id, tr.parent_tournament_id, tr.club_id
      INTO v_hop_sched, v_hop_restart, v_hop_parent, v_hop_club
      FROM public.tournaments tr
     WHERE tr.id = v_cursor;

    SELECT r.source_tournament_id
      INTO v_hop_rematch
      FROM public.ca_heads_up_rematches r
     WHERE r.target_tournament_id = v_cursor
     LIMIT 1;

    IF v_hop_sched IS NOT NULL AND NOT (v_hop_sched = ANY(v_keys)) THEN
      v_keys := array_append(v_keys, v_hop_sched);
    END IF;
    IF v_hop_club IS NOT NULL AND NOT (v_hop_club = ANY(v_keys)) THEN
      v_keys := array_append(v_keys, v_hop_club);
    END IF;

    v_next := NULL;
    IF v_hop_restart IS NOT NULL AND NOT (v_hop_restart = ANY(v_keys)) THEN
      v_keys := array_append(v_keys, v_hop_restart);
      v_next := v_hop_restart;
    END IF;
    IF v_hop_parent IS NOT NULL AND NOT (v_hop_parent = ANY(v_keys)) THEN
      v_keys := array_append(v_keys, v_hop_parent);
      v_next := coalesce(v_next, v_hop_parent);
    END IF;
    IF v_hop_rematch IS NOT NULL AND NOT (v_hop_rematch = ANY(v_keys)) THEN
      v_keys := array_append(v_keys, v_hop_rematch);
      v_next := coalesce(v_next, v_hop_rematch);
    END IF;
    v_cursor := v_next;
  END LOOP;

  SELECT bool_or(s.hud_off), bool_or(NOT s.hud_off)
    INTO v_any_off, v_any_on
    FROM public.player_hud_table_switches s
   WHERE s.game_key = ANY (v_keys);

  IF v_any_off IS TRUE THEN
    RETURN true;
  ELSIF v_any_on IS TRUE THEN
    RETURN false;
  ELSE
    RETURN NULL;
  END IF;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid),
  public.fn_player_hud_table_switch_read(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_table_switch_read(uuid) TO service_role;

-- @probe-for: public.fn_player_hud_set_table_switch
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_game uuid;
  v_tourn uuid;
  v_sched uuid;
  v_r jsonb;
BEGIN
  IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud switch probe: set accepted unauthenticated caller';
  END IF;

  -- Prefer a union-affiliated club if present so fn_club_is_staff club-switch authorization is exercised directly.
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM (
      SELECT x.id, x.owner_id, x.union_id
        FROM public.clubs x
       WHERE x.owner_id IS NOT NULL
       ORDER BY (x.union_id IS NOT NULL) DESC, x.id
       LIMIT 20
    ) c
   LIMIT 1;

  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud switch probe: unknown key was not refused';
    END IF;

    v_r := public.fn_player_hud_set_table_switch(v_club, true);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR (v_r->>'key')::uuid IS DISTINCT FROM v_club
       OR public.fn_player_hud_table_switch_read(v_club) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'player hud switch probe: club owner could not set whole-club switch (%)', v_r;
    END IF;

    SELECT g.id INTO v_game
      FROM (SELECT x.id FROM public.cash_games x WHERE x.club_id = v_club LIMIT 5) g
     LIMIT 1;
    IF v_game IS NOT NULL THEN
      v_r := public.fn_player_hud_set_table_switch(v_game, false);
      IF (v_r->>'ok')::boolean AND public.fn_player_hud_table_switch_read(v_game) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud switch probe: club-wide off did not override cash game';
      END IF;
    END IF;

    SELECT ts.id INTO v_sched
      FROM (SELECT x.id FROM public.tournament_schedules x WHERE x.club_id = v_club LIMIT 5) ts
     LIMIT 1;
    IF v_sched IS NOT NULL THEN
      v_r := public.fn_player_hud_set_table_switch(v_sched, true);
      IF (v_r->>'ok')::boolean AND public.fn_player_hud_table_switch_read(v_sched) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud switch probe: schedule switch did not turn off';
      END IF;
    END IF;

    SELECT tr.id INTO v_tourn
      FROM (SELECT x.id FROM public.tournaments x WHERE x.club_id = v_club LIMIT 5) tr
     LIMIT 1;
    IF v_tourn IS NOT NULL THEN
      v_r := public.fn_player_hud_set_table_switch(v_tourn, false);
      IF (v_r->>'ok')::boolean AND public.fn_player_hud_table_switch_read(v_tourn) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud switch probe: club-wide off did not override tournament';
      END IF;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_get_table_switch
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
  v_child uuid;
  v_r jsonb;
BEGIN
  IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud switch probe: get accepted unauthenticated caller';
  END IF;

  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM (
      SELECT x.id, x.owner_id
        FROM public.clubs x
       WHERE x.owner_id IS NOT NULL
         AND coalesce(x.is_union, false) = false
         AND x.union_id IS NULL
       ORDER BY x.id
       LIMIT 20
    ) c
   LIMIT 1;

  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud switch probe: get accepted unknown key';
    END IF;

    INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
    VALUES (v_club, true, now())
    ON CONFLICT (game_key) DO UPDATE SET hud_off = true;

    v_r := public.fn_player_hud_get_table_switch(v_club);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR (v_r->>'key')::uuid IS DISTINCT FROM v_club
       OR (v_r->>'hud_off')::boolean IS DISTINCT FROM true
       OR (v_r->>'club_hud_off')::boolean IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'player hud switch probe: unexpected club get payload %', v_r;
    END IF;

    SELECT coalesce(
      (SELECT g.id FROM public.cash_games g WHERE g.club_id = v_club LIMIT 1),
      (SELECT tr.id FROM public.tournaments tr WHERE tr.club_id = v_club LIMIT 1),
      (SELECT ts.id FROM public.tournament_schedules ts WHERE ts.club_id = v_club LIMIT 1)
    ) INTO v_child;

    IF v_child IS NOT NULL THEN
      INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
      VALUES (v_child, false, now())
      ON CONFLICT (game_key) DO UPDATE SET hud_off = false;

      v_r := public.fn_player_hud_get_table_switch(v_child);
      IF coalesce((v_r->>'ok')::boolean, false)
         AND (v_r->>'club_hud_off')::boolean IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud switch probe: child get did not report club_hud_off=true (%)', v_r;
      END IF;
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_table_switch_read
DO $probe$
DECLARE
  v_k uuid := gen_random_uuid();
  v_src uuid := gen_random_uuid();
  v_mid uuid := gen_random_uuid();
  v_leaf uuid := gen_random_uuid();
  v_sched_tr record;
BEGIN
  IF public.fn_player_hud_table_switch_read(NULL) IS NOT NULL
     OR public.fn_player_hud_table_switch_read(v_k) IS NOT NULL THEN
    RAISE EXCEPTION 'player hud switch probe: missing switch did not read NULL';
  END IF;

  INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
  VALUES (v_k, true, now());
  IF public.fn_player_hud_table_switch_read(v_k) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'player hud switch probe: stored off switch did not read true';
  END IF;

  UPDATE public.player_hud_table_switches SET hud_off = false WHERE game_key = v_k;
  IF public.fn_player_hud_table_switch_read(v_k) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'player hud switch probe: stored allowed switch did not read false';
  END IF;

  -- Prove multi-hop heads-up rematch lineage (ca_heads_up_rematches carries no hot-table FKs).
  INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
  VALUES (v_src, true, now());
  INSERT INTO public.ca_heads_up_rematches (source_tournament_id, player_ids, respond_by, outcome, target_tournament_id)
  VALUES
    (v_src, ARRAY[gen_random_uuid(), gen_random_uuid()], now() + interval '5 minutes', 'matched', v_mid),
    (v_mid, ARRAY[gen_random_uuid(), gen_random_uuid()], now() + interval '5 minutes', 'matched', v_leaf);

  IF public.fn_player_hud_table_switch_read(v_leaf) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'player hud switch probe: multi-hop rematch lineage did not inherit hud_off=true';
  END IF;

  -- When production holds a scheduled tournament row, prove schedule_id lineage inheritance too.
  SELECT tr.id, tr.schedule_id INTO v_sched_tr
    FROM public.tournaments tr
   WHERE tr.schedule_id IS NOT NULL
   LIMIT 1;
  IF v_sched_tr.id IS NOT NULL THEN
    INSERT INTO public.player_hud_table_switches (game_key, hud_off, set_at)
    VALUES (v_sched_tr.schedule_id, true, now())
    ON CONFLICT (game_key) DO UPDATE SET hud_off = true;
    IF public.fn_player_hud_table_switch_read(v_sched_tr.id) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'player hud switch probe: tournament did not inherit schedule_id hud_off=true';
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
