-- 20261203223337_owner_reviews_a_refused_signup.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE OWNER REVIEWS A REFUSED SIGNUP (Dan, 2026-12-03 16:23 America/Chicago):
--   "FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD,
--    FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND
--    TESTED BEFORE CLAIMING SUCCESS."
-- Two of "these", left open by 20261203201340 (new players only):
--   (a) two real people who share one phone or tablet: the newer account is
--       refused as an existing player and nobody could put that right;
--   (b) an existing player on a fresh browser with another phone number looks
--       new, and nothing told the owner.
--
-- WHAT THIS CHANGES:
--   * public.ca_signup_bonus_reviews: one row per player the owner has ruled
--     on ('approved' or 'denied'), who ruled, when, and the reason the signup
--     was held at that moment. Service role only.
--   * public.fn_bankroll_challenge_review(uuid, text, text): the KINGS CLUB
--     owner or the Midway Union owner (nobody else: an approval leads to a
--     chip payment) rules on a signup that is held as an existing player. It
--     never rules on an account older than the law it claims under. Approved
--     asks the signup door at once and returns the door's own answer.
--   * public.fn_ca_signup_bonus and public.fn_sp_grant_promo_signup_chips:
--     an approved review skips the existing-player check and nothing else; a
--     denied review is refused by name ('review_denied'). The account-age law
--     is applied before the review is read and no review reaches it.
--   * public.fn_ca_signup_bonus_same_network(uuid): read only. True when the
--     account was seen on a network address an older account used in the 30
--     days before it was created. A FLAG ONLY: measured on production
--     2026-12-03, it names 7 of the 47 real signups since November 20 (6 of
--     them with no device match) and one address carries 13 accounts (mobile
--     carriers share addresses), so it refuses nobody and holds nothing.
--   * public.fn_bankroll_challenge_board: each signup now carries
--     existing_reason, same_network and review; the answer carries can_review
--     for the caller; states 'review_denied' and 'approved_by_owner'. Still
--     read only.
-- One small new table and function bodies: no hot table is locked, nothing is
-- on the hand path, nothing is scheduled.
--
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=af703c4ee24ead6ae88d76dded2e7dea
-- @replaces-md5: public.fn_bankroll_challenge_board()=ec5f9c5d3072caefc0a84a9f347a8a34
-- @replaces-md5: public.fn_sp_grant_promo_signup_chips(uuid,text)=db078967db53d258a1922bb7dde45aca
-- @live-proof: to_regclass('public.ca_signup_bonus_reviews') IS NOT NULL AND NOT has_table_privilege('authenticated', 'public.ca_signup_bonus_reviews', 'SELECT') AND to_regprocedure('public.fn_bankroll_challenge_review(uuid,text,text)') IS NOT NULL AND has_function_privilege('authenticated', 'public.fn_bankroll_challenge_review(uuid,text,text)'::regprocedure, 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_bankroll_challenge_review(uuid,text,text)'::regprocedure, 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus_same_network(uuid)'::regprocedure, 'EXECUTE') AND position('OWNER_REVIEW_20261203' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('OWNER_REVIEW_20261203' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) > 0 AND position('OWNER_REVIEW_20261203' IN pg_get_functiondef('public.fn_bankroll_challenge_board()'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)'::regprocedure, 'EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ca_signup_bonus_reviews (
  user_id          uuid PRIMARY KEY,
  decision         text NOT NULL CHECK (decision IN ('approved', 'denied')),
  reason_at_review text,
  decided_by       uuid NOT NULL,
  decided_at       timestamptz NOT NULL DEFAULT now(),
  note             text
);

COMMENT ON TABLE public.ca_signup_bonus_reviews IS
  'Owner rulings on signups the signup bonus holds as an existing player (20261203, Dan 16:23). Written only by fn_bankroll_challenge_review.';

ALTER TABLE public.ca_signup_bonus_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_signup_bonus_reviews FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.ca_signup_bonus_reviews TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_same_network(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- OWNER_REVIEW_20261203. Read only, and a flag only: it refuses nobody.
  v_created timestamptz;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;
  SELECT LEAST(p.created_at, COALESCE(u.created_at, p.created_at))
    INTO v_created
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.anti_cheat_device_sightings mine
      JOIN public.anti_cheat_device_sightings other
        ON other.ip = mine.ip AND other.user_id <> mine.user_id
      JOIN public.profiles o ON o.id = other.user_id
      JOIN auth.users ou ON ou.id = o.id
     WHERE mine.user_id = p_user_id
       AND COALESCE(mine.ip, '') <> ''
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND LEAST(o.created_at, ou.created_at) < v_created
       AND other.first_seen < v_created
       AND other.last_seen >= v_created - interval '30 days'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_same_network(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus_same_network(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus_same_network
DO $probe$
BEGIN
  IF public.fn_ca_signup_bonus_same_network(gen_random_uuid()) IS DISTINCT FROM false
     OR public.fn_ca_signup_bonus_same_network(NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'same network probe: an unknown account was flagged';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_review(
  p_user_id uuid,
  p_decision text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- OWNER_REVIEW_20261203
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_kingfish uuid;
  v_profile record;
  v_auth_created timestamptz;
  v_open boolean;
  v_kf boolean;
  v_reason text;
  v_prev text;
  v_door jsonb;
BEGIN
  -- Only the KINGS CLUB owner and the Midway Union owner rule: an approval
  -- leads to a chip payment, so co-owners and admins read the board and no more.
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid IS NOT DISTINCT FROM v_kingfish
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
  END IF;

  IF p_user_id IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approved', 'denied') THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen');
  END IF;

  SELECT p.id, p.created_at, p.referred_by INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  -- THE ACCOUNT-AGE LAW IS NEVER REVIEWED. The same test the door applies, on
  -- the profile stamp and the auth.users stamp: an account older than the law
  -- it claims under cannot be ruled on at all.
  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL
    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'status', 'outside_the_law');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('signup-bonus-review:' || p_user_id::text, 0));

  IF EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
              WHERE a.user_id = p_user_id AND a.status = 'awarded') THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_paid');
  END IF;

  -- Only a signup the existing-player check holds, or one already ruled on.
  v_reason := public.fn_ca_signup_bonus_existing_player(p_user_id);
  SELECT r.decision INTO v_prev FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_reason IS NULL AND v_prev IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_held');
  END IF;

  INSERT INTO public.ca_signup_bonus_reviews AS r
    (user_id, decision, reason_at_review, decided_by, decided_at, note)
  VALUES
    (p_user_id, p_decision, v_reason, v_uid, clock_timestamp(), NULLIF(left(btrim(COALESCE(p_note, '')), 500), ''))
  ON CONFLICT (user_id) DO UPDATE
    SET decision = EXCLUDED.decision,
        reason_at_review = COALESCE(EXCLUDED.reason_at_review, r.reason_at_review),
        decided_by = EXCLUDED.decided_by,
        decided_at = EXCLUDED.decided_at,
        note = EXCLUDED.note;

  IF p_decision = 'denied' THEN
    RETURN jsonb_build_object('success', true, 'status', 'denied', 'reason', v_reason);
  END IF;

  -- Approved: ask the door now, the way the phone-verified trigger asks it.
  -- The door still applies every other rule (phone, real account, one award,
  -- one claim per phone and device, club) and its answer is returned as is.
  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_door := public.fn_ca_signup_bonus(p_user_id);
  EXCEPTION WHEN OTHERS THEN
    v_door := jsonb_build_object('success', false, 'status', 'door_failed', 'error', left(SQLERRM, 200));
  END;
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);

  RETURN jsonb_build_object('success', true, 'status', 'approved', 'reason', v_reason, 'door', v_door);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_review(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_review(uuid, text, text) TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_review
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  -- A caller with no identity rules on nothing.
  v_answer := public.fn_bankroll_challenge_review(gen_random_uuid(), 'approved', NULL);
  IF v_answer ->> 'status' IS DISTINCT FROM 'not_allowed'
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'owner review probe: a caller with no identity answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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
  v_email_ok boolean;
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

  -- The cheap exits come first: this is asked on every phone verification,
  -- invite join and union club join.
  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;
  -- NEW PLAYERS ONLY (Dan, 2026-12-03 14:02 America/Chicago). The age of an
  -- account is read from auth.users as well, which no player can write: a
  -- player may update profiles.created_at on their own row, so an account
  -- that predates the law could otherwise date itself into it. Both stamps
  -- must sit inside the law, and an account with no auth row is not new.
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

  -- Email: required by the KingFish law only, outside the open window. The
  -- profile trust column the verification route stamps, or an identity
  -- provider that verified the address itself. A password signup's
  -- email_confirmed_at proves nothing: confirmation at signup is off.
  SELECT u.email,
         (v_profile.email_verified IS TRUE)
         OR (u.email_confirmed_at IS NOT NULL
             AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))
    INTO v_email, v_email_ok
    FROM auth.users u
   WHERE u.id = p_user_id;
  IF NOT v_open AND v_email_ok IS DISTINCT FROM true THEN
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

  -- NEW PLAYERS ONLY: a new account opened by someone who already has an
  -- older account (the same phone number, or a device an older account has
  -- used) is an existing player. Refused before any membership or chip write.
  -- OWNER REVIEW (Dan, 2026-12-03 16:23): the owner may rule on a signup this
  -- check refuses. Approved skips this one check and nothing else: the
  -- account-age law above was already applied and no review reaches it.
  -- Denied is refused by name.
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

  -- Where the chips land: the Midway Union club of the joined invite, else the
  -- latest active union membership.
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
      -- The invited club's join asks again and pays there.
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    -- No club and no invite: join KINGS CLUB the way the campaign door does.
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
           'bronze', 0, 'cold', 0, v_kingfish)
        ON CONFLICT (club_id, user_id) DO NOTHING;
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

  -- The 25 chips just paid start the player's 25 To 1K Bankroll Challenge in
  -- the club they landed in. Once per player.
  -- The challenge starts from the 25 alone: chips already in the wallet,
  -- promo chips, or any earlier non-organic inflow mean it does not apply,
  -- and the entry is written already ended (the 25 chips stay paid).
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
                    AND (COALESCE(l.from_type, '') || ':' || COALESCE(l.category, '')) = ANY (ARRAY[
                      'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
                      'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
                      'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
                      'union_wallet:mines_prize', 'union_wallet:crash_prize',
                      'leaderboard_round:leaderboard_payout',
                      'agent_wallet:rakeback', 'club_treasury:rakeback'])));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(),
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
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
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
DECLARE
  v_answer jsonb;
