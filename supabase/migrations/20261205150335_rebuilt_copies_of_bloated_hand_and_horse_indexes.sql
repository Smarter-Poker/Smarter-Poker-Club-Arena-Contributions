-- 20261205150335_rebuilt_copies_of_bloated_hand_and_horse_indexes
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 15:03:35 UTC.
--
-- THREE BLOATED INDEXES GET COMPACT COPIES, BUILT ONLINE
-- (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
--
-- WHY: rows that retention deletes leave index pages that a btree keeps for
-- ever. Postgres reuses a page only when every entry on it is gone, so a
-- time- or number-ordered index on a pruned table ends up as millions of
-- pages each holding the few survivors (hands a human was dealt into are
-- kept for ever, CLAUDE.md 10.5) and the space never returns to the disk.
--
-- WHAT WAS MEASURED (production, 2026-12-05 ~15:10 UTC, pgstatindex, read-only;
-- a freshly built btree sits at ~90% leaf density):
--   public.idx_hand_atomic_commit_identity       5.53 GB, 5.58% leaf density
--   public.horse_accepted_window_time            1.29 GB, 15.89%
--   smarter_private.horse_adaptive_statistics_scope 11.05 GB, 38.84%
-- Rebuilt, they need about 0.34 + 0.23 + 4.77 GB: ~12.5 GB comes back.
--
-- HOW (the sanctioned online route, migration-concurrent-preamble.mjs):
--   1. THIS FILE builds an exact copy of each index CONCURRENTLY under the
--      name <index>_rebuilt. A concurrent build takes no lock that stops a
--      reader or writer. Each is sent alone by apply-recorded-migration.mjs,
--      only with room to finish before the :50 break window, and read back
--      VALID before the next; the transaction below then asserts each copy is
--      valid and that its definition is the original's, name aside.
--   2. 20261205150337 and 20261205150338 (daily 04:00 Chicago window, they
--      need ACCESS EXCLUSIVE for DROP INDEX on a live table) drop each
--      original and rename its copy to the original name. Every reader that
--      finds an index by name and definition (riverAcceptedWindow.ts, the
--      settlement-attribution preflights) still finds the same name and the
--      same definition.
--   Until the window installs, both copies are maintained on every write;
--   that is two extra index entries per hand for under a day.
--
-- NOT TOUCHED: no row is read for money, written or deleted. No unique index,
-- primary key or constraint is rebuilt. Index claims for the swarm are in
-- /home/claude/swarm-index-claims.md (lane storage-reclaim).
--
-- The proof holds before the window swap (the copy exists and is valid) and
-- after it (the copy has taken the original name, so the named index is the
-- compact one).
-- @live-proof: (SELECT count(*) FROM pg_index i WHERE i.indisvalid AND i.indisready AND i.indislive AND i.indexrelid IN (to_regclass('public.idx_hand_atomic_commit_identity_rebuilt'), to_regclass('public.horse_accepted_window_time_rebuilt'), to_regclass('smarter_private.horse_adaptive_statistics_scope_rebuilt'))) + (CASE WHEN to_regclass('public.idx_hand_atomic_commit_identity_rebuilt') IS NULL AND pg_relation_size('public.idx_hand_atomic_commit_identity'::regclass) < 2000000000 THEN 1 ELSE 0 END) + (CASE WHEN to_regclass('public.horse_accepted_window_time_rebuilt') IS NULL AND pg_relation_size('public.horse_accepted_window_time'::regclass) < 800000000 THEN 1 ELSE 0 END) + (CASE WHEN to_regclass('smarter_private.horse_adaptive_statistics_scope_rebuilt') IS NULL AND pg_relation_size('smarter_private.horse_adaptive_statistics_scope'::regclass) < 8500000000 THEN 1 ELSE 0 END) = 3

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hand_atomic_commit_identity_rebuilt ON public.hand_atomic_commits USING btree (hand_number) INCLUDE (hand_id, table_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS horse_accepted_window_time_rebuilt ON public.hand_atomic_commits USING btree (committed_at, hand_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS horse_adaptive_statistics_scope_rebuilt ON smarter_private.horse_adaptive_statistics USING btree (actor_key, scope_key, partition, origin, observed_at_ms);

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $rebuilt_copies$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public', 'idx_hand_atomic_commit_identity', 'public.hand_atomic_commits',
       'USING btree (hand_number) INCLUDE (hand_id, table_id)'),
      ('public', 'horse_accepted_window_time', 'public.hand_atomic_commits',
       'USING btree (committed_at, hand_id)'),
      ('smarter_private', 'horse_adaptive_statistics_scope', 'smarter_private.horse_adaptive_statistics',
       'USING btree (actor_key, scope_key, partition, origin, observed_at_ms)')
    ) v(sch, ix, tbl, tail)
  LOOP
    -- The original must still be the measured definition: if another lane
    -- changed it, the copy would no longer be a copy.
    IF to_regclass(r.sch || '.' || r.ix) IS NULL
       OR pg_get_indexdef(to_regclass(r.sch || '.' || r.ix))
          IS DISTINCT FROM format('CREATE INDEX %s ON %s %s', r.ix, r.tbl, r.tail) THEN
      RAISE EXCEPTION 'rebuilt_copy_original_drifted: %.% is missing or no longer %', r.sch, r.ix, r.tail;
    END IF;
    -- The copy must be VALID and identical but for its name. An INVALID
    -- leftover of an interrupted build is refused by name, never reused.
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indexrelid = to_regclass(r.sch || '.' || r.ix || '_rebuilt')
         AND i.indisvalid AND i.indisready AND i.indislive
         AND NOT i.indisunique AND NOT i.indisprimary
    ) THEN
      RAISE EXCEPTION 'rebuilt_copy_not_valid: %.%_rebuilt is missing or INVALID', r.sch, r.ix;
    END IF;
    IF pg_get_indexdef(to_regclass(r.sch || '.' || r.ix || '_rebuilt'))
       IS DISTINCT FROM format('CREATE INDEX %s_rebuilt ON %s %s', r.ix, r.tbl, r.tail) THEN
      RAISE EXCEPTION 'rebuilt_copy_definition_differs: %.%_rebuilt', r.sch, r.ix;
    END IF;
  END LOOP;
END $rebuilt_copies$;

COMMIT;
