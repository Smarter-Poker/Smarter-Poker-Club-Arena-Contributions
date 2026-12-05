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
