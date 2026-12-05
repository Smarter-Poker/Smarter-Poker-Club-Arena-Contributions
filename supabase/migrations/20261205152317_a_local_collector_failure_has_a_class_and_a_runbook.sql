-- 20261205152317_a_local_collector_failure_has_a_class_and_a_runbook.sql
--
-- Version reserved by scripts/reserve-migration-version.sh on 2026-12-05
-- 15:23:17 UTC against this tree, origin/main and every sibling worktree.
--
-- A LOCAL COLLECTOR FAILURE HAS A CLASS AND A RUNBOOK
--
-- WHAT WAS WRONG. The four Poker Near Me collectors on the Mac (pokeratlas,
-- series, tournaments, tours) run under one supervisor, World Hub
-- scripts/local_scraper_runtime.py. When a collector exits, queue_fault posts
-- one alert to public.operational_alert_events:
--     source    = 'local.' || component || '-runtime'
--     alertname = 'LocalScraperRuntimeFailure', severity critical
--     payload   = failure_code (for example daemon_exited_1), release_revision,
--                 detected_at, target_task_id, and for a deliberate PokerAtlas
--                 watchdog exit terminal_observation
-- and resolve_faults later posts the resolved twin (event_key || ':resolved',
-- payload.resolves = the firing event_key).
-- No row of smarter_private.reliability_alert_classes named any of the four
-- sources, so every one fell through to the priority-1000 fallback:
-- incident_class 'unclassified', no runbook, no triage hint. Measured on
-- production on 2026-12-05: seven incidents since 2026-11-13 across all four
-- sources, every one 'unclassified', the latest the PokerAtlas incident of
-- December 4 (6047448f-f458-4bc3-8ea9-96db60e7c4fe). The agent that picks one
-- up is told nothing about where the collector's own evidence lives.
--
-- WHAT THIS ADDS. Two class rows, both product_health (a collector that stops
-- is a product-data outage: the Poker Near Me pages go stale; it is not the
-- monitoring watching itself), default severity critical, a real incident,
-- the standard 30-minute quiet window before recovery is believed, and the
-- World Hub runbook that documents these collectors:
--   * priority 140, source 'local.pokeratlas-runtime': the hint names
--     terminal_observation, which only the PokerAtlas collector writes.
--   * priority 150, source 'local.%-runtime': every other collector the same
--     supervisor runs (series, tournaments, tours today), with the hint that
--     holds for all of them.
-- escalate_immediately is false, as on every other critical class row except
-- the drill and the fallback: a critical incident with no automatic recovery
-- already escalates on arrival (reliability_apply_signal, Stage B).
--
-- AN INCIDENT ALREADY IN FLIGHT IS NOT DISTURBED. An incident's fingerprint is
-- md5(class | source | alertname | scope), so a new class means a new
-- fingerprint for NEW firings only. A resolved twin finds its incident through
-- its member row (member_key = source || ':' || payload.resolves, the firing
-- event_key), and reliability_apply_signal reads the fingerprint from that
-- member, never from the class of the resolved delivery. So an incident opened
-- under the fallback before this installs still resolves through the path it
-- opened on. This file therefore changes no incident and no member row.
--
-- HISTORY IS LEFT ALONE. The seven existing incidents are closed. The
-- precedent (20261125022248) re-classed only incidents that were not closed
-- or recovered; a closed incident is a record of what the controller knew at
-- the time, and its late-resolved lookups go by its stored fingerprint.
--
-- No DDL, no function, no trigger, no schedule: two rows in a small
-- configuration table that no game or money statement reads.
--
-- @live-proof: (SELECT (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).incident_class = 'product_health' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).priority = 140 AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).default_severity = 'critical' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).is_incident AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).quiet_window_seconds = 1800 AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).runbook_ref = 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).triage_hint LIKE '%terminal_observation%' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'info', true)).incident_class = 'product_health' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'info', true)).runbook_ref = 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md' AND (smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false, 'pokeratlas-collector')).incident_class = 'product_health' AND (smarter_private.reliability_classify('local.series-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).runbook_ref = 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md' AND (smarter_private.reliability_classify('local.tournaments-runtime', 'LocalScraperRuntimeFailure', 'critical', false)).incident_class = 'product_health' AND (smarter_private.reliability_classify('local.tours-runtime', 'LocalScraperRuntimeFailure', 'critical', true)).incident_class = 'product_health')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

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
ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO UPDATE
  SET priority = EXCLUDED.priority,
      incident_class = EXCLUDED.incident_class,
      default_severity = EXCLUDED.default_severity,
      escalate_immediately = EXCLUDED.escalate_immediately,
      is_incident = EXCLUDED.is_incident,
      quiet_window_seconds = EXCLUDED.quiet_window_seconds,
      runbook_ref = EXCLUDED.runbook_ref,
      triage_hint = EXCLUDED.triage_hint,
      note = EXCLUDED.note;

