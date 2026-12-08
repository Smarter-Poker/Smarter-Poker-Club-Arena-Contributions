-- 20261208074554_horse_adaptive_statistics_expiry_uses_tableoid
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:45:54 UTC.
--
-- HORSE ADAPTIVE STATISTICS EXPIRY INCLUDES tableoid WITH ctid (2026-12-08).
--
-- In public.fn_prune_horse_adaptive_journal(), the statistics expiry CTE
-- selected only `ctid` and deleted `WHERE s.ctid = e.ctid`. On a partitioned
-- table, `ctid` is unique only within a single partition, not across
-- partitions, so a bare `s.ctid = e.ctid` join can delete a live row from the
-- wrong partition. Selecting `(tableoid, ctid)` and matching
-- `WHERE s.tableoid = e.tableoid AND s.ctid = e.ctid` pins each deletion to
-- its exact partition and tuple slot while preserving the exact age-index
-- plan (`ORDER BY observed_at_ms LIMIT 1000`).
--
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT position('SELECT tableoid, ctid FROM smarter_private.horse_adaptive_statistics' IN pg_get_functiondef(p.oid)) > 0 AND position('WHERE s.tableoid=e.tableoid AND s.ctid=e.ctid;' IN pg_get_functiondef(p.oid)) > 0 AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.proacl::text = '{postgres=X/postgres,service_role=X/postgres}' AND p.proconfig = ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_prune_horse_adaptive_journal()')), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  p pg_proc;
  src text;
  orig text := $before$WITH expired AS (SELECT ctid FROM smarter_private.horse_adaptive_statistics
   WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)
  DELETE FROM smarter_private.horse_adaptive_statistics s USING expired e WHERE s.ctid=e.ctid;$before$;
  repl text := $after$WITH expired AS (SELECT tableoid, ctid FROM smarter_private.horse_adaptive_statistics
   WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)
  DELETE FROM smarter_private.horse_adaptive_statistics s USING expired e WHERE s.tableoid=e.tableoid AND s.ctid=e.ctid;$after$;
BEGIN
  SELECT * INTO p FROM pg_proc WHERE oid = 'public.fn_prune_horse_adaptive_journal()'::regprocedure;
  IF md5(pg_get_functiondef(p.oid)) IS DISTINCT FROM 'e51caf080eb3119adaedf8ebc1f8d4d9'
     OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
     OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s']
  THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_TABLEOID_PREIMAGE_CHANGED';
  END IF;
  src := pg_get_functiondef(p.oid);
  IF (length(src) - length(replace(src, orig, ''))) / length(orig) <> 1 THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_TABLEOID_ANCHOR_CHANGED';
  END IF;
  src := replace(src, orig, repl);
  EXECUTE src;
END
$patch$;

REVOKE ALL ON FUNCTION public.fn_prune_horse_adaptive_journal() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_prune_horse_adaptive_journal() TO service_role;

DO $post$
DECLARE p pg_proc;
BEGIN
  SELECT * INTO p FROM pg_proc WHERE oid = 'public.fn_prune_horse_adaptive_journal()'::regprocedure;
  IF position('SELECT tableoid, ctid FROM smarter_private.horse_adaptive_statistics' IN pg_get_functiondef(p.oid)) = 0
     OR position('WHERE s.tableoid=e.tableoid AND s.ctid=e.ctid;' IN pg_get_functiondef(p.oid)) = 0
     OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
     OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s']
  THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_TABLEOID_POSTIMAGE';
  END IF;
END
$post$;

-- @probe-exempt: public.fn_prune_horse_adaptive_journal zero-argument retention owner whose live pass cannot be bounded by a fixture argument; CREATE FUNCTION validates its body at install and the anchored edit adds only tableoid to the ctid delete predicate.

COMMIT;
