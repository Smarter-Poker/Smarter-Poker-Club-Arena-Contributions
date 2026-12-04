SET LOCAL lock_timeout = '4s';
/* Incident 8839f006 hardening: the three BBJ ledger tables were the only
   ledgers whose removal guard merely alerted. With bbj_credit_one_recipient
   fixed, no code path removes BBJ ledger rows, so the guard now REFUSES.
   Sanctioned maintenance escape: app.ledger_maintenance with a 20+ char
   reason (same idiom as fn_ca_journal_append_only); such removals are still
   logged and alerted. */
CREATE OR REPLACE FUNCTION public.fn_bbj_ledger_delete_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_reason text := NULLIF(current_setting('app.ledger_maintenance', true), '');
BEGIN
  IF TG_OP <> 'DELETE' THEN
    RAISE EXCEPTION 'BBJ ledger % is append-only: % refused', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 20 THEN
    RAISE EXCEPTION 'BBJ ledger % is append-only: removal of row % refused (incident 8839f006 class). Record the outcome as data instead.',
      TG_TABLE_NAME, to_jsonb(OLD)->>'id' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.bbj_ledger_deletions (source_table, row_data)
  VALUES (TG_TABLE_NAME, to_jsonb(OLD) || jsonb_build_object('_maintenance_reason', v_reason));
  IF NOT EXISTS (
    SELECT 1 FROM public.financial_alerts
     WHERE source = 'bbj_ledger_delete_guard'
       AND context->>'table' = TG_TABLE_NAME
       AND created_at > now() - interval '1 hour') THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'bbj_ledger_delete_guard',
      'A BBJ ledger row was removed under sanctioned maintenance. Review bbj_ledger_deletions.',
      jsonb_build_object('table', TG_TABLE_NAME, 'role', current_user,
                         'app', current_setting('application_name', true), 'reason', v_reason));
  END IF;
  RETURN OLD;
END $function$;
REVOKE ALL ON FUNCTION public.fn_bbj_ledger_delete_guard() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_bbj_recipients_truncate_guard BEFORE TRUNCATE ON public.bbj_payout_recipients
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_bbj_ledger_delete_guard();
CREATE OR REPLACE TRIGGER trg_bbj_payouts_truncate_guard BEFORE TRUNCATE ON public.bbj_payouts
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_bbj_ledger_delete_guard();
CREATE OR REPLACE TRIGGER trg_bbj_winners_truncate_guard BEFORE TRUNCATE ON public.bbj_winners
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_bbj_ledger_delete_guard();

INSERT INTO public.ca_guard_defs (proname, def_hash, updated_at, declared_ref, declared_at)
SELECT p.proname, md5(pg_get_functiondef(p.oid)), now(),
       'migration bbj_ledger_tables_are_append_only (incident 8839f006)', now()
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN
   ('fn_bbj_ledger_delete_guard','bbj_credit_one_recipient','fn_bbj_recipient_club','fn_bbj_redrive_unclaimed_shares')
ON CONFLICT (proname) DO UPDATE SET def_hash=EXCLUDED.def_hash, updated_at=EXCLUDED.updated_at,
  declared_ref=EXCLUDED.declared_ref, declared_at=EXCLUDED.declared_at;