-- The contract, checked before COMMIT: the firing path and the resolved path
-- of all four collectors reach the new rows, and nothing else moved.
DO $proof$
DECLARE
  v_source text;
  v_resolved boolean;
  v_priority integer;
  v_severity text;
  c smarter_private.reliability_alert_classes;
BEGIN
  FOREACH v_source IN ARRAY ARRAY['local.pokeratlas-runtime', 'local.series-runtime',
                                  'local.tournaments-runtime', 'local.tours-runtime'] LOOP
    FOREACH v_resolved IN ARRAY ARRAY[false, true] LOOP
      -- PokerAtlas has its own row; every other collector shares one. The
      -- resolved twin of World Hub scripts/operational_alerts.py says 'info'.
      v_priority := 150;
      IF v_source = 'local.pokeratlas-runtime' THEN
        v_priority := 140;
      END IF;
      v_severity := 'critical';
      IF v_resolved THEN
        v_severity := 'info';
      END IF;
      c := smarter_private.reliability_classify(v_source, 'LocalScraperRuntimeFailure', v_severity, v_resolved);
      IF c.incident_class IS DISTINCT FROM 'product_health'
         OR c.default_severity IS DISTINCT FROM 'critical'
         OR c.is_incident IS NOT TRUE
         OR c.escalate_immediately IS NOT FALSE
         OR c.quiet_window_seconds IS DISTINCT FROM 1800
         OR c.hold_down_seconds IS NOT NULL
         OR c.runbook_ref IS DISTINCT FROM 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md'
         OR c.triage_hint IS NULL OR length(c.triage_hint) > 200
         OR c.priority IS DISTINCT FROM v_priority THEN
        RAISE EXCEPTION 'LOCAL_COLLECTOR_CLASS_PROOF: % (resolved %) classifies as % at priority % with runbook %',
          v_source, v_resolved, c.incident_class, c.priority, c.runbook_ref;
      END IF;
    END LOOP;
  END LOOP;

  c := smarter_private.reliability_classify('local.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'critical', false, 'pokeratlas-collector');
  IF c.incident_class IS DISTINCT FROM 'product_health' OR c.triage_hint NOT LIKE '%terminal_observation%' THEN
    RAISE EXCEPTION 'LOCAL_COLLECTOR_CLASS_PROOF: the job-labelled PokerAtlas failure classifies as %', c.incident_class;
  END IF;
  c := smarter_private.reliability_classify('local.series-runtime', 'LocalScraperRuntimeFailure', 'critical', false);
  IF c.triage_hint LIKE '%terminal_observation%' THEN
    RAISE EXCEPTION 'LOCAL_COLLECTOR_CLASS_PROOF: a collector that writes no terminal_observation is told to read one';
  END IF;

  -- Nothing wider than the one alert this supervisor sends: another alert of
  -- these sources, and this alert name from another source, do not reach the
  -- new rows (they keep whatever caught them before, the fallback included).
  c := smarter_private.reliability_classify('local.pokeratlas-runtime', 'SomethingNobodyClassified', 'critical', false);
  IF c.runbook_ref IS NOT DISTINCT FROM 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md'
     OR c.source_pattern LIKE 'local.%' THEN
    RAISE EXCEPTION 'LOCAL_COLLECTOR_CLASS_PROOF: an unknown alert of a local collector reached the new rows';
  END IF;
  c := smarter_private.reliability_classify('alertmanager', 'LocalScraperRuntimeFailure', 'critical', false);
  IF c.runbook_ref IS NOT DISTINCT FROM 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md'
     OR c.source_pattern LIKE 'local.%' THEN
    RAISE EXCEPTION 'LOCAL_COLLECTOR_CLASS_PROOF: the alert name from another source reached the new rows';
  END IF;
END
$proof$;

COMMIT;
