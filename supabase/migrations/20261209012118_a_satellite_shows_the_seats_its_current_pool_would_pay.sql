-- @live-proof: Measured on production 2026-12-09 01:20 UTC: all 3,136 frozen satellite plans in tournament_satellite_entitlements equal LEAST(field, GREATEST(configured_seats, floor(final_pool / ticket))) seats, GREATEST(round(pool - seats x ticket, 2), 0) left over and left-over place LEAST(seats + 1, field) (place 1 when no seat is funded), from the economics snapshot and the entry-close receipt; while late registration and rebuys were open Rewards could show only the advertised seat count (satellite 414b178c read "1 Seat Advertised" until it froze 19 seats and 2 left over).
-- 20261209012118_a_satellite_shows_the_seats_its_current_pool_would_pay.sql
--
-- A SATELLITE SHOWS THE SEATS ITS CURRENT POOL WOULD PAY (2026-12-09).
--
-- WHAT WAS WRONG: the award plan exists only once entry closes
-- (fn_materialize_satellite_entitlements_locked freezes it). While late
-- registration and rebuys are open nothing told a player how many seats the
-- pool already funds or how far it is from the next one, and every screen fell
-- back to the advertised count.
--
-- WHAT THIS CHANGES:
--   * fn_ca_satellite_plan_from_pool(pool, ticket, configured, field): the
--     materializer's plan formula as one pure function (seats, left over, the
--     place it pays, and how much more pool funds the next seat). The
--     materializer itself is settlement code owned by another lane and is not
--     edited here; the probe below proves this function reproduces every plan
--     the materializer has frozen, and scripts/ci/test-satellite-projection-
--     postgres.py runs the materializer's latest source against it in CI.
--   * fn_ca_satellite_projected_plan(tournament): read-only, the plan the pool
--     would freeze to now, from the same frozen economics snapshot. After entry
--     closes it reads the receipt's final pool, so it equals the frozen plan.
--     Same visibility rule as fn_ca_satellite_award_plan.
--
-- No table DDL, no lock on a live table, no write. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '15s';

CREATE OR REPLACE FUNCTION public.fn_ca_satellite_plan_from_pool(
  p_pool numeric,
  p_ticket numeric,
  p_configured integer,
  p_field integer
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'seats', s.seats,
    'remainder_value', s.remainder,
    'remainder_position',
      CASE WHEN s.seats > 0 THEN
             CASE WHEN s.remainder > 0 THEN LEAST(s.seats + 1, p_field) END
           WHEN s.pool > 0 THEN 1
      END,
    'next_seat_gap',
      CASE WHEN p_ticket > 0 AND s.seats < GREATEST(p_field, 0)
           THEN GREATEST(round((s.uncapped + 1) * p_ticket - s.pool, 2), 0)
      END
  )
  FROM (
    SELECT c.pool, c.uncapped, c.seats,
           GREATEST(round(c.pool - c.seats * p_ticket, 2), 0) AS remainder
      FROM (
        SELECT b.pool, b.uncapped,
               CASE WHEN p_ticket > 0 THEN LEAST(p_field, b.uncapped) ELSE 0 END AS seats
          FROM (
            SELECT round(COALESCE(p_pool, 0), 2) AS pool,
                   CASE WHEN p_ticket > 0
                        THEN GREATEST(p_configured, floor(round(COALESCE(p_pool, 0), 2) / p_ticket)::integer)
                        ELSE 0 END AS uncapped
          ) b
      ) c
  ) s;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_plan_from_pool(numeric, numeric, integer, integer) IS
  'Pure: the satellite award plan a pool funds (fn_materialize_satellite_entitlements_locked''s formula): seats, left over, the place the left over pays and the pool still needed for the next seat.';

