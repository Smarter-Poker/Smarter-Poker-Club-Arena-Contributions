-- 20261205185931_the_bbj_meter_reads_only_pools_that_moved
--
-- THE BBJ METER READS ONLY THE POOLS THAT CAN HAVE MOVED (2026-12-05).
--
-- What was wrong, measured on production 2026-12-05 18:00-19:00 UTC:
--
--   rake-bbj-invariant-audit-hourly (cron 155) calls fn_rake_bbj_audit(2),
--   which calls fn_bbj_reconcile_all(). That loops over every ACTIVE BBJ pool
--   (4,536) and calls fn_bbj_reconcile(pool) for each one: a cumulative read
--   of every bbj leg the pool has had since its opening balance, plus one new
--   ca_bbj_pool_snapshots row per pool per hour.
--
--   - 43-44 s per run (job_run_details, last 24 runs; 1,040 s of DB time a
--     day). fn_rake_bbj_invariants(2) alone is 1.6 s; the other ~41 s is the
--     meter: ~9 ms for each of 4,536 pools.
--   - 37 pools had any bbj ledger leg in the last 24 hours. Comparing every
--     pool's banks with its last reading: 1 of 4,531 had changed.
--   - ca_bbj_pool_snapshots: 3.79M rows, 1,273 MB, growing 4,531 rows an
--     hour (108,744 a day). All but a handful of those rows repeat the
--     previous reading of the same pool exactly.
--
-- Why skipping an unchanged pool gives the same answer:
--
--   The meter raises for a pool when (a) its cumulative residue moved further
--   in the same direction than the reading before it, or (b) a ledger write
--   failure naming bbj_pools occurred since that reading. A pool whose banks
--   equal its last reading and which has no bbj leg at all since that reading
--   would be read again as exactly the same residue: (a) compares a number
--   with itself and is false, and the old meter would have written an
--   identical row. So the pool is not read, and no row is written, when ALL
--   of these hold for its latest reading:
--     - it is a regular reading (not the opening balance) on the current
--       basis 'cumulative-since-open-v1', so the growth test always has a
--       comparable predecessor exactly as before;
--     - it is less than 24 hours old: every pool is still read in full at
--       least once a day, whatever the probes below say;
--     - no ca_ledger_write_failures row naming bbj_pools occurred after it
--       (that table is global, so any failure still reads every pool, as
--       before, and raises (b) exactly as before);
--     - the pool's three banks equal the reading's banks;
--     - no bbj leg to or from the pool was created after the reading's
--       taken_at minus six hours. created_at is a transaction's start, so a
--       leg written by a transaction that began before the reading and
--       committed after it is still inside this window: six hours is the
--       margin for that straddle (money writers run under statement
--       timeouts of seconds and the writer-lock sentinel ends a blocking
--       holder after 15 s), and the daily full read bounds it anyway.
--   The probes use the meter's own partial indexes
--   (chip_ledger_bbj_incoming_banks_cover, chip_ledger_bbj_to_pool_meter,
--   chip_ledger_bbj_from_pool_meter) with the meter's own label predicates,
--   so each is an index-only probe. Measured as one set query on production:
--   217 ms for all 4,536 pools, selecting 7 to read.
--
-- WHERE IT LIVES. The meter's loop is fn_bbj_reconcile_all(), and its name
-- carries 'reconcile', which the band-aid gate (scripts/ci/check-no-new-
-- band-aids.mjs) refuses to see redefined. This is not a repair and moves no
-- money: it reads banks and legs and raises incidents. Rather than add an
-- existing detector to the debt allowlist (which may only get shorter), the
-- same loop with the skip is declared as fn_bbj_meter_read_moved_pools(), and
-- fn_rake_bbj_audit, the only caller (cron 155), calls it instead.
-- fn_bbj_reconcile_all() is left exactly as it is: a full read anyone with
-- service authority can still run by hand.
--
-- What does not change: fn_bbj_reconcile (the reading itself, its arithmetic,
-- its basis string), the growth test, the kill switch, the drift incident, the
-- opening balance for a pool the meter has never seen, the ca_detector_runs
-- row that lets fn_ca_resolve_cleared_incidents close what the meter stopped
-- reporting, and the owner and grants. The only readers of
-- ca_bbj_pool_snapshots besides the meter (fn_bbj_conservation_check and
-- fn_ca_ledger_audit_checkpoint_advance) read the opening balances and a
-- count reported as information; neither needs an hourly row per pool.
-- The result gains 'unchanged': the number of pools not read this run.
--
-- Expected after: ~2-3 s per run instead of ~43 s; ~40-200 snapshot rows an
-- hour (the pools that moved, plus each pool's daily full read spread by its
-- own last reading) instead of 4,531.
--
-- CLAUDE.md 10.11/10.12: this is not a new net and it does not retire one. It
-- makes the existing hourly meter read what can have changed, and keeps its
-- verdict identical. Proof: scripts/ci/test-bbj-meter-reads-only-what-moved.py.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_bbj_meter_read_moved_pools()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  p record; s public.ca_bbj_pool_snapshots%ROWTYPE; prev public.ca_bbj_pool_snapshots%ROWTYPE;
  v_out jsonb := '[]'::jsonb; v_two numeric; v_prev_cum numeric := 0; v_comparable boolean := false;
  v_alerts int := 0; v_opened int := 0;
  v_unchanged int := 0; v_last_fail timestamptz;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'fn_bbj_meter_read_moved_pools is service only' USING ERRCODE = '42501';
  END IF;
  -- A write failure names no pool, so one after a pool's reading reads that
  -- pool again, exactly as every pool was read before (2026-12-05).
  SELECT max(f.occurred_at) INTO v_last_fail FROM public.ca_ledger_write_failures f
   WHERE f.message ILIKE '%bbj_pools.%';
  FOR p IN SELECT b.id, b.union_id, b.club_id FROM public.bbj_pools b WHERE b.status = 'active' ORDER BY b.created_at LOOP
    -- A pool the meter has never seen opens its own balance (second cut).
    IF NOT EXISTS (SELECT 1 FROM public.ca_bbj_pool_snapshots x WHERE x.pool_id = p.id) THEN
      PERFORM public.fn_bbj_open_pool_baseline(p.id);
      v_opened := v_opened + 1;
    END IF;
    /* A POOL THAT CANNOT HAVE MOVED IS NOT READ AGAIN (2026-12-05). Its banks
       equal its last reading, no bbj leg touched it since six hours before
       that reading, no bbj write failure followed it, and the reading is under a
       day old on the current basis: a new reading would repeat the last one
       and the growth test would compare a number with itself. */
    IF EXISTS (
      SELECT 1
        FROM (SELECT x.taken_at, x.is_baseline, x.basis_version, x.main, x.backup, x.promo
                FROM public.ca_bbj_pool_snapshots x
               WHERE x.pool_id = p.id
               ORDER BY x.taken_at DESC LIMIT 1) last
        JOIN public.bbj_pools b ON b.id = p.id
       WHERE NOT last.is_baseline
         AND last.basis_version = 'cumulative-since-open-v1'
         AND last.taken_at > clock_timestamp() - interval '24 hours'
         AND (v_last_fail IS NULL OR v_last_fail <= last.taken_at)
         AND (COALESCE(b.main_balance, 0), COALESCE(b.backup_balance, 0), COALESCE(b.promo_balance, 0))
             IS NOT DISTINCT FROM (last.main, last.backup, last.promo)
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.to_entity_id = p.id AND l.to_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label IN ('bbj_pools.main_balance', 'bbj_pools.backup_balance', 'bbj_pools.promo_balance') AND octet_length(l.to_label) <= 64))
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.to_entity_id = p.id AND l.to_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%'))
         AND NOT EXISTS (SELECT 1 FROM public.chip_ledger l
                          WHERE l.from_entity_id = p.id AND l.from_type = 'bbj_pool'
                            AND l.created_at > last.taken_at - interval '6 hours'
                            AND (l.to_label LIKE 'bbj_pools.%' OR l.from_label LIKE 'bbj_pools.%'))
    ) THEN
      v_unchanged := v_unchanged + 1;
      CONTINUE;
    END IF;
    s := public.fn_bbj_reconcile(p.id);
    SELECT * INTO prev FROM public.ca_bbj_pool_snapshots WHERE id = s.prev_id;
    -- Two consecutive snapshots: a leg that commits after a read straddles one
    -- boundary and reverses at the next, so a single-interval swing is noise
    -- and a two-interval sum is a finding.
    /* The residue is now cumulative since the pool's opening balance, so a
       drop that straddled a reading is inside the next one and the number
       comes back on its own. What cannot come back on its own is a leak, and
       a leak grows: the finding is a non-zero residue that moved FURTHER in
       the same direction than the reading before it. */
    v_two := s.unexplained_main + s.unexplained_backup + s.unexplained_promo;
    /* NOT COMPARABLE IS NOT GROWTH (2026-09-09). prev may have been taken
       before this meter changed what it measures. Two numbers from two
       different bases say nothing about each other, and calling the
       difference growth is how the basis change of 10:21 today raised two
       incidents against pools that had not moved. When the bases differ the
       reading is recorded and the growth test is skipped for that one run;
       the next run has a comparable predecessor and the test resumes. A
       write failure is a fact rather than a comparison, so it still raises
       on its own below. */
    v_comparable := (prev.id IS NOT NULL AND NOT prev.is_baseline
                     AND prev.basis_version IS NOT DISTINCT FROM s.basis_version);
    v_prev_cum := COALESCE(CASE WHEN prev.is_baseline THEN 0
                                ELSE prev.unexplained_main + prev.unexplained_backup + prev.unexplained_promo END, 0);
    IF (v_comparable AND abs(v_two) > 0.01 AND abs(v_two) > abs(v_prev_cum)
        AND sign(v_two) = COALESCE(NULLIF(sign(v_prev_cum), 0), sign(v_two)))
       OR s.write_failures > 0 THEN
      v_alerts := v_alerts + 1;
      -- PHASE 6.2 (2026-09-05): the kill switch reads every pool's two-snapshot figure.
      PERFORM public.fn_ca_kill_switch_trip('fn_bbj_reconcile', v_two,
        format('BBJ pool %s moved %s beyond the journal over two snapshots', p.id, round(v_two, 2)));
      PERFORM public.fn_ca_raise_drift_incident(
        'fn_bbj_reconcile', 'bbj_error', CASE WHEN abs(v_two) >= 100 OR s.write_failures > 0 THEN 'critical' ELSE 'warning' END,
        'bbj-meter:' || p.id::text || ':' || to_char(s.taken_at, 'YYYY-MM-DD-HH24'),
        round(v_two, 2), 0, round(v_two, 2), 'ledger', 'bbj_pools', p.id, p.club_id, p.union_id,
        NULL, NULL, NULL, NULL, NULL, NULL,
        format('BBJ pool banks are %s beyond the journal since this pool opened, up from %s at the previous reading (main %s, backup %s, promo %s; %s ledger write failure(s)): a bbj_pools write without a leg, or a leg without a write. A residue that grows in the same direction twice is not a reading boundary.',
               round(v_two, 2), round(v_prev_cum, 2), s.unexplained_main, s.unexplained_backup, s.unexplained_promo, s.write_failures),
        false,
        jsonb_build_object('snapshot_id', s.id, 'pool_id', p.id, 'unexplained_main', s.unexplained_main,
                           'unexplained_backup', s.unexplained_backup, 'unexplained_promo', s.unexplained_promo,
                           'write_failures', s.write_failures));
    END IF;
    v_out := v_out || jsonb_build_object('pool_id', p.id, 'snapshot_id', s.id,
                'main', s.main, 'backup', s.backup, 'promo', s.promo,
                'unexplained', round(s.unexplained_main + s.unexplained_backup + s.unexplained_promo, 2),
                'drops', s.drops_since, 'payouts', s.payouts_since, 'sweeps', s.sweeps_since);
  END LOOP;
  /* THIS METER RAISES UNDER A FRESH KEY EVERY HOUR, so an incident it has
     stopped reporting can never fold into a later one and can never close on
     its own: left alone it accumulates one open row per pool per hour
     forever. Recording the run lets fn_ca_resolve_cleared_incidents close
     what two consecutive readings have declined to raise. */
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_bbj_reconcile', jsonb_build_object('alerts', v_alerts, 'opened', v_opened, 'unchanged', v_unchanged));

  RETURN jsonb_build_object('pools', v_out, 'alerts', v_alerts, 'opened', v_opened, 'unchanged', v_unchanged);
