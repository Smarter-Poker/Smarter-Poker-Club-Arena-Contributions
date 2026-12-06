-- 20261205191347_engine_change_feeds_broadcast_to_the_engine
--
-- Reserved by scripts/reserve-migration-version.sh (first reserved as 20261205185536, renamed before push when the transport changed from NOTIFY to broadcast).
--
-- CASH_CLUSTER_EVENTS LEAVES REALTIME'S WAL POLLER (step 1 of 2), AND WALLETS
-- LEAVES THE PUBLICATION NOW.
--
-- WHAT WAS BEING PAID FOR. Supabase Realtime delivers postgres_changes by
-- polling realtime.list_changes(), which logically decodes the WAL and runs
-- wal2json plus realtime.apply_rls() for every change to every table in the
-- supabase_realtime publication. Measured from pg_stat_statements
-- (reset 2026-10-04 00:09 UTC) on 2026-12-05 18:51 UTC: 16,659,523 calls,
-- 618.9 hours of database time, 133.7 ms mean, ~40% of a core nonstop. Over a
-- 3 minute 12 second sample the same day the poller ran 134 times a minute at
-- 81 ms (10.9 s of database time per minute) while the published tables took
-- these changes:
--
--   cash_cluster_events             ~4,700/min (~3,000/min retention deletes
--                                   from ca-cash-cluster-events-retention, plus
--                                   ~22 per-seat/tick inserts per Lightning hand)
--   everything else together          ~155/min
--
-- 104.8M of the 116M changes published since October 4 (90.3%) were
-- cash_cluster_events. It has no browser subscriber: in Club Arena, the World
-- Hub and every live realtime.subscription row, the only subscriber to
-- cash_cluster_events is the engine itself (LightningOperatorEvents).
--
-- WHY TOURNAMENT FEEDS STAY ON POSTGRES_CHANGES. Supabase bills Realtime
-- messages per delivered copy: a broadcast counts 1 sent + N received (2 for
-- one engine listener), whereas postgres_changes counts 1 per engine delivery.
-- Tournament feeds (tournament_manager_wakes, tournament_bounty_obligations,
-- tournament_deal_votes) run at ~90 events/min combined with no retention-delete
-- storm, and tournaments are out of scope for the cash-floor cost cut; keeping
-- them on postgres_changes avoids doubling their billed Realtime message count.
--
-- WHY FILTERING CASH_CLUSTER_EVENTS CUTS BOTH WAL CPU AND BILLED MESSAGES.
-- Every Lightning hand previously emitted ~22 postgres_changes INSERT events
-- (10 rows in fn_lightning_match_and_form/fn_lightning_form_hand:
-- instance_created, 6x pool_player_reserved, lightning_hand_formed,
-- matcher_assignment, matcher_pass; plus instance_started, hand_number_bound,
-- folds, and 8 rows in fn_lightning_settle_hand: 6x pool_player_released,
-- instance_completed, hand_settled) plus 22 retention DELETE decodes later.
-- Skipping the 7 duplicate same-transaction sub-events and no-op matcher retry
-- rows ('pool_player_reserved', 'pool_player_released', 'instance_completed',
-- 'matcher_assignment', 'matcher_pass', 'lightning_matcher_retry',
-- 'hand_number_bound') cuts delivered signals per Lightning hand from ~22 down
-- to ~3-5 (6-10 billed messages vs 22 previously), emits zero broadcasts on
-- retention DELETEs (~3,000/min), and preserves every top-up receipt
-- (lightning_top_up_completed), hand formation/settlement, fold, mode/epoch
-- transition, conversion, freeze, drain and operator action.
--
-- WHY NOT LISTEN/NOTIFY. A transaction that queues a NOTIFY takes Postgres's
-- single cluster-wide notification lock at pre-commit and holds it through its
-- commit flush (tests/a-hand-commit-never-takes-the-notify-lock.law.test.ts,
-- 2026-09-26). cash_cluster_events is written inside Lightning hand commits, so
-- a NOTIFY here would serialise those commits. realtime.send is an ordinary row
-- insert into realtime.messages with no global lock, and catches its own
-- failure (WARNING) so it can never fail or roll back the writer.
--
-- STEP 2 (a separate migration, merged only after the engine release carrying
-- the feed is sealed and /metrics shows poker_engine_change_feed_connected 1):
-- public.cash_cluster_events leaves supabase_realtime.
--
-- ALSO: public.wallets leaves supabase_realtime now. It has had no subscriber
-- anywhere since the pool was frozen on 2026-08-21: none in Club Arena src/ or
-- server/src, none in the World Hub, none in realtime.subscription.
--
-- ROLLBACK:
--   DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.cash_cluster_events;
--   DROP FUNCTION IF EXISTS public.trg_notify_engine_change_feed();
--   ALTER PUBLICATION supabase_realtime ADD TABLE public.wallets;
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets')
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.cash_cluster_events'::regclass AND tgname = 'z9_notify_engine_change_feed' AND tgenabled = 'O' AND NOT tgisinternal)
-- @live-proof: (SELECT count(*) = 1 FROM pg_trigger WHERE tgname = 'z9_notify_engine_change_feed' AND NOT tgisinternal)

BEGIN;

SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION public.trg_notify_engine_change_feed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_payload jsonb;
BEGIN
  IF TG_TABLE_NAME <> 'cash_cluster_events' THEN
    RETURN NULL;
  END IF;
  v_payload := jsonb_build_object('id', v_row->'id', 'game_id', v_row->'game_id',
                                  'kind', v_row->'kind', 'at', v_row->'at');
  IF v_row->>'kind' = 'lightning_top_up_completed' THEN
    v_payload := v_payload || jsonb_build_object('payload', v_row->'payload');
  END IF;
  -- Private topic; realtime.send catches its own failure and never fails the writer.
  PERFORM realtime.send(v_payload, 'ca_cash_cluster_events', 'engine:change-feed', true);
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION public.trg_notify_engine_change_feed() IS
  '2026-12-05: cash_cluster_events change feed as a private Realtime broadcast on topic engine:change-feed (event ca_cash_cluster_events) for LightningOperatorEvents, skipping retention deletes and redundant same-transaction sub-events. Deliberately not a database notification (tests/a-hand-commit-never-takes-the-notify-lock.law.test.ts).';

DROP TRIGGER IF EXISTS z9_notify_engine_change_feed ON public.cash_cluster_events;
CREATE TRIGGER z9_notify_engine_change_feed
  AFTER INSERT ON public.cash_cluster_events
  FOR EACH ROW
  WHEN (NEW.kind NOT IN (
    'pool_player_reserved',
    'pool_player_released',
    'instance_completed',
    'matcher_assignment',
    'matcher_pass',
    'lightning_matcher_retry',
    'hand_number_bound'
  ))
  EXECUTE FUNCTION public.trg_notify_engine_change_feed();

-- Only the trigger calls this (a trigger function is not EXECUTE-checked when
-- it fires); no role needs EXECUTE.
REVOKE ALL ON FUNCTION public.trg_notify_engine_change_feed() FROM PUBLIC, anon, authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.wallets;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'wallets'
  ) THEN
    RAISE EXCEPTION 'post-check: wallets is still in supabase_realtime';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
       WHERE tgname = 'z9_notify_engine_change_feed' AND NOT tgisinternal) <> 1 THEN
    RAISE EXCEPTION 'post-check: expected exactly one engine change feed trigger on cash_cluster_events';
  END IF;
END $$;

COMMIT;
