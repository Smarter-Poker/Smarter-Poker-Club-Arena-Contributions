# 2026-12-07 A table only the engine read leaves Realtime, the dashboard shares its reads, and where the WAL goes

Supabase cost programme, workstream W5 (Realtime traffic and per-hand write
weight), lane `table-engine`. Nothing here changes a hand, a stack, a ledger,
a stat, a retention period or what a horse is paid; a horse-only table's
hands are written exactly as before.

## What was measured (production, read-only, 2026-12-07 16:33-16:43 UTC)

### How updates reach people

Table, lobby and operator updates do not travel over Supabase Realtime. The
engine sends them over its own WebSocket (`server/src/transport`,
`ChannelHub`, `TableStateHub`). Supabase Realtime carries only:

- browser `postgres_changes` subscriptions. Live rows in
  `realtime.subscription` at 16:35 UTC: notifications 24,
  ca_player_session_revocations 8, social_messages 8, club_notice_board 6,
  table_chat 2;
- the engine's own subscriptions: tournament_manager_wakes,
  tournament_bounty_obligations, tournament_deal_votes,
  weekly_accounting_payout_pauses, ca_player_session_revocations (one each,
  about 90 events a minute together);
- the engine change feed, a private broadcast on `engine:change-feed`
  (2026-12-05), which received 29 messages in the 36 minutes after the 10:00
  Chicago cutover.

So billed Realtime messages and connections are small (about 60 live
subscriptions, about 30 people a day). What Realtime costs is database time:
`realtime.list_changes()` decodes every change to every published table
whether or not anyone subscribes. Since 2026-10-04: 16,986,206 calls, 626
hours of database time. In the 45.7 hours after the 2026-12-05 measurement:
326,683 calls, 7.1 hours.

Published tables by changes since 2026-10-04 (`pg_stat_user_tables`):

| table                         |           inserts |   updates |    deletes |
| ----------------------------- | ----------------: | --------: | ---------: |
| cash_cluster_events           |        67,058,316 |         0 | 40,663,615 |
| club_members                  |            19,265 | 5,855,395 |     17,966 |
| tournament_manager_wakes      |           929,788 | 1,380,298 |          0 |
| settlement_invoices           |           272,541 |   814,453 |          0 |
| notifications                 |           531,778 |    16,468 |      7,981 |
| tournament_bounty_obligations |           195,786 |   224,913 |          0 |
| the other 37 together         | about 0.7 million |           |            |

cash_cluster_events is 107.7 million of about 118.7 million published changes
(91%) and has no subscriber: no row in `realtime.subscription`, no file under
`src/`, and the engine reads it from the broadcast (production `/metrics`:
`poker_engine_change_feed_connected 1`). In 377 seconds its retention job
deleted 5,601 rows (about 890 a minute) and nothing was inserted; every one of
those deletes was decoded for nobody. No per-hand table (hand_history, tables,
table_seats, tournaments, tournament_players) is in the publication.

### Where the WAL goes now

Two reads of `pg_stat_wal` and `pg_stat_statements` 377 seconds apart
(16:36:10 and 16:42:27 UTC): 1.053 GB of WAL, a rate of 10.05 GB an hour,
362,001 full-page images.

| source                                                                         | WAL in 377 s | share | calls | per call |
| ------------------------------------------------------------------------------ | -----------: | ----: | ----: | -------: |
| `sp_prune_hand_history` (cron `sp_prune_hand_history_10m`, runs every 10 s)    |     279.0 MB | 26.5% |    37 |   7.5 MB |
| `fn_prune_horse_adaptive_journal` (engine, `HorseAdaptiveJournalRetention.ts`) |     279.5 MB | 26.5% |    34 |   8.2 MB |
| `fn_project_hand_side_effects`                                                 |      54.1 MB |  5.1% |   247 |   219 KB |
| `fn_ca_commit_hand_submission`                                                 |      34.3 MB |  3.3% |   225 |   152 KB |
| a tournament RPC (`p_tou...`, 46 million calls)                                |      29.9 MB |  2.8% | 2,117 |    14 KB |
| `fn_ca_retain_hand_submission`                                                 |       6.2 MB |  0.6% |   225 |  27.6 KB |
| `fn_ca_process_hand_post_commit_obligations`                                   |       5.3 MB |  0.5% |   225 |  23.7 KB |
| other prunes in the top 30                                                     |      10.4 MB |  1.0% |       |          |
| everything else (statements outside the top 30, autovacuum)                    | about 355 MB |   34% |       |          |

The two retention jobs wrote 53% of all WAL in the sample; the four per-hand
commit statements wrote 9.5%. A hand cost about 423 KB across those four
statements in this sample (60-day mean about 200 KB): with fewer hands per
15-minute checkpoint, more of each hand's pages are first touched after a
checkpoint and logged whole (57 full-page images per projection call against
a 60-day mean of 18.6).

