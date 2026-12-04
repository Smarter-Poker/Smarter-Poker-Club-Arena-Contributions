-- Close record, alert and delivery shapes touched by the actual production functions.
CREATE TABLE financial_alerts(id uuid PRIMARY KEY,severity text,source text,message text,context jsonb,
 resolved boolean,resolved_at timestamptz,resolved_by uuid,resolution text);
CREATE TABLE agent_credit_tracking_policy(singleton boolean,activated_at timestamptz);
INSERT INTO agent_credit_tracking_policy VALUES(true,'2026-01-01Z');
CREATE TABLE agent_credit_weekly_scopes(club_id uuid,period_start timestamptz,period_end timestamptz);
ALTER TABLE agents ADD is_prepaid boolean DEFAULT false,ADD credit_limit numeric;
ALTER TABLE credit_invoices ADD amount_paid numeric,ADD amount_remaining numeric,ADD status text,ADD paid_at timestamptz,ADD void_reason text;
CREATE TABLE smarter_private.weekly_credit_bill_reductions(invoice_id uuid,document_id uuid,prior_due numeric,revised_due numeric);
CREATE TABLE accounting_invoice_deliveries(invoice_id uuid,recipient_id uuid,message_id uuid);
CREATE TABLE social_messages(id uuid PRIMARY KEY);
CREATE TABLE smarter_private.weekly_payout_financial_receipts(scope_kind text,scope_id uuid,period_start timestamptz,period_end timestamptz);
CREATE TABLE weekly_accounting_payout_pauses(period_end timestamptz,phase text);
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$SELECT coalesce(auth.role()='service_role',false)$$;
CREATE FUNCTION fn_is_club_admin_uid(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION smarter_private.weekly_agent_documents_released(timestamptz,timestamptz) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_accounting_invoice_party_users(text,uuid) RETURNS TABLE(user_id uuid) LANGUAGE sql AS $$SELECT $2$$;
CREATE FUNCTION smarter_private.weekly_agent_statements_due(timestamptz,timestamptz) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE OR REPLACE FUNCTION fn_deliver_accounting_invoice(uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE msg uuid:=gen_random_uuid(); recipient uuid;
BEGIN
 SELECT CASE WHEN invoice_type='union_weekly_squareup' THEN club_id ELSE to_entity_id::uuid END
   INTO STRICT recipient FROM settlement_invoices WHERE id=$1;
 IF NOT EXISTS(SELECT FROM accounting_invoice_deliveries d WHERE d.invoice_id=$1) THEN
  INSERT INTO social_messages VALUES(msg);
  INSERT INTO accounting_invoice_deliveries VALUES($1,recipient,msg);
  UPDATE settlement_invoices SET message_sent=true WHERE id=$1;
  RETURN '{"delivered":1,"new_deliveries":1}'::jsonb;
 END IF;
 RETURN '{"delivered":1,"new_deliveries":0}'::jsonb;
END$$;
