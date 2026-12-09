-- 20261208225116_a_host_outage_is_one_incident.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A HOST OUTAGE IS ONE INCIDENT (2026-12-08). No alert, incident, member or
-- heartbeat row is written by this file outside its own unwound probe.
--
-- WHAT WAS WRONG: on 2026-12-07 one Mac Studio outage (heartbeat silent from
-- 09:08 to 16:11 UTC) reached the owner as separate critical alerts: the
-- HostHeartbeatMissing incident and, beside it, an incident per producer that
-- noticed the same outage. The Reliability Controller groups deliveries into
-- incidents by a fingerprint of class, source, alert name and scope
-- (smarter_private.reliability_apply_signal); nothing in it knew that a
-- producer runs on a host, so an alert caused by the host being down opened
-- and escalated its own incident.
--
-- FIX:
--  1. smarter_private.reliability_producer_hosts: which producer
--     (operational_alert_events.source) runs on which heartbeat host, as
--     declared data with the reason it runs there. Seeded with the producers
--     that stay on the Mac Studio (ops-mac-studio), read from its LaunchAgents
--     on 2026-12-08: install-queue, mac-studio-git-maintenance,
--     mac-studio.ssd-watch, local.series-runtime, local.tours-runtime and
--     local.tournaments-runtime. PokerAtlas (local.pokeratlas-runtime and the
--     workers.scraper-watchdog ScraperDead/ScraperStale rows) is NOT mapped:
--     it is moving off the Mac (Worker A, same day).
--  2. reliability_apply_signal: while a host's heartbeat is missing
--     (host_heartbeats.silence_event_key set) and its HostHeartbeatMissing
--     member is firing on an open incident, a NEW firing record from a
--     producer mapped to that host takes the host incident's fingerprint, so
--     it joins that incident (one incident, one escalation) and the join is
--     recorded as a 'host_outage_member' incident event. A record already
--     known keeps its incident, a resolve never moves, and with the host up
--     nothing changes. The host incident stays open until its joined members
--     resolve, exactly as any incident with several members. No recovery is
--     attempted, escalation still goes only through reliability_escalate to
--     the owner's existing Messenger route, and no new periodic work exists.
--
-- HARDENING: tests/a-host-outage-is-one-incident.law.test.ts; the probe below
-- proves the join and the no-join case on fixture rows inside the install.
--
-- periodic-work: none added.
--
-- @live-proof: (SELECT md5(prosrc) = '8787fedfe1abc9f035165ce88fd0f958' FROM pg_proc WHERE oid = 'smarter_private.reliability_apply_signal(text,boolean,text,text,text,text,text,text,jsonb,jsonb,text,text,boolean,timestamp with time zone,bigint,text,timestamp with time zone,timestamp with time zone)'::regprocedure) AND (SELECT count(*) FROM smarter_private.reliability_producer_hosts WHERE host = 'ops-mac-studio') = 6 AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_producer_hosts WHERE source LIKE '%pokeratlas%' OR source LIKE 'workers.%')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$ BEGIN
  IF to_regclass('smarter_private.reliability_producer_hosts') IS NOT NULL THEN
    RAISE EXCEPTION 'HOST_OUTAGE_TABLE_EXISTS smarter_private.reliability_producer_hosts';
  END IF;
END $pre$;

