# A Backup Export Is Never Invalidated By Out-Of-Band DDL

Date: 2026-11-30. Migration `20261130132934`. Laws `tests/a-backup-export-is-never-invalidated-by-out-of-band-ddl.law.test.ts` and `tests/a-migration-install-waits-out-a-backup-export.law.test.ts` (updated).

## Incidents

| Incident | Alert                                       |
| -------- | ------------------------------------------- |
| db5a8a84 | CutoverReadinessAtRisk (03:00 Chicago)      |
| 19214937 | EngineCutoverMissed (04:30 Chicago)         |
| e2b56247 | MergedMigrationNotInstalled (23:20 Chicago) |

## What Happened

Backup run 46351540847 exported production's structure from 04:15:21 to 04:28:20 UTC. Its schema evidence compare refused both attempts because production's schema changed during the export: migrations were applied straight through the Supabase MCP at 04:17:30, 04:20:56 and 04:24:51 UTC (ledger versions 20261130041730, 20261130042056, 20261130042451, World Hub trivia and Poker Near Me work). The certificate for 957b97ef was published failure, the 03:00 readiness check found no certified candidate, and the 04:00 cutover shipped nothing. Production kept serving 5054b0a9 until the 07:00 cycle installed d2fb76c1.

Club Arena's own applier already waited for an export; no other path to the database knew one was running.

The same export also explains the migration page. `20261130015136` merged at 22:11 Chicago; Apply Merged Migration waited for the export with the queue's shared 900 s budget and refused at 04:28:12 UTC, eight seconds before the export ended. The file then sat behind the 01:00 cutover hold and the nightly freeze until 04:15, and the install watch paged at 23:20.

## The Fix

1. The export step holds one session advisory lock from before its first capture to the end of the step, on an idle autocommit connection (no transaction, no snapshot). If the job dies, the connection closes and the lock goes.
2. Production's new event triggers `ca_backup_export_refuses_ddl` and `ca_backup_export_refuses_drops` refuse non-temporary DDL from every governed session (MCP, CLI, psql, dashboard, World Hub sessions) while another session holds that lock, with a message to apply once the export ends. GRANT/REVOKE and temporary objects pass; the shared outage override still works.
3. Apply Merged Migration waits out an export on its own 1500 s budget (a full export that repeats once measured 15 minutes); a queue of earlier applier runs keeps 900 s.

## Functional Proof And Enforcement Follow-Up

The incident handoff review retained the original PR #12450 SQL and export
implementation unchanged. Native PostgreSQL 17.12 execution found no defect in
the guard, including its treatment of real temporary namespaces. The missing
piece was an enforced two-session functional proof.

`scripts/ci/test-backup-export-ddl-guard-postgres.py` creates its own localhost
cluster and accepts no external database target. It executes the actual FIFO,
bounded confirmation and EXIT-trap block from `backup-engine.yml`. Before the
guard is installed, a governed session commits CREATE, ALTER and DROP while the
export lock is held. After the unchanged migration is installed, the proof
checks DDL refusal and transaction rollback, real temporary objects, grants,
ordinary writes, governed roles, the existing outage exception, and lock release
on success, failure and disconnect. All 29 assertions passed locally.

The existing `manual-ddl-guard-proof.yml` now runs that proof on PostgreSQL 17
for changes to either migration input, the Backup workflow, the harness or its
law. The new enforcement law failed first against the original workflow
(identical bytes on `origin/main` and PR head `067546ccf`) and passed after the
workflow was wired. No timer or new release path was added.

Protection depends on a confirmed lock and a readable guard. The original
unconfirmed-lock warning and undecidable-guard fallback remain; the two schema
captures still reject a drifted export. This proof does not establish universal
DDL exclusion or production installation. Exact source hashes, local commands,
review and pending hosted/install/live evidence are tracked in
`docs/checkpoints/2026-11-30-backup-export-ddl-guard.md` and the two required
release hardening records.
