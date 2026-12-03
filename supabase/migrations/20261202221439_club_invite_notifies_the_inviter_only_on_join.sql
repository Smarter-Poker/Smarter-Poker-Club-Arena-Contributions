-- 20261202221439_club_invite_notifies_the_inviter_only_on_join.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-02 16:12 Chicago, with a screenshot of three notices for one
-- invited player: "I DON'T NEED THE FIRST 2 NOTIFICATIONS THAT WERE SENT, ONLY
-- THE ONE THAT TELL ME WHEN A PLAYER JOINED KINGS CLUB."
--
-- One invite wrote three rows to the inviter's feed: "Created An Account From
-- Your Invite" (fn_club_invite_claim), "Verified Their Phone And Is Ready To
-- Join" (fn_club_invite_mark_verified) and "Joined ... From Your Invite"
-- (fn_redeem_club_invite_code). Only the last is wanted.
--
--   1. fn_club_invite_claim no longer notifies on signup.
--   2. fn_club_invite_mark_verified no longer notifies on phone verification.
--   3. fn_club_invite_notify refuses every type except club_invite_joined, so
--      no other or future caller can send the two retired notices.
--
-- Attribution, referral credit, downline placement, stats and the join notice
-- (and its push) are unchanged: both bodies are the installed ones minus the
-- notify call. Functions and their installed grants only; no
-- table DDL and no lock on a hot table, so this does not wait for the break.
-- Rows already delivered stay in history. Proof:
-- scripts/ci/club-invite-attribution/run.sh; pinned by
-- tests/an-invite-notifies-the-inviter-only-on-join.law.test.ts.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_club_invite_claim(
  p_code text,
  p_device_id text DEFAULT NULL,
  p_first_clicked_at timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_code     text := upper(btrim(COALESCE(p_code, '')));
  v_device   text := NULLIF(left(btrim(COALESCE(p_device_id, '')), 128), '');
  v_clicked  timestamptz := LEAST(COALESCE(p_first_clicked_at, now()), now());
  v_link     record;
  v_club     record;
  v_me       record;
  v_existing record;
  v_member   text;
  v_fresh    boolean := false;
  v_status   text := 'signed_up';
  v_reason   text;
  v_exempt   boolean;
  v_inserted uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '28000'; END IF;

  IF v_code !~ '^[A-HJ-NP-Z2-9]{7}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT * INTO v_link FROM public.club_invite_links WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'invalid_code', 'error', 'That Invite Link Is Not Valid.');
  END IF;

  SELECT id, club_id, slug, name, lifecycle_status INTO v_club FROM public.clubs WHERE id = v_link.club_id;
  IF NOT FOUND OR COALESCE(v_club.lifecycle_status, 'active') <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'club_unavailable', 'error', 'That Club Is No Longer Available.');
  END IF;

  -- The first click is client-reported: it can never predate the link itself.
  v_clicked := GREATEST(v_clicked, v_link.created_at);

  -- Attribution lasts 30 days from the first click.
  IF v_clicked < now() - interval '30 days' THEN
    RETURN jsonb_build_object('success', false, 'code', 'expired', 'error', 'That Invite Has Expired.');
  END IF;

  IF v_link.inviter_id = v_uid THEN
    RETURN jsonb_build_object('success', false, 'code', 'self_referral', 'error', 'You Cannot Invite Yourself.',
                              'club', jsonb_build_object('id', v_club.id, 'slug', v_club.slug, 'name', v_club.name));
  END IF;

  SELECT status INTO v_member FROM public.club_members WHERE club_id = v_link.club_id AND user_id = v_uid;
  IF v_member IN ('active', 'approved', 'automatic') THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_member',
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', '/hub/club-arena/clubs/' || COALESCE(v_club.slug, v_club.id::text));
  END IF;

  -- First link wins, per club, for 30 days. An attribution that never reached
  -- the join inside its window has lapsed and gives way to the new link.
  DELETE FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id
     AND status IN ('signed_up', 'verified')
     AND claimed_at <= now() - interval '30 days';
  SELECT * INTO v_existing FROM public.club_invite_attributions
   WHERE user_id = v_uid AND club_id = v_link.club_id;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  SELECT id, COALESCE(NULLIF(btrim(alias), ''), username) AS username, created_at, phone_verified, referred_by INTO v_me FROM public.profiles WHERE id = v_uid;

  -- A FRESH signup is an account created after the link was first opened
  -- (an hour of slack for clock skew). Only a fresh signup earns the inviter
  -- platform referral credit; an existing account joining through a link is
  -- still placed in the inviter's downline when it joins.
  v_fresh := v_me.created_at IS NOT NULL
         AND v_me.created_at >= v_clicked - interval '1 hour'
         AND v_me.created_at >= v_link.created_at;

  v_exempt := public.fn_club_invite_is_exempt(v_uid) OR public.fn_club_invite_is_exempt(v_link.inviter_id);
  IF NOT v_exempt AND v_device IS NOT NULL AND v_device = v_link.inviter_device_id THEN
    v_status := 'blocked';
    v_reason := 'same_device';
  END IF;

  INSERT INTO public.club_invite_attributions
    (code, club_id, inviter_id, user_id, status, block_reason, fresh_signup, first_clicked_at, device_id)
  VALUES
    (v_code, v_link.club_id, v_link.inviter_id, v_uid, v_status, v_reason, v_fresh, v_clicked, v_device)
  ON CONFLICT (user_id, club_id) DO NOTHING
  RETURNING id INTO v_inserted;

  -- A concurrent claim won the row: answer with ITS attribution and credit
  -- nobody from this call, so attribution and referral can never split.
  IF v_inserted IS NULL THEN
    SELECT * INTO v_existing FROM public.club_invite_attributions
     WHERE user_id = v_uid AND club_id = v_link.club_id;
    RETURN jsonb_build_object('success', true, 'status', v_existing.status, 'first_wins', v_existing.code IS DISTINCT FROM v_code,
      'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
      'join_path', public.fn_club_invite_join_path(v_existing.club_id, v_existing.inviter_id, v_existing.code));
  END IF;

  IF v_status <> 'blocked' AND v_fresh THEN
    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_link.inviter_id, v_uid,
            COALESCE((SELECT player_number FROM public.profiles WHERE id = v_link.inviter_id), v_code),
            'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_link.inviter_id
     WHERE id = v_uid AND referred_by IS NULL
       AND EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = v_uid AND r.referrer_id = v_link.inviter_id);
  END IF;

  -- Already verified (an existing account, or verification raced the claim).
  IF v_status <> 'blocked' AND v_me.phone_verified IS TRUE THEN
    PERFORM public.fn_club_invite_mark_verified(v_uid);
  END IF;

  SELECT status INTO v_status FROM public.club_invite_attributions WHERE user_id = v_uid AND club_id = v_link.club_id;

  RETURN jsonb_build_object(
    'success', true,
    'status', v_status,
    'fresh_signup', v_fresh,
    'club', jsonb_build_object('id', v_club.id, 'club_id', v_club.club_id, 'slug', v_club.slug, 'name', v_club.name),
    'join_path', public.fn_club_invite_join_path(v_link.club_id, v_link.inviter_id, v_code)
  );
