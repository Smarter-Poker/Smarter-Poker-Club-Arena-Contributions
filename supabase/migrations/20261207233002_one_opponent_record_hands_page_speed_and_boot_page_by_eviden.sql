-- 20261207233002_one_opponent_record_hands_page_speed_and_boot_page_by_eviden.sql
-- @live-proof: (SELECT to_regprocedure('public.fn_opponent_hud_hands_page_v2(timestamp with time zone,uuid,timestamp with time zone,integer)') IS NOT NULL AND to_regprocedure('public.fn_horse_exact_profiles_boot_page(bigint,text,integer)') IS NOT NULL)
--
-- THE ONE OPPONENT RECORD (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN, lead-15, 2026-12-05).
-- Two read functions, no table, no column, no trigger, nothing on the hand-write path:
--
-- 1. fn_opponent_hud_hands_page_v2 (NEW; expand-and-contract: fn_opponent_hud_hands_page is left exactly as it is, so
--    the serving engine N-1 and the player HUD's catch-up keep reading the function they read today) is the same page
--    plus hand_history.public_memory_domain, so the boot catch-up rebuilds the
--    record's per-context sections (table | lightning) from the SAME fields the live update reads: hand_history is the
--    single source; the profile row is only a cache of it (bar SJ3b: a crash between checkpoints rebuilds bit for
--    bit). The engine of this change reads v2; the old function is retired by a later contract step, not here.
--    It also returns showdown_reveal (bar SJ16): the holdings the hand REVEALED at showdown, ONLY for the showdown
--    entries with mucked = false, taken from the hand's stored reveal; a mucked entry, a fold-win or an uncalled bet
--    reveals nothing, and the dealt roster's cards are never read. The live update reads the same reveal from the
--    accepted hand (opponentRecord/ShowdownReveal.ts), so the catch-up and the live record learn the same hands.
--
-- 2. fn_horse_exact_profiles_boot_page: the worker boot read of the saved exact profiles BY EVIDENCE (observed hands,
--    most first; keyset on (observed_hands desc, boot_key asc)), so a boot that runs out of time keeps the best-known
--    players instead of nothing (root cause "The Boot Read That Was All Or Nothing", 4 of the last 72 boots).
--
-- COST: both are STABLE read functions (SECURITY DEFINER, fixed search_path); no lock beyond the catalog for the
-- CREATE. The boot page sorts ~34k rows per call (~30-50 ms, 35 calls per worker boot), the same rows the old read
-- transferred.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION public.fn_opponent_hud_hands_page_v2(p_after_at timestamp with time zone, p_after_id uuid, p_until timestamp with time zone, p_limit integer)
 RETURNS TABLE(id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, game_variant text, tournament_id uuid, big_blind numeric, button_seat smallint, bomb_pot jsonb, community_cards text[], community_cards2 text[], rit_boards jsonb, showdown jsonb, winners jsonb, players jsonb, actions jsonb, public_memory_domain jsonb, showdown_reveal jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 2000 THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.id, h.created_at, h.ended_at, h.game_variant, h.tournament_id, h.big_blind, h.button_seat,
    h.bomb_pot, h.community_cards, h.community_cards2, h.rit_boards, h.showdown, h.winners,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')),
       '[]'::jsonb) FROM jsonb_array_elements(h.players) p),
    (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'seat', a->'seat', 'userId', a->'userId', 'action', a->'action', 'amount', a->'amount', 'stage', a->'stage',
        'dead', a->'dead',
        'publicNode', CASE WHEN a ? 'publicNode' THEN jsonb_build_object(
            'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
            'currentBet', a->'publicNode'->'currentBet',
            'seats', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM jsonb_array_elements(a->'publicNode'->'seats') s
                       WHERE (s->>0)::int = (a->>'seat')::int)) END)) ORDER BY o), '[]'::jsonb)
       FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, o)),
    h.public_memory_domain,
    (SELECT jsonb_object_agg(e->>'user_id', h.hole_cards -> (e->>'user_id'))
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) e
      WHERE e->>'mucked' = 'false'
        AND jsonb_typeof(h.hole_cards) = 'object'
        AND jsonb_typeof(h.hole_cards -> (e->>'user_id')) = 'array')
  FROM public.hand_history h
  WHERE h.game_variant IN ('plo4','plo5','nlh')
    AND h.created_at >= p_after_at
    AND (h.created_at > p_after_at OR (h.created_at = p_after_at AND h.id > p_after_id))
    AND h.created_at <= p_until
  ORDER BY h.created_at, h.id
  LIMIT p_limit;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_hands_page_v2(timestamp with time zone, uuid, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_hands_page_v2(timestamp with time zone, uuid, timestamp with time zone, integer) TO service_role;

-- @probe-for: public.fn_opponent_hud_hands_page_v2
-- Runs the new body once (the last five minutes' hands, at most 5, by the created_at index), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v2(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE FUNCTION public.fn_horse_exact_profiles_boot_page(p_after_obs bigint, p_after_key text, p_limit integer)
 RETURNS TABLE(user_id text, variant text, mode text, size text, counters jsonb, observed_hands bigint, initialized boolean,
   public_memory_domain jsonb, long_counters jsonb, last_accepted_hand_id uuid, shown_river jsonb, street_counters jsonb,
   reraise_response jsonb, flop_shown jsonb, street_counters_price jsonb, opener_response jsonb, boot_key text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p.user_id, p.variant, p.mode, p.size, p.counters, p.observed_hands, p.initialized, p.public_memory_domain,
    p.long_counters, p.last_accepted_hand_id, p.shown_river, p.street_counters, p.reraise_response, p.flop_shown,
    p.street_counters_price, p.opener_response,
    p.user_id || '|' || p.variant || '|' || p.mode || '|' || p.size || '|' || p.public_memory_domain::text AS boot_key
  FROM public.horse_exact_profiles p
  WHERE p.observed_hands > 0
    AND p_limit BETWEEN 1 AND 1000
    AND (p_after_obs IS NULL
      OR p.observed_hands < p_after_obs
      OR (p.observed_hands = p_after_obs
          AND p.user_id || '|' || p.variant || '|' || p.mode || '|' || p.size || '|' || p.public_memory_domain::text
              COLLATE "C" > p_after_key COLLATE "C"))
  ORDER BY p.observed_hands DESC,
    (p.user_id || '|' || p.variant || '|' || p.mode || '|' || p.size || '|' || p.public_memory_domain::text) COLLATE "C"
  LIMIT p_limit;
$function$;
REVOKE ALL ON FUNCTION public.fn_horse_exact_profiles_boot_page(bigint, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_exact_profiles_boot_page(bigint, text, integer) TO service_role;

COMMIT;
