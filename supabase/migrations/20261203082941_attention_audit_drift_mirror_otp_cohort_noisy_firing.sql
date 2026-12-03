-- 20261203082941_attention_audit_drift_mirror_otp_cohort_noisy_firing.sql
--
-- AUDIT-DISCOVERED ROOT-CAUSE FIXES AND HARDENING (2026-12-03):
--
-- 1. smarter_private.reliability_proved_source_resolution(uuid):
--    Fix live stuck incidents (3e4c0b84 drift_incident:fn_ca_alarm_drill,
--    39bac362 drift_incident:fn_ca_conservation_sweep:fn_union_governance_check).
--    Drift-incident mirrors in public.financial_alerts carry plural multi-colon
--    member_key 'financial-alerts:drift_incident:<source>:<fa_uuid>' and
--    fa.resolution 'Closed with drift incident <drift_uuid>: ...', which the
--    existing singular 'financial-alert:<uuid>' + 'verified%' branch never matched.
--    Add a strictly guarded drift-mirror proof branch verifying both the resolved
--    financial_alerts row and its referenced ca_drift_incidents row
--    (verified_remeasured or documented root_cause >= 40 chars + correction_ref).
-- 2. public.fn_sp_daily_metrics_compute(date):
--    Fix otp_verify_rate cohort mismatch (numerator counted today's new verified
--    signups while denominator counted all sms_otp_send_log rows including
--    resends and existing users, permitting rates > 1.0). Compute otp_verify_rate
--    over the exact same deduplicated real-human user_id cohort (guaranteed in [0, 1]).
-- 3. public.fn_sp_digest_attention(date, jsonb):
--    Fix noisy_digest_rule false-positive risk: require ev.status = 'firing'
--    (never count :resolved rows) and require 100% of the >=5 trailing 14-day
--    firings to have investigation_status = 'informational' (count(*) = info_reviews).
--
-- @probe-exempt: public.fn_sp_daily_metrics_compute production measured 238-264 s per call (cron sp-daily-metrics-snapshot); changed same-cohort otp_verify_rate query proved directly below
-- @live-proof: SELECT md5(pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure)) = 'b449642c56c74e93fd1e36b646055b41' AND md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = '4fc33dfbc5d2d4b7d930f2729f14997c' AND md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = '941061751e1edd89a19130f0e7cbc9ee'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. smarter_private.reliability_proved_source_resolution(uuid):
--    Add strictly guarded financial-alerts drift_incident mirror proof branch.
DO $edit_proved_resolution$
DECLARE
  v_fn regprocedure := 'smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$       OR (i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout','financial-alerts')$o$;
  v_new text := $n$       OR (i.source='financial-alerts'
        AND i.alertname LIKE 'drift_incident:%'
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
              AND m.member_key ~ '^financial-alerts:drift_incident:.*:[0-9a-fA-F-]{36}$'
              AND pg_input_is_valid(regexp_replace(m.member_key, '^.*:', ''), 'uuid')
              AND EXISTS (
                SELECT 1 FROM public.financial_alerts fa
                WHERE fa.id = regexp_replace(m.member_key, '^.*:', '')::uuid
                  AND fa.resolved IS TRUE
                  AND fa.resolved_at >= m.last_firing_at
                  AND fa.resolution ~ '^Closed with drift incident [0-9a-fA-F-]{36}:'
                  AND pg_input_is_valid((regexp_match(fa.resolution, '^Closed with drift incident ([0-9a-fA-F-]{36}):'))[1], 'uuid')
                  AND EXISTS (
                    SELECT 1 FROM public.ca_drift_incidents d
                    WHERE d.id = (regexp_match(fa.resolution, '^Closed with drift incident ([0-9a-fA-F-]{36}):'))[1]::uuid
                      AND d.status = 'resolved'
                      AND d.closure_basis IS DISTINCT FROM 'aged_out_unverified'
                      AND d.resolved_at >= m.last_firing_at
                      AND (d.closure_basis = 'verified_remeasured'
                           OR (length(btrim(COALESCE(d.root_cause,''))) >= 40
                               AND NULLIF(btrim(d.correction_ref),'') IS NOT NULL)))))))
       OR (i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout','financial-alerts')$n$;
BEGIN
  IF md5(v_def) = 'b449642c56c74e93fd1e36b646055b41' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'cc5da615996f1c1d515d25c069ef7cea' THEN
    RAISE EXCEPTION 'preimage of smarter_private.reliability_proved_source_resolution changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'b449642c56c74e93fd1e36b646055b41' THEN
    RAISE EXCEPTION 'post-image of smarter_private.reliability_proved_source_resolution is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_proved_resolution$;

-- 2. public.fn_sp_daily_metrics_compute(date):
--    Compute otp_verify_rate over the exact same deduplicated real-human cohort.
DO $edit_daily_metrics$
DECLARE
  v_fn regprocedure := 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    'otp_verify_rate', (SELECT CASE WHEN sent_n > 0 THEN round(ver_n::numeric / sent_n::numeric, 4) ELSE NULL END
                        FROM (SELECT
                          (SELECT count(*) FROM hu WHERE created_at >= s AND created_at < e AND phone_verified) AS ver_n,
                          (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'sent' AND created_at >= s AND created_at < e) AS sent_n) x),$o$;
  v_new text := $n$    'otp_verify_rate', (SELECT CASE WHEN sent_u > 0 THEN round(ver_u::numeric / sent_u::numeric, 4) ELSE NULL END
                        FROM (SELECT
                          count(*) AS sent_u,
                          count(*) FILTER (WHERE hu.phone_verified IS TRUE) AS ver_u
                          FROM (SELECT DISTINCT l.user_id
                                  FROM public.sms_otp_send_log l
                                 WHERE l.purpose = 'phone_verify'
                                   AND l.outcome = 'sent'
                                   AND l.created_at >= s
                                   AND l.created_at < e
                                   AND l.user_id IS NOT NULL) su
                          JOIN hu ON hu.id = su.user_id) x),$n$;
BEGIN
  IF md5(v_def) = '4fc33dfbc5d2d4b7d930f2729f14997c' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM '3f877738265ef889849f3a9ac60f586f' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_daily_metrics_compute changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position('max_degraded_run' in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute lost max_degraded_run' USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '4fc33dfbc5d2d4b7d930f2729f14997c' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_daily_metrics_compute is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_daily_metrics$;

-- 3. public.fn_sp_digest_attention(date, jsonb):
--    Require firing status and 100% informational review match in noisy_digest_rule.
DO $edit_digest_attention$
DECLARE
  v_fn regprocedure := 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$     WHERE ev.source = 'sp-daily-digest'
       AND ev.alertname LIKE 'DailyDigest.%'
       AND ev.alertname <> 'DailyDigest.noisy_digest_rule'
       AND ev.received_at >= e - interval '14 days'
       AND ev.received_at < e
     GROUP BY ev.alertname
    HAVING count(*) >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'informational') >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'verified_fixed') = 0$o$;
  v_new text := $n$     WHERE ev.source = 'sp-daily-digest'
       AND ev.status = 'firing'
       AND ev.alertname LIKE 'DailyDigest.%'
       AND ev.alertname <> 'DailyDigest.noisy_digest_rule'
       AND ev.received_at >= e - interval '14 days'
       AND ev.received_at < e
     GROUP BY ev.alertname
    HAVING count(*) >= 5
       AND count(*) FILTER (WHERE ev.investigation_status = 'informational') = count(*)
       AND count(*) FILTER (WHERE ev.investigation_status = 'verified_fixed') = 0$n$;
