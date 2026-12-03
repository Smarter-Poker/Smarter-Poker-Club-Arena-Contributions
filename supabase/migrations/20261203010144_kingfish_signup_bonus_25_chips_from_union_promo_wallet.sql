-- 20261203010144_kingfish_signup_bonus_25_chips_from_union_promo_wallet.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- HARD LAW (Dan, 2026-12-02 18:55 and 18:56 America/Chicago):
--   "anytime a player signs up under kingfish every new player gets 25 chips
--    when they sign up under kingfish automatically, and its paid for out of
--    the union promo wallet. make this a new hard law, and fully implement it
--    for players who sign up under me only."
--   "they have to verify there phone number and email to qualify."
--
-- WHAT THIS CHANGES, AND WHY:
--   1. public.fn_ca_kingfish_signup_bonus(uuid): the one door that pays the
--      law. A player qualifies when ALL of these are read from rows:
--        * the account was created at or after the order
--          (2026-12-03 00:55:00+00), so it is a NEW player;
--        * profiles.referred_by is the KINGS CLUB owner (KingFish), which is
--          what "signed up under KingFish" is on this platform: it is written
--          only by a fresh-signup invite claim or a signup referral, and is
--          cleared again by the same-phone block;
--        * the phone is verified (profiles.phone_verified);
--        * the email is verified (profiles.email_verified, a trust column a
--          browser cannot write, or an identity provider that verified it);
--        * the player is an active member of KINGS CLUB, where the chips land.
--      It pays exactly 25 chips from the Midway Union promo wallet through the
--      sanctioned public.fn_promo_disburse, once per player for life:
--        * public.sp_signup_welcome_back_awards stays the ONE lifetime guard
--          for signup chips (tests/the-welcome-back-promo-has-one-guard), so a
--          player paid by the promotional campaign door is never paid here and
--          the reverse;
--        * fn_ca_signup_promo_claim_identity keeps one credit per verified
--          phone and per known device;
--        * its op id is md5('kingfish-signup-bonus:' || user)::uuid. It is NOT
--          the campaign's 'signup-welcome-back:' id on purpose: that id is
--          refused by zz_welcome_back_never_funded_guard once a player has
--          received any chips, and this law pays EVERY new KingFish signup,
--          including one his agent or owner already sent chips to.
--      A busy cashier lane (fn_promo_disburse raises 55P03) is retried inside
--      this same transaction; nothing scheduled repairs a payment afterwards
--      (CLAUDE.md 10.12). A refusal after eligibility is written to the
--      receipt row as 'failed' with its reason.
--   2. AUTOMATIC: the door is asked at each event that can complete the
--      qualification, by the event itself:
--        * phone verified: AFTER INSERT on ca_signup_promo_verified_phones;
--        * joined the club: AFTER INSERT OR UPDATE OF status on
--          club_invite_attributions when the status is 'joined';
--        * email verified: the World Hub verification route calls the door
--          with its service identity straight after it stamps the profile.
--      The join runs as the signed-in player, and fn_promo_disburse takes only
--      the service identity or the union owner. So the trigger function, which
--      no client can call (it RETURNS trigger), establishes service authority
--      for this one fixed call and restores the caller's claims, the same
--      shape as smarter_private.fn_engine_lightning_lane. A failure inside it
--      can never undo a phone verification or a club join.
--   The two tables that take the triggers are small and quiet (one row per
--   verified phone, one per invite); nothing here locks clubs, tables,
--   hand_history, profiles or club_members.
--
-- @live-proof: to_regprocedure('public.fn_ca_kingfish_signup_bonus(uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_ca_kingfish_signup_bonus(uuid)'::regprocedure, 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_kingfish_signup_bonus(uuid)'::regprocedure, 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_kingfish_signup_bonus(uuid)'::regprocedure, 'EXECUTE') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_kingfish_signup_bonus_on_phone_verified' AND tgrelid = 'public.ca_signup_promo_verified_phones'::regclass) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_kingfish_signup_bonus_on_club_join' AND tgrelid = 'public.club_invite_attributions'::regclass)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- Registered before CREATE FUNCTION: the door delegates every chip movement to
-- the sanctioned public.fn_promo_disburse and writes only its receipt row.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES (
  'fn_ca_kingfish_signup_bonus',
  'system',
  'Service-role-only KingFish signup bonus door (20261203010144, Dan 2026-12-02): pays exactly 25 chips once per new player who signed up under KingFish with verified phone and email, from the Midway Union promo wallet into KINGS CLUB through sanctioned public.fn_promo_disburse, guarded by sp_signup_welcome_back_awards and fn_ca_signup_promo_claim_identity.'
)
ON CONFLICT (proname) DO UPDATE
  SET status = EXCLUDED.status,
      notes = EXCLUDED.notes;

CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- KINGFISH_SIGNUP_BONUS_LAW_20261202
  v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_law_from constant timestamptz := '2026-12-03 00:55:00+00';
  v_amount   constant numeric := 25;
  v_kingfish uuid;
  v_club_name text;
  v_lifecycle text;
  v_profile  record;
  v_human    record;
  v_email    text;
  v_email_ok boolean;
  v_op       uuid;
  v_identity jsonb;
  v_payment  jsonb;
  v_err      text;
  v_state    text;
  v_try      integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_kingfish_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, c.name, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active')
    INTO v_kingfish, v_club_name, v_lifecycle
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  -- The cheap exits come first: this is asked on every phone verification and
  -- every invite join, and almost none of them are KingFish signups.
  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;
  IF v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_signed_up_under_kingfish', 'amount', 0);
  END IF;
  IF v_profile.created_at IS NULL OR v_profile.created_at < v_law_from THEN
    RETURN jsonb_build_object('success', false, 'status', 'signed_up_before_the_law', 'amount', 0);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- Email: the profile trust column the verification route stamps, or an
  -- identity provider that verified the address itself (app metadata is not
  -- player-writable). A password signup's email_confirmed_at proves nothing
  -- here: email confirmation at signup has been off since 2026-10-22.
  SELECT u.email,
         (v_profile.email_verified IS TRUE)
         OR (u.email_confirmed_at IS NOT NULL
             AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))
    INTO v_email, v_email_ok
    FROM auth.users u
   WHERE u.id = p_user_id;
  IF v_email_ok IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'email_not_verified', 'amount', 0);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Serialize with every signup-chip and membership operation for this player.
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- The one lifetime guard for signup chips, shared with the campaign door.
  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  -- A real human account (no horses, anonymous, disposable or internal test accounts).
  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  -- The chips land in the player's KINGS CLUB wallet, so the player has joined.
  -- The join itself asks this door again.
  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = v_kings
       AND cm.user_id = p_user_id
       AND cm.role <> 'owner'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
  END IF;

  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  -- Identity claim and payment in one subtransaction, so a refused payment
  -- releases the identity. A busy cashier lane is retried here, in this
  -- transaction, and nowhere else.
  LOOP
    v_try := v_try + 1;
    BEGIN
      v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
      IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
        RETURN jsonb_build_object(
          'success', false,
          'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
          'error', COALESCE(v_identity ->> 'error', 'Signup Bonus Identity Refused'),
          'amount', 0
        );
      END IF;

      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('KingFish Signup Bonus - 25 free chips from the Midway Union in %s', COALESCE(v_club_name, 'KINGS CLUB')),
        v_kings, v_op
      );
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Bonus Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    INSERT INTO public.sp_signup_welcome_back_awards AS a
      (user_id, signed_up_at, status, amount, union_id, club_id, op_id, email, phone, last_error, failed_at)
    VALUES
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_kings, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'kingfish signup bonus: ' || v_err, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'failed',
          last_error = EXCLUDED.last_error,
          failed_at = EXCLUDED.failed_at,
          updated_at = clock_timestamp()
      WHERE a.status <> 'awarded';
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END IF;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_kings, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, NULLIF(btrim(v_profile.phone), ''), NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'KINGS CLUB')),
      format('Your 25 free signup chips from the Midway Union are ready in %s. Sit down and play your first hand.', COALESCE(v_club_name, 'KINGS CLUB')),
      '/hub/club-arena/?welcome=chips',
      jsonb_build_object('amount', v_amount, 'club_id', v_kings, 'club', v_club_name, 'op_id', v_op, 'promotion', 'kingfish_signup_bonus')
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_kings,
    'club', COALESCE(v_club_name, 'KINGS CLUB'),
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

-- @probe-for: public.fn_ca_kingfish_signup_bonus
DO $probe$
DECLARE
  v_recent uuid;
  v_answer jsonb;
BEGIN
  -- An account that does not exist is refused by name. On a schema-only
  -- rehearsal copy there is no KINGS CLUB row either, and that refusal comes first.
  v_answer := public.fn_ca_kingfish_signup_bonus(gen_random_uuid());
  IF v_answer ->> 'status' NOT IN ('invalid_user', 'club_unavailable')
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'kingfish signup bonus probe: unknown account answered %', v_answer;
  END IF;
  -- A KingFish signup from before the order is read and never paid.
  SELECT p.id INTO v_recent
    FROM public.profiles p
    JOIN public.clubs c ON c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND c.owner_id = p.referred_by
   WHERE p.created_at < '2026-12-03 00:55:00+00'
   ORDER BY p.created_at DESC
   LIMIT 1;
  IF v_recent IS NOT NULL THEN
    v_answer := public.fn_ca_kingfish_signup_bonus(v_recent);
    IF v_answer ->> 'status' IS DISTINCT FROM 'signed_up_before_the_law' THEN
      RAISE EXCEPTION 'kingfish signup bonus probe: earlier signup answered %', v_answer;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) TO service_role;

COMMENT ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) IS
  'HARD LAW (Dan 2026-12-02): every new player who signs up under KingFish and verifies phone and email gets exactly 25 chips once, paid from the Midway Union promo wallet into KINGS CLUB. Service role only; asked automatically on phone verification, club join and email verification.';

-- The event asks the door. No client can call a trigger function, so this is
-- the one place that establishes service authority for the fixed call above.
CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings  constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
BEGIN
  -- One function serves both tables, and only the invite row has a status,
  -- so the row is read as JSON instead of by a field the other table lacks.
  IF TG_TABLE_NAME = 'club_invite_attributions'
     AND (to_jsonb(NEW) ->> 'status') IS DISTINCT FROM 'joined' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
      JOIN public.clubs c ON c.id = v_kings AND c.owner_id = p.referred_by
     WHERE p.id = NEW.user_id
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_kingfish_signup_bonus(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    -- Paying a bonus must never be able to undo a phone verification or a join.
    RAISE WARNING 'fn_ca_kingfish_signup_bonus(%) failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus_on_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_kingfish_signup_bonus_on_phone_verified ON public.ca_signup_promo_verified_phones;
CREATE TRIGGER zz_kingfish_signup_bonus_on_phone_verified
  AFTER INSERT ON public.ca_signup_promo_verified_phones
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event();

DROP TRIGGER IF EXISTS zz_kingfish_signup_bonus_on_club_join ON public.club_invite_attributions;
CREATE TRIGGER zz_kingfish_signup_bonus_on_club_join
  AFTER INSERT OR UPDATE OF status ON public.club_invite_attributions
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event();

COMMIT;
