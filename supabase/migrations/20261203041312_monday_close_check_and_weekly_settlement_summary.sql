-- 20261203041312_monday_close_check_and_weekly_settlement_summary.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: position('MONDAY CLOSE CHECK AND WEEKLY SETTLEMENT SUMMARY' in pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure)) > 0
-- @live-proof: position('CREDIT BILLS PAST DUE ARE MARKED OVERDUE' in pg_get_functiondef('smarter_private.mark_overdue_credit_bills(timestamptz)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-close-check' AND active AND schedule = '7,37 * * * *' AND command LIKE '%smarter_private.weekly_close_tick()%' AND command LIKE '%smarter_private.mark_overdue_credit_bills()%')
-- @live-proof: position('accounting_invoice_detail' in pg_get_functiondef('public.fn_messenger_notification_visible_to(uuid,uuid)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.notifications'::regclass AND polname = 'messenger_private_notification_content' AND NOT polpermissive)
-- periodic-work: a detector and a status marker. The close check reads the Monday run's books and posts what does not add up; the overdue marker changes the status of an unpaid bill whose due time has passed. Neither moves money, settles, issues, repairs or retries anything. The schedule is the product: a due time passing and a payout landing are events in time, and only a clock can notice them; the Monday summary has to arrive Monday morning.
--
-- WHAT THIS CHANGES, AND WHY (owner, Dan, 2026-12-03):
--
-- 1. MONDAY CLOSE CHECK. After the 4 AM Chicago Monday run, every payout is
--    checked against the books: each player's rakeback against what was owed,
--    each agent's commission against what was recorded, each club's rakeback
--    against its weekly document, and each union square-up against the round
--    and its own lines. At 10 AM Monday every member club owner must have this
--    week's square-up in Messenger. Anything that does not add up is posted to
--    the union owner in Messenger and raised as a critical Production Alert, so
--    the next daily digest carries it; a failing part is re-checked every 30
--    minutes and the owner is told when it matches. No texts.
--
-- 2. WEEKLY SETTLEMENT SUMMARY. On Monday, once rakeback is paid and square-
--    ups are issued (or by 10 AM), the union owner and every member club owner
--    get one Messenger card: this week's square-ups, what is still open between
--    the union and its clubs, agent bills per club as a count and a total (no
--    agent is named), and what was marked paid in the last seven days.
--
-- 3. PAST-DUE CREDIT BILLS ARE MARKED OVERDUE. Nothing ever moved a weekly
--    agent credit bill to 'overdue'; on Dec 3 every open bill was past due and
--    still read pending. Status only: no amount changes and nothing is sent.
--
-- 4. TRANSFER RECORDED RECEIPTS STAY HISTORY ONLY. Already true at the root
--    (written read as accounting_invoice_detail, skipped by the push mirror,
--    hidden by a restrictive policy); this file proves it at install and live.
--
BEGIN;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='2s';
SET LOCAL search_path=pg_catalog,public;

-- 1. RECORDS --------------------------------------------------------------

CREATE TABLE smarter_private.weekly_close_checks (
  period_end timestamptz NOT NULL,
  union_id uuid NOT NULL,
  part text NOT NULL CHECK (part IN ('payouts','square_ups','square_up_delivery')),
  first_checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  all_match boolean NOT NULL,
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  findings jsonb NOT NULL DEFAULT '[]'::jsonb,
  findings_signature text,
  flagged_at timestamptz,
  messaged_at timestamptz,
  resolved_at timestamptz,
  PRIMARY KEY (period_end, union_id, part)
);
COMMENT ON TABLE smarter_private.weekly_close_checks IS
 'One row per week, union and part of the Monday close check (payouts, square_ups, square_up_delivery): the latest verdict, its findings, and when the union owner was told.';

CREATE TABLE smarter_private.weekly_settlement_summaries (
  period_end timestamptz NOT NULL,
  union_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  conversation_id uuid,
  message_id uuid,
  notification_id uuid,
  body text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (period_end, union_id, recipient_id)
);
COMMENT ON TABLE smarter_private.weekly_settlement_summaries IS
 'The one weekly settlement summary card each union owner and member club owner got in Messenger for a week; the key makes it once per week.';

REVOKE ALL ON smarter_private.weekly_close_checks, smarter_private.weekly_settlement_summaries FROM PUBLIC, anon, authenticated;

-- 2. SMALL HELPERS --------------------------------------------------------

CREATE FUNCTION smarter_private.weekly_close_figure(p numeric)
 RETURNS text LANGUAGE sql IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $f$ SELECT to_char(COALESCE(p,0),'FM999,999,999,999,990.00') $f$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_figure(numeric) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.weekly_close_week_label(p_period_end timestamptz)
 RETURNS text LANGUAGE sql STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $f$
 SELECT to_char(public.fn_union_week_start(p_period_end - interval '1 hour') AT TIME ZONE 'America/Los_Angeles','Mon FMDD')
   || ' To ' || to_char((p_period_end - interval '1 microsecond') AT TIME ZONE 'America/Los_Angeles','Mon FMDD')
$f$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_week_label(timestamptz) FROM PUBLIC, anon, authenticated;

-- 3. PAYOUTS AGAINST THE BOOKS --------------------------------------------

CREATE FUNCTION smarter_private.weekly_close_check_payouts(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- MONDAY CLOSE CHECK: PAYOUTS AGAINST THE BOOKS (owner, 2026-12-03). Reads the
-- books only and writes nothing: each scope's rows are read once into a jsonb
-- set, and every finding is counted from that set.
DECLARE
  c_tol constant numeric := 0.005;
  v_s timestamptz := public.fn_union_week_start(p_period_end - interval '1 hour');
  v_d date := (public.fn_union_week_start(p_period_end - interval '1 hour') AT TIME ZONE 'America/Los_Angeles')::date;
  r1 public.union_settlement_rounds%ROWTYPE; r2 public.union_settlement_rounds%ROWTYPE; r3 public.union_settlement_rounds%ROWTYPE;
  f jsonb := '[]'::jsonb; k jsonb := '{}'::jsonb; q record; v_n bigint; v_amt numeric; v_x jsonb; v_r2 jsonb;
  v_p jsonb := '[]'::jsonb; v_a jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO r1 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=1 ORDER BY executed_at DESC LIMIT 1;
  SELECT * INTO r2 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=2 ORDER BY executed_at DESC LIMIT 1;
  SELECT * INTO r3 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=3 ORDER BY executed_at DESC LIMIT 1;
  IF r3.id IS NULL THEN
    RETURN jsonb_build_object('ready',false,'reason','players_not_paid_yet');
  END IF;

  -- 3a. Players: every period owed rakeback was paid once, for exactly what it owed.
  SELECT COALESCE(jsonb_agg(to_jsonb(z)),'[]'::jsonb) INTO v_p FROM (
  WITH legs AS (
    SELECT l.metadata->>'payout_id' AS payout_id, count(*) AS n, COALESCE(sum(l.amount),0) AS amt
      FROM public.chip_ledger l
     WHERE l.category='rakeback' AND l.to_type='player_wallet' AND l.status='posted'
       AND l.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
       AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
       AND l.metadata ? 'payout_id'
     GROUP BY 1)
  SELECT rp.id, rp.user_id, rp.club_id, COALESCE(rp.rakeback_amount,0) AS owed, rp.status,
         (rp.status='closed' AND rp.deferred_reason IS NOT NULL) AS held,
         x.id AS payout_id, x.status AS payout_status, x.payout_amount, COALESCE(lg.n,0) AS legs, COALESCE(lg.amt,0) AS leg_amount
    FROM public.rakeback_periods rp
    LEFT JOIN LATERAL (SELECT * FROM public.rakeback_period_payouts y WHERE y.rakeback_period_id=rp.id ORDER BY y.created_at DESC LIMIT 1) x ON true
    LEFT JOIN legs lg ON lg.payout_id=x.id::text
   WHERE rp.period_start=v_d AND rp.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)) z;

  SELECT count(*) AS periods, count(*) FILTER (WHERE owed>c_tol) AS owed_n, COALESCE(sum(owed),0) AS owed, COALESCE(sum(leg_amount),0) AS paid,
         count(*) FILTER (WHERE held) AS held
    INTO q FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric);
  k := k || jsonb_build_object('player_periods',q.periods,'players_owed',q.owed_n,'player_rakeback_owed',q.owed,'player_rakeback_paid',q.paid,'player_periods_held',q.held);

  SELECT count(*), COALESCE(sum(owed),0) INTO v_n, v_amt FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric)
   WHERE owed>c_tol AND NOT held AND (status IS DISTINCT FROM 'paid' OR payout_id IS NULL OR payout_status IS DISTINCT FROM 'paid' OR legs=0);
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'user_id',user_id,'club_id',club_id,'owed',owed)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE owed>c_tol AND NOT held AND (status IS DISTINCT FROM 'paid' OR payout_id IS NULL OR payout_status IS DISTINCT FROM 'paid' OR legs=0) LIMIT 20) z;
    f := f || jsonb_build_object('check','player_not_paid','scope','players','count',v_n,'amount',v_amt,'detail',v_x,
      'summary',format('%s player rakeback payment(s) owed %s were not paid.',v_n,smarter_private.weekly_close_figure(v_amt)));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE payout_id IS NOT NULL AND abs(COALESCE(payout_amount,0)-owed)>c_tol;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'owed',owed,'payout_amount',payout_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE payout_id IS NOT NULL AND abs(COALESCE(payout_amount,0)-owed)>c_tol LIMIT 20) z;
    f := f || jsonb_build_object('check','player_payout_differs_from_owed','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player payout(s) differ from the rakeback the books say was owed.',v_n));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>0 AND abs(leg_amount-COALESCE(payout_amount,0))>c_tol;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'payout_amount',payout_amount,'credited',leg_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>0 AND abs(leg_amount-COALESCE(payout_amount,0))>c_tol LIMIT 20) z;
    f := f || jsonb_build_object('check','player_credit_differs_from_payout','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player wallet credit(s) differ from the payout recorded for them.',v_n));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>1;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'user_id',user_id,'credits',legs,'credited',leg_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>1 LIMIT 20) z;
    f := f || jsonb_build_object('check','player_paid_twice','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player rakeback payment(s) were credited more than once.',v_n));
  END IF;

  SELECT count(*), COALESCE(sum(l.amount),0) INTO v_n, v_amt FROM public.chip_ledger l
   WHERE l.category='rakeback' AND l.to_type='player_wallet' AND l.status='posted'
     AND l.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
     AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
     AND l.metadata->>'period_end' IS NOT NULL AND (l.metadata->>'period_end')::timestamptz=p_period_end
     AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE w.payout_id::text=l.metadata->>'payout_id');
  IF v_n>0 THEN
    f := f || jsonb_build_object('check','player_credit_without_payout','scope','players','count',v_n,'amount',v_amt,
      'summary',format('%s player rakeback credit(s) totalling %s match no payout this week.',v_n,smarter_private.weekly_close_figure(v_amt)));
  END IF;

  SELECT COALESCE(sum(leg_amount),0) INTO v_amt FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric);
  IF abs(v_amt-r3.amount)>c_tol THEN
    f := f || jsonb_build_object('check','player_round_total','scope','players','count',1,'detail',jsonb_build_object('round',r3.amount,'credited',v_amt),
      'summary',format('Players were credited %s but the payout round recorded %s.',smarter_private.weekly_close_figure(v_amt),smarter_private.weekly_close_figure(r3.amount)));
  END IF;
  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE owed>c_tol;
  IF r3.payees IS DISTINCT FROM v_n::int AND (r3.detail->>'periods') IS NOT NULL THEN
    f := f || jsonb_build_object('check','player_round_payees','scope','players','count',1,'detail',jsonb_build_object('round_payees',r3.payees,'owed_periods',v_n),
      'summary',format('The payout round paid %s player(s) but the books owed %s.',r3.payees,v_n));
  END IF;
  k := k || jsonb_build_object('player_round_amount',r3.amount,'player_round_payees',r3.payees);

  -- 3b. Agents: each agent's own commission was paid as recorded.
  IF r2.id IS NULL THEN
    f := f || jsonb_build_object('check','agent_round_missing','scope','agents','count',1,
      'summary','Players were paid but the agent commission round never ran.');
  ELSE
    v_r2 := COALESCE(r2.detail->'latest_attempt', r2.detail);
    SELECT COALESCE(jsonb_agg(to_jsonb(z)),'[]'::jsonb) INTO v_a FROM (
    WITH s AS (SELECT a.club_id, a.user_id, sum(a.amount) amt FROM public.agent_commission_settlements a
                WHERE a.union_id=p_union AND a.period_end=p_period_end GROUP BY 1,2),
         l AS (SELECT c.club_id, c.to_entity_id user_id, sum((c.metadata->>'own_commission')::numeric) own, sum(c.amount) paid, count(*) n
                 FROM public.chip_ledger c
                WHERE c.category='commission' AND c.to_type='agent_wallet' AND c.status='posted'
                  AND c.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
                  AND c.created_at>=p_period_end AND c.created_at<p_period_end+interval '8 days'
                  AND c.metadata->>'accounting_scope_id'=p_union::text
                  AND c.metadata->>'period_end' IS NOT NULL AND (c.metadata->>'period_end')::timestamptz=p_period_end
                GROUP BY 1,2)
    SELECT COALESCE(s.club_id,l.club_id) AS club_id, COALESCE(s.user_id,l.user_id) AS user_id,
           COALESCE(s.user_id,l.user_id)=cl.owner_id AS is_owner, COALESCE(s.amt,0) AS settled, COALESCE(l.own,0) AS own,
           COALESCE(l.paid,0) AS paid, COALESCE(l.n,0) AS legs
      FROM s FULL JOIN l USING (club_id,user_id) LEFT JOIN public.clubs cl ON cl.id=COALESCE(s.club_id,l.club_id)) z;

    SELECT count(*) AS n, COALESCE(sum(settled),0) AS settled, COALESCE(sum(own),0) AS own, COALESCE(sum(paid),0) AS paid,
           COALESCE(sum(settled) FILTER (WHERE is_owner AND legs=0),0) AS kept
      INTO q FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint);
    k := k || jsonb_build_object('agent_rows',q.n,'agent_commission_recorded',q.settled,'agent_commission_paid',q.own,
      'agent_wallet_credits',q.paid,'owner_commission_kept_in_club',q.kept,'agent_round_amount',r2.amount);

    SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE NOT (is_owner AND legs=0) AND abs(settled-own)>c_tol;
    IF v_n>0 THEN
      SELECT jsonb_agg(jsonb_build_object('club_id',club_id,'user_id',user_id,'recorded',settled,'paid',own)) INTO v_x
        FROM (SELECT * FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE NOT (is_owner AND legs=0) AND abs(settled-own)>c_tol LIMIT 20) z;
      f := f || jsonb_build_object('check','agent_commission_differs','scope','agents','count',v_n,'detail',v_x,
        'summary',format('%s agent commission payment(s) differ from the commission recorded for them.',v_n));
    END IF;
    SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE legs>1;
    IF v_n>0 THEN
      f := f || jsonb_build_object('check','agent_paid_twice','scope','agents','count',v_n,
        'summary',format('%s agent(s) were credited commission more than once for the week.',v_n));
    END IF;
    IF abs(q.own-r2.amount)>c_tol THEN
      f := f || jsonb_build_object('check','agent_round_total','scope','agents','count',1,'detail',jsonb_build_object('round',r2.amount,'paid',q.own),
        'summary',format('Agents were paid %s of their own commission but the commission round recorded %s.',smarter_private.weekly_close_figure(q.own),smarter_private.weekly_close_figure(r2.amount)));
    END IF;
    IF v_r2 ? 'owner_retained_in_club_bank' AND abs(q.kept-(v_r2->>'owner_retained_in_club_bank')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','owner_commission_kept_differs','scope','agents','count',1,
        'detail',jsonb_build_object('round',v_r2->'owner_retained_in_club_bank','recorded',q.kept),
        'summary',format('Club owners'' own commission kept in the club bank is %s but the round recorded %s.',smarter_private.weekly_close_figure(q.kept),smarter_private.weekly_close_figure((v_r2->>'owner_retained_in_club_bank')::numeric)));
    END IF;
    IF v_r2 ? 'downstream_amount' AND abs((q.paid-q.own)-(v_r2->>'downstream_amount')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','agent_downstream_differs','scope','agents','count',1,
        'detail',jsonb_build_object('round',v_r2->'downstream_amount','paid',q.paid-q.own),
        'summary',format('Agents passed down %s but the round recorded %s.',smarter_private.weekly_close_figure(q.paid-q.own),smarter_private.weekly_close_figure((v_r2->>'downstream_amount')::numeric)));
    END IF;
  END IF;

  -- 3c. Clubs: each club got the rakeback its weekly document certified, and
  -- the union kept exactly the rest.
  IF r1.id IS NULL THEN
    f := f || jsonb_build_object('check','club_round_missing','scope','clubs','count',1,
      'summary','Players were paid but the union-to-clubs round never ran.');
  ELSE
    SELECT count(*) AS n, COALESCE(sum(d.fees),0) AS fees, COALESCE(sum(d.rakeback),0) AS rakeback INTO q
      FROM smarter_private.weekly_club_rakeback_documents d WHERE d.union_id=p_union AND d.period_end=p_period_end;
    k := k || jsonb_build_object('club_documents',q.n,'club_fees',q.fees,'club_rakeback',q.rakeback,'club_round_amount',r1.amount);
    IF abs(q.rakeback-r1.amount)>c_tol THEN
      f := f || jsonb_build_object('check','club_round_total','scope','clubs','count',1,'detail',jsonb_build_object('round',r1.amount,'documents',q.rakeback),
        'summary',format('Club rakeback documents total %s but the union-to-clubs round paid %s.',smarter_private.weekly_close_figure(q.rakeback),smarter_private.weekly_close_figure(r1.amount)));
    END IF;
    IF r1.detail ? 'period_rake' AND abs(q.fees-(r1.detail->>'period_rake')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','club_fees_total','scope','clubs','count',1,
        'summary',format('Club documents certify %s in fees but the round used %s.',smarter_private.weekly_close_figure(q.fees),smarter_private.weekly_close_figure((r1.detail->>'period_rake')::numeric)));
    END IF;
    IF r1.detail ? 'union_retained' AND abs((q.fees-q.rakeback)-(r1.detail->>'union_retained')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','union_share_total','scope','union','count',1,
        'summary',format('The union''s share should be %s but the round kept %s.',smarter_private.weekly_close_figure(q.fees-q.rakeback),smarter_private.weekly_close_figure((r1.detail->>'union_retained')::numeric)));
    END IF;
    FOR q IN
      WITH cr AS (
        SELECT l.to_entity_id AS club_id, COALESCE(sum(l.amount),0) AS credited, count(*) AS n
          FROM public.chip_ledger l
         WHERE l.category='rakeback' AND l.to_type='club_treasury' AND l.status='posted'
           AND l.to_entity_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
           AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
           AND l.metadata->>'period_end' IS NOT NULL AND (l.metadata->>'period_end')::timestamptz=p_period_end
         GROUP BY 1)
      SELECT d.club_id, cl.name, d.rakeback, COALESCE(cr.credited,0) AS credited, COALESCE(cr.n,0) AS n
        FROM smarter_private.weekly_club_rakeback_documents d JOIN public.clubs cl ON cl.id=d.club_id
        LEFT JOIN cr ON cr.club_id=d.club_id
       WHERE d.union_id=p_union AND d.period_end=p_period_end
    LOOP
      IF abs(q.credited-q.rakeback)>c_tol OR q.n>1 THEN
        f := f || jsonb_build_object('check','club_rakeback_differs','scope',q.club_id::text,'count',1,
          'detail',jsonb_build_object('club_id',q.club_id,'certified',q.rakeback,'credited',q.credited,'credits',q.n),
          'summary',format('%s was credited %s in rakeback but its weekly document certifies %s.',q.name,smarter_private.weekly_close_figure(q.credited),smarter_private.weekly_close_figure(q.rakeback)));
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ready',true,'all_match',jsonb_array_length(f)=0,'counts',k,'findings',f);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_check_payouts(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- 4. THE UNION SQUARE-UP AGAINST THE BOOKS --------------------------------

