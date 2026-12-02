-- @live-proof: (SELECT position('OR (p_places ? (r->>''user_id''))' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) > 0 AND position('OR (p_places ? h.user_id::text)' IN pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE'))
-- 20261202003458_promo_integrity_accept_hand_skips_seated_non_participants.sql
--
-- A HELD PLAYER SEATED OUTSIDE A HAND NEVER BLOCKS THAT HAND'S SETTLEMENT
-- (Incidents 7cba5bcb & 8d60fbac, 2026-12-01).
--
-- WHAT PRODUCTION SHOWED (2026-12-01 20:32-20:33 UTC):
--   * Cash table 37dc02e9-fc0d-4888-bee2-7e0bc372a10d ("NLH 0.05/0.10 Classic
--     Main 2") dealt hand #61654815 (submission 071d2885-11aa-4cae-bd08-7b4c61e23357)
--     to 8 seated players right after seat 2 cashed out at 20:32:02 UTC.
--   * While hand #61654815 was in flight, player 9e5d90d4 (holding 4.46 chips
--     under ca_promo_integrity_custody case b1778b11) was moved into open seat 2
--     of 37dc02e9, moving their table_stack hold to entity_id = 37dc02e9.
--   * When hand #61654815 committed its 8-player p_stacks,
--     fn_ca_promo_integrity_accept_hand loaded every active table_stack hold at
--     entity_id = p_table (including 9e5d90d4), found s IS NULL in p_stacks, and
--     raised 'held_original_hand_participant_missing'.
--   * All 13 identical replay attempts failed identically, firing both
--     ServerTableEngine.authoritative_hand_unreachable and
--     postHandTasks.hand_history_failed, and leaving hand #61654815 permanently
--     behind its causal barrier so 37dc02e9 could not resume dealing.
--
-- WHY IT BROKE:
--   fn_ca_promo_accept_cash_hand iterates p_stacks (actual hand participants),
--   so a seated player who is sitting out, waiting for big blind, or newly
--   seated mid-hand is never touched. fn_ca_promo_integrity_accept_hand instead
--   iterated every custody row at entity_id = p_table and unconditionally
--   raised 'held_original_hand_participant_missing' whenever a held seat was
--   absent from p_stacks.
--
-- THE FIX (fail-closed preserved):
--   * fn_ca_commit_hand_settlement only mutates table_seats.stack for user_ids
--     present in p_stacks; any player absent from p_stacks with zero pot
--     contribution, zero returned_uncalled, and not in Lightning p_places had
--     no stack change in this hand and keeps their exact table_stack custody.
--   * If a held player IS in p_places (Lightning participant) OR has non-zero
--     contributions / returned_uncalled in p_facts yet is missing from p_stacks,
--     fn_ca_promo_integrity_accept_hand STILL raises
--     'held_original_hand_participant_missing' fail-closed.
--   * The early-return guard also filters custody rows by actual hand
--     involvement (p_stacks, p_places, contributions, returned_uncalled) so a
--     sitting-out held player does not cause unrelated hands to lock cases or
--     write empty integrity receipts.
--
-- Function-only replacement, no table DDL, no hot-table lock. Preserves exact
-- SECURITY DEFINER, search_path, and REVOKE ALL ACLs.
-- Regression: scripts/ci/test-promo-integrity.py (native PG17).

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $fix_promo_integrity_non_participants$
DECLARE
  def text;
  anchor_early constant text := $a$AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id))$a$;
  repl_early constant text := $r$AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))$r$;
  anchor_missing constant text := $a$IF s IS NULL THEN RAISE EXCEPTION 'held_original_hand_participant_missing'; END IF;$a$;
  repl_missing constant text := $r$IF s IS NULL THEN
   IF (p_places ? (r->>'user_id'))
    OR COALESCE((p_facts->'contributions'->>(r->>'user_id'))::numeric,0)<>0
    OR COALESCE((p_facts->'returned_uncalled'->>(r->>'user_id'))::numeric,0)<>0 THEN
    RAISE EXCEPTION 'held_original_hand_participant_missing';
   END IF;
   CONTINUE;
  END IF;$r$;
BEGIN
  SELECT pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure) INTO def;
  IF (length(def) - length(replace(def, anchor_early, ''))) / length(anchor_early) <> 1 THEN
    RAISE EXCEPTION 'integrity_nonparticipant_early_anchor_changed';
  END IF;
  IF (length(def) - length(replace(def, anchor_missing, ''))) / length(anchor_missing) <> 1 THEN
    RAISE EXCEPTION 'integrity_nonparticipant_missing_anchor_changed';
  END IF;
  def := replace(def, anchor_early, repl_early);
  def := replace(def, anchor_missing, repl_missing);
  EXECUTE def;
END $fix_promo_integrity_non_participants$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_integrity_accept_hand
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_integrity_accept_hand(
    gen_random_uuid(),
    gen_random_uuid(),
    '[]'::jsonb,
    '{"contributions":{},"returned_uncalled":{},"insurance":[]}'::jsonb,
    '{}'::jsonb,
    0
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
