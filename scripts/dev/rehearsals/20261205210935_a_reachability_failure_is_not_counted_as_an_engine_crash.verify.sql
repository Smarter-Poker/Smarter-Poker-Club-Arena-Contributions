-- Verify query for migration 20261205210935 (a reachability failure is not
-- counted as an engine crash). Run it against the schema-only rehearsal copy:
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.verify.sql --wait
--
-- (from the pushed branch that carries the migration; never against
-- production: CLAUDE.md section 2 rules 3 and 7, and 11.5. The block refuses
-- a database that holds incidents or crash events.)
--
-- WHAT IT PROVES, through the copy's real watch step, grouping trigger,
-- recorder and counting view, on the drill watch key with made-up readings:
--   A. an outage that has not recovered counts as 'open', and its incident is
--      class engine_crash in an engine_crash group (the page is untouched);
--   B. the same instance answering again with continuous uptime records
--      same_instance_kept_serving with the instance, uptimes and numbered
--      probe samples, appends one engine_crash_outcome event to the incident,
--      leaves the crash event's own probe evidence in place, and the single
--      recovery follow-up is still written for the incident;
--   C. a host alert that opens inside the 15 minutes still joins the same
--      group (one message per episode) and counts as the episode's outcome;
--   D. an outcome is written once: a second record, an UPDATE and a DELETE
--      are all refused, and an unknown outcome is not recorded;
--   E. another instance id with a long uptime records
--      endpoint_recovered_unconfirmed;
--   F. a new boot that ends an announced outage records confirmed_restart on
--      both records, and the host alert of that episode then counts as a
--      confirmed restart while the earlier reachability incident keeps its own;
--   G. no client role can read the outcomes, and the watch step keeps its
--      service-only grant.
--
-- ONE self-undoing block: the checks run in an inner block that always ends
-- in an exception, so every fixture and every write is undone, and the outer
-- handler prints that exception as a NOTICE. Read the last NOTICE:
--   NOTICE:  VERIFY PASSED ...          every check held
--   NOTICE:  VERIFY FAILED: <check>     a check did not hold
--   NOTICE:  VERIFY COULD NOT RUN: ...  the fixtures could not be built here
--   NOTICE:  VERIFY ERROR: ...          the script itself failed
-- scripts/ci/run-rehearsal-verify.sh fails the step on the last three.

DO $verify$
BEGIN
<<checks>>
DECLARE
  v_t timestamptz := clock_timestamp();
  v_checks int := 0;
  v_i1 uuid; v_i2 uuid; v_i3 uuid;
  v_e1 bigint; v_e2 bigint; v_e3 bigint; v_restart bigint;
  v_result jsonb;
  v_txt text;
  v_group text;
  v_n int;
  v_refused boolean;
  r record;

BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_incidents)
     OR EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: this database holds incidents or crash events; it is not the schema-only copy';
  END IF;
  BEGIN
    INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
    -- The controller settings the copy has no row for (observe mode: the
    -- follow-up is queued and nothing is sent).
    INSERT INTO smarter_private.reliability_settings
      (id, mutation_paused, notify_mode, owner_user_id, system_sender_id, conversation_id, max_dm_per_hour, reminder_hours)
    VALUES (true, true, 'observe', '47965354-0e56-43ef-931c-ddaab82af765',
            'eeeeeeee-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000002', 6, 6)
    ON CONFLICT (id) DO UPDATE SET notify_mode = 'observe', mutation_paused = true;
    -- The incident the outage's own alert opened, as the intake links it.
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('verify-1', 'engine_crash', 'EngineUnreachable (engine crash)', 'critical', 'engine-crash-alarm', 'EngineUnreachable',
            'engine_crash|EngineUnreachable', v_t, v_t, v_t)
    RETURNING id, group_key INTO v_i1, v_group;
    INSERT INTO smarter_private.reliability_observations (incident_id, inbox_event_id, status, severity, observed_at)
    VALUES (v_i1, 900001, 'firing', 'critical', v_t);
    INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe, alert_event_id)
    VALUES ('drill', 'outage', v_t, 'verify-continuous',
            '{"kind":"health_probe_failed","headline":"the external health check failed"}',
            '{"error":"SSL connection timeout","failures":3,"diagnosis":"instance verify-continuous updated its table leases 2 seconds before detection"}',
            900001)
    RETURNING id INTO v_e1;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: the fixture incident and crash event could not be created (%: %)', SQLSTATE, SQLERRM;
  END;

  -- A. Open: still an engine_crash incident in an engine_crash group.
  IF v_group NOT LIKE 'engine\_crash|%' OR v_group = 'engine_crash|EngineUnreachable' THEN
    RAISE EXCEPTION 'VERIFY FAILED: A the grouping trigger did not give the incident an engine_crash episode key (%)', v_group;
  END IF;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i1;
  IF r.crash_event_id IS DISTINCT FROM v_e1 OR r.outcome IS NOT NULL OR r.counted_as IS DISTINCT FROM 'open' OR r.is_drill THEN
    RAISE EXCEPTION 'VERIFY FAILED: A an unrecovered outage reads event %, outcome %, counted_as %', r.crash_event_id, r.outcome, r.counted_as;
  END IF;
  v_checks := v_checks + 2;

  -- B. The same instance answers again with continuous uptime.
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'verify-continuous', uptime_s = 240, down_since = v_t, down_failures = 3,
         down_event_id = v_e1, down_alert_id = NULL, pending_resolves = '[]',
         last_result = jsonb_build_object('ok', false, 'at', v_t, 'failure_samples', jsonb_build_array(
           jsonb_build_object('attempt', 1, 'at', v_t, 'error', 'SSL connection timeout', 'elapsed_ms', 1003),
           jsonb_build_object('attempt', 2, 'at', v_t, 'error', 'SSL connection timeout', 'elapsed_ms', 1004),
           jsonb_build_object('attempt', 3, 'at', v_t, 'error', 'SSL connection timeout', 'elapsed_ms', 1002)))
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"verify-continuous","uptime":281},"http_status":200,"elapsed_ms":212}', v_t + interval '41 seconds');
  IF (v_result->>'recovered_same_instance')::bigint IS DISTINCT FROM v_e1 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the step did not report a same-instance recovery (%)', v_result;
  END IF;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_e1;
  IF r.outcome IS DISTINCT FROM 'same_instance_kept_serving' OR r.decided_by IS DISTINCT FROM 'watch'
     OR r.decided_at IS DISTINCT FROM v_t + interval '41 seconds'
     OR r.evidence->>'instance' IS DISTINCT FROM 'verify-continuous' OR r.evidence->>'previous_instance' IS DISTINCT FROM 'verify-continuous'
     OR r.evidence->>'uptime_s' IS DISTINCT FROM '281' OR r.evidence->>'previous_uptime_s' IS DISTINCT FROM '240'
     OR r.evidence->>'seconds_since_last_healthy_read' IS DISTINCT FROM '41' OR r.evidence->>'failures' IS DISTINCT FROM '3'
     OR jsonb_array_length(r.evidence->'failure_samples') IS DISTINCT FROM 3
     OR r.evidence#>>'{failure_samples,1,elapsed_ms}' IS DISTINCT FROM '1004' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the outcome row is % by % with evidence %', r.outcome, r.decided_by, r.evidence;
  END IF;
  SELECT count(*), max(x.detail->>'reason') INTO v_n, v_txt
    FROM smarter_private.reliability_incident_events x
   WHERE x.incident_id = v_i1 AND x.kind = 'engine_crash_outcome'
     AND x.detail->>'outcome' = 'same_instance_kept_serving' AND (x.detail->>'crash_event_id')::bigint = v_e1
     AND x.detail#>>'{evidence,instance}' = 'verify-continuous';
  IF v_n <> 1 OR v_txt IS DISTINCT FROM 'public reachability failed; the same engine instance kept serving and did not restart' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the incident holds % engine_crash_outcome events (reason %)', v_n, v_txt;
  END IF;
  SELECT probe->>'error', probe->>'diagnosis' INTO v_txt, v_group FROM smarter_private.ca_engine_crash_events WHERE id = v_e1;
  IF v_txt IS DISTINCT FROM 'SSL connection timeout' OR v_group NOT LIKE '%updated its table leases 2 seconds%' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the crash event lost its detection evidence (% / %)', v_txt, v_group;
  END IF;
  -- The single recovery follow-up is still written for the incident, after the outcome.
  SELECT n.body INTO v_txt
    FROM smarter_private.ca_engine_crash_events e
    JOIN smarter_private.reliability_notifications n ON n.id = e.followup_notification_id
   WHERE e.id = v_e1 AND n.incident_id = v_i1;
  IF v_txt IS NULL OR v_txt NOT LIKE '%ENGINE HEALTH ENDPOINT RECOVERED%' OR v_txt NOT LIKE '%continuous uptime%' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the recovery follow-up was not written for the incident (%)', left(coalesce(v_txt, 'none'), 200);
  END IF;
  v_checks := v_checks + 1;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i1;
  IF r.outcome IS DISTINCT FROM 'same_instance_kept_serving' OR r.counted_as IS DISTINCT FROM 'same_instance_kept_serving'
     OR (SELECT incident_class FROM smarter_private.reliability_incidents WHERE id = v_i1) <> 'engine_crash' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the incident counts as % (outcome %)', r.counted_as, r.outcome;
  END IF;
  v_checks := v_checks + 5;

  -- C. A host alert inside the 15 minutes joins the same group and counts as the episode's outcome.
  SELECT group_key INTO v_group FROM smarter_private.reliability_incidents WHERE id = v_i1;
  INSERT INTO smarter_private.reliability_incidents
    (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('verify-2', 'engine_crash', 'EngineDown (engine crash)', 'critical', 'alertmanager', 'EngineDown',
          'engine_crash|EngineDown', v_t, v_t, v_t)
  RETURNING id INTO v_i2;
  IF (SELECT group_key FROM smarter_private.reliability_incidents WHERE id = v_i2) IS DISTINCT FROM v_group THEN
    RAISE EXCEPTION 'VERIFY FAILED: C a second engine_crash incident did not join the open group %', v_group;
  END IF;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i2;
  IF r.crash_event_id IS NOT NULL OR r.outcome IS NOT NULL OR r.episode_outcome IS DISTINCT FROM 'same_instance_kept_serving'
     OR r.counted_as IS DISTINCT FROM 'same_instance_kept_serving' THEN
    RAISE EXCEPTION 'VERIFY FAILED: C the host alert reads outcome %, episode %, counted_as %', r.outcome, r.episode_outcome, r.counted_as;
  END IF;
  v_checks := v_checks + 2;

  -- D. Written once.
  IF smarter_private.ca_engine_crash_record_outcome(v_e1, 'confirmed_restart', '{}'::jsonb, 'verify') THEN
    RAISE EXCEPTION 'VERIFY FAILED: D a second outcome was accepted for one event';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE smarter_private.ca_engine_crash_outcomes SET outcome = 'confirmed_restart' WHERE event_id = v_e1;
  EXCEPTION WHEN raise_exception THEN v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: D an outcome could be overwritten'; END IF;
  v_refused := false;
  BEGIN
    DELETE FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_e1;
  EXCEPTION WHEN raise_exception THEN v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: D an outcome could be deleted'; END IF;
  SET LOCAL client_min_messages = error;  -- the recorder warns about the refused value below
  IF smarter_private.ca_engine_crash_record_outcome(v_e1, 'not-an-outcome', '{}'::jsonb, 'verify')
     OR smarter_private.ca_engine_crash_record_outcome(-1, 'confirmed_restart', '{}'::jsonb, 'verify') THEN
    RAISE EXCEPTION 'VERIFY FAILED: D the recorder accepted an unknown outcome or a missing event';
  END IF;
  SET LOCAL client_min_messages = notice;
  IF (SELECT count(*) FROM smarter_private.reliability_incident_events x WHERE x.incident_id = v_i1 AND x.kind = 'engine_crash_outcome') <> 1
     OR (SELECT outcome FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_e1) <> 'same_instance_kept_serving' THEN
    RAISE EXCEPTION 'VERIFY FAILED: D a refused record still changed the outcome or the incident';
  END IF;
  v_checks := v_checks + 5;

  -- E. Another instance id with a long uptime: reachable, continuity unconfirmed.
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe)
  VALUES ('drill', 'outage', v_t, 'verify-a', '{"kind":"health_probe_failed"}', '{"http_status":502,"failures":2}')
  RETURNING id INTO v_e2;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'verify-a', uptime_s = 240, down_since = v_t, down_failures = 2,
         down_event_id = v_e2, down_alert_id = NULL, pending_resolves = '[]', last_result = '{}'
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"verify-b","uptime":9000},"http_status":200}', v_t + interval '41 seconds');
  IF (v_result->>'recovered_endpoint')::bigint IS DISTINCT FROM v_e2
     OR (SELECT outcome FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_e2) IS DISTINCT FROM 'endpoint_recovered_unconfirmed' THEN
    RAISE EXCEPTION 'VERIFY FAILED: E an unconfirmed recovery recorded % (%)',
      (SELECT outcome FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_e2), v_result;
  END IF;
  v_checks := v_checks + 1;

  -- F. A new boot ends an announced outage.
  INSERT INTO smarter_private.reliability_incidents
    (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('verify-3', 'engine_crash', 'EngineUnreachable (engine crash)', 'critical', 'engine-crash-alarm', 'EngineUnreachable',
          'engine_crash|EngineUnreachable', v_t, v_t, v_t)
  RETURNING id INTO v_i3;
  INSERT INTO smarter_private.reliability_observations (incident_id, inbox_event_id, status, severity, observed_at)
  VALUES (v_i3, 900003, 'firing', 'critical', v_t);
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('drill', 'outage', v_t, 'verify-old', '{"kind":"health_probe_failed"}', '{"http_status":502,"failures":4}', 900003)
  RETURNING id INTO v_e3;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'verify-old', uptime_s = 500, down_since = v_t, down_failures = 4,
         down_event_id = v_e3, down_alert_id = NULL, pending_resolves = '[]', last_result = '{}'
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"verify-new","uptime":12},"http_status":200}', v_t + interval '60 seconds');
  v_restart := (v_result->>'restart')::bigint;
  IF v_restart IS NULL
     OR (SELECT count(*) FROM smarter_private.ca_engine_crash_outcomes o
          WHERE o.event_id IN (v_e3, v_restart) AND o.outcome = 'confirmed_restart'
            AND o.evidence->>'instance' = 'verify-new' AND o.evidence->>'previous_instance' = 'verify-old'
            AND (o.evidence->>'restart_event')::bigint = v_restart) <> 2 THEN
    RAISE EXCEPTION 'VERIFY FAILED: F a new boot did not record confirmed_restart on both records (%)', v_result;
  END IF;
  IF (SELECT count(*) FROM smarter_private.reliability_incident_events x
       WHERE x.incident_id = v_i3 AND x.kind = 'engine_crash_outcome' AND x.detail->>'outcome' = 'confirmed_restart'
         AND x.detail->>'reason' = 'confirmed engine restart: a new engine process answered after the stop') <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED: F the restarted incident did not receive its outcome event';
  END IF;
  SELECT string_agg(v.counted_as, ',' ORDER BY v.first_observed_at, v.alertname, v.counted_as) INTO v_txt
    FROM smarter_private.ca_engine_crash_incident_outcomes v;
  IF (SELECT counted_as FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i3) IS DISTINCT FROM 'confirmed_restart'
     OR (SELECT counted_as FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i2) IS DISTINCT FROM 'confirmed_restart'
     OR (SELECT counted_as FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i1) IS DISTINCT FROM 'same_instance_kept_serving'
     OR (SELECT count(*) FROM smarter_private.ca_engine_crash_incident_outcomes) <> 3
     OR (SELECT count(DISTINCT group_key) FROM smarter_private.reliability_incidents) <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED: F the episode counts as % across % group(s)', v_txt,
      (SELECT count(DISTINCT group_key) FROM smarter_private.reliability_incidents);
  END IF;
  v_checks := v_checks + 3;

  -- G. Who may read and run.
  IF has_table_privilege('anon', 'smarter_private.ca_engine_crash_outcomes', 'SELECT')
     OR has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_outcomes', 'SELECT')
     OR has_table_privilege('anon', 'smarter_private.ca_engine_crash_incident_outcomes', 'SELECT')
     OR has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_incident_outcomes', 'SELECT')
     OR has_table_privilege('service_role', 'smarter_private.ca_engine_crash_outcomes', 'INSERT, UPDATE, DELETE')
     OR NOT has_table_privilege('service_role', 'smarter_private.ca_engine_crash_incident_outcomes', 'SELECT')
     OR has_function_privilege('anon', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.ca_engine_crash_record_outcome(bigint,text,jsonb,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY FAILED: G a grant is wider or narrower than intended';
  END IF;
  v_checks := v_checks + 1;

  RAISE EXCEPTION 'VERIFY PASSED: % checks held; a reachability failure keeps its engine_crash page and group and counts as same_instance_kept_serving, a new boot counts as confirmed_restart, and an outcome is written once (nothing was kept)', v_checks;
END checks;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'VERIFY %' THEN
    RAISE NOTICE '%', SQLERRM;
  ELSE
    RAISE NOTICE 'VERIFY ERROR: % (%)', SQLERRM, SQLSTATE;
  END IF;
END
$verify$;
