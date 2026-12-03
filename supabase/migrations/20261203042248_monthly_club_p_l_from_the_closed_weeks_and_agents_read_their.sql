-- 20261203042248_monthly_club_p_l_from_the_closed_weeks_and_agents_read_their.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monthly-club-pnl' AND active AND schedule = '15 * 1-7 * *' AND command LIKE '%smarter_private.deliver_monthly_club_pnl()%')
-- @live-proof: has_function_privilege('authenticated', 'public.fn_club_monthly_pnl(uuid,integer)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_my_agent_statements(uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_my_agent_statements(uuid,integer)', 'EXECUTE')
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.deliver_monthly_club_pnl(timestamptz)', 'EXECUTE')
-- periodic-work: the monthly statement is the product. Dan asked for a one-page P&L that every club owner gets on the 1st, and only a clock can say "the 1st". Each club gets exactly one statement per month (primary key club, month). The hourly runs on days 1 to 7 only wait for the month's last weekly close to be certified, because the statement is a sum of certified weekly closes and refuses to estimate; nothing is repaired, re-sent, back-filled or adjusted, and no money moves.
--
-- WHAT DAN ASKED FOR (2026-12-03):
--
--   1. MONTHLY CLUB P&L. A one-page summary every club owner gets on the 1st
--      of each month, in Club Arena Messenger, with a view in the club
--      dashboard: rake, rakeback, union fees and net for the past month, for
--      Midway Union clubs and standalone clubs alike.
--   2. AGENT SELF-SERVE. Agents look up their own balance and weekly
--      statements any time without asking a club owner. Agents are prepaid and
--      have no credit line, so the view shows balance, commission or rakeback
--      earned and statement history, never a credit line.
--
-- WHERE THE MONTHLY FIGURES COME FROM. Nothing is recomputed from hands. The
-- month is the sum of the certified weekly closes the club already received:
--
--   Rake          = sum of rake_earned on the club's club_weekly_accounting
--                   statements (union scope and club scope alike).
--   Union Fees    = the union's share of rake (rake_earned - rake_received on
--                   the union-scope statement, the square-up's union_fee_kept)
--                   plus the ECO the union billed on union_weekly_squareup,
--                   less any union_weekly_credit_note against it.
--                   A standalone club has none.
--   Rakeback      = total_paid_by_club on the weekly statement, plus the
--                   rakeback the club funded through its owner routing wallet
--                   (chip_ledger club_bank_send, club_treasury -> agent_wallet,
--                   cascade rakeback-funding-v1, route owner_wallet). Since the
--                   week ending Nov 16 Felt and Deep Stack pay player rakeback
--                   that way and total_paid_by_club leaves it out; it is still
--                   the club's money paid as rakeback.
--   Net           = Rake - Union Fees - Rakeback.
--
-- WHICH WEEKS BELONG TO A MONTH. A week belongs to the month of its last
-- accounting day (Pacific, as fn_ca_accounting_day keeps the books). November
-- 2026 is the five weeks ending Nov 2, 9, 16, 23 and 30: play from Oct 26
-- through Nov 29. Every week of a month therefore closes on or before the 1st,
-- and the statement names the dates it covers.
--
-- WHEN IT IS SENT. On the 1st (Chicago), from 6 AM, once every week of the
-- month is closed for that club: a week is closed when its weekly club
-- statement exists (and, for a union-scope statement, its square-up), or when
-- the club posted no fee that week. A club with no weekly statement in the
-- month gets nothing; certification fixtures and union hubs get nothing.
-- Recipients are the club's people of record for accounting
-- (fn_accounting_invoice_party_users: owner, co-owners, admins), in the same
-- private club accounting conversation the weekly club statements use.
--
-- What it deliberately does not do: estimate an open week, move money, touch
-- the weekly close, or resend. A month already sent is never sent again.
--
-- AGENT SELF-SERVE reads smarter_private.weekly_agent_statements, the exact
-- weekly agent statements already delivered to Messenger, for auth.uid() only,
-- and the agent's own wallet balance from public.agents. No new figures.
--
-- Roster: one new pg_cron job, monthly-club-pnl. The pinned roster
-- (docs/attestation/cron-roster.tsv) is regenerated from production by Cron
-- Health, as for every job scheduled since its observed_at.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS smarter_private.monthly_club_pnl_statements (
  club_id uuid NOT NULL,
  month date NOT NULL CHECK (month = date_trunc('month', month)::date),
  statement jsonb NOT NULL,
  body text NOT NULL,
  recipients integer NOT NULL CHECK (recipients > 0),
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, month)
);

