-- 20261205185159_a_hand_that_moves_no_mission_queues_no_mission_event
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 18:51:59 UTC.
--
-- A HAND THAT CANNOT MOVE A MISSION QUEUES NO MISSION EVENT (2026-12-05,
-- owner order: cut Supabase cost, "FULLY BUILD, FIX AND ENHANCE ALL OF THESE").
--
-- WHAT WAS MEASURED (production, 2026-12-05 18:50 UTC, read-only):
--   * Every settled hand inserts one public.daily_challenge_event_outbox row
--     per player (trg_enqueue_hand_daily_missions). The four minute drains
--     (sp_drain_daily_challenge_event_outbox, 361,013 calls, 155.0 DB-hours
--     since 2026-10-04, 1.55 s each) then, per row and per player: lock the
--     player (advisory lock + profiles FOR NO KEY UPDATE, which writes the
--     profile tuple's xmax), insert a permanent receipt into
--     public.daily_challenge_progress_events (46 GB, 87.9 M live rows,
--     146.1 M inserted since the stats reset), run the three period
--     assignments, run the progress UPDATE, and delete the outbox row.
--   * The progress UPDATE only touches a challenge that is NOT completed and
--     whose type is one of the event's amounts keys
--     (record_daily_challenge_event, calculated_bumps). In the ten minutes
--     before 18:50 UTC, 8,790 hand events were booked for 559 players and
--     5,783 of them (65.8%) had no such challenge in any of the event's three
--     periods: the player had already completed every hands-played/won/etc.
--     mission of the day, week and month. Those bookings change nothing but
--     still cost the whole chain above. user_daily_challenges took 11.45 M
--     updates against 146.1 M receipts over the same stats period.
--
-- WHAT THIS CHANGES
--   fn_enqueue_hand_daily_missions() still runs inside the hand's own commit
--   and still queues exactly the same row for every event that can change
--   anything. It skips one event only when ALL of these hold, read in the
--   same statement order the booking itself would see them:
--     1. the event passes every payload check record_daily_challenge_event
--        makes (amount keys and bounds, magnitude bounds, threshold value
--        categories, shapes, counts and bounds) and its occurrence time is
--        inside the booking's accepted window - so an event the booking
--        would refuse is still queued, retried and dead-lettered as today;
--     2. each of the event's three periods (UTC day, ISO week from Monday,
--        month - the exact keys the booking derives) already holds its full
--        canonical set (5 daily, 3 weekly, 2 monthly) with the matching tier,
--        so fn_assign_current_challenge_period would insert nothing and
--        raise nothing;
--     3. none of those rows is incomplete with a type the event carries, so
--        calculated_bumps is empty and the UPDATE touches nothing.
--   When all three hold the booking is a proven no-op: no progress, no
--   completion, no assignment, no dashboard revision. Skipping it changes
--   no player's missions; it removes the outbox insert and delete, the
--   receipt row, the profile lock and the drain's per-player transaction.
--   Any error while deciding falls back to queueing, exactly as before.
--
--   Completion only moves one way (progress is capped, completed is set and
--   never cleared by play; a reroll refuses a completed challenge), so a
--   challenge that is complete when the hand commits is still complete when
--   the drain would have booked it. The one state change that can appear
--   between the two is a reroll of a player's incomplete non-matching
--   challenge into a matching type; today the hand counts toward the new
--   challenge only if the drain happens to run after the reroll. The gate
--   gives the outcome the current system gives when the drain runs first:
--   a hand counts toward the missions the player held when it was played.
--
-- CLAUDE.md 10.5 (HORSES ARE PLAYERS): the gate reads only the player's own
--   mission rows and the event payload. It never reads is_horse; a horse and
--   a human in the same state get the same decision. Horse play is 99% of
--   the events and is where the saving lands, because horses complete their
--   day's missions early - and they keep earning exactly what they earn.
-- CLAUDE.md 10.11/10.12: this removes work at its source. No cron, sweep or
--   compensating write is added; the drains are unchanged.
-- Tournament hands use the same trigger; tournament behaviour is unchanged
--   (the trigger only ever touched mission progress).
--
-- Proofs: scripts/ci/test-daily-missions-hand-trigger-postgres.py (the newest
--   trigger body, every gate edge) and
--   scripts/ci/test-a-hand-that-moves-no-mission-queues-nothing.py (real
--   production hand events replayed through the exact live drain chain on
--   two disposable clusters, before and after: identical missions).
-- Grants restated from production proacl {postgres=X/postgres}.
--
-- @replaces-md5: public.fn_enqueue_hand_daily_missions()=a89665914529f8f2b981c26bfd10d6e4

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_enqueue_hand_daily_missions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_event jsonb;
  v_uid uuid;
  v_at timestamptz;
  v_amounts jsonb;
  v_magnitudes jsonb;
  v_values jsonb;
  v_day text;
  v_week text;
  v_month text;
  v_inert boolean;
