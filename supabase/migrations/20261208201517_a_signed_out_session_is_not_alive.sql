-- 20261208201517_a_signed_out_session_is_not_alive.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A SIGNED-OUT SESSION IS NOT ALIVE (2026-12-08). Security review F2.6.
-- Definition read from production's catalog on 2026-12-08.
--
-- WHAT WAS WRONG:
--   fn_ca_player_session_live(user, session) answered "alive" for every user
--   with no row in ca_player_session_revocations, whatever the session. Only
--   the single-device claim and an admin force-logout write that table, so an
--   ordinary sign-out or a password change left a copied access token working
--   on every caller that asks this function until the token expired: the
--   World Hub API (src/lib/horses/playerSessionAccess.mjs, used by
--   src/lib/serverAuth.js), the Club Arena engine (PlayerSessionAccess.ts),
--   the private record gateway (fn_ca_private_record_gateway_session_live) and
--   Commander's JWT-derived staff sessions (platformSessionVerdict).
--
-- WHAT THIS CHANGES:
--   A token that carries a session id is alive only while auth.sessions still
--   holds that session for that user and it has not passed not_after. Supabase
--   deletes the row on sign-out and when it ends a session, so the copied
--   token stops at once. One primary-key lookup (auth.sessions_pkey).
--   A token without a session id is answered exactly as before (alive unless
--   the account carries a revocation row), so older tokens and server-minted
--   tokens keep working.
--
-- CALLERS TRACED (2026-12-08): the four above; each maps false to "revoked"
--   and an error or non-boolean to "unknown". The PostgREST pre-request hook
--   (smarter_private.fn_smarter_data_api_pre_request) asks this function only
--   for an account with a revocation row; it is unchanged here (see the
--   changelog for the follow-up).
--
-- Signature, owner, search_path, SECURITY DEFINER and grants are unchanged.
-- No table is touched. periodic-work: none added.
--
-- @replaces-md5: public.fn_ca_player_session_live(uuid,uuid)=f91ab698ccdeff0e5465cb661cf1a547
-- @live-proof: position('WHEN p_session_id IS NULL' IN pg_get_functiondef('public.fn_ca_player_session_live(uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_player_session_live(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_player_session_live(uuid,uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_player_session_live(uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'f91ab698ccdeff0e5465cb661cf1a547' THEN
    RAISE EXCEPTION 'SESSION_LIVENESS_PREIMAGE_CHANGED: fn_ca_player_session_live is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END
$pin$;

CREATE OR REPLACE FUNCTION public.fn_ca_player_session_live(p_user_id uuid, p_session_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'auth', 'public'
AS $function$
 -- 2026-12-08 (F2.6): a token that names its session is alive only while that
 -- session exists; a token without one keeps the revocation-row answer.
 SELECT CASE
   WHEN p_session_id IS NULL THEN
     NOT EXISTS(SELECT 1 FROM public.ca_player_session_revocations WHERE user_id=p_user_id)
   ELSE
     EXISTS(SELECT 1 FROM auth.sessions WHERE id=p_session_id AND user_id=p_user_id
       AND (not_after IS NULL OR not_after>statement_timestamp()))
 END;
$function$;

DO $post$
BEGIN
  IF has_function_privilege('authenticated', 'public.fn_ca_player_session_live(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_player_session_live(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'SESSION_LIVENESS_POSTCONDITION: a browser role can ask fn_ca_player_session_live';
  END IF;
  IF (SELECT NOT prosecdef OR proowner <> 'postgres'::regrole FROM pg_proc
       WHERE oid = 'public.fn_ca_player_session_live(uuid,uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'SESSION_LIVENESS_POSTCONDITION: owner or security changed';
  END IF;
END
$post$;

-- The grants production already holds, stated so no role can inherit more.
REVOKE ALL ON FUNCTION public.fn_ca_player_session_live(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_player_session_live(uuid, uuid) TO service_role;

-- @probe-for: public.fn_ca_player_session_live
DO $probe$
BEGIN
  IF public.fn_ca_player_session_live('00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid) THEN
    RAISE EXCEPTION 'SESSION_LIVENESS_POSTCONDITION: an unknown session reads as alive';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
