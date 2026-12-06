# 2026-12-05 - compute 4XL to 2XL: measured, not done yet

Dan approved moving production Supabase (PokerIQ-Production,
`kuklfnapbkmacvwxktbh`) from 4XL (16 vCPU, 64 GB, $1.32/h) to 2XL (8 vCPU,
32 GB, $0.562/h), about $550 a month less, if it is safe. It was measured at
17:44-17:56 Chicago (23:44-23:56 UTC) after the day's cash, Spin and Lightning
cuts. **The resize was not made.** CPU would fit. Memory and disk reads would
not. The numbers are below, followed by what has to change first.

## What Supabase changes with the size (docs, read 2026-12-05)

| | 4XL (now) | 2XL |
|---|---|---|
| vCPU / RAM | 16 / 64 GB | 8 / 32 GB |
| max_connections (generated) | 480 | 380 |
| Pooler default pool / max clients | 32 / 3,000 | 25 / 1,500 |
| Disk baseline / max IOPS | 20,000 / 20,000 | 12,000 / 20,000 (burst budget) |
| Disk baseline / max throughput | 594 / 594 MB/s | 297 / 594 MB/s |
| Downtime | | usually under 2 minutes; 4 minutes on 2026-09-10 and 2026-10-04 |

`shared_buffers` (16 GB), `effective_cache_size` (48 GB), `work_mem` (32 MB),
`max_connections`, `max_worker_processes` and `max_parallel_workers` (16) come
from `generated-optimizations.conf` and are regenerated for the new size. The
custom overrides (`maintenance_work_mem` 1 GB, `max_parallel_workers_per_gather`
2, `max_wal_size` 12 GB, `max_slot_wal_keep_size` 8 GB) survive a resize, as
they did on 2026-10-04, and fit 2XL. No migration uses `ALTER SYSTEM`; 31
functions pin `work_mem` at 64-256 MB for themselves only. 2 replication slots
(limit 80). Connections: 81 client backends, 3 active, against 380 on 2XL.

## Measurements

| Gate | Measured | 2XL limit | Result |
|---|---|---|---|
| CPU, pg_stat_statements top-level exec time, 540.9 s delta | 2.24 backends busy (includes I/O and lock waits) | 6 vCPU (75% of 8) | fits |
| CPU, dashboard last 24 h, hourly | user+system peak about 20% of 16 = 3.2 vCPU; 1-minute peaks about 25-28% = 4-4.5 vCPU | 6 vCPU | fits |
| Memory "Used" (process memory, excludes cache and shared_buffers) | 19.42 GB at 17:12 Chicago; 10.7-19.4 GB through the day | 32 GB minus 8 GB shared_buffers minus kernel and page tables | **does not fit** |
| Swap | 925-978 MB used of about 1 GB, already on 4XL | | **already full** |
| Postgres reads that miss shared_buffers, 484.8 s delta | 13,152 blocks/s (103 MB/s), hit ratio 93.6% | | |
| Disk read IOPS the OS page cache lets through | about 2,800-3,240 (24 h chart, rising this evening), with about 41-49 GB of page cache | 6,000 provisioned since 17:45 | **would not fit on 2XL** |

Why memory fails: 19.4 GB of process memory plus 8 GB of shared buffers is
27.4 GB of a 31.4 GB VM with no swap left, before page tables (1.1-1.3 GB
measured on 2XL in October). That is the state in which the 2XL stopped four
times on 2026-10-03/04 (`2026-10-03-the-database-keeps-memory-headroom.md`:
MemAvailable 8-9 GB, the VM hung, a Management API restart was needed). The
October note's condition for going back, "cut the concurrency first", has
not been met: the memory is the per-backend anon memory of about 90 backends,
not one query.

Why disk reads fail: today 13,152 block reads a second miss the 16 GB buffer
pool and about 79% of them are absorbed by the 41-49 GB OS page cache, so the
disk sees about 3,000 read IOPS. On 2XL the buffer pool is 8 GB and the page
cache would be about 3-4 GB, so most of those reads (and more, from the
smaller pool) reach the disk, well past the 6,000 IOPS now provisioned.
Throttled reads slow hand saves and settlement on every table.

## Timing, had it been safe

The disk configuration cooldown from the 17:45 IOPS change ran until about
21:42 Chicago, and a resize restarts Postgres. The repo has no sanctioned
freeze for a database restart: the owner engine window
(`docs/ENGINE-OWNER-WINDOW-CUTOVER-PLAYBOOK.md`) books an engine replacement
whose own transaction needs the database during the break. On 2026-09-10 a
resize outside a freeze left ten tournaments dealing nothing until the next
engine restart re-adopted them. A resize needs its own sanctioned window
design before it is attempted.

## What has to change before 2XL

1. Process memory under about 12 GB at peak on 4XL (so that 2XL keeps at least
   8 GB for page cache): fewer concurrently open backends (PostgREST pool,
   realtime and Supavisor pools) and the heavy reporting functions off the
   request pool.
2. Shared-buffer misses well under the 6,000 IOPS budget without a 40 GB page
   cache: the storage and per-hand write cuts already in flight shrink the hot
   working set.
3. A sanctioned freeze that holds play while Postgres restarts, and engine
   re-adoption of running tournaments afterwards.

Re-measure with the same queries: `sum(total_exec_time)` of top-level
`extensions.pg_stat_statements` and `blks_read`/`blks_hit` of
`pg_stat_database` sampled ten minutes apart, plus the dashboard's memory
"Used" and read IOPS over a weekday peak.
