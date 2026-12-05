# Storage reclaim: what the 2,182 GB database holds, what comes back, and the disk shrink runbook (2026-12-05)

Lane `storage-reclaim`, Supabase cost programme round 2. Goal: lower what the
database disk costs (gp3, $0.125 per provisioned GB-month) without an outage.
All measurements are read-only on production (`kuklfnapbkmacvwxktbh`,
PostgreSQL 17.6), taken 2026-12-05 14:45-15:30 UTC.

## The one fact that decides everything

Deleting rows does not shrink the bill. Postgres reuses freed pages for new
rows of the same relation but does not return them to the operating system,
and Supabase bills the provisioned disk, which only ever grows during normal
operation. Supabase's documentation (checked today with `search_docs`,
"Reducing disk size" and "Upgrading > Disk sizing") says the disk is
right-sized only during a project upgrade, to 1.2x the database size (minimum
8 GB). So the bill falls only when (1) the database files themselves get
smaller and (2) an upgrade then right-sizes the disk. Retention alone stops
growth; it does not shrink anything.

Things that do make the files smaller: dropping an index, rebuilding a
bloated index (the new file is compact, the old one is unlinked), and
rewriting a table (pg_repack or VACUUM FULL).

## What the database holds

`pg_database_size` = 2,182.2 GB (2,032 GiB). `public` 1,645 GB,
`smarter_private` 527 GB, `realtime` 8 GB, everything else under 1 GB.
`pg_stat_database.stats_reset` is NULL and the postmaster started 2026-10-04,
so every counter below covers about 62 days.

Top relations (GB; table = heap, toast includes its index):

