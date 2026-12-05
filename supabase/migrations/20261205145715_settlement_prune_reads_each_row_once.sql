-- 20261205145715_settlement_prune_reads_each_row_once
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 14:57:15 UTC.
--
-- THE SETTLEMENT PRUNE READS EACH ROW ONCE (2026-12-05, Supabase cost
-- programme round 2, lane per-hand-writes). Full account:
-- docs/changelog/2026-12-05-per-hand-settlement-writes.md.
--
-- WHY. Every hand writes one public.ca_settlements row and then moves it
-- through six states inside the same transaction (open, locked_for_calculation,
-- calculated, validated, ledger_posted, post_commit_verified, final). Measured
-- on production 2026-12-05 14:45-14:47 UTC: 170 inserts, 1,020 updates and 0
-- HOT updates in 107 s; since 2026-10-04, 39.2M inserts, 235.3M updates, 0
-- HOT. None of the six updates can be HOT because the partial index
-- idx_ca_settlements_final_updated_at has state in its predicate, so each
-- update writes a new entry into all five indexes (25 extra index tuples per
-- hand, and the dead entries 20261012113438 measured in the burn-in gate).
-- The follow-up window migration 20261205145717 drops that index; then no
-- index of ca_settlements names a column the chain changes (updated_at is
-- stamped with now(), which is the insert's own value inside the transaction)
-- and the chain stays on its page.
--
-- The index has one reader that needs it: this prune. It takes the oldest
-- 'final' hand_stacks rows by updated_at, and 'failed' rows are never pruned,
-- so they collect at the old end of updated_at: 145,855 of the oldest 200,000
-- rows older than 30 days were not final (read 2026-12-05 15:00 UTC). Without
-- the partial index every run would walk that whole head again.
--
-- WHAT THIS CHANGES. The prune keeps a cursor (smarter_private.
-- ca_settlements_prune_cursor, one row) at the newest (updated_at, id) it has
-- read, and each run reads the next p_batch rows past it in that order,
-- deletes the ones that are hand_stacks and final, and moves the cursor to
-- the last row read. A row it skips can only become prunable by a new
-- transition, and every transition stamps updated_at := now()
-- (fn_ca_settlement_transition_guard), far ahead of a cursor that never
-- passes now() - 30 days; 'final' is terminal. So nothing prunable is left
-- behind and nothing is read twice. Retention period, the hand_stacks-only
-- rule (20261107133350, evidence is not cache), the 7-day floor, the freeze
-- check and the batch size are unchanged. The cursor table has no foreign key
-- (CLAUDE.md section 2 rule 7).
--
-- @replaces-md5: public.sp_prune_ca_settlements(integer,integer)=8c896538040b6091ab70e40ab12ab5bc
-- @live-proof: (SELECT position('ca_settlements_prune_cursor' IN pg_get_functiondef('public.sp_prune_ca_settlements(integer,integer)'::regprocedure)) > 0 AND to_regclass('smarter_private.ca_settlements_prune_cursor') IS NOT NULL)

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE smarter_private.ca_settlements_prune_cursor (
  singleton          boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  scanned_through_at timestamptz,
  scanned_through_id uuid,
  moved_at           timestamptz
);
COMMENT ON TABLE smarter_private.ca_settlements_prune_cursor IS
  'Newest (updated_at, id) of public.ca_settlements that sp_prune_ca_settlements has read. Every row at or before it was either deleted or is not prunable until a new transition stamps it with a newer updated_at. One row; no foreign key.';
ALTER TABLE smarter_private.ca_settlements_prune_cursor ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_settlements_prune_cursor FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sp_prune_ca_settlements(p_batch integer DEFAULT 5000, p_retain_days integer DEFAULT 30)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  DECLARE
    v_deleted integer := 0;
    v_cutoff  timestamptz;
    v_after_at timestamptz;
    v_after_id uuid;
    v_last_at timestamptz;
    v_last_id uuid;
  BEGIN
    IF p_batch IS NULL OR p_batch <= 0 THEN
      RAISE EXCEPTION 'sp_prune_ca_settlements: p_batch must be positive, got %', p_batch;
    END IF;

    -- A retention window shorter than a week is almost certainly a typo, and this
    -- function deletes irreversibly. Refuse rather than obey.
    IF p_retain_days IS NULL OR p_retain_days < 7 THEN
      RAISE EXCEPTION
        'sp_prune_ca_settlements: refusing a retention window of % days. Settlement history is evidence; if you really mean to shorten it, change the default here in a migration that says why.',
        p_retain_days;
    END IF;

    -- Never move anything while the platform is frozen for the maintenance break.
    IF public.fn_platform_frozen() THEN
      RETURN 0;
    END IF;

    v_cutoff := now() - make_interval(days => p_retain_days);

    -- THE PRUNE READS EACH ROW ONCE (2026-12-05). 'failed' rows are kept and
    -- collect at the old end of updated_at; the cursor is the newest row
    -- already read, so a run never walks them again. A skipped row becomes
    -- prunable only through a new transition, which stamps updated_at :=
    -- now(), far ahead of the cursor.
    INSERT INTO smarter_private.ca_settlements_prune_cursor (singleton)
    VALUES (true) ON CONFLICT (singleton) DO NOTHING;
    SELECT c.scanned_through_at, c.scanned_through_id
      INTO v_after_at, v_after_id
      FROM smarter_private.ca_settlements_prune_cursor c
     WHERE c.singleton
       FOR UPDATE;

    WITH scanned AS MATERIALIZED (
      SELECT s.ctid, s.id, s.updated_at, s.settlement_type, s.state
        FROM public.ca_settlements s
       WHERE s.updated_at < v_cutoff
         AND (v_after_at IS NULL
              OR (s.updated_at >= v_after_at
                  AND (s.updated_at, s.id) > (v_after_at, v_after_id)))
       ORDER BY s.updated_at, s.id
       LIMIT p_batch
    ), last_read AS (
      SELECT x.updated_at, x.id
        FROM scanned x
       ORDER BY x.updated_at DESC, x.id DESC
       LIMIT 1
    ), doomed AS (
      DELETE FROM public.ca_settlements s
       USING scanned d
      -- EVIDENCE IS NOT CACHE (2026-11-07). This prune used to take any
      -- state='final' row, which is how it deleted Midway's union_rakeback_close
      -- for the already-paid week 2026-09-21..28 and froze the weekly close
      -- behind a book nothing could ever prove again. hand_stacks is the only
      -- high-volume per-hand type and the only reason this function exists; a
      -- weekly union close is the permanent proof that money moved and is never
      -- retention-eligible. Adding a settlement type? It is NOT pruned here
      -- unless it is per-hand churn and losing it costs nobody any evidence.
       WHERE s.ctid = d.ctid
         AND d.settlement_type = 'hand_stacks'
         AND d.state = 'final'
         AND s.settlement_type = 'hand_stacks'
         AND s.state = 'final'
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM doomed), l.updated_at, l.id
      INTO v_deleted, v_last_at, v_last_id
      FROM (SELECT 1) one
      LEFT JOIN last_read l ON true;

    IF v_last_at IS NOT NULL THEN
      UPDATE smarter_private.ca_settlements_prune_cursor
         SET scanned_through_at = v_last_at,
             scanned_through_id = v_last_id,
             moved_at = now()
       WHERE singleton;
    END IF;

    RETURN COALESCE(v_deleted, 0);
  END;
  $function$;

-- The prune is a pg_cron job; no browser role may run it (production holds
-- postgres and service_role only, and CREATE OR REPLACE keeps that ACL).
REVOKE ALL ON FUNCTION public.sp_prune_ca_settlements(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_ca_settlements(integer, integer) TO service_role;

-- @probe-for: public.sp_prune_ca_settlements
DO $probe$
BEGIN
  PERFORM public.sp_prune_ca_settlements(1, 30);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $prove$
DECLARE
  v_def text := pg_get_functiondef('public.sp_prune_ca_settlements(integer,integer)'::regprocedure);
BEGIN
  IF position('smarter_private.ca_settlements_prune_cursor' IN v_def) = 0
     OR position('settlement_type = ''hand_stacks''' IN v_def) = 0
     OR position('p_retain_days < 7' IN v_def) = 0
     OR position('fn_platform_frozen()' IN v_def) = 0 THEN
    RAISE EXCEPTION 'SETTLEMENT_PRUNE_CURSOR_NOT_INSTALLED: the prune lost its cursor, its hand_stacks rule, its floor or its freeze check';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'smarter_private.ca_settlements_prune_cursor'::regclass) IS NOT TRUE THEN
    RAISE EXCEPTION 'SETTLEMENT_PRUNE_CURSOR_NOT_INSTALLED: the cursor table must carry row level security';
  END IF;
END
$prove$;

COMMIT;
