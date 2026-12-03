-- @install-window: daily-maintenance
-- @locks: public.club_members
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.club_members'::regclass AND tgname = 'zz_signup_bonus_on_member' AND tgenabled = 'O')
-- THE SIGNUP BONUS DOOR IS ASKED WHEN A PLAYER JOINS A MIDWAY UNION CLUB.
--
-- Dan, 2026-12-02 23:30 America/Chicago: "for the next 30 days, EVERY SINGLE
-- PERSON who signs up for the club arena, gets the 25 promo chip bonus, no
-- mater what agent the sign up under". 20261203051228 installed the door
-- (fn_ca_signup_bonus) and asks it on phone verification and on an invite
-- join. Some joins carry no invite row, so this trigger also asks it when a
-- club_members row is inserted, or activated, in a Midway Union club for a
-- player who signed up inside the 30-day window. The trigger function
-- (fn_ca_signup_bonus_on_member, installed by 20261203051228) skips the
-- door's own KINGS CLUB join, never fails the membership write, and leaves on
-- its first lookup for everyone outside the window.
--
-- club_members is held by every hand, so creating a trigger on it waits for
-- the daily break (CLAUDE.md section 2 rule 10). DDL only.

BEGIN;
SET LOCAL lock_timeout = '1s';

INSERT INTO public.ca_declared_money_triggers (table_name, trigger_name, note)
VALUES ('club_members', 'zz_signup_bonus_on_member',
        'AFTER INSERT OR UPDATE OF status, is_active, membership_lifecycle_status (20261203054231, Dan 2026-12-02 23:30): asks fn_ca_signup_bonus when a Midway Union club membership becomes active for a player who signed up in the 30-day window. Skips the door''s own join; never fails the membership write.')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS zz_signup_bonus_on_member ON public.club_members;
CREATE TRIGGER zz_signup_bonus_on_member
  AFTER INSERT OR UPDATE OF status, is_active, membership_lifecycle_status ON public.club_members
  FOR EACH ROW
  WHEN (NEW.role <> 'owner'
        AND COALESCE(NEW.is_active, true)
        AND COALESCE(NEW.status, 'active') IN ('active', 'approved')
        AND COALESCE(NEW.membership_lifecycle_status::text, 'active') = 'active')
  EXECUTE FUNCTION public.fn_ca_signup_bonus_on_member();

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.club_members'::regclass
                    AND tgname = 'zz_signup_bonus_on_member') THEN
    RAISE EXCEPTION 'zz_signup_bonus_on_member was not created';
  END IF;
END $verify$;

COMMIT;
