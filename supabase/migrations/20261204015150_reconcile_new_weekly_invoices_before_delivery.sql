-- @live-proof: md5(pg_get_functiondef('public.fn_generate_all_credit_invoices(timestamptz)'::regprocedure))='40c638b0af6c4a4256c82fd535049096' AND md5(pg_get_functiondef('public.fn_generate_credit_invoice(uuid, timestamptz, timestamptz, numeric, timestamptz)'::regprocedure))='faba36fe39c91b27f576bd6e8672da23' AND md5(pg_get_functiondef('public.fn_generate_scope_credit_invoices(uuid, timestamptz, timestamptz)'::regprocedure))='e131490927435418d9985f36c14420d0' AND md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid, timestamptz, timestamptz, boolean)'::regprocedure))='c94d90c9537793a5eaac33c29e625a03' AND md5(pg_get_functiondef('smarter_private.weekly_credit_invoices(timestamptz, timestamptz)'::regprocedure))='e4f4364b86d426cedbe9c6459017d46c' AND md5(pg_get_functiondef('smarter_private.weekly_final_credit_documents(timestamptz, timestamptz, boolean)'::regprocedure))='4a6c29b15b6fe9b875491d4e12c6bf7f' AND md5(pg_get_functiondef('smarter_private.weekly_invoice_review(text, uuid, uuid, timestamptz, timestamptz, text, jsonb)'::regprocedure))='63d27f411f219a183ed8f8888f284e08'
-- Compare newly inserted documents with the original weekly operands before delivery.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
DO $guard$ BEGIN
 IF NOT (md5(pg_get_functiondef('public.fn_generate_all_credit_invoices(timestamp with time zone)'::regprocedure))='e1e68666b757cda7b3d314acde7c599b'
 AND md5(pg_get_functiondef('fn_generate_credit_invoice(uuid,timestamp with time zone,timestamp with time zone,numeric,timestamp with time zone)'::regprocedure))='c87928c03ef42c498377c17bbaa51a7f'
 AND md5(pg_get_functiondef('fn_union_issue_weekly_invoices(uuid,timestamp with time zone,timestamp with time zone,boolean)'::regprocedure))='934e2710622ab0cc944f192a6f65579e'
 AND md5(pg_get_functiondef('fn_generate_scope_credit_invoices(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure))='851f015057ecefc7ab4162cc36fa522c'
 AND md5(pg_get_functiondef('smarter_private.weekly_credit_invoices(timestamp with time zone,timestamp with time zone)'::regprocedure))='8e9911d5eee5cd339e6345f45fce47da'
 AND md5(pg_get_functiondef('smarter_private.weekly_final_credit_documents(timestamp with time zone,timestamp with time zone,boolean)'::regprocedure))='e19dc948b151178ec937acce50b03c46') THEN RAISE EXCEPTION 'weekly_invoice_reconciliation_predecessor_changed'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION smarter_private.weekly_invoice_review(p_kind text, p_scope uuid, p_party uuid, p_from timestamptz, p_to timestamptz, p_reason text, p_evidence jsonb)
 RETURNS void LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 alert_id uuid := md5(concat_ws('|','weekly_invoice_review_v1',p_kind,p_scope,p_party,
                      extract(epoch FROM p_from),extract(epoch FROM p_to)))::uuid;
 evidence jsonb;
BEGIN
 IF p_reason IS NULL THEN
   UPDATE public.financial_alerts SET resolved=true,resolved_at=now(),resolution='Invoice reconciled and issued'
    WHERE id=alert_id AND NOT resolved;
   RETURN;
 END IF;
 evidence:=jsonb_build_object('invoice_kind',p_kind,'scope_id',p_scope,'party_id',p_party,
    'period_start',p_from,'period_end',p_to,'reason',p_reason,'evidence',p_evidence);
 INSERT INTO public.financial_alerts AS alert(id,severity,source,message,context,resolved)
 VALUES(alert_id,'critical','weekly_invoice_reconciliation',
   'Weekly '||p_kind||' invoice held. Review the closing amounts and parties, then retry issuance for this week.',evidence,false)
 ON CONFLICT(id) DO UPDATE SET context=EXCLUDED.context,resolved=false,resolved_at=NULL,resolved_by=NULL,resolution=NULL
 WHERE alert.context IS DISTINCT FROM EXCLUDED.context OR alert.resolved;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_invoice_review(text,uuid,uuid,timestamptz,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.fn_generate_credit_invoice(p_agent_id uuid, p_period_start timestamp with time zone, p_period_end timestamp with time zone, p_debt_owed numeric, p_due_date timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 v_agent public.agents%ROWTYPE;
 v_row public.credit_invoices%ROWTYPE;
 v_invoiced numeric;
 v_available numeric; carry_dispute boolean;
BEGIN
 IF p_agent_id IS NULL THEN RAISE EXCEPTION 'agent_required' USING ERRCODE='22023'; END IF;
 SELECT * INTO v_agent FROM public.agents WHERE id=p_agent_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'agent_not_found' USING ERRCODE='22023'; END IF;
 IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR
   (auth.uid()<>v_agent.user_id AND NOT public.fn_is_platform_admin()
    AND NOT public.fn_is_club_admin_uid(v_agent.club_id))) THEN
   RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501';
 END IF;
 IF p_period_start IS NULL OR p_period_end IS NULL OR p_due_date IS NULL
   OR NOT isfinite(p_period_start) OR NOT isfinite(p_period_end) OR NOT isfinite(p_due_date)
   OR p_period_start>=p_period_end OR p_period_end>now() OR p_due_date<p_period_end
   OR p_debt_owed IS NULL OR p_debt_owed::text IN ('NaN','Infinity','-Infinity')
   OR p_debt_owed<=0 OR p_debt_owed<>round(p_debt_owed,2) THEN
   RAISE EXCEPTION 'invalid_credit_invoice_terms' USING ERRCODE='22023';
 END IF;
 -- An issued document is immutable. Replay returns its original terms.
 SELECT * INTO v_row FROM public.credit_invoices WHERE agent_id=p_agent_id AND period_end=p_period_end;
 IF FOUND THEN RETURN jsonb_build_object('success',true,'duplicate',true,'invoice',to_jsonb(v_row)); END IF;
 IF COALESCE(v_agent.is_prepaid,false) THEN
   RETURN jsonb_build_object('success',false,'error','prepaid_agent');
 END IF;
 SELECT b.amount_owed INTO v_available FROM public.agent_credit_weekly_basis b
  WHERE b.agent_id=p_agent_id AND b.period_start=p_period_start AND b.period_end=p_period_end;
 IF NOT FOUND THEN RAISE EXCEPTION 'pre_rakeback_credit_basis_required' USING ERRCODE='55000'; END IF;
 IF p_debt_owed IS DISTINCT FROM v_available THEN RAISE EXCEPTION 'credit_invoice_basis_mismatch' USING ERRCODE='23514'; END IF;
 SELECT EXISTS(SELECT FROM public.credit_invoices i WHERE i.agent_id=p_agent_id AND i.status='disputed' AND i.period_end<p_period_end AND EXISTS(SELECT FROM public.agent_credit_weekly_basis b WHERE b.agent_id=i.agent_id AND b.period_end=i.period_end)) INTO carry_dispute;
 -- Older tracking statements describe the same replenishable balance. Preserve
 -- their original amounts and payments, superseding only the unpaid remainder.
 UPDATE public.credit_invoices i SET status='void',amount_remaining=0,
  void_reason='Superseded By Agent Wallet Top-Up Statement Ending '||p_period_end::text
 WHERE i.agent_id=p_agent_id AND i.period_end<p_period_end AND i.status IN('pending','partial','overdue','disputed')
  AND EXISTS(SELECT FROM public.agent_credit_weekly_basis b WHERE b.agent_id=i.agent_id AND b.period_end=i.period_end);
 INSERT INTO public.credit_invoices(agent_id,period_start,period_end,debt_owed,amount_paid,amount_remaining,status,due_date)
 VALUES(p_agent_id,p_period_start,p_period_end,p_debt_owed,0,p_debt_owed,CASE WHEN carry_dispute THEN 'disputed' ELSE 'pending' END,p_due_date)
 RETURNING * INTO v_row;
 IF NOT EXISTS (
   SELECT FROM public.agent_credit_weekly_basis b
   JOIN public.settlement_invoices i ON i.source_credit_invoice_id=v_row.id
   WHERE b.agent_id=p_agent_id AND b.period_start=p_period_start AND b.period_end=p_period_end
     AND i.invoice_type='transaction_receipt' AND i.breakdown->>'kind'='credit_invoice'
     AND i.club_id=b.club_id AND i.from_entity_type='club' AND i.from_entity_id=b.club_id::text
     AND i.to_entity_type='agent' AND i.to_entity_id=v_agent.user_id::text
     AND v_row.debt_owed=greatest(b.credit_line-b.agent_wallet_before_rakeback,0)
     AND i.gross_amount=v_row.debt_owed AND i.net_amount=v_row.debt_owed AND i.deductions=0
     AND i.breakdown->'weekly_credit_basis'=jsonb_build_object('version',1,'credit_line',b.credit_line,
       'agent_wallet_before_rakeback',b.agent_wallet_before_rakeback)
 ) THEN RAISE EXCEPTION 'weekly_agent_invoice_document_mismatch' USING ERRCODE='PWI01'; END IF;
 RETURN jsonb_build_object('success',true,'duplicate',false,'invoice',to_jsonb(v_row));
END $function$;
CREATE OR REPLACE FUNCTION public.fn_union_issue_weekly_invoices(p_union_id uuid, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end timestamp with time zone DEFAULT NULL::timestamp with time zone, p_notify boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_from timestamptz := COALESCE(p_start, public.fn_union_prev_week_start(now()));
  v_to   timestamptz := COALESCE(p_end,   public.fn_union_week_start(now()));
  v_due  timestamptz;
  v_union_name text;
  r record;
  v_period_id uuid;
  v_invoice_id uuid;
  v_already_sent boolean;
  v_issued int := 0;
  v_notified int := 0;
  v_notified_batch int := 0;
  v_messaged int := 0;
  v_basis_exact boolean;
  v_msg jsonb;
  v_body text;
  v_number text;
  v_out jsonb := '[]'::jsonb;
  v_recorded_eco numeric;
  v_eco_recorded boolean;
  v_recorded_base numeric;
  v_recorded_rate numeric;
  v_components jsonb;
  v_round_one uuid;
  v_payouts jsonb;
  v_qualified jsonb;
  v_expected_result numeric;
  v_expected_rakeback numeric;
  v_expected_signed numeric;
  v_held jsonb := '[]';
  v_advance_ids uuid[];
  v_advance_total numeric;
  v_claim_count integer;
  v_issued_due timestamptz;
BEGIN
  IF v_caller IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM unions u WHERE u.id = p_union_id AND u.owner_id = v_caller)
     AND NOT EXISTS (SELECT 1 FROM union_admins ua
                      WHERE ua.union_id = p_union_id AND ua.user_id = v_caller) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authorized');
  END IF;

  -- Original owner/admin authorization above remains the first disclosure gate.
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-club-rakeback-documents:'||p_union_id::text||':'||extract(epoch FROM v_to)::text,0));
  PERFORM public.fn_require_union_pnl_evidence(p_union_id,v_from,v_to);

  /* THE GUARDS LIVE HERE, NOT ONLY IN THE CASCADE (Phase 6 verification,
     20260908). The Open Claw safety net calls this function directly. */
  IF EXISTS (SELECT 1 FROM public.union_settlement_floor f
              WHERE f.union_id = p_union_id AND v_from < f.earliest_period_start) THEN
    RETURN jsonb_build_object('success', false, 'error', 'before_settlement_floor',
                              'period_start', v_from, 'period_end', v_to);
  END IF;
  IF public.fn_union_setting(p_union_id, 'weekly_invoices_enabled', 1) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'weekly_invoices_disabled',
                              'period_start', v_from, 'period_end', v_to);
  END IF;
  -- A statement says "rakeback already moved in chips". It is issued only for a
  -- period whose round 1 is final, and then it reads that round's own rows.
  SELECT s.id,s.totals->'payout_by_club' INTO v_round_one,v_payouts FROM public.ca_settlements s
                  WHERE s.settlement_type = 'union_rakeback_close' AND s.union_id = p_union_id
                    AND s.state = 'final'
                    AND s.external_ref = p_union_id::text || ':'
                      || to_char(v_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || '..'
                      || to_char(v_to   at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'period_not_closed',
                              'period_start', v_from, 'period_end', v_to);
  END IF;

  -- Never due before it is issued (2026-11-15, audit G5).
  v_due := GREATEST(v_to, now()) + interval '3 days';
  SELECT u.name INTO v_union_name FROM unions u WHERE u.id = p_union_id;

  -- Is the seated-stack baseline this week's ECO rests on an exact one?
  SELECT bool_and(COALESCE(e.baseline_cash_exact, false))
    INTO v_basis_exact
    FROM fn_union_eco_adjustment(p_union_id, v_from, v_to) e;
  v_basis_exact := COALESCE(v_basis_exact, false);

  FOR r IN SELECT * FROM fn_union_club_invoice(p_union_id, v_from, v_to) ORDER BY club_id LOOP
    v_expected_result:=NULL;
    v_expected_rakeback:=NULL;
    v_expected_signed:=NULL;
    BEGIN
    v_msg := NULL;
    v_invoice_id := NULL;
    v_already_sent := false;

    /* THE DOCUMENT QUOTES THE RECORDED ECO (2026-09-21). union_eco_ledger
       is the recorded ECO for this period; fn_union_eco_record wrote it
       earlier in this settlement. fn_union_club_invoice now reads it, so
       this refusal should never fire - it exists because a square-up that
       cannot quote its own record must STOP, not state a number. On
       2026-09-14 a second live recomputation billed club a41434bb 11244.03
       against a recorded -11242.82. With ECO terms disabled nothing is
       recorded and nothing may be stated. */
    v_components:=smarter_private.union_eco_invoice_components(p_union_id,r.club_id,v_from,v_to);
    IF smarter_private.union_eco_terms_for_book(p_union_id,v_from,v_to)IS NOT NULL AND v_components->>'eco_version'IS DISTINCT FROM '2'
      AND NOT EXISTS(SELECT FROM public.union_eco_ledger WHERE union_id=p_union_id AND club_id=r.club_id AND period_start=v_from AND period_end=v_to)THEN
      RAISE EXCEPTION 'union_squareup_eco_activity_records_required' USING ERRCODE='23514';END IF;
    IF v_components ? 'weekly_player_results' AND (
      (v_components#>>'{weekly_player_results,total_net_loss}')::numeric IS DISTINCT FROM -r.players_won
      OR (v_components#>>'{weekly_player_results,rakeback_credit}')::numeric IS DISTINCT FROM r.rakeback_due)
    THEN RAISE EXCEPTION 'union_invoice_original_player_results_disagree' USING ERRCODE='23514';END IF;
    IF v_components->>'eco_version'='2' THEN
      v_recorded_eco:=(v_components->>'eco_amount')::numeric;v_recorded_base:=NULL;v_recorded_rate:=NULL;v_eco_recorded:=true;
    ELSE
    SELECT l.eco_amount, l.eco_base, l.eco_rate
      INTO v_recorded_eco, v_recorded_base, v_recorded_rate
      FROM union_eco_ledger l
     WHERE l.union_id = p_union_id AND l.club_id = r.club_id
       AND l.period_start = v_from AND l.period_end = v_to;
    v_eco_recorded := FOUND;
    END IF;
    IF r.eco_enabled AND NOT v_eco_recorded THEN
      RAISE EXCEPTION 'union_squareup_eco_not_recorded' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to, 'stated_eco', r.eco_amount)::text;
    END IF;
    /* THE RECORD ANSWERS FOR ITS OWN ARITHMETIC (2026-09-25). The
       comparison below it - the document against union_eco_ledger - is
       the record against itself since 20260921040847 taught
       fn_union_club_invoice to RETURN the recorded amount, and a
       rehearsal proved it silent while a recorded value was mutated by
       0.01. The independent basis is IN the record: eco_base, eco_rate
       and eco_amount are stored side by side, all NOT NULL, and the
       producer defines the amount as round(-eco_rate*eco_base,2)
       (fn_union_pnl_evidence_report). Three stored numerics, no
       recomputation of the week, no second snapshot - so this can fire
       without resurrecting the 2026-09-14 overstatement that a second
       VOLATILE recomputation caused. The two arms below it are kept and
       are not weakened: the ECO-disabled arm is the one arm of the old
       comparison that could always fire. */
    IF r.eco_enabled AND v_eco_recorded AND v_components->>'eco_version' IS DISTINCT FROM '2'
       AND (v_recorded_base IS NULL OR v_recorded_rate IS NULL
            OR round(-v_recorded_rate * v_recorded_base, 2)
               IS DISTINCT FROM round(COALESCE(v_recorded_eco, 0), 2)) THEN
      RAISE EXCEPTION 'union_squareup_eco_record_fails_its_own_arithmetic' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'recorded_eco', v_recorded_eco, 'recorded_base', v_recorded_base,
          'recorded_rate', v_recorded_rate,
          'base_times_rate', round(-v_recorded_rate * v_recorded_base, 2))::text,
        HINT = 'union_eco_ledger.eco_amount must equal round(-eco_rate*eco_base,2). A record that does not support its own figure cannot be invoiced.';
    END IF;
    IF round(COALESCE(r.eco_amount, 0), 2)
       IS DISTINCT FROM round(COALESCE(v_recorded_eco, 0), 2) THEN
      RAISE EXCEPTION 'union_squareup_eco_disagrees_with_record' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'stated_eco', r.eco_amount, 'recorded_eco', v_recorded_eco)::text;
    END IF;
    IF NOT r.eco_enabled AND round(COALESCE(v_recorded_eco, 0), 2) <> 0 THEN
      RAISE EXCEPTION 'union_squareup_eco_disagrees_with_record' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'stated_eco', r.eco_amount, 'recorded_eco', v_recorded_eco,
          'eco_enabled', false)::text;
    END IF;

    SELECT sp.id INTO v_period_id
      FROM settlement_periods sp
     WHERE sp.club_id = r.club_id AND sp.union_id = p_union_id
       AND sp.start_at = v_from AND sp.end_at = v_to
     ORDER BY sp.created_at DESC LIMIT 1;

    IF v_period_id IS NULL THEN
      INSERT INTO settlement_periods (club_id, union_id, period_number, year,
                                      start_at, end_at, status)
      VALUES (r.club_id, p_union_id,
              EXTRACT(week FROM v_from)::int, EXTRACT(isoyear FROM v_from)::int,
              v_from, v_to, 'processing')
      RETURNING id INTO v_period_id;
    END IF;

    -- Reuse the number this document already carries. Take a new one ONLY
    -- when there is no document yet: the upsert below may take the ON
    -- CONFLICT path, and a number taken and not used is a gap in the series.
    SELECT si.id,si.invoice_number,coalesce(si.message_sent,false) INTO v_invoice_id,v_number,v_already_sent
      FROM settlement_invoices si
     WHERE si.club_id = r.club_id AND si.period_id = v_period_id
       AND si.invoice_type = 'union_weekly_squareup';
    IF NOT FOUND THEN
      -- Freeze and lock the advance IDs in the order shared by concurrent closes.
      SELECT coalesce(array_agg(a.id ORDER BY a.id),'{}'::uuid[]),coalesce(sum(a.amount),0)
        INTO v_advance_ids,v_advance_total
        FROM (SELECT p.id,p.amount FROM public.union_presettlements p
              WHERE p.union_id=p_union_id AND p.club_id=r.club_id AND p.received_at<v_to
                AND p.applied_settlement_id IS NULL ORDER BY p.id FOR UPDATE) a;
      IF v_advance_total IS DISTINCT FROM r.presettled THEN
        RAISE EXCEPTION 'weekly_invoice_advances_changed_retry' USING ERRCODE='55P03';
      END IF;
      IF r.outstanding IS DISTINCT FROM round(r.players_won+r.rakeback_due+v_advance_total,2)
         OR r.direction IS DISTINCT FROM (CASE WHEN r.outstanding>0 THEN 'union owes club'
           WHEN r.outstanding<0 THEN 'club owes union' ELSE 'square' END) THEN
        RAISE EXCEPTION 'weekly_invoice_collection_amount_mismatch' USING ERRCODE='23514';
      END IF;
      IF v_components ? 'weekly_player_results' THEN
        v_expected_result:=-(v_components#>>'{weekly_player_results,total_net_loss}')::numeric;
      ELSE
        IF v_qualified IS NULL THEN
          SELECT jsonb_object_agg(x->>'club_id',x) INTO v_qualified
            FROM jsonb_array_elements(public.fn_union_pnl_qualified_clubs(p_union_id,v_from,v_to)->'clubs') x;
        END IF;
        v_expected_result:=(v_qualified->r.club_id::text->>'cash_player_pnl')::numeric
                          +(v_qualified->r.club_id::text->>'tournament_player_pnl')::numeric;
      END IF;
      -- The final rakeback receipt omits clubs whose payout was zero.
      IF jsonb_typeof(v_payouts)='object' THEN
        v_expected_rakeback:=coalesce((v_payouts->>r.club_id::text)::numeric,0);
      END IF;
      v_expected_signed:=round(v_expected_result+v_expected_rakeback+v_advance_total,2);
      IF v_expected_signed IS NULL OR v_expected_result IS DISTINCT FROM r.players_won
        OR v_expected_rakeback IS DISTINCT FROM r.rakeback_due THEN
        RAISE EXCEPTION 'weekly_club_closing_basis_mismatch' USING ERRCODE='PWI01';
      END IF;
      v_components:=v_components||jsonb_build_object('weekly_collection',jsonb_build_object(
        'version',1,'basis','player_result_plus_rakeback','prior_advance_to_union',v_advance_total,
        'advance_ids',to_jsonb(v_advance_ids),'player_win_loss',r.players_won,
        'rakeback_credit',r.rakeback_due,'net_before_advances',-round(r.players_won+r.rakeback_due,2),
        'net_after_advances',-r.outstanding));
      v_number := public.fn_next_invoice_number(p_union_id, now());

      INSERT INTO settlement_invoices (
        club_id, period_id, invoice_type, invoice_number,
        from_entity_type, from_entity_id, to_entity_type, to_entity_id,
        gross_amount, net_amount, deductions, breakdown, status,
        chips_transferred, due_at, notes)
      VALUES (
        r.club_id, v_period_id, 'union_weekly_squareup', v_number,
        CASE WHEN r.outstanding >= 0 THEN 'union' ELSE 'club' END,
        CASE WHEN r.outstanding >= 0 THEN p_union_id::text ELSE r.club_id::text END,
        CASE WHEN r.outstanding >= 0 THEN 'club'  ELSE 'union' END,
        CASE WHEN r.outstanding >= 0 THEN r.club_id::text ELSE p_union_id::text END,
        abs(r.outstanding), abs(r.outstanding), 0,
        jsonb_build_object(
          'union_id', p_union_id, 'union_name', v_union_name,
          'club_id', r.club_id, 'club_name', r.club_name,
          'period_start', r.period_start, 'period_end', r.period_end,
          'rake_generated', r.rake_generated,
          'union_fee_kept', r.union_fee_kept,
          'rakeback_due',   r.rakeback_due,
          'players_won',    r.players_won,
          'player_pnl_net', r.player_pnl_net,
          'eco_amount',     r.eco_amount,
          'eco_enabled',    r.eco_enabled,
          'presettled',     r.presettled,
          'settled_in_chips', r.settled_in_chips,
          'outstanding',    r.outstanding,
          'net_position',   r.net_position,
          'direction',      r.direction,
          'baseline_cash_exact', v_basis_exact,
          'computed_at',    now())||v_components,
        'generated', false, v_due,
        'Weekly player win/loss including fees paid: ' || r.players_won::text
        || E'\nRakeback credited to the club: ' || r.rakeback_due::text
        || E'\nPlayer result plus rakeback (positive union pays club): ' || round(r.players_won+r.rakeback_due,2)::text
        || E'\nPrior club advances applied: ' || v_advance_total::text
        || E'\nAmount after advances (positive union pays club): ' || r.outstanding::text)
      ON CONFLICT (club_id, period_id, invoice_type)
        WHERE invoice_type = 'union_weekly_squareup'
      DO NOTHING
      RETURNING id,coalesce(message_sent,false) INTO v_invoice_id,v_already_sent;
      IF v_invoice_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.settlement_invoices i WHERE i.id=v_invoice_id AND i.club_id=r.club_id
          AND i.from_entity_type=(CASE WHEN v_expected_signed<0 THEN 'club' ELSE 'union' END)
          AND i.from_entity_id=(CASE WHEN v_expected_signed<0 THEN r.club_id ELSE p_union_id END)::text
          AND i.to_entity_type=(CASE WHEN v_expected_signed<0 THEN 'union' ELSE 'club' END)
          AND i.to_entity_id=(CASE WHEN v_expected_signed<0 THEN p_union_id ELSE r.club_id END)::text
          AND i.gross_amount=abs(v_expected_signed) AND i.net_amount=abs(v_expected_signed) AND i.deductions=0
          AND i.breakdown->'weekly_collection'=v_components->'weekly_collection'
      ) THEN RAISE EXCEPTION 'weekly_club_invoice_document_mismatch' USING ERRCODE='PWI01'; END IF;
      IF v_invoice_id IS NOT NULL AND cardinality(v_advance_ids)>0 THEN
        UPDATE public.union_presettlements SET applied_settlement_id=v_round_one
          WHERE id=ANY(v_advance_ids) AND applied_settlement_id IS NULL;
        GET DIAGNOSTICS v_claim_count=ROW_COUNT;
        IF v_claim_count<>cardinality(v_advance_ids) THEN
          RAISE EXCEPTION 'weekly_invoice_advance_claim_changed' USING ERRCODE='55000';
        END IF;
      END IF;
    END IF;

    -- A concurrent insert may have already issued this document.
    IF v_invoice_id IS NULL THEN
      SELECT si.id, COALESCE(si.message_sent, false)
        INTO v_invoice_id, v_already_sent
        FROM settlement_invoices si
       WHERE si.club_id = r.club_id
         AND si.period_id = v_period_id
         AND si.invoice_type = 'union_weekly_squareup';
    END IF;

    v_issued := v_issued + 1;

    -- Advances may have been consumed since a previous issuance.
    SELECT (si.breakdown->>'outstanding')::numeric,si.breakdown->>'direction',si.due_at
      INTO r.outstanding,r.direction,v_issued_due FROM public.settlement_invoices si WHERE si.id=v_invoice_id;

    -- Delivery is mandatory and shared with every accounting invoice.
    v_msg := public.fn_deliver_accounting_invoice(v_invoice_id);
    v_notified := v_notified + CASE WHEN v_already_sent THEN (v_msg->>'new_deliveries')::int ELSE (v_msg->>'delivered')::int END;
    v_messaged := v_messaged + CASE WHEN v_already_sent THEN (v_msg->>'new_deliveries')::int ELSE (v_msg->>'delivered')::int END;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'club_id', r.club_id, 'club_name', r.club_name,
      'invoice_id', v_invoice_id, 'outstanding', r.outstanding,
      'direction', r.direction, 'due_at', v_issued_due,
      'messaged', COALESCE((v_msg->>'delivered')::int, 0),
      'already_sent', v_already_sent));
    PERFORM smarter_private.weekly_invoice_review('club',p_union_id,r.club_id,v_from,v_to,NULL,NULL);
    EXCEPTION WHEN SQLSTATE 'PWI01' OR check_violation THEN
      IF SQLERRM NOT IN ('weekly_club_closing_basis_mismatch','weekly_club_invoice_document_mismatch',
        'weekly_invoice_collection_amount_mismatch','union_invoice_original_player_results_disagree') THEN RAISE; END IF;
      PERFORM smarter_private.weekly_invoice_review('club',p_union_id,r.club_id,v_from,v_to,SQLERRM,
        jsonb_build_object('expected_player_result',v_expected_result,'expected_rakeback',v_expected_rakeback,
          'expected_signed_balance',v_expected_signed,'quoted_player_result',r.players_won,
          'quoted_rakeback',r.rakeback_due,'quoted_signed_balance',r.outstanding));
      v_held:=v_held||jsonb_build_array(jsonb_build_object('club_id',r.club_id,'reason',SQLERRM));
    END;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'union_id', p_union_id,
    'period_start', v_from, 'period_end', v_to, 'due_at', v_due,
    'baseline_cash_exact', v_basis_exact,
    'invoices', v_issued, 'notified', v_notified, 'messenger_deliveries', v_messaged,
    'detail', v_out, 'held',v_held);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_generate_scope_credit_invoices(p_club_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_basis record;r jsonb;generated int:=0;duplicates int:=0; held int:=0;
BEGIN
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
 IF p_club_id IS NULL OR p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_from>=p_to OR p_to>now() THEN RAISE EXCEPTION 'invalid_credit_scope' USING ERRCODE='22023'; END IF;
 IF p_to<(SELECT activated_at FROM public.agent_credit_tracking_policy WHERE singleton) THEN RETURN jsonb_build_object('success',true,'generated',0,'duplicate',0,'failed',0,'legacy_period',true); END IF;
 IF NOT EXISTS(SELECT FROM public.agent_credit_weekly_scopes captured WHERE captured.club_id=p_club_id AND captured.period_start=p_from AND captured.period_end=p_to) THEN RAISE EXCEPTION 'pre_rakeback_credit_basis_required' USING ERRCODE='55000'; END IF;
 FOR v_basis IN SELECT * FROM public.agent_credit_weekly_basis WHERE club_id=p_club_id AND period_start=p_from AND period_end=p_to AND amount_owed>0 ORDER BY agent_id LOOP
  BEGIN
  r:=public.fn_generate_credit_invoice(v_basis.agent_id,p_from,p_to,v_basis.amount_owed,p_to+interval '2 days');
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'credit_invoice_generation_failed' USING DETAIL=r::text; END IF;
  IF r->>'duplicate'='true' THEN duplicates:=duplicates+1; ELSE generated:=generated+1; END IF;
  PERFORM smarter_private.weekly_invoice_review('agent',p_club_id,v_basis.agent_id,p_from,p_to,NULL,NULL);
  EXCEPTION WHEN SQLSTATE 'PWI01' OR check_violation THEN
   IF SQLERRM NOT IN ('weekly_agent_invoice_document_mismatch','weekly_credit_document_basis_mismatch',
                      'credit_invoice_basis_mismatch') THEN RAISE; END IF;
   PERFORM smarter_private.weekly_invoice_review('agent',p_club_id,v_basis.agent_id,p_from,p_to,SQLERRM,
     jsonb_build_object('credit_line',v_basis.credit_line,'wallet_before_rakeback',v_basis.agent_wallet_before_rakeback,
       'expected_amount',greatest(v_basis.credit_line-v_basis.agent_wallet_before_rakeback,0),'basis_amount',v_basis.amount_owed));
   held:=held+1;
  END;
 END LOOP;
 UPDATE public.credit_invoices i SET status='void',amount_remaining=0,void_reason='Superseded By Fully Funded Agent Wallet Statement Ending '||p_to::text WHERE i.period_end<p_to AND i.status IN('pending','partial','overdue','disputed') AND EXISTS(SELECT FROM public.agent_credit_weekly_basis previous_basis WHERE previous_basis.agent_id=i.agent_id AND previous_basis.period_end=i.period_end) AND EXISTS(SELECT FROM public.agent_credit_weekly_basis current_basis WHERE current_basis.agent_id=i.agent_id AND current_basis.club_id=p_club_id AND current_basis.period_start=p_from AND current_basis.period_end=p_to AND current_basis.amount_owed=0);
 RETURN jsonb_build_object('success',true,'generated',generated,'duplicate',duplicates,'failed',held);
END $function$;
CREATE OR REPLACE FUNCTION smarter_private.weekly_credit_invoices(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  midway constant uuid:='fade0000-0000-0000-0000-000000000001';
  book jsonb; entry jsonb; bill record; prior text; sent boolean:=false;
BEGIN
  IF NOT EXISTS (SELECT FROM smarter_private.weekly_payout_financial_receipts r WHERE r.scope_kind='union'
    AND r.scope_id=midway AND r.period_start=p_from AND r.period_end=p_to)
    OR EXISTS (SELECT FROM public.weekly_accounting_payout_pauses p WHERE p.period_end=p_to AND p.phase<>'released') THEN
    RETURN 'awaiting_rakeback';
  END IF;
  SELECT result->'round4_invoices' INTO book FROM public.union_accounting_runs
    WHERE scope_kind='union' AND scope_id=midway AND period_start=p_from AND period_end=p_to AND status='complete';
  IF book->>'success' IS DISTINCT FROM 'true' OR jsonb_typeof(book->'detail') IS DISTINCT FROM 'array' THEN RETURN 'awaiting_club_invoices'; END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(book->'detail') LOOP
    IF (entry->>'club_id')::uuid=midway THEN CONTINUE; END IF;
    IF NOT EXISTS (SELECT FROM public.accounting_invoice_deliveries d JOIN public.social_messages m ON m.id=d.message_id
      JOIN public.fn_accounting_invoice_party_users('club',(entry->>'club_id')::uuid) u ON u.user_id=d.recipient_id
      WHERE d.invoice_id=(entry->>'invoice_id')::uuid) THEN
      PERFORM public.fn_deliver_accounting_invoice((entry->>'invoice_id')::uuid);
      IF NOT EXISTS (SELECT FROM public.accounting_invoice_deliveries d JOIN public.social_messages m ON m.id=d.message_id
        JOIN public.fn_accounting_invoice_party_users('club',(entry->>'club_id')::uuid) u ON u.user_id=d.recipient_id
        WHERE d.invoice_id=(entry->>'invoice_id')::uuid) THEN RETURN 'awaiting_club_invoices'; END IF;
      sent:=true;
    END IF;
  END LOOP;
  prior:=smarter_private.weekly_final_credit_documents(p_from,p_to,false);
  IF prior NOT IN ('invoices_delivered','ready') THEN RETURN prior; END IF;
  sent:=sent OR prior='invoices_delivered';
  -- Reissuance delivers recovered club documents directly. The original close record stays immutable.
  IF EXISTS (SELECT FROM jsonb_array_elements(coalesce(book->'held','[]')) h
    WHERE NOT EXISTS (SELECT FROM public.settlement_periods sp JOIN public.settlement_invoices i ON i.period_id=sp.id
      WHERE sp.union_id=midway AND sp.club_id=(h->>'club_id')::uuid AND sp.start_at=p_from AND sp.end_at=p_to
        AND i.club_id=sp.club_id AND i.invoice_type='union_weekly_squareup' AND i.message_sent)) THEN
    RETURN 'awaiting_club_invoices';
  END IF;
  IF NOT sent AND p_to >= '2026-11-16 08:00Z' THEN sent:=smarter_private.weekly_agent_statements_due(p_from,p_to); END IF;
  RETURN CASE WHEN sent THEN 'invoices_delivered' ELSE 'ready' END;
END $function$;
CREATE OR REPLACE FUNCTION smarter_private.weekly_final_credit_documents(p_from timestamp with time zone, p_to timestamp with time zone, p_only_final boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 DECLARE bill record; prior text; sent boolean:=false; incomplete boolean:=false;
 BEGIN
   IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('weekly-credit-documents:'||extract(epoch FROM p_to)::text,0));
   prior:=current_setting('app.deliver_weekly_credit_invoice',true);
  FOR bill IN SELECT b.agent_id,b.amount_owed,a.user_id,i.id invoice_id,i.net_amount,ci.debt_owed,ci.id credit_id,
    b.amount_owed-coalesce((SELECT sum(r.prior_due-r.revised_due) FROM smarter_private.weekly_credit_bill_reductions r WHERE r.invoice_id=ci.id AND r.document_id=i.id),0) approved_due
    FROM public.agent_credit_weekly_basis b
    JOIN public.agents a ON a.id=b.agent_id
    LEFT JOIN public.credit_invoices ci ON ci.agent_id=b.agent_id AND ci.period_start=b.period_start AND ci.period_end=b.period_end
    LEFT JOIN public.settlement_invoices i ON i.source_credit_invoice_id=ci.id
      AND i.invoice_type='transaction_receipt' AND i.breakdown->>'kind'='credit_invoice'
      AND i.club_id=b.club_id AND i.from_entity_type='club' AND i.from_entity_id=b.club_id::text
      AND i.to_entity_type='agent' AND i.to_entity_id=a.user_id::text
      AND i.gross_amount=b.amount_owed AND i.deductions=i.gross_amount-i.net_amount
    WHERE b.period_start=p_from AND b.period_end=p_to AND b.amount_owed>0 AND b.credit_line>0
    ORDER BY b.club_id,b.agent_id LOOP
    IF bill.invoice_id IS NULL OR bill.net_amount IS DISTINCT FROM bill.approved_due THEN
      incomplete:=true; CONTINUE;
    END IF;
    -- cutoff_credit_document
    IF bill.debt_owed IS DISTINCT FROM bill.approved_due AND smarter_private.weekly_agent_documents_released(p_from,p_to) THEN
      UPDATE public.credit_invoices c SET debt_owed=bill.approved_due,amount_remaining=bill.approved_due,
        status='pending',void_reason=NULL
      WHERE c.id=bill.credit_id AND c.debt_owed IS DISTINCT FROM bill.approved_due
        AND c.amount_paid=0 AND c.paid_at IS NULL AND c.amount_remaining=c.debt_owed
        AND ((c.status='pending' AND c.void_reason IS NULL) OR
           (c.status='void' AND c.void_reason='Agent wallet covers the credit line after weekly rakeback' AND c.debt_owed=0))
        AND NOT EXISTS(SELECT FROM public.credit_payments p WHERE p.invoice_id=c.id);
    END IF;
    IF NOT EXISTS (SELECT FROM public.accounting_invoice_deliveries d JOIN public.social_messages m ON m.id=d.message_id
      WHERE d.invoice_id=bill.invoice_id AND d.recipient_id=bill.user_id) THEN
      PERFORM set_config('app.deliver_weekly_credit_invoice',bill.invoice_id::text,true);
      PERFORM public.fn_deliver_accounting_invoice(bill.invoice_id);
      PERFORM set_config('app.deliver_weekly_credit_invoice',coalesce(prior,''),true);
      IF NOT EXISTS (SELECT FROM public.accounting_invoice_deliveries d JOIN public.social_messages m ON m.id=d.message_id
        WHERE d.invoice_id=bill.invoice_id AND d.recipient_id=bill.user_id) THEN RETURN 'awaiting_agent_credit_delivery'; END IF;
      sent:=true;
    END IF;
  END LOOP;

   IF incomplete THEN RETURN CASE WHEN sent THEN 'partial_credit_delivery' ELSE 'awaiting_agent_credit_document' END; END IF;
   RETURN CASE WHEN sent THEN 'invoices_delivered' ELSE 'ready' END;
 END $function$;
CREATE OR REPLACE FUNCTION public.fn_generate_all_credit_invoices(p_period_end timestamp with time zone DEFAULT date_trunc('week'::text, now()))
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE c record;r jsonb;generated int:=0;duplicates int:=0;failed int:=0;
BEGIN
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
 IF p_period_end IS NULL OR NOT isfinite(p_period_end) OR p_period_end>now() THEN RAISE EXCEPTION 'invalid_period_end' USING ERRCODE='22023'; END IF;
 FOR c IN SELECT DISTINCT club_id FROM public.agents WHERE NOT COALESCE(is_prepaid,false) AND credit_limit>0 LOOP
  r:=public.fn_generate_scope_credit_invoices(c.club_id,p_period_end-interval '7 days',p_period_end);
  generated:=generated+(r->>'generated')::int;duplicates:=duplicates+(r->>'duplicate')::int;
  failed:=failed+(r->>'failed')::int;
 END LOOP;
 RETURN jsonb_build_object('success',true,'generated',generated,'duplicate',duplicates,'failed',failed,'period_end',p_period_end);
END $function$;
REVOKE ALL ON FUNCTION public.fn_generate_credit_invoice(uuid,timestamp with time zone,timestamp with time zone,numeric,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_generate_credit_invoice(uuid,timestamp with time zone,timestamp with time zone,numeric,timestamp with time zone) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_union_issue_weekly_invoices(uuid,timestamp with time zone,timestamp with time zone,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_issue_weekly_invoices(uuid,timestamp with time zone,timestamp with time zone,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_generate_scope_credit_invoices(uuid,timestamp with time zone,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_generate_scope_credit_invoices(uuid,timestamp with time zone,timestamp with time zone) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.weekly_credit_invoices(timestamp with time zone,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.weekly_final_credit_documents(timestamp with time zone,timestamp with time zone,boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_generate_all_credit_invoices(timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_generate_all_credit_invoices(timestamp with time zone) TO service_role;
-- @probe-for: public.fn_generate_credit_invoice
DO $probe$
BEGIN
 BEGIN PERFORM public.fn_generate_credit_invoice(NULL,now(),now(),1,now());
   RAISE EXCEPTION 'invalid invoice probe accepted';
 EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'agent_required' THEN RAISE; END IF; END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_generate_scope_credit_invoices
DO $probe$
BEGIN
 BEGIN PERFORM public.fn_generate_scope_credit_invoices(NULL,now(),now());
   RAISE EXCEPTION 'invalid invoice probe accepted';
 EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'invalid_credit_scope' THEN RAISE; END IF; END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_generate_all_credit_invoices
DO $probe$
BEGIN
 BEGIN PERFORM public.fn_generate_all_credit_invoices(NULL);
   RAISE EXCEPTION 'invalid invoice probe accepted';
 EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'invalid_period_end' THEN RAISE; END IF; END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_union_issue_weekly_invoices
DO $probe$
BEGIN
 DECLARE actor uuid:=gen_random_uuid(); result jsonb;
 BEGIN
  PERFORM set_config('request.jwt.claim.sub',actor::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',actor)::text,true);
  IF auth.uid() IS DISTINCT FROM actor THEN RAISE EXCEPTION 'incorrect probe actor'; END IF;
  result:=public.fn_union_issue_weekly_invoices(gen_random_uuid(),now(),now(),false);
  IF result->>'error' IS DISTINCT FROM 'not authorized' THEN RAISE EXCEPTION 'unowned issuance accepted'; END IF;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.weekly_final_credit_documents
DO $probe$
BEGIN
 IF smarter_private.weekly_final_credit_documents('1900-01-01Z','1900-01-02Z',false) IS DISTINCT FROM 'ready' THEN RAISE EXCEPTION 'unexpected empty document state'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: smarter_private.weekly_credit_invoices
DO $probe$
BEGIN
 IF smarter_private.weekly_credit_invoices('1900-01-01Z','1900-01-02Z') IS DISTINCT FROM 'awaiting_rakeback' THEN RAISE EXCEPTION 'unexpected empty close state'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
DO $verify$ BEGIN
 IF NOT (md5(pg_get_functiondef('public.fn_generate_all_credit_invoices(timestamptz)'::regprocedure))='40c638b0af6c4a4256c82fd535049096'
  AND md5(pg_get_functiondef('public.fn_generate_credit_invoice(uuid, timestamptz, timestamptz, numeric, timestamptz)'::regprocedure))='faba36fe39c91b27f576bd6e8672da23'
  AND md5(pg_get_functiondef('public.fn_generate_scope_credit_invoices(uuid, timestamptz, timestamptz)'::regprocedure))='e131490927435418d9985f36c14420d0'
  AND md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid, timestamptz, timestamptz, boolean)'::regprocedure))='c94d90c9537793a5eaac33c29e625a03'
  AND md5(pg_get_functiondef('smarter_private.weekly_credit_invoices(timestamptz, timestamptz)'::regprocedure))='e4f4364b86d426cedbe9c6459017d46c'
  AND md5(pg_get_functiondef('smarter_private.weekly_final_credit_documents(timestamptz, timestamptz, boolean)'::regprocedure))='4a6c29b15b6fe9b875491d4e12c6bf7f'
  AND md5(pg_get_functiondef('smarter_private.weekly_invoice_review(text, uuid, uuid, timestamptz, timestamptz, text, jsonb)'::regprocedure))='63d27f411f219a183ed8f8888f284e08') THEN RAISE EXCEPTION 'weekly_invoice_reconciliation_installation_changed'; END IF;
END $verify$;
COMMIT;
