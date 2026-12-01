# A Lock Queue Never Stalls The Schema Cache, An Internal Error Never Strands A Rake

Date: 2026-11-30. Migrations `20261130132056` and `20261130214012`. Law `tests/a-lock-queue-never-stalls-the-schema-cache.law.test.ts`.

## Source Repairs And Required Live Verification

Prepared in PR #12449. A source change and an isolated proof do not close a live incident. Protected merge, exact migration installation and the financial/accounting readbacks remain separate evidence in the task checkpoint.

| Incident | Alert                                            | Cause |
| -------- | ------------------------------------------------ | ----- |
| c26a3152 | PokerSettlementBlocked                           | 1     |
| c47b3df7 | ServerTableEngine.authoritative_hand_unreachable | 1     |
| 3137e72c | postHandTasks.hand_history_failed                | 1     |
| e8dfb34d | HorseFleetThroughputPolicyUnknown                | 1     |
| 7e27739d | PagerDeliveryFailing                             | 1     |
| 7afab1ba | bank_obligation_terminal_refusal                 | 2, 3  |
| 6a530715 | 0.09 chip drift: unknown                         | 2, 3  |
| c01809b7 | fn_post_commit_stranded_watchdog                 | 2, 3  |
| 24cc0da7 | weekly_club_accounting                           | 4     |

## 1. The 03:22 Chicago Schema Cache Outage

Read from the Postgres log. At 09:22:00 UTC the hourly cron `union-pnl-inventory-layer-precompute` (job 507) reached an unbounded `TRUNCATE` of `union_pnl_inventory_seal_layers` and its two siblings. The Monday `weekly-union-books` run was reading them, so the ACCESS EXCLUSIVE request queued for 177.8 s. A queued ACCESS EXCLUSIVE blocks every new reader, including PostgREST's schema-cache load, which the authenticator's 8 s lock timeout cancelled every 10 s: 18,570 PGRST002 between 09:22:09 and 09:25:19 UTC, and every engine RPC returned 503 for three minutes.

Consequences: hand #61500474 (table 83217d78) exhausted 13 identical attempts and was disposed whole (no hand history, no commit, no unaccounted seat exit, so no player money moved); seven settlements read as blocked; the horse admission policy could not be read; Alertmanager could not reach the operational inbox.

The initial proposed two-second lock timeout did not bound the complete behavior. PostgreSQL applies that timeout separately to each acquisition, and a successful TRUNCATE retains ACCESS EXCLUSIVE until transaction end. The precompute could continue staging for 90 seconds after acquiring it; snapshot save copied millions of rows under the same lock.

The three small UNLOGGED staging tables now clear with transactional DELETE under their existing checkpoint serializer. The staging relations are UNLOGGED and have no triggers or foreign keys; installation checks preserve that contract. Their subsequent staging work can run while ordinary readers continue.

The large snapshot retains efficient TRUNCATE, in a separate phase of its original sealer. Both `fn_union_pnl_inventory_seal_advance` and `fn_union_pnl_inventory_checkpoint_seal` ask `smarter_private.fn_union_pnl_inventory_snapshot_prepare` before doing heavy work. The helper preserves a current cache, refuses an unsealed previous boundary, and tries both cleanup locks once with NOWAIT. A reset or busy result immediately returns through `fn_union_pnl_inventory_checkpoint_due`, the weekly scope, the SQL wrapper and the settlement cascade. The original tick ends; the next ordinary tick populates the empty cache with INSERT and no exclusive cleanup lock. The durable page cursor is retained.

Snapshot save refuses nonempty storage and any exclusive reset lock still held by its transaction. Calling a second sealer in the reset transaction returns `snapshot_cache_commit_required`, so it cannot start the large copy before committing. Rollback restores the old cache; interrupted populate cannot commit a partial cache/header. No new table, scheduled job or financial repair loop is added. There is no universal two-second claim for arbitrary transactions retaining their own locks.

## 2. An Internal Error Is Not A Money Rule

Hand d0314319 (table 8cc3373b, #61498287) stored a 0.09 rake. Banking it failed with `XX000: cannot find parent statement on pldbgapi2 call stack`, an internal error from the preloaded `plpgsql_check` extension (seen before on 2026-09-11). The banker's classifier only treated classes 40/53/57/08 and 55P03/55006 as retryable, so the rake was held as "a rule no retry can change". Both bankers now retry XX000 up to five times; after that it is held terminal as before, so a deterministic bug still cannot pin a table.

## 3. A Held Obligation On A Closed Table Is Still Asked Again

The re-ask after a code change only ran from the next hand of the same table. That feeder table closed at 08:49 UTC, so the 0.09 had no next hand and was stranded (the 0.09 drift and the stranded watchdog). The re-ask now also covers held obligations whose table is closed, from any table's hand pass, through the same idempotent banker and the existing LIMIT 4. Installing the companion migration is itself a money-law change. Its separate migration preserves the unchanged projection worker law that forbids queueing locks in projection changes.

## 4. A Certification Club Has No Audience

`fn_accounting_invoice_party_users` excludes reserved certification identities by design. Clubs Cert HU 58868468, Cert HU 61667112 and Cert HU 00375395 are made only of those identities, so their weekly statements resolved to nobody and failed with `accounting_invoice_recipient_missing`. A statement is record-only only when both audiences are empty and every person of record behind both parties is a certification identity. Any other missing audience still refuses, including a real union paired with a certification club in either direction. The original sender and real-recipient delivery paths remain unchanged.

## Retained Native Proof

The PostgreSQL 17 proof uses complete production preimages with verified `pg_get_functiondef` digests, applies the actual two migrations and exercises the changed branches. Before the fix, concurrent readers time out behind successful staging/snapshot cleanup. After it, the complete chunked and unchunked weekly return chains end after reset, and readers complete while the subsequent snapshot insert is deliberately paused. Additional cases preserve rollback, interrupted populate, an active unsealed boundary, same-transaction refusal and the page cursor.

All three receipt types (rake, BBJ contribution and insurance) prove that a failure after a write rolls it back, five XX000 refusals remain retryable, the sixth is terminal, a new law can recover once, and overlapping callers cannot duplicate a receipt. Existing business refusals and transient/busy states retain their classifications. Closed-table re-asks retain their four-hand limit and leave other active tables and unchanged epochs alone. Certification-only invoices, missing/deleted audiences, mixed human/certification membership and repeated delivery are exercised. The proposed one-empty-party exception failed the native union-to-club case by returning success without delivering to the real union; the narrowed exception preserves the original refusal and unsent state in both cross-party directions.

The existing required accounting PostgreSQL matrix runs this proof on shard 7. Small fixture tables and isolated downstream receipt writers make these branch and lock proofs reproducible; they do not assert production throughput or requalify every unchanged financial distribution function. Hosted installation guards and live readbacks remain required.
