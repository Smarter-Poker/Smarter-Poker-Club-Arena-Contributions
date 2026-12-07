-- Approved historical agent commissions name their settled period.
-- A manual commission receipt has a settlement ID belonging to its adjustment.
-- The weekly reader previously understood only the original own-play correction
-- format. A properly documented referral commission could block two statements
-- when posted within the preceding close's one-day reporting grace period.
-- Recognize the precise, immutable approved intent, both wallet legs, and the
-- same club's closed original period. Historical correction receipts remain
-- separate from the original payout and issue no new credit through this reader.
-- @replaces-md5: public.fn_club_weekly_accounting_summary(uuid)=8c6bdafffa86fb6efaebb1613e6cd19a
-- @live-proof: md5(pg_get_functiondef('public.fn_club_weekly_accounting_summary(uuid)'::regprocedure)) = 'a4c1ed51f7b2f6d630c688cdd0bd9a56' AND position('prior-period-agent-commission:' in pg_get_functiondef('public.fn_club_weekly_accounting_summary(uuid)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_weekly_accounting_summary(uuid)'::regprocedure))
      NOT IN ('8c6bdafffa86fb6efaebb1613e6cd19a', 'a4c1ed51f7b2f6d630c688cdd0bd9a56') THEN
    RAISE EXCEPTION 'weekly_accounting_reader_changed_before_original_period_install';
  END IF;
END;
$preimage$;

