-- @live-proof: Concurrent partial index on commander_self_exclusions.member_id after 20261207210000 adds member_id.
CREATE INDEX CONCURRENTLY IF NOT EXISTS commander_self_exclusions_member_id_idx
  ON public.commander_self_exclusions (member_id) WHERE member_id IS NOT NULL;

BEGIN;
SET LOCAL lock_timeout = '3s';
SELECT 1;
COMMIT;
