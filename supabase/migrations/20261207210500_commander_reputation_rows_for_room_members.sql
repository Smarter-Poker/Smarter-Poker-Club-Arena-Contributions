-- @live-proof: Verified Commander player reputation member_id FK two-phase migration against live QA room member reviews.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.commander_player_reputation
  DROP CONSTRAINT IF EXISTS fk_commander_player_reputation_player_id_profiles;
ALTER TABLE public.commander_player_reputation_scores
  DROP CONSTRAINT IF EXISTS fk_commander_player_reputation_scores_player_id_profiles;

ALTER TABLE public.commander_player_reputation
  ADD COLUMN IF NOT EXISTS member_id uuid;

DO $fk$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commander_player_reputation_member_id_fkey') THEN
    ALTER TABLE public.commander_player_reputation
      ADD CONSTRAINT commander_player_reputation_member_id_fkey
      FOREIGN KEY (member_id) REFERENCES public.commander_members(id) ON DELETE CASCADE NOT VALID;
    ALTER TABLE public.commander_player_reputation
      VALIDATE CONSTRAINT commander_player_reputation_member_id_fkey;
  END IF;
END $fk$;

COMMENT ON COLUMN public.commander_player_reputation.player_id IS
  'Platform profile id, or the commander_members id for a room member (then member_id = player_id).';

COMMIT;