END $$;

-- Runs the new body once and undoes it. The change here is a removal, so the
-- probe proves the body still executes: a signed-in caller with a code no link
-- holds is answered invalid_code before anything is written.
-- @probe-for: public.fn_club_invite_claim
DO $probe$
DECLARE
  v_code text := 'ZZZZZZZ';
  v_out  jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.club_invite_links WHERE code = v_code) THEN
    PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('request.jwt.claim.sub'))::text, true);
    v_out := public.fn_club_invite_claim(v_code, NULL, NULL);
    IF v_out->>'code' IS DISTINCT FROM 'invalid_code' THEN
      RAISE EXCEPTION 'fn_club_invite_claim probe: expected invalid_code, got %', v_out;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_club_invite_mark_verified(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_me        record;
  v_row       record;
  v_inv_phone text;
  v_my_phone  text;
  v_count     integer := 0;
BEGIN
  SELECT id, COALESCE(NULLIF(btrim(alias), ''), username) AS username, phone, phone_verified INTO v_me FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND OR v_me.phone_verified IS NOT TRUE THEN RETURN 0; END IF;

  v_my_phone := right(regexp_replace(COALESCE(v_me.phone, ''), '\D', '', 'g'), 10);

  FOR v_row IN
    SELECT a.* FROM public.club_invite_attributions a
     WHERE a.user_id = p_user_id AND a.status = 'signed_up'
     FOR UPDATE
  LOOP
    SELECT right(regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g'), 10)
      INTO v_inv_phone FROM public.profiles p WHERE p.id = v_row.inviter_id;

    IF length(v_my_phone) = 10 AND v_my_phone = v_inv_phone
       AND NOT public.fn_club_invite_is_exempt(p_user_id)
       AND NOT public.fn_club_invite_is_exempt(v_row.inviter_id) THEN
      UPDATE public.club_invite_attributions
         SET status = 'blocked', block_reason = 'same_phone'
       WHERE id = v_row.id;
      DELETE FROM public.referrals
       WHERE referee_id = p_user_id AND referrer_id = v_row.inviter_id AND status = 'pending';
      UPDATE public.profiles SET referred_by = NULL
       WHERE id = p_user_id AND referred_by = v_row.inviter_id;
      CONTINUE;
    END IF;

    UPDATE public.club_invite_attributions
       SET status = 'verified', verified_at = now()
     WHERE id = v_row.id;
    v_count := v_count + 1;

    IF v_row.fresh_signup THEN
      UPDATE public.referrals SET status = 'completed', completed_at = COALESCE(completed_at, now())
       WHERE referee_id = p_user_id AND referrer_id = v_row.inviter_id;
    END IF;
  END LOOP;

  RETURN v_count;
END $$;

-- An account that does not exist verifies nothing: the body runs and returns 0.
-- @probe-for: public.fn_club_invite_mark_verified
DO $probe$
BEGIN
  IF public.fn_club_invite_mark_verified(gen_random_uuid()) <> 0 THEN
    RAISE EXCEPTION 'fn_club_invite_mark_verified probe: an unknown account verified an invite';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_club_invite_notify(
  p_user_id uuid, p_type text, p_title text, p_message text, p_action_url text, p_data jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_data  jsonb := COALESCE(p_data, '{}'::jsonb);
  v_actor uuid;
BEGIN
  IF p_user_id IS NULL THEN RETURN; END IF;
  -- The invited player is the actor: the feed shows their avatar, and the
  -- push mirror collapses repeats from the same player into one device tag.
  BEGIN
    v_actor := NULLIF(v_data->>'referee_id', '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_actor := NULL;
  END;
  -- The inviter hears about an invite exactly once: when the player joins (or
  -- asks to join) the club. Signup and phone verification are steps on the
  -- way and are never a notice (Dan, 2026-12-02). Refused here, so no caller
  -- can bring them back.
  IF p_type IS DISTINCT FROM 'club_invite_joined' THEN RETURN; END IF;
  INSERT INTO public.notifications (user_id, actor_id, type, title, message, data, action_url, read, is_read)
  VALUES (p_user_id, v_actor, p_type, p_title, p_message, v_data, p_action_url, false, false);
EXCEPTION WHEN OTHERS THEN
  -- A notification is never allowed to undo a signup, a verification or a join.
  RAISE WARNING 'fn_club_invite_notify(%) failed: %', p_type, SQLERRM;
END $$;

-- Reaches the changed code: both retired types are refused and write no row.
-- @probe-for: public.fn_club_invite_notify
DO $probe$
DECLARE
  v_user uuid := gen_random_uuid();
BEGIN
  PERFORM public.fn_club_invite_notify(v_user, 'club_invite_signup', 'x', 'x', '/x', '{}'::jsonb);
  PERFORM public.fn_club_invite_notify(v_user, 'club_invite_verified', 'x', 'x', '/x', '{}'::jsonb);
  IF EXISTS (SELECT 1 FROM public.notifications WHERE user_id = v_user) THEN
    RAISE EXCEPTION 'fn_club_invite_notify probe: a retired invite notice was written';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Grants restated exactly as installed (CREATE OR REPLACE keeps them; this is
-- for a rebuild and for the DEFINER authorization gate). A player claims for
-- themselves (auth.uid()); verification and the notifier are never a browser's.
REVOKE ALL ON FUNCTION public.fn_club_invite_claim(text, text, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_claim(text, text, timestamptz) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_club_invite_mark_verified(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_mark_verified(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_club_invite_notify(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_invite_notify(uuid, text, text, text, text, jsonb) TO service_role;

COMMIT;
