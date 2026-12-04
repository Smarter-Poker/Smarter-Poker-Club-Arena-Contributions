-- @live-proof: md5(pg_get_functiondef('public.ca_club_data_union_weeks(uuid,date,date)'::regprocedure))='f8ecf12c8de1497ec36f6ce79c57734f' AND md5(pg_get_functiondef('public.fn_union_club_invoice(uuid,timestamptz,timestamptz)'::regprocedure))='491d7f7048ec57d52f46e3fe4e57048c' AND md5(pg_get_functiondef('public.fn_union_club_statement_of_account(uuid,uuid,timestamptz)'::regprocedure))='55d4eaacc8b46a993cb78508d8872fdf' AND md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure))='934e2710622ab0cc944f192a6f65579e' AND md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure))='d3d5a761a6f9706bdc8b634e009ab4a1'
-- Freeze the collectible calculation at issuance and consume its advances atomically.
-- No data changes at installation. An already issued invoice remains authoritative on replay.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
DO $$ BEGIN
 IF md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure)) <> 'e82df1577caa9b7402ab7823590a11bb'
 OR md5(pg_get_functiondef('public.fn_union_club_statement_of_account(uuid,uuid,timestamptz)'::regprocedure)) <> 'b44b14d733aba9d2387519aa4709bd5d'
 OR md5(pg_get_functiondef('public.fn_union_club_invoice(uuid,timestamptz,timestamptz)'::regprocedure)) <> 'bc5efd44b54821adb890ee3ecd464af3'
 OR md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure)) <> '7753fa0be0e5f185bf95d503315662d4'
 OR md5(pg_get_functiondef('public.ca_club_data_union_weeks(uuid,date,date)'::regprocedure)) <> '2f608454f8661456145a2b1dcc454d3c'
 THEN RAISE EXCEPTION 'weekly_collection_predecessor_changed'; END IF;
