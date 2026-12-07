-- One auto-join default underpaid an agent on a closed week. The original
-- weekly settlement is immutable. Re-prove the exact private source manifest,
-- pay the already proposed house-funded shortfall through the existing audited
-- agent-wallet settlement, and verify that a retry returns the same invoice.
-- The two SHA256 values bind this release to one private intent and its evidence.
-- @already-made-whole-guard: refuse other proposed adjustments, source commissions or competing wallet credits before moving chips.
-- @live-proof: SELECT EXISTS (SELECT 1 FROM public.ca_manual_adjustments WHERE encode(sha256(convert_to(id::text,'UTF8')),'hex')='8f4169b1d53140083f402475b415918e47f9b0151c1333c16bff8a178c64d057' AND status='settled')
BEGIN;
SET LOCAL lock_timeout = '1s';

DO $correction$
DECLARE
  wanted_intent CONSTANT text := '8f4169b1d53140083f402475b415918e47f9b0151c1333c16bff8a178c64d057';
  wanted_reason CONSTANT text := '177072728b85c1704f4824a3ce79f63d1043d5eb2e0edbc9082bfb76572b9083';
  wanted_evidence CONSTANT text := '01c206ec2e6a3857b889e08fad4b0df65a181fe216d144032c086db711de371a';
  intent public.ca_manual_adjustments%ROWTYPE;
  claim public.club_invite_attributions%ROWTYPE;
  period public.settlement_periods%ROWTYPE;
  terms public.accounting_agreement_history%ROWTYPE;
  player_credit public.chip_ledger%ROWTYPE;
  commission_credit public.chip_ledger%ROWTYPE;
  source_proof record;
  expected_payload jsonb;
  result jsonb;
  replay jsonb;
  note text;
  owner_id_at_payment uuid;
  agreed_agent uuid;
  frozen_statement_digest text;
  case_parts text[];
  v_probe boolean := false;
