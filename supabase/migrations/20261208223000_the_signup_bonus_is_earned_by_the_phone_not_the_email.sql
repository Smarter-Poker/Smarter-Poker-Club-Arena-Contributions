-- @live-proof: Read on production 2026-12-08: md5(prosrc) of public.fn_ca_signup_bonus(uuid) = 840fc3c13eb5412c0bfe92145f41a5b0 and of public.fn_bankroll_challenge_board() = 47473a03b499ac84f7febf894ebffee8. The door refuses a KingFish signup outside the open window with 'email_not_verified' until the email is verified; MaxxHTX (KingFish signup 2026-12-03 04:53 UTC, phone verified) holds no award for that reason.
--
-- 2026-12-08 THE SIGNUP BONUS IS EARNED BY THE PHONE, NOT THE EMAIL.
--
-- Owner ruling (Dan, 2026-12-08 16:31 Chicago): "they get the chips and
-- diamonds and vip for verifying there phone, not the email." This replaces
-- the 2026-12-02 condition "verify there phone number and email to qualify"
-- for the KingFish law. The 30-day VIP card and the 500 Diamond welcome
-- package were already paid on phone verification alone (World Hub
-- /api/sms/verify-otp); the 25 chips now follow the same rule.
--
-- 1. public.fn_ca_signup_bonus: production's exact body (preimage checked)
--    without the email gate. Every other rule is unchanged: the open window
--    or a KingFish signup, a verified phone, a real person, new players only,
--    the owner review, chip dumping, club membership, once per person.
-- 2. public.fn_bankroll_challenge_board: the owner's board no longer shows
--    'email_not_verified', and counts a signup as verified on the phone.
-- 3. Players the email gate alone held back are asked through the same door,
--    once, by its own idempotent op id. Nobody is paid twice.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure))
       NOT IN ('840fc3c13eb5412c0bfe92145f41a5b0', '47b1ab55467ed1a6dfdce1c328d8aae5') THEN
    RAISE EXCEPTION 'PHONE_NOT_EMAIL_SIGNUP_BONUS_PREIMAGE_CHANGED';
  END IF;
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_bankroll_challenge_board()'::regprocedure))
       NOT IN ('47473a03b499ac84f7febf894ebffee8', 'd579f978e1335d71dbdd1fde29cf1d8a') THEN
    RAISE EXCEPTION 'PHONE_NOT_EMAIL_BOARD_PREIMAGE_CHANGED';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  -- NEW_PLAYERS_ONLY_20261203
  -- OWNER_REVIEW_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- PHONE_NOT_EMAIL_20261208: verifying the phone earns the 25 chips; the email is not a condition.
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_amount    constant numeric := 25;
  v_kingfish uuid;
  v_kings_lifecycle text;
  v_kings_approval boolean;
  v_profile record;
  v_open boolean;
  v_kf boolean;
  v_human record;
  v_email text;
  v_club uuid;
  v_club_name text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_prev_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_existing text;
  v_review text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active'), COALESCE(c.requires_approval, false)
    INTO v_kingfish, v_kings_lifecycle, v_kings_approval
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_kings_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL
    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- The email is kept on the award record only; it is not a condition.
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Players caught dumping or receiving dumped chips are not eligible for the promo.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF v_review IS DISTINCT FROM 'approved' THEN
    v_existing := public.fn_ca_signup_bonus_existing_player(p_user_id);
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'reason', v_existing, 'amount', 0);
    END IF;
  END IF;

  SELECT a.club_id INTO v_club
    FROM public.club_invite_attributions a
    JOIN public.union_clubs uc ON uc.club_id = a.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
   WHERE a.user_id = p_user_id AND a.status = 'joined'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   ORDER BY a.joined_at DESC NULLS LAST
   LIMIT 1;
  IF v_club IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;

  IF v_club IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_user_id AND a.status IN ('signed_up', 'verified')) THEN
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
      INTO v_member
      FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
     FOR UPDATE;
    IF NOT FOUND THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        INSERT INTO public.club_members
          (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
        VALUES
          (v_kings, p_user_id, 'player',
           CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
           'bronze', 0, 'cold', 0, COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish))
        ON CONFLICT (club_id, user_id) DO NOTHING;
        IF FOUND THEN
          PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
            smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
        END IF;
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    ELSIF v_member.lifecycle_status = 'departed' THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        UPDATE public.club_members cm
           SET membership_lifecycle_status = 'active',
               status = CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
               is_active = true, departed_at = NULL, departed_by = NULL, departure_reason = NULL,
               updated_at = clock_timestamp()
         WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
           AND cm.membership_lifecycle_status = 'departed';
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
         AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved')
         AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
    END IF;
    v_club := v_kings;
  END IF;

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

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
        format('Signup Bonus - 25 free chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_op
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
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_club, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'signup bonus: ' || v_err, clock_timestamp())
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
     v_union, v_club, v_op,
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

  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
    v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount
      AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                     WHERE cm.club_id = v_club AND cm.user_id = p_user_id), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM public.chip_ledger l
         WHERE l.to_entity_id = p_user_id
           AND l.to_type IN ('player_wallet', 'promo_wallet')
           AND l.amount > 0
           AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> v_op::text
           AND NOT (l.to_type = 'player_wallet'
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(), 45,
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name, 'op_id', v_op,
                         'promotion', CASE WHEN v_open THEN 'open_signup_bonus' ELSE 'kingfish_signup_bonus' END)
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
    'club_id', v_club,
    'club', v_club_name,
    'law', CASE WHEN v_open THEN 'open_signup' ELSE 'kingfish' END,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.fn_ca_signup_bonus(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_board()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_law_from constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_kingfish uuid;
  v_signups jsonb;
  v_entries jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid = v_kingfish
    OR EXISTS (SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = v_kings AND cm.user_id = v_uid
                  AND cm.role IN ('owner', 'co_owner', 'admin')
                  AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  WITH s AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username, p.created_at,
           (p.created_at >= v_open_from AND p.created_at < v_open_to) AS open_window,
           COALESCE(NULLIF(btrim(r.alias), ''), r.username) AS signed_up_under,
           COALESCE(ac.name, mc.name) AS signup_club,
           COALESCE(p.phone_verified, false) AS phone_verified,
           (COALESCE(p.email_verified, false)
            OR (u.email_confirmed_at IS NOT NULL AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))) AS email_verified,
           (m.club_id IS NOT NULL) AS member,
           (at.status IN ('signed_up', 'verified')) AS invite_pending,
           EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p.id) AS real_human,
           a.status AS award_status, a.amount AS award_amount, a.awarded_at, a.last_error,
           pc.name AS paid_club,
           a.op_id = md5('kingfish-signup-bonus:' || p.id::text)::uuid AS signup_award
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      LEFT JOIN public.profiles r ON r.id = p.referred_by
      LEFT JOIN LATERAL (
        SELECT x.club_id, x.status FROM public.club_invite_attributions x
         WHERE x.user_id = p.id ORDER BY COALESCE(x.joined_at, x.verified_at, x.claimed_at, x.first_clicked_at) DESC NULLS LAST LIMIT 1) at ON true
      LEFT JOIN public.clubs ac ON ac.id = at.club_id
      LEFT JOIN LATERAL (
        SELECT cm.club_id FROM public.club_members cm
          JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
         WHERE cm.user_id = p.id AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
           AND COALESCE(cm.status, 'active') IN ('active', 'approved')
           AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
         ORDER BY cm.joined_at DESC NULLS LAST LIMIT 1) m ON true
      LEFT JOIN public.clubs mc ON mc.id = m.club_id
      LEFT JOIN public.sp_signup_welcome_back_awards a ON a.user_id = p.id
      LEFT JOIN public.clubs pc ON pc.id = a.club_id
     WHERE (p.created_at >= v_open_from AND p.created_at < v_open_to)
        OR (p.referred_by = v_kingfish AND p.created_at >= v_law_from)
     ORDER BY p.created_at DESC
     LIMIT 500
  ),
  t AS (
    SELECT s.*,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_existing_player(s.id) END AS existing_reason,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_same_network(s.id) END AS same_network,
           CASE WHEN s.award_status IS DISTINCT FROM 'awarded'
                THEN smarter_private.bankroll_challenge_has_chip_dumping(s.id) ELSE false END AS chip_dumping,
           rv.decision AS review_decision, rv.decided_at AS review_decided_at
      FROM s
      LEFT JOIN public.ca_signup_bonus_reviews rv ON rv.user_id = s.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', s.id, 'username', s.username, 'signed_up_at', s.created_at,
           'law', CASE WHEN s.open_window THEN 'open_signup' ELSE 'kingfish' END,
           'signed_up_under', s.signed_up_under,
           'club', COALESCE(s.paid_club, s.signup_club),
           'phone_verified', s.phone_verified, 'email_verified', s.email_verified,
           'member', s.member,
           'existing_reason', s.existing_reason,
           'same_network', COALESCE(s.same_network, false),
           'review', CASE WHEN s.review_decision IS NOT NULL
                          THEN jsonb_build_object('decision', s.review_decision, 'decided_at', s.review_decided_at) END,
           'bonus', CASE
             WHEN s.award_status = 'awarded' AND s.signup_award THEN 'paid'
             WHEN s.award_status = 'awarded' THEN 'paid_by_signup_campaign'
             WHEN COALESCE(s.chip_dumping, false) THEN 'chip_dumping_disqualified'
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.real_human THEN 'ineligible_account'
             WHEN s.review_decision = 'denied' THEN 'review_denied'
             WHEN s.existing_reason IS NOT NULL AND s.review_decision IS DISTINCT FROM 'approved' THEN 'existing_player'
             WHEN NOT s.member AND COALESCE(s.invite_pending, false) THEN 'waiting_for_club_join'
             WHEN NOT s.member AND NOT s.open_window THEN 'not_a_member_yet'
             WHEN s.award_status = 'failed' THEN 'refused'
             WHEN s.review_decision = 'approved' THEN 'approved_by_owner'
             ELSE 'waiting' END,
           'bonus_amount', CASE WHEN s.award_status = 'awarded' THEN s.award_amount END,
           'bonus_paid_at', CASE WHEN s.award_status = 'awarded' THEN s.awarded_at END,
           'bonus_error', CASE WHEN s.award_status = 'failed' THEN left(s.last_error, 160) END)
         ORDER BY s.created_at DESC), '[]'::jsonb)
    INTO v_signups
    FROM t s;

  WITH e AS (
    SELECT e.*, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username,
           (SELECT c.name FROM public.clubs c WHERE c.id = e.club_id) AS club_name,
           (SELECT COALESCE(cm.chip_balance, 0) FROM public.club_members cm
             WHERE cm.club_id = e.club_id AND cm.user_id = e.user_id) AS wallet,
           (SELECT COALESCE(sum(ts.stack), 0) FROM public.table_seats ts
             WHERE ts.user_id = e.user_id AND ts.left_at IS NULL) AS on_table
      FROM public.ca_bankroll_challenge_entries e
      LEFT JOIN public.profiles p ON p.id = e.user_id
     ORDER BY e.started_at DESC
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name,
           'started_at', e.started_at,
           'expires_at', e.started_at + interval '45 days',
           'time_limit_days', COALESCE(e.time_limit_days, 45),
           'status', e.status, 'ended_reason', e.ended_reason, 'ended_detail', e.ended_detail,
           'ended_at', e.ended_at, 'completed_at', e.completed_at,
           'bonus_transaction_id', e.bonus_transaction_id, 'last_error', e.last_error,
           'wallet_balance', round(COALESCE(e.wallet, 0), 2),
           'on_table', round(COALESCE(e.on_table, 0), 2),
           'peak_balance', round(e.peak_balance, 2),
           'progress_pct', LEAST(100, round(100 * COALESCE(e.wallet, 0) / NULLIF(e.target_amount, 0), 1)))
         ORDER BY e.started_at DESC), '[]'::jsonb)
    INTO v_entries
    FROM e;

  SELECT jsonb_build_object(
    'signups', (SELECT count(*) FROM jsonb_array_elements(v_signups)),
    'verified', (SELECT count(*) FROM jsonb_array_elements(v_signups) x
                  WHERE (x ->> 'phone_verified')::boolean),
    'paid', (SELECT count(*) FROM jsonb_array_elements(v_signups) x WHERE x ->> 'bonus' = 'paid'),
    'active', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'active'),
    'completed', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'completed'),
    'ended', (SELECT COALESCE(jsonb_object_agg(r, n), '{}'::jsonb)
                FROM (SELECT ended_reason r, count(*) n FROM public.ca_bankroll_challenge_entries
                       WHERE status = 'ended' GROUP BY 1) q),
    'signup_bonus_chips_paid', (SELECT COALESCE(sum(a.amount), 0) FROM public.sp_signup_welcome_back_awards a
                                 WHERE a.status = 'awarded'
                                   AND a.op_id = md5('kingfish-signup-bonus:' || a.user_id::text)::uuid),
    'challenge_bonus_chips_paid', (SELECT COALESCE(sum(bonus_amount), 0) FROM public.ca_bankroll_challenge_entries
                                    WHERE bonus_transaction_id IS NOT NULL),
    'union_promo_wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union)
  ) INTO v_totals;

  RETURN jsonb_build_object('allowed', true, 'read_at', clock_timestamp(),
    'can_review', (v_uid = v_kingfish
                   OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)),
    'totals', v_totals, 'signups', v_signups, 'entries', v_entries);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_board() TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_board
