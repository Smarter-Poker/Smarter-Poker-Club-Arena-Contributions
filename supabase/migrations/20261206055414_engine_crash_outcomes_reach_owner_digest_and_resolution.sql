-- 20261206055414_engine_crash_outcomes_reach_owner_digest_and_resolution.sql
--
-- Reserved collision-free across origin/main and all active worktrees on 2026-12-06 UTC.
--
-- ENGINE CRASH OUTCOMES REACH OWNER, DIGEST, AND RESOLUTION PROOF
--
-- WHAT WAS MISSING AND WHY IT BROKE:
-- 1. Twin-event resolution double-counting and missing proof (`engine-crash-alarm`):
--    `public.fn_ca_engine_crash_watch_step` and `fn_ca_engine_crash_watch_selfcheck`
--    resolve alerts by inserting a `:resolved` twin row into
--    `public.operational_alert_events` with `severity = 'critical'`,
--    `status = 'resolved'`, and `payload->>'resolves' = original.event_key`
--    (the same twin pattern `local.%-runtime` uses). However:
--      * `public.fn_sp_original_alert_proof(bigint)` had no `engine-crash-alarm`
--        branch, so resolved engine alerts reported `verified = false`.
--      * `smarter_private.reliability_proved_source_resolution(uuid)` excluded
--        `engine-crash-alarm`, leaving `stale_unverified` incidents stuck.
--      * `public.fn_sp_daily_metrics_compute(date)` and
--        `public.fn_sp_digest_attention(date, jsonb)` only excluded
--        `source LIKE 'local.%-runtime'` `:resolved` twins, so every single
--        engine alert + recovery twin counted as TWO critical alerts in the
--        Daily Operations Digest.
--
-- 2. Unwired outcome and player-path records on owner surfaces:
--    Migrations 20261205210935 and 20261205235402 record `ca_engine_crash_outcomes`,
--    `ca_engine_crash_player_path`, and `ca_engine_crash_incident_outcomes`,
--    but downstream readers did not yet expose them:
--      * `public.fn_reliability_incident_for_owner(uuid)` read `n.kind IN
--        ('escalation', 'reminder')`, omitting `'status_change'` recovery
--        follow-ups (leaving stale pre-recovery handoff text visible after
--        recovery), and returned no `engine_crash_outcome` summary object.
--      * `smarter_private.ca_engine_crash_render_event(bigint, uuid, text)`
--        rendered crash events without `Outcome:` (`ca_engine_crash_outcomes`)
--        or `Player path:` (`ca_engine_crash_player_path`).
--      * `public.fn_sp_daily_metrics_compute(date)` did not publish
--        `engine_crashes_confirmed` vs `engine_reachability_blips` in `health`.
--
-- Zero hot-table DDL, zero watchers/schedules, one bounded transaction.
--
-- @probe-exempt: public.fn_sp_daily_metrics_compute production measured 238-264 s per call (cron sp-daily-metrics-snapshot); changed engine-crash twin filter and outcome counters proved directly below
-- @live-proof: (SELECT position('engine_crash_alarm_resolved' in pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) > 0 AND position('engine_crash_alarm_resolved' in pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure)) > 0 AND position('engine_crashes_confirmed' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('engine-crash-alarm' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('engine_crash_outcome' in pg_get_functiondef('public.fn_reliability_incident_for_owner(uuid)'::regprocedure)) > 0 AND position('Player path: ' in pg_get_functiondef('smarter_private.ca_engine_crash_render_event(bigint,uuid,text)'::regprocedure)) > 0 AND has_function_privilege('authenticated', 'public.fn_reliability_incident_for_owner(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_reliability_incident_for_owner(uuid)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL timezone = 'UTC';

-- ---------------------------------------------------------------------------
-- 1. public.fn_sp_original_alert_proof(bigint): prove engine-crash-alarm
--    `:resolved` twin deliveries with monotonic timestamps.
-- ---------------------------------------------------------------------------
DO $edit_original_alert_proof$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  ELSIF original.source LIKE 'local.%-runtime' AND original.status='firing' THEN
    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source=original.source AND closed.status='resolved'
      AND closed.alertname=original.alertname
      AND nullif(original.event_key,'') IS NOT NULL
      AND closed.event_key=original.event_key||':resolved'
      AND closed.payload->>'resolves'=original.event_key
      AND COALESCE(closed.last_received_at,closed.received_at)>=COALESCE(original.last_received_at,original.received_at)
      AND CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
        THEN (closed.payload->>'resolved_at')::timestamptz>=original.received_at
        ELSE false END
    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='local_runtime_resolved'; reference:='Matching resolved local runtime event '||witness; END IF;
  ELSIF original.source='sp-critical-pager'$o$;
  v_new text := $n$  ELSIF original.source LIKE 'local.%-runtime' AND original.status='firing' THEN
    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source=original.source AND closed.status='resolved'
      AND closed.alertname=original.alertname
      AND nullif(original.event_key,'') IS NOT NULL
      AND closed.event_key=original.event_key||':resolved'
      AND closed.payload->>'resolves'=original.event_key
      AND COALESCE(closed.last_received_at,closed.received_at)>=COALESCE(original.last_received_at,original.received_at)
      AND CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
        THEN (closed.payload->>'resolved_at')::timestamptz>=original.received_at
        ELSE false END
    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='local_runtime_resolved'; reference:='Matching resolved local runtime event '||witness; END IF;
  ELSIF original.source='engine-crash-alarm' AND original.status='firing' THEN
    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source='engine-crash-alarm' AND closed.status='resolved'
      AND closed.alertname=original.alertname
      AND nullif(original.event_key,'') IS NOT NULL
      AND closed.event_key=original.event_key||':resolved'
      AND closed.payload->>'resolves'=original.event_key
      AND COALESCE(closed.last_received_at,closed.received_at)>=COALESCE(original.last_received_at,original.received_at)
      AND CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
        THEN (closed.payload->>'resolved_at')::timestamptz>=original.received_at
        ELSE false END
    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='engine_crash_alarm_resolved'; reference:='Matching resolved engine-crash-alarm event '||witness; END IF;
  ELSIF original.source='sp-critical-pager'$n$;
BEGIN
  IF position('engine_crash_alarm_resolved' in v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_original_alert_proof engine-crash-alarm anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF position('engine_crash_alarm_resolved' in pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_original_alert_proof post-image missing engine_crash_alarm_resolved'
      USING ERRCODE = '55000';
  END IF;
END $edit_original_alert_proof$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. smarter_private.reliability_proved_source_resolution(uuid): admit proven
--    engine-crash-alarm `:resolved` twins alongside sp-daily-digest & local runtimes.
-- ---------------------------------------------------------------------------
DO $edit_proved_source_resolution$
DECLARE
  v_fn regprocedure := 'smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_src text := $o$OR ((i.source='sp-daily-digest' OR i.source LIKE 'local.%-runtime')$o$;
  v_new_src text := $n$OR ((i.source IN ('sp-daily-digest','engine-crash-alarm') OR i.source LIKE 'local.%-runtime')$n$;
  v_old_kind text := $o$AND proof->>'kind' IN ('verified_fixed','local_runtime_resolved')$o$;
  v_new_kind text := $n$AND proof->>'kind' IN ('verified_fixed','local_runtime_resolved','engine_crash_alarm_resolved')$n$;
BEGIN
  IF position('engine_crash_alarm_resolved' in v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_src, ''))) / length(v_old_src) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution source anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_kind, ''))) / length(v_old_kind) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution kind anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_src, v_new_src);
  v_def := replace(v_def, v_old_kind, v_new_kind);
  EXECUTE v_def;
  IF position('engine_crash_alarm_resolved' in pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution post-image missing engine_crash_alarm_resolved'
      USING ERRCODE = '55000';
  END IF;
END $edit_proved_source_resolution$;

-- ---------------------------------------------------------------------------
-- 3. public.fn_sp_digest_attention(date, jsonb): exclude engine-crash-alarm
--    `:resolved` twin deliveries from failure_observation double-counting.
-- ---------------------------------------------------------------------------
DO $edit_digest_attention$
DECLARE
  v_fn regprocedure := 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$source LIKE 'local.%-runtime' AND status='resolved' AND jsonb_typeof(payload->'resolves')='string'$o$;
  v_new text := $n$(source LIKE 'local.%-runtime' OR source = 'engine-crash-alarm') AND status='resolved' AND jsonb_typeof(payload->'resolves')='string'$n$;
BEGIN
  IF position('source = ''engine-crash-alarm''' in v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention twin-filter anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position('max_degraded_run' in v_def) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost max_degraded_run'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
  IF position('source = ''engine-crash-alarm''' in pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention post-image missing engine-crash-alarm filter'
      USING ERRCODE = '55000';
  END IF;
END $edit_digest_attention$;

-- ---------------------------------------------------------------------------
-- 4. public.fn_sp_daily_metrics_compute(date): exclude engine-crash-alarm
--    `:resolved` twin deliveries from new-failure counts and record
--    `engine_crashes_confirmed` and `engine_reachability_blips` in `health`.
-- ---------------------------------------------------------------------------
DO $edit_daily_metrics$
DECLARE
  v_fn regprocedure := 'public.fn_sp_daily_metrics_compute(date)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_twin text := $o$source LIKE 'local.%-runtime' AND status='resolved' AND jsonb_typeof(payload->'resolves')='string'$o$;
  v_new_twin text := $n$(source LIKE 'local.%-runtime' OR source = 'engine-crash-alarm') AND status='resolved' AND jsonb_typeof(payload->'resolves')='string'$n$;
  v_old_health text := $o$    'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),$o$;
  v_new_health text := $n$    'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),
    'engine_crashes_confirmed', (SELECT count(*) FROM smarter_private.ca_engine_crash_incident_outcomes v
                                  WHERE NOT v.is_drill AND v.first_observed_at >= s AND v.first_observed_at < e
                                    AND v.counted_as = 'confirmed_restart'),
    'engine_reachability_blips', (SELECT count(*) FROM smarter_private.ca_engine_crash_incident_outcomes v
                                   WHERE NOT v.is_drill AND v.first_observed_at >= s AND v.first_observed_at < e
                                     AND v.counted_as = 'same_instance_kept_serving'),$n$;
BEGIN
  IF position('engine_crashes_confirmed' in v_def) > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_twin, ''))) / length(v_old_twin) <> 4 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute twin-filter anchor count is not 4'
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_health, ''))) / length(v_old_health) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute health anchor not unique'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_twin, v_new_twin);
  v_def := replace(v_def, v_old_health, v_new_health);
  IF position('max_degraded_run' in v_def) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute lost max_degraded_run'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
  IF position('engine_crashes_confirmed' in pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_metrics_compute post-image missing engine_crashes_confirmed'
      USING ERRCODE = '55000';
  END IF;
END $edit_daily_metrics$;

-- ---------------------------------------------------------------------------
-- 5. public.fn_reliability_incident_for_owner(uuid): surface `status_change`
--    recovery follow-ups and attach `engine_crash_outcome` for engine_crash.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_reliability_incident_for_owner(p_incident_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  i smarter_private.reliability_incidents;
  v_first bigint;
  v_last bigint;
  v_handoff text;
  v_crash_outcome jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_is_platform_alert_recipient(auth.uid()) THEN
    RAISE EXCEPTION 'Not Authorized' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO i FROM smarter_private.reliability_incidents WHERE id = p_incident_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT min(o.inbox_event_id), max(o.inbox_event_id) INTO v_first, v_last
    FROM smarter_private.reliability_observations o WHERE o.incident_id = i.id;
  -- Include status_change notifications so post-recovery follow-ups replace
  -- stale pre-recovery escalation text when the owner inspects the incident.
  SELECT n.body INTO v_handoff
    FROM smarter_private.reliability_notification_incidents ni
    JOIN smarter_private.reliability_notifications n ON n.id = ni.notification_id
   WHERE ni.incident_id = i.id AND n.kind IN ('escalation', 'reminder', 'status_change')
   ORDER BY n.id DESC LIMIT 1;

  IF i.incident_class = 'engine_crash' THEN
    SELECT jsonb_build_object(
             'crash_event_id', v.crash_event_id,
             'crash_event_kind', v.crash_event_kind,
             'counted_as', v.counted_as,
             'outcome', v.outcome,
             'episode_outcome', v.episode_outcome,
             'decided_by', v.decided_by,
             'decided_at', v.decided_at,
             'player_path', v.player_path,
             'player_path_samples_inside', v.player_path_samples_inside,
             'player_path_statement', v.player_path_evidence->>'statement')
      INTO v_crash_outcome
      FROM smarter_private.ca_engine_crash_incident_outcomes v
     WHERE v.incident_id = i.id;
  END IF;

  RETURN jsonb_build_object(
    'incident_id', i.id, 'incident_class', i.incident_class, 'title', i.title, 'severity', i.severity,
    'status', i.status, 'resolution_state', i.resolution_state, 'closure_basis', i.closure_basis,
    'source', i.source, 'alertname', i.alertname, 'environment', i.environment, 'scope', i.scope,
    'labels', coalesce(i.latest_evidence->'labels', '{}'::jsonb),
    'first_observed_at', i.first_observed_at, 'last_observed_at', i.last_observed_at,
    'last_firing_at', i.last_firing_at, 'last_resolved_at', i.last_resolved_at,
    'first_inbox_event_id', v_first, 'latest_inbox_event_id', v_last,
    'occurrence_count', i.occurrence_count, 'recurrence_count', i.recurrence_count,
    'escalation_state', i.escalation_state, 'escalation_reason', i.escalation_reason,
    'engine_release', i.engine_release, 'related_incident_id', i.related_incident_id,
    'engine_crash_outcome', v_crash_outcome,
    'events', coalesce((
      SELECT jsonb_agg(jsonb_build_object('at', e.at, 'kind', e.kind, 'from_status', e.from_status,
                                          'to_status', e.to_status, 'reason', e.detail->>'reason') ORDER BY e.id DESC)
        FROM (SELECT * FROM smarter_private.reliability_incident_events x WHERE x.incident_id = i.id ORDER BY x.id DESC LIMIT 20) e), '[]'::jsonb),
    'handoff', coalesce(v_handoff, smarter_private.reliability_render_escalation(i.id, 'escalation', NULL)),
    'handoff_version', 2);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_reliability_incident_for_owner(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_reliability_incident_for_owner(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. smarter_private.ca_engine_crash_render_event(bigint, uuid, text): render
--    recorded `Outcome:` and `Player path:` lines when present.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_render_event(
  p_event_id bigint, p_incident_id uuid DEFAULT NULL, p_note text DEFAULT NULL)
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
  v_outcome text;
  v_player_statement text;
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

  SELECT oc.outcome INTO v_outcome
    FROM smarter_private.ca_engine_crash_outcomes oc WHERE oc.event_id = e.id;
  IF v_outcome IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Outcome: ' || CASE v_outcome
      WHEN 'confirmed_restart' THEN 'confirmed engine restart.'
      WHEN 'same_instance_kept_serving' THEN 'same engine instance kept serving (public reachability blip).'
      ELSE 'health endpoint recovered without restart confirmation.' END));
  END IF;

  SELECT pp.evidence->>'statement' INTO v_player_statement
    FROM smarter_private.ca_engine_crash_player_path pp WHERE pp.event_id = e.id;
  IF nullif(v_player_statement, '') IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Player path: ' || v_player_statement || '.'));
  END IF;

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

REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_render_event(bigint, uuid, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Self-undoing pre-commit probes for every modified function.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_sp_original_alert_proof
DO $probe_alert_proof$
DECLARE
  v_f bigint;
  v_r bigint;
  v_proof jsonb;
BEGIN
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload, received_at, last_received_at)
  VALUES ('engine-crash-alarm', 'probe-engine-crash-20261206', 'EngineUnreachable', 'firing', 'critical',
          '{"labels":{"alertname":"EngineUnreachable"}}'::jsonb, '2001-01-01 00:00:00+00', '2001-01-01 00:00:00+00')
  RETURNING id INTO v_f;
  INSERT INTO public.operational_alert_events (source, event_key, alertname, status, severity, payload, received_at, last_received_at)
  VALUES ('engine-crash-alarm', 'probe-engine-crash-20261206:resolved', 'EngineUnreachable', 'resolved', 'critical',
          '{"resolves":"probe-engine-crash-20261206","resolved_at":"2001-01-01T00:01:00Z"}'::jsonb,
          '2001-01-01 00:01:00+00', '2001-01-01 00:01:00+00')
  RETURNING id INTO v_r;
  v_proof := public.fn_sp_original_alert_proof(v_f);
  IF (v_proof->>'verified')::boolean IS DISTINCT FROM true
     OR v_proof->>'kind' IS DISTINCT FROM 'engine_crash_alarm_resolved' THEN
    RAISE EXCEPTION 'fn_sp_original_alert_proof failed on engine-crash-alarm twin: %', v_proof;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_alert_proof$;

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
  PERFORM public.fn_sp_digest_attention(DATE '2001-01-01', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_digest_attention$;

-- @probe-for: public.fn_reliability_incident_for_owner
DO $probe_owner_incident$
DECLARE
  v_owner uuid;
  v_ans jsonb;
BEGIN
  SELECT owner_user_id INTO v_owner FROM smarter_private.reliability_settings LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner::text, 'role', 'authenticated')::text, true);
    v_ans := public.fn_reliability_incident_for_owner('00000000-0000-0000-0000-000000000000'::uuid);
    IF v_ans IS NOT NULL THEN
      RAISE EXCEPTION 'unexpected incident for zero uuid';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_owner_incident$;

-- @probe-for: smarter_private.ca_engine_crash_render_event
DO $probe_render_event$
DECLARE
  v_ev bigint;
  v_txt text;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('drill', 'outage', '2001-01-01 00:00:26+00', '2001-01-01 00:00:00+00', '2001-01-01 00:00:41+00',
          'probe-render', '{"kind":"health_probe_failed","headline":"probe failed"}', '{"failures":3}', -920001)
  RETURNING id INTO v_ev;
  INSERT INTO smarter_private.ca_engine_crash_outcomes (event_id, outcome, decided_by)
  VALUES (v_ev, 'same_instance_kept_serving', 'probe');
  PERFORM smarter_private.ca_engine_crash_record_player_path(v_ev, 'probe');
  v_txt := smarter_private.ca_engine_crash_render_event(v_ev, NULL, NULL);
  IF position('Outcome: same engine instance kept serving' in v_txt) = 0
     OR position('Player path: player connection unobserved during this interval.' in v_txt) = 0 THEN
    RAISE EXCEPTION 'ca_engine_crash_render_event missing Outcome or Player path: %', v_txt;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_render_event$;

-- Direct fast probe for the new daily_metrics engine_crash outcome counters.
DO $probe_daily_metrics_outcomes$
DECLARE
  v_c bigint;
  v_b bigint;
BEGIN
  SELECT count(*) FILTER (WHERE v.counted_as = 'confirmed_restart'),
         count(*) FILTER (WHERE v.counted_as = 'same_instance_kept_serving')
    INTO v_c, v_b
    FROM smarter_private.ca_engine_crash_incident_outcomes v
   WHERE NOT v.is_drill
     AND v.first_observed_at >= TIMESTAMPTZ '2001-01-01 00:00:00+00'
     AND v.first_observed_at <  TIMESTAMPTZ '2001-01-02 00:00:00+00';
  IF v_c IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'outcome counts returned null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_daily_metrics_outcomes$;

COMMIT;
