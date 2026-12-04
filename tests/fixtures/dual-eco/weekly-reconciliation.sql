-- Run the real close with one suspect candidate and one valid neighbor.
BEGIN;
CREATE FUNCTION test_corrupt_weekly_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.invoice_type='union_weekly_squareup' AND NEW.club_id=md5('native club')::uuid THEN
   NEW.from_entity_id:=md5('wrong payer')::uuid::text;
 ELSIF NEW.breakdown->>'kind'='credit_invoice' AND NEW.to_entity_id=md5('held recipient')::uuid::text THEN
   NEW.net_amount:=NEW.net_amount+1;
 END IF;
 RETURN NEW;
END$$;
CREATE TRIGGER test_suspect_candidate BEFORE INSERT ON settlement_invoices FOR EACH ROW EXECUTE FUNCTION test_corrupt_weekly_document();
INSERT INTO clubs VALUES(md5('other club')::uuid,'Other Club','O','other');
INSERT INTO union_clubs VALUES('fade0000-0000-0000-0000-000000000001',md5('other club')::uuid);
INSERT INTO native_eco_facts VALUES(md5('other club')::uuid,-10,0,8,7);
DO $clubs$
DECLARE u uuid:='fade0000-0000-0000-0000-000000000001'; bad uuid:=md5('native club')::uuid;
 good uuid:=md5('other club')::uuid; lo timestamptz:='2026-11-09 08:00Z'; hi timestamptz:='2026-11-16 08:00Z';
 report jsonb; original jsonb;