BEGIN
  IF jsonb_typeof(NEW.daily_mission_events)<>'array' THEN RETURN NEW; END IF;
  v_at := coalesce(NEW.ended_at,NEW.created_at,now());
  v_day := to_char((v_at AT TIME ZONE 'utc')::date,'YYYY-MM-DD');
  v_week := 'W'||to_char(date_trunc('week',v_at AT TIME ZONE 'utc')::date,'YYYY-MM-DD');
  v_month := 'M'||to_char(v_at AT TIME ZONE 'utc','YYYY-MM');
  FOR v_event IN
    SELECT value FROM jsonb_array_elements(NEW.daily_mission_events)
     ORDER BY value->>'user_id',value::text
  LOOP
    BEGIN
      v_uid := (v_event->>'user_id')::uuid;
      IF v_uid IS NULL THEN CONTINUE; END IF;
      v_amounts := v_event->'amounts';
      v_magnitudes := coalesce(v_event->'magnitudes','{}'::jsonb);
      v_values := coalesce(v_event->'values','{}'::jsonb);

      -- A NO-OP BOOKING IS NOT QUEUED (2026-12-05). See this migration's
      -- header: skipped only when the booking would provably change nothing.
      v_inert := false;
      BEGIN
        IF v_at >= now() - interval '35 days'
           AND v_at <= now() + interval '1 minute'
           AND jsonb_typeof(v_amounts)='object'
           AND jsonb_typeof(v_magnitudes)='object'
           AND jsonb_typeof(v_values)='object'
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_object_keys(v_amounts) key
              WHERE key NOT IN ('hands_played','hands_won','showdowns',
                'showdowns_won','hands_won_no_showdown','big_pots',
                'strong_hands','chips_won','tournaments_played','friends_added'))
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each_text(v_amounts) item
              WHERE CASE
                WHEN item.value ~ '^\d+$' THEN
                  item.value::numeric < 0
                  OR (item.key = 'chips_won' AND item.value::numeric > 1000000000)
                  OR (item.key <> 'chips_won' AND item.value::numeric > 2500)
                ELSE true
              END)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each_text(v_magnitudes) item
              WHERE CASE
                WHEN item.value ~ '^\d+(\.\d+)?$' THEN
                  item.value::numeric < 0 OR item.value::numeric > 1000000000
                ELSE true
              END)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each(v_values) item
              WHERE item.key NOT IN ('big_pots','strong_hands')
                 OR jsonb_typeof(item.value) <> 'array'
                 OR jsonb_array_length(item.value) > 2500
                 OR NOT (v_amounts ? item.key)
                 OR jsonb_array_length(item.value) <> (v_amounts ->> item.key)::integer)
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_each(v_values) category
             CROSS JOIN LATERAL jsonb_array_elements(category.value) AS candidate(value)
              WHERE CASE
                WHEN jsonb_typeof(candidate.value) = 'number' THEN
                  candidate.value::text::numeric < 0
                  OR candidate.value::text::numeric > 1000000000
                  OR (category.key = 'strong_hands' AND candidate.value::text::numeric > 20)
                ELSE true
              END)
        THEN
          SELECT count(*) FILTER (WHERE u.assigned_date=v_day)=5
                 AND count(*) FILTER (WHERE u.assigned_date=v_week)=3
                 AND count(*) FILTER (WHERE u.assigned_date=v_month)=2
                 AND NOT bool_or(u.tier_snapshot IS DISTINCT FROM CASE u.assigned_date
                       WHEN v_day THEN 'daily' WHEN v_week THEN 'weekly' ELSE 'monthly' END)
                 AND NOT bool_or(u.completed = false
                       AND v_amounts ? u.challenge_type_snapshot)
            INTO v_inert
            FROM public.user_daily_challenges u
           WHERE u.user_id = v_uid
             AND u.assigned_date IN (v_day,v_week,v_month);
          v_inert := coalesce(v_inert,false);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_inert := false;
      END;
      IF v_inert THEN CONTINUE; END IF;

      INSERT INTO public.daily_challenge_event_outbox
        (user_id,event_key,amounts,magnitudes,threshold_values,occurred_at)
      VALUES (
        v_uid,
        'hand:'||NEW.id::text,
        v_amounts,
        v_magnitudes,
        v_values,
        v_at
      )
      ON CONFLICT (user_id,event_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Daily Missions hand event % could not be queued: %',NEW.id,SQLERRM;
    END;
  END LOOP;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_enqueue_hand_daily_missions()
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_enqueue_hand_daily_missions() TO postgres;

COMMIT;