CREATE OR REPLACE FUNCTION public.fn_club_weekly_accounting_summary(p_period_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_variable
DECLARE period public.settlement_periods%ROWTYPE;close_row public.ca_settlements%ROWTYPE;frozen jsonb;
 scope_kind text;scope_id uuid;run_status text;union_basis numeric:=0;private_basis numeric:=0;private_banked numeric:=0;private_burned numeric:=0;
 expected numeric:=0;received numeric:=0;outgoing numeric:=0;downstream numeric:=0;roles jsonb;down_roles jsonb;
 unknown_roles int;missing_periods int;receipt_issues int;source_issues int:=0;rows_count int;source_count int;stage_count int;
 ledger_ids jsonb;private_ledger_ids jsonb:='[]';source_fingerprint text;quality jsonb;bank record;bank_sources int;bank_sum numeric;bad_sources int;
 ready boolean;close_count int;bank_bad bigint;bank_burned numeric;bank_ids jsonb;
 standalone_funding numeric:=0;standalone_cash numeric;standalone_fees numeric;standalone_expected numeric;
 standalone_key text;standalone_leg public.chip_ledger%ROWTYPE;standalone_legs int;standalone_registers int;
 standalone_ledger_ids jsonb:='[]';standalone_mint_ids jsonb:='[]';
BEGIN
 SELECT * INTO period FROM public.settlement_periods WHERE id=p_period_id;
 IF NOT FOUND OR period.club_id IS NULL THEN RAISE EXCEPTION 'club_accounting_period_missing' USING ERRCODE='22023';END IF;
 IF NOT public.fn_caller_is_engine() AND NOT EXISTS(SELECT 1 FROM public.fn_accounting_party_users('club',period.club_id)u WHERE u.user_id=auth.uid())
  AND (period.union_id IS NULL OR auth.uid() IS NULL OR NOT public.fn_is_union_overseer(period.union_id,auth.uid()))
 THEN RAISE EXCEPTION 'club_accounting_not_authorised' USING ERRCODE='42501';END IF;
 -- Issued statements are historical documents. Never replace their original
 -- accounting basis with later membership, receipts, or agreement changes.
 SELECT i.breakdown INTO frozen FROM public.settlement_invoices i WHERE i.club_id=period.club_id AND i.period_id=period.id
  AND i.invoice_type='club_weekly_accounting' AND i.message_sent;
 IF FOUND THEN RETURN frozen;END IF;
 scope_kind:=CASE WHEN period.union_id IS NULL THEN 'club' ELSE 'union' END;scope_id:=COALESCE(period.union_id,period.club_id);
 SELECT r.status INTO run_status FROM public.union_accounting_runs r WHERE r.period_start=period.start_at AND r.period_end=period.end_at
  AND (r.union_id=period.union_id OR (period.union_id IS NULL AND r.union_id IS NULL AND to_jsonb(r)->>'standalone_club_id'=period.club_id::text));
 IF period.union_id IS NOT NULL THEN
  SELECT count(*) INTO close_count FROM public.ca_settlements s WHERE s.union_id=period.union_id AND s.settlement_type='union_rakeback_close'
   AND s.state='final' AND s.external_ref=period.union_id::text||':'||to_char(period.start_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ||'..'||to_char(period.end_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"');
  IF close_count=1 THEN
   SELECT * INTO close_row FROM public.ca_settlements s WHERE s.union_id=period.union_id AND s.settlement_type='union_rakeback_close'
    AND s.state='final' AND s.external_ref=period.union_id::text||':'||to_char(period.start_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
     ||'..'||to_char(period.end_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"');
   expected:=COALESCE((close_row.totals->'payout_by_club'->>period.club_id::text)::numeric,0);
  END IF;
  IF close_count<>1 OR close_row.totals->>'accounting_version' IS DISTINCT FROM '3' THEN source_issues:=source_issues+1;END IF;
 END IF;
 SELECT COALESCE(sum(s.rake_credit) FILTER(WHERE s.union_id IS NOT NULL),0),COALESCE(sum(s.rake_credit) FILTER(WHERE s.union_id IS NULL),0),count(*),
  md5(COALESCE(string_agg(md5(jsonb_build_array(s.source_type,s.source_id,s.rake_record_id,s.earned_at,s.rake_credit)::text),'' ORDER BY s.source_id,s.source_type COLLATE "C"),'')),
  count(*) FILTER(WHERE s.rake_credit IS NULL OR s.rake_credit<0 OR s.rake_credit<>round(s.rake_credit,2) OR s.rake_credit::text IN('NaN','Infinity','-Infinity')
   OR (s.union_id IS NOT NULL AND s.union_id IS DISTINCT FROM period.union_id))
 INTO union_basis,private_basis,source_count,source_fingerprint,bad_sources
 FROM (
  -- GROSS ORIGINAL RAKE (20261124010800): reconcile statement basis and fingerprint against gross union close and bank receipts.
  SELECT a.source_type,a.source_id,a.rake_record_id,a.club_id,a.union_id,a.earned_at,
   COALESCE((a.contract->>'rake_credit')::numeric,a.rake_credit) AS rake_credit
  FROM public.accounting_payable_earning_sources a
   WHERE period.union_id IS NULL AND a.coordinator_union_id IS NULL
  UNION ALL
  SELECT a.source_type,a.source_id,a.rake_record_id,a.club_id,a.union_id,a.earned_at,
   COALESCE((a.contract->>'rake_credit')::numeric,a.rake_credit) AS rake_credit
  FROM public.accounting_payable_earning_sources a
   WHERE period.union_id IS NOT NULL AND a.coordinator_union_id=period.union_id
 )s WHERE s.club_id=period.club_id
  AND s.earned_at>=period.start_at AND s.earned_at<period.end_at;
 source_issues:=source_issues+bad_sources;
 IF NOT EXISTS(SELECT 1 FROM public.accounting_cash_accrual_cutover WHERE singleton AND starts_at<=period.start_at) THEN source_issues:=source_issues+1;END IF;
 IF period.union_id IS NOT NULL AND union_basis IS DISTINCT FROM COALESCE((close_row.totals->'basis_by_club'->>period.club_id::text)::numeric,0)
 THEN source_issues:=source_issues+1;END IF;
 -- A chunked union close proves each club's tournament week as its own step
 -- (20261017223358) and keeps the ready proof as a close certificate; read
 -- outside that close, or without one, the week is proved here as before.
 quality:=CASE WHEN period.union_id IS NOT NULL THEN public.fn_accounting_close_certificate(
  'club_statement_quality:'||period.club_id::text,period.union_id,period.start_at,period.end_at) END;
 IF quality->>'status' IS DISTINCT FROM 'ready' THEN
  quality:=public.fn_accounting_tournament_week_quality(period.club_id,period.start_at,period.end_at);
 END IF;
 IF quality->>'status' IS DISTINCT FROM 'ready' THEN source_issues:=source_issues+1;END IF;
 -- Match every private source to its exact disposition. Cash retirement
 -- proves earned rake but supplies no spendable funding to this club.
 -- WEEKLY CLOSE SCALE (20260928): the same disposition proof as one read.
 -- The original looped over every private deposit and asked the earning
 -- sources twice per deposit; the second question's CASE made PL/pgSQL settle
 -- on a generic plan that scanned the club's whole source history each time
 -- (233 ms a deposit measured on production, 197,135 deposits for Deep Stack
 -- Society's week). Deposits are now found by index, each deposit's sources by
 -- its own key, and every original test is applied per deposit. The ledger
 -- ids are listed in deposit order (type, banked time, key).
 WITH deposits AS MATERIALIZED (
  SELECT 'cash_rake_accrual'::text AS source_type,b.rake_record_id AS source_group,b.club_ledger_id AS ledger_id,b.amount,b.banked_at,
   b.club_id,b.union_id,b.union_transaction_id,NULL::uuid AS tournament_id
  FROM public.accounting_cash_bank_receipts b WHERE b.union_id IS NULL AND b.rake_record_id IN(
   SELECT x.rake_record_id FROM public.accounting_cash_bank_receipts x
    WHERE x.union_id IS NULL AND x.club_id=period.club_id AND x.banked_at>=period.start_at AND x.banked_at<period.end_at
   UNION SELECT s.rake_record_id FROM public.accounting_cash_rake_sources s WHERE s.club_id=period.club_id AND s.union_id IS NULL
    AND period.union_id IS NULL AND s.coordinator_union_id IS NULL AND s.earned_at>=period.start_at AND s.earned_at<period.end_at
   UNION SELECT s.rake_record_id FROM public.accounting_cash_rake_sources s WHERE s.club_id=period.club_id AND s.union_id IS NULL
    AND period.union_id IS NOT NULL AND s.coordinator_union_id=period.union_id AND s.earned_at>=period.start_at AND s.earned_at<period.end_at)
  UNION ALL
  SELECT 'tournament_fee_accrual',f.tournament_id,f.bank_journal_id,f.net_rake,f.recognized_at,f.bank_club_id,f.union_id,f.union_wallet_transaction_id,f.tournament_id
  FROM public.accounting_tournament_fee_recognitions f
  WHERE f.union_id IS NULL AND f.net_rake>0
   -- Payable tournament earnings use their original recognition timestamp.
   AND f.recognized_at>=period.start_at AND f.recognized_at<period.end_at
   AND (f.bank_club_id=period.club_id OR EXISTS(
    SELECT 1 FROM public.accounting_payable_earning_sources s
    WHERE s.source_type='tournament_fee_accrual' AND s.tournament_id=f.tournament_id
     AND s.club_id=period.club_id AND s.union_id IS NULL
     AND ((period.union_id IS NULL AND s.coordinator_union_id IS NULL)
       OR (period.union_id IS NOT NULL AND s.coordinator_union_id=period.union_id))
     AND s.earned_at>=period.start_at AND s.earned_at<period.end_at
    OFFSET 0))
 ), deposit_source_keys AS MATERIALIZED (
  SELECT DISTINCT source_type,source_group,banked_at FROM deposits
  ORDER BY source_type,source_group,banked_at
 ), cash_source_groups AS MATERIALIZED (
  SELECT k.source_group,k.banked_at,count(*) AS n,sum(s.rake_credit) AS total,
   count(*) FILTER(WHERE s.club_id IS DISTINCT FROM period.club_id OR s.union_id IS NOT NULL
    OR s.coordinator_union_id IS DISTINCT FROM period.union_id OR s.earned_at IS DISTINCT FROM k.banked_at) AS bad,
   bool_or(s.club_id=period.club_id AND s.coordinator_union_id IS NOT DISTINCT FROM period.union_id) AS mine
  FROM deposit_source_keys k JOIN public.accounting_cash_rake_sources s ON s.rake_record_id=k.source_group
  WHERE k.source_type='cash_rake_accrual' GROUP BY k.source_group,k.banked_at
 ), tournament_source_groups AS MATERIALIZED (
  SELECT k.source_group,k.banked_at,count(*) AS n,sum(s.rake_credit) AS total,
   count(*) FILTER(WHERE s.club_id IS DISTINCT FROM period.club_id OR s.union_id IS NOT NULL
    OR s.coordinator_union_id IS DISTINCT FROM period.union_id OR s.earned_at IS DISTINCT FROM k.banked_at) AS bad,
   bool_or(s.club_id=period.club_id AND s.coordinator_union_id IS NOT DISTINCT FROM period.union_id) AS mine
  FROM (SELECT source_group,banked_at FROM deposit_source_keys
         WHERE source_type='tournament_fee_accrual') k
   CROSS JOIN LATERAL (
    SELECT COALESCE((e.contract->>'rake_credit')::numeric,e.rake_credit) AS rake_credit,e.club_id,e.union_id,e.coordinator_union_id,e.earned_at
    FROM public.accounting_payable_earning_sources e
    WHERE e.tournament_id=k.source_group AND e.source_type='tournament_fee_accrual'
    OFFSET 0
   ) s
  GROUP BY k.source_group,k.banked_at
 ), judged AS (
  SELECT b.*,COALESCE(cg.n,0)+COALESCE(tg.n,0) AS n,COALESCE(cg.total,0)+COALESCE(tg.total,0) AS total,
   COALESCE(cg.bad,0)+COALESCE(tg.bad,0) AS bad,
   COALESCE(cg.mine,false) OR COALESCE(tg.mine,false) AS mine
  FROM (SELECT * FROM deposits ORDER BY source_type,banked_at,source_group) b
  LEFT JOIN cash_source_groups cg ON b.source_type='cash_rake_accrual' AND cg.source_group=b.source_group
   AND cg.banked_at IS NOT DISTINCT FROM b.banked_at
  LEFT JOIN tournament_source_groups tg ON b.source_type='tournament_fee_accrual' AND tg.source_group=b.source_group
   AND tg.banked_at IS NOT DISTINCT FROM b.banked_at
 ), verdict AS MATERIALIZED (
  SELECT j.source_type,j.source_group,j.banked_at,j.ledger_id,j.amount,(j.n>0 AND NOT j.mine) AS skipped,
   (j.n=0 OR j.bad>0 OR j.total IS DISTINCT FROM j.amount OR j.club_id IS DISTINCT FROM period.club_id
    OR j.union_transaction_id IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.chip_ledger l WHERE l.id=j.ledger_id AND l.status='posted'
    AND l.club_id=period.club_id AND l.amount=j.amount AND l.created_at=j.banked_at
    AND j.banked_at>=period.start_at AND j.banked_at<period.end_at
    AND ((j.source_type='cash_rake_accrual' AND l.from_type='table_stack'
       AND l.to_type='chip_retirement' AND l.to_entity_id IS NULL AND l.category='burn')
     OR (j.source_type='tournament_fee_accrual' AND l.from_type='prize_liability' AND l.from_entity_id=j.tournament_id
       AND l.to_type='chip_retirement' AND l.to_entity_id IS NULL AND l.category='burn')))) AS issue
  FROM judged j
  WHERE NOT(j.n>0 AND NOT j.mine)
 )
 SELECT count(*) FILTER(WHERE NOT skipped AND issue),COALESCE(sum(amount) FILTER(WHERE NOT skipped AND NOT issue),0),
  COALESCE(jsonb_agg(ledger_id ORDER BY source_type,banked_at,source_group) FILTER(WHERE NOT skipped AND NOT issue),'[]'::jsonb)
 INTO bank_bad,bank_burned,bank_ids FROM verdict;
 source_issues:=source_issues+bank_bad;
 private_burned:=private_burned+bank_burned;
 private_ledger_ids:=private_ledger_ids||bank_ids;
 IF private_banked+private_burned IS DISTINCT FROM private_basis THEN source_issues:=source_issues+1;END IF;
 -- Retirement explains the original private earning source; the separate
 -- original weekly bank mint supplies spendable standalone treasury funding.
 -- Never add that later mint to private_banked or count the retirement twice.
 IF period.union_id IS NULL THEN
  SELECT COALESCE(sum(b.amount),0) INTO standalone_cash FROM public.accounting_cash_bank_receipts b
   WHERE b.union_id IS NULL AND b.club_id=period.club_id AND b.club_ledger_id IS NOT NULL
    AND b.banked_at>=period.start_at AND b.banked_at<period.end_at;
  SELECT COALESCE(sum(s.amount),0) INTO standalone_fees FROM public.tournament_rake_settlements s
   WHERE s.destination='chip_retirement:'||period.club_id::text
    AND s.settled_at>=period.start_at AND s.settled_at<period.end_at;
  standalone_expected:=standalone_cash+standalone_fees;
  standalone_key:='standalone-rake-bank:'||period.club_id::text||':'
   ||to_char(period.start_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')||'..'
   ||to_char(period.end_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"');
  SELECT count(*) INTO standalone_legs FROM public.chip_ledger l WHERE l.idempotency_key=standalone_key;
  IF standalone_expected IS DISTINCT FROM private_basis THEN source_issues:=source_issues+1;END IF;
  IF standalone_legs=1 THEN
   SELECT * INTO standalone_leg FROM public.chip_ledger l WHERE l.idempotency_key=standalone_key;
   SELECT count(*) INTO standalone_registers FROM public.ca_mint_ledger m
    WHERE m.op_id=standalone_key OR m.chip_ledger_id=standalone_leg.id;
   IF private_basis>0 AND standalone_expected IS NOT DISTINCT FROM private_basis AND standalone_registers=1
    AND standalone_leg.status IS NOT DISTINCT FROM 'posted' AND standalone_leg.category IS NOT DISTINCT FROM 'mint'
    AND standalone_leg.club_id IS NOT DISTINCT FROM period.club_id AND standalone_leg.union_id IS NULL
    AND standalone_leg.from_type IS NOT DISTINCT FROM 'system_mint' AND standalone_leg.from_entity_id IS NULL
    AND standalone_leg.to_type IS NOT DISTINCT FROM 'club_treasury' AND standalone_leg.to_entity_id IS NOT DISTINCT FROM period.club_id
    AND standalone_leg.amount IS NOT DISTINCT FROM standalone_expected
    AND standalone_leg.amount>0 AND standalone_leg.amount=round(standalone_leg.amount,2)
    AND standalone_leg.amount::text NOT IN('NaN','Infinity','-Infinity')
    AND standalone_leg.created_at IS NOT NULL AND standalone_leg.created_at>=period.end_at
    AND standalone_leg.pre_to_balance IS NOT NULL AND standalone_leg.post_to_balance IS NOT NULL
    AND standalone_leg.pre_to_balance::text NOT IN('NaN','Infinity','-Infinity')
    AND standalone_leg.post_to_balance::text NOT IN('NaN','Infinity','-Infinity')
    AND standalone_leg.pre_to_balance=round(standalone_leg.pre_to_balance,2)
    AND standalone_leg.post_to_balance=round(standalone_leg.post_to_balance,2)
    AND standalone_leg.post_to_balance-standalone_leg.pre_to_balance=standalone_leg.amount
    AND EXISTS(SELECT FROM public.ca_mint_ledger m WHERE m.op_id=standalone_key
     AND m.chip_ledger_id=standalone_leg.id AND m.action='mint' AND m.asset='chips'
     AND m.holder_type='club' AND m.holder_id=period.club_id AND m.amount=standalone_leg.amount
     AND m.balance_before=standalone_leg.pre_to_balance AND m.balance_after=standalone_leg.post_to_balance
     AND m.balance_after-m.balance_before=m.amount AND m.performed_by_label='fn_ca_fund_club'
     AND m.created_at IS NOT NULL AND m.created_at>=standalone_leg.created_at) THEN
    standalone_funding:=standalone_leg.amount;
    standalone_ledger_ids:=jsonb_build_array(standalone_leg.id);
    SELECT jsonb_build_array(m.id) INTO standalone_mint_ids FROM public.ca_mint_ledger m WHERE m.op_id=standalone_key;
   ELSE source_issues:=source_issues+1;END IF;
  ELSIF private_basis<>0 OR standalone_legs<>0 OR EXISTS(SELECT FROM public.ca_mint_ledger m WHERE m.op_id=standalone_key) THEN
   source_issues:=source_issues+1;
  END IF;
 END IF;

 WITH transfers AS (
  SELECT l.*,i.to_entity_type,i.breakdown->>'payee_role_at_transfer' AS payee_role,
   (i.id IS NULL OR i.net_amount IS DISTINCT FROM l.amount OR i.status IS DISTINCT FROM 'paid' OR i.chips_transferred IS DISTINCT FROM true
    OR i.message_sent IS DISTINCT FROM true /* HISTORY-ONLY INVOICE (20261016143729) */ OR (i.invoice_type IS NOT DISTINCT FROM 'cashier_cashout' AND NOT EXISTS(SELECT 1 FROM public.accounting_invoice_deliveries d
     JOIN public.social_messages m ON m.id=d.message_id JOIN public.notifications n ON n.id=d.notification_id
     WHERE d.invoice_id=i.id AND m.media_metadata->>'invoice_id'=i.id::text AND n.user_id=d.recipient_id))) AS receipt_bad
  FROM public.chip_ledger l LEFT JOIN public.settlement_invoices i ON i.source_ledger_id=l.id
  WHERE l.club_id=period.club_id AND l.union_id IS NOT DISTINCT FROM period.union_id AND l.status='posted' AND l.category IN('rakeback','commission')
   AND (l.settlement_id=close_row.id::text OR
    (CASE WHEN pg_input_is_valid(l.metadata->>'period_start','timestamptz') THEN (l.metadata->>'period_start')::timestamptz END=period.start_at
     AND CASE WHEN pg_input_is_valid(l.metadata->>'period_end','timestamptz') THEN (l.metadata->>'period_end')::timestamptz END=period.end_at))
 ), typed AS (
  SELECT *,CASE WHEN to_entity_type='player' THEN 'player' WHEN payee_role IN('super_agent','agent','sub_agent') THEN payee_role ELSE 'unclassified' END AS tier
  FROM transfers
 ), club_out AS (SELECT * FROM typed WHERE from_type='club_treasury' AND from_entity_id=period.club_id AND to_type IN('player_wallet','agent_wallet')),
 down_out AS (SELECT * FROM typed WHERE from_type IN('player_wallet','agent_wallet') AND to_type IN('player_wallet','agent_wallet'))
 SELECT (SELECT COALESCE(sum(amount),0) FROM typed WHERE from_type IN('union_wallet','union_bank') AND from_entity_id=period.union_id AND to_type='club_treasury' AND to_entity_id=period.club_id),
  (SELECT COALESCE(sum(amount),0) FROM club_out),(SELECT COALESCE(sum(amount),0) FROM down_out),
  (SELECT COALESCE(jsonb_object_agg(tier,paid),'{}') FROM (SELECT tier,sum(amount)paid FROM club_out GROUP BY tier)x),
  (SELECT COALESCE(jsonb_object_agg(tier,paid),'{}') FROM (SELECT tier,sum(amount)paid FROM down_out GROUP BY tier)x),
  (SELECT count(*) FROM typed WHERE to_type IN('player_wallet','agent_wallet') AND tier='unclassified'),
  (SELECT count(*) FROM typed WHERE receipt_bad OR amount IS NULL OR amount<=0 OR amount<>round(amount,2) OR amount::text IN('NaN','Infinity','-Infinity')
   OR (from_type IN('club_treasury','player_wallet','agent_wallet') AND
    (metadata->>'routing_version' IS DISTINCT FROM '3' OR metadata->>'accounting_scope_kind' IS DISTINCT FROM scope_kind OR metadata->>'accounting_scope_id' IS DISTINCT FROM scope_id::text))),
  (SELECT count(*) FROM typed),(SELECT COALESCE(jsonb_agg(id ORDER BY id),'[]') FROM typed)
 INTO received,outgoing,downstream,roles,down_roles,unknown_roles,receipt_issues,rows_count,ledger_ids;
 SELECT count(*) INTO missing_periods FROM public.chip_ledger l WHERE l.club_id=period.club_id AND l.status='posted' AND l.category IN('rakeback','commission')
  AND l.from_type IN('club_treasury','player_wallet','agent_wallet') AND l.to_type IN('player_wallet','agent_wallet')
  AND l.created_at>=period.start_at AND l.created_at<period.end_at+interval '1 day'
  AND (l.metadata->>'period_start' IS NULL OR l.metadata->>'period_end' IS NULL
   OR NOT pg_input_is_valid(l.metadata->>'period_start','timestamptz') OR NOT pg_input_is_valid(l.metadata->>'period_end','timestamptz'))
  AND (close_row.id IS NULL OR l.settlement_id IS DISTINCT FROM close_row.id::text)
  -- A SETTLED CORRECTION FOR AN EARLIER WEEK IS THAT WEEK'S (20261103): an
  -- approved own-playing-agent correction paid inside this window but recorded
  -- for an original week ending on or before this period's start is not an
  -- unperioded payment of this period.
  AND NOT EXISTS(SELECT FROM public.ca_manual_adjustments a
   WHERE l.idempotency_key='manual-agent-adjustment:'||a.id::text AND a.status='settled' AND a.target_kind='agent_wallet'
    AND a.amount=l.amount AND a.decision_note ~ '^own-playing-agent-original-week:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}:'
    AND substring(a.decision_note from '^own-playing-agent-original-week:\d{4}-\d{2}-\d{2}\.\.(\d{4}-\d{2}-\d{2}):')::date
        <=(period.start_at AT TIME ZONE 'America/Los_Angeles')::date)
  -- A documented commission for a settled source period is a separate receipt.
  AND NOT EXISTS (
    SELECT 1
    FROM public.ca_manual_adjustments adjustment
    JOIN public.settlement_periods source_period
      ON source_period.club_id = l.club_id
     AND source_period.id::text = split_part(adjustment.decision_note, ':', 2)
    WHERE adjustment.id = l.correlation_id
      AND adjustment.decision_note ~ '^prior-period-agent-commission:[0-9a-f-]{36}:[0-9a-f]{64}$'
      AND source_period.status IN ('closed', 'settled')
      AND source_period.end_at <= l.created_at
      AND (source_period.id = period.id OR source_period.end_at <= period.start_at)
      AND adjustment.status = 'settled'
      AND adjustment.asset = 'chips' AND adjustment.target_kind = 'agent_wallet'
      AND adjustment.amount > 0 AND adjustment.amount = l.amount
      AND adjustment.approver <> adjustment.actor AND adjustment.approved_at IS NOT NULL
      AND l.category = 'commission'
      AND l.from_type = 'club_treasury' AND l.from_entity_id = l.club_id
      AND l.to_type = 'agent_wallet' AND l.to_entity_id = adjustment.target_id
      AND l.idempotency_key = 'manual-agent-adjustment:' || adjustment.id::text
      AND l.metadata->'approved_intent' = jsonb_build_object(
        'club_id', l.club_id, 'approved_adjustment', to_jsonb(adjustment) - 'status')
      AND l.pre_from_balance - l.post_from_balance = l.amount
      AND l.post_to_balance - l.pre_to_balance = l.amount
  );
 SELECT count(*) INTO stage_count FROM public.accounting_routed_settlement_runs r WHERE r.scope_kind=scope_kind AND r.scope_id=scope_id
  AND r.period_start=period.start_at AND r.period_end=period.end_at AND r.round_no IN(2,3)
  AND r.result->>'success'='true' AND r.result->>'routing_version'='3' AND r.result->>'source_contract_version'='3'
  AND r.result->>'scope_kind'=scope_kind AND r.result->>'scope_id'=scope_id::text AND (r.result->>'shortfalls')::numeric=0;
 ready:=source_issues=0 AND receipt_issues=0 AND unknown_roles=0 AND missing_periods=0 AND stage_count=2 AND expected=received
  AND period.status IN('settled','closed');
 RETURN jsonb_build_object('accounting_version',3,'scope_kind',scope_kind,'scope_id',scope_id,'period_id',period.id,'club_id',period.club_id,'union_id',period.union_id,
  'period_start',period.start_at,'period_end',period.end_at,'currency','CHIPS','rake_earned',union_basis+private_basis,
  'union_rake_earned',union_basis,'private_rake_earned',private_basis,'private_rake_banked',private_banked,'private_rake_burned',private_burned,'rake_received',received,'expected_union_receipt',expected,
  'standalone_rake_funding',standalone_funding,'standalone_bank_ledger_ids',standalone_ledger_ids,'standalone_bank_mint_ids',standalone_mint_ids,
  'total_rake_funding',received+private_banked+standalone_funding,'paid_super_agents',COALESCE((roles->>'super_agent')::numeric,0),'paid_agents',COALESCE((roles->>'agent')::numeric,0),
  'paid_sub_agents',COALESCE((roles->>'sub_agent')::numeric,0),'paid_players',COALESCE((roles->>'player')::numeric,0),'paid_unclassified',COALESCE((roles->>'unclassified')::numeric,0),
  'total_paid_by_club',outgoing,'retained_by_club',received+private_banked+standalone_funding-outgoing,'downstream_redistributed',downstream,
  'downstream_paid_super_agents',COALESCE((down_roles->>'super_agent')::numeric,0),'downstream_paid_agents',COALESCE((down_roles->>'agent')::numeric,0),
  'downstream_paid_sub_agents',COALESCE((down_roles->>'sub_agent')::numeric,0),'downstream_paid_players',COALESCE((down_roles->>'player')::numeric,0),
  'transfer_count',rows_count,'source_ledger_ids',ledger_ids,'private_bank_ledger_ids',private_ledger_ids,'source_count',source_count,'source_fingerprint_v3',source_fingerprint,
  'unclassified_role_count',unknown_roles,'missing_period_count',missing_periods,'receipt_issue_count',receipt_issues,'source_issue_count',source_issues,'certified_stage_count',stage_count,
  'tournament_quality',quality,'ready_to_issue',ready,'status',CASE WHEN run_status='complete' AND ready THEN 'complete' ELSE 'needs_reconciliation' END,'run_status',run_status,
  'basis_source','Recorded Earning Sources And Posted Disposition Receipts',
  'note','Direct Club Payments Count Once. Downstream Transfers Are Separate. Retained Rake Is This Week''s Funding Less Direct Payments, Not The Treasury Balance Or An Additional Bill. Original Rake Retirement Is Not Funding. A Proven Standalone Weekly Bank Mint Is Funding. Negative Retained Rake Reflects Payments From Other Existing Treasury Funds.');
END $function$;

-- Preserve the existing restricted execution grants on this staff/club reader.
REVOKE EXECUTE ON FUNCTION public.fn_club_weekly_accounting_summary(uuid) FROM PUBLIC, anon;

-- @probe-for: public.fn_club_weekly_accounting_summary
DO $probe$
DECLARE
  probe_period uuid;
  evidence jsonb;
BEGIN
  -- A short unissued period runs the actual computation instead of returning a
  -- frozen document. The function is read-only, including inside this probe.
  SELECT p.id INTO probe_period
    FROM public.settlement_periods p
    WHERE p.club_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.settlement_invoices i
      WHERE i.period_id=p.id AND i.club_id=p.club_id
        AND i.invoice_type='club_weekly_accounting' AND i.message_sent)
    ORDER BY p.end_at-p.start_at, p.id LIMIT 1;
  IF probe_period IS NOT NULL THEN
    evidence := public.fn_club_weekly_accounting_summary(probe_period);
    IF evidence->>'period_id' IS DISTINCT FROM probe_period::text
       OR jsonb_typeof(evidence->'missing_period_count') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'historical_commission_period_reader_evidence_missing';
    END IF;
  ELSE
    -- A new installation can legitimately have no unissued statements.
    BEGIN
      PERFORM public.fn_club_weekly_accounting_summary(NULL::uuid);
      RAISE EXCEPTION 'missing_period_was_accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM <> 'club_accounting_period_missing' THEN RAISE; END IF;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
