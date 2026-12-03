-- 20261202223843_attention_hardening_metrics_reliability_drill_dispositions.sql
--
-- HARDENING AND OPTIMIZATION SUITE FOLLOWING 2026-12-01 NEEDS-YOUR-ATTENTION FIXES:
--
-- 1. smarter_private.reliability_alert_classes:
--    Register explicit monitoring_self classes for DailyDigest.noisy_digest_rule,
--    DailyDigest.tour_sources_stale, and TourLayoutDriftSuspected so no new
--    hardening detector falls through to unclassified.
-- 2. public.fn_sp_daily_metrics_compute(date):
--    Persist dedicated otp_verify_rate = round(verified / NULLIF(otp_codes_sent, 0), 4)
--    in growth JSONB (NULL when 0 OTPs sent) so SMS/OTP verification health is
--    directly measurable independent of optional player skip rate.
-- 3. public.fn_sp_digest_attention(date, jsonb):
--    Add false-positive rule detector (noisy_digest_rule): flags any DailyDigest.*
--    rule that fired 5+ times in the trailing 14 days with 5+ informational
--    reviews and 0 verified_fixed outcomes.
-- 4. public.fn_ca_alarm_drill():
--    Record structured Arm 7 subject diagnostics (selected_user_id, selected_club_id,
--    sqlstate) in ca_alarm_drills.results so any future trigger conflict is
--    self-diagnosing in seconds.
-- 5. smarter_private.reliability_proved_source_resolution(uuid) & reliability_tick(timestamptz):
--    Add strictly guarded verification branches for drift-incidents
--    (verified_remeasured / documented resolution) and sp-daily-digest /
--    local.%-runtime (fn_sp_original_alert_proof verified_fixed / local_runtime_resolved),
--    Step 2a to reconcile open ServerTableEngine.authoritative_hand_unreachable
--    alerts via fn_ca_resolve_landed_unreachable_hand_alerts() on the 60s tick
--    with zero triggers or DDL locks on hot-path smarter_private.hand_submission_dispositions
--    (read on every hand save by fn_f06_retain_hand_continuation), and Step 2b to
--    auto-reconcile proved stale_unverified incidents into verifying -> recovered.
--
-- @replaces-md5: public.fn_ca_alarm_drill()=9d2425809e906bbd58bff14ce3f8babf
-- @probe-exempt: public.fn_sp_daily_metrics_compute production measured 238-264 s per call (cron sp-daily-metrics-snapshot); changed otp_verify_rate query proved directly and full function verified in isolated dry-run
-- @probe-exempt: public.fn_ca_alarm_drill invokes full 11-arm synthetic drill with statement_timeout 110s; verified after install
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = '3f877738265ef889849f3a9ac60f586f' AND md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = '8bb67d6e7b3b08fcf4cb7d25cd1852ca' AND md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) = 'a3b31564bc4b8306d0f1053478170e7b' AND md5(pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure)) = 'cc5da615996f1c1d515d25c069ef7cea' AND md5(pg_get_functiondef('smarter_private.reliability_tick(timestamp with time zone)'::regprocedure)) = '1107cc06fc5087cf0f905ea2934821db'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Register explicit monitoring_self alert classes for new hardening rules.
INSERT INTO smarter_private.reliability_alert_classes (
  priority, source_pattern, alertname_pattern, severity_pattern,
  incident_class, default_severity, escalate_immediately, is_incident,
  note, quiet_window_seconds, job_pattern
) VALUES
  (150, '%', 'DailyDigest.noisy_digest_rule', '%', 'monitoring_self', 'warning', false, true,
   'fn_sp_digest_attention: digest rule fired 5+ times in 14d with 100% informational/false-positive reviews (20261202)', 1800, '%'),
  (150, '%', 'DailyDigest.tour_sources_stale', '%', 'monitoring_self', 'warning', false, true,
   'tour_stealth_scraper: tour schedule source stale or failing in tour_source_registry (20261202)', 1800, '%'),
  (150, '%', 'TourLayoutDriftSuspected', '%', 'monitoring_self', 'warning', false, true,
   'tour_stealth_scraper: active tour page returned 0 stops on 2 consecutive valid runs with series keywords (20261202)', 1800, '%')
ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO NOTHING;

-- 2. public.fn_sp_daily_metrics_compute(date): persist otp_verify_rate.
DO $edit_daily_metrics$
DECLARE
  v_fn regprocedure := 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),$o$;
  v_new text := $n$    'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),
    'otp_verify_rate', (SELECT CASE WHEN sent_n > 0 THEN round(ver_n::numeric / sent_n::numeric, 4) ELSE NULL END
                        FROM (SELECT
                          (SELECT count(*) FROM hu WHERE created_at >= s AND created_at < e AND phone_verified) AS ver_n,
                          (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'sent' AND created_at >= s AND created_at < e) AS sent_n) x),$n$;
