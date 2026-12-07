-- 20261207014051_player_hud_staff_tools_revocation_reports_and_preferences.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-07 01:40:51 UTC.
--
-- THE SMARTER HUD, WAVE 3: STAFF TOOLS, REVOCATION, PROBLEM REPORTS AND PLATE PREFERENCES (lane A, engine + database).
--
-- WHAT WAS MISSING:
--   1. The beta list (public.player_hud_beta_users, migration 20261203195942) could only be changed by a reviewed
--      migration. Platform staff had no way to add or remove a tester, and nothing recorded who changed it.
--   2. There was no way to take the HUD away from one account (abuse, a dispute, a request) short of a code change.
--   3. A player who saw a wrong number on the HUD had nowhere to say so.
--   4. A player's chosen plate statistics lived only in one browser.
--
-- WHAT THIS ADDS (one transaction, new tables only, no foreign key to any table, no lock on a live table):
--   public.player_hud_revoked_users     user_id, reason, revoked_by, revoked_at. The engine reads it through the
--                                       service-role function fn_player_hud_revoked_users() at most once a minute
--                                       (server/src/services/playerHud/PlayerHudRevokedList.ts) and answers a listed
--                                       viewer exactly like a viewer with no HUD access (no trial either).
--   public.player_hud_staff_audit       one row for every staff change to the beta or revoked list.
--   public.player_hud_problem_reports   what a seated player reported, at most 10 an hour per player.
--   public.player_hud_preferences       one row per player: the plate statistics he chose (at most 4 KB).
-- Row level security is on with no policy on all four, and every privilege is revoked from PUBLIC, anon,
-- authenticated and service_role: all access is through the functions below.
--
-- THE FUNCTIONS (clients call them through supabase.rpc; names and shapes are the wave 3 shared contract):
--   fn_player_hud_staff_overview()                       staff: the beta list and the revoked list
--   fn_player_hud_staff_find_player(text)                staff: up to 20 players by arena name, username or id
--   fn_player_hud_staff_set_beta(uuid, boolean)          staff: add to / remove from the beta list (audited)
--   fn_player_hud_staff_set_revoked(uuid, boolean, text) staff: revoke / restore HUD access (audited)
--   fn_player_hud_staff_reports(int)                     staff: the newest problem reports
--   fn_player_hud_report_problem(uuid, bigint, uuid, text, jsonb)   any signed-in player
--   fn_player_hud_prefs_get() / fn_player_hud_prefs_set(jsonb)      a player's own row only
--   fn_player_hud_revoked_users()                        service role only: the engine's read
-- Staff is public.fn_is_platform_admin() (profiles.role in admin, superadmin, god), the same list the client's
-- src/utils/platformRoles.ts mirrors for PlatformStaffGuard (its extra spelling super_admin matches no row).
--
-- HORSES (CLAUDE.md 10.5): nothing here reads or returns is_horse. A Horse is found, listed, revoked and reported
-- exactly like anybody else, and no answer says which accounts are Horses.
--
-- @live-proof: (to_regprocedure('public.fn_player_hud_staff_overview()') IS NOT NULL AND to_regprocedure('public.fn_player_hud_staff_find_player(text)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_staff_set_beta(uuid,boolean)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_staff_set_revoked(uuid,boolean,text)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_staff_reports(integer)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_report_problem(uuid,bigint,uuid,text,jsonb)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_prefs_get()') IS NOT NULL AND to_regprocedure('public.fn_player_hud_prefs_set(jsonb)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_revoked_users()') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_player_hud_revoked_users()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_player_hud_revoked_users()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_player_hud_staff_set_beta(uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_player_hud_staff_set_beta(uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_player_hud_report_problem(uuid,bigint,uuid,text,jsonb)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.player_hud_revoked_users (
  user_id uuid PRIMARY KEY,
  reason text,
  revoked_by uuid,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.player_hud_revoked_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_revoked_users FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.player_hud_staff_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('beta_add', 'beta_remove', 'revoke', 'restore')),
  target_user_id uuid NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.player_hud_staff_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_staff_audit FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS player_hud_staff_audit_target_idx
  ON public.player_hud_staff_audit (target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.player_hud_problem_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  table_id uuid,
  hand_number bigint,
  opponent_id uuid,
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
  context jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (octet_length(context::text) <= 4096),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.player_hud_problem_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_problem_reports FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS player_hud_problem_reports_user_idx
  ON public.player_hud_problem_reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS player_hud_problem_reports_created_idx
  ON public.player_hud_problem_reports (created_at DESC);

CREATE TABLE IF NOT EXISTS public.player_hud_preferences (
  user_id uuid PRIMARY KEY,
  plate_stats jsonb CHECK (plate_stats IS NULL OR octet_length(plate_stats::text) <= 4096),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.player_hud_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_preferences FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- The engine's read: every revoked user id (at most 1000; the engine refuses a longer answer), never NULL.
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_player_hud_revoked_users()
RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(r.user_id ORDER BY r.user_id), '{}'::uuid[]) INTO v_ids
    FROM (SELECT x.user_id FROM public.player_hud_revoked_users x ORDER BY x.user_id LIMIT 1000) r;
  RETURN v_ids;
END $f$;

-- ---------------------------------------------------------------------------------------------------------------
-- Staff
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_overview()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_beta jsonb;
  v_revoked jsonb;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'user_id', b.user_id,
           'username', coalesce(p.username,
             public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name)),
           'added_at', b.added_at) ORDER BY b.added_at DESC), '[]'::jsonb)
    INTO v_beta
    FROM (SELECT x.user_id, x.added_at FROM public.player_hud_beta_users x ORDER BY x.added_at DESC LIMIT 1000) b
    LEFT JOIN public.profiles p ON p.id = b.user_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'user_id', r.user_id,
           'username', coalesce(p.username,
             public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name)),
           'reason', r.reason,
           'revoked_at', r.revoked_at) ORDER BY r.revoked_at DESC), '[]'::jsonb)
    INTO v_revoked
    FROM (SELECT x.user_id, x.reason, x.revoked_at FROM public.player_hud_revoked_users x
           ORDER BY x.revoked_at DESC LIMIT 1000) r
    LEFT JOIN public.profiles p ON p.id = r.user_id;

  RETURN jsonb_build_object('ok', true, 'beta', v_beta, 'revoked', v_revoked);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_find_player(p_query text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := btrim(coalesce(p_query, ''));
  v_like text;
  v_id uuid;
  v_players jsonb;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN jsonb_build_object('ok', true, 'players', '[]'::jsonb);
  END IF;
  v_q := left(v_q, 64);
  -- a pasted user id finds that account; otherwise a plain substring of the arena name (alias) or the username
  IF v_q ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_id := v_q::uuid;
  END IF;
  v_like := '%' || replace(replace(replace(lower(v_q), '\', '\\'), '%', '\%'), '_', '\_') || '%';

  SELECT coalesce(jsonb_agg(jsonb_build_object('user_id', m.id, 'username', m.name) ORDER BY m.exact DESC, m.name), '[]'::jsonb)
    INTO v_players
    FROM (
      SELECT p.id,
             coalesce(p.username,
               public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name)) AS name,
             (p.id = v_id OR lower(p.username) = lower(v_q) OR lower(p.alias) = lower(v_q)) AS exact
        FROM public.profiles p
       WHERE p.id = v_id
          OR lower(p.username) LIKE v_like
          OR lower(p.alias) LIKE v_like
       ORDER BY (p.id = v_id OR lower(p.username) = lower(v_q) OR lower(p.alias) = lower(v_q)) DESC, p.username
       LIMIT 20
    ) m;

  RETURN jsonb_build_object('ok', true, 'players', v_players);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_set_beta(p_user_id uuid, p_on boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_changed integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;
  IF p_user_id IS NULL OR p_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;

  IF p_on THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'player_not_found');
    END IF;
    INSERT INTO public.player_hud_beta_users (user_id, note)
    VALUES (p_user_id, 'Added by staff ' || v_uid::text || ' on ' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'))
    ON CONFLICT (user_id) DO NOTHING;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    DELETE FROM public.player_hud_beta_users b WHERE b.user_id = p_user_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  END IF;

  INSERT INTO public.player_hud_staff_audit (staff_id, action, target_user_id, detail)
  VALUES (v_uid, CASE WHEN p_on THEN 'beta_add' ELSE 'beta_remove' END, p_user_id,
          jsonb_build_object('changed', v_changed > 0));

  RETURN jsonb_build_object('ok', true);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_set_revoked(p_user_id uuid, p_revoked boolean, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_changed integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;
  IF p_user_id IS NULL OR p_revoked IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_long');
  END IF;

  IF p_revoked THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'player_not_found');
    END IF;
    INSERT INTO public.player_hud_revoked_users AS r (user_id, reason, revoked_by, revoked_at)
    VALUES (p_user_id, v_reason, v_uid, now())
    ON CONFLICT (user_id) DO UPDATE
      SET reason = EXCLUDED.reason, revoked_by = EXCLUDED.revoked_by, revoked_at = EXCLUDED.revoked_at;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  ELSE
    DELETE FROM public.player_hud_revoked_users r WHERE r.user_id = p_user_id;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
  END IF;

  INSERT INTO public.player_hud_staff_audit (staff_id, action, target_user_id, detail)
  VALUES (v_uid, CASE WHEN p_revoked THEN 'revoke' ELSE 'restore' END, p_user_id,
          jsonb_build_object('changed', v_changed > 0, 'reason', v_reason));

  RETURN jsonb_build_object('ok', true);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_reports(p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_reports jsonb;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'user_id', r.user_id,
           'username', coalesce(p.username,
             public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name)),
           'table_id', r.table_id,
           'hand_number', r.hand_number,
           'opponent_id', r.opponent_id,
           'message', r.message,
           'context', r.context,
           'created_at', r.created_at) ORDER BY r.created_at DESC, r.id DESC), '[]'::jsonb)
    INTO v_reports
    FROM (SELECT x.* FROM public.player_hud_problem_reports x ORDER BY x.created_at DESC, x.id DESC LIMIT v_limit) r
    LEFT JOIN public.profiles p ON p.id = r.user_id;

  RETURN jsonb_build_object('ok', true, 'reports', v_reports);
END $f$;

-- ---------------------------------------------------------------------------------------------------------------
-- Players
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_player_hud_report_problem(
  p_table_id uuid,
  p_hand_number bigint,
  p_opponent_id uuid,
  p_message text,
  p_context jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_message text := btrim(coalesce(p_message, ''));
  v_context jsonb := coalesce(p_context, '{}'::jsonb);
  v_recent integer;
  v_id bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'signed_out'); END IF;
  IF char_length(v_message) > 1000 OR octet_length(v_context::text) > 4096 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_long');
  END IF;
  IF v_message = '' THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request'); END IF;

  -- one report at a time per player, so two at once cannot both slip under the hourly count
  PERFORM pg_advisory_xact_lock(hashtext('player_hud_report_problem'), hashtext(v_uid::text));
  SELECT count(*) INTO v_recent
    FROM public.player_hud_problem_reports r
   WHERE r.user_id = v_uid AND r.created_at > now() - interval '1 hour';
  IF v_recent >= 10 THEN RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited'); END IF;

  INSERT INTO public.player_hud_problem_reports (user_id, table_id, hand_number, opponent_id, message, context)
  VALUES (v_uid, p_table_id, p_hand_number, p_opponent_id, v_message, v_context)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_prefs_get()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_plate jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'signed_out'); END IF;
  SELECT x.plate_stats INTO v_plate FROM public.player_hud_preferences x WHERE x.user_id = v_uid;
  RETURN jsonb_build_object('ok', true, 'plate_stats', v_plate);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_prefs_set(p_plate_stats jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'signed_out'); END IF;
  IF p_plate_stats IS NOT NULL AND jsonb_typeof(p_plate_stats) NOT IN ('object', 'array', 'null') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF p_plate_stats IS NOT NULL AND octet_length(p_plate_stats::text) > 4096 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_long');
  END IF;

  INSERT INTO public.player_hud_preferences AS x (user_id, plate_stats, updated_at)
  VALUES (v_uid, p_plate_stats, now())
  ON CONFLICT (user_id) DO UPDATE SET plate_stats = EXCLUDED.plate_stats, updated_at = now();

  RETURN jsonb_build_object('ok', true);