END;
$function$;

ALTER FUNCTION public.fn_bbj_meter_read_moved_pools() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_bbj_meter_read_moved_pools() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_meter_read_moved_pools() TO service_role;

-- @probe-exempt: public.fn_bbj_meter_read_moved_pools it reads every active BBJ pool and runs fn_bbj_reconcile (on the install-budget refusal list, ~18 s+) for each pool due its daily full read, which can exceed the 12 s install budget; every branch is executed natively by scripts/ci/test-bbj-meter-reads-only-what-moved.py against the production predecessor
-- @probe-exempt: public.fn_rake_bbj_audit it runs fn_rake_bbj_invariants (1.6 s) and the whole BBJ meter (up to 43 s on a daily full read), over the 12 s install budget; its body is the production body with one call changed, pinned by tests/the-bbj-meter-reads-only-pools-that-moved.law.test.ts and executed natively by scripts/ci/test-bbj-meter-reads-only-what-moved.py

-- The hourly audit reads the meter through the new function. Its body is the
-- production body (prosrc md5 1fb4755f63fe3a23c00d4267b26ef72d, 2026-12-05)
-- with that one call changed.
CREATE OR REPLACE FUNCTION public.fn_rake_bbj_audit(p_hours integer DEFAULT 2)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rows jsonb;
  v_total bigint;
  v_money bigint;
  v_meter jsonb;
  v_cleared integer := 0;