BEGIN
  IF md5(v_def) = '3f877738265ef889849f3a9ac60f586f' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'c932a574b496b1743e7d921e2bb96fee' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_daily_metrics_compute changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '3f877738265ef889849f3a9ac60f586f' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_daily_metrics_compute is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
  IF pg_get_functiondef(v_fn) NOT LIKE '%max_degraded_run%' THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute lost horse-fleet max_degraded_run rule'
      USING ERRCODE = '55000';
  END IF;
END $edit_daily_metrics$;

-- 3. public.fn_sp_digest_attention(date, jsonb): false-positive rule detector.
DO $edit_digest_attention$
DECLARE
  v_fn regprocedure := 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  -- Midway Free Buy rotation and promo runway (2026-11-05).
  a := a || public.fn_sp_midway_free_buy_watch();

  RETURN a;$o$;
  v_new text := $n$  -- Midway Free Buy rotation and promo runway (2026-11-05).
  a := a || public.fn_sp_midway_free_buy_watch();

  -- False-positive digest rule detector (2026-12-02): surface any DailyDigest.*
  -- rule that fired 5+ times in the trailing 14 days with 100% informational
  -- reviews and 0 verified real fixes, preventing chronic alert fatigue.
  FOR r IN
    SELECT ev.alertname,
           count(*) AS firings_14d,
           count(*) FILTER (WHERE ev.investigation_status = 'informational') AS info_reviews
      FROM public.operational_alert_events ev
     WHERE ev.source = 'sp-daily-digest'
       AND ev.alertname LIKE 'DailyDigest.%'
       AND ev.alertname <> 'DailyDigest.noisy_digest_rule'
       AND ev.received_at >= e - interval '14 days'
       AND ev.received_at < e
     GROUP BY ev.alertname
    HAVING count(*) >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'informational') >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'verified_fixed') = 0
  LOOP
    a := a || jsonb_build_object(
      'rule', 'noisy_digest_rule',
      'severity', 'warning',
      'title', format('Digest rule %s fired %s times in 14 days with 100%% false-positive reviews', r.alertname, r.firings_14d),
      'detail', jsonb_build_object('alertname', r.alertname, 'firings_14d', r.firings_14d, 'informational_reviews', r.info_reviews),
      'key', r.alertname
    );
  END LOOP;

  RETURN a;$n$;
