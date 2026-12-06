-- Verify query for migration 20261206055414 (engine crash outcomes reach owner,
-- digest, and resolution proof). Run against the schema-only rehearsal copy:
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261206055414_engine_crash_outcomes_reach_owner_digest_and_resolution.verify.sql --wait

DO $verify$
BEGIN
<<checks>>
DECLARE
  v_t timestamptz := date_trunc('second', clock_timestamp()) - interval '30 minutes';
  v_checks int := 0;
  v_f bigint;
  v_r bigint;
  v_proof jsonb;
  v_ev bigint;
  v_inc uuid;
  v_owner uuid;
  v_owner_json jsonb;
  v_txt text;
  v_notif bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_incidents)
     OR EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events)
     OR EXISTS (SELECT 1 FROM public.probe_heartbeats) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: database holds rows; not a schema-only rehearsal copy';
  END IF;

  -- A. fn_sp_original_alert_proof verifies engine-crash-alarm :resolved twins.
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload, received_at, last_received_at)
  VALUES ('engine-crash-alarm', 'verify-eca-twin-1', 'EngineUnreachable', 'firing', 'critical',
          '{"labels":{"alertname":"EngineUnreachable"}}'::jsonb, v_t, v_t)
  RETURNING id INTO v_f;
  v_proof := public.fn_sp_original_alert_proof(v_f);
  IF (v_proof->>'verified')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'VERIFY FAILED: A un-resolved firing verified early: %', v_proof;
  END IF;
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload, received_at, last_received_at)
  VALUES ('engine-crash-alarm', 'verify-eca-twin-1:resolved', 'EngineUnreachable', 'resolved', 'critical',
          jsonb_build_object('resolves', 'verify-eca-twin-1', 'resolved_at', v_t + interval '45 seconds'),
          v_t + interval '45 seconds', v_t + interval '45 seconds')
  RETURNING id INTO v_r;
  v_proof := public.fn_sp_original_alert_proof(v_f);
  IF (v_proof->>'verified')::boolean IS DISTINCT FROM true
     OR v_proof->>'kind' IS DISTINCT FROM 'engine_crash_alarm_resolved' THEN
    RAISE EXCEPTION 'VERIFY FAILED: A resolved twin did not verify: %', v_proof;
  END IF;
  v_checks := v_checks + 2;

  -- B. ca_engine_crash_render_event renders Outcome and Player path, and
  --    fn_reliability_incident_for_owner returns status_change + engine_crash_outcome.
  INSERT INTO smarter_private.reliability_incidents
    (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('verify-owner-1', 'engine_crash', 'EngineUnreachable (verify)', 'critical', 'engine-crash-alarm', 'EngineUnreachable',
          'engine_crash|VerifyOwner', v_t, v_t + interval '45 seconds', v_t)
  RETURNING id INTO v_inc;
  INSERT INTO smarter_private.reliability_observations (incident_id, inbox_event_id, status, severity, observed_at)
  VALUES (v_inc, v_f, 'firing', 'critical', v_t);
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '20 seconds', v_t, v_t + interval '41 seconds',
          'verify-inst-1', '{"kind":"health_probe_failed","headline":"external health check failed"}',
          '{"failures":3,"error":"SSL timeout"}', v_f)
  RETURNING id INTO v_ev;
  INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, decided_by)
  VALUES (v_ev, 'same_instance_kept_serving', 'watch-step');
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 800, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '90 seconds');

  v_txt := smarter_private.ca_engine_crash_render_event(v_ev, v_inc, NULL);
  IF position('Outcome: same engine instance kept serving' in v_txt) = 0
     OR position('Player path: player connection unobserved during this interval.' in v_txt) = 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B render_event missing Outcome or Player path: %', v_txt;
  END IF;

  INSERT INTO smarter_private.reliability_notifications (incident_id, seq, kind, request_id, body, state)
  VALUES (v_inc, 1, 'escalation', '00000000-0000-4000-8000-000000000001'::uuid, 'OLD ESCALATION BODY', 'persisted_in_messenger')
  RETURNING id INTO v_notif;
  INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id) VALUES (v_notif, v_inc);

  INSERT INTO smarter_private.reliability_notifications (incident_id, seq, kind, request_id, body, state)
  VALUES (v_inc, 2, 'status_change', '00000000-0000-4000-8000-000000000002'::uuid, 'FRESH RECOVERY BODY', 'persisted_in_messenger')
  RETURNING id INTO v_notif;
  INSERT INTO smarter_private.reliability_notification_incidents (notification_id, incident_id) VALUES (v_notif, v_inc);

  SELECT coalesce(
           (SELECT owner_user_id FROM smarter_private.reliability_settings LIMIT 1),
           '47965354-0e56-43ef-931c-ddaab82af765'::uuid)
    INTO v_owner;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner::text, 'role', 'authenticated')::text, true);
  v_owner_json := public.fn_reliability_incident_for_owner(v_inc);
  IF v_owner_json->>'handoff' IS DISTINCT FROM 'FRESH RECOVERY BODY'
     OR v_owner_json#>>'{engine_crash_outcome,counted_as}' IS DISTINCT FROM 'same_instance_kept_serving'
     OR v_owner_json#>>'{engine_crash_outcome,player_path}' IS DISTINCT FROM 'unobserved' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B owner incident payload unexpected: %', v_owner_json;
  END IF;
  v_checks := v_checks + 2;

  RAISE EXCEPTION 'VERIFY PASSED: % checks held across twin resolution proof, render_event, and owner incident payload (nothing was kept)', v_checks;
END checks;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'VERIFY %' THEN
    RAISE NOTICE '%', SQLERRM;
  ELSE
    RAISE NOTICE 'VERIFY ERROR: % (%)', SQLERRM, SQLSTATE;
  END IF;
END
$verify$;