### Why WAL rose from about 5.0 to 7.8 GB an hour while hands fell

Confirmed by job timing, not by bytes (no per-hour WAL history per statement
exists to read back). `cron.job_run_details`, 18:00-23:00 Chicago:

| job                                |            Dec 5 evening |            Dec 6 evening |
| ---------------------------------- | -----------------------: | -----------------------: |
| `sp_prune_hand_history_10m`        | 1,797 runs, 2,538 s busy | 1,796 runs, 7,192 s busy |
| `sp_prune_hand_state_snapshots_2m` |           150 runs, 48 s |        150 runs, 1,317 s |
| `horse-dealt-hole-cards-prune`     |            30 runs, 31 s |           30 runs, 135 s |

The hand-history prune was busy 2.8 times as long and the snapshot prune 27
times as long. Hour by hour (UTC), the hand-history prune was busy about 55
seconds an hour until 2026-12-05 15:00, 470 to 880 seconds an hour from 16:00
that day, and 1,100 to 2,040 seconds an hour from 2026-12-06 08:00 to now.
The first step follows `20261205145751_a_pool_certified_lightning_hand_ages_out`,
which made about 3.5 million horse-only Lightning hands since 2026-10-15
prunable for the first time. So the hypothesis holds: the prune is working
through a backlog, and the backlog is finite. The cause of the second step
(2026-12-06 08:00 UTC) and the date the backlog ends: could not tell.

A longer sample (16:36:10 to 17:00:41 UTC, 4.69 GB of WAL, 11.5 GB an hour)
gives the same picture: hand-history prune 1.09 GB (23%), journal prune 1.02
GB (22%), `fn_project_hand_side_effects` 156 MB over 787 calls,
`fn_ca_commit_hand_submission` 102 MB over 716 calls. Against 60-day means
of 40 GB a day and 19 GB a day, the two prunes are running at about 64 and 60
GB a day.

### The heaviest per-hand statements

