-- Behavioural proof for 20261207164130 in the schema-only copy. One signed-in
-- player answers both Daily Missions and another reaches a 30-day login streak,
-- each through the function the browser calls, with the player's own JWT. The
-- same balance written directly by a player session must still be refused.
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  u1 uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); r jsonb; b integer; n integer; refused boolean := false;
  d date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  SET LOCAL session_replication_role = replica; -- fixtures only
  INSERT INTO auth.users (id, email) VALUES (u1, 'verify-one@players.example'), (u2, 'verify-two@players.example');
  INSERT INTO public.profiles (id, username, diamonds, diamond_balance, login_streak, last_login_date)
  VALUES (u1, 'verifyone', 0, 0, 0, NULL), (u2, 'verifytwo', 0, 0, 29, (now() AT TIME ZONE 'UTC')::date - 1);
  INSERT INTO public.diamond_reward_catalog (action_key, diamonds, category, active, lifetime, max_per_day, counts_toward_daily_cap)
  VALUES ('daily_v1_mission', 4, 'challenge', true, false, 1, true), ('achievement', 0, 'training', true, false, NULL, false)
  ON CONFLICT (action_key) DO NOTHING;
  INSERT INTO public.training_achievement_definitions (id, name, category, description, threshold, reward_diamonds, evidence)
  VALUES ('streak_30', 'Monthly Grinder', 'special', 'Log in 30 days in a row', 30, 100, 'server_login_streak')
  ON CONFLICT (id) DO NOTHING;
  DELETE FROM smarter_private.daily_v1_rollout;
  INSERT INTO smarter_private.daily_v1_rollout (singleton, mode, starts_on) VALUES (true, 'active', d);
  INSERT INTO smarter_private.daily_v1_items (id, art, kind, label) VALUES ('mission-seal', 'medal', 'Progress', 'Mission Seal')
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO smarter_private.daily_v1_tasks (n, slot, owner, title, prompt, correct, options) VALUES
    (0, 1, 'trivia', 'One', 'One', 'Straight Flush', ARRAY['Full House', 'Straight Flush']),
    (1, 1, 'training', 'Two', 'Two', 'The Turn', ARRAY['The River', 'The Turn']),
    (2, 1, NULL, 'Three', 'Three', NULL, ARRAY[]::text[])
  ON CONFLICT DO NOTHING;
  INSERT INTO public.ca_emergency_stops (path, stopped) VALUES ('positive_issuance', false) ON CONFLICT (path) DO NOTHING;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u1, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', u1::text, true);
  PERFORM public.sp_daily_rewards_v1('missions', 'answer', d, NULL, 0, 'Straight Flush');
  r := public.sp_daily_rewards_v1('missions', 'answer', d, NULL, 1, 'The Turn');
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  SELECT count(*) INTO n FROM public.diamond_transactions WHERE user_id = u1 AND amount = 4 AND transaction_type = 'daily_v1_mission';
  IF b <> 4 OR n <> 1 THEN RAISE EXCEPTION 'VERIFY FAILED missions: balance %, journal rows %, answer %', b, n, r; END IF;
  PERFORM public.sp_daily_rewards_v1('missions', 'claim', d, NULL, NULL, NULL);
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  IF b <> 4 THEN RAISE EXCEPTION 'VERIFY FAILED a second claim moved the balance to %', b; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', u2::text, true);
  r := public.fn_achievement_record_login();
  SELECT diamonds INTO b FROM public.profiles WHERE id = u2;
  IF b <> 100 THEN RAISE EXCEPTION 'VERIFY FAILED streak: balance %, answer %', b, r; END IF;

  BEGIN
    UPDATE public.profiles SET diamonds = 999999, diamond_balance = 999999 WHERE id = u2;
  EXCEPTION WHEN insufficient_privilege THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a player session wrote its own balance'; END IF;

  RAISE EXCEPTION 'VERIFY PASSED missions paid 4 once, the 30-day streak paid 100, a direct write was refused';
END $verify$;
