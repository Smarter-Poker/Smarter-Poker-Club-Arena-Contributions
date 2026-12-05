-- Incident 937401d7: the off-host monitor recorded a TLS handshake timeout
-- while the engine kept updating leases. Source observations must survive
-- recovery without implying a kill, a host failure or a player outage.
-- @live-proof: (SELECT strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'same_process_reachable') > 0 AND strpos(pg_get_functiondef('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure), 'failure_samples') > 0 AND strpos(pg_get_functiondef('smarter_private.ca_engine_crash_render_event(bigint,uuid,text)'::regprocedure), 'ENGINE HEALTH ENDPOINT RECOVERED') > 0 AND (SELECT strpos(prosrc,'CURLOPT_TIMEOUT_MS') > 0 AND strpos(prosrc,'CURLOPT_CONNECTTIMEOUT') > 0 AND strpos(prosrc,'extensions.http_set_curlopt(v_total_option') > 0 FROM pg_proc WHERE oid='public.fn_ca_engine_crash_watch_tick()'::regprocedure) AND public.fn_ca_engine_exit_cause('probe-no-such-instance', NULL)->>'kind' = 'unknown' AND NOT EXISTS (SELECT 1 FROM (VALUES ('public.fn_ca_engine_exit_cause(text,jsonb)'::regprocedure,true),('smarter_private.ca_engine_crash_render_event(bigint,uuid,text)'::regprocedure,false),('public.fn_ca_engine_crash_watch_step(text,jsonb,timestamptz)'::regprocedure,true),('public.fn_ca_engine_crash_watch_tick()'::regprocedure,true)) AS f(id,service_allowed) WHERE has_function_privilege('anon',id,'EXECUTE') OR has_function_privilege('authenticated',id,'EXECUTE') OR has_function_privilege('service_role',id,'EXECUTE') IS DISTINCT FROM service_allowed))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_engine_exit_cause(p_instance text, p_snapshot jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r public.engine_lifecycle_logs;
  v_signal text;
  v_kind text;
  v_headline text;
  v_stack text;
  v_error text;
  v_rss numeric := nullif(p_snapshot->>'rss_mb', '')::numeric;
  v_host numeric := nullif(p_snapshot->>'host_total_mb', '')::numeric;
  v_mem text := '';
BEGIN
  IF p_instance IS NULL THEN
    RETURN jsonb_build_object('kind', 'unknown',
      'headline', 'the engine stopped, and the instance it was running is not known');
  END IF;

  SELECT l.detail->>'signal' INTO v_signal
    FROM public.engine_lifecycle_logs l
   WHERE l.instance_id = p_instance AND l.event = 'shutdown_signal'
     AND l.created_at > clock_timestamp() - interval '7 days'
   ORDER BY l.created_at LIMIT 1;

  SELECT l.* INTO r
    FROM public.engine_lifecycle_logs l
   WHERE l.instance_id = p_instance
     AND l.event IN ('fatal_error', 'leadership_shutdown', 'shutdown_failed', 'shutdown_deadline', 'shutdown_signal')
     AND l.created_at > clock_timestamp() - interval '7 days'
   ORDER BY CASE l.event
              WHEN 'fatal_error' THEN 1
              WHEN 'leadership_shutdown' THEN 2
              WHEN 'shutdown_failed' THEN 3
              WHEN 'shutdown_deadline' THEN 4
              ELSE 5 END,
            l.created_at
   LIMIT 1;

  IF v_rss IS NOT NULL THEN
    v_mem := format('; it was last seen using %s GB of the host''s %s GB',
                    round(v_rss / 1024.0, 1), coalesce(round(v_host / 1024.0, 0)::text, 'unknown'));
  END IF;

  IF r.id IS NULL THEN
    RETURN jsonb_build_object(
      'kind', 'unknown',
      'headline', left('the engine restarted without a recorded exit reason' || v_mem, 400),
      'signal', NULL, 'instance', p_instance,
      'release', p_snapshot->>'release', 'uptime_s', p_snapshot->>'uptime_s', 'rss_mb', v_rss,
      'evidence', 'no engine_lifecycle_logs exit row for instance ' || p_instance);
  END IF;

  v_error := nullif(trim(concat_ws(': ',
               nullif(r.detail->>'errorName', ''),
               coalesce(nullif(r.detail->>'errorMessage', ''), nullif(r.detail->>'message', ''), nullif(r.message, '')))), '');
  v_stack := nullif(array_to_string(ARRAY(
                 SELECT btrim(x) FROM unnest((string_to_array(coalesce(r.detail->>'stack', ''), E'\n'))[2:4]) AS x
                  WHERE btrim(x) <> ''), E'\n'), '');
  v_kind := r.event;

  v_headline := CASE r.event
    WHEN 'fatal_error' THEN
      'it crashed on an unhandled error: ' || coalesce(v_error, coalesce(r.detail->>'kind', 'no message'))
    WHEN 'leadership_shutdown' THEN
      'it stopped itself after losing engine leadership: ' || coalesce(v_error, 'another instance took the lease')
    WHEN 'shutdown_failed' THEN
      format('it was asked to stop (%s) and the shutdown failed: %s', coalesce(v_signal, 'a signal'), coalesce(v_error, coalesce(r.detail->>'kind', 'no message')))
    WHEN 'shutdown_deadline' THEN
      format('it was asked to stop (%s) and hung past %s seconds, so it was forced to exit',
             coalesce(v_signal, 'a signal'),
             coalesce(round(nullif(r.detail->>'deadlineMs', '')::numeric / 1000)::text, 'the deadline of'))
    ELSE
      format('the engine recorded a shutdown signal (%s)',
             coalesce(v_signal, 'a signal'))
  END;

  RETURN jsonb_build_object(
    'kind', v_kind,
    'headline', left(v_headline, 400),
    'stack', left(v_stack, 600),
    'error_kind', r.detail->>'kind',
    'signal', v_signal,
    'logged_at', r.created_at,
    'release', coalesce(left(r.release_sha, 8), p_snapshot->>'release'),
    'uptime_s', p_snapshot->>'uptime_s',
    'rss_mb', v_rss,
    'instance', p_instance,
    'evidence', format('engine_lifecycle_logs id %s (%s)', r.id, r.event));
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_render_event(p_event_id bigint, p_incident_id uuid DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  e smarter_private.ca_engine_crash_events;
  s jsonb;
  v_head text;
  v_lines text[] := ARRAY[]::text[];
  v_running text[] := ARRAY[]::text[];
  v_now text;
  v_samples_text text;
  v_outage_probe jsonb;
BEGIN
  SELECT * INTO e FROM smarter_private.ca_engine_crash_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN 'ENGINE CRASH ALARM: the crash record ' || coalesce(p_event_id::text, '(none)') || ' was not found.';
  END IF;
  s := coalesce(e.snapshot, '{}'::jsonb);

  v_head := CASE
    WHEN e.kind = 'restart' THEN 'ENGINE CRASHED AND RESTARTED'
    WHEN e.back_at IS NULL THEN 'ENGINE HEALTH ENDPOINT UNREACHABLE'
    ELSE 'ENGINE HEALTH ENDPOINT RECOVERED' END;
  IF e.watch_key = 'drill' THEN
    v_head := 'DRILL, not a real crash. ' || v_head;
  END IF;
  v_lines := array_append(v_lines, v_head);
  v_lines := array_append(v_lines, (CASE WHEN e.kind = 'outage' THEN 'When: the first failed probe was at ' ELSE 'When: it stopped at ' END || smarter_private.ca_engine_crash_chicago(coalesce(e.stopped_at, e.detected_at)) || '.'));
  IF e.kind = 'outage' THEN
    v_outage_probe := coalesce(e.probe,'{}'::jsonb);
  ELSIF e.probe ? 'preceding_outage_event' THEN
    -- A confirmed restart renders its own event as the follow-up. Read the
    -- linked outage evidence so the owner also sees the preceding failures.
    SELECT d.probe INTO v_outage_probe FROM smarter_private.ca_engine_crash_events d
     WHERE d.id = (e.probe->>'preceding_outage_event')::bigint AND d.kind='outage' AND d.watch_key=e.watch_key;
  END IF;
  IF v_outage_probe IS NOT NULL THEN
    v_lines := array_append(v_lines, 'Probe at detection: ' || coalesce(
      nullif(v_outage_probe->>'error', ''), 'HTTP ' || (v_outage_probe->>'http_status'), 'no health response') || '.');
    IF jsonb_typeof(v_outage_probe->'failure_samples') = 'array' THEN
      SELECT string_agg(format('#%s %s %s%s', sample->>'attempt',
                   to_char((sample->>'at')::timestamptz AT TIME ZONE 'America/Chicago', 'HH24:MI:SS'),
                   CASE WHEN sample ? 'http_status' AND sample ? 'error'
                              AND sample->>'error' <> 'HTTP ' || (sample->>'http_status')
                        THEN 'HTTP ' || (sample->>'http_status') || ', ' || (sample->>'error')
                        ELSE coalesce(sample->>'error','HTTP ' || (sample->>'http_status'),'no response') END,
                   CASE WHEN sample ? 'elapsed_ms' THEN format(' (%s ms)', sample->>'elapsed_ms') ELSE '' END),
                   ' | ' ORDER BY ord)
        INTO v_samples_text FROM jsonb_array_elements(v_outage_probe->'failure_samples') WITH ORDINALITY AS xs(sample, ord);
      IF v_samples_text IS NOT NULL THEN
        v_lines := array_append(v_lines, format('%s failed probes. Retained samples (Chicago time): %s.',
                                               v_outage_probe->>'failures', v_samples_text));
      END IF;
    END IF;
  END IF;
  v_lines := array_append(v_lines, ('Cause: ' || coalesce(e.cause->>'headline', 'unknown') || '.'));
  IF nullif(e.cause->>'stack', '') IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Stack: ' || replace(e.cause->>'stack', E'\n', ' | ')));
  END IF;
  IF e.kind = 'outage' AND nullif(e.probe->>'diagnosis', '') IS NOT NULL THEN
    v_lines := array_append(v_lines, ('At detection: ' || (e.probe->>'diagnosis') || '.'));
  END IF;

  IF nullif(s->>'release', '') IS NOT NULL THEN v_running := array_append(v_running, ('release ' || (s->>'release'))); END IF;
  IF nullif(s->>'uptime_s', '') IS NOT NULL THEN
    v_running := array_append(v_running, ('up ' || smarter_private.ca_engine_crash_duration((s->>'uptime_s')::numeric)));
  END IF;
  IF nullif(s->>'games', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'games') || ' games running')); END IF;
  IF nullif(s->>'tables_dealing', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'tables_dealing') || ' tables dealing')); END IF;
  IF nullif(s->>'players_seated', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'players_seated') || CASE WHEN s->>'players_seated' = '1' THEN ' player seated' ELSE ' players seated' END)); END IF;
  IF nullif(s->>'rss_mb', '') IS NOT NULL THEN
    v_running := v_running || (round((s->>'rss_mb')::numeric / 1024.0, 1)::text || ' GB memory of '
                               || coalesce(round(nullif(s->>'host_total_mb', '')::numeric / 1024.0, 0)::text, '?') || ' GB');
  END IF;
  IF cardinality(v_running) > 0 THEN
    v_lines := array_append(v_lines, ('What was running: ' || array_to_string(v_running, ', ') || '.'));
  END IF;

  v_now := CASE
    WHEN e.kind = 'restart' THEN
      format('Now: back up since %s on release %s, down %s.',
             smarter_private.ca_engine_crash_chicago(e.back_at),
             coalesce(e.new_release, 'unknown'),
             smarter_private.ca_engine_crash_duration(extract(epoch FROM (e.back_at - e.stopped_at))))
    WHEN e.back_at IS NULL THEN
      format('Now: still not answering after %s.',
             smarter_private.ca_engine_crash_duration(extract(epoch FROM (e.detected_at - e.stopped_at))))
    ELSE
      format('Now: answering again since %s, down %s.',
             smarter_private.ca_engine_crash_chicago(e.back_at),
             smarter_private.ca_engine_crash_duration(extract(epoch FROM (e.back_at - e.stopped_at))))
  END;
  v_lines := array_append(v_lines, v_now);
  IF nullif(p_note, '') IS NOT NULL THEN
    v_lines := array_append(v_lines, p_note);
  END IF;
  v_lines := array_append(v_lines, CASE WHEN e.kind = 'outage' THEN
    'Agent handoff: correlate the probe time with ingress TLS, proxy, and engine health logs.'
    ELSE 'Agent handoff: investigate the engine restart using its lifecycle records.' END);
  IF p_incident_id IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Incident ID: ' || p_incident_id::text));
  END IF;
  v_lines := v_lines || ('Evidence: ca_engine_crash_events id ' || e.id::text
                         || coalesce('; ' || (e.cause->>'evidence'), '')
                         || coalesce('; instance ' || coalesce(e.crashed_instance, e.cause->>'instance'), ''));
  RETURN left(array_to_string(v_lines, E'\n'), 2000);
