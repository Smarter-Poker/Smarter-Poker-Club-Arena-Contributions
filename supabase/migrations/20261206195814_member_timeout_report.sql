-- 20261206195814_member_timeout_report.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PLAYER'S TIMEOUTS ARE READABLE ON THEIR RECORD, AND A CONNECTED PLAYER
-- WHO IS FORCE-SAT-OUT OPENS AN INCIDENT THE MOMENT IT HAPPENS
--
-- WHY (Dan, 2026-12-06). Coachtim68 complained that a satellite (tournament
-- bea2dd83-e019-45eb-9797-f63e77f12c16, table d596b428-747d-4394-8fa9-1c3a09bd64b7)
-- folded his KK when he tried to go all in and kept auto-folding him while he
-- was trying to act. Read from production the same day: hand 62128648 he was
-- checked by the server on the flop (13:10:17.776 Chicago) and on the turn
-- (13:10:36.107), his own all-in tap arrived 7.5 s after the flop clock and
-- was refused as STALE_ACTION, and the turn fold came 1.5 s later because he
-- had been force-sat-out; twelve more hands were folded for him on the
-- sat-out beat while his phone was still reporting from the table. Nobody
-- found out until he complained, and the club had no screen that could show
-- an operator what happened to a player's clock.
--
-- A 14-day back-audit (2026-11-22 to 2026-12-06) found 45 real players with
-- at least one server-made fold or check, 34 of them with evidence their app
-- was active (late or lost taps, a screen that fell behind, or sat-out folds
-- while their client was still logging from the table) and 188 sat-out folds
-- dealt to players whose app was demonstrably open.
--
-- WHAT THIS ADDS
--
--   1. public.ca_club_member_timeouts(p_club_id, p_user_id, p_days): every
--      server-made fold or check for the player in the last p_days (1..30,
--      default 14), newest first, at most 300: when, which tournament or
--      table, the hand number, their hole cards, the street, what the server
--      did, why (timeout / sat_out / late_action_refused, the engine's own
--      reason field when present, else read from the action timing: a beat
--      under 3 s after the previous action is the sat-out beat, anything
--      longer is the action clock), how late a refused tap was when the
--      engine recorded it, and a second list of the player's own taps the
--      client logged as late or unconfirmed (STALE_ACTION,
--      ACTION_NOT_DELIVERED, ACTION_NOT_ACCEPTED). The same access rule as
--      the record's Win / Loss card: ca_club_roster_access must answer
--      staff, downline or service, otherwise NULL.
--   2. A reliability class (client_health) for the player-timeout signals.
--   3. public.fn_ca_player_timeout_signal(...): service_role only. The engine
--      calls it at the instant a CONNECTED player is force-sat-out or a late
--      tap of theirs is refused (failing = true), and again when they sit
--      back in (failing = false). It applies the signal through
--      smarter_private.reliability_apply_signal exactly as
--      reliability_self_signal does, so one incident per player and table
--      opens at once and resolves itself when the player is back. Nothing is
--      scheduled and nothing polls (CLAUDE.md 10.12, 10.85): the signal is the
--      event itself.
--
-- WHAT THIS DOES NOT CHANGE. No table is altered, no money moves, no
-- existing function is replaced. The timeout ladder itself is fixed in the
-- engine (Phase 1); this is how an operator sees it and how the owner is told.
--
-- @live-proof: to_regprocedure('public.ca_club_member_timeouts(uuid,uuid,integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_player_timeout_signal(text,boolean,uuid,uuid,uuid,bigint,jsonb)') IS NOT NULL AND NOT has_function_privilege('authenticated','public.fn_ca_player_timeout_signal(text,boolean,uuid,uuid,uuid,bigint,jsonb)'::regprocedure,'EXECUTE') AND NOT has_function_privilege('anon','public.ca_club_member_timeouts(uuid,uuid,integer)'::regprocedure,'EXECUTE') AND EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'player-timeout-watch' AND incident_class = 'client_health')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. The record's Timeout Report.
CREATE OR REPLACE FUNCTION public.ca_club_member_timeouts(
  p_club_id uuid,
  p_user_id uuid,
  p_days integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_access text := public.ca_club_roster_access(p_club_id, p_user_id);
  v_days integer := greatest(1, least(coalesce(p_days, 14), 30));
  v_since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 14), 30)));
  v_rows jsonb;
  v_taps jsonb;
