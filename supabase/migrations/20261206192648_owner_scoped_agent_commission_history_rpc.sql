-- 20261206192648_owner_scoped_agent_commission_history_rpc.sql
--
-- WHAT THIS CHANGES, AND WHY
--
-- public.v_agent_commissions is a security_invoker view over public.agent_commissions,
-- where RLS policy agent_reads_own_commissions admits only `user_id = auth.uid()`.
-- Club owners, co-owners, and admins opening CommissionHistoryModal for an agent in
-- AgentManagementPage therefore read zero rows (or hit RLS filtering) when querying
-- v_agent_commissions directly from the browser.
--
-- This migration adds public.get_club_agent_commission_history(uuid, uuid, timestamptz, integer),
-- a read-only STABLE SECURITY DEFINER RPC with a pinned search_path (public, pg_temp) that:
--   1. Rejects unauthenticated callers (auth.uid() IS NULL) with SQLSTATE 42501.
--   2. Authorizes only the agent themselves (auth.uid() = p_agent_user_id), the club
--      owner (clubs.owner_id = auth.uid()), or an active club staff member
--      (club_members.role IN ('owner', 'co_owner', 'admin') with active membership).
--   3. Clamps p_limit to [1, 200] and reads public.v_agent_commissions ordered by
--      created_at DESC scoped to (p_club_id, p_agent_user_id, p_since).
--   4. Revokes execution from PUBLIC and anon and grants EXECUTE only to authenticated.
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.get_club_agent_commission_history(uuid, uuid, timestamptz, integer);
--
-- @live-proof: (to_regprocedure('public.get_club_agent_commission_history(uuid,uuid,timestamp with time zone,integer)') IS NOT NULL AND NOT has_function_privilege('public', to_regprocedure('public.get_club_agent_commission_history(uuid,uuid,timestamp with time zone,integer)'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.get_club_agent_commission_history(uuid,uuid,timestamp with time zone,integer)'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('public.get_club_agent_commission_history(uuid,uuid,timestamp with time zone,integer)'), 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.get_club_agent_commission_history(
  p_club_id uuid,
  p_agent_user_id uuid,
  p_since timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  id uuid,
  created_at timestamptz,
  source_type text,
  amount numeric,
  notes text,
  settled_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 200);
  v_authorized boolean := false;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_club_id IS NULL OR p_agent_user_id IS NULL THEN
    RAISE EXCEPTION 'club_id and agent_user_id are required' USING ERRCODE = '22023';
  END IF;

  IF v_caller = p_agent_user_id THEN
    v_authorized := true;
  ELSIF EXISTS (
    SELECT 1
      FROM public.clubs c
     WHERE c.id = p_club_id
       AND c.owner_id = v_caller
  ) OR EXISTS (
    SELECT 1
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.user_id = v_caller
       AND cm.role IN ('owner', 'co_owner', 'admin')
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status, 'active') = 'active'
  ) THEN
    v_authorized := true;
  END IF;

  IF NOT v_authorized THEN
    RAISE EXCEPTION 'not authorized to view agent commission history for this club'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    v.id,
    v.created_at,
    v.source_type,
    v.amount,
    v.notes,
    v.settled_at
  FROM public.v_agent_commissions v
  WHERE v.club_id = p_club_id
    AND v.user_id = p_agent_user_id
    AND (p_since IS NULL OR v.created_at >= p_since)
  ORDER BY v.created_at DESC
  LIMIT v_limit;
END;
$function$;

COMMENT ON FUNCTION public.get_club_agent_commission_history(uuid, uuid, timestamptz, integer) IS
  'Owner/admin/self-scoped reader over v_agent_commissions for CommissionHistoryModal (clamped to 1..200 rows).';

REVOKE ALL ON FUNCTION public.get_club_agent_commission_history(uuid, uuid, timestamptz, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_club_agent_commission_history(uuid, uuid, timestamptz, integer)
  TO authenticated;

-- @probe-for: public.get_club_agent_commission_history
DO $probe$
DECLARE
  v_sig regprocedure := 'public.get_club_agent_commission_history(uuid,uuid,timestamptz,integer)'::regprocedure;
  v_club uuid := gen_random_uuid();
  v_agent uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_refused boolean := false;
BEGIN
  -- 1. Verify privilege boundaries
  IF has_function_privilege('public', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'probe: PUBLIC must not hold EXECUTE on get_club_agent_commission_history';
  END IF;
  IF has_function_privilege('anon', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'probe: anon must not hold EXECUTE on get_club_agent_commission_history';
  END IF;
  IF NOT has_function_privilege('authenticated', v_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'probe: authenticated must hold EXECUTE on get_club_agent_commission_history';
  END IF;

  -- 2. Unauthenticated caller (auth.uid() IS NULL) must be refused with 42501
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM * FROM public.get_club_agent_commission_history(v_club, v_agent, NULL, 10);
  EXCEPTION WHEN insufficient_privilege THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'probe: unauthenticated caller was not refused';
  END IF;

  -- 3. Unauthorized authenticated caller must be refused with 42501
  v_refused := false;
  PERFORM set_config('request.jwt.claim.sub', v_stranger::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM * FROM public.get_club_agent_commission_history(v_club, v_agent, NULL, 10);
  EXCEPTION WHEN insufficient_privilege THEN
    v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'probe: unauthorized caller was not refused';
  END IF;

  -- 4. Self-authorized caller executes full query plan against v_agent_commissions
  PERFORM set_config('request.jwt.claim.sub', v_agent::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  PERFORM * FROM public.get_club_agent_commission_history(v_club, v_agent, now() - interval '7 days', 50);
  PERFORM * FROM public.get_club_agent_commission_history(v_club, v_agent, NULL, 999);

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
