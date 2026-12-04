-- 20261203195114_hand_fact_projection_receipts_are_pruned_once_their_hand_s_a.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A HAND FACT PROJECTION RECEIPT LEAVES WITH ITS HAND'S ATOMIC COMMIT
-- (2026-12-03, owner order: "WE ARE GETTING KILLED WITH SUPABASE BILLING").
--
-- WHAT WAS MEASURED (production, 2026-12-03 19:42 UTC, read-only):
--   pg_database_size 2,026 GB. Every large per-hand relation was checked for
--   what it is, who reads it, and what guards it (triggers, foreign keys,
--   reconcile/proof readers). The full table-by-table decision is in
--   docs/changelog/2026-12-03-per-hand-table-retention-audit.md; summary:
--
--   PRUNED HERE
--   * public.ca_hand_fact_projection_receipts (7.9 GB, 37.6 M rows, no
--     triggers, no foreign keys, not in any publication, never deleted).
--     It is the idempotency fence of public.ca_project_hand_stats_facts: the
--     projection reads hand_atomic_commits.post_commit_payload FIRST and
--     returns stats_facts_unavailable when that row is gone, before it ever
--     reads or writes a receipt. So once a hand's atomic commit is gone the
--     receipt guards nothing - no replay can add facts, transfers or horse
--     daily rollups for that hand again. The only other reader,
--     ca_stats_operational_quality(), joins outbox -> atomic commit ->
--     receipt, so a receipt without a commit is invisible to it too.
--     About 30 M receipts (every hand projected before ~2026-11-03 whose
--     atomic commit sp_prune_hand_history already removed) are dead today.
--   * Window: the same as the hand it belongs to. A receipt is deleted only
--     when (a) it is older than hand_history_retention_policy.horse_retention_days
--     (the live 8-day rule), (b) public.hand_atomic_commits holds no row for
--     its hand_id, and (c) public.hand_projection_outbox holds no row for it.
--     sp_prune_hand_history deletes atomic commits only for horse-only hands
--     after that window; a hand a human was dealt into keeps its commit, and
--     therefore its receipt, under the live human rule (kept). No new
--     horse/human asymmetry is introduced (CLAUDE.md 10.5): the receipt
--     simply follows its hand.
--
--   KEPT, AND WHY (none of these is touched by anything in this file)
--   * Immutable by design - a trigger refuses DELETE/TRUNCATE and the guard is
--     never disabled to prune: union_pnl_inventory_events (139 GB),
--     cash_hand_provenance_receipts (136 GB), smarter_private.hand_submissions
--     (126 GB), horse_retained_stats_basis (65 GB), accounting_cash_rake_sources
--     (55 GB), hand_submission_disposals (52 GB),
--     horse_adaptive_disposal_certificates (51 GB), accepted_hand_rosters
--     (44 GB), cash_hand_participant_manifests (38 GB), f06_hand_permits,
--     hand_submission_dispositions, union_pnl_inventory_seal_build_rows.
--   * settlement_idempotency_keys (97 GB): read by fn_ca_quick_reconcile,
--     fn_ca_auto_reconcile_tick, the union P&L proofs and every
--     source-correction proof; certified horse keys are refused DELETE by
--     horse_settlement_key_guard. A reconcile input is never pruned.
--   * Money of record: chip_ledger, ca_settlements' ledger rows, rake_*,
--     agent_commissions, union_pnl_*, accounting_*, tournament_* receipts,
--     bbj_*, wallet_* - never pruned.
--   * ca_hand_facts (138 GB) and ca_hand_transfers (29 GB): every player's
--     lifetime stats and Nemesis panel; DELETE triggers on ca_hand_facts
--     decrement member/club rollups. Horse fact cards are already compacted
--     by fn_prune_ca_hand_facts. Deleting horse rows would be a horse/human
--     stats asymmetry 10.5 forbids.
--   * horse_adaptive_batch_hand_membership (46 GB) and
--     horse_adaptive_observation_fences (20 GB): replay fences of the exact
--     sufficient statistics (ADAPTIVE_JOURNAL_OBSERVATION_CONFLICT); no
--     bounded replay horizon is provable, so they stay.
--   * solved_spots_gold (80 GB): solver output, not per-hand.
--   * Already pruned by existing jobs, unchanged: hand_history and
--     hand_atomic_commits (sp_prune_hand_history), hand_state_snapshots,
--     ca_settlements, ca_hand_player_idx, horse_adaptive_observation_journal,
--     horse_adaptive_statistics, daily_challenge_progress_events (45 days,
--     longer than the 35-day accepted event horizon), cash_cluster_events,
--     ca_hand_financial_facts and the horse hole-card audit table.
--
-- HOW IT RUNS (same family as sp_prune_hand_history):
--   * public.fn_ca_prune_hand_fact_projection_receipts(p_batch, p_dry_run):
--     owner-only SECURITY DEFINER. Returns at once while the platform is
--     frozen (fn_platform_frozen) or while the retention lanes
--     (advisory 530090,2 / 530090,1, shared) are held, exactly as the
--     hand_history pruner does. Reads at most p_batch (cap 5000) receipts in
--     projected_at order from a resumable cursor through the existing
--     ca_hand_fact_projection_receipts_projected_at_idx, checks each against
--     the unique hand_atomic_commits(hand_id) index and the outbox, and
--     deletes the dead ones by primary key, locking only that page with
--     SKIP LOCKED. One short statement per page: no long transaction, no
--     table lock, nothing for fn_ca_writer_lock_sentinel to cancel.
--   * The cursor (smarter_private.hand_fact_projection_receipt_retention_cursor,
--     no foreign key, CLAUDE.md section 2 rule 7) wraps to the oldest
--     receipt when a pass reaches the retention cutoff, so receipts whose
--     commit is pruned later are picked up by the next pass.
--   * p_dry_run=true reports what a page would delete and writes nothing
--     (cursor included). The probe below uses it.
--   * cron ca-hand-fact-projection-receipts-retention every minute with a
--     3000-row page: up to ~4.3 M rows a day, so the ~30 M backlog drains in
--     about a week and steady state keeps pace with the hand_history pruner.
--
-- Deleting rows does not shrink the Supabase disk: Postgres reuses the space
-- for new rows. Reclaiming it needs a rewrite (pg_repack) inside a
-- maintenance window, then a manual disk-size reduction; see the changelog.
--
-- periodic-work: retention only. Pruning receipts whose hand is already gone
-- is the product (CLAUDE.md 10.12); nothing upstream fails that this hides.
--
-- @live-proof: to_regprocedure('public.fn_ca_prune_hand_fact_projection_receipts(integer,boolean)') IS NOT NULL AND to_regclass('smarter_private.hand_fact_projection_receipt_retention_cursor') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND active AND command LIKE '%fn_ca_prune_hand_fact_projection_receipts(3000)%')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS smarter_private.hand_fact_projection_receipt_retention_cursor (
  singleton       boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  resume_after    timestamptz,
  pass_started_at timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE smarter_private.hand_fact_projection_receipt_retention_cursor ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON smarter_private.hand_fact_projection_receipt_retention_cursor
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE smarter_private.hand_fact_projection_receipt_retention_cursor IS
  'Resume point of public.fn_ca_prune_hand_fact_projection_receipts. No foreign key by design (CLAUDE.md section 2 rule 7).';

CREATE OR REPLACE FUNCTION public.fn_ca_prune_hand_fact_projection_receipts(
  p_batch integer DEFAULT 3000,
  p_dry_run boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '20s'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_batch integer := LEAST(GREATEST(COALESCE(p_batch, 3000), 1), 5000);
  v_days integer;
  v_cutoff timestamptz;
  v_after timestamptz;
  v_pass timestamptz;
  v_scanned integer := 0;
  v_reached timestamptz;
  v_doomed uuid[];
  v_candidates integer := 0;
  v_deleted integer := 0;
  v_more boolean;
BEGIN
  -- Retention never works while the platform is frozen.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN
    RETURN jsonb_build_object('status', 'frozen', 'deleted', 0, 'dry_run', p_dry_run);
  END IF;
  -- The same shared retention lanes as sp_prune_hand_history: a waiting
  -- fixture or the maintenance/settlement owner makes this run step aside.
  IF pg_catalog.pg_try_advisory_xact_lock_shared(530090, 2) IS NOT TRUE
     OR pg_catalog.pg_try_advisory_xact_lock_shared(530090, 1) IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'lane_busy', 'deleted', 0, 'dry_run', p_dry_run);
  END IF;

  -- The receipt's window is its hand's: the live horse retention rule.
  SELECT GREATEST(COALESCE(p.horse_retention_days, 8), 1)
    INTO v_days
    FROM public.hand_history_retention_policy p
   LIMIT 1;
  v_days := COALESCE(v_days, 8);
  v_cutoff := now() - make_interval(days => v_days);

  IF p_dry_run THEN
    SELECT c.resume_after, c.pass_started_at INTO v_after, v_pass
      FROM smarter_private.hand_fact_projection_receipt_retention_cursor c
     WHERE c.singleton;
  ELSE
    INSERT INTO smarter_private.hand_fact_projection_receipt_retention_cursor (singleton)
    VALUES (true) ON CONFLICT DO NOTHING;
    SELECT c.resume_after, c.pass_started_at INTO v_after, v_pass
      FROM smarter_private.hand_fact_projection_receipt_retention_cursor c
     WHERE c.singleton
       FOR UPDATE;
  END IF;
  IF v_pass IS NULL THEN
    v_after := NULL;
    v_pass := clock_timestamp();
  END IF;

  -- One bounded page in projected_at order. A receipt is dead only when its
  -- hand's atomic commit is gone (the projection then refuses before it
  -- reads a receipt) and no outbox row can project the hand again.
  WITH page AS MATERIALIZED (
    SELECT r.hand_id, r.projected_at
      FROM public.ca_hand_fact_projection_receipts r
     WHERE r.projected_at < v_cutoff
       AND r.projected_at > COALESCE(v_after, '-infinity'::timestamptz)
     ORDER BY r.projected_at
     LIMIT v_batch
  )
  SELECT count(*)::integer,
         max(pg.projected_at),
         array_agg(pg.hand_id) FILTER (
           WHERE NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits c
                              WHERE c.hand_id = pg.hand_id)
             AND NOT EXISTS (SELECT 1 FROM public.hand_projection_outbox o
                              WHERE o.hand_id = pg.hand_id))
    INTO v_scanned, v_reached, v_doomed
    FROM page pg;

  v_candidates := COALESCE(cardinality(v_doomed), 0);
  -- A short page means the pass reached the cutoff: wrap to the oldest
  -- receipt so hands pruned since are found by the next pass.
  v_more := v_scanned >= v_batch;

  IF p_dry_run THEN
    RETURN jsonb_build_object('status', 'dry_run', 'dry_run', true,
      'scanned', v_scanned, 'would_delete', v_candidates, 'deleted', 0,
      'retention_days', v_days, 'cutoff', v_cutoff,
      'resume_after', v_after, 'reached', v_reached, 'more', v_more);
  END IF;

  IF v_candidates > 0 THEN
    DELETE FROM public.ca_hand_fact_projection_receipts r
     WHERE r.hand_id IN (
             SELECT l.hand_id
               FROM public.ca_hand_fact_projection_receipts l
              WHERE l.hand_id = ANY (v_doomed)
                FOR UPDATE SKIP LOCKED)
       AND r.projected_at < v_cutoff
       AND NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits c
                        WHERE c.hand_id = r.hand_id)
       AND NOT EXISTS (SELECT 1 FROM public.hand_projection_outbox o
                        WHERE o.hand_id = r.hand_id);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
  END IF;

  UPDATE smarter_private.hand_fact_projection_receipt_retention_cursor
     SET resume_after = CASE WHEN v_more THEN v_reached END,
         pass_started_at = CASE WHEN v_more THEN v_pass END,
         updated_at = clock_timestamp()
   WHERE singleton;

  RETURN jsonb_build_object('status', 'ok', 'dry_run', false,
    'scanned', v_scanned, 'deleted', v_deleted,
    'retention_days', v_days, 'cutoff', v_cutoff,
    'resume_after', CASE WHEN v_more THEN v_reached END, 'more', v_more);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_hand_fact_projection_receipts(integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.fn_ca_prune_hand_fact_projection_receipts(integer, boolean) IS
  'Owner-only retention for public.ca_hand_fact_projection_receipts: deletes, at most 5000 per call, receipts older than hand_history_retention_policy.horse_retention_days whose hand has no hand_atomic_commits row and no hand_projection_outbox row. p_dry_run reports and writes nothing.';

SELECT cron.schedule(
  'ca-hand-fact-projection-receipts-retention',
  '* * * * *',
  $cron$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(3000);$cron$
);

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_ca_prune_hand_fact_projection_receipts(integer,boolean)'::regprocedure
       AND p.prosecdef
       AND pg_get_userbyid(p.proowner) = 'postgres'
       AND p.proconfig @> ARRAY['statement_timeout=20s', 'lock_timeout=1s']
       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'HAND_FACT_RECEIPT_PRUNER_SHAPE';
  END IF;
  IF (SELECT count(*) FROM cron.job
       WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND active) <> 1 THEN
    RAISE EXCEPTION 'HAND_FACT_RECEIPT_RETENTION_JOB';
  END IF;
END $verify$;

-- @probe-for: public.fn_ca_prune_hand_fact_projection_receipts
DO $probe$
BEGIN
  -- Dry run only: reads one ten-row page, deletes nothing, moves no cursor.
  PERFORM public.fn_ca_prune_hand_fact_projection_receipts(10, true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
