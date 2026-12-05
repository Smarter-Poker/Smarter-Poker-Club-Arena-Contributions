-- 20261205150334_empty_launch_archive_index_returns_its_space
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 15:03:34 UTC.
--
-- AN EMPTY TABLE'S 3.2 GB PRIMARY KEY GIVES ITS SPACE BACK
-- (2026-12-05, Supabase cost programme round 2, lane storage-reclaim).
--
-- WHAT WAS MEASURED (production, 2026-12-05 ~15:00 UTC, read-only):
--   public.ca_launch_accounting_archives holds 0 rows and a 0-byte heap, yet
--   its primary key ca_launch_accounting_archives_pkey is 3,229,736,960 bytes.
--   pg_stat_all_tables: n_tup_ins 16,334,698, n_tup_del 0, n_live_tup 0 since
--   the 2026-10-04 restart. The scoped club launch reset
--   (20261012181905) archives every scoped money row into this table inside
--   its own transaction; a run of ~16 M archived rows rolled back. Vacuum
--   truncated the heap to nothing, but a btree never gives pages back to the
--   operating system, so the index kept 3.2 GB of disk for zero entries. The
--   index has had 0 scans in 60 days of index_usage_snapshots.
--
-- WHAT THIS CHANGES:
--   REINDEX INDEX rebuilds the primary key from the (empty) heap. The new
--   index is a few pages; the old 3.2 GB file is unlinked at COMMIT.
--   Nothing about the table, its rows (there are none), its immutability
--   trigger launch_accounting_archive_immutable, its grants or its definition
--   changes. No row is written, read for money or deleted.
--
-- LOCKS: REINDEX takes SHARE on the table and ACCESS EXCLUSIVE on this one
--   index for the rebuild. Only the scoped launch reset writes the table (it
--   is not touched by play), and an empty heap rebuilds in milliseconds.
--   lock_timeout 1s, one attempt; a refusal leaves everything as it was.
--
-- REFUSES, LOUDLY, IF THE TABLE IS NOT EMPTY: archived launch preimages are
--   retained for seven years, and a non-empty table means a launch has
--   committed since this was measured. Then the index is not dead space and
--   this file must be re-judged, not forced.
--
-- @live-proof: (SELECT pg_relation_size('public.ca_launch_accounting_archives_pkey'::regclass) < 104857600) AND (SELECT indisvalid AND indisready AND indislive AND indisprimary FROM pg_index WHERE indexrelid = 'public.ca_launch_accounting_archives_pkey'::regclass)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $empty_archive$
BEGIN
  IF to_regclass('public.ca_launch_accounting_archives_pkey') IS NULL THEN
    RAISE EXCEPTION 'launch_archive_pkey_missing: public.ca_launch_accounting_archives_pkey does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_launch_accounting_archives) THEN
    RAISE EXCEPTION 'launch_archive_not_empty: public.ca_launch_accounting_archives holds rows; its primary key is not dead space, re-judge this file';
  END IF;
  IF pg_get_indexdef('public.ca_launch_accounting_archives_pkey'::regclass)
     IS DISTINCT FROM 'CREATE UNIQUE INDEX ca_launch_accounting_archives_pkey ON public.ca_launch_accounting_archives USING btree (operation_id, relation_name, row_key)' THEN
    RAISE EXCEPTION 'launch_archive_pkey_drifted: definition is not the measured one';
  END IF;
END $empty_archive$;

REINDEX INDEX public.ca_launch_accounting_archives_pkey;

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = 'public.ca_launch_accounting_archives_pkey'::regclass
       AND i.indisvalid AND i.indisready AND i.indislive AND i.indisprimary
  ) THEN
    RAISE EXCEPTION 'launch_archive_pkey_not_valid_after_rebuild';
  END IF;
  IF pg_relation_size('public.ca_launch_accounting_archives_pkey'::regclass) >= 104857600 THEN
    RAISE EXCEPTION 'launch_archive_pkey_still_large: % bytes after rebuild',
      pg_relation_size('public.ca_launch_accounting_archives_pkey'::regclass);
  END IF;
END $verify$;

COMMIT;
