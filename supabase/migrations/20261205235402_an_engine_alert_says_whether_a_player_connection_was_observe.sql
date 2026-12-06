-- 20261205235402_an_engine_alert_says_whether_a_player_connection_was_observe.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AN ENGINE ALERT SAYS WHETHER A PLAYER CONNECTION WAS OBSERVED
--
-- WHAT WAS MISSING. An engine_crash incident says the public health read
-- failed (20261203042144) and, since 20261205210935, whether the engine
-- process survived. It did not say whether a player could open a table while
-- it lasted. That question is already asked from outside every five minutes:
-- the World Hub's table-socket-probe signs in, opens a real WebSocket to a
-- table that is dealing, waits for the first SNAPSHOT and writes one row to
-- public.probe_heartbeats (docs/REALTIME-CONNECTIONS-PROGRAMME.md, phase 6).
-- Nothing joined the two records.
--
-- On 2026-12-04 the health reads failed from 14:10:49 to 14:11:30 UTC
-- (08:10:49 to 08:11:30 Chicago; ca_engine_crash_events id 11, incident
-- 937401d7-0ad1-4fb2-866a-c6d7ad7fe273). Read from production on 2026-12-05:
-- the probe ran at 14:08:01 UTC (probe_heartbeats id 99496, ok, SNAPSHOT in
-- 608 ms) and at 14:13:01 UTC (id 99497, ok, SNAPSHOT in 573 ms). Neither
-- ran inside the 41 seconds. The honest record is that nobody observed the
-- player path during that interval, and the incident did not say so.
--
-- WHAT THIS ADDS.
--   1. smarter_private.ca_engine_crash_player_path: one row per crash event
--      that raised an alert, written once, append-only. It holds the
--      interval, the probe samples around it (the nearest sample that ended
--      before it, every sample that overlapped it, the first sample that
--      started after it) and one of four observations:
--        player_connected          every sample inside the interval reached
--                                  a table snapshot
--        player_connection_failed  every sample inside the interval failed
--        mixed                     both happened inside the interval
--        unobserved                no sample ran inside the interval; the
--                                  evidence says, in these words, "player
--                                  connection unobserved during this interval"
--      A sample the probe itself marked skipped (the announced break, an
--      owner floor park) observed nothing and is listed but not counted.
--   2. The record is written by the arrival of the probe sample that
--      completes it: an AFTER INSERT trigger on public.probe_heartbeats,
--      for table-socket-probe rows only, records every recovered alerted
--      crash event of the live watch that has no record yet and whose
--      interval ended before that sample started. The incident the event's
--      own alert opened gets one appended reliability_incident_events row of
--      kind engine_crash_player_path. Nothing is polled and nothing is
--      scheduled; if the probe stops, the incident reads 'pending'.
--   3. smarter_private.ca_engine_crash_incident_outcomes gains three columns
--      at its end: player_path, player_path_samples_inside and
--      player_path_evidence (its own event's record, else the episode's).
--   4. History: event 11 gets its record from the two real samples. The
--      migration refuses to install if production's probe_heartbeats does
--      not hold exactly those two samples around the interval.
--
-- WHAT THIS DOES NOT CHANGE. fn_ca_engine_crash_watch_step, the tick, the
-- page, its text, the classes, the grouping, the thresholds, the quiet
-- windows and every schedule are untouched: this migration defines none of
-- them. The probe, its five-minute cadence and its runner are untouched. A
-- page never waits for a probe sample: the record is written later, by a
-- different transaction, and the trigger catches its own errors so a probe
-- heartbeat is never refused because of it.
--
-- WHY NO EXTRA PROBE RUN IS REQUESTED HERE. The probe's runner is a World
-- Hub route that only the OpenClaw dispatcher's own clock calls, with the
-- World Hub's cron secret. This database holds no credential for that route
-- and the dispatcher takes no requests, so an on-demand run cannot be asked
-- for from this repository without copying that secret into the database or
-- adding a poller to the dispatcher. Neither is done.
--
-- No foreign key (DDL policy rule 7): event_id is ca_engine_crash_events.id.
--
-- @live-proof: (SELECT to_regclass('smarter_private.ca_engine_crash_player_path') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.probe_heartbeats'::regclass AND t.tgname = 'ca_engine_crash_player_path_on_sample' AND t.tgenabled = 'O') AND NOT has_table_privilege('anon', 'smarter_private.ca_engine_crash_player_path', 'SELECT') AND NOT has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_player_path', 'SELECT') AND has_table_privilege('service_role', 'smarter_private.ca_engine_crash_player_path', 'SELECT') AND NOT has_table_privilege('service_role', 'smarter_private.ca_engine_crash_player_path', 'INSERT') AND (SELECT p.observation FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id = 11) = 'unobserved' AND (SELECT p.evidence->>'statement' FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id = 11) = 'player connection unobserved during this interval' AND (SELECT count(*) FROM smarter_private.reliability_incident_events x WHERE x.incident_id = '937401d7-0ad1-4fb2-866a-c6d7ad7fe273' AND x.kind = 'engine_crash_player_path') = 1 AND (SELECT e.cause->>'kind' FROM smarter_private.ca_engine_crash_events e WHERE e.id = 11) = 'killed' AND (SELECT v.player_path FROM smarter_private.ca_engine_crash_incident_outcomes v WHERE v.incident_id = '937401d7-0ad1-4fb2-866a-c6d7ad7fe273') = 'unobserved')

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. What was observed of the player path around a crash event, written once.
-- ---------------------------------------------------------------------------
CREATE TABLE smarter_private.ca_engine_crash_player_path (
  event_id bigint PRIMARY KEY,
  observation text NOT NULL CHECK (observation IN ('player_connected', 'player_connection_failed', 'mixed', 'unobserved')),
  interval_from timestamptz NOT NULL,
  interval_to timestamptz NOT NULL,
  samples_inside integer NOT NULL CHECK (samples_inside >= 0),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_by text NOT NULL CHECK (decided_by <> ''),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (interval_to >= interval_from),
  CHECK ((observation = 'unobserved') = (samples_inside = 0))
);

