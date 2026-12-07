-- @install-window: daily-maintenance
-- @locks: public.club_members
-- Remember the source of an automatic club placement separately from invited_by,
-- which redemption sets even when it preserves a previous agent. A late phone
-- refusal revokes only the assignment that the refused invitation supplied.
-- @live-proof: SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.club_members'::regclass AND tgname='forget_replaced_referral' AND tgenabled='O') AND pg_get_functiondef('public.fn_club_invite_mark_verified(uuid)'::regprocedure) LIKE '%remove_blocked_invite_placement%'
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Take both membership DDL locks only in the qualified daily maintenance window.
ALTER TABLE smarter_private.club_referral_placements ADD CONSTRAINT club_referral_placements_membership_fkey
  FOREIGN KEY (club_id,user_id) REFERENCES public.club_members(club_id,user_id) ON DELETE CASCADE NOT VALID;
ALTER TABLE smarter_private.club_referral_placements
  VALIDATE CONSTRAINT club_referral_placements_membership_fkey;
CREATE OR REPLACE FUNCTION public.fn_club_recorded_upline(p_club_id uuid,p_user_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT nullif(CASE WHEN EXISTS (SELECT 1 FROM public.agents ag WHERE ag.club_id=m.club_id
              AND ag.user_id=m.user_id AND ag.status='active') THEN m.user_id ELSE m.agent_id END,p_user_id)
    FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id<>p_user_id
     AND m.user_id=smarter_private.club_placement_referrer(p_club_id,p_user_id)
     AND m.status IN ('active','approved','automatic')
$fn$;
REVOKE ALL ON FUNCTION public.fn_club_recorded_upline(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_recorded_upline(uuid,uuid) TO service_role;

INSERT INTO public.ca_declared_money_triggers (table_name,trigger_name,note)
VALUES ('club_members','forget_replaced_referral',
        'Discards superseded automatic referral placement receipts after a membership hierarchy change. Only private provenance records are deleted.');
CREATE TRIGGER forget_replaced_referral AFTER UPDATE OF agent_id,role,membership_lifecycle_status,created_at
  ON public.club_members FOR EACH ROW WHEN
  (OLD.agent_id IS DISTINCT FROM NEW.agent_id OR OLD.role IS DISTINCT FROM NEW.role OR
   OLD.membership_lifecycle_status IS DISTINCT FROM NEW.membership_lifecycle_status OR OLD.created_at IS DISTINCT FROM NEW.created_at)
  EXECUTE FUNCTION smarter_private.forget_replaced_referral();

-- Only the three original INSERTs, the referral-trigger UPDATE and the branch
-- of redemption that actually selects a new agent own an automatic assignment.
DO $install$
DECLARE
  e record;
  source text;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    ('public.fn_join_club_membership_impl(uuid)',
     $a$  IF NOT FOUND THEN
    SELECT * INTO v_row FROM club_members$a$,
     $b$  IF FOUND THEN
    PERFORM smarter_private.remember_club_referral(p_club_id,v_uid,
      smarter_private.club_placement_referrer(p_club_id,v_uid),public.fn_club_recorded_upline(p_club_id,v_uid));
  ELSE
    SELECT * INTO v_row FROM club_members$b$),
    ('public.fn_ca_signup_bonus(uuid)',
     $a$ON CONFLICT (club_id, user_id) DO NOTHING;$a$,
     $b$ON CONFLICT (club_id, user_id) DO NOTHING;
        IF FOUND THEN
          PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
            smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
        END IF;$b$),
    ('public.fn_sp_grant_promo_signup_chips(uuid,text)',
     $a$ON CONFLICT (club_id, user_id) DO NOTHING;$a$,
     $b$ON CONFLICT (club_id, user_id) DO NOTHING;
      IF FOUND THEN
        PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
          smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
      END IF;$b$),
    ('public.fn_redeem_club_invite_code(uuid,uuid,text)',
     $a$AND agent_id = public.fn_club_recorded_upline(p_club_id, p_user_id))$a$,
     $b$AND agent_id = public.fn_club_recorded_upline(p_club_id, p_user_id)
                              AND EXISTS (SELECT 1 FROM smarter_private.club_referral_placements rp
                               WHERE rp.club_id=p_club_id AND rp.user_id=p_user_id
                                 AND rp.agent_id=club_members.agent_id AND rp.member_created_at=club_members.created_at))$b$),
    ('public.tr_referral_recorded_settles_referral()',
     $a$SET agent_id = public.fn_club_recorded_upline(cm.club_id, cm.user_id), updated_at$a$,
     $b$SET agent_id = smarter_private.remember_club_referral(cm.club_id,cm.user_id,
             smarter_private.club_placement_referrer(cm.club_id,cm.user_id),public.fn_club_recorded_upline(cm.club_id,cm.user_id)), updated_at$b$),
    ('public.fn_redeem_club_invite_code(uuid,uuid,text)',
     $a$WHEN agent_id IS NULL$a$,
     $b$WHEN EXISTS (SELECT 1 FROM public.club_assignment_operations o
                                      WHERE o.club_id=p_club_id AND o.created_at>=club_members.created_at
                                        AND p_user_id=ANY(o.member_user_ids)) THEN agent_id
                        WHEN agent_id IS NULL$b$),
    ('public.fn_redeem_club_invite_code(uuid,uuid,text)',
     $a$THEN coalesce(v_effective_agent,
                                      (SELECT c.owner_id FROM clubs c
                                        WHERE c.id = p_club_id AND c.owner_id <> p_user_id))$a$,
     $b$THEN smarter_private.remember_club_referral(p_club_id,p_user_id,v_inviter.id,
                                 coalesce(v_effective_agent,(SELECT c.owner_id FROM clubs c
                                  WHERE c.id=p_club_id AND c.owner_id<>p_user_id)))$b$),
    -- Profile verification already owns the profile row. Take the same locks in
    -- the same order during claim: profile, then the player's membership lock.
    ('public.fn_club_invite_claim(text,text,timestamptz)',
     $a$  PERFORM public.fn_club_membership_lock(v_uid);$a$,
     $b$  PERFORM 1 FROM public.profiles WHERE id=v_uid FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(v_uid);$b$),
    ('public.fn_club_invite_mark_verified(uuid)',
     $a$INTO v_me FROM public.profiles WHERE id = p_user_id;$a$,
     $b$INTO v_me FROM public.profiles WHERE id = p_user_id FOR NO KEY UPDATE;
  IF FOUND AND v_me.phone_verified IS TRUE THEN
    PERFORM public.fn_club_membership_lock(p_user_id);
  END IF;$b$),
    ('public.fn_club_invite_mark_verified(uuid)',
     $a$      CONTINUE;$a$,
     $b$      PERFORM smarter_private.remove_blocked_invite_placement(v_row.club_id,p_user_id,v_row.inviter_id);
      CONTINUE;$b$)
  ) AS x(signature,anchor,replacement) LOOP
    source := pg_get_functiondef(e.signature::regprocedure);
    IF (length(source)-length(replace(source,e.anchor,'')))/length(e.anchor)<>1 THEN
      RAISE EXCEPTION 'Unrecognized implementation of %',e.signature;
    END IF;
    EXECUTE replace(source,e.anchor,e.replacement);
  END LOOP;