BEGIN
  -- An account that does not exist is refused by name (a schema-only copy has
  -- no KINGS CLUB row, and that refusal comes first).
  v_answer := public.fn_ca_signup_bonus(gen_random_uuid());
  IF v_answer ->> 'status' NOT IN ('invalid_user', 'club_unavailable')
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'signup bonus probe: unknown account answered %', v_answer;
  END IF;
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

  -- Signups under either law: everyone from the open window (any agent or
  -- none), and KingFish signups since his law.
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
  -- OWNER_REVIEW_20261203: why a signup is held, whether the owner has ruled,
  -- and the same-network flag (a flag only: it holds nothing). Asked only for
  -- unpaid, phone-verified, real accounts.
  t AS (
    SELECT s.*,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_existing_player(s.id) END AS existing_reason,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_same_network(s.id) END AS same_network,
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
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.open_window AND NOT s.email_verified THEN 'email_not_verified'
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
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name, 'started_at', e.started_at,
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
                  WHERE (x ->> 'phone_verified')::boolean
                    AND (x ->> 'law' = 'open_signup' OR (x ->> 'email_verified')::boolean)),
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
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_board();
  IF (v_answer ->> 'allowed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'bankroll challenge board probe: a caller with no identity was let in';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_sp_grant_promo_signup_chips(
  p_user_id uuid,
  p_device_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_amount numeric := round(public.fn_sp_setting('welcome_back_chips', 25), 2);
  v_amount_txt text := to_char(round(public.fn_sp_setting('welcome_back_chips', 25), 2), 'FM999999990.##');
  v_device text := lower(NULLIF(btrim(COALESCE(p_device_id, '')), ''));
  v_human record;
  v_owner uuid;
  v_requires_approval boolean;
  v_club_name text;
  v_lifecycle text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_previous_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_previous_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_email text;
  v_phone text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_grant_promo_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'error', 'User ID is required');
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'error', 'Platform maintenance in progress');
  END IF;

  -- Serialize with all signup promo and membership operations for this player.
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- Already awarded under the single lifetime guard.
  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  -- Must be a verified-phone real human account (excludes horses, anon, disposable/internal test domains).
  SELECT h.id, h.username, h.created_at, h.phone_verified
    INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  IF v_human.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- Signup promo chips are strictly for brand-new players who have never played a hand or received chips.
  IF public.fn_sp_player_has_played(p_user_id) OR public.fn_sp_player_has_received_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_active_player', 'amount', 0);
  END IF;

  -- NEW_PLAYERS_ONLY_20261203 (Dan, 2026-12-03 14:02 America/Chicago): "INSURE
  -- THAT NO OLD PLAYERS GET THIS 25 CREDITED TO THEM, ONLY NEW PLAYERS". An
  -- account older than this promotion (2026-11-23 Chicago), read from
  -- auth.users as well as the profile, is not a signup through it. Refused
  -- before any write.
  IF COALESCE((SELECT LEAST(p.created_at, u.created_at)
                 FROM public.profiles p JOIN auth.users u ON u.id = p.id
                WHERE p.id = p_user_id) < '2026-11-23 06:00:00+00'::timestamptz, true) THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  -- Record the install UUID before fn_ca_signup_promo_claim_identity checks anti_cheat_device_sightings,
  -- because /hub/verify-phone runs in World Hub right before the player enters the Club Arena SPA.
  IF v_device IS NOT NULL
     AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    INSERT INTO public.anti_cheat_device_sightings AS s
      (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
    VALUES (p_user_id, v_device, '', 'verify-phone-promo-signup', now(), now(), 1)
    ON CONFLICT (user_id, device_id, ip) DO UPDATE
      SET last_seen = now(),
          hits = s.hits + 1
      WHERE s.last_seen < now() - interval '5 minutes';
  END IF;

  -- NEW_PLAYERS_ONLY_20261203: a new account on a phone number or device an
  -- older account already uses is an existing player. Asked only now, after
  -- this request's device is on record: verify-phone runs before the player
  -- has opened Club Arena, so the device was unknown a moment ago. Refused
  -- before any membership or chip write.
  -- OWNER_REVIEW_20261203 (Dan, 2026-12-03 16:23): the owner may rule on a
  -- signup this check refuses. Approved skips this one check; the account-age
  -- refusal above is never reviewed. Denied is refused by name.
  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) IS DISTINCT FROM 'approved'
     AND public.fn_ca_signup_bonus_existing_player(p_user_id) IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  -- Ensure active membership in KINGS CLUB (25450) so the 25 chips land directly in their KINGS CLUB wallet.
  SELECT c.owner_id, COALESCE(c.requires_approval, false), c.name,
         COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active')
    INTO v_owner, v_requires_approval, v_club_name, v_lifecycle
    FROM public.clubs c
   WHERE c.id = v_kings;

  IF NOT FOUND OR v_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
    INTO v_member
    FROM public.club_members cm
   WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_sp_grant_promo_signup_chips', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
    END IF;

    PERFORM set_config('app.club_membership_source', 'join_club', true);
    BEGIN
      INSERT INTO public.club_members
        (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
      VALUES
        (v_kings, p_user_id,
         CASE WHEN p_user_id = v_owner THEN 'owner' ELSE 'player' END,
         CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
         'bronze', 0, 'cold', 0,
         CASE WHEN p_user_id = v_owner THEN NULL ELSE v_owner END)
      ON CONFLICT (club_id, user_id) DO NOTHING;
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      RAISE;
    END;
  ELSIF v_member.lifecycle_status = 'departed' THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
    END IF;
    PERFORM set_config('app.club_membership_source', 'join_club', true);
    PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
    BEGIN
      UPDATE public.club_members cm
         SET membership_lifecycle_status = 'active',
             status = CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
             is_active = true,
             departed_at = NULL,
             departed_by = NULL,
             departure_reason = NULL,
             updated_at = clock_timestamp()
       WHERE cm.club_id = v_kings
         AND cm.user_id = p_user_id
         AND cm.membership_lifecycle_status = 'departed';
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
      RAISE;
    END;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = v_kings
       AND cm.user_id = p_user_id
       AND cm.role = 'player'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
  END IF;

  v_op := md5('signup-welcome-back:' || p_user_id::text)::uuid;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  SELECT NULLIF(btrim(p.phone), '') INTO v_phone FROM public.profiles p WHERE p.id = p_user_id;

  -- Claim verified-phone + device identity and disburse 25 chips in one atomic
  -- subtransaction so any disbursement refusal rolls back the identity claim.
  BEGIN
    v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
    IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
        'error', COALESCE(v_identity ->> 'error', 'Signup Promo Identity Refused'),
        'amount', 0
      );
    END IF;

    v_payment := public.fn_promo_disburse(
      'union',
      v_union,
      'player',
      p_user_id,
      v_amount,
      format('Promotional Signup Bonus - %s free chips from the Midway Union in %s', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      v_kings,
      v_op
    );

    IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Promo Credit Was Refused')
        USING ERRCODE = 'PPT02';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_kings, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, v_phone, NULL)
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
      format('%s Free Chips Added To Your %s Wallet', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      format('Your %s promotional free chips from the Midway Union are ready in %s. Sit down and play your first hand.', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      '/hub/club-arena/?welcome=chips',
      jsonb_build_object('amount', v_amount, 'club_id', v_kings, 'club', v_club_name, 'op_id', v_op, 'promotion', 'promo_signup_campaign')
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
    'club_code', 25450,
    'club', COALESCE(v_club_name, 'KINGS CLUB'),
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid, text) TO service_role;

-- @probe-for: public.fn_sp_grant_promo_signup_chips
DO $probe_promo_signup_chips$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_sp_grant_promo_signup_chips(NULL, NULL);
  IF COALESCE((v_res ->> 'success')::boolean, true) IS NOT FALSE
     OR v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
    RAISE EXCEPTION 'unexpected probe response: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_promo_signup_chips$;

DO $verify$
BEGIN
  IF position('OWNER_REVIEW_20261203' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0
     OR position('OWNER_REVIEW_20261203' IN pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)) = 0
     OR position('NEW_PLAYERS_ONLY_20261203' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0
     OR has_table_privilege('authenticated', 'public.ca_signup_bonus_reviews', 'SELECT')
     OR has_table_privilege('anon', 'public.ca_signup_bonus_reviews', 'SELECT')
     OR has_function_privilege('anon', 'public.fn_bankroll_challenge_review(uuid,text,text)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_signup_bonus_same_network(uuid)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'owner review: the doors and the review did not install as written';
  END IF;
END $verify$;

COMMIT;