BEGIN
  IF v_access IS NULL OR v_access NOT IN ('staff', 'downline', 'service') THEN
    RETURN NULL;
  END IF;

  WITH facts AS (
    SELECT f.hand_id, f.hole_cards, f.hand_class
      FROM public.ca_hand_facts f
     WHERE f.user_id = p_user_id
       AND f.played_at >= v_since
  ),
  actions AS (
    SELECT h.id AS hand_id, h.hand_number, h.tournament_id, h.table_id,
           fa.hole_cards, fa.hand_class, x.ord, x.a,
           lag(CASE WHEN (x.a->>'timestamp') ~ '^[0-9]{10,16}$' THEN (x.a->>'timestamp')::bigint END)
             OVER (PARTITION BY h.id ORDER BY x.ord) AS prev_ts
      FROM facts fa
      JOIN public.hand_history h ON h.id = fa.hand_id
      CROSS JOIN LATERAL jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, ord)
  ),
  forced AS (
    SELECT a.*,
           (a.a->>'timestamp')::bigint AS ts,
           ((a.a->>'timestamp')::bigint - a.prev_ts) / 1000.0 AS beat_seconds
      FROM actions a
     WHERE a.a->>'userId' = p_user_id::text
       AND a.a->>'origin' = 'forced'
       AND a.a->>'action' IN ('fold', 'check')
       AND (a.a->>'timestamp') ~ '^[0-9]{10,16}$'
  )
  SELECT coalesce(jsonb_agg(row ORDER BY (row->>'at') DESC), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT jsonb_build_object(
               'at', to_timestamp(fo.ts / 1000.0),
               'hand_number', fo.hand_number,
               'tournament_id', fo.tournament_id,
               'tournament_name', t.name,
               'table_id', fo.table_id,
               'table_name', tb.name,
               'hole_cards', fo.hole_cards,
               'hand_class', fo.hand_class,
               'street', fo.a->>'stage',
               'action', fo.a->>'action',
               'to_call', CASE WHEN (fo.a->'publicNode'->>'toCall') ~ '^[0-9.]+$'
                               THEN (fo.a->'publicNode'->>'toCall')::numeric END,
               'beat_seconds', round(fo.beat_seconds, 1),
               'reason', coalesce(
                  nullif(fo.a->>'reason', ''),
                  CASE WHEN fo.beat_seconds IS NOT NULL AND fo.beat_seconds < 3 THEN 'sat_out'
                       ELSE 'timeout' END),
               'late_by_ms', CASE WHEN coalesce(fo.a->>'lateByMs', fo.a->>'late_by_ms') ~ '^[0-9]{1,9}$'
                                  THEN coalesce(fo.a->>'lateByMs', fo.a->>'late_by_ms')::integer END
             ) AS row
        FROM forced fo
        LEFT JOIN public.tournaments t ON t.id = fo.tournament_id
        LEFT JOIN public.tables tb ON tb.id = fo.table_id
       ORDER BY fo.ts DESC
       LIMIT 300
    ) r;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'at', e.received_at,
           'code', e.code,
           'count', e.occurrences,
           'table_id', CASE WHEN e.route ~ '/table/[0-9a-fA-F-]{36}'
                            THEN substring(e.route FROM '/table/([0-9a-fA-F-]{36})') END
         ) ORDER BY e.received_at DESC), '[]'::jsonb)
    INTO v_taps
    FROM (
      SELECT ce.received_at, ce.code, ce.occurrences, ce.route
        FROM public.client_error_events ce
       WHERE ce.user_id = p_user_id
         AND ce.received_at >= v_since
         AND ce.code IN ('STALE_ACTION', 'ACTION_NOT_DELIVERED', 'ACTION_NOT_ACCEPTED')
       ORDER BY ce.received_at DESC
       LIMIT 200
    ) e;

  RETURN jsonb_build_object(
    'days', v_days,
    'since', v_since,
    'timeouts', v_rows,
    'late_taps', v_taps
  );