DO $probe$
BEGIN
  PERFORM public.fn_bankroll_challenge_board();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. The players the email gate alone held back: a KingFish signup outside the
-- open window, phone verified, never awarded. The door decides each one.
DO $owed$
DECLARE
  v_kingfish uuid;
  r record;
  v_result jsonb;
BEGIN
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  FOR r IN
    SELECT p.id FROM public.profiles p
     WHERE p.referred_by = v_kingfish AND p.id <> v_kingfish
       AND p.created_at >= '2026-12-03 00:55:00+00'
       AND NOT (p.created_at >= '2026-12-03 05:30:00+00' AND p.created_at < '2027-01-02 05:30:00+00')
       AND p.phone_verified IS TRUE
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
                        WHERE a.user_id = p.id AND a.status = 'awarded')
     ORDER BY p.created_at
     LIMIT 50
  LOOP
    v_result := public.fn_ca_signup_bonus(r.id);
    RAISE NOTICE 'phone-not-email signup bonus for %: %', r.id, v_result;
  END LOOP;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claims', '', true);
END
$owed$;

DO $verify$
BEGIN
  IF position('email_not_verified' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
     OR position('email_not_verified' IN pg_get_functiondef('public.fn_bankroll_challenge_board()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'PHONE_NOT_EMAIL_GATE_STILL_INSTALLED';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'PHONE_NOT_EMAIL_DOOR_EXPOSED_TO_CLIENTS';
  END IF;
END
$verify$;

COMMIT;
