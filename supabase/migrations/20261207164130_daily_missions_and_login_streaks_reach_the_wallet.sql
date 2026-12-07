-- ============================================================================
-- DAILY MISSIONS AND LOGIN STREAKS REACH THE WALLET
-- ============================================================================
--
-- WHAT HAPPENED. Daily Rewards went live on 2026-12-06 (20261205234210). From
-- that day no player could finish Daily Missions. The second correct answer
-- calls sp_daily_rewards_v1 -> smarter_private.daily_v1_settle_missions ->
-- award_diamonds_v2 under the PLAYER'S JWT. award_diamonds_v2 writes
-- profiles.diamonds, and fn_guard_profile_privileged_columns admits that write
-- only from service context or from a call stack naming a listed money door.
-- The new door was not listed, so the call answered 42501 and the answer rolled
-- back with it: 19 refusals in the first 24 hours, 0 missions ever completed.
--
-- The login-streak achievements fail at the same write and say less.
-- fn_achievement_record_login catches the error as a WARNING, so the player sees
-- nothing: three streak_30 rewards were refused in the same 24 hours. The same
-- fn_achievement_unlock_server pays normally from the hand triggers, which run
-- in service context.
--
-- WHAT THIS DOES. Names the two routes in the guard, the way 20260930121500
-- named the Diamond cash buy-in. Each is executable by its owner alone, reached
-- only through a door that acts for auth.uid() and no one else, and pays only
-- through award_diamonds_v2, which journals, caps and deduplicates. All five are
-- pinned, so the guard admits only what was reviewed. No amount, cap or rule
-- changes. Nothing is paid here: a refused streak reward stayed unearned and is
-- paid at that player's next counted login; a refused mission can be answered.
--
-- It also lets the server read the columns the magazine's Hand Of The Month
-- selects from ca_shared_hands. 20261107021555 revoked the table from
-- service_role, so that read has answered 42501 since the section shipped on
-- 2026-12-03. Columns only: not the hand payload, no write, no browser role.
--
-- PINNED LIVE md5(pg_get_functiondef(oid)), 2026-12-07:
--   fn_guard_profile_privileged_columns       8504f07ba52c09c34f10ac4e568262fe
--   smarter_private.daily_v1_settle_missions  d4a288b4436db56543384287a33442a4  (read, not changed)
--   sp_daily_rewards_v1                       7337b00fdbc478d3ffa96a4394ba3445  (read, not changed)
--   fn_achievement_unlock_server              08e5453a84bafb83a84ddd61cb94c957  (read, not changed)
--   fn_achievement_record_login               be66bce2cc6ed586b2958438f9759a92  (read, not changed)
--   award_diamonds_v2                         cf1e0cb9ce77e2f354ca2445b184453b  (read, not changed)
--
-- The migration creates no object, so it declares its own proof of being live:
-- @live-proof: position('function smarter_private[.]daily_v1_settle_missions[(]' in pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0
-- @live-proof: position('function (public[.])?fn_achievement_unlock_server[(]' in pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0
-- @live-proof: has_column_privilege('service_role', 'public.ca_shared_hands', 'preview', 'SELECT')
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. THE PROFILE GUARD NAMES THE TWO ROUTES
-- ---------------------------------------------------------------------------
DO $name_the_routes$
DECLARE
  v_def text; v_after text; v_hits integer; r record;
  v_old CONSTANT text := $old$     OR v_stack ~ 'function (public[.])?fn_poker_diamond_buyin[(]'$old$;
  v_new CONSTANT text := $new$     OR v_stack ~ 'function (public[.])?fn_poker_diamond_buyin[(]'
     -- DAILY REWARDS (2026-12-07): the second verified mission pays through
     -- award_diamonds_v2 under the player's JWT. Unnamed here, every completed
     -- mission answered 42501 and rolled the player's answer back.
     OR v_stack ~ 'function smarter_private[.]daily_v1_settle_missions[(]'
     -- A login-streak achievement is proved by the server and paid under the
     -- player's JWT; unnamed here, the refusal was swallowed as a warning.
     OR v_stack ~ 'function (public[.])?fn_achievement_unlock_server[(]'$new$;
BEGIN
  -- The routes the guard is about to admit are the ones that were reviewed.
  FOR r IN SELECT * FROM (VALUES
    ('smarter_private.daily_v1_settle_missions(uuid,date,integer)', 'd4a288b4436db56543384287a33442a4', false),
    ('public.sp_daily_rewards_v1(text,text,date,text,integer,text)', '7337b00fdbc478d3ffa96a4394ba3445', true),
    ('public.fn_achievement_unlock_server(uuid,text,numeric,jsonb)', '08e5453a84bafb83a84ddd61cb94c957', false),
    ('public.fn_achievement_record_login()', 'be66bce2cc6ed586b2958438f9759a92', true),
    ('public.award_diamonds_v2(uuid,text,text,text,jsonb)', 'cf1e0cb9ce77e2f354ca2445b184453b', false)
  ) AS t(sig, want, player_door) LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF md5(v_def) <> r.want THEN
      RAISE EXCEPTION '% changed (md5 %); review it before the guard admits its route', r.sig, md5(v_def);
    END IF;
    IF has_function_privilege('anon', r.sig, 'EXECUTE')
       OR has_function_privilege('authenticated', r.sig, 'EXECUTE') IS DISTINCT FROM r.player_door THEN
      RAISE EXCEPTION 'the grants on % moved; review them before the guard admits its route', r.sig;
    END IF;
  END LOOP;

  v_def := pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure);
  IF md5(v_def) <> '8504f07ba52c09c34f10ac4e568262fe' THEN
    RAISE EXCEPTION 'fn_guard_profile_privileged_columns changed (md5 %); re-read it before extending it', md5(v_def);
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'guard marker found % time(s), expected 1', v_hits;
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  v_after := pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure);
  IF md5(replace(v_after, v_new, v_old)) <> '8504f07ba52c09c34f10ac4e568262fe' THEN
    RAISE EXCEPTION 'unrelated profile guard text changed';
  END IF;
  IF has_function_privilege('anon', 'public.fn_guard_profile_privileged_columns()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_guard_profile_privileged_columns()', 'EXECUTE') THEN
    RAISE EXCEPTION 'the profile guard became executable by anon or authenticated';
  END IF;
  PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns',
    'migration 20261207164130_daily_missions_and_login_streaks_reach_the_wallet');
