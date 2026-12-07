# 2026-12-07: the unscanned tournament wallet window index leaves wallet_transactions

Lane: storage (Supabase cost programme, workstream W2, part A).

## What changed

`supabase/migrations/20261207180246_unscanned_tournament_wallet_window_index_leaves_wallet_trans.sql`
drops `public.idx_wallet_tx_club_data_tournament_user_window`. It is an
`@install-window: daily-maintenance` file (`@locks: public.wallet_transactions`),
so after it merges it installs at the next 04:00 America/Chicago window, not
during play.

This is the index half of open PR #12567, shipped on its own so the index work
does not wait on that PR's promo and cash-session changes. #12567 named two
indexes. The bigger one, `idx_ca_hand_facts_user_cash_opportunities` (5.04 GB
when measured there), was already dropped by `20261205150336` and is not in
production on 2026-12-07, so only this one remains.

## What was measured (production, read-only, 2026-12-07 about 18:00 UTC)

- Size 618,110,976 bytes (about 0.58 GiB).
- `idx_scan = 0`, `last_idx_scan` NULL, since the 2026-10-04 00:09 UTC
  postmaster start; `pg_stat_database.stats_reset` is NULL, so the counters were
  never reset (64 days). `public.index_usage_snapshots` agrees: max 0.
- Not unique, not primary, no constraint, not the replica identity.
- No production function names it (searched `pg_proc.prosrc`).
- `pg_stat_statements` holds no top-level statement on `wallet_transactions`
  filtering the tournament categories by user; the readers are inside functions.

## Why nothing loses a plan

`idx_wallet_tx_club_data_player_window` (20260830235962, 49 recorded reads) has
the same keys `(user_id, created_at)`, a superset INCLUDE list and the dropped
predicate as one arm of its OR. Any WHERE that implies the dropped predicate
implies the replacement's, so the same scans, in the same order and still
index-only, are available.

## Safety

The file refuses, rolling back and dropping nothing, if the index has been read
since measurement, its definition changed, it became constraint-backed, or the
replacement is missing, not valid, or not the exact definition above. Re-running
it after the drop is a no-op.

## Proof

- Native PostgreSQL 16: `bash scripts/ci/test-unscanned-wallet-window-index-drop.sh`
  (identical results for four tournament-window query shapes before and after,
  with the planner free and with sequential and bitmap scans off; every plan on
  the replacement with an index-only scan available; three refusals keep the
  index; re-install no-op). Passed locally 2026-12-07.
- `tests/unit/unscannedWalletWindowIndexDrop.test.ts` pins the file's shape.

## Cost effect

Removes one index write from every `wallet_transactions` insert in the
tournament categories (buy-ins, prizes, bounties) and about 0.58 GiB of index.
Dropping an index unlinks its file, so this space is returned to the database
volume at once, but Supabase does not shrink the billed disk on its own: the
provisioned size only falls after a disk downsize or project upgrade/repack.

## Undo

Recreate it (no lock on writers) with a new migration whose preamble is:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_wallet_tx_club_data_tournament_user_window
  ON public.wallet_transactions (user_id, created_at)
  INCLUDE (category, amount, related_entity_id)
  WHERE category IN ('tournament_buyin', 'prize', 'bounty')
    AND related_entity_id IS NOT NULL;
```

## Follow-up check (read-only)

```sql
SELECT to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NULL AS dropped,
       (SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = 'idx_wallet_tx_club_data_player_window') AS replacement_reads;
```
