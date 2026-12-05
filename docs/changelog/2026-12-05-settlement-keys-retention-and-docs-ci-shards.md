# Settlement idempotency keys have no prune horizon; a docs-only pull request keeps the full unit-shard budget

Two jobs from the Supabase cost programme, round 2 (2026-12-05).

## 1. settlement_idempotency_keys: no safe retention horizon exists

Measured on production 2026-12-05 (read-only, bounded samples):

- 97 GB total, 87 GB heap, about 54.65M rows, `n_tup_del = 0`.
- Average row 1,535 bytes; `result` is 1,430 bytes of it; the canonical
  `request` inside it about 820 bytes before compression.
- About 76% of all rows, and about 85% of each day's inflow, are tournament
  table keys (Dec 2-4: 61-65K tournament keys a day against 10K cash keys a
  day once the round 1 cash caps took hold on Dec 4).
- Cash keys: about 37% certified and compacted horse keys, about 28% horse
  keys whose hand history was pruned in September 2026, before the
  certificate existed (request still present), about 25% horse-only hands
  older than eight days whose hand history is still retained (almost all
  Lightning hands, see below), a small human remainder.

Why no key can be deleted, with the evidence:

1. **The key is the last replay fence once a hand ages out.**
   `fn_ca_settle_hand_stacks_absolute` claims `(table_id, hand_id)` with
   `INSERT ... ON CONFLICT DO NOTHING`; a conflict returns the stored result
   with `replay: true`, and a stored `request` that differs refuses the call.
   Nothing else in the function refuses a second settlement of the same hand:
   its `ca_settlements` row is `ON CONFLICT DO UPDATE` and is itself pruned
   (32.9M deletes, #12687), and `hand_atomic_commits` is pruned with the hand
   (41.5M deletes). Without the key, a replayed call re-inserts the key,
   re-opens a settlement and applies the stacks again; in delta mode that
   moves the chips a second time. No bound on when the RPC can be called again
   exists in the code or the grants, so no horizon can be proved.
2. **Certified horse keys are permanent by design.** `horse_settlement_key_guard`
   refuses DELETE and TRUNCATE (`HORSE_SETTLEMENT_KEY_PERMANENT`), and
   `horse_cash_retention_accounting_ready` re-proves each certificate against
   its key (`horse_settlement_original_result`) before a hand may age out.
3. **The readers have no time bound.** `fn_ca_quick_reconcile`,
   `fn_ca_auto_reconcile_tick`, `fn_pnl_cash_hand_evidence`,
   `fn_union_pnl_prove_late_settlement`, `fn_union_pnl_prove_posthand_escrow`,
   the ten `*_source_correction_proof` functions, the F06 snapshots and the
   tournament bounty, knockout, elimination and PKO scope functions all read
   keys by hand identity, whatever its age. The tournament readers are out of
   scope for this programme in any case.

This agrees with the 2026-12-03 per-hand retention audit, which kept the
table for the same reasons.

Compaction was checked as the alternative and is not a saving:

- `compact_horse_settlement_keys` runs inside `sp_prune_hand_history` for every
  certified horse cash hand it prunes; nothing it could compact is skipped by a
  defect. The September keys cannot be certified (their hand history is gone,
  and the certificate re-proves against it), and Lightning hands have no
  dealt-chair manifest, so the certificate's proof does not apply to them.
- **Compaction grows the database.** Removing `request` saves about 430 bytes
  per key (certified keys average 1,111 bytes against about 1,460), while the
  certificate it writes is 1,440 bytes per row (it keeps a full copy of the
  compacted result, 1,126 bytes) plus about 170 bytes of index: 9.5 GB for
  5.68M certificates. Extending it to more keys would add about 1.2 KB per
  key. The certificates are immutable money evidence and are left as they are.
- For Lightning keys the request is small (about 80 bytes saved per key).

The retained horse-only cash hands older than eight days are not a key
problem: the hand-history pruner's current pass started 2026-11-30 and has
reached hands created 2026-11-14, and the Lightning hands that #12689 made
eligible (`horse_cash_retention_accounting_ready` now returns true for most of
the sampled October ones) were scanned before it installed. The next pass
prunes them through the existing route, which also deletes their atomic commit
and history rows.

Nothing was changed in the database for this job.

## 2. A docs-only pull request timed out in Client Unit Tests

#12697 changed one changelog file. `clientUnitShards()` returned `[1]` for the
non-runtime candidate paths (instruction files, agent delivery tools, dated
changelogs) on the assumption that their focused proof selects a small set.
The focused unit route runs `contractTests()`, which keeps every test whose
footprint `consumedInputs()` cannot close. Measured on 656ec5045, a
changelog-only diff kept 3,588 test files, every one of them as an "unknown"
footprint and none by name or by a resolved read. One runner then ran almost
the whole suite alone and hit the 30-minute timeout (job 145749731644,
cancelled twice).

The fix: `clientUnitShards()` always returns the eight-shard budget
(`CLIENT_UNIT_SHARDS`). The selection still decides which tests run; the shard
count only divides them, so the full budget is never wrong. The unit route now
also logs the proof it actually used and how many source-contract files it
kept, because the first log line prints only the presentation proof
("No proved source edit") even when the tooling proof admits the change.

Pinned in `tests/operations/ui-test-selection.test.mjs`: every candidate path
keeps eight shards, and a changelog-only selection over this repository's real
inventory retains more than 1,000 test files, which is why the budget is fixed.

## Delivery

Merged as #12705 (squash 3a7a6911a). This changelog addition is a docs-only
pull request made on purpose: it is the live proof that a changelog-only
diff now runs the client unit suite across eight shards and goes green.
