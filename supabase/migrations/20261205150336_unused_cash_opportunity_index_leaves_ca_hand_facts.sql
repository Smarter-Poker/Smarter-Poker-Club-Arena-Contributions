-- @install-window: daily-maintenance
-- @locks: public.ca_hand_facts
-- @live-proof: to_regclass('public.idx_ca_hand_facts_user_cash_opportunities') IS NULL AND to_regclass('public.ca_hand_facts_cash_member_time_cover') IS NOT NULL AND to_regclass('public.idx_ca_hand_facts_user_time') IS NOT NULL
--
-- 20261205150336_unused_cash_opportunity_index_leaves_ca_hand_facts
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 15:03:36 UTC.
--
-- AN INDEX NO QUERY HAS READ IN SIXTY DAYS LEAVES THE HAND FACTS TABLE
-- (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
--
-- WHAT WAS MEASURED (production, 2026-12-05 ~15:00 UTC, read-only):
--   idx_ca_hand_facts_user_cash_opportunities
--     ON public.ca_hand_facts (user_id, played_at DESC, club_id)
--     WHERE tournament_id IS NULL AND three_bet_opportunity IS NOT NULL
--   5.34 GB. pg_stat_all_indexes.idx_scan = 0 and last_idx_scan NULL since
--   the 2026-10-04 postmaster start (pg_stat_database.stats_reset is NULL,
--   so the counters were never reset), and public.index_usage_snapshots
--   (taken every two hours) shows max idx_scan 0 from 2026-10-06 06:41 to
--   2026-12-05 14:41 UTC: sixty days, eight weekly closes, zero reads.
--   It is not unique, backs no constraint, is not a replica identity.
--
--   ca_hand_facts takes ~one insert per seat per hand (147 M inserts and
--   88 M updates since 2026-10-04), so every one of those also wrote this
--   index: pure write and WAL cost, plus 5.34 GB of disk.
--
--   The cash opportunity readers (20261003140344) still have the same keys
--   available: ca_hand_facts_cash_member_time_cover (user_id, played_at)
--   WHERE tournament_id IS NULL, 8.2 M scans, and idx_ca_hand_facts_user_time
--   (user_id, played_at DESC), 29.5 M scans. The planner chose those every
--   time; it never chose this one.
--
--   Repository search: the name appears only in its creating migration,
--   supabase/bootstrap (a schema snapshot) and a static catalog fixture
--   (scripts/ci/fixtures/rakeback-cascade-real-runner/union-close-relations.json)
--   that no test compares against production. No function, law test or
--   constraint names it. Claimed in /home/claude/swarm-index-claims.md.
--
-- WINDOW: DROP INDEX needs ACCESS EXCLUSIVE on ca_hand_facts, which every
-- hand writes, so this installs in the daily 04:00 America/Chicago window
-- (CLAUDE.md section 2 rule 10). DROP INDEX unlinks the file; it does no scan.
-- It sets no timeout of its own: the installer bounds it.

BEGIN;

DO $unused$
BEGIN
  -- Refuse if the planner has started using it since it was measured, or if
  -- the index it falls back to is gone.
  IF EXISTS (
    SELECT 1 FROM pg_stat_all_indexes s
     WHERE s.indexrelid = to_regclass('public.idx_ca_hand_facts_user_cash_opportunities')
       AND s.idx_scan > 0
  ) THEN
    RAISE EXCEPTION 'cash_opportunity_index_now_used: idx_ca_hand_facts_user_cash_opportunities has scans; re-judge before dropping';
  END IF;
  IF to_regclass('public.ca_hand_facts_cash_member_time_cover') IS NULL
     OR to_regclass('public.idx_ca_hand_facts_user_time') IS NULL THEN
    RAISE EXCEPTION 'cash_opportunity_fallback_missing: the covering user/time indexes are gone';
  END IF;
END $unused$;

DROP INDEX IF EXISTS public.idx_ca_hand_facts_user_cash_opportunities;

COMMIT;
