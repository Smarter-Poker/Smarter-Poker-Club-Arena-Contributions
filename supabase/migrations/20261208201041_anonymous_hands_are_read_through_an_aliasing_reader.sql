-- 20261208201041_anonymous_hands_are_read_through_an_aliasing_reader.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- ANONYMOUS HANDS ARE READ THROUGH AN ALIASING READER (2026-12-08).
-- Security review F4.3, the database half the engine fix does not reach.
-- Definitions read from production's catalog on 2026-12-08 (no user rows).
--
-- WHAT WAS WRONG:
--   At a table created with tables.is_anonymous the engine shows every seat as
--   "Player <seat>" and, since the engine fix of the same day, sends every
--   other seat's account id as a random alias. The stored hand did not follow:
--   hand_history.players[].userId (and the same ids inside actions, winners,
--   showdown, pots and the other JSON columns) is the real account id, and
--   "hand_history_authenticated_select" lets every participant read the whole
--   row. ca_table_review_hands and ca_own_hand_history_by_club (both SECURITY
--   DEFINER, both browser-callable) returned the same raw columns, the first
--   also to an observer of a Lightning room. A signed-in client then turns an
--   id into a name through profiles. Hands written before 2026-12-02 also kept
--   the real usernames.
--
-- WHAT THIS CHANGES:
--   1. public.ca_hand_alias_secret: one random value no browser role can read.
--   2. fn_ca_hand_is_anonymous(players, table): the hand is stamped anonymous
--      by the engine (any players[] entry with "anonymous": true) or its table
--      is anonymous. One primary-key lookup.
--   3. fn_ca_hand_json_for_viewer(hand, players, table, value): for an
--      anonymous hand read by a browser, every OTHER player's account id
--      anywhere in the value becomes md5(secret:hand:id) as a uuid (stable
--      within the hand, so winners and actions still join to players; different
--      in every hand, so nothing links two hands; not computable without the
--      secret, so a guessed id cannot be confirmed), and every name field of an
--      object that describes a player becomes "Player <seat>" with its picture
--      and cosmetic fields removed. The viewer's own id is kept: the surfaces key
--      the viewer's own row off it, exactly as the live table does. A server job
--      (fn_caller_is_engine) and an ordinary hand get the value unchanged.
--      Horses and people are treated identically: nothing here reads is_horse.
--   4. fn_ca_hand_for_viewer(hand_history): the same for a whole row, with
--      winner_name and summary withheld for an anonymous hand.
--   5. public.hand_history_for_viewer: the participant's view of the archive,
--      the same participant rule as the table policy, every column of the
--      table, identity columns through (3). Ordinary columns are plain, so a
--      reader's table, tournament, hand-number and time filters still reach the
--      table's indexes; the aliasing functions carry a high COST so they are
--      evaluated after ORDER BY ... LIMIT, for the returned rows only.
--   6. ca_table_review_hands and ca_own_hand_history_by_club return rows
--      through (4). Their bodies are otherwise unchanged (preimages pinned).
--
--   The direct read of an anonymous hand from public.hand_history is closed by
--   the window file 20261208201147, which needs a lock on hand_history. The
--   client reads through the view from the commit that follows this file; that
--   commit must merge only after this file is installed.
--
-- CALLERS TRACED (all three repositories, 2026-12-08):
--   Club Arena: HandHistoryService (getHand, getHandsByIds, the archive page,
--   getHandsTogether, the archive floor read), TournamentResultsPage,
--   SettingsPage (data export), StatsExport, TableService and AdminStatsService
--   (counts) read hand_history directly as the signed-in player;
--   HandHistoryService calls ca_table_review_hands and
--   ca_own_hand_history_by_club. The engine and World Hub API routes read with
--   the service role (unaffected). World Hub browser components that read
--   hand_history directly (HandReplayerModal, TableExperienceComponents,
--   poker-engine/HandHistory.js) keep ordinary hands and lose anonymous ones
--   once the window file installs, until they read the view.
--
-- No table lock beyond ACCESS SHARE on hand_history (CREATE VIEW). No row of
-- hand_history is written. periodic-work: none added.
--
-- @replaces-md5: public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer)=55222ae1d3ac93bf642ea3a38bd67640
-- @replaces-md5: public.ca_own_hand_history_by_club(uuid,uuid,integer,integer)=07e2bcbe29c950405c3278127078c63d
-- @live-proof: to_regclass('public.hand_history_for_viewer') IS NOT NULL AND position('fn_ca_hand_for_viewer' IN pg_get_functiondef('public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer)'::regprocedure)) > 0 AND position('fn_ca_hand_for_viewer' IN pg_get_functiondef('public.ca_own_hand_history_by_club(uuid,uuid,integer,integer)'::regprocedure)) > 0 AND NOT has_table_privilege('authenticated', 'public.ca_hand_alias_secret', 'SELECT') AND NOT has_table_privilege('anon', 'public.hand_history_for_viewer', 'SELECT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 0. The two readers replaced below are still the ones that were read.
DO $pin$
DECLARE
  v_pin record;
BEGIN
  FOR v_pin IN
    SELECT * FROM (VALUES
      ('public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer)', '55222ae1d3ac93bf642ea3a38bd67640'),
      ('public.ca_own_hand_history_by_club(uuid,uuid,integer,integer)', '07e2bcbe29c950405c3278127078c63d')
    ) AS t(signature, expected)
  LOOP
    IF md5(pg_get_functiondef(v_pin.signature::regprocedure)) IS DISTINCT FROM v_pin.expected THEN
      RAISE EXCEPTION 'ANONYMOUS_HANDS_PREIMAGE_CHANGED: % is no longer the definition this migration read', v_pin.signature
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$pin$;

-- 1. The aliasing secret. One row; no browser role may read it.
CREATE TABLE IF NOT EXISTS public.ca_hand_alias_secret (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  secret uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.ca_hand_alias_secret IS
  'The value that turns an account id in an anonymous hand into a per-hand alias (fn_ca_hand_json_for_viewer). Readable only by the definer functions; never by a browser role. Replacing it changes every alias, which is harmless: aliases are only ever compared within one hand.';
ALTER TABLE public.ca_hand_alias_secret ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_hand_alias_secret FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.ca_hand_alias_secret TO service_role;
INSERT INTO public.ca_hand_alias_secret (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

-- 2. Is this hand anonymous?
CREATE OR REPLACE FUNCTION public.fn_ca_hand_is_anonymous(p_players jsonb, p_table_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (
    jsonb_typeof(p_players) = 'array'
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_players) e
       WHERE jsonb_typeof(e) = 'object' AND e -> 'anonymous' = 'true'::jsonb
    )
  )
  OR COALESCE((SELECT t.is_anonymous FROM public.tables t WHERE t.id = p_table_id), false);
$function$;
COMMENT ON FUNCTION public.fn_ca_hand_is_anonymous(jsonb, uuid) IS
  'True when a stored hand is anonymous: the engine stamped a players[] entry "anonymous": true, or its table is anonymous. Same rule as src/lib/anonymousHand.ts.';
REVOKE ALL ON FUNCTION public.fn_ca_hand_is_anonymous(jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_is_anonymous(jsonb, uuid) TO authenticated, service_role;

-- 3a. Names and pictures of every object that describes a player.
CREATE OR REPLACE FUNCTION public.fn_ca_anonymous_hand_names(p_value jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_person boolean;
  v_seat text;
  v_out jsonb;
BEGIN
  IF p_value IS NULL THEN
    RETURN NULL;
  ELSIF jsonb_typeof(p_value) = 'array' THEN
    SELECT COALESCE(jsonb_agg(public.fn_ca_anonymous_hand_names(e) ORDER BY o), '[]'::jsonb)
      INTO v_out
      FROM jsonb_array_elements(p_value) WITH ORDINALITY AS x(e, o);
    RETURN v_out;
  ELSIF jsonb_typeof(p_value) <> 'object' THEN
    RETURN p_value;
  END IF;
  v_person := p_value ?| ARRAY['userId', 'user_id', 'playerId', 'player_id', 'winnerId', 'winner_id'];
  v_seat := COALESCE(p_value ->> 'seat', p_value ->> 'seat_number', p_value ->> 'seatNumber');
  SELECT COALESCE(jsonb_object_agg(
           k,
           CASE
             WHEN v_person
              AND k = ANY (ARRAY['username', 'name', 'display_name', 'displayName', 'player_name',
                                 'playerName', 'winner_name', 'winnerName', 'arena_name'])
              AND jsonb_typeof(v) = 'string'
               THEN to_jsonb(CASE WHEN v_seat ~ '^[0-9]+$' THEN 'Player ' || v_seat ELSE 'Player' END)
             ELSE public.fn_ca_anonymous_hand_names(v)
           END), '{}'::jsonb)
    INTO v_out
    FROM jsonb_each(p_value) AS e(k, v)
   WHERE NOT (v_person AND k = ANY (ARRAY['avatar_url', 'avatarUrl', 'avatar', 'equipped_frame',
                                          'equipped_aura', 'frame', 'aura', 'playerNumber', 'player_number']));
  RETURN v_out;
END
$function$;
COMMENT ON FUNCTION public.fn_ca_anonymous_hand_names(jsonb) IS
  'Every object that describes a player (it carries a user or player id) has its name fields set to "Player <seat>" and its picture and cosmetic fields removed. Used only on anonymous hands.';
REVOKE ALL ON FUNCTION public.fn_ca_anonymous_hand_names(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_anonymous_hand_names(jsonb) TO authenticated, service_role;

-- 3b. One JSON column of a hand, as this caller may see it.
CREATE OR REPLACE FUNCTION public.fn_ca_hand_json_for_viewer(
  p_hand_id uuid, p_players jsonb, p_table_id uuid, p_value jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
COST 500
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_viewer text := auth.uid()::text;
  v_secret text;
  v_text text;
  v_uid text;
BEGIN
  IF p_value IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.fn_caller_is_engine() OR NOT public.fn_ca_hand_is_anonymous(p_players, p_table_id) THEN
    RETURN p_value;
  END IF;
  SELECT s.secret::text INTO v_secret FROM public.ca_hand_alias_secret s WHERE s.id;
  IF v_secret IS NULL THEN
    -- Could not alias: refuse rather than return real ids.
    RAISE EXCEPTION 'ANONYMOUS_HAND_ALIAS_UNAVAILABLE' USING ERRCODE = '55000';
  END IF;
  v_text := p_value::text;
  FOR v_uid IN
    SELECT DISTINCT e ->> 'userId'
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_players) = 'array' THEN p_players ELSE '[]'::jsonb END) e
     WHERE jsonb_typeof(e) = 'object'
  LOOP
    IF v_uid IS NOT NULL AND length(v_uid) >= 32 AND v_uid IS DISTINCT FROM v_viewer THEN
      v_text := replace(v_text, v_uid, md5(v_secret || ':' || p_hand_id::text || ':' || v_uid)::uuid::text);
    END IF;
  END LOOP;
  RETURN public.fn_ca_anonymous_hand_names(v_text::jsonb);
END
$function$;
COMMENT ON FUNCTION public.fn_ca_hand_json_for_viewer(uuid, jsonb, uuid, jsonb) IS
  'A JSON column of a stored hand as the CALLER may see it: unchanged for a server job and for an ordinary hand; for an anonymous hand every other player''s account id becomes a per-hand alias and every player name becomes "Player <seat>". Refuses (55000) rather than answer when the alias secret is missing.';
REVOKE ALL ON FUNCTION public.fn_ca_hand_json_for_viewer(uuid, jsonb, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_json_for_viewer(uuid, jsonb, uuid, jsonb) TO authenticated, service_role;

-- 4. A whole row, for the definer readers.
CREATE OR REPLACE FUNCTION public.fn_ca_hand_for_viewer(h public.hand_history)
RETURNS public.hand_history
LANGUAGE plpgsql
STABLE SECURITY DEFINER
COST 1000
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r public.hand_history := h;
BEGIN
  IF h.id IS NULL OR public.fn_caller_is_engine()
     OR NOT public.fn_ca_hand_is_anonymous(h.players, h.table_id) THEN
    RETURN h;
  END IF;
  r.players := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.players);
  r.actions := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.actions);
  r.winners := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners);
  r.winners_by_board := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners_by_board);
  r.hole_cards := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.hole_cards);
  r.showdown := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.showdown);
  r.pots := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.pots);
  r.rit_boards := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.rit_boards);
  r.bomb_pot := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.bomb_pot);
  r.kill_pot := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.kill_pot);
  r.board := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.board);
  r.daily_mission_events := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.daily_mission_events);
  r.cash_rake_policy := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cash_rake_policy);
  r.public_memory_domain := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.public_memory_domain);
  r.cadence := public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cadence);
  r.winner_name := NULL;
  r.summary := NULL;
  RETURN r;
