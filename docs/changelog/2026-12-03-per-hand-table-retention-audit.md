# Per-hand table retention audit, and the one table it was safe to prune (2026-12-03)

Owner order, 2026-12-03: "WE ARE GETTING KILLED WITH SUPABASE BILLING FOR ALL
THE SERVER AND REAL TIME", then "FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND
MAKE SURE THEY ARE FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS." This
lane: cut the database's disk footprint by giving the big per-hand tables a
retention rule, done safely.

## What was measured (production, 2026-12-03 19:42 UTC, read-only)

`pg_database_size` = 2,026 GB. Every relation over 1 GB in every non-system
schema was listed with its live rows, cumulative deletes, triggers, foreign
keys and the live functions that read it.

Live retention rule: `hand_history_retention_policy.horse_retention_days = 8`
(updated 2026-09-17; note "immutable accounting receipts are retained
independently"). There is no human-hand window in the config row; CLAUDE.md
10.5 says hands a human was dealt into are kept forever, and that is what the
live pruner does. A 2026-09-22 owner remark of "human hands 30 days" exists in
the owner's notes but was never implemented anywhere; this change follows what
is live and does not shorten human retention.

## Decision, table by table

| Table                                                                                                                                        | Size                | Decision         | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ca_hand_fact_projection_receipts`                                                                                                           | 7.9 GB, 37.6 M rows | **PRUNED (new)** | Idempotency fence of `ca_project_hand_stats_facts`, which reads `hand_atomic_commits` first and returns `stats_facts_unavailable` when the commit is gone, before touching a receipt. A receipt without a commit guards nothing. Deleted only past the live 8-day window, with no atomic commit and no outbox row, so it follows its hand: horse hands after 8 days, human hands never. ~30 M dead today (every hand projected before ~2026-11-03). |
| `union_pnl_inventory_events`                                                                                                                 | 139 GB              | KEPT             | Union P&L original inventory; `original_pnl_inventory_events_immutable` refuses DELETE/UPDATE/TRUNCATE. Money of record.                                                                                                                                                                                                                                                                                                                            |
| `ca_hand_facts`                                                                                                                              | 138 GB              | KEPT             | Every player's lifetime stats; DELETE triggers decrement member/club/roster rollups. Horse fact cards are already compacted by `fn_prune_ca_hand_facts`. Pruning horse rows only would be a 10.5 asymmetry.                                                                                                                                                                                                                                         |
| `cash_hand_provenance_receipts`                                                                                                              | 136 GB              | KEPT             | Immutable (`cash_hand_provenance_immutable`); read by `horse_cash_retention_accounting_ready`, `fn_pnl_cash_hand_evidence`, Lightning proof. Certified horse rows are compacted in place.                                                                                                                                                                                                                                                           |
| `smarter_private.hand_submissions`                                                                                                           | 126 GB              | KEPT             | Immutable (`hand_submission_immutable`); horse payloads compacted by certificate.                                                                                                                                                                                                                                                                                                                                                                   |
| `settlement_idempotency_keys`                                                                                                                | 97 GB               | KEPT             | Read by `fn_ca_quick_reconcile`, `fn_ca_auto_reconcile_tick`, the union P&L proofs, F06 snapshots and every source-correction proof; certified horse keys refused DELETE by `horse_settlement_key_guard`. A reconcile input is never pruned, so no retry-horizon window applies.                                                                                                                                                                    |
| `solved_spots_gold`                                                                                                                          | 80 GB               | KEPT             | Solver data, not per-hand.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `horse_adaptive_observation_journal`                                                                                                         | 67 GB               | already pruned   | Raw journal retired by the adaptive retention compactor once a hand qualifies.                                                                                                                                                                                                                                                                                                                                                                      |
| `horse_retained_stats_basis`                                                                                                                 | 65 GB               | KEPT             | Insert-only (`horse_stats_basis_immutable`).                                                                                                                                                                                                                                                                                                                                                                                                        |
| `hand_atomic_commits`, `hand_history`                                                                                                        | 61 / 56 GB          | already pruned   | `sp_prune_hand_history`, 8-day horse rule.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `accounting_cash_rake_sources`                                                                                                               | 55 GB               | KEPT             | Money of record; immutable.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `hand_submission_disposals`, `hand_submission_dispositions`                                                                                  | 52 / 8 GB           | KEPT             | Immutable receipts.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `horse_adaptive_disposal_certificates`                                                                                                       | 51 GB               | KEPT             | Immutable certificates.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `cash_cluster_events`                                                                                                                        | 47 GB               | already pruned   | 30 days (20261126215730).                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `daily_challenge_progress_events`                                                                                                            | 46 GB               | already pruned   | 45 days, longer than the 35-day accepted event horizon (`fn_prune_daily_mission_operations`).                                                                                                                                                                                                                                                                                                                                                       |
| `horse_adaptive_batch_hand_membership`, `horse_adaptive_observation_fences`                                                                  | 46 / 20 GB          | KEPT             | Replay fences of the exact sufficient statistics (`ADAPTIVE_JOURNAL_OBSERVATION_CONFLICT`); no bounded replay horizon can be proved.                                                                                                                                                                                                                                                                                                                |
| `accepted_hand_rosters`                                                                                                                      | 44 GB               | KEPT             | Immutable (`accepted_hand_roster_guard`).                                                                                                                                                                                                                                                                                                                                                                                                           |
| `horse_adaptive_statistics`                                                                                                                  | 43 GB               | already pruned   |                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ca_settlements`, `hand_state_snapshots`                                                                                                     | 40 / 39 GB          | already pruned   | `sp_prune_ca_settlements`, `sp_prune_hand_state_snapshots`.                                                                                                                                                                                                                                                                                                                                                                                         |
| `cash_hand_participant_manifests`                                                                                                            | 38 GB               | KEPT             | Immutable.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `chip_ledger`                                                                                                                                | 36 GB               | KEPT             | Money ledger.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ca_hand_transfers`                                                                                                                          | 29 GB               | KEPT             | Nemesis and lifetime opponent stats, same reasoning as `ca_hand_facts`.                                                                                                                                                                                                                                                                                                                                                                             |
| `union_pnl_*`, `rake_*`, `agent_commissions`, `tournament_*` receipts, `accounting_*`, `bbj_*`, `wallet_*`, `f06_hand_permits`, certificates | 1-23 GB each        | KEPT             | Money of record, reconcile inputs or immutable.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `lightning_reservation`                                                                                                                      | 4.8 GB              | KEPT             | Read by `fn_lightning_pool_slot_holds_its_history` and operator trails; no age index.                                                                                                                                                                                                                                                                                                                                                               |

## The biggest lever is not a retention window: Lightning hands never become eligible

Of 5.27 M `hand_history` rows, **4.21 M are horse-only and older than 8
days**, and the pruner is not behind: its cursor passes them and keeps them
because `smarter_private.horse_cash_retention_accounting_ready` returns false.
A sample of 200 such hands (2026-11-10) failed that gate 200 of 200, every one
on a `cash_hand_provenance_receipts` row with status `uncertified` and issue
`original_dealt_manifest_missing`. Today 57,628 of 118,559 cash receipts in
two days are in that state, and in the last 6 hours 5,562 of 5,589 uncertified
hands were on three Lightning host tables. Lightning hands never capture a
dealt manifest by design; they are certified by
`fn_lightning_original_pnl_proof` (sampled hands return `status: proven`), but
the retention gate and every compactor behind it (`compact_horse_settlement_keys`,
`compact_horse_cash_play_contents`, payload certificates keyed on
`manifest_id`, the adaptive disposal certificates) assume a manifest. So since
Lightning launched (~2026-10-20) none of its horse hands is pruned or
compacted anywhere: hand history, atomic commits, submissions, provenance
payloads, settlement key results, journal rows and the receipts here.

That fix is a money-evidence change (the Lightning proof itself reads
`hand_history` and `hand_atomic_commits`, so the order of deletion matters)
and needs its own lane: a Lightning branch of the readiness gate keyed on a
persisted `fn_lightning_original_pnl_proof` result, and Lightning-capable
compactors that do not require `manifest_id`. It was not attempted here,
because widening the gate without the compactors would roll back whole prune
pages, as the archived-table case did on 2026-11-07 (896 failed runs).

## How it runs

`public.fn_ca_prune_hand_fact_projection_receipts(p_batch, p_dry_run)`,
cron `ca-hand-fact-projection-receipts-retention` every minute with 3000.
Same family as `sp_prune_hand_history`: steps aside while
`fn_platform_frozen()` or while retention lanes 530090/1-2 are held; one page
in `projected_at` order through the existing index, from a resumable cursor
(`smarter_private.hand_fact_projection_receipt_retention_cursor`, no foreign
key) that wraps at the cutoff; delete by primary key with `SKIP LOCKED` and
the age, commit and outbox conditions re-checked inside the DELETE. The page
read measured 75 ms on production (3000 rows, EXPLAIN ANALYZE). ~4.3 M rows a
day, so the ~30 M backlog drains in about seven days.

## Deleting rows does not lower the bill

Postgres reuses freed pages for new rows but does not return them to the
operating system, and Supabase bills provisioned disk ($0.125/GB-month on
gp3). The provisioned disk cannot be decreased from the dashboard; it is
right-sized (to about 1.2x the database size) only when the project is
upgraded (a Postgres version upgrade provisions a new instance with a smaller
disk, with a short downtime). So, after the backlog drains:

1. Measure bloat (`npx supabase inspect db bloat --remote`, or
   `pgstattuple_approx` per table) on the tables that have shed rows:
   `hand_history`, `hand_atomic_commits`, `hand_state_snapshots`,
   `ca_settlements`, `daily_challenge_progress_events`, `cash_cluster_events`,
   `horse_adaptive_observation_journal`, `horse_adaptive_statistics`,
   `ca_hand_player_idx`, `ca_hand_fact_projection_receipts`.
2. Rewrite them without a long lock: `pg_repack` (takes ACCESS EXCLUSIVE only
   briefly at the start and swap) inside the 04:00 Chicago maintenance window,
   one table per window; never `VACUUM FULL` on a hot table during play (it
   holds ACCESS EXCLUSIVE for the whole rewrite, CLAUDE.md section 2 rules 9-10).
3. Then right-size the disk with a project upgrade from the dashboard
   (Database settings), scheduled into a maintenance window because it has
   downtime.

## Proof

- `tests/per-hand-retention-never-prunes-money-of-record.law.test.ts`
  (registry: `docs/laws.d/per-hand-retention-never-prunes-money-of-record.md`).
- `scripts/ci/test-hand-fact-projection-receipts-retention.py`, wired into
  `.github/workflows/snapshot-prune-reads-its-age-bound.yml`: 20 checks on a
  throwaway PostgreSQL cluster (dry run writes nothing, only dead receipts
  leave, live commit / outbox / young receipts stay, the pass wraps and finds a
  commit pruned later, frozen steps aside, owner-only ACL, live-proof holds).