ALTER TABLE smarter_private.ca_engine_crash_player_path ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_engine_crash_player_path FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.ca_engine_crash_player_path TO service_role;

COMMENT ON TABLE smarter_private.ca_engine_crash_player_path IS
  'Whether a player connection was observed during a crash event''s interval: the table-socket-probe samples (public.probe_heartbeats) around it and one of player_connected, player_connection_failed, mixed, unobserved. One row per ca_engine_crash_events.id, written once when the first probe sample after the interval arrives, append-only (20261205235402).';

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_player_path_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  RAISE EXCEPTION 'smarter_private.ca_engine_crash_player_path is append-only: the player-path record of crash event % is written once and never changed', OLD.event_id;
END
$function$;

CREATE TRIGGER ca_engine_crash_player_path_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_crash_player_path
  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_crash_player_path_append_only();

-- ---------------------------------------------------------------------------
-- 2. The read. The table-socket-probe samples around one interval, and what
--    they observed. A sample runs from occurred_at - duration_ms (the probe
--    writes its row when it finishes) to occurred_at. It is INSIDE when that
--    span overlaps the interval. Pure read; never writes.
-- ---------------------------------------------------------------------------
-- One probe heartbeat as evidence: what a reader needs, not the whole row.
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_player_path_sample(
  p_id bigint, p_status text, p_duration_ms integer, p_details jsonb, p_at timestamptz, p_position text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'heartbeat_id', p_id,
    'position', p_position,
    'started_at', p_at - make_interval(secs => greatest(coalesce(p_duration_ms, 0), 0) / 1000.0),
    'finished_at', p_at,
    'duration_ms', p_duration_ms,
    'status', p_status,
    'outcome', coalesce(nullif(p_details#>>'{steps,socket,outcome}', ''), nullif(p_details->>'outcome', '')),
    'failed_step', nullif(p_details->>'failed_step', ''),
    'skipped_reason', CASE WHEN p_status = 'skipped' THEN nullif(p_details->>'reason', '') END,
    'error', nullif(left(regexp_replace(coalesce(p_details->>'error', ''), '[[:cntrl:]]+', ' ', 'g'), 160), ''),
    'socket_opened', p_details#>'{steps,socket,opened}',
    'snapshot', p_details#>'{steps,socket,snapshot}',
    'snapshot_ms', p_details#>'{steps,socket,snapshot_ms}',
    'close_code', p_details#>'{steps,socket,close_code}',
    'table_id', coalesce(p_details#>>'{steps,pick_table,table_id}', p_details->>'table_id')))
$function$;

CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_player_path_read(
  p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  c_probe constant text := 'table-socket-probe';
  c_keep constant integer := 20;
  v_before jsonb;
  v_after jsonb;
  v_inside jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_ok integer := 0;
  v_failed integer := 0;
  v_skipped integer := 0;
  v_observation text;
  r record;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RETURN NULL;
  END IF;

  -- The nearest non-skipped sample that had already finished when the interval began.
  SELECT smarter_private.ca_engine_crash_player_path_sample(h.id, h.status, h.duration_ms, h.details, h.occurred_at, 'before')
           || jsonb_build_object('ended_seconds_before_interval', round(extract(epoch FROM (p_from - h.occurred_at))::numeric, 1))
    INTO v_before
    FROM public.probe_heartbeats h
   WHERE h.probe_name = c_probe AND h.status <> 'skipped' AND h.occurred_at < p_from AND h.occurred_at >= p_from - interval '1 hour'
   ORDER BY h.occurred_at DESC LIMIT 1;

  -- Every sample whose own span overlapped the interval. Ten minutes of slack
  -- on the index range reaches every slow or stalled probe run that can overlap.
  FOR r IN
    SELECT h.id, h.status, h.duration_ms, h.details, h.occurred_at
      FROM public.probe_heartbeats h
     WHERE h.probe_name = c_probe
       AND h.occurred_at >= p_from AND h.occurred_at <= p_to + interval '10 minutes'
       AND h.occurred_at - make_interval(secs => greatest(coalesce(h.duration_ms, 0), 0) / 1000.0) <= p_to
     ORDER BY h.occurred_at
  LOOP
    v_total := v_total + 1;
    IF r.status = 'ok' THEN v_ok := v_ok + 1;
    ELSIF r.status = 'skipped' THEN v_skipped := v_skipped + 1;
    ELSE v_failed := v_failed + 1;
    END IF;
    IF jsonb_array_length(v_inside) < c_keep THEN
      v_inside := v_inside || jsonb_build_array(
        smarter_private.ca_engine_crash_player_path_sample(r.id, r.status, r.duration_ms, r.details, r.occurred_at, 'inside'));
    END IF;
  END LOOP;

  -- The first non-skipped sample that started after the interval ended.
  SELECT smarter_private.ca_engine_crash_player_path_sample(h.id, h.status, h.duration_ms, h.details, h.occurred_at, 'after')
           || jsonb_build_object('started_seconds_after_interval', round(extract(epoch FROM (
                h.occurred_at - make_interval(secs => greatest(coalesce(h.duration_ms, 0), 0) / 1000.0) - p_to))::numeric, 1))
    INTO v_after
    FROM public.probe_heartbeats h
   WHERE h.probe_name = c_probe AND h.status <> 'skipped' AND h.occurred_at > p_to AND h.occurred_at <= p_to + interval '1 hour'
     AND h.occurred_at - make_interval(secs => greatest(coalesce(h.duration_ms, 0), 0) / 1000.0) > p_to
   ORDER BY h.occurred_at LIMIT 1;

  v_observation := CASE
    WHEN v_ok = 0 AND v_failed = 0 THEN 'unobserved'
    WHEN v_failed = 0 THEN 'player_connected'
    WHEN v_ok = 0 THEN 'player_connection_failed'
    ELSE 'mixed' END;

  RETURN jsonb_strip_nulls(jsonb_build_object(
    'probe', c_probe,
    'source', 'public.probe_heartbeats',
    'interval_from', p_from,
    'interval_to', p_to,
    'interval_seconds', round(extract(epoch FROM (p_to - p_from))::numeric, 1),
    'observation', v_observation,
    'statement', CASE v_observation
      WHEN 'unobserved' THEN 'player connection unobserved during this interval'
      WHEN 'player_connected' THEN 'a player connection was observed during this interval: every probe sample inside it reached a table snapshot'
      WHEN 'player_connection_failed' THEN 'a player connection was observed to fail during this interval: every probe sample inside it failed'
      ELSE 'player connections both succeeded and failed during this interval' END,
    'samples_inside', v_ok + v_failed,
    'samples_inside_ok', v_ok,
    'samples_inside_failed', v_failed,
    'samples_inside_skipped', v_skipped,
    'samples_inside_listed', jsonb_array_length(v_inside),
    'samples_inside_total_rows', v_total,
    'sample_before', v_before,
    'samples', v_inside,
    'sample_after', v_after));
END
$function$;

-- ---------------------------------------------------------------------------
-- 3. The recorder. Writes the record of one recovered crash event and appends
--    it to the incident that event's own alert opened. Returns true when it
--    wrote the record, false when the event has one already, has not
--    recovered, or the record could not be written. It never raises.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_record_player_path(
  p_event_id bigint, p_decided_by text DEFAULT 'probe-sample', p_at timestamptz DEFAULT clock_timestamp())
RETURNS boolean
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  e smarter_private.ca_engine_crash_events;
  v_read jsonb;
  v_rows integer;
  v_incident uuid;
  v_by text := coalesce(nullif(p_decided_by, ''), 'probe-sample');
BEGIN
  BEGIN
    SELECT * INTO e FROM smarter_private.ca_engine_crash_events WHERE id = p_event_id;
    IF NOT FOUND OR e.stopped_at IS NULL OR e.back_at IS NULL OR e.back_at < e.stopped_at THEN
      RETURN false;
    END IF;
    v_read := smarter_private.ca_engine_crash_player_path_read(e.stopped_at, e.back_at);
    IF v_read IS NULL THEN
      RETURN false;
    END IF;
    v_read := v_read || jsonb_build_object('crash_event_id', p_event_id, 'crash_event_kind', e.kind);
    INSERT INTO smarter_private.ca_engine_crash_player_path
      (event_id, observation, interval_from, interval_to, samples_inside, evidence, decided_by, decided_at)
    VALUES (p_event_id, v_read->>'observation', e.stopped_at, e.back_at, (v_read->>'samples_inside')::integer,
            v_read, v_by, coalesce(p_at, clock_timestamp()))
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
      VALUES (v_incident, 'engine_crash_player_path', jsonb_build_object(
        'kind', 'engine_crash_player_path',
        'observation', v_read->>'observation',
        'reason', v_read->>'statement',
        'crash_event_id', p_event_id,
        'decided_by', v_by,
        'evidence', v_read));
    END IF;
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_engine_crash_record_player_path(%): % %', p_event_id, SQLSTATE, SQLERRM;
    RETURN false;
  END;
END
$function$;

-- ---------------------------------------------------------------------------
-- 4. The event that writes it: a table-socket-probe sample arrives. Every
--    recovered, alerted crash event of the live watch whose interval ended
--    before this sample started, and that has no record yet, is recorded now,
--    so this sample is its "after". A day of look-back bounds the read; the
--    crash events table holds a handful of rows a day. The trigger function
--    owns its errors: a heartbeat insert is never refused because of it.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.ca_engine_crash_player_path_on_sample()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_started timestamptz;
  v_event bigint;
BEGIN
  BEGIN
    v_started := NEW.occurred_at - make_interval(secs => greatest(coalesce(NEW.duration_ms, 0), 0) / 1000.0);
    FOR v_event IN
      SELECT e.id
        FROM smarter_private.ca_engine_crash_events e
       WHERE e.watch_key = 'live'
         AND e.alert_event_id IS NOT NULL
         AND e.back_at IS NOT NULL
         AND e.back_at < v_started
         AND e.back_at >= NEW.occurred_at - interval '7 days'
         AND NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id = e.id)
       ORDER BY e.id
    LOOP
      PERFORM smarter_private.ca_engine_crash_record_player_path(v_event, 'probe-sample', NEW.occurred_at);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'ca_engine_crash_player_path_on_sample(heartbeat %): % %', NEW.id, SQLSTATE, SQLERRM;
  END;
  RETURN NULL;
END
$function$;

CREATE TRIGGER ca_engine_crash_player_path_on_sample
  AFTER INSERT ON public.probe_heartbeats
  FOR EACH ROW WHEN (NEW.probe_name = 'table-socket-probe' AND NEW.status <> 'skipped')
  EXECUTE FUNCTION smarter_private.ca_engine_crash_player_path_on_sample();

REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_player_path_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_player_path_read(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_player_path_sample(bigint, text, integer, jsonb, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_record_player_path(bigint, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_player_path_on_sample() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. What counts read. The 20261205210935 view with three columns appended:
--      player_path                 its own event's observation, else the
--                                  strongest of its 15-minute episode
--                                  (failed, mixed, connected, unobserved),
--                                  else 'pending' while its event has no
--                                  record yet, else 'not_recorded'
--      player_path_samples_inside  of its own event's record
--      player_path_evidence        of its own event's record
--    Every earlier column is unchanged, in place.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW smarter_private.ca_engine_crash_incident_outcomes
WITH (security_invoker = true) AS
WITH incident_events AS (
  SELECT DISTINCT i.id AS incident_id, i.group_key, e.id AS crash_event_id
    FROM smarter_private.reliability_incidents i
    JOIN smarter_private.reliability_observations o ON o.incident_id = i.id
    JOIN smarter_private.ca_engine_crash_events e ON e.alert_event_id = o.inbox_event_id
   WHERE i.incident_class = 'engine_crash'
), linked AS (
  SELECT i.id AS incident_id, i.group_key,
         (SELECT ie.crash_event_id
            FROM incident_events ie
            LEFT JOIN smarter_private.ca_engine_crash_events e0 ON e0.id = ie.crash_event_id
            LEFT JOIN smarter_private.ca_engine_crash_outcomes oc0 ON oc0.event_id = ie.crash_event_id
           WHERE ie.incident_id = i.id
           ORDER BY CASE oc0.outcome WHEN 'confirmed_restart' THEN 3
                                     WHEN 'endpoint_recovered_unconfirmed' THEN 2
                                     WHEN 'same_instance_kept_serving' THEN 1
                                     ELSE 0 END DESC,
                    CASE WHEN e0.back_at IS NULL THEN 1 ELSE 0 END DESC,
                    ie.crash_event_id DESC
           LIMIT 1) AS crash_event_id,
         (SELECT ie.crash_event_id
            FROM incident_events ie
            JOIN smarter_private.ca_engine_crash_player_path pp0 ON pp0.event_id = ie.crash_event_id
           WHERE ie.incident_id = i.id
           ORDER BY CASE pp0.observation WHEN 'player_connection_failed' THEN 4
                                         WHEN 'mixed' THEN 3
                                         WHEN 'player_connected' THEN 2
                                         WHEN 'unobserved' THEN 1
                                         ELSE 0 END DESC,
                    ie.crash_event_id DESC
           LIMIT 1) AS path_event_id
    FROM smarter_private.reliability_incidents i
   WHERE i.incident_class = 'engine_crash'
), episode AS (
  SELECT ie.group_key,
         CASE max(CASE oc.outcome WHEN 'confirmed_restart' THEN 3
                                  WHEN 'endpoint_recovered_unconfirmed' THEN 2
                                  WHEN 'same_instance_kept_serving' THEN 1 END)
           WHEN 3 THEN 'confirmed_restart'
           WHEN 2 THEN 'endpoint_recovered_unconfirmed'
           WHEN 1 THEN 'same_instance_kept_serving' END AS episode_outcome
    FROM incident_events ie
    JOIN smarter_private.ca_engine_crash_outcomes oc ON oc.event_id = ie.crash_event_id
   GROUP BY ie.group_key
), episode_path AS (
  SELECT ie.group_key,
         CASE max(CASE pp.observation WHEN 'player_connection_failed' THEN 4
                                      WHEN 'mixed' THEN 3
                                      WHEN 'player_connected' THEN 2
                                      WHEN 'unobserved' THEN 1 END)
           WHEN 4 THEN 'player_connection_failed'
           WHEN 3 THEN 'mixed'
           WHEN 2 THEN 'player_connected'
           WHEN 1 THEN 'unobserved' END AS episode_player_path
    FROM incident_events ie
    JOIN smarter_private.ca_engine_crash_player_path pp ON pp.event_id = ie.crash_event_id
   GROUP BY ie.group_key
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
            ELSE 'undecided' END AS counted_as,
       CASE WHEN coalesce(pp.observation, epp.episode_player_path) IS NOT NULL THEN coalesce(pp.observation, epp.episode_player_path)
            WHEN e.id IS NOT NULL THEN 'pending'
            ELSE 'not_recorded' END AS player_path,
       pp.samples_inside AS player_path_samples_inside,
       pp.evidence AS player_path_evidence
  FROM linked l
  JOIN smarter_private.reliability_incidents i ON i.id = l.incident_id
  LEFT JOIN smarter_private.ca_engine_crash_events e ON e.id = l.crash_event_id
  LEFT JOIN smarter_private.ca_engine_crash_outcomes oc ON oc.event_id = l.crash_event_id
  LEFT JOIN episode ep ON ep.group_key = l.group_key
  LEFT JOIN smarter_private.ca_engine_crash_player_path pp ON pp.event_id = coalesce(l.path_event_id, l.crash_event_id)
  LEFT JOIN episode_path epp ON epp.group_key = l.group_key;

COMMENT ON VIEW smarter_private.ca_engine_crash_incident_outcomes IS
  'Every engine_crash incident with what it turned out to be and whether a player connection was observed. Count engine crashes with counted_as = ''confirmed_restart''; counted_as = ''same_instance_kept_serving'' is a public reachability failure during which the engine kept serving (20261205210935). player_path says what the table-socket-probe observed inside the interval: player_connected, player_connection_failed, mixed, or unobserved when no sample ran inside it (20261205235402).';

-- ---------------------------------------------------------------------------
-- 6. History. December 4, event 11 (incident 937401d7): the two real samples
--    and the gap between them. The block runs only where that exact record
--    exists (a schema-only copy holds no rows) and refuses to install if the
--    probe's own rows do not say what was read from production on 2026-12-05.
-- ---------------------------------------------------------------------------
DO $history$
DECLARE
  r smarter_private.ca_engine_crash_player_path;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_events e
                  WHERE e.id = 11 AND e.watch_key = 'live' AND e.kind = 'outage'
                    AND e.alert_event_id = 453119
                    AND e.stopped_at = '2026-12-04 14:10:49.81853+00'
                    AND e.back_at = '2026-12-04 14:11:30.354813+00') THEN
    RETURN;
  END IF;
  PERFORM smarter_private.ca_engine_crash_record_player_path(11, 'review:20261205235402');
  SELECT * INTO r FROM smarter_private.ca_engine_crash_player_path WHERE event_id = 11;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event 11 player-path record was not written';
  END IF;
  IF r.observation <> 'unobserved' OR r.samples_inside <> 0
     OR r.evidence->>'statement' IS DISTINCT FROM 'player connection unobserved during this interval'
     OR (r.evidence#>>'{sample_before,heartbeat_id}')::bigint IS DISTINCT FROM 99496
     OR r.evidence#>>'{sample_before,status}' IS DISTINCT FROM 'ok'
     OR (r.evidence#>>'{sample_after,heartbeat_id}')::bigint IS DISTINCT FROM 99497
     OR r.evidence#>>'{sample_after,status}' IS DISTINCT FROM 'ok'
     OR jsonb_array_length(r.evidence->'samples') <> 0 THEN
    RAISE EXCEPTION 'event 11 player-path record refused: production''s probe samples differ from the 2026-12-05 read (observation %, inside %, before %, after %)',
      r.observation, r.samples_inside, r.evidence#>>'{sample_before,heartbeat_id}', r.evidence#>>'{sample_after,heartbeat_id}';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_incident_events x
                  WHERE x.incident_id = '937401d7-0ad1-4fb2-866a-c6d7ad7fe273'
                    AND x.kind = 'engine_crash_player_path'
                    AND x.detail->>'observation' = 'unobserved') THEN
    RAISE EXCEPTION 'event 11 player-path record was not appended to incident 937401d7';
  END IF;
END
$history$;

-- ---------------------------------------------------------------------------
-- 7. Proof before COMMIT, with made-up crash events and probe samples dated
--    2001. Nothing is sent anywhere: the made-up alert ids belong to no
--    incident. Every row is undone by the sentinel.
-- ---------------------------------------------------------------------------
-- @probe-for: smarter_private.ca_engine_crash_player_path_on_sample
DO $probe$
DECLARE
  -- A timeline no real probe sample shares, so production's own heartbeats
  -- can never fall inside a made-up interval.
  v_t timestamptz := '2001-01-01 00:00:00+00';
  v_gap bigint;
  v_in bigint;
  v_fail bigint;
  v_quiet bigint;
  v_drill bigint;
  r smarter_private.ca_engine_crash_player_path;
  v_refused boolean;
BEGIN
  -- a. Forty-one seconds with a sample before, none inside, one after.
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 951,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":608}}}', v_t - interval '168 seconds');
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '26 seconds', v_t, v_t + interval '41 seconds', 'probe-gap',
          '{"kind":"health_probe_failed"}', '{"failures":3}', -910001)
  RETURNING id INTO v_gap;
  -- A quiet restart raised no alert, and a drill is not the live watch: neither is recorded.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe)
  VALUES ('live', 'restart', v_t + interval '26 seconds', v_t, v_t + interval '17 seconds', 'probe-quiet',
          '{"kind":"shutdown_signal"}', '{"uptime_s":40}')
  RETURNING id INTO v_quiet;
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, back_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('drill', 'outage', v_t + interval '26 seconds', v_t, v_t + interval '41 seconds', 'probe-drill',
          '{"kind":"health_probe_failed"}', '{"failures":3}', -910002)
  RETURNING id INTO v_drill;
  -- Another probe's heartbeat writes nothing.
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('login-probe', 'ok', 1070, '{}', v_t + interval '120 seconds');
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id IN (v_gap, v_quiet, v_drill)) THEN
    RAISE EXCEPTION 'a heartbeat of another probe wrote a player-path record';
  END IF;
  -- The first table-socket-probe sample after the interval writes the record.
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 913,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":573}}}', v_t + interval '132 seconds');
  SELECT * INTO r FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_gap;
  IF NOT FOUND OR r.observation <> 'unobserved' OR r.samples_inside <> 0 OR r.decided_by <> 'probe-sample'
     OR r.interval_from <> v_t OR r.interval_to <> v_t + interval '41 seconds'
     OR r.evidence->>'statement' IS DISTINCT FROM 'player connection unobserved during this interval'
     OR r.evidence#>>'{sample_before,status}' IS DISTINCT FROM 'ok'
     OR r.evidence#>>'{sample_before,ended_seconds_before_interval}' IS DISTINCT FROM '168.0'
     OR r.evidence#>>'{sample_after,snapshot_ms}' IS DISTINCT FROM '573'
     OR r.evidence#>>'{sample_after,started_seconds_after_interval}' IS DISTINCT FROM '90.1'
     OR jsonb_array_length(r.evidence->'samples') <> 0 THEN
    RAISE EXCEPTION 'an interval with no sample inside did not record unobserved with the samples around it: %', to_jsonb(r);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id IN (v_quiet, v_drill)) THEN
    RAISE EXCEPTION 'an event that raised no alert, or a drill, was given a player-path record';
  END IF;

  -- b. Written once, never changed.
  IF smarter_private.ca_engine_crash_record_player_path(v_gap, 'probe') THEN
    RAISE EXCEPTION 'a second player-path record was accepted for one event';
  END IF;
  v_refused := false;
  BEGIN
    UPDATE smarter_private.ca_engine_crash_player_path SET observation = 'player_connected', samples_inside = 1 WHERE event_id = v_gap;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'a player-path record could be overwritten'; END IF;
  v_refused := false;
  BEGIN
    DELETE FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_gap;
  EXCEPTION WHEN raise_exception THEN
    v_refused := SQLERRM LIKE '%append-only%';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'a player-path record could be deleted'; END IF;
  IF smarter_private.ca_engine_crash_record_player_path(-1, 'probe') THEN
    RAISE EXCEPTION 'the recorder accepted an event that does not exist';
  END IF;

  -- c. A sample that ran inside the interval and reached a snapshot. While
  --    the event has not recovered, a sample writes nothing.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '326 seconds', v_t + interval '300 seconds', 'probe-inside',
          '{"kind":"health_probe_failed"}', '{"failures":2}', -910003)
  RETURNING id INTO v_in;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":640}}}', v_t + interval '350 seconds');
  IF EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id = v_in) THEN
    RAISE EXCEPTION 'a record was written before the event recovered';
  END IF;
  UPDATE smarter_private.ca_engine_crash_events SET back_at = v_t + interval '400 seconds' WHERE id = v_in;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900,
          '{"steps":{"socket":{"outcome":"ok","opened":true,"snapshot":true,"snapshot_ms":611}}}', v_t + interval '432 seconds');
  SELECT * INTO r FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_in;
  IF NOT FOUND OR r.observation <> 'player_connected' OR r.samples_inside <> 1
     OR r.evidence#>>'{samples,0,snapshot_ms}' IS DISTINCT FROM '640'
     OR r.evidence#>>'{samples,0,position}' IS DISTINCT FROM 'inside' THEN
    RAISE EXCEPTION 'a sample inside the interval did not record player_connected: %', to_jsonb(r);
  END IF;

  -- d. A failed sample inside; a sample the probe skipped is listed, not counted.
  INSERT INTO smarter_private.ca_engine_crash_events
    (watch_key, kind, detected_at, stopped_at, crashed_instance, cause, probe, alert_event_id)
  VALUES ('live', 'outage', v_t + interval '626 seconds', v_t + interval '600 seconds', 'probe-failed',
          '{"kind":"health_probe_failed"}', '{"failures":2}', -910004)
  RETURNING id INTO v_fail;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'failed', 15514,
          '{"status":"failed","failed_step":"socket","outcome":"refused","error":"the upgrade never completed (close 1006)"}',
          v_t + interval '630 seconds'),
         ('table-socket-probe', 'skipped', 366, '{"status":"skipped","reason":"maintenance_break"}', v_t + interval '660 seconds');
  UPDATE smarter_private.ca_engine_crash_events SET back_at = v_t + interval '700 seconds' WHERE id = v_fail;
  INSERT INTO public.probe_heartbeats (probe_name, status, duration_ms, details, occurred_at)
  VALUES ('table-socket-probe', 'ok', 900, '{"steps":{"socket":{"outcome":"ok","snapshot":true}}}', v_t + interval '732 seconds');
  SELECT * INTO r FROM smarter_private.ca_engine_crash_player_path WHERE event_id = v_fail;
  IF NOT FOUND OR r.observation <> 'player_connection_failed' OR r.samples_inside <> 1
     OR r.evidence->>'samples_inside_skipped' IS DISTINCT FROM '1'
     OR jsonb_array_length(r.evidence->'samples') <> 2
     OR r.evidence#>>'{samples,0,outcome}' IS DISTINCT FROM 'refused'
     OR r.evidence#>>'{samples,1,skipped_reason}' IS DISTINCT FROM 'maintenance_break' THEN
    RAISE EXCEPTION 'a failed sample inside the interval did not record player_connection_failed: %', to_jsonb(r);
  END IF;

  -- e. The counting view answers with its new columns.
  PERFORM count(*) FROM smarter_private.ca_engine_crash_incident_outcomes v WHERE v.player_path IS NOT NULL;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