BEGIN
 UPDATE native_eco_facts SET cash_pnl=-150,tournament_pnl=0,cash_earned=20,tournament_earned=7 WHERE club_id=bad;
 PERFORM close_test_week(lo,hi);
 UPDATE ca_settlements SET totals=jsonb_build_object('payout_by_club',jsonb_build_object(bad::text,27,good::text,15))
   WHERE union_id=u;
 INSERT INTO union_presettlements(union_id,club_id,amount,received_at) VALUES(u,bad,10,hi-interval '1 hour');
 report:=issue_test_week(lo,hi);
 PERFORM assert_collection(report#>>'{held,0,reason}'='weekly_club_invoice_document_mismatch'
   AND jsonb_array_length(report->'held')=1 AND report->>'invoices'='1'
   AND (SELECT count(*)=1 FROM accounting_invoice_deliveries) AND (SELECT count(*)=0 FROM settlement_periods WHERE club_id=bad)
   AND (SELECT count(*)=1 FROM union_presettlements WHERE club_id=bad AND applied_settlement_id IS NULL)
   AND EXISTS(SELECT FROM financial_alerts WHERE NOT resolved AND context#>>'{evidence,expected_signed_balance}' IS NOT NULL),
   'club payer mismatch rolls back its document and claim, delivers valid neighbor and raises an actionable alert');
 INSERT INTO smarter_private.weekly_payout_financial_receipts VALUES('union',u,lo,hi);
 INSERT INTO union_accounting_runs VALUES('union',u,lo,hi,'complete',jsonb_build_object('round4_invoices',report));
 PERFORM assert_collection(smarter_private.weekly_credit_invoices(lo,hi)='awaiting_club_invoices',
   'completed close explicitly reports an unresolved club invoice after valid deliveries');
 SELECT to_jsonb(i) INTO STRICT original FROM settlement_invoices i WHERE i.club_id=good;
 PERFORM issue_test_week(lo,hi);
 PERFORM assert_collection((SELECT count(*)=1 FROM financial_alerts),'repeated mismatch retains one alert');
 ALTER TABLE settlement_invoices DISABLE TRIGGER test_suspect_candidate;
 UPDATE ca_settlements SET totals=jsonb_set(totals,ARRAY['payout_by_club',bad::text],'25') WHERE union_id=u;
 report:=issue_test_week(lo,hi);
 PERFORM assert_collection(report#>>'{held,0,reason}'='weekly_club_closing_basis_mismatch'
   AND (SELECT context#>>'{evidence,expected_rakeback}'='25' FROM financial_alerts),
   'final cash rakeback receipt is independently checked');
 UPDATE ca_settlements SET totals=jsonb_set(totals,ARRAY['payout_by_club',bad::text],'27') WHERE union_id=u;
 report:=issue_test_week(lo,hi);
 PERFORM assert_collection(report->'held'='[]' AND report->>'invoices'='2' AND
   (SELECT count(*)=1 FROM settlement_invoices WHERE club_id=bad AND invoice_type='union_weekly_squareup' AND net_amount=113 AND from_entity_id=bad::text AND to_entity_id=u::text)
   AND (SELECT count(*)=1 FROM union_presettlements WHERE club_id=bad AND applied_settlement_id IS NOT NULL)
   AND (SELECT resolved FROM financial_alerts) AND (SELECT original=to_jsonb(i) FROM settlement_invoices i WHERE i.club_id=good),
   'corrected issuance uses each advance once and preserves previously issued neighbor');
 PERFORM assert_collection(smarter_private.weekly_credit_invoices(lo,hi)='ready',
   'recovered club delivery releases the invoice gate against the original close');
 ALTER TABLE settlement_invoices ENABLE TRIGGER test_suspect_candidate;
END $clubs$;

DO $agents$
DECLARE c uuid:=md5('native club')::uuid; bad uuid:='00000000-0000-0000-0000-000000000001';
 good uuid:='00000000-0000-0000-0000-000000000002'; lo timestamptz:='2026-11-09 08:00Z'; hi timestamptz:='2026-11-16 08:00Z';
 report jsonb; last_bill uuid; valid_doc uuid; delivered text;
BEGIN
 INSERT INTO agents(id,user_id,club_id,credit_limit) VALUES(bad,md5('held recipient')::uuid,c,100),(good,md5('valid recipient')::uuid,c,100);
 INSERT INTO agent_credit_weekly_scopes VALUES(c,lo,hi);
 INSERT INTO agent_credit_weekly_basis VALUES(bad,c,lo,hi,70,100,30),(good,c,lo,hi,43,100,57);
 INSERT INTO agent_credit_weekly_basis VALUES(bad,c,lo-interval '7 days',lo,40,100,60);
 INSERT INTO credit_invoices(agent_id,period_start,period_end,debt_owed,amount_remaining,amount_paid,status,due_date)
   VALUES(bad,lo-interval '7 days',lo,40,40,0,'pending',lo+interval '2 days') RETURNING id INTO last_bill;
 report:=fn_generate_all_credit_invoices(hi);
 PERFORM assert_collection(report->>'failed'='1' AND report->>'generated'='1'
   AND NOT EXISTS(SELECT FROM credit_invoices WHERE agent_id=bad AND period_end=hi)
   AND (SELECT status='pending' AND amount_remaining=40 FROM credit_invoices WHERE id=last_bill)
   AND EXISTS(SELECT FROM financial_alerts WHERE NOT resolved AND context->>'reason'='weekly_agent_invoice_document_mismatch'),
   'agent amount mismatch rolls back new debt and prior invoice supersession without blocking valid agents');
 delivered:=smarter_private.weekly_final_credit_documents(lo,hi,false);
 SELECT i.id INTO STRICT valid_doc FROM settlement_invoices i JOIN credit_invoices b ON b.id=i.source_credit_invoice_id
 WHERE b.agent_id=good AND b.period_end=hi AND i.net_amount=43 AND i.to_entity_id=md5('valid recipient')::uuid::text;
 PERFORM assert_collection(delivered='partial_credit_delivery' AND EXISTS(SELECT FROM accounting_invoice_deliveries WHERE invoice_id=valid_doc),
  'missing first agent bill leaves week pending and delivers the valid later one');
 ALTER TABLE settlement_invoices DISABLE TRIGGER test_suspect_candidate;
 report:=fn_generate_all_credit_invoices(hi);
 PERFORM assert_collection(report->>'failed'='0' AND report->>'generated'='1' AND report->>'duplicate'='1'
   AND (SELECT status='void' FROM credit_invoices WHERE id=last_bill)
   AND (SELECT count(*)=2 FROM financial_alerts WHERE resolved)
   AND (SELECT count(*)=1 FROM accounting_invoice_deliveries WHERE invoice_id=valid_doc),
   'verified reissue resolves agent hold and preserves prior delivery');
END $agents$;
ROLLBACK;