END
$function$;

-- @probe-for: public.ca_club_member_timeouts
DO $probe$
BEGIN
  -- Run as the migration's own session (no auth.uid()), the roster access
  -- rule answers NULL and the function must return NULL, never an empty report.
  IF public.ca_club_member_timeouts(gen_random_uuid(), gen_random_uuid(), 14) IS NOT NULL THEN
    RAISE EXCEPTION 'ca_club_member_timeouts answered a viewer with no roster access';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.ca_club_member_timeouts(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_member_timeouts(uuid, uuid, integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.ca_club_member_timeouts(uuid, uuid, integer) IS
  'Player record Timeout Report (Dan 2026-12-06): every server-made fold/check for the member with time, event, hand, cards and why; plus the member''s own late or unconfirmed taps. Same access rule as ca_club_member_win_loss.';

-- 2. The class the signal lands in.
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern,
   incident_class, default_severity, escalate_immediately, is_incident,
   quiet_window_seconds, runbook_ref, triage_hint, note)
SELECT 140, 'player-timeout-watch', v.alertname, '%', '%',
       'client_health', 'warning', false, true, 1800, NULL,
       v.hint,
       'fn_ca_player_timeout_signal (20261206195814): a connected player''s clock or tap was taken by the server'
  FROM (VALUES
    ('ConnectedPlayerForcedOut',
     'A player whose app was still connected was force-sat-out by the timeout ladder. Read their Timeout Report on the player record and the hand history for the hands named in the evidence.'),
    ('PlayerLateActionRefused',
     'A player''s own tap reached the engine after their clock had run out and was refused. Read their Timeout Report and the measured lag in the evidence.')
  ) AS v(alertname, hint)
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes c
    WHERE c.source_pattern = 'player-timeout-watch' AND c.alertname_pattern = v.alertname);

