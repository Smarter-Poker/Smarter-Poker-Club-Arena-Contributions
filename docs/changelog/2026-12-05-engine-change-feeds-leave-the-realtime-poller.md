# `cash_cluster_events` leaves Realtime's WAL poller & `wallets` leaves `supabase_realtime` (2026-12-05)

Supabase cost programme, round 2, lane `realtime-offload` (reworked for billed message arithmetic + tournament exclusion).

## What was being paid for

1. **Database WAL decoding (`realtime.list_changes()`):**
   From `pg_stat_statements` (reset 2026-10-04 00:09 UTC, read 2026-12-05 18:51 UTC):
   - **16,659,523 calls**, **618.9 hours** of database time (~40% of a core nonstop), 133.7 ms mean.
   - **104.8M of the 116M published WAL changes (90.3%)** were `public.cash_cluster_events` (~3,000/min retention `DELETE`s from `ca-cash-cluster-events-retention`, plus ~22 `INSERT`s per Lightning hand).
   - `public.cash_cluster_events` has **no browser subscriber** anywhere (only `LightningOperatorEvents` in the engine). `public.wallets` has **zero subscribers anywhere** since 2026-08-21.

2. **Billed Realtime message arithmetic (why tournament feeds stay on `postgres_changes`):**
   - Supabase bills Realtime messages per delivered copy: a private broadcast costs `1 sent + 1 received = 2` messages for one engine listener, whereas `postgres_changes` costs `1` message per delivered event.
   - `tournament_manager_wakes`, `tournament_bounty_obligations` and `tournament_deal_votes` carry only ~90 events/min combined with no retention-delete storm, and tournaments are out of scope for the cash-floor cost cut. Leaving them on `postgres_changes` keeps tournaments 100% untouched and avoids doubling their billed Realtime message count.
   - Conversely, on `cash_cluster_events`, each Lightning hand previously delivered ~22 `postgres_changes` `INSERT`s (6x `pool_player_reserved`, `instance_created`, `matcher_assignment`, `matcher_pass` in the same transaction as `lightning_hand_formed`; `hand_number_bound`; folds; and 6x `pool_player_released`, `instance_completed` in the same transaction as `hand_settled`), plus ~3,000/min retention `DELETE`s decoded by `wal2json`.

## What changed (step 1)

Migration `20261205191347_engine_change_feeds_broadcast_to_the_engine`:

- Adds `z9_notify_engine_change_feed` (`AFTER INSERT ON public.cash_cluster_events`) calling `realtime.send` onto private topic `engine:change-feed` (`event = 'ca_cash_cluster_events'`), carrying `{id, game_id, kind, at}` plus `payload` for `lightning_top_up_completed`.
- Its `WHEN (NEW.kind NOT IN ('pool_player_reserved', 'pool_player_released', 'instance_completed', 'matcher_assignment', 'matcher_pass', 'lightning_matcher_retry', 'hand_number_bound'))` filter skips duplicate same-transaction per-seat/instance sub-events and no-op matcher retries:
  - Retention `DELETE`s (~3,000/min): **0 broadcasts** (and 0 WAL decodes once Step 2 drops `cash_cluster_events` from `supabase_realtime`).
  - Active Lightning play: ~3–5 broadcasts/hand (6–10 billed messages) instead of ~22 `postgres_changes` messages/hand (>50% message reduction even during active human Lightning play, and 0 when horse-only pools are stood down by `#12640`).
  - Every `lightning_top_up_completed`, `lightning_hand_formed`, `hand_settled`, fold, player join/leave/disconnect/auto-rebuy, mode/epoch transition, conversion, freeze, drain and operator control still fires immediately.
- Drops `public.wallets` from `supabase_realtime` immediately.

Engine:

- `server/src/services/supabase/engineChangeFeed.ts`: one private broadcast channel per process on `engine:change-feed` (`ca_cash_cluster_events`); `connected` only on `SUBSCRIBED`; retires and recreates cleanly on socket loss.
- `server/src/lightning/LightningOperatorEvents.ts`: subscribes to `engineChangeFeed`, opens `postgres_changes` only after a 5 s grace while the feed is down, retires `postgres_changes` with an operator resync when the feed connects, deduplicates hand-over deliveries by event `id`, and fetches `payload` by `id` if a top-up receipt was omitted.

## Step 2 (separate PR, after the engine release carrying this feed is sealed)

When `/metrics` shows `poker_engine_change_feed_connected 1`, `public.cash_cluster_events` is dropped from `supabase_realtime`, eliminating ~90% of `realtime.list_changes()` WAL decoding.
