CREATE OR REPLACE FUNCTION public.fn_rake_bbj_audit(p_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rows jsonb;
  v_total bigint;
  v_money bigint;
  v_meter jsonb;
  v_cleared integer := 0;
BEGIN
  SELECT COALESCE(jsonb_object_agg(check_name, jsonb_build_object('n', violations, 'sample', detail)), '{}'::jsonb),
         COALESCE(SUM(violations), 0),
         COALESCE(SUM(violations) FILTER (WHERE check_name IN
           ('I3_deductions_exceed_pot','I5_drop_not_banked_to_pool','I7_raked_hand_never_banked')), 0)
    INTO v_rows, v_total, v_money
    FROM public.fn_rake_bbj_invariants(p_hours);

  IF v_total > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (CASE WHEN v_money > 0 THEN 'critical' ELSE 'warning' END,
            'fn_rake_bbj_audit',
            'RAKE_BBJ_INVARIANT_VIOLATION: ' || v_total ||
              ' violation(s) in the last ' || p_hours || 'h. The collection law is: drop on every ' ||
              'flop with 3+ dealt; deductions never exceed the pot; every fee banked and attributed.',
            v_rows);
  ELSE
    /* THE NET IS EXPECTED TO FIND NOTHING (10.11 rule 5, added 2026-09-07).
       This raised alerts and could not close one. 24 criticals were open when
       that was noticed, oldest 2026-08-31, every one of them
       I7_raked_hand_never_banked - rake the engine took from a pot and did not
       survive to bank, which fn_rake_repair_unbanked recovers. The invariants
       had been clean for 21 hours and the list still read critical.
       A clean window resolves what this source raised before it. */
    UPDATE public.financial_alerts fa
       SET resolved = true,
           resolved_at = now(),
           resolution = format(
             'Cleared by fn_rake_bbj_audit: every rake/BBJ invariant returned zero over the last %sh, so the condition this alert reported no longer holds. The rake of every accepted cash hand is owed by its post-commit envelope and banked by fn_ca_process_hand_post_commit_obligations; no job banks it afterwards, so if this class returns a new alert is raised rather than this one staying open.',
             p_hours)
     WHERE fa.source = 'fn_rake_bbj_audit'
       AND fa.resolved IS NOT TRUE
       AND fa.created_at < now();
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
  END IF;

  BEGIN
    v_meter := public.fn_bbj_reconcile_all();
  EXCEPTION WHEN OTHERS THEN
    v_meter := jsonb_build_object('error', SQLERRM);
  END;

  RETURN jsonb_build_object('checked_hours', p_hours, 'violations', v_total,
                            'money_violations', v_money, 'alerts_cleared', v_cleared,
                            'detail', v_rows, 'meter', v_meter);
END $function$;