END $install$;

-- Positive provenance for unverified ordinary memberships created before the fix.
-- A historical receipt's immutable result gives the inviter and
-- agent, while the before/after entry establishes that invite actually moved it.
DO $seed$
DECLARE
  repair_xid bigint;
BEGIN
  -- A production-schema rehearsal can omit Supabase deployment history. In
  -- its absence the repair transaction cannot certify a historical placement.
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    SELECT xmin::text::bigint INTO repair_xid FROM supabase_migrations.schema_migrations
     WHERE version='20261207180824' AND name='every_club_join_reads_the_recorded_referral_first';
  END IF;
WITH candidates AS (
  SELECT a.id AS attribution_id, a.inviter_id, a.joined_at, a.xmin::text::bigint AS attribution_xid,
         m.club_id, m.user_id, m.created_at AS membership_created_at, m.agent_id,
         c.owner_id
    FROM public.club_invite_attributions a
    JOIN public.club_members m ON (m.club_id, m.user_id) = (a.club_id, a.user_id)
    JOIN public.clubs c ON c.id = m.club_id
    JOIN public.profiles p ON p.id = m.user_id
   WHERE a.status = 'joined' AND a.verified_at IS NULL AND p.phone_verified IS NOT TRUE
     AND m.role = 'player' AND m.status IN ('active','approved','automatic','pending')
     AND m.membership_lifecycle_status = 'active' AND c.asset = 'chips'
     AND NOT coalesce(p.is_horse, false)
     AND m.agent_id IS NOT NULL AND m.agent_id <> c.owner_id
     AND m.user_id <> c.owner_id AND a.inviter_id <> c.owner_id
     AND NOT EXISTS (
       SELECT 1 FROM public.club_assignment_operations o
        WHERE o.club_id = m.club_id AND o.created_at >= m.created_at
          AND m.user_id = ANY(o.member_user_ids)
     )
), proven AS (
  SELECT c.*, h.id AS evidence_id, h.observed_at, h.transaction_id
    FROM candidates c
    JOIN public.accounting_agreement_history h
      ON h.entity_type = 'club_members'
     AND h.entity_key = c.club_id::text || ':' || c.user_id::text
     AND h.event_type = 'UPDATE'
     AND (h.before_terms->>'agent_id' IS NULL OR h.before_terms->>'agent_id' = c.owner_id::text)
     AND h.after_terms->>'agent_id' = c.agent_id::text
     AND h.before_terms->>'role' = 'player' AND h.after_terms->>'role' = 'player'
     AND h.observed_at >= c.membership_created_at
   WHERE (
     h.actor_id = c.user_id AND EXISTS (
       SELECT 1 FROM public.club_join_idempotency j
        WHERE j.club_id = c.club_id AND j.user_id = c.user_id
          AND j.result->>'success' = 'true' AND j.result->>'invitation_redeemed' = 'true'
          AND j.result->'membership'->>'agent_id' = c.agent_id::text
          AND j.result->'membership'->>'invited_by' = c.inviter_id::text
          AND (j.result->'membership'->>'created_at')::timestamptz = c.membership_created_at
          AND mod(h.transaction_id, 4294967296) = j.xmin::text::bigint
          AND j.created_at BETWEEN c.membership_created_at - interval '1 second' AND h.observed_at
          AND h.observed_at < j.created_at + interval '10 minutes'
     )
   ) OR (
     h.actor_id IS NULL
     AND mod(h.transaction_id, 4294967296) = c.attribution_xid
     AND c.joined_at <= h.observed_at AND h.observed_at < c.joined_at + interval '10 minutes'
     AND repair_xid = mod(h.transaction_id, 4294967296)
   )
), verified_source AS (
SELECT DISTINCT ON (p.attribution_id) p.attribution_id, p.club_id, p.user_id, p.inviter_id,
       p.agent_id AS placed_agent_id, p.membership_created_at, p.evidence_id, p.transaction_id
  FROM proven p
 WHERE NOT EXISTS (
   SELECT 1 FROM public.accounting_agreement_history later
    WHERE later.entity_type = 'club_members'
      AND later.entity_key = p.club_id::text || ':' || p.user_id::text
      AND (later.observed_at, later.id) > (p.observed_at, p.evidence_id)
      AND (later.event_type IN ('INSERT','DELETE')
        OR later.after_terms->>'agent_id' IS DISTINCT FROM later.before_terms->>'agent_id'
        OR later.after_terms->>'role' IS DISTINCT FROM later.before_terms->>'role')
 )
 ORDER BY p.attribution_id, p.observed_at DESC, p.evidence_id DESC
)
INSERT INTO smarter_private.club_referral_placements(club_id,user_id,member_created_at,referrer_id,agent_id)
SELECT club_id,user_id,membership_created_at,inviter_id,placed_agent_id FROM verified_source
ON CONFLICT (club_id,user_id) DO NOTHING;
END $seed$;

