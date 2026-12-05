-- 20261205145751_a_pool_certified_lightning_hand_ages_out.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Horse-only Lightning cash hands were never pruned by the eight-day horse
-- retention (CLAUDE.md 10.5 ruling 1). Production, 2026-12-05: about 3.5M
-- Lightning hands since 2026-10-15 sat in hand_history and
-- hand_atomic_commits, and the retention cursor spent five days per pass
-- re-reading them.
--
-- The cause, read from rows: sp_prune_hand_history admits a horse cash hand
-- only when smarter_private.horse_cash_retention_accounting_ready says its
-- accounting is certified, and that gate knew one basis, the dealt-chair
-- manifest (receipt status 'captured'). A Lightning hand cannot have one: its
-- players hold pool reservations, not chairs, so fn_lightning_settle_hand
-- sends no funding_manifest_id and fn_cash_accept_hand_provenance records the
-- receipt as 'uncertified' / ["original_dealt_manifest_missing"] by design.
-- Its certification is a second, established basis: the proven lightning_pool
-- resolution fn_lightning_record_original_pnl writes in the settling
-- transaction (20261019194126), which the weekly union reader
-- (fn_union_pnl_linked_cash_outcomes) and smarter_private.cash_hand_certification
-- (20261119052600) already accept. Measured: every Lightning hand settled
-- 2026-10-15 .. 2026-12-05 has that resolution; the 27-a-day remainder in the
-- window are non-Lightning private-table hands. So the union invoices and Club
-- Data already count these hands; the gate simply never learned the basis.
--
-- The fix is in the gate. A receipt of exactly the Lightning shape, for a
-- settled Lightning hand, is accounting-ready only through
-- smarter_private.horse_lightning_retention_accounting_ready, which requires:
--   * every original guard the dealt-chair path keeps (no human, no
--     tournament, original request, F06 cards and movement boundary, not
--     reported, no BBJ payout, no projection outbox, no pending knockout);
--   * the exactly linked lightning_pool resolution (fn_union_pnl_cash_outcome_link:
--     hand, payload hash, outcome evidence md5, proof md5), proven, ready,
--     basis-certified, every player included;
--   * fn_lightning_original_pnl_proof, re-run on the original rows now,
--     reproducing the recorded proof md5 byte for byte;
--   * no participant booked to the union itself: for those (Oct 26 .. Nov 1)
--     original_lightning_funding_owner_evidence re-reads the hand's history
--     row whenever its week is read, so that history stays;
--   * the final settlement claim with its original request, and no sealed key
--     certificate (a Lightning hand never gets one).
-- Anything else returns false and the hand stays, exactly as today. The
-- dealt-chair path is byte-identical below the new branch.
--
-- Nothing is written: no receipt, resolution, outcome, certificate, ledger,
-- wallet, rake, policy or schedule row. No settled record changes. Closed
-- weeks read the same rows they read today. The existing retention then ages
-- the certified hands out on its own pass.
--
-- Only pg_proc is touched (no hot-table lock): no install window.
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.horse_cash_retention_accounting_ready(uuid,bigint)'::regprocedure))='a049217de017c123b3f1e5e627cc0bd5' AND md5(pg_get_functiondef('smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint)'::regprocedure))='0ba1dab19ffb8f03752f31ee3b431b96'

BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

DO $pre$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.horse_cash_retention_accounting_ready(uuid,bigint)'::regprocedure))
  IS DISTINCT FROM '508d86122924b351e8b04a588f8bc894' THEN
  RAISE EXCEPTION 'lightning_retention_gate_preimage_changed' USING ERRCODE='55000'; END IF;
 IF to_regprocedure('smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint)') IS NOT NULL THEN
  RAISE EXCEPTION 'lightning_retention_helper_already_installed' USING ERRCODE='55000'; END IF;
END $pre$;

