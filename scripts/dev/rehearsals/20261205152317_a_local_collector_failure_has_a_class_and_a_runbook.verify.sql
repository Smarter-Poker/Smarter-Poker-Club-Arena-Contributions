-- Verify query for migration 20261205152317 (a local collector failure has a
-- class and a runbook). Run it against the schema-only rehearsal copy:
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261205152317_a_local_collector_failure_has_a_class_and_a_runbook.verify.sql --wait
--
-- (from the pushed branch that carries the migration; never against
-- production: CLAUDE.md section 2 rules 3 and 7, and 11.5. The block refuses
-- a database that holds incidents or inbox rows.)
--
-- WHAT IT PROVES, through the real inbox, intake trigger and controller
-- functions of the copy, in BOTH orders:
--   A. a PokerAtlas failure that FIRES BEFORE the class rows exist (so it
--      opens under the unclassified fallback) and RESOLVES AFTER them still
--      resolves its own incident, which keeps the class it opened with;
--   B. a failure that fires and resolves AFTER is a critical product_health
--      incident whose escalation names the runbook and the triage hint;
--   C. an old incident in flight and a new failure of the same collector
--      (series) stay two incidents, and each twin resolves only its own.
--
-- ONE self-undoing block: the checks run in an inner block that always ends
-- in an exception, so every fixture and every write is undone, and the outer
-- handler prints that exception as a NOTICE. psql therefore exits 0 and the
-- verdict is readable in the run summary. (When this was written the manual
-- door's step stopped before printing when psql exited non-zero; since
-- scripts/ci/run-rehearsal-verify.sh the output is always printed, and a
-- VERIFY FAILED, COULD NOT RUN or ERROR notice fails the step.) Read the last
-- NOTICE:
--   NOTICE:  VERIFY PASSED ...          every check held
--   NOTICE:  VERIFY FAILED: <check>     a check did not hold
--   NOTICE:  VERIFY COULD NOT RUN: ...  the fixtures could not be built here
--   NOTICE:  VERIFY ERROR: ...          the script itself failed

DO $verify$
BEGIN
<<checks>>
DECLARE
  c_runbook constant text := 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md';
  c_alert constant text := 'LocalScraperRuntimeFailure';
  v_saved smarter_private.reliability_alert_classes[];
  v_cls smarter_private.reliability_alert_classes;
  v_checks int := 0;
  v_ev bigint;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_x uuid;
  v_inc smarter_private.reliability_incidents;
  v_txt text;
  v_rej text;
  v_n int;

