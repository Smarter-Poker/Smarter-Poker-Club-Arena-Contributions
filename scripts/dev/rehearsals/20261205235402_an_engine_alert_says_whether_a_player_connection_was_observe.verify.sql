-- Verify query for migration 20261205235402 (an engine alert says whether a
-- player connection was observed). Run it against the schema-only rehearsal
-- copy:
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261205235402_an_engine_alert_says_whether_a_player_connection_was_observe.verify.sql --wait
--
-- (from the pushed branch that carries the migration; never against
-- production: CLAUDE.md section 2 rules 3 and 7, and 11.5. The block refuses
-- a database that holds incidents, crash events or probe heartbeats.)
--
-- WHAT IT PROVES, through the copy's real trigger on public.probe_heartbeats,
-- recorder, append-only guard and counting view, with made-up crash events
-- and probe samples:
--   A. a recovered alerted event with no later probe sample reads 'pending';
--   B. the first sample after a 41 second interval with none inside records
--      'unobserved' with the samples before and after it and the words
--      "player connection unobserved during this interval", appends exactly
--      one engine_crash_player_path event to the incident, and the view
--      carries it; the crash event row and its outcome are not touched;
--   C. a host alert of the same 15-minute episode reads the episode's
--      player path;
--   D. a sample that ran inside the interval and reached a snapshot records
--      'player_connected'; nothing is written while the event is still open;
--   E. a failed sample inside records 'player_connection_failed'; a skipped
--      sample is listed and not counted;
--   F. an ok and a failed sample inside record 'mixed';
--   G. a record is written once: a second record, an UPDATE and a DELETE are
--      refused;
--   H. an event that raised no alert, a drill event and another probe's
--      heartbeat write nothing;
--   I. no client role can read the record, and the trigger is enabled.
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
  v_t timestamptz := date_trunc('second', clock_timestamp()) - interval '40 minutes';
  v_checks int := 0;
  v_i1 uuid; v_i2 uuid;
  v_g1 text; v_g2 text;
  v_gap bigint; v_in bigint; v_fail bigint; v_mixed bigint; v_quiet bigint; v_drill bigint;
  v_before_id bigint; v_after_id bigint;
  v_cause_before jsonb; v_cause_after jsonb;
  v_n int;
  v_txt text;
  v_refused boolean;
  r record;
  p smarter_private.ca_engine_crash_player_path;
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_incidents)
     OR EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events)
     OR EXISTS (SELECT 1 FROM public.probe_heartbeats) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: this database holds incidents, crash events or probe heartbeats; it is not the schema-only copy';
  END IF;
  BEGIN
    INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
    VALUES ('table-socket-probe', 'ok', 951,
            '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":608},"pick_table":{"table_id":"eada5d25-cd07-4dbc-a492-1bfca4594926"}}}',
            v_t - interval '168 seconds')
    RETURNING id INTO v_before_id;
    -- The incident the outage's own alert opened, as the intake links it.
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('verify-path-1', 'engine_crash', 'EngineUnreachable (engine crash)', 'critical', 'engine-crash-alarm', 'EngineUnreachable',
            'engine_crash|EngineUnreachable', v_t, v_t, v_t)
    RETURNING id, group_key INTO v_i1, v_g1;
    INSERT INTO smarter_private.reliability_observations (incident_id, inbox_event_id, status, severity, observed_at)
    VALUES (v_i1, 910001, 'firing', 'critical', v_t);
    INSERT INTO smarter_private.ca_engine_crash_events
      (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
    VALUES ('live', 'outage', v_t + interval '26 seconds', v_t, v_t + interval '41 seconds', 'verify-gap',
            '{"kind":"health_probe_failed","headline":"the external health check failed"}',
            '{"error":"SSL connection timeout","failures":3}', 910001)
    RETURNING id, cause INTO v_gap, v_cause_before;
    -- A host alert that opens inside the same fifteen minutes names no crash event of its own.
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('verify-path-2', 'engine_crash', 'EngineDown (engine crash)', 'critical', 'alertmanager', 'EngineDown',
            'engine_crash|EngineDown', v_t + interval '30 seconds', v_t + interval '30 seconds', v_t + interval '30 seconds')
    RETURNING id, group_key INTO v_i2, v_g2;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: the fixture incidents, crash event and probe sample could not be created (%: %)', SQLSTATE, SQLERRM;
  END;

  -- A. Recovered, alerted, no later sample yet: pending.
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i1;
  IF r.crash_event_id IS DISTINCT FROM v_gap OR r.player_path IS DISTINCT FROM 'pending'
     OR r.player_path_samples_inside IS NOT NULL OR r.player_path_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: A a recovered event with no later sample reads event %, player_path %', r.crash_event_id, r.player_path;
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path) THEN
    RAISE EXCEPTION 'VERIFY FAILED: A a record exists before any later sample arrived';
  END IF;
  v_checks := v_checks + 2;

  -- H (first half). Events that must never be recorded, and another probe's heartbeat.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe)
  VALUES ('live', 'restart', v_t + interval '26 seconds', v_t, v_t + interval '17 seconds', 'verify-quiet',
          '{"kind":"shutdown_signal"}', '{"uptime_s":40}')
  RETURNING id INTO v_quiet;
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('drill', 'outage', v_t + interval '26 seconds', v_t, v_t + interval '41 seconds', 'verify-drill',
          '{"kind":"health_probe_failed"}', '{"failures":3}', 910002)
  RETURNING id INTO v_drill;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('login-probe', 'ok', 1070, '{}', v_t + interval '120 seconds');
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path) THEN
    RAISE EXCEPTION 'VERIFY FAILED: H a heartbeat of another probe wrote a player-path record';
  END IF;
  v_checks := v_checks + 1;

  -- B. The first table-socket-probe sample after the interval writes the record.
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 913,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":573}}}', v_t + interval '132 seconds')
  RETURNING id INTO v_after_id;
  SELECT * INTO p FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_gap;
  IF NOT FOUND OR p.observation <> 'unobserved' OR p.samples_inside <> 0 OR p.decided_by <> 'probe-sample'
     OR p.decided_at IS DISTINCT FROM v_t + interval '132 seconds'
     OR p.interval_from <> v_t OR p.interval_to <> v_t + interval '41 seconds'
     OR p.evidence->>'statement' IS DISTINCT FROM 'player connection unobserved during this interval'
     OR p.evidence->>'interval_seconds' IS DISTINCT FROM '41.0'
     OR (p.evidence#>>'{sample_before,heartbeat_id}')::bigint IS DISTINCT FROM v_before_id
     OR p.evidence#>>'{sample_before,status}' IS DISTINCT FROM 'ok'
     OR p.evidence#>>'{sample_before,snapshot_ms}' IS DISTINCT FROM '608'
     OR p.evidence#>>'{sample_before,ended_seconds_before_interval}' IS DISTINCT FROM '168.0'
     OR p.evidence#>>'{sample_before,table_id}' IS DISTINCT FROM 'eada5d25-cd07-4dbc-a492-1bfca4594926'
     OR (p.evidence#>>'{sample_after,heartbeat_id}')::bigint IS DISTINCT FROM v_after_id
     OR p.evidence#>>'{sample_after,started_seconds_after_interval}' IS DISTINCT FROM '90.1'
     OR jsonb_array_length(p.evidence->'samples') <> 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the record of an interval with no sample inside is %', to_jsonb(p);
  END IF;
  SELECT count(*), max(x.detail->>'reason') INTO v_n, v_txt
    FROM smarter_private.reliability_incident_events x
   WHERE x.incident_id = v_i1 AND x.kind = 'engine_crash_player_path'
     AND x.detail->>'observation' = 'unobserved' AND (x.detail->>'crash_event_id')::bigint = v_gap
     AND (x.detail#>>'{evidence,sample_after,heartbeat_id}')::bigint = v_after_id;
  IF v_n <> 1 OR v_txt IS DISTINCT FROM 'player connection unobserved during this interval' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the incident holds % engine_crash_player_path events (reason %)', v_n, v_txt;
  END IF;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i1;
  IF r.player_path IS DISTINCT FROM 'unobserved' OR r.player_path_samples_inside IS DISTINCT FROM 0
     OR r.player_path_evidence->>'statement' IS DISTINCT FROM 'player connection unobserved during this interval'
     OR r.counted_as IS DISTINCT FROM 'undecided' THEN
    RAISE EXCEPTION 'VERIFY FAILED: B the view reads player_path %, inside %, counted_as %', r.player_path, r.player_path_samples_inside, r.counted_as;
  END IF;
  SELECT cause INTO v_cause_after FROM smarter_private.ca_engine_crash_events WHERE id = v_gap;
  IF v_cause_after IS DISTINCT FROM v_cause_before
     OR EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_outcomes o WHERE o.event_id = v_gap) THEN
    RAISE EXCEPTION 'VERIFY FAILED: B recording the player path changed the crash event or wrote an outcome';
  END IF;
  v_checks := v_checks + 4;

  -- C. The host alert of the same episode reads the episode's player path.
  IF v_g1 IS DISTINCT FROM v_g2 THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: the fixture host incident did not join the episode (% / %)', v_g1, v_g2;
  END IF;
  SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_i2;
  IF r.crash_event_id IS NOT NULL OR r.player_path IS DISTINCT FROM 'unobserved' OR r.player_path_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: C the host incident reads event %, player_path %', r.crash_event_id, r.player_path;
  END IF;
  v_checks := v_checks + 1;

  -- G. Written once, never changed.
  IF smarter_private.ca_engine_crash_record_player_path(v_gap, 'verify') THEN
    RAISE EXCEPTION 'VERIFY FAILED: G a second record was accepted for one event';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE smarter_private.ca_engine_crash_player_path SET observation = 'player_connected', samples_inside = 1 WHERE event_id = v_gap;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: G a record could be overwritten'; END IF;
  v_refused := false;
  BEGIN
    DELETE FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_gap;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'VERIFY FAILED: G a record could be deleted'; END IF;
  IF smarter_private.ca_engine_crash_record_player_path(-1, 'verify') THEN
    RAISE EXCEPTION 'VERIFY FAILED: G the recorder accepted an event that does not exist';
  END IF;
  SELECT count(*) INTO v_n FROM smarter_private.reliability_incident_events x
   WHERE x.incident_id = v_i1 AND x.kind = 'engine_crash_player_path';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'VERIFY FAILED: G the incident holds % player-path events after a refused second record', v_n;
  END IF;
  v_checks := v_checks + 5;

  -- H (second half). The quiet restart and the drill were not recorded by that sample.
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path x WHERE x.event_id IN (v_quiet, v_drill)) THEN
    RAISE EXCEPTION 'VERIFY FAILED: H an event that raised no alert, or a drill, was given a record';
  END IF;
  v_checks := v_checks + 1;

  -- D. A sample inside the interval reached a snapshot; nothing is written while the event is open.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '326 seconds', v_t + interval '300 seconds', 'verify-inside',
          '{"kind":"health_probe_failed"}', '{"failures":2}', 910003)
  RETURNING id INTO v_in;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":640}}}', v_t + interval '350 seconds');
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path x WHERE x.event_id = v_in) THEN
    RAISE EXCEPTION 'VERIFY FAILED: D a record was written before the event recovered';
  END IF;
  UPDATE smarter_private.ca_engine_crash_events SET back_at = v_t + interval '400 seconds' WHERE id = v_in;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":611}}}', v_t + interval '432 seconds');
  SELECT * INTO p FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_in;
  IF NOT FOUND OR p.observation <> 'player_connected' OR p.samples_inside <> 1
     OR p.evidence#>>'{samples,0,snapshot_ms}' IS DISTINCT FROM '640'
     OR p.evidence#>>'{samples,0,position}' IS DISTINCT FROM 'inside'
     OR p.evidence->>'statement' NOT LIKE 'a player connection was observed during this interval%' THEN
    RAISE EXCEPTION 'VERIFY FAILED: D a sample inside the interval recorded %', to_jsonb(p);
  END IF;
  v_checks := v_checks + 2;

  -- E. A failed sample inside; a skipped one is listed, not counted.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '626 seconds', v_t + interval '600 seconds', 'verify-failed',
          '{"kind":"health_probe_failed"}', '{"failures":2}', 910004)
  RETURNING id INTO v_fail;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'failed', 15514,
          '{"status":"failed","failed_step":"socket","outcome":"refused","error":"the upgrade never completed (close 1006)"}',
          v_t + interval '630 seconds'),
         ('table-socket-probe', 'skipped', 366, '{"status":"skipped","reason":"maintenance_break"}', v_t + interval '660 seconds');
  UPDATE smarter_private.ca_engine_crash_events SET back_at = v_t + interval '700 seconds' WHERE id = v_fail;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '732 seconds');
  SELECT * INTO p FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_fail;
  IF NOT FOUND OR p.observation <> 'player_connection_failed' OR p.samples_inside <> 1
     OR p.evidence->>'samples_inside_skipped' IS DISTINCT FROM '1'
     OR jsonb_array_length(p.evidence->'samples') <> 2
     OR p.evidence#>>'{samples,0,outcome}' IS DISTINCT FROM 'refused'
     OR p.evidence#>>'{samples,0,failed_step}' IS DISTINCT FROM 'socket'
     OR p.evidence#>>'{samples,1,skipped_reason}' IS DISTINCT FROM 'maintenance_break' THEN
    RAISE EXCEPTION 'VERIFY FAILED: E a failed sample inside the interval recorded %', to_jsonb(p);
  END IF;
  v_checks := v_checks + 1;

  -- F. An ok and a failed sample inside one interval: mixed.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '926 seconds', v_t + interval '900 seconds', 'verify-mixed',
          '{"kind":"health_probe_failed"}', '{"failures":9}', 910005)
  RETURNING id INTO v_mixed;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'failed', 15400, '{"status":"failed","failed_step":"socket","outcome":"handshake_timeout"}', v_t + interval '930 seconds'),
         ('table-socket-probe', 'ok', 900, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '1200 seconds');
  UPDATE smarter_private.ca_engine_crash_events SET back_at = v_t + interval '1260 seconds' WHERE id = v_mixed;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '1500 seconds');
  SELECT * INTO p FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_mixed;
  IF NOT FOUND OR p.observation <> 'mixed' OR p.samples_inside <> 2
     OR p.evidence->>'samples_inside_ok' IS DISTINCT FROM '1' OR p.evidence->>'samples_inside_failed' IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'VERIFY FAILED: F an ok and a failed sample inside one interval recorded %', to_jsonb(p);
  END IF;
  v_checks := v_checks + 1;

  -- I. Same-incident recurrence preserves confirmed_restart and player_connection_failed
  --    over a later benign blip, and a skipped post-interval sample never finalizes early.
  DECLARE
    v_rec_inc uuid;
    v_rec_e1 bigint;
    v_rec_e2 bigint;
  BEGIN
    INSERT INTO smarter_private.reliability_incidents
      (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
    VALUES ('verify-recurrence-1', 'engine_crash', 'EngineUnreachable (recurrence)', 'critical', 'engine-crash-alarm', 'EngineUnreachable',
            'engine_crash|Recurrence', v_t + interval '1800 seconds', v_t + interval '2400 seconds', v_t + interval '1800 seconds')
    RETURNING id INTO v_rec_inc;
    INSERT INTO smarter_private.reliability_observations (incident_id, inbox_event_id, status, severity, observed_at)
    VALUES (v_rec_inc, 910010, 'firing', 'critical', v_t + interval '1800 seconds'),
           (v_rec_inc, 910011, 'firing', 'critical', v_t + interval '2400 seconds');
    INSERT INTO smarter_private.ca_engine_crash_events
      (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
    VALUES ('live', 'restart', v_t + interval '1810 seconds', v_t + interval '1800 seconds', v_t + interval '1840 seconds',
            'verify-rec-1', '{"kind":"killed"}', '{"failures":3}', 910010)
    RETURNING id INTO v_rec_e1;
    INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, decided_by)
    VALUES (v_rec_e1, 'confirmed_restart', 'watch-step');
    INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
    VALUES ('table-socket-probe', 'failed', 2000, '{"status":"failed","failed_step":"socket","outcome":"refused"}', v_t + interval '1820 seconds');
    -- Skipped sample after interval does NOT finalize v_rec_e1 early:
    INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
    VALUES ('table-socket-probe', 'skipped', 300, '{"status":"skipped","reason":"maintenance_break"}', v_t + interval '1860 seconds');
    IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path x WHERE x.event_id = v_rec_e1) THEN
      RAISE EXCEPTION 'VERIFY FAILED: I a skipped probe sample prematurely finalized a player-path record';
    END IF;
    -- Real sample finalizes v_rec_e1 as player_connection_failed:
    INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
    VALUES ('table-socket-probe', 'ok', 800, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '1900 seconds');
    -- Later benign recurrence on the same incident:
    INSERT INTO smarter_private.ca_engine_crash_events
      (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
    VALUES ('live', 'outage', v_t + interval '2410 seconds', v_t + interval '2400 seconds', v_t + interval '2430 seconds',
            'verify-rec-2', '{"kind":"health_probe_failed"}', '{"failures":2}', 910011)
    RETURNING id INTO v_rec_e2;
    INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, decided_by)
    VALUES (v_rec_e2, 'same_instance_kept_serving', 'watch-step');
    INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
    VALUES ('table-socket-probe', 'ok', 800, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '2415 seconds'),
           ('table-socket-probe', 'ok', 800, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '2500 seconds');
    SELECT * INTO r FROM smarter_private.ca_engine_crash_incident_outcomes WHERE incident_id = v_rec_inc;
    IF r.counted_as IS DISTINCT FROM 'confirmed_restart' OR r.player_path IS DISTINCT FROM 'player_connection_failed' THEN
      RAISE EXCEPTION 'VERIFY FAILED: I later recurrence overwrote stronger incident outcome/path (counted_as %, player_path %)', r.counted_as, r.player_path;
    END IF;
    v_checks := v_checks + 2;
  END;

  -- J. No client role reads the record, and the trigger is in place and enabled.
  IF has_table_privilege('anon', 'smarter_private.ca_engine_crash_player_path', 'SELECT')
     OR has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_player_path', 'SELECT')
     OR has_table_privilege('service_role', 'smarter_private.ca_engine_crash_player_path', 'INSERT')
     OR NOT has_table_privilege('service_role', 'smarter_private.ca_engine_crash_player_path', 'SELECT') THEN
    RAISE EXCEPTION 'VERIFY FAILED: I the record is not service-read-only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.probe_heartbeats'::regclass
                    AND t.tgname = 'ca_engine_crash_player_path_on_sample' AND t.tgenabled = 'O')
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'smarter_private.ca_engine_crash_player_path_on_sample()'::regprocedure) THEN
    RAISE EXCEPTION 'VERIFY FAILED: I the trigger on public.probe_heartbeats is missing, disabled or not a definer';
  END IF;
  v_checks := v_checks + 2;

  RAISE EXCEPTION 'VERIFY PASSED: % checks held; an alerted crash event gets its player-path record from the first probe sample after it, an interval with no sample inside reads unobserved, and a record is written once (nothing was kept)', v_checks;
END checks;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'VERIFY %' THEN
    RAISE NOTICE '%', SQLERRM;
  ELSE
    RAISE NOTICE 'VERIFY ERROR: % (%)', SQLERRM, SQLSTATE;
  END IF;
END
$verify$;