CREATE TABLE IF NOT EXISTS smarter_private.monthly_club_pnl_deliveries (
  club_id uuid NOT NULL,
  month date NOT NULL,
  recipient_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  notification_id uuid,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, month, recipient_id),
  FOREIGN KEY (club_id, month) REFERENCES smarter_private.monthly_club_pnl_statements(club_id, month)
);

REVOKE ALL ON smarter_private.monthly_club_pnl_statements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON smarter_private.monthly_club_pnl_deliveries FROM PUBLIC, anon, authenticated;

-- The month's figures for one club, from its certified weekly closes.
CREATE OR REPLACE FUNCTION smarter_private.monthly_club_pnl(p_club uuid, p_month date, p_now timestamptz DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 now_ts timestamptz := coalesce(p_now, clock_timestamp());
 m date;
 result jsonb;
BEGIN
 IF p_club IS NULL OR p_month IS NULL THEN
   RAISE EXCEPTION 'monthly_pnl_club_and_month_required' USING ERRCODE = '22023';
 END IF;
 m := date_trunc('month', p_month)::date;
 WITH mondays AS (
   SELECT d::date AS mon FROM generate_series(m + 1, (m + interval '1 month')::date, interval '1 day') d
   WHERE extract(isodow FROM d) = 1
 ), wk AS (
   -- Monday 00:00 Pacific closes the week that ran Monday through Sunday.
   SELECT mon, (mon::timestamp AT TIME ZONE 'America/Los_Angeles') AS period_end FROM mondays
 ), docs AS (
   SELECT wk.mon, s.invoice_type, s.breakdown b, s.net_amount, s.from_entity_type fe
   FROM wk JOIN public.settlement_invoices s ON s.club_id = p_club
    AND s.invoice_type IN ('club_weekly_accounting', 'union_weekly_squareup', 'union_weekly_credit_note')
    AND (s.breakdown->>'period_end')::timestamptz = wk.period_end
    AND s.club_id IS DISTINCT FROM nullif(s.breakdown->>'union_id', '')::uuid
 ), per_week AS (
   SELECT wk.mon, wk.period_end,
     coalesce(sum(round((d.b->>'rake_earned')::numeric, 2)) FILTER (WHERE d.invoice_type = 'club_weekly_accounting'), 0) AS rake,
     coalesce(sum(round((d.b->>'rake_earned')::numeric, 2) - (d.b->>'rake_received')::numeric)
       FILTER (WHERE d.invoice_type = 'club_weekly_accounting' AND d.b->>'scope_kind' = 'union'), 0) AS union_share,
     coalesce(sum(CASE d.fe WHEN 'club' THEN d.net_amount ELSE -d.net_amount END)
       FILTER (WHERE d.invoice_type = 'union_weekly_squareup'), 0)
     - coalesce(sum(CASE d.fe WHEN 'union' THEN d.net_amount ELSE -d.net_amount END)
       FILTER (WHERE d.invoice_type = 'union_weekly_credit_note'), 0) AS eco,
     coalesce(sum((d.b->>'total_paid_by_club')::numeric) FILTER (WHERE d.invoice_type = 'club_weekly_accounting'), 0) AS paid_by_club,
     count(d.invoice_type) FILTER (WHERE d.invoice_type = 'club_weekly_accounting') AS statements,
     coalesce(bool_or(d.invoice_type = 'club_weekly_accounting' AND d.b->>'scope_kind' = 'union'), false) AS union_scope,
     coalesce(bool_or(d.invoice_type = 'union_weekly_squareup'), false) AS squared_up
   FROM wk LEFT JOIN docs d ON d.mon = wk.mon
   GROUP BY wk.mon, wk.period_end
 ), funded AS (
   -- One pass over the club's treasury sends for the whole month's window,
   -- grouped by the week each send funded (the treasury index answers it).
   SELECT f.period_end, sum(f.amount) AS owner_funded
   FROM (
     SELECT l.amount, CASE WHEN l.metadata->>'cascade' = 'rakeback-funding-v1'
       THEN (l.metadata->>'period_end')::timestamptz END AS period_end
     FROM public.chip_ledger l
     WHERE l.from_type = 'club_treasury' AND l.from_entity_id = p_club AND l.club_id = p_club
       AND l.created_at >= (SELECT min(w.period_end) FROM wk w) - interval '7 days'
       AND l.created_at < (SELECT max(w.period_end) FROM wk w) + interval '28 days'
       AND l.category = 'club_bank_send' AND l.status = 'posted' AND l.to_type = 'agent_wallet'
       AND l.metadata->>'cascade' = 'rakeback-funding-v1' AND l.metadata->>'route' = 'owner_wallet'
   ) f
   GROUP BY f.period_end
 ), weeks AS (
   SELECT p.*, CASE WHEN p.statements > 0 THEN coalesce(f.owner_funded, 0) ELSE 0 END AS owner_funded,
     p.period_end <= now_ts AS ended,
     p.statements > 0 AND (NOT p.union_scope OR p.squared_up) AS certified,
     -- No statement is still a closed week when the club posted no fee in it.
     p.statements = 0 AND p.period_end <= now_ts AND NOT EXISTS (
       SELECT FROM public.ca_club_acct_fact x WHERE x.club_id = p_club
         AND x.acct_day >= p.mon - 7 AND x.acct_day < p.mon AND x.fee <> 0) AS quiet
   FROM per_week p LEFT JOIN funded f ON f.period_end = p.period_end
 )
 SELECT jsonb_build_object(
   'kind', 'monthly_club_pnl',
   'club_id', p_club,
   'club_name', (SELECT c.name FROM public.clubs c WHERE c.id = p_club),
   'month', m,
   'month_label', to_char(m, 'FMMonth YYYY'),
   'play_from', min(w.mon) - 7,
   'play_through', max(w.mon) - 1,
   'standalone', NOT coalesce(bool_or(w.union_scope), false),
   'has_statements', coalesce(sum(w.statements), 0) > 0,
   'closed', coalesce(bool_and(w.certified OR w.quiet), false),
   'rake', sum(w.rake),
   'union_share', sum(w.union_share),
   'eco', sum(w.eco),
   'union_fees', sum(w.union_share + w.eco),
   'paid_by_club', sum(w.paid_by_club),
   'owner_funded_rakeback', sum(w.owner_funded),
   'rakeback', sum(w.paid_by_club + w.owner_funded),
   'net', sum(w.rake - w.union_share - w.eco - w.paid_by_club - w.owner_funded),
   'weeks', jsonb_agg(jsonb_build_object(
      'period_end', w.period_end, 'play_from', w.mon - 7, 'play_through', w.mon - 1,
      'status', CASE WHEN w.certified THEN 'closed' WHEN w.quiet THEN 'no_play' WHEN w.ended THEN 'awaiting_close' ELSE 'in_progress' END,
      'rake', w.rake, 'union_fees', w.union_share + w.eco, 'union_share', w.union_share, 'eco', w.eco,
      'rakeback', w.paid_by_club + w.owner_funded, 'owner_funded_rakeback', w.owner_funded,
      'net', w.rake - w.union_share - w.eco - w.paid_by_club - w.owner_funded) ORDER BY w.mon)
 ) INTO result FROM weeks w;
 RETURN result;
END $function$;

-- The one-page Messenger text for a computed month.
CREATE OR REPLACE FUNCTION smarter_private.monthly_club_pnl_body(p jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT 'Monthly Club P&L · ' || (p->>'club_name') || chr(10)
  || (p->>'month_label') || ': play from ' || to_char((p->>'play_from')::date, 'Mon DD') || ' through '
  || to_char((p->>'play_through')::date, 'Mon DD, YYYY') || ' (Pacific), the weeks that closed in the month' || chr(10) || chr(10)
  || 'Rake: ' || smarter_private.union_statement_figure((p->>'rake')::numeric) || chr(10)
  || 'Rakeback Paid: ' || smarter_private.union_statement_figure((p->>'rakeback')::numeric) || chr(10)
  || CASE WHEN (p->>'standalone')::boolean THEN 'Union Fees: 0.00 (Standalone Club)'
     ELSE 'Union Fees: ' || smarter_private.union_statement_figure((p->>'union_fees')::numeric)
       || ' (Union Share Of Rake ' || smarter_private.union_statement_figure((p->>'union_share')::numeric)
       || ', ECO ' || smarter_private.union_statement_figure((p->>'eco')::numeric) || ')' END || chr(10)
  || 'Net: ' || smarter_private.union_statement_figure((p->>'net')::numeric) || chr(10) || chr(10)
  || 'By Week' || chr(10)
  || (SELECT string_agg(to_char((w->>'play_from')::date, 'Mon DD') || ' to ' || to_char((w->>'play_through')::date, 'Mon DD')
       || ' | Rake ' || smarter_private.union_statement_figure((w->>'rake')::numeric)
       || ' | Rakeback ' || smarter_private.union_statement_figure((w->>'rakeback')::numeric)
       || ' | Union Fees ' || smarter_private.union_statement_figure((w->>'union_fees')::numeric)
       || ' | Net ' || smarter_private.union_statement_figure((w->>'net')::numeric), chr(10) ORDER BY w->>'period_end')
      FROM jsonb_array_elements(p->'weeks') w)
  || chr(10) || chr(10)
  || 'Amounts in chips, summed from your certified weekly club statements. Rakeback includes rakeback the club funded through the owner wallet.'
$function$;

-- Sends last month's statement to every club whose weeks have all closed.
CREATE OR REPLACE FUNCTION smarter_private.deliver_monthly_club_pnl(p_now timestamptz DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '5s'
AS $function$
#variable_conflict use_variable
DECLARE
 now_ts timestamptz := coalesce(p_now, clock_timestamp());
 local_now timestamp := now_ts AT TIME ZONE 'America/Chicago';
 m date := (date_trunc('month', now_ts AT TIME ZONE 'America/Chicago') - interval '1 month')::date;
 club record; pnl jsonb; body text; users uuid[]; person uuid; sender uuid; page_id uuid;
 conv uuid; msg uuid; note uuid; sent integer := 0; waiting jsonb := '[]'; failed jsonb := '[]';
BEGIN
 IF extract(day FROM local_now) > 7 OR (extract(day FROM local_now) = 1 AND extract(hour FROM local_now) < 6) THEN
   RETURN jsonb_build_object('month', m, 'skipped', 'outside_delivery_window');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('monthly-club-pnl:' || m::text, 0));
 FOR club IN
   SELECT DISTINCT s.club_id AS id
   FROM public.settlement_invoices s
   WHERE s.invoice_type = 'club_weekly_accounting'
     AND (s.breakdown->>'period_end')::timestamptz > (m::timestamp AT TIME ZONE 'America/Los_Angeles')
     AND (s.breakdown->>'period_end')::timestamptz <= (((m + interval '1 month')::date + 1)::timestamp AT TIME ZONE 'America/Los_Angeles')
     AND NOT EXISTS (SELECT FROM public.unions u WHERE u.id = s.club_id)
     AND NOT EXISTS (SELECT FROM smarter_private.monthly_club_pnl_statements x WHERE x.club_id = s.club_id AND x.month = m)
   ORDER BY 1
 LOOP
   CONTINUE WHEN smarter_private.fn_accounting_party_is_certification_only('club', club.id);
   SELECT array_agg(u.user_id ORDER BY u.user_id) INTO users FROM public.fn_accounting_invoice_party_users('club', club.id) u;
   CONTINUE WHEN coalesce(cardinality(users), 0) = 0;
   pnl := smarter_private.monthly_club_pnl(club.id, m, now_ts);
   CONTINUE WHEN NOT (pnl->>'has_statements')::boolean;
   IF NOT (pnl->>'closed')::boolean THEN
     waiting := waiting || jsonb_build_array(club.id);
     CONTINUE;
   END IF;
   BEGIN
     SELECT c.owner_id INTO sender FROM public.clubs c WHERE c.id = club.id;
     IF sender IS NULL OR NOT sender = ANY(users) THEN RAISE EXCEPTION 'monthly_pnl_sender_missing'; END IF;
     SELECT p.id INTO page_id FROM public.social_pages p
       WHERE p.linked_entity_type = 'club' AND p.linked_entity_id = club.id::text ORDER BY p.id LIMIT 1;
     body := smarter_private.monthly_club_pnl_body(pnl);
     INSERT INTO smarter_private.monthly_club_pnl_statements(club_id, month, statement, body, recipients)
       VALUES (club.id, m, pnl, body, cardinality(users));
     FOREACH person IN ARRAY users LOOP
       conv := smarter_private.private_accounting_conversation(club.id, 'club', club.id, sender, person, pnl->>'club_name', page_id);
       INSERT INTO public.social_messages(conversation_id, sender_id, content, message_type, media_metadata)
         VALUES (conv, sender, body, 'text', jsonb_build_object('kind', 'monthly_club_pnl', 'club_id', club.id,
           'month', m, 'recipient_id', person))
         RETURNING id INTO msg;
       UPDATE public.social_conversations SET last_message_at = now(), last_message_preview = left(body, 100), updated_at = now()
         WHERE id = conv;
       INSERT INTO public.notifications(user_id, type, title, message, data, read, action_url, metadata)
         VALUES (person, 'club_monthly_pnl', 'Monthly Club P&L · ' || (pnl->>'month_label'),
           (pnl->>'club_name') || ' Net: ' || smarter_private.union_statement_figure((pnl->>'net')::numeric) || ' Chips',
           jsonb_build_object('kind', 'monthly_club_pnl', 'club_id', club.id, 'month', m, 'conversation_id', conv),
           false, '/hub/messenger?conversation=' || conv::text,
           jsonb_build_object('kind', 'monthly_club_pnl', 'club_id', club.id, 'month', m))
         RETURNING id INTO note;
       INSERT INTO smarter_private.monthly_club_pnl_deliveries(club_id, month, recipient_id, conversation_id, message_id, notification_id)
         VALUES (club.id, m, person, conv, msg, note);
     END LOOP;
     sent := sent + 1;
   EXCEPTION WHEN OTHERS THEN
     -- One club's refusal (a restricted sender, a changed conversation
     -- audience) never holds back another club. Nothing of it was kept.
     failed := failed || jsonb_build_array(jsonb_build_object('club_id', club.id, 'error', SQLERRM));
     RAISE WARNING 'monthly club P&L for % not sent: %', club.id, SQLERRM;
   END;
 END LOOP;
 RETURN jsonb_build_object('month', m, 'sent', sent, 'waiting_for_close', waiting, 'failed', failed);
END $function$;

REVOKE ALL ON FUNCTION smarter_private.monthly_club_pnl(uuid, date, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.monthly_club_pnl_body(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deliver_monthly_club_pnl(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.deliver_monthly_club_pnl(timestamptz) TO service_role;

-- The club dashboard view: the last months for one club, as sent, or as they
-- stand from the weeks closed so far. Owners, co-owners and admins only.
CREATE OR REPLACE FUNCTION public.fn_club_monthly_pnl(p_club_id uuid, p_months integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 me uuid := auth.uid();
 this_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'America/Chicago')::date;
 months jsonb := '[]';
 i integer;
 m date;
 sent smarter_private.monthly_club_pnl_statements%ROWTYPE;
 pnl jsonb;
BEGIN
 IF me IS NULL THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
 IF p_club_id IS NULL OR p_months IS NULL OR p_months < 1 OR p_months > 12 THEN
   RAISE EXCEPTION 'Invalid monthly P&L request' USING ERRCODE = '22023';
 END IF;
 IF NOT EXISTS (SELECT FROM public.fn_accounting_invoice_party_users('club', p_club_id) u WHERE u.user_id = me) THEN
   RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
 END IF;
 FOR i IN 0 .. p_months - 1 LOOP
   m := (this_month - make_interval(months => i))::date;
   SELECT * INTO sent FROM smarter_private.monthly_club_pnl_statements s WHERE s.club_id = p_club_id AND s.month = m;
   IF FOUND THEN
     pnl := sent.statement || jsonb_build_object('delivered_at', sent.delivered_at, 'state', 'sent');
   ELSE
     pnl := smarter_private.monthly_club_pnl(p_club_id, m);
     CONTINUE WHEN NOT (pnl->>'has_statements')::boolean AND m < this_month;
     pnl := pnl || jsonb_build_object('state', CASE WHEN m = this_month THEN 'in_progress'
       WHEN (pnl->>'closed')::boolean THEN 'closed' ELSE 'awaiting_close' END);
   END IF;
   months := months || jsonb_build_array(pnl);
 END LOOP;
 RETURN jsonb_build_object('success', true, 'club_id', p_club_id, 'months', months);
END $function$;

REVOKE ALL ON FUNCTION public.fn_club_monthly_pnl(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_monthly_pnl(uuid, integer) TO authenticated, service_role;

-- Agent self-serve: the caller's own wallet balance and the weekly agent
-- statements already delivered to them. Never anyone else's.
CREATE OR REPLACE FUNCTION public.fn_my_agent_statements(p_club_id uuid DEFAULT NULL, p_limit integer DEFAULT 26)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 me uuid := auth.uid();
 balances jsonb;
 statements jsonb;
BEGIN
 IF me IS NULL THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501'; END IF;
 IF p_limit IS NULL OR p_limit < 1 OR p_limit > 104 THEN
   RAISE EXCEPTION 'Invalid statement page' USING ERRCODE = '22023';
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
     'club_id', a.club_id, 'club_name', c.name, 'role', a.role, 'status', a.status,
     'agent_wallet_balance', a.agent_wallet_balance) ORDER BY c.name, a.club_id), '[]')
   INTO balances
   FROM public.agents a JOIN public.clubs c ON c.id = a.club_id
   WHERE a.user_id = me AND (p_club_id IS NULL OR a.club_id = p_club_id);
 WITH mine AS (
   SELECT s.*, c.name AS club_name,
     (SELECT p FROM jsonb_array_elements(s.statement->'people') p WHERE p->>'user_id' = me::text LIMIT 1) AS own
   FROM smarter_private.weekly_agent_statements s JOIN public.clubs c ON c.id = s.club_id
   WHERE s.agent_user_id = me AND (p_club_id IS NULL OR s.club_id = p_club_id)
   ORDER BY s.period_end DESC, c.name
   LIMIT p_limit
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
     'club_id', x.club_id, 'club_name', x.club_name,
     'period_start', x.period_start, 'period_end', x.period_end,
     'message_id', x.message_id, 'conversation_id', m.conversation_id, 'delivered_at', m.created_at,
     'commission_earned', coalesce((x.own->>'agent_commission')::numeric, 0),
     'rakeback_earned', coalesce((x.own->>'agent_gross')::numeric, 0),
     'sent_to_players', coalesce((x.own->>'sent_to_players')::numeric, 0),
     'sent_to_agents', coalesce((x.own->>'sent_to_agents')::numeric, 0),
     'kept', coalesce((x.own->>'agent_net')::numeric, 0),
     'own_play_commission', coalesce((x.own->>'own_play_commission')::numeric, 0),
     'downline_commission', coalesce((x.own->>'downline_commission')::numeric, 0),
     'totals', x.statement->'totals',
     'people', x.statement->'people') ORDER BY x.period_end DESC, x.club_name), '[]')
   INTO statements
   FROM mine x LEFT JOIN public.social_messages m ON m.id = x.message_id;
 RETURN jsonb_build_object('success', true, 'balances', balances, 'statements', statements);
