-- 20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A REACHABILITY FAILURE IS NOT COUNTED AS AN ENGINE CRASH
--
-- WHAT WAS WRONG. The outside watcher (20261203042144) reads
-- https://engine.smarter.poker/health every 15 seconds and pages
-- EngineUnreachable when the reads fail for 25 seconds. That alert is incident
-- class engine_crash, the same class as EngineCrashed and the host's three
-- restart alerts, so every count of engine_crash incidents counted a failed
-- public health read as a crash of the engine.
--
-- On 2026-12-04 08:10:49 to 08:11:30 Chicago (14:10:49 to 14:11:30 UTC) the
-- watcher's reads failed for 41 seconds (ca_engine_crash_events id 11,
-- incident 937401d7-0ad1-4fb2-866a-c6d7ad7fe273). The engine did not stop.
-- Read from production on 2026-12-05:
--   * instance 1-9162f23f has exactly two engine_lifecycle_logs rows: boot
--     (id 107, 2026-12-04 10:00:33 UTC) and shutdown_signal (id 108,
--     2026-12-05 19:00:22 UTC, the planned maintenance restart recorded as
--     ca_engine_crash_events id 15, uptime 118776 seconds);
--   * no instance wrote any lifecycle row between 14:00 and 14:30 UTC;
--   * hand_history holds 15 hands started and 16 hands ended on 10 tables
--     inside the 41 seconds;
--   * the instance updated its table leases 2 seconds before detection;
--   * the follow-up sent at 14:11:30 UTC (reliability_notifications id 797)
--     already said the same instance answered.
-- The watcher's own one-second TLS connect cutoff contributed (fixed by
-- 20261204172049). Event 11 still carries cause.kind = 'killed', because it
-- recovered before 20261204172049 taught the watch to check the recovered
-- instance, and nothing on the incident says what it turned out to be.
--
-- WHAT THIS ADDS.
--   1. smarter_private.ca_engine_crash_outcomes: one row per crash event, the
--      outcome established on recovery, with its evidence. Append-only: an
--      UPDATE or DELETE is refused, and the primary key allows one outcome per
--      event. The crash event row itself is never touched by an outcome, so
--      its original cause, probe and snapshot stay exactly as written.
--        confirmed_restart               a new engine process answered
--        same_instance_kept_serving      public reachability failed; the same
--                                        identified instance answered again
--                                        with continuous uptime
--        endpoint_recovered_unconfirmed  the endpoint answered again; process
--                                        continuity could not be confirmed
--   2. fn_ca_engine_crash_watch_step records the outcome at the moment it
--      already decides it (20261204172049: instance identity, uptime, the
--      numbered probe samples with elapsed ms), and the incident the event's
--      own alert opened gets one appended reliability_incident_events row of
--      kind engine_crash_outcome. The step is otherwise the 20261204172049
--      body, statement for statement.
--   3. smarter_private.ca_engine_crash_incident_outcomes: every engine_crash
--      incident with the outcome of its own crash event, the strongest outcome
--      of its 15-minute episode, and counted_as. A count of engine crashes
--      reads counted_as = 'confirmed_restart'.
--   4. History: every restart record is a confirmed restart by construction;
--      event 11 gets the verified finding above. Its row is not changed.
--
-- WHAT THIS DOES NOT CHANGE. The class rows, the page, its text, its severity,
-- the 15-minute one-message grouping (ca_engine_crash_episode groups by
-- incident_class = 'engine_crash', which EngineUnreachable keeps), the probe
-- frequency, the thresholds and the quiet windows are all as they were. An
-- unreachable engine still pages critical at once: whether the process
-- survived is only known on recovery, which is when the outcome is written.
--
-- Recording an outcome can never stop a page or its follow-up: the recorder
-- catches its own errors, warns, and returns false, and the incident then
-- reads 'undecided' in the view.
--
-- No schedule, no watcher, no repair job: the outcome is written by the same
-- step that observes the recovery.
--
-- @live-proof: (SELECT to_regclass('smarter_private.ca_engine_crash_outcomes') IS NOT NULL AND to_regclass('smarter_private.ca_engine_crash_incident_outcomes') IS NOT NULL AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'ca_engine_crash_record_outcome') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'same_instance_kept_serving') > 0 AND (SELECT o.outcome FROM smarter_private.ca_engine_crash_outcomes o WHERE o.event_id = 11) = 'same_instance_kept_serving' AND (SELECT e.cause->>'kind' FROM smarter_private.ca_engine_crash_events e WHERE e.id = 11) = 'killed' AND EXISTS (SELECT 1 FROM smarter_private.reliability_incident_events x WHERE x.incident_id = '937401d7-0ad1-4fb2-866a-c6d7ad7fe273' AND x.kind = 'engine_crash_outcome') AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events e WHERE e.kind = 'restart' AND e.detected_at < '2026-12-05 21:00:00+00' AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_outcomes o WHERE o.event_id = e.id AND o.outcome = 'confirmed_restart')) AND (SELECT r.incident_class FROM smarter_private.reliability_alert_classes r WHERE r.source_pattern = 'engine-crash-alarm' AND r.alertname_pattern = 'EngineUnreachable') = 'engine_crash' AND NOT has_table_privilege('anon', 'smarter_private.ca_engine_crash_outcomes', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_outcomes', 'SELECT') AND NOT has_function_privilege('anon', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. The outcome of a crash event, written once, never changed.
--    No foreign key (DDL policy rule 7): event_id is ca_engine_crash_events.id.
-- ---------------------------------------------------------------------------
CREATE TABLE smarter_private.ca_engine_crash_outcomes (
  event_id bigint PRIMARY KEY,
  outcome text NOT NULL CHECK (outcome IN ('confirmed_restart', 'same_instance_kept_serving', 'endpoint_recovered_unconfirmed')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_by text NOT NULL CHECK (decided_by <> ''),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.ca_engine_crash_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_engine_crash_outcomes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.ca_engine_crash_outcomes TO service_role;
COMMENT ON TABLE smarter_private.ca_engine_crash_outcomes IS
  'What a crash event turned out to be, established on recovery: confirmed_restart, same_instance_kept_serving (public reachability failed, the engine kept serving) or endpoint_recovered_unconfirmed. One row per ca_engine_crash_events.id, append-only. Count engine crashes through smarter_private.ca_engine_crash_incident_outcomes (20261205210935).';

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_outcomes_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  RAISE EXCEPTION 'smarter_private.ca_engine_crash_outcomes is append-only: the outcome of crash event % is written once and never changed', OLD.event_id;
END
$function$;

CREATE TRIGGER ca_engine_crash_outcomes_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_crash_outcomes
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_crash_outcomes_append_only();

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_outcome_text(p_outcome text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE p_outcome
    WHEN 'confirmed_restart' THEN 'confirmed engine restart: a new engine process answered after the stop'
    WHEN 'same_instance_kept_serving' THEN 'public reachability failed; the same engine instance kept serving and did not restart'
    WHEN 'endpoint_recovered_unconfirmed' THEN 'the health endpoint answered again; whether the engine process restarted could not be confirmed'
    ELSE 'unknown outcome' END
$function$;

-- Records the outcome of one crash event and appends it to the incident that
-- event's own alert opened. Returns true when it wrote the outcome, false when
-- the event already has one or the record could not be written. It never
-- raises: the page and its follow-up are sent by the transaction that calls it.
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_record_outcome(
  p_event_id bigint, p_outcome text, p_evidence jsonb,
  p_decided_by text DEFAULT 'watch', p_at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  e smarter_private.ca_engine_crash_events;
  v_rows integer;
  v_incident uuid;
BEGIN
  BEGIN
    SELECT * INTO e FROM smarter_private.ca_engine_crash_events WHERE id = p_event_id;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, evidence, decided_by, decided_at)
    VALUES (p_event_id, p_outcome, coalesce(p_evidence, '{}'::jsonb), coalesce(nullif(p_decided_by, ''), 'watch'),
            coalesce(p_at, clock_timestamp()))
    ON CONFLICT (event_id) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows = 0 THEN
      RETURN false;  -- written once
    END IF;
    IF e.alert_event_id IS NOT NULL THEN
      SELECT o.incident_id INTO v_incident
        FROM smarter_private.reliability_observations o
       WHERE o.inbox_event_id = e.alert_event_id AND o.incident_id IS NOT NULL
       ORDER BY o.id DESC LIMIT 1;
    END IF;
    IF v_incident IS NOT NULL THEN
      INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
      VALUES (v_incident, 'engine_crash_outcome', jsonb_build_object(
        'kind', 'engine_crash_outcome',
        'outcome', p_outcome,
        'reason', smarter_private.ca_engine_crash_outcome_text(p_outcome),
        'crash_event_id', p_event_id,
        'decided_by', coalesce(nullif(p_decided_by, ''), 'watch'),
        'evidence', coalesce(p_evidence, '{}'::jsonb)));
    END IF;
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_engine_crash_record_outcome(%, %): % %', p_event_id, p_outcome, SQLSTATE, SQLERRM;
    RETURN false;
  END;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_outcomes_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_outcome_text(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_record_outcome(bigint, text, jsonb, text, timestamptz) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The watch records what it already decides on recovery. This is the
--    20261204172049 body with three additions, each marked 20261205210935:
--    a declaration, the outcome of a restart (and of the announced outage a
--    restart ends), and the outcome of a recovery without a restart.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_step(
  p_key text, p_probe jsonb, p_now timestamptz DEFAULT clock_timestamp())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  h jsonb := p_probe->'health';
  v_alive boolean;
  v_instance text;
  v_uptime numeric;
  v_snapshot jsonb;
  v_restart boolean := false;
  v_same_process boolean;
  v_elapsed numeric;
  v_cause jsonb;
  v_stopped timestamptz;
  v_boot timestamptz;
  v_quiet text;
  v_event bigint;
  v_result jsonb := '{}'::jsonb;
  v_resolve jsonb;
  v_keep jsonb := '[]'::jsonb;
  v_hb numeric;
  v_status integer := nullif(p_probe->>'http_status', '')::integer;
  v_diag text;
  v_emit jsonb;
  v_down_s numeric;
  v_samples jsonb := '[]'::jsonb;
  v_recovery_evidence jsonb := '{}'::jsonb;
  v_outcome jsonb;  -- 20261205210935
  -- Legacy and manual readings can omit timing. Keep observed times as
  -- nonnegative integer milliseconds even if the wall clock is adjusted.
  v_timing jsonb := CASE WHEN jsonb_typeof(p_probe->'elapsed_ms') = 'number'
    THEN jsonb_build_object('elapsed_ms', greatest(0, least(2147483647, trunc((p_probe->>'elapsed_ms')::numeric)))::integer)
    ELSE '{}'::jsonb END;
BEGIN
  IF p_key NOT IN ('live', 'drill') THEN
    RAISE EXCEPTION 'unknown watch key %', p_key;
  END IF;
  SELECT * INTO STRICT st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = p_key FOR UPDATE;

  IF st.down_since IS NOT NULL AND st.down_failures > 0 THEN
    IF jsonb_typeof(st.last_result->'failure_samples') = 'array' THEN
      v_samples := st.last_result->'failure_samples';
    ELSIF st.last_result->>'ok' = 'false' AND st.last_result->>'at' IS NOT NULL THEN
      -- An episode may already be in progress at rollout. The preceding
      -- watcher preserved this one completion, not all the earlier failures.
      v_samples := jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'attempt', st.down_failures, 'at', st.last_result->'at', 'http_status', st.down_http_status,
        'error', nullif(regexp_replace(left(st.down_error,80),'[[:cntrl:]]+',' ','g'),''))));
    END IF;
  END IF;

  -- Resolve the alerts this watch raised once 30 seconds have passed.
  FOR v_resolve IN SELECT * FROM jsonb_array_elements(st.pending_resolves) LOOP
    IF (v_resolve->>'at')::timestamptz <= p_now - interval '30 seconds' THEN
      PERFORM public.fn_record_operational_alert('engine-crash-alarm', (v_resolve->>'event_key') || ':resolved',
        v_resolve->>'alertname', 'resolved', 'critical',
        jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                           'resolved_at', p_now, 'resolves', v_resolve->>'event_key',
                           'labels', jsonb_build_object('alertname', v_resolve->>'alertname', 'severity', 'critical', 'component', 'engine',
                                                        'scope_id', CASE WHEN p_key = 'drill' THEN 'engine-crash-alarm-drill' ELSE 'club-arena-engine' END,
                                                        'run', v_resolve->>'run')));
    ELSE
      v_keep := v_keep || jsonb_build_array(v_resolve);
    END IF;
  END LOOP;
  st.pending_resolves := v_keep;

  v_alive := jsonb_typeof(h) = 'object' AND jsonb_typeof(h->'uptime') = 'number';

  IF v_alive THEN
    IF st.down_event_id IS NOT NULL AND jsonb_array_length(v_samples) > 0 THEN
      v_recovery_evidence := jsonb_build_object('failures', st.down_failures, 'failure_samples', v_samples);
    END IF;
    v_uptime := (h->>'uptime')::numeric;
    v_instance := coalesce(nullif(h->>'instanceId', ''), nullif(h#>>'{lease,instanceId}', ''), 'pid-' || coalesce(h->>'pid', '?'));
    v_snapshot := jsonb_strip_nulls(jsonb_build_object(
      'release', left(coalesce(nullif(h->>'version', ''), nullif(h->>'releaseSha', '')), 8),
      'uptime_s', round(v_uptime),
      'games', h#>'{cluster,games}',
      'tables_dealing', h#>'{dealRate,tablesExpectedDealing}',
      'players_seated', h->'humansSeatedTotal',
      'rss_mb', h#>'{memory,rssMb}',
      'host_total_mb', h#>'{memory,hostTotalMb}',
      'status', h->>'status',
      'instance', v_instance,
      'at', p_now));

    -- A restart is a process that started after the last healthy read: its
    -- uptime is shorter than the time since then. (An instance id that
    -- changes on a process that kept running is not a restart.)
    v_elapsed := extract(epoch FROM (p_now - st.last_ok_at));
    -- A process already young on the preceding read may still be inside the
    -- timing tolerance. Its predicted uptime must also have gone backwards.
    v_restart := v_elapsed IS NOT NULL AND v_uptime < v_elapsed + 5
                 AND (st.uptime_s IS NULL OR v_uptime + 5 < st.uptime_s + v_elapsed
                      OR (st.instance_id IS DISTINCT FROM v_instance AND v_uptime <= v_elapsed));
    v_same_process := st.instance_id = v_instance AND v_instance NOT LIKE 'pid-%'
                      AND st.uptime_s IS NOT NULL AND v_uptime >= st.uptime_s
                      AND v_uptime > v_elapsed;

    IF v_restart THEN
      v_cause := public.fn_ca_engine_exit_cause(st.instance_id, st.snapshot);
      v_boot := p_now - make_interval(secs => v_uptime);
      v_stopped := coalesce(nullif(v_cause->>'logged_at', '')::timestamptz, st.down_since, st.last_ok_at, v_boot);
      IF v_stopped > v_boot THEN v_stopped := coalesce(st.last_ok_at, v_boot); END IF;
      IF p_key = 'live' THEN
        v_quiet := coalesce(public.fn_ca_engine_quiet_reason(v_stopped), public.fn_ca_engine_quiet_reason(v_boot));
      END IF;
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, new_instance, release, new_release,
         quiet_reason, cause, snapshot, probe)
      VALUES (p_key, 'restart', p_now, v_stopped, v_boot, st.instance_id, v_instance, st.release, v_snapshot->>'release',
              v_quiet, v_cause, st.snapshot, jsonb_strip_nulls(jsonb_build_object('uptime_s', round(v_uptime),
                                                                      'preceding_outage_event', st.down_event_id)))
      RETURNING id INTO v_event;
      IF st.down_event_id IS NOT NULL THEN
        -- Close an already announced outage even if a break began meanwhile.
        UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now,
               new_instance = v_instance, new_release = v_snapshot->>'release', cause = v_cause,
               probe = coalesce(probe, '{}'::jsonb) || v_recovery_evidence
         WHERE id = st.down_event_id;
        PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, v_event,
          'The health endpoint is reachable again. The recovered process reports a new boot.');
      ELSIF v_quiet IS NULL THEN
        v_emit := smarter_private.ca_engine_crash_emit(p_key,
          CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
          'restart:' || p_key || ':' || v_instance, v_event,
          'The engine crashed and restarted: ' || coalesce(v_cause->>'headline', 'cause unknown'));
        st.pending_resolves := st.pending_resolves || jsonb_build_array(jsonb_build_object(
          'event_key', 'restart:' || p_key || ':' || v_instance, 'at', p_now,
          'alertname', CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
          'run', 'crash-event-' || v_event::text));
      END IF;
      -- THE OUTCOME (20261205210935): a new process answered, so this is a
      -- confirmed restart, and so is the announced outage it ended. Recorded
      -- after the page, so the incident the page opened receives it.
      v_outcome := jsonb_build_object(
        'instance', v_instance, 'uptime_s', round(v_uptime),
        'previous_instance', st.instance_id, 'previous_uptime_s', st.uptime_s,
        'seconds_since_last_healthy_read', round(v_elapsed), 'restart_event', v_event);
      PERFORM smarter_private.ca_engine_crash_record_outcome(v_event, 'confirmed_restart', v_outcome, 'watch', p_now);
      IF st.down_event_id IS NOT NULL THEN
        PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id, 'confirmed_restart',
          v_outcome || v_recovery_evidence, 'watch', p_now);
      END IF;
      v_result := jsonb_build_object('restart', v_event, 'quiet', v_quiet, 'emit', v_emit);
    ELSIF st.down_event_id IS NOT NULL THEN
      v_cause := jsonb_build_object(
        'kind', CASE WHEN v_same_process THEN 'same_process_reachable' ELSE 'endpoint_reachable' END,
        'headline', CASE WHEN v_same_process THEN
          'the same engine instance answered again with continuous uptime. The component responsible for the failed probe is unknown'
          ELSE 'the endpoint answered again. Process continuity and the component responsible for the failed probe are unconfirmed' END,
        'evidence', format('recovery instance %s, uptime %s seconds; preceding healthy instance %s, uptime %s seconds',
                            v_instance, round(v_uptime), coalesce(st.instance_id, 'unknown'), coalesce(st.uptime_s::text, 'unknown')));
      UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now, cause = v_cause,
             probe = coalesce(probe, '{}'::jsonb) || v_recovery_evidence,
             new_instance = v_instance, new_release = v_snapshot->>'release'
       WHERE id = st.down_event_id;
      -- THE OUTCOME (20261205210935): the engine was not replaced. The same
      -- identified instance with continuous uptime kept serving, so this was
      -- a failure of public reachability; anything less is unconfirmed.
      v_outcome := jsonb_build_object(
        'instance', v_instance, 'uptime_s', round(v_uptime),
        'previous_instance', st.instance_id, 'previous_uptime_s', st.uptime_s,
        'seconds_since_last_healthy_read', round(v_elapsed)) || v_recovery_evidence;
      PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id,
        CASE WHEN v_same_process THEN 'same_instance_kept_serving' ELSE 'endpoint_recovered_unconfirmed' END,
        v_outcome, 'watch', p_now);
      PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, st.down_event_id, NULL);
      v_result := jsonb_build_object(CASE WHEN v_same_process THEN 'recovered_same_instance'
                                     ELSE 'recovered_endpoint' END, st.down_event_id);
    END IF;

    IF st.down_alert_id IS NOT NULL OR st.down_event_id IS NOT NULL THEN
      st.pending_resolves := st.pending_resolves || coalesce((
        SELECT jsonb_agg(jsonb_build_object('event_key', a.event_key, 'at', p_now, 'alertname', a.alertname,
                                            'run', 'crash-event-' || st.down_event_id::text))
          FROM public.operational_alert_events a WHERE a.id = st.down_alert_id), '[]'::jsonb);
    END IF;

    UPDATE smarter_private.ca_engine_crash_watch_state
       SET last_run_at = clock_timestamp(), last_ok_at = p_now, instance_id = v_instance,
           release = v_snapshot->>'release', uptime_s = round(v_uptime), snapshot = v_snapshot,
           down_since = NULL, down_failures = 0, down_http_status = NULL, down_error = NULL,
           down_event_id = NULL, down_alert_id = NULL, pending_resolves = st.pending_resolves,
           ticks = ticks + 1, last_result = v_result || v_timing || jsonb_build_object('ok', true, 'at', p_now)
     WHERE watch_key = p_key;
    RETURN v_result || jsonb_build_object('ok', true);
  END IF;

  -- Not answering.
  st.down_since := coalesce(st.down_since, p_now);
  st.down_failures := st.down_failures + 1;
  -- Keep the first two and latest two available completions, including
  -- after paging. The full count and attempt numbers make omissions clear.
  IF jsonb_array_length(v_samples) >= 4 THEN v_samples := v_samples - 2; END IF;
  v_samples := v_samples || jsonb_build_array(v_timing || jsonb_strip_nulls(jsonb_build_object(
    'attempt', st.down_failures, 'at', p_now, 'http_status', v_status,
    'error', nullif(regexp_replace(left(p_probe->>'error',80),'[[:cntrl:]]+',' ','g'),''))));

  v_down_s := extract(epoch FROM (p_now - st.down_since));
  IF st.down_event_id IS NULL AND st.down_failures >= 2 AND v_down_s >= 25 THEN
    IF p_key = 'live' AND public.fn_ca_engine_quiet_reason(st.down_since) IS NOT NULL
       AND public.fn_ca_engine_quiet_reason(p_now) IS NOT NULL THEN
      v_result := jsonb_build_object('down_quiet', public.fn_ca_engine_quiet_reason(p_now));
    ELSE
      IF p_key = 'live' THEN
        SELECT extract(epoch FROM (clock_timestamp() - max(l.heartbeat_at))) INTO v_hb
          FROM public.engine_table_leases l
         WHERE st.instance_id IS NOT NULL AND l.instance_id = st.instance_id;
      ELSE
        v_hb := nullif(p_probe->>'heartbeat_age_s', '')::numeric;
      END IF;
      v_diag := CASE
        WHEN v_hb >= 0 AND v_hb < 30 THEN
          format('instance %s updated its table leases %s seconds before detection', st.instance_id, round(v_hb))
        WHEN v_status = 200 THEN 'the endpoint returned HTTP 200 without a valid engine health report'
        WHEN v_status IS NOT NULL THEN format('the endpoint returned HTTP %s', v_status)
        ELSE 'the external probe received no HTTP health response' END;
      v_cause := jsonb_build_object(
        'kind', 'health_probe_failed',
        'headline', 'the external health check failed. The failing component has not been identified',
        'evidence', v_diag);
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, crashed_instance, release, cause, snapshot, probe)
      VALUES (p_key, 'outage', p_now, st.down_since, st.instance_id, st.release, v_cause, st.snapshot,
              jsonb_strip_nulls(jsonb_build_object('http_status', v_status, 'error', left(p_probe->>'error', 300),
                                                   'heartbeat_age_s', round(v_hb), 'diagnosis', v_diag,
                                                   'failures', st.down_failures, 'failure_samples', v_samples,
                                                   'event_key', 'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text)))
      RETURNING id INTO v_event;
      v_emit := smarter_private.ca_engine_crash_emit(p_key,
        CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineUnreachable' END,
        'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text, v_event,
        'The external engine health check failed: ' || v_diag);
      st.down_event_id := v_event;
      st.down_alert_id := nullif(v_emit->>'alert_event_id', '')::bigint;
      v_result := jsonb_build_object('outage', v_event, 'emit', v_emit);
    END IF;
  END IF;

  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_run_at = clock_timestamp(), down_since = st.down_since, down_failures = st.down_failures,
         down_http_status = v_status, down_error = left(p_probe->>'error', 300),
         down_event_id = st.down_event_id, down_alert_id = st.down_alert_id,
         pending_resolves = st.pending_resolves, ticks = ticks + 1,
         last_result = v_result || v_timing || jsonb_build_object('ok', false, 'at', p_now, 'http_status', v_status,
                                                      'failure_samples', v_samples)
   WHERE watch_key = p_key;
  RETURN v_result || jsonb_build_object('ok', false, 'failures', st.down_failures);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. What counts read. One row per engine_crash incident:
--      outcome          of the crash event its own alert named
--      episode_outcome  the strongest outcome among the watcher's events of
--                       the same 15-minute group (the host's EngineDown,
--                       EngineScrapeDown and EngineRestartedOutsideTheBreak
--                       incidents name no crash event of their own)
--      counted_as       outcome, else episode_outcome, else 'open' while the
--                       event has not recovered, else 'undecided'
--    A count of engine crashes is counted_as = 'confirmed_restart'.
-- ---------------------------------------------------------------------------
CREATE VIEW smarter_private.ca_engine_crash_incident_outcomes
WITH (security_invoker = true) AS
WITH linked AS (
  SELECT i.id AS incident_id, i.group_key,
         (SELECT e.id
            FROM smarter_private.reliability_observations o
            JOIN smarter_private.ca_engine_crash_events e ON e.alert_event_id = o.inbox_event_id
           WHERE o.incident_id = i.id
           ORDER BY e.id DESC LIMIT 1) AS crash_event_id
    FROM smarter_private.reliability_incidents i
   WHERE i.incident_class = 'engine_crash'
), episode AS (
  SELECT l.group_key,
         CASE max(CASE oc.outcome WHEN 'confirmed_restart' THEN 3
                                  WHEN 'endpoint_recovered_unconfirmed' THEN 2
                                  WHEN 'same_instance_kept_serving' THEN 1 END)
           WHEN 3 THEN 'confirmed_restart'
           WHEN 2 THEN 'endpoint_recovered_unconfirmed'
           WHEN 1 THEN 'same_instance_kept_serving' END AS episode_outcome
    FROM linked l
    JOIN smarter_private.ca_engine_crash_outcomes oc ON oc.event_id = l.crash_event_id
   GROUP BY l.group_key
)
SELECT i.id AS incident_id,
       i.alertname,
       i.source,
       i.severity,
       i.status,
       i.group_key,
       i.first_observed_at,
       i.last_resolved_at,
       (i.alertname ILIKE '%Drill%') AS is_drill,
       e.id AS crash_event_id,
       e.kind AS crash_event_kind,
       oc.outcome,
       oc.decided_by,
       oc.decided_at,
       ep.episode_outcome,
       CASE WHEN coalesce(oc.outcome, ep.episode_outcome) IS NOT NULL THEN coalesce(oc.outcome, ep.episode_outcome)
            WHEN e.id IS NOT NULL AND e.back_at IS NULL THEN 'open'
            ELSE 'undecided' END AS counted_as
  FROM linked l
  JOIN smarter_private.reliability_incidents i ON i.id = l.incident_id
  LEFT JOIN smarter_private.ca_engine_crash_events e ON e.id = l.crash_event_id
  LEFT JOIN smarter_private.ca_engine_crash_outcomes oc ON oc.event_id = l.crash_event_id
  LEFT JOIN episode ep ON ep.group_key = l.group_key;

REVOKE ALL ON smarter_private.ca_engine_crash_incident_outcomes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.ca_engine_crash_incident_outcomes TO service_role;
-- The view runs with its caller's rights, so its reader needs the crash events.
GRANT SELECT ON smarter_private.ca_engine_crash_events TO service_role;
COMMENT ON VIEW smarter_private.ca_engine_crash_incident_outcomes IS
  'Every engine_crash incident with what it turned out to be. Count engine crashes with counted_as = ''confirmed_restart''; counted_as = ''same_instance_kept_serving'' is a public reachability failure during which the engine kept serving (20261205210935).';

-- ---------------------------------------------------------------------------
-- 4. History.
-- ---------------------------------------------------------------------------
-- A restart record is written only when a new engine process answered with an
-- uptime shorter than the time since the last healthy read.
INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, evidence, decided_by)
SELECT e.id, 'confirmed_restart',
       jsonb_strip_nulls(jsonb_build_object(
         'rule', 'a restart record is written only when a new engine process answered with an uptime shorter than the time since the last healthy read',
         'previous_instance', e.crashed_instance,
         'instance', e.new_instance,
         'uptime_s', e.probe->'uptime_s',
         'exit_record', e.cause->>'evidence')),
       'review:20261205210935'
  FROM smarter_private.ca_engine_crash_events e
 WHERE e.kind = 'restart'
ON CONFLICT (event_id) DO NOTHING;

-- December 4, event 11 (incident 937401d7): the verified finding is appended.
-- The event row keeps its original cause, probe and snapshot. The block runs
-- only where that exact record exists (a schema-only copy holds no rows), and
-- refuses to record the finding if the engine's own lifecycle log contradicts
-- it at install time.
DO $finding$
DECLARE
  c_instance constant text := '1-9162f23f';
  c_from constant timestamptz := '2026-12-04 14:10:49.81853+00';
  c_to constant timestamptz := '2026-12-04 14:11:30.354813+00';
  v_exit bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events e
                  WHERE e.id = 11 AND e.watch_key = 'live' AND e.kind = 'outage'
                    AND e.crashed_instance = c_instance AND e.alert_event_id = 453119) THEN
    RETURN;
  END IF;
  SELECT l.id INTO v_exit
    FROM public.engine_lifecycle_logs l
   WHERE l.instance_id = c_instance AND l.event <> 'boot' AND l.created_at < c_to + interval '30 seconds'
   ORDER BY l.created_at LIMIT 1;
  IF v_exit IS NOT NULL THEN
    RAISE EXCEPTION 'event 11 finding refused: engine_lifecycle_logs id % says instance % stopped before the outage ended', v_exit, c_instance;
  END IF;
  IF NOT smarter_private.ca_engine_crash_record_outcome(11, 'same_instance_kept_serving', jsonb_build_object(
       'finding', 'Public reachability failed for 41 seconds. The engine did not stop: the same instance kept dealing and was not restarted until the planned maintenance restart 29 hours later.',
       'instance', c_instance,
       'outage_from', c_from,
       'outage_to', c_to,
       'instance_boot', 'engine_lifecycle_logs id 107 (boot) at 2026-12-04T10:00:33.343862+00:00',
       'instance_first_exit_record', 'engine_lifecycle_logs id 108 (shutdown_signal) at 2026-12-05T19:00:22.269685+00:00, the planned restart recorded as ca_engine_crash_events id 15 with uptime 118776 seconds',
       'lifecycle_rows_of_any_instance_14_00_to_14_30_utc', 0,
       'hands_started_in_outage', 15,
       'hands_ended_in_outage', 16,
       'tables_that_ended_a_hand_in_outage', 10,
       'lease_heartbeat_age_s_at_detection', 2,
       'followup_at_the_time', 'reliability_notifications id 797 (2026-12-04T14:11:30Z) said the same instance 1-9162f23f answered',
       'watcher_contribution', 'the probe allowed TLS connection setup one second; fixed by migration 20261204172049',
       'original_record', 'ca_engine_crash_events id 11 is unchanged: its cause (kind killed, written before recovery), probe and snapshot are the evidence as first recorded',
       'read_from_production_at', '2026-12-05'),
     'review:20261205210935') THEN
    IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_outcomes o
                    WHERE o.event_id = 11 AND o.outcome = 'same_instance_kept_serving') THEN
      RAISE EXCEPTION 'event 11 finding was not recorded';
    END IF;
  END IF;