END
$function$;
COMMENT ON FUNCTION public.fn_ca_hand_for_viewer(public.hand_history) IS
  'A stored hand as the CALLER may see it (fn_ca_hand_json_for_viewer on every JSON column; winner_name and summary withheld for an anonymous hand).';
REVOKE ALL ON FUNCTION public.fn_ca_hand_for_viewer(public.hand_history) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_hand_for_viewer(public.hand_history) TO authenticated, service_role;

-- 5. The participant's view of the archive.
CREATE OR REPLACE VIEW public.hand_history_for_viewer
WITH (security_barrier = true)
AS
SELECT
  h.id,
  CASE WHEN public.fn_ca_hand_is_anonymous(h.players, h.table_id) THEN NULL ELSE h.winner_name END AS winner_name,
  h.pot_size,
  h.created_at,
  h.table_id,
  h.tournament_id,
  h.hand_number,
  h.game_variant,
  h.small_blind,
  h.big_blind,
  h.rake_amount,
  h.community_cards,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners) AS winners,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.players) AS players,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.actions) AS actions,
  CASE WHEN public.fn_ca_hand_is_anonymous(h.players, h.table_id) THEN NULL ELSE h.summary END AS summary,
  h.bbj_amount,
  h.source,
  h.hand_name,
  h.seed,
  h.version,
  h.started_at,
  h.ended_at,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.hole_cards) AS hole_cards,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.board) AS board,
  h.reported,
  h.reported_at,
  h.button_seat,
  h.has_human,
  h.community_cards2,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.pots) AS pots,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.showdown) AS showdown,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.rit_boards) AS rit_boards,
  h.community_cards3,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.bomb_pot) AS bomb_pot,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.daily_mission_events) AS daily_mission_events,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.winners_by_board) AS winners_by_board,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.kill_pot) AS kill_pot,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cash_rake_policy) AS cash_rake_policy,
  h.horse_exploit_recorded,
  h.horse_exploit_dealt_count,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.public_memory_domain) AS public_memory_domain,
  public.fn_ca_hand_json_for_viewer(h.id, h.players, h.table_id, h.cadence) AS cadence,
  h.engine_build
