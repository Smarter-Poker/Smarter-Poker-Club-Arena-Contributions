-- @install-window: daily-maintenance
-- @locks: public.wallet_transactions
-- @live-proof: to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NULL AND to_regclass('public.idx_wallet_tx_club_data_player_window') IS NOT NULL
--
-- 20261207180246_unscanned_tournament_wallet_window_index_leaves_wallet_trans
--
-- Version reserved by scripts/new-migration.mjs on 2026-12-07 18:02:46 UTC.
--
-- AN INDEX NO QUERY HAS READ SINCE OCTOBER 4 LEAVES WALLET_TRANSACTIONS
-- (2026-12-07, Supabase cost programme, workstream W2 storage).
--
-- This is the index half of open PR #12567, shipped on its own. That PR named
-- two indexes. The other one, idx_ca_hand_facts_user_cash_opportunities, was
-- already dropped by 20261205150336 (production holds no such index on
-- 2026-12-07), so only this one is left.
--
-- WHAT WAS MEASURED (production, 2026-12-07 ~18:00 UTC, read-only):
--   idx_wallet_tx_club_data_tournament_user_window
--     ON public.wallet_transactions (user_id, created_at)
--     INCLUDE (category, amount, related_entity_id)
--     WHERE category IN ('tournament_buyin','prize','bounty')
--       AND related_entity_id IS NOT NULL
--   618,110,976 bytes. pg_stat_user_indexes.idx_scan = 0, last_idx_scan NULL,
--   since the 2026-10-04 00:09 UTC postmaster start (pg_stat_database
--   .stats_reset is NULL, so the counters were never reset): 64 days.
--   public.index_usage_snapshots agrees (max idx_scan 0 since 2026-10-08).
--   Not unique, not primary, backs no constraint, not the replica identity.
--
-- WHY NOTHING LOSES A PLAN:
--   idx_wallet_tx_club_data_player_window (20260830235962) has the SAME keys
--   (user_id, created_at), an INCLUDE list that is a superset (category, type,
--   amount, table_id, related_entity_id), and a predicate that is this one's
--   predicate OR the cash buy-in/cash-out arm. Any query whose WHERE implies
--   this index's predicate also implies that one's, so every scan this index
--   could serve, index-only included, that index serves with the same order.
--   It was built because the planner preferred one combined index; this
--   narrower one then never served a read.
--
-- SAFETY: refuses (whole file rolls back, nothing dropped) if
--   - the index has been read since it was measured (idx_scan > 0);
--   - its definition is no longer the one measured;
--   - it became unique, primary, exclusion, constraint-backed or replica identity;
--   - the replacement is missing, not valid/ready/live, or not the exact
--     definition reasoned about above.
--
-- WINDOW: DROP INDEX takes ACCESS EXCLUSIVE on wallet_transactions, which
-- every buy-in, cash-out and prize writes, so this installs in the 04:00
-- America/Chicago window (CLAUDE.md section 2 rule 10). DROP INDEX unlinks the
-- file and does no scan. It sets no timeout of its own: the installer bounds it.

BEGIN;

DO $unscanned$
DECLARE
  v_target oid := to_regclass('public.idx_wallet_tx_club_data_tournament_user_window');
  v_cover  oid := to_regclass('public.idx_wallet_tx_club_data_player_window');
BEGIN
  IF v_target IS NULL THEN
    RETURN;  -- already gone: the DROP below is a no-op
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_stat_all_indexes s
     WHERE s.indexrelid = v_target AND s.idx_scan > 0
  ) THEN
    RAISE EXCEPTION 'tournament_wallet_window_index_now_used: idx_wallet_tx_club_data_tournament_user_window has scans; re-judge before dropping';
  END IF;

  IF pg_get_indexdef(v_target) IS DISTINCT FROM
     'CREATE INDEX idx_wallet_tx_club_data_tournament_user_window ON public.wallet_transactions USING btree (user_id, created_at) INCLUDE (category, amount, related_entity_id) WHERE ((category = ANY (ARRAY[''tournament_buyin''::text, ''prize''::text, ''bounty''::text])) AND (related_entity_id IS NOT NULL))' THEN
    RAISE EXCEPTION 'tournament_wallet_window_index_changed: definition is not the one measured: %', pg_get_indexdef(v_target);
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = v_target
       AND (i.indisunique OR i.indisprimary OR i.indisexclusion OR i.indisreplident)
  ) OR EXISTS (
    SELECT 1 FROM pg_constraint c WHERE c.conindid = v_target
  ) THEN
    RAISE EXCEPTION 'tournament_wallet_window_index_backs_a_constraint: refusing to drop';
  END IF;

  IF v_cover IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = v_cover AND i.indisvalid AND i.indisready AND i.indislive
  ) THEN
    RAISE EXCEPTION 'tournament_wallet_window_replacement_missing: idx_wallet_tx_club_data_player_window is missing or not valid';
  END IF;

  IF pg_get_indexdef(v_cover) IS DISTINCT FROM
     'CREATE INDEX idx_wallet_tx_club_data_player_window ON public.wallet_transactions USING btree (user_id, created_at) INCLUDE (category, type, amount, table_id, related_entity_id) WHERE (((category = ANY (ARRAY[''buyin''::text, ''cashout''::text])) AND (table_id IS NOT NULL)) OR ((category = ANY (ARRAY[''tournament_buyin''::text, ''prize''::text, ''bounty''::text])) AND (related_entity_id IS NOT NULL)))' THEN
    RAISE EXCEPTION 'tournament_wallet_window_replacement_changed: %', pg_get_indexdef(v_cover);
  END IF;
END $unscanned$;

DROP INDEX IF EXISTS public.idx_wallet_tx_club_data_tournament_user_window;

COMMIT;
