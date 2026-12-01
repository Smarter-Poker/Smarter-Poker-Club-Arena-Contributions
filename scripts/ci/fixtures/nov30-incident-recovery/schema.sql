-- Minimal dependencies for the real captured incident functions. This fixture
-- never connects to production. Receipt writers deliberately inject failures
-- AFTER a write so the real bankers must roll that write back before retrying.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE SCHEMA proof;
CREATE TABLE proof.control (singleton boolean PRIMARY KEY DEFAULT true,
  epoch bigint DEFAULT 3, failure text DEFAULT '', pause_cleanup boolean DEFAULT false,
  pause_receipt boolean DEFAULT false);
INSERT INTO proof.control DEFAULT VALUES;
CREATE TABLE proof.receipts (id uuid DEFAULT gen_random_uuid(), kind text, hand_key text,
  amount numeric, PRIMARY KEY(kind,hand_key));
CREATE TABLE proof.balance (amount numeric NOT NULL);
INSERT INTO proof.balance VALUES(0);
CREATE FUNCTION proof.receipt(p_kind text,p_key text,p_amount numeric) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE r uuid; state text;
BEGIN
 INSERT INTO proof.receipts(kind,hand_key,amount) VALUES(p_kind,p_key,p_amount)
 ON CONFLICT DO NOTHING RETURNING id INTO r;
 IF r IS NOT NULL THEN UPDATE proof.balance SET amount=amount+p_amount; END IF;
 IF (SELECT pause_receipt FROM proof.control) THEN PERFORM pg_advisory_xact_lock(90113); END IF;
 SELECT failure INTO state FROM proof.control;
 IF state<>'' THEN RAISE EXCEPTION 'injected receipt failure' USING ERRCODE=state; END IF;
 IF r IS NULL THEN SELECT id INTO r FROM proof.receipts WHERE kind=p_kind AND hand_key=p_key; END IF;
 RETURN r;
END $$;
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS
$$ SELECT coalesce(current_setting('proof.authorized',true),'true') <> 'false' $$;
CREATE FUNCTION smarter_private.money_law_epoch() RETURNS bigint LANGUAGE sql AS
$$ SELECT epoch FROM proof.control $$;
CREATE FUNCTION public.fn_union_overseer_of_record(uuid,uuid) RETURNS boolean LANGUAGE sql AS
$$ SELECT true $$;

CREATE TABLE public.profiles(id uuid PRIMARY KEY,status text,email text,username text,
  is_horse boolean DEFAULT false,is_admin boolean DEFAULT false);
CREATE TABLE public.clubs(id uuid PRIMARY KEY,owner_id uuid,name text,union_id uuid,is_union boolean DEFAULT false);
CREATE TABLE public.unions(id uuid PRIMARY KEY,owner_id uuid,name text);
CREATE TABLE public.club_members(club_id uuid,user_id uuid,role text,status text,
  membership_lifecycle_status text);
CREATE TABLE public.union_admins(union_id uuid,user_id uuid);
CREATE TABLE public.tables(id uuid PRIMARY KEY,club_id uuid,union_id uuid,is_private boolean,status text);
CREATE TABLE public.union_wallets(union_id uuid PRIMARY KEY);
CREATE TABLE public.club_wallets(club_id uuid PRIMARY KEY);
CREATE TABLE public.cash_rake_pending(hand_id uuid PRIMARY KEY,table_id uuid,hand_number bigint,
  amount numeric,rake jsonb,attempts integer DEFAULT 0,last_attempt_at timestamptz,
  last_error text,terminal_epoch bigint,terminal_at timestamptz);
CREATE TABLE public.hand_bank_obligation_pending(hand_id uuid,table_id uuid,hand_number bigint,
  kind text,item_key text,union_id uuid,felt_amount numeric,obligation jsonb,
  attempts integer DEFAULT 0,last_attempt_at timestamptz,last_error text,terminal_epoch bigint,
  terminal_at timestamptz,PRIMARY KEY(hand_id,kind,item_key));
CREATE TABLE public.financial_alerts(severity text,source text,message text,context jsonb,
  resolved boolean DEFAULT false,resolved_at timestamptz,resolution text,created_at timestamptz DEFAULT now());
CREATE TABLE public.bbj_pools(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),club_id uuid,
  union_id uuid,status text,created_at timestamptz DEFAULT now(),main_balance numeric,
  backup_balance numeric,promo_balance numeric);
CREATE FUNCTION public.atomic_distribute_rake(uuid,uuid,uuid,integer,numeric,numeric,numeric,
  integer,jsonb,uuid,jsonb,text)
RETURNS TABLE(applied boolean,already_processed boolean,recovered boolean,rake_record_id uuid,
  spendable_route text,union_id_out uuid) LANGUAGE plpgsql AS $$
