\set ON_ERROR_STOP on
-- Players that sign up after the migration. Profile first, as handle_new_user
-- does in production before the auth row's later sign-ins.
INSERT INTO public.profiles (id, username, created_at, phone_verified, email_verified, referred_by, is_horse, is_vip, vip_tier, vip_expires_at) VALUES
  ('00000000-0000-4000-8000-000000000001', 'eligible',        '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000002', 'verified',        '2026-12-05 00:00+00', true,  false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000003', 'not_member',      '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000004', 'old_signup',      '2026-11-01 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000005', 'kf_no_email',     '2026-12-03 03:00+00', false, false, '00000000-0000-4000-8000-0000000000f1', false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000025', 'kf_email',        '2026-12-03 03:00+00', false, true,  '00000000-0000-4000-8000-0000000000f1', false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000006', 'awarded',         '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000007', 'existing',        '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000027', 'existing_ok',     '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000008', 'dumper',          '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000009', 'welcome_paid',    '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000010', 'lifetime',        '2026-12-05 00:00+00', false, false, NULL, false, true, 'lifetime', NULL),
  ('00000000-0000-4000-8000-000000000011', 'horse',           '2026-12-05 00:00+00', false, false, NULL, true,  false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000012', 'sent_by_hand',    '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000013', 'has_thread',      '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000014', 'restricted',      '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL),
  ('00000000-0000-4000-8000-000000000017', 'anonymous',       '2026-12-05 00:00+00', false, false, NULL, false, false, NULL, NULL);
INSERT INTO public.club_members (club_id, user_id)
SELECT 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', id FROM public.profiles
 WHERE username NOT IN ('kingfish', 'not_member', 'legacy_gap', 'legacy_same');
INSERT INTO public.sp_signup_welcome_back_awards VALUES ('00000000-0000-4000-8000-000000000006', 'awarded');
INSERT INTO public.fixture_existing_players VALUES
  ('00000000-0000-4000-8000-000000000007', 'older_account_on_this_device'),
  ('00000000-0000-4000-8000-000000000027', 'older_account_on_this_device');
INSERT INTO public.ca_signup_bonus_reviews VALUES ('00000000-0000-4000-8000-000000000027', 'approved');
INSERT INTO public.fixture_chip_dumpers VALUES ('00000000-0000-4000-8000-000000000008');
INSERT INTO public.ca_mint_ledger (op_id) VALUES ('signup:00000000-0000-4000-8000-000000000009');
INSERT INTO public.fixture_restricted VALUES ('00000000-0000-4000-8000-000000000014');

-- Existing threads with KingFish: one where he already sent the offer by
-- hand, one plain thread with an unrelated message.
INSERT INTO public.social_conversations (id, is_group) VALUES
  ('00000000-0000-4000-8000-0000000000c1', false), ('00000000-0000-4000-8000-0000000000c2', false);
INSERT INTO public.social_conversation_participants (conversation_id, user_id) VALUES
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000f1'),
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-000000000012'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000f1'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-000000000013');
INSERT INTO public.social_messages (conversation_id, sender_id, content) VALUES
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000f1',
   'verify your phone number and you will receive 25 chips, one month vip and 500 diamonds.'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000f1', 'welcome to the club');

-- Signups, as the auth server writes them (its own role): the first
-- session stamps last_sign_in_at on the new row.
-- (The auth role cannot read profiles, so the new rows are staged first.)
CREATE TEMP TABLE new_signups AS
SELECT p.id, p.created_at, p.username = 'anonymous' AS is_anonymous
  FROM public.profiles p WHERE p.username NOT IN ('kingfish', 'legacy_gap', 'legacy_same');
GRANT SELECT ON new_signups TO supabase_auth_admin;
SET ROLE supabase_auth_admin;
INSERT INTO auth.users (id, created_at, last_sign_in_at, is_anonymous, email_confirmed_at, raw_app_meta_data)
SELECT s.id, s.created_at, '2026-12-08 10:00+00', s.is_anonymous, NULL, '{"provider":"email"}' FROM new_signups s;
RESET ROLE;

DO $first$
BEGIN
  IF (SELECT count(*) FROM public.social_messages) <> 2 OR (SELECT count(*) FROM public.push_outbox) <> 0 THEN
    RAISE EXCEPTION 'a first login sent something';
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000017') THEN
    RAISE EXCEPTION 'an anonymous session was counted as a login';
  END IF;
  IF (SELECT logins FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'the signup login was not counted once';
  END IF;
END $first$;

-- Same sitting: a confirmation link and a second device ten and twenty
-- minutes later. Still the first login.
SET ROLE supabase_auth_admin;
UPDATE auth.users SET last_sign_in_at = '2026-12-08 10:10+00' WHERE id <> '00000000-0000-4000-8000-0000000000f1' AND created_at >= '2026-11-01';
UPDATE auth.users SET last_sign_in_at = '2026-12-08 10:20+00' WHERE id <> '00000000-0000-4000-8000-0000000000f1' AND created_at >= '2026-11-01' AND id NOT IN ('00000000-0000-4000-8000-000000000015', '00000000-0000-4000-8000-000000000016');
RESET ROLE;

DO $same_sitting$
BEGIN
  IF (SELECT logins FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000001') <> 1 THEN
    RAISE EXCEPTION 'sign-ins in one sitting were counted as more than one login';
  END IF;
  -- p15 last signed in three days earlier: this is its second login.
  -- p16's earlier sign-in was ten minutes before: still its first.
  IF (SELECT logins FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000015') <> 2
     OR (SELECT logins FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000016') <> 1 THEN
    RAISE EXCEPTION 'an account older than the count did not start from its earlier login';
  END IF;
  IF (SELECT status FROM smarter_private.kings_phone_offer_deliveries WHERE user_id = '00000000-0000-4000-8000-000000000015') IS DISTINCT FROM 'sent'
     OR EXISTS (SELECT 1 FROM smarter_private.kings_phone_offer_deliveries WHERE user_id = '00000000-0000-4000-8000-000000000016') THEN
    RAISE EXCEPTION 'the older accounts were not decided on their own second login';
  END IF;
  IF (SELECT count(*) FROM smarter_private.kings_phone_offer_deliveries
       WHERE user_id NOT IN ('00000000-0000-4000-8000-000000000015')) <> 0 THEN
    RAISE EXCEPTION 'a first login was decided';
  END IF;
END $same_sitting$;

-- The second login, two hours later, for everyone (KingFish too).
SET ROLE supabase_auth_admin;
UPDATE auth.users SET last_sign_in_at = '2026-12-08 12:30+00'
 WHERE id NOT IN ('00000000-0000-4000-8000-000000000015', '00000000-0000-4000-8000-000000000016');
RESET ROLE;

DO $second$
DECLARE
  v_expected constant text := 'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. Verify here: https://smarter.poker/hub/verify-phone';
  r record;
  v_got text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('00000000-0000-4000-8000-000000000001'::uuid, 'sent', NULL::text),
      ('00000000-0000-4000-8000-000000000002', 'skipped', 'phone_already_verified'),
      ('00000000-0000-4000-8000-000000000003', 'skipped', 'not_a_kings_member'),
      ('00000000-0000-4000-8000-000000000004', 'skipped', 'not_eligible_for_signup_chips'),
      ('00000000-0000-4000-8000-000000000005', 'sent', NULL),
      ('00000000-0000-4000-8000-000000000025', 'sent', NULL),
      ('00000000-0000-4000-8000-000000000006', 'skipped', 'bonus_already_received'),
      ('00000000-0000-4000-8000-000000000007', 'skipped', 'existing_player'),
      ('00000000-0000-4000-8000-000000000027', 'sent', NULL),
      ('00000000-0000-4000-8000-000000000008', 'skipped', 'chip_dumping_disqualified'),
      ('00000000-0000-4000-8000-000000000009', 'skipped', 'welcome_package_already_paid'),
      ('00000000-0000-4000-8000-000000000010', 'skipped', 'already_vip'),
      ('00000000-0000-4000-8000-000000000011', 'skipped', 'not_a_player'),
      ('00000000-0000-4000-8000-000000000012', 'skipped', 'already_sent_by_kingfish'),
      ('00000000-0000-4000-8000-000000000013', 'sent', NULL),
      ('00000000-0000-4000-8000-000000000014', 'failed', NULL),
      ('00000000-0000-4000-8000-0000000000f1', 'skipped', 'not_a_player')
    ) AS t(user_id, status, reason)
  LOOP
    SELECT d.status || '/' || COALESCE(d.reason, '') INTO v_got
      FROM smarter_private.kings_phone_offer_deliveries d WHERE d.user_id = r.user_id;
    IF v_got IS DISTINCT FROM r.status || '/' || COALESCE(r.reason, '') THEN
      RAISE EXCEPTION 'receipt for % is %, expected %/%', r.user_id, v_got, r.status, COALESCE(r.reason, '');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM smarter_private.kings_phone_offer_deliveries WHERE user_id = '00000000-0000-4000-8000-000000000017') THEN
    RAISE EXCEPTION 'an anonymous session was decided';
  END IF;

  -- Every sent receipt: exactly one message from KingFish with the offer,
  -- in a plain thread holding exactly the two of them, and one Messenger push.
  FOR r IN SELECT * FROM smarter_private.kings_phone_offer_deliveries WHERE status = 'sent' LOOP
    IF r.sender_user_id <> '00000000-0000-4000-8000-0000000000f1' THEN
      RAISE EXCEPTION 'the offer to % was not sent from KingFish', r.user_id;
    END IF;
    IF (SELECT count(*) FROM public.social_messages m
         WHERE m.conversation_id = r.conversation_id AND m.content = v_expected
           AND m.sender_id = '00000000-0000-4000-8000-0000000000f1' AND m.id = r.message_id) <> 1 THEN
      RAISE EXCEPTION 'the offer message to % is missing or wrong', r.user_id;
    END IF;
    IF (SELECT array_agg(user_id ORDER BY user_id) FROM public.social_conversation_participants
         WHERE conversation_id = r.conversation_id)
       IS DISTINCT FROM ARRAY[r.user_id, '00000000-0000-4000-8000-0000000000f1'::uuid] THEN
      RAISE EXCEPTION 'the offer to % is not in a one-to-one thread with KingFish', r.user_id;
    END IF;
    IF (SELECT count(*) FROM public.push_outbox o
         WHERE o.id = r.push_outbox_id AND o.recipient_user_id = r.user_id AND o.event = 'new_message'
           AND o.title = 'Message from kingfish' AND o.body = v_expected AND o.status = 'pending'
           AND o.url = '/hub/messenger?c=' || r.conversation_id AND o.tag = 'msg-' || r.conversation_id
           AND o.related_entity_id = r.message_id) <> 1 THEN
      RAISE EXCEPTION 'the push for % is missing or wrong', r.user_id;
    END IF;
  END LOOP;

  -- The existing thread is reused, not duplicated.
  IF (SELECT conversation_id FROM smarter_private.kings_phone_offer_deliveries
       WHERE user_id = '00000000-0000-4000-8000-000000000013') <> '00000000-0000-4000-8000-0000000000c2' THEN
    RAISE EXCEPTION 'an existing thread with KingFish was not reused';
  END IF;
  -- The message sent by hand is not repeated.
  IF (SELECT count(*) FROM public.social_messages WHERE conversation_id = '00000000-0000-4000-8000-0000000000c1') <> 1 THEN
    RAISE EXCEPTION 'the offer was repeated after KingFish sent it by hand';
  END IF;

  -- The fault rolled back whole and the sign-in still happened.
  IF (SELECT last_error FROM smarter_private.kings_phone_offer_deliveries
       WHERE user_id = '00000000-0000-4000-8000-000000000014') NOT LIKE '42501: restricted_social%' THEN
    RAISE EXCEPTION 'the failed send did not record its error';
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_outbox WHERE recipient_user_id = '00000000-0000-4000-8000-000000000014')
     OR EXISTS (SELECT 1 FROM public.social_conversation_participants WHERE user_id = '00000000-0000-4000-8000-000000000014') THEN
    RAISE EXCEPTION 'a failed send left a half message behind';
  END IF;
  IF (SELECT last_sign_in_at FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000014') <> '2026-12-08 12:30+00' THEN
    RAISE EXCEPTION 'a send fault blocked the sign-in';
  END IF;

  IF (SELECT count(*) FROM public.push_outbox) <> 6 OR (SELECT count(*) FROM public.social_messages) <> 8 THEN
    RAISE EXCEPTION 'expected 6 offers in total, got % pushes and % messages',
      (SELECT count(*) FROM public.push_outbox), (SELECT count(*) FROM public.social_messages) - 2;
  END IF;
END $second$;

-- A third login, and a repeated stamp, change nothing.
SET ROLE supabase_auth_admin;
UPDATE auth.users SET last_sign_in_at = '2026-12-09 12:30+00';
UPDATE auth.users SET last_sign_in_at = '2026-12-09 12:30+00';
RESET ROLE;
-- Phone verified later, then the player comes back: still nothing more.
UPDATE public.profiles SET phone_verified = true WHERE id = '00000000-0000-4000-8000-000000000001';
SET ROLE supabase_auth_admin;
UPDATE auth.users SET last_sign_in_at = '2026-12-10 12:30+00';
RESET ROLE;

DO $later$
BEGIN
  -- p16's sitting at signup was its first login, so December 9 is its
  -- second: the only new offer. Nobody else is sent anything again.
  IF (SELECT status FROM smarter_private.kings_phone_offer_deliveries
       WHERE user_id = '00000000-0000-4000-8000-000000000016') IS DISTINCT FROM 'sent' THEN
    RAISE EXCEPTION 'an older account was not offered on its own second login';
  END IF;
  IF (SELECT count(*) FROM public.push_outbox) <> 7 OR (SELECT count(*) FROM public.social_messages) <> 9
     OR (SELECT count(*) FROM public.push_outbox GROUP BY recipient_user_id ORDER BY 1 DESC LIMIT 1) <> 1 THEN
    RAISE EXCEPTION 'a later login sent the offer again';
  END IF;
  IF (SELECT logins FROM smarter_private.player_login_counts WHERE user_id = '00000000-0000-4000-8000-000000000001') <> 4 THEN
    RAISE EXCEPTION 'later logins were not counted';
  END IF;
END $later$;

-- Clients cannot reach any of it.
DO $grants$
BEGIN
  IF has_function_privilege('authenticated', 'smarter_private.send_kings_phone_offer(uuid,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.record_player_login(uuid,timestamptz,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.kings_phone_offer_refusal(uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'smarter_private.kings_phone_offer_deliveries', 'SELECT')
     OR has_table_privilege('authenticated', 'smarter_private.player_login_counts', 'INSERT') THEN
    RAISE EXCEPTION 'a client role can reach the offer';
  END IF;
END $grants$;

SELECT 'KINGS_PHONE_OFFER_OK';
