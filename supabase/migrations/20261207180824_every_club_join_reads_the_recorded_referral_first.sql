-- 20261207180824_every_club_join_reads_the_recorded_referral_first.sql
--
-- EVERY CLUB JOIN READS THE RECORDED REFERRAL BEFORE THE OWNER FALLBACK.
--
-- Dan, 2026-12-07 12:00 America/Chicago, about John745 (signed up through
-- rubdznuts) and Art7274 (through burls), both found under him: "WHY WOULD THEY
-- BE UNDER ME IF THEY SIGNED UP WITH THE AGENTS PROMO CODE?! GET TO THE ROOT
-- CAUSE OF THIS BUG".
--
-- ROOT CAUSE. The invite was on record every time. The join never read it. A
-- member's upline came only from a referral code passed as an ARGUMENT to the
-- join; a join without one wrote agent_id = club owner. Since World Hub #3612
-- (2026-12-03) every signup is joined to KINGS CLUB by the welcome chips code
-- (src/lib/growth/growthServer.mjs, fn_join_club_atomic with no referral code)
-- a fraction of a second after the account is created, so the player was
-- already a member under the owner before the invite page could redeem the
-- agent's link. John745's claim committed 79 ms before his join. The same hole
-- took cooler (twin2983's invite) on 2026-11-18 by joining from the club list.
--
-- And it is a race: the claim and the join run side by side, in either order
-- (iTzLiNg0's claim landed 4.5 ms AFTER the join), and a claim for someone who
-- is already a member recorded nothing.
--
-- WHAT CHANGES. The recorded referral decides, not the caller.
--   1. fn_club_recorded_upline answers who a player belongs under from the
--      records: the club invite they claimed, else the player who referred
--      them. Same mapping fn_redeem_club_invite_code has always used (an active
--      agent, else the inviter's own agent). NULL when there is no evidence.
--   2. Every door that makes a member asks it before the owner fallback:
--      fn_join_club_membership_impl, fn_ca_signup_bonus and
--      fn_sp_grant_promo_signup_chips.
--   3. fn_join_club_atomic redeems the claimed invite even when the caller
--      passes no code, so the invite is marked joined and the inviter is told.
--   4. fn_club_invite_claim takes the same per-player lock the join takes, and a
--      claim that arrives just after the join places the new member.
--   5. A referral recorded just after the join places the new member too
--      (tr_referral_recorded_settles_referral).
--   6. fn_redeem_club_invite_code still lets an explicit invite link override a
--      placement the join made on its own.
--
-- WHAT DOES NOT CHANGE. No evidence still means the club owner (Dan,
-- 2026-10-25). A placement made by staff, or one older than an hour, is never
-- moved by 4 or 5. A platform referral places but never ADMITS: only a club
-- invite lets a player past a club's approval. A blocked self-referral still
-- places nobody.
--
-- DAMAGE. The members this put under the owner whose claimed club invite names
-- somebody else are redeemed through fn_redeem_club_invite_code, the platform's
-- own path: John745 to rubdznuts and cooler to twin2983 when this was written.
-- Dan had already moved Art7274 and cathlene333 himself. Rake already settled
-- stays as it was settled; commission follows the new upline from here.
--
-- Functions and two membership rows only. No table DDL, no hot-table lock.
-- Proof: scripts/ci/test-recorded-referral-placement.py. Law:
-- tests/a-join-reads-the-recorded-referral-first.law.test.ts.

BEGIN;

-- ── 1. Who the records say this player belongs under ─────────────────────────
CREATE OR REPLACE FUNCTION public.fn_club_recorded_upline(p_club_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_attr    record;
  v_inviter uuid;
  v_upline  uuid;
BEGIN
  SELECT a.inviter_id, a.status, a.claimed_at INTO v_attr
    FROM public.club_invite_attributions a
   WHERE a.club_id = p_club_id AND a.user_id = p_user_id;

  IF v_attr.status = 'joined'
     OR (v_attr.status IN ('signed_up', 'verified') AND v_attr.claimed_at > now() - interval '30 days') THEN
    v_inviter := v_attr.inviter_id;
  ELSE
    SELECT r.referrer_id INTO v_inviter FROM public.referrals r WHERE r.referee_id = p_user_id;
    IF v_inviter IS NULL THEN
      SELECT p.referred_by INTO v_inviter FROM public.profiles p WHERE p.id = p_user_id;
    END IF;
    -- A refused self-referral places nobody through the other record either.
    IF v_attr.status = 'blocked' AND v_inviter = v_attr.inviter_id THEN
      RETURN NULL;
    END IF;
  END IF;

  IF v_inviter IS NULL OR v_inviter = p_user_id THEN
    RETURN NULL;
  END IF;

  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM public.agents g
                         WHERE g.club_id = p_club_id AND g.user_id = v_inviter AND g.status = 'active')
           THEN v_inviter
           ELSE cm.agent_id
         END
    INTO v_upline
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_inviter
     AND cm.status IN ('active', 'approved', 'automatic');

  IF v_upline = p_user_id THEN
    RETURN NULL;
  END IF;
  RETURN v_upline;
END $function$;

REVOKE ALL ON FUNCTION public.fn_club_recorded_upline(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_recorded_upline(uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.fn_club_recorded_upline(uuid, uuid) IS
  'The upline a player''s recorded invite or referral names in this club, or NULL. Every door that creates a club member asks this before the club-owner fallback.';

-- ── 2. A member the join placed under the owner only for want of evidence ────
CREATE OR REPLACE FUNCTION public.fn_club_new_member_is_unplaced(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.club_members cm
      JOIN public.clubs c ON c.id = cm.club_id
     WHERE cm.club_id = p_club_id AND cm.user_id = p_user_id
       AND c.owner_id <> p_user_id
       AND cm.role = 'player'
       AND cm.status IN ('active', 'approved', 'automatic', 'pending')
       AND cm.invited_by IS NULL
       AND (cm.agent_id IS NULL OR cm.agent_id = c.owner_id)
       AND cm.created_at > now() - interval '1 hour'
       -- Staff already decided where this player goes.
       AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o
                        WHERE o.club_id = cm.club_id
                          AND o.created_at >= cm.created_at
                          AND cm.user_id = ANY (o.member_user_ids))
  )
$function$;

REVOKE ALL ON FUNCTION public.fn_club_new_member_is_unplaced(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_new_member_is_unplaced(uuid, uuid) TO service_role;

-- ── 3. The join ──────────────────────────────────────────────────────────────
-- Each edit below is anchored on the installed text: an anchor that is not
-- there exactly once refuses the whole migration instead of half-applying it.
DO $edit$
DECLARE
  e record;
  v_fn regprocedure;
  v_def text;
BEGIN
  FOR e IN
    SELECT * FROM (VALUES
      -- The plain join: evidence first, the owner only without it.
      (1, 'public.fn_join_club_membership_impl(uuid)',
       $a$CASE WHEN v_uid = v_owner THEN NULL ELSE v_owner END)$a$,
       $b$CASE WHEN v_uid = v_owner THEN NULL
               ELSE COALESCE(public.fn_club_recorded_upline(p_club_id, v_uid), v_owner) END)$b$),
      -- The two signup-chip doors that make a KINGS CLUB member themselves.
      (2, 'public.fn_ca_signup_bonus(uuid)',
       $a$'bronze', 0, 'cold', 0, v_kingfish)$a$,
       $b$'bronze', 0, 'cold', 0, COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish))$b$),
      (3, 'public.fn_sp_grant_promo_signup_chips(uuid,text)',
       $a$CASE WHEN p_user_id = v_owner THEN NULL ELSE v_owner END)$a$,
       $b$CASE WHEN p_user_id = v_owner THEN NULL
              ELSE COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_owner) END)$b$),
      -- A join with no code redeems the invite the player already claimed.
      (4, 'public.fn_join_club_atomic(text,uuid,text)',
       $a$v_result jsonb; v_attempts integer;$a$,
       $b$v_result jsonb; v_attempts integer; v_claimed uuid;$b$),
      (5, 'public.fn_join_club_atomic(text,uuid,text)',
       $a$    IF v_ref IS NOT NULL THEN
$a$,
       $b$    -- The caller passed no code, but this player claimed an invite to this
    -- club: it decides the upline, is marked joined, and tells the inviter. A
    -- refusal here never undoes the join, because nobody typed this code.
    IF v_ref IS NULL THEN
      SELECT a.inviter_id INTO v_claimed FROM public.club_invite_attributions a
       WHERE a.club_id=v_club.id AND a.user_id=v_uid
         AND a.status IN ('signed_up','verified')
         AND a.claimed_at>now()-interval '30 days';
      IF v_claimed IS NOT NULL THEN
        v_redeem := public.fn_redeem_club_invite_code(v_club.id,v_uid,v_claimed::text);
        SELECT to_jsonb(cm) INTO v_membership FROM public.club_members cm
         WHERE cm.club_id=v_club.id AND cm.user_id=v_uid;
      END IF;
    END IF;

    IF v_ref IS NOT NULL THEN
$b$),
      (6, 'public.fn_join_club_atomic(text,uuid,text)',
       $a$'invitation_redeemed',v_ref IS NOT NULL$a$,
       $b$'invitation_redeemed',COALESCE((v_redeem->>'success')::boolean,false)$b$),
      -- An explicit invite still overrides a placement the join made by itself.
      (7, 'public.fn_redeem_club_invite_code(uuid,uuid,text)',
       $a$                              AND invited_by IS NULL)