DECLARE prior boolean; r uuid;
BEGIN
 SELECT EXISTS(SELECT FROM proof.receipts WHERE kind='rake' AND hand_key=$3::text) INTO prior;
 r:=proof.receipt('rake',$3::text,$5);
 RETURN QUERY SELECT NOT prior,prior,false,r,'club'::text,NULL::uuid;
END $$;
CREATE FUNCTION public.bbj_record_contribution(uuid,uuid,uuid,numeric,integer,integer,integer,
  numeric,integer,uuid) RETURNS TABLE(id uuid) LANGUAGE sql AS
$$ SELECT proof.receipt('bbj_contribution',$2::text,$4) $$;
CREATE FUNCTION public.record_insurance_transaction(uuid,uuid,integer,uuid,numeric,numeric,
  numeric,numeric,boolean,varchar) RETURNS TABLE(id uuid) LANGUAGE sql AS
$$ SELECT proof.receipt('insurance',$1::text||':'||$3::text,$6-$8) $$;
CREATE TABLE public.hand_projection_outbox(hand_id uuid PRIMARY KEY,table_id uuid,hand_number bigint);
CREATE TABLE public.hand_history(id uuid PRIMARY KEY,table_id uuid,hand_number bigint);
CREATE TABLE public.hand_atomic_commits(hand_id uuid PRIMARY KEY,table_id uuid,hand_number bigint);

CREATE TABLE public.settlement_invoices(id uuid PRIMARY KEY,club_id uuid,invoice_type text,
  from_entity_type text,from_entity_id uuid,to_entity_type text,to_entity_id uuid,
  net_amount numeric,invoice_number text,breakdown jsonb DEFAULT '{}',status text DEFAULT 'generated',
  chips_transferred boolean DEFAULT false,transferred_at timestamptz,created_at timestamptz DEFAULT now(),
  due_at timestamptz,notes text,source_credit_invoice_id uuid,source_credit_payment_id uuid,
  source_ledger_id uuid,message_sent boolean DEFAULT false,message_sent_at timestamptz);
CREATE TABLE smarter_private.weekly_club_rakeback_documents(invoice_id uuid,union_id uuid,
  club_id uuid,period_end timestamptz,audience uuid[],fees numeric,rakeback numeric,
  player_net numeric,player_net_source text,settlement_id uuid);
CREATE TABLE public.accounting_cashier_events(id uuid,invoice_id uuid,club_id uuid,
  source_ledger_id uuid,amount numeric,audience_user_ids uuid[],issuer_representative_id uuid,
  issuer_name text,player_name text,event_kind text);
CREATE TABLE public.accounting_correction_documents(id uuid,invoice_id uuid,club_id uuid,
  source_ledger_id uuid,amount numeric,audience_user_ids uuid[],issuer_representative_id uuid,
  issuer_type text,issuer_id uuid,issuer_name text,payee_name text);
CREATE TABLE public.accounting_credit_change_documents_v1(id uuid,invoice_id uuid,
  operation_receipt_id uuid,audience_user_ids uuid[],issuer_name text,recipient_name text);
CREATE TABLE public.accounting_credit_reduction_operations_v1(id uuid,actor_user_id uuid,club_id uuid);
CREATE TABLE public.social_pages(id uuid,linked_entity_id text,linked_entity_type text);
CREATE TABLE public.social_conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  last_message_at timestamptz,last_message_preview text,updated_at timestamptz);
CREATE TABLE public.social_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid,
  sender_id uuid,content text,message_type text,media_metadata jsonb);
CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,
  type text,title text,message text,data jsonb,read boolean,action_url text,metadata jsonb);
CREATE TABLE public.accounting_invoice_deliveries(invoice_id uuid,recipient_id uuid,
  message_id uuid,notification_id uuid,PRIMARY KEY(invoice_id,recipient_id));
