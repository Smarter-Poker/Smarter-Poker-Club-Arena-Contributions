-- 20261207181150_spin_health_reads_a_days_adjustments_by_index
--
-- WHY: the World Hub's spin-sweep cron (every 15 minutes) reads
-- v_spin_reserve_health. The view's shortfall part asks for one day of
-- kind = 'adjustment' rows in spin_reserve_ledger, and the only index carrying
-- created_at leads with club_id, so Postgres walked all 1.1M entries of it to
-- find none. Measured on production 2026-12-07 18:11 UTC: 7,142 ms, 7,126 ms of
-- it in that one scan, against the service role's 8 s statement timeout. The
-- 18:07 run answered 500 after 11.2 s, before its heartbeat is written; the last
-- heartbeat recorded is 2026-10-01.
--
-- WHAT: a partial index holding only the adjustment rows (about 0.2% of the
-- table). Built CONCURRENTLY, so no Spin booking waits. No row is written.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_spin_reserve_ledger_adjustment_time') AND i.indisvalid AND i.indisready AND i.indislive)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_spin_reserve_ledger_adjustment_time ON public.spin_reserve_ledger USING btree (created_at) WHERE (kind = 'adjustment'::text);

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $index_is_valid$
BEGIN
  -- An INVALID leftover of an interrupted build is refused, never accepted.
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = to_regclass('public.idx_spin_reserve_ledger_adjustment_time')
       AND i.indisvalid AND i.indisready AND i.indislive
       AND pg_get_indexdef(i.indexrelid) = 'CREATE INDEX idx_spin_reserve_ledger_adjustment_time ON public.spin_reserve_ledger USING btree (created_at) WHERE (kind = ''adjustment''::text)'
  ) THEN
    RAISE EXCEPTION 'idx_spin_reserve_ledger_adjustment_time is missing, invalid or not the reviewed definition';
  END IF;
END $index_is_valid$;

COMMIT;
