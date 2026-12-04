DO $predecessors$
DECLARE d text;
BEGIN
  d:=pg_get_functiondef('fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure);
  d:=replace(d,$was$
  -- Original owner/admin authorization above remains the first disclosure gate.
  PERFORM public.fn_require_union_pnl_evidence(p_union_id,v_from,v_to);

$was$,$now$
  -- Original owner/admin authorization above remains the first disclosure gate.
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-club-rakeback-documents:'||p_union_id::text||':'||extract(epoch FROM v_to)::text,0));
  PERFORM public.fn_require_union_pnl_evidence(p_union_id,v_from,v_to);

$now$);
  d:=replace(d,$was$  END IF;

  v_due := v_to + interval '3 days';
  SELECT u.name INTO v_union_name FROM unions u WHERE u.id = p_union_id;

$was$,$now$  END IF;

  -- Never due before it is issued (2026-11-15, audit G5).
  v_due := GREATEST(v_to, now()) + interval '3 days';
  SELECT u.name INTO v_union_name FROM unions u WHERE u.id = p_union_id;

$now$);
  d:=replace(d,$was$        'computed_at',    now())||v_components,
      'generated', false, v_due,
      'Weekly union square-up. settled_in_chips already moved during the week; '
      || 'outstanding is the amount to settle.'
      || CASE WHEN v_components ? 'weekly_player_results' THEN
       E'\nCash Player Net Loss: '||(v_components#>>'{weekly_player_results,cash_net_loss}')
$was$,$now$        'computed_at',    now())||v_components,
      'generated', false, v_due,
      'Weekly union square-up. Settled in chips is the Monday rakeback the union paid the club '
      || 'plus the player result excluding fees, which was already settled at the tables and is not '
      || 'a union or club transfer; neither part is billed again. Outstanding (ECO plus recorded '
      || 'presettlements) is what remains to settle.'
      || CASE WHEN v_components ? 'weekly_player_results' THEN
       E'\nCash Player Net Loss: '||(v_components#>>'{weekly_player_results,cash_net_loss}')
$now$);
  d:=replace(d,$was$      due_at           = EXCLUDED.due_at,
      updated_at       = now()
    WHERE COALESCE(settlement_invoices.message_sent, false) = false AND settlement_invoices.status NOT IN('paid','cancelled')
    RETURNING id, COALESCE(message_sent, false) INTO v_invoice_id, v_already_sent;

$was$,$now$      due_at           = EXCLUDED.due_at,
      updated_at       = now()
    WHERE COALESCE(settlement_invoices.message_sent, false) = false AND NOT smarter_private.weekly_zero_balance_document(settlement_invoices) AND settlement_invoices.status NOT IN('paid','cancelled')
    RETURNING id, COALESCE(message_sent, false) INTO v_invoice_id, v_already_sent;

$now$);
  EXECUTE d;
  d:=pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure);
  d:=replace(d,$was$  v_credited numeric;
  v_remaining numeric;
BEGIN
  SELECT * INTO inv FROM public.settlement_invoices s WHERE s.id = p_invoice_id;
$was$,$now$  v_credited numeric;
  v_remaining numeric;
  v_paid numeric;
BEGIN
  SELECT * INTO inv FROM public.settlement_invoices s WHERE s.id = p_invoice_id;
$now$);
  d:=replace(d,$was$  IF jsonb_typeof(w) = 'object' THEN
    v_body := v_body
      || E'\nThe Lines Below Are Counted From The Club''s Side: Positive Means Players Lost Or The Club Pays.'
      || E'\nCash Player Net Loss: ' || smarter_private.union_statement_amount(w->'cash_net_loss')
      || E'\nTournament Player Net Loss: ' || smarter_private.union_statement_amount(w->'tournament_net_loss')
$was$,$now$  IF jsonb_typeof(w) = 'object' THEN
    v_body := v_body
      || E'\nThe Net Loss, ECO Charge And Full Weekly Net Lines Below Are Counted From The Club''s Side: '
      || 'Positive Means Players Lost Or The Club Pays. Less Club Rakeback Credit Is The Rakeback '
      || 'The Union Paid The Club, Subtracted In The Full Weekly Net.'
      || E'\nCash Player Net Loss: ' || smarter_private.union_statement_amount(w->'cash_net_loss')
      || E'\nTournament Player Net Loss: ' || smarter_private.union_statement_amount(w->'tournament_net_loss')
$now$);
  d:=replace(d,$was$                   ELSE '' END
       ELSE '' END;
  RETURN v_body;
END
$was$,$now$                   ELSE '' END
       ELSE '' END;
  v_paid := CASE WHEN jsonb_typeof(b->'paid_total') = 'number' THEN (b->>'paid_total')::numeric ELSE 0 END
    + (SELECT coalesce(sum(r.amount),0) FROM public.accounting_received_payments r WHERE r.invoice_id=inv.id);
  v_body := v_body
    || CASE WHEN v_paid > 0 THEN E'\nPaid So Far: ' || smarter_private.union_statement_figure(v_paid) ELSE '' END
    || E'\nRemaining Unpaid Balance: '
    || smarter_private.union_statement_figure(CASE WHEN v_square THEN 0 ELSE greatest(v_remaining - v_paid, 0) END);
  RETURN v_body;
END
$now$);
  EXECUTE d;
  d:=pg_get_functiondef('ca_club_data_union_weeks(uuid,date,date)'::regprocedure);
  d:=replace(d,$was$    'union_id', v_union,
    'reporting_scope', CASE WHEN v_union = p_club_id THEN 'union' ELSE 'club' END,
    'day_boundary', '02:00', 'day_zone', 'America/Chicago',
    'window_start', v_from, 'window_end', v_to,
    'weeks', v_weeks, 'week_count', v_n,
$was$,$now$    'union_id', v_union,
    'reporting_scope', CASE WHEN v_union = p_club_id THEN 'union' ELSE 'club' END,
    'day_boundary', '00:00', 'day_zone', 'America/Los_Angeles',
    'window_start', v_from, 'window_end', v_to,
    'weeks', v_weeks, 'week_count', v_n,
$now$);
  EXECUTE d;
END $predecessors$;
SET check_function_bodies=on;
