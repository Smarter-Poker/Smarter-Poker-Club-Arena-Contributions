-- Original installed readers assembled from the existing post-rakeback delivery migrations.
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
      IF p_only_final THEN incomplete:=true; CONTINUE; END IF; RETURN 'awaiting_agent_credit_document';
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