FROM public.hand_history h
WHERE auth.uid() IS NOT NULL
  AND h.players @> jsonb_build_array(jsonb_build_object('userId', (SELECT auth.uid())::text));

COMMENT ON VIEW public.hand_history_for_viewer IS
  'The signed-in participant''s view of hand_history: the same rows "hand_history_authenticated_select" admits, every column, and for an anonymous hand every other player''s id aliased per hand and every player name set to the seat name (fn_ca_hand_json_for_viewer). Browsers read stored hands here, not from hand_history.';
REVOKE ALL ON TABLE public.hand_history_for_viewer FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.hand_history_for_viewer TO authenticated, service_role;

-- 6a. The table review reader returns rows through fn_ca_hand_for_viewer.
CREATE OR REPLACE FUNCTION public.ca_table_review_hands(p_table_id uuid DEFAULT NULL::uuid, p_hand_ids uuid[] DEFAULT NULL::uuid[], p_before bigint DEFAULT NULL::bigint, p_limit integer DEFAULT 50, p_game_mode text DEFAULT NULL::text, p_offset integer DEFAULT 0)
 RETURNS SETOF hand_history
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 WITH viewer AS MATERIALIZED (
   SELECT auth.uid() AS id WHERE auth.uid() IS NOT NULL
 ), reviewable AS (
   -- Participants keep the existing table/hand-number index route.
   (SELECT h.id,h.hand_number FROM public.hand_history h CROSS JOIN viewer v
    WHERE h.table_id=p_table_id
      AND h.players @> jsonb_build_array(jsonb_build_object('userId',v.id::text))
      AND (p_hand_ids IS NULL OR h.id=ANY(p_hand_ids[1:100]))
      AND (p_before IS NULL OR h.hand_number<p_before)
      AND (p_game_mode IS NULL OR (p_game_mode='cash' AND h.tournament_id IS NULL)
        OR (p_game_mode='tournament' AND h.tournament_id IS NOT NULL))
    ORDER BY h.hand_number DESC
    LIMIT greatest(1,least(coalesce(p_limit,50),200))+greatest(0,least(coalesce(p_offset,0),10000)))
   UNION
   -- Begin at this viewer's indexed receipts, never scan the global archive
   -- looking for projected Lightning rooms. Match the immutable hand number.
   (SELECT h.id,h.hand_number FROM public.ca_observed_hands r CROSS JOIN viewer v
    JOIN public.hand_history h ON h.id=r.hand_id AND h.hand_number=r.hand_number
    WHERE r.viewer_id=v.id AND r.table_id=p_table_id
      AND (p_hand_ids IS NULL OR h.id=ANY(p_hand_ids[1:100]))
      AND (p_before IS NULL OR r.hand_number<p_before)
      AND (p_game_mode IS NULL OR (p_game_mode='cash' AND h.tournament_id IS NULL)
        OR (p_game_mode='tournament' AND h.tournament_id IS NOT NULL))
    ORDER BY r.hand_number DESC
    LIMIT greatest(1,least(coalesce(p_limit,50),200))+greatest(0,least(coalesce(p_offset,0),10000)))
   UNION
   -- A direct open is bounded to at most 100 primary keys before entitlement
   -- checks. No table argument can widen this branch to the archive.
   (SELECT h.id,h.hand_number FROM public.hand_history h CROSS JOIN viewer v
    WHERE p_table_id IS NULL AND cardinality(p_hand_ids) BETWEEN 1 AND 100
      AND h.id=ANY(p_hand_ids[1:100])
      AND (p_before IS NULL OR h.hand_number<p_before)
      AND (p_game_mode IS NULL OR (p_game_mode='cash' AND h.tournament_id IS NULL)
        OR (p_game_mode='tournament' AND h.tournament_id IS NOT NULL))
      AND (h.players @> jsonb_build_array(jsonb_build_object('userId',v.id::text))
        OR EXISTS(SELECT 1 FROM public.ca_observed_hands r WHERE r.viewer_id=v.id
          AND r.hand_id=h.id AND r.hand_number=h.hand_number))
    ORDER BY h.hand_number DESC
    LIMIT greatest(1,least(coalesce(p_limit,50),200))+greatest(0,least(coalesce(p_offset,0),10000)))
 )
 -- 2026-12-08: every returned row goes through fn_ca_hand_for_viewer, so an
 -- anonymous hand names no other seat (participant or observer alike).
 SELECT v.* FROM (
   SELECT r.id,r.hand_number FROM reviewable r ORDER BY r.hand_number DESC
   LIMIT greatest(1,least(coalesce(p_limit,50),200))
   OFFSET greatest(0,least(coalesce(p_offset,0),10000))
 ) page JOIN public.hand_history h ON h.id=page.id
 CROSS JOIN LATERAL public.fn_ca_hand_for_viewer(h) v
 ORDER BY page.hand_number DESC;