$a$,
       $b$                              AND invited_by IS NULL)
                          -- The join placed them from a recorded referral a
                          -- moment ago; the link they actually used decides.
                          OR (invited_by IS NULL AND created_at > now() - interval '1 hour'
                              AND agent_id = public.fn_club_recorded_upline(p_club_id, p_user_id))
$b$),
      -- The claim and the join take turns, and a claim that lands second places.
      (8, 'public.fn_club_invite_claim(text,text,timestamp with time zone)',
       $a$  v_inserted uuid;
BEGIN$a$,
       $b$  v_inserted uuid;
  v_late     boolean := false;
BEGIN$b$),
      (9, 'public.fn_club_invite_claim(text,text,timestamp with time zone)',
       $a$  SELECT status INTO v_member FROM public.club_members WHERE club_id = v_link.club_id AND user_id = v_uid;
  IF v_member IN ('active', 'approved', 'automatic') THEN$a$,
       $b$  -- The join holds this same lock, so one of the two always sees the other.
  PERFORM public.fn_club_membership_lock(v_uid);

  SELECT status INTO v_member FROM public.club_members WHERE club_id = v_link.club_id AND user_id = v_uid;

  -- The player opened this link, and another door made them a member before
  -- the claim arrived: the invite still decides the upline. Not a member who
  -- opened the link after joining, and not one somebody else referred first.
  v_late := v_member IS NOT NULL
    AND public.fn_club_new_member_is_unplaced(v_link.club_id, v_uid)
    AND v_clicked <= (SELECT cm.created_at + interval '5 minutes' FROM public.club_members cm
                       WHERE cm.club_id = v_link.club_id AND cm.user_id = v_uid)
    AND NOT EXISTS (SELECT 1 FROM public.referrals r
                     WHERE r.referee_id = v_uid AND r.referrer_id <> v_link.inviter_id);

  IF v_member IN ('active', 'approved', 'automatic') AND NOT v_late THEN$b$),
      (10, 'public.fn_club_invite_claim(text,text,timestamp with time zone)',
       $a$  SELECT status INTO v_status FROM public.club_invite_attributions WHERE user_id = v_uid AND club_id = v_link.club_id;$a$,
       $b$  IF v_late THEN
    PERFORM public.fn_redeem_club_invite_code(v_link.club_id, v_uid, v_link.inviter_id::text);
  END IF;

  SELECT status INTO v_status FROM public.club_invite_attributions WHERE user_id = v_uid AND club_id = v_link.club_id;$b$),
      -- A referral recorded a moment after the join places the new member.
      (11, 'public.tr_referral_recorded_settles_referral()',
       $a$BEGIN
    IF current_setting('ca.settling_referral', true)$a$,
       $b$BEGIN
    BEGIN
        PERFORM public.fn_club_membership_lock(NEW.referee_id);
        UPDATE public.club_members cm
           SET agent_id = public.fn_club_recorded_upline(cm.club_id, cm.user_id), updated_at = now()
         WHERE cm.user_id = NEW.referee_id
           AND public.fn_club_new_member_is_unplaced(cm.club_id, cm.user_id)
           AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS NOT NULL
           AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS DISTINCT FROM cm.agent_id;
    EXCEPTION WHEN OTHERS THEN
        -- A referral is never lost because the placement could not be made.
        RAISE WARNING 'referral placement for % failed: % (%)', NEW.referee_id, SQLERRM, SQLSTATE;
    END;
    IF current_setting('ca.settling_referral', true)$b$)
    ) AS t(step, fn, anchor, replacement) ORDER BY step
  LOOP
    v_fn := to_regprocedure(e.fn);
    IF v_fn IS NULL THEN
      RAISE EXCEPTION 'step %: % is not installed', e.step, e.fn;
    END IF;
    v_def := pg_get_functiondef(v_fn);
    IF (length(v_def) - length(replace(v_def, e.anchor, ''))) / length(e.anchor) <> 1 THEN
      RAISE EXCEPTION 'step %: % has changed, the anchor is not there exactly once', e.step, e.fn;
    END IF;
    EXECUTE replace(v_def, e.anchor, e.replacement);
  END LOOP;