-- 3. The engine's door into the incident controller.
CREATE OR REPLACE FUNCTION public.fn_ca_player_timeout_signal(
  p_kind text,
  p_failing boolean,
  p_user_id uuid,
  p_table_id uuid,
  p_tournament_id uuid,
  p_hand_number bigint,
  p_detail jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
AS $function$
DECLARE
  v_alertname text := CASE p_kind
      WHEN 'forced_sit_out' THEN 'ConnectedPlayerForcedOut'
      WHEN 'late_action_refused' THEN 'PlayerLateActionRefused'
    END;
  v_member text;
  v_username text;
  v_observation bigint;
  v_now timestamptz := clock_timestamp();
  v_scope jsonb;
BEGIN
  IF v_alertname IS NULL OR p_user_id IS NULL OR p_table_id IS NULL THEN
    RETURN;
  END IF;
  v_member := 'player-timeout:' || p_kind || ':' || p_user_id::text || ':' || p_table_id::text;
  -- Same no-op rule as reliability_self_signal: a signal that repeats the
  -- member's current state changes nothing.
  IF coalesce(p_failing, false) = EXISTS (
       SELECT 1 FROM smarter_private.reliability_alert_members m
        WHERE m.member_key = v_member AND m.status = 'firing') THEN
    RETURN;
  END IF;
  SELECT coalesce(p.username, p.display_name) INTO v_username FROM public.profiles p WHERE p.id = p_user_id;
  v_scope := jsonb_build_object('user_id', p_user_id, 'table_id', p_table_id)
             || CASE WHEN p_tournament_id IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('tournament_id', p_tournament_id) END;
  INSERT INTO smarter_private.reliability_observations (inbox_event_id, status, severity, observed_at)
  VALUES (NULL, CASE WHEN p_failing THEN 'firing' ELSE 'resolved' END, 'warning', v_now)
  RETURNING id INTO v_observation;
  PERFORM smarter_private.reliability_apply_signal(
    'client_health', false, 'warning', 'player-timeout-watch', v_alertname, v_alertname,
    CASE WHEN p_failing THEN 'firing' ELSE 'resolved' END, 'warning', v_scope,
    jsonb_build_object(
      'labels', jsonb_build_object('alertname', v_alertname, 'severity', 'warning',
                                   'source', 'player-timeout-watch'),
      'summary', coalesce(v_username, p_user_id::text)
                 || CASE p_kind WHEN 'forced_sit_out' THEN ' was force-sat-out while connected'
                                ELSE ' had a late tap refused' END
                 || CASE WHEN p_hand_number IS NULL THEN '' ELSE ' in hand ' || p_hand_number END,
      'hand_number', p_hand_number,
      'detail', coalesce(p_detail, '{}'::jsonb)),
    NULL, v_member, true, v_now, v_observation, NULL, NULL, v_now);
END
$function$;

-- @probe-for: public.fn_ca_player_timeout_signal
DO $probe$
DECLARE
  v_user uuid := gen_random_uuid();
  v_table uuid := gen_random_uuid();
BEGIN
  -- A firing signal opens one client_health incident for the member; the
  -- resolving signal closes the member; a repeat changes nothing. All undone.
  PERFORM public.fn_ca_player_timeout_signal('forced_sit_out', true, v_user, v_table, NULL, 1, '{}'::jsonb);
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members m
                  WHERE m.member_key = 'player-timeout:forced_sit_out:' || v_user || ':' || v_table
                    AND m.status = 'firing') THEN
    RAISE EXCEPTION 'fn_ca_player_timeout_signal did not record a firing member';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_incidents i
                  WHERE i.incident_class = 'client_health' AND i.alertname = 'ConnectedPlayerForcedOut'
                    AND i.scope->>'user_id' = v_user::text AND i.status <> 'closed') THEN
    RAISE EXCEPTION 'fn_ca_player_timeout_signal did not open a client_health incident';
  END IF;
  PERFORM public.fn_ca_player_timeout_signal('forced_sit_out', true, v_user, v_table, NULL, 1, '{}'::jsonb);
  -- The resolve half moves the incident through reliability_transition, which
  -- reads the reliability_legal_transitions reference rows. A schema-only
  -- rehearsal copy carries no rows, so there the resolve half is not run;
  -- production (and any copy with the rows) proves it.
  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_legal_transitions
                  WHERE from_status = 'investigating' AND to_status = 'verifying') THEN
    RAISE EXCEPTION 'probe-unwind';
  END IF;
  PERFORM public.fn_ca_player_timeout_signal('forced_sit_out', false, v_user, v_table, NULL, 2, '{}'::jsonb);
  IF EXISTS (SELECT 1 FROM smarter_private.reliability_alert_members m
              WHERE m.member_key = 'player-timeout:forced_sit_out:' || v_user || ':' || v_table
                AND m.status = 'firing') THEN
    RAISE EXCEPTION 'fn_ca_player_timeout_signal did not resolve the member';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_player_timeout_signal(text, boolean, uuid, uuid, uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_player_timeout_signal(text, boolean, uuid, uuid, uuid, bigint, jsonb)
  TO service_role;

COMMENT ON FUNCTION public.fn_ca_player_timeout_signal(text, boolean, uuid, uuid, uuid, bigint, jsonb) IS
  'Engine-only (service_role): opens/resolves a client_health reliability incident the instant a connected player is force-sat-out or a late tap is refused (Dan 2026-12-06). Event-driven, never scheduled.';

COMMIT;
