-- @live-proof: (SELECT NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('hand-history-compact-vacuum', 'hand-history-compact')) AND EXISTS (SELECT 1 FROM public.hand_history_compaction_policy WHERE id = true AND enabled = false))
-- 20261202031501_retire_unthrottled_hand_history_compact_vacuum.sql
--
-- WHAT WAS WRONG (incident 5dce66d5 cash hand-gap spikes, measured 2026-12-02 02:20-03:05 UTC)
--
-- 1. Migration 20260826020000 scheduled two pg_cron jobs:
--    - hand-history-compact (every 5m): moves tail tuples in public.hand_history
--      so VACUUM can truncate empty tail pages.
--    - hand-history-compact-vacuum (2,12,22,32,42,52 * * * *): runs
--      `VACUUM (SKIP_LOCKED true, TRUNCATE true) public.hand_history`.
--
-- 2. Since 2026-09-18 (hand_history_compaction_policy.updated_at = 2026-09-18 06:15 UTC),
--    public.hand_history carries three permanent BEFORE/AFTER UPDATE triggers
--    (a00_f06_aborted_history, a00_f06_cancelled_preparation,
--    tournament_abort_archived_write). GUARD 2 of sp_compact_hand_history()
--    therefore returns `{"compacted": false, "reason": "update_trigger_present"}`
--    on every single run (19-55 ms no-op). No tail rows have been moved for 2.5 months.
--
-- 3. Yet hand-history-compact-vacuum continued running unconditionally every 10 minutes
--    with Postgres manual vacuum_cost_delay = 0 ms (100% unthrottled I/O, unlike
--    autovacuum which already vacuums public.hand_history continuously (28,442 runs,
--    n_dead_tup = 0) at autovacuum_vacuum_cost_delay = 2 ms). On the 56 GB table
--    (16 GB heap, 10 GB indexes, 30 GB TOAST), each unthrottled manual VACUUM took
--    5,075-33,123 ms (33.1 seconds at 03:02:00 UTC), causing simultaneous 2.8-4.2 s
--    CashNextHandStart.breach stalls across 4-5 cash tables at :32:03, :42:03..05,
--    :52:04, and :02:03..05 (driving fn_ca_hand_gap_watch cash unintended_p95_ms from
--    2-14 ms in non-vacuum windows up to 267-1,277 ms in vacuum windows), EventDbBulkhead
--    60/60 saturation across concurrent MTTs, and 3x-5.5x slowdowns in daily-missions-outbox
--    and ca-promo-profit-hourly-sweep.
--
-- WHAT THIS CHANGES
--
-- Executes the exact rollback authored in 20260826020000:
--   1. Sets public.hand_history_compaction_policy.enabled = false, resume_page = NULL.
--   2. Unschedules hand-history-compact-vacuum and hand-history-compact from cron.job.
--   3. Preserves autovacuum on public.hand_history (throttled at 2 ms cost delay).
--
-- One transaction, zero DDL, bounded install budget.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

UPDATE public.hand_history_compaction_policy
   SET enabled     = false,
       resume_page = NULL,
       note        = 'Retired 2026-12-02 (migration 20261202031501): sp_compact_hand_history has been a no-op since 2026-09-18 (update_trigger_present), while unthrottled hand-history-compact-vacuum (vacuum_cost_delay=0) stalled cash hand gaps 2.8-4.2s every 10 minutes. Autovacuum maintains public.hand_history continuously.',
       updated_at  = now()
 WHERE id = true;

SELECT cron.unschedule('hand-history-compact-vacuum')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'hand-history-compact-vacuum');

SELECT cron.unschedule('hand-history-compact')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'hand-history-compact');

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM cron.job
     WHERE jobname IN ('hand-history-compact-vacuum', 'hand-history-compact')
  ) THEN
    RAISE EXCEPTION 'hand_history_compact_jobs_still_scheduled';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.hand_history_compaction_policy
     WHERE id = true AND (enabled IS DISTINCT FROM false OR resume_page IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'hand_history_compaction_policy_not_disabled';
  END IF;
END
$verify$;

COMMIT;
