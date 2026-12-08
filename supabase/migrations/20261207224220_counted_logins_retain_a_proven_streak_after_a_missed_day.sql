-- A missed UTC day resets the login streak, but an issuer refusal must not
-- erase a milestone already proved on the preceding run. Only a real counted
-- login can reconcile it. The migration itself does not award anything.
-- @replaces-md5: public.fn_achievement_record_login()=be66bce2cc6ed586b2958438f9759a92
-- @live-proof: position('v_previous' in pg_get_functiondef('public.fn_achievement_record_login()'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
    IF md5(pg_get_functiondef('public.fn_achievement_record_login()'::regprocedure)) <> 'be66bce2cc6ed586b2958438f9759a92'
       OR md5(pg_get_functiondef('public.fn_achievement_unlock_server(uuid,text,numeric,jsonb)'::regprocedure)) <> '08e5453a84bafb83a84ddd61cb94c957' THEN
        RAISE EXCEPTION 'Review changed login and achievement writer before installing streak recovery';
    END IF;
END
$pin$;

CREATE OR REPLACE FUNCTION public.fn_achievement_record_login()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
    v_uid      uuid := auth.uid();
    v_today    date := (now() AT TIME ZONE 'UTC')::date;
    v_last     date;
    v_streak   integer;
    v_previous integer;
    v_proof    numeric;
    v_res      jsonb;
    v_unlocked jsonb := '[]'::jsonb;
    r          record;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'fn_achievement_record_login: a caller without a session has no login to count';
    END IF;

    SELECT COALESCE(p.login_streak, 0), p.last_login_date
      INTO v_streak, v_last
      FROM public.profiles p
     WHERE p.id = v_uid
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_profile', 'counted', false, 'streak', 0, 'unlocked', v_unlocked);
    END IF;

    -- Already counted today: nothing to write, nothing to award.
    IF v_last = v_today THEN
        RETURN jsonb_build_object('ok', true, 'counted', false, 'streak', v_streak, 'unlocked', v_unlocked);
    END IF;

    -- Only use dates after the server took ownership of login streaks on
    -- Oct 19. Older profile values could have been written by the browser.
    v_previous := CASE WHEN v_last >= DATE '2026-10-20' AND v_last < v_today
                       THEN v_streak ELSE 0 END;
    v_streak := CASE WHEN v_last = v_today - 1 THEN v_streak + 1 ELSE 1 END;

    UPDATE public.profiles
       SET login_streak = v_streak, last_login_date = v_today
     WHERE id = v_uid;

    FOR r IN
        SELECT d.id, d.threshold, a.progress AS saved_progress
          FROM public.training_achievement_definitions d
          LEFT JOIN public.training_user_achievements a
            ON a.user_id = v_uid AND a.achievement_id = d.id
         WHERE d.evidence = 'server_login_streak'
         ORDER BY d.threshold, d.id
    LOOP
        v_proof := greatest(v_streak, v_previous, coalesce(r.saved_progress, 0));
        -- Each achievement in its own savepoint: one refused award never
        -- un-counts the day or the other two.
        BEGIN
            v_res := public.fn_achievement_unlock_server(
                v_uid, r.id, v_proof,
                jsonb_build_object('login_streak', v_streak, 'day', v_today,
                                   'previous_counted_day', v_last, 'previous_streak', v_previous,
                                   'recorded_progress', r.saved_progress));
            IF COALESCE((v_res ->> 'unlocked')::boolean, false) THEN
                v_unlocked := v_unlocked || jsonb_build_array(jsonb_build_object(
                    'achievement_id', r.id,
                    'diamonds_awarded', COALESCE((v_res ->> 'diamonds_awarded')::integer, 0)));
            END IF;
        EXCEPTION WHEN OTHERS THEN
            -- The issuer and unlock rolled back together. Retain only proven
            -- progress. The existing writer retries at the next counted login,
            -- using the same unique ledger reference and allowance checks.
            IF v_proof >= r.threshold THEN
                INSERT INTO public.training_user_achievements AS a
                    (user_id, achievement_id, progress, target, unlocked)
                VALUES (v_uid, r.id, r.threshold, r.threshold, false)
                ON CONFLICT (user_id, achievement_id) DO UPDATE
                   SET progress = greatest(a.progress, EXCLUDED.progress)
                 WHERE a.unlocked_at IS NULL AND a.progress IS DISTINCT FROM EXCLUDED.progress;
            END IF;
            RAISE WARNING 'fn_achievement_record_login: % for % not recorded: % (%)',
                r.id, v_uid, SQLERRM, SQLSTATE;
        END;
    END LOOP;

    RETURN jsonb_build_object('ok', true, 'counted', true, 'streak', v_streak, 'unlocked', v_unlocked);
END
$fn$;

REVOKE ALL ON FUNCTION public.fn_achievement_record_login() FROM PUBLIC, anon;

-- @probe-for: public.fn_achievement_record_login
DO $probe$
DECLARE
    v_refused boolean := false;
BEGIN
    PERFORM set_config('request.jwt.claims', '{}', true);
    BEGIN
        PERFORM public.fn_achievement_record_login();
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'fn_achievement_record_login: a caller without a session has no login to count' THEN RAISE; END IF;
        v_refused := true;
    END;
    IF NOT v_refused THEN RAISE EXCEPTION 'A login with no session was accepted'; END IF;
    RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