| Relation                                                                      |     Total |  Heap | Toast | Indexes |             Deletes since 10-04 | Guard / retention                             |
| ----------------------------------------------------------------------------- | --------: | ----: | ----: | ------: | ------------------------------: | --------------------------------------------- |
| union_pnl_inventory_events                                                    |     150.2 | 123.8 |     0 |    26.4 |                               0 | immutable (money)                             |
| ca_hand_facts                                                                 |     148.9 |  62.2 |     0 |    86.7 |                          23.8 M | stats, DELETE triggers; horse facts compacted |
| cash_hand_provenance_receipts                                                 |     146.8 |  17.3 | 126.4 |     3.1 |                               0 | immutable (money evidence)                    |
| smarter_private.hand_submissions                                              |     135.8 |   8.4 | 122.7 |     4.7 | 0 (payloads compacted in place) | immutable                                     |
| settlement_idempotency_keys                                                   |     104.2 |  93.8 |   0.2 |    10.3 |                               0 | reconcile input, guarded                      |
| solved_spots_gold                                                             |      85.6 |   3.7 |  80.1 |     1.8 |                               0 | solver data, ~static                          |
| horse_adaptive_observation_journal                                            |      73.9 |  45.5 |     0 |    28.4 |                          68.6 M | pruned (adaptive retention)                   |
| smarter_private.horse_retained_stats_basis                                    |      69.7 |  46.9 |  21.3 |     1.4 |                               0 | immutable                                     |
| hand_atomic_commits                                                           |      65.8 |  17.9 |  37.1 |    10.9 |                          41.4 M | pruned (sp_prune_hand_history)                |
| hand_history                                                                  |      60.6 |  16.9 |  32.9 |    10.8 |                          41.5 M | pruned (8-day horse rule)                     |
| accounting_cash_rake_sources                                                  |      59.5 |  32.9 |     0 |    26.7 |                               0 | immutable (money)                             |
| smarter_private.hand_submission_disposals                                     |      55.7 |  49.6 |     0 |     6.1 |                               0 | immutable                                     |
| smarter_private.horse_adaptive_disposal_certificates                          |      55.0 |  46.7 |     0 |     8.3 |                               0 | immutable                                     |
| cash_cluster_events                                                           |      50.8 |  44.6 |     0 |     6.3 |                          37.1 M | pruned (30 days)                              |
| smarter_private.horse_adaptive_batch_hand_membership                          |      50.0 |  13.6 |     0 |    36.4 |                               0 | replay fence, kept (12-03 audit)              |
| daily_challenge_progress_events                                               |      49.8 |  30.6 |     0 |    19.2 |                         112.8 M | pruned (45 days)                              |
| smarter_private.accepted_hand_rosters                                         |      47.7 |  45.5 |     0 |     2.1 |                               0 | immutable                                     |
| smarter_private.horse_adaptive_statistics                                     |      45.9 |  11.8 |     0 |    34.1 |                          38.8 M | pruned (age)                                  |
| ca_settlements                                                                |      42.8 |  19.1 |     0 |    23.7 |                          32.9 M | pruned                                        |
| hand_state_snapshots                                                          |      41.9 |  22.0 |  16.5 |     3.3 |                          34.4 M | pruned                                        |
| cash_hand_participant_manifests                                               |      41.5 |  15.3 |  24.5 |     1.7 |                               0 | immutable                                     |
| chip_ledger                                                                   |      39.1 |  16.1 |     0 |    23.0 |                               3 | money ledger                                  |
| ca_hand_transfers                                                             |      31.2 |  10.9 |     0 |    20.3 |                               0 | stats (Nemesis), kept                         |
| union*pnl*_ (5 more), rake\__, agent*commissions, tournament*_, accounting\__ | 6-24 each |       |       |         |                               0 | money of record                               |
| horse_adaptive_observation_batches                                            |      10.8 |   0.3 |  10.5 |     0.1 |                               0 | adaptive replay input                         |
| ca_hand_fact_projection_receipts                                              |       8.5 |   5.4 |     0 |     3.2 |                           6.5 M | pruned since 12-03 (#12646)                   |

## Retention: no new prune is warranted

Every table over 0.3 GB with no deletes and no immutability guard was
checked. None is both non-financial and growing:

- `horse_adaptive_batch_hand_membership` (50 GB), `horse_adaptive_observation_fences`
  (21.5 GB), `horse_adaptive_observation_batches` (10.8 GB): replay fences and
  inputs of the exact sufficient statistics. The 2026-12-03 audit
  (`2026-12-03-per-hand-table-retention-audit.md`) found no provable replay
  horizon; nothing found today changes that. Kept.
- `ca_hand_transfers` (31 GB), `ca_hand_postflop_aggression` (4.7 GB),
  `ca_hand_stat_intervals` (1.2 GB): lifetime player stats; pruning horse
  rows only would be a CLAUDE.md 10.5 asymmetry. Kept.
- `data_audit_log` (5.7 GB): mostly World Hub venue-scraper history, but it
  also holds 330,037 `rake_attributions` UPDATE images from 2026-10-26 (an
  audit of money). Kept.
- `engine_recovery_events` (1.0 GB, 1 row a day now), `operational_alert_events`
  (1.3 GB, 47 a day), `client_shell_telemetry` (0.3 GB, 2.8 K a day): growth
  has effectively stopped; a prune job would save well under 1 GB a year.
- `cron.job_run_details` (0.6 GB) already has 14-day retention.
- `rakeback_stats_applied`, `rake_distribution_legs`, `bbj_*`,
  `union_pnl_inventory_seal_snapshot`: money. Kept.

The large lever is the Lightning backlog: about 4.2 M horse-only hands that
`horse_cash_retention_accounting_ready` cannot release (lane
`lightning-provenance`). This lane does not touch that logic.

## Reusable space already inside the files (pgstattuple_approx)

Retention has already emptied a lot of pages. Postgres will fill these before
it asks the disk for more, so the database should not need to grow for a
while, but none of this is returned to the operating system:

| Relation                                 | Size GB |  Free GB | Free % |
| ---------------------------------------- | ------: | -------: | -----: |
| hand_submissions toast                   |   120.0 |     55.9 |     47 |
| cash_cluster_events                      |    44.6 |     24.6 |     55 |
| hand_state_snapshots                     |    22.0 |     18.9 |     86 |
| daily_challenge_progress_events          |    30.6 |     13.4 |     44 |
| hand_history toast                       |    31.5 |     13.2 |     42 |
| hand_state_snapshots toast               |    15.9 |     12.8 |     80 |
| hand_atomic_commits                      |    17.9 |      8.5 |     48 |
| hand_atomic_commits toast                |    34.9 |      8.2 |     23 |
| ca_settlements                           |    19.1 |      8.1 |     42 |
| hand_history                             |    16.9 |      7.2 |     42 |
| cash_hand_provenance_receipts toast      |   123.9 |      6.9 |      6 |
| cash_cluster_matcher_pass                |     5.9 |      2.1 |     36 |
| horse_adaptive_observation_batches toast |     9.9 |      1.4 |     15 |
| horse_hand_reviews toast                 |     5.7 |      1.0 |     18 |
| **Total measured**                       |         | **~183** |        |

Dead tuples are low everywhere (autovacuum keeps up); the free space is
already-vacuumed space.

## What this change ships (about 21 GB of files removed)

Index sizes and leaf density from `pg_stat_all_indexes`,
`public.index_usage_snapshots` (60 days, every 2 h) and `pgstatindex`.
A fresh btree sits near 90% leaf density.

| Index                                             |                      Before | After (expected) | How                                                                        | When                      |
| ------------------------------------------------- | --------------------------: | ---------------: | -------------------------------------------------------------------------- | ------------------------- |
| `ca_launch_accounting_archives_pkey`              |   3.23 GB, table has 0 rows |        < 0.01 GB | `REINDEX INDEX` (20261205150334); refuses if the table holds rows          | on merge                  |
| `idx_ca_hand_facts_user_cash_opportunities`       | 5.34 GB, 0 scans in 60 days |          dropped | window `DROP INDEX` (20261205150336); refuses if it has been scanned since | 04:00 Chicago window      |
| `idx_hand_atomic_commit_identity`                 |       5.53 GB, 5.6% density |         ~0.35 GB | concurrent copy (20261205150335), window swap (20261205150337)             | copy on merge, swap 04:00 |
| `horse_accepted_window_time`                      |              1.29 GB, 15.9% |         ~0.23 GB | same                                                                       | same                      |
| `smarter_private.horse_adaptive_statistics_scope` |             11.05 GB, 38.8% |          ~4.8 GB | concurrent copy, window swap (20261205150338)                              | same                      |
| **Total**                                         |                 **26.4 GB** |      **~5.4 GB** | **~21 GB removed**                                                         |                           |

The swap keeps each index's name and definition, so every reader that finds
it by name (`riverAcceptedWindow.ts`, the settlement-attribution preflights)
is unchanged. Each swap refuses unless its copy is VALID and identical but for
its name, and never drops an original first.
`tests/unit/rebuiltIndexSwapsMatchTheirCopies.test.ts` pins that.

Claimed in `/home/claude/swarm-index-claims.md` before work began; nothing
here was claimed by lane `per-hand-writes`.

The drop also removes one index write from every `ca_hand_facts` insert and
update (~147 M inserts and 88 M updates in 62 days).

### Not dropped, and why

Other indexes with zero scans in 60 days, all on money tables:
`idx_rake_attributions_union_gap_record_player` (1.70 GB),
`union_pnl_cash_outcomes_shape_gate_window` (0.80 GB),
`idx_rake_records_union_gap_hand_window` (0.63 GB),
`idx_wallet_tx_club_data_tournament_user_window` (0.62 GB). Each was built for
a union-close or cash-refusal proof that runs rarely, and several later
migrations pin these tables' physical index sets in their preimage guards.
3.75 GB is not worth a broken close. `idx_managed_game_contract_versions_hash`
(0.43 GB) replaced a unique constraint by design. `bbj_contributions` and
`realtime.messages_*` unique/partition indexes are not ours to drop.

### Other bloated indexes (not rebuilt here)

Measured leaf density, rebuildable through the same copy-and-swap route once
their owners agree: `hand_atomic_commits_hand_number_key` 2.12 GB at 5.6%
(unique constraint: needs ADD CONSTRAINT USING INDEX), `idx_hand_history_created`
1.40 GB at 8.2%, `idx_hand_history_time_identity` 2.20 GB at 15.3%,
`idx_hand_history_hand_number_lookup` 1.12 GB at 10.1%,
`idx_hand_state_snapshots_created_at` 1.27 GB at 3.4%, `idx_ca_settlements_updated_at`
2.47 GB at 28.4%, `idx_ca_settlements_table_hand` 3.21 GB at 38.3%,
`cash_cluster_events_by_game` 4.77 GB at 50.3%, `idx_ca_hand_player_idx_user_time`
4.08 GB at 35.5%, `horse_adaptive_journal_metadata_cover` 5.34 GB at 55.1%. The
big unique ones (`horse_adaptive_statistics_pkey` 21.8 GB,
`daily_challenge_progress_events_pkey` 17.4 GB,
`ca_settlements_settlement_type_external_ref_key` 15.6 GB) are estimated at
half or more empty. These are referenced by many qualification fixtures of
other lanes (hand path, settlement attribution, F06), and the hand-path
indexes are where lane `per-hand-writes` works, so they are left for a pass
coordinated with those owners, ideally right before the disk shrink below.
Time-ordered indexes on pruned tables re-bloat: retention leaves a few kept
(human or Lightning) entries on each old page, and a page is reused only when
every entry on it is gone. A rebuild returns the space; it does not stop it
coming back.

## Compaction (pg_repack / VACUUM FULL): planned, not run

`pg_repack` 1.5.2 is available (not installed); `pg_squeeze` is not.
Neither is run here, for reasons that hold today:

- There is no sanctioned route. pg_repack is a client program that issues
  DDL from its own session. Since 2026-11-19 and 2026-12-02 the database
  refuses table and index DDL on live relations (every relation in
  `smarter_private`, 31 public tables) from any postgres session that is not
  the bound migration applier (`ca_live_tables_refuse_manual_ddl`), and
  `ca_break_window_refuses_ddl` refuses DDL at :50-:03. The applier runs one
  SQL file per transaction and cannot run pg_repack.
- pg_repack takes ACCESS EXCLUSIVE at the start and at the swap; on
  hand_history, hand_atomic_commits or hand_submissions that is exactly what
  CLAUDE.md section 2 rules 9-10 forbid outside the window, and the window's
  8 s budget cannot hold a copy of a 20-120 GB table.
- VACUUM FULL holds ACCESS EXCLUSIVE for the whole rewrite: only tiny tables
  fit 8 s, and they are not where the space is.

What compaction would return (heap and toast free space above, ~183 GB, plus
index bloat) is the real prize before a disk shrink. Doing it needs an owner
decision for a new route: a dedicated maintenance window (the engine already
drains for five minutes at each cutover; a repack window would need longer
for the big tables) and an applier-bound pg_repack runner. Proposed order by
GB returned per minute of lock: hand_state_snapshots (+toast, ~32 GB, 86%/80%
free), cash_cluster_events (~25 GB), hand_submissions toast (~56 GB; immutable
table, the rewrite copies rows unchanged), daily_challenge_progress_events
(~13 GB), hand_history and hand_atomic_commits (~37 GB with toast),
ca_settlements (~8 GB).

## The disk shrink itself: a dashboard-class action with downtime

- Supabase right-sizes the disk only during a project upgrade, to 1.2x the
  database size. Source: docs "Understanding Database and Disk Size >
  Reducing disk size" and "Upgrading > Disk sizing", read 2026-12-05.
- The Management API has `POST /v1/projects/{ref}/upgrade` (marked
  experimental/beta) and `GET .../upgrade/status`; the Supabase MCP here has
  no upgrade tool. Either way it is the same in-place `pg_upgrade` with
  downtime. Nothing was started.
- Downtime: Supabase's own rule of thumb is ~100 MB/s of pg_upgrade work, so
  a 2,182 GB database means up to ~6 hours of database unavailability. The
  project already runs PostgreSQL 17.6; whether an upgrade target is offered
  at all has to be read from the dashboard's Infrastructure page (or the
  Management API's upgrade eligibility) by the owner's account.
- In-place upgrades drop and recreate pg_cron, duplicating
  `cron.job_run_details` first (it is 0.6 GB with 14-day retention, fine).

Runbook, when the owner chooses to do it:

1. Before: let the Lightning backlog drain (lane `lightning-provenance`), run
   the compaction plan above if a route is approved, and rebuild the indexes
   listed above. Every GB removed first is 1.2 GB less disk afterwards.
2. Expected size after: 1.2 x `pg_database_size` at that moment. Done today,
   that is 1.2 x 2,182 = ~2,620 GB. Read the provisioned disk size in the
   dashboard first: unless it is above that, an upgrade now shrinks nothing
   and only costs the outage. After this change's ~21 GB and a compaction of
   the ~183 GB of measured heap/toast free space, it would be about
   1.2 x 1,978 = ~2,370 GB.
3. When: a booked owner window (`scripts/release/book-owner-engine-window.py`),
   not within an hour of a three-hourly cutover, at the quietest hour; engine
   and clients will see the database as down for the whole upgrade.
4. Who: the dashboard "Upgrade project" button (Settings > Infrastructure),
   or the Management API endpoint above with the owner's token. An agent
   does not press it.

## Verification record

Filled in by the follow-up after merge: PR, checks, schema_migrations rows,
index sizes after the copy and after the 04:00 swap.
