-- @live-proof: (SELECT position('IF (p_places ? (r->>''user_id''))' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))>0 AND position('OR (p_places ? h.user_id::text)' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))>0)
-- 20261202003500_promo_integrity_hand_accepts_only_dealt_participants.sql
--
-- RECONCILED WITH CONCURRENT 20261202003458 (#12515, 2026-12-02 04:11 UTC)
--
-- PR #12515 (20261202003458_promo_integrity_accept_hand_skips_seated_non_participants.sql)
-- and PR #12525 (this file) both merged in the 22:10 America/Chicago window to
-- fix the exact same root cause in public.fn_ca_promo_integrity_accept_hand
-- (table 37dc02e9 hand #61654815 / CA-5275F332 / BUG-F2097553 / 7cba5bcb).
--
-- 20261202003458 installed first at 04:11:39 UTC and already patched
-- public.fn_ca_promo_integrity_accept_hand with a strictly more conservative
-- fail-closed guard (skipping seated non-participants while still raising
-- held_original_hand_participant_missing if a missing player appears in
-- p_places, contributions, or returned_uncalled).
--
-- Because this file was never installed (refused on preimage mismatch after
-- 20261202003458 landed), fixing it in place turns it into an idempotent guard
-- verifying that 20261202003458's seated-non-participant fix is live without
-- overwriting it, unblocking 20261202003510 (certifying stranded hand #61654815)
-- and 20261202003520 (returning-player rejoin floor).
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $verify$
DECLARE
  sig constant regprocedure := 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure;
  d text;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'promo_integrity_accept_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF position('IF (p_places ? (r->>''user_id''))' IN d) = 0
     OR position('OR (p_places ? h.user_id::text)' IN d) = 0
     OR position('held_original_hand_participant_missing' IN d) = 0 THEN
    RAISE EXCEPTION 'promo_integrity_accept_nonparticipant_fix_missing: %', md5(d);
  END IF;
END $verify$;

-- @probe-for: public.fn_ca_promo_integrity_accept_hand
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_integrity_accept_hand(
    gen_random_uuid(),
    gen_random_uuid(),
    '[]'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    0
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