END $name_the_routes$;

-- The guard is a trigger function, so it is executed by the write it guards, on a
-- temporary table shaped like the columns it reads: a player session's direct
-- write is refused, and a write that moves nothing privileged passes.
-- @probe-for: public.fn_guard_profile_privileged_columns
DO $probe$
DECLARE v_refused boolean := false;
BEGIN
  CREATE TEMP TABLE probe_profiles ON COMMIT DROP AS
    SELECT gen_random_uuid() AS id, 0 AS diamonds, 0 AS diamond_balance, 1.00::numeric AS diamond_multiplier,
           false AS is_vip, NULL::text AS vip_tier, NULL::timestamptz AS vip_expires_at, 'a'::text AS bio;
  CREATE TRIGGER probe_guard BEFORE UPDATE ON probe_profiles
    FOR EACH ROW EXECUTE FUNCTION public.fn_guard_profile_privileged_columns();
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  UPDATE probe_profiles SET bio = 'b' WHERE bio = 'a';
  BEGIN
    UPDATE probe_profiles SET diamonds = 1 WHERE diamonds = 0;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'the profile guard let a player session write diamonds directly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 2. THE SERVER READS WHAT THE MAGAZINE PRINTS
-- ---------------------------------------------------------------------------
GRANT SELECT (token, sender_id, preview, created_at, revoked_at, view_count)
  ON public.ca_shared_hands TO service_role;

COMMIT;
