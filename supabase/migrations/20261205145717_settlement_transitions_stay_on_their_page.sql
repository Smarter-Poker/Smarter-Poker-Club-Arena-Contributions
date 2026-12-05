-- @install-window: daily-maintenance
-- @locks: public.ca_settlements
-- @live-proof: (SELECT to_regclass('public.idx_ca_settlements_final_updated_at') IS NULL AND (SELECT reloptions FROM pg_class WHERE oid = 'public.ca_settlements'::regclass) @> ARRAY['fillfactor=50'])
-- 20261205145717_settlement_transitions_stay_on_their_page
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 14:57:17 UTC.
--
-- A HAND'S SETTLEMENT TRANSITIONS STAY ON THEIR PAGE (2026-12-05, Supabase
-- cost programme round 2, lane per-hand-writes). Full account:
-- docs/changelog/2026-12-05-per-hand-settlement-writes.md.
--
-- WHY. Every hand inserts one public.ca_settlements row and updates it six
-- times in the same transaction (open -> locked_for_calculation -> calculated
-- -> validated -> ledger_posted -> post_commit_verified -> final). Production
-- 2026-12-05 14:45-14:47 UTC: 170 inserts, 1,020 updates, 0 HOT updates; since
-- 2026-10-04: 39.2M inserts, 235.3M updates, 0 HOT. An update can only be HOT
-- (heap-only: no new index entries) when no index names a column it changes.
-- idx_ca_settlements_final_updated_at is (updated_at) WHERE state = 'final',
-- and every transition changes state, so all six updates write a new entry
-- into each of the table's indexes: 25 index tuples per hand that are dead
-- before the transaction commits, the 15 GB unique (settlement_type,
-- external_ref) index among them. updated_at does not block HOT: the
-- transition guard stamps now(), the same value the insert wrote in the same
-- transaction.
--
-- WHAT THIS CHANGES.
--   1. Drops idx_ca_settlements_final_updated_at. Its readers: the prune,
--      which reads by cursor since 20261205145715 (asserted below), the
--      hourly burn-in gate and fn_settlement_health, which count about one
--      hour of rows through idx_ca_settlements_updated_at (kept). No
--      remaining index names state, totals or error_detail.
--   2. fillfactor 50, so a new row lands on a page with room for its six
--      transition versions (about 590 bytes each) and the chain stays HOT;
--      later reads of the page prune the dead versions in place. The table
--      holds about 7 GB of live rows in 18 GB of heap, so this costs no new
--      space. Existing pages are not rewritten.
-- No function, row, ACL or money path changes. Both statements need the
-- table's lock (ACCESS EXCLUSIVE for the drop), and every hand writes
-- ca_settlements, so this file installs in the 04:00 break.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
BEGIN
  IF position('smarter_private.ca_settlements_prune_cursor' IN
       pg_get_functiondef('public.sp_prune_ca_settlements(integer,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'SETTLEMENT_PRUNE_NOT_ON_CURSOR: 20261205145715 must be installed first; the old prune needs idx_ca_settlements_final_updated_at';
  END IF;
END
$pre$;

DROP INDEX IF EXISTS public.idx_ca_settlements_final_updated_at;

ALTER TABLE public.ca_settlements SET (fillfactor = 50);

DO $post$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(ix.relname, ', ') INTO v_bad
    FROM pg_index i
    JOIN pg_class ix ON ix.oid = i.indexrelid
   WHERE i.indrelid = 'public.ca_settlements'::regclass
     AND EXISTS (
       SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = i.indrelid
          AND a.attname IN ('state', 'totals', 'error_detail')
          AND (a.attnum = ANY (i.indkey::int2[])
               OR pg_get_expr(i.indpred, i.indrelid) ~ ('\m' || a.attname || '\M')
               OR pg_get_expr(i.indexprs, i.indrelid) ~ ('\m' || a.attname || '\M')));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'SETTLEMENT_CHAIN_NOT_HOT: index(es) % still name a column the settlement transitions change', v_bad;
  END IF;
  IF to_regclass('public.idx_ca_settlements_updated_at') IS NULL THEN
    RAISE EXCEPTION 'SETTLEMENT_CHAIN_NOT_HOT: idx_ca_settlements_updated_at, which the gate and health check read, is missing';
  END IF;
END
$post$;

COMMIT;
