-- Prepare private provenance storage and its runtime helpers. Existing application
-- writers gain no new behavior until the maintenance migration wires the functions.
-- @live-proof: SELECT to_regprocedure('smarter_private.remove_blocked_invite_placement(uuid,uuid,uuid)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '1s';
CREATE TABLE smarter_private.club_referral_placements (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  member_created_at timestamptz NOT NULL,
  referrer_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
REVOKE ALL ON TABLE smarter_private.club_referral_placements FROM PUBLIC, anon, authenticated;

-- Select the identity separately from the upline. Two inviting players can
-- share one agent. A block invalidates only the particular inviter it names.
CREATE OR REPLACE FUNCTION smarter_private.club_placement_referrer(p_club uuid, p_user uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT coalesce(
    (SELECT a.inviter_id FROM public.club_invite_attributions a
      WHERE a.club_id=p_club AND a.user_id=p_user AND (a.status='joined' OR
            (a.status IN ('signed_up','verified') AND a.claimed_at > now()-interval '30 days'))),
    (SELECT r.referrer_id FROM public.referrals r WHERE r.referee_id=p_user
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions b
        WHERE b.club_id=p_club AND b.user_id=p_user AND b.status='blocked' AND b.inviter_id=r.referrer_id)),
    (SELECT p.referred_by FROM public.profiles p WHERE p.id=p_user
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_attributions b
        WHERE b.club_id=p_club AND b.user_id=p_user AND b.status='blocked' AND b.inviter_id=p.referred_by)))
$fn$;
REVOKE ALL ON FUNCTION smarter_private.club_placement_referrer(uuid,uuid) FROM PUBLIC, anon, authenticated;

-- Called only from an actual automatic assignment. A conflicting INSERT that
-- did nothing and redemption that retained an existing upline leave no receipt.
CREATE OR REPLACE FUNCTION smarter_private.remember_club_referral(p_club uuid,p_user uuid,p_referrer uuid,p_agent uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF p_referrer IS NOT NULL AND p_agent IS NOT NULL AND p_user<>p_referrer THEN
    INSERT INTO smarter_private.club_referral_placements(club_id,user_id,member_created_at,referrer_id,agent_id)
      SELECT m.club_id,m.user_id,m.created_at,p_referrer,p_agent FROM public.club_members m
       WHERE m.club_id=p_club AND m.user_id=p_user AND m.role='player'
         AND NOT EXISTS (SELECT 1 FROM public.club_assignment_operations o WHERE o.club_id=p_club
                          AND o.created_at >= m.created_at AND p_user=ANY(o.member_user_ids))
    ON CONFLICT (club_id,user_id) DO UPDATE SET member_created_at=excluded.member_created_at,
                      referrer_id=excluded.referrer_id,agent_id=excluded.agent_id;
  END IF;
  RETURN p_agent;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.remember_club_referral(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.remove_blocked_invite_placement(p_club uuid,p_user uuid,p_inviter uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  m public.club_members%ROWTYPE;
  receipt smarter_private.club_referral_placements%ROWTYPE;
  replacement uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club::text,0));
  SELECT * INTO m FROM public.club_members WHERE club_id=p_club AND user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO receipt FROM smarter_private.club_referral_placements
    WHERE club_id=p_club AND user_id=p_user AND referrer_id=p_inviter FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  DELETE FROM smarter_private.club_referral_placements WHERE club_id=p_club AND user_id=p_user;
  IF m.role<>'player' OR m.status NOT IN ('active','approved','automatic','pending')
     OR m.membership_lifecycle_status IS DISTINCT FROM 'active' OR m.created_at<>receipt.member_created_at
     OR m.agent_id IS DISTINCT FROM receipt.agent_id OR (m.invited_by IS NOT NULL AND m.invited_by<>p_inviter)
     OR EXISTS (SELECT 1 FROM public.club_assignment_operations o WHERE o.club_id=p_club
                 AND o.created_at>=m.created_at AND p_user=ANY(o.member_user_ids)) THEN RETURN; END IF;
  replacement := public.fn_club_recorded_upline(p_club,p_user);
  UPDATE public.club_members SET agent_id=coalesce(replacement,(SELECT c.owner_id FROM public.clubs c
      WHERE c.id=p_club AND c.owner_id<>p_user)), invited_by=NULL, updated_at=now()
    WHERE club_id=p_club AND user_id=p_user;
  IF replacement IS NOT NULL THEN
    PERFORM smarter_private.remember_club_referral(p_club,p_user,
              smarter_private.club_placement_referrer(p_club,p_user),replacement);
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.remove_blocked_invite_placement(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

-- Forget an automatic assignment as soon as the membership changes to another
-- upline or leaves the ordinary-player lifecycle. Reinstating the same agent
-- later cannot resurrect a revoked receipt.
CREATE OR REPLACE FUNCTION smarter_private.forget_replaced_referral()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  DELETE FROM smarter_private.club_referral_placements r
    WHERE r.club_id=NEW.club_id AND r.user_id=NEW.user_id AND
         (NEW.agent_id IS DISTINCT FROM r.agent_id OR NEW.role IS DISTINCT FROM 'player'
          OR NEW.membership_lifecycle_status IS DISTINCT FROM 'active'
          OR NEW.created_at IS DISTINCT FROM r.member_created_at);
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.forget_replaced_referral() FROM PUBLIC, anon, authenticated;
-- @probe-exempt: smarter_private.forget_replaced_referral is a row trigger that requires a real membership transition; the integration suite changes and restores a membership and asserts the previous receipt was discarded.
COMMIT;
