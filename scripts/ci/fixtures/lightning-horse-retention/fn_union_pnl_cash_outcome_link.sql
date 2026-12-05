CREATE OR REPLACE FUNCTION public.fn_union_pnl_cash_outcome_link(o union_pnl_cash_outcomes)
 RETURNS SETOF union_pnl_cash_outcome_link_resolutions
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT r.* FROM public.union_pnl_cash_outcome_link_resolutions r
 WHERE r.table_id=o.table_id AND r.hand_number=o.hand_number AND r.hand_id=o.hand_id
  AND r.outcome_payload_hash=o.payload_hash AND r.outcome_evidence_md5=md5(o.evidence::text) AND r.proof_md5=md5(r.proof::text)
$function$
