-- @live-proof: (SELECT position('jsonb_array_elements(p_stacks) el WHERE (el->>''user_id'')::uuid=c.user_id' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))>0)
-- 20261202003500_promo_integrity_hand_accepts_only_dealt_participants.sql
--
-- WHAT WAS WRONG (CA-5275F332 / BUG-F2097553, 2026-12-01)
--
-- public.fn_ca_promo_integrity_accept_hand loaded every unreleased
-- ca_promo_integrity_custody row keyed to p_table without restricting the query
-- to players actually dealt into the hand (p_stacks), and then raised
-- held_original_hand_participant_missing whenever any such held player was not
-- in p_stacks.
--
-- On 2026-12-01 20:32 UTC, cash table 37dc02e9-fc0d-4888-bee2-7e0bc372a10d
-- (NLH 0.05/0.10 Classic Main 2) dealt hand #61654815 to eight seats while
-- seat 2 (9e5d90d4-efff-49e8-a93e-29d755eed6ca, holding 4.46 under integrity
-- case b1778b11-4b6a-457c-bf5c-75d4e418086a) was not dealt into that hand.
-- fn_ca_promo_integrity_accept_hand picked up seat 2's untouched custody row,
-- did not find seat 2 in p_stacks, and aborted hand settlement with
-- held_original_hand_participant_missing. That spent the hand's one successor
-- financial claim and froze the table (trapping Slimmons and eight other seats).
--
-- WHAT THIS CHANGES
--
-- Match fn_ca_promo_accept_cash_hand and fn_ca_promo_profit_capture_cash:
-- restrict the early-return check, the FOR UPDATE case lock, and the frozen
-- positions query in fn_ca_promo_integrity_accept_hand to unreleased
-- table_stack custody rows belonging to players actually in p_stacks at their
-- hand place COALESCE((p_places->>(el->>'user_id'))::uuid, p_table).
-- Non-dealt seated players keep their integrity custody completely untouched.
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $install$
DECLARE
  sig constant regprocedure := 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure;
  o1 text := $o1$ IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND (h.entity_id=p_table OR h.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id))$o1$;
  n1 text := $n1$ IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) el WHERE (el->>'user_id')::uuid=h.user_id AND h.entity_id=COALESCE((p_places->>(el->>'user_id'))::uuid,p_table))
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id))$n1$;
  o2 text := $o2$ PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND (h.entity_id=p_table OR h.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places))) AND h.amount>0)
  ORDER BY c.id FOR UPDATE;$o2$;
  n2 text := $n2$ PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) el WHERE (el->>'user_id')::uuid=h.user_id AND h.entity_id=COALESCE((p_places->>(el->>'user_id'))::uuid,p_table)) AND h.amount>0)
  ORDER BY c.id FOR UPDATE;$n2$;
  o3 text := $o3$ SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') INTO positions FROM (
  SELECT c.club_id,c.user_id,c.entity_id,sum(c.amount) AS amount
  FROM public.ca_promo_integrity_custody c
  WHERE c.kind='table_stack' AND (c.entity_id=p_table OR c.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places)))
   AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
  GROUP BY c.club_id,c.user_id,c.entity_id) q;$o3$;
  n3 text := $n3$ SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') INTO positions FROM (
  SELECT c.club_id,c.user_id,c.entity_id,sum(c.amount) AS amount
  FROM public.ca_promo_integrity_custody c
  WHERE c.kind='table_stack' AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) el WHERE (el->>'user_id')::uuid=c.user_id AND c.entity_id=COALESCE((p_places->>(el->>'user_id'))::uuid,p_table))
   AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
  GROUP BY c.club_id,c.user_id,c.entity_id) q;$n3$;
  d text;
  before jsonb;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'promo_integrity_accept_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF md5(d) <> 'c0898357211c5d257f8b7da1c3c234de' THEN
    RAISE EXCEPTION 'promo_integrity_accept_preimage_refused: %', md5(d);
  END IF;
  IF (length(d) - length(replace(d, o1, ''))) / length(o1) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_accept_anchor1_refused';
  END IF;
  IF (length(d) - length(replace(d, o2, ''))) / length(o2) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_accept_anchor2_refused';
  END IF;
  IF (length(d) - length(replace(d, o3, ''))) / length(o3) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_accept_anchor3_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO before FROM pg_proc p WHERE p.oid = sig;
  d := replace(replace(replace(d, o1, n1), o2, n2), o3, n3);
  EXECUTE d;
  d := pg_get_functiondef(sig);
  IF position('jsonb_array_elements(p_stacks) el WHERE (el->>''user_id'')::uuid=c.user_id' IN d) = 0
     OR position('jsonb_array_elements(p_stacks) el WHERE (el->>''user_id'')::uuid=h.user_id' IN d) = 0
     OR position('held_original_hand_participant_missing' IN d) = 0 THEN
    RAISE EXCEPTION 'promo_integrity_accept_postimage_refused';
  END IF;
  IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
        FROM pg_proc p WHERE p.oid = sig) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'promo_integrity_accept_security_refused';
  END IF;
END $install$;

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