END $function$;

REVOKE ALL ON FUNCTION public.fn_my_agent_statements(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_my_agent_statements(uuid, integer) TO authenticated, service_role;

-- Each new definer body runs once here, inside a subtransaction that is always
-- undone (scripts/ci/templates/function-probe.sql). Any error but the sentinel
-- rolls the whole migration back. Real clubs and agents are read where they
-- exist, so the probes reach the money queries, not just the guards.

-- @probe-for: smarter_private.monthly_club_pnl
DO $probe$
DECLARE v_club uuid;
BEGIN
  SELECT s.club_id INTO v_club FROM public.settlement_invoices s
    WHERE s.invoice_type = 'club_weekly_accounting' ORDER BY s.breakdown->>'period_end' DESC LIMIT 1;
  PERFORM smarter_private.monthly_club_pnl(coalesce(v_club, gen_random_uuid()),
    (date_trunc('month', clock_timestamp() AT TIME ZONE 'America/Chicago') - interval '1 month')::date, clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- A month with no closed weeks: the delivery window, lock and club scan run;
-- nothing is sent (and it would be undone with the probe in any case).
-- @probe-for: smarter_private.deliver_monthly_club_pnl
DO $probe$
DECLARE v jsonb;
BEGIN
  v := smarter_private.deliver_monthly_club_pnl('2000-01-03 13:00:00+00'::timestamptz);
  IF (v->>'sent')::integer IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'monthly P&L probe expected nothing to send for December 1999, got %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_monthly_pnl
DO $probe$
DECLARE v_club uuid; v_owner uuid;
BEGIN
  SELECT c.id, c.owner_id INTO v_club, v_owner FROM public.clubs c
    WHERE c.owner_id IS NOT NULL
      AND EXISTS (SELECT FROM public.settlement_invoices s
                  WHERE s.club_id = c.id AND s.invoice_type = 'club_weekly_accounting')
    ORDER BY c.id LIMIT 1;
  IF v_club IS NOT NULL
     AND EXISTS (SELECT FROM public.fn_accounting_invoice_party_users('club', v_club) u WHERE u.user_id = v_owner) THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM public.fn_club_monthly_pnl(v_club, 2);
  ELSE
    -- No accounting club to read as its owner: the refusal path still has to run.
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
    BEGIN
      PERFORM public.fn_club_monthly_pnl(gen_random_uuid(), 6);
      RAISE EXCEPTION 'fn_club_monthly_pnl served an outsider';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_agent_statements
DO $probe$
DECLARE v_agent uuid; v jsonb;
BEGIN
  SELECT s.agent_user_id INTO v_agent FROM smarter_private.weekly_agent_statements s
    ORDER BY s.period_end DESC LIMIT 1;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', coalesce(v_agent, gen_random_uuid()), 'role', 'authenticated')::text, true);
  v := public.fn_my_agent_statements(NULL, 26);
  IF NOT (v->>'success')::boolean THEN RAISE EXCEPTION 'fn_my_agent_statements did not answer: %', v; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'monthly-club-pnl';
SELECT cron.schedule('monthly-club-pnl', '15 * 1-7 * *', $cron$SELECT smarter_private.deliver_monthly_club_pnl()$cron$);

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monthly-club-pnl' AND active AND schedule = '15 * 1-7 * *') THEN
    RAISE EXCEPTION 'monthly-club-pnl was not scheduled';
  END IF;
END $verify$;

COMMIT;
