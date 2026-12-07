-- @live-proof: (SELECT to_regclass('public.tournament_demand_holds') IS NOT NULL AND md5(pg_get_functiondef('public.fn_tournament_metrics(integer,integer,integer)'::regprocedure)) = 'cf3c08b46f4f1dd487d1d09782bda305' AND md5(pg_get_functiondef('public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)'::regprocedure)) = '39e26a8516417c22402059a746accb1e' AND md5(pg_get_functiondef('public.fn_ca_launch_health()'::regprocedure)) = 'eb4e48f0700d2a01358ea2d5e329c190')
-- 20261207163937_a_guaranteed_mtt_held_for_a_person_is_not_a_late_start.sql
--
-- A GUARANTEED MTT HELD FOR A PERSON IS NOT A LATE START, AND A STUCK ONE STILL IS
-- (owner cost order 2026-12-06; engine rule C value 2, built and switched OFF:
-- server/src/services/humanDemandHorseSupply.ts,
-- server/src/tournament/guaranteedMttWaitsForPerson.ts,
-- docs/changelog/2026-12-07-a-guaranteed-mtt-nobody-entered-is-held-through-late-registration.md).
--
-- WHAT THE ENGINE WILL DO WHEN THE SETTING IS PUBLISHED AS 2 (nothing here
-- switches it on): an ordinary guaranteed MTT that reaches its advertised
-- start with entrants and no person among them is not dealt. It stays
-- REGISTERING and open for exactly as long as its late registration would have
-- been open; the moment a person enters it is started; if that period closes
-- with nobody it is cancelled through atomic_cancel_tournament and every entry
-- is refunded.
--
-- WHY THIS FILE EXISTS. Three readings treat any MTT still REGISTERING after
-- its advertised start as a failure:
--   fn_tournament_metrics                  overdue_start from start + 10 min
--                                          (alert TournamentNeverStarted)
--   fn_tournament_launch_lateness_metrics  late from start + 240 s
--                                          (alert MttStartedLate)
--   fn_ca_launch_health                    start_overdue from start + 15 min
-- A deliberate hold would page on purpose. Widening the thresholds would blind
-- them to a start that is really stuck. So "held for a person" becomes an
-- explicit, recorded state the three readings understand:
--
--   public.tournament_demand_holds   one row per held event, written by the
--     engine through fn_ca_tournament_demand_hold_record when the hold begins:
--     the advertised start it was held at and when the hold closes. The
--     database, not the engine, bounds it: only a REGISTERING, undealt MTT at
--     or past its start, and a close no later than four hours after the start.
--     fn_ca_tournament_demand_hold_release stamps the moment the engine
--     decides to start the event (a person entered). The first row and the
--     first release win; a restarted engine repeats both calls harmlessly.
--   public.fn_ca_tournament_demand_start(id, start_time)   the instant the
--     event is due to start: its advertised start, or for a held event the
--     end of its hold (the release, and never later than the recorded close).
--     A hold recorded for a different start_time (the event was rescheduled)
--     is ignored.
--
-- Each reading keeps its own threshold and measures it from that instant:
--   * a held event is not overdue and not late while its hold is open;
--   * a released event that is not dealt within the same 240 s / 10 min /
--     15 min of its release pages exactly as an on-time event does;
--   * an event still REGISTERING after its hold closed (the cancel did not
--     land) pages the same way, counted from the close;
--   * an event with no hold row reads exactly as before (the helper returns
--     its start_time), so nothing changes while the setting is 0 or 1.
-- fn_ca_launch_health also lists held events under 'held_for_demand', beside
-- 'held_by_operator', so the reading says why they are not overdue.
--
-- SHAPE. One new small table with NO foreign key (CLAUDE.md section 2 rule 7:
-- nothing here locks public.tournaments), RLS on with no policy, service_role
-- only. Three functions are edited by anchored replacement of their live text,
-- each pinned to production's preimage (read 2026-12-07) and to its post-image.
-- No money, seat or registration row is read for writing or written.
--
-- UNDO: restore the three functions (replace the inserted lines back), drop the
-- two RPCs, the helper and the table. With the engine setting at 0 or 1 the
-- table stays empty and the three readings return what they return today.
--
-- Native proof: scripts/ci/test-demand-hold-launch-health-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  f record;
BEGIN
  IF to_regclass('public.tournament_demand_holds') IS NOT NULL
     OR to_regprocedure('public.fn_ca_tournament_demand_start(uuid,timestamp with time zone)') IS NOT NULL THEN
    RAISE EXCEPTION 'demand_hold_already_present';
  END IF;
  FOR f IN
    SELECT * FROM (VALUES
      ('public.fn_tournament_metrics(integer,integer,integer)', 'cd6bd6d81b2a5972145523dd91ce73ab'),
      ('public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)', '19533b7bf3421c6bbbf2e4b1560564f6'),
      ('public.fn_ca_launch_health()', '8a0ef4270d9396ef148276482c1346c1')
    ) AS v(signature, digest)
  LOOP
    IF to_regprocedure(f.signature) IS NULL
       OR md5(pg_get_functiondef(to_regprocedure(f.signature))) IS DISTINCT FROM f.digest THEN
      RAISE EXCEPTION 'demand_hold_predecessor_changed:%', f.signature;
    END IF;
  END LOOP;