CREATE FUNCTION smarter_private.weekly_square_up_delivery_check(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- MONDAY CLOSE CHECK: DID EVERY MEMBER CLUB'S OWNER RECEIVE THIS WEEK'S
  -- SQUARE-UP? One row per member club: its square-up, whether it was sent,
  -- and whether the club owner has it in Messenger.
  WITH clubs AS (
    SELECT uc.club_id, c.name, c.owner_id FROM public.union_clubs uc JOIN public.clubs c ON c.id=uc.club_id
     WHERE uc.union_id=p_union
  ), rows AS (
    SELECT cl.club_id, cl.name, i.id AS invoice_id, i.invoice_number, COALESCE(i.message_sent,false) AS sent,
           EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d WHERE d.invoice_id=i.id AND d.recipient_id=cl.owner_id) AS owner_has_it
      FROM clubs cl
      LEFT JOIN LATERAL (SELECT * FROM public.settlement_invoices x
                          WHERE x.invoice_type='union_weekly_squareup' AND x.club_id=cl.club_id
                            AND x.breakdown->>'union_id'=p_union::text
                            AND (x.breakdown->>'period_end')::timestamptz=p_period_end
                            AND x.status IS DISTINCT FROM 'cancelled'
                          ORDER BY x.created_at DESC LIMIT 1) i ON true
  )
  SELECT jsonb_build_object(
    'clubs', (SELECT count(*) FROM rows),
    'delivered', (SELECT count(*) FROM rows WHERE sent AND owner_has_it),
    'all_delivered', NOT EXISTS (SELECT 1 FROM rows WHERE NOT (sent AND owner_has_it)),
    'missing', COALESCE((SELECT jsonb_agg(jsonb_build_object('club_id',club_id,'club_name',name,'invoice_number',invoice_number,
                 'issued',invoice_id IS NOT NULL,'sent',sent,'owner_has_it',owner_has_it) ORDER BY name)
                 FROM rows WHERE NOT (sent AND owner_has_it)),'[]'::jsonb))
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_square_up_delivery_check(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.weekly_close_check_square_ups(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- MONDAY CLOSE CHECK: THE UNION SQUARE-UP AGAINST THE BOOKS (owner, 2026-12-03). Pure read.
DECLARE
  c_tol constant numeric := 0.005;
  r1 public.union_settlement_rounds%ROWTYPE; r4 public.union_settlement_rounds%ROWTYPE;
  f jsonb := '[]'::jsonb; k jsonb := '{}'::jsonb; q record; v_n bigint; v_dir text; v_del jsonb;
  v_fees numeric := 0; v_kept numeric := 0;
BEGIN
  SELECT * INTO r4 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=4 ORDER BY executed_at DESC LIMIT 1;
  IF r4.id IS NULL THEN
    RETURN jsonb_build_object('ready',false,'reason','square_ups_not_issued_yet');
  END IF;
  SELECT * INTO r1 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=1 ORDER BY executed_at DESC LIMIT 1;

  FOR q IN
    SELECT d.club_id, cl.name, d.fees, d.rakeback, i.id, i.invoice_number, i.gross_amount, i.net_amount, i.from_entity_type, i.to_entity_type, i.breakdown b,
           (SELECT count(*) FROM public.settlement_invoices x WHERE x.invoice_type='union_weekly_squareup' AND x.club_id=d.club_id
              AND x.breakdown->>'union_id'=p_union::text AND (x.breakdown->>'period_end')::timestamptz=p_period_end
              AND x.status IS DISTINCT FROM 'cancelled') n
      FROM smarter_private.weekly_club_rakeback_documents d JOIN public.clubs cl ON cl.id=d.club_id
      LEFT JOIN LATERAL (SELECT * FROM public.settlement_invoices x WHERE x.invoice_type='union_weekly_squareup' AND x.club_id=d.club_id
              AND x.breakdown->>'union_id'=p_union::text AND (x.breakdown->>'period_end')::timestamptz=p_period_end
              AND x.status IS DISTINCT FROM 'cancelled' ORDER BY x.created_at DESC LIMIT 1) i ON true
     WHERE d.union_id=p_union AND d.period_end=p_period_end
  LOOP
    IF q.id IS NULL THEN
      f := f || jsonb_build_object('check','square_up_missing','scope',q.club_id::text,'count',1,
        'summary',format('%s has no square-up for the week.',q.name));
      CONTINUE;
    END IF;
    IF q.n>1 THEN
      f := f || jsonb_build_object('check','square_up_duplicated','scope',q.club_id::text,'count',q.n,
        'summary',format('%s has %s square-ups for the same week.',q.name,q.n));
    END IF;
    v_dir := CASE WHEN (q.b->>'outstanding')::numeric < -c_tol THEN 'club owes union'
                  WHEN (q.b->>'outstanding')::numeric > c_tol THEN 'union owes club' ELSE 'square' END;
    IF q.b->>'direction' IS DISTINCT FROM v_dir
       OR abs(q.net_amount-abs((q.b->>'outstanding')::numeric))>c_tol
       OR (v_dir='club owes union' AND NOT (q.from_entity_type='club' AND q.to_entity_type='union'))
       OR (v_dir='union owes club' AND NOT (q.from_entity_type='union' AND q.to_entity_type='club')) THEN
      f := f || jsonb_build_object('check','square_up_amount_or_direction','scope',q.club_id::text,'count',1,
        'detail',jsonb_build_object('invoice_number',q.invoice_number,'amount',q.net_amount,'outstanding',q.b->'outstanding','direction',q.b->'direction',
          'from',q.from_entity_type,'to',q.to_entity_type),
        'summary',format('%s square-up %s says %s for %s, but its balance is %s.',q.name,q.invoice_number,COALESCE(q.b->>'direction','no direction'),
          smarter_private.weekly_close_figure(q.net_amount),smarter_private.weekly_close_figure((q.b->>'outstanding')::numeric)));
    END IF;
    IF abs(COALESCE((q.b->>'rakeback_due')::numeric,0)-q.rakeback)>c_tol THEN
      f := f || jsonb_build_object('check','square_up_rakeback_differs','scope',q.club_id::text,'count',1,
        'summary',format('%s square-up %s carries %s rakeback but the club was certified %s.',q.name,q.invoice_number,
          smarter_private.weekly_close_figure((q.b->>'rakeback_due')::numeric),smarter_private.weekly_close_figure(q.rakeback)));
    END IF;
    IF abs(COALESCE((q.b->>'rake_generated')::numeric,0)-q.fees)>c_tol THEN
      f := f || jsonb_build_object('check','square_up_fees_differ','scope',q.club_id::text,'count',1,
        'summary',format('%s square-up %s carries %s in fees but the club was certified %s.',q.name,q.invoice_number,
          smarter_private.weekly_close_figure((q.b->>'rake_generated')::numeric),smarter_private.weekly_close_figure(q.fees)));
    END IF;
    IF q.b ? 'union_fee_kept' AND abs((q.b->>'union_fee_kept')::numeric-(q.fees-q.rakeback))>c_tol THEN
      f := f || jsonb_build_object('check','square_up_union_share_differs','scope',q.club_id::text,'count',1,
        'summary',format('%s square-up %s keeps %s for the union but fees less rakeback is %s.',q.name,q.invoice_number,
          smarter_private.weekly_close_figure((q.b->>'union_fee_kept')::numeric),smarter_private.weekly_close_figure(q.fees-q.rakeback)));
    END IF;
    IF jsonb_typeof(q.b->'eco_components')='array' AND q.b ? 'eco_amount'
       AND abs((SELECT COALESCE(sum((e->>'amount')::numeric),0) FROM jsonb_array_elements(q.b->'eco_components') e)-(q.b->>'eco_amount')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','square_up_lines_do_not_add_up','scope',q.club_id::text,'count',1,
        'summary',format('%s square-up %s lines do not add up to its total.',q.name,q.invoice_number));
    END IF;
    v_fees := v_fees + COALESCE((q.b->>'rake_generated')::numeric,0);
    v_kept := v_kept + COALESCE((q.b->>'union_fee_kept')::numeric,0);
  END LOOP;

  IF r1.id IS NOT NULL AND r1.detail ? 'union_retained' AND abs(v_kept-(r1.detail->>'union_retained')::numeric)>c_tol THEN
    f := f || jsonb_build_object('check','square_up_union_share_total','scope','union','count',1,
      'summary',format('Square-ups keep %s for the union but the union-to-clubs round kept %s.',smarter_private.weekly_close_figure(v_kept),
        smarter_private.weekly_close_figure((r1.detail->>'union_retained')::numeric)));
  END IF;
  IF r1.id IS NOT NULL AND r1.detail ? 'period_rake' AND abs(v_fees-(r1.detail->>'period_rake')::numeric)>c_tol THEN
    f := f || jsonb_build_object('check','square_up_fees_total','scope','union','count',1,
      'summary',format('Square-ups carry %s in fees but the round used %s.',smarter_private.weekly_close_figure(v_fees),
        smarter_private.weekly_close_figure((r1.detail->>'period_rake')::numeric)));
  END IF;
  SELECT count(*) INTO v_n FROM smarter_private.weekly_club_rakeback_documents d WHERE d.union_id=p_union AND d.period_end=p_period_end;
  IF r4.payees IS DISTINCT FROM v_n::int THEN
    f := f || jsonb_build_object('check','square_up_round_count','scope','union','count',1,
      'summary',format('The square-up round issued %s square-up(s) for %s club(s).',r4.payees,v_n));
  END IF;
  v_del := smarter_private.weekly_square_up_delivery_check(p_union, p_period_end);
  IF NOT (v_del->>'all_delivered')::boolean THEN
    f := f || jsonb_build_object('check','square_up_not_delivered','scope','union','count',jsonb_array_length(v_del->'missing'),'detail',v_del->'missing',
      'summary',format('%s club owner(s) do not have this week''s square-up in Messenger: %s.',jsonb_array_length(v_del->'missing'),
        (SELECT string_agg(m->>'club_name',', ') FROM jsonb_array_elements(v_del->'missing') m)));
  END IF;
  k := jsonb_build_object('square_ups',r4.payees,'club_documents',v_n,'union_share',v_kept,'fees',v_fees,'delivered',v_del->'delivered','clubs',v_del->'clubs');
  RETURN jsonb_build_object('ready',true,'all_match',jsonb_array_length(f)=0,'counts',k,'findings',f);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_check_square_ups(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- 5. AGENT CREDIT BILLS PAST DUE ARE MARKED OVERDUE ------------------------

CREATE FUNCTION smarter_private.mark_overdue_credit_bills(p_now timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- CREDIT BILLS PAST DUE ARE MARKED OVERDUE (2026-12-03). Nothing ever moved a
-- weekly agent credit bill to 'overdue': on Dec 3 every open bill was past due
-- and still read 'pending' (credit_invoices) and 'generated' (its document).
-- Union square-ups have fn_union_age_invoices; credit bills had nothing.
-- This marks an open, unpaid, past-due bill and its issued document overdue.
-- It changes no amount, sends nothing, and leaves a disputed, paid or void bill
-- alone, and leaves a bill under an owner-declared standing rake-share
-- arrangement to the owner. Every payment path already accepts an overdue bill.
DECLARE v_bills int := 0; v_docs int := 0;
BEGIN
  UPDATE public.credit_invoices ci
     SET status='overdue'
   WHERE ci.status IN ('pending','partial') AND ci.due_date IS NOT NULL AND ci.due_date < p_now
     AND COALESCE(ci.amount_remaining,0) > 0.005
     -- A bill of an agent under a standing rake-share arrangement the owner
     -- declared (smarter_private.player_rake_share_rules) stays with the owner.
     AND NOT EXISTS (SELECT 1 FROM public.agents a JOIN smarter_private.player_rake_share_rules sr
                       ON sr.from_user=a.user_id AND sr.club_id=a.club_id
                      WHERE a.id=ci.agent_id);
  GET DIAGNOSTICS v_bills = ROW_COUNT;

  UPDATE public.settlement_invoices i
     SET status='overdue', overdue_at=COALESCE(i.overdue_at,p_now), updated_at=now()
    FROM public.credit_invoices ci
   WHERE ci.id=i.source_credit_invoice_id AND ci.status='overdue'
     AND i.status IN ('generated','pending') AND i.due_at IS NOT NULL AND i.due_at < p_now
     AND (COALESCE(i.message_sent,false)
          OR NOT EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d WHERE d.invoice_id=i.id));
  GET DIAGNOSTICS v_docs = ROW_COUNT;
  RETURN jsonb_build_object('bills_marked',v_bills,'documents_marked',v_docs);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.mark_overdue_credit_bills(timestamptz) FROM PUBLIC, anon, authenticated;

-- 6. THE WEEKLY SETTLEMENT SUMMARY CARD -----------------------------------

CREATE FUNCTION smarter_private.weekly_settlement_summary_body(p_recipient uuid, p_union uuid, p_period_end timestamptz)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- WEEKLY SETTLEMENT SUMMARY (owner, 2026-12-03): one Messenger card each Monday
-- after rakeback for the union owner and every member club owner: who owes
-- whom, and what is already marked paid. Read-only; built from the same
-- readers as the balance board and Mark As Paid. Agent bills are counted per
-- club and never listed by agent.
DECLARE
  v_union_name text; v_union_owner uuid; v_week text := smarter_private.weekly_close_week_label(p_period_end);
  v_body text; v_board jsonb; v_out jsonb; c jsonb; x jsonb; q record; v_lines text := ''; v_n int; v_amt numeric;
  v_paid text := ''; v_check text;
BEGIN
  SELECT u.name, u.owner_id INTO v_union_name, v_union_owner FROM public.unions u WHERE u.id=p_union;
  IF v_union_name IS NULL THEN RETURN NULL; END IF;

  IF p_recipient = v_union_owner THEN
    v_body := 'Weekly Settlement Summary: '||v_union_name||E'\nWeek Of '||v_week;

    -- The Monday close check's verdict, when it has run.
    SELECT string_agg(CASE WHEN w.all_match THEN initcap(replace(w.part,'_',' '))||': Matches The Books'
                           ELSE initcap(replace(w.part,'_',' '))||': '||jsonb_array_length(w.findings)||' Mismatch(es), Sent Separately' END,
                      E'\n- ' ORDER BY w.part)
      INTO v_check FROM smarter_private.weekly_close_checks w
     WHERE w.union_id=p_union AND w.period_end=p_period_end AND w.part IN ('payouts','square_ups');
    IF v_check IS NOT NULL THEN v_body := v_body||E'\n\nMonday Close Check\n- '||v_check; END IF;

    -- This week's square-ups.
    v_lines := '';
    FOR q IN
      SELECT cl.name, i.invoice_number, i.net_amount, i.breakdown->>'direction' dir
        FROM public.settlement_invoices i JOIN public.clubs cl ON cl.id=i.club_id
       WHERE i.invoice_type='union_weekly_squareup' AND i.breakdown->>'union_id'=p_union::text
         AND (i.breakdown->>'period_end')::timestamptz=p_period_end AND i.status IS DISTINCT FROM 'cancelled'
       ORDER BY i.net_amount DESC, cl.name
    LOOP
      v_lines := v_lines||E'\n- '||CASE q.dir
        WHEN 'club owes union' THEN q.name||' Owes '||v_union_name||' '||smarter_private.weekly_close_figure(q.net_amount)
        WHEN 'union owes club' THEN v_union_name||' Owes '||q.name||' '||smarter_private.weekly_close_figure(q.net_amount)
        ELSE q.name||' Is Square' END||COALESCE(' ('||q.invoice_number||')','');
    END LOOP;
    v_body := v_body||E'\n\nThis Week''s Square-Ups'||CASE WHEN v_lines='' THEN E'\n- Not Issued Yet' ELSE v_lines END;

    -- Everything still open between the union and its clubs (balance board).
    v_board := public.fn_union_balance_board(p_recipient, p_union);
    v_lines := '';
    FOR c IN SELECT * FROM jsonb_array_elements(COALESCE(v_board->'clubs','[]'::jsonb)) LOOP
      v_lines := v_lines||E'\n- '||CASE
        WHEN (c->>'owes_union')::numeric>0.005 THEN (c->>'club_name')||' Owes '||v_union_name||' '||smarter_private.weekly_close_figure((c->>'owes_union')::numeric)
        WHEN (c->>'union_owes')::numeric>0.005 THEN v_union_name||' Owes '
             ||CASE WHEN (c->>'is_union_club')::boolean THEN 'Its House Club' ELSE (c->>'club_name') END
             ||' '||smarter_private.weekly_close_figure((c->>'union_owes')::numeric)
        ELSE (c->>'club_name')||': All Settled' END
        ||CASE WHEN COALESCE((c->>'overdue_count')::int,0)>0 THEN ' ('||(c->>'overdue_count')||' Overdue)' ELSE '' END;
    END LOOP;
    v_body := v_body||E'\n\nStill Open Between The Union And Its Clubs'||CASE WHEN v_lines='' THEN E'\n- Nothing Open' ELSE v_lines END
      ||E'\nClubs Owe The Union: '||smarter_private.weekly_close_figure((v_board#>>'{totals,owed_to_union}')::numeric)
      ||E'\nUnion Owes Clubs: '||smarter_private.weekly_close_figure((v_board#>>'{totals,union_owes}')::numeric);

    -- Marked paid in the last 7 days, union side.
    v_out := public.fn_messenger_outstanding_invoices(p_recipient, p_union);
    FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(v_out->'recently_paid','[]'::jsonb)) LOOP
      CONTINUE WHEN x->>'paid_at' IS NOT NULL AND (x->>'paid_at')::timestamptz < now()-interval '7 days';
      CONTINUE WHEN x->>'kind' IS DISTINCT FROM 'union';
      v_paid := v_paid||E'\n- '||COALESCE(x->>'payer_name','Payer')||' Paid '||COALESCE(x->>'payee_name','Payee')||' '
        ||smarter_private.weekly_close_figure(COALESCE((x->>'paid')::numeric,(x->>'owed')::numeric))||COALESCE(' ('||(x->>'number')||')','');
    END LOOP;
  ELSE
    v_body := 'Weekly Settlement Summary'||E'\nWeek Of '||v_week;
  END IF;

  -- Each member club this recipient owns: its square-up (club owners other
  -- than the union owner), agent bills owed to it, and what was marked paid.
  FOR q IN
    SELECT cl.id, cl.name FROM public.union_clubs uc JOIN public.clubs cl ON cl.id=uc.club_id
     WHERE uc.union_id=p_union AND cl.owner_id=p_recipient ORDER BY cl.name
  LOOP
    v_out := public.fn_messenger_outstanding_invoices(p_recipient, q.id);
    IF p_recipient IS DISTINCT FROM v_union_owner THEN
      v_body := v_body||E'\n\n'||q.name;
      SELECT string_agg(CASE i.breakdown->>'direction'
               WHEN 'club owes union' THEN 'This Week: '||q.name||' Owes '||v_union_name||' '||smarter_private.weekly_close_figure(i.net_amount)
               WHEN 'union owes club' THEN 'This Week: '||v_union_name||' Owes '||q.name||' '||smarter_private.weekly_close_figure(i.net_amount)
               ELSE 'This Week: Square With '||v_union_name END
             ||COALESCE(' ('||i.invoice_number||')',''), E'\n- ')
        INTO v_lines FROM public.settlement_invoices i
       WHERE i.invoice_type='union_weekly_squareup' AND i.club_id=q.id AND i.breakdown->>'union_id'=p_union::text
         AND (i.breakdown->>'period_end')::timestamptz=p_period_end AND i.status IS DISTINCT FROM 'cancelled';
      v_body := v_body||E'\n- '||COALESCE(v_lines,'This Week''s Square-Up: Not Issued Yet');
      SELECT COALESCE(sum((e->>'remaining')::numeric),0) INTO v_amt FROM jsonb_array_elements(COALESCE(v_out->'club_owes','[]'::jsonb)) e WHERE e->>'kind'='union';
      IF v_amt>0.005 THEN v_body := v_body||E'\n- Still Open: '||q.name||' Owes '||v_union_name||' '||smarter_private.weekly_close_figure(v_amt); END IF;
      SELECT COALESCE(sum((e->>'remaining')::numeric),0) INTO v_amt FROM jsonb_array_elements(COALESCE(v_out->'owed_to_club','[]'::jsonb)) e WHERE e->>'kind'='union';
      IF v_amt>0.005 THEN v_body := v_body||E'\n- Still Open: '||v_union_name||' Owes '||q.name||' '||smarter_private.weekly_close_figure(v_amt); END IF;
    END IF;
    SELECT count(*), COALESCE(sum((e->>'remaining')::numeric),0) INTO v_n, v_amt
      FROM jsonb_array_elements(COALESCE(v_out->'owed_to_club','[]'::jsonb)) e WHERE e->>'kind'='credit';
    IF v_n>0 THEN
      v_body := v_body||CASE WHEN p_recipient=v_union_owner THEN E'\n\nAgent Bills Owed To '||q.name ELSE '' END
        ||E'\n- '||v_n||' Agent Bill'||CASE WHEN v_n=1 THEN '' ELSE 's' END||' Open, '||smarter_private.weekly_close_figure(v_amt)||' Owed To '||q.name;
    END IF;
    SELECT count(*), COALESCE(sum(COALESCE((e->>'paid')::numeric,(e->>'owed')::numeric)),0) INTO v_n, v_amt
      FROM jsonb_array_elements(COALESCE(v_out->'recently_paid','[]'::jsonb)) e
     WHERE e->>'kind'='credit' AND (e->>'paid_at' IS NULL OR (e->>'paid_at')::timestamptz>=now()-interval '7 days');
    IF v_n>0 THEN
      v_paid := v_paid||E'\n- '||q.name||': '||v_n||' Agent Bill'||CASE WHEN v_n=1 THEN '' ELSE 's' END||' Paid, '||smarter_private.weekly_close_figure(v_amt);
    END IF;
    IF p_recipient IS DISTINCT FROM v_union_owner THEN
      FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(v_out->'recently_paid','[]'::jsonb)) LOOP
        CONTINUE WHEN x->>'kind' IS DISTINCT FROM 'union';
        CONTINUE WHEN x->>'paid_at' IS NOT NULL AND (x->>'paid_at')::timestamptz < now()-interval '7 days';
        v_paid := v_paid||E'\n- '||COALESCE(x->>'payer_name','Payer')||' Paid '||COALESCE(x->>'payee_name','Payee')||' '
          ||smarter_private.weekly_close_figure(COALESCE((x->>'paid')::numeric,(x->>'owed')::numeric))||COALESCE(' ('||(x->>'number')||')','');
      END LOOP;
    END IF;
  END LOOP;

  IF p_recipient IS DISTINCT FROM v_union_owner AND NOT EXISTS (
       SELECT 1 FROM public.union_clubs uc JOIN public.clubs cl ON cl.id=uc.club_id WHERE uc.union_id=p_union AND cl.owner_id=p_recipient) THEN
    RETURN NULL;
  END IF;

  v_body := v_body||E'\n\nMarked Paid In The Last 7 Days'||CASE WHEN v_paid='' THEN E'\n- Nothing Marked Paid' ELSE v_paid END
    ||E'\n\nOpen Invoices In Messenger To See Each Bill Or Mark One As Paid.';
  RETURN v_body;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_settlement_summary_body(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- 7. ONE MESSENGER POST FROM SMARTER.POKER OFFICIAL -----------------------

CREATE FUNCTION smarter_private.weekly_close_post(p_recipient uuid, p_body text, p_kind text, p_title text, p_text text, p_meta jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- A plain-text Messenger post from the system sender into the recipient's
-- Invoice Reminders conversation, with its bell entry pointing at it. Never a
-- text message.
DECLARE v_sender uuid; v_conv uuid; v_msg uuid; v_note uuid; v_meta jsonb;
BEGIN
  SELECT s.system_sender_id INTO v_sender FROM public.invoice_reminder_settings s WHERE s.system_sender_id IS NOT NULL LIMIT 1;
  IF v_sender IS NULL OR p_recipient IS NULL OR NULLIF(btrim(p_body),'') IS NULL THEN
    RETURN jsonb_build_object('sent',false,'reason','no_sender_or_body');
  END IF;
  v_conv := public.fn_invoice_reminder_conversation(p_recipient, v_sender);
  v_meta := COALESCE(p_meta,'{}'::jsonb)||jsonb_build_object('kind',p_kind);
  INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
  VALUES(v_conv,v_sender,p_body,'system',v_meta) RETURNING id INTO v_msg;
  UPDATE public.social_conversations SET last_message_at=now(),last_message_preview=left(p_body,100),updated_at=now() WHERE id=v_conv;
  INSERT INTO public.notifications(user_id,type,title,message,data,read,action_url,metadata)
  VALUES(p_recipient,p_kind,p_title,p_text,
    v_meta||jsonb_build_object('conversation_id',v_conv,'conversationId',v_conv,'message_id',v_msg),false,
    '/hub/messenger?conversation='||v_conv::text,v_meta)
  RETURNING id INTO v_note;
  RETURN jsonb_build_object('sent',true,'conversation_id',v_conv,'message_id',v_msg,'notification_id',v_note);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_post(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- 8. RECORD A VERDICT, FLAG A MISMATCH, SAY WHEN IT MATCHES -----------------

CREATE FUNCTION smarter_private.weekly_close_record(p_union uuid, p_period_end timestamptz, p_part text, p_result jsonb, p_send boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  prev smarter_private.weekly_close_checks%ROWTYPE; v_match boolean := COALESCE((p_result->>'all_match')::boolean,false);
  v_sig text; v_key text; v_owner uuid; v_union_name text; v_label text; v_body text; v_post jsonb; v_told boolean := false;
  v_when text := to_char(now() AT TIME ZONE 'America/Chicago','Dy Mon FMDD FMHH12:MI AM')||' Chicago Time';
BEGIN
  SELECT u.owner_id, u.name INTO v_owner, v_union_name FROM public.unions u WHERE u.id=p_union;
  v_label := CASE p_part WHEN 'payouts' THEN 'Rakeback Payouts' WHEN 'square_ups' THEN 'Union Square-Ups' ELSE 'Square-Up Delivery' END;
  SELECT string_agg((x->>'check')||':'||(x->>'scope'),',' ORDER BY (x->>'check')||':'||(x->>'scope')) INTO v_sig
    FROM jsonb_array_elements(COALESCE(p_result->'findings','[]'::jsonb)) x;
  v_key := 'close-check:'||to_char(p_period_end AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI"Z"')||':'||p_union::text||':'||p_part;
  SELECT * INTO prev FROM smarter_private.weekly_close_checks w WHERE w.period_end=p_period_end AND w.union_id=p_union AND w.part=p_part;
  IF NOT p_send THEN
    RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,'findings',p_result->'findings','counts',p_result->'counts');
  END IF;

  INSERT INTO smarter_private.weekly_close_checks AS w(period_end,union_id,part,all_match,counts,findings,findings_signature)
  VALUES(p_period_end,p_union,p_part,v_match,COALESCE(p_result->'counts','{}'::jsonb),COALESCE(p_result->'findings','[]'::jsonb),v_sig)
  ON CONFLICT (period_end,union_id,part) DO UPDATE
    SET checked_at=clock_timestamp(), all_match=EXCLUDED.all_match, counts=EXCLUDED.counts, findings=EXCLUDED.findings,
        findings_signature=EXCLUDED.findings_signature;

  IF NOT v_match THEN
    BEGIN
      PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckMismatch', 'firing', 'critical',
        jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id',p_union,'period_end',p_period_end,'part',p_part,'findings',p_result->'findings','counts',p_result->'counts',
          'summary',format('Monday close check: %s for %s, week of %s, do not add up (%s finding(s)).',v_label,v_union_name,
            smarter_private.weekly_close_week_label(p_period_end),jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)))));
      UPDATE public.operational_alert_events ev SET status='firing', severity='critical'
       WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND (ev.status<>'firing' OR ev.severity IS DISTINCT FROM 'critical');
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    IF prev.period_end IS NULL OR prev.all_match OR prev.messaged_at IS NULL OR prev.findings_signature IS DISTINCT FROM v_sig THEN
      v_body := 'Monday Close Check: '||v_label||' Do Not Add Up'
        ||E'\n'||v_union_name||', Week Of '||smarter_private.weekly_close_week_label(p_period_end)
        ||COALESCE((SELECT string_agg(E'\n- '||(x->>'summary'), '' ORDER BY ord) FROM jsonb_array_elements(p_result->'findings') WITH ORDINALITY AS t(x,ord) WHERE ord<=10),'')
        ||CASE WHEN jsonb_array_length(p_result->'findings')>10 THEN E'\n- And '||(jsonb_array_length(p_result->'findings')-10)||' More' ELSE '' END
        ||E'\n\nChecked '||v_when||'. This check runs again every 30 minutes and posts here when it matches.';
      v_post := smarter_private.weekly_close_post(v_owner, v_body, 'weekly_close_check', 'Monday Close Check: '||v_label||' Do Not Add Up',
        COALESCE(p_result->'findings'->0->>'summary','A Monday close check found a mismatch.'),
        jsonb_build_object('union_id',p_union,'period_end',p_period_end,'part',p_part,'verdict','mismatch'));
      v_told := COALESCE((v_post->>'sent')::boolean,false);
      UPDATE smarter_private.weekly_close_checks SET flagged_at=COALESCE(flagged_at,now()), messaged_at=CASE WHEN v_told THEN now() ELSE messaged_at END, resolved_at=NULL
       WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
    END IF;
  ELSIF prev.period_end IS NOT NULL AND prev.all_match IS FALSE THEN
    UPDATE public.operational_alert_events ev
       SET status='resolved', payload=ev.payload||jsonb_build_object('resolved_at',now(),'resolution','the next Monday close check matched the books')
     WHERE ev.source='weekly-payout' AND ev.event_key=v_key AND ev.status='firing';
    IF prev.messaged_at IS NOT NULL THEN
      v_post := smarter_private.weekly_close_post(v_owner,
        'Monday Close Check: '||v_label||' Now Match The Books'||E'\n'||v_union_name||', Week Of '||smarter_private.weekly_close_week_label(p_period_end)
          ||E'\n\nChecked '||v_when||'.',
        'weekly_close_check', 'Monday Close Check: '||v_label||' Now Match', 'Everything the earlier check flagged now adds up.',
        jsonb_build_object('union_id',p_union,'period_end',p_period_end,'part',p_part,'verdict','matched'));
      v_told := COALESCE((v_post->>'sent')::boolean,false);
    END IF;
    UPDATE smarter_private.weekly_close_checks SET resolved_at=now() WHERE period_end=p_period_end AND union_id=p_union AND part=p_part;
  END IF;
  RETURN jsonb_build_object('part',p_part,'all_match',v_match,'previous_all_match',prev.all_match,'told_owner',v_told,
    'findings',jsonb_array_length(COALESCE(p_result->'findings','[]'::jsonb)));
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_record(uuid, timestamptz, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;

-- 9. THE TICK ---------------------------------------------------------------

CREATE FUNCTION smarter_private.weekly_close_tick(p_now timestamptz DEFAULT now(), p_force boolean DEFAULT false, p_send boolean DEFAULT true, p_only_recipient uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- MONDAY CLOSE CHECK AND WEEKLY SETTLEMENT SUMMARY (owner, 2026-12-03).
-- From the 4 AM Chicago Monday run until Saturday: once players are paid,
-- every payout is checked against the books; once square-ups are issued, the
-- square-up is checked; at 10 AM Monday every member club owner must have the
-- square-up in Messenger. Anything that does not add up is posted to the union
-- owner in Messenger and raised as a critical Production Alert (the next daily
-- digest picks up a new critical alert type); a failing part is re-checked
-- every run and the owner is told when it matches. On Monday, once rakeback is
-- paid and square-ups are issued (or by 10 AM), the union owner and every
-- member club owner get one settlement summary card. Moves no money, settles,
-- issues and repairs nothing.
DECLARE
  e timestamptz := public.fn_union_week_start(p_now); v_due timestamptz; v_ready3 boolean; v_ready4 boolean;
  u record; r jsonb; v_out jsonb := '[]'::jsonb; v_parts jsonb; v_del jsonb; v_sum jsonb; v_body text; v_post jsonb; rc uuid;
BEGIN
  v_due := public.fn_union_accounting_run_at(e);
  IF NOT p_force AND (p_now < v_due OR p_now >= v_due + interval '6 days') THEN
    RETURN NULL;
  END IF;
  IF p_send AND NOT pg_try_advisory_xact_lock(hashtextextended('weekly-close-check', 0)) THEN
    RETURN jsonb_build_object('skipped','already_running');
  END IF;

  FOR u IN SELECT un.id, un.owner_id, un.name FROM public.unions un
            WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id=un.id) ORDER BY un.id
  LOOP
    v_parts := '[]'::jsonb; v_sum := '[]'::jsonb;
    v_ready3 := EXISTS (SELECT 1 FROM public.union_settlement_rounds s WHERE s.union_id=u.id AND s.period_end=e AND s.round_no=3);
    v_ready4 := EXISTS (SELECT 1 FROM public.union_settlement_rounds s WHERE s.union_id=u.id AND s.period_end=e AND s.round_no=4);

    IF v_ready3 THEN
      r := smarter_private.weekly_close_check_payouts(u.id, e);
      IF (r->>'ready')::boolean THEN v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'payouts', r, p_send); END IF;
    END IF;
    IF v_ready4 THEN
      r := smarter_private.weekly_close_check_square_ups(u.id, e);
      IF (r->>'ready')::boolean THEN v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'square_ups', r, p_send); END IF;
    END IF;
    -- Monday morning: every member club owner has this week's square-up.
    IF p_now >= v_due + interval '6 hours' THEN
      v_del := smarter_private.weekly_square_up_delivery_check(u.id, e);
      r := jsonb_build_object('ready',true,'all_match',(v_del->>'all_delivered')::boolean,
        'counts',jsonb_build_object('clubs',v_del->'clubs','delivered',v_del->'delivered'),
        'findings',CASE WHEN (v_del->>'all_delivered')::boolean THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
          'check','square_up_not_delivered_by_monday_morning','scope','union','count',jsonb_array_length(v_del->'missing'),'detail',v_del->'missing',
          'summary',format('By 10 AM Monday %s of %s club owner(s) did not have this week''s square-up in Messenger%s: %s.',
            jsonb_array_length(v_del->'missing'), v_del->>'clubs', CASE WHEN v_ready4 THEN '' ELSE ' (square-ups not issued yet)' END,
            (SELECT string_agg(m->>'club_name',', ') FROM jsonb_array_elements(v_del->'missing') m)))) END);
      v_parts := v_parts || smarter_private.weekly_close_record(u.id, e, 'square_up_delivery', r, p_send);
    END IF;

    -- The weekly settlement summary, once per recipient, on Monday.
    IF v_ready3 AND (v_ready4 OR p_now >= v_due + interval '6 hours') AND (p_force OR p_now < v_due + interval '1 day') THEN
      FOR rc IN SELECT DISTINCT x FROM (SELECT u.owner_id AS x UNION SELECT cl.owner_id FROM public.union_clubs uc JOIN public.clubs cl ON cl.id=uc.club_id
                                         WHERE uc.union_id=u.id) z WHERE x IS NOT NULL AND (p_only_recipient IS NULL OR x=p_only_recipient)
      LOOP
        CONTINUE WHEN EXISTS (SELECT 1 FROM smarter_private.weekly_settlement_summaries s WHERE s.period_end=e AND s.union_id=u.id AND s.recipient_id=rc);
        v_body := smarter_private.weekly_settlement_summary_body(rc, u.id, e);
        CONTINUE WHEN v_body IS NULL;
        IF NOT p_send THEN
          v_sum := v_sum || jsonb_build_object('recipient',rc,'body',v_body);
          CONTINUE;
        END IF;
        INSERT INTO smarter_private.weekly_settlement_summaries(period_end,union_id,recipient_id,body) VALUES(e,u.id,rc,v_body)
        ON CONFLICT DO NOTHING;
        CONTINUE WHEN NOT FOUND;
        v_post := smarter_private.weekly_close_post(rc, v_body, 'weekly_settlement_summary',
          'Weekly Settlement Summary', 'Week Of '||smarter_private.weekly_close_week_label(e)||': who owes whom and what is marked paid.',
          jsonb_build_object('union_id',u.id,'period_end',e));
        UPDATE smarter_private.weekly_settlement_summaries
           SET conversation_id=(v_post->>'conversation_id')::uuid, message_id=(v_post->>'message_id')::uuid, notification_id=(v_post->>'notification_id')::uuid
         WHERE period_end=e AND union_id=u.id AND recipient_id=rc;
        v_sum := v_sum || jsonb_build_object('recipient',rc,'sent',v_post->'sent');
      END LOOP;
    END IF;
    v_out := v_out || jsonb_build_object('union_id',u.id,'players_paid',v_ready3,'square_ups_issued',v_ready4,'parts',v_parts,'summaries',v_sum);
  END LOOP;
  RETURN jsonb_build_object('ran',true,'period_end',e,'due',v_due,'observed_at',p_now,'unions',v_out);
END $function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_tick(timestamptz, boolean, boolean, uuid) FROM PUBLIC, anon, authenticated;

-- 10. PROBES: every function runs once, against the empty 1970 week ---------
-- (Monday Jan 5 1970; the run is due 10:00 UTC), so no probe reads a live
-- week, moves anything or leaves a message, alert or record behind. Each
-- probe holds on production and on a schema-only copy with no unions, clubs
-- or Messenger sender: what needs those rows is checked only where they exist.

-- @probe-for: smarter_private.weekly_close_check_payouts
-- @probe-for: smarter_private.weekly_close_check_square_ups
-- @probe-for: smarter_private.weekly_settlement_summary_body
DO $probe$
DECLARE v jsonb; t text; v_owner uuid;
BEGIN
  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id='fade0000-0000-0000-0000-000000000001'::uuid;
  v := smarter_private.weekly_close_check_payouts('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz);
  IF (v->>'ready')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'weekly_close_check_payouts probe: %', v; END IF;
  v := smarter_private.weekly_close_check_square_ups('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz);
  IF (v->>'ready')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'weekly_close_check_square_ups probe: %', v; END IF;
  v := smarter_private.weekly_square_up_delivery_check('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz);
  IF (v->>'delivered')::int <> 0
     OR (v->>'all_delivered')::boolean IS DISTINCT FROM ((v->>'clubs')::int = 0)
     OR jsonb_array_length(v->'missing') <> (v->>'clubs')::int THEN
    RAISE EXCEPTION 'weekly_square_up_delivery_check probe: %', v;
  END IF;
  t := smarter_private.weekly_settlement_summary_body('00000000-0000-0000-0000-00000000c0de'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz);
  IF t IS NOT NULL THEN RAISE EXCEPTION 'weekly_settlement_summary_body probe: a stranger got a summary'; END IF;
  IF v_owner IS NOT NULL THEN
    t := smarter_private.weekly_settlement_summary_body(v_owner, 'fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz);
    IF t IS NULL OR position('Weekly Settlement Summary' in t) = 0 THEN RAISE EXCEPTION 'weekly_settlement_summary_body probe: %', t; END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.mark_overdue_credit_bills
DO $probe$
DECLARE v jsonb;
BEGIN
  -- Nothing was due before 1970.
  v := smarter_private.mark_overdue_credit_bills('1970-01-01 00:00+00'::timestamptz);
  IF (v->>'bills_marked')::int <> 0 OR (v->>'documents_marked')::int <> 0 THEN
    RAISE EXCEPTION 'mark_overdue_credit_bills probe: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.weekly_close_post
-- @probe-for: smarter_private.weekly_close_record
-- @probe-for: smarter_private.weekly_close_tick
DO $probe$
DECLARE v jsonb; r jsonb; v_owner uuid; v_live boolean; v_clubs boolean;
BEGIN
  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id='fade0000-0000-0000-0000-000000000001'::uuid;
  v_live := v_owner IS NOT NULL AND EXISTS (SELECT 1 FROM public.invoice_reminder_settings s WHERE s.system_sender_id IS NOT NULL);
  v_clubs := EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id='fade0000-0000-0000-0000-000000000001'::uuid);
  v := smarter_private.weekly_close_post(v_owner, 'probe', 'weekly_close_check', 'Probe', 'Probe', '{}'::jsonb);
  IF v_live AND ((v->>'sent')::boolean IS NOT TRUE OR (v->>'notification_id') IS NULL) THEN RAISE EXCEPTION 'weekly_close_post probe: %', v; END IF;
  IF NOT v_live AND (v->>'sent')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'weekly_close_post probe: sent with no recipient or sender: %', v; END IF;
  r := jsonb_build_object('ready',true,'all_match',false,'counts','{}'::jsonb,'findings',jsonb_build_array(
         jsonb_build_object('check','probe','scope','union','count',1,'summary','Probe finding.')));
  v := smarter_private.weekly_close_record('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz, 'payouts', r, false);
  IF (v->>'all_match')::boolean IS NOT FALSE
     OR EXISTS (SELECT 1 FROM smarter_private.weekly_close_checks w WHERE w.period_end='1970-01-05 08:00+00') THEN
    RAISE EXCEPTION 'weekly_close_record preview probe: %', v;
  END IF;
  v := smarter_private.weekly_close_record('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz, 'payouts', r, true);
  IF (v->>'told_owner')::boolean IS DISTINCT FROM v_live
     OR NOT EXISTS (SELECT 1 FROM smarter_private.weekly_close_checks w WHERE w.period_end='1970-01-05 08:00+00' AND w.part='payouts' AND NOT w.all_match) THEN
    RAISE EXCEPTION 'weekly_close_record mismatch probe: %', v;
  END IF;
  IF v_live AND NOT EXISTS (SELECT 1 FROM public.operational_alert_events ev WHERE ev.source='weekly-payout'
                  AND ev.event_key='close-check:1970-01-05T08:00Z:fade0000-0000-0000-0000-000000000001:payouts' AND ev.status='firing') THEN
    RAISE EXCEPTION 'weekly_close_record probe: no firing alert';
  END IF;
  v := smarter_private.weekly_close_record('fade0000-0000-0000-0000-000000000001'::uuid, '1970-01-05 08:00+00'::timestamptz, 'payouts',
         jsonb_build_object('ready',true,'all_match',true,'counts','{}'::jsonb,'findings','[]'::jsonb), true);
  IF (v->>'told_owner')::boolean IS DISTINCT FROM v_live
     OR EXISTS (SELECT 1 FROM public.operational_alert_events ev WHERE ev.source='weekly-payout'
                  AND ev.event_key='close-check:1970-01-05T08:00Z:fade0000-0000-0000-0000-000000000001:payouts' AND ev.status='firing')
     OR NOT EXISTS (SELECT 1 FROM smarter_private.weekly_close_checks w WHERE w.period_end='1970-01-05 08:00+00' AND w.part='payouts'
                     AND w.all_match AND w.resolved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'weekly_close_record match probe: %', v;
  END IF;
  IF smarter_private.weekly_close_tick('1970-01-05 09:00+00'::timestamptz) IS NOT NULL THEN
    RAISE EXCEPTION 'weekly_close_tick probe: an unforced tick ran before the Monday run';
  END IF;
  v := smarter_private.weekly_close_tick('1970-01-05 17:00+00'::timestamptz, true, true);
  IF (v->>'ran')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'weekly_close_tick probe: %', v; END IF;
  IF v_clubs AND NOT EXISTS (SELECT 1 FROM smarter_private.weekly_close_checks w WHERE w.period_end='1970-01-05 08:00+00'
                  AND w.union_id='fade0000-0000-0000-0000-000000000001'::uuid AND w.part='square_up_delivery' AND NOT w.all_match) THEN
    RAISE EXCEPTION 'weekly_close_tick probe: the missing square-up was not flagged';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 11. THE SCHEDULE -----------------------------------------------------------
-- 7 and 37 past every hour: past-due credit bills are marked overdue, and
-- from the 4 AM Chicago Monday run through Saturday the close check runs.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'weekly-close-check';
SELECT cron.schedule('weekly-close-check', '7,37 * * * *',
  $$SELECT set_config('statement_timeout','300s',false); SELECT smarter_private.mark_overdue_credit_bills(); SELECT smarter_private.weekly_close_tick();$$);

-- 12. VERIFY ----------------------------------------------------------------

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-close-check' AND active AND schedule = '7,37 * * * *'
                  AND command LIKE '%smarter_private.weekly_close_tick()%' AND command LIKE '%smarter_private.mark_overdue_credit_bills()%') THEN
    RAISE EXCEPTION 'weekly-close-check cron job missing';
  END IF;
  -- Transfer Recorded receipts stay history only (owner rule): written as
  -- read ledger copies, skipped by the push mirror, hidden from every reader.
  IF position('accounting_invoice_detail' in pg_get_functiondef('public.fn_deliver_accounting_invoice(uuid)'::regprocedure)) = 0
     OR position('accounting_archived_detail' in pg_get_functiondef('public.fn_mirror_notification_to_push_outbox()'::regprocedure)) = 0
     OR position('accounting_invoice_detail' in pg_get_functiondef('public.fn_messenger_notification_visible_to(uuid,uuid)'::regprocedure)) = 0
     OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid='public.notifications'::regclass
                     AND p.polname='messenger_private_notification_content' AND NOT p.polpermissive) THEN
    RAISE EXCEPTION 'Transfer Recorded receipts are no longer kept out of push and the bell';
  END IF;
END $verify$;

COMMIT;