-- @probe-for: public.fn_club_recorded_upline
DO $probe$ BEGIN
  PERFORM public.fn_club_recorded_upline(gen_random_uuid(),gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'probe-unwind' THEN RAISE; END IF; END $probe$;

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
-- Safe probes use an ephemeral identity that has no account or membership.
-- Positive membership and invitation paths run against disposable fixtures.
-- @probe-for: public.fn_join_club_membership_impl
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  BEGIN
    PERFORM public.fn_join_club_membership_impl(gen_random_uuid());
    RAISE EXCEPTION 'an unknown club unexpectedly admitted a member';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Club not found' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_invite_claim
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  IF public.fn_club_invite_claim('!',NULL,now())->>'code' IS DISTINCT FROM 'invalid_code' THEN
    RAISE EXCEPTION 'an invalid invite was accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_redeem_club_invite_code
DO $probe$
BEGIN
  PERFORM public.fn_redeem_club_invite_code(gen_random_uuid(), gen_random_uuid(), '!');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.tr_referral_recorded_settles_referral is a trigger function; scripts/ci/test-recorded-referral-placement.py fires it through a real INSERT


-- @probe-for: public.fn_club_invite_mark_verified
DO $probe$
BEGIN
  PERFORM public.fn_club_invite_mark_verified(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;



COMMIT;
