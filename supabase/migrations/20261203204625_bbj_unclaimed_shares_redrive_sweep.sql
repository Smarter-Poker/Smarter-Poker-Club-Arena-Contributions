SET LOCAL lock_timeout = '4s';
/* Incident 8839f006 follow-through: a parked BBJ share was only ever retried if
   the engine replayed the SAME hand, which it never does. Owed shares sat
   forever with no alarm. This sweep re-drives every unpaid share through the
   exactly-once credit path (each share in its own subtransaction, so one bad
   share cannot block the rest) and raises ONE warning per share-day for any
   share still owed after 2 hours. */
CREATE OR REPLACE FUNCTION public.fn_bbj_redrive_unclaimed_shares()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE s record; v_paid int := 0; v_still int := 0; v_err int := 0; v_ok boolean; v_stale int;
BEGIN
  IF NOT (current_user IN ('postgres','supabase_admin') OR COALESCE(auth.role(),'')='service_role') THEN
    RAISE EXCEPTION 'fn_bbj_redrive_unclaimed_shares is service only' USING ERRCODE='42501';
  END IF;
  FOR s IN SELECT u.payout_id, u.table_id, u.user_id, u.amount, u.created_at
             FROM public.bbj_unclaimed_shares u WHERE u.paid_at IS NULL ORDER BY u.created_at LIMIT 200
  LOOP
    BEGIN
      v_ok := public.bbj_credit_one_recipient(s.payout_id, s.table_id, s.user_id, s.amount,
        EXISTS (SELECT 1 FROM public.table_seats ts WHERE ts.table_id=s.table_id
                 AND ts.user_id=s.user_id AND ts.left_at IS NULL));
      IF v_ok THEN v_paid := v_paid + 1; ELSE v_still := v_still + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := v_err + 1;
      RAISE WARNING 'bbj redrive % / % failed: %', s.payout_id, s.user_id, SQLERRM;
    END;
  END LOOP;

  SELECT count(*) INTO v_stale FROM public.bbj_unclaimed_shares
   WHERE paid_at IS NULL AND created_at < now() - interval '2 hours';
  IF v_stale > 0 AND NOT EXISTS (
       SELECT 1 FROM public.financial_alerts
        WHERE source='bbj_unclaimed_share_aging' AND created_at > date_trunc('day', now())) THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning','bbj_unclaimed_share_aging',
      format('%s Bad Beat Jackpot share(s) still owed after 2 hours; the 15-minute re-drive cannot resolve a receiving club. Review bbj_unclaimed_shares.', v_stale),
      jsonb_build_object('stale_shares', v_stale,
        'owed', (SELECT sum(amount) FROM public.bbj_unclaimed_shares WHERE paid_at IS NULL)));
  END IF;
  RETURN jsonb_build_object('paid', v_paid, 'still_parked', v_still, 'errors', v_err, 'stale_over_2h', v_stale);
END $function$;
REVOKE ALL ON FUNCTION public.fn_bbj_redrive_unclaimed_shares() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_redrive_unclaimed_shares() TO service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES ('fn_bbj_redrive_unclaimed_shares','approved','15-min re-drive of parked BBJ shares via bbj_credit_one_recipient (exactly-once, per-share subtransaction); one aging warning per day for shares owed over 2h. Incident 8839f006.')
ON CONFLICT (proname) DO UPDATE SET status=EXCLUDED.status, notes=EXCLUDED.notes;

SELECT cron.schedule('ca-bbj-unclaimed-redrive-15m', '7,22,37,52 * * * *',
  $c$SELECT public.fn_bbj_redrive_unclaimed_shares()$c$);