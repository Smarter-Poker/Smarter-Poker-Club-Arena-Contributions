-- 20261203042144_an_engine_crash_reaches_the_owner_with_its_cause.sql
--
-- AN ENGINE CRASH REACHES THE OWNER WITH ITS CAUSE, INSIDE A MINUTE
-- (owner order 2026-12-03: "if the engine goes down, you get a message within
-- a minute with the cause"; "if the engine restarts unexpectedly, you hear
-- about it with the cause, within a minute").
--
-- periodic-work: a detector, not compensation. The 15-second watch reads the live engine's /health from outside its host and the once-a-minute self-check confirms that watch ran; neither moves money, retries, repairs or backfills anything. The schedule is the product: an engine that died together with its host can only be noticed by something that keeps asking from outside, and "within a minute" can only be delivered by a clock.
--
-- WHAT WAS THERE:
--   * Prometheus on engine-01 fires EngineDown / EngineScrapeDown (1 minute
--     after the scrape fails) and EngineRestartedOutsideTheBreak (1 minute
--     after a counter reset). Those alerts are on the engine's own host, so a
--     host that dies takes the alarm with it, and none of them says WHY the
--     engine stopped: the owner got "Engine Restart Storm" and a generic
--     agent handoff, never the exit reason, the error, or what was running.
--   * The engine writes its own exit record to public.engine_lifecycle_logs
--     (fatal_error with the stack, shutdown_signal, shutdown_failed,
--     shutdown_deadline, leadership_shutdown) and nothing read it for a page.
--
-- WHAT THIS ADDS:
--   1. An OUTSIDE watcher. pg_cron reads https://engine.smarter.poker/health
--      every 15 seconds from the database, which does not share the engine's
--      host. Two failed reads spanning 25 seconds page "ENGINE DOWN"; a new
--      instance id or an uptime that went backwards pages "ENGINE CRASHED AND
--      RESTARTED". Worst case: about 45 seconds to the page.
--   2. The cause. public.fn_ca_engine_exit_cause reads the stopped instance's
--      own exit record (the unhandled error and its stack, the signal, the
--      hung shutdown, the lost leadership), and when the process left no
--      record at all it says so: killed outright (out of memory or SIGKILL)
--      or the host restarted, with the memory it was last seen using.
--   3. What was running: release, uptime, games, tables dealing, players
--      seated and memory, from the last healthy read before the failure.
--   4. Where an outage failed: the process still heartbeating its table
--      leases (so it is alive but unreachable), the host answering 5xx (the
--      process is gone), or nothing answering (host or network down).
--   5. One message per crash. Every engine crash signal (this watcher and the
--      three Prometheus alerts) is incident class engine_crash, and a trigger
--      gives every engine_crash incident that opens within 15 minutes of the
--      first one the same group, so the Reliability Controller attaches the
--      late Prometheus copies to the first message instead of sending more.
--      The crash message replaces the generic handoff (render branch). When
--      the engine comes back after a "DOWN" page, ONE follow-up says how it
--      stopped and how long it was down.
--   6. Quiet windows: an active or logged maintenance break (every planned
--      cutover runs inside one) and the daily 4 to 6 AM Chicago reset never
--      page from this watcher; the Prometheus copies inside 4 to 6 AM are
--      lowered to warning, which critical_only mode does not send.
--   7. The alarm cannot stop silently: a once-a-minute self-check pages
--      "EngineCrashAlarmSilent" when the 15-second job is missing, inactive
--      or has not completed a read for 90 seconds.
--   8. A drill: public.fn_ca_engine_crash_watch_drill runs the whole path on
--      a separate watch key with made-up readings (never the live tables,
--      never the live engine) and sends a message marked DRILL.
--
-- THE BACKUP ENGINE (5.161.236.0) is not watched here by design: it is
-- isolated, holds no production credential and answers inbound SSH only, so
-- there is no endpoint this database may read. The live engine is the one
-- that deals.
--
-- @probe-exempt: public.fn_ca_engine_crash_watch_tick the tick reads engine.smarter.poker over extensions.http, which a probe must not do from an install transaction; its 15-second cron runs it right after install
-- @probe-exempt: public.fn_ca_engine_crash_watch_selfcheck it reads the cron catalog and the live watch row, which only make sense once the install has committed; its own cron runs it within a minute of install and the live check below proves it
-- @probe-exempt: public.fn_ca_engine_crash_watch_drill the drill sends the owner a DRILL message through the Reliability Controller; it is run once, by hand, after install
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-15s' AND active AND schedule = '15 seconds' AND command = 'SELECT public.fn_ca_engine_crash_watch_tick()') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-selfcheck' AND active AND schedule = '* * * * *') AND (smarter_private.reliability_classify('engine-crash-alarm', 'EngineCrashed', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('engine-crash-alarm', 'EngineUnreachable', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('alertmanager', 'EngineRestartedOutsideTheBreak', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('alertmanager', 'EngineDown', 'critical', false)).incident_class = 'engine_crash' AND (smarter_private.reliability_classify('alertmanager', 'EngineScrapeDown', 'critical', false)).incident_class = 'engine_crash' AND strpos(pg_get_functiondef('smarter_private.reliability_render_escalation(uuid,text,bigint)'::regprocedure), 'ENGINE CRASH MESSAGE (20261203042144)') > 0 AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ca_engine_crash_episode' AND tgrelid = 'smarter_private.reliability_incidents'::regclass AND tgenabled = 'O') AND NOT has_function_privilege('anon', 'public.fn_ca_engine_crash_watch_tick()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_engine_crash_watch_drill()', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- ===========================================================================
-- 1. State and history
-- ===========================================================================

CREATE TABLE IF NOT EXISTS smarter_private.ca_engine_crash_watch_state (
  watch_key text PRIMARY KEY CHECK (watch_key IN ('live', 'drill')),
  last_run_at timestamptz,
  last_ok_at timestamptz,
  instance_id text,
  release text,
  uptime_s bigint,
  snapshot jsonb,
  down_since timestamptz,
  down_failures integer NOT NULL DEFAULT 0,
  down_http_status integer,
  down_error text,
  down_event_id bigint,
  down_alert_id bigint,
  pending_resolves jsonb NOT NULL DEFAULT '[]'::jsonb,
  silent_event_key text,
  ticks bigint NOT NULL DEFAULT 0,
  last_result jsonb
);

INSERT INTO smarter_private.ca_engine_crash_watch_state (watch_key)
VALUES ('live'), ('drill')
ON CONFLICT (watch_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS smarter_private.ca_engine_crash_events (
  id bigserial PRIMARY KEY,
  watch_key text NOT NULL CHECK (watch_key IN ('live', 'drill')),
  kind text NOT NULL CHECK (kind IN ('restart', 'outage')),
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  stopped_at timestamptz,
  back_at timestamptz,
  crashed_instance text,
  new_instance text,
  release text,
  new_release text,
  quiet_reason text,
  cause jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot jsonb,
  probe jsonb,
  alert_event_id bigint,
  notification_id bigint,
  followup_notification_id bigint
);

CREATE INDEX IF NOT EXISTS ca_engine_crash_events_watch_detected
  ON smarter_private.ca_engine_crash_events (watch_key, detected_at DESC);

ALTER TABLE smarter_private.ca_engine_crash_watch_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.ca_engine_crash_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_engine_crash_watch_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON smarter_private.ca_engine_crash_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE smarter_private.ca_engine_crash_events_id_seq FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 2. The cause: the stopped instance's own exit record
-- ===========================================================================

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
      'kind', 'killed',
      'headline', left('it stopped without writing any exit record, so the process was killed outright (out of memory or SIGKILL) or the host itself restarted' || v_mem, 400),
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
      format('it was stopped on purpose with %s outside every planned window (a restart command, a deploy outside the break, or the health watchdog)',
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

-- ===========================================================================
-- 3. The quiet windows
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.fn_ca_engine_quiet_reason(p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_at IS NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM public.engine_maintenance_break b
                  WHERE b.break_started_at IS NOT NULL
                    AND p_at BETWEEN b.break_started_at - interval '2 minutes'
                                 AND coalesce(b.break_ends_at, b.break_started_at + interval '12 minutes') + interval '3 minutes')
      THEN 'a maintenance break was in progress'
    WHEN EXISTS (SELECT 1 FROM public.engine_maintenance_break_log l
                  WHERE p_at BETWEEN l.break_started_at - interval '2 minutes'
                                 AND coalesce(l.break_ended_at, l.break_started_at + interval '12 minutes') + interval '3 minutes')
      THEN 'inside a logged maintenance break'
    WHEN (p_at AT TIME ZONE 'America/Chicago')::time >= time '04:00'
     AND (p_at AT TIME ZONE 'America/Chicago')::time < time '06:00'
      THEN 'the daily 4 to 6 AM Chicago maintenance window'
  END
$function$;

-- ===========================================================================
-- 4. The crash message
-- ===========================================================================

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_duration(p_seconds numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  WITH t AS (SELECT greatest(round(p_seconds), 0)::bigint AS s)
  SELECT CASE
    WHEN p_seconds IS NULL THEN 'an unknown time'
    WHEN t.s < 90 THEN t.s::text || CASE WHEN t.s = 1 THEN ' second' ELSE ' seconds' END
    WHEN t.s < 3600 THEN (t.s / 60)::text || ' minutes'
                         || CASE WHEN t.s % 60 = 0 THEN '' WHEN t.s % 60 = 1 THEN ' 1 second' ELSE ' ' || (t.s % 60)::text || ' seconds' END
    WHEN t.s < 172800 THEN (t.s / 3600)::text || CASE WHEN t.s / 3600 = 1 THEN ' hour' ELSE ' hours' END
                         || CASE WHEN (t.s % 3600) / 60 = 0 THEN '' WHEN (t.s % 3600) / 60 = 1 THEN ' 1 minute' ELSE ' ' || ((t.s % 3600) / 60)::text || ' minutes' END
    ELSE (t.s / 86400)::text || ' days'
  END
  FROM t
$function$;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_chicago(p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN p_at IS NULL THEN 'an unknown time'
    ELSE to_char(p_at AT TIME ZONE 'America/Chicago', 'FMHH12:MI:SS AM') || ' Chicago, '
         || to_char(p_at AT TIME ZONE 'America/Chicago', 'Mon FMDD') END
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
BEGIN
  SELECT * INTO e FROM smarter_private.ca_engine_crash_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN 'ENGINE CRASH ALARM: the crash record ' || coalesce(p_event_id::text, '(none)') || ' was not found.';
  END IF;
  s := coalesce(e.snapshot, '{}'::jsonb);

  v_head := CASE
    WHEN e.kind = 'restart' THEN 'ENGINE CRASHED AND RESTARTED'
    WHEN e.back_at IS NULL THEN 'ENGINE DOWN'
    ELSE 'ENGINE WAS DOWN' END;
  IF e.watch_key = 'drill' THEN
    v_head := 'DRILL, not a real crash. ' || v_head;
  END IF;
  v_lines := array_append(v_lines, v_head);
  v_lines := array_append(v_lines, ('When: it stopped at ' || smarter_private.ca_engine_crash_chicago(coalesce(e.stopped_at, e.detected_at)) || '.'));
  v_lines := array_append(v_lines, ('Cause: ' || coalesce(e.cause->>'headline', 'not known') || '.'));
  IF nullif(e.cause->>'stack', '') IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Stack: ' || replace(e.cause->>'stack', E'\n', ' | ')));
  END IF;
  IF e.kind = 'outage' AND nullif(e.probe->>'diagnosis', '') IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Where it failed: ' || (e.probe->>'diagnosis') || '.'));
  END IF;

  IF nullif(s->>'release', '') IS NOT NULL THEN v_running := array_append(v_running, ('release ' || (s->>'release'))); END IF;
  IF nullif(s->>'uptime_s', '') IS NOT NULL THEN
    v_running := array_append(v_running, ('up ' || smarter_private.ca_engine_crash_duration((s->>'uptime_s')::numeric)));
  END IF;
  IF nullif(s->>'games', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'games') || ' games running')); END IF;
  IF nullif(s->>'tables_dealing', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'tables_dealing') || ' tables dealing')); END IF;
  IF nullif(s->>'players_seated', '') IS NOT NULL THEN v_running := array_append(v_running, ((s->>'players_seated') || ' players seated')); END IF;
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
  v_lines := array_append(v_lines, 'Agent handoff: find what stopped the engine at its source and fix it there.');
  IF p_incident_id IS NOT NULL THEN
    v_lines := array_append(v_lines, ('Incident ID: ' || p_incident_id::text));
  END IF;
  v_lines := v_lines || ('Evidence: ca_engine_crash_events id ' || e.id::text
                         || coalesce('; ' || (e.cause->>'evidence'), '')
                         || coalesce('; instance ' || coalesce(e.crashed_instance, e.cause->>'instance'), ''));
  RETURN left(array_to_string(v_lines, E'\n'), 2000);
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_render(p_incident_id uuid, p_kind text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
AS $function$
DECLARE
  i smarter_private.reliability_incidents;
  v_event bigint;
  v_watch text;
BEGIN
  SELECT * INTO STRICT i FROM smarter_private.reliability_incidents WHERE id = p_incident_id;
  -- The crash record this incident's own alert names (the alert row carries
  -- crash_event_id from the moment it is written, before any escalation).
  SELECT e.id INTO v_event
    FROM smarter_private.reliability_observations o
    JOIN public.operational_alert_events a ON a.id = o.inbox_event_id AND a.source = 'engine-crash-alarm'
    JOIN smarter_private.ca_engine_crash_events e ON e.id = (a.payload->>'crash_event_id')::bigint
   WHERE o.incident_id = p_incident_id AND jsonb_typeof(a.payload->'crash_event_id') = 'number'
   ORDER BY e.id DESC LIMIT 1;
  IF v_event IS NULL THEN
    v_watch := CASE WHEN i.alertname ILIKE '%Drill%' THEN 'drill' ELSE 'live' END;
    SELECT e.id INTO v_event
      FROM smarter_private.ca_engine_crash_events e
     WHERE e.watch_key = v_watch AND e.quiet_reason IS NULL
       AND e.detected_at BETWEEN coalesce(i.first_observed_at, i.created_at) - interval '15 minutes'
                             AND coalesce(i.first_observed_at, i.created_at) + interval '15 minutes'
     ORDER BY abs(extract(epoch FROM (e.detected_at - coalesce(i.first_observed_at, i.created_at)))), e.id DESC
     LIMIT 1;
  END IF;
  IF v_event IS NOT NULL THEN
    RETURN smarter_private.ca_engine_crash_render_event(v_event, i.id, NULL);
  END IF;
  RETURN left(format(
    E'ENGINE CRASH ALARM\nThe engine host''s own monitor reports %s at %s.\nCause: being read from the engine''s own exit record; a follow-up message carries it.\nAgent handoff: find what stopped the engine at its source and fix it there.\nIncident ID: %s',
    i.alertname, smarter_private.ca_engine_crash_chicago(coalesce(i.first_observed_at, i.created_at)), i.id), 2000);
END
$function$;

-- The Reliability Controller's escalation renderer: an engine crash says what
-- happened, why, what was running and whether it is back.
DO $patch_render$
DECLARE
  v_def text := pg_get_functiondef('smarter_private.reliability_render_escalation(uuid,text,bigint)'::regprocedure);
  v_anchor text := E'  SELECT * INTO STRICT i FROM smarter_private.reliability_incidents WHERE id = p_incident_id;\n  -- A live claim names who is already working this incident (20261118).';
  v_insert text := E'  SELECT * INTO STRICT i FROM smarter_private.reliability_incidents WHERE id = p_incident_id;\n'
    || E'  -- ENGINE CRASH MESSAGE (20261203042144): an engine crash says what happened,\n'
    || E'  -- why, what was running and whether it is back, in place of the generic handoff.\n'
    || E'  IF i.incident_class = ''engine_crash'' THEN\n'
    || E'    RETURN left(smarter_private.ca_engine_crash_render(i.id, p_kind), 2000);\n'
    || E'  END IF;\n'
    || E'  -- A live claim names who is already working this incident (20261118).';
BEGIN
  IF md5(v_def) <> '85527cebffa438a34d06cd359557b79d' THEN
    RAISE EXCEPTION 'reliability_render_escalation changed since this migration was written (md5 %)', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'reliability_render_escalation anchor is not unique';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_insert);
END
$patch_render$;

-- ===========================================================================
-- 5. The class, and one message per crash
-- ===========================================================================

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note, runbook_ref, triage_hint)
VALUES
  (50, 'engine-crash-alarm', 'EngineCrashed', '%', '%', 'engine_crash',
   'critical', false, true, 'outside watcher (20261203042144): the live engine restarted with no planned window',
   'docs/runbooks/engine-down.md', 'Read the Cause line: it is the stopped instance''s own exit record.'),
  (50, 'engine-crash-alarm', 'EngineUnreachable', '%', '%', 'engine_crash',
   'critical', false, true, 'outside watcher (20261203042144): the live engine stopped answering /health for 25 seconds',
   'docs/runbooks/engine-down.md', 'Read Where it failed: process, host or network.'),
  (50, 'engine-crash-alarm', 'EngineCrashAlarmDrill', '%', '%', 'engine_crash',
   'critical', false, true, 'outside watcher drill (20261203042144): made-up readings, never the live engine',
   'docs/runbooks/engine-down.md', 'A drill. Nothing to fix.'),
  (50, 'engine-crash-alarm', 'EngineCrashAlarmSilent', '%', '%', 'monitoring_self',
   'critical', false, true, 'outside watcher self-check (20261203042144): the 15-second engine crash watch stopped running',
   'docs/runbooks/engine-down.md', 'Check cron.job ca-engine-crash-watch-15s and its cron.job_run_details.')
ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO UPDATE
  SET incident_class = EXCLUDED.incident_class, default_severity = EXCLUDED.default_severity,
      is_incident = true, note = EXCLUDED.note, triage_hint = EXCLUDED.triage_hint, runbook_ref = EXCLUDED.runbook_ref;

-- The engine host's own three crash alerts join the same class, so they
-- attach to the outside watcher's one message instead of sending their own.
UPDATE smarter_private.reliability_alert_classes
   SET incident_class = 'engine_crash', note = left(coalesce(note, '') || '; engine_crash since 20261203042144', 500)
 WHERE source_pattern = '%' AND alertname_pattern = 'EngineDown' AND severity_pattern = '%' AND job_pattern = '%';
UPDATE smarter_private.reliability_alert_classes
   SET incident_class = 'engine_crash', note = left(coalesce(note, '') || '; engine_crash since 20261203042144', 500)
 WHERE source_pattern = '%' AND alertname_pattern = 'EngineScrapeDown' AND severity_pattern = '%' AND job_pattern = '%';
UPDATE smarter_private.reliability_alert_classes
   SET incident_class = 'engine_crash', note = left(coalesce(note, '') || '; engine_crash since 20261203042144', 500)
 WHERE source_pattern = '%' AND alertname_pattern = 'EngineRestartedOutsideTheBreak' AND severity_pattern = '%' AND job_pattern = '%';

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_episode()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v_prefix text;
  v_key text;
BEGIN
  IF NEW.incident_class IS DISTINCT FROM 'engine_crash' THEN
    RETURN NEW;
  END IF;
  -- The 4 to 6 AM Chicago reset: the engine host's own copies stay recorded
  -- but are not sent (critical_only mode sends critical alone).
  IF NEW.source IS DISTINCT FROM 'engine-crash-alarm'
     AND NEW.severity = 'critical'
     AND public.fn_ca_engine_quiet_reason(CASE WHEN TG_OP = 'INSERT' THEN coalesce(NEW.first_observed_at, clock_timestamp())
                                               ELSE clock_timestamp() END) = 'the daily 4 to 6 AM Chicago maintenance window' THEN
    NEW.severity := 'warning';
  END IF;
  -- One message per crash: every engine_crash incident that opens (or opens
  -- again) within 15 minutes of the first joins the first one's group, so
  -- reliability_escalate attaches it to that message.
  IF TG_OP = 'INSERT' OR NEW.recurrence_count > OLD.recurrence_count THEN
    v_prefix := CASE WHEN NEW.alertname ILIKE '%Drill%' THEN 'engine_crash_drill|' ELSE 'engine_crash|' END;
    PERFORM pg_advisory_xact_lock(hashtextextended('ca-engine-crash-episode:' || v_prefix, 0));
    SELECT max(x.group_key) INTO v_key
      FROM smarter_private.reliability_incidents x
     WHERE x.group_key LIKE v_prefix || '%'
       AND x.group_key >= v_prefix || to_char((clock_timestamp() - interval '15 minutes') AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS');
    NEW.group_key := coalesce(v_key, v_prefix || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS'));
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS ca_engine_crash_episode ON smarter_private.reliability_incidents;
CREATE TRIGGER ca_engine_crash_episode
  BEFORE INSERT OR UPDATE OF recurrence_count, severity ON smarter_private.reliability_incidents
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_crash_episode();

-- ===========================================================================
-- 6. The watcher
-- ===========================================================================

-- Records one firing alert, then makes sure THIS crash reached the owner: a
-- new escalation is delivered at once; an escalation that attached to an
-- earlier message (or no escalation at all, when the incident refired) gets
-- a message of its own about this crash.
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_emit(
  p_key text, p_alertname text, p_event_key text, p_event_id bigint, p_summary text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
AS $function$
DECLARE
  e smarter_private.ca_engine_crash_events;
  v_before bigint;
  v_alert bigint;
  v_incident uuid;
  v_note bigint;
  v_deliver jsonb;
BEGIN
  SELECT * INTO STRICT e FROM smarter_private.ca_engine_crash_events WHERE id = p_event_id;
  SELECT coalesce(max(id), 0) INTO v_before FROM smarter_private.reliability_notifications;

  v_alert := public.fn_record_operational_alert('engine-crash-alarm', p_event_key, p_alertname, 'firing', 'critical',
    jsonb_build_object(
      'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
      'summary', left(p_summary, 300),
      'detected_at', e.detected_at,
      'labels', jsonb_build_object('alertname', p_alertname, 'severity', 'critical', 'component', 'engine',
                                   'scope_id', CASE WHEN p_key = 'drill' THEN 'engine-crash-alarm-drill' ELSE 'club-arena-engine' END,
                                   'run', 'crash-event-' || e.id::text),
      'alert', jsonb_build_object('labels', jsonb_build_object('alertname', p_alertname, 'severity', 'critical', 'component', 'engine'),
                                  'annotations', jsonb_build_object('summary', left(p_summary, 300))),
      'crash_event_id', e.id, 'cause', e.cause, 'snapshot', e.snapshot, 'probe', e.probe,
      'instances', jsonb_build_object('crashed', e.crashed_instance, 'new', e.new_instance),
      'drill', p_key = 'drill'));
  UPDATE smarter_private.ca_engine_crash_events SET alert_event_id = v_alert WHERE id = e.id;

  SELECT o.incident_id INTO v_incident
    FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = v_alert AND o.incident_id IS NOT NULL
   ORDER BY o.id DESC LIMIT 1;

  SELECT n.id INTO v_note
    FROM smarter_private.reliability_notifications n
   WHERE n.id > v_before AND n.incident_id = v_incident AND n.kind = 'escalation'
   ORDER BY n.id LIMIT 1;

  IF v_note IS NULL AND v_incident IS NOT NULL THEN
    v_note := smarter_private.reliability_enqueue_notification(
      v_incident, 'status_change', smarter_private.ca_engine_crash_render_event(e.id, v_incident, NULL));
  END IF;
  UPDATE smarter_private.ca_engine_crash_events SET notification_id = v_note WHERE id = e.id;

  IF v_note IS NOT NULL THEN
    BEGIN
      v_deliver := smarter_private.reliability_deliver_notifications(5, v_note);
    EXCEPTION WHEN OTHERS THEN
      -- The minute tick delivers whatever is still queued.
      v_deliver := jsonb_build_object('error', left(SQLSTATE || ': ' || SQLERRM, 300));
    END;
  END IF;
  RETURN jsonb_build_object('alert_event_id', v_alert, 'incident_id', v_incident, 'notification_id', v_note, 'deliver', v_deliver);
END
$function$;

-- The single follow-up after a "DOWN" page: on the outage's own incident.
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_followup(
  p_down_event_id bigint, p_event_id bigint, p_note text)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
AS $function$
DECLARE
  d smarter_private.ca_engine_crash_events;
  v_incident uuid;
  v_note bigint;
BEGIN
  SELECT * INTO d FROM smarter_private.ca_engine_crash_events WHERE id = p_down_event_id;
  IF d.id IS NULL OR d.followup_notification_id IS NOT NULL THEN
    RETURN NULL;
  END IF;
  SELECT o.incident_id INTO v_incident
    FROM smarter_private.reliability_observations o
   WHERE o.inbox_event_id = d.alert_event_id AND o.incident_id IS NOT NULL
   ORDER BY o.id DESC LIMIT 1;
  IF v_incident IS NULL THEN
    RETURN NULL;
  END IF;
  v_note := smarter_private.reliability_enqueue_notification(
    v_incident, 'status_change', smarter_private.ca_engine_crash_render_event(p_event_id, v_incident, p_note));
  UPDATE smarter_private.ca_engine_crash_events SET followup_notification_id = v_note WHERE id = d.id;
  BEGIN
    PERFORM smarter_private.reliability_deliver_notifications(5, v_note);
  EXCEPTION WHEN OTHERS THEN
    NULL; -- the minute tick delivers it
  END;
  RETURN v_note;
END
$function$;

-- One step of the watch for one reading. p_probe:
--   {"health": <the /health body or null>, "http_status": int, "error": text,
--    "heartbeat_age_s": numeric (drill only)}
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
BEGIN
  IF p_key NOT IN ('live', 'drill') THEN
    RAISE EXCEPTION 'unknown watch key %', p_key;
  END IF;
  SELECT * INTO STRICT st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = p_key FOR UPDATE;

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
    v_restart := st.last_ok_at IS NOT NULL
                 AND v_uptime < extract(epoch FROM (p_now - st.last_ok_at)) + 5;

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
              v_quiet, v_cause, st.snapshot, jsonb_build_object('uptime_s', round(v_uptime)))
      RETURNING id INTO v_event;
      IF v_quiet IS NULL THEN
        IF st.down_event_id IS NOT NULL THEN
          -- The owner already has "ENGINE DOWN": one follow-up with the cause.
          PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, v_event,
            'This follows the ENGINE DOWN message: the engine is back, and the Cause line now reads its own exit record.');
          UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now WHERE id = st.down_event_id;
        ELSE
          v_emit := smarter_private.ca_engine_crash_emit(p_key,
            CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
            'restart:' || p_key || ':' || v_instance, v_event,
            'The engine crashed and restarted: ' || coalesce(v_cause->>'headline', 'cause unknown'));
          st.pending_resolves := st.pending_resolves || jsonb_build_array(jsonb_build_object(
            'event_key', 'restart:' || p_key || ':' || v_instance, 'at', p_now,
            'alertname', CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,
            'run', 'crash-event-' || v_event::text));
        END IF;
      END IF;
      v_result := jsonb_build_object('restart', v_event, 'quiet', v_quiet, 'emit', v_emit);
    ELSIF st.down_event_id IS NOT NULL THEN
      -- The same process answers again: the outage was in between.
      UPDATE smarter_private.ca_engine_crash_events SET back_at = p_now WHERE id = st.down_event_id;
      PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, st.down_event_id,
        'It never restarted (same instance ' || v_instance || '), so the outage was between the internet and the engine, not the engine process.');
      v_result := jsonb_build_object('recovered_same_instance', st.down_event_id);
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
           ticks = ticks + 1, last_result = v_result || jsonb_build_object('ok', true, 'at', p_now)
     WHERE watch_key = p_key;
    RETURN v_result || jsonb_build_object('ok', true);
  END IF;

  -- Not answering.
  st.down_since := coalesce(st.down_since, p_now);
  st.down_failures := st.down_failures + 1;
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
        WHEN v_hb IS NOT NULL AND v_hb < 30 THEN
          format('the engine process is still running (it heartbeated its table leases %s seconds ago) but cannot be reached from outside, so the proxy or network in front of it failed', round(v_hb))
        WHEN v_status BETWEEN 500 AND 599 THEN
          format('the host is up and its proxy answered HTTP %s, so the engine process itself is not running', v_status)
        WHEN v_status IS NOT NULL AND v_status <> 200 THEN
          format('the host answered HTTP %s instead of the engine''s health report', v_status)
        WHEN v_status = 200 THEN
          'the host answered, but not with the engine''s health report'
        ELSE
          'nothing answered at all (' || coalesce(left(p_probe->>'error', 120), 'no response') || '), so the engine host or its network is down'
      END;
      v_cause := public.fn_ca_engine_exit_cause(st.instance_id, st.snapshot);
      IF v_cause->>'kind' IN ('killed', 'unknown') THEN
        v_cause := v_cause || jsonb_build_object('headline', left(
          'not known yet: the stopped process has written no exit record so far (it may still be dying, have been killed, or the host may be down); the follow-up when it comes back says how it stopped', 400));
      END IF;
      INSERT INTO smarter_private.ca_engine_crash_events
        (watch_key, kind, detected_at, stopped_at, crashed_instance, release, cause, snapshot, probe)
      VALUES (p_key, 'outage', p_now, st.down_since, st.instance_id, st.release, v_cause, st.snapshot,
              jsonb_strip_nulls(jsonb_build_object('http_status', v_status, 'error', left(p_probe->>'error', 300),
                                                   'heartbeat_age_s', round(v_hb), 'diagnosis', v_diag,
                                                   'failures', st.down_failures,
                                                   'event_key', 'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text)))
      RETURNING id INTO v_event;
      v_emit := smarter_private.ca_engine_crash_emit(p_key,
        CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineUnreachable' END,
        'outage:' || p_key || ':' || floor(extract(epoch FROM st.down_since))::bigint::text, v_event,
        'The engine is not answering: ' || v_diag);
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
         last_result = v_result || jsonb_build_object('ok', false, 'at', p_now, 'http_status', v_status)
   WHERE watch_key = p_key;
  RETURN v_result || jsonb_build_object('ok', false, 'failures', st.down_failures);
END
$function$;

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
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-engine-crash-watch-tick', 0)) THEN
    RETURN jsonb_build_object('skipped', 'busy');
  END IF;
  BEGIN
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body
      FROM extensions.http((
        'GET', 'https://engine.smarter.poker/health',
        ARRAY[extensions.http_header('User-Agent', 'club-arena-engine-crash-watch')],
        NULL, NULL)::extensions.http_request) h;
    IF v_status = 200 THEN
      BEGIN
        v_health := v_body::jsonb;
      EXCEPTION WHEN OTHERS THEN
        v_health := NULL;
        v_error := 'the body was not JSON';
      END;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_status := NULL;
    v_error := left(SQLERRM, 300);
  END;
  RETURN public.fn_ca_engine_crash_watch_step('live',
    jsonb_build_object('health', v_health, 'http_status', v_status, 'error', v_error));
END
$function$;

-- ===========================================================================
-- 7. The alarm cannot stop silently
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  v_problem text;
  v_key text;
BEGIN
  SELECT * INTO STRICT st FROM smarter_private.ca_engine_crash_watch_state WHERE watch_key = 'live' FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-15s' AND active) THEN
    v_problem := 'the 15-second job ca-engine-crash-watch-15s is missing or switched off';
  ELSIF st.last_run_at IS NULL OR st.last_run_at < clock_timestamp() - interval '90 seconds' THEN
    v_problem := 'the 15-second engine crash watch has not completed a read since '
                 || smarter_private.ca_engine_crash_chicago(st.last_run_at);
  END IF;

  IF v_problem IS NOT NULL AND st.silent_event_key IS NULL THEN
    v_key := 'silent:' || floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', v_key, 'EngineCrashAlarmSilent', 'firing', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'summary', 'The engine crash alarm stopped watching: ' || v_problem,
                         'detected_at', clock_timestamp(),
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = v_key WHERE watch_key = 'live';
  ELSIF v_problem IS NULL AND st.silent_event_key IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', st.silent_event_key || ':resolved', 'EngineCrashAlarmSilent', 'resolved', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'resolved_at', clock_timestamp(), 'resolves', st.silent_event_key,
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = NULL WHERE watch_key = 'live';
  END IF;
  RETURN jsonb_build_object('ok', v_problem IS NULL, 'problem', v_problem, 'last_run_at', st.last_run_at);
END
$function$;

-- ===========================================================================
-- 8. The drill: the whole path, on made-up readings, marked DRILL
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_drill()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_t0 timestamptz := clock_timestamp();
  v_run text := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISS');
  v_steps jsonb := '[]'::jsonb;
  v_healthy_a jsonb;
  v_healthy_b jsonb;
BEGIN
  UPDATE smarter_private.ca_engine_crash_watch_state
     SET last_run_at = NULL, last_ok_at = NULL, instance_id = NULL, release = NULL, uptime_s = NULL, snapshot = NULL,
         down_since = NULL, down_failures = 0, down_http_status = NULL, down_error = NULL,
         down_event_id = NULL, down_alert_id = NULL, pending_resolves = '[]'::jsonb, last_result = NULL
   WHERE watch_key = 'drill';
  v_healthy_a := jsonb_build_object('uptime', 7260, 'instanceId', 'drill-a-' || v_run, 'version', 'drill000', 'status', 'ok',
    'cluster', jsonb_build_object('games', 3), 'dealRate', jsonb_build_object('tablesExpectedDealing', 2),
    'humansSeatedTotal', 0, 'memory', jsonb_build_object('rssMb', 1024, 'hostTotalMb', 65536));
  v_healthy_b := v_healthy_a || jsonb_build_object('uptime', 12, 'instanceId', 'drill-b-' || v_run);

  v_steps := v_steps || jsonb_build_array(public.fn_ca_engine_crash_watch_step('drill', jsonb_build_object('health', v_healthy_a, 'http_status', 200), v_t0));
  v_steps := v_steps || jsonb_build_array(public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('health', NULL, 'http_status', 502, 'heartbeat_age_s', 300), v_t0 + interval '15 seconds'));
  v_steps := v_steps || jsonb_build_array(public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('health', NULL, 'http_status', 502, 'heartbeat_age_s', 300), v_t0 + interval '45 seconds'));
  v_steps := v_steps || jsonb_build_array(public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('health', v_healthy_b || jsonb_build_object('uptime', 12), 'http_status', 200), v_t0 + interval '75 seconds'));
  v_steps := v_steps || jsonb_build_array(public.fn_ca_engine_crash_watch_step('drill',
    jsonb_build_object('health', v_healthy_b || jsonb_build_object('uptime', 117), 'http_status', 200), v_t0 + interval '180 seconds'));
  RETURN jsonb_build_object('run', v_run, 'steps', v_steps);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_exit_cause(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_quiet_reason(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_duration(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_chicago(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_render_event(bigint, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_render(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_episode() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_emit(text, text, text, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_followup(bigint, bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_tick() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_drill() FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 9. The schedule
-- ===========================================================================

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('ca-engine-crash-watch-15s', 'ca-engine-crash-watch-selfcheck');
SELECT cron.schedule('ca-engine-crash-watch-15s', '15 seconds', 'SELECT public.fn_ca_engine_crash_watch_tick()');
SELECT cron.schedule('ca-engine-crash-watch-selfcheck', '* * * * *', 'SELECT public.fn_ca_engine_crash_watch_selfcheck()');

-- ===========================================================================
-- 10. Probes: every new or changed definer function runs once before COMMIT,
--     inside a subtransaction that is always undone (drill rows only).
-- ===========================================================================

-- @probe-for: public.fn_ca_engine_exit_cause
DO $probe$
BEGIN
  PERFORM public.fn_ca_engine_exit_cause('probe-no-such-instance',
    '{"memory": {"rssMb": 1024, "hostTotalMb": 65536}, "uptime": 60}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_engine_crash_watch_step
DO $probe$
BEGIN
  PERFORM public.fn_ca_engine_crash_watch_step('drill',
    '{"http_status": 200, "health": {"uptime": 60, "instanceId": "probe-a", "version": "probe000"}}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_engine_crash_emit
DO $probe$
DECLARE v_event bigint;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, crashed_instance, new_instance, release, cause, snapshot)
  VALUES ('drill', 'restart', 'probe-a', 'probe-b', 'probe000', '{"kind": "probe", "headline": "install probe"}'::jsonb, '{}'::jsonb)
  RETURNING id INTO v_event;
  PERFORM smarter_private.ca_engine_crash_emit('drill', 'EngineCrashAlarmDrill', 'probe:drill:emit', v_event, 'install probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.ca_engine_crash_followup
DO $probe$
DECLARE v_down bigint; v_back bigint;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, crashed_instance, release, cause, snapshot)
  VALUES ('drill', 'outage', 'probe-a', 'probe000', '{"kind": "probe", "headline": "install probe"}'::jsonb, '{}'::jsonb)
  RETURNING id INTO v_down;
  PERFORM smarter_private.ca_engine_crash_emit('drill', 'EngineCrashAlarmDrill', 'probe:drill:down', v_down, 'install probe');
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, crashed_instance, new_instance, release, cause, snapshot)
  VALUES ('drill', 'restart', 'probe-a', 'probe-b', 'probe000', '{"kind": "probe", "headline": "install probe"}'::jsonb, '{}'::jsonb)
  RETURNING id INTO v_back;
  PERFORM smarter_private.ca_engine_crash_followup(v_down, v_back, 'install probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.reliability_render_escalation
DO $probe$
DECLARE v_incident uuid; v_text text;
BEGIN
  INSERT INTO smarter_private.ca_engine_crash_events (watch_key, kind, crashed_instance, new_instance, release, cause, snapshot)
  VALUES ('drill', 'restart', 'probe-a', 'probe-b', 'probe000', '{"kind": "probe", "headline": "install probe"}'::jsonb, '{}'::jsonb);
  INSERT INTO smarter_private.reliability_incidents
    (fingerprint, incident_class, title, severity, source, alertname, group_key, first_observed_at, last_observed_at, opened_at)
  VALUES ('engine-crash-install-probe', 'engine_crash', 'install probe', 'critical', 'engine-crash-alarm', 'EngineCrashAlarmDrill',
          'engine_crash_drill|probe', clock_timestamp(), clock_timestamp(), clock_timestamp())
  RETURNING id INTO v_incident;
  v_text := smarter_private.reliability_render_escalation(v_incident, 'escalation', NULL);
  IF position('DRILL, not a real crash.' IN coalesce(v_text, '')) = 0 THEN
    RAISE EXCEPTION 'engine crash probe: the renderer did not take the engine crash branch: %', left(coalesce(v_text, '<null>'), 200);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
