-- @install-window: daily-maintenance
-- @locks: smarter_private.horse_adaptive_statistics
-- @live-proof: to_regclass('smarter_private.horse_adaptive_statistics_scope_rebuilt') IS NULL AND pg_get_indexdef(to_regclass('smarter_private.horse_adaptive_statistics_scope')) = 'CREATE INDEX horse_adaptive_statistics_scope ON smarter_private.horse_adaptive_statistics USING btree (actor_key, scope_key, partition, origin, observed_at_ms)' AND pg_relation_size(to_regclass('smarter_private.horse_adaptive_statistics_scope')) < 8500000000
--
-- 20261205150338_horse_statistics_scope_index_swaps_to_its_rebuilt_copy
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 15:03:38 UTC.
--
-- THE BLOATED HORSE STATISTICS SCOPE INDEX IS REPLACED BY ITS COMPACT COPY
-- (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
--
-- smarter_private.horse_adaptive_statistics is aged out by the adaptive
-- retention (60.1 M inserts, 38.8 M deletes since 2026-10-04). Its scope
-- index measured 11.05 GB at 38.84% leaf density (pgstatindex, 2026-12-05
-- ~15:15 UTC); 20261205150335 built an exact copy CONCURRENTLY. This file
-- drops the original and gives the copy the original name. About 6.3 GB of
-- index file is unlinked. No row is touched; the learner reads the same
-- (actor_key, scope_key, partition, origin, observed_at_ms) ranges through
-- the same name and definition.
--
-- WINDOW: DROP INDEX needs ACCESS EXCLUSIVE on the table, and every relation
-- in smarter_private is live (smarter_private.ca_live_schemas), so this
-- installs in the daily 04:00 America/Chicago window (CLAUDE.md section 2
-- rule 10). It sets no timeout of its own: the installer bounds it.
--
-- REFUSES (and stays queued, loudly) unless the copy exists, is VALID and is
-- identical to the original but for its name.

BEGIN;

DO $swap_ready$
BEGIN
  IF to_regclass('smarter_private.horse_adaptive_statistics_scope') IS NULL
     OR pg_get_indexdef(to_regclass('smarter_private.horse_adaptive_statistics_scope'))
        IS DISTINCT FROM 'CREATE INDEX horse_adaptive_statistics_scope ON smarter_private.horse_adaptive_statistics USING btree (actor_key, scope_key, partition, origin, observed_at_ms)' THEN
    RAISE EXCEPTION 'swap_original_drifted: smarter_private.horse_adaptive_statistics_scope is missing or changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = to_regclass('smarter_private.horse_adaptive_statistics_scope_rebuilt')
       AND i.indrelid = 'smarter_private.horse_adaptive_statistics'::regclass
       AND i.indisvalid AND i.indisready AND i.indislive
       AND NOT i.indisunique AND NOT i.indisprimary
  ) OR pg_get_indexdef(to_regclass('smarter_private.horse_adaptive_statistics_scope_rebuilt'))
       IS DISTINCT FROM 'CREATE INDEX horse_adaptive_statistics_scope_rebuilt ON smarter_private.horse_adaptive_statistics USING btree (actor_key, scope_key, partition, origin, observed_at_ms)' THEN
    RAISE EXCEPTION 'swap_copy_not_ready: smarter_private.horse_adaptive_statistics_scope_rebuilt is missing, INVALID or not an exact copy (install 20261205150335 first)';
  END IF;
END $swap_ready$;

DROP INDEX smarter_private.horse_adaptive_statistics_scope;
ALTER INDEX smarter_private.horse_adaptive_statistics_scope_rebuilt RENAME TO horse_adaptive_statistics_scope;

COMMIT;