END $$;
CREATE OR REPLACE FUNCTION public.fn_union_club_invoice(p_union_id uuid, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(club_id uuid, club_name text, period_start timestamp with time zone, period_end timestamp with time zone, rake_generated numeric, union_fee_kept numeric, rakeback_due numeric, players_won numeric, player_pnl_net numeric, eco_amount numeric, eco_enabled boolean, presettled numeric, settled_in_chips numeric, outstanding numeric, net_position numeric, direction text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_start timestamptz := COALESCE(p_start, fn_union_week_start());
  v_end   timestamptz := COALESCE(p_end, now());
BEGIN
  v_start:=public.fn_ca_launch_accounting_start('union',p_union_id,v_start);
  IF v_start>=v_end THEN RETURN; END IF;
  RETURN QUERY
  WITH eco AS (
    SELECT e.club_id, e.club_name, e.players_won, e.rake_generated,
           e.rake_earned, e.eco_base, e.eco_amount, e.eco_enabled
      FROM fn_union_eco_adjustment(p_union_id, v_start, v_end) e
  ),
  recorded AS (
    /* THE DOCUMENT QUOTES THE RECORD (2026-09-21). fn_union_eco_adjustment is
       a VOLATILE recomputation of the whole week; fn_union_eco_record wrote
       its answer to union_eco_ledger earlier in this same settlement, and a
       second recomputation is a second answer. On 2026-09-14 that cost club
       a41434bb 1.21 of overstated debt on an invoice whose other three
       figures matched the ledger exactly. Read what was recorded. */
    SELECT l.club_id, l.eco_amount
      FROM union_eco_ledger l
     WHERE l.union_id = p_union_id
       AND l.period_start = v_start
       AND l.period_end   = v_end
  ),
  pre AS (
    -- Unapplied cash held against the running balance. Closed out by
    -- applied_settlement_id, never by age: a payment made during a week that
    -- did not settle must still reach the club's next statement.
    SELECT p.club_id, COALESCE(SUM(p.amount), 0) AS amt
      FROM union_presettlements p
     WHERE p.union_id = p_union_id
       AND p.received_at < v_end
       AND p.applied_settlement_id IS NULL
     GROUP BY p.club_id
  ),
  calc AS (
    /* Phase 6 (20260907): rakeback_due IS round 1's payout for the club - the
       same fn_union_club_rake_basis rows, per game type, truncated to the
       cent - not a flat rate applied to a different rake total. */
    SELECT eco.club_id, eco.club_name,
           eco.rake_generated,
           round(eco.rake_generated - eco.rake_earned, 2) AS union_fee_kept,
           eco.rake_earned                                AS rakeback_due,
           eco.players_won,
           round(eco.players_won + eco.rake_generated, 2) AS player_pnl_net,
           /* The recorded ECO when the settlement has recorded one; the live
              figure only for the read-only preview of a week that has not
              been settled yet, which has no record to quote. */
           CASE WHEN eco.eco_enabled
                  THEN COALESCE(rec.eco_amount, eco.eco_amount)
                ELSE 0 END AS eco_amount,
           eco.eco_enabled,
           COALESCE(pre.amt, 0) AS presettled
      FROM eco
      LEFT JOIN recorded rec ON rec.club_id = eco.club_id
      LEFT JOIN pre          ON pre.club_id = eco.club_id
  ),
  amounts AS (
    SELECT calc.*, issued.breakdown,
           round(calc.players_won + calc.rakeback_due + calc.presettled, 2) AS new_outstanding
    FROM calc
    LEFT JOIN LATERAL (
      SELECT i.breakdown FROM public.settlement_periods period
      JOIN public.settlement_invoices i ON i.period_id=period.id
      WHERE period.union_id=p_union_id AND period.club_id=calc.club_id
        AND period.start_at=v_start AND period.end_at=v_end AND i.club_id=calc.club_id
        AND i.invoice_type='union_weekly_squareup'
      ORDER BY period.created_at DESC LIMIT 1
    ) issued ON true
  )
  SELECT calc.club_id, calc.club_name, v_start, v_end,
         calc.rake_generated, calc.union_fee_kept, calc.rakeback_due,
         calc.players_won, calc.player_pnl_net,
         calc.eco_amount, calc.eco_enabled, coalesce((calc.breakdown->>'presettled')::numeric,calc.presettled),
         round(calc.player_pnl_net + calc.rakeback_due, 2) AS settled_in_chips,
         coalesce((calc.breakdown->>'outstanding')::numeric,calc.new_outstanding) AS outstanding,
         coalesce((calc.breakdown->>'net_position')::numeric,
             round(calc.player_pnl_net + calc.rakeback_due + calc.eco_amount + calc.presettled,2)) AS net_position,
         coalesce(calc.breakdown->>'direction',CASE WHEN calc.new_outstanding > 0
                THEN 'union owes club'
              WHEN calc.new_outstanding < 0
                THEN 'club owes union'
              ELSE 'square' END::text)
    FROM amounts calc
   ORDER BY calc.club_name;
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_union_issue_weekly_invoices(p_union_id uuid, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end timestamp with time zone DEFAULT NULL::timestamp with time zone, p_notify boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_from timestamptz := COALESCE(p_start, public.fn_union_prev_week_start(now()));
  v_to   timestamptz := COALESCE(p_end,   public.fn_union_week_start(now()));
  v_due  timestamptz;
  v_union_name text;
  r record;
  v_period_id uuid;
  v_invoice_id uuid;
  v_already_sent boolean;
  v_issued int := 0;
  v_notified int := 0;
  v_notified_batch int := 0;
  v_messaged int := 0;
  v_basis_exact boolean;
  v_msg jsonb;
  v_body text;
  v_number text;
  v_out jsonb := '[]'::jsonb;
  v_recorded_eco numeric;
  v_eco_recorded boolean;
  v_recorded_base numeric;
  v_recorded_rate numeric;
  v_components jsonb;
  v_round_one uuid;
  v_advance_ids uuid[];
  v_advance_total numeric;
  v_claim_count integer;
  v_issued_due timestamptz;
BEGIN
  IF v_caller IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM unions u WHERE u.id = p_union_id AND u.owner_id = v_caller)
     AND NOT EXISTS (SELECT 1 FROM union_admins ua
                      WHERE ua.union_id = p_union_id AND ua.user_id = v_caller) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authorized');
  END IF;

  -- Original owner/admin authorization above remains the first disclosure gate.
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-club-rakeback-documents:'||p_union_id::text||':'||extract(epoch FROM v_to)::text,0));
  PERFORM public.fn_require_union_pnl_evidence(p_union_id,v_from,v_to);

  /* THE GUARDS LIVE HERE, NOT ONLY IN THE CASCADE (Phase 6 verification,
     20260908). The Open Claw safety net calls this function directly. */
  IF EXISTS (SELECT 1 FROM public.union_settlement_floor f
              WHERE f.union_id = p_union_id AND v_from < f.earliest_period_start) THEN
    RETURN jsonb_build_object('success', false, 'error', 'before_settlement_floor',
                              'period_start', v_from, 'period_end', v_to);
  END IF;
  IF public.fn_union_setting(p_union_id, 'weekly_invoices_enabled', 1) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'weekly_invoices_disabled',
                              'period_start', v_from, 'period_end', v_to);
  END IF;
  -- A statement says "rakeback already moved in chips". It is issued only for a
  -- period whose round 1 is final, and then it reads that round's own rows.
  SELECT s.id INTO v_round_one FROM public.ca_settlements s
                  WHERE s.settlement_type = 'union_rakeback_close' AND s.union_id = p_union_id
                    AND s.state = 'final'
                    AND s.external_ref = p_union_id::text || ':'
                      || to_char(v_from at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || '..'
                      || to_char(v_to   at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'period_not_closed',
                              'period_start', v_from, 'period_end', v_to);
  END IF;

  -- Never due before it is issued (2026-11-15, audit G5).
  v_due := GREATEST(v_to, now()) + interval '3 days';
  SELECT u.name INTO v_union_name FROM unions u WHERE u.id = p_union_id;

  -- Is the seated-stack baseline this week's ECO rests on an exact one?
  SELECT bool_and(COALESCE(e.baseline_cash_exact, false))
    INTO v_basis_exact
    FROM fn_union_eco_adjustment(p_union_id, v_from, v_to) e;
  v_basis_exact := COALESCE(v_basis_exact, false);

  FOR r IN SELECT * FROM fn_union_club_invoice(p_union_id, v_from, v_to) ORDER BY club_id LOOP
    v_msg := NULL;
    v_invoice_id := NULL;
    v_already_sent := false;

    /* THE DOCUMENT QUOTES THE RECORDED ECO (2026-09-21). union_eco_ledger
       is the recorded ECO for this period; fn_union_eco_record wrote it
       earlier in this settlement. fn_union_club_invoice now reads it, so
       this refusal should never fire - it exists because a square-up that
       cannot quote its own record must STOP, not state a number. On
       2026-09-14 a second live recomputation billed club a41434bb 11244.03
       against a recorded -11242.82. With ECO terms disabled nothing is
       recorded and nothing may be stated. */
    v_components:=smarter_private.union_eco_invoice_components(p_union_id,r.club_id,v_from,v_to);
    IF smarter_private.union_eco_terms_for_book(p_union_id,v_from,v_to)IS NOT NULL AND v_components->>'eco_version'IS DISTINCT FROM '2'
      AND NOT EXISTS(SELECT FROM public.union_eco_ledger WHERE union_id=p_union_id AND club_id=r.club_id AND period_start=v_from AND period_end=v_to)THEN
      RAISE EXCEPTION 'union_squareup_eco_activity_records_required' USING ERRCODE='23514';END IF;
    IF v_components ? 'weekly_player_results' AND (
      (v_components#>>'{weekly_player_results,total_net_loss}')::numeric IS DISTINCT FROM -r.players_won
      OR (v_components#>>'{weekly_player_results,rakeback_credit}')::numeric IS DISTINCT FROM r.rakeback_due)
    THEN RAISE EXCEPTION 'union_invoice_original_player_results_disagree' USING ERRCODE='23514';END IF;
    IF v_components->>'eco_version'='2' THEN
      v_recorded_eco:=(v_components->>'eco_amount')::numeric;v_recorded_base:=NULL;v_recorded_rate:=NULL;v_eco_recorded:=true;
    ELSE
    SELECT l.eco_amount, l.eco_base, l.eco_rate
      INTO v_recorded_eco, v_recorded_base, v_recorded_rate
      FROM union_eco_ledger l
     WHERE l.union_id = p_union_id AND l.club_id = r.club_id
       AND l.period_start = v_from AND l.period_end = v_to;
    v_eco_recorded := FOUND;
    END IF;
    IF r.eco_enabled AND NOT v_eco_recorded THEN
      RAISE EXCEPTION 'union_squareup_eco_not_recorded' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to, 'stated_eco', r.eco_amount)::text;
    END IF;
    /* THE RECORD ANSWERS FOR ITS OWN ARITHMETIC (2026-09-25). The
       comparison below it - the document against union_eco_ledger - is
       the record against itself since 20260921040847 taught
       fn_union_club_invoice to RETURN the recorded amount, and a
       rehearsal proved it silent while a recorded value was mutated by
       0.01. The independent basis is IN the record: eco_base, eco_rate
       and eco_amount are stored side by side, all NOT NULL, and the
       producer defines the amount as round(-eco_rate*eco_base,2)
       (fn_union_pnl_evidence_report). Three stored numerics, no
       recomputation of the week, no second snapshot - so this can fire
       without resurrecting the 2026-09-14 overstatement that a second
       VOLATILE recomputation caused. The two arms below it are kept and
       are not weakened: the ECO-disabled arm is the one arm of the old
       comparison that could always fire. */
    IF r.eco_enabled AND v_eco_recorded AND v_components->>'eco_version' IS DISTINCT FROM '2'
       AND (v_recorded_base IS NULL OR v_recorded_rate IS NULL
            OR round(-v_recorded_rate * v_recorded_base, 2)
               IS DISTINCT FROM round(COALESCE(v_recorded_eco, 0), 2)) THEN
      RAISE EXCEPTION 'union_squareup_eco_record_fails_its_own_arithmetic' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'recorded_eco', v_recorded_eco, 'recorded_base', v_recorded_base,
          'recorded_rate', v_recorded_rate,
          'base_times_rate', round(-v_recorded_rate * v_recorded_base, 2))::text,
        HINT = 'union_eco_ledger.eco_amount must equal round(-eco_rate*eco_base,2). A record that does not support its own figure cannot be invoiced.';
    END IF;
    IF round(COALESCE(r.eco_amount, 0), 2)
       IS DISTINCT FROM round(COALESCE(v_recorded_eco, 0), 2) THEN
      RAISE EXCEPTION 'union_squareup_eco_disagrees_with_record' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'stated_eco', r.eco_amount, 'recorded_eco', v_recorded_eco)::text;
    END IF;
    IF NOT r.eco_enabled AND round(COALESCE(v_recorded_eco, 0), 2) <> 0 THEN
      RAISE EXCEPTION 'union_squareup_eco_disagrees_with_record' USING ERRCODE = '23514',
        DETAIL = jsonb_build_object('union_id', p_union_id, 'club_id', r.club_id,
          'period_start', v_from, 'period_end', v_to,
          'stated_eco', r.eco_amount, 'recorded_eco', v_recorded_eco,
          'eco_enabled', false)::text;
    END IF;

    SELECT sp.id INTO v_period_id
      FROM settlement_periods sp
     WHERE sp.club_id = r.club_id AND sp.union_id = p_union_id
       AND sp.start_at = v_from AND sp.end_at = v_to
     ORDER BY sp.created_at DESC LIMIT 1;

    IF v_period_id IS NULL THEN
      INSERT INTO settlement_periods (club_id, union_id, period_number, year,
                                      start_at, end_at, status)
      VALUES (r.club_id, p_union_id,
              EXTRACT(week FROM v_from)::int, EXTRACT(isoyear FROM v_from)::int,
              v_from, v_to, 'processing')
      RETURNING id INTO v_period_id;
    END IF;

    -- Reuse the number this document already carries. Take a new one ONLY
    -- when there is no document yet: the upsert below may take the ON
    -- CONFLICT path, and a number taken and not used is a gap in the series.
    SELECT si.id,si.invoice_number,coalesce(si.message_sent,false) INTO v_invoice_id,v_number,v_already_sent
      FROM settlement_invoices si
     WHERE si.club_id = r.club_id AND si.period_id = v_period_id
       AND si.invoice_type = 'union_weekly_squareup';
    IF NOT FOUND THEN
      -- Freeze and lock the advance IDs in the order shared by concurrent closes.
      SELECT coalesce(array_agg(a.id ORDER BY a.id),'{}'::uuid[]),coalesce(sum(a.amount),0)
        INTO v_advance_ids,v_advance_total
        FROM (SELECT p.id,p.amount FROM public.union_presettlements p
              WHERE p.union_id=p_union_id AND p.club_id=r.club_id AND p.received_at<v_to
                AND p.applied_settlement_id IS NULL ORDER BY p.id FOR UPDATE) a;
      IF v_advance_total IS DISTINCT FROM r.presettled THEN
        RAISE EXCEPTION 'weekly_invoice_advances_changed_retry' USING ERRCODE='55P03';
      END IF;
      IF r.outstanding IS DISTINCT FROM round(r.players_won+r.rakeback_due+v_advance_total,2)
         OR r.direction IS DISTINCT FROM (CASE WHEN r.outstanding>0 THEN 'union owes club'
           WHEN r.outstanding<0 THEN 'club owes union' ELSE 'square' END) THEN
        RAISE EXCEPTION 'weekly_invoice_collection_amount_mismatch' USING ERRCODE='23514';
      END IF;
      v_components:=v_components||jsonb_build_object('weekly_collection',jsonb_build_object(
        'version',1,'basis','player_result_plus_rakeback','prior_advance_to_union',v_advance_total,
        'advance_ids',to_jsonb(v_advance_ids),'player_win_loss',r.players_won,
        'rakeback_credit',r.rakeback_due,'net_before_advances',-round(r.players_won+r.rakeback_due,2),
        'net_after_advances',-r.outstanding));
      v_number := public.fn_next_invoice_number(p_union_id, now());

      INSERT INTO settlement_invoices (
        club_id, period_id, invoice_type, invoice_number,
        from_entity_type, from_entity_id, to_entity_type, to_entity_id,
        gross_amount, net_amount, deductions, breakdown, status,
        chips_transferred, due_at, notes)
      VALUES (
        r.club_id, v_period_id, 'union_weekly_squareup', v_number,
        CASE WHEN r.outstanding >= 0 THEN 'union' ELSE 'club' END,
        CASE WHEN r.outstanding >= 0 THEN p_union_id::text ELSE r.club_id::text END,
        CASE WHEN r.outstanding >= 0 THEN 'club'  ELSE 'union' END,
        CASE WHEN r.outstanding >= 0 THEN r.club_id::text ELSE p_union_id::text END,
        abs(r.outstanding), abs(r.outstanding), 0,
        jsonb_build_object(
          'union_id', p_union_id, 'union_name', v_union_name,
          'club_id', r.club_id, 'club_name', r.club_name,
          'period_start', r.period_start, 'period_end', r.period_end,
          'rake_generated', r.rake_generated,
          'union_fee_kept', r.union_fee_kept,
          'rakeback_due',   r.rakeback_due,
          'players_won',    r.players_won,
          'player_pnl_net', r.player_pnl_net,
          'eco_amount',     r.eco_amount,
          'eco_enabled',    r.eco_enabled,
          'presettled',     r.presettled,
          'settled_in_chips', r.settled_in_chips,
          'outstanding',    r.outstanding,
          'net_position',   r.net_position,
          'direction',      r.direction,
          'baseline_cash_exact', v_basis_exact,
          'computed_at',    now())||v_components,
        'generated', false, v_due,
        'Weekly player win/loss including fees paid: ' || r.players_won::text
        || E'\nRakeback credited to the club: ' || r.rakeback_due::text
        || E'\nPlayer result plus rakeback (positive union pays club): ' || round(r.players_won+r.rakeback_due,2)::text
        || E'\nPrior club advances applied: ' || v_advance_total::text
        || E'\nAmount after advances (positive union pays club): ' || r.outstanding::text)
      ON CONFLICT (club_id, period_id, invoice_type)
        WHERE invoice_type = 'union_weekly_squareup'
      DO NOTHING
      RETURNING id,coalesce(message_sent,false) INTO v_invoice_id,v_already_sent;
      IF v_invoice_id IS NOT NULL AND cardinality(v_advance_ids)>0 THEN
        UPDATE public.union_presettlements SET applied_settlement_id=v_round_one
          WHERE id=ANY(v_advance_ids) AND applied_settlement_id IS NULL;
        GET DIAGNOSTICS v_claim_count=ROW_COUNT;
        IF v_claim_count<>cardinality(v_advance_ids) THEN
          RAISE EXCEPTION 'weekly_invoice_advance_claim_changed' USING ERRCODE='55000';
        END IF;
      END IF;
    END IF;

    -- A concurrent insert may have already issued this document.
    IF v_invoice_id IS NULL THEN
      SELECT si.id, COALESCE(si.message_sent, false)
        INTO v_invoice_id, v_already_sent
        FROM settlement_invoices si
       WHERE si.club_id = r.club_id
         AND si.period_id = v_period_id
         AND si.invoice_type = 'union_weekly_squareup';
    END IF;

    v_issued := v_issued + 1;

    -- Advances may have been consumed since a previous issuance.
    SELECT (si.breakdown->>'outstanding')::numeric,si.breakdown->>'direction',si.due_at
      INTO r.outstanding,r.direction,v_issued_due FROM public.settlement_invoices si WHERE si.id=v_invoice_id;

    -- Delivery is mandatory and shared with every accounting invoice.
    v_msg := public.fn_deliver_accounting_invoice(v_invoice_id);
    v_notified := v_notified + CASE WHEN v_already_sent THEN (v_msg->>'new_deliveries')::int ELSE (v_msg->>'delivered')::int END;
    v_messaged := v_messaged + CASE WHEN v_already_sent THEN (v_msg->>'new_deliveries')::int ELSE (v_msg->>'delivered')::int END;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'club_id', r.club_id, 'club_name', r.club_name,
      'invoice_id', v_invoice_id, 'outstanding', r.outstanding,
      'direction', r.direction, 'due_at', v_issued_due,
      'messaged', COALESCE((v_msg->>'delivered')::int, 0),
      'already_sent', v_already_sent));
  END LOOP;

  RETURN jsonb_build_object('success', true, 'union_id', p_union_id,
    'period_start', v_from, 'period_end', v_to, 'due_at', v_due,
    'baseline_cash_exact', v_basis_exact,
    'invoices', v_issued, 'notified', v_notified, 'messenger_deliveries', v_messaged,
    'detail', v_out);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_union_club_statement_of_account(p_union_id uuid, p_club_id uuid, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(entry_at timestamp with time zone, entry_type text, reference text, description text, amount numeric, running_balance numeric, status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH entries AS (
    -- Weekly square-ups and the credit notes that adjust them. Positive means
    -- the club owes the union, so the direction of the document decides sign,
    -- and a credit note reverses that direction and therefore the sign.
    SELECT si.created_at AS entry_at,
           CASE WHEN si.invoice_type = 'union_weekly_credit_note'
                THEN 'credit_note' ELSE 'statement' END AS entry_type,
           COALESCE(si.invoice_number, si.id::text) AS reference,
           CASE WHEN si.invoice_type = 'union_weekly_credit_note'
                THEN 'Credit note against ' || COALESCE(si.breakdown->>'credit_note_for', '(unknown)')
                     || COALESCE(' - ' || (si.breakdown->>'reason'), '')
                ELSE 'Weekly statement '
                     || COALESCE(to_char((si.breakdown->>'period_start')::timestamptz, 'YYYY-MM-DD'), '?')
                     || ' to '
                     || COALESCE(to_char((si.breakdown->>'period_end')::timestamptz, 'YYYY-MM-DD'), '?')
                END AS description,
           CASE WHEN si.invoice_type='union_weekly_squareup' AND si.breakdown#>>'{weekly_collection,version}'='1'
                THEN (si.breakdown#>>'{weekly_collection,net_before_advances}')::numeric
                WHEN si.from_entity_type = 'club'
                THEN  si.net_amount
                ELSE -si.net_amount END AS amount,
           si.status, si.id AS entry_id
      FROM settlement_invoices si
     WHERE si.club_id = p_club_id
       AND si.invoice_type IN ('union_weekly_squareup', 'union_weekly_credit_note')
       AND (si.breakdown->>'union_id')::uuid = p_union_id

    UNION ALL

    -- Money the club has actually handed over reduces what it owes.
    SELECT p.received_at,
           'payment',
           COALESCE(p.reference, p.id::text),
           'Payment received'
             || COALESCE(' by ' || p.method, '')
             || CASE WHEN p.applied_settlement_id IS NULL THEN ' (unapplied)' ELSE '' END,
           -p.amount,
           CASE WHEN p.applied_settlement_id IS NULL THEN 'unapplied' ELSE 'applied' END, p.id
      FROM union_presettlements p
     WHERE p.union_id = p_union_id
       AND p.club_id = p_club_id
  )
  SELECT b.entry_at, b.entry_type, b.reference, b.description,
         b.amount, b.running_balance, b.status
    FROM (
      SELECT e.entry_at, e.entry_type, e.reference, e.description,
             round(e.amount, 2) AS amount,
             round(SUM(e.amount) OVER (ORDER BY e.entry_at, e.reference, e.entry_type, e.entry_id
                      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), 2) AS running_balance,
             e.status, e.entry_id
        FROM entries e
    ) b
   -- Filter the display only after computing the complete account balance.
   WHERE (p_since IS NULL OR b.entry_at >= p_since)
     AND (COALESCE(public.ca_can_view_club_finances(p_club_id), false)
          OR COALESCE(public.ca_can_oversee_union(p_union_id), false)
          OR COALESCE(public.fn_is_platform_admin(), false))
   ORDER BY b.entry_at, b.reference, b.entry_type, b.entry_id;
$function$;

DO $patch$
DECLARE body text;
BEGIN
  body:=pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure);
  body:=replace(body,'    || CASE WHEN b ? ''player_pnl_net''',
                     '    || CASE WHEN NOT (b ? ''weekly_collection'') AND b ? ''player_pnl_net''');
  body:=replace(body,'  w := b->''weekly_player_results'';', $new$
  IF b#>>'{weekly_collection,basis}'='player_result_plus_rakeback' THEN
    v_body:=v_body
      || E'\nPlayer win/loss plus rakeback (positive means the union pays the club): '
      || smarter_private.union_statement_figure(-(b#>>'{weekly_collection,net_before_advances}')::numeric)
      || E'\nPreviously received club advances: '
      || smarter_private.union_statement_amount(b#>'{weekly_collection,prior_advance_to_union}')
      || E'\nAmount after advances (positive means the union pays the club): '
      || smarter_private.union_statement_figure(-(b#>>'{weekly_collection,net_after_advances}')::numeric);
  ELSE
  w := b->'weekly_player_results';$new$);
  body:=replace(body,'  v_paid := CASE WHEN', '  END IF;'||chr(10)||'  v_paid := CASE WHEN');
  EXECUTE body;
  body:=pg_get_functiondef('public.ca_club_data_union_weeks(uuid,date,date)'::regprocedure);
  body:=replace(body,'               ORDER BY si.breakdown',
    '               || CASE WHEN si.breakdown ? ''weekly_collection'' THEN jsonb_build_object(''weekly_collection'',si.breakdown->''weekly_collection'') ELSE ''{}''::jsonb END'||chr(10)||'               ORDER BY si.breakdown');
  EXECUTE body;
END $patch$;
DO $verify$ BEGIN
 IF NOT (
   md5(pg_get_functiondef('public.ca_club_data_union_weeks(uuid,date,date)'::regprocedure))='f8ecf12c8de1497ec36f6ce79c57734f'
   AND md5(pg_get_functiondef('public.fn_union_club_invoice(uuid,timestamptz,timestamptz)'::regprocedure))='491d7f7048ec57d52f46e3fe4e57048c'
   AND md5(pg_get_functiondef('public.fn_union_club_statement_of_account(uuid,uuid,timestamptz)'::regprocedure))='55d4eaacc8b46a993cb78508d8872fdf'
   AND md5(pg_get_functiondef('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)'::regprocedure))='934e2710622ab0cc944f192a6f65579e'
   AND md5(pg_get_functiondef('smarter_private.union_weekly_invoice_body(uuid)'::regprocedure))='d3d5a761a6f9706bdc8b634e009ab4a1'
 ) THEN RAISE EXCEPTION 'weekly_document_installation_changed'; END IF;
END $verify$;

-- Restate the existing API grants on each replaced public reporting routine.
REVOKE ALL ON FUNCTION public.fn_union_club_invoice(uuid,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_club_invoice(uuid,timestamptz,timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.fn_union_club_statement_of_account(uuid,uuid,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_club_statement_of_account(uuid,uuid,timestamptz) TO authenticated, service_role;

-- @probe-for: public.fn_union_club_invoice
DO $probe$
BEGIN
  IF EXISTS (SELECT FROM public.fn_union_club_invoice(gen_random_uuid(), now(), now())) THEN
    RAISE EXCEPTION 'empty invoice window returned a club';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_issue_weekly_invoices
DO $probe$
DECLARE actor uuid := gen_random_uuid(); result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',actor::text,true),
          set_config('request.jwt.claims',jsonb_build_object('sub',actor)::text,true);
  IF auth.uid() IS DISTINCT FROM actor THEN RAISE EXCEPTION 'invoice probe actor mismatch'; END IF;
  result := public.fn_union_issue_weekly_invoices(gen_random_uuid(),now(),now(),false);
  IF result->>'error' IS DISTINCT FROM 'not authorized' THEN RAISE EXCEPTION 'unowned invoice issue accepted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.union_weekly_invoice_body
DO $probe$
DECLARE document uuid;
BEGIN
  SELECT id INTO document FROM public.settlement_invoices WHERE invoice_type='union_weekly_squareup' LIMIT 1;
  BEGIN
    PERFORM smarter_private.union_weekly_invoice_body(document);
  EXCEPTION WHEN check_violation THEN
    IF document IS NOT NULL OR SQLERRM <> 'union_weekly_invoice_body_wrong_document' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_union_weeks
DO $probe$
BEGIN
  BEGIN
    PERFORM public.ca_club_data_union_weeks(gen_random_uuid(),NULL,NULL);
    RAISE EXCEPTION 'invalid club report accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not authorized for this club' THEN RAISE; END IF;
  WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'invalid Club Data window' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
