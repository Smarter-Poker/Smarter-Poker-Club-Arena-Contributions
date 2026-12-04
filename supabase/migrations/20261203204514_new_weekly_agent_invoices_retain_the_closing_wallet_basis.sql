-- @live-proof: md5(pg_get_functiondef('public.fn_accounting_credit_document_on_insert()'::regprocedure))='c3d9a3a9c50d6281a98c376b6c2827a5'
-- New documents retain the original cutoff operands. Never reconstruct history from a live wallet.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
DO $$ BEGIN
 IF md5(pg_get_functiondef('public.fn_accounting_credit_document_on_insert()'::regprocedure)) <> '5a515636d7634d29514c723aa5dcfae2'
 THEN RAISE EXCEPTION 'weekly_credit_document_predecessor_changed'; END IF;
END $$;
CREATE OR REPLACE FUNCTION public.fn_accounting_credit_document_on_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE a public.agents%ROWTYPE; credit public.credit_invoices%ROWTYPE;
 payment public.credit_payments%ROWTYPE;
 basis public.agent_credit_weekly_basis%ROWTYPE;
 weekly_basis jsonb := '{}'::jsonb;
BEGIN
 IF TG_TABLE_NAME='credit_invoices' THEN
   credit := NEW;
   SELECT * INTO a FROM public.agents WHERE id=credit.agent_id;
   SELECT * INTO basis FROM public.agent_credit_weekly_basis b
    WHERE b.agent_id=credit.agent_id AND b.period_start=credit.period_start AND b.period_end=credit.period_end;
   IF FOUND THEN
     IF basis.club_id IS DISTINCT FROM a.club_id OR basis.amount_owed IS DISTINCT FROM credit.debt_owed THEN
       RAISE EXCEPTION 'weekly_credit_document_basis_mismatch' USING ERRCODE='23514';
     END IF;
     weekly_basis:=jsonb_build_object('weekly_credit_basis',jsonb_build_object(
       'version',1,'credit_line',basis.credit_line,'agent_wallet_before_rakeback',basis.agent_wallet_before_rakeback));
   END IF;
   INSERT INTO public.settlement_invoices(club_id,invoice_type,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
    gross_amount,net_amount,deductions,breakdown,status,chips_transferred,due_at,source_credit_invoice_id,notes)
   VALUES(a.club_id,'transaction_receipt','club',a.club_id::text,'agent',a.user_id::text,
    credit.debt_owed,credit.debt_owed,0,jsonb_build_object('kind','credit_invoice','period_start',credit.period_start,'period_end',credit.period_end)||weekly_basis,
    'generated',false,credit.due_date,credit.id,CASE WHEN EXISTS(SELECT FROM public.agent_credit_weekly_basis b WHERE b.agent_id=credit.agent_id AND b.period_end=credit.period_end) THEN 'Agent Wallet Top-Up Invoice. Credit Line Minus Agent Wallet Before Rakeback.' ELSE 'Drawn Credit Invoice. This Amount Is Due From The Agent To The Club.' END);
 ELSIF TG_TABLE_NAME='credit_payments' THEN
   payment := NEW;
   SELECT * INTO credit FROM public.credit_invoices WHERE id=payment.invoice_id;
   SELECT * INTO a FROM public.agents WHERE id=credit.agent_id;
   INSERT INTO public.settlement_invoices(club_id,invoice_type,from_entity_type,from_entity_id,to_entity_type,to_entity_id,
    gross_amount,net_amount,deductions,breakdown,status,chips_transferred,transferred_at,source_credit_payment_id,notes)
   VALUES(a.club_id,'transaction_receipt','agent',a.user_id::text,'club',a.club_id::text,
    payment.amount,payment.amount,0,jsonb_build_object('kind','credit_payment','credit_invoice_id',payment.invoice_id,'payment_method',payment.payment_method,'transaction_id',payment.transaction_id),
    'paid',payment.payment_method='wallet',payment.created_at,payment.id,CASE WHEN EXISTS(SELECT FROM public.agent_credit_weekly_basis b WHERE b.agent_id=credit.agent_id AND b.period_end=credit.period_end) THEN 'Payment Restored The Agent Wallet Against The Referenced Top-Up Invoice.' ELSE 'Credit Payment Recorded Against The Referenced Invoice.' END);
 ELSE RAISE EXCEPTION 'unsupported_credit_document_source'; END IF;
 RETURN NEW;
END $function$;
DO $verify$ BEGIN
 IF NOT (
   md5(pg_get_functiondef('public.fn_accounting_credit_document_on_insert()'::regprocedure))='c3d9a3a9c50d6281a98c376b6c2827a5'
 ) THEN RAISE EXCEPTION 'weekly_document_installation_changed'; END IF;
END $verify$;
COMMIT;
