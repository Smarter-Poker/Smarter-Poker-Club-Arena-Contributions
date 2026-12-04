-- 20261203195942_player_hud_format_and_versus_profiles.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE SMARTER HUD (2026-12-03, lane FORMAT-VERSUS). Owner order December 3, 2026: a built-in heads-up display for
-- VIP card holders in cash games, tournaments, spins, sit and gos and satellites.
--
-- WHAT THIS CHANGES, AND WHY:
-- Two new tables and their service-role functions (four from lane FORMAT-VERSUS; three more from lane
-- ENGINE-INTEGRATE: the versus retention prune, and the HUD's batched usage counts and trial total). Nothing
-- existing is altered: no column, index, trigger, policy or function on any existing relation, and no key between
-- tables (so no lock on any hot table). The usage function writes ROWS into the existing vip_feature_usage_monthly
-- (two new feature names, 'player_hud' and 'player_hud_trial_hands'), in batches on the engine's save timers (every
-- five minutes for these counts, never once per game dealt).
--
-- Lane ENGINE-FIX (2026-12-03) added NO object to this file. It changed two things inside it: the usage function
-- now skips a row the usage table itself refuses instead of failing its whole batch, and the notes below on the
-- format table's sync point and on why there is still no index.
--
-- Lane ENGINE-GAMES (2026-12-03) added NO object either. It widened the format table's family list (its CHECK and
-- the upsert function's test) to every game the engine deals: the six format-only families of
-- server/src/services/playerHud/PlayerHudGames.ts join plo4, plo5 and nlh. The versus table keeps the three.
--
-- Lane CLUB-SWITCH (2026-12-03) added a third table, player_hud_table_switches (the club's HUD off switch, keyed by
-- cash game id, else table id), two club functions (set and get, executable by authenticated, refused unless
-- fn_can_create_games says the caller may run that club's games) and one service-role read for the engine. No
-- table-creation path and no existing relation is touched; see its section below.
--
-- Lane BETA-LIST (2026-12-03) added a fourth table, player_hud_beta_users (the list rollout 1 of the runtime setting
-- playerHud.rollout serves), one service-role read for the engine (fn_player_hud_beta_users) and ONE seeded row: the
-- owner's playing account. Owner order, December 3, 2026: "ONLY ACTIVATE FOR ME AT THE MOMENT, I'LL BETA TEST
-- EVERYTHING ... THEN WE WILL LAUNCH IT TO A FEW MORE PLAYERS, BEFORE OPENING IT UP TO EVERYONE." See its section.
--
--   player_hud_format_profiles  one row per player, game family (any game dealt) and format group (cash,
--                               tournament, spin): small integer counters built by the engine from public hand
--                               records (server/src/services/playerHud/PlayerHudFormatProfile.ts).
--                               ONE row of this table is not a player: k = 'nlh|cash|#sync' (user_id '#sync', which
--                               no player id can spell) is the recorder's sync point: the time up to which every
--                               accepted game is in the stored profiles, and whether a process still has it open.
--                               It is written at a save, never per game, by the same upsert function, and it is what
--                               lets a restarted engine count again, from hand_history, the games a stop cut off
--                               (server/src/services/playerHud/PlayerHudFormatStore.ts, THE SYNC POINT).
--   player_hud_versus_profiles  one row per (viewer, opponent, game family): how the opponent played in hands the
--                               viewer was also dealt into (PlayerHudVersusProfile.ts). Written only for viewers who
--                               hold HUD access, which is what keeps it small.
--
-- NO INDEX BEYOND THE PRIMARY KEYS (reviewed by lane ENGINE-FIX, review L6). Every engine read and write of both
-- tables is by primary key (k = ANY(keys); UPDATE ... WHERE k = ...). The one statement that is not is the versus
-- retention delete (WHERE wm_ms < cutoff LIMIT n), which a process runs at most once every six hours. An index on
-- wm_ms would be rewritten by every save of every pair (wm_ms moves with each game counted), turning each save from
-- a heap-only update into an index update and adding write-ahead log on a database whose replication is near its
-- ceiling, to speed up a scan of a small table four times a day. So none is added.
--
-- The profile JSON is built by the engine from public hand records only; nothing here reads hand_history. Every
-- player's row is built by the same formula; no column says what kind of player a row belongs to.
--
-- Access: row level security is on with NO policy, and every privilege is revoked from PUBLIC, anon and
-- authenticated, so neither table is reachable from a browser. The engine (service_role) reads and writes through
-- the functions below, in batches on a timer (never per hand).
--
-- MORE THAN ONE WRITER: a row is written whole and more than one engine process can hold the same player (a cutover
-- overlap). Every row carries a revision (rev). A writer names the revision it built on (base_rev; 0 = it found no
-- row) and the row is written only when the stored row is still that revision, in one statement under the row's
-- lock (the compare-and-swap of 20261120223000_opponent_hud_profiles.sql). A refused writer re-reads and merges.
--
-- Not applied anywhere by its author: it installs from protected main through the merged-migration route.
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).