CREATE SEQUENCE proof.invoice_number;
CREATE FUNCTION public.fn_accounting_next_invoice_number() RETURNS text LANGUAGE sql AS
$$ SELECT 'PROOF-'||nextval('proof.invoice_number') $$;
CREATE FUNCTION public.fn_accounting_correction_is_unverified(uuid) RETURNS boolean LANGUAGE sql AS
$$ SELECT false $$;
CREATE FUNCTION smarter_private.weekly_zero_balance_document(public.settlement_invoices)
RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_cashier_notice_copy(public.accounting_cashier_events,uuid,text)
RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION smarter_private.private_accounting_conversation(uuid,text,uuid,uuid,uuid,text,uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE r uuid;
BEGIN INSERT INTO public.social_conversations DEFAULT VALUES RETURNING id INTO r; RETURN r; END $$;

CREATE UNLOGGED TABLE public.union_pnl_inventory_capture(singleton boolean PRIMARY KEY,captured_at timestamptz);
CREATE UNLOGGED TABLE public.union_pnl_inventory_checkpoints(boundary timestamptz PRIMARY KEY,
  base_boundary timestamptz,max_event_id bigint,row_count bigint,issue_count bigint,
  rows_md5 text,issues_md5 text,result_md5 text,legacy_verified boolean,seal_ms bigint);
CREATE UNLOGGED TABLE public.union_pnl_inventory_seal_layers(boundary timestamptz,
  layer_end timestamptz,layer_start timestamptz,base_boundary timestamptz,
  row_count bigint,issue_count bigint,layer_ms bigint);
CREATE UNLOGGED TABLE public.union_pnl_inventory_seal_layer_rows(boundary timestamptz,
  source_name text,row_id uuid,layer_end timestamptz,latest_event_id bigint,
  first_operation text,after_row jsonb);
CREATE UNLOGGED TABLE public.union_pnl_inventory_seal_layer_issues(boundary timestamptz,
  source_name text,row_id uuid,layer_end timestamptz,event_id bigint);
CREATE UNLOGGED TABLE public.union_pnl_inventory_seal_snapshot(boundary timestamptz NOT NULL,
  o_kind text NOT NULL,o_source_name text NOT NULL,o_row_id uuid NOT NULL,o_event_id bigint NOT NULL,
  o_first_operation text,o_after_row jsonb,
  PRIMARY KEY(boundary,o_kind,o_source_name,o_row_id,o_event_id));
CREATE UNLOGGED TABLE public.union_pnl_inventory_seal_snapshot_head(boundary timestamptz PRIMARY KEY,
  base_boundary timestamptz,row_count bigint NOT NULL,issue_count bigint NOT NULL,
  rows_md5 text NOT NULL,issues_md5 text NOT NULL,max_event_id bigint);
CREATE TABLE public.union_pnl_inventory_published_rows(boundary timestamptz,source_name text,
  row_id uuid,latest_event_id bigint,first_operation text,after_row jsonb);
CREATE TABLE public.union_pnl_inventory_published_issues(boundary timestamptz,source_name text,
  row_id uuid,event_id bigint);
CREATE TABLE public.union_pnl_inventory_seal_builds(boundary timestamptz,last_kind text,
  last_source text,last_row uuid,last_event bigint);
CREATE FUNCTION public.fn_union_week_start(timestamptz) RETURNS timestamptz LANGUAGE sql AS
$$ SELECT date_trunc('week',$1) $$;
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_union_accounting_run_at(timestamptz) RETURNS timestamptz LANGUAGE sql AS $$ SELECT $1 $$;
CREATE FUNCTION public.fn_accounting_close_gate_lifted_unstarted() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_union_pnl_inventory_seal_in_progress() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_weekly_close_first_visits_pending() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.union_accounting_runs(status text,result jsonb,finished_at timestamptz);
CREATE FUNCTION smarter_private.weekly_payout_due() RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.fn_midway_weekly_horse_promo_due() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION public.fn_accounting_close_windows_advance_due() RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.fn_accounting_close_seal_held(timestamptz) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_union_pnl_inventory_layer_settled(timestamptz) RETURNS boolean
LANGUAGE plpgsql AS $$ BEGIN
 IF (SELECT pause_cleanup FROM proof.control) THEN PERFORM pg_advisory_xact_lock(90111); END IF;
 RETURN false;
END $$;
CREATE FUNCTION public.fn_union_pnl_inventory_layer_state(timestamptz,timestamptz,timestamptz,timestamptz)
RETURNS TABLE(o_kind text,o_source_name text,o_row_id uuid,o_event_id bigint,o_first_operation text,o_after_row jsonb)
LANGUAGE plpgsql AS $$ BEGIN
 IF (SELECT pause_cleanup FROM proof.control) THEN PERFORM pg_advisory_xact_lock(90111); END IF;
 RETURN;
END $$;
CREATE FUNCTION public.fn_union_pnl_inventory_state(timestamptz,timestamptz)
RETURNS TABLE(o_kind text,o_source_name text,o_row_id uuid,o_event_id bigint,o_first_operation text,o_after_row jsonb)
LANGUAGE sql AS $$ SELECT 'row'::text,source_name,row_id,latest_event_id,first_operation,after_row
FROM public.union_pnl_inventory_published_rows WHERE boundary=$1 $$;
CREATE FUNCTION public.fn_union_pnl_inventory_seal_write_page(timestamptz,timestamptz)
RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION proof.pause_snapshot_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (SELECT pause_cleanup FROM proof.control) THEN PERFORM pg_advisory_xact_lock(90112); END IF;
 RETURN NEW;
END $$;
-- Fixture-only pause after the real function has acquired its cleanup lock.
CREATE TRIGGER pause_snapshot_insert BEFORE INSERT ON public.union_pnl_inventory_seal_snapshot
FOR EACH ROW EXECUTE FUNCTION proof.pause_snapshot_insert();