END $preimage$;

-- 1. The record of a hold. No foreign key: an orphan row is harmless, a lock
--    on public.tournaments is not.
CREATE TABLE public.tournament_demand_holds (
  tournament_id uuid PRIMARY KEY,
  start_time timestamptz NOT NULL,
  held_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hold_until timestamptz NOT NULL,
  released_at timestamptz,
  release_reason text,
  CONSTRAINT tournament_demand_holds_close_after_start CHECK (hold_until > start_time),
  CONSTRAINT tournament_demand_holds_close_bounded CHECK (hold_until <= start_time + interval '4 hours')
);
COMMENT ON TABLE public.tournament_demand_holds IS
  'One row per guaranteed MTT the engine held undealt past its advertised start because no person had entered (engine setting tournamentSupply.guaranteedMttWaitsForHuman = 2). Read by fn_ca_tournament_demand_start so the launch monitors measure a held event from the end of its hold. Written only through fn_ca_tournament_demand_hold_record and fn_ca_tournament_demand_hold_release.';
ALTER TABLE public.tournament_demand_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tournament_demand_holds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.tournament_demand_holds TO service_role;

-- 2. When the event is due to start.
CREATE FUNCTION public.fn_ca_tournament_demand_start(p_tournament_id uuid, p_start_time timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT GREATEST(
           p_start_time,
           COALESCE((SELECT LEAST(COALESCE(h.released_at, h.hold_until), h.hold_until)
                       FROM public.tournament_demand_holds h
                      WHERE h.tournament_id = p_tournament_id
                        AND h.start_time = p_start_time), p_start_time));
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_demand_start(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_demand_start(uuid, timestamp with time zone) TO service_role;

-- 3. The engine records a hold. The database decides whether it is one.
CREATE FUNCTION public.fn_ca_tournament_demand_hold_record(p_tournament_id uuid, p_hold_until timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_t record;
  v_h public.tournament_demand_holds;
BEGIN
  IF p_tournament_id IS NULL OR p_hold_until IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_argument');
  END IF;
  SELECT t.status, t.format_contract, t.start_time, t.started_at, t.prize_pool_finalized
    INTO v_t
    FROM public.tournaments t
   WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF v_t.status IS DISTINCT FROM 'REGISTERING' OR v_t.started_at IS NOT NULL
     OR COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_registering');
  END IF;
  IF v_t.format_contract IS NULL OR v_t.format_contract NOT IN ('mtt-v1', 'mtt-v2') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_an_mtt');
  END IF;
  IF v_t.start_time IS NULL OR clock_timestamp() < v_t.start_time THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'before_start');
  END IF;
  IF p_hold_until <= v_t.start_time OR p_hold_until > v_t.start_time + interval '4 hours' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'close_out_of_range');
  END IF;
  INSERT INTO public.tournament_demand_holds (tournament_id, start_time, hold_until)
  VALUES (p_tournament_id, v_t.start_time, p_hold_until)
  ON CONFLICT (tournament_id) DO NOTHING;
  SELECT h.* INTO v_h FROM public.tournament_demand_holds h WHERE h.tournament_id = p_tournament_id;
  IF v_h.start_time IS DISTINCT FROM v_t.start_time THEN
    -- Held once at another start time: the event was rescheduled. Not held again.
    RETURN jsonb_build_object('ok', false, 'reason', 'held_at_another_start');
  END IF;
  RETURN jsonb_build_object('ok', true, 'held_at', v_h.held_at, 'hold_until', v_h.hold_until,
                            'released_at', v_h.released_at);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_demand_hold_record(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_demand_hold_record(uuid, timestamp with time zone) TO service_role;

-- 4. The engine releases the hold when it decides to start the event.
CREATE FUNCTION public.fn_ca_tournament_demand_hold_release(p_tournament_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_h public.tournament_demand_holds;
BEGIN
  UPDATE public.tournament_demand_holds h
     SET released_at = COALESCE(h.released_at, clock_timestamp()),
         release_reason = COALESCE(h.release_reason, left(COALESCE(p_reason, 'started'), 60))
   WHERE h.tournament_id = p_tournament_id
  RETURNING h.* INTO v_h;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('held', false);
  END IF;
  RETURN jsonb_build_object('held', true, 'hold_until', v_h.hold_until, 'released_at', v_h.released_at);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_demand_hold_release(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_demand_hold_release(uuid, text) TO service_role;

-- 5. The three readings measure from fn_ca_tournament_demand_start.
DO $edit$
DECLARE
  e record;
  v_def text;
  v_before text;
  v_sig regprocedure;
BEGIN
  FOR e IN
    SELECT * FROM (VALUES
      ('public.fn_tournament_metrics(integer,integer,integer)',
       'cf3c08b46f4f1dd487d1d09782bda305',
       $o$AND NOT public.fn_ca_operator_floor_park_holds(club_id, union_id)$o$,
       $n$AND public.fn_ca_tournament_demand_start(id, start_time) < now() - make_interval(mins => GREATEST(p_overdue_minutes, 0))
        AND NOT public.fn_ca_operator_floor_park_holds(club_id, union_id)$n$),
      ('public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)',
       '39e26a8516417c22402059a746accb1e',
       $o$GREATEST(t.start_time, COALESCE(mw.thaw_at, t.start_time)) AS effective_start_time$o$,
       $n$GREATEST(public.fn_ca_tournament_demand_start(t.id, t.start_time), COALESCE(mw.thaw_at, t.start_time)) AS effective_start_time$n$),
      ('public.fn_ca_launch_health()',
       NULL,
       $o$-- A PARKED FLOOR IS NOT AN OVERDUE START (20261015182553).$o$,
       $n$-- HELD FOR A PERSON: OVERDUE FROM THE END OF ITS HOLD (20261207163937).
               AND public.fn_ca_tournament_demand_start(t.id, t.start_time) < now() - interval '15 minutes'
               -- A PARKED FLOOR IS NOT AN OVERDUE START (20261015182553).$n$),
      ('public.fn_ca_launch_health()',
       'eb4e48f0700d2a01358ea2d5e329c190',
       $o$AND public.fn_ca_launch_health_tournament_held(t.club_id, t.union_id)), '[]'::jsonb))$o$,
       $n$AND public.fn_ca_launch_health_tournament_held(t.club_id, t.union_id)), '[]'::jsonb),
           'held_for_demand', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'start_time', t.start_time))
              FROM public.tournaments t
             WHERE t.status = 'REGISTERING' AND t.tournament_type IN ('MTT', 'SATELLITE') AND t.start_time < now() - interval '15 minutes'
               AND public.fn_ca_tournament_demand_start(t.id, t.start_time) >= now() - interval '15 minutes'), '[]'::jsonb))$n$)
    ) AS v(signature, post_digest, old_text, new_text)
  LOOP
    v_sig := e.signature::regprocedure;
    v_def := pg_get_functiondef(v_sig);
    IF (length(v_def) - length(replace(v_def, e.old_text, ''))) / length(e.old_text) <> 1 THEN
      RAISE EXCEPTION 'demand_hold_anchor_refused:%', e.signature;
    END IF;
    SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                     array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
      INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
    EXECUTE replace(v_def, e.old_text, e.new_text);
    IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                         array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
          FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'demand_hold_security_changed:%', e.signature;
    END IF;
    IF e.post_digest IS NOT NULL
       AND md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM e.post_digest THEN
      RAISE EXCEPTION 'demand_hold_postimage_refused:%', e.signature;
    END IF;
  END LOOP;
END $edit$;

-- 6. Every changed or new function runs once before COMMIT.
-- @probe-for: public.fn_tournament_metrics
DO $probe$
BEGIN
  PERFORM * FROM public.fn_tournament_metrics();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_tournament_launch_lateness_metrics
DO $probe$
BEGIN
  PERFORM * FROM public.fn_tournament_launch_lateness_metrics(240, 120, 15, 2);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_launch_health
DO $probe$
BEGIN
  PERFORM * FROM public.fn_ca_launch_health();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_tournament_demand_hold_record
DO $probe$
DECLARE
  v jsonb;
BEGIN
  -- No such event: the refusal branch. Nothing is written.
  v := public.fn_ca_tournament_demand_hold_record('00000000-0000-4000-8000-0000000d0e01', clock_timestamp());
  IF v->>'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'probe expected not_found, got %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_tournament_demand_hold_release
DO $probe$
DECLARE
  v jsonb;
BEGIN
  v := public.fn_ca_tournament_demand_hold_release('00000000-0000-4000-8000-0000000d0e01', 'probe');
  IF (v->>'held')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe expected held=false, got %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