END
$finding$;

-- ---------------------------------------------------------------------------
-- 5. Proof before COMMIT, on the drill watch key with made-up readings. No
--    alert is emitted: every synthetic outage is already open with no inbox
--    ID. Every row and state change is undone by the sentinel.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_ca_engine_crash_watch_step
DO $probe$
DECLARE
  v_t timestamptz := clock_timestamp();
  v_same bigint;
  v_other bigint;
  v_down bigint;
  v_restart bigint;
  v_result jsonb;
  v_refused boolean;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_watch_state(watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;

  -- a. The same instance answers again with continuous uptime.
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe)
    VALUES ('drill', 'outage', v_t, 'probe-continuous',
            '{"kind":"health_probe_failed","headline":"the external health check failed"}',
            '{"error":"SSL connection timeout","failures":3}')
    RETURNING id INTO v_same;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'probe-continuous', uptime_s = 240, down_since = v_t, down_failures = 3,
         down_event_id = v_same, down_alert_id = NULL, pending_resolves = '[]',
         last_result = jsonb_build_object('ok', false, 'at', v_t, 'failure_samples', jsonb_build_array(
           jsonb_build_object('attempt', 3, 'at', v_t, 'error', 'SSL connection timeout', 'elapsed_ms', 1004)))
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-continuous","uptime":281},"http_status":200}', v_t + interval '41 seconds');
  IF (v_result->>'recovered_same_instance')::bigint IS DISTINCT FROM v_same
     OR NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_outcomes o
                     WHERE o.event_id = v_same AND o.outcome = 'same_instance_kept_serving' AND o.decided_by = 'watch'
                       AND o.evidence->>'instance' = 'probe-continuous' AND o.evidence->>'uptime_s' = '281'
                       AND o.evidence->>'previous_uptime_s' = '240' AND o.evidence->>'failures' = '3'
                       AND o.evidence#>>'{failure_samples,0,elapsed_ms}' = '1004') THEN
    RAISE EXCEPTION 'a recovery of the same instance did not record same_instance_kept_serving with its evidence';
  END IF;

  -- b. The outcome is written once.
  IF smarter_private.ca_engine_crash_record_outcome(v_same, 'confirmed_restart', '{}'::jsonb, 'probe') THEN
    RAISE EXCEPTION 'a second outcome was accepted for one event';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE smarter_private.ca_engine_crash_outcomes SET outcome = 'confirmed_restart' WHERE event_id = v_same;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'an outcome could be overwritten'; END IF;
  v_refused := false;
  BEGIN
    DELETE FROM smarter_private.ca_engine_crash_outcomes WHERE event_id = v_same;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'an outcome could be deleted'; END IF;
  IF smarter_private.ca_engine_crash_record_outcome(-1, 'confirmed_restart', '{}'::jsonb, 'probe') THEN
    RAISE EXCEPTION 'the recorder accepted an event that does not exist';
  END IF;

  -- c. Another instance id with a long uptime: reachable, continuity unconfirmed.
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe)
    VALUES ('drill', 'outage', v_t, 'probe-a', '{"kind":"health_probe_failed"}', '{"http_status":502,"failures":2}')
    RETURNING id INTO v_other;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'probe-a', uptime_s = 240, down_since = v_t, down_failures = 2,
         down_event_id = v_other, down_alert_id = NULL, pending_resolves = '[]', last_result = '{}'
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-b","uptime":9000},"http_status":200}', v_t + interval '41 seconds');
  IF (v_result->>'recovered_endpoint')::bigint IS DISTINCT FROM v_other
     OR NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_outcomes o
                     WHERE o.event_id = v_other AND o.outcome = 'endpoint_recovered_unconfirmed') THEN
    RAISE EXCEPTION 'an unconfirmed recovery did not record endpoint_recovered_unconfirmed';
  END IF;

  -- d. A new boot ends an announced outage: both records are a confirmed restart.
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, stopped_at, crashed_instance, cause, probe)
    VALUES ('drill', 'outage', v_t, 'probe-old', '{"kind":"health_probe_failed"}', '{"http_status":502,"failures":4}')
    RETURNING id INTO v_down;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at = v_t, instance_id = 'probe-old', uptime_s = 500, down_since = v_t, down_failures = 4,
         down_event_id = v_down, down_alert_id = NULL, pending_resolves = '[]', last_result = '{}'
   WHERE watch_key = 'drill';
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-new","uptime":12},"http_status":200}', v_t + interval '60 seconds');
  v_restart := (v_result->>'restart')::bigint;
  IF v_restart IS NULL
     OR (SELECT count(*) FROM smarter_private.ca_engine_crash_outcomes o
          WHERE o.event_id IN (v_down, v_restart) AND o.outcome = 'confirmed_restart'
            AND o.evidence->>'instance' = 'probe-new' AND o.evidence->>'previous_instance' = 'probe-old'
            AND (o.evidence->>'restart_event')::bigint = v_restart) <> 2 THEN
    RAISE EXCEPTION 'a new boot did not record confirmed_restart on the restart and on the outage it ended';
  END IF;

  -- e. The counting view answers.
  PERFORM count(*) FROM smarter_private.ca_engine_crash_incident_outcomes;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