BEGIN
  -- The class rows are removed and put back, exactly as the migration wrote
  -- them, to stand for "before the install" and "after the install".
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_incidents)
     OR EXISTS (SELECT 1 FROM public.operational_alert_events) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: this database holds incidents or inbox rows, so it is not the schema-only rehearsal copy';
  END IF;

  -- Fixtures the copy has no rows for: the legal status moves, the controller
  -- settings (observe mode: nothing is sent) and the priority-1000 fallback.
  BEGIN
    INSERT INTO smarter_private.reliability_legal_transitions (from_status, to_status) VALUES
      ('investigating', 'recovering'), ('investigating', 'verifying'), ('investigating', 'contained'),
      ('investigating', 'escalated'), ('investigating', 'stale_unverified'),
      ('recovering', 'verifying'), ('recovering', 'investigating'), ('recovering', 'contained'), ('recovering', 'escalated'),
      ('verifying', 'recovered'), ('verifying', 'investigating'), ('verifying', 'escalated'),
      ('recovered', 'closed'), ('recovered', 'investigating'),
      ('contained', 'verifying'), ('contained', 'investigating'), ('contained', 'escalated'),
      ('escalated', 'verifying'), ('escalated', 'recovering'), ('escalated', 'contained'), ('escalated', 'closed'),
      ('escalated', 'stale_unverified'),
      ('stale_unverified', 'investigating'), ('stale_unverified', 'escalated'), ('stale_unverified', 'closed'),
      ('stale_unverified', 'verifying')
    ON CONFLICT DO NOTHING;
    INSERT INTO smarter_private.reliability_settings
      (id, mutation_paused, notify_mode, owner_user_id, system_sender_id, conversation_id, max_dm_per_hour, reminder_hours)
    VALUES (true, true, 'observe', '47965354-0e56-43ef-931c-ddaab82af765',
            'eeeeeeee-0000-4000-8000-000000000001', 'eeeeeeee-0000-4000-8000-000000000002', 6, 6)
    ON CONFLICT (id) DO UPDATE SET notify_mode = 'observe', mutation_paused = true;
    INSERT INTO smarter_private.reliability_alert_classes
      (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class,
       default_severity, escalate_immediately, is_incident, note)
    VALUES (1000, '%', '%', '%', '%', 'unclassified', 'warning', true, true, 'fallback')
    ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO NOTHING;
    -- The copy holds no rows, so once the migration is installed in production
    -- (and no longer part of the draft) its two rows are absent here: they are
    -- written exactly as the migration writes them.
    INSERT INTO smarter_private.reliability_alert_classes
      (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern,
       incident_class, default_severity, escalate_immediately, is_incident,
       quiet_window_seconds, runbook_ref, triage_hint, note)
    VALUES
      (140, 'local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', '%', '%',
       'product_health', 'critical', false, true, 1800,
       'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md',
       'Use payload detected_at to find the exit in runtime.log on the Mac; terminal_observation tells stale data from a connect or fetch timeout; the inbox receipt can arrive after recovery.',
       'World Hub scripts/local_scraper_runtime.py queue_fault, component pokeratlas: the PokerAtlas collector exited; runbook Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md (20261205152317)'),
      (150, 'local.%-runtime', 'LocalScraperRuntimeFailure', '%', '%',
       'product_health', 'critical', false, true, 1800,
       'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md',
       'Use payload detected_at and failure_code to find the exit in the collector runtime.log on the Mac; the inbox receipt can arrive after recovery.',
       'World Hub scripts/local_scraper_runtime.py queue_fault, every component (series, tournaments, tours): a local collector exited; runbook Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md (20261205152317)')
    ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: fixtures: % (%)', SQLERRM, SQLSTATE;
  END;

  SELECT array_agg(c ORDER BY c.priority) INTO v_saved
    FROM smarter_private.reliability_alert_classes c
   WHERE c.source_pattern IN ('local.pokeratlas-runtime', 'local.%-runtime') AND c.alertname_pattern = c_alert;
  IF coalesce(cardinality(v_saved), 0) <> 2 THEN
    RAISE EXCEPTION 'VERIFY FAILED: the migration left % class rows for the local collectors, expected 2', coalesce(cardinality(v_saved), 0);
  END IF;
  v_checks := v_checks + 1;

  -- ══ A. fires BEFORE, resolves AFTER ══════════════════════════════════════
  DELETE FROM smarter_private.reliability_alert_classes c
   WHERE c.source_pattern IN ('local.pokeratlas-runtime', 'local.%-runtime') AND c.alertname_pattern = c_alert;
  v_cls := smarter_private.reliability_classify('local.pokeratlas-runtime', c_alert, 'critical', false);
  IF v_cls.incident_class IS DISTINCT FROM 'unclassified' OR v_cls.runbook_ref IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: A0 before the rows, the failure classifies as % (expected the unclassified fallback)', v_cls.incident_class;
  END IF;
  v_checks := v_checks + 1;

  -- The payload of the December 4 runner (release ba279fe1): no detected_at, no labels.
  v_ev := public.fn_record_operational_alert('local.pokeratlas-runtime', 'verify-a-before', c_alert, 'firing', 'critical',
    '{"failure_code": "daemon_exited_1", "release_revision": "ba279fe1702360fad477c716905c5a9ee723a315", "target_task_id": "01a09b86-5ba8-7290-8657-1041f13dd3ca"}'::jsonb);
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-a-before: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id INTO v_a FROM smarter_private.reliability_observations o WHERE o.inbox_event_id = v_ev AND o.status = 'firing';
  SELECT * INTO v_inc FROM smarter_private.reliability_incidents WHERE id = v_a;
  IF v_a IS NULL OR v_inc.incident_class <> 'unclassified' OR v_inc.status <> 'escalated'
     OR v_inc.fingerprint <> md5('unclassified|local.pokeratlas-runtime|' || c_alert || '|{}') THEN
    RAISE EXCEPTION 'VERIFY FAILED: A1 the firing before the rows did not open an escalated unclassified incident (incident %, class %, status %)',
      v_a, v_inc.incident_class, v_inc.status;
  END IF;
  v_checks := v_checks + 1;

  -- The install.
  INSERT INTO smarter_private.reliability_alert_classes
    (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class, default_severity,
     escalate_immediately, is_incident, quiet_window_seconds, runbook_ref, triage_hint, note)
  SELECT s.priority, s.source_pattern, s.alertname_pattern, s.severity_pattern, s.job_pattern, s.incident_class, s.default_severity,
         s.escalate_immediately, s.is_incident, s.quiet_window_seconds, s.runbook_ref, s.triage_hint, s.note
    FROM unnest(v_saved) s;
  v_cls := smarter_private.reliability_classify('local.pokeratlas-runtime', c_alert, 'info', true);
  IF v_cls.incident_class IS DISTINCT FROM 'product_health' OR v_cls.runbook_ref IS DISTINCT FROM c_runbook
     OR v_cls.quiet_window_seconds IS DISTINCT FROM 1800 THEN
    RAISE EXCEPTION 'VERIFY FAILED: A2 after the rows, the resolved path classifies as % with runbook %', v_cls.incident_class, v_cls.runbook_ref;
  END IF;
  v_checks := v_checks + 1;

  v_ev := public.fn_record_operational_alert('local.pokeratlas-runtime', 'verify-a-before:resolved', c_alert, 'resolved', 'critical',
    jsonb_build_object('resolves', 'verify-a-before', 'failure_code', 'daemon_exited_1',
                       'release_revision', 'ba279fe1702360fad477c716905c5a9ee723a315',
                       'resolved_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'evidence', 'collector healthy after restart',
                       'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-a-before:resolved: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id, o.disposition INTO v_x, v_txt FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = v_ev AND o.status = 'resolved';
  SELECT * INTO v_inc FROM smarter_private.reliability_incidents WHERE id = v_a;
  SELECT count(*) INTO v_n FROM smarter_private.reliability_incidents;
  IF v_x IS DISTINCT FROM v_a OR v_txt IS DISTINCT FROM 'applied' OR v_inc.status <> 'verifying'
     OR v_inc.incident_class <> 'unclassified' OR v_inc.last_resolved_at IS NULL OR v_n <> 1
     OR EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members m
                 WHERE m.member_key = 'local.pokeratlas-runtime:verify-a-before' AND m.status <> 'resolved')
     OR EXISTS (SELECT 1 FROM smarter_private.reliability_intake_rejections) THEN
    RAISE EXCEPTION 'VERIFY FAILED: A3 the twin sent after the rows did not resolve the incident opened before them (twin went to %, disposition %, incident status %, class %, incidents %)',
      v_x, v_txt, v_inc.status, v_inc.incident_class, v_n;
  END IF;
  v_checks := v_checks + 1;

  -- ══ B. fires AFTER, resolves AFTER ═══════════════════════════════════════
  -- The payload of today's runner: detected_at, scope, labels, terminal_observation.
  v_ev := public.fn_record_operational_alert('local.pokeratlas-runtime', 'verify-b-after', c_alert, 'firing', 'critical',
    jsonb_build_object('failure_code', 'daemon_exited_1', 'release_revision', 'cbb44ee1bf3f41501447f8f3e965593e802f5e33',
                       'detected_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'scope_id', 'pokeratlas', 'labels', jsonb_build_object('component', 'pokeratlas', 'job', 'pokeratlas-collector'),
                       'terminal_observation', 'stale_data_watchdog',
                       'alert', jsonb_build_object('annotations', jsonb_build_object('summary', 'pokeratlas scraper: daemon_exited_1 (stale data watchdog)')),
                       'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-b-after: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id INTO v_b FROM smarter_private.reliability_observations o WHERE o.inbox_event_id = v_ev AND o.status = 'firing';
  SELECT * INTO v_inc FROM smarter_private.reliability_incidents WHERE id = v_b;
  SELECT * INTO v_cls FROM smarter_private.reliability_alert_classes WHERE id = v_inc.class_rule_id;
  IF v_b IS NULL OR v_b = v_a OR v_inc.incident_class <> 'product_health' OR v_inc.severity <> 'critical'
     OR v_inc.status <> 'escalated' OR v_inc.group_key <> 'product_health|' || c_alert
     OR v_cls.source_pattern IS DISTINCT FROM 'local.pokeratlas-runtime' OR v_cls.priority IS DISTINCT FROM 140 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B1 the firing after the rows is incident % (class %, severity %, status %, rule % at priority %)',
      v_b, v_inc.incident_class, v_inc.severity, v_inc.status, v_cls.source_pattern, v_cls.priority;
  END IF;
  v_checks := v_checks + 1;

  v_txt := smarter_private.reliability_class_runbook_line(v_b);
  IF v_txt IS NULL OR position('Runbook: ' || c_runbook IN v_txt) = 0 OR position('terminal_observation' IN v_txt) = 0
     OR position('detected_at' IN v_txt) = 0 OR position('receipt can arrive after recovery' IN v_txt) = 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B2 the runbook line of the new incident reads: %', coalesce(v_txt, '<null>');
  END IF;
  SELECT n.body INTO v_txt FROM smarter_private.reliability_notifications n
   WHERE n.incident_id = v_b AND n.kind = 'escalation' ORDER BY n.id DESC LIMIT 1;
  IF v_txt IS NULL OR position('Runbook: ' || c_runbook IN v_txt) = 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B3 the escalation of the new incident does not name the runbook: %', left(coalesce(v_txt, '<no escalation>'), 400);
  END IF;
  v_checks := v_checks + 2;

  v_ev := public.fn_record_operational_alert('local.pokeratlas-runtime', 'verify-b-after:resolved', c_alert, 'resolved', 'critical',
    jsonb_build_object('resolves', 'verify-b-after', 'failure_code', 'daemon_exited_1',
                       'resolved_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'evidence', 'Collector process ran for at least 15 minutes after restart. Confirmed scraper metric: success.'));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-b-after:resolved: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id, o.disposition INTO v_x, v_txt FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = v_ev AND o.status = 'resolved';
  IF v_x IS DISTINCT FROM v_b OR v_txt IS DISTINCT FROM 'applied'
     OR (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_b) <> 'verifying'
     OR (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_a) <> 'verifying'
     OR (SELECT count(*) FROM smarter_private.reliability_incidents) <> 2 THEN
    RAISE EXCEPTION 'VERIFY FAILED: B4 the twin of the new incident went to % with disposition %', v_x, v_txt;
  END IF;
  v_checks := v_checks + 1;

  -- ══ C. an old incident in flight AND a new failure of the same collector ═
  DELETE FROM smarter_private.reliability_alert_classes c
   WHERE c.source_pattern IN ('local.pokeratlas-runtime', 'local.%-runtime') AND c.alertname_pattern = c_alert;
  v_ev := public.fn_record_operational_alert('local.series-runtime', 'verify-c-before', c_alert, 'firing', 'critical',
    '{"failure_code": "daemon_exited_2", "release_revision": "ba279fe1702360fad477c716905c5a9ee723a315"}'::jsonb);
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-c-before: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id INTO v_c FROM smarter_private.reliability_observations o WHERE o.inbox_event_id = v_ev AND o.status = 'firing';
  INSERT INTO smarter_private.reliability_alert_classes
    (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class, default_severity,
     escalate_immediately, is_incident, quiet_window_seconds, runbook_ref, triage_hint, note)
  SELECT s.priority, s.source_pattern, s.alertname_pattern, s.severity_pattern, s.job_pattern, s.incident_class, s.default_severity,
         s.escalate_immediately, s.is_incident, s.quiet_window_seconds, s.runbook_ref, s.triage_hint, s.note
    FROM unnest(v_saved) s;
  v_ev := public.fn_record_operational_alert('local.series-runtime', 'verify-c-after', c_alert, 'firing', 'critical',
    jsonb_build_object('failure_code', 'daemon_exited_2', 'release_revision', 'cbb44ee1bf3f41501447f8f3e965593e802f5e33',
                       'detected_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                       'scope_id', 'series', 'labels', jsonb_build_object('component', 'series')));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-c-after: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id INTO v_d FROM smarter_private.reliability_observations o WHERE o.inbox_event_id = v_ev AND o.status = 'firing';
  SELECT * INTO v_inc FROM smarter_private.reliability_incidents WHERE id = v_d;
  SELECT * INTO v_cls FROM smarter_private.reliability_alert_classes WHERE id = v_inc.class_rule_id;
  v_txt := smarter_private.reliability_class_runbook_line(v_d);
  IF v_c IS NULL OR v_d IS NULL OR v_c = v_d
     OR (SELECT incident_class FROM smarter_private.reliability_incidents WHERE id = v_c) <> 'unclassified'
     OR v_inc.incident_class <> 'product_health' OR v_inc.status <> 'escalated'
     OR v_cls.source_pattern IS DISTINCT FROM 'local.%-runtime' OR v_cls.priority IS DISTINCT FROM 150
     OR position('Runbook: ' || c_runbook IN coalesce(v_txt, '')) = 0 OR position('terminal_observation' IN v_txt) > 0 THEN
    RAISE EXCEPTION 'VERIFY FAILED: C1 the series failures before (%) and after (%) the rows: new one is class %, status %, rule % at %, line %',
      v_c, v_d, v_inc.incident_class, v_inc.status, v_cls.source_pattern, v_cls.priority, coalesce(v_txt, '<null>');
  END IF;
  v_checks := v_checks + 1;

  v_ev := public.fn_record_operational_alert('local.series-runtime', 'verify-c-before:resolved', c_alert, 'resolved', 'critical',
    jsonb_build_object('resolves', 'verify-c-before', 'resolved_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-c-before:resolved: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id, o.disposition INTO v_x, v_txt FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = v_ev AND o.status = 'resolved';
  IF v_x IS DISTINCT FROM v_c OR v_txt IS DISTINCT FROM 'applied'
     OR (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_c) <> 'verifying'
     OR (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_d) <> 'escalated' THEN
    RAISE EXCEPTION 'VERIFY FAILED: C2 the old twin went to % (disposition %); old incident %, new incident %', v_x, v_txt,
      (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_c),
      (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_d);
  END IF;
  v_ev := public.fn_record_operational_alert('local.series-runtime', 'verify-c-after:resolved', c_alert, 'resolved', 'critical',
    jsonb_build_object('resolves', 'verify-c-after', 'resolved_at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  SELECT string_agg(r.reason || ' (' || r.sqlstate || ')', '; ') INTO v_rej FROM smarter_private.reliability_intake_rejections r;
  IF v_rej IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY FAILED: the intake rejected the delivery verify-c-after:resolved: %', left(v_rej, 600);
  END IF;
  SELECT o.incident_id, o.disposition INTO v_x, v_txt FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = v_ev AND o.status = 'resolved';
  IF v_x IS DISTINCT FROM v_d OR v_txt IS DISTINCT FROM 'applied'
     OR (SELECT status FROM smarter_private.reliability_incidents WHERE id = v_d) <> 'verifying'
     OR (SELECT count(*) FROM smarter_private.reliability_incidents) <> 4
     OR EXISTS (SELECT 1 FROM smarter_private.reliability_intake_rejections) THEN
    RAISE EXCEPTION 'VERIFY FAILED: C3 the new twin went to % (disposition %)', v_x, v_txt;
  END IF;
  v_checks := v_checks + 2;

  RAISE EXCEPTION 'VERIFY PASSED: % checks held; a failure that fires before the class rows and resolves after, and one that fires and resolves after, both resolve their own incident (nothing was kept)', v_checks;
END checks;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'VERIFY %' THEN
    RAISE NOTICE '%', SQLERRM;
  ELSE
    RAISE NOTICE 'VERIFY ERROR: % (%)', SQLERRM, SQLSTATE;
  END IF;
END
$verify$;
