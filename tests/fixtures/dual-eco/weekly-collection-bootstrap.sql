-- Bring only the original invoice owners into the isolated dual ECO database.
-- All predecessors are checked by the migration before installation.
SET check_function_bodies=off;
ALTER TABLE ca_settlements ADD id uuid PRIMARY KEY DEFAULT gen_random_uuid();
ALTER TABLE union_presettlements ADD id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ADD reference text, ADD method text;
ALTER TABLE settlement_invoices ADD source_credit_invoice_id uuid, ADD source_credit_payment_id uuid, ADD transferred_at timestamptz, ADD adjusts_invoice_id uuid;
CREATE TABLE accounting_received_payments(invoice_id uuid,amount numeric);
CREATE TABLE agents(id uuid PRIMARY KEY,user_id uuid,club_id uuid);
CREATE TABLE credit_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agent_id uuid,period_start timestamptz,period_end timestamptz,debt_owed numeric,due_date timestamptz);
CREATE TABLE credit_payments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),invoice_id uuid,amount numeric,payment_method text,transaction_id uuid,created_at timestamptz DEFAULT now());
CREATE TABLE agent_credit_weekly_basis(agent_id uuid,club_id uuid,period_start timestamptz,period_end timestamptz,amount_owed numeric,credit_line numeric,agent_wallet_before_rakeback numeric);
CREATE FUNCTION ca_can_view_club_finances(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_is_platform_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION smarter_private.weekly_zero_balance_document(settlement_invoices) RETURNS boolean LANGUAGE sql AS $$SELECT $1.net_amount=0$$;
-- Resolve the installer probe's transaction-local signed-in subject.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
                 nullif(current_setting('test.uid',true),''))::uuid
$$;
CREATE FUNCTION ca_can_view_whole_club_report(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