BEGIN;

CREATE TABLE IF NOT EXISTS public.player_hud_format_profiles (
  k text PRIMARY KEY,
  user_id text NOT NULL,
  family text NOT NULL CHECK (family IN ('plo4','plo5','nlh','plo6','plo8','flh','flo8','pineapple','short_deck')),
  format text NOT NULL CHECK (format IN ('cash','tournament','spin')),
  version integer NOT NULL,
  hands bigint NOT NULL DEFAULT 0 CHECK (hands >= 0),
  wm_ms bigint NOT NULL DEFAULT -1,
  rev bigint NOT NULL DEFAULT 1 CHECK (rev >= 1),
  profile jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (k = family || '|' || format || '|' || user_id)
);
ALTER TABLE public.player_hud_format_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_format_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_hud_format_profiles TO service_role;

CREATE TABLE IF NOT EXISTS public.player_hud_versus_profiles (
  k text PRIMARY KEY,
  viewer_id text NOT NULL,
  opponent_id text NOT NULL,
  family text NOT NULL CHECK (family IN ('plo4','plo5','nlh')),
  version integer NOT NULL,
  hands bigint NOT NULL DEFAULT 0 CHECK (hands >= 0),
  wm_ms bigint NOT NULL DEFAULT -1,
  rev bigint NOT NULL DEFAULT 1 CHECK (rev >= 1),
  profile jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (viewer_id <> opponent_id),
  CHECK (k = family || '|' || viewer_id || '|' || opponent_id)
);
ALTER TABLE public.player_hud_versus_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_versus_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_hud_versus_profiles TO service_role;

