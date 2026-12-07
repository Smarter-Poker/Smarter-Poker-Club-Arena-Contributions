-- 20261207164003_a_table_only_the_engine_read_leaves_the_realtime_publication.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- CASH_CLUSTER_EVENTS LEAVES THE supabase_realtime PUBLICATION (step 2 of 2;
-- step 1 was 20261205191347_engine_change_feeds_broadcast_to_the_engine).
--
-- WHAT IS STILL BEING PAID FOR. Supabase Realtime delivers postgres_changes by
-- polling realtime.list_changes(), which decodes with wal2json every change to
-- every table in the supabase_realtime publication, whether or not anything is
-- subscribed to that table. Read from production on 2026-12-07 16:35 UTC:
--
--   realtime.list_changes()   16,986,206 calls and 626 hours of database time
--                             since 2026-10-04; 326,683 calls and 7.1 hours of
--                             it in the 45.7 hours after step 1 was measured
--   cash_cluster_events       67,058,316 inserts and 40,663,615 retention
--                             deletes since 2026-10-04, against about 11 million
--                             changes on the other 42 published tables together
--   realtime.subscription     no row names cash_cluster_events; the 54 live
--                             subscriptions are on nine other tables
--
-- The only reader this table ever had through the publication was the engine
-- (server/src/lightning/LightningOperatorEvents.ts). Since step 1 the engine
-- receives these events as a private Realtime broadcast from the AFTER INSERT
-- trigger z9_notify_engine_change_feed; production /metrics read
-- poker_engine_change_feed_connected 1 on engine revision 62adcf30 before this
-- file was written. No file under src/ subscribes to the table, and the World
-- Hub was swept for step 1. With the table published, every insert and every
-- retention delete is still decoded for a reader that is no longer there.
--
-- WHAT THIS CHANGES. One statement: the table leaves the publication. Rows,
-- the trigger, the broadcast, retention, and every function are untouched.
-- Nothing a player or an operator sees changes: operator screens are woken by
-- the broadcast, exactly as they are today.
--
-- THE ENGINE'S FALLBACK. Until 2026-12-07 the engine opened a postgres_changes
-- subscription to this table when the broadcast channel had been down for five
-- seconds. Both ride one Realtime socket, so it covered only a failure of the
-- broadcast channel alone. The same pull request puts that fallback behind the
-- runtime setting lightning.operatorEventsDatabaseFallback, compiled 0 (off).
-- Either order of arrival is safe: an older engine that opens the fallback
-- after this file is installed gets a subscription that delivers nothing, and
-- resyncs every operator screen when the broadcast channel returns, which it
-- already did.
--
-- DEFENSIVE CHECKS, all before the change:
--   1. the broadcast trigger exists, is enabled, and is the only one of its name;
--   2. its function still sends to topic engine:change-feed;
--   3. no live Realtime subscription names the table (one would mean an engine
--      is on its fallback right now, so the broadcast is down: apply later,
--      once, per the production DDL policy rule 2).
--
-- LOCKS. ALTER PUBLICATION ... DROP TABLE takes SHARE UPDATE EXCLUSIVE on the
-- table, which conflicts with neither readers nor writers; lock_timeout 1s.
--
-- ROLLBACK (one statement, then publish lightning.operatorEventsDatabaseFallback = 1
-- only if the fallback is wanted again):
--   ALTER PUBLICATION supabase_realtime ADD TABLE public.cash_cluster_events;
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'cash_cluster_events')
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.cash_cluster_events'::regclass AND tgname = 'z9_notify_engine_change_feed' AND tgenabled = 'O' AND NOT tgisinternal)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $precheck$
DECLARE
  v_fn oid;
  v_subscribed boolean := false;
BEGIN
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgname = 'z9_notify_engine_change_feed' AND NOT tgisinternal) <> 1 THEN
    RAISE EXCEPTION 'refused: expected exactly one z9_notify_engine_change_feed trigger';
  END IF;

  SELECT t.tgfoid INTO v_fn
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.cash_cluster_events'::regclass
     AND t.tgname = 'z9_notify_engine_change_feed'
     AND t.tgenabled = 'O'
     AND NOT t.tgisinternal;
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'refused: the engine change feed trigger is missing or disabled on public.cash_cluster_events; the publication is still its only transport';
  END IF;

  IF position('engine:change-feed' IN pg_get_functiondef(v_fn)) = 0
     OR position('realtime.send' IN pg_get_functiondef(v_fn)) = 0 THEN
    RAISE EXCEPTION 'refused: the engine change feed trigger function no longer broadcasts to engine:change-feed';
  END IF;

  -- Dynamic, so a database with no realtime schema (the schema-only rehearsal
  -- copy) can still plan this block.
  IF to_regclass('realtime.subscription') IS NOT NULL THEN
    EXECUTE $q$SELECT EXISTS (
      SELECT 1 FROM realtime.subscription
       WHERE entity = 'public.cash_cluster_events'::regclass)$q$
      INTO v_subscribed;
  END IF;
  IF v_subscribed THEN
    RAISE EXCEPTION 'refused: a live Realtime subscription names public.cash_cluster_events (an engine is on its database fallback, so the broadcast feed is down); apply once after the feed is back';
  END IF;
END
$precheck$;

DO $change$
DECLARE
  v_before text[];
  v_after text[];
BEGIN
  SELECT coalesce(array_agg(schemaname || '.' || tablename ORDER BY 1), '{}')
    INTO v_before
    FROM pg_publication_tables
   WHERE pubname = 'supabase_realtime';

  IF 'public.cash_cluster_events' = ANY (v_before) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.cash_cluster_events;
  END IF;

  SELECT coalesce(array_agg(schemaname || '.' || tablename ORDER BY 1), '{}')
    INTO v_after
    FROM pg_publication_tables
   WHERE pubname = 'supabase_realtime';

  IF 'public.cash_cluster_events' = ANY (v_after) THEN
    RAISE EXCEPTION 'post-check: cash_cluster_events is still in supabase_realtime';
  END IF;
  -- Removes one member and nothing else (a SET TABLE dropped notifications on 2026-09-08).
  IF v_after IS DISTINCT FROM array_remove(v_before, 'public.cash_cluster_events') THEN
    RAISE EXCEPTION 'post-check: the publication changed by more than cash_cluster_events (before %, after %)',
      v_before, v_after;
  END IF;
END
$change$;

COMMIT;