END $edit$;

-- ── 4. No door is left that falls back to the owner without asking ───────────
DO $verify$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.fn_join_club_membership_impl(uuid)',
    'public.fn_ca_signup_bonus(uuid)',
    'public.fn_sp_grant_promo_signup_chips(uuid,text)',
    'public.fn_redeem_club_invite_code(uuid,uuid,text)',
    'public.tr_referral_recorded_settles_referral()']
  LOOP
    IF position('fn_club_recorded_upline(' IN pg_get_functiondef(v_fn::regprocedure)) = 0 THEN
      RAISE EXCEPTION '% does not ask the recorded referral', v_fn;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.fn_club_recorded_upline(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_club_recorded_upline(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_club_new_member_is_unplaced(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_join_club_atomic(text,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_club_invite_claim(text,text,timestamptz)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'referral placement: function privileges are wrong';
  END IF;
END $verify$;

-- ── 5. Run every edited body once, undone ────────────────────────────────────
-- @probe-for: public.fn_club_recorded_upline
DO $probe$
BEGIN
  PERFORM public.fn_club_recorded_upline(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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

-- @probe-for: public.fn_sp_grant_promo_signup_chips
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.fn_sp_grant_promo_signup_chips(gen_random_uuid(), NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The next three run as the KINGS CLUB owner, who is already a member.
-- @probe-for: public.fn_join_club_membership_impl
DO $probe$
DECLARE
  v_club uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_owner uuid := (SELECT c.owner_id FROM public.clubs c WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
BEGIN
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM public.fn_join_club_membership_impl(v_club);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_join_club_atomic
DO $probe$
DECLARE
  v_club text := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_owner uuid := (SELECT c.owner_id FROM public.clubs c WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
BEGIN
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM public.fn_join_club_atomic(v_club, gen_random_uuid(), NULL);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_invite_claim
DO $probe$
DECLARE
  v_owner uuid := (SELECT c.owner_id FROM public.clubs c WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
  v_code text := (SELECT l.code FROM public.club_invite_links l
                   WHERE l.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'
                     AND l.inviter_id <> (SELECT c.owner_id FROM public.clubs c
                                           WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4')
                   ORDER BY l.created_at LIMIT 1);
BEGIN
  IF v_owner IS NOT NULL AND v_code IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM public.fn_club_invite_claim(v_code, NULL, now());
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_redeem_club_invite_code
DO $probe$
BEGIN
  PERFORM public.fn_redeem_club_invite_code('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', gen_random_uuid(), '1');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.tr_referral_recorded_settles_referral is a trigger function; scripts/ci/test-recorded-referral-placement.py fires it through a real INSERT

-- ── 6. Put the members this already misplaced under the inviter they claimed ─
DO $settle$
DECLARE
  m record;
  v_moved integer := 0;
BEGIN
  FOR m IN
    SELECT cm.club_id, cm.user_id, a.inviter_id,
           public.fn_club_recorded_upline(cm.club_id, cm.user_id) AS upline
      FROM public.club_invite_attributions a
      JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
      JOIN public.clubs c ON c.id = cm.club_id
     WHERE a.status IN ('signed_up', 'verified')
       AND a.claimed_at > now() - interval '30 days'
       AND cm.role = 'player' AND cm.status IN ('active', 'approved', 'automatic')
       AND cm.invited_by IS NULL AND cm.agent_id = c.owner_id
       AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS DISTINCT FROM c.owner_id
       AND public.fn_club_recorded_upline(cm.club_id, cm.user_id) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o
                        WHERE o.club_id = cm.club_id AND cm.user_id = ANY (o.member_user_ids))
     ORDER BY cm.joined_at
  LOOP
    v_moved := v_moved + 1;
    -- Two were reviewed when this was written; a handful more may join before it
    -- installs. Anything larger was never reviewed.
    IF v_moved > 10 THEN
      RAISE EXCEPTION 'more than ten members would move; this was reviewed for two';
    END IF;
    PERFORM public.fn_redeem_club_invite_code(m.club_id, m.user_id, m.inviter_id::text);
    IF NOT EXISTS (SELECT 1 FROM public.club_members cm
                    WHERE cm.club_id = m.club_id AND cm.user_id = m.user_id AND cm.agent_id = m.upline) THEN
      RAISE EXCEPTION 'member % was not placed under the inviter on record', m.user_id;
    END IF;
  END LOOP;
  RAISE NOTICE 'referral placement: % member(s) moved to the inviter on record', v_moved;
END $settle$;

COMMIT;
