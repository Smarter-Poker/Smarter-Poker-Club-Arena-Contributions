-- 20261205185702_adaptive_statistics_expiry_reads_age_order
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 18:57:02 UTC.
--
-- THE HORSE STATISTICS EXPIRY READS THE AGE INDEX IN EVERY PLAN
-- (2026-12-05, Supabase cost programme round 2, lane cold-storage).
--
-- WHAT WAS WRONG (production, read-only, 2026-12-05 18:40-19:10 UTC):
--   public.fn_prune_horse_adaptive_journal() is the engine's adaptive
--   retention owner. Since pg_stat_statements was reset on 2026-10-04 it was
--   called 283,883 times for 142.1 hours of database time (mean 1,802 ms,
--   max 7,996 ms against service_role's 8 s statement timeout, 167,721
--   buffers per call). Its last statement expires horse_adaptive_statistics
--   older than 30 days:
--
--     WITH expired AS (SELECT ctid FROM smarter_private.horse_adaptive_statistics
--      WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000) DELETE ...
--
--   statistics_cutoff_ms is a PL/pgSQL variable, so after five calls in one
--   session the plan cache may switch the statement to its GENERIC plan,
--   which cannot see the cutoff. Measured with PREPARE + plan_cache_mode:
--     generic plan:  Seq Scan on horse_adaptive_statistics, cost 242.94
--                    (it assumes a third of 21 M rows are expired);
--     custom plan:   Index Scan using horse_adaptive_statistics_age, cost
--                    721.34, because the statistics say 1.66 M rows are old.
--   The generic plan is cheaper on paper, so it wins. In fact retention keeps
--   the table within a minute of its 30-day bound: at 19:05 UTC 71 rows were
--   expired, so the sequential scan reads the whole 11 GB heap to find them
--   (the same statement run by hand: 39,981 ms, 630,546 buffers read). That
--   is the 8-second tail of every call that takes that plan.
--
-- THE CHANGE (one anchored edit, nothing else in the function moves):
--     WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000)
--   becomes
--     WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)
--   With ORDER BY the age index is the only ordered access path, so every
--   plan, generic or custom, walks horse_adaptive_statistics_age from its
--   oldest entry and stops after 1000 rows. Measured generic plan of the new
--   statement on production: Index Scan using horse_adaptive_statistics_age,
--   57 ms, 8,792 buffers (dead index entries at the old end until vacuum).
--   Which rows expire is unchanged except for their order: the same predicate
--   (older than 30 days), at most 1000 per call, oldest first. Every reader
--   of horse_adaptive_statistics (fn_claim_horse_journaled_model_statistics)
--   reads only the last 30 days, so no Horse decision input changes. Hand
--   retirement, compaction, budgets, receipt shape (version 3), owner,
--   SECURITY DEFINER, search_path, lock_timeout and grants are unchanged.
--
-- REFUSES unless the installed definition is exactly the 20261016214822
-- postimage (md5 c0631cff4a00f33fce8ab06aacac0a7e, read from production
-- 2026-12-05) and the anchor occurs exactly once.
--
-- periodic-work: none added. The engine's existing serial journal loop keeps
-- calling the same owner on its existing cadence; only one statement's plan
-- changes.
--
-- @live-proof: COALESCE((SELECT position('WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)' IN pg_get_functiondef(p.oid)) > 0 AND position('WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000)' IN pg_get_functiondef(p.oid)) = 0 AND p.proowner = 'postgres'::regrole AND p.prosecdef AND p.proacl::text = '{postgres=X/postgres,service_role=X/postgres}' AND p.proconfig = ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.fn_prune_horse_adaptive_journal()')), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  p pg_proc;
  src text;
  original text := $before$WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000)$before$;
  replacement text := $after$WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)$after$;
BEGIN
  SELECT * INTO p FROM pg_proc WHERE oid = 'public.fn_prune_horse_adaptive_journal()'::regprocedure;
  IF md5(pg_get_functiondef(p.oid)) IS DISTINCT FROM 'c0631cff4a00f33fce8ab06aacac0a7e'
     OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
     OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s']
  THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_ORDER_PREIMAGE_CHANGED';
  END IF;
  src := pg_get_functiondef(p.oid);
  IF (length(src) - length(replace(src, original, ''))) / length(original) <> 1 THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_ORDER_ANCHOR_CHANGED';
  END IF;
  EXECUTE replace(src, original, replacement);
END
$patch$;

-- Grants restated exactly as installed (read 2026-12-05: postgres and
-- service_role EXECUTE only). CREATE OR REPLACE keeps them; this states them.
REVOKE ALL ON FUNCTION public.fn_prune_horse_adaptive_journal() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_prune_horse_adaptive_journal() TO service_role;

DO $post$
DECLARE p pg_proc;
BEGIN
  SELECT * INTO p FROM pg_proc WHERE oid = 'public.fn_prune_horse_adaptive_journal()'::regprocedure;
  IF position('WHERE observed_at_ms<statistics_cutoff_ms ORDER BY observed_at_ms LIMIT 1000)' IN pg_get_functiondef(p.oid)) = 0
     OR position('WHERE observed_at_ms<statistics_cutoff_ms LIMIT 1000)' IN pg_get_functiondef(p.oid)) > 0
     OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
     OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}'
     OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, smarter_private','lock_timeout=2s']
  THEN
    RAISE EXCEPTION 'ADAPTIVE_EXPIRY_ORDER_POSTIMAGE';
  END IF;
END
$post$;

-- @probe-exempt: public.fn_prune_horse_adaptive_journal zero-argument retention owner whose live pass cannot be bounded by a fixture argument (a pass would retire hands and expire statistics on production inside the install); its one changed statement is proven by scripts/ci/test-horse-journal-cold-archive-postgres.py on the rebuilt production preimage, and CREATE FUNCTION validates its body at install.

COMMIT;