BEGIN
  -- A private incident has no rows in fresh, unrelated databases. A replay of
  -- a previously settled intent validates the original receipt below.
  SELECT adj.* INTO intent FROM public.ca_manual_adjustments adj
   WHERE adj.target_kind='agent_wallet' AND adj.created_at >= '2026-12-07 00:00+00'
     AND encode(sha256(convert_to(adj.id::text,'UTF8')),'hex')=wanted_intent FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF encode(sha256(convert_to(intent.reason,'UTF8')),'hex')<>wanted_reason
     OR intent.asset<>'chips' OR intent.amount<=0 OR intent.target_id IS NULL
     OR intent.actor IS DISTINCT FROM '00000000-0000-0000-0000-00000000c1a9'::uuid
  THEN RAISE EXCEPTION 'Historical referral correction intent changed'; END IF;
  case_parts := regexp_match(intent.reason,'referral-commission:([0-9a-f-]{36}):([0-9]{4}-[0-9]{2}-[0-9]{2})$');
  IF case_parts IS NULL THEN RAISE EXCEPTION 'Missing original referral and period'; END IF;
  SELECT at.* INTO STRICT claim FROM public.club_invite_attributions at WHERE at.id=case_parts[1]::uuid AND at.status='joined' AND at.inviter_id=intent.target_id;
  SELECT sp.* INTO STRICT period FROM public.settlement_periods sp WHERE sp.club_id=claim.club_id AND sp.status='settled'
    AND sp.start_at=(case_parts[2]::date + time '02:00') AT TIME ZONE 'America/Chicago'
    AND sp.end_at=((case_parts[2]::date+7) + time '02:00') AT TIME ZONE 'America/Chicago';
  note := 'prior-period-agent-commission:'||period.id||':'||wanted_evidence;
  IF intent.status='settled' THEN
    IF intent.decision_note IS DISTINCT FROM note THEN RAISE EXCEPTION 'Settled correction identifies another period'; END IF;
    expected_payload:=jsonb_build_object('club_id',claim.club_id,'approved_adjustment',to_jsonb(intent)-'status');
    replay:=public.fn_ca_settle_approved_agent_adjustment(intent.id,claim.club_id,expected_payload);
    IF replay->>'replayed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Settled correction is missing its receipt'; END IF;
    RETURN;
  END IF;
  IF position('prior-period-agent-commission:' IN pg_get_functiondef('public.fn_club_weekly_accounting_summary(uuid)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'Historical commission period reader must be installed first';
  END IF;
  IF intent.status<>'proposed' OR intent.approver IS NOT NULL THEN RAISE EXCEPTION 'Unexpected prior adjustment state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-agent-authority:'||claim.club_id||':'||intent.target_id,0));
  SELECT c.owner_id INTO STRICT owner_id_at_payment FROM public.clubs c WHERE c.id=claim.club_id FOR NO KEY UPDATE;
  SELECT ag.id INTO STRICT agreed_agent FROM public.agents ag WHERE ag.club_id=claim.club_id AND ag.user_id=intent.target_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT FROM public.club_members m WHERE m.club_id=claim.club_id AND m.user_id=claim.user_id AND m.agent_id=intent.target_id)
    THEN RAISE EXCEPTION 'Claim and current membership disagree'; END IF;
  SELECT h.* INTO STRICT terms FROM public.accounting_agreement_history h
   WHERE h.entity_type='agents' AND h.entity_key=agreed_agent::text AND h.club_id=claim.club_id AND h.subject_user_id=claim.inviter_id
     AND h.observed_at<=period.start_at ORDER BY h.observed_at DESC,h.id DESC LIMIT 1;
  IF terms.after_terms->>'parent_agent_id' IS NOT NULL OR (terms.after_terms->>'player_rakeback_rate')::numeric IS DISTINCT FROM 0::numeric
     OR EXISTS (SELECT FROM public.accounting_agreement_history h WHERE h.entity_type='agents' AND h.entity_key=agreed_agent::text AND h.observed_at>period.start_at AND h.observed_at<period.end_at)
  THEN RAISE EXCEPTION 'Historical agent agreement was not constant'; END IF;
  SELECT l.* INTO STRICT player_credit FROM public.chip_ledger l JOIN public.rakeback_period_payouts pp ON pp.id::text=l.metadata->>'payout_id'
   WHERE l.club_id=claim.club_id AND l.to_type='player_wallet' AND l.to_entity_id=claim.user_id AND l.status='posted' AND l.category='rakeback'
     AND l.from_type='agent_wallet' AND l.from_entity_id=owner_id_at_payment AND (l.metadata->>'period_start')::timestamptz=period.start_at
     AND (l.metadata->>'period_end')::timestamptz=period.end_at AND pp.status='paid' AND pp.user_id=claim.user_id AND pp.payout_amount=l.amount;
  SELECT md5(i.breakdown::text) INTO STRICT frozen_statement_digest FROM public.settlement_invoices i
   WHERE i.club_id=claim.club_id AND i.period_id=period.id AND i.invoice_type='club_weekly_accounting' AND i.message_sent AND i.status='paid'
     AND i.breakdown->>'ready_to_issue'='true' AND i.breakdown->>'missing_period_count'='0';
  SELECT count(*) AS n,min(s.earned_at) AS first_earning,sum(round((s.contract->>'payable_rake_credit')::numeric*(terms.after_terms->>'commission_rate')::numeric,2)) AS due,
    bool_and(jsonb_array_length(s.contract->'tiers')=1 AND s.contract->'tiers'->0->>'user_id'=owner_id_at_payment::text) AS original_owner_only,
    encode(sha256(convert_to(jsonb_build_object('version',1,'issue','club_member_referral_commission','club_id',claim.club_id,
      'member_id',claim.user_id,'inviter_id',claim.inviter_id,'invite_id',claim.id,'adjustment_id',intent.id::text,'period_id',period.id,
      'agreement_id',terms.id,'period_start_epoch',extract(epoch from period.start_at),'period_end_epoch',extract(epoch from period.end_at),
      'agent_terms',terms.after_terms,'legacy_player_ledger_id',player_credit.id::text,
      'sources',jsonb_agg(jsonb_build_object('source_id',s.id,'rake_record_id',s.rake_record_id,'source_kind','cash_rake_accrual',
       'earned_epoch',extract(epoch from s.earned_at),'terms_fingerprint',md5(s.contract::text),'payable_rake',(s.contract->>'payable_rake_credit')::numeric,
       'due',round((s.contract->>'payable_rake_credit')::numeric*(terms.after_terms->>'commission_rate')::numeric,2)) ORDER BY s.id))::text,'UTF8')),'hex') AS digest
  INTO source_proof FROM public.accounting_cash_rake_sources s WHERE s.club_id=claim.club_id AND s.player_id=claim.user_id
   AND s.earned_at>=period.start_at AND s.earned_at<period.end_at;
  IF source_proof.digest IS DISTINCT FROM wanted_evidence OR source_proof.due IS DISTINCT FROM intent.amount
     OR source_proof.original_owner_only IS DISTINCT FROM true OR source_proof.n=0
     OR EXISTS (SELECT FROM public.accounting_tournament_fee_sources ts WHERE ts.club_id=claim.club_id AND ts.player_id=claim.user_id AND ts.charged_at>=period.start_at AND ts.charged_at<period.end_at)
     OR EXISTS (SELECT FROM public.agent_commissions ac JOIN public.accounting_cash_rake_sources s ON s.id=ac.source_id
       WHERE s.club_id=claim.club_id AND s.player_id=claim.user_id AND s.earned_at>=period.start_at AND s.earned_at<period.end_at AND ac.club_id=claim.club_id AND ac.user_id=intent.target_id)
     OR EXISTS (SELECT FROM public.ca_manual_adjustments adj WHERE adj.target_id=intent.target_id AND adj.id<>intent.id AND adj.created_at>=source_proof.first_earning)
     OR EXISTS (SELECT FROM public.chip_ledger l WHERE l.to_entity_id=intent.target_id AND l.to_type IN ('agent_wallet','player_wallet') AND l.created_at>=source_proof.first_earning AND l.amount>0)
  THEN RAISE EXCEPTION 'Original earnings or competing payment require review'; END IF;

  -- Actor and standing authorization are recorded separately using the
  -- operator identities established by fn_ca_adjustment_under_10_9; the
  -- reason and decision explicitly identify this as automated execution.
  result:=public.fn_ca_approve_manual_adjustment(intent.id,'2d1cd6c3-5700-4af9-a271-d4863fdab20d',
    'Existing written owner authorization, CLAUDE.md 10.9. Automated execution; no human sign-in.',note);
  IF result->>'ok' IS DISTINCT FROM 'true' OR result->>'status' IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Approval record refused'; END IF;
  SELECT jsonb_build_object('club_id',claim.club_id,'approved_adjustment',to_jsonb(adj)-'status') INTO STRICT expected_payload
   FROM public.ca_manual_adjustments adj WHERE adj.id=intent.id;
  result:=public.fn_ca_settle_approved_agent_adjustment(intent.id,claim.club_id,expected_payload);
  SELECT l.* INTO STRICT commission_credit FROM public.chip_ledger l WHERE l.id=(result->>'ledger_id')::uuid;
  IF result->>'success' IS DISTINCT FROM 'true' OR result->>'replayed' IS DISTINCT FROM 'false'
     OR (commission_credit.amount,commission_credit.pre_from_balance-commission_credit.post_from_balance,commission_credit.post_to_balance-commission_credit.pre_to_balance)
        IS DISTINCT FROM (intent.amount,intent.amount,intent.amount)
  THEN RAISE EXCEPTION 'Wallet correction failed conservation'; END IF;
  IF (SELECT count(*) FROM public.settlement_invoices i WHERE i.source_ledger_id=commission_credit.id AND i.status='paid' AND i.chips_transferred AND i.message_sent AND i.net_amount=intent.amount)<>1
  THEN RAISE EXCEPTION 'Historical correction is missing its paid invoice'; END IF;
  replay:=public.fn_ca_settle_approved_agent_adjustment(intent.id,claim.club_id,expected_payload);
  IF replay->>'replayed' IS DISTINCT FROM 'true' OR replay->>'ledger_id' IS DISTINCT FROM commission_credit.id::text
  THEN RAISE EXCEPTION 'Duplicate settlement did not return the original receipt'; END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.ca_manual_adjustments adjustment
    JOIN public.settlement_periods source_period
      ON source_period.club_id = claim.club_id
     AND source_period.id::text = split_part(adjustment.decision_note, ':', 2)
    JOIN public.chip_ledger l ON l.id=commission_credit.id
    WHERE adjustment.id = l.correlation_id
      AND adjustment.decision_note ~ '^prior-period-agent-commission:[0-9a-f-]{36}:[0-9a-f]{64}$'
      AND source_period.status IN ('closed', 'settled')
      AND source_period.end_at <= l.created_at
      AND source_period.id=period.id AND source_period.end_at=period.end_at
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
  ) THEN RAISE EXCEPTION 'Historical commission receipt is missing its accounting period'; END IF;
  IF NOT EXISTS (SELECT FROM public.settlement_invoices i WHERE i.club_id=claim.club_id AND i.period_id=period.id
       AND i.invoice_type='club_weekly_accounting' AND i.message_sent AND md5(i.breakdown::text)=frozen_statement_digest)
  THEN RAISE EXCEPTION 'Previously issued statement changed'; END IF;
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'ROLLBACK VERIFIED historical commission debit %, credit %, invoices 1, replay %',intent.amount,source_proof.due,replay->>'replayed';
  END IF;
END $correction$;
COMMIT;