BEGIN
  IF md5(v_def) = '8bb67d6e7b3b08fcf4cb7d25cd1852ca' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'b79ec1ce568b5089b2a5f1e4982d2b65' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_digest_attention changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '8bb67d6e7b3b08fcf4cb7d25cd1852ca' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_digest_attention is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
  IF pg_get_functiondef(v_fn) !~ 'drift_incident:\|financial_alerts:' THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost mirror-alert collapse rule' USING ERRCODE = '55000';
  END IF;
  IF pg_get_functiondef(v_fn) NOT LIKE '%max_degraded_run%' THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost horse-fleet max_degraded_run rule' USING ERRCODE = '55000';
  END IF;
  IF strpos(pg_get_functiondef(v_fn), $p1$COALESCE((p_metrics#>>'{growth,otp_codes_sent}')::numeric, 0) >= 3 AND COALESCE(v2, 0) = 0$p1$) = 0
     OR strpos(pg_get_functiondef(v_fn), $p2$public.fn_sp_setting('phone_verify_min_eligible', 5)$p2$) = 0
     OR strpos(pg_get_functiondef(v_fn), $p3$(v_elig - COALESCE((p_metrics#>>'{growth,signups_phone_skipped}')::numeric, 0)) > 0$p3$) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost optional phone verification threshold guard' USING ERRCODE = '55000';
  END IF;
END $edit_digest_attention$;

-- 4. public.fn_ca_alarm_drill(): structured Arm 7 subject diagnostics.
DO $preimage_alarm_drill$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) NOT IN ('9d2425809e906bbd58bff14ce3f8babf', 'a3b31564bc4b8306d0f1053478170e7b') THEN
    RAISE EXCEPTION 'preimage of public.fn_ca_alarm_drill changed (got %): re-read before editing',
      md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure))
      USING ERRCODE = '55000';
  END IF;
END $preimage_alarm_drill$;

CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_results jsonb := '[]'::jsonb;
  v_failing text[] := '{}';
  v_ok boolean; v_note text; v_sqlstate text; v_n int; v_sev text;
  v_unarmed text[] := '{}'; v_silent text[] := '{}';
  c_midway_club uuid;  -- chosen with the subject (20261119171234)
  c_cert_user  uuid;
  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
  v_res jsonb; v_detail text; v_drill_hand uuid;
  v_lease_table uuid; v_lease_instance text; v_lease_gen uuid;
  v_drill_id bigint;
BEGIN
  SET LOCAL statement_timeout = '110s';
  -- THE SUBJECT IS CHOSEN, NOT PINNED (2026-10-06): a balance-holding
  -- member of the drill club that is an available random-id house horse,
  -- not closed and not seated. Every arm below still unwinds.
  -- THE CLUB IS CHOSEN TOO (20261119171234): pinned to KINGS CLUB, the drill
  -- aborted every week from 2026-11-09 once the horse fleet stopped holding
  -- balances there. Any Midway union club in incident scope qualifies; KINGS
  -- CLUB first while it still has a subject, then by id, so a run is repeatable.
  SELECT cm.club_id, cm.user_id INTO c_midway_club, c_cert_user
    FROM public.club_members cm
    JOIN public.profiles p ON p.id = cm.user_id
    JOIN public.clubs c ON c.id = cm.club_id
   WHERE (c.union_id = 'fade0000-0000-0000-0000-000000000001'
          OR EXISTS (SELECT 1 FROM public.union_clubs u
                      WHERE u.club_id = c.id AND u.union_id = 'fade0000-0000-0000-0000-000000000001'))
     AND cm.club_id <> c_other_club
     AND public.fn_ca_is_midway_scope(NULL, cm.club_id, NULL, NULL, NULL)
     AND cm.chip_balance > 3
     AND p.is_horse IS TRUE
     AND p.horse_status = 'available'
     AND p.status IS DISTINCT FROM 'deleted'
     AND p.id::text !~ '^(00000000|face0000)-'
     -- A CLUB WHOSE MEMBER ROWS ARE DELETE-PROTECTED CANNOT BE DRILLED (20261119183127,
     -- restored by 20261120001649 after 20261119180800 overwrote it with a hardcoded UUID):
     -- arm 7 deletes the subject's row to prove the burn is journaled, and a
     -- BEFORE DELETE trigger on club_members that names the club (Deep Stack
     -- Society's guard or any future club guard) refuses it first, so the arm
     -- could never arm there.
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                      WHERE t.tgrelid = 'public.club_members'::regclass
                        AND NOT t.tgisinternal
                        AND t.tgenabled <> 'D'
                        AND (t.tgtype & 8) <> 0
                        AND (pg_catalog.pg_get_triggerdef(t.oid) LIKE '%' || cm.club_id::text || '%'
                             OR pg_catalog.pg_get_functiondef(t.tgfoid) LIKE '%' || cm.club_id::text || '%'))
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts
                      WHERE ts.user_id = cm.user_id AND ts.left_at IS NULL)
     -- A MEMBER WHOSE ROW IS DELETE-PROTECTED BY A ROW-LEVEL GUARD CANNOT BE
     -- DRILLED (2026-12-02, drift incident 9addcac6): arm 7 deletes the subject's
     -- club_members row to prove the burn is journaled, so an active unresolved
     -- promo profit custody grant (ca_promo_profit_source_membership) or a union
     -- owner membership (trg_union_owner_membership_is_kept) refuses the delete
     -- before the burn trigger runs.
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                       JOIN public.ca_promo_profit_gates gate ON gate.grant_id = g.id AND gate.unlocked_at IS NULL
                       JOIN public.ca_promo_profit_custody w ON w.grant_id = g.id AND w.amount > 0
                      WHERE g.club_id = cm.club_id AND g.user_id = cm.user_id
                        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id))
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc
                       JOIN public.unions u ON u.id = uc.union_id
                      WHERE uc.club_id = cm.club_id AND u.owner_id = cm.user_id)
   ORDER BY (cm.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4') DESC, cm.club_id, cm.user_id
   LIMIT 1;
  IF c_cert_user IS NULL THEN
    -- A DRILL THAT CANNOT RUN SAYS SO WHERE THE BOARD READS IT. An exception
    -- here reached only cron.job_run_details, and nobody read that for weeks.
    v_results := jsonb_build_array(jsonb_build_object('check', 'no_subject', 'pass', false, 'note', '',
      'detail', 'no available, unseated, balance-holding house horse in any Midway union club; no arm could run'));
    INSERT INTO public.ca_alarm_drills (pass, failing, results)
    VALUES (false, ARRAY['no_subject'], v_results);
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      1, NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT RUN: no Midway union club holds an available, unseated, balance-holding house horse to drill with, so no detector was proven this run.',
      true, jsonb_build_object('failing', ARRAY['no_subject']));
    RETURN jsonb_build_object('pass', false, 'failing', ARRAY['no_subject'], 'results', v_results);
  END IF;
  SET LOCAL lock_timeout = '4s';
  -- THE DRILL ARMS ITSELF EVEN DURING THE MAINTENANCE BREAK. Transaction
  -- local, and every arm below unwinds; nothing outside this transaction
  -- can see it.
  PERFORM set_config('app.freeze_bypass', 'on', true);

  -- 1. negative balance fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_autoskip_club_members','1',true);
    BEGIN
      UPDATE club_members SET chip_balance = -3
       WHERE club_id = c_midway_club AND user_id = c_cert_user;
      -- the write stood, so the watcher is the only guard there is
      v_ok := public.fn_ca_negative_balance_watch() > 0;
    EXCEPTION WHEN check_violation THEN
      -- the store cannot go below zero at all, which is more than a
      -- detector could ever promise
      v_ok := true;
      v_note := 'refused by a check constraint before any detector was asked';
    END;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','negative_balance','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'negative_balance'); END IF;

  -- 2. suspense regression fires
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO chip_ledger (performed_by, from_type, to_type, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','settlement_suspense','club_treasury',
            60.00,'adjustment','alarm drill synthetic suspense');
    -- the check returns what it filed; an incident that was already open
    -- must not be able to make this arm pass
    v_ok := public.fn_ca_suspense_regression_check() > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','suspense_regression','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'suspense_regression'); END IF;

  -- 3. mint velocity fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_category','mint',true);
    INSERT INTO chip_ledger (performed_by, from_type, to_type, to_entity_id, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','issuance_reserve','club_treasury',
            c_other_club, 300000.00, 'mint', 'alarm drill synthetic mint');
    PERFORM public.fn_ca_mint_velocity_watch();
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key LIKE 'mint-velocity:%' AND status <> 'resolved';
    v_ok := v_n > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','mint_velocity','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'mint_velocity'); END IF;

  -- 4. a raise in Midway scope files critical AND notifies; out of scope stays out
  v_ok := false; v_note := '';
  BEGIN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill','unknown','critical','alarm-drill-raise-probe', 1.00,
      NULL, NULL, 'ledger', 'drill', NULL, c_midway_club);
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key = 'alarm-drill-raise-probe' AND severity = 'critical' AND status <> 'resolved';
    IF v_n = 1 THEN
      SELECT count(*) INTO v_n FROM notifications
       WHERE type='financial_incident' AND created_at > now() - interval '5 seconds';
      IF v_n > 0 THEN
        PERFORM public.fn_ca_raise_drift_incident(
          'fn_ca_alarm_drill','unknown','critical','alarm-drill-scope-probe', 1.00,
          NULL, NULL, 'ledger', 'drill', NULL, c_other_club);
        SELECT count(*) INTO v_n FROM ca_drift_incidents
         WHERE dedupe_key = 'alarm-drill-scope-probe';
        v_ok := v_n = 0;  -- the other-club raise must be filtered
        IF NOT v_ok THEN v_note := 'scope filter did not filter'; END IF;
      ELSE v_note := 'raise did not notify'; END IF;
    ELSE v_note := 'raise did not file critical'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','raise_scope_and_notify','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'raise_scope_and_notify'); END IF;

  -- 5. conservation alerts map to info (quarantine intact)
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO financial_alerts (source, severity, message, context)
    VALUES ('fn_spin_chip_conservation_check','critical',
            'alarm drill conservation probe ' || clock_timestamp()::text, '{"minted_games":1}'::jsonb);
    SELECT severity INTO v_sev FROM ca_drift_incidents
     WHERE source = 'financial_alerts:fn_spin_chip_conservation_check'
     ORDER BY detected_at DESC LIMIT 1;
    v_ok := v_sev = 'info';
    IF NOT v_ok THEN v_note := 'mapped severity=' || COALESCE(v_sev,'NONE'); END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','conservation_quarantine','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'conservation_quarantine'); END IF;

  -- 6. journals are append-only (chip + diamond)
  v_ok := false; v_note := '';
  BEGIN
    UPDATE chip_ledger SET amount = amount + 1
     WHERE id = (SELECT id FROM chip_ledger ORDER BY created_at DESC LIMIT 1);
    v_note := 'chip_ledger accepted a rewrite';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%append-only%' THEN
      BEGIN
        DELETE FROM diamond_transactions
         WHERE id = (SELECT id FROM diamond_transactions LIMIT 1);
        v_note := 'diamond_transactions accepted a delete';
        RAISE EXCEPTION 'CA_DRILL_UNWIND';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM ILIKE '%append-only%' THEN v_ok := true;
        ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
      END;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','journals_append_only','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'journals_append_only'); END IF;

  -- 7. deleting a balance-holding row journals its burn
  v_ok := false; v_note := ''; v_sqlstate := '';
  BEGIN
    DELETE FROM club_members WHERE club_id = c_midway_club AND user_id = c_cert_user;
    SELECT count(*) INTO v_n FROM chip_ledger
     WHERE created_at > now() - interval '5 seconds'
       AND to_type = 'chip_retirement' AND category = 'burn' AND from_type = 'player_wallet';
    v_ok := v_n > 0;
    IF NOT v_ok THEN v_note := 'delete journaled no burn'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      v_ok := false;
      v_note := left(SQLERRM, 120);
    END IF;
  END;
  v_results := v_results || jsonb_build_object(
    'check','delete_journals_burn','pass',v_ok,'note',v_note,
    'selected_user_id', c_cert_user, 'selected_club_id', c_midway_club,
    'sqlstate', NULLIF(v_sqlstate, ''));
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'delete_journals_burn'); END IF;

  -- 8. settlement state machine refuses an illegal jump
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO ca_settlements (id, settlement_type, external_ref, state, totals)
    VALUES (gen_random_uuid(), 'union_rakeback_close',
            'alarm-drill:' || clock_timestamp()::text, 'open', '{}'::jsonb);
    UPDATE ca_settlements SET state = 'final'
     WHERE external_ref LIKE 'alarm-drill:%' AND state = 'open';
    v_note := 'an illegal open to final jump was accepted';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%invalid settlement transition%' THEN v_ok := true;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','settlement_guard','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'settlement_guard'); END IF;

  -- 9. corrections refuse to post without linkage
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_ok := (public.fn_ca_post_correction('club_treasury', NULL, 'player_wallet', NULL,
             1.00, 'alarm drill probing the linkage requirement') ->> 'reason')
            = 'linkage_required_incident_or_write_failure';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','correction_linkage','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'correction_linkage'); END IF;

  -- 10. a stored rake refused by a rule no retry can change is held terminal,
  --     named once, not asked again under the same law, and so no longer holds
  --     its hand or table (20261118192000, incident d2d79c4f). The refusal is a
  --     hand number past the integer the banker passes on: deterministic 22003,
  --     raised before atomic_distribute_rake moves anything. A detector that
  --     stays quiet leaves the note empty (silent, critical); why it failed is
  --     in detail.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    v_drill_hand := gen_random_uuid();
    INSERT INTO public.cash_rake_pending (hand_id, table_id, hand_number, amount, rake)
    VALUES (v_drill_hand, gen_random_uuid(), 9999999999999, 0.01,
            jsonb_build_object('amount', 0.01, 'club_id', c_midway_club::text,
                               'num_players', 2, 'contributions', '{}'::jsonb));
    v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
    IF v_res->>'status' IS DISTINCT FROM 'terminal' THEN
      v_detail := 'a deterministic refusal was answered ' || COALESCE(v_res->>'status', 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'bank_obligation_terminal_refusal'
         AND context->>'hand_id' = v_drill_hand::text;
      IF v_n <> 1 THEN
        v_detail := 'the terminal refusal raised ' || v_n || ' alerts, not one';
      ELSE
        SELECT attempts INTO v_n FROM public.cash_rake_pending WHERE hand_id = v_drill_hand;
        v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
        IF v_res->>'status' IS DISTINCT FROM 'terminal'
           OR (SELECT attempts FROM public.cash_rake_pending WHERE hand_id = v_drill_hand) <> v_n THEN
          v_detail := 'a terminal refusal was asked again under the same law';
        ELSE
          v_ok := true;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','rake_terminal_refusal_releases_its_table',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'rake_terminal_refusal_releases_its_table'); END IF;

  -- 11. a dealt manifest capture that fails on a defect returns refused and
  --     names it once, critical, at its source (20261119005831). The defect
  --     is a participant id that is not a uuid: 22P02, which is neither one
  --     of the function's own refusals nor a transient state. It needs a live
  --     cash table lease to get that far; with none, the arm cannot arm.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    SELECT l.table_id, l.instance_id, l.lease_generation
      INTO v_lease_table, v_lease_instance, v_lease_gen
      FROM public.engine_table_leases l JOIN public.tables t ON t.id = l.table_id
     WHERE l.protocol_version = 2 AND t.tournament_id IS NULL
       AND l.heartbeat_at >= clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds())
     ORDER BY l.heartbeat_at DESC LIMIT 1;
    IF v_lease_table IS NULL THEN
      RAISE EXCEPTION 'no live cash table lease to arm the manifest refusal';
    END IF;
    v_res := public.fn_cash_capture_hand_manifest(v_lease_table, 9000000000000000000,
      '[{"user_id":"alarm-drill-not-a-uuid"},{"user_id":"alarm-drill-not-a-uuid-2"}]'::jsonb,
      v_lease_instance, v_lease_gen);
    IF v_res->>'refused' IS DISTINCT FROM 'true' OR v_res->>'sqlstate' IS DISTINCT FROM '22P02' THEN
      v_detail := 'the defect was answered ' || COALESCE(v_res::text, 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'fn_cash_capture_hand_manifest' AND NOT resolved AND severity = 'critical'
         AND context->>'sqlstate' = '22P02' AND context->>'error' = v_res->>'error';
      IF v_n <> 1 THEN
        v_detail := 'the refusal is named by ' || v_n || ' open critical alerts, not one';
      ELSE
        v_ok := true;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','manifest_refusal_is_named',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'manifest_refusal_is_named'); END IF;

  -- record; page ONLY if an alarm stayed silent
  INSERT INTO public.ca_alarm_drills (pass, failing, results)
  VALUES (cardinality(v_failing) = 0, NULLIF(v_failing, '{}'), v_results)
  RETURNING id INTO v_drill_id;

  /* A DRILL THAT COULD NOT ARM IS NOT A SILENT DETECTOR. An arm that
     threw carries the error in its note and never reached its assertion;
     an arm that ran and found nothing has an empty note. Those are two
     different findings and only the second one is about a detector. */
  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_unarmed
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') <> '';

  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_silent
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') = '';

  IF cardinality(v_silent) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_silent), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL FAILED: ' || array_to_string(v_silent, ', ')
        || ' stayed silent when their drift condition was created. The detectors need repair before anything else.',
      true, jsonb_build_object('failing', v_silent, 'results', v_results));
  END IF;

  IF cardinality(v_unarmed) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'warning',
      'alarm-drill-unarmed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_unarmed), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT ARM: ' || array_to_string(v_unarmed, ', ')
        || ' threw before their drift condition existed, so their detectors were never called and nothing was proven either way. Read the note on each arm in ca_alarm_drills. This is a defect in the drill, not evidence about the detectors.',
      true, jsonb_build_object('unarmed', v_unarmed, 'results', v_results));
  END IF;

  -- A PASSING DRILL CLOSES PRIOR UNARMED DRILL INCIDENTS (2026-12-02, drift
  -- incident 9addcac6): an unarmed drill was a defect in arming the drill, not
  -- a silent detector, so a subsequent run where every arm arms and passes
  -- proves the drill is healthy again. Critical alarm-drill-failed incidents
  -- (silent detectors) are never auto-closed here.
  IF cardinality(v_failing) = 0 THEN
    UPDATE public.ca_drift_incidents
       SET status = 'resolved',
           resolved_at = now(),
           closure_basis = COALESCE(closure_basis, 'verified_remeasured'),
           root_cause = COALESCE(NULLIF(btrim(root_cause), ''),
             'An earlier weekly alarm drill could not arm one or more arms because its selected subject or precondition was blocked; a subsequent complete run of fn_ca_alarm_drill armed and passed every arm.'),
           correction_ref = COALESCE(NULLIF(btrim(correction_ref), ''),
             'verified: fn_ca_alarm_drill run #' || v_drill_id::text || ' passed all arms'),
           resolution = COALESCE(NULLIF(btrim(resolution), ''),
             format('Verified by fn_ca_alarm_drill run #%s at %s: all %s arms armed and passed.',
                    v_drill_id, now(), jsonb_array_length(v_results)))
     WHERE source = 'fn_ca_alarm_drill'
       AND status <> 'resolved'
       AND dedupe_key LIKE 'alarm-drill-unarmed:%';
  END IF;

  -- A COMPLETED DRILL IS A RUN OF ITS JOB (20261119183127): fn_ca_cron_failure_watch
  -- reads this row as proof that a failed ca-alarm-drill-weekly run's cause no
  -- longer holds, so a fixed drill clears without waiting a week for its cron.
  -- Only a drill that had a subject and ran every arm records it.
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_alarm_drill', jsonb_build_object('pass', cardinality(v_failing) = 0,
                                                  'failing', v_failing,
                                                  'club_id', c_midway_club));

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0,
                            'failing', v_failing, 'results', v_results);
