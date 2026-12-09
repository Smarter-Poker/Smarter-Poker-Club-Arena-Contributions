-- @live-proof: Read on production 2026-12-08: phone verification already pays the 30-day VIP card and the 500 Diamond welcome package (World Hub /api/sms/verify-otp) and, through ca_signup_promo_verified_phones -> fn_ca_kingfish_signup_bonus_on_event -> fn_ca_signup_bonus, the 25 free chips; nothing counts a player's logins and nothing tells an unverified Kings Club member about the offer. KingFish (clubs.owner_id of a41434bb-8d0c-400a-8f0d-e8b3d65afed4) sent the offer by hand on 2026-12-08.
--
-- 2026-12-08 KINGS CLUB: AN UNVERIFIED PLAYER IS OFFERED THE PHONE BONUS ON
-- THEIR SECOND LOGIN, BY A DIRECT MESSAGE FROM KINGFISH.
--
-- Owner instruction (Dan, 2026-12-08): "create a function that auto sends a
-- direct message to all users inside the kings club, the 2nd time they log in
-- (if they haven't verified their number and received the bonus) verify your
-- phone number and you will receive 25 chips, one month vip and 500 diamonds."
-- and "Send it from the KingFish Account".
--
-- WHAT COUNTS AS A LOGIN. The auth server stamps auth.users.last_sign_in_at
-- each time it issues a new session (password, Google, Apple, email link);
-- a token refresh does not touch it. That stamp is the one event every login
-- route shares, so the count is kept by a trigger on it, in the same
-- transaction, and no client can skip or forge it. One sitting can issue
-- several sessions (signup, then the confirmation link, then a second
-- device), so sign-ins less than 30 minutes after the previous one belong to
-- the same login. An account that signed in before this migration starts at
-- one earlier login, so its next login after a 30-minute gap is its second.
--
-- WHO IS SENT THE MESSAGE. Decided once, on the second login, and kept on a
-- receipt (sent, skipped with its reason, or failed with its error). The
-- message promises 25 chips, a month of VIP and 500 Diamonds, so it goes only
-- to a player whose phone verification would actually pay all three:
--   * an active, non-owner Kings Club member, a real person (not a Horse,
--     not anonymous) whose phone is not verified;
--   * the signup bonus not already awarded, and the same signup-bonus rules
--     fn_ca_signup_bonus applies (open signup window, or a KingFish referral;
--     the phone earns it, the email is not a condition; no denied review; no older account on the same
--     device unless the owner approved; no chip dumping);
--   * the welcome package not already paid (src/lib/welcomePackage.js in
--     World Hub: born before the Mint register, or a signup:/seed: register
--     row, or a signup_bonus Diamond row);
--   * no lifetime VIP and no VIP already running past 30 days.
-- A player KingFish already sent the offer by hand is not sent it again.
--
-- HOW IT IS SENT. One plain direct message from KingFish in their existing
-- one-to-one thread (created if absent, exactly as
-- fn_get_or_create_conversation(uuid,uuid) does), and one push_outbox row
-- shaped like every other Messenger push (event new_message), which the
-- existing dispatcher sends under the player's own notification settings.
-- A fault never blocks the sign-in: the send rolls back whole and the receipt
-- records the error.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regclass('auth.users') IS NULL OR to_regclass('public.social_messages') IS NULL
     OR to_regclass('public.push_outbox') IS NULL OR to_regclass('public.clubs') IS NULL
     OR to_regclass('public.sp_signup_welcome_back_awards') IS NULL
     OR to_regclass('public.ca_signup_bonus_reviews') IS NULL
     OR to_regclass('public.ca_mint_ledger') IS NULL
     OR to_regclass('smarter_private.sp_real_humans') IS NULL THEN
    RAISE EXCEPTION 'KINGS_PHONE_OFFER_PREREQUISITE_MISSING';
  END IF;
  IF to_regprocedure('public.fn_ca_signup_bonus_existing_player(uuid)') IS NULL
     OR to_regprocedure('smarter_private.bankroll_challenge_has_chip_dumping(uuid)') IS NULL THEN
    RAISE EXCEPTION 'KINGS_PHONE_OFFER_SIGNUP_RULES_MISSING';
  END IF;
END
$pre$;

-- 1. Login count, one row per account.
CREATE TABLE IF NOT EXISTS smarter_private.player_login_counts (
  user_id          uuid PRIMARY KEY,
  logins           integer NOT NULL CHECK (logins >= 1),
  last_sign_in_at  timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE smarter_private.player_login_counts IS
  'Logins per account, counted from auth.users.last_sign_in_at; sign-ins under 30 minutes apart are one login. Written only by smarter_private.record_player_login. 2026-12-08.';
REVOKE ALL ON smarter_private.player_login_counts FROM PUBLIC, anon, authenticated;

-- 2. The decision, once per account.
CREATE TABLE IF NOT EXISTS smarter_private.kings_phone_offer_deliveries (
  user_id          uuid PRIMARY KEY,
  status           text NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  reason           text,
  login_number     integer NOT NULL,
  sender_user_id   uuid,
  conversation_id  uuid,
  message_id       uuid,
  push_outbox_id   uuid,
  push_status      text,
  last_error       text,
  decided_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (status <> 'sent' OR (message_id IS NOT NULL AND conversation_id IS NOT NULL AND sender_user_id IS NOT NULL)),
  CHECK (status <> 'skipped' OR reason IS NOT NULL),
  CHECK (status <> 'failed' OR last_error IS NOT NULL)
);
COMMENT ON TABLE smarter_private.kings_phone_offer_deliveries IS
  'One receipt per account for the Kings Club phone verification offer sent by KingFish on the second login: sent, skipped (reason) or failed (error). 2026-12-08.';
REVOKE ALL ON smarter_private.kings_phone_offer_deliveries FROM PUBLIC, anon, authenticated;

-- 3. Count one sign-in. Returns the login number when this sign-in starts a
-- new login, NULL when it belongs to the login already counted.
CREATE OR REPLACE FUNCTION smarter_private.record_player_login(
  p_user_id uuid, p_signed_in_at timestamptz, p_previous_sign_in_at timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  c_same_login constant interval := interval '30 minutes';
  v_row record;
  v_try integer := 0;
BEGIN
  IF p_user_id IS NULL OR p_signed_in_at IS NULL THEN
    RETURN NULL;
  END IF;
  LOOP
    v_try := v_try + 1;
    SELECT l.logins, l.last_sign_in_at INTO v_row
      FROM smarter_private.player_login_counts l
     WHERE l.user_id = p_user_id
     FOR UPDATE;
    IF FOUND THEN
      IF p_signed_in_at - v_row.last_sign_in_at >= c_same_login THEN
        UPDATE smarter_private.player_login_counts
           SET logins = v_row.logins + 1, last_sign_in_at = p_signed_in_at, updated_at = clock_timestamp()
         WHERE user_id = p_user_id;
        RETURN v_row.logins + 1;
      END IF;
      UPDATE smarter_private.player_login_counts
         SET last_sign_in_at = GREATEST(v_row.last_sign_in_at, p_signed_in_at), updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN NULL;
    END IF;
    -- First sign-in seen for this account. An earlier sign-in at least 30
    -- minutes before this one (an account older than this count) is its first
    -- login, so this one is its second.
    INSERT INTO smarter_private.player_login_counts (user_id, logins, last_sign_in_at)
    VALUES (p_user_id,
            CASE WHEN p_previous_sign_in_at IS NOT NULL
                      AND p_signed_in_at - p_previous_sign_in_at >= c_same_login
                 THEN 2 ELSE 1 END,
            p_signed_in_at)
    ON CONFLICT (user_id) DO NOTHING
    RETURNING logins INTO v_row;
    IF FOUND THEN
      RETURN v_row.logins;
    END IF;
    IF v_try >= 2 THEN
      -- ON CONFLICT waited for the other inserter, so its row is visible now;
      -- reaching here twice means it rolled back twice. The trigger records it.
      RAISE EXCEPTION 'player_login_count_contended';
    END IF;
  END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.record_player_login(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.record_player_login
DO $probe$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  IF smarter_private.record_player_login(v_id, clock_timestamp(), NULL) IS DISTINCT FROM 1
     OR smarter_private.record_player_login(v_id, clock_timestamp() + interval '5 minutes', NULL) IS NOT NULL
     OR smarter_private.record_player_login(v_id, clock_timestamp() + interval '2 hours', NULL) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'record_player_login probe miscounted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 4. Who may be offered the phone bonus. NULL means eligible; otherwise the
-- reason, as the receipt prints it. Read only.
CREATE OR REPLACE FUNCTION smarter_private.kings_phone_offer_refusal(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  -- The same constants as public.fn_ca_signup_bonus (2026-12-08), pinned to
  -- it by tests/kings-club-phone-offer-on-the-second-login.law.test.ts.
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  -- src/lib/welcomePackage.js MINT_REGISTER_STARTED in World Hub.
  v_mint_register constant timestamptz := '2026-09-03 01:53:41+00';
  v_kingfish uuid;
  v_lifecycle text;
  v_profile record;
  v_auth record;
  v_born timestamptz;
  v_open boolean;
  v_kf boolean;
  v_review text;
BEGIN
  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active')
    INTO v_kingfish, v_lifecycle
    FROM public.clubs c WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_lifecycle = 'retired' THEN
    RETURN 'club_unavailable';
  END IF;
  IF p_user_id IS NULL OR p_user_id = v_kingfish THEN
    RETURN 'not_a_player';
  END IF;

  SELECT p.created_at, p.phone_verified, p.referred_by, p.is_horse,
         p.is_vip, p.vip_tier, p.vip_expires_at
    INTO v_profile
    FROM public.profiles p WHERE p.id = p_user_id;
  IF NOT FOUND OR COALESCE(v_profile.is_horse, false) THEN
    RETURN 'not_a_player';
  END IF;
  SELECT u.created_at, COALESCE(u.is_anonymous, false) AS is_anonymous
    INTO v_auth
    FROM auth.users u WHERE u.id = p_user_id;
  IF NOT FOUND OR v_auth.is_anonymous
     OR NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN
    RETURN 'not_a_player';
  END IF;

  IF v_profile.phone_verified IS TRUE THEN
    RETURN 'phone_already_verified';
  END IF;
  IF EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
              WHERE a.user_id = p_user_id AND a.status = 'awarded') THEN
    RETURN 'bonus_already_received';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    RETURN 'not_a_kings_member';
  END IF;

  -- The 25 chips: the signup-bonus law of fn_ca_signup_bonus.
  v_born := LEAST(v_profile.created_at, v_auth.created_at);
  v_open := v_born >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth.created_at) < v_open_to;
  v_kf := v_profile.referred_by = v_kingfish AND v_born >= v_kf_from;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN 'not_eligible_for_signup_chips';
  END IF;
  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN 'signup_review_denied';
  END IF;
  IF v_review IS DISTINCT FROM 'approved'
     AND public.fn_ca_signup_bonus_existing_player(p_user_id) IS NOT NULL THEN
    RETURN 'existing_player';
  END IF;
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN 'chip_dumping_disqualified';
  END IF;

  -- The 500 Diamonds: the welcome package is paid once.
  IF v_profile.created_at < v_mint_register
     OR EXISTS (SELECT 1 FROM public.ca_mint_ledger m
                 WHERE m.op_id::text IN ('signup:' || p_user_id::text, 'seed:' || p_user_id::text))
     OR EXISTS (SELECT 1 FROM public.diamond_transactions d
                 WHERE d.user_id = p_user_id
                   AND (d.transaction_type = 'signup_bonus' OR d.reference_id = 'signup:' || p_user_id::text)) THEN
    RETURN 'welcome_package_already_paid';
  END IF;

  -- The month of VIP: never shortens a longer card.
  IF v_profile.vip_tier = 'lifetime'
     OR (COALESCE(v_profile.is_vip, false) AND v_profile.vip_expires_at > clock_timestamp() + interval '30 days') THEN
    RETURN 'already_vip';
  END IF;

  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.kings_phone_offer_refusal(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.kings_phone_offer_refusal
-- Runs over a real Kings Club member when there is one, so the membership,
-- signup-bonus, welcome-package and VIP reads all execute. Read only.
DO $probe$
DECLARE v_user uuid;
BEGIN
  SELECT cm.user_id INTO v_user FROM public.club_members cm
   WHERE cm.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.role <> 'owner'
   ORDER BY cm.user_id LIMIT 1;
  PERFORM smarter_private.kings_phone_offer_refusal(COALESCE(v_user, gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. Decide and send, once per account. Raises on a fault so the caller can
-- roll the whole send back and record it.
CREATE OR REPLACE FUNCTION smarter_private.send_kings_phone_offer(p_user_id uuid, p_login_number integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_kings   constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_content constant text :=
    'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. '
    || 'Verify here: https://smarter.poker/hub/verify-phone';
  v_refusal text;
  v_sender uuid;
  v_sender_name text;
  v_conv uuid;
  v_msg uuid;
  v_outbox uuid;
  v_push_status text;
BEGIN
  IF EXISTS (SELECT 1 FROM smarter_private.kings_phone_offer_deliveries d WHERE d.user_id = p_user_id) THEN
    RETURN jsonb_build_object('status', 'already_decided');
  END IF;

  v_refusal := smarter_private.kings_phone_offer_refusal(p_user_id);
  IF v_refusal IS NOT NULL THEN
    INSERT INTO smarter_private.kings_phone_offer_deliveries (user_id, status, reason, login_number)
    VALUES (p_user_id, 'skipped', v_refusal, p_login_number)
    ON CONFLICT (user_id) DO NOTHING;
    RETURN jsonb_build_object('status', 'skipped', 'reason', v_refusal);
  END IF;

  SELECT c.owner_id INTO v_sender FROM public.clubs c WHERE c.id = v_kings;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), NULLIF(btrim(p.alias), ''), 'KingFish')
    INTO v_sender_name FROM public.profiles p WHERE p.id = v_sender;

  -- Their existing plain one-to-one thread, as fn_get_or_create_conversation(uuid,uuid) finds it.
  SELECT c.id INTO v_conv
    FROM public.social_conversations c
    JOIN public.social_conversation_participants p1 ON p1.conversation_id = c.id AND p1.user_id = v_sender
    JOIN public.social_conversation_participants p2 ON p2.conversation_id = c.id AND p2.user_id = p_user_id
   WHERE c.is_group = false
     AND p1.context_entity_id IS NULL AND p2.context_entity_id IS NULL
   ORDER BY c.last_message_at DESC NULLS LAST
   LIMIT 1;

  IF v_conv IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.social_messages m
     WHERE m.conversation_id = v_conv AND m.sender_id = v_sender
       AND NOT COALESCE(m.is_deleted, false)
       AND m.content ILIKE '%verify your phone number%'
  ) THEN
    INSERT INTO smarter_private.kings_phone_offer_deliveries
      (user_id, status, reason, login_number, sender_user_id, conversation_id)
    VALUES (p_user_id, 'skipped', 'already_sent_by_kingfish', p_login_number, v_sender, v_conv)
    ON CONFLICT (user_id) DO NOTHING;
    RETURN jsonb_build_object('status', 'skipped', 'reason', 'already_sent_by_kingfish');
  END IF;

  IF v_conv IS NULL THEN
    INSERT INTO public.social_conversations (is_group) VALUES (false) RETURNING id INTO v_conv;
    INSERT INTO public.social_conversation_participants (conversation_id, user_id)
    VALUES (v_conv, v_sender), (v_conv, p_user_id);
  END IF;

  INSERT INTO public.social_messages (conversation_id, sender_id, content, message_type, media_metadata)
  VALUES (v_conv, v_sender, v_content, 'text',
          jsonb_build_object('kind', 'kings_phone_offer', 'login_number', p_login_number))
  RETURNING id INTO v_msg;

  -- Shaped like World Hub notifyNewMessage, so the push opens this thread.
  INSERT INTO public.push_outbox (recipient_user_id, title, body, url, tag, event, status, related_entity_id)
  VALUES (p_user_id, 'Message from ' || v_sender_name, v_content,
          '/hub/messenger?c=' || v_conv::text, 'msg-' || v_conv::text,
          'new_message', 'pending', v_msg)
  RETURNING id, status INTO v_outbox, v_push_status;

  INSERT INTO smarter_private.kings_phone_offer_deliveries
    (user_id, status, login_number, sender_user_id, conversation_id, message_id, push_outbox_id, push_status)
  VALUES (p_user_id, 'sent', p_login_number, v_sender, v_conv, v_msg, v_outbox, v_push_status);

  RETURN jsonb_build_object('status', 'sent', 'conversation_id', v_conv, 'message_id', v_msg,
                            'push_outbox_id', v_outbox, 'push_status', v_push_status);
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.send_kings_phone_offer(uuid, integer) FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.send_kings_phone_offer
-- An account that does not exist: the refusal path writes its receipt, which
-- the probe then undoes. No player is messaged by installation.
DO $probe$
DECLARE v_result jsonb;
BEGIN
  v_result := smarter_private.send_kings_phone_offer(gen_random_uuid(), 2);
  IF v_result ->> 'status' IS DISTINCT FROM 'skipped' THEN
    RAISE EXCEPTION 'send_kings_phone_offer probe did not refuse an unknown account: %', v_result;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 6. The sign-in itself drives both. A fault never blocks a login.
CREATE OR REPLACE FUNCTION smarter_private.on_auth_sign_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_login integer;
  v_state text;
  v_error text;
BEGIN
  IF NEW.last_sign_in_at IS NULL OR COALESCE(NEW.is_anonymous, false) THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_login := smarter_private.record_player_login(
      NEW.id, NEW.last_sign_in_at,
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.last_sign_in_at END);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'player_login_count_failed for %: %', NEW.id, SQLERRM;
    RETURN NULL;
  END;

  IF v_login = 2 THEN
    BEGIN
      PERFORM smarter_private.send_kings_phone_offer(NEW.id, v_login);
    EXCEPTION WHEN OTHERS THEN
      -- The send rolled back whole: no message without its receipt, no push
      -- without its message. The failure is the decision for this account.
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_error = MESSAGE_TEXT;
      BEGIN
        INSERT INTO smarter_private.kings_phone_offer_deliveries (user_id, status, login_number, last_error)
        VALUES (NEW.id, 'failed', v_login, left(v_state || ': ' || v_error, 1000))
        ON CONFLICT (user_id) DO NOTHING;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'kings_phone_offer_receipt_failed for %: %', NEW.id, SQLERRM;
      END;
      RAISE WARNING 'kings_phone_offer_failed for %: % %', NEW.id, v_state, v_error;
    END;
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.on_auth_sign_in() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_count_player_login_on_sign_in ON auth.users;
CREATE TRIGGER zz_count_player_login_on_sign_in
  AFTER UPDATE OF last_sign_in_at ON auth.users
  FOR EACH ROW
  WHEN (NEW.last_sign_in_at IS DISTINCT FROM OLD.last_sign_in_at)
  EXECUTE FUNCTION smarter_private.on_auth_sign_in();

DROP TRIGGER IF EXISTS zz_count_player_login_on_signup ON auth.users;
CREATE TRIGGER zz_count_player_login_on_signup
  AFTER INSERT ON auth.users
  FOR EACH ROW
  WHEN (NEW.last_sign_in_at IS NOT NULL)
  EXECUTE FUNCTION smarter_private.on_auth_sign_in();

-- 7. Postconditions.
DO $verify$
BEGIN
  IF (SELECT count(*) FROM pg_trigger t
       WHERE t.tgrelid = 'auth.users'::regclass AND NOT t.tgisinternal AND t.tgenabled = 'O'
         AND t.tgname IN ('zz_count_player_login_on_sign_in', 'zz_count_player_login_on_signup')) <> 2 THEN
    RAISE EXCEPTION 'KINGS_PHONE_OFFER_TRIGGERS_NOT_INSTALLED';
  END IF;
  IF has_function_privilege('authenticated', 'smarter_private.send_kings_phone_offer(uuid,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.send_kings_phone_offer(uuid,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'KINGS_PHONE_OFFER_SEND_EXPOSED_TO_CLIENTS';
  END IF;
END
$verify$;

COMMIT;