CREATE TABLE smarter_private.reliability_producer_hosts (
  source text PRIMARY KEY CHECK (source ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  host text NOT NULL CHECK (host ~ '^[a-z0-9-]{3,64}$'),
  runs_there text NOT NULL CHECK (length(btrim(runs_there)) >= 20),
  declared_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.reliability_producer_hosts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.reliability_producer_hosts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.reliability_producer_hosts TO service_role;
COMMENT ON TABLE smarter_private.reliability_producer_hosts IS
  'Which alert producers (operational_alert_events.source) run on which heartbeat host. While that host''s heartbeat is missing, a new firing record from the producer joins the open host outage incident (reliability_apply_signal, 20261208225116). Data, not code: add a row when a producer moves onto a host, delete it when it moves off.';

INSERT INTO smarter_private.reliability_producer_hosts (source, host, runs_there) VALUES
  ('install-queue', 'ops-mac-studio', 'LaunchAgent com.smarter-poker.install-queue on the Mac Studio (operations/ops-mac/install-queue.sh)'),
  ('mac-studio-git-maintenance', 'ops-mac-studio', 'LaunchAgent com.smarterpoker.git-maintenance-guard on the Mac Studio'),
  ('mac-studio.ssd-watch', 'ops-mac-studio', 'LaunchAgent com.smarterpoker.ssd-watch on the Mac Studio'),
  ('local.series-runtime', 'ops-mac-studio', 'LaunchAgent com.smarter-poker.series-scraper on the Mac Studio (World Hub scripts/local_scraper_runtime.py)'),
  ('local.tours-runtime', 'ops-mac-studio', 'LaunchAgent com.smarter-poker.tour-scraper on the Mac Studio (World Hub scripts/local_scraper_runtime.py)'),
  ('local.tournaments-runtime', 'ops-mac-studio', 'LaunchAgent com.smarter-poker.tournament-schedule-daemon on the Mac Studio (World Hub scripts/local_scraper_runtime.py)');

DO $edit$
DECLARE
  v_a text := pg_get_functiondef('smarter_private.reliability_apply_signal(text,boolean,text,text,text,text,text,text,jsonb,jsonb,text,text,boolean,timestamp with time zone,bigint,text,timestamp with time zone,timestamp with time zone)'::regprocedure);
  c_old text; c_new text;
BEGIN
  IF md5(v_a) IS DISTINCT FROM '92b2a877522a624aabc8b99ef2fede5a' THEN
    RAISE EXCEPTION 'HOST_OUTAGE_APPLY_PREIMAGE_DRIFT: reliability_apply_signal is %', md5(v_a);
  END IF;
  c_old := $o$  v_refired boolean := false;
BEGIN
  -- ONE INCIDENT, ONE LOCK ORDER (20261118153245)$o$;
  c_new := $n$  v_refired boolean := false;
  -- ONE HOST OUTAGE, ONE INCIDENT (20261208225116).
  v_host_fp text;
  v_host text;
BEGIN
  -- ONE HOST OUTAGE, ONE INCIDENT (20261208225116): a producer that runs on
  -- a host (smarter_private.reliability_producer_hosts, declared data) cannot
  -- report while that host is down, and what it reports right then is the
  -- outage seen from another side. While the host's heartbeat is missing
  -- (host_heartbeats.silence_event_key set) and its HostHeartbeatMissing
  -- member is firing on an open incident, a NEW firing record from such a
  -- producer joins that incident: one incident, one escalation. A record
  -- already known keeps its own incident (identity, not name), a resolve
  -- never moves, and with the host up nothing changes.
  IF p_status <> 'resolved'
     AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members x WHERE x.member_key = p_member_key) THEN
    SELECT hi.fingerprint, ph.host INTO v_host_fp, v_host
      FROM smarter_private.reliability_producer_hosts ph
      JOIN smarter_private.host_heartbeats hb
        ON hb.host = ph.host AND hb.expected AND hb.silence_event_key IS NOT NULL
      JOIN smarter_private.reliability_alert_members hm
        ON hm.member_key = 'host-heartbeat:' || hb.silence_event_key AND hm.status = 'firing'
      JOIN smarter_private.reliability_incidents hi
        ON hi.fingerprint = hm.fingerprint AND hi.status <> 'closed'
     WHERE ph.source = coalesce(p_evidence->>'raw_source', p_source_family)
       AND p_member_key <> 'host-heartbeat:' || hb.silence_event_key
     ORDER BY hi.created_at DESC
     LIMIT 1;
    IF v_host_fp IS NOT NULL THEN
      v_fp := v_host_fp;
    END IF;
  END IF;
  -- ONE INCIDENT, ONE LOCK ORDER (20261118153245)$n$;
  IF (length(v_a) - length(replace(v_a, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'HOST_OUTAGE_APPLY_ANCHOR_0: anchor did not match exactly once';
  END IF;
  v_a := replace(v_a, c_old, c_new);
  c_old := $o$  -- The evidence reference of an escalation reads this.
  UPDATE smarter_private.reliability_observations SET incident_id = i.id WHERE id = p_observation_id;
$o$;
  c_new := $n$  -- The evidence reference of an escalation reads this.
  UPDATE smarter_private.reliability_observations SET incident_id = i.id WHERE id = p_observation_id;
  IF v_host_fp IS NOT NULL AND NOT v_known THEN
    INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)
    VALUES (i.id, 'host_outage_member', jsonb_build_object(
      'host', v_host, 'member_key', p_member_key, 'source', coalesce(p_evidence->>'raw_source', p_source_family),
      'alertname', p_alertname, 'severity', lower(p_severity), 'event_at', p_event_at,
      'reason', 'its producer runs on ' || v_host || ', whose heartbeat is missing'));
  END IF;
$n$;
  IF (length(v_a) - length(replace(v_a, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'HOST_OUTAGE_APPLY_ANCHOR_1: anchor did not match exactly once';
  END IF;
  v_a := replace(v_a, c_old, c_new);
  EXECUTE v_a;
END
$edit$;

-- @probe-for: smarter_private.reliability_apply_signal
-- A fixture host and a fixture producer, both under names no real row uses,
-- prove the rule end to end inside this transaction and are unwound with it:
-- with the host's heartbeat missing, the producer's firing joins the host
-- incident; with the heartbeat back, a new firing opens its own. No live
-- window is read.
DO $probe_host_outage$
DECLARE
  v_host_incident uuid;
  v_member_incident uuid;
  v_after_incident uuid;
  v_t timestamptz := '1970-01-02 00:00:00+00';
BEGIN
  INSERT INTO smarter_private.host_heartbeats (host, beat_at, expected, silent_since, silence_event_key)
  VALUES ('zz-probe-host', v_t - interval '1 hour', true, v_t, 'missing:zz-probe-host:19700101T230000');
  INSERT INTO smarter_private.reliability_producer_hosts (source, host, runs_there)
  VALUES ('zz-probe.producer', 'zz-probe-host', 'probe fixture, unwound with this transaction');
  v_host_incident := smarter_private.reliability_apply_signal(
    'host_capacity', false, 'warning', 'host-heartbeat', 'ZzProbeHeartbeatMissing', 'ZzProbeHeartbeatMissing',
    'firing', 'warning', '{}'::jsonb, jsonb_build_object('raw_source', 'host-heartbeat'), NULL,
    'host-heartbeat:missing:zz-probe-host:19700101T230000', true, v_t, NULL, 'row:-1', NULL, v_t);
  v_member_incident := smarter_private.reliability_apply_signal(
    'unclassified', false, 'warning', 'zz-probe.producer', 'ZzProbeProducerFailed', 'ZzProbeProducerFailed',
    'firing', 'warning', '{}'::jsonb, jsonb_build_object('raw_source', 'zz-probe.producer'), NULL,
    'zz-probe.producer:failure-1', true, v_t + interval '1 minute', NULL, 'row:-2', NULL, v_t + interval '1 minute');
  IF v_host_incident IS NULL OR v_member_incident IS DISTINCT FROM v_host_incident THEN
    RAISE EXCEPTION 'HOST_OUTAGE_PROBE: a producer on a down host opened its own incident (% vs %)', v_member_incident, v_host_incident;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_incident_events
                  WHERE incident_id = v_host_incident AND kind = 'host_outage_member'
                    AND detail->>'member_key' = 'zz-probe.producer:failure-1') THEN
    RAISE EXCEPTION 'HOST_OUTAGE_PROBE: the joined member left no host_outage_member event';
  END IF;
  UPDATE smarter_private.host_heartbeats SET silent_since = NULL, silence_event_key = NULL WHERE host = 'zz-probe-host';
  v_after_incident := smarter_private.reliability_apply_signal(
    'unclassified', false, 'warning', 'zz-probe.producer', 'ZzProbeProducerFailed', 'ZzProbeProducerFailed',
    'firing', 'warning', '{}'::jsonb, jsonb_build_object('raw_source', 'zz-probe.producer'), NULL,
    'zz-probe.producer:failure-2', true, v_t + interval '2 minutes', NULL, 'row:-3', NULL, v_t + interval '2 minutes');
  IF v_after_incident IS NULL OR v_after_incident = v_host_incident THEN
    RAISE EXCEPTION 'HOST_OUTAGE_PROBE: with the host up a producer firing must open its own incident';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_host_outage$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'smarter_private.reliability_apply_signal(text,boolean,text,text,text,text,text,text,jsonb,jsonb,text,text,boolean,timestamp with time zone,bigint,text,timestamp with time zone,timestamp with time zone)'::regprocedure)
     IS DISTINCT FROM '8787fedfe1abc9f035165ce88fd0f958' THEN
    RAISE EXCEPTION 'HOST_OUTAGE_APPLY_POSTIMAGE_MISMATCH reliability_apply_signal';
  END IF;
  IF (SELECT count(*) FROM smarter_private.reliability_producer_hosts) <> 6
     OR EXISTS (SELECT 1 FROM smarter_private.reliability_producer_hosts WHERE source LIKE '%pokeratlas%') THEN
    RAISE EXCEPTION 'HOST_OUTAGE_MAPPING_UNEXPECTED';
  END IF;
END $post$;

COMMIT;