-- Read up to 200 named format profiles (the engine's load on a seat warm or a player's first hand).
CREATE OR REPLACE FUNCTION public.fn_player_hud_format_profiles_read(p_keys text[])
RETURNS TABLE (k text, rev bigint, profile jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
BEGIN
  IF coalesce(cardinality(p_keys), 0) NOT BETWEEN 1 AND 200 THEN RETURN; END IF;
  RETURN QUERY SELECT p.k, p.rev, p.profile FROM public.player_hud_format_profiles p
   WHERE p.k = ANY(p_keys) ORDER BY p.k;
END $f$;

-- Read up to 200 named versus profiles.
CREATE OR REPLACE FUNCTION public.fn_player_hud_versus_profiles_read(p_keys text[])
RETURNS TABLE (k text, rev bigint, profile jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
BEGIN
  IF coalesce(cardinality(p_keys), 0) NOT BETWEEN 1 AND 200 THEN RETURN; END IF;
  RETURN QUERY SELECT p.k, p.rev, p.profile FROM public.player_hud_versus_profiles p
   WHERE p.k = ANY(p_keys) ORDER BY p.k;
END $f$;

-- Upsert up to 200 rows [{k, base_rev, hands, wm_ms, profile}]; returns the refused keys. The identity columns are
-- read from the profile itself (user, family, format, v) and must spell the key. Compare-and-swap on the revision:
-- the row is written only when the stored row is still base_rev (0: no row yet).
CREATE OR REPLACE FUNCTION public.fn_player_hud_format_profiles_upsert(p_rows jsonb)
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_r jsonb;
  v_refused text[] := '{}';
  v_n integer;
  v_k text;
  v_user text;
  v_family text;
  v_format text;
  v_base bigint;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'player hud format upsert: an array of at most 200 rows';
  END IF;
  -- rows are taken in key order whatever order the caller sent them: two callers never lock in opposite orders
  FOR v_r IN SELECT e FROM jsonb_array_elements(p_rows) e ORDER BY e->>'k' LOOP
    v_k := coalesce(v_r->>'k', '');
    v_user := coalesce(v_r->'profile'->>'user', '');
    v_family := v_r->'profile'->>'family';
    v_format := v_r->'profile'->>'format';
    v_base := (v_r->>'base_rev')::bigint;
    IF v_k = '' OR v_user = '' OR jsonb_typeof(v_r->'profile') IS DISTINCT FROM 'object'
       OR v_family IS NULL OR v_family NOT IN ('plo4','plo5','nlh','plo6','plo8','flh','flo8','pineapple','short_deck')
       OR v_format IS NULL OR v_format NOT IN ('cash','tournament','spin')
       OR v_k <> v_family || '|' || v_format || '|' || v_user
       OR (v_r->'profile'->>'v') IS NULL OR (v_r->>'wm_ms') IS NULL
       OR coalesce((v_r->>'hands')::bigint, -1) < 0 OR v_base IS NULL OR v_base < 0 THEN
      v_refused := v_refused || v_k;
      CONTINUE;
    END IF;
    UPDATE public.player_hud_format_profiles AS t SET
      version = (v_r->'profile'->>'v')::integer, hands = (v_r->>'hands')::bigint, wm_ms = (v_r->>'wm_ms')::bigint,
      rev = t.rev + 1, profile = v_r->'profile', updated_at = now()
     WHERE t.k = v_k AND t.rev = v_base;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
      -- no row at that revision: either the row has moved (refused), or there is no row at all (first save)
      INSERT INTO public.player_hud_format_profiles AS t
        (k, user_id, family, format, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (v_k, v_user, v_family, v_format, (v_r->'profile'->>'v')::integer, (v_r->>'hands')::bigint,
              (v_r->>'wm_ms')::bigint, v_base + 1, v_r->'profile', now())
      ON CONFLICT ON CONSTRAINT player_hud_format_profiles_pkey DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_refused := v_refused || v_k; END IF;
    END IF;
  END LOOP;
  RETURN v_refused;
END $f$;

-- The same for versus profiles; the identity columns are the profile's viewer, opponent and family.
CREATE OR REPLACE FUNCTION public.fn_player_hud_versus_profiles_upsert(p_rows jsonb)
RETURNS text[] LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_r jsonb;
  v_refused text[] := '{}';
  v_n integer;
  v_k text;
  v_viewer text;
  v_opponent text;
  v_family text;
  v_base bigint;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'player hud versus upsert: an array of at most 200 rows';
  END IF;
  FOR v_r IN SELECT e FROM jsonb_array_elements(p_rows) e ORDER BY e->>'k' LOOP
    v_k := coalesce(v_r->>'k', '');
    v_viewer := coalesce(v_r->'profile'->>'viewer', '');
    v_opponent := coalesce(v_r->'profile'->>'opponent', '');
    v_family := v_r->'profile'->>'family';
    v_base := (v_r->>'base_rev')::bigint;
    IF v_k = '' OR v_viewer = '' OR v_opponent = '' OR v_viewer = v_opponent
       OR jsonb_typeof(v_r->'profile') IS DISTINCT FROM 'object'
       OR v_family IS NULL OR v_family NOT IN ('plo4','plo5','nlh')
       OR v_k <> v_family || '|' || v_viewer || '|' || v_opponent
       OR (v_r->'profile'->>'v') IS NULL OR (v_r->>'wm_ms') IS NULL
       OR coalesce((v_r->>'hands')::bigint, -1) < 0 OR v_base IS NULL OR v_base < 0 THEN
      v_refused := v_refused || v_k;
      CONTINUE;
    END IF;
    UPDATE public.player_hud_versus_profiles AS t SET
      version = (v_r->'profile'->>'v')::integer, hands = (v_r->>'hands')::bigint, wm_ms = (v_r->>'wm_ms')::bigint,
      rev = t.rev + 1, profile = v_r->'profile', updated_at = now()
     WHERE t.k = v_k AND t.rev = v_base;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
      INSERT INTO public.player_hud_versus_profiles AS t
        (k, viewer_id, opponent_id, family, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (v_k, v_viewer, v_opponent, v_family, (v_r->'profile'->>'v')::integer, (v_r->>'hands')::bigint,
              (v_r->>'wm_ms')::bigint, v_base + 1, v_r->'profile', now())
      ON CONFLICT ON CONSTRAINT player_hud_versus_profiles_pkey DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 0 THEN v_refused := v_refused || v_k; END IF;
    END IF;
  END LOOP;
  RETURN v_refused;
END $f$;

-- ---------------------------------------------------------------------------------------------------------------
-- Added by lane ENGINE-INTEGRATE (2026-12-03), same transaction: three more service-role functions. No table, no
-- column, no index, no constraint and no key between tables is added by them.
-- ---------------------------------------------------------------------------------------------------------------

-- VERSUS RETENTION. A (viewer, opponent) pair whose newest counted game is older than the cutoff is deleted, at most
-- p_limit (1 to 1000) rows per call, skipping rows another session holds. The engine calls it at save time, at most
-- once every six hours per process, with a cutoff 90 days back (PlayerHudFormatStore.ts). The cutoff is refused when
-- it is less than 30 days back, whatever the caller says, so a wrong clock cannot empty the table. There is no index
-- on wm_ms: the table is small rows only and the scan runs a few times a day.
CREATE OR REPLACE FUNCTION public.fn_player_hud_versus_profiles_prune(p_before_ms bigint, p_limit integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_n integer := 0;
BEGIN
  IF p_before_ms IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN RETURN 0; END IF;
  IF p_before_ms > (extract(epoch FROM now()) * 1000)::bigint - 2592000000::bigint THEN RETURN 0; END IF;
  WITH gone AS (
    SELECT t.k FROM public.player_hud_versus_profiles t
     WHERE t.wm_ms < p_before_ms
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.player_hud_versus_profiles d USING gone WHERE d.k = gone.k;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;

-- HUD USAGE METERING AND THE DURABLE TRIAL COUNT, in the table every other VIP feature is metered in
-- (vip_feature_usage_monthly: user_id, feature, month 'YYYY-MM' UTC, usage_count). That table's existing writers
-- are the rabbit hunt and time bank consume functions, each one row inside its own purchase; none takes a batch, so
-- the engine has no batched path to reuse. This function ADDS up to 200 [{user_id, feature, month, amount}] counts
-- in one call (the engine sends what it accumulated in memory on its 30-minute save timer and at its graceful stop:
-- never once per game dealt). It accepts ONLY the two HUD feature names, so it can never move another feature's
-- allowance. A row of any other shape is skipped. A row the usage table ITSELF refuses (a key to a player who no
-- longer exists, a CHECK this file cannot see: the table's own definition is not in this repository) is skipped
-- too, alone: without that one such row failed its whole batch, and the engine would send the same batch again at
-- every save for ever (review L7). Returns the rows added.
CREATE OR REPLACE FUNCTION public.fn_player_hud_usage_add(p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_r jsonb;
  v_n integer := 0;
  v_user text;
  v_feature text;
  v_month text;
  v_amount text;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'player hud usage add: an array of at most 200 rows';
  END IF;
  -- rows are taken in key order whatever order the caller sent them: two callers never lock in opposite orders
  FOR v_r IN SELECT e FROM jsonb_array_elements(p_rows) e
              ORDER BY e->>'user_id', e->>'feature', e->>'month' LOOP
    v_user := coalesce(v_r->>'user_id', '');
    v_feature := coalesce(v_r->>'feature', '');
    v_month := coalesce(v_r->>'month', '');
    v_amount := coalesce(v_r->>'amount', '');
    IF v_user !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR v_feature NOT IN ('player_hud', 'player_hud_trial_hands')
       OR v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       OR v_amount !~ '^[1-9][0-9]{0,5}$' THEN
      CONTINUE;
    END IF;
    BEGIN
      INSERT INTO public.vip_feature_usage_monthly AS t (user_id, feature, month, usage_count, updated_at)
      VALUES (v_user::uuid, v_feature, v_month, v_amount::integer, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = t.usage_count + EXCLUDED.usage_count, updated_at = now();
      v_n := v_n + 1;
    EXCEPTION WHEN foreign_key_violation OR check_violation OR not_null_violation THEN
      -- the usage table refuses this one row: it is left out and the rest of the batch stands
      NULL;
    END;
  END LOOP;
  RETURN v_n;
END $f$;

-- The trial count of one viewer: the sum across months, so a new month or an engine restart never starts it again.
CREATE OR REPLACE FUNCTION public.fn_player_hud_trial_hands_used(p_user_id uuid)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_used bigint;
BEGIN
  IF p_user_id IS NULL THEN RETURN 0; END IF;
  SELECT coalesce(sum(u.usage_count), 0) INTO v_used
    FROM public.vip_feature_usage_monthly u
   WHERE u.user_id = p_user_id AND u.feature = 'player_hud_trial_hands';
  RETURN least(v_used, 2147483647)::integer;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_format_profiles_read(text[]),
  public.fn_player_hud_versus_profiles_read(text[]),
  public.fn_player_hud_format_profiles_upsert(jsonb),
  public.fn_player_hud_versus_profiles_upsert(jsonb),
  public.fn_player_hud_versus_profiles_prune(bigint, integer),
  public.fn_player_hud_usage_add(jsonb),
  public.fn_player_hud_trial_hands_used(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_format_profiles_read(text[]),
  public.fn_player_hud_versus_profiles_read(text[]),
  public.fn_player_hud_format_profiles_upsert(jsonb),
  public.fn_player_hud_versus_profiles_upsert(jsonb),
  public.fn_player_hud_versus_profiles_prune(bigint, integer),
  public.fn_player_hud_usage_add(jsonb),
  public.fn_player_hud_trial_hands_used(uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Added by lane CLUB-SWITCH (2026-12-03), same transaction: THE CLUB'S HUD OFF SWITCH, on its own storage.
--
-- Owner decision, December 3, 2026: no table-creation path is touched (fn_cash_game_create*, fn_cash_cluster_open_table,
-- fn_cash_apply_ruleset and every other writer of public.tables stay exactly as they are). The switch lives in its own
-- small table instead of tables.settings, keyed by the GAME:
--   - a table a cash game's cluster opened shares its game's switch, keyed by the game id (tables.cluster_id, which is
--     public.cash_games.id: fn_cash_cluster_open_table writes cluster_id = p_game_id), so every table the cluster
--     opens, now or later, is governed by one row and no table row is ever written;
--   - any table with no cash game (a tournament table, a hand-run table without a cluster) is keyed by its own id.
-- A row holds hud_off true (the HUD is off) or false (allowed); no row means allowed. The engine reads it by that one
-- key (fn_player_hud_table_switch_read, service role), at most once a minute per key and only when a seated player
-- asks for the HUD (server/src/services/playerHud/PlayerHudTableSwitch.ts).
--
-- WHO MAY SET IT: fn_can_create_games(club, caller), the authority of the game's own create and edit doors
-- (fn_cash_game_create and fn_update_managed_game): the club's owner, co-owner or admin (fn_club_is_staff), or the
-- union's owner or admins where a union manages the club. No new rule.
--
-- No key to any other table (so no lock on a hot table, CLAUDE.md section 2 rule 7). The two reads of tables and
-- cash_games below are single rows by primary key, taken without a lock. Row level security is on with no policy, and
-- every privilege on the table is revoked from PUBLIC, anon and authenticated: a browser reaches it only through the
-- two club functions, which check the caller first.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.player_hud_table_switches (
  game_key uuid PRIMARY KEY,
  hud_off boolean NOT NULL,
  set_by uuid,
  set_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.player_hud_table_switches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_table_switches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_hud_table_switches TO service_role;

-- Set the switch of a cash game (p_key = its id) or of a table (p_key = the table id; a table of a cash game's cluster
-- is answered for its game). Answers {ok, key, hud_off}, or {ok false, reason}: not_signed_in, invalid_request,
-- game_not_found, not_authorized.
CREATE OR REPLACE FUNCTION public.fn_player_hud_set_table_switch(p_key uuid, p_hud_off boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_game uuid;
  v_key uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL OR p_hud_off IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
  IF FOUND THEN
    v_key := p_key;
  ELSE
    SELECT t.club_id, t.cluster_id INTO v_club, v_game FROM public.tables t WHERE t.id = p_key;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
    v_key := coalesce(v_game, p_key);
  END IF;
  IF NOT public.fn_can_create_games(v_club, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  INSERT INTO public.player_hud_table_switches AS s (game_key, hud_off, set_by, set_at)
  VALUES (v_key, p_hud_off, v_uid, now())
  ON CONFLICT (game_key) DO UPDATE SET hud_off = EXCLUDED.hud_off, set_by = EXCLUDED.set_by, set_at = now();
  RETURN jsonb_build_object('ok', true, 'key', v_key, 'hud_off', p_hud_off);
END $f$;

-- Read the switch for the club's own controls, under the same authority. Answers {ok, key, hud_off} (false when no
-- row), or {ok false, reason} as above.
CREATE OR REPLACE FUNCTION public.fn_player_hud_get_table_switch(p_key uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_club uuid;
  v_game uuid;
  v_key uuid;
  v_off boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in'); END IF;
  IF p_key IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request'); END IF;
  SELECT g.club_id INTO v_club FROM public.cash_games g WHERE g.id = p_key;
  IF FOUND THEN
    v_key := p_key;
  ELSE
    SELECT t.club_id, t.cluster_id INTO v_club, v_game FROM public.tables t WHERE t.id = p_key;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'game_not_found'); END IF;
    v_key := coalesce(v_game, p_key);
  END IF;
  IF NOT public.fn_can_create_games(v_club, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  SELECT s.hud_off INTO v_off FROM public.player_hud_table_switches s WHERE s.game_key = v_key;
  RETURN jsonb_build_object('ok', true, 'key', v_key, 'hud_off', coalesce(v_off, false));
END $f$;

-- The engine's read: the switch under one key (a cash game id, else a table id). True off, false allowed, NULL no row
-- (allowed).
CREATE OR REPLACE FUNCTION public.fn_player_hud_table_switch_read(p_key uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_off boolean;
BEGIN
  IF p_key IS NULL THEN RETURN NULL; END IF;
  SELECT s.hud_off INTO v_off FROM public.player_hud_table_switches s WHERE s.game_key = p_key;
  RETURN v_off;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid),
  public.fn_player_hud_table_switch_read(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_set_table_switch(uuid, boolean),
  public.fn_player_hud_get_table_switch(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_table_switch_read(uuid) TO service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Added by lane BETA-LIST (2026-12-03), same transaction: THE BETA LIST.
--
-- Rollout 1 of the engine runtime setting playerHud.rollout serves the HUD ONLY to a caller whose user id is a row of
-- this table (server/src/services/playerHud/PlayerHudBetaList.ts reads it through fn_player_hud_beta_users, at most
-- once a minute); every other caller gets the answer of rollout 0. It replaces the earlier "platform staff" stage.
-- A player is added by one INSERT in a reviewed migration on main (docs/player-hud/OWNER-VERIFICATION.md, section 4):
-- nothing in a browser can reach it. No key to any other table (CLAUDE.md section 2 rule 7): a row for a user who does
-- not exist is harmless, it matches no caller. Row level security is on with no policy, and every privilege is revoked
-- from PUBLIC, anon and authenticated.
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.player_hud_beta_users (
  user_id uuid PRIMARY KEY,
  added_at timestamptz NOT NULL DEFAULT now(),
  note text
);
ALTER TABLE public.player_hud_beta_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_beta_users FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_hud_beta_users TO service_role;

-- The engine's read: every listed user id (at most 1000, the engine refuses a longer answer), never NULL.
CREATE OR REPLACE FUNCTION public.fn_player_hud_beta_users()
RETURNS uuid[] LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(b.user_id ORDER BY b.user_id), '{}'::uuid[]) INTO v_ids
    FROM (SELECT x.user_id FROM public.player_hud_beta_users x ORDER BY x.user_id LIMIT 1000) b;
  RETURN v_ids;
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_beta_users() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_beta_users() TO service_role;

-- The first and, for now, only beta tester: the owner's playing account.
INSERT INTO public.player_hud_beta_users (user_id, note)
VALUES ('47965354-0e56-43ef-931c-ddaab82af765', 'Owner beta (KingFish), 2026-12-03')
ON CONFLICT (user_id) DO NOTHING;

-- Function probes (scripts/ci/templates/function-probe.sql): each body runs once and is undone.
-- @probe-for: public.fn_player_hud_format_profiles_upsert
DO $probe$
BEGIN
  -- a first save reaches the insert path; a row whose key does not spell its profile reaches the refusal path
  IF public.fn_player_hud_format_profiles_upsert(
       '[{"k":"nlh|cash|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"user":"probe-user","family":"nlh","format":"cash","hands":0,"wm":-1,"ids":[],"c":{}}},
         {"k":"nlh|spin|probe-user","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"user":"probe-user","family":"nlh","format":"cash","hands":0,"wm":-1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM ARRAY['nlh|spin|probe-user'] THEN
    RAISE EXCEPTION 'player hud probe: format upsert refused set differs';
  END IF;
  -- a second first-save over the stored row is refused; a save on the stored revision is written
  IF public.fn_player_hud_format_profiles_upsert(
       '[{"k":"nlh|cash|probe-user","base_rev":0,"hands":1,"wm_ms":1,
          "profile":{"v":1,"user":"probe-user","family":"nlh","format":"cash","hands":1,"wm":1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM ARRAY['nlh|cash|probe-user'] THEN
    RAISE EXCEPTION 'player hud probe: a first save over a stored row was accepted';
  END IF;
  IF public.fn_player_hud_format_profiles_upsert(
       '[{"k":"nlh|cash|probe-user","base_rev":1,"hands":1,"wm_ms":1,
          "profile":{"v":1,"user":"probe-user","family":"nlh","format":"cash","hands":1,"wm":1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'player hud probe: a save on the stored revision was refused';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_versus_profiles_upsert
DO $probe$
BEGIN
  IF public.fn_player_hud_versus_profiles_upsert(
       '[{"k":"nlh|probe-viewer|probe-opponent","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"viewer":"probe-viewer","opponent":"probe-opponent","family":"nlh","hands":0,"wm":-1,"ids":[],"c":{}}},
         {"k":"nlh|probe-viewer|probe-viewer","base_rev":0,"hands":0,"wm_ms":0,
          "profile":{"v":1,"viewer":"probe-viewer","opponent":"probe-viewer","family":"nlh","hands":0,"wm":-1,"ids":[],"c":{}}}]'::jsonb)
     IS DISTINCT FROM ARRAY['nlh|probe-viewer|probe-viewer'] THEN
    RAISE EXCEPTION 'player hud probe: versus upsert refused set differs';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_format_profiles_read
DO $probe$
BEGIN
  PERFORM * FROM public.fn_player_hud_format_profiles_read(ARRAY['nlh|cash|probe-user']);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_versus_profiles_read
DO $probe$
BEGIN
  PERFORM * FROM public.fn_player_hud_versus_profiles_read(ARRAY['nlh|probe-viewer|probe-opponent']);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_versus_profiles_prune
DO $probe$
BEGIN
  -- a fixture pair that has never counted a game (wm_ms -1), built here and undone with the block
  PERFORM public.fn_player_hud_versus_profiles_upsert(
    '[{"k":"nlh|probe-viewer|probe-opponent","base_rev":0,"hands":0,"wm_ms":-1,
       "profile":{"v":1,"viewer":"probe-viewer","opponent":"probe-opponent","family":"nlh","hands":0,"wm":-1,"ids":[],"c":{}}}]'::jsonb);
  -- fixed cutoffs, never a clock: a cutoff in the far future (less than 30 days back) is refused outright, and a
  -- cutoff of 0 reaches the delete and can match only a row that never counted a game, which is the fixture
  IF public.fn_player_hud_versus_profiles_prune(9999999999999, 10) <> 0 THEN
    RAISE EXCEPTION 'player hud probe: a prune with a cutoff inside 30 days was accepted';
  END IF;
  IF public.fn_player_hud_versus_profiles_prune(0, 10) < 1 THEN
    RAISE EXCEPTION 'player hud probe: the prune deleted nothing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_usage_add
DO $probe$
DECLARE
  v_user uuid;
  v_before integer;
BEGIN
  -- a row of another feature, and a row with no amount, are skipped: nothing is added
  IF public.fn_player_hud_usage_add(
       '[{"user_id":"00000000-0000-4000-8000-000000000001","feature":"rabbit_hunt","month":"2026-12","amount":1},
         {"user_id":"00000000-0000-4000-8000-000000000001","feature":"player_hud","month":"2026-12"}]'::jsonb) <> 0 THEN
    RAISE EXCEPTION 'player hud probe: usage add accepted a row it must skip';
  END IF;
  -- the write itself, for a player who exists (so the probe holds whatever the usage table requires of user_id);
  -- undone with the block. With no player at all there is nothing to write for.
  SELECT p.id INTO v_user FROM public.profiles p LIMIT 1;
  IF v_user IS NOT NULL THEN
    v_before := public.fn_player_hud_trial_hands_used(v_user);
    IF public.fn_player_hud_usage_add(jsonb_build_array(
         jsonb_build_object('user_id', v_user, 'feature', 'player_hud_trial_hands', 'month', '2026-12', 'amount', 3),
         jsonb_build_object('user_id', v_user, 'feature', 'player_hud_trial_hands', 'month', '2027-01', 'amount', 4),
         jsonb_build_object('user_id', v_user, 'feature', 'player_hud', 'month', '2026-12', 'amount', 1))) <> 3 THEN
      RAISE EXCEPTION 'player hud probe: usage add did not add three rows';
    END IF;
    IF public.fn_player_hud_trial_hands_used(v_user) <> v_before + 7 THEN
      RAISE EXCEPTION 'player hud probe: the trial total is not the sum across months';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_trial_hands_used
DO $probe$
BEGIN
  IF public.fn_player_hud_trial_hands_used(NULL) <> 0 THEN
    RAISE EXCEPTION 'player hud probe: the trial total of nobody is not zero';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_set_table_switch
DO $probe$
DECLARE
  v_game uuid;
  v_owner uuid;
  v_r jsonb;
BEGIN
  -- no caller: refused before any read
  IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud probe: a switch was set with no caller';
  END IF;
  -- a cash game and its club's owner (at most 20 games looked at, by primary key order)
  SELECT g.id, c.owner_id INTO v_game, v_owner
    FROM (SELECT x.id, x.club_id FROM public.cash_games x ORDER BY x.id LIMIT 20) g
    JOIN public.clubs c ON c.id = g.club_id
   WHERE c.owner_id IS NOT NULL
   ORDER BY g.id
   LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    IF public.fn_player_hud_set_table_switch(gen_random_uuid(), true)->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud probe: an unknown game was not refused';
    END IF;
    v_r := public.fn_player_hud_set_table_switch(v_game, true);
    IF (v_r->>'ok')::boolean THEN
      -- the write path: the row is the game's, and it reads back as off
      IF public.fn_player_hud_table_switch_read(v_game) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'player hud probe: the switch did not read back off';
      END IF;
      IF (public.fn_player_hud_set_table_switch(v_game, false)->>'hud_off')::boolean IS DISTINCT FROM false
         OR public.fn_player_hud_table_switch_read(v_game) IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'player hud probe: the switch did not turn back on';
      END IF;
    ELSIF v_r->>'reason' IS DISTINCT FROM 'not_authorized' THEN
      RAISE EXCEPTION 'player hud probe: unexpected answer %', v_r;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_get_table_switch
DO $probe$
DECLARE
  v_owner uuid;
BEGIN
  IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'not_signed_in' THEN
    RAISE EXCEPTION 'player hud probe: a switch was read with no caller';
  END IF;
  SELECT c.owner_id INTO v_owner FROM public.clubs c WHERE c.owner_id IS NOT NULL LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    IF public.fn_player_hud_get_table_switch(gen_random_uuid())->>'reason' IS DISTINCT FROM 'game_not_found' THEN
      RAISE EXCEPTION 'player hud probe: an unknown game was not refused';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_table_switch_read
DO $probe$
BEGIN
  IF public.fn_player_hud_table_switch_read(NULL) IS NOT NULL
     OR public.fn_player_hud_table_switch_read(gen_random_uuid()) IS NOT NULL THEN
    RAISE EXCEPTION 'player hud probe: a missing switch did not read as no row';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_beta_users
DO $probe$
DECLARE
  v_ids uuid[];
BEGIN
  -- the seeded owner is on the list; a user added inside this block is too, and the answer is never NULL
  v_ids := public.fn_player_hud_beta_users();
  IF v_ids IS NULL OR NOT ('47965354-0e56-43ef-931c-ddaab82af765'::uuid = ANY (v_ids)) THEN
    RAISE EXCEPTION 'player hud probe: the owner is not on the beta list';
  END IF;
  INSERT INTO public.player_hud_beta_users (user_id, note)
  VALUES ('00000000-0000-4000-8000-0000000000be', 'probe');
  IF NOT ('00000000-0000-4000-8000-0000000000be'::uuid = ANY (public.fn_player_hud_beta_users())) THEN
    RAISE EXCEPTION 'player hud probe: an added beta user is not read back';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
