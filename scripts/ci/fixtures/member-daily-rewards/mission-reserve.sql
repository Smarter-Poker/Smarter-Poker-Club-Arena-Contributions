-- Isolated tables used by the real Diamond adjustment, House availability and issuer functions.
ALTER TABLE public.profiles ADD COLUMN player_number text UNIQUE;
ALTER TABLE public.diamond_transactions ADD COLUMN source text;
CREATE TABLE public.diamond_purchase_lots(user_id uuid,issued bigint,consumed bigint,refunded bigint,arena_reserved bigint);
CREATE TABLE public.ca_diamond_house(id smallint PRIMARY KEY,balance bigint NOT NULL CHECK(balance>=0),updated_at timestamptz);
INSERT INTO public.ca_diamond_house VALUES(1,300,now());
CREATE TABLE public.ca_mint_policy(id smallint PRIMARY KEY,per_operation_cap_diamonds numeric,rolling_24h_cap_diamonds numeric,per_operation_cap_chips numeric,rolling_24h_cap_chips numeric);
INSERT INTO public.ca_mint_policy VALUES (1,1000000,102000000,10000000,25000000);
CREATE TABLE public.ca_diamond_house_earmarks(earmark_key text,purpose text,amount bigint,entry text);
INSERT INTO public.ca_diamond_house_earmarks VALUES('test-guarantee','guarantee',50,'open');
CREATE FUNCTION public.fn_ca_diamond_earmarks_open(p_purpose text) RETURNS bigint LANGUAGE sql STABLE AS $$
 SELECT coalesce(sum(CASE WHEN entry='open' THEN amount ELSE -amount END),0)::bigint
 FROM public.ca_diamond_house_earmarks WHERE p_purpose IS NULL OR purpose=p_purpose $$;
GRANT SELECT ON public.ca_diamond_house_earmarks TO service_role;
GRANT SELECT,UPDATE,DELETE,TRUNCATE ON public.ca_diamond_house TO service_role;
ALTER TABLE public.ca_manual_adjustments ALTER COLUMN id SET DEFAULT gen_random_uuid(),
 ALTER COLUMN status SET DEFAULT 'proposed', ADD COLUMN IF NOT EXISTS tournament_id uuid, ADD COLUMN IF NOT EXISTS decision_note text,
 ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),
 ADD COLUMN IF NOT EXISTS rejected_by uuid, ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
CREATE TABLE IF NOT EXISTS public.test_financial_alerts(payload jsonb);
CREATE TABLE IF NOT EXISTS public.financial_alerts(resolved boolean,resolved_at timestamptz,resolved_by uuid,source text,context jsonb);
CREATE OR REPLACE FUNCTION public.fn_raise_server_financial_alert(text,text,text,jsonb,text) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.test_financial_alerts VALUES($4) $$;
-- The canonical staff management check also considers club owners and incident recipients.
ALTER TABLE public.club_members ADD COLUMN role text;
CREATE TABLE public.unions(owner_id uuid);
CREATE TABLE public.ca_incident_recipients(user_id uuid,active boolean);
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role',true),''), 'authenticated') $$;
ALTER TABLE public.profiles ADD COLUMN role text;
UPDATE public.profiles SET role='admin' WHERE id IN (SELECT user_id FROM public.test_live_staff);
ALTER TABLE public.ca_mint_ledger ADD COLUMN holder_id uuid, ADD COLUMN holder_label text,
 ADD COLUMN balance_before numeric, ADD COLUMN balance_after numeric, ADD COLUMN supply_after numeric,
 ADD COLUMN reason text, ADD COLUMN performed_by uuid, ADD COLUMN performed_by_label text,
 ADD COLUMN chip_ledger_id uuid, ADD COLUMN diamond_tx_id uuid, ADD COLUMN origin text DEFAULT 'live',
 ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE public.ca_op_claims(op_id text,fn_name text,claimed_by uuid,result jsonb,finalized_at timestamptz,UNIQUE(op_id,fn_name));
-- Neither chip launch opening nor reversal ever applies to a Diamond test transaction.
CREATE FUNCTION public.fn_ca_launch_opening_authorized(text,text,text,uuid,numeric) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_launch_is_retirement_reversal(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
DROP FUNCTION public.fn_ca_mint(text,text,uuid,numeric,text,text,text);

-- No synthetic funds are held in arena custody. The production supply meter still counts all wallets and House funds.
CREATE FUNCTION public.fn_ca_arena_diamonds() RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$;
CREATE TABLE public.test_register_incidents(detail jsonb);
CREATE FUNCTION public.fn_ca_diamond_incident(text,text,uuid,numeric,text,jsonb) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.test_register_incidents VALUES($6) $$;
