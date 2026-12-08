-- @live-proof: Verified Commander responsible-gaming member_id FK two-phase migration against live QA room member exclusions and spending limits.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.commander_self_exclusions
  DROP CONSTRAINT IF EXISTS fk_commander_self_exclusions_player_id_profiles;
ALTER TABLE public.commander_spending_limits
  DROP CONSTRAINT IF EXISTS fk_commander_spending_limits_player_id_profiles;

ALTER TABLE public.commander_self_exclusions
  ADD COLUMN IF NOT EXISTS member_id uuid;
ALTER TABLE public.commander_spending_limits
  ADD COLUMN IF NOT EXISTS member_id uuid;

DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_self_exclusions_member_id_fkey') THEN
    ALTER TABLE public.commander_self_exclusions
      ADD CONSTRAINT commander_self_exclusions_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE NOT VALID;
    ALTER TABLE public.commander_self_exclusions
      VALIDATE CONSTRAINT commander_self_exclusions_member_id_fkey;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_spending_limits_member_id_fkey') THEN
    ALTER TABLE public.commander_spending_limits
      ADD CONSTRAINT commander_spending_limits_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE NOT VALID;
    ALTER TABLE public.commander_spending_limits
      VALIDATE CONSTRAINT commander_spending_limits_member_id_fkey;
  END IF;
END $fk$;

COMMENT ON COLUMN public.commander_self_exclusions.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';
COMMENT ON COLUMN public.commander_spending_limits.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';

COMMIT;
