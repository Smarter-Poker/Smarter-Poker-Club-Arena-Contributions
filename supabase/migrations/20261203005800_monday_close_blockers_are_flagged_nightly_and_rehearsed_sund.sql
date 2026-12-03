-- 20261203005800_monday_close_blockers_are_flagged_nightly_and_rehearsed_sund.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: position('MONDAY CLOSE BLOCKERS ARE FOUND DAYS EARLY' in pg_get_functiondef('smarter_private.weekly_close_blocker_watch(boolean,boolean,timestamptz)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-close-blocker-watch' AND active AND schedule = '0 3,4 * * *' AND command LIKE '%smarter_private.weekly_close_blocker_watch()%')
-- periodic-work: a detector that raises a Production Alert; it moves no money, closes no books, retries nothing and repairs nothing. The Monday close keeps every one of its own fail-closed gates. The schedule is the product: a person has to hear about a hand the close will refuse on the night before, not at 4 AM Monday, and only a clock can deliver "the night before".
--
-- WHAT WENT WRONG, READ FROM PRODUCTION ON 2026-12-02:
--
-- The union square-up is already issued by the weekly close with no hand on
-- it (jobs 564 and 272, fn_process_weekly_accounting_scope ->
-- fn_union_settlement_cascade). It was late every week for a month because
-- the close found its blockers only when it ran, at 4 AM Monday, and then
-- retried every few minutes until someone cleared them:
--
--   week ending Nov 9   square-ups issued Wed 3:05 AM Chicago
--   week ending Nov 16  Mon 8:47 PM, after 108 attempts
--   week ending Nov 23  Mon 8:04 PM, after 396 attempts: union_pnl_basis_uncertified
--                       (987 cash outcomes with no original game scope), then
--                       club_weekly_statement_requires_reconciliation for one club
--   week ending Nov 30  Tue 7:25 PM, after 409 attempts: one cash hand
--                       (#61255040, played Nov 28) with no accepted P&L proof
--
-- Every one of those blockers existed days before the close and could be
-- read cheaply. None was read until the money path tripped over it.
--
-- WHAT THIS ADDS (read-only: it moves no money, writes no ledger, settles,
-- certifies, issues and resolves nothing in the books; its only writes are
-- operational alerts):
--
-- MONDAY CLOSE BLOCKERS ARE FOUND DAYS EARLY. smarter_private.weekly_close_blocker_watch()
-- runs at 10 PM Chicago every night (cron fires at 03:00 and 04:00 UTC and the
-- function keeps the one that is 22:00 in Chicago, so daylight saving moves
-- nothing). It reads the week in progress, up to 15 minutes ago, with the same
-- predicates the close will use, through their existing indexes:
--
--   1. hands_without_pnl_proof: per union, the cash hands the P&L evidence will
--      refuse (fn_union_pnl_week_shaped_hands rows that
--      fn_union_pnl_cash_outcome_accepted does not accept). Up to ten are named
--      with their table and hand number and with what
--      fn_union_pnl_prove_posthand_escrow says of each now, so whoever picks it
--      up knows at once whether the hand only needs its certificate. The
--      certificate itself stays a deliberate act: it takes the proof's expected
--      digests, and nothing here supplies them.
--   2. hands_without_game_scope, money_flows_without_game_scope and
--      receipts_without_transaction: the evidence report's own scope and
--      transaction-identity counts, verbatim.
--   3. payout_plan_refused / earlier_week_still_open: the Monday plan itself,
--      smarter_private.weekly_payout_scope_plan(period_end, 4 AM Monday), the
--      function job 527 and the payout rounds use. A refusal (its authority
--      digest changed, a calendar it cannot prove) or an older week still open
--      would stop Monday.
--   4. rakeback_settler_behind and cash_sources_blocked: the two things
--      smarter_private.weekly_closed_week_cash_settled waits on, read for the
--      week so far.
--
-- SUNDAY NIGHT IS THE DRESS REHEARSAL. At 10 PM Sunday Chicago, four hours
-- before the books close, the same run also proves every club statement the
-- close will prove (fn_accounting_tournament_week_quality per club, the exact
-- call the cascade makes before it issues anything), about a minute a club,
-- once a week, and raises what it finds as critical instead of warning.
--
-- What it deliberately does not call: fn_union_pnl_close_quality and
-- fn_union_pnl_evidence_report. They write close partials and inventory cache
-- rows keyed by the window they are asked about, and they are the heaviest
-- read in the close; an open week is not theirs to certify. The per-player
-- payout plans are prepared by the prep shards only after the week closes, so
-- the existing 3:30 AM readiness check (job 527) keeps owning that half.
--
-- WHERE IT SAYS SO. Each finding is one operational alert, source
-- 'weekly-payout' (the lane job 527's not-ready alert already uses, same
-- target task), alertname MondayCloseBlockerFoundEarly, keyed per week, check
-- and scope, so a blocker is one alert however many nights it is seen. A
-- finding that is gone is resolved by the next run; a week that has closed has
-- its leftovers resolved, because the close's own alerts take over from there.
-- 'weekly-payout' is not a source fn_ca_owner_page_kind pages anyone for. Each
-- run leaves one informational receipt (MondayCloseWatchRan), so a quiet night
-- is a recorded pass, not an absence.
--
-- Roster: one new pg_cron job, weekly-close-blocker-watch. The pinned roster
-- (docs/attestation/cron-roster.tsv) is regenerated from production by Cron
-- Health, as for every job scheduled since its observed_at.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_blocker_watch(p_force boolean DEFAULT false, p_full boolean DEFAULT NULL, p_now timestamptz DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '2s'
AS $function$
-- MONDAY CLOSE BLOCKERS ARE FOUND DAYS EARLY (20261203005800): read-only; its
-- only writes are operational alerts. See that migration's header.
DECLARE
  -- p_now exists for the install probe only: an empty 1970 week, so the probe
  -- reads nothing live. The cron passes nothing and the watch reads the clock.
  n timestamptz := COALESCE(p_now, clock_timestamp());
  v_local timestamp := COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago';
  v_full boolean;
  v_sev text;
  s timestamptz;
  e timestamptz;
  w timestamptz;
  v_run_at timestamptz;
  v_tag text;
  v_plan jsonb;
  v_unions uuid[] := '{}';
  v_clubs uuid[] := '{}';
  v_proj boolean;
  v_fence timestamptz;
  v_findings jsonb := '[]'::jsonb;
  v_keys text[] := '{}';
  v_key text;
  v_payload jsonb;
  v_count bigint;
  v_detail jsonb;
  v_q jsonb;
  v_hw timestamptz;
  v_name text;
  v_fsev text;
  v_resolved integer := 0;
  u uuid;
  c uuid;
  f jsonb;
  x jsonb;
  h record;
  c_task constant text := '01a09b86-5ba8-7290-8657-1041f13dd3ca';
BEGIN
  IF NOT p_force AND extract(hour FROM v_local) <> 22 THEN
    RETURN NULL;
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('weekly-close-blocker-watch', 0)) THEN
    RETURN jsonb_build_object('skipped', 'already_running');
  END IF;

  v_full := COALESCE(p_full, extract(isodow FROM v_local) = 7);
  v_sev := CASE WHEN v_full THEN 'critical' ELSE 'warning' END;
  s := public.fn_union_week_start(n);
  e := public.fn_union_week_start(s + interval '8 days');
  w := LEAST(n - interval '15 minutes', e);
  v_run_at := public.fn_union_accounting_run_at(e);
  v_tag := to_char(e AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"');

  -- 3. The Monday plan, exactly as the payout will ask for it.
  BEGIN
    v_plan := smarter_private.weekly_payout_scope_plan(e, v_run_at);
  EXCEPTION WHEN OTHERS THEN
    v_findings := v_findings || jsonb_build_object('check', 'payout_plan_refused', 'scope', 'all', 'count', 1,
      'detail', jsonb_build_object('sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
      'summary', format('The Monday payout plan for the week ending %s refuses to build (%s). Monday''s payout and square-ups would not start.',
        to_char(e AT TIME ZONE 'America/Chicago', 'Mon DD'), left(SQLERRM, 160)));
    v_plan := NULL;
  END;
  IF v_plan IS NOT NULL THEN
    FOR x IN SELECT * FROM jsonb_array_elements(v_plan) LOOP
      IF (x->>'period_end')::timestamptz < e THEN
        v_findings := v_findings || jsonb_build_object('check', 'earlier_week_still_open',
          'scope', (x->>'kind') || ':' || (x->>'id') || ':' || (x->>'period_end'), 'count', 1, 'detail', x,
          'summary', format('An earlier week (%s %s, ending %s) is still not closed. Monday closes it first, before this week''s books.',
            x->>'kind', x->>'id', x->>'period_end'));
      ELSIF x->>'kind' = 'union' THEN
        v_unions := v_unions || (x->>'id')::uuid;
      ELSE
        v_clubs := v_clubs || (x->>'id')::uuid;
      END IF;
    END LOOP;
  ELSE
    SELECT COALESCE(array_agg(DISTINCT r.scope_id), '{}') INTO v_unions
      FROM public.union_accounting_runs r
     WHERE r.scope_kind = 'union' AND r.period_end >= s - interval '14 days';
  END IF;

  IF w > s THEN
    -- 1. Hands the P&L evidence will refuse, per union.
    v_proj := public.fn_union_pnl_projection_ready('cash_outcome_touches');
    FOREACH u IN ARRAY v_unions LOOP
      BEGIN
        SELECT COALESCE(un.name, u::text) INTO v_name FROM (SELECT 1) one LEFT JOIN public.unions un ON un.id = u;
        SELECT count(*) INTO v_count
          FROM public.fn_union_pnl_week_shaped_hands(u, s, w, v_proj) o
         WHERE NOT public.fn_union_pnl_cash_outcome_accepted(o);
        IF v_count > 0 THEN
          v_detail := '[]'::jsonb;
          FOR h IN SELECT o.table_id, o.hand_number, o.recognized_at
                     FROM public.fn_union_pnl_week_shaped_hands(u, s, w, v_proj) o
                    WHERE NOT public.fn_union_pnl_cash_outcome_accepted(o)
                    ORDER BY o.recognized_at, o.hand_number LIMIT 10 LOOP
            BEGIN
              v_q := jsonb_build_object('status', public.fn_union_pnl_prove_posthand_escrow(h.table_id, h.hand_number)->>'status');
            EXCEPTION WHEN OTHERS THEN
              v_q := jsonb_build_object('status', 'unprovable', 'error', left(SQLERRM, 200));
            END;
            v_detail := v_detail || jsonb_build_object('table_id', h.table_id, 'hand_number', h.hand_number,
              'recognized_at', h.recognized_at, 'proof_now', v_q);
          END LOOP;
          v_findings := v_findings || jsonb_build_object('check', 'hands_without_pnl_proof', 'scope', u::text,
            'count', v_count, 'detail', jsonb_build_object('union_id', u, 'hands', v_detail),
            'summary', format('%s cash hand(s) in %s this week have no accepted P&L proof (first: hand %s, proof now %s). The union close refuses to issue square-ups until each is certified or resolved.',
              v_count, v_name, v_detail->0->>'hand_number', v_detail->0->'proof_now'->>'status'));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_findings := v_findings || jsonb_build_object('check', 'watch_check_failed', 'scope', 'hands:' || u::text, 'count', 1,
          'detail', jsonb_build_object('sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
          'summary', format('The early check of %s hands could not run (%s).', u, left(SQLERRM, 160)));
      END;
    END LOOP;

    -- 2. The evidence report's scope and transaction-identity counts, verbatim.
    BEGIN
      SELECT count(*) INTO v_count FROM public.union_pnl_cash_outcomes q
       WHERE q.recognized_at >= s AND q.recognized_at < w
         AND NOT q.game_scope ?& ARRAY['game_union_id','host_club_id','tournament_id','is_private','asset','unit_scale']
         AND NOT EXISTS (SELECT 1 FROM public.fn_union_pnl_cash_outcome_link(q));
      IF v_count > 0 THEN
        v_findings := v_findings || jsonb_build_object('check', 'hands_without_game_scope', 'scope', 'all', 'count', v_count, 'detail', '{}'::jsonb,
          'summary', format('%s cash hand outcome(s) this week have no original game scope and no link resolution. The union P&L refuses to certify until each is linked.', v_count));
      END IF;
      SELECT count(*) INTO v_count FROM public.union_pnl_original_flows q
       WHERE q.recognized_at >= s AND q.recognized_at < w
         AND NOT q.game_scope ?& ARRAY['game_union_id','host_club_id','tournament_id','is_private','asset','unit_scale'];
      IF v_count > 0 THEN
        v_findings := v_findings || jsonb_build_object('check', 'money_flows_without_game_scope', 'scope', 'all', 'count', v_count, 'detail', '{}'::jsonb,
          'summary', format('%s original money flow(s) this week have no game scope. The union P&L refuses to certify until each has one.', v_count));
      END IF;
      SELECT captured_at INTO v_fence FROM public.union_pnl_weekly_capture WHERE singleton;
      IF v_fence IS NOT NULL THEN
        SELECT (SELECT count(*) FROM public.cash_participant_funding_receipts r WHERE r.recorded_at >= v_fence AND r.recorded_at < w AND r.transaction_id IS NULL)
             + (SELECT count(*) FROM public.cash_funding_application_receipts r WHERE r.applied_at >= v_fence AND r.applied_at < w AND r.transaction_id IS NULL)
             + (SELECT count(*) FROM public.cash_hand_provenance_receipts r WHERE r.accepted_at >= v_fence AND r.accepted_at < w AND r.transaction_id IS NULL)
          INTO v_count;
        IF v_count > 0 THEN
          v_findings := v_findings || jsonb_build_object('check', 'receipts_without_transaction', 'scope', 'all', 'count', v_count, 'detail', '{}'::jsonb,
            'summary', format('%s cash funding or hand receipt(s) carry no transaction identity. The union P&L refuses to certify until each does.', v_count));
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_findings := v_findings || jsonb_build_object('check', 'watch_check_failed', 'scope', 'scope_counts', 'count', 1,
        'detail', jsonb_build_object('sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
        'summary', format('The early scope checks could not run (%s).', left(SQLERRM, 160)));
    END;

    -- 4. What the closed-week cash gate will wait on, read for the week so far.
    BEGIN
      SELECT d.high_water_mark INTO v_hw FROM public.daemon_state d WHERE d.daemon = 'rakeback_settler';
      IF v_hw IS NULL OR v_hw < n - interval '3 hours' THEN
        v_findings := v_findings || jsonb_build_object('check', 'rakeback_settler_behind', 'scope', 'all', 'count', 1,
          'detail', jsonb_build_object('high_water_mark', v_hw),
          'summary', format('The rakeback settler has read nothing since %s. Monday''s payout waits until it has read the whole week.',
            COALESCE(to_char(v_hw AT TIME ZONE 'America/Chicago', 'Dy HH12:MI AM'), 'ever')));
      END IF;
      SELECT count(*) INTO v_count
        FROM public.accounting_cash_source_work wk
        JOIN public.accounting_cash_source_receipts r ON r.id = wk.receipt_id
       WHERE wk.status = 'blocked' AND wk.next_attempt_at < 'infinity'::timestamptz
         AND r.earned_at >= s AND r.earned_at < w;
      IF v_count > 0 THEN
        v_findings := v_findings || jsonb_build_object('check', 'cash_sources_blocked', 'scope', 'all', 'count', v_count, 'detail', '{}'::jsonb,
          'summary', format('%s cash rake source(s) from this week are blocked in the retry queue. Monday''s payout waits until none is.', v_count));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_findings := v_findings || jsonb_build_object('check', 'watch_check_failed', 'scope', 'cash_gate', 'count', 1,
        'detail', jsonb_build_object('sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
        'summary', format('The early cash-settlement checks could not run (%s).', left(SQLERRM, 160)));
    END;

    -- Sunday: every club statement the close will prove, with the close's own call.
    IF v_full THEN
      FOREACH u IN ARRAY v_unions LOOP
        BEGIN
          FOR c IN SELECT uc.club_id FROM public.fn_accounting_week_clubs(u, NULL, s, w) uc
                    WHERE uc.club_id <> u ORDER BY uc.club_id LOOP
            IF NOT c = ANY(v_clubs) THEN v_clubs := v_clubs || c; END IF;
          END LOOP;
        EXCEPTION WHEN OTHERS THEN
          v_findings := v_findings || jsonb_build_object('check', 'watch_check_failed', 'scope', 'clubs:' || u::text, 'count', 1,
            'detail', jsonb_build_object('sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
            'summary', format('The Sunday rehearsal could not list the clubs of %s (%s).', u, left(SQLERRM, 160)));
        END;
      END LOOP;
      FOREACH c IN ARRAY v_clubs LOOP
        SELECT COALESCE(cl.name, c::text) INTO v_name FROM (SELECT 1) one LEFT JOIN public.clubs cl ON cl.id = c;
        BEGIN
          v_q := public.fn_accounting_tournament_week_quality(c, s, w);
          IF v_q->>'status' IS DISTINCT FROM 'ready' THEN
            v_findings := v_findings || jsonb_build_object('check', 'club_statement_needs_reconciliation', 'scope', c::text, 'count', 1,
              'detail', jsonb_build_object('club_id', c, 'tournament_quality', left(v_q::text, 4000)),
              'summary', format('%s''s weekly statement would not prove tonight (%s). The union close refuses to issue square-ups until it does.',
                v_name, COALESCE(v_q->>'reason', v_q->>'status', 'no status')));
          END IF;
        EXCEPTION WHEN OTHERS THEN
          v_findings := v_findings || jsonb_build_object('check', 'club_statement_needs_reconciliation', 'scope', c::text, 'count', 1,
            'detail', jsonb_build_object('club_id', c, 'sqlstate', SQLSTATE, 'error', left(SQLERRM, 300)),
            'summary', format('%s''s weekly statement proof fails to run tonight (%s). The union close would fail the same way.', v_name, left(SQLERRM, 160)));
        END;
      END LOOP;
    END IF;
  END IF;

  -- One alert per week, check and scope; a repeat sighting only bumps it.
  FOR f IN SELECT * FROM jsonb_array_elements(v_findings) LOOP
    v_key := 'close-blocker:' || v_tag || ':' || (f->>'check') || ':' || (f->>'scope');
    v_keys := v_keys || v_key;
    v_fsev := CASE WHEN f->>'check' = 'payout_plan_refused' THEN 'critical' ELSE v_sev END;
    v_payload := jsonb_build_object('target_task_id', c_task, 'period_end', e, 'week_start', s, 'window_end', w,
      'due', v_run_at, 'check', f->>'check', 'scope', f->>'scope', 'count', (f->>'count')::bigint,
      'detail', f->'detail', 'summary', f->>'summary', 'rehearsal', v_full, 'observed_at', n);
    BEGIN
      PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseBlockerFoundEarly', 'firing', v_fsev, v_payload);
      UPDATE public.operational_alert_events ev
         SET status = 'firing', severity = v_fsev
       WHERE ev.source = 'weekly-payout' AND ev.event_key = v_key
         AND (ev.status <> 'firing' OR ev.severity IS DISTINCT FROM v_fsev);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END LOOP;

  -- A finding that is gone resolves; a closed week's leftovers resolve. The
  -- club statement check is only read on Sunday, so only Sunday resolves it.
  UPDATE public.operational_alert_events ev
     SET status = 'resolved',
         payload = ev.payload || jsonb_build_object('resolved_at', n, 'resolution',
           CASE WHEN (ev.payload->>'period_end')::timestamptz < e
                THEN 'the week closed; the close itself reports anything still missing'
                ELSE 'the blocker is no longer found' END)
   WHERE ev.source = 'weekly-payout' AND ev.status = 'firing'
     AND ev.alertname = 'MondayCloseBlockerFoundEarly'
     AND ((ev.payload->>'period_end')::timestamptz < e
       OR ((ev.payload->>'period_end')::timestamptz = e AND NOT ev.event_key = ANY(v_keys)
           AND (v_full OR ev.payload->>'check' IS DISTINCT FROM 'club_statement_needs_reconciliation')));
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  v_payload := jsonb_build_object('target_task_id', c_task, 'period_end', e, 'week_start', s, 'window_end', w, 'rehearsal', v_full,
    'unions', to_jsonb(v_unions), 'clubs_proved', CASE WHEN v_full THEN to_jsonb(v_clubs) ELSE '[]'::jsonb END,
    'findings', jsonb_array_length(v_findings), 'keys', to_jsonb(v_keys), 'resolved', v_resolved,
    'finished_at', clock_timestamp(), 'observed_at', n,
    'summary', format('Monday close %s for the week ending %s: %s blocker(s) found.',
      CASE WHEN v_full THEN 'rehearsal' ELSE 'early check' END,
      to_char(e AT TIME ZONE 'America/Chicago', 'Mon DD'), jsonb_array_length(v_findings)));
  BEGIN
    PERFORM public.fn_record_operational_alert('weekly-payout',
      'close-watch-run:' || to_char(n AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'MondayCloseWatchRan', 'info', 'info', v_payload);
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  RETURN v_payload || jsonb_build_object('ran', true);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.weekly_close_blocker_watch(boolean, boolean, timestamptz) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.weekly_close_blocker_watch
DO $probe$
DECLARE v jsonb;
BEGIN
  -- Every call runs against an empty 1970 week (Monday Jan 5, 6 AM Chicago),
  -- so the probe reads no live hands, money or alerts and fits the install
  -- budget whenever the migration lands, 10 PM included.
  -- Outside 10 PM Chicago an unforced call does nothing.
  IF smarter_private.weekly_close_blocker_watch(false, NULL, '1970-01-05 12:00+00'::timestamptz) IS NOT NULL THEN
    RAISE EXCEPTION 'weekly_close_blocker_watch probe: an unforced call ran outside 10 PM Chicago';
  END IF;
  -- A forced nightly run walks the plan, the week checks, alert resolution and
  -- the run receipt; all of it is undone with this block.
  v := smarter_private.weekly_close_blocker_watch(true, false, '1970-01-05 12:00+00'::timestamptz);
  IF (v->>'ran')::boolean IS NOT TRUE OR (v->>'rehearsal')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'weekly_close_blocker_watch probe (nightly): %', v;
  END IF;
  -- The Sunday rehearsal takes the same path plus the club statement checks.
  v := smarter_private.weekly_close_blocker_watch(true, true, '1970-01-05 12:00+00'::timestamptz);
  IF (v->>'ran')::boolean IS NOT TRUE OR (v->>'rehearsal')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'weekly_close_blocker_watch probe (rehearsal): %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 10 PM Chicago every night, read on both UTC hours it can fall on; the
-- function keeps the right one. Sunday's run is the rehearsal.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'weekly-close-blocker-watch';
SELECT cron.schedule('weekly-close-blocker-watch', '0 3,4 * * *',
  $cron$SELECT set_config('statement_timeout','1200s',false); SELECT smarter_private.weekly_close_blocker_watch();$cron$);

DO $verify$
BEGIN
  IF position('MONDAY CLOSE BLOCKERS ARE FOUND DAYS EARLY' in pg_get_functiondef('smarter_private.weekly_close_blocker_watch(boolean,boolean,timestamptz)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'weekly_close_blocker_watch body not installed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-close-blocker-watch' AND active AND schedule = '0 3,4 * * *') THEN
    RAISE EXCEPTION 'weekly-close-blocker-watch not scheduled';
  END IF;
END $verify$;

COMMIT;
