-- Synthetic users and closed weeks in the private qualification database.
CREATE FUNCTION assert_collection(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',label; END IF;
  RAISE NOTICE 'PASS: %', label;
END$$;
CREATE FUNCTION issue_test_week(lo timestamptz, hi timestamptz) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.fn_union_issue_weekly_invoices('fade0000-0000-0000-0000-000000000001',lo,hi)
$$;
CREATE FUNCTION close_test_week(lo timestamptz, hi timestamptz) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u uuid := 'fade0000-0000-0000-0000-000000000001';
BEGIN
  PERFORM public.fn_union_eco_record(u,lo,hi);
  INSERT INTO ca_settlements(settlement_type,union_id,state,external_ref,totals)
  VALUES ('union_rakeback_close',u,'final',u::text||':'||to_char(lo AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')||'..'||to_char(hi AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      jsonb_build_object('payout_by_club',(SELECT jsonb_object_agg(club_id::text,cash_earned+tournament_earned) FROM native_eco_facts)));
END$$;

-- Reissue an actual legacy document after a new advance is posted. A newly
-- posted advance remains available for the next original invoice.
BEGIN;
INSERT INTO union_presettlements(union_id,club_id,amount,received_at)
  VALUES ('fade0000-0000-0000-0000-000000000001',md5('native club')::uuid,3,'2026-11-01 23:00Z');
SELECT issue_test_week('2026-11-02 08:00Z','2026-11-09 08:00Z');
SELECT assert_collection((SELECT to_jsonb(i)=b.document AND i.net_amount=abs((b.document->>'net_amount')::numeric) AND NOT (i.breakdown?'weekly_collection')
    FROM settlement_invoices i,historical_collection_bytes b)
  AND (SELECT applied_settlement_id IS NULL FROM union_presettlements),
  'legacy undelivered document and new advance survive replay');
ROLLBACK;
-- Remove the isolated setup after checking history to exercise brand-new issuance.
TRUNCATE settlement_invoices, settlement_periods, ca_settlements;

-- Each scenario uses the real original P&L, ECO recorder, preview and issuer.
CREATE FUNCTION test_weekly_collection(loss numeric, rakeback numeric, advance numeric,
                                       expected numeric, label text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE u uuid := 'fade0000-0000-0000-0000-000000000001'; c uuid:=md5('native club')::uuid;
        lo timestamptz:='2026-10-26 07:00Z'; hi timestamptz:='2026-11-02 08:00Z';
        advance_id uuid; late_id uuid; inv settlement_invoices; snapshot jsonb; detail jsonb;
BEGIN
  UPDATE native_eco_facts SET cash_pnl=-loss,tournament_pnl=0,cash_earned=rakeback,tournament_earned=0;
  PERFORM close_test_week(lo,hi);
  INSERT INTO union_presettlements(union_id,club_id,amount,received_at)
    VALUES (u,c,advance,hi-interval '1 second') RETURNING id INTO advance_id;
  INSERT INTO union_presettlements(union_id,club_id,amount,received_at)
    VALUES (u,c,777,hi) RETURNING id INTO late_id;
  PERFORM assert_collection((SELECT outstanding=-expected FROM fn_union_club_invoice(u,lo,hi)),label||' preview');
  detail:=issue_test_week(lo,hi);
  SELECT * INTO STRICT inv FROM settlement_invoices WHERE invoice_type='union_weekly_squareup';
  snapshot:=inv.breakdown->'weekly_collection';
  PERFORM assert_collection(inv.net_amount=abs(expected) AND
    inv.from_entity_type=CASE WHEN expected>0 THEN 'club' ELSE 'union' END AND
    (inv.breakdown->>'outstanding')::numeric=-expected AND (inv.breakdown->>'eco_amount')::numeric<>0 AND
    snapshot=jsonb_build_object('version',1,'basis','player_result_plus_rakeback',
       'player_win_loss',-loss,'rakeback_credit',rakeback,'prior_advance_to_union',advance,
       'advance_ids',jsonb_build_array(advance_id),'net_before_advances',loss-rakeback,
       'net_after_advances',expected),label||' signed amount and complete original basis');
  PERFORM assert_collection((SELECT applied_settlement_id=(SELECT id FROM ca_settlements WHERE settlement_type='union_rakeback_close') FROM union_presettlements WHERE id=advance_id)
    AND (SELECT applied_settlement_id IS NULL FROM union_presettlements WHERE id=late_id),label||' receipt reference and cutoff');
  PERFORM assert_collection((SELECT sum(amount)=expected-777 FROM fn_union_club_statement_of_account(u,c,NULL)),label||' account counts each advance once');
  PERFORM assert_collection(smarter_private.union_weekly_invoice_body(inv.id) LIKE '%Player win/loss plus rakeback%'
    AND smarter_private.union_weekly_invoice_body(inv.id) LIKE '%Remaining Unpaid Balance:%'
    AND smarter_private.union_weekly_invoice_body(inv.id) NOT LIKE '%Amount Due Is What Remains: Combined ECO%',label||' delivered explanation');
  INSERT INTO union_presettlements(union_id,club_id,amount,received_at) VALUES (u,c,100,hi-interval '5 minutes');
  detail:=issue_test_week(lo,hi);
  PERFORM assert_collection((SELECT to_jsonb(i)=to_jsonb(inv) FROM settlement_invoices i WHERE i.id=inv.id)
    AND (detail#>>'{detail,0,outstanding}')::numeric=-expected
    AND (SELECT count(*)=1 FROM union_presettlements WHERE applied_settlement_id IS NOT NULL),label||' undelivered replay preserves original invoice and advance bytes');
  PERFORM assert_collection((SELECT presettled=877 FROM fn_union_club_invoice(u,hi,hi+interval '7 days')),label||' next week excludes the consumed advance');
  RETURN to_jsonb(inv);
END$$;

BEGIN;
SELECT test_weekly_collection(236896.42,197480.26,0,39416.16,'club owes union');
ROLLBACK;
BEGIN;
SELECT test_weekly_collection(-150,70,10,-230,'union owes club');
ROLLBACK;
BEGIN;
SELECT test_weekly_collection(100,70,30,0,'square');
ROLLBACK;
BEGIN;
SELECT test_weekly_collection(100,70,40,-10,'advance reverses recipient');
ROLLBACK;

CREATE TRIGGER issue_credit_document AFTER INSERT ON credit_invoices FOR EACH ROW EXECUTE FUNCTION fn_accounting_credit_document_on_insert();
INSERT INTO agents SELECT md5('agent')::uuid,md5('player')::uuid,md5('native club')::uuid;
INSERT INTO agent_credit_weekly_basis SELECT id,club_id,'2026-10-26 07:00Z','2026-11-02 08:00Z',46,100,54 FROM agents;
INSERT INTO credit_invoices(agent_id,period_start,period_end,debt_owed,due_date)
 SELECT id,'2026-10-26 07:00Z','2026-11-02 08:00Z',46,'2026-11-05 08:00Z' FROM agents;
SELECT assert_collection((SELECT net_amount=46 AND breakdown->'weekly_credit_basis'=
  '{"version":1,"credit_line":100,"agent_wallet_before_rakeback":54}'::jsonb
  FROM settlement_invoices WHERE source_credit_invoice_id IS NOT NULL),'agent cutoff operands on issued document');
CREATE TRIGGER record_credit_payment AFTER INSERT ON credit_payments FOR EACH ROW EXECUTE FUNCTION fn_accounting_credit_document_on_insert();
INSERT INTO credit_payments(invoice_id,amount,payment_method,transaction_id)
  SELECT id,12.34,'wallet',md5('payment')::uuid FROM credit_invoices;
SELECT assert_collection((SELECT net_amount=12.34 AND status='paid' AND chips_transferred
   AND breakdown->>'transaction_id'=md5('payment')::uuid::text
   AND (breakdown->>'credit_invoice_id')::uuid=(SELECT id FROM credit_invoices)
   FROM settlement_invoices WHERE source_credit_payment_id IS NOT NULL),'agent payment retains its own amount, invoice and transfer reference');
DO $$BEGIN
  BEGIN
    INSERT INTO credit_invoices(agent_id,period_start,period_end,debt_owed,due_date)
      SELECT id,'2026-10-26 07:00Z','2026-11-02 08:00Z',32,'2026-11-05 08:00Z' FROM agents;
    RAISE EXCEPTION 'incorrect debt accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM<>'weekly_credit_document_basis_mismatch' THEN RAISE; END IF;
  END;
END$$;

-- The original scalar ECO books have no cash/tournament split.
BEGIN;
INSERT INTO unions VALUES('fade0000-0000-0000-0000-000000000002',md5('native owner')::uuid,'Legacy Union','Preserve','{"eco_enabled":true,"eco_rate":0.1,"eco_base_mode":"club_cash_profit","eco_include_horses":true}');
INSERT INTO union_clubs SELECT 'fade0000-0000-0000-0000-000000000002',id FROM clubs;
INSERT INTO union_eco_ledger(union_id,club_id,period_start,period_end,eco_base,eco_rate,eco_amount,eco_base_mode,cash_players_won,total_rake_generated,rake_earned,include_horses)
SELECT 'fade0000-0000-0000-0000-000000000002',club_id,'2026-11-02 08:00Z','2026-11-09 08:00Z',-30,.1,3,'club_cash_profit',100,70,70,true FROM native_eco_facts;
INSERT INTO ca_settlements(settlement_type,union_id,state,external_ref,totals) VALUES ('union_rakeback_close','fade0000-0000-0000-0000-000000000002','final','fade0000-0000-0000-0000-000000000002:2026-11-02T08:00:00Z..2026-11-09T08:00:00Z','{}');
SELECT fn_union_issue_weekly_invoices('fade0000-0000-0000-0000-000000000002','2026-11-02 08:00Z','2026-11-09 08:00Z');
SELECT assert_collection((SELECT NOT(breakdown?'weekly_player_results') AND net_amount=70 AND from_entity_type='union'
  AND breakdown#>'{weekly_collection,player_win_loss}'='0'::jsonb AND breakdown#>'{weekly_collection,rakeback_credit}'='70'::jsonb
  FROM settlement_invoices WHERE breakdown->>'union_id'='fade0000-0000-0000-0000-000000000002'),'legacy ECO book gets full inputs and uses the same new collectible');
ROLLBACK;