CREATE FUNCTION smarter_private.horse_lightning_retention_accounting_ready(p_table uuid, p_number bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE p public.cash_hand_provenance_receipts; o public.union_pnl_cash_outcomes;
 r public.union_pnl_cash_outcome_link_resolutions; k public.settlement_idempotency_keys;
BEGIN
 SELECT * INTO p FROM public.cash_hand_provenance_receipts WHERE table_id=p_table AND hand_number=p_number;
 -- The receipt is exactly the Lightning shape fn_cash_accept_hand_provenance
 -- writes, for a hand nobody human was dealt into, with the same original
 -- request, card, movement, report, jackpot, projection and knockout guards
 -- the dealt-chair path keeps.
 IF NOT FOUND OR p.manifest_id IS NOT NULL OR p.status IS DISTINCT FROM 'uncertified'
 OR p.issues IS DISTINCT FROM '["original_dealt_manifest_missing"]'::jsonb
 OR p.accepted_request#>'{hand_row,has_human}' IS DISTINCT FROM 'false'::jsonb
 OR p.accepted_request#>'{hand_row,tournament_id}' IS DISTINCT FROM 'null'::jsonb
 OR NOT smarter_private.horse_cash_retained_request_matches(p_table,p_number,p.payload_hash,p.accepted_request)
 OR smarter_private.f06_hand_cards_unresolved(p_table,p_number)
 OR smarter_private.f06_movement_boundary_retained(p_table,p_number)
 OR NOT EXISTS(SELECT 1 FROM public.lightning_hand lh WHERE lh.host_table_id=p_table AND lh.hand_number=p_number
  AND lh.hand_history_id=p.hand_id AND lh.settled_at IS NOT NULL AND lh.voided_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.hand_history h WHERE h.id=p.hand_id AND (h.has_human IS DISTINCT FROM false OR h.reported IS true))
 OR EXISTS(SELECT 1 FROM public.bbj_payouts b WHERE b.table_id=p_table AND b.hand_number=p_number)
 OR EXISTS(SELECT 1 FROM public.hand_projection_outbox x WHERE x.hand_id=p.hand_id)
 OR EXISTS(SELECT 1 FROM public.tournament_knockout_candidates t WHERE t.hand_id=p.hand_id AND t.state='pending')
 OR NOT pg_input_is_valid(p.atomic_receipt#>>'{stack_result,hand_id}','uuid') THEN RETURN false; END IF;
 -- The certification is the hand's exactly linked, proven lightning_pool
 -- resolution: the row the weekly union reader joins (same hand, payload
 -- hash, outcome evidence md5 and proof md5).
 SELECT * INTO o FROM public.union_pnl_cash_outcomes WHERE table_id=p_table AND hand_number=p_number;
 IF NOT FOUND OR (o.hand_id,o.payload_hash) IS DISTINCT FROM (p.hand_id,p.payload_hash) THEN RETURN false; END IF;
 SELECT * INTO r FROM public.fn_union_pnl_cash_outcome_link(o);
 IF NOT FOUND OR r.roster_source IS DISTINCT FROM 'lightning_pool' OR r.manifest_id IS NOT NULL
 OR r.proof->>'status' IS DISTINCT FROM 'proven'
 OR r.evidence->>'status' IS DISTINCT FROM 'ready' OR r.evidence->'basis_certified' IS DISTINCT FROM 'true'::jsonb
 OR r.evidence->'all_players_included' IS DISTINCT FROM 'true'::jsonb
 OR r.evidence->'game_scope' IS DISTINCT FROM r.game_scope
 OR jsonb_typeof(r.evidence->'participants') IS DISTINCT FROM 'array'
 OR jsonb_array_length(r.evidence->'participants') NOT BETWEEN 2 AND 10
 -- A result booked to the union itself (Oct 26 - Nov 1) is re-read by
 -- original_lightning_funding_owner_evidence from this hand's history row
 -- every time its week is read, so that history is kept.
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.evidence->'participants') q
  WHERE q->>'ownership_scope'='original_lightning_pool_session' AND q->>'earning_club_id'=r.game_scope->>'game_union_id')
 THEN RETURN false; END IF;
 -- The platform's own certification, re-run on the original rows now, must
 -- reproduce the recorded proof byte for byte before those rows can go.
 IF md5(public.fn_lightning_original_pnl_proof(p_table,p_number)::text) IS DISTINCT FROM r.proof_md5 THEN RETURN false; END IF;
 -- The settlement claim is final and still carries its original request.
 SELECT * INTO k FROM public.settlement_idempotency_keys WHERE table_id=p_table AND hand_id=(p.atomic_receipt#>>'{stack_result,hand_id}')::uuid;
 IF NOT FOUND OR k.status IS DISTINCT FROM 'succeeded' OR k.error IS NOT NULL OR k.completed_at IS NULL
 OR NOT isfinite(k.completed_at) OR k.result IS DISTINCT FROM p.atomic_receipt->'stack_result' OR NOT k.result ? 'request'
 OR EXISTS(SELECT 1 FROM smarter_private.horse_settlement_key_certificates c WHERE c.table_id=p_table AND c.stack_hand_id=k.hand_id)
 THEN RETURN false; END IF;
 RETURN true;
END $function$
;

CREATE OR REPLACE FUNCTION smarter_private.horse_cash_retention_accounting_ready(p_table uuid, p_number bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE p public.cash_hand_provenance_receipts; m public.cash_hand_participant_manifests;
 k public.settlement_idempotency_keys; sealed smarter_private.horse_settlement_key_certificates; evidence jsonb;
BEGIN
 SELECT * INTO p FROM public.cash_hand_provenance_receipts WHERE table_id=p_table AND hand_number=p_number;
 -- Only a verified tournament owner or the explicit unattached fixture may
 -- have no cash receipt. A missing cash/unknown owner stays original evidence.
 IF NOT FOUND THEN RETURN p_table IS NULL OR EXISTS(SELECT 1 FROM public.tables t WHERE t.id=p_table AND t.tournament_id IS NOT NULL); END IF;
 -- A Lightning hand has no dealt-chair manifest by design: its players hold
 -- pool reservations. Its certification is its proven lightning_pool link
 -- (20261019194126); only that basis, re-proved live, ages it out.
 IF p.manifest_id IS NULL AND p.status='uncertified'
  AND p.issues='["original_dealt_manifest_missing"]'::jsonb
  AND EXISTS(SELECT 1 FROM public.lightning_hand lh WHERE lh.host_table_id=p_table AND lh.hand_number=p_number) THEN
  RETURN smarter_private.horse_lightning_retention_accounting_ready(p_table,p_number);
 END IF;
 IF p.status IS DISTINCT FROM 'captured' OR p.funding_provenance_complete IS NOT TRUE
 OR p.all_players_included IS NOT TRUE OR p.issues IS DISTINCT FROM '[]'::jsonb
 OR p.accepted_request#>'{hand_row,has_human}' IS DISTINCT FROM 'false'::jsonb
 OR p.accepted_request#>'{hand_row,tournament_id}' IS DISTINCT FROM 'null'::jsonb
 OR NOT smarter_private.horse_cash_retained_request_matches(p_table,p_number,p.payload_hash,p.accepted_request)
 OR smarter_private.f06_hand_cards_unresolved(p_table,p_number)
 OR smarter_private.f06_movement_boundary_retained(p_table,p_number)
 OR EXISTS(SELECT 1 FROM public.hand_history h WHERE h.id=p.hand_id AND (h.has_human IS DISTINCT FROM false OR h.reported IS true))
 OR EXISTS(SELECT 1 FROM public.bbj_payouts b WHERE b.table_id=p_table AND b.hand_number=p_number)
 OR EXISTS(SELECT 1 FROM public.hand_projection_outbox o WHERE o.hand_id=p.hand_id)
 OR EXISTS(SELECT 1 FROM public.tournament_knockout_candidates t WHERE t.hand_id=p.hand_id AND t.state='pending')
 THEN RETURN false; END IF;
 SELECT * INTO m FROM public.cash_hand_participant_manifests WHERE id=p.manifest_id AND table_id=p_table AND hand_number=p_number;
 IF NOT FOUND OR m.funding_provenance_complete IS NOT TRUE OR m.issues IS DISTINCT FROM '[]'::jsonb
 OR jsonb_typeof(m.participants) IS DISTINCT FROM 'array' OR jsonb_array_length(m.participants) NOT BETWEEN 2 AND 10
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(m.participants) x WHERE x->'is_horse' IS DISTINCT FROM 'true'::jsonb)
 OR NOT EXISTS(SELECT 1 FROM public.union_pnl_cash_outcomes o WHERE o.table_id=p_table AND o.hand_number=p_number
  AND (o.hand_id,o.payload_hash,o.game_scope) IS NOT DISTINCT FROM (p.hand_id,p.payload_hash,p.game_scope)
  AND o.evidence->>'status'='ready' AND o.evidence->'basis_certified'='true'::jsonb AND o.evidence->'all_players_included'='true'::jsonb)
 OR NOT pg_input_is_valid(p.atomic_receipt#>>'{stack_result,hand_id}','uuid') THEN RETURN false; END IF;
 SELECT * INTO k FROM public.settlement_idempotency_keys WHERE table_id=p_table AND hand_id=(p.atomic_receipt#>>'{stack_result,hand_id}')::uuid;
 IF NOT FOUND OR k.status IS DISTINCT FROM 'succeeded' OR k.error IS NOT NULL OR k.completed_at IS NULL
 OR NOT isfinite(k.completed_at) THEN RETURN false; END IF;
 SELECT * INTO sealed FROM smarter_private.horse_settlement_key_certificates WHERE table_id=p_table AND stack_hand_id=k.hand_id;
 IF FOUND THEN
  IF (sealed.history_hand_id,sealed.hand_number,sealed.manifest_id) IS DISTINCT FROM (p.hand_id,p_number,p.manifest_id)
  OR encode(extensions.digest(convert_to((p.atomic_receipt->'stack_result')::text,'UTF8'),'sha256'),'hex') IS DISTINCT FROM sealed.original_result_sha256
  OR encode(extensions.digest(convert_to(smarter_private.horse_settlement_original_result(p_table,k.hand_id,k.result)::text,'UTF8'),'sha256'),'hex') IS DISTINCT FROM sealed.original_result_sha256
  THEN RETURN false; END IF;
 ELSE
  IF k.result IS DISTINCT FROM p.atomic_receipt->'stack_result' OR NOT k.result ? 'request' THEN RETURN false; END IF;
 END IF;
 evidence:=public.fn_pnl_cash_hand_evidence(p_table,p_number);
 IF evidence->>'status' IS DISTINCT FROM 'ready' OR evidence->'basis_certified' IS DISTINCT FROM 'true'::jsonb
 OR evidence->'all_players_included' IS DISTINCT FROM 'true'::jsonb
 OR (sealed.table_id IS NOT NULL AND encode(extensions.digest(convert_to(evidence::text,'UTF8'),'sha256'),'hex') IS DISTINCT FROM sealed.accounting_evidence_sha256)
 THEN RETURN false; END IF;
 RETURN true;
END $function$
;

ALTER FUNCTION smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.horse_cash_retention_accounting_ready(uuid,bigint) FROM PUBLIC;

-- Both bodies run before COMMIT, on the newest settled Lightning hand (the
-- full path) and on a hand that does not exist (the refusal path).
-- @probe-for: smarter_private.horse_lightning_retention_accounting_ready
DO $probe$
BEGIN
  PERFORM smarter_private.horse_lightning_retention_accounting_ready(h.host_table_id,h.hand_number)
     FROM (SELECT lh.host_table_id,lh.hand_number FROM public.lightning_hand lh
            WHERE lh.formed_at>now()-interval '30 days' AND lh.hand_number IS NOT NULL AND lh.settled_at IS NOT NULL
            ORDER BY lh.formed_at DESC LIMIT 1) h;
  PERFORM smarter_private.horse_lightning_retention_accounting_ready('00000000-0000-4000-8000-000000000000'::uuid,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.horse_cash_retention_accounting_ready
DO $probe$
BEGIN
  PERFORM smarter_private.horse_cash_retention_accounting_ready(h.host_table_id,h.hand_number)
     FROM (SELECT lh.host_table_id,lh.hand_number FROM public.lightning_hand lh
            WHERE lh.formed_at>now()-interval '30 days' AND lh.hand_number IS NOT NULL AND lh.settled_at IS NOT NULL
            ORDER BY lh.formed_at DESC LIMIT 1) h;
  PERFORM smarter_private.horse_cash_retention_accounting_ready('00000000-0000-4000-8000-000000000000'::uuid,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.horse_cash_retention_accounting_ready(uuid,bigint)'::regprocedure))
  IS DISTINCT FROM 'a049217de017c123b3f1e5e627cc0bd5'
 OR md5(pg_get_functiondef('smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint)'::regprocedure))
  IS DISTINCT FROM '0ba1dab19ffb8f03752f31ee3b431b96' THEN
  RAISE EXCEPTION 'lightning_retention_postimage_differs' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE oid IN('smarter_private.horse_cash_retention_accounting_ready(uuid,bigint)'::regprocedure,
   'smarter_private.horse_lightning_retention_accounting_ready(uuid,bigint)'::regprocedure)
   AND (proowner<>'postgres'::regrole OR NOT prosecdef OR proacl::text IS DISTINCT FROM '{postgres=X/postgres}')) THEN
  RAISE EXCEPTION 'lightning_retention_authority_differs' USING ERRCODE='55000'; END IF;
END $post$;

COMMIT;