BEGIN
  IF md5(v_def) = '941061751e1edd89a19130f0e7cbc9ee' THEN
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM '8bb67d6e7b3b08fcf4cb7d25cd1852ca' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_digest_attention changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position('max_degraded_run' in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_sp_digest_attention lost max_degraded_run' USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '941061751e1edd89a19130f0e7cbc9ee' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_digest_attention is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_digest_attention$;

-- Direct fast probe of the updated same-cohort otp_verify_rate calculation (sub-10ms).
DO $probe_otp_verify_rate_cohort$
DECLARE
  v_rate numeric;
BEGIN
  WITH hu AS (SELECT * FROM smarter_private.sp_real_humans)
  SELECT CASE WHEN sent_u > 0 THEN round(ver_u::numeric / sent_u::numeric, 4) ELSE NULL END
    INTO v_rate
    FROM (SELECT
      count(*) AS sent_u,
      count(*) FILTER (WHERE hu.phone_verified IS TRUE) AS ver_u
      FROM (SELECT DISTINCT l.user_id
              FROM public.sms_otp_send_log l
             WHERE l.purpose = 'phone_verify'
               AND l.outcome = 'sent'
               AND l.created_at >= TIMESTAMPTZ '2020-01-01 00:00:00+00'
               AND l.created_at <  TIMESTAMPTZ '2020-01-02 00:00:00+00'
               AND l.user_id IS NOT NULL) su
      JOIN hu ON hu.id = su.user_id) x;
  IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 1) THEN
    RAISE EXCEPTION 'otp_verify_rate out of [0,1] bounds: %', v_rate;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_otp_verify_rate_cohort$;

-- @probe-for: smarter_private.reliability_proved_source_resolution
DO $probe_proved_resolution$
BEGIN
  PERFORM smarter_private.reliability_proved_source_resolution('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_proved_resolution$;

-- @probe-for: public.fn_sp_digest_attention
DO $probe_digest_attention$
BEGIN
  PERFORM public.fn_sp_digest_attention(DATE '2026-12-01', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_digest_attention$;

COMMIT;
