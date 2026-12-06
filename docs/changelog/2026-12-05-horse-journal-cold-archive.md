# 2026-12-05 Horse journal cold archive, and the statistics expiry reads its age index

Supabase cost programme round 2, lane cold-storage. Migrations
`20261205185658_horse_journal_cold_archive` and
`20261205185702_adaptive_statistics_expiry_reads_age_order`.

## What was measured (production, read-only, 2026-12-05 18:40-19:10 UTC)

| relation                                               |             total | notes                                                                                                                                                            |
| ------------------------------------------------------ | ----------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `solved_spots_gold`                                    |             79 GB | KEPT. Not cold: World Hub training and trivia read it live by `scenario_hash` (PostgREST, ~80k calls since 2026-10-04), the V31 solver pipeline ingests into it. |
| `horse_adaptive_observation_journal`                   |             68 GB | 11,250,365 rows (~30%, ~21 GB with index share) older than 32 days. ARCHIVED by this change.                                                                     |
| `smarter_private.horse_adaptive_disposal_certificates` |             51 GB | KEPT. Immutable by trigger; its `(table_id, hand_number)` index is read ~966 M times.                                                                            |
| `smarter_private.horse_adaptive_statistics`            |             46 GB | Already 30-day retention (oldest row 2026-11-05). Scope index rebuild belongs to lane storage-reclaim (20261205150335/150338).                                   |
| `smarter_private.horse_adaptive_batch_hand_membership` |             46 GB | KEPT (replay/compaction membership).                                                                                                                             |
| `smarter_private.horse_adaptive_observation_fences`    |             20 GB | KEPT this round (see "Not done").                                                                                                                                |
| `horse_adaptive_observation_batches`                   |             10 GB | KEPT: a recorded batch is the early-return replay receipt of `fn_append_horse_adaptive_observations`.                                                            |
| `horse_hand_reviews`                                   |            7.8 GB | KEPT; already compacted by its own retention.                                                                                                                    |
| capture/discovery tables                               | < 0.5 GB together | Not worth moving.                                                                                                                                                |

Readers of the journal, all bounded to 30 days in SQL: `fn_horse_adaptive_journal_snapshot`
(refuses `p_from_ms < now - 30 d`), `fn_claim_horse_journaled_model[_statistics]` (read
`observed_at_ms >= now - 30 d`), `fn_append_horse_adaptive_observations` (raises on any
observation or new batch older than 30 days before it touches the journal). The engine client
enforces the same `ADAPTIVE_OBSERVATION_HORIZON_MS`. Since 20261012170542 only certified
horse-only hands are retired out of the journal, so every observation from a hand a human was
in stays for ever: the table only grows.

## Cold archive

- Private bucket `horse-cold-archive` (gzip only).
- `smarter_private.horse_cold_archive_manifest`: one row per object with key range, row count,
  observed range, SHA-256 of the exact JSONL and of the gzip bytes.
- `smarter_private.horse_journal_cold_page(n)`: read-only oldest page (rows older than 32 days by
  both `recorded_at` and `observed_at_ms`) as exact JSONL plus SHA-256.
- `smarter_private.horse_journal_cold_commit(...)`: deletes exactly that key range and writes the
  manifest row, only if the deleted rows serialize to the uploaded SHA-256; otherwise the delete
  is undone and it answers `changed`.
- `.github/workflows/horse-cold-archive.yml` + `scripts/ci/horse-cold-archive.mjs`: daily 10:35
  UTC (04:35 CST / 05:35 CDT, after the 04:00-04:27 maintenance & migration window) and on dispatch. Page, gzip, upload (never overwrite), download again, verify, commit.
  `mode: read` re-verifies one archived object against its manifest.

The rows are kept (human hands stay retrievable for ever, owner direction 2026-10-12); they move
from database disk (~$0.125/GB-month plus WAL, vacuum and backups) to Storage (~$0.021/GB-month,
gzip). No Horse decision changes: no reader can reach a row older than 30 days.

To restore an object: download it from the bucket, `gunzip`, and each line is one row with every
column (`recorded_at` in UTC microseconds).

Deleting rows frees space Postgres reuses for new journal rows; it does not shrink the
provisioned disk without a rewrite (pg_repack) in a maintenance window.

## Statistics expiry plan

`fn_prune_horse_adaptive_journal`'s expiry `SELECT ctid ... WHERE observed_at_ms < v LIMIT 1000`
had a generic plan that is a sequential scan of the 11 GB heap (generic cost 243 vs custom index
cost 721, so the plan cache prefers it); with only ~71 expired rows present it reads the whole
table (39,981 ms by hand) and hits the 8 s timeout. `ORDER BY observed_at_ms` makes the age index
the only plan (generic plan measured: index scan, 57 ms). Same rows expire, oldest first.

## Verification

Native PostgreSQL proof `scripts/ci/test-horse-journal-cold-archive-postgres.py` (42 checks),
unit test `tests/unit/horseColdArchive.test.ts`. Live numbers are in the PR and the lane report.

## Not done, and why

- Replay fences and batch membership older than the 30-day horizon are provably unreachable by
  `fn_append_horse_adaptive_observations` (its age checks run before the fence lookup), but the
  fences carry no age column and the tables are guarded by the retirement design; left for a
  separate, proven change.
- `fn_horse_committed_observation_snapshot` (123 h since 2026-10-04): measured 880 ms on a busy
  horse, ~80 ms of it reading rows and the rest the per-action JSON projection the capture
  contract requires; its calls are bursty (capture epochs). Not changed.
