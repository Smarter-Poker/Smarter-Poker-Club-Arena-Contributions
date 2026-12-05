-- @install-window: daily-maintenance
-- @locks: public.hand_atomic_commits
-- @live-proof: to_regclass('public.idx_hand_atomic_commit_identity_rebuilt') IS NULL AND to_regclass('public.horse_accepted_window_time_rebuilt') IS NULL AND pg_get_indexdef(to_regclass('public.idx_hand_atomic_commit_identity')) = 'CREATE INDEX idx_hand_atomic_commit_identity ON public.hand_atomic_commits USING btree (hand_number) INCLUDE (hand_id, table_id)' AND pg_get_indexdef(to_regclass('public.horse_accepted_window_time')) = 'CREATE INDEX horse_accepted_window_time ON public.hand_atomic_commits USING btree (committed_at, hand_id)' AND pg_relation_size(to_regclass('public.idx_hand_atomic_commit_identity')) < 2000000000 AND pg_relation_size(to_regclass('public.horse_accepted_window_time')) < 800000000
--
-- 20261205150337_hand_atomic_commit_indexes_swap_to_their_rebuilt_copies
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 15:03:37 UTC.
--
-- TWO BLOATED hand_atomic_commits INDEXES ARE REPLACED BY THEIR COMPACT COPIES
-- (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
--
-- 20261205150335 built, CONCURRENTLY and with no blocking lock, exact copies
-- of two indexes that retention had left nearly empty (pgstatindex,
-- 2026-12-05 ~15:10 UTC):
--   idx_hand_atomic_commit_identity  5.53 GB at 5.58% leaf density
--   horse_accepted_window_time       1.29 GB at 15.89% leaf density
-- This file drops each original and gives its copy the original name, so
-- every reader that finds the index by name and definition
-- (server/src/services/horseCorrectiveReview/riverAcceptedWindow.ts, the
-- settlement-attribution coverage preflights) sees the same name and the
-- same definition. ~6.2 GB of index files are unlinked.
--
-- WINDOW: DROP INDEX needs ACCESS EXCLUSIVE on hand_atomic_commits, which
-- every hand writes, so this installs in the daily 04:00 America/Chicago
-- window (CLAUDE.md section 2 rule 10). Drop and rename touch only the
-- catalog and unlink files; nothing is scanned. It sets no timeout of its
-- own: the installer bounds it.
--
-- REFUSES (and stays queued, loudly) unless both copies exist, are VALID and
-- are identical to their originals but for the name. It never builds an
-- index and never drops an original whose copy is not ready.

BEGIN;

DO $swap_ready$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('idx_hand_atomic_commit_identity', 'USING btree (hand_number) INCLUDE (hand_id, table_id)'),
      ('horse_accepted_window_time', 'USING btree (committed_at, hand_id)')
    ) v(ix, tail)
  LOOP
    IF to_regclass('public.' || r.ix) IS NULL
       OR pg_get_indexdef(to_regclass('public.' || r.ix))
          IS DISTINCT FROM format('CREATE INDEX %s ON public.hand_atomic_commits %s', r.ix, r.tail) THEN
      RAISE EXCEPTION 'swap_original_drifted: public.% is missing or changed', r.ix;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indexrelid = to_regclass('public.' || r.ix || '_rebuilt')
         AND i.indrelid = 'public.hand_atomic_commits'::regclass
         AND i.indisvalid AND i.indisready AND i.indislive
         AND NOT i.indisunique AND NOT i.indisprimary
    ) OR pg_get_indexdef(to_regclass('public.' || r.ix || '_rebuilt'))
         IS DISTINCT FROM format('CREATE INDEX %s_rebuilt ON public.hand_atomic_commits %s', r.ix, r.tail) THEN
      RAISE EXCEPTION 'swap_copy_not_ready: public.%_rebuilt is missing, INVALID or not an exact copy (install 20261205150335 first)', r.ix;
    END IF;
  END LOOP;
END $swap_ready$;

DROP INDEX public.idx_hand_atomic_commit_identity;
ALTER INDEX public.idx_hand_atomic_commit_identity_rebuilt RENAME TO idx_hand_atomic_commit_identity;

DROP INDEX public.horse_accepted_window_time;
ALTER INDEX public.horse_accepted_window_time_rebuilt RENAME TO horse_accepted_window_time;

COMMIT;