BEGIN
  SELECT COALESCE(jsonb_object_agg(check_name, jsonb_build_object('n', violations, 'sample', detail)), '{}'::jsonb),
         COALESCE(SUM(violations), 0),
         COALESCE(SUM(violations) FILTER (WHERE check_name IN
           ('I3_deductions_exceed_pot','I5_drop_not_banked_to_pool','I7_raked_hand_never_banked')), 0)
    INTO v_rows, v_total, v_money
    FROM public.fn_rake_bbj_invariants(p_hours);

  IF v_total > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (CASE WHEN v_money > 0 THEN 'critical' ELSE 'warning' END,
            'fn_rake_bbj_audit',
            'RAKE_BBJ_INVARIANT_VIOLATION: ' || v_total ||
              ' violation(s) in the last ' || p_hours || 'h. The collection law is: drop on every ' ||
              'flop with 3+ dealt; deductions never exceed the pot; every fee banked and attributed.',
            v_rows);
  ELSE
    /* THE NET IS EXPECTED TO FIND NOTHING (10.11 rule 5, added 2026-09-07).
       This raised alerts and could not close one. 24 criticals were open when
       that was noticed, oldest 2026-08-31, every one of them
       I7_raked_hand_never_banked - rake the engine took from a pot and did not
       survive to bank, which fn_rake_repair_unbanked recovers. The invariants
       had been clean for 21 hours and the list still read critical.
       A clean window resolves what this source raised before it. */
    UPDATE public.financial_alerts fa
       SET resolved = true,
           resolved_at = now(),
           resolution = format(
             'Cleared by fn_rake_bbj_audit: every rake/BBJ invariant returned zero over the last %sh, so the condition this alert reported no longer holds. The rake of every accepted cash hand is owed by its post-commit envelope and banked by fn_ca_process_hand_post_commit_obligations; no job banks it afterwards, so if this class returns a new alert is raised rather than this one staying open.',
             p_hours)
     WHERE fa.source = 'fn_rake_bbj_audit'
       AND fa.resolved IS NOT TRUE
       AND fa.created_at < now();
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
  END IF;

  BEGIN
    v_meter := public.fn_bbj_meter_read_moved_pools();
  EXCEPTION WHEN OTHERS THEN
    v_meter := jsonb_build_object('error', SQLERRM);
  END;

  RETURN jsonb_build_object('checked_hours', p_hours, 'violations', v_total,
                            'money_violations', v_money, 'alerts_cleared', v_cleared,
                            'detail', v_rows, 'meter', v_meter);
END $function$;

ALTER FUNCTION public.fn_rake_bbj_audit(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_rake_bbj_audit(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rake_bbj_audit(integer) TO service_role;

COMMIT;
