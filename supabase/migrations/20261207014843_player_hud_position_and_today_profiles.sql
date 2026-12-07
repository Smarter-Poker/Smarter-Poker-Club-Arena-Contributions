-- 20261207014843_player_hud_position_and_today_profiles
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-07 01:48:43 UTC.
--
-- THE SMARTER HUD, WAVE 3 LANE D: BY POSITION AND TODAY.
--
-- WHAT THIS ADDS, AND WHY. The player sheet gains a "By Position" section (VPIP, PFR and 3-Bet for Early, Middle,
-- Cutoff, Button, Small Blind and Big Blind) and a "Today" column beside Lifetime (VPIP, PFR, 3-Bet, Went To
-- Showdown and the hands since 00:00 America/Chicago). The engine counts both in memory from public hand records
-- (server/src/services/playerHud/PlayerHudPositionToday.ts) and must keep them across the three-hourly engine
-- cutovers, so it saves them the way it saves the format profiles: on its 30-minute save timer and at its graceful
-- stop, in batches of up to 100 rows, never once per hand (PlayerHudFormatStore.ts).
--
--   player_hud_extra_profiles  one row per player, game family and kind:
--                                kind 'position'  key 'position|<family>|<user>'  lifetime counts per position group
--                                kind 'today'     key 'today|<family>|<user>'     the counts of ONE Chicago day; the
--                                                 day is in the row (column day and profile.day) and the engine
--                                                 starts the row again from nothing when the day changes, so there
--                                                 is one row per player and family, never one per day.
--
-- Nothing existing is altered: no column, index, trigger, policy or function on any existing relation, and no key
-- between tables (so no lock on any hot table). No index beyond the primary key: every engine read and write is by
-- primary key, as for the format table (see 20261203195942, "NO INDEX BEYOND THE PRIMARY KEYS").
--
-- The profile JSON is built by the engine from public hand records only; nothing here reads hand_history. Every
-- player's row is built by the same formula; no column says what kind of player a row belongs to.
--
-- Access: row level security is on with NO policy, and every privilege is revoked from PUBLIC, anon and
-- authenticated, so the table is not reachable from a browser. The engine (service_role) reads and writes through
-- the two functions below.
--
-- MORE THAN ONE WRITER: the compare-and-swap on the revision of 20261203195942 (a writer names the revision it
-- built on, base_rev; 0 = it found no row; the row is written only when the stored row is still that revision, in
-- one statement under the row's lock; a refused writer re-reads and merges, and for a today row of an earlier day
-- replaces it whole).
--
-- Until this is installed the engine finds the functions missing, keeps neither profile, and nothing else changes
-- (the table is optional in the store: it never holds unsaved work, fails a save or holds back the sync point).
--
-- Not applied anywhere by its author: it installs from protected main through the merged-migration route.
--
-- @live-proof: (to_regclass('public.player_hud_extra_profiles') IS NOT NULL AND to_regprocedure('public.fn_player_hud_extra_profiles_read(text[])') IS NOT NULL AND to_regprocedure('public.fn_player_hud_extra_profiles_upsert(jsonb)') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_player_hud_extra_profiles_upsert(jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_player_hud_extra_profiles_read(text[])', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_player_hud_extra_profiles_upsert(jsonb)', 'EXECUTE'))

BEGIN;

CREATE TABLE IF NOT EXISTS public.player_hud_extra_profiles (
  k text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('position','today')),
  user_id text NOT NULL,
  family text NOT NULL CHECK (family IN ('plo4','plo5','nlh','plo6','plo8','flh','flo8','pineapple','short_deck')),
  day date,
  version integer NOT NULL,
  hands bigint NOT NULL DEFAULT 0 CHECK (hands >= 0),
  wm_ms bigint NOT NULL DEFAULT -1,
  rev bigint NOT NULL DEFAULT 1 CHECK (rev >= 1),
  profile jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (k = kind || '|' || family || '|' || user_id),
  CHECK ((kind = 'today') = (day IS NOT NULL))
);
ALTER TABLE public.player_hud_extra_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_extra_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_hud_extra_profiles TO service_role;