END $f$;

-- ---------------------------------------------------------------------------------------------------------------
-- Grants: no browser role reaches a table; the engine's read is service role only; the rest is signed-in callers,
-- each function deciding for itself who may do what.
-- ---------------------------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.fn_player_hud_revoked_users(),
  public.fn_player_hud_staff_overview(),
  public.fn_player_hud_staff_find_player(text),
  public.fn_player_hud_staff_set_beta(uuid, boolean),
  public.fn_player_hud_staff_set_revoked(uuid, boolean, text),
  public.fn_player_hud_staff_reports(integer),
  public.fn_player_hud_report_problem(uuid, bigint, uuid, text, jsonb),
  public.fn_player_hud_prefs_get(),
  public.fn_player_hud_prefs_set(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_revoked_users() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_staff_overview(),
  public.fn_player_hud_staff_find_player(text),
  public.fn_player_hud_staff_set_beta(uuid, boolean),
  public.fn_player_hud_staff_set_revoked(uuid, boolean, text),
  public.fn_player_hud_staff_reports(integer),
  public.fn_player_hud_report_problem(uuid, bigint, uuid, text, jsonb),
  public.fn_player_hud_prefs_get(),
  public.fn_player_hud_prefs_set(jsonb)
  TO authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Function probes (scripts/ci/templates/function-probe.sql): each body runs once and is undone. Staff paths run as a
-- platform admin when production holds one (a schema-only copy holds none: the refusal path still runs).
-- ---------------------------------------------------------------------------------------------------------------

-- @probe-for: public.fn_player_hud_revoked_users
DO $probe$
DECLARE
  v_u uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.player_hud_revoked_users (user_id, reason) VALUES (v_u, 'probe');
  IF NOT (v_u = ANY (public.fn_player_hud_revoked_users())) THEN
    RAISE EXCEPTION 'player hud probe: the revoked read does not list a revoked user';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_staff_overview
-- @probe-for: public.fn_player_hud_staff_set_beta
-- @probe-for: public.fn_player_hud_staff_set_revoked
-- @probe-for: public.fn_player_hud_staff_find_player
-- @probe-for: public.fn_player_hud_staff_reports
DO $probe$
DECLARE
  v_staff uuid;
  v_player uuid;
  v_name text;
  v_r jsonb;
  v_audit integer;
BEGIN
  -- nobody signed in: every staff function refuses
  IF public.fn_player_hud_staff_overview()->>'reason' IS DISTINCT FROM 'not_staff'
     OR public.fn_player_hud_staff_find_player('ab')->>'reason' IS DISTINCT FROM 'not_staff'
     OR public.fn_player_hud_staff_set_beta(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'not_staff'
     OR public.fn_player_hud_staff_set_revoked(gen_random_uuid(), true, 'x')->>'reason' IS DISTINCT FROM 'not_staff'
     OR public.fn_player_hud_staff_reports(5)->>'reason' IS DISTINCT FROM 'not_staff' THEN
    RAISE EXCEPTION 'player hud staff probe: a signed-out caller was not refused';
  END IF;

  SELECT s.id INTO v_staff
    FROM (SELECT x.id FROM public.profiles x WHERE x.role IN ('admin', 'superadmin', 'god') ORDER BY x.id LIMIT 1) s;
  SELECT q.id INTO v_player
    FROM (SELECT x.id FROM public.profiles x
           WHERE x.id IS DISTINCT FROM v_staff AND char_length(coalesce(x.username, '')) >= 3
             AND NOT EXISTS (SELECT 1 FROM public.player_hud_beta_users b WHERE b.user_id = x.id)
           ORDER BY x.id LIMIT 1) q;
  SELECT p.username INTO v_name FROM public.profiles p WHERE p.id = v_player;

  IF v_staff IS NOT NULL AND v_player IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_staff::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

    IF public.fn_player_hud_staff_set_beta(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'player_not_found' THEN
      RAISE EXCEPTION 'player hud staff probe: an unknown player was added to the beta list';
    END IF;
    -- each change is its own statement, so the check after it reads a snapshot that includes it
    v_r := public.fn_player_hud_staff_set_beta(v_player, true);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR NOT EXISTS (SELECT 1 FROM public.player_hud_beta_users b WHERE b.user_id = v_player) THEN
      RAISE EXCEPTION 'player hud staff probe: staff could not add a beta user (%)', v_r;
    END IF;
    v_r := public.fn_player_hud_staff_set_revoked(v_player, true, 'probe');
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR NOT (v_player = ANY (public.fn_player_hud_revoked_users())) THEN
      RAISE EXCEPTION 'player hud staff probe: staff could not revoke a player (%)', v_r;
    END IF;

    v_r := public.fn_player_hud_staff_overview();
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'beta') e WHERE (e->>'user_id')::uuid = v_player)
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'revoked') e
                       WHERE (e->>'user_id')::uuid = v_player AND e->>'reason' = 'probe') THEN
      RAISE EXCEPTION 'player hud staff probe: the overview does not show the change (%)', v_r;
    END IF;

    v_r := public.fn_player_hud_staff_find_player(v_name);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR jsonb_array_length(v_r->'players') > 20
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'players') e WHERE (e->>'user_id')::uuid = v_player) THEN
      RAISE EXCEPTION 'player hud staff probe: find did not find the player by username (%)', v_r;
    END IF;
    IF jsonb_array_length(public.fn_player_hud_staff_find_player('a')->'players') <> 0 THEN
      RAISE EXCEPTION 'player hud staff probe: a one-character search was answered';
    END IF;

    v_r := public.fn_player_hud_staff_set_beta(v_player, false);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR EXISTS (SELECT 1 FROM public.player_hud_beta_users b WHERE b.user_id = v_player) THEN
      RAISE EXCEPTION 'player hud staff probe: staff could not remove a beta user (%)', v_r;
    END IF;
    v_r := public.fn_player_hud_staff_set_revoked(v_player, false, NULL);
    IF NOT coalesce((v_r->>'ok')::boolean, false)
       OR v_player = ANY (public.fn_player_hud_revoked_users()) THEN
      RAISE EXCEPTION 'player hud staff probe: staff could not restore a player (%)', v_r;
    END IF;

    SELECT count(*) INTO v_audit FROM public.player_hud_staff_audit a
     WHERE a.target_user_id = v_player AND a.staff_id = v_staff;
    IF v_audit <> 4 THEN
      RAISE EXCEPTION 'player hud staff probe: expected 4 audit rows, found %', v_audit;
    END IF;

    IF NOT coalesce((public.fn_player_hud_staff_reports(500)->>'ok')::boolean, false) THEN
      RAISE EXCEPTION 'player hud staff probe: staff could not read the reports';
    END IF;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_report_problem