$function$;

-- 6b. The club archive reader builds its JSON from fn_ca_hand_for_viewer.
CREATE OR REPLACE FUNCTION public.ca_own_hand_history_by_club(p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(hand jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires authentication' USING ERRCODE='42501';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires a club' USING ERRCODE='22023';
  END IF;
  IF COALESCE((public.fn_poker_arena_context(p_club_id::text)->>'member')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'not authorized for hand-history club' USING ERRCODE='42501';
  END IF;

  RETURN QUERY
  SELECT jsonb_build_object(
      'id',h.id,
      'created_at',h.created_at,
      'started_at',h.started_at,
      'table_id',h.table_id,
      'hand_number',h.hand_number,
      'pot_size',h.pot_size,
      'community_cards',h.community_cards,
      'community_cards2',h.community_cards2,
      'community_cards3',h.community_cards3,
      'rit_boards',h.rit_boards,
      'players',h.players,
      'actions',h.actions,
      'winners',h.winners,
      'winners_by_board',h.winners_by_board,
      'game_variant',h.game_variant,
      'small_blind',h.small_blind,
      'big_blind',h.big_blind,
      'rake_amount',h.rake_amount,
      'bbj_amount',h.bbj_amount,
      'button_seat',h.button_seat,
      -- This is the same participant-visible showdown-only field selected by
      -- the prior query; private folded cards remain only in own fact rows.
      'hole_cards',h.hole_cards,
      'showdown',h.showdown,
      'pots',h.pots,
      'bomb_pot',h.bomb_pot,
      'kill_pot',h.kill_pot
    ) AS hand
    -- 2026-12-08: the page is chosen first, then each row is read through
    -- fn_ca_hand_for_viewer, so an anonymous hand names no other seat.
    FROM (
      SELECT v.*
        FROM (
          SELECT hh AS row, hh.hand_number
            FROM public.hand_history hh
           WHERE (p_table_id IS NULL OR hh.table_id=p_table_id)
             AND EXISTS (
               SELECT 1
                 FROM public.ca_hand_facts f
                WHERE f.hand_id=hh.id
                  AND f.user_id=v_user
                  AND f.club_id=p_club_id
             )
           ORDER BY hh.hand_number DESC
           LIMIT LEAST(GREATEST(COALESCE(p_limit,50),1),200)
          OFFSET LEAST(GREATEST(COALESCE(p_offset,0),0),1000000)
        ) p
        CROSS JOIN LATERAL public.fn_ca_hand_for_viewer(p.row) v
    ) h
   ORDER BY h.hand_number DESC;
END
$function$;

-- 7. Postconditions.
-- The grants production already holds on the two readers, stated explicitly.
REVOKE ALL ON FUNCTION public.ca_table_review_hands(uuid, uuid[], bigint, integer, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ca_own_hand_history_by_club(uuid, uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_table_review_hands(uuid, uuid[], bigint, integer, text, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_own_hand_history_by_club(uuid, uuid, integer, integer) TO authenticated, service_role;

DO $post$
BEGIN
  IF has_table_privilege('authenticated', 'public.ca_hand_alias_secret', 'SELECT')
     OR has_table_privilege('anon', 'public.ca_hand_alias_secret', 'SELECT') THEN
    RAISE EXCEPTION 'ANONYMOUS_HANDS_POSTCONDITION: a browser role can read the alias secret';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_hand_alias_secret WHERE id) THEN
    RAISE EXCEPTION 'ANONYMOUS_HANDS_POSTCONDITION: no alias secret';
  END IF;
  IF has_table_privilege('anon', 'public.hand_history_for_viewer', 'SELECT') THEN
    RAISE EXCEPTION 'ANONYMOUS_HANDS_POSTCONDITION: anon can read hand_history_for_viewer';
  END IF;
END
$post$;

-- 8. Each replaced reader runs once before COMMIT, as the server job this
--    transaction is, for a table and a club that do not exist.
-- @probe-for: public.fn_ca_hand_json_for_viewer
DO $probe$
DECLARE
  v_players jsonb := '[{"userId":"11111111-1111-1111-1111-111111111111","seat":1,"name":"Someone","anonymous":true}]'::jsonb;
BEGIN
  -- An engine-stamped anonymous hand with no caller reaches the aliasing path.
  PERFORM public.fn_ca_hand_json_for_viewer(gen_random_uuid(), v_players, NULL, v_players);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_hand_for_viewer
DO $probe$
DECLARE
  v_players jsonb := '[{"userId":"11111111-1111-1111-1111-111111111111","seat":1,"name":"Someone","anonymous":true}]'::jsonb;
BEGIN
  PERFORM public.fn_ca_hand_for_viewer(jsonb_populate_record(NULL::public.hand_history,
    jsonb_build_object('id', gen_random_uuid(), 'players', v_players, 'actions', '[]'::jsonb)));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_table_review_hands
DO $probe$
BEGIN
  PERFORM count(*) FROM public.ca_table_review_hands('00000000-0000-0000-0000-000000000000'::uuid, NULL, NULL, 1, NULL, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_own_hand_history_by_club
DO $probe$
BEGIN
  -- No caller: the reader refuses with its own 42501, which proves the body compiles.
  PERFORM count(*) FROM public.ca_own_hand_history_by_club('00000000-0000-0000-0000-000000000000'::uuid, NULL, 1, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  WHEN insufficient_privilege THEN
    NULL;
END $probe$;

COMMIT;