-- Read up to 200 named rows (the engine's load on a seat warm or a player's first hand).
CREATE OR REPLACE FUNCTION public.fn_player_hud_extra_profiles_read(p_keys text[])
RETURNS TABLE (k text, rev bigint, profile jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
BEGIN
  IF coalesce(cardinality(p_keys), 0) NOT BETWEEN 1 AND 200 THEN RETURN; END IF;
  RETURN QUERY SELECT p.k, p.rev, p.profile FROM public.player_hud_extra_profiles p
   WHERE p.k = ANY(p_keys) ORDER BY p.k;
END $f$;

-- Upsert up to 200 rows [{k, base_rev, hands, wm_ms, profile}]; returns the refused keys. The identity columns are
-- read from the profile itself (kind, user, family, day, v) and must spell the key; a today row must carry its day.
CREATE OR REPLACE FUNCTION public.fn_player_hud_extra_profiles_upsert(p_rows jsonb)
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_r jsonb;
  v_refused text[] := '{}';
  v_n integer;
  v_k text;
  v_kind text;
  v_user text;
  v_family text;
  v_day_text text;
  v_day date;
  v_base bigint;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'player hud extra upsert: an array of at most 200 rows';
  END IF;
  -- rows are taken in key order whatever order the caller sent them: two callers never lock in opposite orders
  FOR v_r IN SELECT e FROM jsonb_array_elements(p_rows) e ORDER BY e->>'k' LOOP
    v_k := coalesce(v_r->>'k', '');
    v_kind := v_r->'profile'->>'kind';
    v_user := coalesce(v_r->'profile'->>'user', '');
    v_family := v_r->'profile'->>'family';
    v_day_text := v_r->'profile'->>'day';
    v_base := (v_r->>'base_rev')::bigint;
    v_day := NULL;
    IF v_kind = 'today' AND coalesce(v_day_text, '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      v_day := v_day_text::date;
    END IF;
    IF v_k = '' OR v_user = '' OR jsonb_typeof(v_r->'profile') IS DISTINCT FROM 'object'
       OR v_kind IS NULL OR v_kind NOT IN ('position','today')
       OR (v_kind = 'today' AND v_day IS NULL)
       OR v_family IS NULL OR v_family NOT IN ('plo4','plo5','nlh','plo6','plo8','flh','flo8','pineapple','short_deck')
       OR v_k <> v_kind || '|' || v_family || '|' || v_user
       OR (v_r->'profile'->>'v') IS NULL OR (v_r->>'wm_ms') IS NULL
       OR coalesce((v_r->>'hands')::bigint, -1) < 0 OR v_base IS NULL OR v_base < 0 THEN
      v_refused := v_refused || v_k;
      CONTINUE;
    END IF;
    UPDATE public.player_hud_extra_profiles AS t SET
      version = (v_r->'profile'->>'v')::integer, hands = (v_r->>'hands')::bigint, wm_ms = (v_r->>'wm_ms')::bigint,
      day = v_day, rev = t.rev + 1, profile = v_r->'profile', updated_at = now()
     WHERE t.k = v_k AND t.rev = v_base;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
      -- no row at that revision: either the row has moved (refused), or there is no row at all (first save)
      INSERT INTO public.player_hud_extra_profiles AS t
        (k, kind, user_id, family, day, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (v_k, v_kind, v_user, v_family, v_day, (v_r->'profile'->>'v')::integer, (v_r->>'hands')::bigint,
              (v_r->>'wm_ms')::bigint, v_base + 1, v_r->'profile', now())
      ON CONFLICT ON CONSTRAINT player_hud_extra_profiles_pkey DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_refused := v_refused || v_k; END IF;
    END IF;
  END LOOP;
  RETURN v_refused;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_extra_profiles_read(text[]),
  public.fn_player_hud_extra_profiles_upsert(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_extra_profiles_read(text[]),
  public.fn_player_hud_extra_profiles_upsert(jsonb) TO service_role;

-- Function probes (scripts/ci/templates/function-probe.sql): each body runs once and is undone.
-- @probe-for: public.fn_player_hud_extra_profiles_read
DO $probe$
BEGIN
  PERFORM * FROM public.fn_player_hud_extra_profiles_read(ARRAY['position|nlh|probe-user']);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_extra_profiles_upsert
DO $probe$
BEGIN
  -- a first save of each kind reaches the insert path; a today row with no day and a row whose key does not spell
  -- its profile reach the refusal path
  IF public.fn_player_hud_extra_profiles_upsert(
       '[{"k":"position|nlh|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"kind":"position","user":"probe-user","family":"nlh","hands":0,"wm":-1,"ids":[],"c":{}}},
         {"k":"today|nlh|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"kind":"today","user":"probe-user","family":"nlh","day":"2026-12-06","hands":0,"wm":-1,"ids":[],"c":{}}},
         {"k":"today|plo4|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"kind":"today","user":"probe-user","family":"plo4","hands":0,"wm":-1,"ids":[],"c":{}}},
         {"k":"position|plo5|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"kind":"position","user":"probe-user","family":"nlh","hands":0,"wm":-1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM ARRAY['position|plo5|probe-user','today|plo4|probe-user'] THEN
    RAISE EXCEPTION 'player hud extra probe: refused set differs';
  END IF;
  -- a second first save over the stored row is refused; a save on the stored revision (a new day) is written
  IF public.fn_player_hud_extra_profiles_upsert(
       '[{"k":"today|nlh|probe-user","base_rev":0,"hands":1,"wm_ms":1,
          "profile":{"v":1,"kind":"today","user":"probe-user","family":"nlh","day":"2026-12-07","hands":1,"wm":1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM ARRAY['today|nlh|probe-user'] THEN
    RAISE EXCEPTION 'player hud extra probe: a first save over a stored row was accepted';
  END IF;
  IF public.fn_player_hud_extra_profiles_upsert(
       '[{"k":"today|nlh|probe-user","base_rev":1,"hands":1,"wm_ms":1,
          "profile":{"v":1,"kind":"today","user":"probe-user","family":"nlh","day":"2026-12-07","hands":1,"wm":1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'player hud extra probe: a save on the stored revision was refused';
  END IF;
  IF (SELECT day FROM public.player_hud_extra_profiles WHERE k = 'today|nlh|probe-user')
     IS DISTINCT FROM DATE '2026-12-07' THEN
    RAISE EXCEPTION 'player hud extra probe: the day column did not follow the row';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
