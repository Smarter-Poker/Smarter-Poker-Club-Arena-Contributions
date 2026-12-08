-- 20261208074742_tournament_cancellation_guards_against_human_registration
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:47:42 UTC.
--
-- ATOMIC NO-HUMAN GUARD FOR DEMAND-GATED TOURNAMENT CANCELLATIONS (2026-12-08).
--
-- Fixes the TOCTOU race where the engine reads zero human entrants and then
-- invokes atomic_cancel_tournament() while a real player registers in between.
-- public.fn_ca_tournament_demand_gate_resolve(p_tournament_id, p_admin_id) takes
-- smarter_private.cancellation_lane(p_tournament_id) and locks the tournament
-- row FOR UPDATE before checking both public.tournament_players (for any
-- non-horse entrant in 'registered'/'playing') and
-- public.tournament_ticket_entry_targets / public.tournament_tickets (for any
-- active ticket targeting this tournament). If a human or pending ticket is
-- present, it returns cancelled=false with reason='human_entered' and leaves
-- the tournament open; otherwise it delegates atomically to
-- public.atomic_cancel_tournament(p_tournament_id, p_admin_id).
--
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT p.prosecdef AND p.proacl::text = '{postgres=X/postgres,service_role=X/postgres}' AND position('cancellation_lane' IN pg_get_functiondef(p.oid)) > 0 AND position('human_entered' IN pg_get_functiondef(p.oid)) > 0 FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_ca_tournament_demand_gate_resolve(uuid,uuid)')), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_demand_gate_resolve(
  p_tournament_id uuid,
  p_admin_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
BEGIN
  IF NOT coalesce(public.fn_caller_is_engine(), false) THEN
    RAISE EXCEPTION 'Engine authority required' USING ERRCODE = '42501';
  END IF;
  IF p_tournament_id IS NULL THEN
    RAISE EXCEPTION 'Tournament id is required' USING ERRCODE = '22004';
  END IF;

  -- Serialize with all tournament registration, ticket, and terminal paths.
  PERFORM smarter_private.cancellation_lane(p_tournament_id);

  SELECT * INTO v_t
    FROM public.tournaments t
   WHERE t.id = p_tournament_id
   -- @lifecycle-exclusive-lock: terminal cancellation guard serializes with registration and atomic_cancel_tournament
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament not found' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.tournament_players tp
      LEFT JOIN public.profiles p ON p.id = tp.user_id
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status IN ('registered', 'playing')
       AND p.is_horse IS DISTINCT FROM true
  ) THEN
    RETURN jsonb_build_object(
      'cancelled', false,
      'fully_settled', false,
      'reason', 'human_entered',
      'tournament_id', p_tournament_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.tournament_ticket_entry_targets et
      JOIN public.tournament_tickets tk ON tk.id = et.ticket_id
     WHERE et.tournament_id = p_tournament_id
       AND tk.status = 'active'
  ) THEN
    RETURN jsonb_build_object(
      'cancelled', false,
      'fully_settled', false,
      'reason', 'ticket_pending',
      'tournament_id', p_tournament_id
    );
  END IF;

  RETURN public.atomic_cancel_tournament(p_tournament_id, p_admin_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_tournament_demand_gate_resolve(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_demand_gate_resolve(uuid, uuid) TO service_role;

-- @probe-for: public.fn_ca_tournament_demand_gate_resolve
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  BEGIN
    PERFORM public.fn_ca_tournament_demand_gate_resolve('00000000-0000-4000-8000-000000000099'::uuid, NULL);
  EXCEPTION WHEN no_data_found THEN
    -- Expected P0002 for nonexistent probe fixture id after auth + cancellation_lane succeeded.
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
