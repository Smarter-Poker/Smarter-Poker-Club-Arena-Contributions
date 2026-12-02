-- @live-proof: (SELECT position('c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))>0 AND position('h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)','EXECUTE') AND NOT has_function_privilege('service_role','public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)','EXECUTE'))
-- 20261202060724_promo_integrity_scopes_custody_to_players_hand_place.sql
--
-- HARDENING (post-CA-5275F332 / BUG-F2097553 audit, 2026-12-02)
--
-- WHY IT COULD STILL BREAK:
--   public.fn_ca_promo_integrity_accept_hand filtered ca_promo_integrity_custody
--   by (entity_id = p_table OR entity_id IN (SELECT value::uuid FROM jsonb_each_text(p_places)))
--   in its early-return guard, its FOR UPDATE case lock, and its positions query.
--
--   1. Multi-table / Lightning PK crash (23505): ca_promo_integrity_hand_funding
--      has PRIMARY KEY (hand_id, club_id, user_id). When a dealt player X holds
--      integrity custody at both their own hand place place(X) and another dealt
--      player Y's place place(Y) in p_places, positions returned two rows for X
--      and the second INSERT crashed hand settlement with duplicate key 23505.
--   2. Cross-table custody corruption: when dealt player X played clean chips at
--      place(X) while holding custody at another player Y's place(Y), positions
--      loaded X's custody from place(Y) and applied this hand's stack/loss to
--      the wrong table (or raised restricted_hand_principal_exceeds_original_stack).
--   3. Unnecessary locks: FOR UPDATE locked ca_promo_integrity_cases belonging to
--      uninvolved seated non-participants.
--
-- WHAT THIS CHANGES:
--   Match public.fn_ca_promo_accept_cash_hand: scope every custody lookup (early
--   return, FOR UPDATE lock, and positions) to each user's single deterministic
--   hand place COALESCE((p_places->>user_id::text)::uuid, p_table) AND require
--   hand involvement (present in p_stacks, p_places, non-zero contributions, or
--   non-zero returned_uncalled). Preserves 20261202003458's fail-closed refusal
--   for any undealt player appearing in p_places, contributions, or
--   returned_uncalled, while making cross-table matches and 23505 impossible.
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
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))$o1$;
  n1 text := $n1$ IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))$n1$;
  o2 text := $o2$ PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND (h.entity_id=p_table OR h.entity_id IN(SELECT value::uuid FROM jsonb_each_text(p_places))) AND h.amount>0)
  ORDER BY c.id FOR UPDATE;$o2$;
  n2 text := $n2$ PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table) AND h.amount>0
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))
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
  WHERE c.kind='table_stack' AND c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)
   AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=c.user_id::text)
     OR (p_places ? c.user_id::text)
     OR COALESCE((p_facts->'contributions'->>c.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>c.user_id::text)::numeric,0)<>0
   )
  GROUP BY c.club_id,c.user_id,c.entity_id) q;$n3$;
  d text;
  before jsonb;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF md5(d) <> '88eafd8c0022ee30d08c206d9b6aeb98' THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_preimage_refused: %', md5(d);
  END IF;
  IF (length(d) - length(replace(d, o1, ''))) / length(o1) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_anchor1_refused';
  END IF;
  IF (length(d) - length(replace(d, o2, ''))) / length(o2) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_anchor2_refused';
  END IF;
  IF (length(d) - length(replace(d, o3, ''))) / length(o3) <> 1 THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_anchor3_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO before FROM pg_proc p WHERE p.oid = sig;
  d := replace(replace(replace(d, o1, n1), o2, n2), o3, n3);
  EXECUTE d;
  d := pg_get_functiondef(sig);
  IF position('c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)' IN d) = 0
     OR position('h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)' IN d) = 0
     OR position('IF (p_places ? (r->>''user_id''))' IN d) = 0
     OR position('held_original_hand_participant_missing' IN d) = 0 THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_postimage_refused';
  END IF;
  IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
        FROM pg_proc p WHERE p.oid = sig) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'promo_integrity_place_scope_security_refused';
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
