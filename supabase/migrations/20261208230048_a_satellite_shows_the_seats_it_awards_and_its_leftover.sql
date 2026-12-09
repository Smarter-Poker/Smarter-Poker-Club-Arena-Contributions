-- @live-proof: Measured on production 2026-12-08: satellite 414b178c (Satellite Into 25 Chip Bankroll Builder) froze a plan of 19 seat_or_cash entitlements (positions 1-19, ticket 25) and one cash entitlement of 2.00 at position 20 from a final pool of 477; Rewards showed only "1 Seat Advertised" because tournament_satellite_entitlements has RLS on, no policy and no grant, so no screen could read the plan.
-- 20261208230048_a_satellite_shows_the_seats_it_awards_and_its_leftover.sql
--
-- A SATELLITE SHOWS THE SEATS IT AWARDS AND ITS LEFTOVER (Dan 2026-12-08).
--
-- Dan: "the rewards inside of satellites is broken. it doesn't show how many
-- places are paid out after the rebuy period ends" and "there was a smaller
-- left over amount, but that needs to be displayed inside the 'rewards'".
--
-- WHAT WAS WRONG: the award plan is decided once, when entry closes, by
-- fn_materialize_satellite_entitlements_locked: N seats at the frozen ticket
-- value, and a leftover (pool - N x ticket) paid in cash to place N + 1. It is
-- stored in tournament_satellite_entitlements, which no client role can read,
-- so the Rewards tab could print only the advertised seat count, never the
-- plan the event is actually paying.
--
-- WHAT THIS CHANGES: one read-only function returns the frozen plan to a
-- signed-in caller, for a tournament the caller may read (the
-- public.tournaments rule: no club and no
-- union is public; otherwise a signed-in account fn_poker_can_read_games
-- admits, and for a private tournament an active member or the owner of its
-- club; a server job reads everything). It never materializes, locks or writes
-- anything: before entry closes there is no plan and it says so ('ready'
-- false). The plan rows are the single authority; nothing here recomputes
-- them.
--
-- No table DDL, no lock on a live table. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_ca_satellite_award_plan(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_visible boolean;
  v_seats integer;
  v_ticket numeric;
  v_pool numeric;
  v_remainder numeric;
  v_remainder_position integer;
BEGIN
  SELECT public.fn_caller_is_engine() OR (
           (t.club_id IS NULL AND t.union_id IS NULL)
           OR (
             auth.uid() IS NOT NULL
             AND COALESCE(public.fn_poker_can_read_games(COALESCE(t.union_id, t.club_id)), false)
             AND (
               NOT COALESCE(t.is_private, false)
               OR t.club_id IS NULL
               OR EXISTS (SELECT 1 FROM public.club_members cm
                           WHERE cm.club_id = t.club_id AND cm.user_id = auth.uid()
                             AND cm.status = 'active')
               OR EXISTS (SELECT 1 FROM public.clubs c
                           WHERE c.id = t.club_id
                             AND (c.owner_id = auth.uid() OR c.asset = 'diamonds'))
             )
           )
         )
    INTO v_visible
    FROM public.tournaments t
   WHERE t.id = p_tournament_id;
  IF NOT COALESCE(v_visible, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  SELECT count(*) FILTER (WHERE e.award_kind = 'seat_or_cash')::integer,
         max(e.ticket_value) FILTER (WHERE e.award_kind = 'seat_or_cash'),
         max(e.source_pool),
         COALESCE(max(e.remainder_value), 0),
         min(e.position) FILTER (WHERE e.remainder_value > 0)
    INTO v_seats, v_ticket, v_pool, v_remainder, v_remainder_position
    FROM public.tournament_satellite_entitlements e
   WHERE e.tournament_id = p_tournament_id;

  IF v_pool IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'ready', false);
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'ready', true,
    'seats', v_seats,
    'ticket_value', COALESCE(v_ticket, 0),
    'source_pool', v_pool,
    'remainder_value', v_remainder,
    'remainder_position', v_remainder_position
  );
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_award_plan(uuid) IS
  'Read-only: the frozen satellite award plan (seats, ticket value, final pool, leftover and the place it pays) for a tournament the caller may read. ready=false until entry closes. Read by the Club Arena Rewards tab.';

-- Signed-in players and the engine only (a guest cannot play a satellite).
REVOKE ALL ON FUNCTION public.fn_ca_satellite_award_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_award_plan(uuid) TO authenticated, service_role;

-- Runs the new body once over an unknown event (the visibility refusal) and,
-- when one exists, over a frozen plan (the plan read), then always unwinds.
-- @probe-for: public.fn_ca_satellite_award_plan
DO $probe$
DECLARE
  v_id uuid;
BEGIN
  PERFORM public.fn_ca_satellite_award_plan(gen_random_uuid());
  SELECT e.tournament_id INTO v_id FROM public.tournament_satellite_entitlements e LIMIT 1;
  IF v_id IS NOT NULL THEN
    PERFORM public.fn_ca_satellite_award_plan(v_id);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
