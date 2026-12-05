# 2026-12-05 Per-hand write path: settlement transitions stay on their page

Lane `per-hand-writes`, Supabase cost programme round 2. Goal: fewer bytes of
WAL per hand dealt. Tournaments' behaviour is unchanged; nothing about a
hand's money, rows or ordering changes.

## What was measured (production, read-only)

pg_stat_statements since 2026-10-04 (17.4 TB of WAL from statements, about
281 GB a day). The hand path, per call:

| statement                                     | WAL per call (60-day mean) | WAL per call (14:45-14:47 UTC today) |
| --------------------------------------------- | -------------------------- | ------------------------------------ |
| fn_project_hand_side_effects                  | 83.6 KB                    | 186 KB                               |
| fn_ca_commit_hand_submission                  | 76.2 KB                    | 162 KB                               |
| fn_ca_retain_hand_submission                  | 16.8 KB                    | 27 KB                                |
| fn_ca_process_hand_post_commit_obligations    | 21.6 KB                    | 19 KB                                |
| fn_f06_retain_hand_continuation (12 per hand) | 9.1 KB                     | 14.7 KB                              |
| save_hand_state_snapshot                      | 6.9 KB                     | 5.3 KB                               |

Full-page images are most of it: fn_project_hand_side_effects logs about 18
FPIs per call and fn_ca_commit_hand_submission about 10. They come from the
random-key index pages every hand touches (hand_id, (user_id, hand_id),
(table_id, hand_id) keys) for the first time after each 15-minute
checkpoint, so most of the per-hand WAL is structural (see "Not changed").

Per-hand row writes in the same 107 s window (170 hands): ca_hand_facts 8.3
inserts (11 indexes), ca_hand_player_idx and ca_hand_player_stat 8.3 each,
daily_challenge_progress_events 9, union_pnl_inventory_events 4,
hand_atomic_commits 1 insert + 2 updates, hand_state_snapshots 1 + 1,
settlement_idempotency_keys 1 + 1, and ca_settlements 1 insert + 6 updates,
none of them HOT.

## The defect fixed

`fn_ca_settle_hand_stacks_absolute` inserts the hand's ca_settlements row and
moves it open -> locked_for_calculation -> calculated -> validated ->
ledger_posted -> post_commit_verified -> final inside one transaction.
`idx_ca_settlements_final_updated_at` is `(updated_at) WHERE state = 'final'`;
because state is in an index predicate, no transition could be a heap-only
(HOT) update, so each one wrote a new entry into every index of the table:
25 index tuples per hand that were dead before the transaction committed
(235.3M updates, 0 HOT since 2026-10-04; 22 GB of indexes over 12.6M rows).
These dead entries are also what made the burn-in gate's updated_at reads
slow (20261012113438).

- `20261205145715_settlement_prune_reads_each_row_once.sql` (installs on
  merge): the index's only reader that needs it is `sp_prune_ca_settlements`.
  Kept 'failed' rows pile up at the old end of updated_at (145,855 of the
  oldest 200,000 rows past retention), so the prune now keeps a cursor
  (`smarter_private.ca_settlements_prune_cursor`) at the last (updated_at, id)
  it read and reads each row once. Retention, the hand_stacks-only rule, the
  7-day floor and the freeze check are unchanged.
- `20261205145717_settlement_transitions_stay_on_their_page.sql` (04:00
  window, `@locks: public.ca_settlements`): drops the partial index and sets
  fillfactor 50 so the six transition versions fit on the row's page. It
  refuses to run unless the cursor prune is installed, and asserts no index
  still names state, totals or error_detail.

Native proof (`scripts/ci/test-settlement-chain-stays-on-its-page-postgres.py`,
workflow `settlement-chain-stays-on-its-page.yml`), PostgreSQL 16:
before, 240 updates over 40 hands, 0 HOT, 170,304 WAL bytes; after, 240
updates, 240 HOT, 100,432 WAL bytes (4.3 KB -> 2.5 KB per hand for this
table). The prune deletes every old final hand_stacks row (equal timestamps
included), keeps failed rows, weekly closes and the retention window, and
the cursor never passes the cutoff. Law:
`tests/a-settlement-chain-stays-on-its-page.law.test.ts`.

Why it broke and how: the partial index was added on 2026-09-10 (20260910011554)
to make an audit cron cheap; nothing measured that a predicate on a column
every hand changes six times turns all six updates into full index writes.
The same mechanism can occur on any table whose rows are updated in place by
the hand path when an index names an updated column: hand_atomic_commits
(post_commit_completed_at and post_commit_payload are in the pending partial
index and the five gist predicates), hand_state_snapshots (is_complete in
the one-active unique index) and settlement_idempotency_keys (status and
completed_at in two partial indexes). Those are left as they are: each of
those indexes is a uniqueness guarantee or has live readers.

## Not changed, and why

- Index drops on hand_history, ca_hand_facts and union_pnl_cash_outcomes that
  looked redundant are each pinned by a contract index, law or planner
  statistics test (`ca_hand_facts_cash_member_time_idx`,
  `idx_hand_history_created`, `idx_hand_history_table_created`,
  `union_pnl_cash_outcomes_shape_gate_window`), and the never-scanned
  `idx_ca_hand_facts_user_cash_opportunities` belongs to the storage-reclaim
  lane (claimed first in the swarm claims file).
- Realtime: no per-hand table is in `supabase_realtime`; the hot member,
  `cash_cluster_events`, is subscribed by the engine
  (`server/src/lightning/LightningOperatorEvents.ts`).
- Collapsing the six transitions in `fn_ca_settle_hand_stacks_absolute`, or
  passing the post-commit payload into the hand_atomic_commits insert
  instead of updating the row in the same transaction, would save more, but
  both functions are pinned by md5 preimages across dozens of money and
  tournament fixtures.
- Full-page images are the bulk of per-hand WAL. They follow from
  checkpoint_timeout (900 s) and max_wal_size (12 GB, 853 of 8,837
  checkpoints since 2026-10-04 were forced by WAL volume) and from
  random-key indexes on hand_id. Lengthening the checkpoint interval is a
  Supabase instance setting, not a migration.