REVOKE ALL ON FUNCTION public.fn_ca_satellite_plan_from_pool(numeric, numeric, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_plan_from_pool(numeric, numeric, integer, integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_satellite_projected_plan(p_tournament_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_visible boolean;
  v_t record;
  v_ticket numeric;
  v_configured integer;
  v_final numeric;
  v_pool numeric;
  v_field integer;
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

  SELECT t.prize_pool, COALESCE(t.prize_pool_finalized, false) AS finalized
    INTO v_t
    FROM public.tournaments t
   WHERE t.id = p_tournament_id;

  SELECT e.ticket_value, e.configured_seats
    INTO v_ticket, v_configured
    FROM public.tournament_satellite_economic_snapshots e
   WHERE e.tournament_id = p_tournament_id;
  IF NOT FOUND THEN
    -- Not a satellite, or not started: there are no frozen economics to
    -- project from, and the advertised count is all that can be said.
    RETURN jsonb_build_object('ok', true, 'ready', false, 'reason', 'start_economics_unproven');
  END IF;

  IF v_t.finalized THEN
    SELECT r.final_prize_pool INTO v_final
      FROM public.tournament_entry_close_receipts r
     WHERE r.tournament_id = p_tournament_id;
  END IF;
  v_pool := round(COALESCE(v_final, v_t.prize_pool, 0), 2);
  SELECT count(*)::integer INTO v_field
    FROM public.tournament_players p
   WHERE p.tournament_id = p_tournament_id;

  RETURN public.fn_ca_satellite_plan_from_pool(v_pool, v_ticket, v_configured, v_field)
    || jsonb_build_object(
         'ok', true,
         'ready', true,
         'provisional', v_final IS NULL,
         'ticket_value', v_ticket,
         'source_pool', v_pool,
         'field', v_field
       );
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_projected_plan(uuid) IS
  'Read-only: the satellite award plan the current pool would freeze to (provisional while entry is open; equal to fn_ca_satellite_award_plan once it closes), for a tournament the caller may read. Read by Club Arena Rewards, the lobby panel, the arena page and the table HUD.';

REVOKE ALL ON FUNCTION public.fn_ca_satellite_projected_plan(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_projected_plan(uuid) TO authenticated, service_role;

-- Runs the new body over an unknown event (the visibility refusal) and over a
-- satellite with economics, then proves the shared formula reproduces every
-- plan the materializer has frozen; any mismatch aborts the migration.
-- @probe-for: public.fn_ca_satellite_projected_plan
DO $probe$
DECLARE
  v_id uuid;
  v_bad integer;
BEGIN
  PERFORM public.fn_ca_satellite_projected_plan(gen_random_uuid());
  SELECT e.tournament_id INTO v_id FROM public.tournament_satellite_economic_snapshots e LIMIT 1;
  IF v_id IS NOT NULL THEN
    PERFORM public.fn_ca_satellite_projected_plan(v_id);
  END IF;

  SELECT count(*)::integer INTO v_bad
    FROM (
      SELECT e.tournament_id,
             count(*) FILTER (WHERE e.award_kind = 'seat_or_cash')::integer AS seats,
             COALESCE(max(e.remainder_value), 0) AS remainder,
             min(e.position) FILTER (WHERE e.remainder_value > 0) AS remainder_position,
             max(e.source_pool) AS pool
        FROM public.tournament_satellite_entitlements e
       GROUP BY e.tournament_id
    ) f
    JOIN public.tournament_satellite_economic_snapshots s USING (tournament_id)
    CROSS JOIN LATERAL public.fn_ca_satellite_plan_from_pool(
      f.pool, s.ticket_value, s.configured_seats,
      (SELECT count(*)::integer FROM public.tournament_players p
        WHERE p.tournament_id = f.tournament_id)) AS plan(v)
   WHERE (plan.v->>'seats')::integer <> f.seats
      OR (plan.v->>'remainder_value')::numeric <> f.remainder
      OR (plan.v->>'remainder_position')::integer IS DISTINCT FROM f.remainder_position;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'satellite projection differs from % frozen plan(s)', v_bad;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