-- @probe-for: public.fn_player_hud_prefs_get
-- @probe-for: public.fn_player_hud_prefs_set
DO $probe$
DECLARE
  v_user uuid := gen_random_uuid();
  v_r jsonb;
  i integer;
BEGIN
  IF public.fn_player_hud_report_problem(NULL, NULL, NULL, 'x', NULL)->>'reason' IS DISTINCT FROM 'signed_out'
     OR public.fn_player_hud_prefs_get()->>'reason' IS DISTINCT FROM 'signed_out'
     OR public.fn_player_hud_prefs_set('[]'::jsonb)->>'reason' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'player hud player probe: a signed-out caller was not refused';
  END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  IF public.fn_player_hud_report_problem(NULL, NULL, NULL, repeat('x', 1001), NULL)->>'reason' IS DISTINCT FROM 'too_long'
     OR public.fn_player_hud_report_problem(NULL, NULL, NULL, 'x',
          jsonb_build_object('pad', repeat('y', 5000)))->>'reason' IS DISTINCT FROM 'too_long' THEN
    RAISE EXCEPTION 'player hud player probe: an oversized report was accepted';
  END IF;
  FOR i IN 1..10 LOOP
    v_r := public.fn_player_hud_report_problem(gen_random_uuid(), i, gen_random_uuid(), 'probe ' || i, '{"k":1}'::jsonb);
    IF NOT coalesce((v_r->>'ok')::boolean, false) OR (v_r->>'id') IS NULL THEN
      RAISE EXCEPTION 'player hud player probe: report % refused (%)', i, v_r;
    END IF;
  END LOOP;
  IF public.fn_player_hud_report_problem(NULL, NULL, NULL, 'eleventh', NULL)->>'reason' IS DISTINCT FROM 'rate_limited' THEN
    RAISE EXCEPTION 'player hud player probe: the eleventh report in an hour was accepted';
  END IF;

  IF public.fn_player_hud_prefs_get()->'plate_stats' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'player hud player probe: a new player has stored preferences';
  END IF;
  v_r := public.fn_player_hud_prefs_set('{"cash":["vpip","pfr"]}'::jsonb);
  IF NOT coalesce((v_r->>'ok')::boolean, false)
     OR public.fn_player_hud_prefs_get()->'plate_stats' IS DISTINCT FROM '{"cash":["vpip","pfr"]}'::jsonb THEN
    RAISE EXCEPTION 'player hud player probe: preferences did not round-trip';
  END IF;
  IF public.fn_player_hud_prefs_set(jsonb_build_object('pad', repeat('z', 5000)))->>'reason' IS DISTINCT FROM 'too_long'
     OR public.fn_player_hud_prefs_set('7'::jsonb)->>'reason' IS DISTINCT FROM 'invalid_request' THEN
    RAISE EXCEPTION 'player hud player probe: invalid preferences were accepted';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