| statement                                                                             | since 2026-10-04                                                    | what it writes                                                                                                                                                              |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fn_project_hand_side_effects(p_hand_id...)`                                          | 41.06 M calls, 3,453 GB, 84 KB a call, 18.6 full-page images a call | about 8 rows each into ca_hand_facts (11 indexes), ca_hand_player_idx and ca_hand_player_stat, 9 daily_challenge_progress_events, 4 union_pnl_inventory_events per hand     |
| `fn_ca_commit_hand_submission(p_submission_id, p_instance_id, p_lease_generation...)` | 36.15 M calls, 2,770 GB, 77 KB a call, 10 full-page images a call   | hand_history, hand_atomic_commits (1 insert, 2 updates), hand_state_snapshots, settlement_idempotency_keys, ca_settlements (1 insert, 6 updates), the stack and ledger rows |
| `fn_ca_process_hand_post_commit_obligations(p_hand_id...)`                            | 40.37 M calls, 872 GB, 21.6 KB a call                               | the post-commit payload update on hand_atomic_commits and its obligations                                                                                                   |

Row and index detail is from `2026-12-05-per-hand-settlement-writes.md`
(measured two days ago; not re-measured here). The bytes are mostly full-page
images of index pages keyed by random hand ids, not row payload: 762 million
full-page images for the projection alone.

## What changed

1. **cash_cluster_events leaves the `supabase_realtime` publication**
   (`20261207164003_a_table_only_the_engine_read_leaves_the_realtime_publication.sql`,
   an ordinary migration, installs on merge). It refuses unless the broadcast
   trigger is present and enabled, its function still sends to
   `engine:change-feed`, and no live Realtime subscription names the table.
   It removes that one member and asserts nothing else in the publication
   moved. This is step 2 of the 2026-12-05 change.
2. **The engine's database fallback is a switch, compiled off.**
   `lightning.operatorEventsDatabaseFallback` (0 or 1, default 0) in the
   runtime settings registry. Until now the engine opened a
   `postgres_changes` subscription to the table when the broadcast channel
   had been down five seconds. Both ride one Realtime socket, so it covered
   only a failure of the broadcast channel alone; once the table is
   unpublished it would report SUBSCRIBED, set the subscription gauge to 1
   and deliver nothing. Default off is the only value under which the gauge
   stays true. Operator screens still resync on every feed connect, and a
   table re-reads top-up totals on reconnect and on each saved hand.
3. **The operator dashboard shares its reads**
   (`src/lightning/lightningOperatorEvents.ts`). Six routine per-hand kinds
   (hand_created, instance_created, instance_started, fast_fold, normal_fold,
   hand_settled; 94% of the events the engine forwarded in the last 33.5
   hours) now share snapshot reads: the first wakes a read at once, the rest
   inside the next second are answered by one read. A reconnect, a resync, an
   operator control, a mode change, a player joining or leaving, a top-up and
   any kind not on the list are never held. Twenty routine events in a burst
   cost 2 reads instead of 20; a steady stream costs at most one a second.

Not changed: the broadcast trigger's own filter. The kinds it still sends are
about 9,600 a day now (13,386 in 33.5 hours), which is too little to justify a
trigger change on a table the hand path writes.

## Proof

- `tests/a-table-only-the-engine-read-is-not-published.law.test.ts`
  (`docs/laws.d/a-table-only-the-engine-read-is-not-published.md`).
- `server/src/lightning/LightningOperatorEvents.test.ts`: switch off opens no
  database subscription and the reconnect resyncs; the switch is read when
  the grace ends; switch on behaves as before.
- `server/src/engine/runtimeSettings/compiledDefaultsMatchTheCode.law.test.ts`.
- `tests/lightning/operatorEvents.test.ts`: 20 events, 2 reads; unlisted
  kinds immediate; no starvation; nothing after stop.
- Native, PostgreSQL 16, by hand: the migration refused with a live
  subscription row, refused with the trigger disabled, installed and left
  the other members, accepted an insert afterwards, re-ran as a no-op, and
  ran clean on a database with no publication and no `realtime.subscription`
  (the shape of the schema-only rehearsal copy, which refused the first
  version of this file for reading that table statically).

## Not built: per-hand write weight

Nothing byte-neutral and free of money logic was left to take after the
2026-12-05 round (settlement written once, HOT settlement transitions, index
swaps). The options, for a decision:

| option                                                                                                                              | estimated saving                                                               | why it was not built                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Run the two big prunes in fewer, larger batches aligned to the 15-minute checkpoint, or let the journal prune drop whole partitions | the largest lever: they are 53% of WAL now (about 5.3 GB an hour)              | changes retention mechanics; needs its own measurement of where a prune call's 1,480 full-page images come from |
| Raise checkpoint_timeout from 15 to 30 minutes                                                                                      | fewer first-touch page images for every writer; perhaps 20-30% of per-hand WAL | a Supabase instance setting, and it lengthens crash recovery                                                    |
| Collapse the six ca_settlements transitions into one write                                                                          | about 1.8 KB a hand                                                            | money function pinned by md5 preimages across dozens of fixtures                                                |
| Pass the post-commit payload into the hand_atomic_commits insert                                                                    | about 5-10 KB a hand                                                           | same                                                                                                            |
| Fewer ca_hand_facts indexes (11 today)                                                                                              | up to 30 KB a hand                                                             | each is pinned by a contract or planner test; needs zero-scan proof per index                                   |
| Write ca_hand_player_idx / ca_hand_player_stat for horse-only hands on a rollup                                                     | up to 40 KB a horse-only hand                                                  | changes stored stats for horses: not allowed (horses are players)                                               |

## Measuring it afterwards (read-only)

Realtime decode load, read twice some hours apart and subtract:

```sql
select now(), calls, total_exec_time/3.6e6 as hours, rows
  from extensions.pg_stat_statements
 where query ilike 'SELECT wal->>$5 as type%';
```

Before: about 100 to 120 calls a minute at 78 ms. Published changes, same method:

```sql
select sum(s.n_tup_ins + s.n_tup_upd + s.n_tup_del) as published_changes,
       bool_or(p.tablename = 'cash_cluster_events') as cluster_events_published
  from pg_publication_tables p
  join pg_stat_user_tables s on s.schemaname = p.schemaname and s.relname = p.tablename
 where p.pubname = 'supabase_realtime';
```

Live subscribers per table:

```sql
select entity::text, count(*) from realtime.subscription group by 1 order by 2 desc;
```

WAL per hand and per source, read twice and subtract:

```sql
select now(), (select wal_bytes from pg_stat_wal) as wal_bytes,
       (select wal_fpi from pg_stat_wal) as wal_fpi,
       (select json_agg(x) from (
          select queryid::text, calls, wal_bytes, wal_fpi, left(query, 80) as q
            from extensions.pg_stat_statements order by wal_bytes desc limit 30) x) as top;
```

Hand count for the same interval is the `calls` delta of the
`p_submission_id` statement (query id 6909804123230511398).

## Undo

- Publication: `ALTER PUBLICATION supabase_realtime ADD TABLE public.cash_cluster_events;`
  in a migration through main. Nothing else needs to change for the engine.
- Fallback: publish `lightning.operatorEventsDatabaseFallback = 1` (only
  useful after the table is back in the publication). No release needed.
- Dashboard batching: empty `LIGHTNING_OPERATOR_ROUTINE_KINDS` in
  `src/lightning/lightningOperatorEvents.ts` (every event is then immediate,
  as before); a client publish, no engine release.