END
$function$;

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

-- The connection, including TLS, may use any part of the original five-second
-- total. pgsql-http 1.6 otherwise gives connection setup only one second.
-- @probe-exempt: public.fn_ca_engine_crash_watch_tick the tick makes an external request and may emit a live alert; the scheduled tick supplies post-install evidence.
CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
SET statement_timeout TO '12s'
AS $function$
DECLARE
  v_status integer;
  v_body text;
  v_health jsonb;
  v_error text;
  v_started timestamptz;
  v_elapsed_ms numeric;
  v_connect_option text;
  v_total_option text;
  v_options jsonb;
  v_restore jsonb;
  v_legacy_timeout text;
  v_empty boolean;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-engine-crash-watch-tick', 0)) THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;

  -- pgsql-http 1.6 keeps curlopts outside SQL transactions. Save just the
  -- effective aliases. Never reset a shared handle that has unrelated options.
  SELECT count(*) = 0, coalesce(jsonb_object_agg(curlopt, value) FILTER (WHERE curlopt IN
    ('CURLOPT_CONNECTTIMEOUT','CURLOPT_CONNECTTIMEOUT_MS','CURLOPT_TIMEOUT','CURLOPT_TIMEOUT_MS')), '{}'::jsonb)
    INTO v_empty, v_options FROM extensions.http_list_curlopt();
  v_connect_option := CASE WHEN v_options ? 'CURLOPT_CONNECTTIMEOUT_MS' THEN 'CURLOPT_CONNECTTIMEOUT_MS'
                           ELSE 'CURLOPT_CONNECTTIMEOUT' END;
  v_total_option := CASE WHEN v_options ? 'CURLOPT_TIMEOUT' AND NOT v_options ? 'CURLOPT_TIMEOUT_MS'
                         THEN 'CURLOPT_TIMEOUT' ELSE 'CURLOPT_TIMEOUT_MS' END;
  v_restore := jsonb_build_object(v_connect_option, coalesce(v_options->>v_connect_option, '1'),
                                  v_total_option, coalesce(v_options->>v_total_option, '5000'));
  -- The list call above loads the extension and registers its user-settable
  -- legacy override. A nonzero override takes precedence over libcurl's total.
  v_legacy_timeout := nullif(current_setting('http.timeout_msec', true), '0');
  BEGIN
    PERFORM extensions.http_set_curlopt(v_connect_option,
      CASE v_connect_option WHEN 'CURLOPT_CONNECTTIMEOUT_MS' THEN '5000' ELSE '5' END);
    PERFORM extensions.http_set_curlopt(v_total_option,
      CASE v_total_option WHEN 'CURLOPT_TIMEOUT_MS' THEN '5000' ELSE '5' END);
    IF v_legacy_timeout IS NOT NULL THEN PERFORM set_config('http.timeout_msec', '0', true); END IF;
    v_started := clock_timestamp();
    SELECT h.status, h.content INTO v_status, v_body
      FROM extensions.http((
        'GET', 'https://engine.smarter.poker/health',
        ARRAY[extensions.http_header('User-Agent', 'club-arena-engine-crash-watch')],
        NULL, NULL)::extensions.http_request) h;
  EXCEPTION
    WHEN query_canceled OR assert_failure THEN
      -- The local legacy override already rolled back in this subtransaction.
      IF v_empty THEN PERFORM extensions.http_reset_curlopt();
      ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;
      RAISE;
    WHEN OTHERS THEN
      v_status := NULL;
      v_error := left(SQLERRM, 300);
  END;
  v_elapsed_ms := trunc(extract(epoch FROM clock_timestamp() - v_started) * 1000);
  IF v_legacy_timeout IS NOT NULL THEN PERFORM set_config('http.timeout_msec', v_legacy_timeout, true); END IF;
  IF v_empty THEN PERFORM extensions.http_reset_curlopt();
  ELSE PERFORM extensions.http_set_curlopt(key, value) FROM jsonb_each_text(v_restore); END IF;

  IF v_status = 200 THEN
    BEGIN
      v_health := v_body::jsonb;
    EXCEPTION WHEN OTHERS THEN
      v_error := 'the body was not JSON';
    END;
  END IF;
  RETURN public.fn_ca_engine_crash_watch_step('live', jsonb_build_object(
    'health', v_health, 'http_status', v_status, 'error', v_error, 'elapsed_ms', v_elapsed_ms));