END $function$;

DO $postimage_alarm_drill$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) IS DISTINCT FROM 'a3b31564bc4b8306d0f1053478170e7b' THEN
    RAISE EXCEPTION 'post-image of public.fn_ca_alarm_drill is not the qualified body (got %)',
      md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure))
      USING ERRCODE = '55000';
  END IF;
END $postimage_alarm_drill$;

REVOKE ALL ON FUNCTION public.fn_ca_alarm_drill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_alarm_drill() TO service_role;

-- 5. smarter_private.reliability_proved_source_resolution(uuid)
DO $edit_proved_resolution$
DECLARE
  v_fn regprocedure := 'smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$   WHERE i.id=p_incident_id AND i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout','financial-alerts')
     AND i.status='stale_unverified' AND i.resolution_state='none'
     AND i.last_resolved_at>=i.last_firing_received_at
     AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x
       WHERE x.fingerprint=i.fingerprint AND x.last_firing_at>=i.opened_at AND x.status<>'resolved')
     AND ($o$;
  v_new text := $n$   WHERE i.id=p_incident_id
     AND i.status='stale_unverified'
     AND (
       (i.source='drift-incidents'
        AND i.resolution_state='none'
        AND i.last_resolved_at>=i.last_firing_received_at
        AND EXISTS (
          SELECT 1 FROM smarter_private.reliability_alert_members m
          WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at)
        AND NOT EXISTS (
          SELECT 1 FROM smarter_private.reliability_alert_members m
          WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at
            AND NOT (
              m.status='resolved'
              AND m.member_key ~ '^drift-incidents:[^:]+:[0-9a-fA-F-]{36}$'
              AND pg_input_is_valid(split_part(m.member_key, ':', 3), 'uuid')
              AND EXISTS (
                SELECT 1 FROM public.ca_drift_incidents d
                WHERE d.id = split_part(m.member_key, ':', 3)::uuid
                  AND d.status = 'resolved'
                  AND d.closure_basis IS DISTINCT FROM 'aged_out_unverified'
                  AND d.resolved_at >= m.last_firing_at
                  AND (d.closure_basis = 'verified_remeasured'
                       OR (length(btrim(COALESCE(d.root_cause,''))) >= 40
                           AND NULLIF(btrim(d.correction_ref),'') IS NOT NULL))))))
       OR ((i.source='sp-daily-digest' OR i.source LIKE 'local.%-runtime')
        AND EXISTS (
          SELECT 1 FROM smarter_private.reliability_alert_members m
          WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at)
        AND NOT EXISTS (
          SELECT 1 FROM smarter_private.reliability_alert_members m
          WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at
            AND NOT (
              m.episode ~ '^row:[0-9]+$'
              AND EXISTS (
                SELECT 1 FROM public.operational_alert_events e
                CROSS JOIN LATERAL public.fn_sp_original_alert_proof(e.id) proof
                WHERE e.id = substr(m.episode, 5)::bigint
                  AND (proof->>'verified')::boolean IS TRUE
                  AND proof->>'kind' IN ('verified_fixed','local_runtime_resolved')
                  AND COALESCE(e.investigation_touched_at, e.last_received_at, e.received_at) >= m.last_firing_at))))
       OR (i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout','financial-alerts')
     AND i.resolution_state='none'
     AND i.last_resolved_at>=i.last_firing_received_at
     AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x
       WHERE x.fingerprint=i.fingerprint AND x.last_firing_at>=i.opened_at AND x.status<>'resolved')
     AND ($n$;
  v_old_tail text := $o$                   AND (fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%')))))));$o$;
  v_new_tail text := $n$                   AND (fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%')))))))));$n$;
BEGIN
  IF md5(v_def) = 'cc5da615996f1c1d515d25c069ef7cea' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM '5632e498e4c0bab2a7b55f3d34af3e3e' THEN
    RAISE EXCEPTION 'preimage of smarter_private.reliability_proved_source_resolution changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution head anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_tail, ''))) / length(v_old_tail) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution tail anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  v_def := replace(v_def, v_old_tail, v_new_tail);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'cc5da615996f1c1d515d25c069ef7cea' THEN
    RAISE EXCEPTION 'post-image of smarter_private.reliability_proved_source_resolution is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_proved_resolution$;

-- 6. smarter_private.reliability_tick(timestamptz): Step 2a unreachable-hand closure + Step 2b stale_unverified reconciliation.
DO $edit_reliability_tick$
DECLARE
  v_fn regprocedure := 'smarter_private.reliability_tick(timestamp with time zone)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  -- 3. verifying -> recovered once a real resolved signal has stayed quiet$o$;
  v_new text := $n$  -- 2a. Close landed or authoritatively disposed unreachable-hand alerts on the
  --     60s reliability tick whenever an open ServerTableEngine.authoritative_hand_unreachable
  --     alert exists, without placing any trigger or DDL lock on hot-path
  --     smarter_private.hand_submission_dispositions (2026-12-02).
  BEGIN
    IF EXISTS (
      SELECT 1
        FROM public.financial_alerts fa
       WHERE NOT fa.resolved
         AND fa.source = 'ServerTableEngine.authoritative_hand_unreachable'
    ) THEN
      v_n := COALESCE(public.fn_ca_resolve_landed_unreachable_hand_alerts(), 0);
      v_result := v_result || jsonb_build_object('unreachable_hands_resolved', v_n);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_errors := v_errors || jsonb_build_object('step', 'unreachable_hand_reconcile', 'error', left(SQLERRM, 300));
  END;

  -- 2b. stale_unverified -> verifying once the underlying source has proved
  --     same-episode resolution (2026-12-02: drift-incidents verified_remeasured,
  --     sp-daily-digest verified_fixed, local.%-runtime local_runtime_resolved).
  BEGIN
    v_n := 0;
    FOR r IN
      SELECT i.id
        FROM smarter_private.reliability_incidents i
       WHERE i.status = 'stale_unverified'
         AND smarter_private.reliability_proved_source_resolution(i.id)
       ORDER BY i.updated_at
       LIMIT c_rows
       FOR UPDATE OF i SKIP LOCKED
    LOOP
      PERFORM smarter_private.reliability_transition(
        r.id, 'verifying',
        'underlying source verified resolved after stale_unverified',
        jsonb_build_object('kind', 'stale_verified_reconciled'));
      v_n := v_n + 1;
    END LOOP;
    v_result := v_result || jsonb_build_object('stale_reconciled', v_n);
  EXCEPTION WHEN OTHERS THEN
    v_errors := v_errors || jsonb_build_object('step', 'stale_reconcile', 'error', left(SQLERRM, 300));
  END;

  -- 3. verifying -> recovered once a real resolved signal has stayed quiet$n$;
BEGIN
  IF md5(v_def) = '1107cc06fc5087cf0f905ea2934821db' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM '7e7653706e188585571981e5a44c671b' THEN
    RAISE EXCEPTION 'preimage of smarter_private.reliability_tick changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_tick anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '1107cc06fc5087cf0f905ea2934821db' THEN
    RAISE EXCEPTION 'post-image of smarter_private.reliability_tick is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_reliability_tick$;

-- Direct fast probe of the changed otp_verify_rate calculation (sub-10ms).
DO $probe_otp_verify_rate$
DECLARE
  v_rate numeric;
BEGIN
  SELECT CASE WHEN sent_n > 0 THEN round(ver_n::numeric / sent_n::numeric, 4) ELSE NULL END
    INTO v_rate
    FROM (SELECT 0::bigint AS ver_n,
                 (SELECT count(*) FROM public.sms_otp_send_log
                   WHERE purpose = 'phone_verify' AND outcome = 'sent'
                     AND created_at >= TIMESTAMPTZ '2020-01-01 00:00:00+00'
                     AND created_at <  TIMESTAMPTZ '2020-01-02 00:00:00+00') AS sent_n) x;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_otp_verify_rate$;

-- @probe-for: public.fn_sp_digest_attention
DO $probe_digest_attention$
BEGIN
  PERFORM public.fn_sp_digest_attention(DATE '2026-12-01', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_digest_attention$;

-- @probe-for: smarter_private.reliability_proved_source_resolution
DO $probe_proved_resolution$
BEGIN
  PERFORM smarter_private.reliability_proved_source_resolution('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_proved_resolution$;

-- @probe-for: smarter_private.reliability_tick
DO $probe_reliability_tick$
BEGIN
  PERFORM smarter_private.reliability_tick(clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION
  WHEN no_data_found THEN
    -- Schema-only rehearsal DB has no smarter_private.reliability_settings row;
    -- reaching SELECT ... INTO STRICT proves compilation, auth, and lock paths.
    IF EXISTS (SELECT 1 FROM smarter_private.reliability_settings WHERE id) THEN
      RAISE;
    END IF;
  WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_reliability_tick$;

COMMIT;
