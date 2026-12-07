-- 20261207193153_members_who_joined_from_an_invite_read_as_joined.sql
--
-- AN INVITE IS COUNTED THE SAME WHICHEVER COMES FIRST, THE JOIN OR THE PHONE.
--
-- Follows 20261207180824 (every club join reads the recorded referral first).
--
-- ROOT CAUSE. fn_club_invite_mark_verified read only invites still at
-- 'signed_up'. An invite that had already reached 'joined' was skipped when the
-- player verified a phone: verified_at stayed empty, so the inviter's Verified
-- figure missed them, and the same-phone self-referral check never ran. It was
-- written when a player verified before joining. Since 2026-12-03 every signup
-- joins KINGS CLUB first, and since 20261207180824 the invite is marked joined
-- at that same moment, so joining first is now the ordinary order.
--
-- WHAT CHANGES. Verification also reads a joined invite that was never
-- verified. It stamps verified_at and leaves the status 'joined'; the
-- same-phone check blocks it exactly as it blocks an unjoined one. It never
-- moves a member's upline.
--
-- DAMAGE, counts only.
--   1. Eighteen current members whose claimed invite still read 'signed_up' or
--      'verified', because they joined with no referral code, read 'joined'
--      from the moment they actually joined. (John745 and cooler were the other
--      two; 20261207180824 redeems them, so this refuses to run before it.)
--   2. Eight members who joined first and verified later get verified_at. The
--      moment they verified was not kept, so it carries this repair's time.
-- Nobody is moved, notified or paid. The signup bonus trigger reads these rows,
-- so the migration refuses itself if any bonus award changes.
--
-- Functions and invite rows only. No table DDL, no hot-table lock.
-- Proof: scripts/ci/test-recorded-referral-placement.py. Law:
-- tests/a-join-reads-the-recorded-referral-first.law.test.ts.

-- @live-proof: SELECT position('a.verified_at IS NULL' in pg_get_functiondef('public.fn_club_invite_mark_verified(uuid)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_club_invite_mark_verified(p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- A player may join before or after verifying: both are verified once, here.
  FOR v_row IN
    SELECT a.* FROM public.club_invite_attributions a
     WHERE a.user_id = p_user_id
       AND (a.status = 'signed_up' OR (a.status = 'joined' AND a.verified_at IS NULL))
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

    IF v_row.status = 'joined' THEN
      UPDATE public.club_invite_attributions SET verified_at = now() WHERE id = v_row.id;
    ELSE
      UPDATE public.club_invite_attributions
         SET status = 'verified', verified_at = now()
       WHERE id = v_row.id;
    END IF;
    v_count := v_count + 1;

    IF v_row.fresh_signup THEN
      UPDATE public.referrals SET status = 'completed', completed_at = COALESCE(completed_at, now())
       WHERE referee_id = p_user_id AND referrer_id = v_row.inviter_id;
    END IF;
  END LOOP;

  RETURN v_count;
END $function$;

REVOKE ALL ON FUNCTION public.fn_club_invite_mark_verified(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_club_invite_mark_verified
DO $probe$
BEGIN
  PERFORM public.fn_club_invite_mark_verified(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $settle$
DECLARE
  m record;
  v_awards_before text;
  v_awards_after  text;
  v_joined   integer;
  v_verified integer := 0;
BEGIN
  IF to_regprocedure('public.fn_club_recorded_upline(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'install 20261207180824 first: it places the members whose invite was never redeemed';
  END IF;

  SELECT count(*) || ':' || COALESCE(sum(w.amount), 0) INTO v_awards_before
    FROM public.sp_signup_welcome_back_awards w WHERE w.status = 'awarded';

  UPDATE public.club_invite_attributions a
     SET status = 'joined', joined_at = COALESCE(a.joined_at, cm.joined_at, cm.created_at)
    FROM public.club_members cm
   WHERE cm.club_id = a.club_id AND cm.user_id = a.user_id
     AND cm.status IN ('active', 'approved', 'automatic')
     AND a.status IN ('signed_up', 'verified')
     -- They joined on this invite: inside the 30 days it was good for.
     AND COALESCE(cm.joined_at, cm.created_at) BETWEEN a.claimed_at - interval '1 hour'
                                                   AND a.claimed_at + interval '30 days';
  GET DIAGNOSTICS v_joined = ROW_COUNT;

  FOR m IN
    SELECT DISTINCT a.user_id
      FROM public.club_invite_attributions a
      JOIN public.profiles p ON p.id = a.user_id
     WHERE a.status = 'joined' AND a.verified_at IS NULL AND p.phone_verified IS TRUE
  LOOP
    v_verified := v_verified + public.fn_club_invite_mark_verified(m.user_id);
  END LOOP;

  -- Eighteen and eight were reviewed; a few more may join before this installs.
  IF v_joined > 40 OR v_verified > 30 THEN
    RAISE EXCEPTION 'joined % and verified % invites; this was reviewed for 18 and 8', v_joined, v_verified;
  END IF;

  SELECT count(*) || ':' || COALESCE(sum(w.amount), 0) INTO v_awards_after
    FROM public.sp_signup_welcome_back_awards w WHERE w.status = 'awarded';
  IF v_awards_after IS DISTINCT FROM v_awards_before THEN
    RAISE EXCEPTION 'a signup bonus was paid by a label correction (% became %)', v_awards_before, v_awards_after;
  END IF;
  RAISE NOTICE 'invite labels: % joined, % verified', v_joined, v_verified;
END $settle$;

COMMIT;