END
$function$;

-- Preserve the installed service-only entry points and owner-only renderer.
REVOKE ALL ON FUNCTION public.fn_ca_engine_exit_cause(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_render_event(bigint, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_exit_cause(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_tick() TO service_role;

-- No alert is emitted or sent by these probes. The synthetic open event has no
-- inbox ID. All drill rows and state changes roll back in the subtransaction.
-- @probe-for: public.fn_ca_engine_exit_cause
DO $probe$
BEGIN
  IF public.fn_ca_engine_exit_cause('probe-no-such-instance', NULL)->>'kind' IS DISTINCT FROM 'unknown' THEN
    RAISE EXCEPTION 'missing exit record must leave cause unknown';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_engine_crash_watch_step
DO $probe$
DECLARE
  v_t timestamptz := clock_timestamp();
  v_event bigint;
  v_text text;
  v_result jsonb;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key,kind,stopped_at,crashed_instance,cause,probe)
    VALUES ('drill','outage',v_t,'probe-continuous',
            '{"kind":"health_probe_failed","headline":"the external health check failed"}',
            '{"error":"SSL connection timeout","heartbeat_age_s":2,"diagnosis":"recent lease heartbeat"}')
    RETURNING id INTO v_event;
  INSERT INTO smarter_private.ca_engine_crash_watch_state(watch_key) VALUES ('drill')
    ON CONFLICT DO NOTHING;
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_ok_at=v_t, instance_id='probe-continuous', uptime_s=240, down_since=v_t,
         down_event_id=v_event, down_alert_id=NULL, pending_resolves='[]'
   WHERE watch_key='drill';
  v_text := smarter_private.ca_engine_crash_render_event(v_event, NULL, NULL);
  IF strpos(v_text,'ENGINE HEALTH ENDPOINT UNREACHABLE')=0 OR strpos(v_text,'SSL connection timeout')=0 THEN
    RAISE EXCEPTION 'initial message lost the external probe evidence';
  END IF;
  v_result := public.fn_ca_engine_crash_watch_step('drill',
    '{"health":{"instanceId":"probe-continuous","uptime":281},"http_status":200}', v_t+interval '41 seconds');
  v_text := smarter_private.ca_engine_crash_render_event(v_event, NULL, NULL);
  IF (v_result->>'recovered_same_instance')::bigint IS DISTINCT FROM v_event
     OR strpos(v_text,'ENGINE HEALTH ENDPOINT RECOVERED')=0 OR strpos(v_text,'SSL connection timeout')=0
     OR strpos(v_text,'continuous uptime')=0 OR strpos(v_text,'down 41 seconds')=0 THEN
    RAISE EXCEPTION 'recovery lost the TLS failure, elapsed time, or observed continuity';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Sample mixed failures without delivering a drill alert. The first three
-- misses span under 25 seconds; the remaining misses attach to a synthetic
-- already-open record with no inbox ID and roll back with the fixture.
-- @probe-for: smarter_private.ca_engine_crash_render_event
DO $probe$
DECLARE
  v_t timestamptz := clock_timestamp();
  v_event bigint;
  v_samples jsonb;
  v_probe jsonb;
  v_text text;
  v_restart_event bigint;
  i integer;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_watch_state(watch_key) VALUES ('drill') ON CONFLICT DO NOTHING;
  UPDATE smarter_private.ca_engine_crash_watch_state SET last_ok_at=v_t, instance_id='probe-mixed',
    uptime_s=500, down_since=NULL, down_failures=0, down_event_id=NULL, down_alert_id=NULL,
    pending_resolves='[]', last_result='{}' WHERE watch_key='drill';
  PERFORM public.fn_ca_engine_crash_watch_step('drill','{"http_status":502}',v_t + interval '10 seconds');
  PERFORM public.fn_ca_engine_crash_watch_step('drill','{"error":"connection reset","elapsed_ms":1372}',v_t + interval '20 seconds');
  PERFORM public.fn_ca_engine_crash_watch_step('drill','{"error":"SSL connection timeout"}',v_t + interval '30 seconds');
  SELECT last_result->'failure_samples' INTO v_samples FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key='drill';
  IF jsonb_array_length(v_samples) IS DISTINCT FROM 3 OR v_samples#>>'{0,http_status}' IS DISTINCT FROM '502'
     OR v_samples#>>'{1,elapsed_ms}' IS DISTINCT FROM '1372' OR v_samples#>>'{1,error}' IS DISTINCT FROM 'connection reset' OR v_samples#>>'{2,error}' IS DISTINCT FROM 'SSL connection timeout' THEN
    RAISE EXCEPTION 'mixed failures were overwritten';
  END IF;
  INSERT INTO smarter_private.ca_engine_crash_events(watch_key,kind,stopped_at,cause,probe)
    VALUES ('drill','outage',v_t + interval '10 seconds','{}',jsonb_build_object('failures',3,'failure_samples',v_samples,'error','SSL connection timeout'))
    RETURNING id INTO v_event;
  UPDATE smarter_private.ca_engine_crash_watch_state SET down_event_id=v_event WHERE watch_key='drill';
  FOR i IN 4..8 LOOP
    PERFORM public.fn_ca_engine_crash_watch_step('drill','{"http_status":503}',v_t + i*interval '10 seconds');
  END LOOP;
  PERFORM public.fn_ca_engine_crash_watch_step('drill','{"health":{"uptime":600,"instanceId":"probe-mixed"},"http_status":200,"elapsed_ms":21}',v_t + interval '100 seconds');
  IF (SELECT last_result->>'elapsed_ms' FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key='drill') IS DISTINCT FROM '21' THEN
    RAISE EXCEPTION 'successful probe timing was lost';
  END IF;
  SELECT probe INTO v_probe FROM smarter_private.ca_engine_crash_events WHERE id=v_event;
  v_text := smarter_private.ca_engine_crash_render_event(v_event);
  IF jsonb_array_length(v_probe->'failure_samples') IS DISTINCT FROM 4 OR v_probe#>>'{failure_samples,0,attempt}' IS DISTINCT FROM '1'
     OR v_probe#>>'{failure_samples,1,attempt}' IS DISTINCT FROM '2' OR v_probe#>>'{failure_samples,2,attempt}' IS DISTINCT FROM '7'
     OR v_probe#>>'{failure_samples,3,attempt}' IS DISTINCT FROM '8' OR strpos(v_text,'8 failed probes')=0
     OR strpos(v_text,'connection reset (1372 ms)')=0 OR strpos(v_text,'SSL connection timeout')=0 OR strpos(v_text,'HTTP 502')=0 THEN
    RAISE EXCEPTION 'the recovered event lost the bounded failure sequence';
  END IF;
  INSERT INTO smarter_private.ca_engine_crash_events(watch_key,kind,stopped_at,back_at,cause,probe)
    VALUES ('drill','restart',v_t,v_t+interval '100 seconds','{}',jsonb_build_object('preceding_outage_event',v_event))
    RETURNING id INTO v_restart_event;
  v_text := smarter_private.ca_engine_crash_render_event(v_restart_event);
  IF strpos(v_text,'ENGINE CRASHED AND RESTARTED')=0 OR strpos(v_text,'8 failed probes')=0 OR strpos(v_text,'connection reset')=0 THEN
    RAISE EXCEPTION 'the restart follow-up omitted its linked outage evidence';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
